/**
 * Persistência de cadastros fiscais (emitentes, vínculos, configs) — DEV-FISCAL-001.
 * Escopo sempre por clinic_id. Sem fallback silencioso para unidade principal / clinics.cnpj.
 */

import { supabaseAdmin } from '../../../config/supabase';
import { assertEmitterReadyForHomologation } from './fiscalEmitterValidation';
import {
  assertCodesReadyForApproval,
  computeHasValidTaxCodes,
  type FiscalTaxCodeFields,
} from './fiscalTaxCodeValidation';
import type { FiscalGuardianRecord, FiscalTomadorLookup } from './fiscalTomador';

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
  const cnpj = digits(input.cnpj, 14);
  const row = {
    clinic_id: input.clinicId,
    legal_name: input.legalName.trim(),
    trade_name: input.tradeName?.trim() || null,
    cnpj,
    ie: input.ie?.trim() || null,
    im: input.im?.trim() || null,
    tax_regime: input.taxRegime ?? 'unknown',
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

export async function createUnitEmitterLink(opts: {
  clinicId: string;
  unitId: string;
  fiscalEmitterId: string;
  effectiveFrom?: string;
  createdByUserId?: string | null;
}): Promise<Record<string, unknown>> {
  // Garante unidade da mesma clínica (sem fallback)
  const { data: unit, error: unitErr } = await supabaseAdmin
    .from('units')
    .select('id, clinic_id')
    .eq('id', opts.unitId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (unitErr) throw new Error(unitErr.message);
  if (!unit) throw new Error('Unidade não pertence à clínica (vínculo fiscal recusado).');

  const { data: emitter, error: emErr } = await supabaseAdmin
    .from('fiscal_emitters')
    .select('id')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.fiscalEmitterId)
    .maybeSingle();
  if (emErr) throw new Error(emErr.message);
  if (!emitter) throw new Error('Emitente fiscal não encontrado nesta clínica.');

  const { data, error } = await supabaseAdmin
    .from('fiscal_unit_emitters')
    .insert({
      clinic_id: opts.clinicId,
      unit_id: opts.unitId,
      fiscal_emitter_id: opts.fiscalEmitterId,
      effective_from: opts.effectiveFrom ?? new Date().toISOString(),
      created_by_user_id: opts.createdByUserId ?? null,
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>;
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

export type CatalogTaxResolveTarget =
  | { kind: 'service'; hubServiceTypeId: string }
  | { kind: 'product'; hubInventoryItemId: string };

export type TaxResolutionOrigin =
  | 'service_specific'
  | 'service_group_default'
  | 'inventory_item'
  | 'fee_kind'
  | 'manual_avulso';

export type CatalogTaxResolveResult = {
  outcome:
    | 'ready'
    | 'missing_link'
    | 'missing_profile'
    | 'unapproved'
    | 'invalid_codes'
    | 'deferred'
    | 'tables_unavailable';
  guidance: string;
  fatia_5_operational_integration: false;
  resolution_origin: TaxResolutionOrigin | null;
  hub_service_group_id: string | null;
  binding_mode: 'inherit' | 'specific' | 'defer' | null;
  profile: {
    id: string;
    code: string;
    name: string;
    profile_kind: string;
    target_model: string;
  } | null;
  version: {
    id: string;
    version_no: number;
    approval_status: string;
    has_valid_tax_codes: boolean;
    c_trib_nac: string | null;
    c_trib_mun: string | null;
    nbs: string | null;
    ncm: string | null;
    cest: string | null;
    cfop: string | null;
    csosn: string | null;
  } | null;
};

type LinkRow = {
  id: string;
  fiscal_tax_profile_id: string | null;
  hub_service_type_id: string | null;
  hub_inventory_item_id: string | null;
  hub_service_group_id: string | null;
  binding_mode: string | null;
  fiscal_emitter_id: string;
};

async function loadApprovedVersion(opts: {
  clinicId: string;
  profileId: string;
  fiscalEmitterId: string;
  origin: TaxResolutionOrigin;
  hubServiceGroupId?: string | null;
  bindingMode: 'inherit' | 'specific' | 'defer';
}): Promise<CatalogTaxResolveResult> {
  const base: Omit<CatalogTaxResolveResult, 'outcome' | 'guidance'> = {
    fatia_5_operational_integration: false,
    resolution_origin: opts.origin,
    hub_service_group_id: opts.hubServiceGroupId ?? null,
    binding_mode: opts.bindingMode,
    profile: null,
    version: null,
  };

  const { data: profile, error: profileErr } = await supabaseAdmin
    .from('fiscal_tax_profiles')
    .select('id, code, name, profile_kind, target_model, fiscal_emitter_id')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId)
    .maybeSingle();
  if (profileErr) throw new Error(profileErr.message);
  if (!profile) {
    return {
      ...base,
      outcome: 'missing_profile',
      guidance: 'O vínculo aponta para um perfil fiscal inexistente. Revise em Configurações fiscais.',
      resolution_origin: null,
    };
  }
  if (String(profile.fiscal_emitter_id) !== opts.fiscalEmitterId) {
    return {
      ...base,
      outcome: 'missing_profile',
      guidance:
        'O perfil tributário pertence a outro emitente. Selecione o emitente correto ou reassocie o perfil.',
      resolution_origin: null,
    };
  }

  const profileSummary = {
    id: String(profile.id),
    code: String(profile.code),
    name: String(profile.name),
    profile_kind: String(profile.profile_kind),
    target_model: String(profile.target_model),
  };

  const nowIso = new Date().toISOString();
  const { data: version, error: versionErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .select(
      'id, version_no, approval_status, has_valid_tax_codes, c_trib_nac, c_trib_mun, nbs, ncm, cest, cfop, csosn, effective_from, effective_until',
    )
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', profile.id)
    .eq('approval_status', 'approved')
    .lte('effective_from', nowIso)
    .or(`effective_until.is.null,effective_until.gt.${nowIso}`)
    .order('version_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (versionErr) throw new Error(versionErr.message);

  if (!version) {
    return {
      ...base,
      outcome: 'unapproved',
      guidance:
        'Há perfil vinculado, mas nenhuma versão aprovada e vigente. Cadastre/aprove uma versão com códigos válidos.',
      profile: profileSummary,
      resolution_origin: null,
    };
  }

  const versionSummary = {
    id: String(version.id),
    version_no: Number(version.version_no),
    approval_status: String(version.approval_status),
    has_valid_tax_codes: Boolean(version.has_valid_tax_codes),
    c_trib_nac: (version.c_trib_nac as string | null) ?? null,
    c_trib_mun: (version.c_trib_mun as string | null) ?? null,
    nbs: (version.nbs as string | null) ?? null,
    ncm: (version.ncm as string | null) ?? null,
    cest: (version.cest as string | null) ?? null,
    cfop: (version.cfop as string | null) ?? null,
    csosn: (version.csosn as string | null) ?? null,
  };

  if (!version.has_valid_tax_codes) {
    return {
      ...base,
      outcome: 'invalid_codes',
      guidance:
        'A versão aprovada do perfil não tem códigos tributários válidos. Complete o parecer contábil antes de emitir.',
      profile: profileSummary,
      version: versionSummary,
      resolution_origin: null,
    };
  }

  return {
    ...base,
    outcome: 'ready',
    guidance: 'Perfil tributário vigente e aprovado — códigos aplicados somente leitura na emissão.',
    profile: profileSummary,
    version: versionSummary,
  };
}

async function findActiveLink(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  hubServiceTypeId?: string;
  hubInventoryItemId?: string;
  hubServiceGroupId?: string;
  asOf?: Date;
}): Promise<{ link: LinkRow | null; tablesUnavailable: boolean }> {
  const asOfIso = (opts.asOf ?? new Date()).toISOString();
  let q = supabaseAdmin
    .from('fiscal_catalog_links')
    .select(
      'id, fiscal_tax_profile_id, hub_service_type_id, hub_inventory_item_id, hub_service_group_id, binding_mode, fiscal_emitter_id',
    )
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.fiscalEmitterId)
    .lte('effective_from', asOfIso)
    .or(`effective_until.is.null,effective_until.gt.${asOfIso}`)
    .order('effective_from', { ascending: false })
    .limit(1);

  if (opts.hubServiceTypeId) q = q.eq('hub_service_type_id', opts.hubServiceTypeId);
  if (opts.hubInventoryItemId) q = q.eq('hub_inventory_item_id', opts.hubInventoryItemId);
  if (opts.hubServiceGroupId) q = q.eq('hub_service_group_id', opts.hubServiceGroupId);

  const { data, error } = await q.maybeSingle();
  if (error) {
    // Evita casar "line 1, column N" de erros PostgREST com /column/i genérico.
    if (
      /does not exist|schema cache|could not find the table|could not find the ['"]?fiscal_catalog_links/i.test(
        error.message,
      )
    ) {
      return { link: null, tablesUnavailable: true };
    }
    throw new Error(error.message);
  }
  return { link: (data as LinkRow | null) ?? null, tablesUnavailable: false };
}

/**
 * Resolve perfil tributário (G-02) com hierarquia:
 * 1) vínculo específico do serviço/produto (sem fallback se inválido)
 * 2) defer explícito bloqueia herança
 * 3) default de grupo+emitente (somente serviços, se não houver específico)
 * Não inventa códigos. Não altera cadastros.
 */
export async function resolveCatalogTaxProfile(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  target: CatalogTaxResolveTarget;
  /** Instantâneo da emissão — revalidação no backend. */
  asOf?: Date;
}): Promise<CatalogTaxResolveResult> {
  const empty = {
    fatia_5_operational_integration: false as const,
    resolution_origin: null,
    hub_service_group_id: null,
    binding_mode: null,
    profile: null,
    version: null,
  };

  if (opts.target.kind === 'product') {
    const { link, tablesUnavailable } = await findActiveLink({
      clinicId: opts.clinicId,
      fiscalEmitterId: opts.fiscalEmitterId,
      hubInventoryItemId: opts.target.hubInventoryItemId,
      asOf: opts.asOf,
    });
    if (tablesUnavailable) {
      return {
        ...empty,
        outcome: 'tables_unavailable',
        guidance:
          'Perfis tributários ainda não estão disponíveis neste ambiente. Configure-os após liberação contábil — sem códigos provisórios.',
      };
    }
    if (!link) {
      return {
        ...empty,
        outcome: 'missing_link',
        guidance:
          'Este produto não tem perfil tributário vinculado. Em Configurações fiscais, associe um perfil aprovado ao item do inventário.',
      };
    }
    if (link.binding_mode === 'defer' || !link.fiscal_tax_profile_id) {
      return {
        ...empty,
        outcome: 'deferred',
        binding_mode: 'defer',
        guidance:
          'A tributação deste produto foi marcada para configurar depois. Associe um perfil aprovado antes de emitir.',
      };
    }
    return loadApprovedVersion({
      clinicId: opts.clinicId,
      profileId: link.fiscal_tax_profile_id,
      fiscalEmitterId: opts.fiscalEmitterId,
      origin: 'inventory_item',
      bindingMode: 'specific',
    });
  }

  // --- serviço ---
  const { link: serviceLink, tablesUnavailable } = await findActiveLink({
    clinicId: opts.clinicId,
    fiscalEmitterId: opts.fiscalEmitterId,
    hubServiceTypeId: opts.target.hubServiceTypeId,
    asOf: opts.asOf,
  });
  if (tablesUnavailable) {
    return {
      ...empty,
      outcome: 'tables_unavailable',
      guidance:
        'Perfis tributários ainda não estão disponíveis neste ambiente. Configure-os após liberação contábil — sem códigos provisórios.',
    };
  }

  if (serviceLink) {
    if (serviceLink.binding_mode === 'defer' || !serviceLink.fiscal_tax_profile_id) {
      return {
        ...empty,
        outcome: 'deferred',
        binding_mode: 'defer',
        guidance:
          'Este serviço está marcado para configurar tributação depois — a herança do grupo fica bloqueada de propósito. Associe um perfil aprovado ou remova o adiamento.',
      };
    }
    // Específico inválido NÃO cai no grupo
    return loadApprovedVersion({
      clinicId: opts.clinicId,
      profileId: serviceLink.fiscal_tax_profile_id,
      fiscalEmitterId: opts.fiscalEmitterId,
      origin: 'service_specific',
      bindingMode: 'specific',
    });
  }

  // Sem vínculo de serviço → tenta default do grupo (herança explícita do emitente)
  const { data: serviceType, error: stErr } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, service_group')
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.target.hubServiceTypeId)
    .maybeSingle();
  if (stErr) throw new Error(stErr.message);
  const groupSlug = (serviceType?.service_group as string | null)?.trim() || null;
  if (!groupSlug) {
    return {
      ...empty,
      outcome: 'missing_link',
      binding_mode: 'inherit',
      guidance:
        'Este serviço não tem grupo nem perfil tributário. Defina o grupo e um padrão aprovado por emitente, ou um perfil específico.',
    };
  }

  const { data: group, error: gErr } = await supabaseAdmin
    .from('hub_service_groups')
    .select('id, slug')
    .eq('clinic_id', opts.clinicId)
    .eq('slug', groupSlug)
    .maybeSingle();
  if (gErr) throw new Error(gErr.message);
  if (!group?.id) {
    return {
      ...empty,
      outcome: 'missing_link',
      binding_mode: 'inherit',
      guidance:
        'Grupo operacional do serviço não encontrado. Cadastre o grupo ou vincule um perfil específico ao serviço.',
    };
  }

  const { link: groupLink } = await findActiveLink({
    clinicId: opts.clinicId,
    fiscalEmitterId: opts.fiscalEmitterId,
    hubServiceGroupId: String(group.id),
    asOf: opts.asOf,
  });
  if (!groupLink?.fiscal_tax_profile_id) {
    return {
      ...empty,
      outcome: 'missing_link',
      binding_mode: 'inherit',
      hub_service_group_id: String(group.id),
      guidance:
        'Não há perfil tributário padrão aprovado para este grupo e emitente. Configure o padrão do grupo ou um perfil específico do serviço.',
    };
  }

  return loadApprovedVersion({
    clinicId: opts.clinicId,
    profileId: groupLink.fiscal_tax_profile_id,
    fiscalEmitterId: opts.fiscalEmitterId,
    origin: 'service_group_default',
    hubServiceGroupId: String(group.id),
    bindingMode: 'inherit',
  });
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

/** Encerra vínculo vigente e cria o novo (idempotente se payload equivalente). */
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

  const closeAt = new Date();
  const closeIso = closeAt.toISOString();
  // 1 ms depois do fechamento evita falso positivo no EXCLUDE gist em alguns hosts.
  const openIso = new Date(closeAt.getTime() + 1).toISOString();
  let existingQ = supabaseAdmin
    .from('fiscal_catalog_links')
    .select('*')
    .eq('clinic_id', input.clinicId)
    .eq('fiscal_emitter_id', input.fiscalEmitterId)
    .is('effective_until', null)
    .limit(1);
  if (input.hubServiceTypeId) existingQ = existingQ.eq('hub_service_type_id', input.hubServiceTypeId);
  if (input.hubInventoryItemId) existingQ = existingQ.eq('hub_inventory_item_id', input.hubInventoryItemId);
  if (input.hubServiceGroupId) existingQ = existingQ.eq('hub_service_group_id', input.hubServiceGroupId);

  const { data: existing, error: exErr } = await existingQ.maybeSingle();
  if (exErr) throw new Error(exErr.message);

  if (
    existing &&
    String(existing.binding_mode) === input.bindingMode &&
    String(existing.fiscal_tax_profile_id ?? '') === String(input.fiscalTaxProfileId ?? '')
  ) {
    return existing as Record<string, unknown>;
  }

  if (existing?.id) {
    const { error: closeErr } = await supabaseAdmin
      .from('fiscal_catalog_links')
      .update({ effective_until: closeIso, updated_at: closeIso })
      .eq('clinic_id', input.clinicId)
      .eq('id', existing.id);
    if (closeErr) throw new Error(closeErr.message);
  }

  const { data, error } = await supabaseAdmin
    .from('fiscal_catalog_links')
    .insert({
      clinic_id: input.clinicId,
      fiscal_emitter_id: input.fiscalEmitterId,
      fiscal_tax_profile_id: input.fiscalTaxProfileId ?? null,
      binding_mode: input.bindingMode,
      hub_service_type_id: input.hubServiceTypeId ?? null,
      hub_inventory_item_id: input.hubInventoryItemId ?? null,
      hub_service_group_id: input.hubServiceGroupId ?? null,
      effective_from: openIso,
      created_by_user_id: input.createdByUserId ?? null,
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>;
}

export async function batchUpsertCatalogTaxLinks(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  fiscalTaxProfileId: string;
  hubServiceTypeIds?: string[];
  hubInventoryItemIds?: string[];
  createdByUserId?: string | null;
}): Promise<{ links: Record<string, unknown>[]; count: number }> {
  const serviceIds = opts.hubServiceTypeIds ?? [];
  const productIds = opts.hubInventoryItemIds ?? [];
  if (serviceIds.length + productIds.length === 0) {
    throw new Error('Informe ao menos um serviço ou produto para associação em lote.');
  }
  const links: Record<string, unknown>[] = [];
  for (const id of serviceIds) {
    links.push(
      await upsertCatalogTaxLink({
        clinicId: opts.clinicId,
        fiscalEmitterId: opts.fiscalEmitterId,
        fiscalTaxProfileId: opts.fiscalTaxProfileId,
        bindingMode: 'specific',
        hubServiceTypeId: id,
        createdByUserId: opts.createdByUserId,
      }),
    );
  }
  for (const id of productIds) {
    links.push(
      await upsertCatalogTaxLink({
        clinicId: opts.clinicId,
        fiscalEmitterId: opts.fiscalEmitterId,
        fiscalTaxProfileId: opts.fiscalTaxProfileId,
        bindingMode: 'specific',
        hubInventoryItemId: id,
        createdByUserId: opts.createdByUserId,
      }),
    );
  }
  return { links, count: links.length };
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

  const serviceStats = {
    total: (services ?? []).length,
    ready_specific: 0,
    ready_inherited: 0,
    deferred: 0,
    pending: 0,
    invalid: 0,
  };
  for (const s of services ?? []) {
    const r = await resolveCatalogTaxProfile({
      clinicId: opts.clinicId,
      fiscalEmitterId: opts.fiscalEmitterId,
      target: { kind: 'service', hubServiceTypeId: String(s.id) },
    });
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
    const r = await resolveCatalogTaxProfile({
      clinicId: opts.clinicId,
      fiscalEmitterId: opts.fiscalEmitterId,
      target: { kind: 'product', hubInventoryItemId: String(p.id) },
    });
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
    for (const s of services ?? []) {
      if (qNorm) {
        const hay = `${s.name ?? ''} ${s.code ?? ''} ${s.service_group ?? ''}`.toLowerCase();
        if (!hay.includes(qNorm)) continue;
      }
      const r = await resolveCatalogTaxProfile({
        clinicId: opts.clinicId,
        fiscalEmitterId: opts.fiscalEmitterId,
        target: { kind: 'service', hubServiceTypeId: String(s.id) },
      });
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
    for (const p of products ?? []) {
      if (qNorm) {
        const hay = `${p.name ?? ''} ${p.store_sku ?? ''}`.toLowerCase();
        if (!hay.includes(qNorm)) continue;
      }
      const r = await resolveCatalogTaxProfile({
        clinicId: opts.clinicId,
        fiscalEmitterId: opts.fiscalEmitterId,
        target: { kind: 'product', hubInventoryItemId: String(p.id) },
      });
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

  const out = [];
  for (const p of (profiles ?? []) as FiscalTaxProfileRow[]) {
    const { data: versions, error: vErr } = await supabaseAdmin
      .from('fiscal_tax_profile_versions')
      .select('*')
      .eq('clinic_id', opts.clinicId)
      .eq('fiscal_tax_profile_id', p.id)
      .order('version_no', { ascending: false })
      .limit(5);
    if (vErr) throw new Error(vErr.message);
    const approved =
      (versions ?? []).find((v) => String(v.approval_status) === 'approved') ?? null;
    const latest = (versions ?? [])[0] ?? null;
    out.push({
      ...p,
      current_version: (approved ?? latest) as Record<string, unknown> | null,
      has_approved_version: Boolean(approved),
    });
  }
  return out;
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

  const codes: FiscalTaxCodeFields = {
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
  };
  assertCodesReadyForApproval(String(profile.target_model), codes);

  const nowIso = new Date().toISOString();
  // Supersede outras aprovadas vigentes do mesmo perfil.
  // CHECK 196: has_valid_tax_codes=true só com approval_status=approved —
  // ao superseder, zera a flag (códigos permanecem no registro para auditoria).
  const { error: superErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .update({
      approval_status: 'superseded',
      effective_until: nowIso,
      has_valid_tax_codes: false,
    })
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_tax_profile_id', opts.profileId)
    .eq('approval_status', 'approved')
    .is('effective_until', null);
  if (superErr) throw new Error(superErr.message);

  const { data: approved, error: aErr } = await supabaseAdmin
    .from('fiscal_tax_profile_versions')
    .update({
      approval_status: 'approved',
      has_valid_tax_codes: true,
      approved_by_user_id: opts.approvedByUserId,
      accountant_reference:
        opts.accountantReference?.trim() ||
        (version.accountant_reference as string | null) ||
        null,
      effective_from: nowIso,
      effective_until: null,
      approved_at: nowIso,
    })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.versionId)
    .select('*')
    .single();
  if (aErr) throw new Error(aErr.message);

  await supabaseAdmin
    .from('fiscal_tax_profiles')
    .update({ updated_at: nowIso })
    .eq('clinic_id', opts.clinicId)
    .eq('id', opts.profileId);

  return approved as Record<string, unknown>;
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

export async function createHomologConfigVersion(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  nfseSerie?: string | null;
  nfseNextNumber?: number | null;
  versionNo?: number;
}): Promise<Record<string, unknown>> {
  const { data, error } = await supabaseAdmin
    .from('fiscal_emitter_config_versions')
    .insert({
      clinic_id: opts.clinicId,
      fiscal_emitter_id: opts.fiscalEmitterId,
      version_no: opts.versionNo ?? 1,
      environment: 'homologation',
      nfse_serie: opts.nfseSerie ?? '1',
      nfse_next_number: opts.nfseNextNumber ?? 1,
      effective_from: new Date().toISOString(),
      approval_status: 'draft',
    })
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data as Record<string, unknown>;
}

export async function listFiscalDocuments(clinicId: string, limit = 50) {
  const { data, error } = await supabaseAdmin
    .from('fiscal_documents')
    .select('*')
    .eq('clinic_id', clinicId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return data ?? [];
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

/** Timeline read-only derivada de documentos (event_status / transmission / legal). */
export async function listFiscalDocumentTimeline(clinicId: string, limit = 80) {
  const { data, error } = await supabaseAdmin
    .from('fiscal_documents')
    .select(
      'id, model, legal_status, transmission_status, event_status, access_key, serie, document_number, created_at, updated_at, supersedes_document_id',
    )
    .eq('clinic_id', clinicId)
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => {
    const r = row as Record<string, unknown>;
    const events: Array<{ code: string; label: string }> = [];
    const legal = String(r.legal_status ?? '');
    const transmission = String(r.transmission_status ?? '');
    const eventStatus = String(r.event_status ?? 'none');
    if (legal === 'authorized') events.push({ code: 'authorized', label: 'Autorizado' });
    if (legal === 'cancelled') events.push({ code: 'cancelled', label: 'Cancelado' });
    if (legal === 'superseded') events.push({ code: 'superseded', label: 'Substituído' });
    if (transmission === 'unknown_outcome') {
      events.push({ code: 'unknown_outcome', label: 'UNKNOWN (aguardando recover)' });
    }
    if (eventStatus && eventStatus !== 'none') {
      events.push({ code: eventStatus, label: eventStatus });
    }
    return {
      document_id: r.id,
      model: r.model,
      serie: r.serie,
      document_number: r.document_number,
      access_key: r.access_key,
      legal_status: legal,
      transmission_status: transmission,
      event_status: eventStatus,
      supersedes_document_id: r.supersedes_document_id ?? null,
      created_at: r.created_at,
      updated_at: r.updated_at,
      events,
    };
  });
}

/** Pendências operacionais de homologação (sem Fatia 5 / Caixa). */
export async function listHomologOperationalPendings(clinicId: string) {
  const { data, error } = await supabaseAdmin
    .from('fiscal_documents')
    .select('id, model, legal_status, transmission_status, event_status, access_key, updated_at')
    .eq('clinic_id', clinicId)
    .or(
      'transmission_status.eq.unknown_outcome,legal_status.eq.draft,event_status.eq.cancel_unknown,event_status.eq.substitute_unknown',
    )
    .order('updated_at', { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function listFailedOutboxJobs(clinicId: string, limit = 30) {
  const { data, error } = await supabaseAdmin
    .from('fiscal_outbox_jobs')
    .select('id, kind, status, document_id, last_error_sanitized, updated_at')
    .eq('clinic_id', clinicId)
    .in('status', ['failed_transient', 'failed_permanent', 'pending'])
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return data ?? [];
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
