type Estado = "na_fila" | "consultando" | "gerando" | "salvando" | "pronto" | "falhou" | "cancelado";
export type Download = {
  id: string;
  tipo: string;
  nome: string | null;
  estado: Estado;
  criadoEm: string;
  concluidoEm: string | null;
  erro: string | null;
  visto: boolean;
};

export const estadoDownload: Record<Estado, string> = {
  na_fila: "Na fila", consultando: "Consultando dados", gerando: "Gerando arquivo",
  salvando: "Salvando arquivo", pronto: "Pronto", falhou: "Falhou", cancelado: "Cancelado",
};
export const tipoDownload: Record<string, string> = {
  consulta: "Consulta de manifestações", lote: "Consulta por TXT", emissao: "Emissão", itens: "Itens da NF-e", importacao: "Importação XML",
};
export const downloadSolicitado = "atlas-download-solicitado";
export type PedidoDownload = { id?: string; rotulo: string };

export async function notificarDownload(resposta: Response, rotulo: string) {
  const resultado = await resposta.json().catch(() => null);
  window.dispatchEvent(new CustomEvent<PedidoDownload>(downloadSolicitado, {
    detail: { id: typeof resultado?.id === "string" ? resultado.id : undefined, rotulo },
  }));
}
