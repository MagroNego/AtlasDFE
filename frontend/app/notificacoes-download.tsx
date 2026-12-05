"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { downloadSolicitado, estadoDownload, tipoDownload, type Download, type PedidoDownload } from "./estado-download";
import { downloadNovo, recentes, useFilaDownload } from "./fila-download";

export function NotificacoesDownload() {
  const raiz = useRef<HTMLDivElement>(null);
  const sino = useRef<HTMLButtonElement>(null);
  const anteriores = useRef<Download[] | undefined>(undefined);
  const { arquivos, erro, painelAberto: aberto, setPainelAberto: setAberto } = useFilaDownload();
  const [pedidos, setPedidos] = useState<PedidoDownload[]>([]);
  const [aviso, setAviso] = useState<{ titulo: string; rotulo: string }>();

  useEffect(() => {
    function solicitar(evento: Event) {
      const pedido = (evento as CustomEvent<PedidoDownload>).detail;
      setPedidos(anteriores => [pedido, ...anteriores].slice(0, 25));
      setAviso({ titulo: "Arquivo na fila", rotulo: pedido.rotulo });
    }
    window.addEventListener(downloadSolicitado, solicitar);
    return () => window.removeEventListener(downloadSolicitado, solicitar);
  }, []);

  useEffect(() => {
    const pendentes = anteriores.current?.filter(item => !item.concluidoEm);
    anteriores.current = arquivos;
    if (aberto || !pendentes?.length) return;
    const finalizado = arquivos?.find(item => downloadNovo(item) && pendentes.some(pendente => pendente.id === item.id));
    if (finalizado) {
      setAviso({
        titulo: finalizado.estado === "pronto" ? "Pronto para baixar" : "Falha no download",
        rotulo: tipoDownload[finalizado.tipo] ?? "Arquivo",
      });
    }
  }, [aberto, arquivos]);

  useEffect(() => {
    if (!aviso) return;
    const timer = setTimeout(() => setAviso(undefined), 4500);
    return () => clearTimeout(timer);
  }, [aviso]);

  useEffect(() => {
    if (!aberto) return;
    const fecharFora = (evento: PointerEvent) => {
      if (evento.target instanceof Node && !raiz.current?.contains(evento.target)) setAberto(false);
    };
    document.addEventListener("pointerdown", fecharFora);
    return () => document.removeEventListener("pointerdown", fecharFora);
  }, [aberto, setAberto]);

  const pendentes = arquivos?.filter(item => !item.concluidoEm).length ?? 0;
  const processando = arquivos?.some(item => !item.concluidoEm && item.estado !== "na_fila");
  const novos = arquivos?.filter(downloadNovo).length ?? 0;
  const total = pendentes + novos;

  return <div className="notificacoes-download" ref={raiz} onKeyDown={evento => {
    if (evento.key === "Escape" && aberto) {
      evento.stopPropagation();
      setAberto(false);
      sino.current?.focus();
    }
  }}>
    <button type="button" ref={sino} className="secundario controle-icone sino-download" title="Notificações de downloads"
      data-processando={processando || undefined}
      aria-label={total ? `Notificações de downloads (${total})` : "Notificações de downloads"}
      aria-expanded={aberto} aria-controls={aberto ? "painel-notificacoes-download" : undefined}
      onClick={() => { setAberto(!aberto); setAviso(undefined); }}>
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 6-2.5 6-2.5 8h17c0-2-2.5-2-2.5-8M10 20a2 2 0 0 0 4 0" />
      </svg>
      {total > 0 && <span className="sino-contador" aria-hidden="true">{total}</span>}
    </button>
    <div role="status" aria-atomic="true" className={aviso && !aberto ? "sino-aviso" : "sr-only"}>
      {aviso && <><strong>{aviso.titulo}</strong><span>{aviso.rotulo}</span></>}
    </div>
    {aberto && <section className="sino-painel" id="painel-notificacoes-download" aria-labelledby="titulo-notificacoes-download">
      <header>
        <h2 id="titulo-notificacoes-download">Notificações</h2>
        <Link href="/downloads" onClick={() => setAberto(false)}>Ver downloads</Link>
      </header>
      {erro && <p className="muted">Não foi possível atualizar os pedidos.</p>}
      {!arquivos && !erro && <p role="status">Carregando pedidos…</p>}
      {arquivos?.length === 0 && !erro && <p className="muted">Nenhum pedido de download.</p>}
      {!!arquivos?.length && <ul>
        {recentes(arquivos).map(item => {
          const pedido = pedidos.find(pedido => pedido.id === item.id);
          return <li key={item.id}>
            <span className="sino-estado" data-estado={item.estado} aria-hidden="true">
              {item.estado === "pronto" ? "✓" : item.estado === "falhou" ? "!" : item.estado === "cancelado" ? "–" : ""}
            </span>
            <div className="sino-pedido">
              <strong>{tipoDownload[item.tipo] ?? "Arquivo"}{pedido && ` · ${pedido.rotulo}`}</strong>
              <span role="status">{estadoDownload[item.estado] ?? item.estado}</span>
            </div>
            {item.estado === "pronto" && <a className="acao" href={`/api/downloads/${item.id}/arquivo`}>Baixar</a>}
          </li>;
        })}
      </ul>}
    </section>}
  </div>;
}
