import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import { checkPermission } from '../../middleware/authMiddleware';
import { handoffInDay, resolveReceptionHandoff, syncReceptionUnit } from './receptionHandoffService';
import { todayYmdSaoPaulo } from './receptionCustody';

const uuidStr = z.string().uuid();
const dateYmd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const boardQuery = z.object({
  clinic_id: uuidStr,
  unit_id: uuidStr,
  date: dateYmd.optional(),
});

function originModule(sourceType: string, kind: string, context?: Record<string, unknown> | null): {
  key: string;
  label: string;
  href: string;
} {
  if (sourceType === 'grooming_session' || sourceType === 'grooming_event') {
    return { key: 'banho', label: 'Banho & Tosa', href: '/hub/banho-tosa' };
  }
  if (sourceType === 'encounter') {
    return { key: 'clinica', label: 'Clínica', href: '/hub/clinica' };
  }
  if (sourceType === 'hospitalization') {
    return { key: 'internacao', label: 'Internação', href: '/hub/clinica' };
  }
  if (sourceType === 'pickup_stop') {
    return { key: 'leva_traz', label: 'Leva e Traz', href: '/hub/leva-e-traz' };
  }
  if (sourceType === 'boarding_reservation') {
    const mode = context?.boarding_mode === 'daycare' || context?.label === 'Creche' ? 'daycare' : 'hotel';
    return {
      key: mode === 'daycare' ? 'creche' : 'hotel',
      label: mode === 'daycare' ? 'Creche' : 'Hotel',
      href: '/hub/hotel-creche',
    };
  }
  if (kind === 'chegada') {
    return { key: 'agenda', label: 'Agenda', href: '/hub/appointments' };
  }
  return { key: 'operacao', label: 'Operação', href: '/hub/recepcao' };
}

async function petHasOpenCharge(clinicId: string, petId: string | null): Promise<boolean> {
  if (!petId) return false;
  const set = await petsWithOpenCharge(clinicId, [petId]);
  return set.has(petId);
}

/** Batch: pets com comanda `open` / `awaiting_balance` (mesmo critério do detail). */
async function petsWithOpenCharge(clinicId: string, petIds: string[]): Promise<Set<string>> {
  const unique = [...new Set(petIds.filter(Boolean))];
  if (!unique.length) return new Set();
  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('pet_id')
    .eq('clinic_id', clinicId)
    .in('pet_id', unique)
    .is('deleted_at', null)
    .in('financial_status', ['open', 'awaiting_balance']);
  if (error) throw new Error(error.message);
  const out = new Set<string>();
  for (const row of data ?? []) {
    const id = row.pet_id as string | null;
    if (id) out.add(id);
  }
  return out;
}

const PET_SOURCE_TABLE: Record<string, string> = {
  appointment: 'hub_appointments',
  grooming_session: 'hub_grooming_sessions',
  grooming_event: 'hub_grooming_session_events',
  encounter: 'hub_encounters',
  hospitalization: 'hub_hospitalizations',
  pickup_stop: 'hub_pickup_stops',
  boarding_reservation: 'hub_boarding_reservations',
};

