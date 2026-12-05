#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
mkdir -p audit-results
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

rc=0
docker run --rm --network none \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0=/repo \
  -v "$PWD:/repo:ro" -v "$tmp:/out" ghcr.io/gitleaks/gitleaks:v8.30.0 git \
  --redact=100 --no-banner --exit-code=10 --report-format=json --report-path=/out/gitleaks.json \
  --log-opts=--all /repo > "$tmp/gitleaks.log" 2>&1 || rc=$?
python3 infra/security/report.py normalize gitleaks "$rc" "$tmp/gitleaks.json" > audit-results/gitleaks.json

rc=0
docker run --rm -v "$PWD:/src:ro" -v "$tmp:/out" semgrep/semgrep:1.146.0 \
  semgrep scan --config p/default --metrics=off --disable-version-check --json --output /out/semgrep.json /src \
  > "$tmp/semgrep.log" 2>&1 || rc=$?
python3 infra/security/report.py normalize semgrep "$rc" "$tmp/semgrep.json" > audit-results/semgrep.json

rc=0
docker run --rm -v "$PWD:/src:ro" -v "$tmp:/out" ghcr.io/aquasecurity/trivy:0.74.0 \
  fs --scanners vuln --format json --output /out/trivy.json --timeout 8m /src > "$tmp/trivy.log" 2>&1 || rc=$?
python3 infra/security/report.py normalize trivy "$rc" "$tmp/trivy.json" > audit-results/trivy.json

python3 infra/security/report.py gate audit-results gitleaks semgrep trivy
