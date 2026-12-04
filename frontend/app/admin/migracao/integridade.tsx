export type Integrity = {
  verificadoEm: string;
  publicado: boolean;
  medidas: { nome: string; sqlite: number; postgres: number }[];
};

const brasilia = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "medium",
});
const date = (value: string) => brasilia.format(new Date(value));
const nsu = (value: number) => String(value).padStart(15, "0");

const amount = new Intl.NumberFormat("pt-BR");
export function MigrationChart({ report }: { report: Integrity | null }) {
  if (!report) return <p className="muted">Aguardando a primeira conferência da migração SQLite → PostgreSQL.</p>;
  const counts = report.medidas.filter(row => !row.nome.startsWith("Chaves") && !row.nome.includes("NSU"));
  const checks = report.medidas.filter(row => !counts.includes(row));
  const max = Math.max(1, ...counts.map(row => Math.max(row.sqlite, row.postgres)));
  return <>
    <p role="status">{report.publicado ? "Conferência concluída" : "Diferenças detectadas. A cópia foi revertida."} · {date(report.verificadoEm)}</p>
    <div className="integridade-legenda"><span>SQLite</span><span>PostgreSQL</span></div>
    <ul className="integridade-grafico" aria-label="Comparação dos totais do SQLite e PostgreSQL">
      {counts.map(row => {
        return <li key={row.nome}>
          <span>{row.nome}</span>
          <div className="integridade-barras">
            {[row.sqlite, row.postgres].map((value, index) => <div key={index} className="integridade-linha">
              <span className={index ? "pg" : "sqlite"} style={{ width: `${(value / max) * 100}%` }} aria-hidden="true" />
              <small aria-label={`${index ? "PostgreSQL" : "SQLite"} ${value}`}>{amount.format(value)}</small>
            </div>)}
          </div>
          {row.sqlite !== row.postgres && <small className="integridade-diferenca">Diferença de {amount.format(row.postgres - row.sqlite)}</small>}
        </li>;
      })}
    </ul>
    <details>
      <summary>Chaves e NSU</summary>
      <ul>{checks.map(row => <li key={row.nome}>{row.nome} · {row.nome.startsWith("Chaves")
        ? row.sqlite === row.postgres ? "Conferidas" : "Divergentes"
        : `SQLite ${nsu(row.sqlite)} · PostgreSQL ${row.postgres < 0 ? "—" : nsu(row.postgres)}`}</li>)}</ul>
    </details>
    <small>Retrato da última cópia comparada.</small>
  </>;
}

