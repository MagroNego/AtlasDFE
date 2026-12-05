using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using Atlas.Domain;
using Atlas.Infrastructure;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.EntityFrameworkCore;

internal static class XmlReceiverEndpoints
{
    public static void MapXmlReceiver(this WebApplication app, string cnpj)
    {
        app.MapPost("/api/receptor-xml/{fluxo}", ReceiveAsync).AllowAnonymous()
            .RequireRateLimiting("receptor-xml");

        var inbox = app.MapGroup("/api/caixa-xml/{fluxo}").RequireAuthorization(Administration.Export);
        inbox.MapGet("", async (string fluxo, string? busca, int? pagina, XmlReceiverStore store, CancellationToken token) =>
        {
            if (!ValidFlow(fluxo)) return Results.NotFound();
            int page = pagina ?? 1;
            var filter = IdentificadorNota.Parse(busca?.Trim());
            if (page is < 1 or > 10000 || (!string.IsNullOrWhiteSpace(busca) && filter is null))
                return Error("Informe uma chave de NF-e, um número de nota ou uma página válida.", 400);

            var notes = await store.ListAsync(fluxo, filter?.Chave, filter?.Numero, page, token);
            return Results.Ok(new { notas = notes.Take(XmlReceiverStore.PageSize), mais = notes.Count > XmlReceiverStore.PageSize });
        });
        inbox.MapGet("/{chave}/arquivo", async (string fluxo, string chave, HttpContext http,
            XmlReceiverStore store, CancellationToken token) =>
        {
            if (!ValidFlow(fluxo) || IdentificadorNota.Parse(chave)?.Chave != chave) return Results.NotFound();
            byte[]? xml = await store.DownloadAsync(fluxo, chave, token);
            if (xml is null) return Results.NotFound();
            http.Response.Headers.XContentTypeOptions = "nosniff";
            return Results.File(xml, "application/xml", $"{chave}.xml");
        });

        var settings = app.MapGroup("/api/admin/receptor-xml/{fluxo}/credencial")
            .RequireAuthorization(policy => policy.RequireRole(Administration.Role));
        settings.MapGet("", async (string fluxo, XmlReceiverStore store, CancellationToken token) =>
            ValidFlow(fluxo) ? Results.Ok(new { ativa = await store.HasCredentialAsync(fluxo, token) }) : Results.NotFound());
        settings.MapPost("", async (string fluxo, HttpContext http, IAntiforgery csrf, AtlasDbContext db, CancellationToken token) =>
        {
            if (!ValidFlow(fluxo)) return Results.NotFound();
            if (!await DownloadEndpoints.ValidCsrf(http, csrf)) return DownloadEndpoints.SessionError();
            string key = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            var hash = Digest(key);
            await using var tx = await db.Database.BeginTransactionAsync(token);
            await db.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO atlas_receptor_credenciais(cnpj,fluxo,hash) VALUES ({cnpj},{fluxo},{hash})
                ON CONFLICT (cnpj,fluxo) DO UPDATE SET hash=excluded.hash
                """, token);
            await Administration.AuditAsync(db, cnpj, http.User.Identity!.Name!, "receptor_xml.credencial", fluxo, token);
            await tx.CommitAsync(token);
            return Results.Ok(new { chave = key });
        });
        settings.MapDelete("", async (string fluxo, HttpContext http, IAntiforgery csrf, AtlasDbContext db, CancellationToken token) =>
        {
            if (!ValidFlow(fluxo)) return Results.NotFound();
            if (!await DownloadEndpoints.ValidCsrf(http, csrf)) return DownloadEndpoints.SessionError();
            await using var tx = await db.Database.BeginTransactionAsync(token);
            int count = await db.Database.ExecuteSqlInterpolatedAsync(
                $"DELETE FROM atlas_receptor_credenciais WHERE cnpj={cnpj} AND fluxo={fluxo}", token);
            if (count > 0)
                await Administration.AuditAsync(db, cnpj, http.User.Identity!.Name!, "receptor_xml.revogar", fluxo, token);
            await tx.CommitAsync(token);
            return Results.NoContent();
        });
    }

    private static async Task<IResult> ReceiveAsync(string fluxo, HttpContext http, XmlReceiverStore store, CancellationToken token)
    {
        if (!ValidFlow(fluxo)) return Results.NotFound();
        if (!AuthenticationHeaderValue.TryParse(http.Request.Headers.Authorization, out var authorization)
            || !string.Equals(authorization.Scheme, "Bearer", StringComparison.OrdinalIgnoreCase)
            || authorization.Parameter is not { Length: 64 } key || !key.All(char.IsAsciiHexDigit)
            || !await store.AuthorizeAsync(fluxo, Digest(key), token))
            return Results.Unauthorized();

        if (!MediaTypeHeaderValue.TryParse(http.Request.ContentType, out var type)
            || type.MediaType?.ToLowerInvariant() is not ("application/xml" or "text/xml"))
            return Error("Envie um XML com Content-Type application/xml ou text/xml.", 415);

        if (http.Request.ContentLength > EmissionStore.MaxXml)
            return Error("O XML excede 8 MiB.", 413);
        if (http.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit)
            limit.MaxRequestBodySize = Math.Min(limit.MaxRequestBodySize ?? long.MaxValue, EmissionStore.MaxXml);

        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(30));
            using var body = new MemoryStream();
            byte[] buffer = new byte[64 * 1024];
            for (int read; (read = await http.Request.Body.ReadAsync(buffer, timeout.Token)) > 0;)
            {
                if (body.Length + read > EmissionStore.MaxXml) return Error("O XML excede 8 MiB.", 413);
                body.Write(buffer, 0, read);
            }
            var receipt = await store.SaveAsync(fluxo, body.ToArray(), token);
            return receipt.Situacao switch
            {
                "recebido" => Results.Json(receipt, statusCode: 201),
                "duplicado" => Results.Ok(receipt),
                _ => Error("Já existe um documento diferente com essa chave na Caixa XML ou na Emissão.", 409),
            };
        }
        catch (InvalidDataException error) { return Error(error.Message, 422); }
        catch (BadHttpRequestException error) { return Error("Não foi possível ler o corpo do XML.", error.StatusCode); }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            return Error("O tempo de envio do XML foi excedido.", 408);
        }
    }

    private static bool ValidFlow(string flow) => flow is "emissao" or "recebimento";
    private static byte[] Digest(string key) => SHA256.HashData(Encoding.ASCII.GetBytes(key));
    private static IResult Error(string error, int code) => Results.Json(new { erro = error }, statusCode: code);
}
