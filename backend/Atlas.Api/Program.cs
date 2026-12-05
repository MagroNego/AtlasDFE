using Microsoft.AspNetCore.RateLimiting;
using Atlas.Domain;
using Atlas.Infrastructure;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Diagnostics.HealthChecks;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Npgsql;

if (args is ["--check-ready"])
{
    using var handler = new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false };
    using var probe = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(4) };
    try
    {
        using var response = await probe.GetAsync("http://127.0.0.1:8080/ready");
        Environment.ExitCode = response.IsSuccessStatusCode ? 0 : 1;
    }
    catch (Exception error) when (error is HttpRequestException or OperationCanceledException)
    {
        Environment.ExitCode = 1;
    }
    return;
}

var importacaoLegada = args is ["--importar-historico", _];
var demoSefaz = args is ["--simular-sefaz"];
var replaySefaz = args is ["--reprocessar-sefaz", _, _, _];
var syncSefaz = args is ["--sincronizar-sefaz"] or ["--recuperar-nsu", _];
var queueSefaz = args is ["--fila-nsu"] or ["--enfileirar-nsu", _, _] or ["--cancelar-nsu", _];
var promoteAdmin = args is ["--promover-admin", _];
var builder = WebApplication.CreateBuilder(importacaoLegada || demoSefaz || replaySefaz || syncSefaz || queueSefaz || promoteAdmin ? [] : args);
var configuration = builder.Configuration;
string? trustedProxy = configuration["Atlas:TrustedProxy"];
if (!string.IsNullOrWhiteSpace(trustedProxy))
{
    if (!System.Net.IPAddress.TryParse(trustedProxy, out var address))
        throw new InvalidOperationException("Atlas__TrustedProxy deve conter o endereço IP do proxy HTTPS.");
    builder.Services.Configure<ForwardedHeadersOptions>(options =>
    {
        options.ForwardedHeaders = ForwardedHeaders.XForwardedProto;
        options.ForwardLimit = 1;
        options.KnownIPNetworks.Clear();
        options.KnownProxies.Clear();
        options.KnownProxies.Add(address);
    });
}
var connectionString = configuration.GetConnectionString("Database");
if (string.IsNullOrWhiteSpace(connectionString))
{
    var passwordFile = configuration["Database:PasswordFile"]
        ?? throw new InvalidOperationException("Configure a conexão PostgreSQL.");
    connectionString = new NpgsqlConnectionStringBuilder
    {
        Host = configuration["Database:Host"] ?? "db",
        Database = "atlas",
        Username = configuration["Database:Username"] ?? "atlas",
        Password = File.ReadAllText(passwordFile).Trim(),
    }.ConnectionString;
}

builder.Services.AddDbContext<AtlasDbContext>(options => options.UseNpgsql(connectionString));
builder.Services.AddHealthChecks().AddCheck<DatabaseReadiness>(
    "postgresql", tags: ["ready"], timeout: TimeSpan.FromSeconds(3));
builder.Services.AddIdentity<IdentityUser, IdentityRole>(options =>
{
    options.Password.RequiredLength = 12;
    options.User.RequireUniqueEmail = true;
})
.AddEntityFrameworkStores<AtlasDbContext>()
.AddDefaultTokenProviders();
builder.Services.AddAuthorization(options => options.AddPolicy(Administration.Export, policy =>
    policy.RequireAuthenticatedUser().RequireAssertion(context => context.User.IsInRole(Administration.Role)
        || (context.User.IsInRole(Administration.Fiscal) && !context.User.IsInRole(Administration.Consulta)))));
