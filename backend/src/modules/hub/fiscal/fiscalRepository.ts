/**
 * Persistência de cadastros fiscais (emitentes, vínculos, configs) — DEV-FISCAL-001.
 * Escopo sempre por clinic_id. Sem fallback silencioso para unidade principal / clinics.cnpj.
 */

import { supabaseAdmin } from '../../../config/supabase';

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

export async function updateEmitterOnboardingStatus(opts: {
  clinicId: string;
  emitterId: string;
  status: 'draft' | 'homologation_ready' | 'homologation_validated' | 'suspended';
}): Promise<FiscalEmitterRow> {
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
