"use client";

import { useState } from "react";
import { useAtlasSession } from "../atlas-frame";

import { useFilaDownload } from "../fila-download";
import { estadoDownload, tipoDownload } from "../estado-download";

const format = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

export default function Downloads() {
  const { session, refreshSession } = useAtlasSession();
  const { arquivos: entries, erro: error, recarregar } = useFilaDownload();
  const [cancelError, setCancelError] = useState("");
  const [canceling, setCanceling] = useState("");

  async function cancel(id: string) {
    setCanceling(id);
    setCancelError("");
    try {
      const response = await fetch(`/api/downloads/${id}/cancelar`, {
        method: "POST", headers: { "X-CSRF-TOKEN": session.token },
      });
      if (response.status === 401) { await refreshSession(); return; }
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setCancelError(data.erro ?? "Não foi possível cancelar o pedido.");
      }
    } catch { setCancelError("Não foi possível cancelar o pedido."); }
    finally {
      setCanceling("");
      recarregar();
    }
  }

  return <section className="tela-fiscal">
    <div className="titulo-fiscal"><h1>Downloads</h1></div>
    <section className="painel-fiscal">
      <p className="muted">Até 20 pedidos concluídos ficam disponíveis por até 7 dias.</p>
      {error && <p role="alert" className="erro">Não foi possível atualizar os downloads.</p>}
      {cancelError && <p role="alert" className="erro">{cancelError}</p>}
      {!entries && !error && <p role="status">Carregando downloads…</p>}
      {entries?.length === 0 && <p>Nenhum pedido de download.</p>}
      {entries?.map(entry => <article className="nota download-item" key={entry.id}>
        <div>
          <strong>{tipoDownload[entry.tipo]}</strong>
          {entry.nome && <p className="download-nome">{entry.nome}</p>}
          <small>{format.format(new Date(entry.criadoEm))}</small>
        </div>
        <div role="status">
          {estadoDownload[entry.estado]}
          {entry.erro && <small className="download-nome">{entry.erro}</small>}
        </div>
        {entry.estado === "pronto" && <a className="acao" href={`/api/downloads/${entry.id}/arquivo`}>Baixar arquivo</a>}
        {!entry.concluidoEm && <button type="button" className="secundario" disabled={!!canceling}
          onClick={() => void cancel(entry.id)}>{canceling === entry.id ? "Cancelando…" : "Cancelar"}</button>}
      </article>)}
    </section>
  </section>;
}
