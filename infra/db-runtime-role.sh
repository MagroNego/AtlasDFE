#!/bin/sh
set -eu

PGPASSWORD=$(cat /run/secrets/atlas_db_password)
ATLAS_RUNTIME_PASSWORD=$(cat /run/secrets/atlas_runtime_db_password)
if [ "${#ATLAS_RUNTIME_PASSWORD}" -ne 64 ] || [ "$ATLAS_RUNTIME_PASSWORD" = "$PGPASSWORD" ]; then
    printf '%s\n' 'A senha do papel da API deve ter 64 dígitos hexadecimais e ser diferente da senha de migração.' >&2
    exit 1
fi
case $ATLAS_RUNTIME_PASSWORD in
    *[!0123456789abcdefABCDEF]*)
        printf '%s\n' 'Gere a senha do papel da API com openssl rand -hex 32.' >&2
        exit 1 ;;
esac
export PGPASSWORD ATLAS_RUNTIME_PASSWORD

psql -X -q --host=db --username=atlas --dbname=atlas --set=ON_ERROR_STOP=1 <<'SQL'
\getenv runtime_password ATLAS_RUNTIME_PASSWORD
BEGIN;
SELECT pg_advisory_xact_lock(718320, 1);
SELECT 'CREATE ROLE atlas_runtime' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'atlas_runtime') \gexec
ALTER ROLE atlas_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
SET LOCAL password_encryption = 'scram-sha-256';
ALTER ROLE atlas_runtime PASSWORD :'runtime_password';

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_auth_members WHERE member = 'atlas_runtime'::regrole) THEN
        RAISE EXCEPTION 'O papel atlas_runtime não pode pertencer a outros papéis.';
    END IF;
    IF EXISTS (SELECT FROM pg_database WHERE datname = current_database() AND datdba = 'atlas_runtime'::regrole)
       OR EXISTS (SELECT FROM pg_namespace WHERE nspowner = 'atlas_runtime'::regrole)
       OR EXISTS (SELECT FROM pg_class WHERE relowner = 'atlas_runtime'::regrole) THEN
        RAISE EXCEPTION 'O papel atlas_runtime não pode possuir objetos no banco.';
    END IF;
END $$;

REVOKE CREATE, TEMPORARY ON DATABASE atlas FROM atlas_runtime;
REVOKE TEMPORARY ON DATABASE atlas FROM PUBLIC;
GRANT CONNECT ON DATABASE atlas TO atlas_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, atlas_runtime;
GRANT USAGE ON SCHEMA public TO atlas_runtime;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM atlas_runtime;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM atlas_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO atlas_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO atlas_runtime;
REVOKE INSERT, UPDATE, DELETE ON TABLE public."__EFMigrationsHistory" FROM atlas_runtime;
REVOKE UPDATE, DELETE ON TABLE public.atlas_auditoria FROM atlas_runtime;
COMMIT;
SQL
