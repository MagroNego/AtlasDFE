"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useAtlasSession } from "./atlas-frame";
import { Janela } from "./janela";

type Fluxo = "emissao" | "recebimento";
type Nota = {
  chave: string;
  numero: number;
  serie: number;
  emissao: string;
  emitenteCnpj: string;
  emitente: string;
  destinatario: string;
  valor: number;
  recebidoEm: string;
};
type Caixa = { notas: Nota[]; mais: boolean };
const dataHora = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo",
});
const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function CaixaXml({ fluxo }: { fluxo: Fluxo }) {
  const { session, refreshSession } = useAtlasSession();
  const [filtro, setFiltro] = useState({ busca: "", pagina: 1 });
  const [caixa, setCaixa] = useState<Caixa>();
  const [erro, setErro] = useState("");
  const [abrirConfig, setAbrirConfig] = useState(false);
  const emissao = fluxo === "emissao";
  const api = `/api/caixa-xml/${fluxo}`;

  useEffect(() => {
    const controller = new AbortController();
    setErro("");
    setCaixa(undefined);
    const params = new URLSearchParams({ busca: filtro.busca, pagina: String(filtro.pagina) });
    async function carregar() {
      try {
        const response = await fetch(`${api}?${params}`, { signal: controller.signal });
        if (response.status === 401 || response.status === 403) await refreshSession();
        if (!response.ok) {
          const problem = await response.json().catch(() => null);
          throw new Error(problem?.erro ?? "Não foi possível carregar os XMLs.");
        }
        setCaixa(await response.json());
      } catch (reason) {
        if (!controller.signal.aborted)
          setErro(reason instanceof Error ? reason.message : "Não foi possível carregar os XMLs.");
      }
    }
    void carregar();
    return () => controller.abort();
  }, [api, filtro, refreshSession]);

  function buscar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const busca = String(new FormData(event.currentTarget).get("busca") ?? "").trim();
    setFiltro({ busca, pagina: 1 });
  }

  return <section className="tela-fiscal caixa-xml">
    <div className="titulo-fiscal">
      <h1>{emissao ? "XMLs recebidos por API" : "Recebimento"}</h1>
      <div className="form-acoes">
        {emissao && <Link href="/emissao" className="acao">Voltar à Emissão</Link>}
        {session.administrador && <button type="button" className="secundario" aria-haspopup="dialog"
          onClick={() => setAbrirConfig(true)}>Configurar receptor</button>}
      </div>
    </div>
    <section className="painel-fiscal">
      <h2>{emissao ? "NF-e de emissão própria" : "NF-e de fornecedores"}</h2>
      <p className="muted">O Atlas arquiva o XML recebido. A autorização fiscal do documento não foi verificada.</p>
      <form className="filtro-itens" onSubmit={buscar}>
        <label>Chave de acesso ou número<input name="busca" type="search" maxLength={44}
          inputMode="numeric" autoComplete="off" /></label>
        <button type="submit" className="secundario">Buscar</button>
        <button type="button" className="secundario" onClick={() => setFiltro({ ...filtro })}>Atualizar</button>
      </form>
      {erro && <p role="alert" className="erro">{erro}</p>}
      {!caixa && !erro && <p role="status">Carregando XMLs…</p>}
      {caixa && (caixa.notas.length === 0 ? <p role="status">Nenhum XML encontrado.</p>
        : <div className="resultado">
          <div className="tabela-rolagem" tabIndex={0} role="region" aria-label="XMLs arquivados">
            <table className="tabela caixa-xml-tabela" role="table">
              <thead role="rowgroup"><tr role="row">
                <th scope="col" role="columnheader">NF-e / Série</th>
                <th scope="col" role="columnheader">{emissao ? "Destinatário" : "Emitente"}</th>
                <th scope="col" role="columnheader">Emissão</th>
                <th scope="col" role="columnheader">Valor</th>
                <th scope="col" role="columnheader">Recebido pelo Atlas</th>
                <th scope="col" role="columnheader">Arquivo</th>
              </tr></thead>
              <tbody role="rowgroup">{caixa.notas.map(nota => <tr key={nota.chave} role="row">
                <th scope="row" role="rowheader"><RotuloMovel>NF-e / Série</RotuloMovel>{nota.numero} / {nota.serie}</th>
                <td role="cell" className="caixa-xml-parte">
                  <RotuloMovel>{emissao ? "Destinatário" : "Emitente"}</RotuloMovel>
                  {emissao ? nota.destinatario : <>{nota.emitente}<br /><small>{nota.emitenteCnpj}</small></>}
                </td>
                <td role="cell"><RotuloMovel>Emissão</RotuloMovel>{nota.emissao.split("-").reverse().join("/")}</td>
                <td role="cell"><RotuloMovel>Valor</RotuloMovel>{moeda.format(nota.valor)}</td>
                <td role="cell" className="caixa-xml-recebido"><RotuloMovel>Recebido pelo Atlas</RotuloMovel>
                  {dataHora.format(new Date(nota.recebidoEm))}</td>
                <td role="cell" className="caixa-xml-download">
                  <a href={`${api}/${nota.chave}/arquivo`} className="acao" aria-label={`Baixar XML da NF-e ${nota.numero}`}>Baixar XML</a>
                </td>
              </tr>)}</tbody>
            </table>
          </div>
        </div>)}
      {caixa && (caixa.mais || filtro.pagina > 1) && <nav className="paginacao" aria-label="Páginas dos XMLs">
        <button type="button" className="secundario" disabled={filtro.pagina === 1}
          onClick={() => setFiltro({ ...filtro, pagina: filtro.pagina - 1 })}>Anterior</button>
        <span>Página {filtro.pagina}</span>
        <button type="button" className="secundario" disabled={!caixa.mais}
          onClick={() => setFiltro({ ...filtro, pagina: filtro.pagina + 1 })}>Próxima</button>
      </nav>}
    </section>
    {session.administrador && abrirConfig && <ConfigurarReceptor fluxo={fluxo} fechar={() => setAbrirConfig(false)} />}
  </section>;
}

