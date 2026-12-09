/**
 * Persistência de cadastros fiscais (emitentes, vínculos, configs) — DEV-FISCAL-001.
 * Escopo sempre por clinic_id. Sem fallback silencioso para unidade principal / clinics.cnpj.
 */

import { supabaseAdmin } from '../../../config/supabase';
import { assertEmitterReadyForHomologation } from './fiscalEmitterValidation';
import { supabaseFiscalRpc } from './fiscalRpc';
import { parseFiscalTaxId } from './fiscalTaxId';
import {
  assertCodesReadyForApproval,
  computeHasValidTaxCodes,
  type FiscalTaxCodeFields,
} from './fiscalTaxCodeValidation';
import type { FiscalGuardianRecord, FiscalTomadorLookup } from './fiscalTomador';
import {
  catalogTargetKey,
  resolveCatalogTaxProfiles,
  type CatalogTaxResolveResult,
  type CatalogTaxResolveTarget,
} from './fiscalCatalogTaxResolver';

export { assertEmitterReadyForHomologation } from './fiscalEmitterValidation';

export type FiscalEmitterRow = {
  id: string;
  clinic_id: string;
  legal_name: string;
  trade_name: string | null;
  cnpj: string;
  ie: string | null;
  im: string | null;
  tax_regime: string;
  address_cmun: string | null;
  address_city: string | null;
  address_uf: string | null;
  address_cep: string | null;
  address_street: string | null;
  address_number: string | null;
  address_district: string | null;
  onboarding_status: string;
  created_at: string;
  updated_at: string;
};

export type CreateEmitterInput = {
  clinicId: string;
  legalName: string;
  tradeName?: string | null;
  cnpj: string;
  ie?: string | null;
  im?: string | null;
  taxRegime?: string;
  crt?: number | null;
  addressCmun?: string | null;
  addressCity?: string | null;
  addressUf?: string | null;
  addressCep?: string | null;
  addressStreet?: string | null;
  addressNumber?: string | null;
  addressDistrict?: string | null;
};

function digits(value: string, len?: number): string {
  const d = value.replace(/\D+/g, '');
  if (len != null && d.length !== len) {
    throw new Error(`Documento inválido: esperado ${len} dígitos.`);
  }
  return d;
}

export async function listFiscalEmitters(clinicId: string): Promise<FiscalEmitterRow[]> {
  const { data, error } = await supabaseAdmin
    .from('fiscal_emitters')
    .select('*')
    .eq('clinic_id', clinicId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as FiscalEmitterRow[];
}

export async function createFiscalEmitter(input: CreateEmitterInput): Promise<FiscalEmitterRow> {
  const parsed = parseFiscalTaxId(input.cnpj, 'cnpj');
  if (!parsed.ok) throw new Error(`CNPJ do emitente inválido: ${parsed.reason}.`);
  if (input.crt != null && ![1, 2, 3, 4].includes(input.crt)) {
    throw new Error('CRT inválido: use 1, 2, 3 ou 4.');
  }
  const cnpj = parsed.value;
  const row = {
    clinic_id: input.clinicId,
    legal_name: input.legalName.trim(),
    trade_name: input.tradeName?.trim() || null,
    cnpj,
    ie: input.ie?.trim() || null,
    im: input.im?.trim() || null,
    tax_regime: input.taxRegime ?? 'unknown',
    crt: input.crt ?? null,
    address_cmun: input.addressCmun ? digits(input.addressCmun, 7) : null,
    address_city: input.addressCity?.trim() || null,
    address_uf: input.addressUf?.trim().toUpperCase() || null,
    address_cep: input.addressCep ? digits(input.addressCep, 8) : null,
    address_street: input.addressStreet?.trim() || null,
    address_number: input.addressNumber?.trim() || null,
    address_district: input.addressDistrict?.trim() || null,
    onboarding_status: 'draft',
  };
  const { data, error } = await supabaseAdmin
    .from('fiscal_emitters')
    .insert(row)
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as FiscalEmitterRow;
}

export type UpdateEmitterInput = {
  clinicId: string;
  emitterId: string;
  legalName?: string;
  tradeName?: string | null;
  ie?: string | null;
  im?: string | null;
  taxRegime?: string;
  crt?: number | null;
  addressCmun?: string | null;
  addressCity?: string | null;
  addressUf?: string | null;
  addressCep?: string | null;
  addressStreet?: string | null;
  addressNumber?: string | null;
  addressDistrict?: string | null;
};

/** Atualiza dados cadastrais do emitente (CNPJ permanece imutável). */
export async function updateFiscalEmitter(input: UpdateEmitterInput): Promise<FiscalEmitterRow> {
  const { data: existing, error: exErr } = await supabaseAdmin
    .from('fiscal_emitters')
    .select('*')
    .eq('clinic_id', input.clinicId)
    .eq('id', input.emitterId)
    .maybeSingle();
  if (exErr) throw new Error(exErr.message);
  if (!existing) throw new Error('Emitente fiscal não encontrado nesta clínica.');

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (input.legalName !== undefined) patch.legal_name = input.legalName.trim();
  if (input.tradeName !== undefined) patch.trade_name = input.tradeName?.trim() || null;
  if (input.ie !== undefined) patch.ie = input.ie?.trim() || null;
  if (input.im !== undefined) patch.im = input.im?.trim() || null;
  if (input.taxRegime !== undefined) patch.tax_regime = input.taxRegime;
  if (input.crt !== undefined) {
    if (input.crt !== null && ![1, 2, 3, 4].includes(input.crt)) {
      throw new Error('CRT deve ser 1, 2, 3 ou 4.');
    }
    patch.crt = input.crt;
  }
  if (input.addressCmun !== undefined) {
    patch.address_cmun = input.addressCmun ? digits(input.addressCmun, 7) : null;
  }
  if (input.addressCity !== undefined) patch.address_city = input.addressCity?.trim() || null;
  if (input.addressUf !== undefined) {
    patch.address_uf = input.addressUf?.trim().toUpperCase() || null;
  }
  if (input.addressCep !== undefined) {
    patch.address_cep = input.addressCep ? digits(input.addressCep, 8) : null;
  }
  if (input.addressStreet !== undefined) {
    patch.address_street = input.addressStreet?.trim() || null;
  }
  if (input.addressNumber !== undefined) {
    patch.address_number = input.addressNumber?.trim() || null;
  }
  if (input.addressDistrict !== undefined) {
    patch.address_district = input.addressDistrict?.trim() || null;
  }

  const { data, error } = await supabaseAdmin
    .from('fiscal_emitters')
    .update(patch)
    .eq('clinic_id', input.clinicId)
    .eq('id', input.emitterId)
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as FiscalEmitterRow;
}

export async function updateEmitterOnboardingStatus(opts: {
  clinicId: string;
  emitterId: string;
  status: 'draft' | 'homologation_ready' | 'homologation_validated' | 'suspended';
}): Promise<FiscalEmitterRow> {
  if (opts.status === 'homologation_ready' || opts.status === 'homologation_validated') {
    const { data: existing, error: exErr } = await supabaseAdmin
      .from('fiscal_emitters')
      .select('cnpj, legal_name, im, address_cmun')
      .eq('clinic_id', opts.clinicId)
      .eq('id', opts.emitterId)
      .maybeSingle();
    if (exErr) throw new Error(exErr.message);
    if (!existing) throw new Error('Emitente fiscal não encontrado nesta clínica.');
    assertEmitterReadyForHomologation(existing);
  }

  const { data, error } = await supabaseAdmin
    .from('fiscal_emitters')
    .update({ onboarding_status: opts.status, updated_at: new Date().toISOString() })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.emitterId)
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as FiscalEmitterRow;
}

