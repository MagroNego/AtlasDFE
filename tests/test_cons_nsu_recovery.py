import base64
import gzip
import pytest
from nfe_consulta.banco import BancoManifestacoes
from nfe_consulta.modelos import RetornoDistribuicao, NfeConsumoIndevidoErro, NfeErroResposta
from nfe_consulta.recuperacao_nsu import recuperar_intervalos
from nfe_consulta.web.status_view import read_web_status

CNPJ='16840128000101'
CHAVE='35260116840128000101550010000012341000012345'

def resposta(nsu, status=138):
    evento=f'<resEvento><chNFe>{CHAVE}</chNFe><tpEvento>210210</tpEvento><dhEvento>2026-10-09T10:00:00-03:00</dhEvento></resEvento>'
    doc=base64.b64encode(gzip.compress(evento.encode())).decode()
    documento=f'<docZip NSU="{nsu}" schema="resEvento">{doc}</docZip>' if status==138 else ''
    return f'<retDistDFeInt><cStat>{status}</cStat><ultNSU>99</ultNSU><maxNSU>99</maxNSU>{documento}</retDistDFeInt>'

def banco(tmp_path, remoto=12):
    path=tmp_path/'b.db';b=BancoManifestacoes(str(path))
    b.salvar_retorno(CNPJ, RetornoDistribuicao(138,'','000000000000020','000000000000020',()))
    with b.conexao:
        b.conexao.execute('INSERT INTO recuperacoes_nsu(cnpj,nsu_local,nsu_sefaz,retomado_em) VALUES (?,?,?,CURRENT_TIMESTAMP)',(CNPJ,'000000000000010',str(remoto).zfill(15)))
    return path,b

def test_recupera_eventos_sem_mudar_cursor_e_fecha_intervalo(tmp_path,monkeypatch):
    path,b=banco(tmp_path);calls=[]
    def soap(xml,cert):
        assert '<consNSU>' in xml
        nsu=xml.split('<NSU>')[1].split('</NSU>')[0];calls.append(nsu)
        return resposta(nsu)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',soap)
    assert recuperar_intervalos(b,CNPJ,'33',None)==2
    assert b.obter_estado(CNPJ)==('000000000000020',)*2
    assert read_web_status(path,CNPJ).complete
    assert recuperar_intervalos(b,CNPJ,'33',None)==0
    assert len(calls)==2
    assert b.conexao.execute('SELECT COUNT(*) FROM documentos_nsu').fetchone()[0]==2
    b.fechar()

def test_indisponivel_nao_fecha_intervalo_nem_repete(tmp_path,monkeypatch):
    path,b=banco(tmp_path,11)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',lambda *a:resposta(11,137))
    recuperar_intervalos(b,CNPJ,'33',None)
    assert not read_web_status(path,CNPJ).complete
    assert not read_web_status(path,CNPJ).recovery_pending
    assert b.proximo_nsu_faltante(CNPJ) is None
    b.fechar()

def test_656_pausa_e_preserva_intervalo(tmp_path,monkeypatch):
    path,b=banco(tmp_path)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',lambda *a:resposta(11,656))
    with pytest.raises(NfeConsumoIndevidoErro):recuperar_intervalos(b,CNPJ,'33',None)
    assert b.pausa_ativa(CNPJ)
    assert b.proximo_nsu_faltante(CNPJ)=='000000000000011'
    assert b.obter_estado(CNPJ)[0]=='000000000000020'
    b.fechar()

def test_orcamento_compartilhado(tmp_path,monkeypatch):
    _,b=banco(tmp_path,45);calls=[]
    def soap(xml,*a):
        n=xml.split('<NSU>')[1].split('</NSU>')[0];calls.append(n);return resposta(n)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',soap)
    for _ in range(15):b.registrar_consulta_pontual(CNPJ,CHAVE)
    assert recuperar_intervalos(b,CNPJ,'33',None)==5
    assert len(calls)==5
    b.fechar()