function RotuloMovel({ children }: { children: string }) {
  return <span className="caixa-xml-rotulo" aria-hidden="true">{children}</span>;
}

function ConfigurarReceptor({ fluxo, fechar }: { fluxo: Fluxo; fechar: () => void }) {
  const { session, refreshSession } = useAtlasSession();
  const [ativa, setAtiva] = useState<boolean>();
  const [chave, setChave] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmando, setConfirmando] = useState<"POST" | "DELETE">();
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const api = `/api/admin/receptor-xml/${fluxo}/credencial`;

  useEffect(() => {
    setEndpoint(`${location.origin}/api/receptor-xml/${fluxo}`);
    const controller = new AbortController();
    async function checar() {
      try {
        const response = await fetch(api, { signal: controller.signal });
        if (response.status === 401 || response.status === 403) await refreshSession();
        if (!response.ok) throw new Error("Não foi possível consultar a credencial.");
        const result = await response.json();
        if (!controller.signal.aborted) setAtiva(result.ativa);
      } catch {
        if (!controller.signal.aborted) setErro("Não foi possível consultar a credencial. Feche a janela para tentar novamente.");
      }
    }
    void checar();
    return () => controller.abort();
  }, [api, fluxo, refreshSession]);

  async function alterar(method: "POST" | "DELETE") {
    if (busy) return;
    if (!window.isSecureContext) {
      setErro("Abra o Atlas por HTTPS ou localhost para gerenciar a chave.");
      return;
    }
    setBusy(true);
    setErro("");
    setAviso("");
    try {
      const response = await fetch(api, { method, headers: { "X-CSRF-TOKEN": session.token } });
      if (response.status === 401 || response.status === 403) await refreshSession();
      if (!response.ok) throw new Error("Não foi possível atualizar a credencial.");
      setChave(method === "POST" ? (await response.json()).chave : "");
      setAtiva(method === "POST");
      setConfirmando(undefined);
    } catch (reason) {
      setErro(reason instanceof Error ? reason.message : "Não foi possível atualizar a credencial.");
    } finally {
      setBusy(false);
    }
  }

  async function copiar(value: string, descricao: string) {
    setAviso("");
    try {
      await navigator.clipboard.writeText(value);
      setAviso(`${descricao} copiada.`);
    } catch {
      setAviso("Selecione o valor no campo e copie manualmente.");
    }
  }

  return <Janela titulo="Receptor de XML" busy={busy} onClose={fechar}>
    <p>Configure o emissor ou ERP para enviar um XML <code>nfeProc</code> por POST, com a chave no cabeçalho <code>Authorization: Bearer</code>.</p>
    <label>URL do receptor<input readOnly value={endpoint} onFocus={event => event.currentTarget.select()} /></label>
    <button type="button" className="secundario" onClick={() => void copiar(endpoint, "URL")}>Copiar URL</button>
    {ativa !== undefined && <p role="status">Receptor {ativa ? "ativo" : "desativado"}.</p>}
    {chave && <div>
      <label>Chave da API<input readOnly value={chave} onFocus={event => event.currentTarget.select()} /></label>
      <p>Copie a chave antes de fechar. Ela é exibida uma única vez.</p>
      <button type="button" className="secundario" onClick={() => void copiar(chave, "Chave")}>Copiar chave</button>
    </div>}
    {confirmando && <p>{confirmando === "POST" ? "A chave anterior perderá acesso. Atualize o sistema que envia os XMLs."
      : "O receptor deixará de aceitar novos XMLs até que uma chave seja gerada."}</p>}
    <div className="form-acoes resultado">
      {confirmando ? <>
        <button type="button" disabled={busy} onClick={() => void alterar(confirmando)}>
          {confirmando === "POST" ? "Confirmar nova chave" : "Confirmar desativação"}
        </button>
        <button type="button" className="secundario" disabled={busy} onClick={() => setConfirmando(undefined)}>Voltar</button>
      </> : <>
        <button type="button" disabled={busy || ativa === undefined}
          onClick={() => ativa ? setConfirmando("POST") : void alterar("POST")}>{ativa ? "Gerar nova chave" : "Gerar chave"}</button>
        {ativa && <button type="button" className="secundario" disabled={busy}
          onClick={() => setConfirmando("DELETE")}>Desativar receptor</button>}
      </>}
    </div>
    {aviso && <p role="status" className="mensagem">{aviso}</p>}
    {erro && <p role="alert" className="erro">{erro}</p>}
  </Janela>;
}
