import { supabaseAdmin } from '../../../../config/supabase';
import { normalizePetName } from '../../voice/normalizePetName';
import type { ActionContext, ActionResult } from '../types';

export type HospitalizationCensusItem = {
  hospitalization_id: string;
  pet_id: string;
  pet_name: string;
  guardian_name: string | null;
  bed: string | null;
  without_bed: boolean;
  reason: string | null;
  admitted_at: string | null;
  admitted_label: string | null;
};

type HospitalizationRow = {
  id: string;
  pet_id: string;
  unit_id?: string | null;
  status?: string | null;
  admitted_at?: string | null;
  reason?: string | null;
  hub_hospital_bed_id?: string | null;
  hub_pets?: { name?: string | null } | Array<{ name?: string | null }> | null;
  hub_hospital_beds?:
    | { code?: string | null; label?: string | null }
    | Array<{ code?: string | null; label?: string | null }>
    | null;
  hub_guardians?: { full_name?: string | null } | Array<{ full_name?: string | null }> | null;
};

function firstRel<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

export function formatHospitalizationAdmittedAt(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

export function mapHospitalizationCensusItem(row: HospitalizationRow): HospitalizationCensusItem {
  const pet = firstRel(row.hub_pets);
  const bed = firstRel(row.hub_hospital_beds);
  const guardian = firstRel(row.hub_guardians);
  const bedLabel = bed?.label?.trim() || bed?.code?.trim() || null;
  return {
    hospitalization_id: row.id,
    pet_id: row.pet_id,
    pet_name: pet?.name?.trim() || 'Pet',
    guardian_name: guardian?.full_name?.trim() || null,
    bed: bedLabel,
    without_bed: !bedLabel && !row.hub_hospital_bed_id,
    reason: row.reason?.trim() || null,
    admitted_at: row.admitted_at ?? null,
    admitted_label: formatHospitalizationAdmittedAt(row.admitted_at),
  };
}

function joinNames(names: string[]): string {
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} e ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
}

function censusLine(item: HospitalizationCensusItem): string {
  const bits = [item.pet_name, item.without_bed ? 'Sem leito' : `Leito ${item.bed}`];
  if (item.reason) bits.push(item.reason);
  if (item.admitted_label) bits.push(`desde ${item.admitted_label}`);
  return bits.join(' · ');
}

function censusMessage(items: HospitalizationCensusItem[]): string {
  if (items.length === 0) return 'Nenhum pet internado nesta unidade.';
  const names = items.map((item) => item.pet_name);
  const head =
    items.length === 1 ? `1 internado: ${names[0]}.` : `${items.length} internados: ${joinNames(names)}.`;
  return `${head} ${items.map(censusLine).join('; ')}`;
}

export async function listActiveHospitalizationCensus(
  ctx: ActionContext,
  petName?: string | null,
): Promise<ActionResult> {
  const { data, error } = await supabaseAdmin
    .from('hub_hospitalizations')
    .select(
      'id, pet_id, unit_id, status, admitted_at, reason, hub_hospital_bed_id, hub_hospital_beds(code, label), hub_pets(name), hub_guardians(full_name)',
    )
    .eq('clinic_id', ctx.clinicId)
    .eq('status', 'active')
    .eq('unit_id', ctx.unitId)
    .is('deleted_at', null)
    .order('admitted_at', { ascending: true });
  if (error) {
    return { status: 'temporarily_unavailable', message: 'Não consegui listar os internados agora.' };
  }

  const items = ((data ?? []) as HospitalizationRow[])
    .filter((row) => row.unit_id === ctx.unitId && row.status === 'active')
    .map(mapHospitalizationCensusItem);

  const query = petName?.trim() || '';
  if (!query) {
    return {
      status: 'executed',
      message: censusMessage(items),
      data: { pets: items },
    };
  }

  const normalized = normalizePetName(query);
  const matches = items.filter((item) => normalizePetName(item.pet_name) === normalized);
  const petIds = [...new Set(matches.map((item) => item.pet_id))];
  if (matches.length === 0) {
    return {
      status: 'not_found',
      message: `Não encontrei ${query} internado nesta unidade.`,
      petName: query,
      data: { pets: [] },
    };
  }
  if (petIds.length > 1) {
    return {
      status: 'needs_disambiguation',
      message: `Há mais de um pet internado chamado ${query}. Esclareça qual, pelo tutor ou pelo leito.`,
      petName: query,
      data: {
        candidates: matches.map((item) => ({
          hospitalization_id: item.hospitalization_id,
          pet_id: item.pet_id,
          pet_name: item.pet_name,
          guardian_name: item.guardian_name,
          bed: item.bed,
        })),
      },
    };
  }

  return {
    status: 'executed',
    message: censusMessage(matches),
    petName: matches[0]?.pet_name,
    data: { pets: matches },
  };
}