def test_gravacao_falha_reprocessa_sem_reconsultar(tmp_path,monkeypatch):
    _,b=banco(tmp_path,11);calls=[]
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',lambda *a:calls.append(1) or resposta(11))
    b.conexao.execute("CREATE TRIGGER falha BEFORE INSERT ON manifestacoes BEGIN SELECT RAISE(ABORT,'falha'); END")
    b.conexao.commit()
    with pytest.raises(Exception,match='falha'):recuperar_intervalos(b,CNPJ,'33',None)
    assert b.conexao.execute('SELECT COUNT(*) FROM documentos_nsu').fetchone()[0]==0
    assert b.conexao.execute('SELECT resposta_xml FROM consultas_nsu').fetchone()[0] is not None
    b.conexao.execute('DROP TRIGGER falha');b.conexao.commit()
    assert recuperar_intervalos(b,CNPJ,'33',None)==1
    assert len(calls)==1
    assert b.conexao.execute('SELECT resposta_xml FROM consultas_nsu').fetchone()[0] is None
    assert b.conexao.execute('SELECT xml FROM documentos_nsu').fetchone()[0] == b''
    b.fechar()

def test_nsu_errado_nao_importa(tmp_path,monkeypatch):
    _,b=banco(tmp_path,11)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',lambda *a:resposta(12))
    with pytest.raises(NfeErroResposta):recuperar_intervalos(b,CNPJ,'33',None)
    assert b.conexao.execute('SELECT COUNT(*) FROM documentos_nsu').fetchone()[0]==0
    b.fechar()

def test_reinicio_reserva_sem_resposta_e_retentativa(tmp_path,monkeypatch):
    _,b=banco(tmp_path,11)
    with b.conexao:
        b.conexao.execute("INSERT INTO consultas_nsu(cnpj,nsu,tentado_em) VALUES (?,?,datetime('now','-2 hours'))",(CNPJ,'000000000000011'))
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',lambda *a:resposta(11))
    assert recuperar_intervalos(b,CNPJ,'33',None)==1
    b.fechar()

def test_metadados_do_documento_ignorado_contam_na_conferencia_sem_xml(tmp_path,monkeypatch):
    path,b=banco(tmp_path,11)
    xml=b'<outroDocumento>teste</outroDocumento>'
    doc=base64.b64encode(gzip.compress(xml)).decode()
    retorno=f'<retDistDFeInt><cStat>138</cStat><ultNSU>20</ultNSU><maxNSU>20</maxNSU><docZip NSU="11" schema="outro">{doc}</docZip></retDistDFeInt>'
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',lambda *a:retorno)
    assert recuperar_intervalos(b,CNPJ,'33',None)==0
    assert b.conexao.execute('SELECT xml,classificacao FROM documentos_nsu').fetchone()==(b'','ignorado')
    assert read_web_status(path,CNPJ).complete
    b.fechar()

def test_recuperacao_em_sqlcipher(tmp_path,monkeypatch):
    from nfe_consulta.seguranca_banco import migrar_banco
    path,b=banco(tmp_path,11);b.fechar()
    seguro=tmp_path/'seguro.db';migrar_banco(path,seguro,'senha-segura-teste')
    b=BancoManifestacoes(str(seguro),senha='senha-segura-teste')
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',lambda *a:resposta(11))
    assert recuperar_intervalos(b,CNPJ,'33',None)==1
    assert read_web_status(seguro,CNPJ,password='senha-segura-teste').complete
    b.fechar()

def test_integracao_sincronizacao_com_cache_recupera_lacuna(tmp_path,monkeypatch):
    from nfe_consulta.sincronizacao import sincronizar
    path,b=banco(tmp_path,11)
    calls=[]
    def soap(xml,*args):
        assert '<consNSU>' in xml
        calls.append(1);return resposta(11)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',soap)
    resumo=sincronizar(b,CNPJ,'33',None,recuperar_lacunas=True)
    assert resumo.eventos_novos==1
    assert calls==[1]
    assert read_web_status(path,CNPJ).complete
    b.fechar()

