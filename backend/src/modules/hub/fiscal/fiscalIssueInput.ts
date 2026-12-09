/**
 * Entrada comum da simulação e da emissão: itens do catálogo da clínica, valores e
 * descontos vindos da requisição; nomes, códigos e perfis tributários vindos do banco.
 */

import { supabaseAdmin } from '../../../config/supabase';
import { FiscalBlockedError } from './fiscalBlock';
import {
  catalogTargetKey,
  resolveCatalogTaxProfiles,
  type CatalogTaxResolveResult,
  type CatalogTaxResolveTarget,
} from './fiscalCatalogTaxResolver';
import { planFiscalDocuments, type FiscalPlanItemInput } from './fiscalDocumentPlan';
import type { FiscalEmissionContext } from './fiscalEmissionContext';
import type { ResolvedFiscalTomador } from './fiscalTomador';

export type FiscalIssueItemInput = {
  kind: 'service' | 'product';
  id: string;
  /** Quantidade (até 3 casas decimais). */
  quantity: number;
  unit_price_cents: number;
  discount_cents?: number;
};

export type CatalogEntry = { name: string; code: string | null };

export function quantityMilli(q: number): number {
  return Math.round(q * 1000);
}

export function lineGrossCents(item: FiscalIssueItemInput): number {
  return Math.round((quantityMilli(item.quantity) * item.unit_price_cents) / 1000);
}

export function validateIssueItems(items: FiscalIssueItemInput[], code = 'FISCAL_ISSUE_INVALID_ITEMS'): void {
  const problems: string[] = [];
  if (items.length === 0) problems.push('informe ao menos um item');
  if (items.length > 100) problems.push('no máximo 100 itens por pedido');
  items.forEach((it, i) => {
    const n = i + 1;
    if (it.kind !== 'service' && it.kind !== 'product') problems.push(`item ${n}: tipo inválido`);
    if (!it.id) problems.push(`item ${n}: selecione um item do catálogo`);
    if (!Number.isFinite(it.quantity) || it.quantity <= 0 || quantityMilli(it.quantity) !== it.quantity * 1000) {
      problems.push(`item ${n}: quantidade inválida (até 3 casas decimais)`);
    }
    if (!Number.isSafeInteger(it.unit_price_cents) || it.unit_price_cents <= 0) {
      problems.push(`item ${n}: valor unitário inválido`);
    }
    const d = it.discount_cents ?? 0;
    if (!Number.isSafeInteger(d) || d < 0 || d >= lineGrossCents(it)) {
      problems.push(`item ${n}: desconto deve ser menor que o valor do item`);
    }
  });
  if (problems.length > 0) {
    throw new FiscalBlockedError(code, `Itens inválidos: ${problems.join('; ')}.`, [
      'Revise itens, quantidades, valores e descontos.',
    ], 400);
  }
}

export async function loadCatalogEntries(
  clinicId: string,
  items: FiscalIssueItemInput[],
): Promise<Map<string, CatalogEntry>> {
  const out = new Map<string, CatalogEntry>();
  const serviceIds = Array.from(new Set(items.filter((i) => i.kind === 'service').map((i) => i.id)));
  const productIds = Array.from(new Set(items.filter((i) => i.kind === 'product').map((i) => i.id)));
  const [svc, prod] = await Promise.all([
    serviceIds.length
      ? supabaseAdmin
          .from('hub_service_types')
          .select('id, name, code')
          .eq('clinic_id', clinicId)
          .is('deleted_at', null)
          .in('id', serviceIds)
      : Promise.resolve({ data: [], error: null }),
    productIds.length
      ? supabaseAdmin
          .from('hub_inventory_items')
          .select('id, name, store_sku')
          .eq('clinic_id', clinicId)
          .is('deleted_at', null)
          .in('id', productIds)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (svc.error) throw new Error(svc.error.message);
  if (prod.error) throw new Error(prod.error.message);
  for (const s of (svc.data ?? []) as Array<{ id: string; name: string; code: string | null }>) {
    out.set(`service:${s.id}`, { name: String(s.name ?? '').trim(), code: s.code ?? null });
  }
  for (const p of (prod.data ?? []) as Array<{ id: string; name: string; store_sku: string | null }>) {
    out.set(`product:${p.id}`, { name: String(p.name ?? '').trim(), code: p.store_sku ?? null });
  }
  const missing = items.filter((i) => !out.has(`${i.kind}:${i.id}`));
  if (missing.length > 0) {
    throw new FiscalBlockedError(
      'FISCAL_ITEM_NOT_FOUND',
      `${missing.length} item(ns) não pertencem ao catálogo ativo desta clínica.`,
      ['Selecione serviços e produtos cadastrados na clínica.'],
      404,
    );
  }
  return out;
}

export type PlannedIssueItem = {
  plan: FiscalPlanItemInput;
  input: FiscalIssueItemInput;
  resolve: CatalogTaxResolveResult;
};

/** Catálogo + perfis em lote + planejamento (prévia: itens bloqueados ficam em plan.blocked_items). */
export async function buildIssuePlan(opts: {
  clinicId: string;
  ctx: FiscalEmissionContext;
  tomador: ResolvedFiscalTomador;
  items: FiscalIssueItemInput[];
}) {
  const emitterId = String(opts.ctx.emitter.id);
  const catalog = await loadCatalogEntries(opts.clinicId, opts.items);
  const targets: CatalogTaxResolveTarget[] = opts.items.map((i) =>
    i.kind === 'service'
      ? { kind: 'service', hubServiceTypeId: i.id }
      : { kind: 'product', hubInventoryItemId: i.id },
  );
  const resolved = await resolveCatalogTaxProfiles({
    clinicId: opts.clinicId,
    fiscalEmitterId: emitterId,
    targets,
  });

  const planItems: FiscalPlanItemInput[] = opts.items.map((it, idx) => ({
    key: `item-${idx + 1}`,
    kind: it.kind,
    description: catalog.get(`${it.kind}:${it.id}`)!.name,
    netCents: lineGrossCents(it) - (it.discount_cents ?? 0),
    tomadorTaxIdDigits: opts.tomador.taxId,
    tomadorNome: opts.tomador.name,
    emitterCmun: String(opts.ctx.emitter.address_cmun ?? ''),
    resolve: resolved.get(catalogTargetKey(targets[idx]!))!,
  }));
  const plan = planFiscalDocuments(planItems);
  const byKey = new Map<string, PlannedIssueItem>(
    planItems.map((p, idx) => [p.key, { plan: p, input: opts.items[idx]!, resolve: p.resolve }]),
  );
  return { catalog, plan, byKey, emitterId, planItems };
}

/** Igual a buildIssuePlan, mas itens bloqueados viram bloqueio com orientação. */
export async function planIssueItems(opts: Parameters<typeof buildIssuePlan>[0]) {
  const built = await buildIssuePlan(opts);
  if (built.plan.blocked_items.length > 0) {
    throw new FiscalBlockedError(
      'FISCAL_ITEMS_BLOCKED',
      `Emissão bloqueada para ${built.plan.blocked_items.length} item(ns).`,
      built.plan.blocked_items.map(
        (b) => `${built.planItems.find((p) => p.key === b.key)?.description}: ${b.reason}`,
      ),
    );
  }
  return built;
}
