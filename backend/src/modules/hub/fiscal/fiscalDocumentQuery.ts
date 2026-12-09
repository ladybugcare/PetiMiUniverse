/**
 * Consulta de documentos fiscais sempre escopada (clínica + unidade do middleware) e com
 * filtros aplicados no servidor pela RPC hub_fiscal_list_documents. Lista, detalhe, eventos,
 * pendências, ZIP e download de artefatos usam este módulo para não divergir no escopo.
 */

import { FiscalBlockedError } from './fiscalBlock';
import type { FiscalRpc } from './fiscalRpc';

export type DocumentStatusFilter = 'all' | 'authorized' | 'pending' | 'cancelled' | 'rejected' | 'other';

export type DocumentListFilters = {
  status?: DocumentStatusFilter;
  model?: 'nfse' | 'nfce' | 'nfe';
  emitter_id?: string;
  document_id?: string;
  from?: string;
  to?: string;
  q?: string;
};

export type DocumentScope = { clinicId: string; unitId: string | null };

export type FiscalDocumentRow = Record<string, unknown> & {
  id: string;
  clinic_id: string;
  unit_id: string;
  fiscal_emitter_id: string;
  model: string;
  legal_status: string;
  transmission_status: string;
  event_status: string;
  display_status: string;
  status_group: Exclude<DocumentStatusFilter, 'all'>;
  needs_attention: boolean;
  total_net_cents: number;
  created_at: string;
};

export type DocumentListing = {
  total: number;
  total_net_cents: number;
  limit: number;
  offset: number;
  counters: Record<DocumentStatusFilter, number>;
  documents: FiscalDocumentRow[];
};

const FILTER_KEYS = ['status', 'model', 'emitter_id', 'from', 'to', 'q'] as const;

function single(value: unknown, key: string): string | undefined {
  if (value == null) return undefined;
  if (Array.isArray(value)) {
    throw new FiscalBlockedError('FISCAL_FILTER_INVALID', `Filtro "${key}" repetido.`, ['Informe cada filtro uma vez.'], 400);
  }
  const s = String(value).trim();
  return s === '' ? undefined : s;
}

function intParam(value: unknown, key: string, fallback: number): number {
  const s = single(value, key);
  if (s === undefined) return fallback;
  if (!/^\d{1,6}$/.test(s)) {
    throw new FiscalBlockedError('FISCAL_FILTER_INVALID', `"${key}" deve ser inteiro não negativo.`, [], 400);
  }
  return Number(s);
}

/** Lê filtros da query string. A validação de domínio fica no banco (mesma regra para todos os chamadores). */
export function parseDocumentListQuery(
  query: Record<string, unknown>,
  defaults: { limit: number } = { limit: 50 },
): { filters: DocumentListFilters; limit: number; offset: number } {
  const filters: Record<string, string> = {};
  for (const key of FILTER_KEYS) {
    const v = single(query[key], key);
    if (v !== undefined) filters[key] = key === 'q' ? v.slice(0, 120) : v;
  }
  return {
    filters: filters as DocumentListFilters,
    limit: intParam(query.limit, 'limit', defaults.limit),
    offset: intParam(query.offset, 'offset', 0),
  };
}

export async function listScopedDocuments(
  rpc: FiscalRpc,
  scope: DocumentScope,
  filters: DocumentListFilters,
  page: { limit: number; offset: number },
): Promise<DocumentListing> {
  const res = await rpc<DocumentListing>('hub_fiscal_list_documents', {
    p_clinic_id: scope.clinicId,
    p_unit_id: scope.unitId,
    p_filters: filters,
    p_limit: page.limit,
    p_offset: page.offset,
  });
  return {
    ...res,
    total: Number(res.total),
    total_net_cents: Number(res.total_net_cents),
    documents: (res.documents ?? []).map((d) => ({ ...d, total_net_cents: Number(d.total_net_cents) })),
  };
}

/** Documento dentro do escopo, ou 404 (não revela existência em outra unidade/clínica). */
export async function getScopedDocument(
  rpc: FiscalRpc,
  scope: DocumentScope,
  documentId: string,
): Promise<FiscalDocumentRow> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(documentId)) {
    throw new FiscalBlockedError('FISCAL_DOCUMENT_NOT_FOUND', 'Documento não encontrado.', [], 404);
  }
  const res = await listScopedDocuments(rpc, scope, { document_id: documentId }, { limit: 1, offset: 0 });
  const doc = res.documents[0];
  if (!doc) {
    throw new FiscalBlockedError(
      'FISCAL_DOCUMENT_NOT_FOUND',
      'Documento não encontrado nesta unidade.',
      ['Confira a unidade selecionada.'],
      404,
    );
  }
  return doc;
}

/** Percorre todas as páginas do filtro; acima do teto, pede para refinar em vez de truncar em silêncio. */
export async function listAllScopedDocuments(
  rpc: FiscalRpc,
  scope: DocumentScope,
  filters: DocumentListFilters,
  maxDocuments: number,
): Promise<DocumentListing> {
  const pageSize = 200;
  const first = await listScopedDocuments(rpc, scope, filters, { limit: pageSize, offset: 0 });
  if (first.total > maxDocuments) {
    throw new FiscalBlockedError(
      'FISCAL_EXPORT_TOO_LARGE',
      `O filtro seleciona ${first.total} documentos; o limite por exportação é ${maxDocuments}.`,
      ['Reduza o período ou filtre por situação, modelo ou emitente.'],
      413,
    );
  }
  const documents = [...first.documents];
  while (documents.length < first.total) {
    const next = await listScopedDocuments(rpc, scope, filters, { limit: pageSize, offset: documents.length });
    if (next.documents.length === 0) break;
    documents.push(...next.documents);
  }
  return { ...first, documents, limit: documents.length, offset: 0 };
}

type ArtifactRow = Record<string, unknown>;

/** Metadados de artefatos sem o conteúdo (o detalhe não devolve XML/PDF inline em storage_path). */
export function artifactSummaries(rows: ArtifactRow[]) {
  return rows.map((a) => {
    const storage = String(a.storage_path ?? '');
    const inline = storage.startsWith('ephemeral:inline-b64:');
    return {
      id: a.id ?? null,
      artifact_kind: a.artifact_kind ?? null,
      event_type: a.event_type ?? null,
      event_sequence_no: a.event_sequence_no ?? null,
      sha256_hex: a.sha256_hex ?? null,
      storage: inline ? 'inline_homolog' : storage ? 'storage' : 'missing',
      size_bytes: inline ? Buffer.from(storage.slice('ephemeral:inline-b64:'.length), 'base64').length : null,
      created_at: a.created_at ?? null,
    };
  });
}