/**
 * Vincula, troca ou encerra (fiscalEmitterId nulo) o emitente vigente da unidade, de forma
 * atômica: encerra o vínculo atual e abre o novo na mesma transação (RPC serializada por unidade).
 */
export async function switchUnitEmitterLink(opts: {
  clinicId: string;
  unitId: string;
  fiscalEmitterId: string | null;
  createdByUserId?: string | null;
}): Promise<{ changed: boolean; link: Record<string, unknown> | null; closed_link_id?: string | null }> {
  return supabaseFiscalRpc('hub_fiscal_switch_unit_emitter', {
    p_clinic_id: opts.clinicId,
    p_unit_id: opts.unitId,
    p_new_emitter_id: opts.fiscalEmitterId,
    p_actor_user_id: opts.createdByUserId ?? null,
  });
}

export async function listUnitEmitterLinks(clinicId: string, unitId?: string | null) {
  let q = supabaseAdmin
    .from('fiscal_unit_emitters')
    .select('*')
    .eq('clinic_id', clinicId)
    .order('effective_from', { ascending: false });
  if (unitId) q = q.eq('unit_id', unitId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

export type {
  CatalogTaxResolveResult,
  CatalogTaxResolveTarget,
  TaxResolutionOrigin,
} from './fiscalCatalogTaxResolver';

/**
 * Resolve perfil tributário (G-02) de um item. Mesma hierarquia da resolução em
 * lote (fiscalCatalogTaxResolver). Não inventa códigos. Não altera cadastros.
 */
export async function resolveCatalogTaxProfile(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  target: CatalogTaxResolveTarget;
  /** Instantâneo da emissão — revalidação no backend. */
  asOf?: Date;
}): Promise<CatalogTaxResolveResult> {
  const results = await resolveCatalogTaxProfiles({
    clinicId: opts.clinicId,
    fiscalEmitterId: opts.fiscalEmitterId,
    targets: [opts.target],
    asOf: opts.asOf,
  });
  return results.get(catalogTargetKey(opts.target))!;
}

export type UpsertCatalogLinkInput = {
  clinicId: string;
  fiscalEmitterId: string;
  fiscalTaxProfileId?: string | null;
  bindingMode: 'specific' | 'defer';
  hubServiceTypeId?: string | null;
  hubInventoryItemId?: string | null;
  hubServiceGroupId?: string | null;
  createdByUserId?: string | null;
};

type CatalogLinkItem = {
  target: 'service' | 'product' | 'group';
  id: string;
  binding_mode: 'specific' | 'defer';
  fiscal_tax_profile_id: string | null;
};

async function upsertCatalogLinksAtomic(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  items: CatalogLinkItem[];
  createdByUserId?: string | null;
}): Promise<{ links: Record<string, unknown>[]; count: number; created: number; unchanged: number }> {
  const res = await supabaseFiscalRpc<{ created: number; unchanged: number; count: number; link_ids: string[] }>(
    'hub_fiscal_batch_upsert_catalog_links',
    {
      p_clinic_id: opts.clinicId,
      p_fiscal_emitter_id: opts.fiscalEmitterId,
      p_items: opts.items,
      p_actor_user_id: opts.createdByUserId ?? null,
    },
  );
  const links: Record<string, unknown>[] = [];
  for (let i = 0; i < res.link_ids.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from('fiscal_catalog_links')
      .select('*')
      .eq('clinic_id', opts.clinicId)
      .in('id', res.link_ids.slice(i, i + 200));
    if (error) throw new Error(error.message);
    links.push(...((data ?? []) as Record<string, unknown>[]));
  }
  return { links, count: res.count, created: res.created, unchanged: res.unchanged };
}

