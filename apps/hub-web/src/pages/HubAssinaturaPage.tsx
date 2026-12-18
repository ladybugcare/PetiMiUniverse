import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Award,
  Building2,
  Calendar,
  CalendarX2,
  Car,
  Check,
  CheckCircle2,
  CreditCard,
  Gift,
  Hotel,
  LayoutGrid,
  Receipt,
  Scissors,
  ShieldCheck,
  Stethoscope,
  Users,
} from 'lucide-react';
import { useAuth } from '@petimi/web-core';
import { HubModal, HubSidePanel, HubTabs, useAlert } from '@petimi/hub-ui';
import '@petimi/hub-ui/pages/clientes/clientes.css';
import '@petimi/hub-ui/pages/pets/wizard/pet-wizard.css';
import './hub-onboarding-page.css';
import {
  formatPlanPrice,
  hubSubscriptionApi,
  type HubBillingPayment,
  type HubCommercialProposal,
  type HubPaidPlan,
  type HubProposalLifecycle,
  type HubSubscriptionMe,
  type SoloPrimaryModule,
} from '../services/hubSubscriptionApi';
import { applyHubSubscriptionEntitlements } from '../services/hubSessionApi';
import {
  HUB_PLAN_HIGHLIGHT,
  SOLO_PRIMARY_MODULE_DESCRIPTIONS,
  SOLO_PRIMARY_MODULE_LABELS,
  capabilityCountLabel,
  commercialCapabilitiesForPlan,
  commercialPlanDisplayName,
  formatCapabilitiesLine,
  hubPlanPeopleLine,
  hubPlanUnitLine,
  mergeLaunchPaidPlans,
  type CommercialCapability,
} from '../constants/hubLaunchPlans';
import HubPlanCompareTable from '../components/HubPlanCompareTable';
import { getHubEnterpriseWhatsappHref } from '../constants/hubSupportWhatsapp';

const SOLO_MODULES = Object.keys(SOLO_PRIMARY_MODULE_LABELS) as SoloPrimaryModule[];

const SOLO_ICONS: Record<SoloPrimaryModule, React.ReactNode> = {
  clinic: <Stethoscope size={18} strokeWidth={1.75} aria-hidden />,
  grooming: <Scissors size={18} strokeWidth={1.75} aria-hidden />,
  boarding: <Hotel size={18} strokeWidth={1.75} aria-hidden />,
  pickup: <Car size={18} strokeWidth={1.75} aria-hidden />,
};

function capabilityIcon(key: string, size = 16): React.ReactNode {
  switch (key) {
    case 'clinic':
      return <Stethoscope size={size} strokeWidth={1.75} aria-hidden />;
    case 'grooming':
      return <Scissors size={size} strokeWidth={1.75} aria-hidden />;
    case 'boarding':
      return <Hotel size={size} strokeWidth={1.75} aria-hidden />;
    case 'pickup':
    case 'leva_traz':
      return <Car size={size} strokeWidth={1.75} aria-hidden />;
    default:
      return <LayoutGrid size={size} strokeWidth={1.75} aria-hidden />;
  }
}

type AssinaturaTab = 'minha' | 'planos' | 'propostas' | 'pagamentos';

type ReviewState = {
  planSlug: string;
  soloModule?: SoloPrimaryModule;
  idempotencyKey: string;
  /** E-mail do pagador MP — pode diferir do login; não altera cadastro Hub. */
  payerEmail: string;
};