builder.Services.Configure<SecurityStampValidatorOptions>(options => options.ValidationInterval = TimeSpan.Zero);
builder.Services.AddAntiforgery(options =>
{
    options.HeaderName = "X-CSRF-TOKEN";
    if (!builder.Environment.IsDevelopment())
        options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
});
builder.Services.ConfigureApplicationCookie(options =>
{
    options.Cookie.Name = "Atlas.Session";
    options.Cookie.HttpOnly = true;
    options.Events.OnRedirectToLogin = context =>
    {
        context.Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    };
    options.Events.OnRedirectToAccessDenied = context =>
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        return Task.CompletedTask;
    };
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment()
        ? CookieSecurePolicy.SameAsRequest : CookieSecurePolicy.Always;
});
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddConcurrencyLimiter("receptor-xml", limit => limit.PermitLimit = 8);
    options.AddConcurrencyLimiter("exportacao-direta", limit => limit.PermitLimit = 1);
    options.AddFixedWindowLimiter("sincronizar-web", limit =>
    {
        limit.PermitLimit = 3;
        limit.Window = TimeSpan.FromMinutes(1);
    });
    options.AddFixedWindowLimiter("sincronizar-emissao", limit =>
    {
        limit.PermitLimit = 6;
        limit.Window = TimeSpan.FromMinutes(1);
    });
    options.AddFixedWindowLimiter("teste-smtp", limit =>
    {
        limit.PermitLimit = 3;
        limit.Window = TimeSpan.FromMinutes(1);
    });
    options.AddFixedWindowLimiter("login", limit =>
    {
        limit.PermitLimit = 20;
        limit.Window = TimeSpan.FromMinutes(1);
    });
    options.AddFixedWindowLimiter("cadastro", limit =>
    {
        limit.PermitLimit = 10;
        limit.Window = TimeSpan.FromMinutes(1);
    });
});
var dataProtection = builder.Services.AddDataProtection().SetApplicationName("AtlasDFE");
if (configuration["DataProtection:Path"] is { Length: > 0 } keyPath)
    dataProtection.PersistKeysToFileSystem(new DirectoryInfo(keyPath));

var serviceMode = !args.Any(arg => arg is
    "--migrate" or "--bootstrap-admin" or "--promover-admin" or "--importar-historico" or "--reprocessar-sefaz" or "--simular-sefaz" or "--sincronizar-sefaz"
    or "--recuperar-nsu" or "--fila-nsu" or "--enfileirar-nsu" or "--cancelar-nsu");
var company = configuration["Atlas:Cnpj"] ?? "";
builder.Services.AddSingleton(provider => new OperationalSettings(connectionString, company, configuration,
    provider.GetRequiredService<IDataProtectionProvider>()));
builder.Services.AddSingleton(new DownloadQueue(connectionString, company));
builder.Services.AddSingleton(new XmlReceiverStore(connectionString, company));
builder.Services.AddSingleton(provider => new EmissionIntegration(connectionString, company, configuration,
    provider.GetRequiredService<IDataProtectionProvider>()));
if (serviceMode)
{
    builder.Services.AddHostedService<EmissionIntegrationWorker>();
    builder.Services.AddHostedService(provider => new DownloadWorker(provider.GetRequiredService<DownloadQueue>(),
        connectionString, company, provider.GetRequiredService<ILogger<DownloadWorker>>()));
    builder.Services.AddHostedService(provider => new SefazScheduler(
        provider.GetRequiredService<OperationalSettings>(), connectionString, company,
        provider.GetRequiredService<ILogger<SefazScheduler>>()));
    builder.Services.AddHostedService(provider => new SmtpAlerts(
        connectionString, company, provider.GetRequiredService<OperationalSettings>(), provider.GetRequiredService<ILogger<SmtpAlerts>>()));
}

var app = builder.Build();
if (promoteAdmin || args is ["--migrate"] or ["--bootstrap-admin"])
{
    await using var scope = app.Services.CreateAsyncScope();
    if (args[0] == "--migrate")
        await scope.ServiceProvider.GetRequiredService<AtlasDbContext>().Database.MigrateAsync();
    else if (promoteAdmin)
    {
        var provider = scope.ServiceProvider;
        var db = provider.GetRequiredService<AtlasDbContext>();
        await using var tx = await db.Database.BeginTransactionAsync();
        await Administration.LockAsync(db, default);
        var user = await provider.GetRequiredService<UserManager<IdentityUser>>().FindByEmailAsync(args[1])
            ?? throw new InvalidOperationException("Conta não encontrada.");
        await Administration.AssignAdminAsync(provider, user);
        await tx.CommitAsync();
    }
    else
        await CriarAdministrador(scope.ServiceProvider, configuration);
    return;
}