async function resolveBoardPetIds(
  clinicId: string,
  rows: Array<{ id: unknown; pet_id?: unknown; source_type?: unknown; source_id?: unknown }>,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const missingByType = new Map<string, Array<{ handoffId: string; sourceId: string }>>();
  for (const row of rows) {
    const handoffId = String(row.id);
    const existing = (row.pet_id as string | null) ?? null;
    if (existing) {
      resolved.set(handoffId, existing);
      continue;
    }
    const sourceType = String(row.source_type ?? '');
    const sourceId = String(row.source_id ?? '');
    if (!PET_SOURCE_TABLE[sourceType] || !sourceId) continue;
    const list = missingByType.get(sourceType) ?? [];
    list.push({ handoffId, sourceId });
    missingByType.set(sourceType, list);
  }
  if (missingByType.size === 0) return resolved;

  await Promise.all(
    [...missingByType.entries()].map(async ([sourceType, items]) => {
      const sourceIds = [...new Set(items.map((item) => item.sourceId))];
      const petBySource = new Map<string, string>();
      if (sourceType === 'grooming_event') {
        const { data: events } = await supabaseAdmin
          .from('hub_grooming_session_events')
          .select('id, hub_grooming_session_id')
          .in('id', sourceIds);
        const sessionIds = [
          ...new Set(
            (events ?? [])
              .map((ev) => ev.hub_grooming_session_id as string | null)
              .filter((id): id is string => Boolean(id)),
          ),
        ];
        const sessionPet = new Map<string, string>();
        if (sessionIds.length) {
          const { data: sessions } = await supabaseAdmin
            .from('hub_grooming_sessions')
            .select('id, pet_id')
            .eq('clinic_id', clinicId)
            .in('id', sessionIds);
          for (const session of sessions ?? []) {
            if (session.pet_id) sessionPet.set(session.id as string, session.pet_id as string);
          }
        }
        for (const ev of events ?? []) {
          const petId = sessionPet.get(ev.hub_grooming_session_id as string);
          if (petId) petBySource.set(ev.id as string, petId);
        }
      } else {
        const table = PET_SOURCE_TABLE[sourceType];
        const { data } = await supabaseAdmin
          .from(table)
          .select('id, pet_id')
          .eq('clinic_id', clinicId)
          .in('id', sourceIds);
        for (const row of data ?? []) {
          if (row.pet_id) petBySource.set(row.id as string, row.pet_id as string);
        }
      }
      for (const item of items) {
        const petId = petBySource.get(item.sourceId);
        if (!petId) continue;
        resolved.set(item.handoffId, petId);
        void supabaseAdmin
          .from('hub_reception_handoffs')
          .update({ pet_id: petId, updated_at: new Date().toISOString() })
          .eq('id', item.handoffId)
          .is('pet_id', null);
      }
    }),
  );
  return resolved;
}

