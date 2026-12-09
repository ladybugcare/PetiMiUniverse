/**
 * Resolução em lote do perfil tributário de serviços e produtos (G-02).
 *
 * Hierarquia (inalterada): vínculo específico do item (sem herança se inválido) →
 * adiamento explícito bloqueia herança → padrão do grupo por emitente (só serviços).
 * A carga faz um número fixo de consultas, independente da quantidade de itens.
 */

import { supabaseAdmin } from '../../../config/supabase';
import { listTaxCodeProblems } from './fiscalTaxCodeValidation';

export type CatalogTaxResolveTarget =
  | { kind: 'service'; hubServiceTypeId: string }
  | { kind: 'product'; hubInventoryItemId: string };

export type TaxResolutionOrigin =
  | 'service_specific'
  | 'service_group_default'
  | 'inventory_item'
  | 'fee_kind'
  | 'manual_avulso';

export type CatalogTaxVersionSummary = {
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
  pis_cst: string | null;
  cofins_cst: string | null;
  iss_trib_issqn: number | null;
  iss_tp_ret_issqn: number | null;
  iss_p_aliq: number | string | null;
};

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
  version: CatalogTaxVersionSummary | null;
};

export type CatalogLinkRow = {
  id: string;
  fiscal_tax_profile_id: string | null;
  hub_service_type_id: string | null;
  hub_inventory_item_id: string | null;
  hub_service_group_id: string | null;
  binding_mode: string | null;
  fiscal_emitter_id: string;
  effective_from: string;
};

export type CatalogProfileRow = {
  id: string;
  code: string;
  name: string;
  profile_kind: string;
  target_model: string;
  fiscal_emitter_id: string;
};

export type CatalogVersionRow = CatalogTaxVersionSummary & { fiscal_tax_profile_id: string };

export type CatalogTaxData = {
  emitterId: string;
  links: CatalogLinkRow[];
  serviceGroupSlugById: Map<string, string | null>;
  groupIdBySlug: Map<string, string>;
  profiles: Map<string, CatalogProfileRow>;
  /** Versão aprovada e vigente de maior número, por perfil. */
  versions: Map<string, CatalogVersionRow>;
  tablesUnavailable?: boolean;
};

export function catalogTargetKey(t: CatalogTaxResolveTarget): string {
  return t.kind === 'service' ? `service:${t.hubServiceTypeId}` : `product:${t.hubInventoryItemId}`;
}

const TABLES_UNAVAILABLE_GUIDANCE =
  'Perfis tributários ainda não estão disponíveis neste ambiente. Configure-os após liberação contábil — sem códigos provisórios.';

function empty(): Omit<CatalogTaxResolveResult, 'outcome' | 'guidance'> {
  return {
    fatia_5_operational_integration: false,
    resolution_origin: null,
    hub_service_group_id: null,
    binding_mode: null,
    profile: null,
    version: null,
  };
}

function fromProfile(
  data: CatalogTaxData,
  profileId: string,
  origin: TaxResolutionOrigin,
  bindingMode: 'inherit' | 'specific',
  groupId: string | null,
): CatalogTaxResolveResult {
  const base = {
    ...empty(),
    resolution_origin: origin,
    hub_service_group_id: groupId,
    binding_mode: bindingMode,
  };
  const profile = data.profiles.get(profileId);
  if (!profile) {
    return {
      ...base,
      outcome: 'missing_profile',
      guidance: 'O vínculo aponta para um perfil fiscal inexistente. Revise em Configurações fiscais.',
      resolution_origin: null,
    };
  }
  if (profile.fiscal_emitter_id !== data.emitterId) {
    return {
      ...base,
      outcome: 'missing_profile',
      guidance:
        'O perfil tributário pertence a outro emitente. Selecione o emitente correto ou reassocie o perfil.',
      resolution_origin: null,
    };
  }
  const profileSummary = {
    id: profile.id,
    code: profile.code,
    name: profile.name,
    profile_kind: profile.profile_kind,
    target_model: profile.target_model,
  };
  const row = data.versions.get(profileId);
  if (!row) {
    return {
      ...base,
      outcome: 'unapproved',
      guidance:
        'Há perfil vinculado, mas nenhuma versão aprovada e vigente. Cadastre/aprove uma versão com códigos válidos.',
      profile: profileSummary,
      resolution_origin: null,
    };
  }
  const { fiscal_tax_profile_id: _p, ...version } = row;
  const problems = listTaxCodeProblems(profile.target_model, version);
  if (!version.has_valid_tax_codes || problems.length > 0) {
    return {
      ...base,
      outcome: 'invalid_codes',
      guidance:
        problems.length > 0
          ? `A versão aprovada tem códigos fora do formato oficial (${problems.join('; ')}). Crie e aprove nova versão.`
          : 'A versão aprovada do perfil não tem códigos tributários válidos. Complete o parecer contábil antes de emitir.',
      profile: profileSummary,
      version,
      resolution_origin: null,
    };
  }
  return {
    ...base,
    outcome: 'ready',
    guidance: 'Perfil tributário vigente e aprovado — códigos aplicados somente leitura na emissão.',
    profile: profileSummary,
    version,
  };
}

