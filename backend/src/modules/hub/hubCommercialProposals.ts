/**
 * Propostas comerciais (Fundadores / condições por item).
 * Aceite CADMIN = contratação efetiva do plano base pelo valor negociado
 * (override_monthly_cents + snapshot), sem iniciar cobrança MP sozinho.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import {
  draftProposalAcceptedSnapshot,
  insertContractSnapshot,
} from './hubContractSnapshot.js';
import {
  getClinicSubscription,
  HubPlanError,
  createPendingPlanSubscription,
} from './hubSubscriptionService.js';
import { defaultModulesForPlanSlug } from './hubPlanDefaults.js';
import { isFounderProgramMember, withFounderProgramMember } from './hubFounderProgram.js';

function hasFuturePaidPeriod(currentPeriodEnd: string | null | undefined, now = Date.now()): boolean {
  if (!currentPeriodEnd) return false;
  const t = new Date(currentPeriodEnd).getTime();
  return !Number.isNaN(t) && t > now;
}

function isVoluntaryCancel(conditions: Record<string, unknown> | null | undefined): boolean {
  if (!conditions) return false;
  return Boolean(conditions.cancel_requested_at || conditions.canceled_by_user_id);
}

function hadPaidActivation(conditions: Record<string, unknown> | null | undefined): boolean {
  if (!conditions) return false;
  return conditions.revenue_started === true || conditions.payment_confirmed === true;
}

/**
 * Pós-aceite da proposta: não cobra sozinho.
 * Só reabre `canceled` → `pending_payment` quando não há vigência paga remanescente
 * nem cancelamento voluntário (ex.: trial encerrado sem receita).
 * Em encerramento com período pago: permanece `canceled` até o fim da vigência.
 */
export function subscriptionStatusAfterProposalAccept(input: {
  status: string;
  current_period_end?: string | null;
  access_grant_conditions?: Record<string, unknown> | null;
}): {
  status?: 'pending_payment';
  clearCanceledAt?: boolean;
} {
  if (input.status !== 'canceled') return {};
  const conditions = input.access_grant_conditions || {};
  if (isVoluntaryCancel(conditions) && hadPaidActivation(conditions)) return {};
  if (hasFuturePaidPeriod(input.current_period_end)) return {};
  return { status: 'pending_payment', clearCanceledAt: true };
}

/**
 * Reparo pontual: trial encerrado em `canceled` com proposta aceita e SEM receita/cancelamento voluntário.
 * Nunca reabre cancelamento voluntário nem período pago ainda vigente.
 */
export async function healCanceledSubscriptionWithAcceptedProposal(
  clinicId: string,
): Promise<Awaited<ReturnType<typeof getClinicSubscription>>> {
  let sub = await getClinicSubscription(clinicId);
  if (!sub) return sub;

  // Corrige regressão: cancelamento voluntário reaberto indevidamente como pending_payment.
  sub = (await restoreMisclassifiedVoluntaryCancel(clinicId, sub)) || sub;

  if (sub.status !== 'canceled') return sub;
  const conditions = (sub.access_grant_conditions || {}) as Record<string, unknown>;
  const acceptedId = conditions.accepted_proposal_id;
  if (!acceptedId) return sub;
  if (isVoluntaryCancel(conditions)) return sub;
  if (hadPaidActivation(conditions)) return sub;
  if (hasFuturePaidPeriod(sub.current_period_end)) return sub;

  const now = new Date().toISOString();
  const { error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({
      status: 'pending_payment',
      canceled_at: null,
      updated_at: now,
    })
    .eq('clinic_id', clinicId)
    .eq('status', 'canceled');
  if (error) throw error;

  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: clinicId,
    subscription_id: sub.id,
    event_type: 'commercial_proposal_accept_heal',
    details_sanitized: {
      accepted_proposal_id: acceptedId,
      reason: 'canceled_without_paid_period_awaiting_authorization',
    },
    actor_type: 'system',
    correlation_id: `proposal_accept_heal:${clinicId}:${now}`,
    from_state: 'canceled',
    to_state: 'pending_payment',
  });

  return getClinicSubscription(clinicId);
}

