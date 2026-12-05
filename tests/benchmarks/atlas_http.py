"""Mede a API local com PostgreSQL e dados sintéticos descartáveis."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import http.cookiejar
import io
import json
import math
import os
from pathlib import Path
import platform
import socket
import statistics
import subprocess
import tempfile
import time
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

CNPJ = "11222333000181"
EMAIL = "benchmark@example.test"
PASSWORD = "Benchmark!Atlas2026"


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def seed(count):
    return f"""
TRUNCATE consulta_notas, emissao_notas, atlas_downloads;
INSERT INTO consulta_notas(cnpj,chave,numero,serie,detalhe)
SELECT '{CNPJ}', '332611{CNPJ}55001' || lpad(i::text, 9, '0') || '1000000000',
       i, 1, jsonb_build_object(
           'cancelada', i % 100 = 0, 'ctes', '[]'::jsonb,
           'eventos', jsonb_build_array(jsonb_build_object(
               'codigo', '210200', 'descricao', 'Confirmação', 'protocolo', i::text,
               'data', (DATE '2026-11-01' + i % 28)::text)))
FROM generate_series(1, {count}) i;
INSERT INTO emissao_notas(cnpj,chave,numero,serie,emissao,emitente,destinatario,valor,itens,hash)
SELECT cnpj,chave,numero,serie,
       CASE WHEN numero <= 1000 THEN DATE '2026-11-01' ELSE DATE '2026-11-02' + numero % 28 END,
       'Emitente sintético','Destinatário sintético',42.50,
       '[{{"Codigo":"ITEM001","Descricao":"Peça sintética","Valor Total":42.50}}]',chave