function latestLink(links: CatalogLinkRow[]): CatalogLinkRow | null {
  let best: CatalogLinkRow | null = null;
  for (const l of links) if (!best || l.effective_from > best.effective_from) best = l;
  return best;
}

/** Núcleo puro: aplica a hierarquia sobre dados já carregados. */
export function resolveCatalogTaxFromData(
  data: CatalogTaxData,
  target: CatalogTaxResolveTarget,
): CatalogTaxResolveResult {
  if (data.tablesUnavailable) {
    return { ...empty(), outcome: 'tables_unavailable', guidance: TABLES_UNAVAILABLE_GUIDANCE };
  }

  if (target.kind === 'product') {
    const link = latestLink(data.links.filter((l) => l.hub_inventory_item_id === target.hubInventoryItemId));
    if (!link) {
      return {
        ...empty(),
        outcome: 'missing_link',
        guidance:
          'Este produto não tem perfil tributário vinculado. Em Configurações fiscais, associe um perfil aprovado ao item do inventário.',
      };
    }
    if (link.binding_mode === 'defer' || !link.fiscal_tax_profile_id) {
      return {
        ...empty(),
        outcome: 'deferred',
        binding_mode: 'defer',
        guidance:
          'A tributação deste produto foi marcada para configurar depois. Associe um perfil aprovado antes de emitir.',
      };
    }
    return fromProfile(data, link.fiscal_tax_profile_id, 'inventory_item', 'specific', null);
  }

  const serviceLink = latestLink(data.links.filter((l) => l.hub_service_type_id === target.hubServiceTypeId));
  if (serviceLink) {
    if (serviceLink.binding_mode === 'defer' || !serviceLink.fiscal_tax_profile_id) {
      return {
        ...empty(),
        outcome: 'deferred',
        binding_mode: 'defer',
        guidance:
          'Este serviço está marcado para configurar tributação depois — a herança do grupo fica bloqueada de propósito. Associe um perfil aprovado ou remova o adiamento.',
      };
    }
    return fromProfile(data, serviceLink.fiscal_tax_profile_id, 'service_specific', 'specific', null);
  }

  const slug = data.serviceGroupSlugById.get(target.hubServiceTypeId)?.trim() || null;
  if (!slug) {
    return {
      ...empty(),
      outcome: 'missing_link',
      binding_mode: 'inherit',
      guidance:
        'Este serviço não tem grupo nem perfil tributário. Defina o grupo e um padrão aprovado por emitente, ou um perfil específico.',
    };
  }
  const groupId = data.groupIdBySlug.get(slug) ?? null;
  if (!groupId) {
    return {
      ...empty(),
      outcome: 'missing_link',
      binding_mode: 'inherit',
      guidance:
        'Grupo operacional do serviço não encontrado. Cadastre o grupo ou vincule um perfil específico ao serviço.',
    };
  }
  const groupLink = latestLink(data.links.filter((l) => l.hub_service_group_id === groupId));
  if (!groupLink?.fiscal_tax_profile_id) {
    return {
      ...empty(),
      outcome: 'missing_link',
      binding_mode: 'inherit',
      hub_service_group_id: groupId,
      guidance:
        'Não há perfil tributário padrão aprovado para este grupo e emitente. Configure o padrão do grupo ou um perfil específico do serviço.',
    };
  }
  return fromProfile(data, groupLink.fiscal_tax_profile_id, 'service_group_default', 'inherit', groupId);
}

const VERSION_COLUMNS =
  'id, fiscal_tax_profile_id, version_no, approval_status, has_valid_tax_codes, c_trib_nac, c_trib_mun, nbs, ncm, cest, cfop, csosn, pis_cst, cofins_cst, iss_trib_issqn, iss_tp_ret_issqn, iss_p_aliq';

const IN_CHUNK = 200;

function chunks<T>(values: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += IN_CHUNK) out.push(values.slice(i, i + IN_CHUNK));
  return out;
}

function isMissingTable(message: string): boolean {
  return /does not exist|schema cache|could not find the table|could not find the ['"]?fiscal_catalog_links/i.test(
    message,
  );
}

