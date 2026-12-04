type Evento = { codigo: string; descricao: string; data: string; protocolo: string; nsu: string; correcao: string };
type Cte = { chave: string; status: string; transportadora: string; data: string };
type Nota = { chave: string; numero: number; serie: number; temItens: boolean; eventosFiltrados?: Evento[]; detalhe: DetalheNota };
export type DetalheNota = { cancelada: boolean; eventos: Evento[]; ctes: Cte[] };
export type ResultadoConsulta = { importadoEm: string | null; notas: Nota[]; mais: boolean };

export type AcaoNota = "itens" | "eventos" | "cce" | "cte";
export const rotulosAcoes: Record<AcaoNota, string> = { itens: "Itens", eventos: "Eventos", cce: "CC-e", cte: "CT-e" };

const manifestacoes: Readonly<Record<string, string>> = {
  "210200": "Confirmação da Operação",
  "210210": "Ciência da Operação",
  "210220": "Desconhecimento da Operação",
  "210240": "Operação não Realizada",
};

function dataManifestacao(data: string) {
  return data.trim()
    .replace(/^(\d{2})\/(\d{2})\/(\d{4})/, "$3-$2-$1")
    .replace(/^(\d{4}-\d{2}-\d{2})\s+(?=\d{2}:)/, "$1T");
}

function ordemManifestacao(data: string) {
  const iso = dataManifestacao(data);
  const instante = Date.parse(iso.length === 10 ? `${iso}T00:00:00-03:00`
    : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}-03:00`);
  return Number.isFinite(instante) ? instante : Number.NEGATIVE_INFINITY;
}

export function ResumoManifestacoes({ eventos }: { eventos: Evento[] }) {
  const [atual] = eventos
    .filter(evento => Object.hasOwn(manifestacoes, evento.codigo))
    .map(evento => ({ ...evento, instante: ordemManifestacao(evento.data) }))
    .sort((a, b) => (b.instante - a.instante) || (Number(b.nsu) - Number(a.nsu)));

  if (!atual) return <span className="manifestacao-contexto">Sem manifestação</span>;

  const dia = dataManifestacao(atual.data).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return <div className="resumo-manifestacao">
    <span className="selo selo-manifestacao" data-codigo={atual.codigo}>{manifestacoes[atual.codigo]}</span>
    {dia && <time className="manifestacao-contexto" dateTime={dia[0]}>{dia[3]}/{dia[2]}/{dia[1]}</time>}
  </div>;
}

export function ResumoCtes({ ctes }: { ctes: Cte[] }) {
  if (!ctes.length) return <span className="manifestacao-contexto">Sem CT-e vinculado</span>;

  const totais = new Map<string, number>();
  for (const cte of ctes) {
    totais.set(cte.status, (totais.get(cte.status) ?? 0) + 1);
  }

  return <div className="resumo-cte">
    {[...totais].map(([status, total]) => <span key={status}
      className={`selo ${status === "Cancelado" ? "selo-cancelado" : "selo-cte"}`} data-status={status}>
      {status}{ctes.length > 1 && ` · ${total}`}
    </span>)}
  </div>;
}

export function EventosNota({ detalhe, tipo = "eventos" }: { detalhe: DetalheNota; tipo?: Exclude<AcaoNota, "itens"> }) {
  const eventos = tipo === "cce" ? detalhe.eventos.filter(evento => evento.codigo === "110110") : detalhe.eventos;
  const { ctes } = detalhe;

  return <div className={tipo === "eventos" ? "detalhe-grid" : undefined}>
    {tipo !== "cte" && <section>
      <h2>{tipo === "cce" ? "Carta de Correção" : `Eventos (${eventos.length})`}</h2>
      {eventos.length === 0 && <p>Sem eventos registrados.</p>}
      {eventos.length > 0 && <ul>{eventos.map((evento, index) => <li key={index}>
        <strong>{evento.descricao || evento.codigo}</strong> · {evento.data}<br />
        {evento.protocolo && <>Protocolo {evento.protocolo} </>}
        {evento.nsu && <>· NSU {evento.nsu}</>}
        {(evento.correcao || tipo === "cce") && <p className="texto-evento evento-correcao">{evento.correcao || "Texto da correção indisponível no histórico local."}</p>}
      </li>)}</ul>}
    </section>}
    {tipo !== "cce" && <section>
      <h2>CT-e vinculados ({ctes.length})</h2>
      {ctes.length === 0 && <p>Sem vínculos no histórico local.</p>}
      {ctes.length > 0 && <ul>{ctes.map((cte, index) => <li key={index}>
        <strong>{cte.status}</strong> {cte.transportadora && `· ${cte.transportadora}`}
        {cte.data && ` · ${cte.data}`}
        {cte.chave && <><br /><code>{cte.chave}</code></>}
      </li>)}</ul>}
    </section>}
  </div>;
}
