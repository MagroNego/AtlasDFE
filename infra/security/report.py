"""Normalize scanner data without persisting raw source, matched secrets or HTTP bodies."""
import json
import os
from pathlib import Path
import sys


TOOLS = ("gitleaks", "semgrep", "trivy", "contracts", "zap")
RECOMMEND = {
    "gitleaks": "Confirmar a natureza do valor sem copiá-lo. Se for um segredo real, revogar, girar e remover da distribuição.",
    "semgrep": "Revisar as condições do alerta e a política correspondente no código antes de classificar impacto.",
    "trivy": "Cruzar o pacote e a versão com o fornecedor. Atualizar para a versão corrigida e validar a compatibilidade.",
    "zap": "Conferir o cabeçalho ou configuração na rota e validar no proxy HTTPS de produção quando aplicável.",
}


def item(severity, title, location, line=None, version=None, fixed=None, commit=None):
    return {k: v for k, v in dict(severity=severity, title=title, location=location,
                                  line=line, version=version, fixed=fixed, commit=commit).items() if v is not None}


def normalize(tool, code, path):
    result = {"tool": tool, "status": "error", "exit": code, "findings": []}
    codes = {"gitleaks": {0, 10}, "semgrep": {0}, "trivy": {0}, "zap": {0, 2}}
    if code not in codes[tool] or not path.is_file():
        return result
    findings = []
    try:
        raw = json.loads(path.read_text())
        if tool == "gitleaks":
            findings = [item("A triar", row["RuleID"], row["File"], row.get("StartLine"), commit=row.get("Commit")) for row in raw or []]
        elif tool == "semgrep":
            findings = [item(row["extra"].get("severity", "A triar"), row["check_id"],
                             row["path"].removeprefix("/src/"), row["start"]["line"]) for row in raw["results"]]
            if raw.get("errors"):
                result["parse_warnings"] = len(raw["errors"])
        elif tool == "trivy":
            for target in raw.get("Results", []):
                for row in target.get("Vulnerabilities") or []:
                    findings.append(item(row["Severity"], row["VulnerabilityID"],
                                         f'{row["PkgName"]} · {target["Target"]}',
                                         version=row.get("InstalledVersion"), fixed=row.get("FixedVersion")))
        elif tool == "zap":
            for site in raw["site"]:
                for alert in site["alerts"]:
                    findings.append(item(alert["riskdesc"], alert["alert"], site["@name"]))
    except (ValueError, TypeError, KeyError, OSError):
        return result
    result.update(status="ok", findings=findings)
    return result


def read(path):
    if path.is_file():
        try:
            return json.loads(path.read_text())
        except (ValueError, OSError):
            return {"status": "error", "invalid": True}
    return None


def md(value):
    return str(value).replace("\n", " ").replace("\r", " ").replace("|", "\\|").replace("<", "&lt;").replace(">", "&gt;")


def secret_review(finding):
    keys = ("commit", "location", "line", "title")
    entries = read(Path(__file__).with_name("reviewed-secrets.json"))
    for entry in entries or []:
        if all(finding.get(key) == entry[key] for key in keys):
            return entry["reason"]
    return None