/**
 * Se GET/sync viu cancelamento voluntário com período pago classificado como pending_payment,
 * restaura `canceled` (Em encerramento) sem criar recorrência.
 */
export async function restoreMisclassifiedVoluntaryCancel(
  clinicId: string,
  current?: Awaited<ReturnType<typeof getClinicSubscription>>,
): Promise<Awaited<ReturnType<typeof getClinicSubscription>>> {
  const sub = current ?? (await getClinicSubscription(clinicId));
  if (!sub || sub.status !== 'pending_payment') return sub;
  const conditions = (sub.access_grant_conditions || {}) as Record<string, unknown>;
  if (!isVoluntaryCancel(conditions)) return sub;
  if (!hadPaidActivation(conditions) && !hasFuturePaidPeriod(sub.current_period_end)) {
    return sub;
  }

  const now = new Date().toISOString();
  const canceledAt =
    (typeof conditions.cancel_requested_at === 'string' && conditions.cancel_requested_at) || now;
  const { error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({
      status: 'canceled',
      canceled_at: canceledAt,
      updated_at: now,
      access_grant_conditions: {
        ...conditions,
        renewal_disabled: true,
        cancel_at_period_end: true,
      },
    })
    .eq('clinic_id', clinicId)
    .eq('status', 'pending_payment');
  if (error) throw error;

  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: clinicId,
    subscription_id: sub.id,
    event_type: 'voluntary_cancel_restored_from_pending_payment',
    details_sanitized: {
      reason: 'misclassified_after_proposal_heal',
      current_period_end: sub.current_period_end ?? null,
    },
    actor_type: 'system',
    correlation_id: `cancel_restore:${clinicId}:${now}`,
    from_state: 'pending_payment',
    to_state: 'canceled',
  });

  return getClinicSubscription(clinicId);
}

export type ProposalStatus = 'draft' | 'sent' | 'accepted' | 'superseded' | 'expired' | 'withdrawn';

/** Contexto comercial da proposta na área de assinatura (não substitui status persistido). */
export type ProposalLifecycle = 'available' | 'applied' | 'history';

export type ProposalLifecycleSubject = {
  status?: string | null;
  current_period_end?: string | null;
  access_grant_conditions?: Record<string, unknown> | null;
};

/**
 * Benefícios de proposta aceita ainda são contratuais (ativa / atraso / pendente /
 * em encerramento com vigência paga). Após o término efetivo, não reutilizar
 * automaticamente em nova contratação.
 */
export function proposalBenefitsStillContractual(
  sub: ProposalLifecycleSubject | null | undefined,
  now = Date.now(),
): boolean {
  if (!sub?.status) return false;
  if (['active', 'past_due', 'pending_payment', 'trialing', 'beta'].includes(sub.status)) {
    return true;
  }
  if (sub.status === 'canceled' && hasFuturePaidPeriod(sub.current_period_end, now)) {
    return true;
  }
  return false;
}

/**
 * Classifica proposta para UX/elegibilidade:
 * - available: enviada e ainda contratável
 * - applied: aceita e vinculada ao contrato vigente (inclui em encerramento)
 * - history: encerrada, substituída, expirada ou aceita sem vigência ativa
 */
export function classifyProposalLifecycle(
  proposal: { id: string; status: string; expires_at?: string | null },
  sub: ProposalLifecycleSubject | null | undefined,
  now = Date.now(),
): ProposalLifecycle {
  const conditions = (sub?.access_grant_conditions || {}) as Record<string, unknown>;
  const acceptedId =
    typeof conditions.accepted_proposal_id === 'string'
      ? conditions.accepted_proposal_id
      : conditions.accepted_proposal_id != null
        ? String(conditions.accepted_proposal_id)
        : null;

  if (proposal.status === 'sent') {
    if (proposal.expires_at) {
      const exp = new Date(proposal.expires_at).getTime();
      if (!Number.isNaN(exp) && exp < now) return 'history';
    }
    return 'available';
  }

  if (proposal.status === 'accepted') {
    if (acceptedId === proposal.id && proposalBenefitsStillContractual(sub, now)) {
      return 'applied';
    }
    return 'history';
  }

  // draft não aparece no Hub do cliente; expired/superseded/withdrawn = histórico.
  return 'history';
}