function isValidPayerEmail(raw: string): boolean {
  const v = raw.trim();
  if (!v || v.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

/** Infere o módulo incluso do Solo a partir dos módulos habilitados na assinatura. */
function inferSoloPrimaryFromModules(modules: string[] | null | undefined): SoloPrimaryModule {
  const set = new Set(modules || []);
  if (set.has('clinic')) return 'clinic';
  if (set.has('grooming')) return 'grooming';
  if (set.has('boarding')) return 'boarding';
  if (set.has('pickup') || set.has('leva_traz')) return 'pickup';
  return 'clinic';
}

function defaultCheckoutPlanSlug(sub: HubSubscriptionMe['subscription']): string {
  return sub?.negotiated_plan_slug || sub?.base_plan_slug || 'solo';
}

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `hub_checkout_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `hub_checkout_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

/** Mensagens técnicas do checkout → texto para o CADMIN. */
function humanizeCheckoutError(raw: string): string {
  const msg = String(raw || '').trim();
  if (!msg) return 'Não foi possível abrir o Mercado Pago.';
  if (/chave de idempotência|nova chave|idempotency/i.test(msg)) {
    return 'A tentativa anterior de pagamento não concluiu. Tente de novo — vamos abrir uma nova autorização no Mercado Pago.';
  }
  if (/both payer and collector must be real or test users/i.test(msg)) {
    return 'Não foi possível abrir o pagamento neste ambiente de testes do Mercado Pago. Tente de novo em instantes ou fale com o suporte PetMi.';
  }
  if (/cancele-a de forma efetiva|cancele.*antes de criar outra/i.test(msg)) {
    return 'Para mudar de plano, cancele a renovação da assinatura atual e contrate o novo plano em seguida. Troca automática ainda não está disponível.';
  }
  if (/já existe|em andamento|conflito|preapproval|recorrência|aguardando/i.test(msg)) {
    return 'Já existe uma contratação em andamento para este estabelecimento. Aguarde a confirmação ou sincronize o retorno do Mercado Pago — não abriremos outra cobrança.';
  }
  if (/EXTERNAL_SERVICE_ERROR|mercadopago|502/i.test(msg) && msg.length < 40) {
    return 'O Mercado Pago não respondeu agora. Aguarde um momento e tente novamente.';
  }
  return msg;
}

function parseTab(raw: string | null): AssinaturaTab {
  if (raw === 'planos' || raw === 'propostas' || raw === 'pagamentos' || raw === 'minha') return raw;
  return 'minha';
}

/** Fase comercial da assinatura — guia o que Minha/Propostas/Pagamentos devem enfatizar. */
type CommercialPhase =
  | 'none'
  | 'trialing'
  | 'founder'
  | 'awaiting_payment'
  | 'active'
  | 'past_due'
  | 'closing'
  | 'canceled';

function periodStillActive(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return !Number.isNaN(t) && t > Date.now();
}

/**
 * Assinatura paga ainda com recorrência: novo checkout de *outro* plano precisa
 * cancelar antes (MVP sem upgrade in-place). Mesmo plano em past_due segue no retry.
 */
function needsCancelBeforePlanChange(
  sub: HubSubscriptionMe['subscription'],
  targetSlug: string | null | undefined,
): boolean {
  if (!sub || !targetSlug || targetSlug === 'enterprise') return false;
  if (sub.status !== 'active' && sub.status !== 'past_due') return false;
  return targetSlug !== sub.base_plan_slug;
}

function commercialPhaseOf(sub: HubSubscriptionMe['subscription']): CommercialPhase {
  if (!sub) return 'none';
  if (sub.status === 'canceled') {
    return periodStillActive(sub.access_ends_at || sub.current_period_end)
      ? 'closing'
      : 'canceled';
  }
  if (sub.status === 'pending_payment') return 'awaiting_payment';
  if (sub.status === 'active') return 'active';
  if (sub.status === 'past_due') return 'past_due';
  if (sub.status === 'trialing') return 'trialing';
  if (
    sub.founder_program_member ||
    sub.status === 'beta' ||
    sub.is_beta ||
    sub.access_grant_origin === 'founder_beta'
  ) {
    return 'founder';
  }
  return 'none';
}

function isRejectedBillingPayment(p: HubBillingPayment): boolean {
  const raw = `${p.payment_outcome || ''} ${p.status || ''}`.toLowerCase();
  return /reject|refus|cancel|chargedback|refund|denied|fail/.test(raw);
}

/** Retorno do MP: `?preapproval_id=` (back_url limpa) ou legado `?retorno=1` / `?retorno=1?preapproval_id=`. */
function isMercadoPagoCheckoutReturn(searchParams: URLSearchParams, rawSearch: string): boolean {
  const retorno = searchParams.get('retorno');
  if (retorno === '1') return true;
  if (retorno && /^1([?&]|$)/.test(retorno)) return true;
  if (searchParams.get('preapproval_id')?.trim()) return true;
  if (/[?&]preapproval_id=/i.test(rawSearch)) return true;
  if (/retorno=1\?preapproval_id=/i.test(rawSearch)) return true;
  return false;
}

function stripMercadoPagoReturnParams(searchParams: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(searchParams);
  next.delete('retorno');
  next.delete('preapproval_id');
  // Legado malformado: chave literal "retorno" pode carregar "1?preapproval_id=…"
  for (const key of [...next.keys()]) {
    if (key === 'retorno' || key.startsWith('preapproval_id')) next.delete(key);
  }
  return next;
}

const HubAssinaturaPage: React.FC = () => {
  const { showError, showSuccess } = useAlert();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [data, setData] = useState<HubSubscriptionMe | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [soloModule, setSoloModule] = useState<SoloPrimaryModule>('clinic');
  const [payments, setPayments] = useState<HubBillingPayment[]>([]);
  const [proposalsAvailable, setProposalsAvailable] = useState<HubCommercialProposal[]>([]);
  const [proposalsApplied, setProposalsApplied] = useState<HubCommercialProposal[]>([]);
  const [proposalsHistory, setProposalsHistory] = useState<HubCommercialProposal[]>([]);
  const [hasProposalsTab, setHasProposalsTab] = useState(false);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [changePlanGuideOpen, setChangePlanGuideOpen] = useState(false);
  /** Após cancelar pela guia de troca, reforça o próximo passo (contratar). */
  const [pendingPlanAfterCancel, setPendingPlanAfterCancel] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [paymentAuth, setPaymentAuth] = useState(false);
  const [acceptTarget, setAcceptTarget] = useState<HubCommercialProposal | null>(null);
  const [acceptAgreed, setAcceptAgreed] = useState(false);
  const checkoutLockRef = useRef(false);
  const acceptLockRef = useRef(false);

  const activeTab = parseTab(params.get('tab'));
  const setActiveTab = (id: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', id);
    setParams(next, { replace: true });
  };

  const paidPlans = useMemo(
    () => mergeLaunchPaidPlans(data?.paid_plans ?? []),
    [data?.paid_plans],
  );

  const load = async () => {
    const me = await hubSubscriptionApi.me();
    setData(me);
    setLoadError(null);
    // Sidebar/guards leem hub_subscription no localStorage — sem isso o menu fica no trial antigo.
    applyHubSubscriptionEntitlements(
      me.subscription
        ? {
            status: me.subscription.status,
            is_beta: me.subscription.is_beta,
            base_plan_slug: me.subscription.base_plan_slug,
            enabled_modules: me.subscription.enabled_modules,
            beta_free_until: me.subscription.beta_free_until ?? null,
            disabled_operational_areas: me.subscription.disabled_operational_areas,
            max_units: me.subscription.max_units,
            max_users: me.subscription.max_users,
            usage: me.subscription.usage,
            limits_exceeded: me.subscription.limits_exceeded,
            access_mode: me.subscription.access_mode as
              | 'full'
              | 'soft_lock'
              | 'read_history'
              | undefined,
            plan_config: me.subscription.plan_config ?? null,
          }
        : null,
    );
    const catalog = mergeLaunchPaidPlans(me.paid_plans ?? []);
    setSelected((current) => {
      if (current && catalog.some((p) => p.slug === current)) return current;
      const currentSlug = me.subscription?.base_plan_slug;
      if (currentSlug && catalog.some((p) => p.slug === currentSlug)) return currentSlug;
      return null;
    });
    if (me.subscription?.base_plan_slug === 'vet_solo') {
      setSoloModule(inferSoloPrimaryFromModules(me.subscription.enabled_modules));
    }
    if (me.can_manage_billing) {
      try {
        const [payRes, propRes] = await Promise.all([
          hubSubscriptionApi.payments(),
          hubSubscriptionApi.proposals(),
        ]);
        setPayments(payRes.payments || []);
        const all = propRes.proposals || [];
        setProposalsAvailable(propRes.available || all.filter((p) => p.lifecycle === 'available'));
        setProposalsApplied(propRes.applied || all.filter((p) => p.lifecycle === 'applied'));
        setProposalsHistory(propRes.history || all.filter((p) => p.lifecycle === 'history'));
        setHasProposalsTab(Boolean(propRes.has_proposals ?? all.length > 0));
      } catch {
        /* histórico/propostas opcionais */
      }
    }
    return me;
  };

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const rawSearch =
          typeof window !== 'undefined' ? window.location.search || '' : params.toString();
        if (isMercadoPagoCheckoutReturn(params, rawSearch)) {
          const syncRes = await hubSubscriptionApi.sync();
          setParams(stripMercadoPagoReturnParams(params), { replace: true });
          if (!cancelled) {
            if (syncRes.synced) showSuccess('Retorno do Mercado Pago sincronizado.');
            else {
              showError(
                'O Mercado Pago respondeu, mas a assinatura ainda não refletiu o pagamento. Atualize em instantes ou use sincronizar de novo.',
              );
            }
          }
        }
        if (!cancelled) await load();
      } catch (e: unknown) {
        if (!cancelled) {
          const msg = (e as Error)?.message || 'Não foi possível carregar o plano';
          setLoadError(msg);
          showError(msg);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openChangePlanGuide = (planSlug?: string | null) => {
    const slug = planSlug || selected;
    if (slug && slug !== 'enterprise') setSelected(slug);
    setChangePlanGuideOpen(true);
  };

  const openReviewForPlan = (planSlug: string) => {
    if (!planSlug || planSlug === 'enterprise') return;
    setSelected(planSlug);
    if (needsCancelBeforePlanChange(data?.subscription ?? null, planSlug)) {
      setChangePlanGuideOpen(true);
      return;
    }
    setPaymentAuth(false);
    setReview({
      planSlug,
      soloModule: planSlug === 'vet_solo' ? soloModule : undefined,
      idempotencyKey: newIdempotencyKey(),
      payerEmail: String((user as { email?: string | null } | null)?.email || '').trim(),
    });
    // Mantém a aba de origem (Planos / Propostas / Minha) sob o drawer.
  };

  const openReview = () => {
    if (!selected) return;
    openReviewForPlan(selected);
  };

  const closeReview = () => {
    setReview(null);
    setPaymentAuth(false);
    checkoutLockRef.current = false;
  };

  const setReviewSoloModule = (m: SoloPrimaryModule) => {
    setSoloModule(m);
    setReview((current) =>
      current && current.planSlug === 'vet_solo'
        ? { ...current, soloModule: m, idempotencyKey: newIdempotencyKey() }
        : current,
    );
  };

  const setReviewPayerEmail = (payerEmail: string) => {
    setReview((current) => (current ? { ...current, payerEmail } : current));
  };

  const confirmCheckout = async () => {
    if (!review || !paymentAuth || checkoutLockRef.current) return;
    if (!isValidPayerEmail(review.payerEmail)) {
      showError('Informe um e-mail válido para pagamento no Mercado Pago.');
      return;
    }
    if (needsCancelBeforePlanChange(data?.subscription ?? null, review.planSlug)) {
      closeReview();
      setChangePlanGuideOpen(true);
      return;
    }
    checkoutLockRef.current = true;
    setPaying(true);
    // Nova chave a cada clique — retry no mesmo drawer não reutiliza intent morto.
    const attemptKey = newIdempotencyKey();
    const payerEmail = review.payerEmail.trim();
    setReview((current) =>
      current ? { ...current, idempotencyKey: attemptKey, payerEmail } : current,
    );
    try {
      const onTrial = data?.subscription?.status === 'trialing';
      const res = await hubSubscriptionApi.checkout(review.planSlug, {
        idempotencyKey: attemptKey,
        primaryModule: review.planSlug === 'vet_solo' ? review.soloModule : undefined,
        financialAuthorization: onTrial || paymentAuth ? true : undefined,
        payerEmail,
      });
      window.location.assign(res.init_point);
    } catch (e: unknown) {
      const msg = (e as Error)?.message || 'Não foi possível abrir o Mercado Pago';
      showError(humanizeCheckoutError(msg));
      setPaying(false);
      checkoutLockRef.current = false;
    }
  };

  const startTrial = async () => {
    setBusy('trial');
    try {
      await hubSubscriptionApi.startTrial();
      await load();
      showSuccess('Período de avaliação iniciado.');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível iniciar o trial');
    } finally {
      setBusy(null);
    }
  };

  const confirmCancelSub = async () => {
    const ends = sub?.current_period_end ? formatDateLong(sub.current_period_end) : null;
    const nextPlanSlug = pendingPlanAfterCancel;
    const nextPlanName = nextPlanSlug
      ? commercialPlanDisplayName(
          nextPlanSlug,
          paidPlans.find((p) => p.slug === nextPlanSlug)?.name,
        )
      : null;
    setBusy('cancel');
    try {
      await hubSubscriptionApi.cancel();
      setCancelModalOpen(false);
      setChangePlanGuideOpen(false);
      setPendingPlanAfterCancel(null);
      await load();
      if (nextPlanSlug) {
        setSelected(nextPlanSlug);
        setActiveTab('planos');
        showSuccess(
          ends
            ? `Renovação desativada. Acesso integral até ${ends}. Agora você pode contratar o ${nextPlanName} — a cobrança do novo plano começa na contratação.`
            : `Renovação desativada. Agora você pode contratar o ${nextPlanName}.`,
        );
      } else {
        showSuccess(
          ends
            ? `Renovação desativada. Você continua com acesso integral até ${ends}.`
            : 'Assinatura em encerramento. Renovação automática desativada.',
        );
      }
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível cancelar');
    } finally {
      setBusy(null);
    }
  };

  const openAcceptModal = (proposal: HubCommercialProposal) => {
    setAcceptAgreed(false);
    setAcceptTarget(proposal);
  };

  const confirmAcceptProposal = async () => {
    if (!acceptTarget || !acceptAgreed || acceptLockRef.current) return;
    acceptLockRef.current = true;
    setBusy(`proposal:${acceptTarget.id}`);
    try {
      await hubSubscriptionApi.acceptProposal(acceptTarget.id);
      setAcceptTarget(null);
      setAcceptAgreed(false);
      await load();
      showSuccess('Condições comerciais aceitas. A cobrança só ocorre no checkout.');
      setActiveTab('propostas');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível aceitar a proposta');
    } finally {
      setBusy(null);
      acceptLockRef.current = false;
    }
  };

  const sub = data?.subscription;
  const isFounder = Boolean(
    sub &&
      (sub.founder_program_member ||
        sub.access_grant_origin === 'founder_beta' ||
        sub.is_beta ||
        sub.status === 'beta'),
  );
  const onTrial = sub?.status === 'trialing';
  const checkoutEligible = Boolean(
    data?.can_checkout &&
      data?.mercado_pago_configured &&
      (data.billing_homolog || onTrial || sub?.status === 'active' || !isFounder),
  );
  const selectedPlan = paidPlans.find((plan) => plan.slug === selected) ?? null;
  const notice = statusNotice(sub ?? null);
  const canStartTrial = Boolean(data?.can_manage_billing && data?.can_start_trial);
  const phase = commercialPhaseOf(sub ?? null);
  const selectedIsCurrent = Boolean(
    selected &&
      selected === sub?.base_plan_slug &&
      (sub?.status === 'active' || sub?.status === 'past_due' || phase === 'closing'),
  );
  const paymentPending = sub?.status === 'pending_payment' && phase === 'awaiting_payment';  const sentProposals = proposalsAvailable.filter(
    (p) => p.status === 'sent' || p.lifecycle === 'available',
  );
  /** Destaque: oferta disponível, ou proposta aplicada (inclui trial — checkout ainda pendente). */
  const highlightProposal =
    sentProposals[0] ??
    (phase === 'awaiting_payment' || phase === 'trialing'
      ? proposalsApplied.find((p) => p.status === 'accepted') ?? null
      : phase === 'closing' || phase === 'active' || phase === 'past_due'
        ? proposalsApplied[0] ?? null
        : null);
  const canCancel = Boolean(
    data?.can_manage_billing &&
      sub &&
      ['active', 'past_due', 'pending_payment', 'trialing'].includes(sub.status),
  );
  const planOffers = useMemo(
    () =>
      buildPlanOffersBySlug({
        paidPlans,
        available: proposalsAvailable,
        applied: proposalsApplied,
        sub: sub ?? null,
        isFounder,
        hasMpLink: Boolean(sub?.has_mercadopago_link),
        paymentPending: Boolean(paymentPending),
        phase,
      }),
    [paidPlans, proposalsAvailable, proposalsApplied, sub, isFounder, paymentPending, phase],
  );

  useEffect(() => {
    if (activeTab === 'propostas' && !hasProposalsTab) {
      setActiveTab('minha');
    }
  }, [activeTab, hasProposalsTab]);
  const reviewPlan = review ? paidPlans.find((p) => p.slug === review.planSlug) : null;
  const reviewOffer = reviewPlan ? planOffers.get(reviewPlan.slug) ?? null : null;
  /** Só aplica preço negociado no checkout se a condição já estiver aceita/vigente — nunca com proposta só `sent`. */
  const reviewPriceCents =
    reviewOffer?.checkoutUsesNegotiated && reviewOffer.view.negotiatedCents != null
      ? reviewOffer.view.negotiatedCents
      : reviewPlan?.monthly_price_cents ?? null;
  const reviewCatalogCents = reviewPlan?.monthly_price_cents ?? null;

  const tabItems = [
    { id: 'minha', label: 'Minha assinatura' },
    { id: 'planos', label: 'Planos e preços' },
    ...(hasProposalsTab
      ? [
          {
            id: 'propostas',
            label: 'Propostas',
            badge: sentProposals.length > 0 ? sentProposals.length : null,
          },
        ]
      : []),
    { id: 'pagamentos', label: 'Pagamentos' },
  ];

  return (
    <div className="hub-clientes hub-assinatura">
      <header className="hub-assinatura__head">
        <h1 className="hub-clientes__title">Assinatura</h1>
        <p className="hub-clientes__subtitle">Plano, propostas e cobranças do PetMi Hub.</p>
      </header>

      {loading ? (
        <div className="hub-assinatura__state" role="status" aria-live="polite">
          <div className="hub-assinatura__skeleton" />
          <p>Carregando…</p>
        </div>
      ) : null}

      {!loading && loadError ? (
        <div className="hub-assinatura__state hub-assinatura__state--error" role="alert">
          <p>{loadError}</p>
          <button
            type="button"
            className="pet-wizard__btn pet-wizard__btn--primary"
            onClick={() => {
              setLoading(true);
              void load()
                .catch((e: unknown) => {
                  const msg = (e as Error)?.message || 'Falha ao recarregar';
                  setLoadError(msg);
                  showError(msg);
                })
                .finally(() => setLoading(false));
            }}
          >
            Tentar de novo
          </button>
        </div>
      ) : null}

      {!loading && !loadError && data ? (
        <>
          {notice && phase !== 'closing' ? (
            <p className={`hub-assinatura__notice hub-assinatura__notice--${notice.tone}`}>{notice.text}</p>
          ) : null}

          <HubTabs
            ariaLabel="Seções da assinatura"
            variant="page"
            activeId={activeTab}
            onTabChange={setActiveTab}
            items={tabItems}
          />

          {activeTab === 'minha' ? (
            <MinhaAssinaturaTab
              sub={sub ?? null}
              phase={phase}
              isFounder={isFounder}
              onTrial={onTrial}
              paidPlans={paidPlans}
              canCancel={canCancel}
              cancelBusy={busy === 'cancel'}
              canStartTrial={canStartTrial}
              trialBusy={busy === 'trial'}
              highlightProposal={highlightProposal}
              canManage={Boolean(data.can_manage_billing)}
              checkoutEligible={checkoutEligible}
              hasMpLink={Boolean(sub?.has_mercadopago_link)}
              onCancel={() => setCancelModalOpen(true)}
              onReactivate={() => {
                openReviewForPlan(defaultCheckoutPlanSlug(sub ?? null));
              }}
              onStartTrial={() => {
                void startTrial();
              }}
              onGoProposals={() => setActiveTab('propostas')}
              onGoPlans={() => setActiveTab('planos')}
              onContinuePayment={(planSlug) => openReviewForPlan(planSlug)}
            />
          ) : null}

          {activeTab === 'planos' ? (
            <PlanosTab
              paidPlans={paidPlans}
              selected={selected}
              soloModule={soloModule}
              sub={sub ?? null}
              phase={phase}
              paying={paying}
              reviewOpen={Boolean(review)}
              checkoutEligible={checkoutEligible}
              canCheckout={Boolean(data.can_checkout)}
              mpConfigured={Boolean(data.mercado_pago_configured)}
              selectedIsCurrent={selectedIsCurrent}
              requiresPlanChangeGuide={needsCancelBeforePlanChange(sub ?? null, selected)}
              selectedPlan={selectedPlan}
              planOffers={planOffers}
              isFounder={isFounder}
              onSelect={setSelected}
              onSoloModule={setSoloModule}
              onOpenReview={openReview}
              onOpenPlanChangeGuide={() => openChangePlanGuide(selected)}
              onGoProposals={() => setActiveTab('propostas')}
              onAcceptProposal={(p) => openAcceptModal(p)}
            />
          ) : null}

          {review && reviewPlan ? (
            <CheckoutReviewDrawer
              open
              plan={reviewPlan}
              priceCents={reviewPriceCents}
              catalogCents={reviewCatalogCents}
              soloModule={review.soloModule}
              offer={reviewOffer?.checkoutUsesNegotiated ? reviewOffer : null}
              sub={sub ?? null}
              onTrial={onTrial}
              payerEmail={review.payerEmail}
              paymentAuth={paymentAuth}
              paying={paying}
              onSoloModule={setReviewSoloModule}
              onPayerEmailChange={setReviewPayerEmail}
              onPaymentAuthChange={setPaymentAuth}
              onClose={closeReview}
              onConfirm={() => {
                void confirmCheckout();
              }}
            />
          ) : null}

          {activeTab === 'propostas' && hasProposalsTab ? (
            <PropostasTab
              available={proposalsAvailable}
              applied={proposalsApplied}
              history={proposalsHistory}
              paidPlans={paidPlans}
              canManage={Boolean(data.can_manage_billing)}
              hasMpLink={Boolean(sub?.has_mercadopago_link)}
              paymentPending={Boolean(paymentPending)}
              phase={phase}
              hasRejectedPayment={payments.some(isRejectedBillingPayment)}
              checkoutEligible={checkoutEligible}
              isFounder={isFounder}
              busy={busy}
              onAccept={openAcceptModal}
              onContinuePayment={(planSlug) => openReviewForPlan(planSlug)}
              onGoPayments={() => setActiveTab('pagamentos')}
              onGoPlans={() => setActiveTab('planos')}
            />
          ) : null}

          {activeTab === 'pagamentos' ? (
            <PagamentosTab
              payments={payments}
              canManage={Boolean(data.can_manage_billing)}
              periodEnd={sub?.current_period_end ?? null}
              phase={commercialPhaseOf(sub ?? null)}
              hasMpLink={Boolean(sub?.has_mercadopago_link)}
            />
          ) : null}
        </>
      ) : null}

      <ProposalAcceptModal
        proposal={acceptTarget}
        paidPlans={paidPlans}
        isFounder={isFounder}
        agreed={acceptAgreed}
        busy={busy === `proposal:${acceptTarget?.id || ''}`}
        onAgreedChange={setAcceptAgreed}
        onClose={() => {
          if (busy?.startsWith('proposal:')) return;
          setAcceptTarget(null);
          setAcceptAgreed(false);
        }}
        onConfirm={() => {
          void confirmAcceptProposal();
        }}
      />

      <ChangePlanGuideModal
        open={changePlanGuideOpen}
        currentPlanName={
          sub
            ? commercialPlanDisplayName(sub.negotiated_plan_slug || sub.base_plan_slug, sub.plan_name)
            : '—'
        }
        targetPlanName={
          selected
            ? commercialPlanDisplayName(
                selected,
                paidPlans.find((p) => p.slug === selected)?.name,
              )
            : 'novo plano'
        }
        accessUntil={sub?.current_period_end ?? null}
        canCancel={canCancel}
        onClose={() => setChangePlanGuideOpen(false)}
        onCancelRenewal={() => {
          setPendingPlanAfterCancel(selected);
          setChangePlanGuideOpen(false);
          setCancelModalOpen(true);
        }}
      />

      <CancelSubscriptionModal
        open={cancelModalOpen}
        busy={busy === 'cancel'}
        isFounder={isFounder}
        planName={
          sub
            ? commercialPlanDisplayName(sub.negotiated_plan_slug || sub.base_plan_slug, sub.plan_name)
            : '—'
        }
        monthlyCents={
          sub?.chargeable_monthly_cents ?? sub?.override_monthly_cents ?? sub?.monthly_price_cents ?? null
        }
        accessUntil={sub?.current_period_end ?? null}
        onKeep={() => {
          setCancelModalOpen(false);
          setPendingPlanAfterCancel(null);
        }}
        onConfirm={() => {
          void confirmCancelSub();
        }}
      />
    </div>
  );
};

/* ——— Abas ——— */

function MinhaAssinaturaTab({
  sub,
  phase,
  isFounder,
  onTrial,
  paidPlans,
  canCancel,
  cancelBusy,
  canStartTrial,
  trialBusy,
  highlightProposal,
  canManage,
  checkoutEligible,
  hasMpLink,
  onCancel,
  onReactivate,
  onStartTrial,
  onGoProposals,
  onGoPlans,
  onContinuePayment,
}: {
  sub: HubSubscriptionMe['subscription'];
  phase: CommercialPhase;
  isFounder: boolean;
  onTrial: boolean;
  paidPlans: HubPaidPlan[];
  canCancel: boolean;
  cancelBusy: boolean;
  canStartTrial: boolean;
  trialBusy: boolean;
  highlightProposal: HubCommercialProposal | null;
  canManage: boolean;
  checkoutEligible: boolean;
  hasMpLink: boolean;
  onCancel: () => void;
  onReactivate: () => void;
  onStartTrial: () => void;
  onGoProposals: () => void;
  onGoPlans: () => void;
  onContinuePayment: (planSlug: string) => void;
}) {
  const retryPaymentLabel = hasMpLink
    ? 'Tentar pagamento novamente'
    : 'Continuar para pagamento';
  const isPaidActive = sub?.status === 'active' || sub?.status === 'past_due';
  const isClosing = phase === 'closing';
  const isEnded = phase === 'canceled';
  const caps = commercialCapabilitiesForPlan(
    onTrial ? 'solo' : sub?.negotiated_plan_slug || sub?.base_plan_slug,
    { enabledModules: sub?.enabled_modules },
  );
  const highlightView = highlightProposal ? buildProposalView(highlightProposal, paidPlans) : null;
  const awaitingPayment =
    phase === 'awaiting_payment' &&
    (Boolean(highlightProposal?.status === 'accepted') || sub?.status === 'pending_payment');
  const priceCents =
    (awaitingPayment && highlightView?.negotiatedCents != null
      ? highlightView.negotiatedCents
      : null) ??
    sub?.chargeable_monthly_cents ??
    sub?.override_monthly_cents ??
    sub?.monthly_price_cents ??
    null;
  const catalogCents =
    highlightView?.originalCents ??
    paidPlans.find((p) => p.slug === (sub?.negotiated_plan_slug || sub?.base_plan_slug))
      ?.monthly_price_cents ??
    sub?.monthly_price_cents ??
    null;
  const hasNegotiatedDisplay =
    priceCents != null && catalogCents != null && priceCents !== catalogCents;
  const showZeroPrice =
    Boolean(sub) &&
    !awaitingPayment &&
    !hasNegotiatedDisplay &&
    (isFounder || onTrial || priceCents === 0 || priceCents == null) &&
    sub?.status !== 'active';

  if (!sub) {
    return (
      <div className="hub-assinatura__tab-body">
        <div className="hub-assinatura__empty-block">
          <h2 className="hub-assinatura__panel-title">Sem assinatura registrada</h2>
          <p className="hub-assinatura__panel-lead">Comece um trial ou explore o catálogo comercial.</p>
          <div className="hub-assinatura__actions hub-assinatura__actions--row">
            {canStartTrial ? (
              <button
                type="button"
                className="pet-wizard__btn pet-wizard__btn--primary"
                disabled={trialBusy}
                onClick={onStartTrial}
              >
                {trialBusy ? 'Iniciando…' : 'Começar trial (Essencial)'}
              </button>
            ) : null}
            <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoPlans}>
              Ver planos
            </button>
          </div>
        </div>
      </div>
    );
  }

  const accessEnds = sub.access_ends_at || sub.current_period_end;
  const planTitle =
    awaitingPayment && highlightView
      ? highlightView.planName
      : commercialPlanDisplayName(sub.negotiated_plan_slug || sub.base_plan_slug, sub.plan_name) ||
        (isFounder ? 'Parceiro Fundador' : onTrial ? 'Trial ativo' : 'Assinatura');

  if (isClosing) {
    const catalogPlanUsers =
      paidPlans.find((p) => p.slug === (sub.negotiated_plan_slug || sub.base_plan_slug))?.max_users ??
      null;
    const contractedUsers = sub.max_users;
    const courtesyUsers =
      contractedUsers != null && catalogPlanUsers != null && contractedUsers > catalogPlanUsers
        ? contractedUsers - catalogPlanUsers
        : 0;
    const includedUsers =
      contractedUsers != null
        ? Math.max(contractedUsers - courtesyUsers, 0)
        : catalogPlanUsers;
    const usedUsers = sub.capacity_users?.active_seats ?? sub.usage?.users ?? null;
    const usedUnits = sub.usage?.units ?? null;

    return (
      <div className="hub-assinatura__tab-body">
        <div className="hub-assinatura__closing-banner" role="status">
          <Calendar size={18} strokeWidth={1.75} aria-hidden />
          <div>
            <strong>Sua assinatura não será renovada</strong>
            <p>
              {accessEnds
                ? `Você poderá continuar utilizando todos os recursos contratados até ${formatDateLong(accessEnds)}.`
                : 'Você mantém os recursos contratados até o fim da vigência já paga.'}
            </p>
          </div>
        </div>

        <article className="hub-assinatura__card hub-assinatura__card--closing">
          <header className="hub-assinatura__closing-head">
            <div>
              <h2 className="hub-assinatura__card-title">{planTitle}</h2>
              {isFounder ? (
                <p className="hub-assinatura__closing-founder">Parceiro Fundador</p>
              ) : null}
            </div>
            <span className="hub-assinatura__pill hub-assinatura__pill--closing">Em encerramento</span>
          </header>

          <dl className="hub-assinatura__closing-facts">
            <div>
              <dt>Última mensalidade paga</dt>
              <dd>{formatPlanPrice(priceCents)}</dd>
            </div>
            <div>
              <dt>Acesso garantido até</dt>
              <dd>{accessEnds ? formatDate(accessEnds) : 'Fim da vigência paga'}</dd>
            </div>
            <div>
              <dt>Próxima cobrança</dt>
              <dd>Nenhuma programada</dd>
            </div>
            <div>
              <dt>Renovação automática</dt>
              <dd>Desativada</dd>
            </div>
          </dl>

          <ul className="hub-assinatura__closing-capacity">
            <li>
              <Users size={16} strokeWidth={1.75} aria-hidden />
              <div>
                <strong>
                  {usedUsers != null && contractedUsers != null
                    ? `${usedUsers} de ${contractedUsers} em uso`
                    : contractedUsers != null
                      ? `Até ${contractedUsers} usuários`
                      : 'Usuários sob consulta'}
                </strong>
                {includedUsers != null && courtesyUsers > 0 ? (
                  <span>
                    {includedUsers} inclusos no plano + {courtesyUsers} em cortesia
                  </span>
                ) : null}
              </div>
            </li>
            <li>
              <Building2 size={16} strokeWidth={1.75} aria-hidden />
              <div>
                <strong>
                  {usedUnits != null && sub.max_units != null
                    ? `${usedUnits} de ${sub.max_units} unidade${sub.max_units === 1 ? '' : 's'}`
                    : sub.max_units != null
                      ? `Até ${sub.max_units} unidade${sub.max_units === 1 ? '' : 's'}`
                      : 'Unidades sob consulta'}
                </strong>
              </div>
            </li>
            <li>
              <LayoutGrid size={16} strokeWidth={1.75} aria-hidden />
              <div>
                <strong>
                  {caps.length === 1
                    ? '1 módulo disponível'
                    : `${caps.length} módulos disponíveis`}
                </strong>
              </div>
            </li>
          </ul>

          {canManage ? (
            <div className="hub-assinatura__closing-cta">
              <button
                type="button"
                className="pet-wizard__btn pet-wizard__btn--primary"
                onClick={onReactivate}
              >
                Reativar assinatura
              </button>
              <p>Continue com o PetMi sem interrupções na sua operação</p>
            </div>
          ) : null}
        </article>
      </div>
    );
  }

  const planSub = awaitingPayment
    ? 'Proposta aceita — falta autorizar o pagamento.'
    : isEnded
      ? 'Contrato encerrado. Histórico e continuidade preservados.'
      : isFounder
        ? 'Parceiro Fundador — condição comercial vigente.'
        : onTrial
          ? 'Período de avaliação — experiência Essencial.'
          : shortStatus(sub, isFounder, onTrial);
  const pillOk = onTrial || sub.status === 'active' || (isFounder && !awaitingPayment && !isEnded);
  const pillLabel = awaitingPayment
    ? 'Aguardando pagamento'
    : isEnded
      ? 'Encerrada'
      : isFounder && !onTrial
        ? 'Ativo'
        : shortStatus(sub, isFounder, onTrial);

  return (
    <div className="hub-assinatura__tab-body">
      <div className="hub-assinatura__duo">
        <article className="hub-assinatura__card hub-assinatura__card--status">
            <header className="hub-assinatura__card-head">
              <div className="hub-assinatura__card-identity">
                <span className="hub-assinatura__icon-tile" aria-hidden>
                  <Award size={18} strokeWidth={1.75} />
                </span>
                <div>
                  <h2 className="hub-assinatura__card-title">{planTitle}</h2>
                  <p className="hub-assinatura__card-sub">{planSub}</p>
                </div>
              </div>
              <span
                className={[
                  'hub-assinatura__pill',
                  pillOk ? 'hub-assinatura__pill--ok' : 'hub-assinatura__pill--muted',
                ].join(' ')}
              >
                {pillLabel}
              </span>
            </header>

            <div className="hub-assinatura__price-block">
              <span className="hub-assinatura__micro-label">
                {awaitingPayment || hasNegotiatedDisplay ? 'Mensalidade negociada' : 'Mensalidade atual'}
              </span>
              <p className="hub-assinatura__price-hero">
                {showZeroPrice ? 'R$ 0,00' : formatPlanPrice(priceCents)}
              </p>
              <p className="hub-assinatura__price-caption">
                {showZeroPrice
                  ? 'Nenhuma cobrança recorrente ativa.'
                  : awaitingPayment
                    ? catalogCents != null && priceCents != null && catalogCents !== priceCents
                      ? `Tabela ${formatPlanPrice(catalogCents)} · cobrança só após autorização no Mercado Pago`
                      : 'Cobrança só após autorização no Mercado Pago'
                    : isEnded
                      ? 'Sem renovação automática · você pode contratar novamente'
                      : mensalidadeLabel(sub, paidPlans)}
              </p>
            </div>

            <ul className="hub-assinatura__usage-list">
              <li>
                <Users size={16} strokeWidth={1.75} aria-hidden />
                <span>
                  {(() => {
                    const cap = sub.capacity_users;
                    const max = sub.max_users;
                    const active = cap?.active_seats ?? sub.usage?.users;
                    const reserved = cap?.reserved_seats ?? 0;
                    const available = cap?.available_seats;
                    const exceeded = Boolean(cap?.exceeded || sub.limits_exceeded?.users);
                    if (max == null && active == null) return 'Usuários sob consulta';
                    const parts = [
                      active != null ? `${active} ativo${active === 1 ? '' : 's'}` : null,
                      reserved > 0 ? `${reserved} reserva${reserved === 1 ? '' : 's'}` : null,
                      max != null ? `limite ${max}` : 'sem limite contratado',
                      available != null ? `${available} disponível${available === 1 ? '' : 'is'}` : null,
                    ].filter(Boolean);
                    return `${parts.join(' · ')}${exceeded ? ' · acima do contratado' : ''}`;
                  })()}
                </span>
              </li>
              <li>
                <Building2 size={16} strokeWidth={1.75} aria-hidden />
                <span>
                  {sub.usage && sub.max_units != null
                    ? `${sub.usage.units} de ${sub.max_units} unidade${sub.max_units === 1 ? '' : 's'}${
                        sub.limits_exceeded?.units ? ' · acima do contratado' : ''
                      }`
                    : sub.usage
                      ? `${sub.usage.units} ${sub.usage.units === 1 ? 'unidade' : 'unidades'} em uso`
                      : sub.max_units != null
                        ? `Até ${sub.max_units} unidades`
                        : 'Unidades sob consulta'}
                </span>
              </li>
            </ul>

            <div className="hub-assinatura__card-actions">
              {canStartTrial && !awaitingPayment ? (
                <button
                  type="button"
                  className="pet-wizard__btn pet-wizard__btn--primary"
                  disabled={trialBusy}
                  onClick={onStartTrial}
                >
                  {trialBusy ? 'Iniciando…' : 'Começar trial (Essencial)'}
                </button>
              ) : null}
              {awaitingPayment && checkoutEligible ? (
                <button
                  type="button"
                  className="pet-wizard__btn pet-wizard__btn--primary"
                  onClick={() =>
                    onContinuePayment(
                      highlightView?.planSlug || defaultCheckoutPlanSlug(sub),
                    )
                  }
                >
                  {retryPaymentLabel}
                </button>
              ) : null}
              {awaitingPayment && !checkoutEligible ? (
                <button type="button" className="pet-wizard__btn pet-wizard__btn--primary" onClick={onGoProposals}>
                  Ver proposta aceita
                </button>
              ) : null}
              {!awaitingPayment && isPaidActive ? (
                <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoPlans}>
                  Comparar planos
                </button>
              ) : null}
              {!awaitingPayment && isEnded && checkoutEligible ? (
                <button
                  type="button"
                  className="pet-wizard__btn pet-wizard__btn--primary"
                  onClick={() => onContinuePayment(defaultCheckoutPlanSlug(sub))}
                >
                  Contratar novamente
                </button>
              ) : null}
              {!awaitingPayment && onTrial && checkoutEligible ? (
                <button
                  type="button"
                  className="pet-wizard__btn pet-wizard__btn--primary"
                  onClick={() => onContinuePayment(defaultCheckoutPlanSlug(sub))}
                >
                  Continuar para pagamento
                </button>
              ) : null}
              {!awaitingPayment && !isPaidActive && !isEnded && !onTrial && checkoutEligible ? (
                <button
                  type="button"
                  className="pet-wizard__btn pet-wizard__btn--primary"
                  onClick={() => onContinuePayment(defaultCheckoutPlanSlug(sub))}
                >
                  Revisar contratação
                </button>
              ) : null}
              {!awaitingPayment && !isPaidActive && !isEnded && !checkoutEligible ? (
                <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoPlans}>
                  Explorar planos
                </button>
              ) : null}
              {canCancel ? (
                <button
                  type="button"
                  className="pet-wizard__btn pet-wizard__btn--ghost"
                  disabled={cancelBusy}
                  onClick={onCancel}
                >
                  {cancelBusy ? 'Cancelando…' : onTrial ? 'Encerrar trial' : 'Cancelar assinatura'}
                </button>
              ) : null}
            </div>
          </article>

          <article className="hub-assinatura__card hub-assinatura__card--ops">
            <header className="hub-assinatura__ops-head">
              <h3 className="hub-assinatura__card-title">Sua operação</h3>
              <p className="hub-assinatura__card-sub">
                {caps.length === 1
                  ? '1 módulo disponível'
                  : `${caps.length} módulos disponíveis`}
              </p>
            </header>
            <ul className="hub-assinatura__ops-list">
              {caps.map((cap: CommercialCapability) => (
                <li key={cap.key}>
                  <span className="hub-assinatura__icon-tile hub-assinatura__icon-tile--soft" aria-hidden>
                    {capabilityIcon(cap.key)}
                  </span>
                  <span className="hub-assinatura__ops-label">{cap.label}</span>
                  <CheckCircle2 className="hub-assinatura__ops-check" size={18} strokeWidth={1.75} aria-hidden />
                </li>
              ))}
            </ul>
          </article>
      </div>

      {canManage && !isEnded && highlightProposal && highlightView ? (
        <aside className="hub-assinatura__offer">
          <div className="hub-assinatura__offer-main">
            <span className="hub-assinatura__icon-tile" aria-hidden>
              <Gift size={18} strokeWidth={1.75} />
            </span>
            <div>
              <strong>
                {highlightProposal.status === 'accepted' && (awaitingPayment || onTrial)
                  ? 'Proposta aceita — falta o pagamento'
                  : highlightProposal.status === 'accepted'
                    ? 'Proposta vinculada ao contrato'
                    : 'Uma condição especial para você'}
              </strong>
              <p>
                {highlightProposal.status === 'accepted' && awaitingPayment
                  ? hasMpLink
                    ? 'Se a autorização no Mercado Pago não concluiu, você pode abrir o pagamento de novo — usamos o mesmo vínculo, sem criar outra cobrança.'
                    : 'O acordo já está registrado. Autorize no Mercado Pago para ativar a mensalidade negociada.'
                  : highlightProposal.status === 'accepted' && onTrial
                    ? 'O acordo já está registrado. Autorize no Mercado Pago para contratar com o valor negociado.'
                    : highlightProposal.status === 'accepted'
                      ? 'Esta proposta permanece associada ao contrato vigente.'
                      : isFounder
                        ? 'Sua proposta exclusiva de Parceiro Fundador já está disponível.'
                        : 'Há uma proposta comercial aguardando o seu aceite.'}
              </p>
            </div>
          </div>
          <div className="hub-assinatura__offer-cta">
            <span className="hub-assinatura__offer-price">
              {highlightView.planName} por {formatPlanPrice(highlightView.negotiatedCents)}
              <span>/mês</span>
            </span>
            {highlightProposal.status === 'accepted' &&
            (awaitingPayment || onTrial) &&
            checkoutEligible ? (
              <button
                type="button"
                className="pet-wizard__btn pet-wizard__btn--primary"
                onClick={() => onContinuePayment(highlightView.planSlug)}
              >
                {onTrial
                  ? 'Continuar para autorização de pagamento'
                  : hasMpLink
                    ? 'Tentar pagamento novamente'
                    : 'Continuar para pagamento'}
              </button>
            ) : (
              <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoProposals}>
                {isClosing ? 'Ver proposta vinculada' : 'Ver minha proposta'}
              </button>
            )}
          </div>
        </aside>
      ) : null}
    </div>
  );
}

