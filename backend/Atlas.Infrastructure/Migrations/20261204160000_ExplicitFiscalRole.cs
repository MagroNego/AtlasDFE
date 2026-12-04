using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace Atlas.Infrastructure.Migrations;

[DbContext(typeof(AtlasDbContext))]
[Migration("20261204160000_ExplicitFiscalRole")]
public sealed class ExplicitFiscalRole : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        SELECT pg_advisory_xact_lock(718320, 0);

        INSERT INTO "AspNetRoles" ("Id", "Name", "NormalizedName", "ConcurrencyStamp")
        VALUES (gen_random_uuid()::text, 'Fiscal', 'FISCAL', gen_random_uuid()::text)
        ON CONFLICT ("NormalizedName") DO NOTHING;

        INSERT INTO "AspNetUserRoles" ("UserId", "RoleId")
        SELECT u."Id", f."Id"
        FROM "AspNetUsers" u
        CROSS JOIN "AspNetRoles" f
        WHERE f."NormalizedName" = 'FISCAL'
          AND NOT EXISTS (
              SELECT 1 FROM "AspNetUserRoles" ur
              JOIN "AspNetRoles" r ON r."Id" = ur."RoleId"
              WHERE ur."UserId" = u."Id"
                AND r."Name" IN ('Administrador', 'Consulta', 'Fiscal')
          )
        ON CONFLICT DO NOTHING;
        """);

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        // Preserve perfis válidos atribuídos após a migração.
    }
}