export type ProposalItemKind =
  | 'plan_base'
  | 'module'
  | 'extension'
  | 'capacity_user'
  | 'capacity_unit'
  | 'other';

export type ProposalItemInput = {
  item_kind: ProposalItemKind;
  item_key: string;
  display_name: string;
  included?: boolean;
  quantity?: number;
  unit_price_cents?: number | null;
  is_gratuity?: boolean;
  conditions?: Record<string, unknown>;
  sort_order?: number;
};

export type CommercialProposalRow = {
  id: string;
  clinic_id: string;
  version: number;
  status: ProposalStatus;
  title: string;
  notes: string | null;
  created_by_user_id: string | null;
  sent_at: string | null;
  expires_at: string | null;
  accepted_at: string | null;
  accepted_by_user_id: string | null;
  financial_authorization_at: string | null;
  resulting_snapshot_id: string | null;
  items?: ProposalItemRow[];
};

export type CommercialProposalWithLifecycle = CommercialProposalRow & {
  lifecycle: ProposalLifecycle;
};

export function listProposalsByLifecycle(
  proposals: CommercialProposalRow[],
  sub: ProposalLifecycleSubject | null | undefined,
  now = Date.now(),
): {
  available: CommercialProposalWithLifecycle[];
  applied: CommercialProposalWithLifecycle[];
  history: CommercialProposalWithLifecycle[];
  all: CommercialProposalWithLifecycle[];
} {
  const available: CommercialProposalWithLifecycle[] = [];
  const applied: CommercialProposalWithLifecycle[] = [];
  const history: CommercialProposalWithLifecycle[] = [];
  const all: CommercialProposalWithLifecycle[] = [];

  for (const p of proposals) {
    if (p.status === 'draft') continue;
    const lifecycle = classifyProposalLifecycle(p, sub, now);
    const row = { ...p, lifecycle };
    all.push(row);
    if (lifecycle === 'available') available.push(row);
    else if (lifecycle === 'applied') applied.push(row);
    else history.push(row);
  }

  return { available, applied, history, all };
}

export type ProposalItemRow = {
  id: string;
  proposal_id: string;
  item_kind: ProposalItemKind;
  item_key: string;
  display_name: string;
  included: boolean;
  quantity: number;
  unit_price_cents: number | null;
  is_gratuity: boolean;
  conditions: Record<string, unknown>;
  sort_order: number;
};

async function nextVersion(clinicId: string): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_commercial_proposals')
    .select('version')
    .eq('clinic_id', clinicId)
    .order('version', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error && !String(error.message || '').includes('hub_platform_commercial_proposals')) {
    throw error;
  }
  return (data?.version ? Number(data.version) : 0) + 1;
}

export async function createCommercialProposal(input: {
  clinicId: string;
  actorUserId: string;
  title?: string;
  notes?: string | null;
  expiresAt?: string | null;
  items: ProposalItemInput[];
  send?: boolean;
}): Promise<CommercialProposalRow> {
  if (!input.items.length) {
    throw new HubPlanError('A proposta precisa de ao menos um item.');
  }
  const hasPlan = input.items.some((i) => i.item_kind === 'plan_base' && i.included !== false);
  if (!hasPlan) {
    throw new HubPlanError('A proposta precisa de um item plan_base incluso para contratação efetiva.');
  }

  const version = await nextVersion(input.clinicId);
  const now = new Date().toISOString();
  const status: ProposalStatus = input.send ? 'sent' : 'draft';

  const { data: proposal, error } = await supabaseAdmin
    .from('hub_platform_commercial_proposals')
    .insert({
      clinic_id: input.clinicId,
      version,
      status,
      title: (input.title || 'Proposta comercial').slice(0, 200),
      notes: input.notes ?? null,
      created_by_user_id: input.actorUserId,
      sent_at: input.send ? now : null,
      expires_at: input.expiresAt ?? null,
      created_at: now,
      updated_at: now,
    })
    .select('*')
    .single();

  if (error) {
    if (String(error.message || '').includes('hub_platform_commercial_proposals')) {
      throw new HubPlanError('Migration 213 (propostas comerciais) ainda não aplicada neste ambiente.');
    }
    throw error;
  }

  const itemRows = input.items.map((it, idx) => ({
    proposal_id: proposal.id,
    item_kind: it.item_kind,
    item_key: it.item_key.trim(),
    display_name: it.display_name.trim(),
    included: it.included !== false,
    quantity: it.quantity ?? 1,
    unit_price_cents: it.is_gratuity ? 0 : (it.unit_price_cents ?? null),
    is_gratuity: Boolean(it.is_gratuity),
    conditions: it.conditions || {},
    sort_order: it.sort_order ?? idx,
  }));

  const { data: items, error: itemsErr } = await supabaseAdmin
    .from('hub_platform_commercial_proposal_items')
    .insert(itemRows)
    .select('*');
  if (itemsErr) throw itemsErr;

  return {
    ...(proposal as CommercialProposalRow),
    items: (items || []) as ProposalItemRow[],
  };
}