/** Carrega vínculos, grupos, perfis e versões vigentes para os alvos informados. */
export async function loadCatalogTaxData(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  targets: CatalogTaxResolveTarget[];
  asOf?: Date;
}): Promise<CatalogTaxData> {
  const asOfIso = (opts.asOf ?? new Date()).toISOString();
  const data: CatalogTaxData = {
    emitterId: opts.fiscalEmitterId,
    links: [],
    serviceGroupSlugById: new Map(),
    groupIdBySlug: new Map(),
    profiles: new Map(),
    versions: new Map(),
  };

  const serviceIds = Array.from(
    new Set(opts.targets.flatMap((t) => (t.kind === 'service' ? [t.hubServiceTypeId] : []))),
  );
  const productIds = Array.from(
    new Set(opts.targets.flatMap((t) => (t.kind === 'product' ? [t.hubInventoryItemId] : []))),
  );

  // Vínculos vigentes do emitente (itens + grupos): uma consulta, filtrada em memória.
  const { data: links, error: lErr } = await supabaseAdmin
    .from('fiscal_catalog_links')
    .select(
      'id, fiscal_tax_profile_id, hub_service_type_id, hub_inventory_item_id, hub_service_group_id, binding_mode, fiscal_emitter_id, effective_from',
    )
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.fiscalEmitterId)
    .lte('effective_from', asOfIso)
    .or(`effective_until.is.null,effective_until.gt.${asOfIso}`);
  if (lErr) {
    if (isMissingTable(lErr.message)) return { ...data, tablesUnavailable: true };
    throw new Error(lErr.message);
  }
  const serviceSet = new Set(serviceIds);
  const productSet = new Set(productIds);
  data.links = ((links ?? []) as CatalogLinkRow[]).filter(
    (l) =>
      (l.hub_service_type_id && serviceSet.has(l.hub_service_type_id)) ||
      (l.hub_inventory_item_id && productSet.has(l.hub_inventory_item_id)) ||
      l.hub_service_group_id,
  );

  const withSpecific = new Set(data.links.map((l) => l.hub_service_type_id).filter(Boolean) as string[]);
  const needGroup = serviceIds.filter((id) => !withSpecific.has(id));
  for (const part of chunks(needGroup)) {
    const { data: st, error } = await supabaseAdmin
      .from('hub_service_types')
      .select('id, service_group')
      .eq('clinic_id', opts.clinicId)
      .in('id', part);
    if (error) throw new Error(error.message);
    for (const row of st ?? []) {
      data.serviceGroupSlugById.set(String(row.id), (row.service_group as string | null) ?? null);
    }
  }
  const slugs = Array.from(
    new Set(Array.from(data.serviceGroupSlugById.values()).map((s) => s?.trim()).filter(Boolean) as string[]),
  );
  for (const part of chunks(slugs)) {
    const { data: groups, error } = await supabaseAdmin
      .from('hub_service_groups')
      .select('id, slug')
      .eq('clinic_id', opts.clinicId)
      .in('slug', part);
    if (error) throw new Error(error.message);
    for (const g of groups ?? []) data.groupIdBySlug.set(String(g.slug), String(g.id));
  }

  const profileIds = Array.from(
    new Set(data.links.map((l) => l.fiscal_tax_profile_id).filter(Boolean) as string[]),
  );
  for (const part of chunks(profileIds)) {
    const [{ data: profiles, error: pErr }, { data: versions, error: vErr }] = await Promise.all([
      supabaseAdmin
        .from('fiscal_tax_profiles')
        .select('id, code, name, profile_kind, target_model, fiscal_emitter_id')
        .eq('clinic_id', opts.clinicId)
        .in('id', part),
      supabaseAdmin
        .from('fiscal_tax_profile_versions')
        .select(VERSION_COLUMNS)
        .eq('clinic_id', opts.clinicId)
        .in('fiscal_tax_profile_id', part)
        .eq('approval_status', 'approved')
        .lte('effective_from', asOfIso)
        .or(`effective_until.is.null,effective_until.gt.${asOfIso}`),
    ]);
    if (pErr) throw new Error(pErr.message);
    if (vErr) throw new Error(vErr.message);
    for (const p of (profiles ?? []) as CatalogProfileRow[]) data.profiles.set(String(p.id), p);
    for (const v of (versions ?? []) as CatalogVersionRow[]) {
      const prev = data.versions.get(v.fiscal_tax_profile_id);
      if (!prev || Number(v.version_no) > Number(prev.version_no)) {
        data.versions.set(v.fiscal_tax_profile_id, {
          ...v,
          version_no: Number(v.version_no),
          has_valid_tax_codes: Boolean(v.has_valid_tax_codes),
        });
      }
    }
  }
  return data;
}

export async function resolveCatalogTaxProfiles(opts: {
  clinicId: string;
  fiscalEmitterId: string;
  targets: CatalogTaxResolveTarget[];
  asOf?: Date;
}): Promise<Map<string, CatalogTaxResolveResult>> {
  const data = await loadCatalogTaxData(opts);
  const out = new Map<string, CatalogTaxResolveResult>();
  for (const t of opts.targets) out.set(catalogTargetKey(t), resolveCatalogTaxFromData(data, t));
  return out;
}
