using System.IO.Compression;
using System.Text;
using System.Xml.Linq;
using Atlas.Infrastructure;
using Npgsql;

internal static class SefazDemo
{
    private const string DemoCnpj = "00000000000001";
    private const string Key = "33261200000000000001550010000973011000000000";
    private static readonly XNamespace Nfe = "http://www.portalfiscal.inf.br/nfe";
    private static readonly XNamespace Soap = "http://www.w3.org/2003/05/soap-envelope";
    private static readonly XNamespace Wsdl = "http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe";

    public static async Task<int> RunAsync(string connectionString, string cnpj)
    {
        if (new NpgsqlConnectionStringBuilder(connectionString).Database != "atlas_demo" || cnpj != DemoCnpj)
        {
            Console.Error.WriteLine($"Use o banco atlas_demo e configure Atlas__Cnpj={DemoCnpj}.");
            return 1;
        }

        try
        {
            var inbox = new SefazInbox(connectionString);
            var summary = new XElement(Nfe + "resNFe",
                new XElement(Nfe + "chNFe", Key),
                new XElement(Nfe + "CNPJ", DemoCnpj),
                new XElement(Nfe + "xNome", "Emitente fictício Atlas"),
                new XElement(Nfe + "dhEmi", "2026-12-04T09:00:00-03:00"),
                new XElement(Nfe + "cSitNFe", 1));
            var confirmation = new XElement(Nfe + "resEvento",
                new XElement(Nfe + "chNFe", Key),
                new XElement(Nfe + "tpEvento", "210200"),
                new XElement(Nfe + "nSeqEvento", 1),
                new XElement(Nfe + "dhEvento", "2026-12-04T10:00:00-03:00"),
                new XElement(Nfe + "nProt", "000000000000001"));
            var distribution = await inbox.ReplayAsync(cnpj, 0, false,
                Response(last: 2, max: 2, nsu: "000000000000002", schema: "resNFe_v1.01.xsd", summary),
                default, publish: true);
            var recovery = await inbox.ReplayAsync(cnpj, 1, true,
                Response(last: 0, max: 0, nsu: "000000000000001", schema: "resEvento_v1.01.xsd", confirmation),
                default, publish: true);
            Console.WriteLine($"distNSU: cStat {distribution.Status}, cursor {distribution.Cursor:D15}");
            Console.WriteLine($"consNSU: cStat {recovery.Status}, cursor {recovery.Cursor:D15}");
            Console.WriteLine("NF-e fictícia 97301 e confirmação publicadas na Consulta.");
            return 0;
        }
        catch (InvalidDataException error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
        catch (NpgsqlException)
        {
            Console.Error.WriteLine("Verifique a conexão e as migrações do banco atlas_demo.");
            return 1;
        }
    }

    private static byte[] Response(int last, int max, string nsu, string schema, XElement document)
    {
        using var compressed = new MemoryStream();
        using (var gzip = new GZipStream(compressed, CompressionMode.Compress, leaveOpen: true))
            document.Save(gzip, SaveOptions.DisableFormatting);

        var batch = new XElement(Nfe + "retDistDFeInt",
            new XElement(Nfe + "cStat", 138),
            new XElement(Nfe + "ultNSU", last),
            new XElement(Nfe + "maxNSU", max),
            new XElement(Nfe + "loteDistDFeInt",
                new XElement(Nfe + "docZip", new XAttribute("NSU", nsu), new XAttribute("schema", schema),
                    Convert.ToBase64String(compressed.ToArray()))));
        var envelope = new XElement(Soap + "Envelope", new XElement(Soap + "Body",
            new XElement(Wsdl + "nfeDistDFeInteresseResponse",
                new XElement(Wsdl + "nfeDistDFeInteresseResult", batch))));
        return Encoding.UTF8.GetBytes(envelope.ToString(SaveOptions.DisableFormatting));
    }
}