/** Encerra vínculo vigente e cria o novo na mesma transação (idempotente se payload equivalente). */
export async function upsertCatalogTaxLink(input: UpsertCatalogLinkInput): Promise<Record<string, unknown>> {
  const targets = [
    input.hubServiceTypeId,
    input.hubInventoryItemId,
    input.hubServiceGroupId,
  ].filter(Boolean);
  if (targets.length !== 1) {
    throw new Error('Informe exatamente um alvo: serviço, produto ou grupo.');
  }
  if (input.hubServiceGroupId && input.bindingMode !== 'specific') {
    throw new Error('Default de grupo exige binding_mode=specific com perfil.');
  }
  if (input.bindingMode === 'specific' && !input.fiscalTaxProfileId) {
    throw new Error('Perfil tributário é obrigatório no modo específico.');
  }
  if (input.bindingMode === 'defer' && input.fiscalTaxProfileId) {
    throw new Error('Modo adiar não aceita perfil.');
  }
  if (input.bindingMode === 'defer' && !input.hubServiceTypeId && !input.hubInventoryItemId) {
    throw new Error('Adiar só se aplica a serviço ou produto.');
  }
  const item: CatalogLinkItem = {
    target: input.hubServiceTypeId ? 'service' : input.hubInventoryItemId ? 'product' : 'group',
    id: String(input.hubServiceTypeId ?? input.hubInventoryItemId ?? input.hubServiceGroupId),
    binding_mode: input.bindingMode,
    fiscal_tax_profile_id: input.fiscalTaxProfileId ?? null,
  };
  const { links } = await upsertCatalogLinksAtomic({
    clinicId: input.clinicId,
    fiscalEmitterId: input.fiscalEmitterId,
    items: [item],
    createdByUserId: input.createdByUserId,
  });
  return links[0]!;
}

/** Associação em lote tudo-ou-nada: qualquer item inválido desfaz o lote inteiro. */
export async function batchUpsertCatalogTaxLinks(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  fiscalTaxProfileId: string;
  hubServiceTypeIds?: string[];
  hubInventoryItemIds?: string[];
  createdByUserId?: string | null;
}): Promise<{ links: Record<string, unknown>[]; count: number; created: number; unchanged: number }> {
  const serviceIds = Array.from(new Set(opts.hubServiceTypeIds ?? []));
  const productIds = Array.from(new Set(opts.hubInventoryItemIds ?? []));
  if (serviceIds.length + productIds.length === 0) {
    throw new Error('Informe ao menos um serviço ou produto para associação em lote.');
  }
  if (!opts.fiscalTaxProfileId) throw new Error('Perfil tributário é obrigatório na associação em lote.');
  return upsertCatalogLinksAtomic({
    clinicId: opts.clinicId,
    fiscalEmitterId: opts.fiscalEmitterId,
    createdByUserId: opts.createdByUserId,
    items: [
      ...serviceIds.map((id): CatalogLinkItem => ({
        target: 'service',
        id,
        binding_mode: 'specific',
        fiscal_tax_profile_id: opts.fiscalTaxProfileId,
      })),
      ...productIds.map((id): CatalogLinkItem => ({
        target: 'product',
        id,
        binding_mode: 'specific',
        fiscal_tax_profile_id: opts.fiscalTaxProfileId,
      })),
    ],
  });
}

export async function getFiscalTaxCoverage(opts: {
  clinicId: string;
  fiscalEmitterId: string;
}): Promise<{
  emitter_id: string;
  services: {
    total: number;
    ready_specific: number;
    ready_inherited: number;
    deferred: number;
    pending: number;
    invalid: number;
  };
  products: {
    total: number;
    ready: number;
    deferred: number;
    pending: number;
    invalid: number;
  };
  fatia_5_operational_integration: false;
}> {
  const [{ data: services, error: sErr }, { data: products, error: pErr }] = await Promise.all([
    supabaseAdmin
      .from('hub_service_types')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null)
      .eq('active', true),
    supabaseAdmin
      .from('hub_inventory_items')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null)
      .eq('active', true),
  ]);
  if (sErr) throw new Error(sErr.message);
  if (pErr) throw new Error(pErr.message);

  const resolved = await resolveCatalogTaxProfiles({
    clinicId: opts.clinicId,
    fiscalEmitterId: opts.fiscalEmitterId,
    targets: [
      ...(services ?? []).map((s) => ({ kind: 'service' as const, hubServiceTypeId: String(s.id) })),
      ...(products ?? []).map((p) => ({ kind: 'product' as const, hubInventoryItemId: String(p.id) })),
    ],
  });

  const serviceStats = {
    total: (services ?? []).length,
    ready_specific: 0,
    ready_inherited: 0,
    deferred: 0,
    pending: 0,
    invalid: 0,
  };
  for (const s of services ?? []) {
    const r = resolved.get(`service:${String(s.id)}`)!;
    if (r.outcome === 'ready' && r.resolution_origin === 'service_specific') serviceStats.ready_specific += 1;
    else if (r.outcome === 'ready' && r.resolution_origin === 'service_group_default') {
      serviceStats.ready_inherited += 1;
    } else if (r.outcome === 'deferred') serviceStats.deferred += 1;
    else if (r.outcome === 'unapproved' || r.outcome === 'invalid_codes' || r.outcome === 'missing_profile') {
      serviceStats.invalid += 1;
    } else serviceStats.pending += 1;
  }

  const productStats = {
    total: (products ?? []).length,
    ready: 0,
    deferred: 0,
    pending: 0,
    invalid: 0,
  };
  for (const p of products ?? []) {
    const r = resolved.get(`product:${String(p.id)}`)!;
    if (r.outcome === 'ready') productStats.ready += 1;
    else if (r.outcome === 'deferred') productStats.deferred += 1;
    else if (r.outcome === 'unapproved' || r.outcome === 'invalid_codes' || r.outcome === 'missing_profile') {
      productStats.invalid += 1;
    } else productStats.pending += 1;
  }

  return {
    emitter_id: opts.fiscalEmitterId,
    services: serviceStats,
    products: productStats,
    fatia_5_operational_integration: false,
  };
}

