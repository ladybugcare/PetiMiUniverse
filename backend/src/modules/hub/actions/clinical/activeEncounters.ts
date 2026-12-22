import { supabaseAdmin } from '../../../../config/supabase';
import type { ActionContext, ActionResult } from '../types';

export type ActiveEncounterStatus = 'waiting' | 'in_progress';

const STATUS_LABEL: Record<ActiveEncounterStatus, string> = {
  waiting: 'Aguardando',
  in_progress: 'Em atendimento',
};

const LIST_LIMIT = 50;

type EncounterRow = {
  pet_id: string | null;
  clinic_id: string;
  unit_id: string | null;
  guardian_id: string | null;
  hub_staff_member_id: string | null;
  status: string;
  started_at: string | null;
  created_at: string | null;
  deleted_at: string | null;
};

export type ActiveEncounterItem = {
  pet_name: string;
  guardian_name: string | null;
  started_at: string | null;
  started_label: string | null;
  started_from_creation: boolean;
  veterinarian_name: string | null;
  status: ActiveEncounterStatus;
  status_label: string;
};

export function formatEncounterStart(value?: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function normalizeStatusFilter(value?: string | null): ActiveEncounterStatus | 'all' | null {
  if (!value?.trim()) return 'all';
  const key = value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, '_');
  if (['all', 'todos', 'abertos', 'aberto'].includes(key)) return 'all';
  if (['waiting', 'aguardando'].includes(key)) return 'waiting';
  if (['in_progress', 'em_andamento', 'em_atendimento'].includes(key)) return 'in_progress';
  return null;
}

function joinNames(names: string[]): string {
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]} e ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
}

function itemLine(item: ActiveEncounterItem): string {
  const bits = [
    item.pet_name,
    item.guardian_name ? `tutor ${item.guardian_name}` : 'Sem tutor informado',
    item.status_label,
  ];
  if (item.started_label) {
    bits.push(item.started_from_creation ? `registrado em ${item.started_label}` : `desde ${item.started_label}`);
  }
  bits.push(item.veterinarian_name || 'Sem veterinário responsável');
  return bits.join(' · ');
}

async function namesById(
  table: 'hub_pets' | 'hub_guardians' | 'hub_staff_members',
  ids: string[],
  clinicId: string,
) {
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const column = table === 'hub_pets' ? 'name' : 'full_name';
  const result =
    table === 'hub_pets'
      ? await supabaseAdmin.from('hub_pets').select('id, name').in('id', ids).eq('clinic_id', clinicId)
      : table === 'hub_guardians'
        ? await supabaseAdmin.from('hub_guardians').select('id, full_name').in('id', ids).eq('clinic_id', clinicId)
        : await supabaseAdmin
            .from('hub_staff_members')
            .select('id, full_name')
            .in('id', ids)
            .eq('clinic_id', clinicId);
  if (result.error) throw new Error(result.error.message);
  for (const row of (result.data ?? []) as unknown as Array<Record<string, unknown>>) {
    const name = String(row[column] ?? '').trim();
    if (name) map.set(String(row.id), name);
  }
  return map;
}

