/**
 * Planejamento fiscal isolado (sem Fatia 5): agrupa itens em documentos
 * pela compatibilidade fiscal real — não por grupo operacional ou id de perfil.
 */

import type { CatalogTaxResolveResult } from './fiscalRepository';

export type FiscalPlanItemKind = 'service' | 'product';

export type FiscalPlanItemInput = {
  key: string;
  kind: FiscalPlanItemKind;
  description: string;
  netCents: number;
  tomadorTaxIdDigits: string;
  tomadorNome: string;
  emitterCmun: string;
  resolve: CatalogTaxResolveResult;
};

export type FiscalPlanDocument = {
  key: string;
  model: 'nfse' | 'nfce';
  compatibility_key: string;
  item_keys: string[];
  total_net_cents: number;
  tomador_tax_id: string;
  tomador_nome: string;
};

export type FiscalPlanResult = {
  fatia_5_operational_integration: false;
  documents: FiscalPlanDocument[];
  blocked_items: Array<{ key: string; reason: string }>;
  totals: {
    document_count: number;
    nfse_count: number;
    nfce_count: number;
    blocked_count: number;
    total_net_cents: number;
  };
};

function nfseCompatibilityKey(item: FiscalPlanItemInput): string {
  const v = item.resolve.version;
  const p = item.resolve.profile;
  // Agrupa por parâmetros fiscais relevantes — não por profile id isolado.
  return [
    'nfse',
    item.tomadorTaxIdDigits,
    item.emitterCmun,
    p?.target_model ?? '',
    v?.c_trib_nac ?? '',
    v?.c_trib_mun ?? '',
    v?.nbs ?? '',
    v?.iss_trib_issqn ?? '',
    v?.iss_tp_ret_issqn ?? '',
    v?.iss_p_aliq == null ? '' : Number(v.iss_p_aliq).toFixed(2),
  ].join('|');
}

function nfceDocumentKey(tomadorTaxIdDigits: string, emitterCmun: string): string {
  // NFC-e: um documento; tributação permanece por item no payload.
  return ['nfce', tomadorTaxIdDigits || 'consumidor', emitterCmun].join('|');
}

/**
 * Planeja documentos a partir de resolves já revalidados no backend.
 * Serviços → NFS-e (split se incompatíveis). Produtos → NFC-e (multi-item OK).
 */
export function planFiscalDocuments(items: FiscalPlanItemInput[]): FiscalPlanResult {
  const blocked: FiscalPlanResult['blocked_items'] = [];
  const buckets = new Map<
    string,
    { model: 'nfse' | 'nfce'; items: FiscalPlanItemInput[]; compatibility_key: string }
  >();

  let totalNet = 0;

  for (const item of items) {
    if (!Number.isSafeInteger(item.netCents) || item.netCents <= 0) {
      blocked.push({ key: item.key, reason: 'Valor líquido inválido (centavos).' });
      continue;
    }
    if (item.resolve.outcome !== 'ready' || !item.resolve.version || !item.resolve.profile) {
      blocked.push({
        key: item.key,
        reason: item.resolve.guidance || 'Tributação pendente ou inválida.',
      });
      continue;
    }

    const target = item.resolve.profile.target_model;
    if (item.kind === 'service') {
      if (target !== 'nfse') {
        blocked.push({
          key: item.key,
          reason: 'Serviço com perfil que não aponta para NFS-e. Revise o perfil tributário.',
        });
        continue;
      }
      const compatibility_key = nfseCompatibilityKey(item);
      const bucket = buckets.get(compatibility_key) ?? {
        model: 'nfse' as const,
        items: [],
        compatibility_key,
      };
      bucket.items.push(item);
      buckets.set(compatibility_key, bucket);
      totalNet += item.netCents;
      continue;
    }

    // product
    if (target !== 'nfce') {
      blocked.push({
        key: item.key,
        reason: 'Produto com perfil que não aponta para NFC-e. Revise o perfil tributário.',
      });
      continue;
    }
    const compatibility_key = nfceDocumentKey(item.tomadorTaxIdDigits, item.emitterCmun);
    const bucket = buckets.get(compatibility_key) ?? {
      model: 'nfce' as const,
      items: [],
      compatibility_key,
    };
    bucket.items.push(item);
    buckets.set(compatibility_key, bucket);
    totalNet += item.netCents;
  }

  const documents: FiscalPlanDocument[] = [...buckets.values()].map((b, idx) => {
    const first = b.items[0]!;
    return {
      key: `doc-${b.model}-${idx + 1}`,
      model: b.model,
      compatibility_key: b.compatibility_key,
      item_keys: b.items.map((i) => i.key),
      total_net_cents: b.items.reduce((s, i) => s + i.netCents, 0),
      tomador_tax_id: first.tomadorTaxIdDigits,
      tomador_nome: first.tomadorNome,
    };
  });

  const nfse_count = documents.filter((d) => d.model === 'nfse').length;
  const nfce_count = documents.filter((d) => d.model === 'nfce').length;

  return {
    fatia_5_operational_integration: false,
    documents,
    blocked_items: blocked,
    totals: {
      document_count: documents.length,
      nfse_count,
      nfce_count,
      blocked_count: blocked.length,
      total_net_cents: totalNet,
    },
  };
}

/** Conservação: soma dos documentos + bloqueados com valor válido deve bater com input elegível. */
export function assertPlanConservation(
  items: FiscalPlanItemInput[],
  plan: FiscalPlanResult,
): boolean {
  const planned = plan.documents.reduce((s, d) => s + d.total_net_cents, 0);
  const readySum = items
    .filter((i) => i.resolve.outcome === 'ready' && Number.isSafeInteger(i.netCents) && i.netCents > 0)
    .filter((i) => !plan.blocked_items.some((b) => b.key === i.key))
    .reduce((s, i) => s + i.netCents, 0);
  return planned === readySum && planned === plan.totals.total_net_cents;
}
