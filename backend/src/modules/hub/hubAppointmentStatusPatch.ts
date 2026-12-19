/**
 * PATCH só de status da agenda: caminho curto (check-in, concluir, cancelar).
 * Evita enrich completo, saldos de pacote da clínica e resolução de local/horário.
 */
import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import { canTransitionToNoShow } from './hubNoShowUtils';
import { manualAppointmentStatusError } from './hubAppointmentManualStatus';
import { cascadeAfterAppointmentTerminalStatus } from './hubAppointmentOperationalCancel';
import { type ComandaOperationalCancelEffect } from './hubComandaOperationalCancel';
import { syncOpenComandasAfterAppointmentOperationalComplete } from './hubComandasController';
import { syncSurgeryForAppointmentSafe } from './hubSurgeryFromAppointment';

const uuidStr = z.string().uuid();

const STATUS_ONLY_KEYS = new Set(['clinic_id', 'status', 'allow_schedule_overlap']);

export function isAppointmentStatusOnlyPatch(body: Record<string, unknown>): boolean {
  if (body.status === undefined || body.status === null || body.status === '') return false;
  return Object.entries(body).every(([key, value]) => value === undefined || STATUS_ONLY_KEYS.has(key));
}

type AppointmentRow = Record<string, unknown>;

export type AppointmentStatusPatchOk = {
  appointment: AppointmentRow;
  updated_count: number;
  comanda_effects?: {
    cancelled_ids: string[];
    pending_adjustment_ids: string[];
  };
};

export type AppointmentStatusPatchResult =
  | { ok: true; body: AppointmentStatusPatchOk }
  | { ok: false; status: number; error: string };

async function propagatePickupLegStatus(
  clinicId: string,
  parentId: string,
  status: string,
): Promise<string | null> {
  const { data: legs, error: legsErr } = await supabaseAdmin
    .from('hub_appointments')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('parent_appointment_id', parentId)
    .eq('appointment_kind', 'pickup_route')
    .is('deleted_at', null);
  if (legsErr) return legsErr.message;
  const ids = (legs ?? []).map((leg) => String((leg as { id: string }).id)).filter(Boolean);
  if (ids.length === 0) return null;
  const { error } = await supabaseAdmin
    .from('hub_appointments')
    .update({ status })
    .in('id', ids)
    .eq('clinic_id', clinicId);
  return error?.message ?? null;
}

