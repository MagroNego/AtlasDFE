"""Defensive acceptance checks against a disposable Compose instance."""
import http.cookiejar
import json
import os
from pathlib import Path
import secrets
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, HTTPCookieProcessor, ProxyHandler, Request

ORIGIN = "http://api:8080"
NOTE = "9101"
checks = []


class Client:
    def __init__(self):
        self.http = build_opener(ProxyHandler({}), HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(self, path, method="GET", body=None, token=None, content_type="application/json"):
        headers = {"Content-Type": content_type} if body is not None else {}
        if token is not None:
            headers["X-CSRF-TOKEN"] = token
        payload = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else None
        try:
            response = self.http.open(Request(ORIGIN + path, data=payload, headers=headers, method=method), timeout=10)
        except HTTPError as error:
            response = error
        with response:
            return response.status, response.headers, response.read()

    def session(self):
        return json.loads(self.call("/api/sessao")[2])

    def login(self, email, password):
        return self.call("/api/login", "POST", {"email": email, "senha": password}, self.session()["token"])


class PrerequisiteError(Exception):
    pass


def record(name, expected, actual, required=False):
    passed = actual == expected
    checks.append({"name": name, "expected": expected, "actual": actual, "passed": passed})
    if required and not passed:
        raise PrerequisiteError(name)


def run():
    anonymous, admin, owner, other, reader = [Client() for _ in range(5)]
    for attempt in range(6):
        try:
            page_status, page_headers, _ = anonymous.call("/api/sessao")
            break
        except (URLError, TimeoutError):
            if attempt == 5:
                raise
            time.sleep(2)
    record("API interna respondeu", 200, page_status, required=True)
    record("API administrativa sem sessão", 401, anonymous.call("/api/admin/contas")[0])
    record("Consulta NF-e sem sessão", 401, anonymous.call("/api/consulta?numero=" + NOTE)[0])
    status, headers, _ = admin.login(os.environ["Bootstrap__Email"], os.environ["Bootstrap__Password"])
    record("Login do administrador fictício", 204, status, required=True)
    cookie = next((v.lower() for v in headers.get_all("Set-Cookie", []) if v.startswith("Atlas.Session=")), "")
    record("Cookie de sessão HttpOnly", True, "httponly" in cookie)
    cache_directives = {value.strip().lower() for header in page_headers.get_all("Cache-Control", [])
                        for value in header.split(",")}
    record("Resposta da API de sessão não pode ser armazenada em cache", True, "no-store" in cache_directives)

    admin_token = admin.session()["token"]
    password = "Audit!" + secrets.token_hex(16)
    for client, name, profile in ((owner, "fiscal-01", "fiscal"), (other, "fiscal-02", "fiscal"), (reader, "consulta", "consulta")):
        email = name + "@example.test"
        status, _, _ = admin.call("/api/admin/contas", "POST", {
            "acao": "criar", "email": email, "senha": password, "perfil": profile,
        }, admin_token)
        record(f"Conta fictícia {name} criada pelo administrador", 204, status, required=True)
        record(f"Login de {name}", 204, client.login(email, password)[0], required=True)

    for client, admin_expected, export_expected, name in ((admin, True, True, "admin"), (owner, False, True, "fiscal"), (reader, False, False, "consulta")):
        session = client.session()
        record(f"Perfil {name}: acesso administrativo", admin_expected, session["administrador"])
        record(f"Perfil {name}: permissão de exportação", export_expected, session["podeExportar"])

    new_email = "novo-leitor@example.test"
    status = anonymous.call("/api/cadastro", "POST", {"email": new_email, "senha": password}, anonymous.session()["token"])[0]
    record("Cadastro público fictício", 204, status, required=True)
    duplicate = anonymous.call("/api/cadastro", "POST", {"email": new_email, "senha": password}, anonymous.session()["token"])
    record("Cadastro repetido devolve a mesma resposta pública", True, duplicate[0] == status and duplicate[2] == b"")
    created = next((item for item in json.loads(admin.call("/api/admin/contas")[2]) if item["email"] == new_email), {})
    record("Cadastro inicia como Consulta bloqueado", True, created.get("perfil") == "consulta" and created.get("ativa") is False)
    record("Conta pública sem aprovação não inicia sessão", 401, anonymous.login(new_email, password)[0])

    rt = reader.session()["token"]
    record("Leitor não administra contas", 403, reader.call("/api/admin/contas")[0])
    record("Leitor não administra a situação fiscal", 403, reader.call(
        "/api/admin/situacao", "POST", {"nota": NOTE, "cancelada": True, "motivo": "Nota fictícia"}, rt)[0])
    record("Leitor não acessa integrações", 403, reader.call("/api/emissao/integracoes")[0])
    record("Leitor não acessa a gestão de credenciais XML", 403, reader.call("/api/admin/receptor-xml/emissao/credencial")[0])
    record("Leitor não acessa caixa de XML", 403, reader.call("/api/caixa-xml/emissao")[0])
    record("Leitor não exporta relatório", 403, reader.call("/api/emissao/excel", "POST", token=rt)[0])
    record("API receptora exige uma credencial", 401, anonymous.call(
        "/api/receptor-xml/emissao", "POST", Path("/audit/nfe.xml").read_bytes(), content_type="application/xml")[0])
    record("Alteração administrativa exige token antifalsificação", 400, admin.call(
        "/api/admin/situacao", "POST", {"nota": NOTE, "cancelada": False, "motivo": "Nota fictícia"})[0])

    boundary = "atlas-defensive-fixture"
    upload = (f'--{boundary}\r\nContent-Disposition: form-data; name="arquivos"; filename="nfe.xml"\r\n'
              "Content-Type: application/xml\r\n\r\n").encode() + Path("/audit/nfe.xml").read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    status = admin.call("/api/emissao/xml", "POST", upload, admin_token, f"multipart/form-data; boundary={boundary}")[0]
    record("Importação da NF-e fictícia pelo administrador", 200, status, required=True)
    status, _, body = reader.call("/api/emissao?busca=" + NOTE)
    record("Leitor autorizado consulta a NF-e fictícia do CNPJ", True,
           status == 200 and any(str(row["numero"]) == NOTE for row in json.loads(body).get("notas", [])))

    status, _, body = owner.call("/api/emissao/excel?busca=" + NOTE, "POST", token=owner.session()["token"])
    record("Titular cria exportação fictícia", 202, status, required=True)
    request_id = json.loads(body)["id"]
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        entries = json.loads(owner.call("/api/downloads")[2])
        entry = next((item for item in entries if item["id"] == request_id), {})
        if entry.get("estado") in {"pronto", "falhou", "cancelado"}:
            break
        time.sleep(2)
    record("Exportação ficou pronta", "pronto", entry.get("estado"), required=True)
    route = f"/api/downloads/{request_id}/arquivo"
    record("Titular baixa o próprio relatório", 200, owner.call(route)[0])
    record("Outro fiscal não baixa o relatório do titular", 404, other.call(route)[0])
    record("Exportação do titular não aparece na lista do outro fiscal", True,
           all(item["id"] != request_id for item in json.loads(other.call("/api/downloads")[2])))


try:
    run()
except PrerequisiteError:
    pass
except Exception as error:
    cause = error.reason if isinstance(error, URLError) else error
    checks.append({"name": "Infraestrutura ou contrato da API", "expected": "resposta válida",
                   "actual": type(cause).__name__, "passed": False})
ok = bool(checks) and all(row["passed"] for row in checks)
json.dump({"tool": "contracts", "status": "ok" if ok else "failed", "checks": checks}, sys.stdout, ensure_ascii=False)
sys.exit(0 if ok else 1)
