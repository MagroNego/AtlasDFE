using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Atlas.Infrastructure.Migrations;

[DbContext(typeof(AtlasDbContext))]
[Migration("20261204130000_EmissionIntegrations")]
public sealed class EmissionIntegrationsMigration : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE TABLE atlas_emissao_integracoes (
            cnpj varchar(14) NOT NULL,
            fonte text NOT NULL CHECK (fonte IN ('synchro','mastersaf','outra')),
            url text NOT NULL,
            autenticacao text NOT NULL CHECK (autenticacao IN ('bearer','api-key')),
            segredo bytea NOT NULL,
            automatica boolean NOT NULL,
            ultima_tentativa timestamptz,
            resultado jsonb,
            PRIMARY KEY(cnpj,fonte)
        );
        """);

    protected override void Down(MigrationBuilder migrationBuilder) =>
        migrationBuilder.Sql("DROP TABLE atlas_emissao_integracoes;");
}
