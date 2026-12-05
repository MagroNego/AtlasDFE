using System.Security.Cryptography;
using System.Xml.Linq;
using Npgsql;
using NpgsqlTypes;

namespace Atlas.Infrastructure;

public sealed class XmlReceiverStore(string connection, string cnpj)
{
    public const int PageSize = 25;
    internal const string Emissao = "emissao";
    private static readonly XNamespace Nfe = "http://www.portalfiscal.inf.br/nfe";

    public async Task<bool> HasCredentialAsync(string flow, CancellationToken token) =>
        await CredentialAsync(flow, token) is not null;

    public async Task<bool> AuthorizeAsync(string flow, byte[] digest, CancellationToken token)
    {
        byte[]? saved = await CredentialAsync(flow, token);
        return saved is not null && CryptographicOperations.FixedTimeEquals(saved, digest);
    }

    private async Task<byte[]?> CredentialAsync(string flow, CancellationToken token)
    {
        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(token);
        await using var query = new NpgsqlCommand("""
            SELECT hash FROM atlas_receptor_credenciais WHERE cnpj=$1 AND fluxo=$2
            """, db);
        query.Parameters.AddWithValue(cnpj);
        query.Parameters.AddWithValue(flow);
        return (byte[]?)await query.ExecuteScalarAsync(token);
    }

    public async Task<Receipt> SaveAsync(string flow, byte[] xml, CancellationToken token)
    {
        var root = SefazDistribution.ReadXml(xml, EmissionStore.MaxXml);
        if (root.Name != Nfe + "nfeProc")
            throw new InvalidDataException("Envie um XML nfeProc com o protocolo de autorização.");
        var info = root.Element(Nfe + "NFe")?.Element(Nfe + "infNFe");
        string sender = Field(info?.Element(Nfe + "emit"), "CNPJ");
        string recipient = Field(info?.Element(Nfe + "dest"), "CNPJ");
        bool outbound = flow == Emissao;
        if (sender.Length != 14 || !sender.All(char.IsAsciiDigit))
            throw new InvalidDataException("Informe o CNPJ do emitente no XML.");
        if (outbound ? sender != cnpj : sender == cnpj || recipient != cnpj)
            throw new InvalidDataException(outbound ? "A NF-e deve ser de emissão própria."
                : "A NF-e deve ter outro emitente e o CNPJ do Atlas como destinatário.");

        var invoice = EmissionStore.Parse(sender, xml, root);
        var authorization = root.Element(Nfe + "protNFe")?.Element(Nfe + "infProt");
        string protocol = Field(authorization, "nProt");
        if (Field(authorization, "cStat") is not ("100" or "150") || Field(authorization, "chNFe") != invoice.Chave
            || Field(info?.Element(Nfe + "ide"), "tpAmb") != "1" || Field(authorization, "tpAmb") != "1"
            || protocol.Length != 15 || !protocol.All(char.IsAsciiDigit))
            throw new InvalidDataException("O protocolo declarado deve ser de autorização em produção e corresponder à chave da NF-e.");

        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(token);
        if (outbound)
        {
            await using var guard = new NpgsqlCommand("SELECT pg_advisory_xact_lock_shared(718320, hashtext($1))", db, tx);
            guard.Parameters.AddWithValue(cnpj);
            await guard.ExecuteNonQueryAsync(token);
        }
        await using var insert = new NpgsqlCommand("""
            INSERT INTO atlas_receptor_notas(cnpj,fluxo,chave,numero,serie,emissao,emitente_cnpj,emitente,
                destinatario,valor,hash,xml)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
            ON CONFLICT (cnpj,fluxo,chave) DO NOTHING
            """, db, tx);
        foreach (object value in new object[] { cnpj, flow, invoice.Chave, invoice.Numero, invoice.Serie, invoice.Emissao,
            sender, invoice.Emitente, invoice.Destinatario, invoice.Valor, invoice.Hash, xml })
            insert.Parameters.AddWithValue(value);
        bool inserted = await insert.ExecuteNonQueryAsync(token) == 1;
        bool restoreEmission = false;
        if (!inserted)
        {
            await using var query = new NpgsqlCommand("""
                SELECT n.hash, $2='emissao' AND NOT EXISTS (
                    SELECT 1 FROM emissao_notas e WHERE e.cnpj=n.cnpj AND e.chave=n.chave
                )
                FROM atlas_receptor_notas n WHERE n.cnpj=$1 AND n.fluxo=$2 AND n.chave=$3
                """, db, tx);
            query.Parameters.AddWithValue(cnpj);
            query.Parameters.AddWithValue(flow);
            query.Parameters.AddWithValue(invoice.Chave);
            await using var existing = await query.ExecuteReaderAsync(token);
            if (!await existing.ReadAsync(token) || existing.GetString(0) != invoice.Hash)
                return new(invoice.Chave, "conflito");
            restoreEmission = existing.GetBoolean(1);
        }

        if (outbound && (inserted || restoreEmission))
            await EmissionStore.InsertAsync(tx, cnpj, invoice, token);
        await tx.CommitAsync(token);
        return new(invoice.Chave, inserted ? "recebido" : "duplicado");
    }

