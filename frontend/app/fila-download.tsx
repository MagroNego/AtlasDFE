"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { downloadSolicitado, type Download } from "./estado-download";

type Fila = {
  arquivos?: Download[];
  erro: boolean;
  painelAberto: boolean;
  setPainelAberto: (aberto: boolean) => void;
  recarregar: () => void;
};

const FilaDownload = createContext<Fila | null>(null);

export function useFilaDownload() {
  const fila = useContext(FilaDownload);
  if (!fila) throw new Error("Fila de downloads indisponível.");
  return fila;
}

export function recentes(arquivos: Download[]) {
  return [...arquivos.filter(item => !item.concluidoEm), ...arquivos.filter(item => item.concluidoEm)].slice(0, 6);
}

export function downloadNovo(item: Download) {
  return !item.visto && (item.estado === "pronto" || item.estado === "falhou");
}

export function FilaDownloadProvider({ token, paginaAtiva, refreshSession, children }: {
  token?: string;
  paginaAtiva: boolean;
  refreshSession: () => Promise<void>;
  children: ReactNode;
}) {
  const [arquivos, setArquivos] = useState<Download[]>();
  const [erro, setErro] = useState(false);
  const [painelAberto, setPainelAberto] = useState(false);
  const [revisao, setRevisao] = useState(0);
  const recarregar = useCallback(() => setRevisao(valor => valor + 1), []);

  useEffect(() => {
    if (token) return;
    setArquivos(undefined);
    setErro(false);
    setPainelAberto(false);
  }, [token]);

  useEffect(() => {
    if (!token) return;
    function mostrarAba() {
      if (document.visibilityState === "visible") recarregar();
    }
    document.addEventListener("visibilitychange", mostrarAba);
    window.addEventListener(downloadSolicitado, recarregar);
    return () => {
      document.removeEventListener("visibilitychange", mostrarAba);
      window.removeEventListener(downloadSolicitado, recarregar);
    };
  }, [recarregar, token]);

  useEffect(() => {
    if (!token || document.visibilityState === "hidden") return;
    const csrf = token;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function atualizar() {
      if (document.visibilityState === "hidden") return;
      let intervalo = painelAberto || paginaAtiva ? 2500 : 15_000;
      try {
        const resposta = await fetch("/api/downloads", { cache: "no-store", signal });
        if (resposta.status === 401) {
          await refreshSession();
          return;
        }
        if (!resposta.ok) throw new Error();
        const lista: Download[] = await resposta.json();
        if (signal.aborted) return;
        setArquivos(lista);
        setErro(false);
        if (lista.some(item => !item.concluidoEm)) intervalo = 2500;
        const exibidos = paginaAtiva ? lista : painelAberto ? recentes(lista) : [];
        const vistos = new Set(exibidos.filter(downloadNovo).map(item => item.id));
        if (vistos.size) {
          const confirmacao = await fetch("/api/downloads/vistas", {
            method: "POST", signal, headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": csrf },
            body: JSON.stringify([...vistos]),
          });
          if (confirmacao.ok && !signal.aborted)
            setArquivos(lista.map(item => vistos.has(item.id) ? { ...item, visto: true } : item));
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
  }, [painelAberto, paginaAtiva, refreshSession, revisao, token]);

  return <FilaDownload.Provider value={{ arquivos, erro, painelAberto, setPainelAberto, recarregar }}>
    {children}
  </FilaDownload.Provider>;
}