FROM consulta_notas;
ANALYZE consulta_notas;
ANALYZE emissao_notas;
"""


@contextmanager
def local_atlas(dll):
    with tempfile.TemporaryDirectory(prefix="atlas-benchmark-") as tmp:
        root = Path(tmp)
        pg_port, api_port = free_port(), free_port()
        while api_port == pg_port:
            api_port = free_port()
        origin = f"http://127.0.0.1:{api_port}"
        env = {k: os.environ[k] for k in ("PATH", "LD_LIBRARY_PATH", "DOTNET_ROOT", "DOTNET_PROCESSOR_COUNT")
               if k in os.environ}
        env.update(HOME=tmp, TMPDIR=tmp, LANG="C.UTF-8", DOTNET_CLI_TELEMETRY_OPTOUT="1",
                   ASPNETCORE_ENVIRONMENT="Development", Atlas__Cnpj=CNPJ, DataProtection__Path=str(root / "keys"),
                   Sefaz__ScheduleEnabled="false", Bootstrap__Email=EMAIL, Bootstrap__Password=PASSWORD,
                   PGHOST="127.0.0.1", PGPORT=str(pg_port), PGUSER="atlas", PGDATABASE="atlas_benchmark",
                   ConnectionStrings__Database=f"Host=127.0.0.1;Port={pg_port};Database=atlas_benchmark;Username=atlas")

        def run(*cmd, **kwargs):
            result = subprocess.run(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    text=True, **kwargs)
            if result.returncode:
                raise RuntimeError(f"{cmd[0]} saiu com {result.returncode}: {result.stdout}")
            return result.stdout.strip()

        data = str(root / "pg")
        run("initdb", "-D", data, "-U", "atlas", "-A", "trust", "--no-locale", "--encoding=UTF8")
        run("pg_ctl", "-D", data, "-l", str(root / "pg.log"), "-o",
            f"-h 127.0.0.1 -p {pg_port} -c unix_socket_directories=", "-w", "start")
        api = None
        try:
            run("createdb", "atlas_benchmark")
            run("dotnet", str(dll), "--migrate", cwd=dll.parent)
            run("dotnet", str(dll), "--bootstrap-admin", cwd=dll.parent)
            with (root / "api.log").open("wb") as log:
                api = subprocess.Popen(["dotnet", dll, "--urls", origin], cwd=dll.parent,
                                       env=env, stdout=log, stderr=subprocess.STDOUT)
            client = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
            for _ in range(100):
                try:
                    with client.open(origin + "/api/sessao", timeout=2):
                        break
                except OSError:
                    if api.poll() is not None:
                        break
                    time.sleep(.1)
            else:
                raise RuntimeError((root / "api.log").read_text())
            if api.poll() is not None:
                raise RuntimeError((root / "api.log").read_text())
            with client.open(origin + "/api/sessao", timeout=5) as response:
                token = json.load(response)["token"]
            login = urllib.request.Request(origin + "/api/login",
                json.dumps({"email": EMAIL, "senha": PASSWORD}).encode(),
                {"Content-Type": "application/json", "X-CSRF-TOKEN": token})
            with client.open(login, timeout=5) as response:
                if response.status != 204:
                    raise RuntimeError("O login de teste falhou.")
            yield run, client, origin
        finally:
            if api is not None and api.poll() is None:
                api.terminate()
                api.wait(timeout=10)
            run("pg_ctl", "-D", data, "-m", "fast", "stop")


def measure(client, url, verify, samples, workers=1):
    def request(_):
        started = time.perf_counter()
        with client.open(url, timeout=30) as response:
            body = response.read()
        elapsed = (time.perf_counter() - started) * 1000
        verify(body)
        return elapsed

    for _ in range(3):
        request(None)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        times = sorted(pool.map(request, range(samples)))
    return {"n": samples, "p50_ms": round(statistics.median(times), 2),
            "p95_ms": round(times[math.ceil(.95 * samples) - 1], 2)}


def rows(field, count, first_number=None):
    def check(body):
        result = json.loads(body)[field]
        if len(result) != count or first_number is not None and result[0]["numero"] != first_number:
            raise ValueError("Resultado fiscal diferente da massa sintética esperada.")
    return check


def workbook(body):
    namespace = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(io.BytesIO(body)) as file:
        sheets = ET.fromstring(file.read("xl/workbook.xml")).findall("s:sheets/s:sheet", namespace)
        notes = ET.fromstring(file.read("xl/worksheets/sheet1.xml")).findall("s:sheetData/s:row", namespace)
        if [s.attrib["name"] for s in sheets] != ["Notas", "Itens", "Retencoes", "Resumo"] or len(notes) != 1001:
            raise ValueError("O XLSX deveria conter quatro abas e mil notas.")


def queued_workbooks(client, origin, consulta, samples):
    with client.open(origin + "/api/sessao", timeout=5) as response:
        token = json.load(response)["token"]
    request = urllib.request.Request(
        origin + "/api/emissao/excel?inicio=2026-11-01&fim=2026-11-01",
        headers={"X-CSRF-TOKEN": token}, method="POST",
    )
    started = {}
    for _ in range(3):
        before = time.perf_counter()
        with client.open(request, timeout=5) as response:
            if response.status != 202:
                raise ValueError("A exportação deveria entrar na fila.")
            started[json.load(response)["id"]] = before

    def wait_for_files():
        elapsed = []
        while started:
            with client.open(origin + "/api/downloads", timeout=5) as response:
                entries = json.load(response)
            for entry in entries:
                key = entry["id"]
                if key not in started:
                    continue
                if entry["estado"] in {"falhou", "cancelado"}:
                    raise ValueError(f"Geração na fila terminou em {entry['estado']}.")
                if entry["estado"] == "pronto":
                    elapsed.append((time.perf_counter() - started.pop(key)) * 1000)
                    with client.open(origin + "/api/downloads/" + key + "/arquivo", timeout=15) as response:
                        workbook(response.read())
            if started:
                if time.perf_counter() - min(started.values()) > 90:
                    raise TimeoutError("Os arquivos não ficaram prontos em 90 segundos.")
                time.sleep(.25)
        return {"n": len(elapsed), "mediana_ms": round(statistics.median(elapsed), 2), "max_ms": round(max(elapsed), 2)}

    with ThreadPoolExecutor(max_workers=1) as pool:
        files = pool.submit(wait_for_files)
        search = measure(client, origin + consulta, rows("notas", 25, 1), samples, workers=4)
        return files.result(), search


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("dll", type=Path)
    args.add_argument("--sizes", nargs="+", type=int, default=[10000, 100000])
    args.add_argument("--samples", type=int, default=30)
    options = args.parse_args()
    if not options.dll.is_file() or min(options.sizes) < 1000 or options.samples < 5:
        args.error("Informe a DLL compilada, tamanhos a partir de 1000 e pelo menos cinco amostras.")
    results = {}
    period = "/api/consulta?inicio=2026-11-01&fim=2026-11-30&codigo=210200"
    with local_atlas(options.dll.resolve()) as (run, client, origin):
        for count in options.sizes:
            run("psql", "-X", "-v", "ON_ERROR_STOP=1", input=seed(count))
            previous_key = f"332611{CNPJ}55001{count // 2 - 25:09d}1000000000"
            scenarios = [
                ("consulta_numero", f"/api/consulta?numero={count // 2}", rows("notas", 1, count // 2), 1),
                ("consulta_periodo", period, rows("notas", 25, 1), 1),
                ("consulta_concorrente", period, rows("notas", 25, 1), 4),
                ("consulta_pagina_profunda", period + f"&pagina={count // 50}", rows("notas", 25, count // 2 - 24), 1),
                ("consulta_pagina_profunda_cursor", period + f"&apos={previous_key}", rows("notas", 25, count // 2 - 24), 1),
                ("emissao_periodo", "/api/emissao?inicio=2026-11-01&fim=2026-11-30", rows("notas", 100), 1),
                ("emissao_xlsx_mil_notas", "/api/emissao/excel?inicio=2026-11-01&fim=2026-11-01", workbook, 1),
            ]
            results[count] = {name: measure(client, origin + route, verify,
                              min(options.samples, 10) if verify is workbook else options.samples, workers)
                              for name, route, verify, workers in scenarios}
            queue, searches = queued_workbooks(client, origin, period, options.samples)
            results[count]["emissao_xlsx_fila_tres_pedidos"] = queue
            results[count]["consulta_com_exportacoes_na_fila"] = searches
        print(json.dumps({"os": platform.platform(), "dotnet": run("dotnet", "--version"),
                          "postgres": run("postgres", "--version"), "latencias": results}, indent=2))


if __name__ == "__main__":
    main()