/** Encerra vínculo vigente sem criar outro (volta a herdar o padrão do grupo). */
export async function closeCatalogTaxLink(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  hubServiceTypeId?: string | null;
  hubInventoryItemId?: string | null;
  hubServiceGroupId?: string | null;
}): Promise<{ closed: boolean }> {
  const targets = [
    opts.hubServiceTypeId,
    opts.hubInventoryItemId,
    opts.hubServiceGroupId,
  ].filter(Boolean);
  if (targets.length !== 1) {
    throw new Error('Informe exatamente um alvo para encerrar o vínculo.');
  }
  const nowIso = new Date().toISOString();
  let q = supabaseAdmin
    .from('fiscal_catalog_links')
    .update({ effective_until: nowIso, updated_at: nowIso })
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.fiscalEmitterId)
    .is('effective_until', null);
  if (opts.hubServiceTypeId) q = q.eq('hub_service_type_id', opts.hubServiceTypeId);
  if (opts.hubInventoryItemId) q = q.eq('hub_inventory_item_id', opts.hubInventoryItemId);
  if (opts.hubServiceGroupId) q = q.eq('hub_service_group_id', opts.hubServiceGroupId);
  const { data, error } = await q.select('id');
  if (error) throw new Error(error.message);
  return { closed: (data ?? []).length > 0 };
}

export async function listCatalogTaxLinks(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  hubServiceGroupId?: string | null;
}): Promise<Record<string, unknown>[]> {
  let q = supabaseAdmin
    .from('fiscal_catalog_links')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.fiscalEmitterId)
    .is('effective_until', null)
    .order('created_at', { ascending: false });
  if (opts.hubServiceGroupId) {
    q = q.eq('hub_service_group_id', opts.hubServiceGroupId);
  }
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as Record<string, unknown>[];
}

export type CatalogStatusRow = {
  id: string;
  kind: 'service' | 'product';
  name: string;
  code: string | null;
  service_group: string | null;
  outcome: CatalogTaxResolveResult['outcome'];
  resolution_origin: CatalogTaxResolveResult['resolution_origin'];
  binding_mode: CatalogTaxResolveResult['binding_mode'];
  guidance: string;
  profile_id: string | null;
  profile_name: string | null;
  version_id: string | null;
};

export async function listFiscalTaxCatalogStatus(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  kind?: 'service' | 'product' | 'all';
  groupSlug?: string | null;
  outcome?: string | null;
  q?: string | null;
  limit?: number;
}): Promise<{ items: CatalogStatusRow[]; fatia_5_operational_integration: false }> {
  const kind = opts.kind ?? 'all';
  const limit = opts.limit ?? 200;
  const qNorm = (opts.q ?? '').trim().toLowerCase();
  const items: CatalogStatusRow[] = [];

  if (kind === 'service' || kind === 'all') {
    let sq = supabaseAdmin
      .from('hub_service_types')
      .select('id, name, code, service_group')
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null)
      .eq('active', true)
      .order('name', { ascending: true })
      .limit(limit);
    if (opts.groupSlug) sq = sq.eq('service_group', opts.groupSlug);
    const { data: services, error: sErr } = await sq;
    if (sErr) throw new Error(sErr.message);
    const filtered = (services ?? []).filter((s) => {
      if (!qNorm) return true;
      return `${s.name ?? ''} ${s.code ?? ''} ${s.service_group ?? ''}`.toLowerCase().includes(qNorm);
    });
    const resolved = await resolveCatalogTaxProfiles({
      clinicId: opts.clinicId,
      fiscalEmitterId: opts.fiscalEmitterId,
      targets: filtered.map((s) => ({ kind: 'service' as const, hubServiceTypeId: String(s.id) })),
    });
    for (const s of filtered) {
      const r = resolved.get(`service:${String(s.id)}`)!;
      if (opts.outcome && r.outcome !== opts.outcome) continue;
      items.push({
        id: String(s.id),
        kind: 'service',
        name: String(s.name ?? ''),
        code: (s.code as string | null) ?? null,
        service_group: (s.service_group as string | null) ?? null,
        outcome: r.outcome,
        resolution_origin: r.resolution_origin,
        binding_mode: r.binding_mode,
        guidance: r.guidance,
        profile_id: r.profile?.id ?? null,
        profile_name: r.profile?.name ?? null,
        version_id: r.version?.id ?? null,
      });
    }
  }

  if (kind === 'product' || kind === 'all') {
    const { data: products, error: pErr } = await supabaseAdmin
      .from('hub_inventory_items')
      .select('id, name, store_sku')
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null)
      .eq('active', true)
      .order('name', { ascending: true })
      .limit(limit);
    if (pErr) throw new Error(pErr.message);
    const filtered = (products ?? []).filter((p) => {
      if (!qNorm) return true;
      return `${p.name ?? ''} ${p.store_sku ?? ''}`.toLowerCase().includes(qNorm);
    });
    const resolved = await resolveCatalogTaxProfiles({
      clinicId: opts.clinicId,
      fiscalEmitterId: opts.fiscalEmitterId,
      targets: filtered.map((p) => ({ kind: 'product' as const, hubInventoryItemId: String(p.id) })),
    });
    for (const p of filtered) {
      const r = resolved.get(`product:${String(p.id)}`)!;
      if (opts.outcome && r.outcome !== opts.outcome) continue;
      items.push({
        id: String(p.id),
        kind: 'product',
        name: String(p.name ?? ''),
        code: (p.store_sku as string | null) ?? null,
        service_group: null,
        outcome: r.outcome,
        resolution_origin: r.resolution_origin,
        binding_mode: r.binding_mode,
        guidance: r.guidance,
        profile_id: r.profile?.id ?? null,
        profile_name: r.profile?.name ?? null,
        version_id: r.version?.id ?? null,
      });
    }
  }

  return { items, fatia_5_operational_integration: false };
}

