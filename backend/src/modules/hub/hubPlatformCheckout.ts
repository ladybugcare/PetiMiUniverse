/**
 * Fase 1A — Checkout SaaS Hub (anti-duplicidade / intents).
 * Domínio: mensalidade PetMi ←→ estabelecimento. Não misturar com Recebe/comandas.
 */
import { createHash, randomUUID } from 'crypto';
import { supabaseAdmin } from '../../config/supabase.js';
import {
  defaultModulesForPlanSlug,
  entitlementsForSoloPrimary,
  isSoloPrimaryModule,
  type SoloPrimaryModule,
  VET_SOLO_PLAN_SLUG,
} from './hubPlanDefaults.js';
import {
  assertQuotedPriceMatchesLaunchCatalog,
  CatalogPriceDivergenceError,
  draftIntentQuoteSnapshot,
  insertContractSnapshot,
} from './hubContractSnapshot.js';
import {
  chargeAmountCentsForSubscription,
  createPendingPlanSubscription,
  deferredBillingStartForSubscription,
  getClinicSubscription,
  HubPlanError,
  negotiatedCompositionForPlanSlug,
  overrideCentsForPlanSlug,
  type ClinicHubSubscriptionRow,
} from './hubSubscriptionService.js';
import {
  cancelMercadoPagoPreapproval,
  createMercadoPagoPreapproval,
  fetchMercadoPagoPreapproval,
  isDefinitiveMpCreateRejection,
  mercadoPagoAccessToken,
  mercadoPagoConfigured,
  mercadoPagoProviderEnvFromToken,
  MercadoPagoApiError,
  normalizeCheckoutPayerEmail,
  preapprovalCheckoutUrl,
  type MercadoPagoPreapproval,
} from './hubMercadoPago.js';

export type CheckoutIntentState =
  | 'created'
  | 'mp_submitted'
  | 'mp_confirmed'
  | 'failed'
  | 'outcome_unknown'
  | 'abandoned';

export type HubCheckoutIntentRow = {
  id: string;
  clinic_id: string;
  subscription_id: string | null;
  idempotency_key: string;
  request_hash: string;
  plan_slug: string;
  plan_id: string;
  amount_cents: number;
  currency: string;
  billing_period: string;
  external_reference: string;
  provider_env: 'test' | 'prod' | 'unknown';
  state: CheckoutIntentState;
  execution_token: string | null;
  mp_preapproval_id: string | null;
  init_point: string | null;
  sandbox_init_point: string | null;
  payer_email: string | null;
  last_error: string | null;
  mp_submitted_at: string | null;
  mp_confirmed_at: string | null;
  created_by_user_id: string | null;
  created_at: string;
  updated_at: string;
};

export class HubCheckoutConflictError extends Error {
  readonly code = 'CHECKOUT_CONFLICT';
  constructor(message: string) {
    super(message);
    this.name = 'HubCheckoutConflictError';
  }
}

export class HubCheckoutBlockedError extends Error {
  readonly code = 'CHECKOUT_BLOCKED';
  constructor(message: string) {
    super(message);
    this.name = 'HubCheckoutBlockedError';
  }
}

const INFLIGHT_STATES: CheckoutIntentState[] = ['created', 'mp_submitted', 'outcome_unknown'];

/** Status MP que ainda podem gerar autorização/cobrança — bloqueiam nova criação. */
export const CHARGEABLE_OR_PENDING_MP_STATUSES = new Set([
  'pending',
  'authorized',
  'paused',
  'pending_or_active_legacy',
]);

export function mercadoPagoProviderEnv(): 'test' | 'prod' | 'unknown' {
  return mercadoPagoProviderEnvFromToken(mercadoPagoAccessToken());
}

export function buildCheckoutRequestHash(input: {
  planSlug: string;
  amountCents: number;
  billingPeriod: string;
  currency: string;
  providerEnv: string;
}): string {
  const canonical = [
    input.planSlug.trim().toLowerCase(),
    String(input.amountCents),
    input.billingPeriod,
    input.currency.toUpperCase(),
    input.providerEnv,
  ].join('|');
  return createHash('sha256').update(canonical).digest('hex');
}

export function buildIntentExternalReference(intentId: string): string {
  return `hub_sub_intent_${intentId.replace(/-/g, '')}`;
}

type PaidPlanRow = {
  id: string;
  slug: string;
  name: string;
  monthly_price_cents: number | null;
  active: boolean;
};

async function getPaidPlanBySlug(slug: string): Promise<PaidPlanRow> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_plans')
    .select('id, slug, name, monthly_price_cents, active')
    .eq('slug', slug)
    .maybeSingle();
  if (error) throw error;
  const plan = data as PaidPlanRow | null;
  if (!plan || !plan.active || plan.slug === 'beta' || plan.monthly_price_cents == null) {
    throw new HubPlanError('Plano indisponível para assinatura.');
  }
  return plan;
}