function PlanosTab({
  paidPlans,
  selected,
  soloModule,
  sub,
  phase,
  paying,
  reviewOpen,
  checkoutEligible,
  canCheckout,
  mpConfigured,
  selectedIsCurrent,
  requiresPlanChangeGuide,
  selectedPlan,
  planOffers,
  isFounder,
  onSelect,
  onSoloModule,
  onOpenReview,
  onOpenPlanChangeGuide,
  onGoProposals,
  onAcceptProposal,
}: {
  paidPlans: HubPaidPlan[];
  selected: string | null;
  soloModule: SoloPrimaryModule;
  sub: HubSubscriptionMe['subscription'];
  phase: CommercialPhase;
  paying: boolean;
  reviewOpen: boolean;
  checkoutEligible: boolean;
  canCheckout: boolean;
  mpConfigured: boolean;
  selectedIsCurrent: boolean;
  requiresPlanChangeGuide: boolean;
  selectedPlan: HubPaidPlan | null;
  planOffers: Map<string, PlanCommercialOffer>;
  isFounder: boolean;
  onSelect: (slug: string) => void;
  onSoloModule: (m: SoloPrimaryModule) => void;
  onOpenReview: () => void;
  onOpenPlanChangeGuide: () => void;
  onGoProposals: () => void;
  onAcceptProposal: (p: HubCommercialProposal) => void;
}) {
  const selectedOffer = selected ? planOffers.get(selected) ?? null : null;
  const enterpriseWhatsappHref =
    selected === 'enterprise' ? getHubEnterpriseWhatsappHref() : null;
  const hasActivePaid =
    sub?.status === 'active' || sub?.status === 'past_due' || phase === 'closing';
  const contractedSolo =
    selected === 'vet_solo' &&
    selectedIsCurrent &&
    (sub?.status === 'active' || sub?.status === 'past_due' || phase === 'closing');
  /** Só permite escolher módulo quando o Solo ainda não é o plano vigente. */
  const soloSelectable =
    selected === 'vet_solo' && !contractedSolo && !paying && !reviewOpen;
  const panelLead = hasActivePaid
    ? requiresPlanChangeGuide
      ? 'Seu plano atual está marcado abaixo. Para mudar, cancele a renovação e contrate o novo — não há upgrade automático.'
      : 'Compare opções. O plano atual fica destacado; a troca não é automática neste MVP.'
    : phase === 'awaiting_payment'
      ? 'Há um pagamento pendente. Se já aceitou uma proposta, prefira continuar o checkout pela aba Propostas ou Minha assinatura.'
      : 'Escolha um plano para revisar a contratação. Condições negociadas aparecem só no plano correspondente.';

  return (
    <div className="hub-assinatura__tab-body">
      <section className="hub-assinatura__panel hub-assinatura__panel--plans">
        <div className="hub-assinatura__panel-head">
          <p className="hub-assinatura__eyebrow">
            {hasActivePaid ? 'Comparar' : 'Contratar'}
          </p>
          <h2 className="hub-assinatura__panel-title">Planos e preços</h2>
          <p className="hub-assinatura__panel-lead">{panelLead}</p>
        </div>

        <div
          className={[
            'hub-assinatura__choices',
            'hub-assinatura__choices--grid',
            hasActivePaid ? 'hub-assinatura__choices--browse' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          role="radiogroup"
          aria-label="Planos"
        >
          {paidPlans.map((plan) => (
            <PaidPlanCard
              key={plan.slug}
              plan={plan}
              selected={selected === plan.slug}
              current={
                plan.slug === sub?.base_plan_slug &&
                (sub?.status === 'active' ||
                  sub?.status === 'past_due' ||
                  phase === 'closing')
              }
              disabled={paying || reviewOpen}
              offer={planOffers.get(plan.slug) ?? null}
              onSelect={onSelect}
            />
          ))}
          <button
            type="button"
            role="radio"
            aria-checked={selected === 'enterprise'}
            aria-label="Enterprise"
            disabled={paying || reviewOpen}
            className={[
              'hub-plan-offer',
              'hub-plan-offer--enterprise',
              selected === 'enterprise' ? 'hub-plan-offer--selected' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={() => onSelect('enterprise')}
          >
            <div className="hub-plan-offer__top">
              <span className="hub-plan-offer__kicker">Sob consulta</span>
            </div>
            <span className="hub-plan-offer__name">Enterprise</span>
            <span className="hub-plan-offer__desc">Operações maiores, condições personalizadas.</span>
            <span className="hub-plan-offer__price">
              Personalizado
              <span className="hub-plan-offer__period"> </span>
            </span>
            <ul className="hub-plan-offer__limits">
              <li>Unidades e equipe negociadas</li>
              <li>Fale com o time comercial</li>
            </ul>
          </button>
        </div>

        {selected === 'vet_solo' ? (
          contractedSolo ? (
            <div className="hub-assinatura__solo hub-assinatura__solo--locked" aria-label="Módulo incluso no Solo">
              <p className="hub-assinatura__solo-label">Módulo incluso no seu Solo</p>
              <div className="hub-assinatura__solo-locked-card">
                <span className="hub-assinatura__solo-card-icon" aria-hidden>
                  {SOLO_ICONS[soloModule]}
                </span>
                <div>
                  <strong>{SOLO_PRIMARY_MODULE_LABELS[soloModule]}</strong>
                  <p>{SOLO_PRIMARY_MODULE_DESCRIPTIONS[soloModule]}</p>
                </div>
                <span className="hub-assinatura__solo-locked-pill">Contratado</span>
              </div>
              <p className="hub-assinatura__solo-locked-hint">
                O módulo incluso não muda enquanto este Solo estiver ativo.
              </p>
            </div>
          ) : (
            <div className="hub-assinatura__solo" role="radiogroup" aria-label="Módulo incluso no Solo">
              <p className="hub-assinatura__solo-label">Escolha o módulo incluso no Solo</p>
              <p className="hub-assinatura__card-sub hub-assinatura__solo-help">
                Essa escolha entra na contratação. Depois de ativo, o módulo incluso não pode ser trocado por aqui.
              </p>
              <div className="hub-assinatura__solo-cards">
                {SOLO_MODULES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={soloModule === m}
                    className={[
                      'hub-assinatura__solo-card',
                      soloModule === m ? 'hub-assinatura__solo-card--on' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    disabled={!soloSelectable}
                    onClick={() => onSoloModule(m)}
                  >
                    <span className="hub-assinatura__solo-card-icon">{SOLO_ICONS[m]}</span>
                    <span className="hub-assinatura__solo-card-name">{SOLO_PRIMARY_MODULE_LABELS[m]}</span>
                    <span className="hub-assinatura__solo-card-desc">{SOLO_PRIMARY_MODULE_DESCRIPTIONS[m]}</span>
                  </button>
                ))}
              </div>
            </div>
          )
        ) : null}

        <div className="hub-assinatura__plans-cta">
          {selectedIsCurrent ? (
            <div className="hub-assinatura__plans-cta-idle">
              <CheckCircle2 size={18} strokeWidth={1.75} aria-hidden />
              <div>
                <strong>Este já é o seu plano atual</strong>
                <p>Para ver detalhes e cobranças, use a aba Minha assinatura.</p>
              </div>
            </div>
          ) : selected === 'enterprise' ? (
            enterpriseWhatsappHref ? (
              <a
                className="pet-wizard__btn pet-wizard__btn--primary"
                href={enterpriseWhatsappHref}
                target="_blank"
                rel="noopener noreferrer"
              >
                Falar com a equipe no WhatsApp
              </a>
            ) : (
              <p className="hub-assinatura__note">
                Canal comercial indisponível neste ambiente. Escreva para a Ladybug Labs pelo suporte do Hub.
              </p>
            )
          ) : selectedOffer?.requiresAccept && selectedOffer.proposal ? (
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary"
              disabled={paying || reviewOpen}
              onClick={() => onAcceptProposal(selectedOffer.proposal!)}
            >
              Revisar e aceitar proposta · {selectedPlan?.name || selectedOffer.view.planName}
            </button>
          ) : requiresPlanChangeGuide ? (
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary"
              disabled={!selectedPlan || paying || reviewOpen}
              onClick={onOpenPlanChangeGuide}
            >
              {selectedPlan ? `Como mudar para ${selectedPlan.name}` : 'Selecione um plano'}
            </button>
          ) : checkoutEligible ? (
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary"
              disabled={!selectedPlan || paying || reviewOpen}
              onClick={onOpenReview}
            >
              {selectedPlan
                ? selectedOffer?.checkoutUsesNegotiated
                  ? `Continuar para pagamento · ${formatPlanPrice(selectedOffer.view.negotiatedCents)}/mês`
                  : sub?.status === 'canceled'
                    ? `Contratar · ${selectedPlan.name}`
                    : `Revisar contratação · ${selectedPlan.name}`
                : 'Selecione um plano'}
            </button>
          ) : selectedOffer?.requiresAccept ? (
            <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoProposals}>
              Ver proposta pendente
            </button>
          ) : (
            <p className="hub-assinatura__note">
              {!canCheckout
                ? 'Somente o administrador pode concluir a contratação.'
                : !mpConfigured
                  ? 'Pagamento ainda não configurado neste ambiente.'
                  : 'Você pode explorar os planos. A contratação fica disponível conforme sua elegibilidade comercial.'}
            </p>
          )}
        </div>
      </section>

      {selectedOffer && !selectedIsCurrent ? (
        <aside className="hub-assinatura__plan-offer-note" aria-live="polite">
          <p className="hub-assinatura__plan-offer-note-kicker">
            {selectedOffer.isFounderOffer || isFounder
              ? 'Condição exclusiva de Parceiro Fundador'
              : 'Condição comercial especial'}
          </p>
          <p className="hub-assinatura__plan-offer-note-body">
            {selectedOffer.status.label}
            {selectedOffer.view.savings != null
              ? ` · economia de ${formatPlanPrice(selectedOffer.view.savings)}/mês`
              : ''}
            {selectedOffer.view.gratuities.length > 0
              ? ` · cortesias: ${selectedOffer.view.gratuities.map((g) => g.label).join(', ')}`
              : ''}
            {selectedOffer.requiresAccept
              ? ' · aceite a proposta antes de autorizar o pagamento.'
              : selectedOffer.checkoutUsesNegotiated
                ? ' · o checkout usa o valor negociado.'
                : ''}
          </p>
        </aside>
      ) : null}

      <details
        className="hub-assinatura__compare-details"
        onToggle={(e) => {
          if (!(e.currentTarget as HTMLDetailsElement).open) return;
          requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>('.hub-assinatura__compare .hub-plans-compare__col--selected')
              ?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
          });
        }}
      >
        <summary>Comparativo de funcionalidades</summary>
        <HubPlanCompareTable
          className="hub-assinatura__compare"
          title=""
          lead=""
          selectedSlug={selected}
        />
        {selectedOffer ? (
          <div className="hub-assinatura__compare-extras">
            <p className="hub-assinatura__micro-label">No plano selecionado</p>
            <div className="hub-assinatura__compare-extras-cols">
              <div>
                <h4 className="hub-assinatura__subhead">Incluso no plano</h4>
                <ul className="hub-assinatura__check-rows">
                  {selectedOffer.view.included.map((b) => (
                    <li key={b.key}>
                      <Check size={15} strokeWidth={2.25} aria-hidden />
                      <span>{b.label}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="hub-assinatura__subhead">Cortesias negociadas</h4>
                {selectedOffer.view.gratuities.length === 0 ? (
                  <p className="hub-assinatura__empty">Nenhuma cortesia além do preço do plano.</p>
                ) : (
                  <ul className="hub-assinatura__check-rows hub-assinatura__check-rows--gift">
                    {selectedOffer.view.gratuities.map((g) => (
                      <li key={g.key}>
                        <Gift size={15} strokeWidth={1.75} aria-hidden />
                        <span>{g.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </details>
    </div>
  );
}

function propostasLead(phase: CommercialPhase): string {
  switch (phase) {
    case 'active':
      return 'A proposta aceita já está refletida na sua assinatura ativa. Novas condições do comercial aparecem aqui.';
    case 'closing':
      return 'A proposta permanece vinculada ao contrato em encerramento. Não há retorno ao estado de primeiro pagamento.';
    case 'canceled':
      return 'Propostas usadas no contrato anterior ficam no histórico. Para recontratar, use Planos ou uma nova condição comercial.';
    case 'past_due':
      return 'Há uma condição comercial vigente, mas a cobrança está em atraso. Regularize em Pagamentos.';
    case 'awaiting_payment':
      return 'O acordo já foi aceito. Falta autorizar o pagamento no Mercado Pago para ativar a mensalidade.';
    case 'trialing':
    case 'founder':
      return 'Aceitar registra o acordo. Autorizar o pagamento no Mercado Pago é um passo separado.';
    default:
      return 'Aceitar registra o acordo. Autorizar o pagamento no Mercado Pago é um passo separado.';
  }
}

function PropostasTab({
  available,
  applied,
  history,
  paidPlans,
  canManage,
  hasMpLink,
  paymentPending,
  phase,
  hasRejectedPayment,
  checkoutEligible,
  isFounder,
  busy,
  onAccept,
  onContinuePayment,
  onGoPayments,
  onGoPlans,
}: {
  available: HubCommercialProposal[];
  applied: HubCommercialProposal[];
  history: HubCommercialProposal[];
  paidPlans: HubPaidPlan[];
  canManage: boolean;
  hasMpLink: boolean;
  paymentPending: boolean;
  phase: CommercialPhase;
  hasRejectedPayment: boolean;
  checkoutEligible: boolean;
  isFounder: boolean;
  busy: string | null;
  onAccept: (p: HubCommercialProposal) => void;
  onContinuePayment: (planSlug: string) => void;
  onGoPayments: () => void;
  onGoPlans: () => void;
}) {
  if (!canManage) {
    return (
      <div className="hub-assinatura__tab-body">
        <p className="hub-clientes__empty-state">Somente o administrador vê propostas comerciais.</p>
      </div>
    );
  }

  const onlyHistory = available.length === 0 && applied.length === 0 && history.length > 0;

  const appliedAccepted = applied.find((p) => p.status === 'accepted') ?? null;
  const paymentPlanSlug = appliedAccepted
    ? buildProposalView(appliedAccepted, paidPlans).planSlug
    : null;
  const showPaymentBanner =
    canManage &&
    checkoutEligible &&
    Boolean(paymentPlanSlug) &&
    (phase === 'awaiting_payment' || phase === 'trialing');

  return (
    <div className="hub-assinatura__tab-body">
      <section className="hub-assinatura__shell hub-assinatura__shell--proposals">
        <header className="hub-assinatura__shell-head">
          <h2 className="hub-assinatura__panel-title">Suas propostas</h2>
          <p className="hub-assinatura__panel-lead">{propostasLead(phase)}</p>
        </header>

        {showPaymentBanner && paymentPlanSlug ? (
          <div className="hub-assinatura__payment-banner" role="status">
            <div>
              <strong>
                {phase === 'trialing'
                  ? 'Proposta aceita — falta autorizar o pagamento'
                  : 'Falta concluir o pagamento'}
              </strong>
              <p>
                {hasMpLink
                  ? 'Abra de novo o Mercado Pago com o mesmo e-mail do pagador. Não criamos outra cobrança automaticamente.'
                  : 'Autorize no Mercado Pago para ativar a mensalidade negociada.'}
              </p>
            </div>
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary"
              onClick={() => onContinuePayment(paymentPlanSlug)}
            >
              {hasMpLink ? 'Tentar pagamento novamente' : 'Continuar para pagamento'}
            </button>
          </div>
        ) : null}

        {available.length > 0 ? (
          <div className="hub-assinatura__proposal-section">
            <h3 className="hub-assinatura__proposal-section-title">Disponíveis para contratação</h3>
            <div className="hub-assinatura__proposal-list">
              {available.map((p) => (
                <ProposalCard
                  key={p.id}
                  proposal={p}
                  lifecycle="available"
                  paidPlans={paidPlans}
                  hasMpLink={hasMpLink}
                  paymentPending={paymentPending}
                  phase={phase}
                  hasRejectedPayment={hasRejectedPayment}
                  checkoutEligible={checkoutEligible}
                  isFounder={isFounder}
                  busy={busy === `proposal:${p.id}`}
                  onAccept={() => onAccept(p)}
                  onContinuePayment={onContinuePayment}
                  onGoPayments={onGoPayments}
                />
              ))}
            </div>
          </div>
        ) : applied.length === 0 ? (
          <div className="hub-assinatura__empty-hero hub-assinatura__empty-hero--inset">
            <span className="hub-assinatura__empty-orb" aria-hidden>
              <Gift size={28} strokeWidth={1.5} />
            </span>
            <p className="hub-assinatura__empty-title">
              {onlyHistory ? 'Nenhuma proposta disponível' : 'Nenhuma proposta no momento'}
            </p>
            <p className="hub-assinatura__empty-copy">
              {onlyHistory
                ? 'Propostas já utilizadas ficam no histórico abaixo. Para recontratar, use o catálogo ou aguarde uma nova condição comercial.'
                : phase === 'active' || phase === 'closing'
                  ? 'Sua condição comercial vigente aparece abaixo, quando houver. Novas ofertas enviadas pelo comercial aparecem aqui.'
                  : 'Quando o time comercial enviar condições especiais, elas aparecem aqui.'}
            </p>
            {onlyHistory ? (
              <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoPlans}>
                Ver planos
              </button>
            ) : null}
          </div>
        ) : null}

        {applied.length > 0 ? (
          <div className="hub-assinatura__proposal-section">
            <h3 className="hub-assinatura__proposal-section-title">
              {phase === 'closing' ? 'Aplicada ao contrato em encerramento' : 'Aplicada ao contrato vigente'}
            </h3>
            <div className="hub-assinatura__proposal-list">
              {applied.map((p) => (
                <ProposalCard
                  key={p.id}
                  proposal={p}
                  lifecycle="applied"
                  paidPlans={paidPlans}
                  hasMpLink={hasMpLink}
                  paymentPending={paymentPending}
                  phase={phase}
                  hasRejectedPayment={hasRejectedPayment}
                  checkoutEligible={checkoutEligible}
                  isFounder={isFounder}
                  busy={busy === `proposal:${p.id}`}
                  onAccept={() => onAccept(p)}
                  onContinuePayment={onContinuePayment}
                  onGoPayments={onGoPayments}
                />
              ))}
            </div>
          </div>
        ) : null}

        {history.length > 0 ? (
          <div className="hub-assinatura__proposal-section">
            <h3 className="hub-assinatura__proposal-section-title">Histórico</h3>
            <div className="hub-assinatura__proposal-history">
              {history.map((p) => (
                <ProposalHistoryCard key={p.id} proposal={p} paidPlans={paidPlans} isFounder={isFounder} />
              ))}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function PagamentosTab({
  payments,
  canManage,
  periodEnd,
  phase,
  hasMpLink,
}: {
  payments: HubBillingPayment[];
  canManage: boolean;
  periodEnd: string | null;
  phase: CommercialPhase;
  hasMpLink: boolean;
}) {
  if (!canManage) {
    return (
      <div className="hub-assinatura__tab-body">
        <p className="hub-clientes__empty-state">Somente o administrador vê o histórico de pagamentos.</p>
      </div>
    );
  }

  const paymentMethodLabel =
    hasMpLink ||
    phase === 'active' ||
    phase === 'past_due' ||
    phase === 'awaiting_payment' ||
    phase === 'closing'
      ? 'Mercado Pago'
      : 'Não cadastrada';
  const emptyCopy =
    phase === 'awaiting_payment'
      ? 'Ainda não registramos cobrança. Conclua a autorização no Mercado Pago; o histórico aparece aqui.'
      : phase === 'active' || phase === 'past_due' || phase === 'closing'
        ? 'Ainda não há lançamentos listados. Se a cobrança acabou de ocorrer, atualize a página em instantes.'
        : 'Você ainda não possui cobranças. Quando contratar uma assinatura paga, o histórico aparece aqui.';

  return (
    <div className="hub-assinatura__tab-body">
      <section className="hub-assinatura__shell">
        <header className="hub-assinatura__shell-head">
          <h2 className="hub-assinatura__panel-title">Pagamentos</h2>
          <p className="hub-assinatura__panel-lead">
            {phase === 'past_due'
              ? 'Há cobrança em atraso. Confira o histórico e regularize quando puder.'
              : phase === 'awaiting_payment'
                ? 'Assim que o pagamento for autorizado, as cobranças aparecem neste histórico.'
                : phase === 'closing'
                  ? 'Renovação automática desativada. O pagamento já registrado permanece no histórico — sem próxima cobrança.'
                  : phase === 'canceled'
                    ? 'Contrato encerrado. O histórico de pagamentos permanece disponível.'
                    : 'Acompanhe suas mensalidades e o histórico da sua assinatura.'}
          </p>
        </header>

        <div className="hub-assinatura__pay-stats">
          <article className="hub-assinatura__card hub-assinatura__card--compact">
            <CreditCard className="hub-assinatura__pay-ico" size={18} strokeWidth={1.75} aria-hidden />
            <span className="hub-assinatura__micro-label">Forma de pagamento</span>
            <strong>{paymentMethodLabel}</strong>
          </article>
          <article className="hub-assinatura__card hub-assinatura__card--compact">
            <Calendar className="hub-assinatura__pay-ico" size={18} strokeWidth={1.75} aria-hidden />
            <span className="hub-assinatura__micro-label">
              {phase === 'closing' ? 'Acesso até' : 'Próxima cobrança'}
            </span>
            <strong>
              {phase === 'closing' || phase === 'canceled'
                ? periodEnd
                  ? formatDate(periodEnd)
                  : 'Não prevista'
                : periodEnd
                  ? formatDate(periodEnd)
                  : 'Não prevista'}
              {phase === 'closing' ? ' · sem renovação' : ''}
            </strong>
          </article>
        </div>

        <article className="hub-assinatura__card hub-assinatura__card--history">
          <h3 className="hub-assinatura__history-title">Histórico de pagamentos</h3>
          {payments.length === 0 ? (
            <div className="hub-assinatura__empty-hero hub-assinatura__empty-hero--inset">
              <span className="hub-assinatura__empty-orb" aria-hidden>
                <Receipt size={28} strokeWidth={1.5} />
              </span>
              <p className="hub-assinatura__empty-title">
                {phase === 'awaiting_payment' ? 'Aguardando primeira cobrança' : 'Sem lançamentos ainda'}
              </p>
              <p className="hub-assinatura__empty-copy">{emptyCopy}</p>
            </div>
          ) : (
            <div className="hub-assinatura__payments">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Data</th>
                    <th scope="col">Valor</th>
                    <th scope="col">Competência</th>
                    <th scope="col">Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {payments.slice(0, 24).map((p) => (
                    <tr key={p.id}>
                      <td>{formatDate(p.created_at)}</td>
                      <td>{formatPlanPrice(p.amount_cents)}</td>
                      <td>{p.billing_period_key || '—'}</td>
                      <td>{paymentLabel(p)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </article>
      </section>
    </div>
  );
}

/* ——— Proposta / modal ——— */

function ProposalHistoryCard({
  proposal,
  paidPlans,
  isFounder,
}: {
  proposal: HubCommercialProposal;
  paidPlans: HubPaidPlan[];
  isFounder: boolean;
}) {
  const [open, setOpen] = useState(false);
  const view = buildProposalView(proposal, paidPlans);
  const isFounderOffer =
    isFounder || /fundador/i.test(proposal.title || '') || /fundador/i.test(proposal.notes || '');
  return (
    <details
      className="hub-assinatura__history-card"
      open={open}
      onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
    >
      <summary>
        <div>
          <strong>{view.planName || proposal.title}</strong>
          <span>
            {proposal.accepted_at
              ? `Aceita em ${formatDate(proposal.accepted_at)}`
              : proposal.status === 'expired'
                ? 'Expirada'
                : proposal.status === 'superseded'
                  ? 'Substituída'
                  : proposal.status === 'withdrawn'
                    ? 'Retirada'
                    : 'Histórico'}
            {isFounderOffer ? ' · Fundador' : ''}
          </span>
        </div>
        <span className="hub-assinatura__history-card-price">
          {formatPlanPrice(view.negotiatedCents)}
        </span>
      </summary>
      <div className="hub-assinatura__history-card-body">
        <p>Esta proposta já foi utilizada ou encerrada e não está disponível para nova contratação.</p>
        {view.capacityLine ? <p>{view.capacityLine}</p> : null}
        {view.gratuities.length > 0 ? (
          <ul>
            {view.gratuities.map((g) => (
              <li key={g.key}>{g.label}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}

function ProposalCard({
  proposal,
  lifecycle,
  paidPlans,
  hasMpLink,
  paymentPending,
  phase,
  hasRejectedPayment,
  checkoutEligible,
  isFounder,
  busy,
  onAccept,
  onContinuePayment,
  onGoPayments,
}: {
  proposal: HubCommercialProposal;
  lifecycle: HubProposalLifecycle;
  paidPlans: HubPaidPlan[];
  hasMpLink: boolean;
  paymentPending: boolean;
  phase: CommercialPhase;
  hasRejectedPayment: boolean;
  checkoutEligible: boolean;
  isFounder: boolean;
  busy: boolean;
  onAccept: () => void;
  onContinuePayment: (planSlug: string) => void;
  onGoPayments: () => void;
}) {
  const view = buildProposalView(proposal, paidPlans);
  const statusUi = proposalStatusLabel(proposal, {
    hasMpLink,
    paymentPending,
    phase,
    hasRejectedPayment,
    lifecycle,
  });
  const needsPaymentCta =
    lifecycle === 'applied' &&
    proposal.status === 'accepted' &&
    checkoutEligible &&
    (phase === 'awaiting_payment' || phase === 'trialing');
  const showRetryLabel = hasRejectedPayment || hasMpLink;
  const isFounderOffer =
    isFounder || /fundador/i.test(proposal.title || '') || /fundador/i.test(proposal.notes || '');

  return (
    <article className="hub-assinatura__proposal">
      <header className="hub-assinatura__proposal-hero">
        <p className="hub-assinatura__proposal-kicker">
          <Award size={14} strokeWidth={1.75} aria-hidden />
          {isFounderOffer
            ? 'Benefício exclusivo de Parceiro Fundador'
            : statusUi.label}
        </p>
        <h3 className="hub-assinatura__proposal-headline">
          {isFounderOffer ? 'Uma parceria que vale mais.' : proposal.title}
        </h3>
        <p className="hub-assinatura__proposal-lead">
          {proposal.notes ||
            (isFounderOffer
              ? 'Condições especiais para continuar crescendo com o PetMi.'
              : 'Condições comerciais negociadas para o seu estabelecimento.')}
        </p>
      </header>

      <div className="hub-assinatura__proposal-planrow">
        <div>
          <span className="hub-assinatura__micro-label">Seu plano</span>
          <p className="hub-assinatura__proposal-plan-name">{view.planName}</p>
          <p className="hub-assinatura__proposal-plan-tag">Gestão completa da sua operação.</p>
        </div>
        <div className="hub-assinatura__proposal-plan-price">
          {view.originalCents != null && view.savings != null ? (
            <span className="hub-assinatura__price-was">
              {formatPlanPrice(view.originalCents)}/mês
            </span>
          ) : null}
          <p className="hub-assinatura__price-hero hub-assinatura__price-hero--sm">
            {formatPlanPrice(view.negotiatedCents)}
            <span>/mês</span>
          </p>
          {view.savings != null ? (
            <span className="hub-assinatura__save-chip">
              {formatPlanPrice(view.savings)} de economia mensal
            </span>
          ) : null}
        </div>
      </div>

      <div className="hub-assinatura__proposal-cols">
        <div>
          <h4 className="hub-assinatura__subhead">Tudo que está incluso</h4>
          <ul className="hub-assinatura__check-rows">
            {view.included.map((b) => (
              <li key={b.key}>
                <Check size={15} strokeWidth={2.25} aria-hidden />
                <span>{b.label}</span>
              </li>
            ))}
            {view.unitLabel ? (
              <li>
                <Check size={15} strokeWidth={2.25} aria-hidden />
                <span>{view.unitLabel}</span>
              </li>
            ) : null}
          </ul>
        </div>
        <aside className="hub-assinatura__benefit-card">
          <p className="hub-assinatura__benefit-kicker">
            <Gift size={14} strokeWidth={1.75} aria-hidden />
            Seus benefícios exclusivos
          </p>
          {view.usersTotal != null ? (
            <>
              <p className="hub-assinatura__benefit-stat">{view.usersTotal} usuários</p>
              <p className="hub-assinatura__benefit-meta">
                {view.usersBase != null
                  ? `${view.usersBase} inclusos${
                      view.usersExtra > 0 ? ` + ${view.usersExtra} de cortesia` : ''
                    }`
                  : null}
              </p>
            </>
          ) : (
            <p className="hub-assinatura__benefit-meta">Condições comerciais especiais.</p>
          )}
          <hr className="hub-assinatura__benefit-rule" />
          <p className="hub-assinatura__benefit-foot">
            {isFounderOffer ? 'Mensalidade especial de Fundador' : 'Mensalidade negociada'}
          </p>
        </aside>
      </div>

      {proposal.status !== 'sent' ? (
        <p className={`hub-assinatura__proposal-badge hub-assinatura__proposal-badge--${statusUi.tone}`}>
          {statusUi.label}
        </p>
      ) : null}

      <div className="hub-assinatura__proposal-footer">
        <p className="hub-assinatura__proposal-meta">
          <Calendar size={14} strokeWidth={1.75} aria-hidden />
          {lifecycle === 'available'
            ? proposal.expires_at
              ? `Disponível para aceite até ${formatDate(proposal.expires_at)}`
              : 'Sem prazo de aceite definido'
            : lifecycle === 'applied' && phase === 'closing'
              ? 'Vinculada ao contrato em encerramento — sem nova contratação automática'
              : lifecycle === 'applied' && phase === 'active'
                ? 'Condição aplicada na assinatura ativa'
                : lifecycle === 'applied' && phase === 'past_due'
                  ? 'Condição vigente — cobrança em atraso'
                  : lifecycle === 'applied' && phase === 'trialing'
                    ? 'Acordo aceito no trial — autorize o pagamento no Mercado Pago (cobrança só após o trial, se ainda vigente)'
                    : lifecycle === 'applied' && phase === 'awaiting_payment'
                      ? hasRejectedPayment
                        ? 'Pagamento não concluído — você pode tentar de novo'
                        : 'Aguardando autorização no Mercado Pago'
                      : 'Proposta vinculada ao contrato'}
        </p>
        {lifecycle === 'available' && proposal.status === 'sent' ? (
          <>
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary hub-assinatura__btn-block"
              disabled={busy}
              onClick={onAccept}
            >
              {busy ? 'Abrindo…' : 'Revisar e aceitar proposta'}
            </button>
            <p className="hub-assinatura__secure-note">
              <ShieldCheck size={14} strokeWidth={1.75} aria-hidden />
              Nenhuma cobrança será realizada nesta etapa
            </p>
          </>
        ) : null}
        {needsPaymentCta ? (
          <button
            type="button"
            className="pet-wizard__btn pet-wizard__btn--primary hub-assinatura__btn-block"
            onClick={() => onContinuePayment(view.planSlug)}
          >
            {showRetryLabel
              ? 'Tentar pagamento novamente'
              : phase === 'trialing'
                ? 'Continuar para autorização de pagamento'
                : 'Continuar para pagamento'}
          </button>
        ) : null}
        {proposal.status === 'accepted' && phase === 'active' ? (
          <p className="hub-assinatura__note">
            Mensalidade negociada ativa. O histórico de cobranças fica em Pagamentos.
          </p>
        ) : null}
        {proposal.status === 'accepted' && phase === 'past_due' ? (
          <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoPayments}>
            Ver pagamentos
          </button>
        ) : null}
      </div>
    </article>
  );
}

function ChangePlanGuideModal({
  open,
  currentPlanName,
  targetPlanName,
  accessUntil,
  canCancel,
  onClose,
  onCancelRenewal,
}: {
  open: boolean;
  currentPlanName: string;
  targetPlanName: string;
  accessUntil: string | null;
  canCancel: boolean;
  onClose: () => void;
  onCancelRenewal: () => void;
}) {
  if (!open) return null;
  return (
    <HubModal
      open
      onClose={onClose}
      size="md"
      title="Troca de plano ainda não é automática"
      subtitle="No MVP não fazemos upgrade ou downgrade na mesma assinatura. Para mudar, cancele a renovação atual e contrate o novo plano."
      footer={
        <div className="hub-assinatura__modal-footer hub-assinatura__modal-footer--stack">
          {canCancel ? (
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary"
              onClick={onCancelRenewal}
            >
              Cancelar renovação e seguir
            </button>
          ) : null}
          <button
            type="button"
            className={
              canCancel
                ? 'pet-wizard__btn pet-wizard__btn--outline'
                : 'pet-wizard__btn pet-wizard__btn--primary'
            }
            onClick={onClose}
          >
            Entendi
          </button>
        </div>
      }
    >
      <div className="hub-assinatura__cancel-modal">
        <div className="hub-assinatura__cancel-modal-icon" aria-hidden>
          <CreditCard size={22} strokeWidth={1.75} />
        </div>
        <dl className="hub-assinatura__cancel-summary">
          <div>
            <dt>Plano atual</dt>
            <dd>{currentPlanName}</dd>
          </div>
          <div>
            <dt>Plano desejado</dt>
            <dd>{targetPlanName}</dd>
          </div>
          <div>
            <dt>Acesso após cancelar a renovação</dt>
            <dd>{accessUntil ? formatDate(accessUntil) : 'Até o fim do período pago'}</dd>
          </div>
        </dl>
        <ol className="hub-assinatura__change-plan-steps">
          <li>
            <strong>1. Cancelar a renovação</strong>
            <span>
              A recorrência atual encerra. Você mantém o plano atual até o fim do período já pago
              {accessUntil ? ` (${formatDateLong(accessUntil)})` : ''}.
            </span>
          </li>
          <li>
            <strong>2. Contratar o {targetPlanName}</strong>
            <span>
              Depois do cancelamento, volte em Planos e contrate. A cobrança do novo plano começa na
              contratação — não há crédito automático dos dias restantes.
            </span>
          </li>
        </ol>
      </div>
    </HubModal>
  );
}

function CancelSubscriptionModal({
  open,
  busy,
  isFounder,
  planName,
  monthlyCents,
  accessUntil,
  onKeep,
  onConfirm,
}: {
  open: boolean;
  busy: boolean;
  isFounder: boolean;
  planName: string;
  monthlyCents: number | null;
  accessUntil: string | null;
  onKeep: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return (
    <HubModal
      open
      onClose={busy ? () => undefined : onKeep}
      size="md"
      title="Cancelar sua assinatura?"
      subtitle="Sentiremos sua falta! Antes de confirmar, confira o que acontecerá com sua assinatura."
      footer={
        <div className="hub-assinatura__modal-footer hub-assinatura__modal-footer--stack">
          <button
            type="button"
            className="pet-wizard__btn pet-wizard__btn--primary"
            disabled={busy}
            onClick={onKeep}
          >
            Manter minha assinatura
          </button>
          <button
            type="button"
            className="pet-wizard__btn pet-wizard__btn--outline hub-assinatura__btn-danger"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? 'Cancelando…' : 'Confirmar cancelamento'}
          </button>
        </div>
      }
    >
      <div className="hub-assinatura__cancel-modal">
        <div className="hub-assinatura__cancel-modal-icon" aria-hidden>
          <CalendarX2 size={22} strokeWidth={1.75} />
        </div>
        <dl className="hub-assinatura__cancel-summary">
          <div>
            <dt>Plano atual</dt>
            <dd>{planName}</dd>
          </div>
          <div>
            <dt>Mensalidade</dt>
            <dd>{formatPlanPrice(monthlyCents)}</dd>
          </div>
          <div>
            <dt>Último dia de acesso integral</dt>
            <dd>{accessUntil ? formatDate(accessUntil) : 'Conforme vigência paga'}</dd>
          </div>
        </dl>
        <ul className="hub-assinatura__cancel-points">
          <li>
            <CheckCircle2 size={18} strokeWidth={1.75} aria-hidden />
            <span>Não haverá novas cobranças recorrentes após a confirmação do cancelamento.</span>
          </li>
          <li>
            <CheckCircle2 size={18} strokeWidth={1.75} aria-hidden />
            <span>
              {accessUntil
                ? `Você mantém os recursos contratados até ${formatDateLong(accessUntil)}.`
                : 'Você mantém os recursos contratados até o fim do período pago.'}
            </span>
          </li>
          <li>
            <CheckCircle2 size={18} strokeWidth={1.75} aria-hidden />
            <span>Seus dados e históricos serão preservados.</span>
          </li>
          {isFounder ? (
            <li>
              <CheckCircle2 size={18} strokeWidth={1.75} aria-hidden />
              <span>
                <strong>Sua participação como Parceiro Fundador será mantida.</strong>
              </span>
            </li>
          ) : null}
        </ul>
      </div>
    </HubModal>
  );
}

function ProposalAcceptModal({
  proposal,
  paidPlans,
  isFounder,
  agreed,
  busy,
  onAgreedChange,
  onClose,
  onConfirm,
}: {
  proposal: HubCommercialProposal | null;
  paidPlans: HubPaidPlan[];
  isFounder: boolean;
  agreed: boolean;
  busy: boolean;
  onAgreedChange: (v: boolean) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  if (!proposal) return null;
  const view = buildProposalView(proposal, paidPlans);
  const isFounderOffer =
    isFounder || /fundador/i.test(proposal.title || '') || /fundador/i.test(proposal.notes || '');

  return (
    <HubModal
      open
      onClose={onClose}
      size="lg"
      title="Confirme suas condições comerciais"
      subtitle={
        isFounderOffer
          ? 'Revise os detalhes da sua proposta exclusiva de Parceiro Fundador antes de confirmar.'
          : 'Revise os detalhes da proposta antes de confirmar.'
      }
      footer={
        <div className="hub-assinatura__modal-footer">
          <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" disabled={busy} onClick={onClose}>
            Voltar
          </button>
          <button
            type="button"
            className="pet-wizard__btn pet-wizard__btn--primary"
            disabled={!agreed || busy}
            onClick={onConfirm}
          >
            {busy ? 'Confirmando…' : 'Confirmar aceite'}
          </button>
        </div>
      }
    >
      <div className="hub-assinatura__modal-body">
        <div className="hub-assinatura__modal-summary">
          <div className="hub-assinatura__modal-summary-top">
            <div>
              <span className="hub-assinatura__micro-label">Plano contratado</span>
              <p className="hub-assinatura__proposal-plan-name">{view.planName}</p>
            </div>
            <div className="hub-assinatura__proposal-plan-price">
              {view.originalCents != null && view.savings != null ? (
                <span className="hub-assinatura__price-was">{formatPlanPrice(view.originalCents)}</span>
              ) : null}
              <p className="hub-assinatura__price-hero hub-assinatura__price-hero--sm">
                {formatPlanPrice(view.negotiatedCents)}
                <span> /mês</span>
              </p>
            </div>
          </div>

          <ul className="hub-assinatura__modal-feat">
            <li>
              <LayoutGrid size={16} strokeWidth={1.75} aria-hidden />
              <span>
                {view.included.length === 1
                  ? view.included[0].label
                  : `Todos os ${view.included.length} módulos operacionais`}
              </span>
            </li>
            {view.usersTotal != null ? (
              <li>
                <Users size={16} strokeWidth={1.75} aria-hidden />
                <span>
                  {view.usersTotal} usuários
                  {view.usersExtra > 0 ? ` — ${view.usersExtra} em cortesia` : ''}
                </span>
              </li>
            ) : null}
            {view.unitLabel ? (
              <li>
                <Building2 size={16} strokeWidth={1.75} aria-hidden />
                <span>{view.unitLabel}</span>
              </li>
            ) : null}
            {isFounderOffer ? (
              <li>
                <Gift size={16} strokeWidth={1.75} aria-hidden />
                <span>Condição comercial exclusiva de Fundador</span>
              </li>
            ) : null}
          </ul>

          {view.savings != null ? (
            <div className="hub-assinatura__modal-save-row">
              <span>Economia mensal no plano base</span>
              <strong>{formatPlanPrice(view.savings)}</strong>
            </div>
          ) : null}
        </div>

        <div className="hub-assinatura__modal-safe">
          <ShieldCheck size={18} strokeWidth={1.75} aria-hidden />
          <div>
            <strong>Nenhuma cobrança será realizada agora</strong>
            <p>
              O aceite registra o acordo comercial. A autorização de pagamento no Mercado Pago é um passo
              posterior e separado.
            </p>
          </div>
        </div>

        <label className="hub-assinatura__auth-check">
          <input
            type="checkbox"
            checked={agreed}
            disabled={busy}
            onChange={(e) => onAgreedChange(e.target.checked)}
          />
          <span>Li e concordo com os valores, benefícios e condições apresentados nesta proposta.</span>
        </label>
      </div>
    </HubModal>
  );
}

/**
 * Drawer de autorização financeira (HubSidePanel).
 * Aceite comercial permanece no HubModal separado.
 * Composição: oferta aceita / sessão — não reconstrói preços do catálogo.
 */
function CheckoutReviewDrawer({
  open,
  plan,
  priceCents,
  catalogCents,
  soloModule,
  offer,
  sub,
  onTrial,
  payerEmail,
  paymentAuth,
  paying,
  onSoloModule,
  onPayerEmailChange,
  onPaymentAuthChange,
  onClose,
  onConfirm,
}: {
  open: boolean;
  plan: HubPaidPlan;
  priceCents: number | null;
  catalogCents: number | null;
  soloModule?: SoloPrimaryModule;
  offer: PlanCommercialOffer | null;
  sub: HubSubscriptionMe['subscription'];
  onTrial: boolean;
  payerEmail: string;
  paymentAuth: boolean;
  paying: boolean;
  onSoloModule: (m: SoloPrimaryModule) => void;
  onPayerEmailChange: (v: string) => void;
  onPaymentAuthChange: (v: boolean) => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const payerEmailOk = isValidPayerEmail(payerEmail);
  const soloLocked =
    plan.slug === 'vet_solo' &&
    sub?.base_plan_slug === 'vet_solo' &&
    ['pending_payment', 'trialing', 'active', 'past_due'].includes(String(sub?.status || ''));
  const showStrike = catalogCents != null && priceCents != null && catalogCents !== priceCents;
  const sessionMatchesPlan =
    Boolean(sub) &&
    (sub?.negotiated_plan_slug === plan.slug ||
      (!sub?.negotiated_plan_slug && sub?.base_plan_slug === plan.slug));
  const compositionModules =
    offer?.view.included?.length
      ? undefined
      : sessionMatchesPlan && sub?.enabled_modules?.length
        ? sub.enabled_modules
        : undefined;
  const caps = commercialCapabilitiesForPlan(plan.slug, {
    soloPrimary: soloModule,
    enabledModules: compositionModules,
  });
  const moduleLabels =
    offer?.view.included && offer.view.included.length > 0
      ? offer.view.included.map((i) => i.label)
      : caps.map((c) => c.label);
  const gratuities = offer?.view.gratuities ?? [];
  const usersTotal =
    offer?.view.usersTotal ??
    (sessionMatchesPlan && sub?.max_users != null ? sub.max_users : null);
  const usersBase = offer?.view.usersBase ?? null;
  const usersExtra = offer?.view.usersExtra ?? 0;
  const unitLabel =
    offer?.view.unitLabel ||
    (sessionMatchesPlan && sub?.max_units != null
      ? sub.max_units === 1
        ? '1 unidade'
        : `${sub.max_units} unidades`
      : hubPlanUnitLine(plan));
  const usersLine =
    usersTotal != null
      ? usersExtra > 0 && usersBase != null
        ? `${usersTotal} usuários — ${usersExtra} em cortesia`
        : `${usersTotal} usuários`
      : hubPlanPeopleLine(plan);
  const savings = offer?.view.savings ?? null;
  const validityIso =
    offer?.proposal?.expires_at ||
    (onTrial ? sub?.access_grant_expires_at : null) ||
    null;
  const isFounderOffer = Boolean(offer?.isFounderOffer);

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title="Revisar contratação"
      subtitle={
        isFounderOffer
          ? 'Condições do Parceiro Fundador — autorização no Mercado Pago é o próximo passo.'
          : 'Confira o resumo antes de ir ao Mercado Pago. Você ainda poderá cancelar lá.'
      }
      titleIcon={<CreditCard size={18} strokeWidth={1.75} />}
      contentKey={`${plan.slug}:${soloModule || ''}:${priceCents ?? 'x'}`}
      footer={
        <div className="hub-assinatura__checkout-drawer-footer">
          <div className="hub-assinatura__checkout-drawer-total">
            <span className="hub-assinatura__micro-label">Total mensal</span>
            <div className="hub-assinatura__checkout-drawer-total-row">
              {showStrike ? (
                <span className="hub-assinatura__price-was">{formatPlanPrice(catalogCents)}</span>
              ) : null}
              <strong>
                {formatPlanPrice(priceCents)}
                <span>/mês</span>
              </strong>
            </div>
            {savings != null ? (
              <span className="hub-assinatura__checkout-drawer-save">
                Economia de {formatPlanPrice(savings)}/mês
              </span>
            ) : null}
          </div>
          <div className="hub-assinatura__checkout-drawer-actions">
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--outline"
              disabled={paying}
              onClick={onClose}
            >
              Voltar
            </button>
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary"
              disabled={
                !paymentAuth ||
                !payerEmailOk ||
                paying ||
                (plan.slug === 'vet_solo' && !soloModule && !soloLocked)
              }
              onClick={onConfirm}
            >
              {paying ? 'Abrindo Mercado Pago…' : 'Continuar no Mercado Pago'}
            </button>
          </div>
        </div>
      }
    >
      <div className="hub-assinatura__checkout-drawer">
        {isFounderOffer ? (
          <p className="hub-assinatura__plan-offer-note-kicker">
            <Award size={14} strokeWidth={1.75} aria-hidden />
            Condição exclusiva de Parceiro Fundador
          </p>
        ) : null}

        <div className="hub-assinatura__checkout-drawer-hero">
          <div>
            <span className="hub-assinatura__micro-label">Plano</span>
            <h3 className="hub-assinatura__checkout-drawer-plan">{plan.name}</h3>
            {plan.description ? (
              <p className="hub-assinatura__card-sub">{plan.description}</p>
            ) : null}
          </div>
          <div className="hub-assinatura__checkout-drawer-price">
            {showStrike ? (
              <span className="hub-assinatura__price-was">{formatPlanPrice(catalogCents)}/mês</span>
            ) : null}
            <p className="hub-assinatura__price-hero hub-assinatura__price-hero--sm">
              {formatPlanPrice(priceCents)}
              <span>/mês</span>
            </p>
          </div>
        </div>

        {plan.slug === 'vet_solo' ? (
          <section className="hub-assinatura__checkout-section" aria-label="Módulo incluso no Solo">
            <h4 className="hub-assinatura__subhead">Módulo principal</h4>
            {soloLocked && soloModule ? (
              <>
                <p className="hub-assinatura__card-sub">Módulo incluso já definido neste contrato.</p>
                <div className="hub-assinatura__solo-locked-card">
                  <span className="hub-assinatura__solo-card-icon" aria-hidden>
                    {SOLO_ICONS[soloModule]}
                  </span>
                  <div>
                    <strong>{SOLO_PRIMARY_MODULE_LABELS[soloModule]}</strong>
                    <p>{SOLO_PRIMARY_MODULE_DESCRIPTIONS[soloModule]}</p>
                  </div>
                  <span className="hub-assinatura__solo-locked-pill">Definido</span>
                </div>
              </>
            ) : (
              <>
                <p className="hub-assinatura__card-sub">Escolha o módulo incluso no Solo.</p>
                <div
                  className="hub-assinatura__solo-cards hub-assinatura__solo-cards--drawer"
                  role="radiogroup"
                >
                  {SOLO_MODULES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={soloModule === m}
                      className={[
                        'hub-assinatura__solo-card',
                        soloModule === m ? 'hub-assinatura__solo-card--on' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      disabled={paying}
                      onClick={() => onSoloModule(m)}
                    >
                      <span className="hub-assinatura__solo-card-icon">{SOLO_ICONS[m]}</span>
                      <span className="hub-assinatura__solo-card-name">
                        {SOLO_PRIMARY_MODULE_LABELS[m]}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </section>
        ) : null}

        <section className="hub-assinatura__checkout-section">
          <h4 className="hub-assinatura__subhead">Composição incluída</h4>
          <ul className="hub-assinatura__modal-feat">
            <li>
              <LayoutGrid size={16} strokeWidth={1.75} aria-hidden />
              <span>
                {moduleLabels.length === 1
                  ? moduleLabels[0]
                  : moduleLabels.length > 1
                    ? `${moduleLabels.length} módulos: ${moduleLabels.join(', ')}`
                    : formatCapabilitiesLine(caps)}
              </span>
            </li>
            <li>
              <Users size={16} strokeWidth={1.75} aria-hidden />
              <span>{usersLine}</span>
            </li>
            <li>
              <Building2 size={16} strokeWidth={1.75} aria-hidden />
              <span>{unitLabel}</span>
            </li>
            {isFounderOffer ? (
              <li>
                <Award size={16} strokeWidth={1.75} aria-hidden />
                <span>Condição comercial exclusiva de Fundador</span>
              </li>
            ) : null}
          </ul>
          {savings != null ? (
            <div className="hub-assinatura__modal-save-row">
              <span>Economia mensal no plano base</span>
              <strong>{formatPlanPrice(savings)}</strong>
            </div>
          ) : null}
        </section>

        {gratuities.length > 0 ? (
          <section className="hub-assinatura__checkout-section">
            <h4 className="hub-assinatura__subhead">Cortesias negociadas</h4>
            <ul className="hub-assinatura__check-rows hub-assinatura__check-rows--gift">
              {gratuities.map((g) => (
                <li key={g.key}>
                  <Gift size={15} strokeWidth={1.75} aria-hidden />
                  <span>{g.label}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="hub-assinatura__checkout-section">
          <h4 className="hub-assinatura__subhead">Vigência e cobrança</h4>
          <dl className="hub-assinatura__review-dl hub-assinatura__review-dl--compact">
            {validityIso ? (
              <div>
                <dt>Validade da condição</dt>
                <dd>até {formatDate(validityIso)}</dd>
              </div>
            ) : null}
            <div>
              <dt>Início da cobrança</dt>
              <dd>
                {onTrial
                  ? 'Somente após o fim do período de avaliação'
                  : 'Após autorização no Mercado Pago'}
              </dd>
            </div>
            <div>
              <dt>Composição financeira</dt>
              <dd>
                {showStrike
                  ? `${formatPlanPrice(priceCents)}/mês (tabela ${formatPlanPrice(catalogCents)})`
                  : `${formatPlanPrice(priceCents)}/mês`}
              </dd>
            </div>
          </dl>
        </section>

        <section className="hub-assinatura__checkout-section" aria-label="E-mail para pagamento">
          <h4 className="hub-assinatura__subhead">E-mail para pagamento</h4>
          <p className="hub-assinatura__card-sub">
            Use este mesmo e-mail no checkout do Mercado Pago — na conta logada ou ao continuar sem
            conta.
          </p>
          <label className="hub-assinatura__payer-email">
            <span className="hub-assinatura__micro-label">E-mail no Mercado Pago</span>
            <input
              type="email"
              className="pet-wizard__input hub-assinatura__payer-email-input"
              autoComplete="email"
              inputMode="email"
              value={payerEmail}
              disabled={paying}
              onChange={(e) => onPayerEmailChange(e.target.value)}
              placeholder="seu@email.com"
            />
          </label>
          {payerEmail.trim() && !payerEmailOk ? (
            <p className="hub-assinatura__payer-email-hint hub-assinatura__payer-email-hint--err">
              Informe um e-mail válido.
            </p>
          ) : null}
        </section>

        <section
          className="hub-assinatura__checkout-addons"
          aria-label="Complementos futuros"
        >
          <h4 className="hub-assinatura__subhead">Complementos</h4>
          <p className="hub-assinatura__card-sub">
            Módulos adicionais, usuários e unidades extras poderão ser incluídos aqui no futuro.
            Nesta etapa a mensalidade segue só a composição comercial já validada.
          </p>
          <ul className="hub-assinatura__checkout-addons-list">
            <li aria-disabled="true">+ Módulo adicional — em breve</li>
            <li aria-disabled="true">+ Usuários extras — em breve</li>
            <li aria-disabled="true">+ Unidades extras — em breve</li>
          </ul>
        </section>

        <div className="hub-assinatura__modal-safe">
          <ShieldCheck size={18} strokeWidth={1.75} aria-hidden />
          <div>
            <strong>Autorização financeira</strong>
            <p>
              Ao continuar, você será redirecionado ao Mercado Pago. Nenhuma cobrança adicional é
              criada neste painel — usamos o mesmo fluxo de checkout já existente.
            </p>
          </div>
        </div>

        <label className="hub-assinatura__auth-check">
          <input
            type="checkbox"
            checked={paymentAuth}
            onChange={(e) => onPaymentAuthChange(e.target.checked)}
            disabled={paying}
          />
          <span>
            Autorizo o PetMi Hub a iniciar a cobrança mensal via Mercado Pago conforme as condições
            acima
            {onTrial ? ' (após o trial)' : ''}.
          </span>
        </label>
      </div>
    </HubSidePanel>
  );
}

function PaidPlanCard({
  plan,
  selected,
  current,
  disabled,
  offer,
  onSelect,
}: {
  plan: HubPaidPlan;
  selected: boolean;
  current: boolean;
  disabled: boolean;
  offer: PlanCommercialOffer | null;
  onSelect: (slug: string) => void;
}) {
  const highlight = HUB_PLAN_HIGHLIGHT[plan.slug];
  const negotiatedCents = offer?.view.negotiatedCents ?? null;
  const showNegotiated =
    offer != null &&
    negotiatedCents != null &&
    plan.monthly_price_cents != null &&
    negotiatedCents !== plan.monthly_price_cents;
  const caps = commercialCapabilitiesForPlan(plan.slug);
  const className = [
    'hub-plan-offer',
    selected ? 'hub-plan-offer--selected' : '',
    current ? 'hub-plan-offer--current' : '',
    offer ? 'hub-plan-offer--commercial' : '',
    plan.slug === 'growth' && !offer ? 'hub-plan-offer--emphasis' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      className={className}
      onClick={() => onSelect(plan.slug)}
    >
      <div className="hub-plan-offer__top">
        {current ? <span className="hub-plan-offer__badge">Plano atual</span> : null}
        {!current && offer ? (
          <span className={`hub-plan-offer__badge hub-plan-offer__badge--${offer.status.tone}`}>
            {offer.status.label}
          </span>
        ) : null}
        {!current && !offer ? <span className="hub-plan-offer__badge hub-plan-offer__badge--empty" /> : null}
        {offer?.isFounderOffer ? (
          <span className="hub-plan-offer__kicker">Parceiro Fundador</span>
        ) : highlight ? (
          <span className="hub-plan-offer__kicker">{highlight}</span>
        ) : null}
      </div>
      <span className="hub-plan-offer__name">{plan.name}</span>
      {plan.description ? <span className="hub-plan-offer__desc">{plan.description}</span> : null}
      <span
        className={[
          'hub-plan-offer__price',
          showNegotiated ? 'hub-plan-offer__price--negotiated' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {showNegotiated ? (
          <>
            <span className="hub-assinatura__price-was">{formatPlanPrice(plan.monthly_price_cents)}</span>
            <span className="hub-plan-offer__price-now">
              {formatPlanPrice(negotiatedCents)}
              <span className="hub-plan-offer__period">/mês</span>
            </span>
          </>
        ) : (
          <>
            {formatPlanPrice(plan.monthly_price_cents)}
            <span className="hub-plan-offer__period">/mês</span>
          </>
        )}
      </span>
      {offer?.view.savings != null ? (
        <span className="hub-plan-offer__save">
          Economia de {formatPlanPrice(offer.view.savings)}/mês
        </span>
      ) : null}
      <ul className="hub-plan-offer__limits">
        <li>{capabilityCountLabel(caps)}</li>
        <li>{offer?.view.unitLabel || hubPlanUnitLine(plan)}</li>
        <li>
          {offer?.view.usersTotal != null
            ? `${offer.view.usersTotal} usuários`
            : hubPlanPeopleLine(plan)}
        </li>
        {offer?.view.gratuities.slice(0, 2).map((g) => (
          <li key={g.key} className="hub-plan-offer__gift">
            {g.label}
          </li>
        ))}
      </ul>
    </button>
  );
}

/* ——— Helpers de apresentação ——— */

type ProposalView = {
  planSlug: string;
  planName: string;
  originalCents: number | null;
  negotiatedCents: number | null;
  savings: number | null;
  included: Array<{ key: string; label: string }>;
  gratuities: Array<{ key: string; label: string }>;
  capacityLine: string | null;
  usersTotal: number | null;
  usersBase: number | null;
  usersExtra: number;
  unitLabel: string | null;
};

type PlanCommercialOffer = {
  proposal: HubCommercialProposal | null;
  view: ProposalView;
  status: { label: string; tone: 'pending' | 'ok' | 'muted' | 'wait' };
  isFounderOffer: boolean;
  /** Mostra preço negociado no card (proposta válida ou override vigente). */
  displayNegotiated: boolean;
  /** Checkout pode usar o valor negociado (já aceito / override na assinatura). */
  checkoutUsesNegotiated: boolean;
  /** Proposta `sent` — precisa aceitar antes do pagamento. */
  requiresAccept: boolean;
};

function buildProposalView(proposal: HubCommercialProposal, paidPlans: HubPaidPlan[]): ProposalView {
  const items = (proposal.items || []).filter((i) => i.included && i.item_kind !== 'extension');
  const planItem = items.find((i) => i.item_kind === 'plan_base');
  const planSlug = planItem?.item_key || '';
  const catalog = paidPlans.find((p) => p.slug === planSlug);
  const originalCents = catalog?.monthly_price_cents ?? null;
  const negotiatedCents = planItem?.is_gratuity
    ? 0
    : planItem?.unit_price_cents != null
      ? planItem.unit_price_cents
      : originalCents;
  const savings =
    originalCents != null && negotiatedCents != null && originalCents > negotiatedCents
      ? originalCents - negotiatedCents
      : null;

  const caps = commercialCapabilitiesForPlan(planSlug);
  const included = caps.map((c) => ({ key: c.key, label: c.label }));

  // Paridade com o backend: soma todo capacity_* incluso (pago + cortesia).
  const extraUsers = items
    .filter((i) => i.item_kind === 'capacity_user')
    .reduce((s, i) => s + Math.max(0, Number(i.quantity) || 0), 0);
  const extraUnits = items
    .filter((i) => i.item_kind === 'capacity_unit')
    .reduce((s, i) => s + Math.max(0, Number(i.quantity) || 0), 0);
  const courtesyUsers = items
    .filter((i) => i.item_kind === 'capacity_user' && i.is_gratuity)
    .reduce((s, i) => s + Math.max(0, Number(i.quantity) || 0), 0);

  const gratuities: Array<{ key: string; label: string }> = [];
  for (const i of items.filter((x) => x.is_gratuity && x.item_kind !== 'plan_base' && x.item_kind !== 'module')) {
    const qty = i.quantity && i.quantity > 1 ? ` · qtd. ${i.quantity}` : '';
    gratuities.push({ key: `${i.item_kind}:${i.item_key}`, label: `${i.display_name}${qty}` });
  }

  const baseUsers = catalog?.max_users ?? null;
  const baseUnits = catalog?.max_units ?? null;
  const usersTotal =
    baseUsers != null || extraUsers > 0 ? (baseUsers ?? 0) + extraUsers : null;
  const unitsTotal =
    baseUnits != null || extraUnits > 0 ? (baseUnits ?? 0) + extraUnits : null;
  const unitLabel =
    unitsTotal == null
      ? null
      : unitsTotal === 1
        ? '1 unidade'
        : `${unitsTotal} unidades`;
  let capacityLine: string | null = null;
  if (usersTotal != null) {
    capacityLine =
      courtesyUsers > 0
        ? `${usersTotal} usuários no total (${baseUsers ?? 0} inclusos + ${courtesyUsers} em cortesia)`
        : extraUsers > 0
          ? `${usersTotal} usuários no total`
          : baseUsers != null
            ? `Até ${baseUsers} usuários inclusos`
            : null;
  }
  if (unitLabel) {
    capacityLine = [capacityLine, unitLabel].filter(Boolean).join(' · ');
  }

  return {
    planSlug,
    planName: commercialPlanDisplayName(planSlug, planItem?.display_name),
    originalCents,
    negotiatedCents,
    savings,
    included,
    gratuities,
    capacityLine,
    usersTotal,
    usersBase: baseUsers,
    usersExtra: courtesyUsers,
    unitLabel,
  };
}

function isFounderProposalText(proposal: HubCommercialProposal): boolean {
  return /fundador/i.test(proposal.title || '') || /fundador/i.test(proposal.notes || '');
}

function proposalPlanSlug(proposal: HubCommercialProposal): string {
  const planItem = (proposal.items || []).find((i) => i.included && i.item_kind === 'plan_base');
  return planItem?.item_key || '';
}

/**
 * Ofertas por plan_slug: só `available` (contratáveis) e `applied` (exibição vigente).
 * Histórico nunca entra — evita reutilizar desconto/cortesia encerrados.
 */
function buildPlanOffersBySlug(opts: {
  paidPlans: HubPaidPlan[];
  available: HubCommercialProposal[];
  applied: HubCommercialProposal[];
  sub: HubSubscriptionMe['subscription'];
  isFounder: boolean;
  hasMpLink: boolean;
  paymentPending: boolean;
  phase: CommercialPhase;
}): Map<string, PlanCommercialOffer> {
  const map = new Map<string, PlanCommercialOffer>();
  const bySlug = new Map<string, { proposal: HubCommercialProposal; lifecycle: HubProposalLifecycle }>();

  for (const p of opts.available) {
    const slug = proposalPlanSlug(p);
    if (!slug) continue;
    bySlug.set(slug, { proposal: p, lifecycle: 'available' });
  }
  for (const p of opts.applied) {
    const slug = proposalPlanSlug(p);
    if (!slug || bySlug.has(slug)) continue;
    bySlug.set(slug, { proposal: p, lifecycle: 'applied' });
  }

  for (const [slug, { proposal, lifecycle }] of bySlug) {
    const view = buildProposalView(proposal, opts.paidPlans);
    const requiresAccept = lifecycle === 'available';
    // Trial incluso: contratação antecipada usa o valor negociado (cobrança pode ser adiada).
    // Em encerramento: exibe condição aplicada, sem CTA de novo pagamento negociado.
    const checkoutUsesNegotiated =
      lifecycle === 'applied' &&
      (opts.phase === 'awaiting_payment' ||
        opts.phase === 'trialing' ||
        opts.phase === 'active' ||
        opts.phase === 'past_due');
    map.set(slug, {
      proposal,
      view,
      status: proposalStatusLabel(proposal, {
        hasMpLink: opts.hasMpLink,
        paymentPending: opts.paymentPending,
        phase: opts.phase,
        lifecycle,
      }),
      isFounderOffer: opts.isFounder || isFounderProposalText(proposal),
      displayNegotiated: true,
      checkoutUsesNegotiated,
      requiresAccept,
    });
  }

  // Override vigente na assinatura (pós-aceite), se ainda contractual e sem oferta do slug.
  // Não reaproveita em `closing`/`canceled` para checkout — só display via `applied`.
  const negotiatedSlug = opts.sub?.negotiated_plan_slug;
  const canReuseOverride =
    opts.phase === 'active' ||
    opts.phase === 'past_due' ||
    opts.phase === 'awaiting_payment' ||
    opts.phase === 'trialing';
  if (
    canReuseOverride &&
    negotiatedSlug &&
    !map.has(negotiatedSlug) &&
    opts.sub?.chargeable_monthly_cents != null
  ) {
    const catalog = opts.paidPlans.find((p) => p.slug === negotiatedSlug);
    const originalCents = catalog?.monthly_price_cents ?? opts.sub.monthly_price_cents ?? null;
    const negotiatedCents = opts.sub.chargeable_monthly_cents;
    const savings =
      originalCents != null && negotiatedCents < originalCents
        ? originalCents - negotiatedCents
        : null;
    const caps = commercialCapabilitiesForPlan(negotiatedSlug);
    map.set(negotiatedSlug, {
      proposal: null,
      view: {
        planSlug: negotiatedSlug,
        planName: commercialPlanDisplayName(negotiatedSlug, catalog?.name),
        originalCents,
        negotiatedCents,
        savings,
        included: caps.map((c) => ({ key: c.key, label: c.label })),
        gratuities: [],
        capacityLine:
          opts.sub.max_users != null || opts.sub.max_units != null
            ? [
                opts.sub.max_users != null ? `Até ${opts.sub.max_users} usuários` : null,
                opts.sub.max_units != null
                  ? opts.sub.max_units === 1
                    ? '1 unidade'
                    : `Até ${opts.sub.max_units} unidades`
                  : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : null,
        usersTotal: opts.sub.max_users,
        usersBase: opts.sub.max_users,
        usersExtra: 0,
        unitLabel:
          opts.sub.max_units == null
            ? null
            : opts.sub.max_units === 1
              ? '1 unidade'
              : `Até ${opts.sub.max_units} unidades`,
      },
      status: { label: 'Condição negociada', tone: 'ok' },
      isFounderOffer: opts.isFounder,
      displayNegotiated: true,
      checkoutUsesNegotiated: true,
      requiresAccept: false,
    });
  }

  return map;
}

function proposalStatusLabel(
  proposal: HubCommercialProposal,
  opts: {
    hasMpLink: boolean;
    paymentPending?: boolean;
    phase?: CommercialPhase;
    hasRejectedPayment?: boolean;
    lifecycle?: HubProposalLifecycle;
  },
): { label: string; tone: 'pending' | 'ok' | 'muted' | 'wait' } {
  const lifecycle = opts.lifecycle || proposal.lifecycle;
  if (lifecycle === 'history' || proposal.status === 'expired') {
    return { label: 'Histórico', tone: 'muted' };
  }
  if (proposal.status === 'superseded') return { label: 'Substituída', tone: 'muted' };
  if (proposal.status === 'withdrawn') return { label: 'Retirada', tone: 'muted' };
  if (lifecycle === 'available' || proposal.status === 'sent') {
    return { label: 'Pendente de aceite', tone: 'pending' };
  }
  if (proposal.status === 'accepted' || lifecycle === 'applied') {
    if (opts.phase === 'active') return { label: 'Vigente na assinatura', tone: 'ok' };
    if (opts.phase === 'closing') return { label: 'Vinculada · em encerramento', tone: 'ok' };
    if (opts.phase === 'canceled') return { label: 'Associada ao contrato encerrado', tone: 'muted' };
    if (opts.phase === 'past_due') return { label: 'Vigente · pagamento em atraso', tone: 'wait' };
    if (opts.phase === 'trialing') {
      return { label: 'Aceita · finalize no Mercado Pago', tone: 'wait' };
    }
    if (opts.phase === 'awaiting_payment' || opts.paymentPending) {
      if (opts.hasRejectedPayment) {
        return { label: 'Aceita · pagamento não concluído', tone: 'wait' };
      }
      return { label: 'Aceita · aguardando pagamento', tone: 'wait' };
    }
    return { label: 'Aplicada ao contrato', tone: 'ok' };
  }
  return { label: proposal.status, tone: 'muted' };
}

function statusNotice(
  sub: HubSubscriptionMe['subscription'],
): { text: string; tone: 'info' | 'warn' | 'ok' } | null {
  if (!sub) return null;
  if (sub.notice_code === 'cancel_at_period_end' || commercialPhaseOf(sub) === 'closing') {
    const ends = sub.access_ends_at || sub.current_period_end;
    return {
      tone: 'info',
      text: ends
        ? `Em encerramento — renovação automática desativada. Acesso e benefícios até ${formatDate(ends)}, sem próxima cobrança.`
        : 'Em encerramento — renovação automática desativada, sem próxima cobrança.',
    };
  }
  if (sub.notice_code === 'renewal_grace') {
    return {
      tone: 'warn',
      text: 'Renovação em atraso — tolerância com acesso completo. Regularize o pagamento quando puder.',
    };
  }
  if (sub.status === 'pending_payment') {
    return {
      tone: 'warn',
      text: 'Proposta aceita — autorize o pagamento no Mercado Pago para ativar a mensalidade negociada.',
    };
  }
  if (sub.status === 'past_due') {
    return {
      tone: 'warn',
      text:
        sub.access_mode === 'read_history'
          ? 'Pagamento em atraso: acesso limitado à continuidade operacional.'
          : 'Pagamento em atraso — período de tolerância ativo.',
    };
  }
  if (sub.status === 'canceled') {
    return {
      tone: 'info',
      text: 'Contrato encerrado. Histórico e continuidade operacional preservados — você pode contratar novamente.',
    };
  }
  if (sub.status === 'trialing' && sub.access_grant_expires_at) {
    return {
      tone: 'ok',
      text: `Trial ativo até ${formatDate(sub.access_grant_expires_at)}. A cobrança só começa após o fim da avaliação.`,
    };
  }
  if (sub.status === 'active' && sub.current_period_end && !sub.renewal_disabled) {
    return { tone: 'ok', text: `Próxima cobrança prevista em ${formatDate(sub.current_period_end)}.` };
  }
  return null;
}

function shortStatus(
  sub: HubSubscriptionMe['subscription'],
  isFounder: boolean,
  onTrial: boolean,
): string {
  if (!sub) return '—';
  if (onTrial) return 'Em trial';
  if (isFounder) return 'Fundador';
  switch (sub.status) {
    case 'active':
      return 'Ativa';
    case 'past_due':
      return 'Em atraso';
    case 'pending_payment':
      return 'Pagamento pendente';
    case 'canceled':
      return periodStillActive(sub.access_ends_at || sub.current_period_end)
        ? 'Em encerramento'
        : 'Encerrada';
    default:
      return sub.status;
  }
}

function mensalidadeLabel(
  sub: NonNullable<HubSubscriptionMe['subscription']>,
  paidPlans: HubPaidPlan[],
): string {
  const price =
    sub.chargeable_monthly_cents ?? sub.override_monthly_cents ?? sub.monthly_price_cents ?? null;
  if (sub.status === 'beta' || (sub.is_beta && sub.status !== 'active' && sub.status !== 'trialing')) {
    return 'Sem cobrança';
  }
  if (sub.status === 'trialing') return 'Sem cobrança no trial';
  if (price == null) return '—';
  const catalog =
    paidPlans.find((p) => p.slug === (sub.negotiated_plan_slug || sub.base_plan_slug))
      ?.monthly_price_cents ?? sub.monthly_price_cents;
  if (catalog != null && catalog !== price && sub.override_monthly_cents != null) {
    return `${formatPlanPrice(price)}/mês (tabela ${formatPlanPrice(catalog)})`;
  }
  return `${formatPlanPrice(price)}/mês`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('pt-BR');
  } catch {
    return iso;
  }
}

function formatDateLong(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('pt-BR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

function paymentLabel(p: HubBillingPayment): string {
  const raw = (p.payment_outcome || p.status || '').toLowerCase();
  if (raw.includes('approved') || raw === 'paid') return p.period_applied ? 'Pago' : 'Pago';
  if (raw.includes('pending')) return 'Pendente';
  if (raw.includes('rejected') || raw.includes('cancelled') || raw.includes('canceled')) {
    return 'Não concluído';
  }
  if (p.period_applied) return 'Pago';
  return 'Registrado';
}

export default HubAssinaturaPage;