/** Recupera pet_id pela origem quando o handoff ficou sem pet (ex.: ON DELETE SET NULL). */
async function resolvePetIdFromSource(
  clinicId: string,
  sourceType: string,
  sourceId: string,
): Promise<string | null> {
  const tableBySource: Record<string, string> = {
    appointment: 'hub_appointments',
    grooming_session: 'hub_grooming_sessions',
    grooming_event: 'hub_grooming_session_events',
    encounter: 'hub_encounters',
    hospitalization: 'hub_hospitalizations',
    pickup_stop: 'hub_pickup_stops',
    boarding_reservation: 'hub_boarding_reservations',
  };
  const table = tableBySource[sourceType];
  if (!table) return null;

  if (sourceType === 'grooming_event') {
    const { data: ev } = await supabaseAdmin
      .from('hub_grooming_session_events')
      .select('hub_grooming_session_id')
      .eq('id', sourceId)
      .maybeSingle();
    const sessionId = ev?.hub_grooming_session_id as string | undefined;
    if (!sessionId) return null;
    const { data: session } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('pet_id')
      .eq('id', sessionId)
      .eq('clinic_id', clinicId)
      .maybeSingle();
    return (session?.pet_id as string | null | undefined) ?? null;
  }

  const { data } = await supabaseAdmin
    .from(table)
    .select('pet_id')
    .eq('id', sourceId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  return (data?.pet_id as string | null | undefined) ?? null;
}

async function staffIdForUser(clinicId: string, userId: string | undefined): Promise<string | null> {
  if (!userId) return null;
  const { data: clinicUser } = await supabaseAdmin
    .from('clinic_users')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('user_id', userId)
    .eq('status', 'active')
    .maybeSingle();
  if (!clinicUser?.id) return null;
  const { data: staff } = await supabaseAdmin
    .from('hub_staff_members')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('clinic_user_id', clinicUser.id)
    .is('deleted_at', null)
    .maybeSingle();
  return (staff?.id as string | undefined) ?? null;
}

/** GET /reception/board */
export const getHubReceptionBoard = async (req: Request, res: Response) => {
  try {
    const parsed = boardQuery.safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'clinic_id e unit_id são obrigatórios' });
    const day = parsed.data.date || todayYmdSaoPaulo();
    try {
      await syncReceptionUnit(parsed.data.clinic_id, parsed.data.unit_id, day);
    } catch (syncErr) {
      console.error('getHubReceptionBoard sync', syncErr);
    }

    const { data, error } = await supabaseAdmin
      .from('hub_reception_handoffs')
      .select(
        'id, kind, source_type, source_id, status, context, opened_at, resolved_at, resolution, pet_id, guardian_id',
      )
      .eq('clinic_id', parsed.data.clinic_id)
      .eq('unit_id', parsed.data.unit_id)
      .order('opened_at', { ascending: true })
      .limit(300);
    if (error) return res.status(500).json({ error: error.message });

    const dayRows = (data ?? []).filter((row) =>
      handoffInDay(
        {
          status: String(row.status),
          kind: String(row.kind),
          opened_at: String(row.opened_at),
          resolved_at: (row.resolved_at as string | null) ?? null,
        },
        day,
      ),
    );

    const resolvedPetIds = await resolveBoardPetIds(parsed.data.clinic_id, dayRows);

    const petIds = [...new Set([...resolvedPetIds.values()])];
    const guardianIds = [
      ...new Set(dayRows.map((r) => r.guardian_id as string | null).filter((id): id is string => Boolean(id))),
    ];

    const [petsRes, guardiansRes] = await Promise.all([
      petIds.length
        ? supabaseAdmin.from('hub_pets').select('id, name').in('id', petIds)
        : Promise.resolve({ data: [] as Array<{ id: string; name: string | null }>, error: null }),
      guardianIds.length
        ? supabaseAdmin.from('hub_guardians').select('id, full_name, phone').in('id', guardianIds)
        : Promise.resolve({
            data: [] as Array<{ id: string; full_name: string | null; phone: string | null }>,
            error: null,
          }),
    ]);
    if (petsRes.error) return res.status(500).json({ error: petsRes.error.message });
    if (guardiansRes.error) return res.status(500).json({ error: guardiansRes.error.message });

    const petById = new Map((petsRes.data ?? []).map((p) => [p.id as string, p]));
    const guardianById = new Map((guardiansRes.data ?? []).map((g) => [g.id as string, g]));

    let chargePendingByPet: Set<string> | null = null;
    const userId = req.user?.id;
    if (userId) {
      const [canReadFinance, canReceiveCash] = await Promise.all([
        checkPermission(userId, parsed.data.clinic_id, 'hub.financial.read'),
        checkPermission(userId, parsed.data.clinic_id, 'hub.cash.receive'),
      ]);
      const canSeeCharge = canReadFinance || canReceiveCash;
      if (canSeeCharge) {
        chargePendingByPet = await petsWithOpenCharge(parsed.data.clinic_id, petIds);
      }
    }

    let chargePendingOpen = 0;
    const items = dayRows.map((row) => {
      const petId = resolvedPetIds.get(row.id as string) ?? null;
      const guardianId = (row.guardian_id as string | null) ?? null;
      const petRow = petId ? petById.get(petId) : undefined;
      const guardianRow = guardianId ? guardianById.get(guardianId) : undefined;
      const petName = typeof petRow?.name === 'string' ? petRow.name.trim() : '';
      const chargePending =
        chargePendingByPet == null
          ? null
          : Boolean(petId && chargePendingByPet.has(petId) && String(row.status) === 'open');
      if (chargePending) chargePendingOpen += 1;
      return {
        id: row.id,
        kind: row.kind,
        source_type: row.source_type,
        source_id: row.source_id,
        status: row.status,
        context: row.context,
        opened_at: row.opened_at,
        resolved_at: row.resolved_at,
        resolution: row.resolution,
        charge_pending: chargePending,
        pet: {
          id: petId,
          name: petName || 'Sem nome',
        },
        guardian: guardianRow
          ? {
              id: guardianId,
              full_name: (guardianRow.full_name as string | null)?.trim() || 'Tutor',
              phone: (guardianRow.phone as string | null) ?? null,
            }
          : null,
      };
    });

    return res.json({
      date: day,
      items,
      summary: chargePendingByPet == null ? undefined : { charge_pending_open: chargePendingOpen },
    });
  } catch (e: unknown) {
    console.error('getHubReceptionBoard', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao carregar o balcão' });
  }
};

