import { supabaseAdmin } from '../../config/supabase';
import { CHARGEABLE_RECEIVABLE_STATUSES } from './hubReceivableCancelCoverage';
import { expandAppointmentAliasKeys } from './hubOriginAliasKeys';

function originIdsFromKeys(keys: Set<string>): string[] {
  const ids = new Set<string>();
  for (const key of keys) {
    const idx = key.indexOf(':');
    if (idx <= 0) continue;
    const id = key.slice(idx + 1);
    if (id) ids.add(id);
  }
  return [...ids];
}

/** Origem pedida + aliases de hotel/banho ligados ao mesmo agendamento. */
export async function originKeysForOpenGuard(
  clinicId: string,
  originType: string,
  originId: string,
): Promise<Set<string>> {
  return expandAppointmentAliasKeys(clinicId, new Set([`${originType}:${originId}`]));
}

/**
 * Mesma regra de `Já existe cobrança para esta origem`, sem varrer
 * recebíveis/comandas da clínica inteira.
 */
export async function originAlreadyHasCharge(
  clinicId: string,
  originType: string,
  originId: string,
): Promise<boolean> {
  const keys = await originKeysForOpenGuard(clinicId, originType, originId);
  const originIds = originIdsFromKeys(keys);
  if (!originIds.length) return false;

  const [{ data: recs, error: recErr }, { data: comandas, error: cErr }] = await Promise.all([
    supabaseAdmin
      .from('hub_receivables')
      .select('source_type, source_id')
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .in('status', [...CHARGEABLE_RECEIVABLE_STATUSES])
      .in('source_id', originIds),
    supabaseAdmin
      .from('hub_comandas')
      .select('id, origin_type, origin_id, status')
      .eq('clinic_id', clinicId)
      .neq('status', 'cancelada')
      .is('deleted_at', null)
      .in('origin_id', originIds),
  ]);
  if (recErr) throw new Error(recErr.message);
  if (cErr) throw new Error(cErr.message);
  for (const row of recs ?? []) {
    if (keys.has(`${row.source_type as string}:${row.source_id as string}`)) return true;
  }

  const relevant = (comandas ?? []).filter((c) =>
    keys.has(`${c.origin_type as string}:${c.origin_id as string}`),
  );
  if (relevant.some((c) => String(c.status) === 'fechada')) return true;

  const comandaIds = relevant.map((c) => c.id as string).filter(Boolean);
  if (!comandaIds.length) return false;

  const { data: billed, error: bErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('comanda_id')
    .eq('clinic_id', clinicId)
    .in('comanda_id', comandaIds)
    .is('deleted_at', null)
    .in('status', [...CHARGEABLE_RECEIVABLE_STATUSES]);
  if (bErr) throw new Error(bErr.message);
  return (billed ?? []).some((r) => Boolean(r.comanda_id));
}

/** Comanda aberta da origem ou de um alias (banho/hotel ↔ agenda). */
export async function findOpenComandaIdForOriginAliases(
  clinicId: string,
  originType: string,
  originId: string,
): Promise<string | null> {
  const keys = await originKeysForOpenGuard(clinicId, originType, originId);
  const originIds = originIdsFromKeys(keys);
  if (!originIds.length) return null;

  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, origin_type, origin_id')
    .eq('clinic_id', clinicId)
    .eq('status', 'aberta')
    .is('deleted_at', null)
    .in('origin_id', originIds);
  if (error) throw new Error(error.message);

  const exactKey = `${originType}:${originId}`;
  let aliasId: string | null = null;
  for (const row of data ?? []) {
    const key = `${row.origin_type as string}:${row.origin_id as string}`;
    if (!keys.has(key)) continue;
    if (key === exactKey) return row.id as string;
    if (!aliasId) aliasId = row.id as string;
  }
  return aliasId;
}
