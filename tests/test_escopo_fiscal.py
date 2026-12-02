"""Regressões do escopo de emissão própria com distribuição e bancos mistos."""
import base64
from contextlib import closing
import gzip
import sqlite3
from types import SimpleNamespace

from openpyxl import load_workbook
import pytest

from nfe_consulta.banco import BancoManifestacoes
from nfe_consulta.cancelamento import change_manual_status
from nfe_consulta.config import CNPJ_PADRAO
from nfe_consulta.consulta_numeros import executar_consulta_numeros
from nfe_consulta.relatorio_eventos import gravar_eventos_xlsx
from nfe_consulta.seguranca_banco import abrir_banco, migrar_banco
from nfe_consulta.servico import ParametrosConsulta, executar_consulta
from nfe_consulta.sincronizacao import sincronizar
from nfe_consulta.web import email_alerts, xml_store
from nfe_consulta.web.consulta_local import (
    consultar_cartas,
    consultar_eventos,
    consultar_eventos_exportacao,
    normalizar_filtros,
)


FILIAL = CNPJ_PADRAO[:8] + "000200"
FORNECEDOR = "12345678000199"


def chave(cnpj, numero=123, serie=1, modelo="55"):
    return f"332611{cnpj}{modelo}{serie:03d}{numero:09d}1000000000"


PROPRIA = chave(CNPJ_PADRAO)
OUTRA_SERIE = chave(CNPJ_PADRAO, serie=2)
TERCEIRO = chave(FORNECEDOR)


def evento_xml(key, codigo, nsu):
    return (
        f"<resEvento><chNFe>{key}</chNFe><tpEvento>{codigo}</tpEvento>"
        f"<dhEvento>2026-11-20T09:01:00-03:00</dhEvento>"
        f"<nProt>{nsu:015d}</nProt></resEvento>"
    )


def retorno_xml(eventos, ult):
    docs = []
    for nsu, key, codigo in eventos:
        doc = base64.b64encode(gzip.compress(evento_xml(key, codigo, nsu).encode())).decode()
        docs.append(f'<docZip NSU="{nsu:015d}" schema="resEvento">{doc}</docZip>')
    return f'<retDistDFeInt><cStat>138</cStat><ultNSU>{ult}</ultNSU><maxNSU>{ult}</maxNSU>{"".join(docs)}</retDistDFeInt>'


def inserir_eventos_legados(conn, linhas):
    conn.executemany(
        """INSERT INTO manifestacoes
           (cnpj,chave,codigo,descricao,data_evento,protocolo,nsu,schema_xml)
           VALUES (?,?,?,'Evento anterior',?,?,?,'resEvento')""",
        [(cnpj, key, codigo, f"2026-11-{dia:02d}T10:00:00-03:00", f"{nsu:015d}", f"{nsu:015d}")
         for cnpj, key, codigo, dia, nsu in linhas],
    )


@pytest.fixture(params=[False, True], ids=['sqlite-legado', 'sqlcipher-legado'])
def legado(tmp_path, request):
    path = tmp_path / "legado.db"
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.execute("""CREATE TABLE manifestacoes (
            id INTEGER PRIMARY KEY, cnpj TEXT NOT NULL, chave TEXT NOT NULL,
            codigo TEXT NOT NULL, descricao TEXT NOT NULL, data_evento TEXT NOT NULL,
            protocolo TEXT NOT NULL, nsu TEXT NOT NULL, schema_xml TEXT NOT NULL,
            recebido_em TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )""")
        inserir_eventos_legados(conn, [
            (CNPJ_PADRAO, PROPRIA, "210210", 9, 1),
            (CNPJ_PADRAO, PROPRIA, "110110", 12, 2),
            (CNPJ_PADRAO, PROPRIA, "110110", 13, 3),
            (CNPJ_PADRAO, OUTRA_SERIE, "210200", 11, 4),
            (CNPJ_PADRAO, chave(FORNECEDOR, 456), "210210", 13, 5),
            (CNPJ_PADRAO, TERCEIRO, "110110", 14, 6),
            (CNPJ_PADRAO, chave(FILIAL), "210210", 14, 7),
            (CNPJ_PADRAO, chave(CNPJ_PADRAO, modelo="65"), "210210", 13, 8),
            (CNPJ_PADRAO, PROPRIA[:28] + "x" + PROPRIA[29:], "210210", 14, 9),
            (FORNECEDOR, PROPRIA, "210220", 13, 10),
        ])
    if not request.param:
        return path, None
    protegido = tmp_path / "protegido.db"
    senha = "senha sintética de regressão"
    migrar_banco(path, protegido, senha)
    return protegido, senha


