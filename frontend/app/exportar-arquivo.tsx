"use client";

import { useState } from "react";
import { useAtlasSession } from "./atlas-frame";
import { notificarDownload } from "./estado-download";

export function ExportarArquivo({ href, children }: { href: string; children: string }) {
  const { session, refreshSession } = useAtlasSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function request() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(href, { method: "POST", headers: { "X-CSRF-TOKEN": session.token } });
      if (response.status === 401) { await refreshSession(); return; }
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.erro ?? "Não foi possível solicitar o arquivo.");
      }
      await notificarDownload(response, children.replace(/^Exportar /, ""));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível solicitar o arquivo.");
    } finally { setBusy(false); }
  }

  if (session.podeExportar === false) return null;

  return <div className="exportacao-arquivo">
    <button type="button" className="secundario" onClick={() => void request()} disabled={busy} aria-busy={busy}>
      {busy ? "Enviando pedido…" : children}
    </button>
    {error && <p className="erro" role="alert">{error}</p>}
  </div>;
}
