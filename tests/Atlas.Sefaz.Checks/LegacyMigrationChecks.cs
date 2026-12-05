using System.Text;
using Atlas.Infrastructure;
using Microsoft.Data.Sqlite;
using Npgsql;

internal static class LegacyMigrationChecks
{
    public static async Task RunAsync(string? connection)
    {
        if (connection is null) return;
        if (new NpgsqlConnectionStringBuilder(connection).Database?.StartsWith("atlas_test_", StringComparison.Ordinal) != true)
            throw new InvalidOperationException("Use um banco de teste para conferir a migração.");
        const string cnpj = "00000000000191";
        const string key = "332611" + cnpj + "550010000974011000000000";
        string file = Path.Combine(Path.GetTempPath(), $"atlas-{Guid.NewGuid()}.sqlite");
        SQLitePCL.Batteries_V2.Init();
        try
        {
            using (var source = new SqliteConnection(new SqliteConnectionStringBuilder
            {
                DataSource = file, Pooling = false,
            }.ToString()))
            {
                source.Open();
                using var seed = source.CreateCommand();
                seed.CommandText = """
                    CREATE TABLE manifestacoes(id integer primary key, cnpj text, chave text, codigo text,
                        descricao text, data_evento text, protocolo text, nsu text, schema_xml text);
                    INSERT INTO manifestacoes VALUES (1,$cnpj,$key,'210200','Confirmação','2026-11-20','123','9','resEvento');
                    CREATE TABLE xml_documentos(cnpj text,chave text,numero text,serie text,emissao text,
                        emitente text,destinatario text,valor text,sha256 text);
                    CREATE TABLE xml_relatorio(cnpj text,chave text,tipo text,dados text,linha integer);
                    """;
                seed.Parameters.AddWithValue("$cnpj", cnpj);
                seed.Parameters.AddWithValue("$key", key);
                seed.ExecuteNonQuery();
            }

            await using var db = new NpgsqlConnection(connection);
            await db.OpenAsync();
            await Command("DELETE FROM consulta_notas WHERE cnpj=$1", cnpj);
            if (await LegacyHistoryImport.ImportAsync(connection, file, cnpj, null, default) != 1)
                throw new Exception("A cópia de teste deveria publicar uma nota.");
            if ((bool?)await Query("SELECT publicado FROM atlas_integridade_migracao WHERE cnpj=$1", cnpj) != true)
                throw new Exception("A conferência deveria aprovar a cópia.");

            await Command("""
                CREATE FUNCTION atlas_qa_legacy_mismatch() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF NEW.cnpj='00000000000191' THEN
                        NEW.detalhe=jsonb_set(NEW.detalhe,'{eventos}','[]'::jsonb);
                    END IF;
                    RETURN NEW;
                END $$;
                CREATE TRIGGER atlas_qa_legacy_mismatch BEFORE INSERT ON consulta_notas
                    FOR EACH ROW EXECUTE FUNCTION atlas_qa_legacy_mismatch()
                """);
            try
            {
                try
                {
                    await LegacyHistoryImport.ImportAsync(connection, file, cnpj, null, default);
                    throw new Exception("A conferência deveria bloquear a publicação divergente.");
                }
                catch (InvalidDataException error) when (error.Message.Contains("encontrou diferenças", StringComparison.Ordinal)) { }
                if ((bool?)await Query("SELECT publicado FROM atlas_integridade_migracao WHERE cnpj=$1", cnpj) != false
                    || (int?)await Query("SELECT jsonb_array_length(detalhe->'eventos') FROM consulta_notas WHERE cnpj=$1", cnpj) != 1)
                    throw new Exception("A divergência deve ser registrada e a nota anterior preservada.");
            }
            finally
            {
                await Command("DROP TRIGGER atlas_qa_legacy_mismatch ON consulta_notas; DROP FUNCTION atlas_qa_legacy_mismatch()");
            }
            await Command("""
                INSERT INTO atlas_importacao_xml (cnpj,usuario,resultado)
                VALUES ($1,'atlas-qa-migracao','{"Cancelamentos":1,"Cce":0}')
                """, cnpj);
            try
            {
                try
                {
                    await LegacyHistoryImport.ImportAsync(connection, file, cnpj, null, default);
                    throw new Exception("A migração deveria proteger eventos dos lotes manuais.");
                }
                catch (InvalidDataException error) when (error.Message.Contains("cartas de correção por XML", StringComparison.Ordinal)) { }
                if ((int?)await Query("SELECT jsonb_array_length(detalhe->'eventos') FROM consulta_notas WHERE cnpj=$1", cnpj) != 1)
                    throw new Exception("A migração bloqueada deveria preservar os eventos da Consulta.");
            }
            finally
            {
                await Command("DELETE FROM atlas_importacao_xml WHERE cnpj=$1 AND usuario='atlas-qa-migracao'", cnpj);
            }
            const string receiverKey = "332611" + cnpj + "550010000974021000000000";
            byte[] xml = Encoding.UTF8.GetBytes($"""
                <nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe{receiverKey}">
                  <ide><nNF>97402</nNF><serie>1</serie><dhEmi>2026-11-20T09:00:00-03:00</dhEmi><tpAmb>1</tpAmb></ide>
                  <emit><CNPJ>{cnpj}</CNPJ></emit>
                  <det nItem="1"><prod><qCom>1</qCom><vUnCom>10</vUnCom><vProd>10</vProd></prod></det>
                  <total><ICMSTot><vNF>10</vNF></ICMSTot></total>
                </infNFe></NFe><protNFe><infProt><tpAmb>1</tpAmb><chNFe>{receiverKey}</chNFe><cStat>100</cStat>
                  <nProt>000000000000001</nProt></infProt></protNFe></nfeProc>
                """);
            var receiver = new XmlReceiverStore(connection, cnpj);
            try
            {
                var receipt = await receiver.SaveAsync("emissao", xml, default);
                if (receipt.Situacao != "recebido")
                    throw new Exception("A nota de teste deveria chegar pelo receptor.");
                if (receipt.AutorizacaoFiscalVerificada)
                    throw new Exception("O recebimento do XML não deve ser registrado como autorização fiscal verificada.");
                try
                {
                    await LegacyHistoryImport.ImportAsync(connection, file, cnpj, null, default);
                    throw new Exception("A migração deveria preservar a Emissão que já está em operação.");
                }
                catch (InvalidDataException error) when (error.Message.Contains("A Emissão já recebeu notas", StringComparison.Ordinal)) { }
                const string countEmission = "SELECT count(*) FROM emissao_notas WHERE cnpj=$1";
                if ((long?)await Query(countEmission, cnpj) != 1)
                    throw new Exception("A nota recebida desapareceu após a tentativa de migrar o legado.");

                // Simula uma base afetada pela migração antiga. O XML original permanece arquivado.
                await Command("DELETE FROM emissao_notas WHERE cnpj=$1", cnpj);
                if ((await receiver.SaveAsync("emissao", xml, default)).Situacao != "duplicado" ||
                    (long?)await Query(countEmission, cnpj) != 1)
                    throw new Exception("O reenvio idêntico deveria restaurar a nota na Emissão.");
            }
            finally
            {
                await Command("DELETE FROM atlas_receptor_notas WHERE cnpj=$1 AND fluxo='emissao'", cnpj);
                await Command("DELETE FROM emissao_notas WHERE cnpj=$1", cnpj);
            }
            Console.WriteLine("Migração SQLite → PostgreSQL: publicação, reversão e proteção da Emissão conferidas.");

            async Task Command(string sql, string? company = null)
            {
                await using var command = new NpgsqlCommand(sql, db);
                if (company is not null) command.Parameters.AddWithValue(company);
                await command.ExecuteNonQueryAsync();
            }
            async Task<object?> Query(string sql, string company)
            {
                await using var command = new NpgsqlCommand(sql, db);
                command.Parameters.AddWithValue(company);
                return await command.ExecuteScalarAsync();
            }
        }
        finally { File.Delete(file); }
    }
}