function mapIntent(row: Record<string, unknown>): HubCheckoutIntentRow {
  return {
    id: String(row.id),
    clinic_id: String(row.clinic_id),
    subscription_id: (row.subscription_id as string) || null,
    idempotency_key: String(row.idempotency_key),
    request_hash: String(row.request_hash),
    plan_slug: String(row.plan_slug),
    plan_id: String(row.plan_id),
    amount_cents: Number(row.amount_cents),
    currency: String(row.currency || 'BRL'),
    billing_period: String(row.billing_period || 'month'),
    external_reference: String(row.external_reference),
    provider_env: (row.provider_env as HubCheckoutIntentRow['provider_env']) || 'unknown',
    state: row.state as CheckoutIntentState,
    execution_token: (row.execution_token as string) || null,
    mp_preapproval_id: (row.mp_preapproval_id as string) || null,
    init_point: (row.init_point as string) || null,
    sandbox_init_point: (row.sandbox_init_point as string) || null,
    payer_email: (row.payer_email as string) || null,
    last_error: (row.last_error as string) || null,
    mp_submitted_at: (row.mp_submitted_at as string) || null,
    mp_confirmed_at: (row.mp_confirmed_at as string) || null,
    created_by_user_id: (row.created_by_user_id as string) || null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

async function fetchIntentById(id: string): Promise<HubCheckoutIntentRow | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data ? mapIntent(data as Record<string, unknown>) : null;
}

/**
 * Cotação somente leitura (+ cria assinatura se a clínica ainda não tiver uma).
 * NÃO grava pending_plan_id / base_plan_id aqui — efeitos comerciais só no intent vencedor.
 */
export async function resolveCheckoutQuote(
  clinicId: string,
  planSlug: string,
  opts?: { primaryModule?: SoloPrimaryModule | null },
): Promise<{
  plan: PaidPlanRow;
  amountCents: number;
  sub: ClinicHubSubscriptionRow;
  entitlementsSnapshot: {
    enabled_modules: string[];
    plan_slug: string;
    plan_id: string;
    solo_primary_module?: SoloPrimaryModule;
    disabled_operational_areas?: string[];
    max_users?: number | null;
    max_units?: number | null;
    composition_source?: 'catalog' | 'accepted_proposal';
  };
  negotiatedComposition: ReturnType<typeof negotiatedCompositionForPlanSlug>;
  deferredBillingUntil: string | null;
}> {
  const plan = await getPaidPlanBySlug(planSlug);
  let sub = await getClinicSubscription(clinicId);
  if (!sub) {
    // Clínica nova: precisa de linha de assinatura; ainda sem mutar plano comercial alvo.
    sub = await createPendingPlanSubscription(clinicId, planSlug);
  }
  try {
    assertQuotedPriceMatchesLaunchCatalog(plan.slug, plan.monthly_price_cents);
  } catch (e) {
    if (e instanceof CatalogPriceDivergenceError) {
      throw new HubCheckoutBlockedError(e.message);
    }
    throw e;
  }
  const amountCents = chargeAmountCentsForSubscription(
    plan.slug,
    plan.monthly_price_cents!,
    sub,
  );

  const negotiated = negotiatedCompositionForPlanSlug(plan.slug, sub);

  let enabled_modules = defaultModulesForPlanSlug(plan.slug);
  let soloPrimary: SoloPrimaryModule | undefined;
  let disabledAreas: string[] | undefined;
  if (plan.slug === VET_SOLO_PLAN_SLUG) {
    if (!opts?.primaryModule || !isSoloPrimaryModule(opts.primaryModule)) {
      throw new HubCheckoutBlockedError(
        'O plano Solo exige a escolha de um módulo incluso (clinic, grooming, boarding ou pickup).',
      );
    }
    soloPrimary = opts.primaryModule;
    const solo = entitlementsForSoloPrimary(soloPrimary);
    enabled_modules = solo.enabled_modules;
    disabledAreas = solo.disabled_operational_areas;
  } else if (negotiated.applies && negotiated.enabledModules?.length) {
    // Proposta aceita: composição integral (módulos/capacidade), não só override de preço.
    enabled_modules = negotiated.enabledModules;
  }

  return {
    plan,
    amountCents,
    sub,
    entitlementsSnapshot: {
      enabled_modules,
      plan_slug: plan.slug,
      plan_id: plan.id,
      ...(soloPrimary ? { solo_primary_module: soloPrimary } : {}),
      ...(disabledAreas ? { disabled_operational_areas: disabledAreas } : {}),
      ...(negotiated.applies
        ? {
            max_users: negotiated.maxUsers,
            max_units: negotiated.maxUnits,
            composition_source: 'accepted_proposal' as const,
          }
        : { composition_source: 'catalog' as const }),
    },
    negotiatedComposition: negotiated,
    deferredBillingUntil: deferredBillingStartForSubscription(sub),
  };
}

/**
 * @deprecated Preferir resolveCheckoutQuote + applyWinningIntentCommercialEffects.
 * Mantido para testes/legado; NÃO usar no fluxo de checkout concorrente.
 */
export async function stageCheckoutWithoutClearingMp(
  clinicId: string,
  planSlug: string,
): Promise<{ plan: PaidPlanRow; amountCents: number; sub: ClinicHubSubscriptionRow }> {
  const quote = await resolveCheckoutQuote(clinicId, planSlug);
  await applyWinningIntentCommercialEffects({
    clinicId,
    planId: quote.plan.id,
    planSlug: quote.plan.slug,
    enabledModules: quote.entitlementsSnapshot.enabled_modules,
    subscriptionStatus: quote.sub.status,
  });
  const fresh = (await getClinicSubscription(clinicId)) || quote.sub;
  return { plan: quote.plan, amountCents: quote.amountCents, sub: fresh };
}

/**
 * Aplica efeitos comerciais somente após o intent vencedor (claim/confirm).
 * Fonte de verdade do plano contratado = campos do intent, não um pending_plan_id corrido.
 */
export async function applyWinningIntentCommercialEffects(input: {
  clinicId: string;
  planId: string;
  planSlug: string;
  enabledModules: string[];
  subscriptionStatus: string;
  soloPrimaryModule?: SoloPrimaryModule | null;
  /** Se true, mantém status trialing (contratação antecipada — sem ativar cobrança agora). */
  keepTrialing?: boolean;
  deferredBillingUntil?: string | null;
}): Promise<void> {
  const switchingLive =
    input.subscriptionStatus === 'beta' ||
    input.subscriptionStatus === 'active' ||
    input.subscriptionStatus === 'trialing';
  const now = new Date().toISOString();
  const updates: Record<string, unknown> = { updated_at: now };
  // Nunca zerar mp_preapproval_id.
  if (switchingLive) {
    updates.pending_plan_id = input.planId;
    // Contratação antecipada no trial: não muda status nem módulos vigentes do trial.
    if (input.keepTrialing || input.subscriptionStatus === 'trialing') {
      updates.status = 'trialing';
      const sub = await getClinicSubscription(input.clinicId);
      updates.access_grant_conditions = {
        ...(sub?.access_grant_conditions || {}),
        early_contract_plan_id: input.planId,
        early_contract_plan_slug: input.planSlug,
        early_contract_modules: input.enabledModules,
        early_contract_solo_primary: input.soloPrimaryModule ?? null,
        deferred_billing_until: input.deferredBillingUntil ?? null,
        financial_authorization_at: now,
      };
    }
  } else if (
    input.subscriptionStatus === 'pending_payment' ||
    input.subscriptionStatus === 'canceled' ||
    input.subscriptionStatus === 'past_due'
  ) {
    const sub = await getClinicSubscription(input.clinicId);
    const negotiated = sub ? negotiatedCompositionForPlanSlug(input.planSlug, sub) : null;
    updates.base_plan_id = input.planId;
    updates.pending_plan_id = null;
    if (input.subscriptionStatus !== 'past_due') {
      updates.status = 'pending_payment';
    }
    // Proposta aceita: não apagar is_beta/módulos negociados no claim do intent.
    if (negotiated?.applies) {
      if (negotiated.enabledModules?.length) {
        updates.enabled_modules = negotiated.enabledModules;
      }
      if (negotiated.preserveFounder) {
        updates.is_beta = true;
        updates.access_grant_origin = 'founder_beta';
      }
    } else {
      updates.is_beta = false;
      updates.enabled_modules = input.enabledModules;
    }
    if (input.soloPrimaryModule) {
      updates.access_grant_conditions = {
        ...(sub?.access_grant_conditions || {}),
        solo_primary_module: input.soloPrimaryModule,
      };
    }
  }

  const { error } = await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update(updates)
    .eq('clinic_id', input.clinicId);
  if (error) throw error;
}

export async function findInflightCheckoutIntent(
  clinicId: string,
): Promise<HubCheckoutIntentRow | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .select('*')
    .eq('clinic_id', clinicId)
    .in('state', INFLIGHT_STATES)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ? mapIntent(data as Record<string, unknown>) : null;
}

