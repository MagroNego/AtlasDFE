"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAtlasSession } from "../../atlas-frame";

const api = "/api/emissao/integracoes";
const fontes = { synchro: "Synchro DFE", mastersaf: "MasterSaf", outra: "Outro emissor" };
type Fonte = keyof typeof fontes;
type Resultado = { erro: string | null; lote: number | null; notas: number; duplicatas: number; erros: number };
type Configuracao = {
  fonte: Fonte;
  url: string;
  autenticacao: "bearer" | "api-key";
  automatica: boolean;
  ultimaTentativa: string | null;
  resultado: Resultado | null;
};
type Painel = { fontes: Configuracao[]; origens: string[] };
const dataHora = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});

export default function SincronizacaoEmissao() {
  const { session, refreshSession } = useAtlasSession();
  const [painel, setPainel] = useState<Painel>();
  const [fonte, setFonte] = useState<Fonte>("synchro");
  const [chave, setChave] = useState("");
  const [editando, setEditando] = useState(false);
  const [versaoForm, setVersaoForm] = useState(0);
  const [ocupado, setOcupado] = useState("");
  const [aviso, setAviso] = useState<{ erro: boolean; texto: string }>();
  const config = painel?.fontes.find(item => item.fonte === fonte);

  const carregar = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(api, { signal, cache: "no-store" });
    if (response.status === 401 || response.status === 403) await refreshSession();
    if (!response.ok) throw new Error("Não foi possível carregar as integrações de Emissão.");
    setPainel(await response.json());
  }, [refreshSession]);

  useEffect(() => {
    if (!session.administrador) return;
    const controller = new AbortController();
    void carregar(controller.signal).catch(error => {
      if (!controller.signal.aborted) setAviso({ erro: true, texto: error.message });
    });
    return () => controller.abort();
  }, [session.administrador, carregar]);

  async function executar(salvar: boolean, dados?: FormData) {
    if (ocupado || (!salvar && editando)) return;
    if (salvar && !window.isSecureContext) {
      setAviso({ erro: true, texto: "Abra o Atlas por HTTPS ou localhost para enviar a chave da API." });
      return;
    }
    setOcupado(salvar ? "Salvando…" : "Sincronizando…");
    setAviso(undefined);
    try {
      const response = await fetch(`${api}/${fonte}${salvar ? "" : "/sincronizar"}`, {
        method: salvar ? "PUT" : "POST",
        headers: { "X-CSRF-TOKEN": session.token, ...(salvar ? { "Content-Type": "application/json" } : {}) },
        body: dados && JSON.stringify({
          url: dados.get("url"), autenticacao: dados.get("autenticacao"),
          chave, automatica: dados.has("automatica"),
        }),
      });
      if (response.status === 401 || response.status === 403) await refreshSession();
      const resultado = response.status === 204 ? null : await response.json().catch(() => null);
      if (!response.ok) throw new Error(resultado?.erro ?? (response.status === 429
        ? "Aguarde um minuto antes de sincronizar novamente." : "Não foi possível concluir a operação."));
      if (salvar) {
        setChave("");
        setEditando(false);
      }
      try {
        await carregar();
        if (salvar) setVersaoForm(version => version + 1);
        if (salvar) setAviso({ erro: false, texto: "Configuração salva." });
      } catch {
        if (salvar) setPainel(undefined);
        setAviso({ erro: true, texto: salvar
          ? "Configuração salva. Recarregue a página para atualizar os dados."
          : resultado?.erro ?? "Sincronização concluída. Atualize o status para consultar o resultado." });
      }
    } catch (error) {
      setAviso({ erro: true, texto: error instanceof Error ? error.message : "Falha ao processar a solicitação." });
    } finally {
      setOcupado("");
    }
  }

  function salvar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void executar(true, new FormData(event.currentTarget));
  }

  return <section className="tela-fiscal tela-emissao tela-integracoes">
    <div className="titulo-fiscal"><h1>Sincronização por API</h1><Link href="/emissao" className="acao">Voltar à Emissão</Link></div>
    {!session.administrador && <p className="erro" role="alert">Somente administradores podem configurar a sincronização.</p>}
    {aviso && <p className={aviso.erro ? "erro" : "mensagem"} role={aviso.erro ? "alert" : "status"}>{aviso.texto}</p>}
    {session.administrador && !painel && (aviso
      ? <button type="button" className="secundario" onClick={() => {
        setAviso(undefined);
        void carregar().catch(error => setAviso({ erro: true, texto: error.message }));
      }}>Recarregar configurações</button>
      : <p role="status">Carregando integrações…</p>)}
    {session.administrador && painel && <>
      <section className="painel-fiscal">
        <h2>Origem dos XMLs</h2>
        <p>Use uma rota HTTPS que entregue o XML de uma NF-e própria ou um ZIP com os XMLs de emissão.</p>
        <p>Se o emissor oferecer SOAP ou retornar JSON, use uma rota adaptadora que entregue o arquivo.</p>
        {painel.origens.length === 0 && <p className="mensagem">Autorize a origem HTTPS na configuração do servidor Atlas para cadastrar uma integração.</p>}
        <div className="campos-fiscais seletor-emissor">
          <label>Emissor<select value={fonte} disabled={!!ocupado || editando} onChange={event => {
            setFonte(event.target.value as Fonte);
            setChave("");
            setAviso(undefined);
          }}>
            {Object.entries(fontes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
        </div>
        <form key={`${fonte}:${versaoForm}`} onSubmit={salvar} onChange={() => setEditando(true)}>
          <div className="campos-fiscais campos-integracao">
            <label>URL de download<input name="url" type="url" maxLength={2048} defaultValue={config?.url}
              placeholder="https://emissor.exemplo.br/notas/xml" required disabled={!!ocupado} /></label>
            <label>Autenticação<select name="autenticacao" defaultValue={config?.autenticacao ?? "bearer"} disabled={!!ocupado}>
              <option value="bearer">Bearer</option><option value="api-key">X-API-Key</option>
            </select></label>
            <label>Chave da API<input type="password" value={chave} onChange={event => setChave(event.target.value)}
              placeholder={config ? "Em branco mantém a chave" : undefined} autoComplete="new-password"
              maxLength={2048} required={!config} disabled={!!ocupado} /></label>
          </div>
          <label className="inline-check"><input type="checkbox" name="automatica" defaultChecked={config?.automatica}
            disabled={!!ocupado} /> Sincronizar automaticamente a cada 15 minutos</label>
          {editando && <p className="muted" role="status">Salve ou descarte as alterações antes de sincronizar.</p>}
          <div className="form-acoes">
            <button disabled={!!ocupado || painel.origens.length === 0}>Salvar configuração</button>
            <button type="button" className="secundario" disabled={!!ocupado || !config || editando}
              onClick={() => void executar(false)}>Sincronizar agora</button>
            {editando && <button type="button" className="secundario" disabled={!!ocupado} onClick={() => {
              setChave("");
              setEditando(false);
              setVersaoForm(version => version + 1);
            }}>Descartar alterações</button>}
            {ocupado && <span role="status">{ocupado}</span>}
          </div>
        </form>
      </section>
      {config && <section className="painel-fiscal">
        <h2>Última sincronização</h2>
        {config.ultimaTentativa && <p>{dataHora.format(new Date(config.ultimaTentativa))}</p>}
        {config.resultado?.erro
          ? <p className="erro" role="alert">{config.resultado.erro}</p>
          : <p role="status">{config.resultado?.lote
            ? `${config.resultado.notas} nota(s) importada(s) · ${config.resultado.duplicatas} já existente(s)`
            : config.resultado ? "Nenhum arquivo novo disponível." : "Aguardando a primeira sincronização."}</p>}
        <div className="form-acoes">
          {config.resultado?.lote && <Link href="/admin/importacoes" className="acao">Ver lote {config.resultado.lote}</Link>}
          <button type="button" className="secundario" disabled={!!ocupado || editando} onClick={() => void carregar().catch(error =>
            setAviso({ erro: true, texto: error.message }))}>Atualizar status</button>
        </div>
      </section>}
    </>}
  </section>;
}
