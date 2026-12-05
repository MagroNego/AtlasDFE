using Atlas.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Diagnostics.HealthChecks;

internal sealed class DatabaseReadiness(AtlasDbContext db, IConfiguration configuration) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken token)
    {
        var pending = await db.Database.GetPendingMigrationsAsync(token);
        if (pending.Any())
            return HealthCheckResult.Unhealthy("O PostgreSQL tem migrações pendentes.");
        if (configuration.GetValue<bool>("Database:RequireRestrictedRole"))
        {
            bool restricted = await db.Database.SqlQueryRaw<bool>("""
                SELECT (NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
                    AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
                    AND NOT has_database_privilege(current_user, current_database(), 'TEMPORARY')
                    AND NOT has_table_privilege(current_user, 'public."__EFMigrationsHistory"', 'UPDATE'))
                    AS "Value"
                FROM pg_roles WHERE rolname = current_user
                """).SingleAsync(token);
            if (!restricted)
                return HealthCheckResult.Unhealthy("A API requer um papel PostgreSQL sem privilégios de migração.");
        }
        return HealthCheckResult.Healthy();
    }
}
