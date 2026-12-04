"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { downloadSolicitado, estadoDownload, tipoDownload, type Download, type PedidoDownload } from "./estado-download";

function recentes(arquivos: Download[]) {
  return [...arquivos.filter(item => !item.concluidoEm), ...arquivos.filter(item => item.concluidoEm)].slice(0, 6);
}

function downloadNovo(item: Download) {
  return !item.visto && (item.estado === "pronto" || item.estado === "falhou");
}

export function NotificacoesDownload({ token }: { token: string }) {
  const raiz = useRef<HTMLDivElement>(null);
  const sino = useRef<HTMLButtonElement>(null);
  const [aberto, setAberto] = useState(false);
  const [arquivos, setArquivos] = useState<Download[]>();
  const [erro, setErro] = useState(false);
  const [pedidos, setPedidos] = useState<PedidoDownload[]>([]);
  const [aviso, setAviso] = useState<PedidoDownload>();
  const [revisao, setRevisao] = useState(0);

  useEffect(() => {
    function solicitar(evento: Event) {
      const pedido = (evento as CustomEvent<PedidoDownload>).detail;
      setPedidos(anteriores => [pedido, ...anteriores].slice(0, 25));
      setAviso(pedido);
      setRevisao(valor => valor + 1);
    }
    const atualizar = () => setRevisao(valor => valor + 1);
    window.addEventListener(downloadSolicitado, solicitar);
    window.addEventListener("atlas-downloads-vistos", atualizar);
    return () => {
      window.removeEventListener(downloadSolicitado, solicitar);
      window.removeEventListener("atlas-downloads-vistos", atualizar);
    };
  }, []);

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
  }, [aberto]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function atualizar() {
      let intervalo = aberto ? 2500 : 10_000;
      try {
        const resposta = await fetch("/api/downloads", { cache: "no-store", signal });
        if (!resposta.ok) throw new Error();
        const lista: Download[] = await resposta.json();
        if (signal.aborted) return;
        setArquivos(lista);
        setErro(false);
        if (lista.some(item => !item.concluidoEm)) intervalo = 2500;
        const vistas = aberto ? recentes(lista).filter(downloadNovo).map(item => item.id) : [];
        if (vistas.length) {
          const confirmacao = await fetch("/api/downloads/vistas", {
            method: "POST", signal, headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": token },
            body: JSON.stringify(vistas),
          });
          if (confirmacao.ok && !signal.aborted) {
            setArquivos(lista.map(item => vistas.includes(item.id) ? { ...item, visto: true } : item));
          }
        }
      } catch {
        if (!signal.aborted) setErro(true);
      } finally {
        if (!signal.aborted) timer = setTimeout(atualizar, intervalo);
      }
    }
    void atualizar();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [aberto, revisao, token]);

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
      onClick={() => { setAberto(valor => !valor); setAviso(undefined); }}>
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.6"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 8a6 6 0 0 0-12 0c0 6-2.5 6-2.5 8h17c0-2-2.5-2-2.5-8M10 20a2 2 0 0 0 4 0" />
      </svg>
      {total > 0 && <span className="sino-contador" aria-hidden="true">{total}</span>}
    </button>
    <div role="status" aria-atomic="true" className={aviso && !aberto ? "sino-aviso" : "sr-only"}>
      {aviso && <><strong>Arquivo na fila</strong><span>{aviso.rotulo}</span></>}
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