def report(directory):
    commit = os.environ.get("AUDIT_SOURCE_SHA", os.environ.get("GITHUB_SHA", "execução local"))
    print(f"# Auditoria defensiva do Atlas DFE\n\nRevisão: `{md(commit)}`.\n")
    print("## Execução\n\n| Etapa | Estado |\n|---|---|")
    assessments = {}
    for tool in TOOLS:
        result = read(directory / f"{tool}.json")
        assessments[tool] = result
        if result is None:
            state = "Sem evidência de execução"
        elif result.get("invalid"):
            state = "Evidência ausente ou inválida no artefato"
        elif tool == "contracts":
            state = f'{sum(check["passed"] for check in result["checks"])}/{len(result["checks"])} verificações passaram'
        elif result["status"] != "ok":
            state = f'Falha da ferramenta (código {result["exit"]})'
        else:
            state = f'{len(result["findings"])} alertas'
            if tool == "gitleaks":
                state += f', {sum(bool(secret_review(row)) for row in result["findings"])} já triados'
            if result.get("parse_warnings"):
                state += f', {result["parse_warnings"]} avisos de análise'
        print(f"| {tool} | {state} |")

    print("\n## Achados da revisão de código\n\nAs severidades abaixo são estimativas baseadas no código. Não indicam comprometimento observado.\n")
    print("| Severidade | Achado e evidência | Correção sugerida |\n|---|---|---|")
    for finding in read(Path(__file__).with_name("source-findings.json")):
        location = f'{finding["path"]}#L{finding["line"]}'
        print(f'| {finding["severity"]} | **{finding["title"]}**. {finding["evidence"]} [Código](https://github.com/MagroNego/AtlasDFE/blob/74cca12519b6d598b0962bad86aaf3d6a9018cd6/{location}) | {finding["recommendation"]} |')

    print("\n## Verificações da API\n")
    checks = (assessments["contracts"] or {}).get("checks", [])
    if checks:
        print("| Controle | Esperado | Obtido |\n|---|---|---|")
        for check in checks:
            print(f'| {md(check["name"])} | {md(check["expected"])} | {md(check["actual"])} |')
    else:
        print("Nenhum resultado de execução disponível.")

    print("\n## Alertas automáticos para triagem\n")
    print("Os alertas de ferramenta precisam de validação humana. O ZAP observa respostas diretas do frontend HTTP interno e os testes de permissões usam a API HTTP interna. O HTTPS é coberto pelo smoke de produção separado.")
    print("\n| Ferramenta | Severidade informada | Regra ou CVE | Evidência |\n|---|---|---|---|")
    for tool, result in assessments.items():
        findings = (result or {}).get("findings", [])
        for row in findings[:100]:
            evidence = md(row["location"])
            if row.get("line"):
                evidence += f':{row["line"]}'
            if row.get("commit"):
                evidence += f' · revisão {md(row["commit"][:12])}'
            if row.get("version"):
                evidence += f' · atual {md(row["version"])}'
            if row.get("fixed"):
                evidence += f' · correção {md(row["fixed"])}'
            review = secret_review(row) if tool == "gitleaks" else None
            severity = "Falso positivo revisado" if review else md(row["severity"])
            if review:
                evidence += " · " + md(review)
            print(f'| {tool} | {severity} | {md(row["title"])} | {evidence} |')
        if len(findings) > 100:
            print(f"| {tool} | — | Outros {len(findings) - 100} alertas | Consulte o JSON filtrado. |")
    print("\n" + "\n".join(f"- **{tool}:** {value}" for tool, value in RECOMMEND.items()))
    triage = Path(__file__).with_name("initial-triage.md")
    if triage.is_file():
        print("\n" + triage.read_text().strip())
    print("\nAs verificações cobrem os controles e as rotas listados. A auditoria não envolve produção, serviços fiscais externos, exploração ativa nem dados reais.")


def gate(directory, tools):
    rejected = []
    for tool in tools:
        result = read(directory / f"{tool}.json") or {}
        unreviewed_secret = tool == "gitleaks" and any(
            not secret_review(row) for row in result.get("findings", [])
        )
        if result.get("status") != "ok" or unreviewed_secret:
            rejected.append(tool)
    if rejected:
        print("Revisão necessária para: " + ", ".join(rejected), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    if mode == "normalize":
        tool, code, path = args
        json.dump(normalize(tool, int(code), Path(path)), sys.stdout, ensure_ascii=False)
    elif mode == "report":
        report(Path(args[0]))
    elif mode == "gate":
        sys.exit(gate(Path(args[0]), args[1:]))
    else:
        sys.exit("Modo inválido")