const resolveBody = z
  .object({
    clinic_id: uuidStr,
    action: z.enum(['entreguei', 'embarquei', 'chegou', 'autorizar', 'dispensar', 'recebi', 'tutor_busca', 'novo_lt']),
    charge: z.boolean().optional(),
    sale_amount: z.number().min(0).max(100000).nullable().optional(),
    starts_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();

type ReceptionCue = { key: string; label: string; detail?: string };

async function pickupLegsForAppointment(
  clinicId: string,
  appointmentId: string,
): Promise<
  Array<{
    direction: string;
    status: string;
    route_id: string | null;
    boarded_at: string | null;
    boarded_source: string | null;
    boarded_late: boolean;
  }>
> {
  const { data: legs } = await supabaseAdmin
    .from('hub_appointments')
    .select('id, status')
    .eq('clinic_id', clinicId)
    .eq('parent_appointment_id', appointmentId)
    .eq('appointment_kind', 'pickup_route')
    .is('deleted_at', null);
  if (!legs?.length) return [];
  const legIds = legs.map((l) => l.id as string);
  const { data: stops } = await supabaseAdmin
    .from('hub_pickup_stops')
    .select('hub_appointment_id, direction, status, hub_pickup_route_id, boarded_at, boarded_source, boarded_late')
    .eq('clinic_id', clinicId)
    .in('hub_appointment_id', legIds);
  return (stops ?? []).map((s) => ({
    direction: String(s.direction || ''),
    status: String(s.status || ''),
    route_id: (s.hub_pickup_route_id as string | null) ?? null,
    boarded_at: (s.boarded_at as string | null) ?? null,
    boarded_source: (s.boarded_source as string | null) ?? null,
    boarded_late: Boolean(s.boarded_late),
  }));
}

async function driverNameForRoute(clinicId: string, routeId: string): Promise<string | null> {
  const { data: route } = await supabaseAdmin
    .from('hub_pickup_routes')
    .select('id, driver_staff_id, label, vehicle_label')
    .eq('id', routeId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (!route) return null;
  const staffId = route.driver_staff_id as string | null;
  if (!staffId) return (route.label as string | null) || (route.vehicle_label as string | null) || null;
  const { data: staff } = await supabaseAdmin
    .from('hub_staff_members')
    .select('id, full_name')
    .eq('id', staffId)
    .maybeSingle();
  return (staff?.full_name as string | null) ?? null;
}

async function buildReceptionCues(opts: {
  clinicId: string;
  kind: string;
  sourceType: string;
  sourceId: string;
  context: Record<string, unknown>;
}): Promise<{
  cues: ReceptionCue[];
  next_step: string | null;
  appointment_id: string | null;
  starts_at: string | null;
  service_name: string | null;
  is_late: boolean;
}> {
  const cues: ReceptionCue[] = [];
  let nextStep: string | null = null;
  let appointmentId =
    typeof opts.context.appointment_id === 'string'
      ? opts.context.appointment_id
      : opts.sourceType === 'appointment'
        ? opts.sourceId
        : null;
  let startsAt: string | null =
    typeof opts.context.starts_at === 'string' ? opts.context.starts_at : null;
  let serviceName: string | null =
    typeof opts.context.label === 'string' ? opts.context.label : null;
  let isLate = false;

  if (opts.kind === 'chegada') {
    if (!appointmentId && opts.sourceType === 'appointment') appointmentId = opts.sourceId;
    let apptStatus: string | null = null;
    if (appointmentId) {
      const { data: appt } = await supabaseAdmin
        .from('hub_appointments')
        .select('id, status, starts_at, hub_service_type_id')
        .eq('id', appointmentId)
        .eq('clinic_id', opts.clinicId)
        .maybeSingle();
      if (appt) {
        apptStatus = String(appt.status);
        startsAt = (appt.starts_at as string | null) ?? startsAt;
        if (appt.hub_service_type_id) {
          const { data: st } = await supabaseAdmin
            .from('hub_service_types')
            .select('name')
            .eq('id', appt.hub_service_type_id as string)
            .maybeSingle();
          if (st?.name) serviceName = String(st.name);
        }
      }
      const legs = await pickupLegsForAppointment(opts.clinicId, appointmentId);
      const pickups = legs.filter((l) => l.direction === 'pickup' && l.status !== 'failed');
      if (pickups.length === 0) {
        cues.push({
          key: 'arrival_tutor',
          label: 'Tutor traz o pet',
          detail: 'Aguarde na recepção. Não há coleta de Leva e Traz para este horário.',
        });
        nextStep = 'Quando o tutor chegar com o pet, registre a chegada.';
      } else if (pickups.some((l) => l.status === 'completed')) {
        cues.push({
          key: 'arrival_pickup_done',
          label: 'Chegada pelo Leva e Traz',
          detail: 'A coleta já foi concluída pelo motorista.',
        });
        nextStep = 'Confirme o recebimento na clínica e encaminhe ao setor.';
      } else if (pickups.some((l) => l.route_id)) {
        cues.push({
          key: 'arrival_pickup_en_route',
          label: 'Motorista traz o pet',
          detail: 'Há coleta de Leva e Traz em andamento ou na rota.',
        });
        nextStep = 'Espere o motorista. Só registre chegada se o pet já estiver na clínica.';
      } else {
        cues.push({
          key: 'arrival_pickup_pending',
          label: 'Leva e Traz previsto',
          detail: 'Há perna de coleta, mas ainda sem rota/motorista.',
        });
        nextStep = 'Confirme com o tutor se virá trazer ou se aguarda o motorista.';
      }
    } else {
      cues.push({ key: 'arrival_tutor', label: 'Tutor traz o pet' });
      nextStep = 'Quando o tutor chegar com o pet, registre a chegada.';
    }
    if (startsAt && new Date(startsAt).getTime() < Date.now() && apptStatus !== 'checked_in') {
      isLate = true;
      cues.push({ key: 'late', label: 'Horário já passou', detail: 'Chegada em atraso em relação à agenda.' });
    }
  } else if (opts.kind === 'retirada_balcao') {
    cues.push({
      key: 'exit_counter',
      label: 'Retirada no balcão',
      detail: 'O tutor busca o pet na recepção.',
    });
    nextStep = 'Confirme a identidade do tutor e entregue o pet.';
    appointmentId =
      typeof opts.context.appointment_id === 'string' ? opts.context.appointment_id : appointmentId;
  } else if (opts.kind === 'embarque') {
    cues.push({
      key: 'exit_ux',
      label: 'Pronto para embarque',
      detail: 'Serviço liberado. Entregue o pet ao motorista ou aguarde a confirmação dele.',
    });
    nextStep = 'Quando o pet estiver com o motorista, toque em «Entreguei ao motorista».';
    appointmentId =
      typeof opts.context.appointment_id === 'string' ? opts.context.appointment_id : appointmentId;
    if (appointmentId) {
      const legs = await pickupLegsForAppointment(opts.clinicId, appointmentId);
      const deliveries = legs.filter((l) => l.direction === 'delivery' && l.status !== 'failed');
      const withRoute = deliveries.find((l) => l.route_id);
      if (withRoute?.route_id) {
        const driverName = await driverNameForRoute(opts.clinicId, withRoute.route_id);
        cues.push({
          key: 'exit_wait_driver',
          label: driverName ? `Motorista: ${driverName}` : 'Motorista na rota',
          detail: withRoute.boarded_at
            ? 'Embarque já registrado na parada de devolução.'
            : 'Há devolução com rota — confirme o embarque ou o motorista pode registrar depois.',
        });
      } else {
        cues.push({
          key: 'exit_no_driver',
          label: 'Sem motorista ainda',
          detail: 'Prepare o pet; a rota/motorista pode ser atribuídos a qualquer momento.',
        });
      }
    }
  } else if (opts.kind === 'autorizar_extra') {
    const extraName =
      (typeof opts.context.extra_name === 'string' && opts.context.extra_name) ||
      (typeof opts.context.label === 'string' && opts.context.label) ||
      'Serviço extra';
    cues.push({
      key: 'extra',
      label: 'Pedido de extra no salão',
      detail: extraName,
    });
    nextStep = 'Fale com o tutor, autorize o extra ou dispense o pedido.';
  } else if (opts.kind === 'encaminhar') {
    cues.push({
      key: 'route_unknown',
      label: 'Chegou sem setor',
      detail: 'O pet chegou (ex.: motorista), mas o destino operacional não está claro.',
    });
    nextStep =
      'Agende o destino (banho, consulta, hotel…) com o pet já preenchido. Depois disso a tarefa some sozinha; use “Só recebi” só se ainda não for agendar.';
  } else if (opts.kind === 'lt_falha') {
    const direction = opts.context.failed_direction === 'pickup' ? 'Coleta' : 'Entrega';
    const reason = typeof opts.context.failure_reason === 'string' ? opts.context.failure_reason.trim() : '';
    cues.push({
      key: 'lt_failed',
      label: `${direction} não concluída`,
      detail: reason ? `Motivo do motorista: ${reason}` : 'O motorista registrou falha e trouxe o pet de volta.',
    });
    cues.push({
      key: 'lt_back_at_clinic',
      label: 'Pet de volta na clínica',
      detail: 'O retorno à clínica foi concluído pelo motorista.',
    });
    nextStep =
      'Fale com o tutor: ele vem buscar no balcão ou agende um novo Leva e Traz (com ou sem cobrança da perna).';
  } else if (opts.kind === 'saida_prevista') {
    const preparing = opts.context.preparing === true;
    const needsReturnConfig = opts.context.needs_return_config === true;
    if (needsReturnConfig) {
      cues.push({
        key: 'lt_return_config',
        label: 'Falta configurar a devolução',
        detail:
          'Há Leva e Traz contratado, mas a perna de volta ainda não está identificada como devolução (parada/rota).',
      });
      nextStep =
        'Planeje a rota de devolução no L&T (direção entrega). A saída fica pendente de transporte — não use retirada no balcão.';
    } else {
      cues.push({
        key: preparing ? 'boarding_preparing' : 'boarding_planned',
        label: preparing ? 'Aguardando liberação' : 'Aguardando serviço',
        detail: preparing
          ? 'O hotel/creche está conferindo pertences e pendências.'
          : 'O pet ainda não foi liberado pelo hotel/creche.',
      });
      nextStep = preparing
        ? 'Aguarde a liberação do setor. Não entregue o pet ainda.'
        : 'Acompanhe o horário. A entrega só fica disponível depois que o setor liberar.';
    }
    appointmentId =
      typeof opts.context.appointment_id === 'string' ? opts.context.appointment_id : appointmentId;
  }

  if (opts.sourceType === 'hospitalization') {
    cues.push({ key: 'discharge', label: 'Alta hospitalar', detail: 'Pet liberado da internação.' });
    if (!nextStep) nextStep = 'Entregue o pet ao tutor ou prepare o embarque.';
  }
  if (opts.sourceType === 'encounter') {
    cues.push({ key: 'consult_done', label: 'Consulta concluída' });
    if (!nextStep) nextStep = 'Pet livre para saída — confirme com o tutor.';
  }

  return {
    cues,
    next_step: nextStep,
    appointment_id: appointmentId,
    starts_at: startsAt,
    service_name: serviceName,
    is_late: isLate,
  };
}

/** GET /reception/handoffs/:id — detalhes operacionais (sem valores financeiros). */
export const getHubReceptionHandoffDetail = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    const clinicId = uuidStr.safeParse(req.query.clinic_id);
    if (!id.success || !clinicId.success) return res.status(400).json({ error: 'id e clinic_id são obrigatórios' });

    const { data: row, error } = await supabaseAdmin
      .from('hub_reception_handoffs')
      .select(
        'id, kind, source_type, source_id, status, context, opened_at, resolved_at, resolution, pet_id, guardian_id, unit_id',
      )
      .eq('id', id.data)
      .eq('clinic_id', clinicId.data)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!row) return res.status(404).json({ error: 'Tarefa não encontrada' });

    let petId = (row.pet_id as string | null) ?? null;
    const guardianId = (row.guardian_id as string | null) ?? null;
    const unitId = (row.unit_id as string | null) ?? null;

    if (!petId) {
      petId = await resolvePetIdFromSource(clinicId.data, String(row.source_type), String(row.source_id));
      if (petId) {
        void supabaseAdmin
          .from('hub_reception_handoffs')
          .update({ pet_id: petId, updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .is('pet_id', null);
      }
    }

    const [petRes, guardianRes, unitRes] = await Promise.all([
      petId
        ? supabaseAdmin
            .from('hub_pets')
            .select('id, name, species, breed, size_tier, birth_date, coat_type, notes, avatar_url')
            .eq('id', petId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      guardianId
        ? supabaseAdmin
            .from('hub_guardians')
            .select('id, full_name, phone, email')
            .eq('id', guardianId)
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      unitId
        ? supabaseAdmin.from('units').select('id, name').eq('id', unitId).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);
    if (petRes.error) return res.status(500).json({ error: petRes.error.message });
    if (guardianRes.error) return res.status(500).json({ error: guardianRes.error.message });
    if (unitRes.error) return res.status(500).json({ error: unitRes.error.message });

    const context = (row.context ?? {}) as Record<string, unknown>;
    const kind = String(row.kind);
    const sourceType = String(row.source_type);
    const origin = originModule(sourceType, kind, context);
    const ops = await buildReceptionCues({
      clinicId: clinicId.data,
      kind,
      sourceType,
      sourceId: String(row.source_id),
      context,
    });

    let chargePending: boolean | null = null;
    const userId = req.user?.id;
    if (userId) {
      const canSeeCharge =
        (await checkPermission(userId, clinicId.data, 'hub.financial.read')) ||
        (await checkPermission(userId, clinicId.data, 'hub.cash.receive'));
      if (canSeeCharge) {
        chargePending = await petHasOpenCharge(clinicId.data, petId);
      }
    }

    let boardingSummary: {
      reservation_id: string;
      mode: string | null;
      status: string;
      expected_check_out: string | null;
      handoff_ready_at: string | null;
      pending_belongings: number;
      open_incidents: number;
    } | null = null;
    if (sourceType === 'boarding_reservation') {
      const reservationId = String(row.source_id);
      const [{ data: rsv }, { data: belongings }, { data: incidents }] = await Promise.all([
        supabaseAdmin
          .from('hub_boarding_reservations')
          .select('id, mode, status, expected_check_out, handoff_ready_at')
          .eq('id', reservationId)
          .eq('clinic_id', clinicId.data)
          .maybeSingle(),
        supabaseAdmin
          .from('hub_boarding_belongings')
          .select('id, checkout_status')
          .eq('clinic_id', clinicId.data)
          .eq('hub_boarding_reservation_id', reservationId)
          .is('deleted_at', null),
        supabaseAdmin
          .from('hub_boarding_incidents')
          .select('id')
          .eq('clinic_id', clinicId.data)
          .eq('hub_boarding_reservation_id', reservationId)
          .eq('status', 'open'),
      ]);
      if (rsv) {
        boardingSummary = {
          reservation_id: reservationId,
          mode: (rsv.mode as string | null) ?? null,
          status: String(rsv.status),
          expected_check_out: (rsv.expected_check_out as string | null) ?? null,
          handoff_ready_at: (rsv.handoff_ready_at as string | null) ?? null,
          pending_belongings: (belongings ?? []).filter((b) => b.checkout_status === 'pending').length,
          open_incidents: (incidents ?? []).length,
        };
      }
    }

    const petRow = petRes.data;
    const guardianRow = guardianRes.data;
    const petName =
      typeof petRow?.name === 'string' && petRow.name.trim() ? petRow.name.trim() : 'Sem nome';

    const contextLabel =
      sourceType === 'boarding_reservation' && typeof context.label === 'string'
        ? context.label
        : ops.service_name || (typeof context.label === 'string' ? context.label : 'Operação');

    let deliveryBoarding: {
      boarded_at: string | null;
      boarded_source: string | null;
      boarded_late: boolean;
      stop_status: string | null;
      route_id: string | null;
      driver_name: string | null;
      exit_ux_status: string;
    } | null = null;
    if (kind === 'embarque' || kind === 'retirada_balcao') {
      const apptId =
        (typeof ops.appointment_id === 'string' && ops.appointment_id) ||
        (typeof context.appointment_id === 'string' ? context.appointment_id : null);
      if (apptId) {
        const legs = await pickupLegsForAppointment(clinicId.data, apptId);
        const delivery =
          legs.find((l) => l.direction === 'delivery' && l.status !== 'failed') ??
          legs.find((l) => l.direction === 'delivery') ??
          null;
        if (delivery) {
          const driverName = delivery.route_id
            ? await driverNameForRoute(clinicId.data, delivery.route_id)
            : null;
          let exitUx = 'Pronto para embarque';
          if (delivery.boarded_at) {
            exitUx = delivery.status === 'completed' ? 'Entregue ao tutor' : 'Embarcado';
          } else if (kind === 'retirada_balcao') {
            exitUx = 'Aguardando liberação';
          }
          deliveryBoarding = {
            boarded_at: delivery.boarded_at,
            boarded_source: delivery.boarded_source,
            boarded_late: delivery.boarded_late,
            stop_status: delivery.status,
            route_id: delivery.route_id,
            driver_name: driverName,
            exit_ux_status: exitUx,
          };
        } else if (kind === 'embarque') {
          deliveryBoarding = {
            boarded_at: null,
            boarded_source: null,
            boarded_late: false,
            stop_status: null,
            route_id: typeof context.route_id === 'string' ? context.route_id : null,
            driver_name: null,
            exit_ux_status: 'Pronto para embarque',
          };
        }
      }
    }

    return res.json({
      id: row.id,
      kind: row.kind,
      source_type: row.source_type,
      source_id: row.source_id,
      status: row.status,
      context: {
        ...context,
        label: contextLabel,
        starts_at: ops.starts_at ?? context.starts_at ?? null,
        appointment_id: ops.appointment_id ?? context.appointment_id ?? null,
      },
      opened_at: row.opened_at,
      resolved_at: row.resolved_at,
      resolution: row.resolution,
      unit_id: unitId,
      unit_name: (unitRes.data?.name as string | undefined) ?? null,
      pet: {
        id: (petRow?.id as string | undefined) ?? petId,
        name: petName,
        species: (petRow?.species as string | null | undefined) ?? null,
        breed: (petRow?.breed as string | null | undefined) ?? null,
        size_tier: (petRow?.size_tier as string | null | undefined) ?? null,
        birth_date: (petRow?.birth_date as string | null | undefined) ?? null,
        coat_type: (petRow?.coat_type as string | null | undefined) ?? null,
        avatar_url:
          typeof petRow?.avatar_url === 'string' && petRow.avatar_url.trim()
            ? petRow.avatar_url.trim()
            : null,
        notes: (petRow?.notes as string | null | undefined) ?? null,
      },
      guardian: guardianRow
        ? {
            id: guardianRow.id as string,
            full_name: (guardianRow.full_name as string) || 'Tutor',
            phone: (guardianRow.phone as string | null) ?? null,
            email: (guardianRow.email as string | null) ?? null,
          }
        : null,
      origin,
      cues: ops.cues,
      next_step: ops.next_step,
      is_late: ops.is_late,
      charge_pending: chargePending,
      boarding: boardingSummary,
      delivery_boarding: deliveryBoarding,
    });
  } catch (e: unknown) {
    console.error('getHubReceptionHandoffDetail', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao carregar detalhes' });
  }
};

/** POST /reception/handoffs/:id/resolve */
export const postHubReceptionResolve = async (req: Request, res: Response) => {
  try {
    const id = uuidStr.safeParse(req.params.id);
    const body = resolveBody.safeParse(req.body);
    if (!id.success || !body.success) return res.status(400).json({ error: 'Dados inválidos' });
    const staffId = await staffIdForUser(body.data.clinic_id, req.user?.id);
    const result = await resolveReceptionHandoff({
      clinicId: body.data.clinic_id,
      handoffId: id.data,
      action: body.data.action,
      staffId,
      payload: {
        charge: body.data.charge,
        sale_amount: body.data.sale_amount ?? null,
        starts_at: body.data.starts_at ?? null,
      },
    });
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ ok: true });
  } catch (e: unknown) {
    console.error('postHubReceptionResolve', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro ao concluir a tarefa' });
  }
};