export type FiscalTaxProfileRow = {
  id: string;
  clinic_id: string;
  fiscal_emitter_id: string;
  code: string;
  name: string;
  profile_kind: string;
  target_model: string;
  created_at: string;
  updated_at: string;
};

export async function listFiscalTaxProfiles(opts: {
  clinicId: string;
  fiscalEmitterId: string;
}): Promise<
  Array<
    FiscalTaxProfileRow & {
      current_version: Record<string, unknown> | null;
      has_approved_version: boolean;
      scheduled_version: Record<string, unknown> | null;
      draft_version: Record<string, unknown> | null;
      versions_count: number;
    }
  >
> {
  const { data: profiles, error } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.fiscalEmitterId)
    .order('name', { ascending: true });
  if (error) throw new Error(error.message);

  const rows = (profiles ?? []) as FiscalTaxProfileRow[];
  const versionsByProfile = new Map<string, Record<string, unknown>[]>();
  const ids = rows.map((p) => p.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { data: versions, error: vErr } = await supabaseAdmin
      .from('fiscal_tax_profile_versions')
      .select('*')
      .eq('clinic_id', opts.clinicId)
      .in('fiscal_tax_profile_id', ids.slice(i, i + 200))
      .order('version_no', { ascending: false });
    if (vErr) throw new Error(vErr.message);
    for (const v of (versions ?? []) as Record<string, unknown>[]) {
      const key = String(v.fiscal_tax_profile_id);
      const list = versionsByProfile.get(key) ?? [];
      list.push(v);
      versionsByProfile.set(key, list);
    }
  }

  const now = Date.now();
  const inForce = (v: Record<string, unknown>) =>
    String(v.approval_status) === 'approved' &&
    Date.parse(String(v.effective_from)) <= now &&
    (v.effective_until == null || Date.parse(String(v.effective_until)) > now);
  return rows.map((p) => {
    const versions = versionsByProfile.get(p.id) ?? [];
    const approved = versions.find(inForce) ?? null;
    const scheduled =
      versions.find(
        (v) => String(v.approval_status) === 'approved' && Date.parse(String(v.effective_from)) > now,
      ) ?? null;
    return {
      ...p,
      current_version: approved ?? versions[0] ?? null,
      has_approved_version: Boolean(approved),
      scheduled_version: scheduled,
      draft_version: versions.find((v) => String(v.approval_status) === 'draft') ?? null,
      versions_count: versions.length,
    };
  });
}

function normalizeProfileCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export async function createFiscalTaxProfile(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  code: string;
  name: string;
  profileKind: 'service' | 'product' | 'clinical_consumption' | 'fee';
  targetModel: 'nfse' | 'nfce' | 'external_nfe55';
}): Promise<FiscalTaxProfileRow> {
  const name = opts.name.trim();
  const baseCode = normalizeProfileCode(opts.code) || normalizeProfileCode(name) || 'PERFIL';
  if (!name) throw new Error('Informe o nome do perfil.');

  // Evita colisão no unique (clinic_id, fiscal_emitter_id, code)
  let code = baseCode;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = attempt === 0 ? baseCode : `${baseCode.slice(0, 36)}-${attempt + 1}`;
    const { data: existing, error: exErr } = await supabaseAdmin
      .from('fiscal_tax_profiles')
      .select('id')
      .eq('clinic_id', opts.clinicId)
      .eq('fiscal_emitter_id', opts.fiscalEmitterId)
      .eq('code', candidate)
      .maybeSingle();
    if (exErr) throw new Error(exErr.message);
    if (!existing) {
      code = candidate;
      break;
    }
    if (attempt === 11) {
      code = `${baseCode.slice(0, 28)}-${Date.now().toString(36).toUpperCase()}`;
    }
  }

  const { data, error } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .insert({
      clinic_id: opts.clinicId,
      fiscal_emitter_id: opts.fiscalEmitterId,
      code,
      name,
      profile_kind: opts.profileKind,
      target_model: opts.targetModel,
    })
    .select('*')
    .single();
  if (error) {
    if (/unique|duplicate/i.test(error.message)) {
      throw new Error(
        'Já existe um perfil com este código neste emitente. Altere o código ou use outro nome.',
      );
    }
    throw new Error(error.message);
  }
  return data as FiscalTaxProfileRow;
}

