#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
mkdir -p audit-results
tmp=$(mktemp -d)
suffix=$(openssl rand -hex 5)
project=atlas-audit-$suffix
started=false
compose() {
  docker compose --env-file /dev/null -p "$project" -f docker-compose.yml -f compose.prd.yml -f "$tmp/isolation.yml" "$@"
}
cleanup() {
  if [[ $started == true ]]; then
    compose down --volumes --remove-orphans --rmi local >/dev/null || true
    docker image rm "atlas-dfe-api:$project" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT

export ATLAS_CNPJ=11222333000181 ATLAS_PRD_HOST=atlas-audit.test
subnet="10.247.$((16#${suffix:0:2}))"
export ATLAS_PRD_SUBNET=$subnet.0/24 ATLAS_PRD_PROXY_IP=$subnet.250
export ATLAS_DB_PASSWORD_FILE=$tmp/postgres-password ATLAS_PRD_TLS_CERT=$tmp/tls.crt ATLAS_PRD_TLS_KEY=$tmp/tls.key
export ATLAS_EMISSAO_API_ORIGEM_1= ATLAS_EMISSAO_API_ORIGEM_2= ATLAS_EMISSAO_API_ORIGEM_3=
export Bootstrap__Email=atlas-audit-admin@example.test
export Bootstrap__Password="Atlas!$(openssl rand -hex 20)"

openssl rand -hex 32 > "$ATLAS_DB_PASSWORD_FILE"
chmod 444 "$ATLAS_DB_PASSWORD_FILE"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=Atlas Audit Test CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -keyout "$tmp/ca.key" -out "$tmp/ca.crt" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$ATLAS_PRD_HOST" \
  -keyout "$ATLAS_PRD_TLS_KEY" -out "$tmp/tls.csr" 2>/dev/null
cat > "$tmp/tls.ext" <<TLS
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:$ATLAS_PRD_HOST
authorityKeyIdentifier=keyid,issuer
TLS
openssl x509 -req -in "$tmp/tls.csr" -CA "$tmp/ca.crt" -CAkey "$tmp/ca.key" \
  -CAcreateserial -days 1 -extfile "$tmp/tls.ext" -out "$ATLAS_PRD_TLS_CERT" 2>/dev/null
openssl verify -CAfile "$tmp/ca.crt" -purpose sslserver -verify_hostname "$ATLAS_PRD_HOST" \
  -x509_strict "$ATLAS_PRD_TLS_CERT" >/dev/null
chmod 444 "$tmp/ca.crt"

cat > "$tmp/isolation.yml" <<YAML
services:
  api:
    image: atlas-dfe-api:$project
    environment:
      Sefaz__ScheduleEnabled: "false"
      Atlas__SelfRegistration: "true"
  migrate:
    image: atlas-dfe-api:$project
  proxy:
    ports: !reset []
    networks:
      default:
        aliases: [atlas-audit.test]
networks:
  default:
    internal: true
YAML
compose config --format json | python3 -c '
import json, sys
c=json.load(sys.stdin)
assert c["networks"]["default"]["internal"] is True
assert all(not s.get("ports") for s in c["services"].values())
assert c["services"]["api"]["environment"]["Sefaz__ScheduleEnabled"] == "false"
'
docker pull python:3.13-slim
docker pull ghcr.io/zaproxy/zaproxy:2.17.0
compose pull db proxy
compose build api frontend
started=true
compose up --wait --wait-timeout 160 --no-build --pull never
compose run --rm --no-deps -T -e Bootstrap__Email -e Bootstrap__Password api --bootstrap-admin >/dev/null

mkdir "$tmp/zap"
cp infra/security/zap.yaml "$tmp/zap/plan.yaml"
chmod 777 "$tmp/zap"
chmod 644 "$tmp/zap/plan.yaml"
docker network inspect "${project}_default" --format '{{.Internal}}' | grep -qx true

test_rc=0
docker run --rm --network "${project}_default" --cap-drop ALL --security-opt no-new-privileges \
  --add-host "$ATLAS_PRD_HOST:$ATLAS_PRD_PROXY_IP" \
  -v "$PWD/infra/security/contracts.py:/audit/contracts.py:ro" \
  -v "$PWD/tests/fixtures/nfe-emissao-ficticia.xml:/audit/nfe.xml:ro" \
  -v "$tmp/ca.crt:/audit/ca.crt:ro" \
  -e Bootstrap__Email -e Bootstrap__Password python:3.13-slim \
  python /audit/contracts.py > audit-results/contracts.json || test_rc=$?

zap_rc=0
docker run --rm --network "${project}_default" --cap-drop ALL --security-opt no-new-privileges \
  -v "$tmp/zap:/zap/wrk" ghcr.io/zaproxy/zaproxy:2.17.0 zap.sh -cmd -autorun /zap/wrk/plan.yaml \
  > "$tmp/zap.log" 2>&1 || zap_rc=$?
python3 infra/security/report.py normalize zap "$zap_rc" "$tmp/zap/zap.json" > audit-results/zap.json
python3 infra/security/report.py gate audit-results contracts zap
exit "$test_rc"