def test_banco_anterior_a_migracao_mantem_fila_e_acorda_agendador(tmp_path):
    from types import SimpleNamespace
    from nfe_consulta.web.scheduler import proxima_recuperacao_nsu
    path,b=banco(tmp_path,11)
    with b.conexao:
        b.conexao.execute('DROP TABLE consultas_nsu')
        b.conexao.execute('DROP TABLE documentos_nsu')
    b.fechar()
    status=read_web_status(path,CNPJ)
    assert status.recovery_pending
    assert status.nsu_gaps
    settings=SimpleNamespace(database_path=path,database_path_file=tmp_path/'ausente',current_database_password=lambda:None)
    assert proxima_recuperacao_nsu(settings) is not None

def test_resumo_separa_consulta_atual_e_recuperacao(tmp_path,monkeypatch):
    from datetime import datetime, timedelta, timezone
    from nfe_consulta.sincronizacao import sincronizar
    path,b=banco(tmp_path,11)
    with b.conexao:
        b.conexao.execute("UPDATE estado_distribuicao SET atualizado_em=datetime('now','-2 hours')")
    def soap(xml,*args):
        if '<consNSU>' in xml:return resposta(11)
        return resposta(99)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows',soap)
    resumo=sincronizar(b,CNPJ,'33',None,recuperar_lacunas=True)
    assert resumo.somente_recuperacao
    assert not resumo.completo
    assert resumo.documentos_atuais==0
    assert resumo.manifestacoes_atuais==0
    assert resumo.documentos_recuperados==1
    assert resumo.manifestacoes_recuperadas==1
    assert resumo.eventos_novos==1
    status=read_web_status(path,CNPJ)
    assert status.recovery_intervals==(('000000000000011','000000000000011',1,1),)
    b.fechar()


def test_recuperacao_usa_20_e_nao_ultrapassa_na_segunda_execucao(tmp_path, monkeypatch):
    _, b = banco(tmp_path, 45)
    calls = []
    def soap(xml, *args):
        n = xml.split('<NSU>')[1].split('</NSU>')[0]
        calls.append(n)
        return resposta(n)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows', soap)
    try:
        recuperar_intervalos(b, CNPJ, '33', None)
        assert len(calls) == 20
        recuperar_intervalos(b, CNPJ, '33', None)
        assert len(calls) == 20
        assert b.proximo_nsu_faltante(CNPJ) == '000000000000031'
    finally:
        b.fechar()


def test_recuperacao_prioritaria_nao_dispara_dist_nsu_que_poderia_rejeitar(tmp_path, monkeypatch):
    from nfe_consulta.sincronizacao import sincronizar
    _, b = banco(tmp_path, 45)
    with b.conexao:
        b.conexao.execute("UPDATE estado_distribuicao SET atualizado_em=datetime('now','-2 hours')")
    def soap(xml, *args):
        assert '<consNSU>' in xml
        return resposta(xml.split('<NSU>')[1].split('</NSU>')[0])
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows', soap)
    try:
        resumo = sincronizar(b, CNPJ, '33', None, recuperar_lacunas=True)
        assert resumo.somente_recuperacao
        assert resumo.documentos_recuperados == 20
        assert resumo.documentos_atuais == 0
        assert b.obter_estado(CNPJ) == ('000000000000020',)*2
    finally:
        b.fechar()


def test_apos_recuperar_intervalo_volta_a_consultar_documentos_novos(tmp_path, monkeypatch):
    from nfe_consulta.sincronizacao import sincronizar
    _, b = banco(tmp_path, 11)
    calls = []
    def soap(xml, *args):
        calls.append(xml)
        return resposta(11) if '<consNSU>' in xml else resposta(99)
    monkeypatch.setattr('nfe_consulta.distribuicao._enviar_soap_windows', soap)
    try:
        assert sincronizar(b, CNPJ, '33', None, recuperar_lacunas=True).somente_recuperacao
        with b.conexao:
            b.conexao.execute("UPDATE estado_distribuicao SET atualizado_em=datetime('now','-2 hours')")
        resumo = sincronizar(b, CNPJ, '33', None, recuperar_lacunas=True)
        assert not resumo.somente_recuperacao
        assert resumo.documentos_atuais == 1
        assert '<ultNSU>000000000000020</ultNSU>' in calls[-1]
    finally:
        b.fechar()
