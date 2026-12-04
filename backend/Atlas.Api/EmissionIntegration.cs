using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using Atlas.Infrastructure;
using Microsoft.AspNetCore.DataProtection;
using Npgsql;

internal sealed class EmissionIntegration(string connection, string cnpj, IConfiguration configuration,
    IDataProtectionProvider protection) : IDisposable
{
    internal static readonly TimeSpan Interval = TimeSpan.FromMinutes(15);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly HttpClient client = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        ConnectTimeout = TimeSpan.FromSeconds(10),
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
    });

    internal static bool ValidSource(string source) => source is "synchro" or "mastersaf" or "outra";

    internal string[] AllowedOrigins => configuration.GetSection("EmissaoApi:Origens")
        .GetChildren().Select(setting => setting.Value)
        .OfType<string>().Select(ParseEndpoint)
        .OfType<Uri>().Where(uri => uri.PathAndQuery == "/")
        .Select(Origin).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();

    internal async Task<List<Source>> ListAsync(CancellationToken token)
    {
        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(token);
        await using var command = new NpgsqlCommand("""
            SELECT fonte,url,autenticacao,automatica,ultima_tentativa,resultado::text
            FROM atlas_emissao_integracoes WHERE cnpj=$1 ORDER BY fonte
            """, db);
        command.Parameters.AddWithValue(cnpj);
        await using var rows = await command.ExecuteReaderAsync(token);
        var sources = new List<Source>();
        while (await rows.ReadAsync(token))
            sources.Add(new(rows.GetString(0), rows.GetString(1), rows.GetString(2), rows.GetBoolean(3),
                rows.IsDBNull(4) ? null : rows.GetFieldValue<DateTimeOffset>(4),
                rows.IsDBNull(5) ? null : JsonSerializer.Deserialize<RunResult>(rows.GetString(5), Json)));
        return sources;
    }

    internal async Task SaveAsync(string source, Settings input, CancellationToken token)
    {
        var uri = Endpoint(input.Url);
        if (input.Autenticacao is not ("bearer" or "api-key"))
            throw new InvalidDataException("Escolha Bearer ou X-API-Key.");
        string key = input.Chave?.Trim() ?? "";
        if (key.Length > 2048 || key.Any(ch => ch is < '!' or > '~'))
            throw new InvalidDataException("Informe uma chave de API válida de até 2.048 caracteres.");

        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(token);
        if (!await LockAsync(db, tx, source, token))
            throw new IntegrationBusyException();

        var saved = await ReadAsync(db, tx, source, token);
        if (key.Length == 0 && (saved is null || Origin(new Uri(saved.Url)) != Origin(uri) || saved.Auth != input.Autenticacao))
            throw new InvalidDataException("Informe a chave da API ao cadastrar ou trocar o servidor ou a autenticação.");

        byte[] secret = key.Length > 0
            ? System.Text.Encoding.UTF8.GetBytes(Protector(source).Protect(key))
            : saved!.Secret;
        bool changed = saved is null || saved.Url != uri.AbsoluteUri || saved.Auth != input.Autenticacao
            || saved.Automatic != input.Automatica || key.Length > 0;
        await using var command = new NpgsqlCommand("""
            INSERT INTO atlas_emissao_integracoes(cnpj,fonte,url,autenticacao,segredo,automatica)
            VALUES ($1,$2,$3,$4,$5,$6)
            ON CONFLICT(cnpj,fonte) DO UPDATE SET url=excluded.url, autenticacao=excluded.autenticacao,
                segredo=excluded.segredo, automatica=excluded.automatica,
                ultima_tentativa=CASE WHEN $7 THEN NULL ELSE atlas_emissao_integracoes.ultima_tentativa END,
                resultado=CASE WHEN $7 THEN NULL ELSE atlas_emissao_integracoes.resultado END
            """, db, tx);
        foreach (object value in new object[] { cnpj, source, uri.AbsoluteUri, input.Autenticacao, secret, input.Automatica, changed })
            command.Parameters.AddWithValue(value);
        await command.ExecuteNonQueryAsync(token);
        await tx.CommitAsync(token);
    }

    internal async Task<RunResult?> RunAsync(string source, string actor, bool automatic, CancellationToken token)
    {
        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(token);
        if (!await LockAsync(db, tx, source, token))
        {
            if (automatic) return null;
            throw new IntegrationBusyException();
        }

        var saved = await ReadAsync(db, tx, source, token);
        if (saved is null || (automatic && (!saved.Automatic || saved.Last > DateTimeOffset.UtcNow - Interval)))
            return null;

        RunResult result;
        try
        {
            var uri = Endpoint(saved.Url);
            string key = Protector(source).Unprotect(System.Text.Encoding.UTF8.GetString(saved.Secret));
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(90));
            result = await ImportAsync(uri, saved.Auth, key, actor, timeout.Token);
        }
        catch (InvalidDataException error) { result = new(error.Message); }
        catch (CryptographicException) { result = new("Cadastre novamente a chave da API."); }
        catch (HttpRequestException) { result = new("Não foi possível conectar ao endpoint HTTPS."); }
        catch (IOException) { result = new("A transferência do arquivo foi interrompida."); }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            result = new("A sincronização excedeu o tempo limite.");
        }

        await using var command = new NpgsqlCommand("""
            UPDATE atlas_emissao_integracoes SET ultima_tentativa=now(),resultado=CAST($3 AS jsonb)
            WHERE cnpj=$1 AND fonte=$2
            """, db, tx);
        command.Parameters.AddWithValue(cnpj);
        command.Parameters.AddWithValue(source);
        command.Parameters.AddWithValue(JsonSerializer.Serialize(result, Json));
        await command.ExecuteNonQueryAsync(token);
        await tx.CommitAsync(token);
        return result;
    }

    private async Task<RunResult> ImportAsync(Uri uri, string auth, string key, string actor, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.Accept.ParseAdd("application/xml, text/xml, application/zip, application/octet-stream");
        if (auth == "bearer") request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", key);
        else request.Headers.Add("X-API-Key", key);

        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        if (response.StatusCode == HttpStatusCode.NoContent) return new(null);
        if (!response.IsSuccessStatusCode)
            return new($"O endpoint retornou HTTP {(int)response.StatusCode}. Confira a URL e a chave da API.");
        if (response.StatusCode != HttpStatusCode.OK)
            return new("O endpoint deve retornar HTTP 200 com um arquivo completo ou HTTP 204.");
        if (response.Content.Headers.ContentLength > EmissionStore.MaxBatch)
            return new("O arquivo excede 64 MiB.");

        using var buffer = new MemoryStream();
        await using var stream = await response.Content.ReadAsStreamAsync(token);
        byte[] chunk = new byte[64 * 1024];
        for (int read; (read = await stream.ReadAsync(chunk, token)) > 0;)
        {
            if (buffer.Length + read > EmissionStore.MaxBatch) return new("O arquivo excede 64 MiB.");
            buffer.Write(chunk, 0, read);
        }
        bool zip = buffer.Length >= 4 && buffer.GetBuffer().AsSpan(0, 2).SequenceEqual("PK"u8);
        string? type = response.Content.Headers.ContentType?.MediaType?.ToLowerInvariant();
        if (!zip && type is not ("application/xml" or "text/xml" or "application/octet-stream"))
            return new("O endpoint deve entregar o XML ou ZIP diretamente.");
        buffer.Position = 0;
        var result = await new EmissionStore(connection).ImportLoggedAsync(cnpj,
            [(zip ? "api.zip" : "api.xml", buffer)], actor, token, onlyNotes: true);
        return new(result.Erros == 0 ? null : "Lote revertido. Confira o histórico de importações.",
            result.Id, result.Notas, result.Duplicatas, result.Erros);
    }

    private IDataProtector Protector(string source) => protection.CreateProtector("AtlasDFE.EmissaoApi.v1", cnpj, source);

    private static Uri? ParseEndpoint(string? url) => url is { Length: <= 2048 } &&
        Uri.TryCreate(url.Trim(), UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps &&
        uri.Host.Length > 0 && uri.UserInfo.Length == 0 && uri.Fragment.Length == 0 ? uri : null;

    private static string Origin(Uri uri) => uri.GetLeftPart(UriPartial.Authority);

    private Uri Endpoint(string? value)
    {
        var uri = ParseEndpoint(value) ?? throw new InvalidDataException("Informe uma URL HTTPS, sem usuário, senha ou fragmento.");
        if (!AllowedOrigins.Contains(Origin(uri), StringComparer.OrdinalIgnoreCase))
            throw new InvalidDataException("A origem HTTPS ainda não está autorizada na configuração do Atlas.");
        return uri;
    }

    private async Task<bool> LockAsync(NpgsqlConnection db, NpgsqlTransaction tx, string source, CancellationToken token)
    {
        await using var command = new NpgsqlCommand("SELECT pg_try_advisory_xact_lock(718324, hashtext($1))", db, tx);
        command.Parameters.AddWithValue(cnpj + ":" + source);
        return (bool?)await command.ExecuteScalarAsync(token) == true;
    }

    private async Task<Stored?> ReadAsync(NpgsqlConnection db, NpgsqlTransaction tx, string source, CancellationToken token)
    {
        await using var command = new NpgsqlCommand("""
            SELECT url,autenticacao,segredo,automatica,ultima_tentativa
            FROM atlas_emissao_integracoes WHERE cnpj=$1 AND fonte=$2
            """, db, tx);
        command.Parameters.AddWithValue(cnpj);
        command.Parameters.AddWithValue(source);
        await using var rows = await command.ExecuteReaderAsync(token);
        return await rows.ReadAsync(token) ? new(rows.GetString(0), rows.GetString(1), rows.GetFieldValue<byte[]>(2),
            rows.GetBoolean(3), rows.IsDBNull(4) ? null : rows.GetFieldValue<DateTimeOffset>(4)) : null;
    }

    public void Dispose() => client.Dispose();

    internal sealed record Settings(string? Url, string? Autenticacao, string? Chave, bool Automatica);
    internal sealed record Source(string Fonte, string Url, string Autenticacao, bool Automatica,
        DateTimeOffset? UltimaTentativa, RunResult? Resultado);
    internal sealed record RunResult(string? Erro, long? Lote = null, int Notas = 0, int Duplicatas = 0, int Erros = 0);
    private sealed record Stored(string Url, string Auth, byte[] Secret, bool Automatic, DateTimeOffset? Last);
    internal sealed class IntegrationBusyException : Exception;
}
