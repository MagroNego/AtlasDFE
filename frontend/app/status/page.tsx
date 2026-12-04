"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useAtlasSession } from "../atlas-frame";

type Entry = {
  em: string;
  nsu: number | null;
  recuperacao: boolean;
  tipo: "envio" | "resposta";
  cstat: number | null;
  cursor: number | null;
  documentos: number | null;
  erroValidacao?: string | null;
};

type Status = {
  resumo: {
    emExecucao: boolean;
    processandoDocumentos: boolean;
    ultimaAtualizacao: string | null;
    coletaAutomatica: boolean;
    proximaConsulta: string | null;
  };
  consultadoEm: string;
  snapshot?: {
    ultNsu: number | null;
    maxNsu: number | null;
    pausaAte: string | null;
    ultimaGravacao: string | null;
    ultimaReserva: string | null;
    respostasPendentes: number;
    respostasRejeitadas?: number;
    pendenteDesde: string | null;
    filaPendente: number;
    emExecucao: boolean;
    atividade: Entry[];
  };
  agenda?: {
    habilitada: boolean;
    inicio: string | null;
    fim: string | null;
    naJanela: boolean;
    emPausa: boolean;
    proxima: string | null;
    horarios: string[];
    dias: number[];
    diagnostico: string | null;
  };
};

const brasilia = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium",
});
const days = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const date = (value: string | null) => value ? brasilia.format(new Date(value)) : "—";
const nsu = (value: number | null) => value === null ? "—" : String(value).padStart(15, "0");

function result(entry: Entry) {
  if (entry.tipo === "envio") return "Tentativa registrada";
  if (entry.erroValidacao) return `Resposta inválida · ${entry.erroValidacao}`;
  switch (entry.cstat) {
    case null: return "Resposta armazenada, processamento pendente";
    case 137: return entry.recuperacao ? "137 · NSU indisponível" : "137 · Nenhum documento disponível";
    case 138: return "138 · Documentos localizados";
    case 656: return "656 · Consumo indevido";
    default: return `${entry.cstat} · Retorno da SEFAZ`;
  }
}

