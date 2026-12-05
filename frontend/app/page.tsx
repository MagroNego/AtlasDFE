"use client";

import { SeletorArquivo } from "./seletor-arquivo";
import { CampoData, periodoParam } from "./periodo";
import { ExportarArquivo } from "./exportar-arquivo";
import { notificarDownload } from "./estado-download";
import { Fragment, useState, type FormEvent } from "react";
import { useAtlasSession } from "./atlas-frame";
import { EventosNota, ResumoCtes, ResumoManifestacoes, rotulosAcoes, type AcaoNota, type ResultadoConsulta } from "./eventos-nota";
import { ItensNota, type ItemNota } from "./itens-nota";

export default function Consulta() {
  const { session, refreshSession } = useAtlasSession();
  const [detalhe, setDetalhe] = useState<{ chave: string; tipo: AcaoNota; itens?: ItemNota[] }>();
  const [termo, setTermo] = useState("");
  const [pagina, setPagina] = useState(1);
  const [cursores, setCursores] = useState<(string | undefined)[]>([]);
  const [resultado, setResultado] = useState<ResultadoConsulta>();
  const [erro, setErro] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [exportando, setExportando] = useState(false);
  const [erroLote, setErroLote] = useState("");
  const [copia, setCopia] = useState<{ chave: string; sucesso: boolean }>();

  async function consultar(valor: string, paginaAlvo: number, apos?: string) {
    if (ocupado) return;
    setOcupado(true);
    setBuscando(true);
    setErro("");
    try {
      const parametros = new URLSearchParams(valor);
      parametros.set("pagina", String(paginaAlvo));
      if (apos) parametros.set("apos", apos);
      const resposta = await fetch(`/api/consulta?${parametros}`);
      if (resposta.status === 401) {
        setResultado(undefined);
        await refreshSession();
        return;
      }
      if (resposta.status === 400) {
        const falha = await resposta.json().catch(() => null);
        setErro(falha?.erro ?? "Confira os filtros informados.");
        return;
      }
      if (!resposta.ok) throw new Error();
      setResultado(await resposta.json());
      setDetalhe(undefined);
      setCopia(undefined);
      setPagina(paginaAlvo);
      setCursores(anteriores => [...anteriores.slice(0, paginaAlvo - 1), apos]);
      setTermo(valor);
    } catch {
      setErro("A Consulta está indisponível. Tente novamente.");
    } finally {
      setOcupado(false);
      setBuscando(false);
    }
  }

  function buscar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    try {
      const filtros = periodoParam(new FormData(evento.currentTarget));
      if (!filtros.size) { setErro("Informe pelo menos um filtro."); return; }
      void consultar(filtros.toString(), 1);
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Confira os filtros.");
    }
  }

  async function exportarLote(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (exportando) return;
    setExportando(true);
    setErroLote("");
    try {
      const resposta = await fetch("/api/consulta/lote/gerar", {
        method: "POST", headers: { "X-CSRF-TOKEN": session.token }, body: new FormData(evento.currentTarget),
      });
      if (resposta.status === 401) {
        await refreshSession();
        return;
      }
      if (!resposta.ok) {
        const falha = await resposta.json().catch(() => null);
        throw new Error(falha?.erro ?? "Não foi possível exportar o TXT.");
      }
      await notificarDownload(resposta, "Consulta por TXT");
    } catch (erro) {
      setErroLote(erro instanceof Error ? erro.message : "Não foi possível exportar o TXT.");
    } finally {
      setExportando(false);
    }
  }

  function limpar() {
    setCursores([]);
    setResultado(undefined);
    setDetalhe(undefined);
    setCopia(undefined);
    setErro("");
  }

  async function abrirDetalhe(chave: string, tipo: AcaoNota) {
    if (ocupado) return;
    if (detalhe?.chave === chave && detalhe.tipo === tipo) {
      setDetalhe(undefined);
      return;
    }
    setErro("");
    if (tipo !== "itens") {
      setDetalhe({ chave, tipo });
      return;
    }
    setOcupado(true);
    try {
      const resposta = await fetch(`/api/emissao/${encodeURIComponent(chave)}/itens`);
      if (resposta.status === 401) {
        setResultado(undefined);
        await refreshSession();
        return;
      }
      if (!resposta.ok) throw new Error();
      setDetalhe({ chave, tipo, itens: await resposta.json() });
    } catch {
      setErro("Não foi possível abrir os itens.");
    } finally {
      setOcupado(false);
    }
  }

  async function copiarChave(chave: string) {
    try {
      await navigator.clipboard.writeText(chave);
      setCopia({ chave, sucesso: true });
    } catch {
      setCopia({ chave, sucesso: false });
    }
  }

  return <section className="tela-fiscal tela-consulta">
    <div className="titulo-fiscal"><h1>Consulta</h1></div>
    <form className="filtros-fiscais painel-fiscal" onSubmit={buscar} onReset={limpar}>
      <h2>Filtros</h2>
      <div className="campos-fiscais campos-consulta">
        <CampoData name="inicio" label="Data inicial do evento" />
        <CampoData name="fim" label="Data final do evento" />
        <label>Número da NF
          <input name="numero" inputMode="numeric" autoComplete="off" placeholder="Ex.: 96203" />
        </label>
        <label>Chave NF-e
          <input name="chave" inputMode="numeric" autoComplete="off" placeholder="44 dígitos" />
        </label>
        <label>Manifestação
          <select name="codigo">
            <option value="">Todas</option>
            <option value="210200">Confirmação da Operação</option>
            <option value="210210">Ciência da Operação</option>
            <option value="210220">Desconhecimento da Operação</option>
            <option value="210240">Operação não Realizada</option>
            <option value="110110">Carta de Correção</option>
          </select>
        </label>
        <label>Situação
          <select name="situacao">
            <option value="">Todas</option>
            <option value="autorizada">Sem cancelamento registrado</option>
            <option value="cancelada">Cancelada</option>
          </select>
        </label>
      </div>
      <div className="acoes-filtros">
        <button type="reset" className="secundario" disabled={ocupado}>Limpar</button>
        <button disabled={ocupado}>{ocupado ? "Consultando…" : "Consultar"}</button>
      </div>
    </form>
    {erro && <p role="alert" className="erro">{erro}</p>}
    {ocupado && <p className="sr-only" role="status">Consultando documentos…</p>}
    {resultado && <div className="resultado painel-fiscal" aria-busy={ocupado}>
      {buscando && <p className="muted">Atualizando. Resultados da consulta anterior abaixo.</p>}
      {!buscando && resultado.notas.length > 0 && <div className="resultado-barra">
        <ExportarArquivo key={termo} href={`/api/consulta/excel?${termo}`}>Exportar Excel</ExportarArquivo>
      </div>}
      {!resultado.notas.length ? <p className="mensagem" role="status">Nenhuma NF-e localizada nesta cópia.</p>
        : <div key={pagina} className="tabela-rolagem" tabIndex={0} role="region" aria-label="Resultados da consulta">
          <table className="tabela tabela-consulta" role="table">
            <thead role="rowgroup"><tr role="row">
              <th scope="col" role="columnheader">Ações</th>
              <th scope="col" role="columnheader">NF-e</th>
              <th scope="col" role="columnheader">Chave de acesso</th>
              <th scope="col" role="columnheader">Última manifestação registrada</th>
              <th scope="col" role="columnheader">Situação da NF-e</th>
              <th scope="col" role="columnheader">Situação do CT-e</th>
            </tr></thead>
            <tbody role="rowgroup">
              {resultado.notas.map(nota => {
                const detalheAberto = detalhe?.chave === nota.chave ? detalhe : undefined;
                const estadoCopia = copia?.chave === nota.chave ? copia : undefined;
                const { eventos, ctes, cancelada } = nota.detalhe;
                const visiveis = nota.eventosFiltrados ?? eventos;
                const totalEventos = `${visiveis.length} ${visiveis.length === 1 ? "evento" : "eventos"}`;
                const temCarta = eventos.some(evento => evento.codigo === "110110");
                const acoes: AcaoNota[] = ["eventos"];
                if (nota.temItens) acoes.unshift("itens");
                if (temCarta) acoes.push("cce");
                if (ctes.length > 0) acoes.push("cte");
                return <Fragment key={nota.chave}>
                  <tr role="row" className={detalheAberto ? "consulta-nota aberta" : "consulta-nota"}>
                    <td role="cell">
                      <div className="acoes-nota">
                        {acoes.map(tipo => <button key={tipo} type="button" className="secundario compacto acao-nota"
                          disabled={ocupado} aria-expanded={detalheAberto?.tipo === tipo}
                          aria-controls={detalheAberto?.tipo === tipo ? `detalhe-${nota.chave}` : undefined}
                          aria-label={`${rotulosAcoes[tipo]} da NF-e ${nota.numero}, série ${nota.serie}${tipo === "eventos" ? ` · ${totalEventos}` : ""}`}
                          onClick={() => void abrirDetalhe(nota.chave, tipo)}>{rotulosAcoes[tipo]}</button>)}
                      </div>
                    </td>
                    <th scope="row" role="rowheader">{nota.numero}</th>
                    <td role="cell">
                      <div className="consulta-chave">
                        <code>{nota.chave}</code>
                        <button type="button" className="secundario copiar-chave" title="Copiar chave"
                          aria-label={`Copiar chave da NF-e ${nota.numero}, série ${nota.serie}`}
                          onClick={() => void copiarChave(nota.chave)}>
                          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
                            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            {estadoCopia?.sucesso
                              ? <path d="m5 12 4 4L19 6" />
                              : <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 4H6a2 2 0 0 0-2 2v10" /></>}
                          </svg>
                        </button>
                      </div>
                      {estadoCopia && <p role={estadoCopia.sucesso ? "status" : "alert"} className={estadoCopia.sucesso ? "sr-only" : "consulta-copia-erro"}>
                        {estadoCopia.sucesso ? "Chave de acesso copiada." : "Selecione a chave para copiá-la manualmente."}
                      </p>}
                    </td>
                    <td role="cell" className="consulta-manifestacao"><ResumoManifestacoes eventos={eventos} /></td>
                    <td role="cell" className="consulta-situacao">{cancelada
                      ? <span className="selo selo-cancelado">Cancelada</span>
                      : <span className="situacao-sem-cancelamento">Sem cancelamento</span>}</td>
                    <td role="cell" className="consulta-cte">
                      <span className="consulta-cte-rotulo" aria-hidden="true">CT-e</span>
                      <ResumoCtes ctes={ctes} />
                    </td>
                  </tr>
                  {detalheAberto && <tr key={detalheAberto.tipo} role="row" className="linha-detalhe" id={`detalhe-${nota.chave}`}>
                    <td role="cell" colSpan={6}>
                      {detalheAberto.tipo === "itens"
                        ? <ItensNota chave={nota.chave} items={detalheAberto.itens ?? []} />
                        : <EventosNota detalhe={detalheAberto.tipo === "eventos"
                            ? { ...nota.detalhe, eventos: visiveis } : nota.detalhe} tipo={detalheAberto.tipo} />}
                    </td>
                  </tr>}
                </Fragment>;
              })}
            </tbody>
          </table>
        </div>}
      {(pagina > 1 || resultado.mais) && <nav className="paginacao" aria-label="Páginas de resultados">
        <button className="secundario" disabled={ocupado || pagina === 1}
          onClick={() => void consultar(termo, pagina - 1, cursores[pagina - 2])}>Anterior</button>
        <span>Página {pagina}</span>
        <button className="secundario" disabled={ocupado || !resultado.mais}
          onClick={() => void consultar(termo, pagina + 1, resultado.notas.at(-1)?.chave)}>Próxima</button>
      </nav>}
    </div>}
    {session.podeExportar !== false && <form className="filtros-fiscais painel-fiscal consulta-lote" onSubmit={exportarLote}>
      <h2>Consulta por arquivo</h2>
      <div className="campos-fiscais campos-lote">
        <label>Conteúdo do TXT
          <select name="tipo"><option value="chaves">Chaves de NF-e</option><option value="numeros">Números de NF-e</option></select>
        </label>
        <SeletorArquivo name="arquivo" accept=".txt,text/plain" titulo="Selecionar arquivo TXT"
          ajuda="Uma chave ou número por linha. Até 10.000 entradas e 2 MiB." disabled={exportando}
          onSelect={() => setErroLote("")} />
        <button className="secundario" disabled={exportando}>{exportando ? "Enviando pedido…" : "Gerar Excel"}</button>
      </div>
      {erroLote && <p role="alert" className="erro">{erroLote}</p>}
    </form>}
  </section>;
}
