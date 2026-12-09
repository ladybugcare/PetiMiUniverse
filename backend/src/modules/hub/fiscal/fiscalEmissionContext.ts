/**
 * Contexto de emissão sempre derivado do banco: unidade da clínica → vínculo
 * vigente → emitente → configuração aprovada de homologação. Nada vem do corpo
 * da requisição (CNPJ, município, regime, série).
 */

import { supabaseAdmin } from '../../../config/supabase';
import { FiscalBlockedError } from './fiscalBlock';
import type { NfseApprovedEmitterConfig } from './fiscalNfseTaxResolution';
import type { FiscalEmitterRow } from './fiscalRepository';

export type FiscalEmitterConfigRow = NfseApprovedEmitterConfig & {
  fiscal_emitter_id: string;
  version_no: number;
  nfse_next_number: number | null;
  nfce_serie: string | null;
  nfce_next_number: number | null;
};

export type FiscalEmissionContext = {
  clinicId: string;
  unitId: string;
  emitter: FiscalEmitterRow & { crt?: number | null };
  config: FiscalEmitterConfigRow | null;
};

export async function loadApprovedEmitterConfig(
  clinicId: string,
  emitterId: string,
  asOf: Date = new Date(),
): Promise<FiscalEmitterConfigRow | null> {
  const iso = asOf.toISOString();
  const { data, error } = await supabaseAdmin
    .from('fiscal_emitter_config_versions')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('fiscal_emitter_id', emitterId)
    .eq('environment', 'homologation')
    .eq('approval_status', 'approved')
    .lte('effective_from', iso)
    .or(`effective_until.is.null,effective_until.gt.${iso}`)
    .order('version_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as FiscalEmitterConfigRow | null) ?? null;
}

export async function loadUnitEmissionContext(
  clinicId: string,
  unitId: string,
  asOf: Date = new Date(),
): Promise<FiscalEmissionContext> {
  const iso = asOf.toISOString();
  const { data: unit, error: uErr } = await supabaseAdmin
    .from('units')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('id', unitId)
    .maybeSingle();
  if (uErr) throw new Error(uErr.message);
  if (!unit) {
    throw new FiscalBlockedError(
      'FISCAL_UNIT_NOT_IN_CLINIC',
      'Unidade não pertence a esta clínica.',
      ['Selecione uma unidade da clínica.'],
      404,
    );
  }

  const { data: link, error: lErr } = await supabaseAdmin
    .from('fiscal_unit_emitters')
    .select('fiscal_emitter_id')
    .eq('clinic_id', clinicId)
    .eq('unit_id', unitId)
    .lte('effective_from', iso)
    .or(`effective_until.is.null,effective_until.gt.${iso}`)
    .maybeSingle();
  if (lErr) throw new Error(lErr.message);
  if (!link) {
    throw new FiscalBlockedError(
      'FISCAL_UNIT_WITHOUT_EMITTER',
      'A unidade não tem emitente fiscal vinculado.',
      ['Em Configurações fiscais, vincule um emitente a esta unidade.'],
    );
  }

  const { data: emitter, error: eErr } = await supabaseAdmin
    .from('fiscal_emitters')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('id', link.fiscal_emitter_id)
    .maybeSingle();
  if (eErr) throw new Error(eErr.message);
  if (!emitter) {
    throw new FiscalBlockedError('FISCAL_EMITTER_NOT_FOUND', 'Emitente vinculado não encontrado.', [
      'Revise o vínculo da unidade em Configurações fiscais.',
    ]);
  }

  const config = await loadApprovedEmitterConfig(clinicId, String(emitter.id), asOf);
  return { clinicId, unitId, emitter: emitter as FiscalEmissionContext['emitter'], config };
}

/**
 * Próximo número da série sem consumir a sequência (prévia de simulação).
 * A numeração real só é reservada por hub_fiscal_prepare_issue_request.
 */
export async function peekNextDocumentNumber(opts: {
  clinicId: string;
  emitterId: string;
  model: 'nfse' | 'nfce';
  serie: string;
  configNext: number | null;
}): Promise<number> {
  const { data: seq, error: sErr } = await supabaseAdmin
    .from('fiscal_numbering_sequences')
    .select('next_number')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.emitterId)
    .eq('environment', 'homologation')
    .eq('model', opts.model)
    .eq('serie', opts.serie)
    .maybeSingle();
  if (sErr) throw new Error(sErr.message);
  if (seq?.next_number) return Number(seq.next_number);

  const { data: docs, error: dErr } = await supabaseAdmin
    .from('fiscal_documents')
    .select('document_number')
    .eq('clinic_id', opts.clinicId)
    .eq('fiscal_emitter_id', opts.emitterId)
    .eq('environment', 'homologation')
    .eq('model', opts.model)
    .eq('serie', opts.serie);
  if (dErr) throw new Error(dErr.message);
  let max = 0;
  for (const d of docs ?? []) {
    const n = /^\d{1,15}$/.test(String(d.document_number ?? '')) ? Number(d.document_number) : 0;
    if (n > max) max = n;
  }
  return Math.max(max + 1, Number(opts.configNext ?? 1));
}
