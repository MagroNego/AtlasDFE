#!/usr/bin/env bash
set -euo pipefail
umask 077

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
suffix=$(openssl rand -hex 6)
project=atlas-dfe-smoke-$suffix
temp=$(mktemp -d)
image=atlas-dfe-api:$project
started=false
files=(--env-file /dev/null -p "$project" -f docker-compose.yml -f compose.prd.yml)

compose() {
  docker compose "${files[@]}" -f "$temp/smoke.yml" "$@"
}

cleanup() {
  local status=$?
  if [[ $started == true ]]; then
    if (( status != 0 )); then
      compose ps --all || true
      compose logs --no-color --tail 100 || true
    fi
    if ! compose down --volumes --remove-orphans --rmi local && (( status == 0 )); then
      status=1
    fi
    docker image rm "$image" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$temp"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

subnet="10.246.$((16#${suffix:0:2}))"
export ATLAS_CNPJ=11222333000181 ATLAS_PRD_HOST=atlas.test
export ATLAS_PRD_BIND_IP=127.0.0.1 ATLAS_PRD_SUBNET=$subnet.0/24 ATLAS_PRD_PROXY_IP=$subnet.250
export ATLAS_DB_PASSWORD_FILE=$temp/postgres-password ATLAS_PRD_TLS_CERT=$temp/tls.crt ATLAS_PRD_TLS_KEY=$temp/tls.key
export ATLAS_RUNTIME_DB_PASSWORD_FILE=$temp/postgres-runtime-password
export ATLAS_EMISSAO_API_ORIGEM_1= ATLAS_EMISSAO_API_ORIGEM_2= ATLAS_EMISSAO_API_ORIGEM_3=
openssl rand -hex 32 > "$ATLAS_DB_PASSWORD_FILE"
openssl rand -hex 32 > "$ATLAS_RUNTIME_DB_PASSWORD_FILE"
# A API e o PostgreSQL leem o arquivo com usuários do contêiner.
chmod 444 "$ATLAS_DB_PASSWORD_FILE" "$ATLAS_RUNTIME_DB_PASSWORD_FILE"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=$ATLAS_PRD_HOST" \
  -addext "subjectAltName=DNS:$ATLAS_PRD_HOST" -keyout "$ATLAS_PRD_TLS_KEY" -out "$ATLAS_PRD_TLS_CERT" \
  2>/dev/null

docker compose "${files[@]}" config --format json > "$temp/config.json"
python3 - "$temp/config.json" <<'PY'
import json
import sys

with open(sys.argv[1]) as config:
    services = json.load(config)["services"]
published = {name: service["ports"] for name, service in services.items() if service.get("ports")}
assert set(published) == {"proxy"}, published
(https,) = published["proxy"]
assert (https["host_ip"], str(https["published"]), https["target"], https["protocol"]) == ("127.0.0.1", "443", 443, "tcp")
assert services["api"]["environment"]["ASPNETCORE_ENVIRONMENT"] == "Production"
assert services["api"]["environment"]["Atlas__TrustedProxy"] == services["proxy"]["networks"]["default"]["ipv4_address"]
assert services["api"]["environment"]["Database__Username"] == "atlas_runtime"
assert {s["source"] for s in services["api"]["secrets"]} == {"atlas_runtime_db_password"}
assert {s["source"] for s in services["migrate"]["secrets"]} == {"atlas_db_password"}
assert services["api"]["depends_on"]["db-permissions"]["condition"] == "service_completed_successfully"
PY

cat > "$temp/smoke.yml" <<EOF
services:
  api:
    image: $image
  migrate:
    image: $image
  proxy:
    ports: !override ["127.0.0.1::443"]
EOF

started=true
compose build api frontend
compose up --wait --wait-timeout 120 --no-build
compose exec -T api dotnet Atlas.Api.dll --check-ready
compose run --rm --no-deps -T --entrypoint /bin/sh db-permissions -ec '
  export PGPASSWORD=$(cat /run/secrets/atlas_runtime_db_password)
  probe=$(psql -XqAt -h db -U atlas_runtime -d atlas -c "
    SELECT current_user = '\''atlas_runtime'\''
      AND NOT has_schema_privilege(current_user, '\''public'\'', '\''CREATE'\'')
      AND NOT has_database_privilege(current_user, current_database(), '\''TEMP'\'')
      AND has_table_privilege(current_user, '\''public.atlas_auditoria'\'', '\''INSERT'\'')
      AND NOT has_table_privilege(current_user, '\''public.atlas_auditoria'\'', '\''UPDATE'\'')
      AND NOT has_table_privilege(current_user, '\''public.atlas_auditoria'\'', '\''DELETE'\'');
  ")
  test "$probe" = t
' > /dev/null
binding=$(compose port proxy 443)
port=${binding##*:}
[[ $binding == 127.0.0.1:* && $port =~ ^[0-9]+$ ]]
origin=https://$ATLAS_PRD_HOST:$port
cookies=$temp/cookies

client() {
  curl --silent --show-error --noproxy '*' --cacert "$ATLAS_PRD_TLS_CERT" --max-time 10 \
    --resolve "$ATLAS_PRD_HOST:$port:127.0.0.1" --cookie "$cookies" --cookie-jar "$cookies" "$@"
}

expect_status() {
  local expected=$1 actual
  shift
  actual=$(client --output /dev/null --write-out '%{http_code}' "$@")
  if [[ $actual != "$expected" ]]; then
    printf '%s devolveu HTTP %s. Esperado %s.\n' "${@: -1}" "$actual" "$expected" >&2
    return 1
  fi
}

client --fail --retry 8 --retry-all-errors --retry-delay 1 --dump-header "$temp/home.headers" --output "$temp/home.html" "$origin/"
client --fail --dump-header "$temp/emissao.headers" --output "$temp/emissao.html" "$origin/emissao"
python3 infra/security/check-csp.py "$temp/home" "$temp/emissao"
expect_status 401 "$origin/api/admin/contas"
client --fail --dump-header "$temp/headers" --output "$temp/session.json" "$origin/api/sessao"
grep -iq '^Strict-Transport-Security:' "$temp/headers"
token=$(python3 -c 'import json, sys; print(json.load(sys.stdin)["token"])' < "$temp/session.json")
test -n "$token"

Bootstrap__Email=atlas-smoke@example.test
Bootstrap__Password="Smoke!$(openssl rand -hex 16)"
export Bootstrap__Email Bootstrap__Password
compose run --rm --no-deps -T -e Bootstrap__Email -e Bootstrap__Password api --bootstrap-admin
python3 -c 'import json, os; print(json.dumps({"email": os.environ["Bootstrap__Email"], "senha": os.environ["Bootstrap__Password"]}))' > "$temp/login.json"
expect_status 204 --dump-header "$temp/login.headers" \
  --header 'Content-Type: application/json' --header "X-CSRF-TOKEN: $token" \
  --data-binary "@$temp/login.json" "$origin/api/login"
session_cookie=$(grep -im1 '^Set-Cookie: Atlas.Session=' "$temp/login.headers")
[[ ${session_cookie,,} == *'; secure'* && ${session_cookie,,} == *'; httponly'* ]]
client --fail --output "$temp/accounts.json" "$origin/api/admin/contas"
python3 -c 'import json, os, sys; assert any(a["email"] == os.environ["Bootstrap__Email"] and a["admin"] for a in json.load(sys.stdin))' < "$temp/accounts.json"
printf '%s\n' "Atlas PRD validado: prontidão, frontend, HTTPS e login administrativo."