export async function listCommercialProposalsForClinic(
  clinicId: string,
): Promise<CommercialProposalRow[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_commercial_proposals')
    .select('*')
    .eq('clinic_id', clinicId)
    .order('version', { ascending: false });
  if (error) {
    if (String(error.message || '').includes('hub_platform_commercial_proposals')) return [];
    throw error;
  }
  const proposals = (data || []) as CommercialProposalRow[];
  if (!proposals.length) return [];
  const ids = proposals.map((p) => p.id);
  const { data: items, error: itemsErr } = await supabaseAdmin
    .from('hub_platform_commercial_proposal_items')
    .select('*')
    .in('proposal_id', ids)
    .order('sort_order', { ascending: true });
  if (itemsErr) throw itemsErr;
  const byProp = new Map<string, ProposalItemRow[]>();
  for (const it of (items || []) as ProposalItemRow[]) {
    const list = byProp.get(it.proposal_id) || [];
    list.push(it);
    byProp.set(it.proposal_id, list);
  }
  return proposals.map((p) => ({ ...p, items: byProp.get(p.id) || [] }));
}

export async function getCommercialProposal(
  proposalId: string,
  clinicId?: string,
): Promise<CommercialProposalRow | null> {
  let q = supabaseAdmin
    .from('hub_platform_commercial_proposals')
    .select('*')
    .eq('id', proposalId);
  if (clinicId) q = q.eq('clinic_id', clinicId);
  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const { data: items, error: itemsErr } = await supabaseAdmin
    .from('hub_platform_commercial_proposal_items')
    .select('*')
    .eq('proposal_id', proposalId)
    .order('sort_order', { ascending: true });
  if (itemsErr) throw itemsErr;
  return { ...(data as CommercialProposalRow), items: (items || []) as ProposalItemRow[] };
}

/**
 * Aceite CADMIN: aplica preço negociado do plan_base + composição.
 * Não cria cobrança MP. Exige financialAuthorization.
 */