export async function applyAppointmentStatusPatch(opts: {
  clinicId: string;
  appointmentId: string;
  existing: AppointmentRow;
  nextStatus: string;
  userId?: string | null;
  /** Quando true, espera o sync da comanda (conferência do caixa). */
  awaitComandaSync?: boolean;
}): Promise<AppointmentStatusPatchResult> {
  const { clinicId, appointmentId, existing, nextStatus, userId } = opts;
  const currentStatus = String(existing.status ?? '');

  if (nextStatus === 'no_show' && !canTransitionToNoShow(currentStatus)) {
    return {
      ok: false,
      status: 400,
      error:
        'Só é possível marcar falta a partir de a confirmar, confirmado, aguardando ou em atendimento.',
    };
  }

  const statusErr = manualAppointmentStatusError(nextStatus, {
    mode: 'patch',
    currentStatus,
  });
  if (statusErr) return { ok: false, status: 400, error: statusErr };

  if (currentStatus === nextStatus) {
    return { ok: true, body: { appointment: existing, updated_count: 1 } };
  }

  const patch: Record<string, unknown> = { status: nextStatus };
  if (['done', 'cancelled', 'paid'].includes(nextStatus)) {
    patch.resource_released_at =
      (existing.resource_released_at as string | null) ?? new Date().toISOString();
  }

  const { error: updErr } = await supabaseAdmin
    .from('hub_appointments')
    .update(patch)
    .eq('id', appointmentId)
    .eq('clinic_id', clinicId);
  if (updErr) return { ok: false, status: 500, error: updErr.message };

  const kind = String(existing.appointment_kind ?? '');
  if (kind !== 'pickup_route') {
    const legErr = await propagatePickupLegStatus(clinicId, appointmentId, nextStatus);
    if (legErr) return { ok: false, status: 500, error: legErr };
  }

  await syncSurgeryForAppointmentSafe({ clinicId, appointmentId, userId });

  const comandaEffects: ComandaOperationalCancelEffect[] = [];
  if (nextStatus === 'cancelled' || nextStatus === 'no_show') {
    const cascade = await cascadeAfterAppointmentTerminalStatus({
      clinicId,
      appointmentIds: [appointmentId],
      terminalStatus: nextStatus,
    });
    comandaEffects.push(...cascade.comandaEffects);
  }

  if (nextStatus === 'done' || nextStatus === 'paid') {
    if (opts.awaitComandaSync) {
      await syncOpenComandasAfterAppointmentOperationalComplete(clinicId, appointmentId);
    } else {
      void syncOpenComandasAfterAppointmentOperationalComplete(clinicId, appointmentId);
    }
  }

  const { data: updated, error: reloadErr } = await supabaseAdmin
    .from('hub_appointments')
    .select('*')
    .eq('id', appointmentId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (reloadErr) return { ok: false, status: 500, error: reloadErr.message };
  if (!updated) return { ok: false, status: 404, error: 'Agendamento não encontrado' };

  const petId = (updated as { pet_id?: string | null }).pet_id;
  if (petId) {
    const { scheduleReceptionSync } = await import('./receptionSync');
    scheduleReceptionSync(clinicId, petId);
  }

  const cancelledIds = comandaEffects
    .filter((e): e is Extract<ComandaOperationalCancelEffect, { kind: 'cancelled' }> => e.kind === 'cancelled')
    .map((e) => e.comandaId);
  const pendingAdjustmentIds = comandaEffects
    .filter(
      (e): e is Extract<ComandaOperationalCancelEffect, { kind: 'pending_adjustment' }> =>
        e.kind === 'pending_adjustment',
    )
    .map((e) => e.comandaId);

  return {
    ok: true,
    body: {
      appointment: updated as AppointmentRow,
      updated_count: 1,
      ...(comandaEffects.length > 0
        ? {
            comanda_effects: {
              cancelled_ids: cancelledIds,
              pending_adjustment_ids: pendingAdjustmentIds,
            },
          }
        : {}),
    },
  };
}

const CAIXA_CONCLUDE_FROM = new Set(['pending_confirm', 'confirmed', 'checked_in', 'in_progress']);

/**
 * Conferência do caixa: check-in (se ainda confirmado) e concluir numa única request.
 */
export const concludeHubAppointmentForCaixa = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.body?.clinic_id ?? req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'id e clinic_id (UUID) obrigatórios' });
    }
    const appointmentId = idParsed.data;
    const clinicId = clinicParsed.data;

    const { data: existing, error: exErr } = await supabaseAdmin
      .from('hub_appointments')
      .select('*')
      .eq('id', appointmentId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    if (exErr) return res.status(500).json({ error: exErr.message });
    if (!existing) return res.status(404).json({ error: 'Agendamento não encontrado' });

    const current = String((existing as AppointmentRow).status ?? '');
    if (current === 'done' || current === 'paid') {
      return res.json({
        appointment: existing,
        final_status: current,
        steps_applied: [],
      });
    }
    if (!CAIXA_CONCLUDE_FROM.has(current)) {
      return res.status(409).json({
        error: 'Este agendamento não pode ser concluído pela conferência do caixa.',
      });
    }

    const stepsApplied: string[] = [];
    let row = existing as AppointmentRow;

    if (current === 'pending_confirm' || current === 'confirmed') {
      const checkIn = await applyAppointmentStatusPatch({
        clinicId,
        appointmentId,
        existing: row,
        nextStatus: 'checked_in',
        userId: req.user?.id,
      });
      if (!checkIn.ok) return res.status(checkIn.status).json({ error: checkIn.error });
      row = checkIn.body.appointment;
      stepsApplied.push('checked_in');
    }

    const done = await applyAppointmentStatusPatch({
      clinicId,
      appointmentId,
      existing: row,
      nextStatus: 'done',
      userId: req.user?.id,
      awaitComandaSync: true,
    });
    if (!done.ok) return res.status(done.status).json({ error: done.error });
    stepsApplied.push('done');

    return res.json({
      appointment: done.body.appointment,
      final_status: 'done',
      steps_applied: stepsApplied,
    });
  } catch (e: unknown) {
    console.error('concludeHubAppointmentForCaixa', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao concluir agendamento' });
  }
};