/** Preapprovals locais ainda aptos a autorizar/cobrar. */
export async function findBlockingPreapproval(clinicId: string): Promise<{
  id: string;
  mp_preapproval_id: string;
  status: string;
  init_point: string | null;
  sandbox_init_point: string | null;
  external_reference: string;
  checkout_intent_id: string | null;
} | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_platform_preapprovals')
    .select(
      'id, mp_preapproval_id, status, init_point, sandbox_init_point, external_reference, checkout_intent_id, chargeable_current',
    )
    .eq('clinic_id', clinicId)
    .eq('chargeable_current', true)
    .maybeSingle();
  if (error) {
    // Tabela ainda não migrada: fallback no ponteiro da assinatura.
    if (String(error.message || '').includes('hub_platform_preapprovals')) {
      return findBlockingPreapprovalLegacy(clinicId);
    }
    throw error;
  }
  if (!data) return findBlockingPreapprovalLegacy(clinicId);
  const status = String((data as { status: string }).status || '').toLowerCase();
  if (!CHARGEABLE_OR_PENDING_MP_STATUSES.has(status) && status !== 'pending_or_active_legacy') {
    return null;
  }
  return {
    id: String((data as { id: string }).id),
    mp_preapproval_id: String((data as { mp_preapproval_id: string }).mp_preapproval_id),
    status,
    init_point: ((data as { init_point?: string | null }).init_point as string) || null,
    sandbox_init_point:
      ((data as { sandbox_init_point?: string | null }).sandbox_init_point as string) || null,
    external_reference: String((data as { external_reference: string }).external_reference),
    checkout_intent_id:
      ((data as { checkout_intent_id?: string | null }).checkout_intent_id as string) || null,
  };
}

async function findBlockingPreapprovalLegacy(clinicId: string): Promise<{
  id: string;
  mp_preapproval_id: string;
  status: string;
  init_point: string | null;
  sandbox_init_point: string | null;
  external_reference: string;
  checkout_intent_id: string | null;
} | null> {
  const sub = await getClinicSubscription(clinicId);
  if (!sub?.mp_preapproval_id) return null;
  // Qualquer ponteiro legado ainda presente bloqueia nova criação até confirmação remota de cancelamento.
  return {
    id: 'legacy',
    mp_preapproval_id: sub.mp_preapproval_id,
    status:
      sub.status === 'active'
        ? 'authorized'
        : sub.status === 'canceled'
          ? 'unknown_legacy'
          : 'pending',
    init_point: null,
    sandbox_init_point: null,
    external_reference: clinicId,
    checkout_intent_id: null,
  };
}

