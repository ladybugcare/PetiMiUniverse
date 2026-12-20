import { supabaseAdmin } from '../../../../config/supabase';
import { GROOMING_EVENT_TITLES, GROOMING_STAGE_LABELS } from '../../groomingStages';
import { mergeGroomingChecklistState } from '../../groomingChecklistDefaults';
import { checkPermission } from '../../../../middleware/authMiddleware';
import {
  getGroomingTypeIdSet,
  groomingParentTypeIdsForAppointment,
  insertGroomingSessionExtra,
  listAvailableAddonsForParents,
  listRequestableGroomingServices,
  resolveDrawerChecklistTemplate,
} from '../../hubGroomingDrawerController';
import { notifyHubGroomingExtraRequest } from '../../hubNotifyEvents';
import { scheduleReceptionSync } from '../../receptionSync';
import { parsePricingMatrixJson } from '../../hubServiceTypesPricingMatrix';
import { resolveStaffIdForUser } from '../../hubStaffResolve';
import type { HubQuotePricingVariantInput } from '../../hubPricingResolve';
import {
  disambiguationResult,
  loadDayTargets,
  pickVoiceTarget,
  resolveGroomingTargets,
  type DayTarget,
} from './groomingDomain';
import type { ActionContext, ActionResult } from '../types';
import { toVoiceScope } from '../context';

export type GroomingExtraMode = 'launch' | 'request';

type ExtraRequestPayload = {
  hub_service_type_id?: string;
  name?: string;
  resolution?: string | null;
};

export async function canLaunchGroomingExtra(ctx: ActionContext): Promise<boolean> {
  return checkPermission(ctx.userId, ctx.clinicId, 'hub.appointments.write');
}

export function isResolvedGroomingExtraRequest(resolution: unknown): boolean {
  return resolution === 'dispensado' || resolution === 'autorizado';
}

export function isPendingGroomingExtraRequest(payload: ExtraRequestPayload | null | undefined): boolean {
  return Boolean(payload?.hub_service_type_id) && !isResolvedGroomingExtraRequest(payload?.resolution);
}

