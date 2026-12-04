"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useAtlasSession } from "../../atlas-frame";
import { MigrationChart, type Integrity } from "./integridade";

export default function Migracao() {
  const { session, refreshSession } = useAtlasSession();
  const [config, setConfig] = useState<{ cnpj: string; limiteMiB: number }>();
  const [file, setFile] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const [report, setReport] = useState<Integrity | null>();
  const [reportError, setReportError] = useState(false);
  const [reportVersion, setReportVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/migracao", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      setConfig(await response.json());
    }).catch(() => {
      if (!controller.signal.aborted) setNotice({ error: true, text: "Não foi possível carregar os dados da migração." });
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/migracao/integridade", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const resultado = await response.json();
        if (!controller.signal.aborted) {
          setReport(resultado.integridade);
          setReportError(false);
        }
      }).catch(() => { if (!controller.signal.aborted) setReportError(true); });
    return () => controller.abort();
  }, [reportVersion]);

  async function migrate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const body = new FormData(form);
    if (!window.isSecureContext) {
      setNotice({ error: true, text: "Abra o Atlas por HTTPS ou localhost para enviar o banco." });
      return;
    }
    setBusy(true);
    setNotice(undefined);
    try {
      const response = await fetch("/api/admin/migracao", { method: "POST", body, headers: { "X-CSRF-TOKEN": session.token } });
      if (response.status === 401) { await refreshSession(); return; }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.erro ?? "Não foi possível concluir a migração. Confira o resultado abaixo.");
      form.reset();
      setFile("");
      setNotice({ error: false, text: `${result.total} nota(s) publicadas após a conferência.` });
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error ? error.message : "Não foi possível concluir a migração." });
    } finally {
      setBusy(false);
      setReportVersion(version => version + 1);
    }
  }

  return <section className="tela-fiscal">
    <div className="titulo-fiscal"><h1>Migração do banco</h1></div>
    <section className="painel-fiscal">
      <h2>SQLite → PostgreSQL</h2>
      {config && <p>CNPJ do destino <strong>{config.cnpj}</strong></p>}
      <p className="muted">Use uma cópia independente do SQLite ou SQLCipher antes de iniciar a coleta no Atlas novo. A operação substitui o histórico do CNPJ no PostgreSQL após a conferência.</p>
      <form onSubmit={migrate}>
        <fieldset disabled={busy || !config}>
          <label className="arquivo-seletor">
            <input name="arquivo" type="file" accept=".sqlite,.sqlite3,.db" required
              aria-label="Cópia SQLite" onChange={event => setFile(event.currentTarget.files?.[0]?.name ?? "")} />
            <span className="arquivo-icone" aria-hidden="true">↑</span>
            <span className="arquivo-texto"><strong>{file || "Selecionar cópia SQLite"}</strong>
              <small>Até {config?.limiteMiB ?? 60} MiB</small></span>
          </label>
          <label>Senha do SQLCipher, se houver<input name="senha" type="password" maxLength={256} autoComplete="off" /></label>
          <label>Digite MIGRAR para confirmar<input name="confirmacao" pattern="MIGRAR" required autoComplete="off" /></label>
          <button>{busy ? "Migrando e conferindo…" : "Migrar para PostgreSQL"}</button>
        </fieldset>
      </form>
      {busy && <p role="status">Mantenha esta página aberta até a conclusão.</p>}
      {notice && <p role={notice.error ? "alert" : "status"} className={notice.error ? "erro" : "mensagem"}>{notice.text}</p>}
    </section>
    <section className="painel-fiscal resultado integridade-painel">
      <h2>Integridade da migração</h2>
      {reportError ? <p role="alert" className="erro">Não foi possível carregar a conferência da migração.</p>
        : report === undefined ? <p role="status">Carregando conferência…</p>
        : <MigrationChart report={report} />}
    </section>
  </section>;
}