async function claimCheckoutIntent(intentId: string): Promise<HubCheckoutIntentRow | null> {
  const { data, error } = await supabaseAdmin.rpc('hub_platform_claim_checkout_intent', {
    p_intent_id: intentId,
  });
  if (error) {
    if (String(error.message || '').includes('hub_platform_claim_checkout_intent')) {
      // Fallback TS (testes / migration ausente): update condicional.
      return claimCheckoutIntentFallback(intentId);
    }
    throw error;
  }
  if (!data) return null;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;
  return mapIntent(row as Record<string, unknown>);
}

async function claimCheckoutIntentFallback(intentId: string): Promise<HubCheckoutIntentRow | null> {
  const token = randomUUID();
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .update({
      state: 'mp_submitted',
      mp_submitted_at: now,
      updated_at: now,
      execution_token: token,
    })
    .eq('id', intentId)
    .eq('state', 'created')
    .select('*')
    .maybeSingle();
  if (error) throw error;
  return data ? mapIntent(data as Record<string, unknown>) : null;
}

async function markIntentOutcomeUnknown(intentId: string, lastError: string): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .update({
      state: 'outcome_unknown',
      last_error: lastError.slice(0, 2000),
      updated_at: now,
    })
    .eq('id', intentId)
    .in('state', ['mp_submitted', 'outcome_unknown']);
  if (error) throw error;
}

/** Rejeição definitiva do MP (4xx) — nada criado remotamente; libera novo checkout. */
async function markIntentFailed(intentId: string, lastError: string): Promise<void> {
  const now = new Date().toISOString();
  const { error } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .update({
      state: 'failed',
      last_error: lastError.slice(0, 2000),
      updated_at: now,
    })
    .eq('id', intentId)
    .in('state', ['mp_submitted', 'outcome_unknown', 'created']);
  if (error) throw error;
}

async function confirmIntentWithPreapproval(input: {
  intent: HubCheckoutIntentRow;
  preapproval: MercadoPagoPreapproval;
  executionToken: string;
}): Promise<HubCheckoutIntentRow> {
  const now = new Date().toISOString();
  const { preapproval } = input;
  const checkoutUrl = preapprovalCheckoutUrl(preapproval);

  const { data, error } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .update({
      state: 'mp_confirmed',
      mp_preapproval_id: preapproval.id,
      init_point: preapproval.init_point || checkoutUrl,
      sandbox_init_point: preapproval.sandbox_init_point || null,
      mp_confirmed_at: now,
      updated_at: now,
      last_error: null,
    })
    .eq('id', input.intent.id)
    .eq('state', 'mp_submitted')
    .eq('execution_token', input.executionToken)
    .select('*')
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    // Outro confirmou ou estado mudou — releitura.
    const fresh = await fetchIntentById(input.intent.id);
    if (fresh?.mp_preapproval_id) return fresh;
    throw new HubCheckoutBlockedError(
      'Checkout em estado inconsistente após resposta do Mercado Pago. Aguarde reconciliação.',
    );
  }

  const confirmed = mapIntent(data as Record<string, unknown>);

  // Desmarca chargeable_current anteriores do mesmo clinic (histórico preservado).
  await supabaseAdmin
    .from('hub_platform_preapprovals')
    .update({ chargeable_current: false, updated_at: now })
    .eq('clinic_id', confirmed.clinic_id)
    .eq('chargeable_current', true);

  const mpStatus = String(preapproval.status || 'pending').toLowerCase();
  const { error: preErr } = await supabaseAdmin.from('hub_platform_preapprovals').upsert(
    {
      clinic_id: confirmed.clinic_id,
      subscription_id: confirmed.subscription_id,
      checkout_intent_id: confirmed.id,
      mp_preapproval_id: preapproval.id,
      external_reference: confirmed.external_reference,
      provider_env: confirmed.provider_env,
      status: mpStatus,
      amount_cents: confirmed.amount_cents,
      currency: confirmed.currency,
      billing_period: confirmed.billing_period,
      init_point: confirmed.init_point,
      sandbox_init_point: confirmed.sandbox_init_point,
      chargeable_current: CHARGEABLE_OR_PENDING_MP_STATUSES.has(mpStatus),
      legacy_clinic_external_reference: false,
      raw_snapshot: preapproval as unknown as Record<string, unknown>,
      updated_at: now,
    },
    { onConflict: 'mp_preapproval_id' },
  );
  if (preErr && !String(preErr.message || '').includes('hub_platform_preapprovals')) {
    throw preErr;
  }

  // Ponteiro vigente na assinatura — sem apagar histórico.
  await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({ mp_preapproval_id: preapproval.id, updated_at: now })
    .eq('clinic_id', confirmed.clinic_id);

  return confirmed;
}

function intentCheckoutUrl(intent: HubCheckoutIntentRow): string | null {
  const token = mercadoPagoAccessToken() || '';
  if (token.startsWith('TEST-')) {
    return intent.sandbox_init_point || intent.init_point || null;
  }
  return intent.init_point || intent.sandbox_init_point || null;
}