export async function listFiscalTaxProfileVersions(opts: {
  clinicId: string;
  profileId: string;
}): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId)
    .order('version_no', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as Record<string, unknown>[];
}

function issColumns(
  codes: FiscalTaxCodeFields,
  opts: { onlyProvided?: boolean } = {},
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const toNumber = (v: unknown): number | null =>
    v === null || v === undefined || String(v).trim() === '' ? null : Number(v);
  for (const key of ['iss_trib_issqn', 'iss_tp_ret_issqn', 'iss_p_aliq'] as const) {
    if (opts.onlyProvided && codes[key] === undefined) continue;
    out[key] = toNumber(codes[key]);
  }
  for (const key of ['pis_cst', 'cofins_cst'] as const) {
    if (opts.onlyProvided && codes[key] === undefined) continue;
    out[key] = String(codes[key] ?? '').trim() || null;
  }
  return out;
}

export async function createFiscalTaxProfileVersion(opts: {
  clinicId: string;
  profileId: string;
  codes?: FiscalTaxCodeFields;
  accountantReference?: string | null;
  effectiveFrom?: string | null;
}): Promise<Record<string, unknown>> {
  const { data: profile, error: pErr } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .select('id, target_model')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId)
    .maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!profile) throw new Error('Perfil tributário não encontrado.');

  const { data: last, error: lErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .select('version_no')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId)
    .order('version_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lErr) throw new Error(lErr.message);
  const nextNo = Number(last?.version_no ?? 0) + 1;
  const codes = opts.codes ?? {};

  // Draft SEMPRE com has_valid_tax_codes=false (CHECK da migration 196).
  const { data, error } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .insert({
      clinic_id: opts.clinicId,
      fiscal_tax_profile_id: opts.profileId,
      version_no: nextNo,
      effective_from: opts.effectiveFrom ?? new Date().toISOString(),
      approval_status: 'draft',
      accountant_reference: opts.accountantReference?.trim() || null,
      c_trib_nac: codes.c_trib_nac?.trim() || null,
      c_trib_mun: codes.c_trib_mun?.trim() || null,
      nbs: codes.nbs?.trim() || null,
      ncm: codes.ncm?.trim() || null,
      cest: codes.cest?.trim() || null,
      cfop: codes.cfop?.trim() || null,
      csosn: codes.csosn?.trim() || null,
      ...issColumns(codes),
      has_valid_tax_codes: false,
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return {
    ...(data as Record<string, unknown>),
    codes_ready_for_approval: computeHasValidTaxCodes(String(profile.target_model), codes),
    target_model: profile.target_model,
  };
}

/**
 * Libera a versão (rascunho) de forma atômica: a anterior é encerrada na mesma transação.
 * Vigência futura do rascunho é preservada; a anterior segue vigente até o início da nova.
 */
export async function approveFiscalTaxProfileVersion(opts: {
  clinicId: string;
  profileId: string;
  versionId: string;
  approvedByUserId: string;
  accountantReference?: string | null;
}): Promise<Record<string, unknown>> {
  const { data: profile, error: pErr } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .select('id, target_model')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId)
    .maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!profile) throw new Error('Perfil tributário não encontrado.');

  const { data: version, error: vErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId)
    .eq('id', opts.versionId)
    .maybeSingle();
  if (vErr) throw new Error(vErr.message);
  if (!version) throw new Error('Versão do perfil não encontrada.');
  if (String(version.approval_status) !== 'draft') {
    throw new Error('Somente versões em rascunho podem ser aprovadas.');
  }

  assertCodesReadyForApproval(String(profile.target_model), {
    c_trib_nac: version.c_trib_nac as string | null,
    c_trib_mun: version.c_trib_mun as string | null,
    nbs: version.nbs as string | null,
    ncm: version.ncm as string | null,
    cest: version.cest as string | null,
    cfop: version.cfop as string | null,
    csosn: version.csosn as string | null,
    pis_cst: version.pis_cst as string | null,
    cofins_cst: version.cofins_cst as string | null,
    iss_trib_issqn: version.iss_trib_issqn as number | null,
    iss_tp_ret_issqn: version.iss_tp_ret_issqn as number | null,
    iss_p_aliq: version.iss_p_aliq as number | string | null,
  });

  const result = await supabaseFiscalRpc<{
    version: Record<string, unknown>;
    scheduled: boolean;
    closed_version_ids: string[];
  }>('hub_fiscal_approve_tax_profile_version', {
    p_clinic_id: opts.clinicId,
    p_profile_id: opts.profileId,
    p_version_id: opts.versionId,
    p_actor_user_id: opts.approvedByUserId,
    p_accountant_reference: opts.accountantReference ?? null,
  });
  return { ...result.version, scheduled: result.scheduled, closed_version_ids: result.closed_version_ids };
}

