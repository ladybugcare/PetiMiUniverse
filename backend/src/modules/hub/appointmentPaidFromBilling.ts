import { supabaseAdmin } from '../../config/supabase';

/**
 * Espelha quitação financeira na agenda: `appointment.status = paid` só após o recebível
 * ficar pago — não no encerramento operacional (grooming closed, encounter completed, checkout hotel).
 *
 * Estorno / recálculo: se não houver recebível `paid` vinculado, volta `paid` → `done`.
 *
 * Origens resolvíveis → `hub_appointments`:
 * - `appointment` (direto)
 * - `grooming_session` / `encounter` / `boarding_reservation` via `hub_appointment_id`
 * - comanda com esses `origin_type` (recebível `manual` do checkout)
 */
async function resolveAppointmentIdFromOrigin(
  clinicId: string,
  originType: string,
  originId: string,
): Promise<string | null> {
  if (originType === 'appointment') return originId;

  if (originType === 'grooming_session') {
    const { data: session } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('hub_appointment_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    return (session?.hub_appointment_id as string | null) ?? null;
  }

  if (originType === 'encounter') {
    const { data: enc } = await supabaseAdmin
      .from('hub_encounters')
      .select('hub_appointment_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    return (enc?.hub_appointment_id as string | null) ?? null;
  }

  if (originType === 'boarding_reservation') {
    const { data: reservation } = await supabaseAdmin
      .from('hub_boarding_reservations')
      .select('hub_appointment_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    return (reservation?.hub_appointment_id as string | null) ?? null;
  }

  return null;
}

async function resolveAppointmentIdFromReceivable(
  clinicId: string,
  receivableId: string,
): Promise<string | null> {
  const { data: rec, error } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, clinic_id, source_type, source_id, comanda_id, parent_receivable_id')
    .eq('id', receivableId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (error || !rec) return null;

  let appointmentId: string | null = null;
  const sourceType = String(rec.source_type ?? '');
  const sourceId = (rec.source_id as string | null) ?? null;

  if (sourceId) {
    appointmentId = await resolveAppointmentIdFromOrigin(clinicId, sourceType, sourceId);
  }

  if (!appointmentId && rec.comanda_id) {
    const { data: comanda } = await supabaseAdmin
      .from('hub_comandas')
      .select('origin_type, origin_id')
      .eq('id', rec.comanda_id as string)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    const originType = String(comanda?.origin_type ?? '');
    const originId = (comanda?.origin_id as string | null) ?? null;
    if (originId) {
      appointmentId = await resolveAppointmentIdFromOrigin(clinicId, originType, originId);
    }
  }

  if (!appointmentId && rec.parent_receivable_id && String(rec.parent_receivable_id) !== receivableId) {
    appointmentId = await resolveAppointmentIdFromReceivable(
      clinicId,
      String(rec.parent_receivable_id),
    );
  }

  return appointmentId;
}

async function listOriginKeysForAppointment(
  clinicId: string,
  appointmentId: string,
): Promise<Array<{ origin_type: string; origin_id: string }>> {
  const keys: Array<{ origin_type: string; origin_id: string }> = [
    { origin_type: 'appointment', origin_id: appointmentId },
  ];

  const [groomRes, encRes, boardRes] = await Promise.all([
    supabaseAdmin
      .from('hub_grooming_sessions')
      .select('id')
      .eq('clinic_id', clinicId)
      .eq('hub_appointment_id', appointmentId),
    supabaseAdmin
      .from('hub_encounters')
      .select('id')
      .eq('clinic_id', clinicId)
      .eq('hub_appointment_id', appointmentId)
      .is('deleted_at', null),
    supabaseAdmin
      .from('hub_boarding_reservations')
      .select('id')
      .eq('clinic_id', clinicId)
      .eq('hub_appointment_id', appointmentId),
  ]);

  for (const row of groomRes.data ?? []) {
    keys.push({ origin_type: 'grooming_session', origin_id: row.id as string });
  }
  for (const row of encRes.data ?? []) {
    keys.push({ origin_type: 'encounter', origin_id: row.id as string });
  }
  for (const row of boardRes.data ?? []) {
    keys.push({ origin_type: 'boarding_reservation', origin_id: row.id as string });
  }
  return keys;
}

async function appointmentHasPaidReceivable(clinicId: string, appointmentId: string): Promise<boolean> {
  const origins = await listOriginKeysForAppointment(clinicId, appointmentId);

  let hasPaid = false;
  let hasOpenReceivable = false;
  let hasUnbilledComandaItems = false;
  const knownReceivableIds = new Set<string>();

  const inspectReceivables = (
    rows: Array<{ id?: string | null; status?: string | null }> | null | undefined,
  ) => {
    for (const r of rows ?? []) {
      if (r.id) knownReceivableIds.add(String(r.id));
      const st = String(r.status ?? '');
      if (st === 'paid') hasPaid = true;
      else if (st === 'pending' || st === 'partially_paid') hasOpenReceivable = true;
    }
  };

  for (const o of origins) {
    const { data } = await supabaseAdmin
      .from('hub_receivables')
      .select('id, status')
      .eq('clinic_id', clinicId)
      .eq('source_type', o.origin_type)
      .eq('source_id', o.origin_id)
      .in('status', ['paid', 'pending', 'partially_paid'])
      .is('deleted_at', null);
    inspectReceivables(data as Array<{ id?: string | null; status?: string | null }> | null);
    if (hasOpenReceivable) return false;
  }

  for (const o of origins) {
    const { data: comandas } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, status')
      .eq('clinic_id', clinicId)
      .eq('origin_type', o.origin_type)
      .eq('origin_id', o.origin_id)
      .is('deleted_at', null);
    for (const c of comandas ?? []) {
      const comandaId = c.id as string;
      const { data: recs } = await supabaseAdmin
        .from('hub_receivables')
        .select('id, status, returned_amount, cancel_rebill')
        .eq('clinic_id', clinicId)
        .eq('comanda_id', comandaId)
        .is('deleted_at', null);
      inspectReceivables(recs as Array<{ id?: string | null; status?: string | null }> | null);
      if (hasOpenReceivable) return false;

      // Itens ainda não faturados em comanda aberta (ex.: adicional ou vacina pós-fechamento)
      // impedem considerar o agendamento financeiramente quitado (conclusão operacional ≠ quitação financeira).
      if (String(c.status ?? '') === 'aberta') {
        const { data: items } = await supabaseAdmin
          .from('hub_comanda_items')
          .select('id, line_total')
          .eq('comanda_id', comandaId)
          .eq('clinic_id', clinicId);
        const chargeableItems = (items ?? []).filter((it) => Number(it.line_total ?? 0) > 0.009);
        if (chargeableItems.length > 0) {
          const itemIds = chargeableItems.map((it) => String(it.id));
          const { data: lines } = await supabaseAdmin
            .from('hub_receivable_lines')
            .select('comanda_item_id, receivable_id, covers_comanda_item')
            .in('comanda_item_id', itemIds);
          const recStatusById = new Map(
            (recs ?? []).map((r) => [String(r.id), r as Record<string, unknown>]),
          );
          const billedIds = new Set<string>();
          for (const l of lines ?? []) {
            if (l.covers_comanda_item === false) continue;
            const recRow = recStatusById.get(String(l.receivable_id));
            if (
              recRow &&
              String(recRow.status) === 'cancelled' &&
              Number(recRow.returned_amount ?? 0) <= 0.009 &&
              recRow.cancel_rebill !== false
            ) {
              continue;
            }
            if (l.comanda_item_id) billedIds.add(String(l.comanda_item_id));
          }
          if (itemIds.some((id) => !billedIds.has(id))) {
            hasUnbilledComandaItems = true;
            return false;
          }
        }
      }
    }
  }

  // Recebíveis complementares (filhos via parent_receivable_id) ainda em aberto
  if (knownReceivableIds.size > 0) {
    const { data: children } = await supabaseAdmin
      .from('hub_receivables')
      .select('id, status')
      .eq('clinic_id', clinicId)
      .in('parent_receivable_id', [...knownReceivableIds])
      .in('status', ['pending', 'partially_paid'])
      .is('deleted_at', null);
    if ((children ?? []).length > 0) {
      hasOpenReceivable = true;
      return false;
    }
  }

  return hasPaid && !hasOpenReceivable && !hasUnbilledComandaItems;
}

async function resolveAppointmentIdFromComanda(
  clinicId: string,
  comandaId: string,
): Promise<string | null> {
  const { data: comanda } = await supabaseAdmin
    .from('hub_comandas')
    .select('origin_type, origin_id')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  const originType = String(comanda?.origin_type ?? '');
  const originId = (comanda?.origin_id as string | null) ?? null;
  if (!originId) return null;
  return resolveAppointmentIdFromOrigin(clinicId, originType, originId);
}

/**
 * Sincroniza `hub_appointments.status` a partir de uma comanda (ex.: reaberta por adicional
 * ou vacina/vermífugo pós-fechamento, onde conclusão operacional ≠ quitação financeira).
 */
export async function syncHubAppointmentPaidFromComanda(opts: {
  clinicId: string;
  comandaId: string;
}): Promise<void> {
  const appointmentId = await resolveAppointmentIdFromComanda(opts.clinicId, opts.comandaId);
  if (!appointmentId) return;
  const fullyPaid = await appointmentHasPaidReceivable(opts.clinicId, appointmentId);
  if (fullyPaid) {
    await supabaseAdmin
      .from('hub_appointments')
      .update({ status: 'paid' })
      .eq('id', appointmentId)
      .eq('clinic_id', opts.clinicId)
      .neq('status', 'cancelled')
      .neq('status', 'paid');
    return;
  }
  await supabaseAdmin
    .from('hub_appointments')
    .update({ status: 'done' })
    .eq('id', appointmentId)
    .eq('clinic_id', opts.clinicId)
    .eq('status', 'paid');
}

/**
 * Mantém `hub_appointments.status` alinhado ao financeiro:
 * - há recebível pago vinculado → `paid`
 * - não há → se estava `paid`, volta para `done`
 */
export async function syncHubAppointmentPaidFromReceivable(opts: {
  clinicId: string;
  receivableId: string;
}): Promise<void> {
  const { clinicId, receivableId } = opts;
  const appointmentId = await resolveAppointmentIdFromReceivable(clinicId, receivableId);
  if (!appointmentId) return;

  const hasPaid = await appointmentHasPaidReceivable(clinicId, appointmentId);
  if (hasPaid) {
    await supabaseAdmin
      .from('hub_appointments')
      .update({ status: 'paid' })
      .eq('id', appointmentId)
      .eq('clinic_id', clinicId)
      .neq('status', 'cancelled')
      .neq('status', 'paid');
    return;
  }

  await supabaseAdmin
    .from('hub_appointments')
    .update({ status: 'done' })
    .eq('id', appointmentId)
    .eq('clinic_id', clinicId)
    .eq('status', 'paid');
}

/** @deprecated Preferir `syncHubAppointmentPaidFromReceivable` (também trata estorno). */
export async function markHubAppointmentPaidFromReceivable(opts: {
  clinicId: string;
  receivableId: string;
}): Promise<void> {
  await syncHubAppointmentPaidFromReceivable(opts);
}