export type RunPlatformCheckoutInput = {
  clinicId: string;
  userId: string;
  payerEmail: string;
  planSlug: string;
  idempotencyKey: string;
  backUrl: string;
  /** Obrigatório para Solo (`vet_solo`). */
  primaryModule?: SoloPrimaryModule | null;
  /**
   * Autorização financeira explícita (obrigatória na contratação antecipada durante trial).
   * Não inicia cobrança antes do fim do trial — apenas agenda o start_date no MP.
   */
  financialAuthorization?: boolean;
};

export type RunPlatformCheckoutResult = {
  init_point: string;
  preapproval_id: string;
  checkout_intent_id: string;
  reused: boolean;
  external_reference: string;
};

/**
 * Fluxo completo Fase 1A: quote read-only → intent → claim → POST MP → confirm → efeitos comerciais do vencedor.
 */
export async function runPlatformCheckout(
  input: RunPlatformCheckoutInput,
): Promise<RunPlatformCheckoutResult> {
  if (!mercadoPagoConfigured()) {
    throw new HubPlanError(
      'Mercado Pago ainda não está configurado neste ambiente. Defina MERCADOPAGO_ACCESS_TOKEN no servidor.',
    );
  }

  const providerEnv = mercadoPagoProviderEnv();
  // Somente leitura / ensure subscription row — sem pending_plan_id ainda.
  const quote = await resolveCheckoutQuote(input.clinicId, input.planSlug, {
    primaryModule: input.primaryModule,
  });

  // Contratação antecipada no trial: exige autorização financeira; cobrança só após o trial.
  if (quote.deferredBillingUntil && !input.financialAuthorization) {
    throw new HubCheckoutBlockedError(
      'Durante o trial, a contratação antecipada exige autorização financeira explícita. A cobrança só inicia após o término do período de avaliação.',
    );
  }

  const requestHash = buildCheckoutRequestHash({
    planSlug: quote.plan.slug,
    amountCents: quote.amountCents,
    billingPeriod: 'month',
    currency: 'BRL',
    providerEnv,
  });

  // 1) Intent em voo existente (qualquer key)
  let inflight = await findInflightCheckoutIntent(input.clinicId);
  // Rejeição 4xx já conhecida (ex.: payer/collector) sem preapproval — libera retry.
  if (
    inflight &&
    inflight.state === 'outcome_unknown' &&
    !inflight.mp_preapproval_id &&
    isDefinitiveMpCreateRejection(inflight.last_error)
  ) {
    await markIntentFailed(
      inflight.id,
      inflight.last_error || '[mp_client_4xx] rejeição definitiva anterior',
    );
    inflight = null;
  }
  if (inflight) {
    if (inflight.state === 'outcome_unknown' || inflight.state === 'mp_submitted') {
      throw new HubCheckoutBlockedError(
        'Já existe uma contratação em andamento com resultado remoto pendente ou desconhecido. Não criamos outra recorrência automaticamente — aguarde reconciliação ou suporte.',
      );
    }
    if (inflight.state === 'created') {
      if (inflight.request_hash !== requestHash) {
        if (inflight.idempotency_key === input.idempotencyKey) {
          throw new HubCheckoutConflictError(
            'Não foi possível repetir esta solicitação com os mesmos dados. Tente novamente.',
          );
        }
        // Perdedor: sem efeitos comerciais colaterais (não tocamos pending_plan_id).
        throw new HubCheckoutBlockedError(
          'Já existe um checkout em preparação para este estabelecimento. Conclua ou aguarde antes de iniciar outro.',
        );
      }
      return executeClaimedCreate({
        intent: inflight,
        planName: quote.plan.name,
        payerEmail: input.payerEmail,
        backUrl: input.backUrl,
        reused: true,
        subscriptionStatus: quote.sub.status,
        enabledModules: quote.entitlementsSnapshot.enabled_modules,
        soloPrimaryModule: quote.entitlementsSnapshot.solo_primary_module ?? null,
        deferredBillingUntil: quote.deferredBillingUntil,
      });
    }
  }

  // 2) Preapproval pendente/autorizado ainda cobrável → reusar link se possível; nunca criar outro
  //    Exceção: pending com payer_email diferente → cancela só o pending e libera novo create (sem duplicar cobrança).
  let blocking = await findBlockingPreapproval(input.clinicId);
  if (blocking) {
    const released = await releasePendingPreapprovalForPayerEmailChange({
      clinicId: input.clinicId,
      blocking,
      newPayerEmail: input.payerEmail,
    });
    if (released) {
      blocking = null;
    }
  }
  if (blocking) {
    const remoteOk = await ensureRemoteStillBlocks(blocking.mp_preapproval_id);
    if (remoteOk.blocks) {
      const url =
        preapprovalCheckoutUrl({
          id: blocking.mp_preapproval_id,
          status: blocking.status,
          init_point: blocking.init_point || undefined,
          sandbox_init_point: blocking.sandbox_init_point || undefined,
        }) ||
        blocking.init_point ||
        blocking.sandbox_init_point;
      if (url && (blocking.status === 'pending' || blocking.status === 'pending_or_active_legacy')) {
        return {
          init_point: url,
          preapproval_id: blocking.mp_preapproval_id,
          checkout_intent_id: blocking.checkout_intent_id || 'legacy',
          reused: true,
          external_reference: blocking.external_reference,
        };
      }
      throw new HubCheckoutBlockedError(
        'Já existe uma recorrência anterior ainda apta a autorizar ou cobrar no Mercado Pago. Cancele-a de forma efetiva antes de criar outra.',
      );
    }
  }

  // 3) Idempotency key existente
  const { data: byKey, error: byKeyErr } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .select('*')
    .eq('clinic_id', input.clinicId)
    .eq('idempotency_key', input.idempotencyKey)
    .maybeSingle();
  if (byKeyErr && !String(byKeyErr.message || '').includes('hub_platform_checkout_intents')) {
    throw byKeyErr;
  }
  if (byKey) {
    const existing = mapIntent(byKey as Record<string, unknown>);
    if (existing.request_hash !== requestHash) {
      throw new HubCheckoutConflictError(
        'Não foi possível repetir esta solicitação com os mesmos dados. Tente novamente.',
      );
    }
    if (existing.state === 'mp_confirmed' && existing.mp_preapproval_id) {
      const url = intentCheckoutUrl(existing);
      if (!url) {
        throw new HubCheckoutBlockedError('Checkout confirmado sem link utilizável.');
      }
      return {
        init_point: url,
        preapproval_id: existing.mp_preapproval_id,
        checkout_intent_id: existing.id,
        reused: true,
        external_reference: existing.external_reference,
      };
    }
    if (existing.state === 'outcome_unknown' || existing.state === 'mp_submitted') {
      throw new HubCheckoutBlockedError(
        'Checkout anterior com esta chave está com resultado desconhecido ou já submetido ao Mercado Pago. Não repetimos o POST automaticamente.',
      );
    }
    if (existing.state === 'created') {
      return executeClaimedCreate({
        intent: existing,
        planName: quote.plan.name,
        payerEmail: input.payerEmail,
        backUrl: input.backUrl,
        reused: true,
        subscriptionStatus: quote.sub.status,
        enabledModules: quote.entitlementsSnapshot.enabled_modules,
        soloPrimaryModule: quote.entitlementsSnapshot.solo_primary_module ?? null,
        deferredBillingUntil: quote.deferredBillingUntil,
      });
    }
    if (existing.state === 'failed' || existing.state === 'abandoned') {
      throw new HubCheckoutConflictError(
        'A tentativa anterior de pagamento não concluiu. Tente novamente para abrir uma nova autorização.',
      );
    }
  }

  // 4) Criar intent (plano/valor/entitlements no intent — antes do MP; sem mutar assinatura ainda)
  const intentId = randomUUID();
  const externalReference = buildIntentExternalReference(intentId);
  const now = new Date().toISOString();
  const insertRow = {
    id: intentId,
    clinic_id: input.clinicId,
    subscription_id: quote.sub.id,
    idempotency_key: input.idempotencyKey,
    request_hash: requestHash,
    plan_slug: quote.plan.slug,
    plan_id: quote.plan.id,
    amount_cents: quote.amountCents,
    currency: 'BRL',
    billing_period: 'month',
    entitlements_snapshot: quote.entitlementsSnapshot,
    external_reference: externalReference,
    provider_env: providerEnv,
    state: 'created',
    payer_email: input.payerEmail,
    created_by_user_id: input.userId,
    created_at: now,
    updated_at: now,
  };

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .insert(insertRow)
    .select('*')
    .maybeSingle();

  if (insertErr) {
    // Corrida: unique inflight ou idempotency — perdedor sem efeitos comerciais.
    if (insertErr.code === '23505') {
      const again = await findInflightCheckoutIntent(input.clinicId);
      if (again) {
        if (again.request_hash !== requestHash) {
          throw new HubCheckoutBlockedError(
            'Checkout concorrente detectado para este estabelecimento.',
          );
        }
        return executeClaimedCreate({
          intent: again,
          planName: quote.plan.name,
          payerEmail: input.payerEmail,
          backUrl: input.backUrl,
          reused: true,
          subscriptionStatus: quote.sub.status,
          enabledModules: quote.entitlementsSnapshot.enabled_modules,
          soloPrimaryModule: quote.entitlementsSnapshot.solo_primary_module ?? null,
          deferredBillingUntil: quote.deferredBillingUntil,
        });
      }
      throw new HubCheckoutBlockedError(
        'Não foi possível criar o checkout por conflito de concorrência. Tente novamente em instantes.',
      );
    }
    if (String(insertErr.message || '').includes('hub_platform_checkout_intents')) {
      throw new HubPlanError(
        'Migration 207 (checkout intents) ainda não aplicada neste ambiente.',
      );
    }
    throw insertErr;
  }

  const intent = mapIntent((inserted || insertRow) as Record<string, unknown>);
  const negotiated = quote.negotiatedComposition;
  const quoteSnapId = await insertContractSnapshot(
    draftIntentQuoteSnapshot({
      clinicId: input.clinicId,
      subscriptionId: quote.sub.id,
      planId: quote.plan.id,
      planSlug: quote.plan.slug,
      planName: quote.plan.name,
      amountCents: quote.amountCents,
      enabledModules: quote.entitlementsSnapshot.enabled_modules,
      checkoutIntentId: intent.id,
      overrideMonthlyCents: overrideCentsForPlanSlug(quote.plan.slug, quote.sub),
      maxUsers: negotiated.applies ? negotiated.maxUsers : null,
      maxUnits: negotiated.applies ? negotiated.maxUnits : null,
      catalogHintCents: quote.plan.monthly_price_cents ?? null,
      specialConditions: negotiated.applies ? negotiated.specialConditions : undefined,
      accessGrantOrigin: negotiated.preserveFounder
        ? 'founder_beta'
        : negotiated.applies
          ? 'special_contract'
          : 'paid_contract',
    }),
  );
  if (quoteSnapId) {
    // Pendente NÃO substitui current_contract_snapshot_id.
    await supabaseAdmin
      .from('clinic_hub_subscriptions')
      .update({
        pending_contract_snapshot_id: quoteSnapId,
        updated_at: new Date().toISOString(),
      })
      .eq('clinic_id', input.clinicId);
  }
  return executeClaimedCreate({
    intent,
    planName: quote.plan.name,
    payerEmail: input.payerEmail,
    backUrl: input.backUrl,
    reused: false,
    subscriptionStatus: quote.sub.status,
    enabledModules: quote.entitlementsSnapshot.enabled_modules,
    soloPrimaryModule: quote.entitlementsSnapshot.solo_primary_module ?? null,
    deferredBillingUntil: quote.deferredBillingUntil,
  });
}