/** Atualiza códigos de uma versão ainda em rascunho (antes da liberação). */
export async function updateFiscalTaxProfileDraftVersion(opts: {
  clinicId: string;
  profileId: string;
  versionId: string;
  codes?: FiscalTaxCodeFields;
  accountantReference?: string | null;
}): Promise<Record<string, unknown>> {
  const { data: profile, error: pErr } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .select('id, target_model')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId)
    .maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!profile) throw new Error('Perfil tributário não encontrado.');

  const { data: version, error: vErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .select('*')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId)
    .eq('id', opts.versionId)
    .maybeSingle();
  if (vErr) throw new Error(vErr.message);
  if (!version) throw new Error('Versão do perfil não encontrada.');
  if (String(version.approval_status) !== 'draft') {
    throw new Error('Somente versões em rascunho podem ser editadas.');
  }

  const codes = opts.codes ?? {};
  const patch: Record<string, unknown> = {
    // Draft permanece com has_valid_tax_codes=false (CHECK da migration 196).
    has_valid_tax_codes: false,
  };
  const setCode = (key: keyof FiscalTaxCodeFields, column: string) => {
    if (codes[key] === undefined) return;
    patch[column] = String(codes[key] ?? '').trim() || null;
  };
  setCode('c_trib_nac', 'c_trib_nac');
  setCode('c_trib_mun', 'c_trib_mun');
  setCode('nbs', 'nbs');
  setCode('ncm', 'ncm');
  setCode('cest', 'cest');
  setCode('cfop', 'cfop');
  setCode('csosn', 'csosn');
  Object.assign(patch, issColumns(codes, { onlyProvided: true }));
  if (opts.accountantReference !== undefined) {
    patch.accountant_reference = opts.accountantReference?.trim() || null;
  }

  const { data: updated, error: uErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .update(patch)
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.versionId)
    .select('*')
    .single();
  if (uErr) throw new Error(uErr.message);

  const nextCodes: FiscalTaxCodeFields = {
    c_trib_nac: (updated.c_trib_nac as string | null) ?? null,
    c_trib_mun: (updated.c_trib_mun as string | null) ?? null,
    nbs: (updated.nbs as string | null) ?? null,
    ncm: (updated.ncm as string | null) ?? null,
    cest: (updated.cest as string | null) ?? null,
    cfop: (updated.cfop as string | null) ?? null,
    csosn: (updated.csosn as string | null) ?? null,
  };

  await supabaseAdmin
    .from('fiscal_tax_profiles')
    .update({ updated_at: new Date().toISOString() })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId);

  return {
    ...(updated as Record<string, unknown>),
    codes_ready_for_approval: computeHasValidTaxCodes(String(profile.target_model), nextCodes),
    target_model: profile.target_model,
  };
}

/**
 * Remove perfil que nunca foi liberado (só rascunhos), para destravar cadastros incompletos.
 * Recusa se já houve aprovação ou se ainda há vínculo no catálogo.
 */
export async function deleteFiscalTaxProfileIfNeverApproved(opts: {
  clinicId: string;
  profileId: string;
}): Promise<{ deleted: true; profile_id: string }> {
  const { data: profile, error: pErr } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId)
    .maybeSingle();
  if (pErr) throw new Error(pErr.message);
  if (!profile) throw new Error('Perfil tributário não encontrado.');

  const { data: versions, error: vErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .select('id, approval_status')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId);
  if (vErr) throw new Error(vErr.message);

  const locked = (versions ?? []).some((v) =>
    ['approved', 'superseded'].includes(String(v.approval_status)),
  );
  if (locked) {
    throw new Error(
      'Não é possível remover: este perfil já foi liberado. Crie uma nova versão se precisar alterar códigos.',
    );
  }

  const { count: linkCount, error: lErr } = await supabaseAdmin
    .from('fiscal_catalog_links')
    .select('id', { count: 'exact', head: true })
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId);
  if (lErr) throw new Error(lErr.message);
  if ((linkCount ?? 0) > 0) {
    throw new Error(
      'Não é possível remover: ainda há serviços/produtos ou grupos vinculados a este perfil.',
    );
  }

  const { error: delVersionsErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .delete()
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId);
  if (delVersionsErr) throw new Error(delVersionsErr.message);

  const { error: delProfileErr } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .delete()
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId);
  if (delProfileErr) throw new Error(delProfileErr.message);

  return { deleted: true, profile_id: opts.profileId };
}

export type EmitterConfigDraftInput = {
  clinicId: string;
  fiscalEmitterId: string;
  createdByUserId?: string | null;
  nfseSerie?: string | null;
  nfseNextNumber?: number | null;
  nfceSerie?: string | null;
  nfceNextNumber?: number | null;
  nfseOpSimpNac?: number | null;
  nfseRegApTribSn?: number | null;
  nfseRegEspTrib?: number | null;
  nfseTotTribMode?: 'p_tot_trib_sn' | 'p_tot_trib' | 'ind_tot_trib_zero' | null;
  nfsePTotTribSn?: number | null;
  nfsePTotTribFed?: number | null;
  nfsePTotTribEst?: number | null;
  nfsePTotTribMun?: number | null;
};