var cnpj = configuration["Atlas:Cnpj"];
if (cnpj is not { Length: 14 } || !cnpj.All(char.IsAsciiDigit))
    throw new InvalidOperationException("Configure Atlas__Cnpj com os 14 dígitos do CNPJ.");

if (demoSefaz)
{
    Environment.ExitCode = await SefazDemo.RunAsync(connectionString, cnpj);
    return;
}

if (importacaoLegada)
{
    using var cancellation = new CancellationTokenSource();
    ConsoleCancelEventHandler stop = (_, eventArgs) => { eventArgs.Cancel = true; cancellation.Cancel(); };
    Console.CancelKeyPress += stop;
    try
    {
        var password = configuration["Atlas:LegacyPassword"];
        var passwordFile = configuration["Atlas:LegacyPasswordFile"];
        if (!string.IsNullOrEmpty(passwordFile))
            password = File.ReadAllText(passwordFile).TrimEnd('\r', '\n');
        int total = await LegacyHistoryImport.ImportAsync(connectionString, args[1], cnpj, password, cancellation.Token);
        Console.WriteLine($"{total} notas publicadas na Consulta.");
    }
    catch (InvalidDataException error)
    {
        Console.Error.WriteLine(error.Message);
        Environment.ExitCode = 1;
    }
    catch (Microsoft.Data.Sqlite.SqliteException)
    {
        Console.Error.WriteLine("Não foi possível ler o SQLite/SQLCipher. Verifique a origem, a senha e o acesso ao arquivo.");
        Environment.ExitCode = 1;
    }
    catch (NpgsqlException)
    {
        Console.Error.WriteLine("Não foi possível publicar o histórico. Verifique a conexão e as migrações do PostgreSQL.");
        Environment.ExitCode = 1;
    }
    catch (IOException)
    {
        Console.Error.WriteLine("Não foi possível ler o arquivo da origem ou da senha.");
        Environment.ExitCode = 1;
    }
    catch (OperationCanceledException)
    {
        Console.Error.WriteLine("Importação cancelada.");
        Environment.ExitCode = 1;
    }
    finally
    {
        Console.CancelKeyPress -= stop;
    }
    return;
}

if (queueSefaz)
{
    Environment.ExitCode = await SefazCommand.QueueAsync(args, connectionString, cnpj);
    return;
}

if (syncSefaz)
{
    Environment.ExitCode = await SefazCommand.RunAsync(args, app.Services.GetRequiredService<OperationalSettings>(), connectionString, cnpj);
    return;
}

if (replaySefaz)
{
    try
    {
        if (args[1] is not ("distNSU" or "consNSU") ||
            !long.TryParse(args[2], System.Globalization.NumberStyles.None,
                System.Globalization.CultureInfo.InvariantCulture, out long nsu))
            throw new ArgumentException("Use --reprocessar-sefaz distNSU|consNSU NSU arquivo.xml.");

        var arquivo = new FileInfo(args[3]);
        if (arquivo.Length is 0 or > 32 * 1024 * 1024)
            throw new InvalidDataException("O arquivo de resposta está vazio ou excede 32 MiB.");
        await using var leitura = arquivo.OpenRead();
        var dados = new byte[(int)leitura.Length];
        await leitura.ReadExactlyAsync(dados);
        var resultado = await new SefazInbox(connectionString).ReplayAsync(
            cnpj, nsu, args[1] == "consNSU", dados, CancellationToken.None);
        Console.WriteLine($"cStat {resultado.Status} | cursor {resultado.Cursor:D15} | documentos {resultado.Documents}");
        Environment.ExitCode = resultado.Status is 137 or 138 ? 0 : 1;
    }
    catch (Exception error) when (error is InvalidDataException or IOException or ArgumentException)
    {
        Console.Error.WriteLine(error.Message);
        Environment.ExitCode = 1;
    }
    catch (NpgsqlException)
    {
        Console.Error.WriteLine("Não foi possível gravar a resposta. Verifique a conexão e as migrações do PostgreSQL.");
        Environment.ExitCode = 1;
    }
    return;
}

bool behindProxy = !string.IsNullOrWhiteSpace(trustedProxy);
if (behindProxy)
    app.UseForwardedHeaders();