export async function listActiveClinicalEncounters(
  ctx: ActionContext,
  input: { status?: string } = {},
): Promise<ActionResult> {
  const statusFilter = normalizeStatusFilter(input.status);
  if (!statusFilter) {
    return {
      status: 'validation_error',
      message: 'Use o status waiting (Aguardando), in_progress (Em atendimento) ou all (todos os abertos).',
    };
  }
  const statuses: ActiveEncounterStatus[] = statusFilter === 'all' ? ['waiting', 'in_progress'] : [statusFilter];

  const { data, error } = await supabaseAdmin
    .from('hub_encounters')
    .select(
      'pet_id, clinic_id, unit_id, guardian_id, hub_staff_member_id, status, started_at, created_at, deleted_at',
    )
    .eq('clinic_id', ctx.clinicId)
    .eq('unit_id', ctx.unitId)
    .in('status', statuses)
    .is('deleted_at', null)
    .order('started_at', { ascending: true, nullsFirst: false })
    .limit(LIST_LIMIT + 1);
  if (error) {
    return { status: 'temporarily_unavailable', message: 'Não consegui listar os atendimentos abertos agora.' };
  }

  const rows = ((data ?? []) as EncounterRow[]).filter(
    (row) =>
      row.clinic_id === ctx.clinicId &&
      row.unit_id === ctx.unitId &&
      !row.deleted_at &&
      statuses.includes(row.status as ActiveEncounterStatus) &&
      Boolean(row.pet_id),
  );
  const truncated = rows.length > LIST_LIMIT;
  const visible = rows.slice(0, LIST_LIMIT);

  try {
    const petIds = [...new Set(visible.map((row) => String(row.pet_id)))];
    const guardianIds = [...new Set(visible.map((row) => row.guardian_id).filter((id): id is string => Boolean(id)))];
    const staffIds = [
      ...new Set(visible.map((row) => row.hub_staff_member_id).filter((id): id is string => Boolean(id))),
    ];

    const petsWithoutGuardian = [
      ...new Set(visible.filter((row) => !row.guardian_id).map((row) => String(row.pet_id))),
    ];
    const fallbackGuardian = new Map<string, string>();
    if (petsWithoutGuardian.length) {
      const { data: links, error: linkError } = await supabaseAdmin
        .from('hub_pet_guardians')
        .select('pet_id, guardian_id, role')
        .in('pet_id', petsWithoutGuardian)
        .order('role', { ascending: true });
      if (linkError) throw new Error(linkError.message);
      for (const link of (links ?? []) as Array<{ pet_id: string; guardian_id: string }>) {
        if (!fallbackGuardian.has(link.pet_id)) fallbackGuardian.set(link.pet_id, link.guardian_id);
      }
    }
    const allGuardianIds = [...new Set([...guardianIds, ...fallbackGuardian.values()])];

    const [petNames, guardianNames, staffNames] = await Promise.all([
      namesById('hub_pets', petIds, ctx.clinicId),
      namesById('hub_guardians', allGuardianIds, ctx.clinicId),
      namesById('hub_staff_members', staffIds, ctx.clinicId),
    ]);

    const items: ActiveEncounterItem[] = visible.map((row) => {
      const petId = String(row.pet_id);
      const guardianId = row.guardian_id || fallbackGuardian.get(petId) || null;
      const start = row.started_at || row.created_at;
      const status = row.status as ActiveEncounterStatus;
      return {
        pet_name: petNames.get(petId) || 'Pet',
        guardian_name: guardianId ? guardianNames.get(guardianId) ?? null : null,
        started_at: start ?? null,
        started_label: formatEncounterStart(start),
        started_from_creation: !row.started_at && Boolean(row.created_at),
        veterinarian_name: row.hub_staff_member_id ? staffNames.get(row.hub_staff_member_id) ?? null : null,
        status,
        status_label: STATUS_LABEL[status],
      };
    });

    if (!items.length) {
      const empty =
        statusFilter === 'in_progress'
          ? 'Nenhum pet em atendimento nesta unidade.'
          : statusFilter === 'waiting'
            ? 'Nenhum pet aguardando atendimento nesta unidade.'
            : 'Nenhum atendimento clínico aberto nesta unidade.';
      return { status: 'executed', message: empty, data: { encounters: [], total: 0, truncated: false } };
    }

    const names = joinNames(items.map((item) => item.pet_name));
    const head =
      items.length === 1
        ? `1 atendimento aberto nesta unidade: ${names}.`
        : `${items.length} atendimentos abertos nesta unidade: ${names}.`;
    const more = truncated ? ` A lista mostra os ${LIST_LIMIT} mais antigos.` : '';
    return {
      status: 'executed',
      message: `${head} ${items.map(itemLine).join('; ')}.${more}`,
      data: {
        encounters: items,
        total: items.length,
        truncated,
      },
    };
  } catch {
    return { status: 'temporarily_unavailable', message: 'Não consegui listar os atendimentos abertos agora.' };
  }
}