def test_periodo_paginacao_chave_serie_e_xlsx_no_banco_legado(legado, tmp_path):
    path, senha = legado
    filtros = normalizar_filtros(numero='123', data_inicial='10/11/2026', data_final='13/11/2026')
    primeira = consultar_eventos(path, CNPJ_PADRAO, filtros, password=senha, por_pagina=1, agrupar_cartas=True)
    segunda = consultar_eventos(path, CNPJ_PADRAO, filtros, password=senha, por_pagina=1,
                                pagina=2, agrupar_cartas=True)
    assert primeira.total == segunda.total == 2
    carta, = primeira.eventos
    assert (carta.chave, carta.codigo, carta.nsu, carta.protocolo, carta.data) == (
        PROPRIA, "110110", "000000000000003", "000000000000003", "2026-11-13T10:00:00-03:00")
    assert len(carta.cartas_correcao) == 2
    assert segunda.eventos[0].chave == OUTRA_SERIE
    apenas_serie = normalizar_filtros(numero='123', serie='002')
    assert consultar_eventos(path, CNPJ_PADRAO, apenas_serie, password=senha).total == 1
    apenas_terceiro = normalizar_filtros(chave=TERCEIRO)
    assert consultar_eventos(path, CNPJ_PADRAO, apenas_terceiro, password=senha).total == 0
    assert consultar_cartas(path, CNPJ_PADRAO, [PROPRIA, TERCEIRO], password=senha).keys() == {PROPRIA}

    exportados = consultar_eventos_exportacao(path, CNPJ_PADRAO, filtros, password=senha)
    assert consultar_eventos_exportacao(path, CNPJ_PADRAO, apenas_terceiro, password=senha) == ()
    destino = tmp_path / 'consulta.xlsx'
    gravar_eventos_xlsx(destino, exportados, filtros)
    with closing(load_workbook(destino, read_only=True)) as planilha:
        linhas = list(planilha.active.values)
        assert {(linha[2], linha[3]) for linha in linhas[1:]} == {
            (PROPRIA, "110110"), (OUTRA_SERIE, "210200")
        }
    with closing(abrir_banco(path, senha, somente_leitura=True)) as conn:
        assert conn.execute('SELECT COUNT(*) FROM manifestacoes').fetchone() == (10,)
        assert conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall() == [('manifestacoes',)]


def test_txt_so_exporta_notas_proprias_com_numero_coincidente(legado, tmp_path):
    path, senha = legado
    entrada = tmp_path / 'notas.txt'
    entrada.write_text('123\n456\n', encoding='utf-8')
    saida = tmp_path / 'notas.xlsx'
    resultado = executar_consulta_numeros(entrada, path, saida, CNPJ_PADRAO, senha=senha)
    assert {nota.chave for nota in resultado.resultados} == {PROPRIA, OUTRA_SERIE}
    with closing(load_workbook(saida, read_only=True)) as planilha:
        linhas = list(planilha['Numeros solicitados'].values)
        assert [linha[:2] for linha in linhas[1:]] == [(123, 2), (456, 0)]
        assert all(TERCEIRO not in linha for linha in planilha.active.values)
        linhas = list(planilha.active.values)
        assert any(PROPRIA in linha and "210210" in linha for linha in linhas[1:])


def test_txt_de_chaves_bloqueia_lote_misto_antes_da_sefaz(tmp_path, monkeypatch):
    entrada = tmp_path / 'chaves.txt'
    entrada.write_text(f'{PROPRIA}\n{TERCEIRO}\n', encoding='utf-8')
    banco = tmp_path / 'novo.db'
    saida = tmp_path / 'notas.xlsx'
    monkeypatch.setattr('nfe_consulta.servico.resolver_certificado',
                        lambda *a: pytest.fail("não deve acessar a SEFAZ"))
    with pytest.raises(ValueError, match='fora do escopo'):
        executar_consulta(ParametrosConsulta(chaves=entrada, banco=banco, saida=saida,
                                             cnpj=CNPJ_PADRAO, sincronizar_sefaz=True))
    assert not banco.exists() and not saida.exists()


def test_operacao_manual_descarta_coincidencia_de_fornecedor(tmp_path):
    banco = tmp_path / 'admin.db'
    store = BancoManifestacoes(str(banco))
    try:
        with store.conexao:
            inserir_eventos_legados(store.conexao, [
                (CNPJ_PADRAO, PROPRIA, '210210', 10, 1),
                (CNPJ_PADRAO, TERCEIRO, '110110', 11, 2),
            ])
    finally:
        store.fechar()
    with pytest.raises(ValueError, match='não encontrada'):
        change_manual_status(banco, CNPJ_PADRAO, f'{PROPRIA} {TERCEIRO}', user='admin', reason='teste')
    with closing(sqlite3.connect(banco)) as conn:
        assert conn.execute("SELECT 1 FROM sqlite_master WHERE name='historico_cancelamentos_manuais'").fetchone() is None
    assert change_manual_status(banco, CNPJ_PADRAO, '123', user='admin', reason='teste') == 1
    with closing(sqlite3.connect(banco)) as conn:
        assert conn.execute('SELECT chave FROM cancelamentos_manuais').fetchall() == [(PROPRIA,)]
        assert conn.execute('SELECT COUNT(*) FROM manifestacoes').fetchone() == (2,)