app.UseExceptionHandler("/erro");
app.UseStatusCodePages();
app.Use(async (http, next) =>
{
    if (http.Request.Path.StartsWithSegments("/api"))
    {
        http.Response.Headers.CacheControl = "no-store";
        if (behindProxy && !http.Request.IsHttps)
        {
            await Results.Json(new { erro = "Acesse a API pelo proxy HTTPS do Atlas." },
                statusCode: StatusCodes.Status400BadRequest).ExecuteAsync(http);
            return;
        }
    }
    await next();
});

app.UseHealthChecks("/health", new HealthCheckOptions { Predicate = _ => false });
app.UseHealthChecks("/ready", new HealthCheckOptions { Predicate = check => check.Tags.Contains("ready") });
app.UseAuthentication();
app.UseAuthorization();
app.UseRateLimiter();

app.Map("/erro", () => Results.Problem());
app.MapGet("/api/sessao", async (HttpContext http, IAntiforgery csrf, IConfiguration settings, IAuthorizationService authorization) =>
    Results.Ok(new { autenticado = http.User.Identity?.IsAuthenticated == true, administrador = http.User.IsInRole(Administration.Role),
        podeExportar = (await authorization.AuthorizeAsync(http.User, Administration.Export)).Succeeded,
        cadastroHabilitado = ProfileEndpoints.SelfRegistration(settings),
        token = csrf.GetAndStoreTokens(http).RequestToken })).AllowAnonymous();
app.MapPost("/api/login", async (
    Credenciais input, HttpContext http, IAntiforgery csrf, SignInManager<IdentityUser> login, UserManager<IdentityUser> users) =>
{
    if (!await csrf.IsRequestValidAsync(http))
        return Results.BadRequest();
    if (string.IsNullOrWhiteSpace(input.Email) || string.IsNullOrEmpty(input.Senha))
        return Results.BadRequest();
    var handle = input.Email.Trim();
    if (handle.Length > 254) return Results.Unauthorized();
    var account = handle.Contains('@') ? await users.FindByEmailAsync(handle) : await users.FindByNameAsync(handle);
    if (account is null) return Results.Unauthorized();
    var resultado = await login.PasswordSignInAsync(account, input.Senha, false, true);
    return resultado.Succeeded ? Results.NoContent() : Results.Unauthorized();
}).AllowAnonymous().RequireRateLimiting("login");

app.MapPost("/api/logout", async (HttpContext http, IAntiforgery csrf, SignInManager<IdentityUser> login) =>
{
    if (!await csrf.IsRequestValidAsync(http))
        return Results.BadRequest();
    await login.SignOutAsync();
    return Results.NoContent();
}).RequireAuthorization();

app.MapProfile(cnpj);
app.MapDownloads();
app.MapConsulta(connectionString, cnpj);
app.MapFiscal(connectionString, cnpj);
app.MapEmissionIntegrations();
app.MapXmlReceiver(cnpj);
app.MapSefazStatus(connectionString, cnpj);
app.MapOperationalControls(connectionString, cnpj);
app.MapDatabaseMigration(connectionString, cnpj);

await app.RunAsync();

static async Task CriarAdministrador(IServiceProvider services, IConfiguration configuration)
{
    var users = services.GetRequiredService<UserManager<IdentityUser>>();
    var banco = services.GetRequiredService<AtlasDbContext>();
    await using var transaction = await banco.Database.BeginTransactionAsync();
    await banco.Database.ExecuteSqlRawAsync("SELECT pg_advisory_xact_lock(718320, 0)");
    if (await users.Users.AnyAsync())
        throw new InvalidOperationException("Já existe uma conta neste banco.");
    var email = configuration["Bootstrap:Email"]?.Trim();
    var senha = configuration["Bootstrap:Password"];
    if (string.IsNullOrWhiteSpace(email) || string.IsNullOrEmpty(senha))
        throw new InvalidOperationException("Configure Bootstrap__Email e Bootstrap__Password.");
    var user = new IdentityUser { UserName = email, Email = email, LockoutEnabled = true };
    Administration.Ensure(await users.CreateAsync(user, senha));
    await Administration.AssignAdminAsync(services, user);
    await transaction.CommitAsync();
}

internal sealed record Credenciais(string? Email, string? Senha);