/**
 * Se há preapproval ainda `pending` (não autorizado) com e-mail de pagador diferente,
 * cancela só essa tentativa remota e libera um novo create — sem tocar em authorized/paused.
 */
export async function releasePendingPreapprovalForPayerEmailChange(input: {
  clinicId: string;
  blocking: {
    mp_preapproval_id: string;
    status: string;
    checkout_intent_id: string | null;
  };
  newPayerEmail: string;
}): Promise<boolean> {
  const st = String(input.blocking.status || '').toLowerCase();
  if (st !== 'pending' && st !== 'pending_or_active_legacy') {
    return false;
  }

  let previousEmail: string | null = null;
  if (input.blocking.checkout_intent_id && input.blocking.checkout_intent_id !== 'legacy') {
    const prevIntent = await fetchIntentById(input.blocking.checkout_intent_id);
    previousEmail = prevIntent?.payer_email ?? null;
  }

  const prevNorm = normalizeCheckoutPayerEmail(previousEmail);
  const nextNorm = normalizeCheckoutPayerEmail(input.newPayerEmail);
  if (!nextNorm) return false;
  // Mesmo e-mail (ou legado sem e-mail gravado e sem indício de correção) → mantém bloqueio/reuse.
  if (prevNorm && prevNorm === nextNorm) return false;
  if (!prevNorm && st === 'pending_or_active_legacy') return false;

  try {
    await cancelMercadoPagoPreapproval(input.blocking.mp_preapproval_id);
  } catch {
    // Sem confirmação de cancelamento → não libera (evita duplicar recorrência).
    return false;
  }

  const now = new Date().toISOString();
  await supabaseAdmin
    .from('hub_platform_preapprovals')
    .update({
      chargeable_current: false,
      status: 'cancelled',
      cancelled_at: now,
      updated_at: now,
    })
    .eq('mp_preapproval_id', input.blocking.mp_preapproval_id);

  if (input.blocking.checkout_intent_id && input.blocking.checkout_intent_id !== 'legacy') {
    await supabaseAdmin
      .from('hub_platform_checkout_intents')
      .update({
        state: 'abandoned',
        last_error: 'payer_email_corrected',
        updated_at: now,
      })
      .eq('id', input.blocking.checkout_intent_id)
      .in('state', ['created', 'mp_confirmed', 'mp_submitted', 'outcome_unknown']);
  }

  // Libera o ponteiro vigente para o próximo intent; histórico permanece em hub_platform_preapprovals.
  await supabaseAdmin
    .from('clinic_hub_subscriptions')
    .update({ mp_preapproval_id: null, updated_at: now })
    .eq('clinic_id', input.clinicId)
    .eq('mp_preapproval_id', input.blocking.mp_preapproval_id);

  return true;
}