export async function acceptCommercialProposal(input: {
  proposalId: string;
  clinicId: string;
  actorUserId: string;
  financialAuthorization: boolean;
}): Promise<{ proposal: CommercialProposalRow; subscriptionId: string }> {
  if (!input.financialAuthorization) {
    throw new HubPlanError(
      'O aceite da proposta exige autorização financeira explícita do administrador da clínica.',
    );
  }

  const proposal = await getCommercialProposal(input.proposalId, input.clinicId);
  if (!proposal) throw new HubPlanError('Proposta não encontrada.');
  // Self-serve Hub: só propostas enviadas. Aceitas/histórico não voltam a oferta.
  if (proposal.status !== 'sent') {
    throw new HubPlanError(
      proposal.status === 'accepted'
        ? 'Esta proposta já foi utilizada em uma contratação e não está disponível novamente.'
        : `Proposta não está disponível para aceite (status=${proposal.status}).`,
    );
  }
  if (proposal.expires_at && new Date(proposal.expires_at).getTime() < Date.now()) {
    await supabaseAdmin
      .from('hub_platform_commercial_proposals')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', proposal.id);
    throw new HubPlanError('Esta proposta expirou.');
  }

  let sub = await getClinicSubscription(input.clinicId);
  const lifecycle = classifyProposalLifecycle(proposal, sub);
  if (lifecycle !== 'available') {
    throw new HubPlanError('Esta proposta não está elegível para nova contratação.');
  }

  const planItem = (proposal.items || []).find(
    (i) => i.item_kind === 'plan_base' && i.included,
  );
  if (!planItem) {
    throw new HubPlanError('Proposta sem plano base incluso — não é possível contratar.');
  }

  const planSlug = planItem.item_key.trim();
  const { data: plan, error: planErr } = await supabaseAdmin
    .from('hub_platform_plans')
    .select('id, slug, name, monthly_price_cents, max_units, max_users')
    .eq('slug', planSlug)
    .maybeSingle();
  if (planErr) throw planErr;
  if (!plan?.id || plan.slug === 'beta') {
    throw new HubPlanError('Plano base da proposta indisponível no catálogo.');
  }

  const negotiatedCents = planItem.is_gratuity
    ? 0
    : planItem.unit_price_cents != null
      ? planItem.unit_price_cents
      : plan.monthly_price_cents;

  if (negotiatedCents == null || negotiatedCents < 0) {
    throw new HubPlanError('Valor negociado do plano base inválido.');
  }

  // Módulos inclusos na proposta (não estende benefícios não previstos).
  const moduleItems = (proposal.items || []).filter((i) => i.item_kind === 'module' && i.included);
  const enabledFromProposal = moduleItems.map((i) => i.item_key.trim()).filter(Boolean);
  const enabledModules = enabledFromProposal.length
    ? Array.from(new Set(['hub_core', ...enabledFromProposal]))
    : defaultModulesForPlanSlug(planSlug);

  // Capacidade prevista no acordo: base do plano + quantidade dos itens inclusos.
  // Extensões (ex.: Recebe) NÃO são liberadas automaticamente — só registradas.
  const extraUsers = (proposal.items || [])
    .filter((i) => i.item_kind === 'capacity_user' && i.included)
    .reduce((sum, i) => sum + Math.max(0, Number(i.quantity) || 0), 0);
  const extraUnits = (proposal.items || [])
    .filter((i) => i.item_kind === 'capacity_unit' && i.included)
    .reduce((sum, i) => sum + Math.max(0, Number(i.quantity) || 0), 0);
  const baseUsers = plan.max_users != null ? Number(plan.max_users) : null;
  const baseUnits = plan.max_units != null ? Number(plan.max_units) : null;
  const maxUsers =
    baseUsers != null || extraUsers > 0 ? (baseUsers ?? 0) + extraUsers : null;
  const maxUnits =
    baseUnits != null || extraUnits > 0 ? (baseUnits ?? 0) + extraUnits : null;
  const extensionPlaceholders = (proposal.items || [])
    .filter((i) => i.item_kind === 'extension' && i.included)
    .map((i) => ({ key: i.item_key, gratuity: i.is_gratuity, unit_price_cents: i.unit_price_cents }));

  if (!sub) {
    sub = await createPendingPlanSubscription(input.clinicId, planSlug);
  }

  const now = new Date().toISOString();
  // Preserva participação no Programa Fundadores; limites vêm do snapshot/contrato.
  const keepFounder = isFounderProgramMember(sub);

  const courtesyItems = (proposal.items || [])
    .filter((i) => i.included && i.is_gratuity)
    .map((i) => ({
      kind: i.item_kind,
      key: i.item_key,
      quantity: i.quantity,
      display_name: i.display_name,
    }));
  const snapId = await insertContractSnapshot(
    draftProposalAcceptedSnapshot({
      clinicId: input.clinicId,
      subscriptionId: sub.id,
      planId: String(plan.id),
      planSlug,
      planName: String(plan.name || planSlug),
      amountCents: negotiatedCents,
      enabledModules,
      actorUserId: input.actorUserId,
      reason: `Aceite proposta ${proposal.id} v${proposal.version}`,
      proposalId: proposal.id,
      accessGrantOrigin: 'special_contract',
      maxUnits,
      maxUsers,
      catalogHintCents:
        plan.monthly_price_cents != null ? Number(plan.monthly_price_cents) : null,
      specialConditions: {
        expires_at: proposal.expires_at ?? null,
        courtesies: courtesyItems,
        extension_placeholders: extensionPlaceholders,
      },
    }),
  );

  const updates: Record<string, unknown> = {
    base_plan_id: plan.id,
    pending_plan_id: null,
    override_monthly_cents: negotiatedCents,
    enabled_modules: enabledModules,
    updated_at: now,
    access_grant_origin: 'special_contract',
    access_grant_conditions: withFounderProgramMember(
      {
        ...(sub.access_grant_conditions || {}),
        accepted_proposal_id: proposal.id,
        accepted_proposal_version: proposal.version,
        negotiated_plan_slug: planSlug,
        negotiated_plan_cents: negotiatedCents,
        capacity_max_units: maxUnits,
        capacity_max_users: maxUsers,
        extension_placeholders: extensionPlaceholders,
        // Extensões registradas não liberam add-on (Recebe etc.) sem fluxo próprio.
        extensions_auto_enabled: false,
        proposal_items: (proposal.items || []).map((i) => ({
          kind: i.item_kind,
          key: i.item_key,
          included: i.included,
          quantity: i.quantity,
          unit_price_cents: i.unit_price_cents,
          is_gratuity: i.is_gratuity,
        })),
        // Não estende benefícios a novos itens sem previsão — só o que está na proposta.
        benefits_locked_to_proposal: true,
      },
      keepFounder,
    ),
  };
  if (snapId) {
    updates.current_contract_snapshot_id = snapId;
    updates.pending_contract_snapshot_id = null;
  }
  // Aceite com capacidade contratada: não reativa is_beta (senão bypassa limites).
  if (keepFounder && (sub.status === 'beta' || sub.status === 'trialing') && maxUsers == null) {
    updates.is_beta = true;
  }

  // Aceite não inicia cobrança MP. Só reabre canceled→pending_payment sem vigência paga.
  const revive = subscriptionStatusAfterProposalAccept({
    status: sub.status,
    current_period_end: sub.current_period_end,
    access_grant_conditions: sub.access_grant_conditions,
  });
  if (revive.status) {
    updates.status = revive.status;
  }
  if (revive.clearCanceledAt) {
    updates.canceled_at = null;
  }

  const { error: upErr } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update(updates)
    .eq('clinic_id', input.clinicId);
  if (upErr) throw upErr;

  // Supersede outras sent/draft da clínica.
  await supabaseAdmin
    .from('hub_platform_commercial_proposals')
    .update({ status: 'superseded', updated_at: now })
    .eq('clinic_id', input.clinicId)
    .in('status', ['draft', 'sent'])
    .neq('id', proposal.id);

  const { data: accepted, error: accErr } = await supabaseAdmin
    .from('hub_platform_commercial_proposals')
    .update({
      status: 'accepted',
      accepted_at: now,
      accepted_by_user_id: input.actorUserId,
      financial_authorization_at: now,
      resulting_snapshot_id: snapId,
      updated_at: now,
    })
    .eq('id', proposal.id)
    .select('*')
    .single();
  if (accErr) throw accErr;

  await supabaseAdmin.from('hub_platform_billing_events').insert({
    clinic_id: input.clinicId,
    subscription_id: sub.id,
    event_type: 'commercial_proposal_accepted',
    details_sanitized: {
      proposal_id: proposal.id,
      version: proposal.version,
      plan_slug: planSlug,
      negotiated_cents: negotiatedCents,
      snapshot_id: snapId,
      revenue_started: false,
    },
    actor_type: 'clinic',
    correlation_id: `proposal_accept:${proposal.id}`,
    from_state: sub.status,
    to_state: typeof updates.status === 'string' ? updates.status : sub.status,
  });

  const fresh = await getCommercialProposal(proposal.id, input.clinicId);
  return {
    proposal: fresh || ({ ...(accepted as CommercialProposalRow), items: proposal.items } as CommercialProposalRow),
    subscriptionId: sub.id,
  };
}
