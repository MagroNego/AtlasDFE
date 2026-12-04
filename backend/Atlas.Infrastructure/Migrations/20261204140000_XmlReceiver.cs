using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Atlas.Infrastructure.Migrations;

[DbContext(typeof(AtlasDbContext))]
[Migration("20261204140000_XmlReceiver")]
public sealed class XmlReceiverMigration : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE TABLE atlas_receptor_credenciais (
            cnpj varchar(14) NOT NULL,
            fluxo text NOT NULL CHECK (fluxo IN ('emissao', 'recebimento')),
            hash bytea NOT NULL CHECK (octet_length(hash)=32),
            PRIMARY KEY(cnpj,fluxo)
        );

        CREATE TABLE atlas_receptor_notas (
            cnpj varchar(14) NOT NULL,
            fluxo text NOT NULL CHECK (fluxo IN ('emissao', 'recebimento')),
            chave varchar(44) NOT NULL,
            numero integer NOT NULL,
            serie integer NOT NULL,
            emissao date NOT NULL,
            emitente_cnpj varchar(14) NOT NULL,
            emitente text NOT NULL,
            destinatario text NOT NULL,
            valor numeric NOT NULL,
            recebido_em timestamptz NOT NULL DEFAULT now(),
            hash text NOT NULL,
            xml bytea NOT NULL,
            PRIMARY KEY(cnpj,fluxo,chave)
        );
        CREATE INDEX ON atlas_receptor_notas(cnpj,fluxo,recebido_em DESC,chave DESC);
        """);

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        DROP TABLE atlas_receptor_notas;
        DROP TABLE atlas_receptor_credenciais;
        """);
}