async function ensureRemoteStillBlocks(
  mpPreapprovalId: string,
): Promise<{ blocks: boolean; status?: string }> {
  try {
    const remote = await fetchMercadoPagoPreapproval(mpPreapprovalId);
    const st = String(remote.status || '').toLowerCase();
    if (st === 'cancelled' || st === 'canceled') {
      await supabaseAdmin
        .from('hub_platform_preapprovals')
        .update({
          chargeable_current: false,
          status: 'cancelled',
          cancelled_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('mp_preapproval_id', mpPreapprovalId);
      return { blocks: false, status: st };
    }
    return { blocks: CHARGEABLE_OR_PENDING_MP_STATUSES.has(st) || st === 'pending', status: st };
  } catch {
    // Sem confirmação remota de encerramento → conservador: bloqueia nova criação.
    return { blocks: true };
  }
}

async function executeClaimedCreate(input: {
  intent: HubCheckoutIntentRow;
  planName: string;
  payerEmail: string;
  backUrl: string;
  reused: boolean;
  subscriptionStatus: string;
  enabledModules?: string[];
  soloPrimaryModule?: SoloPrimaryModule | null;
  deferredBillingUntil?: string | null;
}): Promise<RunPlatformCheckoutResult> {
  if (input.intent.state === 'mp_confirmed' && input.intent.mp_preapproval_id) {
    const url = intentCheckoutUrl(input.intent);
    if (!url) throw new HubCheckoutBlockedError('Checkout confirmado sem link.');
    return {
      init_point: url,
      preapproval_id: input.intent.mp_preapproval_id,
      checkout_intent_id: input.intent.id,
      reused: true,
      external_reference: input.intent.external_reference,
    };
  }

  if (input.intent.state === 'mp_submitted' || input.intent.state === 'outcome_unknown') {
    throw new HubCheckoutBlockedError(
      'Este checkout já foi submetido ao Mercado Pago (ou o resultado é desconhecido). Não repetimos o POST automaticamente.',
    );
  }

  if (input.intent.state !== 'created') {
    throw new HubCheckoutBlockedError(`Checkout em estado inválido: ${input.intent.state}`);
  }

  // Garante que o intent persiste o e-mail efetivamente enviado ao MP (correção no drawer).
  const payerNorm = normalizeCheckoutPayerEmail(input.payerEmail);
  if (
    payerNorm &&
    normalizeCheckoutPayerEmail(input.intent.payer_email) !== payerNorm
  ) {
    await supabaseAdmin
      .from('hub_platform_checkout_intents')
      .update({ payer_email: input.payerEmail.trim(), updated_at: new Date().toISOString() })
      .eq('id', input.intent.id)
      .eq('state', 'created');
  }

  const claimed = await claimCheckoutIntent(input.intent.id);
  if (!claimed) {
    // Outro processo claimou — releitura conservadora. Perdedor: zero efeito comercial.
    const fresh = await fetchIntentById(input.intent.id);
    if (!fresh) throw new HubCheckoutBlockedError('Intent de checkout desapareceu após claim.');
    if (fresh.state === 'mp_confirmed' && fresh.mp_preapproval_id) {
      const url = intentCheckoutUrl(fresh);
      if (!url) throw new HubCheckoutBlockedError('Checkout confirmado sem link.');
      return {
        init_point: url,
        preapproval_id: fresh.mp_preapproval_id,
        checkout_intent_id: fresh.id,
        reused: true,
        external_reference: fresh.external_reference,
      };
    }
    throw new HubCheckoutBlockedError(
      'Outro processo já está executando este checkout. Não repetimos a criação no Mercado Pago.',
    );
  }

  const executionToken = claimed.execution_token;
  if (!executionToken) {
    await markIntentOutcomeUnknown(claimed.id, 'Claim sem execution_token');
    throw new HubCheckoutBlockedError('Falha interna no claim do checkout.');
  }

  const enabledModules =
    input.enabledModules && input.enabledModules.length
      ? input.enabledModules
      : defaultModulesForPlanSlug(claimed.plan_slug);
  const keepTrialing = input.subscriptionStatus === 'trialing';

  // Efeitos comerciais somente do vencedor do claim, a partir dos campos do intent.
  await applyWinningIntentCommercialEffects({
    clinicId: claimed.clinic_id,
    planId: claimed.plan_id,
    planSlug: claimed.plan_slug,
    enabledModules,
    subscriptionStatus: input.subscriptionStatus,
    soloPrimaryModule: input.soloPrimaryModule,
    keepTrialing,
    deferredBillingUntil: input.deferredBillingUntil,
  });

  let preapproval: MercadoPagoPreapproval;
  try {
    preapproval = await createMercadoPagoPreapproval({
      reason: `PetMi Hub — ${input.planName}`,
      externalReference: claimed.external_reference,
      payerEmail: input.payerEmail,
      amountReais: claimed.amount_cents / 100,
      backUrl: input.backUrl,
      // Trial antecipado: start_date >= fim do trial → sem cobrança antes da expiração.
      billingStartAt: input.deferredBillingUntil,
    });
  } catch (e) {
    const msg = (e as Error).message || 'Falha ao criar preapproval';
    if (e instanceof MercadoPagoApiError && e.isDefinitiveClientRejection) {
      await markIntentFailed(claimed.id, `[mp_client_4xx] ${msg}`);
    } else {
      // Rede/5xx: pode ter criado no MP — conservador.
      await markIntentOutcomeUnknown(claimed.id, msg);
    }
    throw e;
  }

  try {
    const confirmed = await confirmIntentWithPreapproval({
      intent: claimed,
      preapproval,
      executionToken,
    });
    const url = intentCheckoutUrl(confirmed) || preapprovalCheckoutUrl(preapproval);
    if (!url) {
      await markIntentOutcomeUnknown(confirmed.id, 'MP sem init_point');
      throw new Error('Mercado Pago não devolveu o link de pagamento.');
    }
    return {
      init_point: url,
      preapproval_id: preapproval.id,
      checkout_intent_id: confirmed.id,
      reused: input.reused,
      external_reference: confirmed.external_reference,
    };
  } catch (e) {
    await markIntentOutcomeUnknown(
      claimed.id,
      (e as Error).message || 'Falha ao persistir resposta MP',
    );
    throw e;
  }
}

/** Resolve clínica a partir de external_reference (intent novo ou legado clinic_id). */
export async function resolveClinicIdFromExternalReference(
  externalReference: string | null | undefined,
): Promise<string | null> {
  const ref = String(externalReference || '').trim();
  if (!ref) return null;

  const { data: intent, error: intentErr } = await supabaseAdmin
    .from('hub_platform_checkout_intents')
    .select('clinic_id')
    .eq('external_reference', ref)
    .maybeSingle();
  if (!intentErr && intent?.clinic_id) return String(intent.clinic_id);

  const { data: pre, error: preErr } = await supabaseAdmin
    .from('hub_platform_preapprovals')
    .select('clinic_id')
    .eq('external_reference', ref)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!preErr && pre?.clinic_id) return String(pre.clinic_id);

  // Legado: external_reference = clinic_id (uuid)
  if (/^[0-9a-f-]{36}$/i.test(ref)) return ref;
  return null;
}
