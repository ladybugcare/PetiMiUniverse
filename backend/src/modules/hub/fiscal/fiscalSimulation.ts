/**
 * Simulação de emissão em homologação (sefaz-sim, certificados sintéticos).
 * Nada é persistido; a numeração é prévia (não consome a sequência real).
 * Emitente, configuração, códigos e descrições vêm do banco; do corpo só vêm
 * unidade, itens do catálogo, quantidades, valores, descontos, pagamentos e tomador.
 */

import { supabaseAdmin } from '../../../config/supabase';
import { FiscalBlockedError } from './fiscalBlock';
import {
  catalogTargetKey,
  resolveCatalogTaxProfiles,
  type CatalogTaxResolveTarget,
} from './fiscalCatalogTaxResolver';
import { planFiscalDocuments, type FiscalPlanItemInput } from './fiscalDocumentPlan';
import { loadUnitEmissionContext, peekNextDocumentNumber, type FiscalEmissionContext } from './fiscalEmissionContext';
import { resolveNfseDps, type NfseDocumentLine } from './fiscalNfseTaxResolution';
import { fiscalTomadorLookup } from './fiscalRepository';
import { resolveFiscalTomador, type FiscalTomadorInput } from './fiscalTomador';

export type SimulationItemInput = {
  kind: 'service' | 'product';
  id: string;
  /** Quantidade (até 3 casas decimais). */
  quantity: number;
  unit_price_cents: number;
  discount_cents?: number;
};

export type SimulationPaymentInput = {
  t_pag: '01' | '03' | '04' | '17' | '18' | '99';
  amount_cents: number;
};

type CatalogEntry = { name: string; code: string | null };

const NFCE_CRT_BY_REGIME: Record<string, Array<'1' | '2' | '3' | '4'>> = {
  simples_me_epp: ['1', '2'],
  simples_mei: ['4'],
  normal: ['3'],
};

function quantityMilli(q: number): number {
  return Math.round(q * 1000);
}

function lineGrossCents(item: SimulationItemInput): number {
  return Math.round((quantityMilli(item.quantity) * item.unit_price_cents) / 1000);
}

function validateItems(items: SimulationItemInput[]): void {
  const problems: string[] = [];
  if (items.length === 0) problems.push('informe ao menos um item');
  if (items.length > 100) problems.push('no máximo 100 itens por simulação');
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
    throw new FiscalBlockedError('FISCAL_SIM_INVALID_ITEMS', `Itens inválidos: ${problems.join('; ')}.`, [
      'Revise itens, quantidades, valores e descontos.',
    ], 400);
  }
}

async function loadCatalogEntries(
  clinicId: string,
  items: SimulationItemInput[],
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
      'FISCAL_SIM_ITEM_NOT_FOUND',
      `${missing.length} item(ns) não pertencem ao catálogo ativo desta clínica.`,
      ['Selecione serviços e produtos cadastrados na clínica.'],
      404,
    );
  }
  return out;
}

function simRegistry(ctx: FiscalEmissionContext) {
  const e = ctx.emitter;
  const missing: string[] = [];
  if (!e.address_street?.trim()) missing.push('logradouro');
  if (!e.address_number?.trim()) missing.push('número');
  if (!e.address_district?.trim()) missing.push('bairro');
  if (!e.address_city?.trim()) missing.push('cidade');
  if (!e.address_uf?.trim()) missing.push('UF');
  if (String(e.address_cep ?? '').replace(/\D+/g, '').length !== 8) missing.push('CEP');
  if (missing.length > 0) {
    throw new FiscalBlockedError(
      'FISCAL_EMITTER_ADDRESS_INCOMPLETE',
      `Endereço do emitente incompleto: ${missing.join(', ')}.`,
      ['Complete o endereço no cadastro do emitente.'],
    );
  }
  return {
    prestadorNome: e.legal_name,
    municipioNome: String(e.address_city),
    endereco: {
      xLgr: String(e.address_street),
      nro: String(e.address_number),
      xBairro: String(e.address_district),
      UF: String(e.address_uf),
      CEP: String(e.address_cep).replace(/\D+/g, ''),
    },
  };
}