export function foldGroomingLabel(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

export function matchNamedOption<T extends { key?: string; label?: string; name?: string }>(
  options: T[],
  raw: string,
): { kind: 'one'; item: T } | { kind: 'many'; items: T[] } | { kind: 'none' } {
  const folded = foldGroomingLabel(raw);
  if (!folded) return { kind: 'none' };
  const exact = options.filter((item) => {
    const key = item.key ? foldGroomingLabel(item.key) : '';
    const label = foldGroomingLabel(item.label || item.name || '');
    return key === folded || label === folded;
  });
  if (exact.length === 1) return { kind: 'one', item: exact[0]! };
  if (exact.length > 1) return { kind: 'many', items: exact };
  const partial = options.filter((item) => {
    const label = foldGroomingLabel(item.label || item.name || item.key || '');
    return label.includes(folded) || folded.includes(label);
  });
  if (partial.length === 1) return { kind: 'one', item: partial[0]! };
  if (partial.length > 1) return { kind: 'many', items: partial };
  return { kind: 'none' };
}

export function addonVariantOptions(pricingMatrix: unknown): Array<{ index: number; label: string }> {
  const parsed = parsePricingMatrixJson(pricingMatrix);
  if (!parsed || typeof parsed !== 'object' || 'error' in parsed) return [];
  if (parsed.kind !== 'personalizado') return [];
  return parsed.tiers.map((tier, index) => ({
    index,
    label: tier.label?.trim() || `Opção ${index + 1}`,
  }));
}

export function resolveAddonVariant(
  pricingMatrix: unknown,
  variant: string | null | undefined,
): { ok: true; pricingVariant: HubQuotePricingVariantInput | null; label: string | null } | { ok: false; message: string } {
  const options = addonVariantOptions(pricingMatrix);
  if (!options.length) return { ok: true, pricingVariant: null, label: null };
  if (!variant?.trim()) {
    return {
      ok: false,
      message: `Este adicional precisa do tipo: ${options.map((item) => item.label).join(', ')}.`,
    };
  }
  const matched = matchNamedOption(
    options.map((item) => ({ ...item, name: item.label })),
    variant,
  );
  if (matched.kind !== 'one') {
    return {
      ok: false,
      message: `Tipo inválido. Use: ${options.map((item) => item.label).join(', ')}.`,
    };
  }
  return {
    ok: true,
    pricingVariant: { custom_tier_index: matched.item.index },
    label: matched.item.label,
  };
}

type ResolvedSession = {
  target: DayTarget;
  sessionId: string;
};

async function resolveOpenSession(
  ctx: ActionContext,
  petName: string,
): Promise<{ ok: true; resolved: ResolvedSession } | { ok: false; result: ActionResult }> {
  const targets = await loadDayTargets(toVoiceScope(ctx));
  const { matches } = resolveGroomingTargets(targets, petName);
  const picked = pickVoiceTarget(matches as DayTarget[]);
  if (picked.kind === 'none') {
    return {
      ok: false,
      result: {
        status: 'not_found',
        message: `Não encontrei ${petName} na fila de banho e tosa de hoje. Confira no Hub.`,
        petName,
      },
    };
  }
  if (picked.kind === 'homonyms') return { ok: false, result: disambiguationResult(picked.matches) };
  if (!picked.target.sessionId) {
    return {
      ok: false,
      result: {
        status: 'invalid_state',
        message: `${picked.target.petName} ainda não tem atendimento aberto no salão. Inicie o banho ou a tosa primeiro.`,
        petName: picked.target.petName,
      },
    };
  }
  return { ok: true, resolved: { target: picked.target, sessionId: picked.target.sessionId } };
}

async function loadSessionRow(clinicId: string, unitId: string, sessionId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_grooming_sessions')
    .select('id, clinic_id, unit_id, pet_id, hub_appointment_id, grooming_stage, checklist')
    .eq('id', sessionId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error || !data) return null;
  if (data.unit_id && data.unit_id !== unitId) return null;
  return data as {
    id: string;
    unit_id: string | null;
    pet_id: string | null;
    hub_appointment_id: string | null;
    grooming_stage: string;
    checklist: Record<string, { done?: boolean }> | null;
  };
}

export async function loadGroomingAttendanceView(ctx: ActionContext, petName: string): Promise<ActionResult> {
  const resolved = await resolveOpenSession(ctx, petName);
  if (!resolved.ok) return resolved.result;
  const session = await loadSessionRow(ctx.clinicId, ctx.unitId, resolved.resolved.sessionId);
  if (!session) {
    return { status: 'not_found', message: 'Atendimento do salão não encontrado nesta unidade.' };
  }

  const groomingSet = await getGroomingTypeIdSet(ctx.clinicId);
  const parentIds = session.hub_appointment_id
    ? await groomingParentTypeIdsForAppointment(ctx.clinicId, session.hub_appointment_id, groomingSet)
    : [];
  const template = await resolveDrawerChecklistTemplate(ctx.clinicId, parentIds);
  const checklist = mergeGroomingChecklistState(session.checklist, template);
  const addons = await listAvailableAddonsForParents(ctx.clinicId, parentIds);
  const { data: extras } = await supabaseAdmin
    .from('hub_grooming_session_extras')
    .select('hub_service_type_id, name_snapshot')
    .eq('hub_grooming_session_id', session.id)
    .eq('clinic_id', ctx.clinicId)
    .is('deleted_at', null);

  const launched = new Set([
    ...parentIds,
    ...(extras ?? []).map((row) => String((row as { hub_service_type_id?: string }).hub_service_type_id ?? '')),
  ]);
  const canLaunch = await canLaunchGroomingExtra(ctx);
  const available = addons
    .filter((addon) => !launched.has(addon.id))
    .map((addon) => ({
      id: addon.id,
      name: addon.name,
      sale_amount: addon.sale_amount,
      variants: addonVariantOptions(addon.pricing_matrix).map((item) => item.label),
    }));
  const requestable = canLaunch
    ? []
    : (await listRequestableGroomingServices(ctx.clinicId, [...launched])).map((service) => ({
        id: service.id,
        name: service.name,
        is_addon: service.is_addon,
        variants: addonVariantOptions(service.pricing_matrix).map((item) => item.label),
      }));
  const { data: requestEvents } = canLaunch
    ? { data: [] }
    : await supabaseAdmin
        .from('hub_grooming_events')
        .select('payload, body')
        .eq('hub_grooming_session_id', session.id)
        .eq('clinic_id', ctx.clinicId)
        .eq('event_type', 'extra_request')
        .order('created_at', { ascending: false })
        .limit(30);
  const pendingRequests = (requestEvents ?? [])
    .filter((row) => isPendingGroomingExtraRequest((row as { payload?: ExtraRequestPayload }).payload))
    .map((row) => {
      const payload = (row as { payload?: ExtraRequestPayload; body?: string | null }).payload;
      return String(payload?.name || (row as { body?: string | null }).body || '').trim();
    })
    .filter(Boolean);

  return {
    status: 'executed',
    message: `${resolved.resolved.target.petName}: ${GROOMING_STAGE_LABELS[resolved.resolved.target.stage] ?? resolved.resolved.target.stage}.`,
    petName: resolved.resolved.target.petName,
    sessionId: session.id,
    data: {
      pet_name: resolved.resolved.target.petName,
      session_id: session.id,
      stage: resolved.resolved.target.stage,
      stage_label: GROOMING_STAGE_LABELS[resolved.resolved.target.stage] ?? resolved.resolved.target.stage,
      checklist,
      extras: (extras ?? []).map((row) => String((row as { name_snapshot?: string }).name_snapshot ?? '')).filter(Boolean),
      extra_mode: canLaunch ? 'launch' : 'request',
      available_addons: canLaunch ? available : [],
      requestable_services: requestable,
      pending_extra_requests: pendingRequests,
    },
  };
}

export async function setGroomingChecklistItem(
  ctx: ActionContext,
  input: { pet_name: string; item: string; done: boolean },
): Promise<ActionResult> {
  const resolved = await resolveOpenSession(ctx, input.pet_name);
  if (!resolved.ok) return resolved.result;
  const session = await loadSessionRow(ctx.clinicId, ctx.unitId, resolved.resolved.sessionId);
  if (!session) {
    return { status: 'not_found', message: 'Atendimento do salão não encontrado nesta unidade.' };
  }
  const groomingSet = await getGroomingTypeIdSet(ctx.clinicId);
  const parentIds = session.hub_appointment_id
    ? await groomingParentTypeIdsForAppointment(ctx.clinicId, session.hub_appointment_id, groomingSet)
    : [];
  const template = await resolveDrawerChecklistTemplate(ctx.clinicId, parentIds);
  const checklist = mergeGroomingChecklistState(session.checklist, template);
  const matched = matchNamedOption(checklist, input.item);
  if (matched.kind === 'none') {
    return {
      status: 'validation_error',
      message: `Item de checklist desconhecido. Use: ${checklist.map((row) => row.label).join(', ') || 'nenhum item nesta checklist'}.`,
      petName: resolved.resolved.target.petName,
      sessionId: session.id,
    };
  }
  if (matched.kind === 'many') {
    return {
      status: 'needs_disambiguation',
      message: `Há mais de um item parecido: ${matched.items.map((row) => row.label).join(', ')}.`,
      petName: resolved.resolved.target.petName,
      sessionId: session.id,
    };
  }
  if (matched.item.done === input.done) {
    return {
      status: 'already_applied',
      message: `${matched.item.label} já está ${input.done ? 'marcado' : 'desmarcado'} em ${resolved.resolved.target.petName}.`,
      petName: resolved.resolved.target.petName,
      sessionId: session.id,
      data: { item: matched.item.label, done: input.done },
    };
  }

  const next = { ...(session.checklist ?? {}), [matched.item.key]: { done: input.done } };
  const { error } = await supabaseAdmin
    .from('hub_grooming_sessions')
    .update({ checklist: next })
    .eq('id', session.id)
    .eq('clinic_id', ctx.clinicId);
  if (error) {
    return { status: 'temporarily_unavailable', message: 'Não consegui atualizar a checklist agora.' };
  }
  return {
    status: 'executed',
    message: `${matched.item.label} ${input.done ? 'marcado' : 'desmarcado'} em ${resolved.resolved.target.petName}.`,
    petName: resolved.resolved.target.petName,
    sessionId: session.id,
    data: { item: matched.item.label, key: matched.item.key, done: input.done },
  };
}

export async function previewGroomingExtra(
  ctx: ActionContext,
  input: { pet_name: string; addon_name: string; variant?: string | null },
): Promise<
  | {
      ok: true;
      petName: string;
      sessionId: string;
      addonId: string;
      addonName: string;
      variantLabel: string | null;
      pricingVariant: HubQuotePricingVariantInput | null;
      mode: GroomingExtraMode;
      preview: string;
    }
  | { ok: false; result: ActionResult }
> {
  const resolved = await resolveOpenSession(ctx, input.pet_name);
  if (!resolved.ok) return resolved;
  const session = await loadSessionRow(ctx.clinicId, ctx.unitId, resolved.resolved.sessionId);
  if (!session) {
    return { ok: false, result: { status: 'not_found', message: 'Atendimento do salão não encontrado nesta unidade.' } };
  }
  const groomingSet = await getGroomingTypeIdSet(ctx.clinicId);
  const parentIds = session.hub_appointment_id
    ? await groomingParentTypeIdsForAppointment(ctx.clinicId, session.hub_appointment_id, groomingSet)
    : [];
  const canLaunch = await canLaunchGroomingExtra(ctx);
  const mode: GroomingExtraMode = canLaunch ? 'launch' : 'request';
  const { data: extras } = await supabaseAdmin
    .from('hub_grooming_session_extras')
    .select('hub_service_type_id')
    .eq('hub_grooming_session_id', session.id)
    .eq('clinic_id', ctx.clinicId)
    .is('deleted_at', null);
  const alreadyOnSession = [
    ...parentIds,
    ...(extras ?? []).map((row) => String((row as { hub_service_type_id?: string }).hub_service_type_id ?? '')),
  ];
  const catalog = canLaunch
    ? (await listAvailableAddonsForParents(ctx.clinicId, parentIds)).filter((addon) => !alreadyOnSession.includes(addon.id))
    : await listRequestableGroomingServices(ctx.clinicId, alreadyOnSession);
  const matched = matchNamedOption(
    catalog.map((addon) => ({ ...addon, name: addon.name })),
    input.addon_name,
  );
  if (matched.kind === 'none') {
    return {
      ok: false,
      result: {
        status: 'validation_error',
        message: `${canLaunch ? 'Adicional indisponível' : 'Serviço indisponível para pedido'}. Use: ${catalog.map((addon) => addon.name).join(', ') || 'nenhum serviço disponível'}.`,
        petName: resolved.resolved.target.petName,
        sessionId: session.id,
      },
    };
  }
  if (matched.kind === 'many') {
    return {
      ok: false,
      result: {
        status: 'needs_disambiguation',
        message: `Há mais de um adicional parecido: ${matched.items.map((addon) => addon.name).join(', ')}.`,
        petName: resolved.resolved.target.petName,
        sessionId: session.id,
      },
    };
  }

  if (mode === 'launch') {
    const { data: existing } = await supabaseAdmin
      .from('hub_grooming_session_extras')
      .select('id')
      .eq('hub_grooming_session_id', session.id)
      .eq('clinic_id', ctx.clinicId)
      .eq('hub_service_type_id', matched.item.id)
      .is('deleted_at', null)
      .limit(1);
    if (existing?.length) {
      return {
        ok: false,
        result: {
          status: 'already_applied',
          message: `${matched.item.name} já está lançado em ${resolved.resolved.target.petName}.`,
          petName: resolved.resolved.target.petName,
          sessionId: session.id,
        },
      };
    }
  } else {
    const { data: pendingRequests } = await supabaseAdmin
      .from('hub_grooming_events')
      .select('id, payload')
      .eq('hub_grooming_session_id', session.id)
      .eq('clinic_id', ctx.clinicId)
      .eq('event_type', 'extra_request')
      .order('created_at', { ascending: false })
      .limit(30);
    const alreadyRequested = (pendingRequests ?? []).some((row) => {
      const payload = (row as { payload?: ExtraRequestPayload }).payload;
      return isPendingGroomingExtraRequest(payload) && payload?.hub_service_type_id === matched.item.id;
    });
    if (alreadyRequested) {
      return {
        ok: false,
        result: {
          status: 'already_applied',
          message: `${matched.item.name} já foi pedido para ${resolved.resolved.target.petName}. A recepção precisa autorizar.`,
          petName: resolved.resolved.target.petName,
          sessionId: session.id,
        },
      };
    }
  }

  const variant = resolveAddonVariant(matched.item.pricing_matrix, input.variant);
  if (!variant.ok) {
    return {
      ok: false,
      result: {
        status: 'validation_error',
        message: variant.message,
        petName: resolved.resolved.target.petName,
        sessionId: session.id,
      },
    };
  }

  const addonName = variant.label ? `${matched.item.name} · ${variant.label}` : matched.item.name;
  return {
    ok: true,
    petName: resolved.resolved.target.petName,
    sessionId: session.id,
    addonId: matched.item.id,
    addonName,
    variantLabel: variant.label,
    pricingVariant: variant.pricingVariant,
    mode,
    preview:
      mode === 'launch'
        ? `${resolved.resolved.target.petName}: lançar o adicional ${addonName} na comanda.`
        : `${resolved.resolved.target.petName}: pedir ${addonName} à recepção. Ela pede autorização ao tutor e inclui o serviço.`,
  };
}

export async function applyGroomingExtra(
  ctx: ActionContext,
  frozen: {
    sessionId: string;
    addonId: string;
    pricingVariant: HubQuotePricingVariantInput | null;
    petName: string;
    addonName: string;
    mode?: GroomingExtraMode;
  },
): Promise<ActionResult> {
  const staffId = await resolveStaffIdForUser(ctx.clinicId, ctx.userId);
  const canLaunch = await canLaunchGroomingExtra(ctx);
  const mode = frozen.mode ?? (canLaunch ? 'launch' : 'request');
  if (mode === 'launch' && !canLaunch) {
    return {
      status: 'forbidden',
      message: 'Sem permissão para lançar o adicional. Peça o serviço à recepção.',
      petName: frozen.petName,
      sessionId: frozen.sessionId,
    };
  }
  if (mode === 'request') {
    const { data: session } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('id, pet_id, unit_id')
      .eq('id', frozen.sessionId)
      .eq('clinic_id', ctx.clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    if (!session || ((session as { unit_id?: string | null }).unit_id && (session as { unit_id?: string | null }).unit_id !== ctx.unitId)) {
      return { status: 'not_found', message: 'Sessão não encontrada', petName: frozen.petName, sessionId: frozen.sessionId };
    }
    const { data: launched } = await supabaseAdmin
      .from('hub_grooming_session_extras')
      .select('id')
      .eq('hub_grooming_session_id', frozen.sessionId)
      .eq('clinic_id', ctx.clinicId)
      .eq('hub_service_type_id', frozen.addonId)
      .is('deleted_at', null)
      .limit(1);
    if (launched?.length) {
      return {
        status: 'already_applied',
        message: `${frozen.addonName} já está no atendimento de ${frozen.petName}.`,
        petName: frozen.petName,
        sessionId: frozen.sessionId,
      };
    }
    const { data: pendingRequests } = await supabaseAdmin
      .from('hub_grooming_events')
      .select('id, payload')
      .eq('hub_grooming_session_id', frozen.sessionId)
      .eq('clinic_id', ctx.clinicId)
      .eq('event_type', 'extra_request')
      .order('created_at', { ascending: false })
      .limit(30);
    const alreadyRequested = (pendingRequests ?? []).some((row) => {
      const payload = (row as { payload?: ExtraRequestPayload }).payload;
      return isPendingGroomingExtraRequest(payload) && payload?.hub_service_type_id === frozen.addonId;
    });
    if (alreadyRequested) {
      return {
        status: 'already_applied',
        message: `${frozen.addonName} já foi pedido para ${frozen.petName}. A recepção precisa autorizar.`,
        petName: frozen.petName,
        sessionId: frozen.sessionId,
      };
    }
    const { data: event, error } = await supabaseAdmin
      .from('hub_grooming_events')
      .insert({
        clinic_id: ctx.clinicId,
        hub_grooming_session_id: frozen.sessionId,
        event_type: 'extra_request',
        title: GROOMING_EVENT_TITLES.extra_request,
        body: frozen.addonName,
        payload: {
          name: frozen.addonName,
          hub_service_type_id: frozen.addonId,
          pricing_variant: frozen.pricingVariant,
        },
        created_by_staff_id: staffId,
      })
      .select('id')
      .single();
    if (error) {
      return { status: 'temporarily_unavailable', message: 'Não consegui pedir o serviço agora.', petName: frozen.petName };
    }
    void notifyHubGroomingExtraRequest({
      clinicId: ctx.clinicId,
      unitId: (session as { unit_id?: string | null }).unit_id,
      petId: (session as { pet_id?: string | null }).pet_id,
      sessionId: frozen.sessionId,
      extraName: frozen.addonName,
      excludeUserIds: [ctx.userId],
    });
    scheduleReceptionSync(ctx.clinicId, (session as { pet_id?: string | null }).pet_id);
    return {
      status: 'executed',
      message: `Pedido de ${frozen.addonName} enviado à recepção para ${frozen.petName}. Ela pede autorização ao tutor e inclui o serviço.`,
      petName: frozen.petName,
      sessionId: frozen.sessionId,
      data: { event_id: event?.id ?? null, mode: 'request' },
    };
  }

  const inserted = await insertGroomingSessionExtra({
    clinicId: ctx.clinicId,
    sessionId: frozen.sessionId,
    hubServiceTypeId: frozen.addonId,
    staffId,
    pricingVariant: frozen.pricingVariant,
  });
  if (!inserted.ok) {
    return {
      status: inserted.status === 404 ? 'not_found' : 'invalid_state',
      message: inserted.error,
      petName: frozen.petName,
      sessionId: frozen.sessionId,
    };
  }
  try {
    const { syncOpenComandasAfterGroomingClosed } = await import('../../hubComandasController.js');
    await syncOpenComandasAfterGroomingClosed(ctx.clinicId, frozen.sessionId);
  } catch (err) {
    console.warn('applyGroomingExtra sync', (err as Error)?.message);
  }
  return {
    status: 'executed',
    message: `Adicional ${frozen.addonName} lançado em ${frozen.petName}.`,
    petName: frozen.petName,
    sessionId: frozen.sessionId,
    data: { extra: inserted.extra },
  };
}
