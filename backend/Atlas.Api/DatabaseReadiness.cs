using Atlas.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Diagnostics.HealthChecks;

internal sealed class DatabaseReadiness(AtlasDbContext db) : IHealthCheck
{
    public async Task<HealthCheckResult> CheckHealthAsync(HealthCheckContext context, CancellationToken token)
    {
        var pending = await db.Database.GetPendingMigrationsAsync(token);
        return pending.Any()
            ? HealthCheckResult.Unhealthy("O PostgreSQL tem migrações pendentes.")
            : HealthCheckResult.Healthy();
    }
}
