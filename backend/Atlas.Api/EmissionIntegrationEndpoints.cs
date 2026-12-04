using Microsoft.AspNetCore.Antiforgery;

internal static class EmissionIntegrationEndpoints
{
    internal static void MapEmissionIntegrations(this WebApplication app)
    {
        var group = app.MapGroup("/api/emissao/integracoes")
            .RequireAuthorization(policy => policy.RequireRole(Administration.Role));

        group.MapGet("", async (EmissionIntegration integration, CancellationToken token) =>
            Results.Ok(new { fontes = await integration.ListAsync(token), origens = integration.AllowedOrigins }));

        group.MapPut("/{fonte}", async (string fonte, EmissionIntegration.Settings form,
            HttpContext http, IAntiforgery csrf, EmissionIntegration integration, CancellationToken token) =>
        {
            if (!await DownloadEndpoints.ValidCsrf(http, csrf)) return DownloadEndpoints.SessionError();
            if (!EmissionIntegration.ValidSource(fonte)) return Results.NotFound();
            try
            {
                await integration.SaveAsync(fonte, form, token);
                return Results.NoContent();
            }
            catch (InvalidDataException error) { return Results.BadRequest(new { erro = error.Message }); }
            catch (EmissionIntegration.IntegrationBusyException) { return Busy(); }
        });

        group.MapPost("/{fonte}/sincronizar", async (string fonte, HttpContext http, IAntiforgery csrf,
            EmissionIntegration integration, CancellationToken token) =>
        {
            if (!await DownloadEndpoints.ValidCsrf(http, csrf)) return DownloadEndpoints.SessionError();
            if (!EmissionIntegration.ValidSource(fonte)) return Results.NotFound();
            try
            {
                var result = await integration.RunAsync(fonte, http.User.Identity!.Name!, automatic: false, token);
                return result is null ? Results.NotFound(new { erro = "Salve o endpoint e a chave antes de sincronizar." }) : Results.Ok(result);
            }
            catch (EmissionIntegration.IntegrationBusyException) { return Busy(); }
        }).RequireRateLimiting("sincronizar-emissao");

        static IResult Busy() => Results.Conflict(new { erro = "Já há uma sincronização em andamento para essa origem." });
    }
}

internal sealed class EmissionIntegrationWorker(EmissionIntegration integration, ILogger<EmissionIntegrationWorker> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(1));
        do
        {
            try
            {
                foreach (var source in await integration.ListAsync(token))
                {
                    if (source.Automatica && !(source.UltimaTentativa > DateTimeOffset.UtcNow - EmissionIntegration.Interval))
                        await integration.RunAsync(source.Fonte, $"API de emissão ({source.Fonte})", automatic: true, token);
                }
            }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { return; }
            catch (Exception error)
            {
                log.LogWarning("Falha na sincronização de Emissão ({Tipo}).", error.GetType().Name);
            }
        }
        while (await timer.WaitForNextTickAsync(token));
    }
}
