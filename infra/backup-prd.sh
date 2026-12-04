#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

if [[ $# -lt 2 || $# -gt 3 ]]; then
  fail "Uso: bash infra/backup-prd.sh backup PASTA [PROJETO] ou restore PASTA PROJETO_NOVO"
fi

action=$1
backup_dir=$2
production_project=atlas-dfe-prd
project=${3:-$production_project}
[[ $project =~ ^[a-z0-9][a-z0-9_-]*$ ]] || fail "Nome de projeto Compose inválido."
[[ -f docker-compose.yml && -f compose.prd.yml ]] || fail "Execute na raiz do Atlas."

compose() {
  docker compose -p "$project" -f docker-compose.yml -f compose.prd.yml "$@"
}

checksums() (
  cd -- "$1"
  sha256sum atlas.dump atlas-keys.tar
)

case "$action" in
  backup)
    [[ ! -e "$backup_dir" && ! -L "$backup_dir" ]] || fail "A pasta de destino já existe."
    parent=$(dirname -- "$backup_dir")
    mkdir -p -- "$parent"
    staging=$(mktemp -d -- "$parent/.atlas-backup.XXXXXX")
    trap 'rm -rf -- "$staging"' EXIT
    compose exec -T db pg_dump --username=atlas --dbname=atlas --format=custom > "$staging/atlas.dump"
    compose exec -T db pg_restore --list < "$staging/atlas.dump" > /dev/null
    compose exec -T api tar -cf - -C /var/lib/atlas/keys . > "$staging/atlas-keys.tar"
    tar -tf "$staging/atlas-keys.tar" > /dev/null
    checksums "$staging" > "$staging/SHA256SUMS"
    mv -Tn -- "$staging" "$backup_dir"
    [[ ! -d "$staging" ]] || fail "A pasta de destino já existe."
    printf 'Backup concluído em %s\n' "$backup_dir"
    ;;
  restore)
    [[ $# -eq 3 && $project != "$production_project" ]] || fail "Informe um projeto Compose novo para restaurar."
    expected=$(checksums "$backup_dir")
    [[ "$expected" == "$(cat -- "$backup_dir/SHA256SUMS")" ]] || fail "Falha na verificação da integridade do backup."
    tar -tf "$backup_dir/atlas-keys.tar" > /dev/null
    containers=$(compose ps --all --quiet)
    volumes=$(docker volume ls --quiet)
    if [[ -n "$containers" ]] || grep -Fxq -e "${project}_database" -e "${project}_keys" <<< "$volumes"; then
      fail "O projeto de destino já contém containers ou volumes. Escolha outro nome."
    fi
    compose build api
    compose up -d --wait db
    compose exec -T db pg_restore --username=atlas --dbname=atlas --single-transaction --no-owner --no-acl < "$backup_dir/atlas.dump"
    compose run --rm --no-deps -T --entrypoint /bin/sh api -ec '
      test -z "$(ls -A /var/lib/atlas/keys)"
      tar -xmf - -C /var/lib/atlas/keys
    ' < "$backup_dir/atlas-keys.tar"
    printf 'Banco e chaves restaurados no projeto %s. Apenas o banco está em execução.\n' "$project"
    ;;
  *)
    fail "Operação inválida. Use backup ou restore."
    ;;
esac