export async function simulateHomologationIssue(opts: {
  clinicId: string;
  unitId: string;
  tomador: FiscalTomadorInput | null;
  items: SimulationItemInput[];
  payments?: SimulationPaymentInput[];
}) {
  validateItems(opts.items);
  const ctx = await loadUnitEmissionContext(opts.clinicId, opts.unitId);
  const emitterId = String(ctx.emitter.id);
  const tomador = await resolveFiscalTomador(opts.clinicId, opts.tomador, fiscalTomadorLookup);
  const catalog = await loadCatalogEntries(opts.clinicId, opts.items);

  const targets: CatalogTaxResolveTarget[] = opts.items.map((i) =>
    i.kind === 'service'
      ? { kind: 'service', hubServiceTypeId: i.id }
      : { kind: 'product', hubInventoryItemId: i.id },
  );
  const resolved = await resolveCatalogTaxProfiles({ clinicId: opts.clinicId, fiscalEmitterId: emitterId, targets });

  const planItems: FiscalPlanItemInput[] = opts.items.map((it, idx) => ({
    key: `item-${idx + 1}`,
    kind: it.kind,
    description: catalog.get(`${it.kind}:${it.id}`)!.name,
    netCents: lineGrossCents(it) - (it.discount_cents ?? 0),
    tomadorTaxIdDigits: tomador.taxId,
    tomadorNome: tomador.name,
    emitterCmun: String(ctx.emitter.address_cmun ?? ''),
    resolve: resolved.get(catalogTargetKey(targets[idx]!))!,
  }));
  const plan = planFiscalDocuments(planItems);
  if (plan.blocked_items.length > 0) {
    throw new FiscalBlockedError(
      'FISCAL_SIM_ITEMS_BLOCKED',
      `Emissão bloqueada para ${plan.blocked_items.length} item(ns).`,
      plan.blocked_items.map((b) => `${planItems.find((p) => p.key === b.key)?.description}: ${b.reason}`),
    );
  }

  const byKey = new Map(planItems.map((p, idx) => [p.key, { plan: p, input: opts.items[idx]! }]));
  const results: Array<Record<string, unknown>> = [];

  const nfseDocs = plan.documents.filter((d) => d.model === 'nfse');
  if (nfseDocs.length > 0) {
    const serie = String(ctx.config?.nfse_serie ?? '');
    const firstNumber = ctx.config
      ? await peekNextDocumentNumber({
          clinicId: opts.clinicId,
          emitterId,
          model: 'nfse',
          serie,
          configNext: ctx.config.nfse_next_number,
        })
      : 0;
    const registry = simRegistry(ctx);
    const { issueNfseHomologationSim } = await import('@petimi/fiscal-engine/nfse');
    for (const [i, doc] of nfseDocs.entries()) {
      const lines: NfseDocumentLine[] = doc.item_keys.map((k) => {
        const { plan: p, input } = byKey.get(k)!;
        return {
          description: p.description,
          quantity: input.quantity,
          grossCents: lineGrossCents(input),
          discountCents: input.discount_cents ?? 0,
          profileVersion: p.resolve.version,
        };
      });
      const dps = resolveNfseDps({
        emitter: ctx.emitter,
        config: ctx.config,
        tomador,
        lines,
        serie,
        nDPS: firstNumber + i,
      });
      const r = await issueNfseHomologationSim({ dps, ...registry });
      results.push({
        model: 'nfse',
        plan_key: doc.key,
        item_keys: doc.item_keys,
        preview_number: String(firstNumber + i),
        total_net_cents: doc.total_net_cents,
        ...r,
        nfseXml: undefined,
      });
    }
  }

  const nfceDoc = plan.documents.find((d) => d.model === 'nfce');
  if (nfceDoc) {
    const allowedCrt = NFCE_CRT_BY_REGIME[String(ctx.emitter.tax_regime)] ?? [];
    const crt = ctx.emitter.crt == null ? '' : String(ctx.emitter.crt);
    if (!crt || !allowedCrt.includes(crt as '1')) {
      throw new FiscalBlockedError(
        'FISCAL_EMITTER_CRT_INVALID',
        `CRT do emitente (${crt || 'ausente'}) não corresponde ao regime ${ctx.emitter.tax_regime}.`,
        ['Cadastre o CRT do emitente coerente com o regime tributário.'],
      );
    }
    if (!ctx.config?.nfce_serie || !/^\d{1,3}$/.test(ctx.config.nfce_serie)) {
      throw new FiscalBlockedError('FISCAL_NFCE_SERIE_MISSING', 'Série de NFC-e não configurada.', [
        'Informe a série de NFC-e na configuração aprovada do emitente.',
      ]);
    }
    const payments = opts.payments ?? [];
    if (payments.length === 0) {
      throw new FiscalBlockedError('FISCAL_NFCE_PAYMENT_REQUIRED', 'Informe a forma de pagamento da NFC-e.', [
        'Selecione a forma de pagamento e o valor pago.',
      ], 400);
    }
    const nNF = await peekNextDocumentNumber({
      clinicId: opts.clinicId,
      emitterId,
      model: 'nfce',
      serie: ctx.config.nfce_serie,
      configNext: ctx.config.nfce_next_number,
    });
    const { issueNfceHomologationSim } = await import('@petimi/fiscal-engine/nfce');
    const r = issueNfceHomologationSim({
      emitCnpj: ctx.emitter.cnpj,
      emitIe: String(ctx.emitter.ie ?? ''),
      cMun: String(ctx.emitter.address_cmun ?? ''),
      crt: crt as '1' | '2' | '3' | '4',
      serie: Number(ctx.config.nfce_serie),
      nNF,
      items: nfceDoc.item_keys.map((k) => {
        const { plan: p, input } = byKey.get(k)!;
        const v = p.resolve.version!;
        return {
          cProd: catalog.get(`product:${input.id}`)?.code || input.id,
          xProd: p.description,
          ncm: String(v.ncm ?? ''),
          cfop: String(v.cfop ?? ''),
          csosn: v.csosn ?? undefined,
          cest: v.cest ?? undefined,
          uCom: 'UN',
          qComMilli: quantityMilli(input.quantity),
          vUnComCents: input.unit_price_cents,
          vDescCents: input.discount_cents ?? 0,
        };
      }),
      payments: payments.map((p) => ({ tPag: p.t_pag, vPagCents: p.amount_cents })),
    });
    results.push({
      ...r,
      model: 'nfce',
      layout_model: r.model,
      plan_key: nfceDoc.key,
      item_keys: nfceDoc.item_keys,
      preview_number: String(nNF),
      total_net_cents: nfceDoc.total_net_cents,
    });
  }

  return {
    clinic_id: opts.clinicId,
    unit_id: opts.unitId,
    fiscal_emitter_id: emitterId,
    numbering: 'preview_not_reserved' as const,
    persistence: 'ephemeral_no_fiscal_tables' as const,
    tomador: { kind: tomador.kind, name: tomador.name, source: tomador.source },
    plan: plan.totals,
    documents: results,
  };
}