/** Rascunho de configuração tributária (homologação). Coerência com o regime é exigida só na aprovação. */
export async function createHomologConfigVersion(opts: EmitterConfigDraftInput): Promise<Record<string, unknown>> {
  const { data: emitter, error: eErr } = await supabaseAdmin
    .from('fiscal_emitters')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.fiscalEmitterId)
    .maybeSingle();
  if (eErr) throw new Error(eErr.message);
  if (!emitter) throw new Error('Emitente fiscal não encontrado nesta clínica.');
  if (opts.nfseSerie != null && !/^\d{1,5}$/.test(opts.nfseSerie)) {
    throw new Error('Série da DPS deve ter de 1 a 5 dígitos.');
  }
  if (opts.nfceSerie != null && !/^\d{1,3}$/.test(opts.nfceSerie)) {
    throw new Error('Série da NFC-e deve ter de 1 a 3 dígitos.');
  }

  const { data: last, error: lErr } = await supabaseAdmin
    .from('fiscal_emitter_config_versions')
    .select('version_no')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.fiscalEmitterId)
    .eq('environment', 'homologation')
    .order('version_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lErr) throw new Error(lErr.message);

  const { data, error } = await supabaseAdmin
    .from('fiscal_emitter_config_versions')
    .insert({
      clinic_id: opts.clinicId,
      fiscal_emitter_id: opts.fiscalEmitterId,
      version_no: Number(last?.version_no ?? 0) + 1,
      environment: 'homologation',
      nfse_serie: opts.nfseSerie ?? null,
      nfse_next_number: opts.nfseNextNumber ?? null,
      nfce_serie: opts.nfceSerie ?? null,
      nfce_next_number: opts.nfceNextNumber ?? null,
      nfse_op_simp_nac: opts.nfseOpSimpNac ?? null,
      nfse_reg_ap_trib_sn: opts.nfseRegApTribSn ?? null,
      nfse_reg_esp_trib: opts.nfseRegEspTrib ?? null,
      nfse_tot_trib_mode: opts.nfseTotTribMode ?? null,
      nfse_p_tot_trib_sn: opts.nfsePTotTribSn ?? null,
      nfse_p_tot_trib_fed: opts.nfsePTotTribFed ?? null,
      nfse_p_tot_trib_est: opts.nfsePTotTribEst ?? null,
      nfse_p_tot_trib_mun: opts.nfsePTotTribMun ?? null,
      created_by_user_id: opts.createdByUserId ?? null,
      effective_from: new Date().toISOString(),
      approval_status: 'draft',
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>;
}

export async function listEmitterConfigVersions(clinicId: string, emitterId: string) {
  const { data, error } = await supabaseAdmin
    .from('fiscal_emitter_config_versions')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('fiscal_emitter_id', emitterId)
    .eq('environment', 'homologation')
    .order('version_no', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []) as Record<string, unknown>[];
}

/** Libera o rascunho e encerra a configuração vigente na mesma transação. */
export async function approveEmitterConfig(opts: { clinicId: string; configId: string; actorUserId: string | null }) {
  return supabaseFiscalRpc<{ config: Record<string, unknown>; closed_config_ids: string[] }>(
    'hub_fiscal_approve_emitter_config',
    { p_clinic_id: opts.clinicId, p_config_id: opts.configId, p_actor_user_id: opts.actorUserId },
  );
}

export async function getFiscalDocument(clinicId: string, documentId: string) {
  const { data, error } = await supabaseAdmin
    .from('fiscal_documents')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('id', documentId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function listDocumentArtifacts(clinicId: string, documentId: string) {
  const { data, error } = await supabaseAdmin
    .from('fiscal_document_artifacts')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('document_id', documentId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Artefatos de vários documentos (já escopados pelo chamador), sempre filtrados pela clínica. */
export async function listArtifactsForDocuments(clinicId: string, documentIds: string[]) {
  if (documentIds.length === 0) return [];
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < documentIds.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from('fiscal_document_artifacts')
      .select('*')
      .eq('clinic_id', clinicId)
      .in('document_id', documentIds.slice(i, i + 200))
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as Record<string, unknown>[]));
  }
  return rows;
}

/** Eventos registrados (e101101/e105102) de vários documentos já escopados. */
export async function listEventsForDocuments(clinicId: string, documentIds: string[]) {
  if (documentIds.length === 0) return [];
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < documentIds.length; i += 200) {
    const { data, error } = await supabaseAdmin
      .from('fiscal_document_events')
      .select(
        'id, document_id, event_type, sequence_no, status, c_stat, x_motivo, n_prot, dh_proc, source, reason_code, reason_text, related_document_id, created_at',
      )
      .eq('clinic_id', clinicId)
      .in('document_id', documentIds.slice(i, i + 200))
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as Record<string, unknown>[]));
  }
  return rows;
}

const GUARDIAN_TOMADOR_COLUMNS = 'id, client_kind, full_name, legal_name, tax_id';

/** Busca de clientes para o tomador, sempre escopada pela clínica e sem excluídos. */
export const fiscalTomadorLookup: FiscalTomadorLookup = {
  async guardianById(clinicId, guardianId) {
    const { data, error } = await supabaseAdmin
      .from('hub_guardians')
      .select(GUARDIAN_TOMADOR_COLUMNS)
      .eq('clinic_id', clinicId)
      .eq('id', guardianId)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as FiscalGuardianRecord | null) ?? null;
  },
  async guardiansByTaxId(clinicId, taxIdVariants) {
    const { data, error } = await supabaseAdmin
      .from('hub_guardians')
      .select(GUARDIAN_TOMADOR_COLUMNS)
      .eq('clinic_id', clinicId)
      .in('tax_id', taxIdVariants)
      .is('deleted_at', null)
      .limit(5);
    if (error) throw new Error(error.message);
    return (data ?? []) as FiscalGuardianRecord[];
  },
};