export default function SefazStatus() {
  const { session, refreshSession } = useAtlasSession();
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      setBusy(true);
      try {
        const response = await fetch("/api/sefaz/status", { cache: "no-store", signal: controller.signal });
        if (response.status === 401 || response.status === 403) {
          setStatus(undefined);
          setError("A sessão precisa ser revalidada.");
          await refreshSession();
          return;
        }
        if (!response.ok) throw new Error();
        const data: Status = await response.json();
        if (!controller.signal.aborted) {
          setStatus(data);
          setError("");
        }
      } catch {
        if (!controller.signal.aborted) {
          setStatus(undefined);
          setError("Não foi possível consultar o Status SEFAZ. Tente atualizar.");
        }
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
          timer = setTimeout(load, 30_000);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [refresh, refreshSession]);

  const snapshot = status?.snapshot;
  const agenda = status?.agenda;
  const resumo = status?.resumo;

  return <section className="tela-fiscal">
    <div className="titulo-fiscal">
      <h1>Status SEFAZ</h1>
      <button type="button" className="secundario" disabled={busy}
        onClick={() => setRefresh(value => value + 1)}>{busy ? "Atualizando…" : "Atualizar status"}</button>
    </div>
    {error && <p role="alert" className="erro">{error}</p>}
    {!status && !error && <p role="status" className="mensagem">Consultando Status SEFAZ…</p>}
    {status && resumo && <>
      <section className="painel-fiscal">
        <div className="sefaz-cabecalho">
          <h2>Atualização dos documentos</h2>
          <small>Atualizado em {date(status.consultadoEm)} · Brasília</small>
        </div>
        <dl className="sefaz-dados">
          <div><dt>Situação</dt><dd>{resumo.emExecucao ? "Buscando documentos"
            : resumo.processandoDocumentos ? "Há documentos aguardando processamento"
            : resumo.proximaConsulta ? "Aguardando a próxima consulta"
            : resumo.coletaAutomatica ? "Atualização automática ativada" : "Atualização automática desativada"}</dd></div>
          <div><dt>Última atualização</dt><dd>{resumo.ultimaAtualizacao ? date(resumo.ultimaAtualizacao) : "Nenhuma registrada"}</dd></div>
          {resumo.proximaConsulta && <div><dt>Próxima consulta prevista</dt><dd>{date(resumo.proximaConsulta)}</dd></div>}
          {session.administrador && snapshot && <div><dt>Fila de recuperação</dt><dd>{snapshot.filaPendente} pendente(s)</dd></div>}
        </dl>
        {session.administrador && <Link href="/admin" className="acao">Abrir fila</Link>}
      </section>
      {session.administrador && snapshot && agenda && <details className="painel-fiscal resultado sefaz-diagnostico">
        <summary>Diagnóstico da coleta</summary>
        <dl className="sefaz-dados">
          <div><dt>Último NSU</dt><dd><code>{nsu(snapshot.ultNsu)}</code></dd></div>
          <div><dt>NSU máximo</dt><dd><code>{nsu(snapshot.maxNsu)}</code></dd></div>
          <div><dt>Respostas pendentes</dt><dd>{snapshot.respostasPendentes}
            {snapshot.pendenteDesde && <small> · Mais antiga em {date(snapshot.pendenteDesde)}</small>}</dd></div>
          {!!snapshot.respostasRejeitadas && <div><dt>Respostas inválidas</dt><dd>{snapshot.respostasRejeitadas}</dd></div>}
        </dl>
        <section>
          <h2>Janela e agenda</h2>
          {agenda.diagnostico && <p className="erro">{agenda.diagnostico}</p>}
          <dl className="sefaz-dados">
            <div><dt>Janela de consulta</dt><dd>{agenda.inicio && agenda.fim ?
              `${agenda.inicio} a ${agenda.fim} · ${agenda.naJanela ? "Aberta" : "Fechada"}` : "—"}</dd></div>
            <div><dt>Intervalo de espera</dt><dd>{agenda.emPausa ? `Até ${date(snapshot.pausaAte)}` : "Sem pausa ativa"}</dd></div>
            <div><dt>Agenda automática</dt><dd>{agenda.habilitada ? "Ativada" : "Desativada"}</dd></div>
            {agenda.habilitada && <>
              <div><dt>Dias e horários configurados</dt><dd>{agenda.horarios.length ? <>
                {agenda.dias.map(day => days[day]).join(", ")}<br />{agenda.horarios.join(", ")}
              </> : "—"}</dd></div>
              <div><dt>Último horário reservado</dt><dd>{date(snapshot.ultimaReserva)}</dd></div>
              <div><dt>Próximo horário elegível (estimativa)</dt><dd>{date(agenda.proxima)}</dd></div>
            </>}
          </dl>
        </section>
        <section>
          <h2>Atividade recente</h2>
          {snapshot.atividade.length === 0 ? <p className="muted">Nenhuma tentativa ou resposta registrada.</p>
            : <div className="tabela-rolagem sefaz-atividade" tabIndex={0} role="region" aria-label="Atividade SEFAZ">
              <table className="tabela">
                <thead><tr><th scope="col">Data e hora</th><th scope="col">Consulta</th><th scope="col">NSU enviado</th>
                  <th scope="col">Resultado</th><th scope="col">Cursor</th><th scope="col">Documentos</th></tr></thead>
                <tbody>{snapshot.atividade.map((entry, index) => <tr key={index}>
                  <td>{date(entry.em)}</td><td>{entry.recuperacao ? "consNSU" : "distNSU"}</td><td><code>{nsu(entry.nsu)}</code></td>
                  <td>{result(entry)}</td><td><code>{nsu(entry.cursor)}</code></td><td>{entry.documentos ?? "—"}</td>
                </tr>)}</tbody>
              </table>
            </div>}
        </section>
      </details>}
    </>}
  </section>;
}