    public async Task<List<InboxNote>> ListAsync(string flow, string? key, int? number, int page, CancellationToken token)
    {
        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(token);
        await using var query = new NpgsqlCommand("""
            SELECT chave,numero,serie,emissao,emitente_cnpj,emitente,destinatario,valor,recebido_em
            FROM atlas_receptor_notas WHERE cnpj=$1 AND fluxo=$2
                AND ($3 IS NULL OR chave=$3) AND ($4 IS NULL OR numero=$4)
            ORDER BY recebido_em DESC,chave DESC LIMIT $5 OFFSET $6
            """, db);
        query.Parameters.AddWithValue(cnpj);
        query.Parameters.AddWithValue(flow);
        query.Parameters.AddWithValue(NpgsqlDbType.Text, (object?)key ?? DBNull.Value);
        query.Parameters.AddWithValue(NpgsqlDbType.Integer, (object?)number ?? DBNull.Value);
        query.Parameters.AddWithValue(PageSize + 1);
        query.Parameters.AddWithValue((page - 1) * PageSize);
        var notes = new List<InboxNote>();
        await using var reader = await query.ExecuteReaderAsync(token);
        while (await reader.ReadAsync(token))
            notes.Add(new(reader.GetString(0), reader.GetInt32(1), reader.GetInt32(2), reader.GetFieldValue<DateOnly>(3),
                reader.GetString(4), reader.GetString(5), reader.GetString(6), reader.GetDecimal(7),
                reader.GetFieldValue<DateTimeOffset>(8)));
        return notes;
    }

    public async Task<byte[]?> DownloadAsync(string flow, string key, CancellationToken token)
    {
        await using var db = new NpgsqlConnection(connection);
        await db.OpenAsync(token);
        await using var query = new NpgsqlCommand("""
            SELECT xml FROM atlas_receptor_notas WHERE cnpj=$1 AND fluxo=$2 AND chave=$3
            """, db);
        query.Parameters.AddWithValue(cnpj);
        query.Parameters.AddWithValue(flow);
        query.Parameters.AddWithValue(key);
        return (byte[]?)await query.ExecuteScalarAsync(token);
    }

    private static string Field(XElement? parent, string name) => parent?.Element(Nfe + name)?.Value.Trim() ?? "";

    public sealed record Receipt(string Chave, string Situacao)
    {
        public bool AutorizacaoFiscalVerificada => false;
    }
    public sealed record InboxNote(string Chave, int Numero, int Serie, DateOnly Emissao, string EmitenteCnpj,
        string Emitente, string Destinatario, decimal Valor, DateTimeOffset RecebidoEm);
}