def test_emissao_ignora_xml_legado_de_terceiro_nas_entradas_diretas(tmp_path):
    banco = tmp_path / 'emissao.db'
    with closing(sqlite3.connect(banco)) as conn, conn:
        xml_store._schema(conn)
        conn.executemany("""INSERT INTO xml_documentos
            (cnpj,chave,numero,serie,emissao,emitente,destinatario,valor,itens,nome,sha256,xml)
            VALUES (?,?,'123','1','2026-11-20','Emitente','Cliente','10',1,'nota.xml','sha',X'')""",
            [(CNPJ_PADRAO, key) for key in (PROPRIA, TERCEIRO)])
    relatorio = xml_store.query_report(banco, CNPJ_PADRAO, export=True, query="123")
    assert relatorio['notas'] == relatorio['total'] == 1
    assert relatorio['rows'][0]['Chave Acesso'] == PROPRIA
    assert xml_store.query_report(banco, CNPJ_PADRAO, note_key=TERCEIRO)['total'] == 0
    assert xml_store.existing_keys(banco, CNPJ_PADRAO, [PROPRIA, TERCEIRO]) == {PROPRIA}


def test_distnsu_separa_indicadores_e_bloqueia_smtp_inclusive_legado(tmp_path, monkeypatch):
    banco = tmp_path / 'dist.db'
    store = BancoManifestacoes(str(banco))
    try:
        raw = retorno_xml([(1, PROPRIA, '210240'), (2, TERCEIRO, '210240'),
                           (3, PROPRIA, '110110'), (4, TERCEIRO, '110110')], 4)
        monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows', lambda *_: raw)
        resumo = sincronizar(store, CNPJ_PADRAO, '33', None,
                             destinatarios_alerta=('teste@example.org',))
        assert resumo.documentos_atuais == 4
        assert resumo.eventos_novos == resumo.manifestacoes_atuais == resumo.cartas_correcao_atuais == 1
        assert resumo.documentos_ignorados == 1
        assert store.obter_estado(CNPJ_PADRAO) == ('000000000000004',) * 2
        assert store.conexao.execute("""SELECT classificacao FROM documentos_nsu
            WHERE cnpj=? ORDER BY nsu""", (CNPJ_PADRAO,)).fetchall() == [
            ('manifestacao',), ('manifestacao',), ('carta_correcao',), ('ignorado',)]
        assert store.conexao.execute('SELECT chave FROM cartas_correcao').fetchall() == [(PROPRIA,)]
        assert store.conexao.execute('SELECT COUNT(*) FROM notificacoes_email').fetchone() == (1,)
        with store.conexao:
            store.conexao.execute(
                """INSERT INTO notificacoes_email (manifestacao_id,destinatario)
                   SELECT id,'teste@example.org' FROM manifestacoes WHERE chave=?""", (TERCEIRO,))
        assert store.contar_notificacoes_pendentes() == 1
        assert [row[2] for row in store.notificacoes_pendentes()] == [PROPRIA]
    finally:
        store.fechar()

    destinatarios = tmp_path / 'recipients.json'
    email_alerts.salvar_destinatarios(destinatarios, 'teste@example.org')
    settings = SimpleNamespace(smtp_host='smtp', smtp_from='atlas@example.org', smtp_user='',
                               email_recipients_file=destinatarios,
                               current_database_password=lambda: None)
    monkeypatch.setattr('nfe_consulta.web.sync_runtime.caminho_banco_configurado', lambda _: banco)
    envios = []
    monkeypatch.setattr(email_alerts, '_enviar', lambda _, addr, key, *args: envios.append((addr, key)))
    audit = SimpleNamespace(write_system=lambda *a, **k: None)
    assert email_alerts.enviar_pendentes(settings, audit) == 1
    assert envios == [('teste@example.org', PROPRIA)]
    with closing(sqlite3.connect(banco)) as conn:
        assert conn.execute("""SELECT m.chave FROM notificacoes_email n
            JOIN manifestacoes m ON m.id=n.manifestacao_id WHERE n.enviado_em IS NULL""").fetchall() == [(TERCEIRO,)]


def test_consnsu_conta_cce_sem_mudar_cursor(tmp_path, monkeypatch):
    store = BancoManifestacoes(str(tmp_path / 'recuperacao.db'))
    try:
        monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',
                            lambda *_: retorno_xml([], 10))
        sincronizar(store, CNPJ_PADRAO, '33', None)
        with store.conexao:
            store.conexao.execute("""INSERT INTO recuperacoes_nsu(cnpj,nsu_local,nsu_sefaz,retomado_em)
                VALUES (?, '000000000000004', '000000000000005', CURRENT_TIMESTAMP)""", (CNPJ_PADRAO,))
        monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',
                            lambda *_: retorno_xml([(5, PROPRIA, '110110')], 10))
        resumo = sincronizar(store, CNPJ_PADRAO, '33', None, recuperar_lacunas=True)
        assert resumo.somente_recuperacao
        assert resumo.documentos_recuperados == resumo.cartas_correcao_recuperadas == 1
        assert resumo.manifestacoes_recuperadas == resumo.eventos_novos == 0
        assert store.obter_estado(CNPJ_PADRAO) == ('000000000000010',) * 2
    finally:
        store.fechar()
