import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Award,
  Building2,
  Calendar,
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
import { HubModal, HubTabs, useAlert } from '@petimi/hub-ui';
import '@petimi/hub-ui/pages/clientes/clientes.css';
import '@petimi/hub-ui/pages/pets/wizard/pet-wizard.css';
import './hub-onboarding-page.css';
import {
  formatPlanPrice,
  hubSubscriptionApi,
  type HubBillingPayment,
  type HubCommercialProposal,
  type HubPaidPlan,
  type HubSubscriptionMe,
  type SoloPrimaryModule,
} from '../services/hubSubscriptionApi';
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
};

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `hub_checkout_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `hub_checkout_${Date.now()}_${Math.random().toString(36).slice(2)}`;
}

function parseTab(raw: string | null): AssinaturaTab {
  if (raw === 'planos' || raw === 'propostas' || raw === 'pagamentos' || raw === 'minha') return raw;
  return 'minha';
}

const HubAssinaturaPage: React.FC = () => {
  const { showError, showSuccess, showConfirm } = useAlert();
  const [params, setParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [data, setData] = useState<HubSubscriptionMe | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [soloModule, setSoloModule] = useState<SoloPrimaryModule>('clinic');
  const [payments, setPayments] = useState<HubBillingPayment[]>([]);
  const [proposals, setProposals] = useState<HubCommercialProposal[]>([]);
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
    const catalog = mergeLaunchPaidPlans(me.paid_plans ?? []);
    setSelected((current) => {
      if (current && catalog.some((p) => p.slug === current)) return current;
      const currentSlug = me.subscription?.base_plan_slug;
      if (currentSlug && catalog.some((p) => p.slug === currentSlug)) return currentSlug;
      return null;
    });
    if (me.can_manage_billing) {
      try {
        const [payRes, propRes] = await Promise.all([
          hubSubscriptionApi.payments(),
          hubSubscriptionApi.proposals(),
        ]);
        setPayments(payRes.payments || []);
        setProposals(propRes.proposals || []);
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
        if (params.get('retorno') === '1') {
          await hubSubscriptionApi.sync();
          params.delete('retorno');
          setParams(params, { replace: true });
          if (!cancelled) showSuccess('Retorno do Mercado Pago sincronizado.');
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

  const openReview = () => {
    if (!selected || selected === 'enterprise') return;
    setPaymentAuth(false);
    setReview({
      planSlug: selected,
      soloModule: selected === 'vet_solo' ? soloModule : undefined,
      idempotencyKey: newIdempotencyKey(),
    });
    setActiveTab('planos');
  };

  const confirmCheckout = async () => {
    if (!review || !paymentAuth || checkoutLockRef.current) return;
    checkoutLockRef.current = true;
    setPaying(true);
    try {
      const onTrial = data?.subscription?.status === 'trialing';
      const res = await hubSubscriptionApi.checkout(review.planSlug, {
        idempotencyKey: review.idempotencyKey,
        primaryModule: review.planSlug === 'vet_solo' ? review.soloModule : undefined,
        financialAuthorization: onTrial || paymentAuth ? true : undefined,
      });
      window.location.assign(res.init_point);
    } catch (e: unknown) {
      const msg = (e as Error)?.message || 'Não foi possível abrir o Mercado Pago';
      const conflict =
        /já existe|em andamento|conflito|preapproval|recorrência|aguardando/i.test(msg);
      showError(
        conflict
          ? 'Já existe uma contratação em andamento para este estabelecimento. Aguarde a confirmação ou sincronize o retorno do Mercado Pago — não abriremos outra cobrança.'
          : msg,
      );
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

  const cancelSub = () => {
    showConfirm(
      'Cancelar a assinatura? O acesso operacional segue até o fim do período já pago.',
      () => {
        void (async () => {
          setBusy('cancel');
          try {
            await hubSubscriptionApi.cancel();
            await load();
            showSuccess('Assinatura cancelada.');
          } catch (e: unknown) {
            showError((e as Error)?.message || 'Não foi possível cancelar');
          } finally {
            setBusy(null);
          }
        })();
      },
      'Cancelar assinatura',
    );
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
    sub && (sub.access_grant_origin === 'founder_beta' || sub.is_beta || sub.status === 'beta'),
  );
  const onTrial = sub?.status === 'trialing';
  const checkoutEligible = Boolean(
    data?.can_checkout &&
      data?.mercado_pago_configured &&
      (data.billing_homolog || onTrial || sub?.status === 'active' || !isFounder),
  );
  const selectedPlan = paidPlans.find((plan) => plan.slug === selected) ?? null;
  const selectedIsCurrent = Boolean(
    selected && selected === sub?.base_plan_slug && sub?.status === 'active',
  );
  const notice = statusNotice(sub ?? null);
  const canStartTrial = Boolean(data?.can_manage_billing && data?.can_start_trial);
  const sentProposals = proposals.filter((p) => p.status === 'sent');
  const canCancel = Boolean(
    data?.can_manage_billing &&
      sub &&
      ['active', 'past_due', 'pending_payment', 'trialing'].includes(sub.status),
  );
  const reviewPlan = review ? paidPlans.find((p) => p.slug === review.planSlug) : null;
  const reviewPriceCents =
    reviewPlan &&
    sub?.negotiated_plan_slug === reviewPlan.slug &&
    sub?.chargeable_monthly_cents != null
      ? sub.chargeable_monthly_cents
      : reviewPlan?.monthly_price_cents ?? null;
  const reviewCatalogCents = reviewPlan?.monthly_price_cents ?? null;

  const tabItems = [
    { id: 'minha', label: 'Minha assinatura' },
    { id: 'planos', label: 'Planos e preços' },
    {
      id: 'propostas',
      label: 'Propostas',
      badge: sentProposals.length > 0 ? sentProposals.length : null,
    },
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
          {notice ? (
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
              isFounder={isFounder}
              onTrial={onTrial}
              paidPlans={paidPlans}
              canCancel={canCancel}
              cancelBusy={busy === 'cancel'}
              canStartTrial={canStartTrial}
              trialBusy={busy === 'trial'}
              pendingProposal={sentProposals[0] ?? null}
              canManage={Boolean(data.can_manage_billing)}
              checkoutEligible={checkoutEligible}
              onCancel={cancelSub}
              onStartTrial={() => {
                void startTrial();
              }}
              onGoProposals={() => setActiveTab('propostas')}
              onGoPlans={() => setActiveTab('planos')}
            />
          ) : null}

          {activeTab === 'planos' ? (
            <PlanosTab
              paidPlans={paidPlans}
              selected={selected}
              soloModule={soloModule}
              sub={sub ?? null}
              paying={paying}
              reviewOpen={Boolean(review)}
              checkoutEligible={checkoutEligible}
              canCheckout={Boolean(data.can_checkout)}
              mpConfigured={Boolean(data.mercado_pago_configured)}
              selectedIsCurrent={selectedIsCurrent}
              selectedPlan={selectedPlan}
              onSelect={setSelected}
              onSoloModule={setSoloModule}
              onOpenReview={openReview}
            />
          ) : null}

          {activeTab === 'planos' && review && reviewPlan ? (
            <CheckoutReviewPanel
              plan={reviewPlan}
              priceCents={reviewPriceCents}
              catalogCents={reviewCatalogCents}
              soloModule={review.soloModule}
              onTrial={onTrial}
              paymentAuth={paymentAuth}
              paying={paying}
              onPaymentAuthChange={setPaymentAuth}
              onBack={() => {
                setReview(null);
                setPaymentAuth(false);
                checkoutLockRef.current = false;
              }}
              onConfirm={() => {
                void confirmCheckout();
              }}
            />
          ) : null}

          {activeTab === 'propostas' ? (
            <PropostasTab
              proposals={proposals}
              paidPlans={paidPlans}
              canManage={Boolean(data.can_manage_billing)}
              hasMpLink={Boolean(sub?.has_mercadopago_link)}
              checkoutEligible={checkoutEligible}
              isFounder={isFounder}
              busy={busy}
              onAccept={openAcceptModal}
              onGoPlans={() => setActiveTab('planos')}
            />
          ) : null}

          {activeTab === 'pagamentos' ? (
            <PagamentosTab
              payments={payments}
              canManage={Boolean(data.can_manage_billing)}
              periodEnd={sub?.current_period_end ?? null}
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
    </div>
  );
};

/* ——— Abas ——— */

function MinhaAssinaturaTab({
  sub,
  isFounder,
  onTrial,
  paidPlans,
  canCancel,
  cancelBusy,
  canStartTrial,
  trialBusy,
  pendingProposal,
  canManage,
  checkoutEligible,
  onCancel,
  onStartTrial,
  onGoProposals,
  onGoPlans,
}: {
  sub: HubSubscriptionMe['subscription'];
  isFounder: boolean;
  onTrial: boolean;
  paidPlans: HubPaidPlan[];
  canCancel: boolean;
  cancelBusy: boolean;
  canStartTrial: boolean;
  trialBusy: boolean;
  pendingProposal: HubCommercialProposal | null;
  canManage: boolean;
  checkoutEligible: boolean;
  onCancel: () => void;
  onStartTrial: () => void;
  onGoProposals: () => void;
  onGoPlans: () => void;
}) {
  const caps = commercialCapabilitiesForPlan(
    onTrial ? 'solo' : sub?.negotiated_plan_slug || sub?.base_plan_slug,
    { enabledModules: sub?.enabled_modules },
  );
  const pendingView = pendingProposal ? buildProposalView(pendingProposal, paidPlans) : null;
  const priceCents =
    sub?.chargeable_monthly_cents ?? sub?.override_monthly_cents ?? sub?.monthly_price_cents ?? null;
  const showZeroPrice =
    Boolean(sub) &&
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
                  <h2 className="hub-assinatura__card-title">
                    {isFounder
                      ? 'Parceiro Fundador'
                      : onTrial
                        ? 'Trial ativo'
                        : commercialPlanDisplayName(sub.base_plan_slug, sub.plan_name)}
                  </h2>
                  <p className="hub-assinatura__card-sub">
                    {isFounder
                      ? 'Programa de acesso antecipado.'
                      : onTrial
                        ? 'Período de avaliação — experiência Essencial.'
                        : shortStatus(sub, isFounder, onTrial)}
                  </p>
                </div>
              </div>
              <span
                className={[
                  'hub-assinatura__pill',
                  onTrial || sub.status === 'active' || isFounder
                    ? 'hub-assinatura__pill--ok'
                    : 'hub-assinatura__pill--muted',
                ].join(' ')}
              >
                {isFounder && !onTrial ? 'Ativo' : shortStatus(sub, isFounder, onTrial)}
              </span>
            </header>

            <div className="hub-assinatura__price-block">
              <span className="hub-assinatura__micro-label">Mensalidade atual</span>
              <p className="hub-assinatura__price-hero">
                {showZeroPrice ? 'R$ 0,00' : formatPlanPrice(priceCents)}
              </p>
              <p className="hub-assinatura__price-caption">
                {showZeroPrice
                  ? 'Nenhuma cobrança recorrente ativa.'
                  : mensalidadeLabel(sub, paidPlans)}
              </p>
            </div>

            <ul className="hub-assinatura__usage-list">
              <li>
                <Users size={16} strokeWidth={1.75} aria-hidden />
                <span>
                  {sub.usage
                    ? `${sub.usage.users} ${sub.usage.users === 1 ? 'usuário' : 'usuários'} em uso`
                    : sub.max_users != null
                      ? `Até ${sub.max_users} usuários`
                      : 'Usuários sob consulta'}
                </span>
              </li>
              <li>
                <Building2 size={16} strokeWidth={1.75} aria-hidden />
                <span>
                  {sub.usage
                    ? `${sub.usage.units} ${sub.usage.units === 1 ? 'unidade' : 'unidades'} em uso`
                    : sub.max_units != null
                      ? `Até ${sub.max_units} unidades`
                      : 'Unidades sob consulta'}
                </span>
              </li>
            </ul>

            <div className="hub-assinatura__card-actions">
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
              {checkoutEligible ? (
                <button type="button" className="pet-wizard__btn pet-wizard__btn--primary" onClick={onGoPlans}>
                  Contratar plano
                </button>
              ) : (
                <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={onGoPlans}>
                  Explorar planos
                </button>
              )}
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

      {canManage && pendingProposal && pendingView ? (
        <aside className="hub-assinatura__offer">
          <div className="hub-assinatura__offer-main">
            <span className="hub-assinatura__icon-tile" aria-hidden>
              <Gift size={18} strokeWidth={1.75} />
            </span>
            <div>
              <strong>Uma condição especial para você</strong>
              <p>
                {isFounder
                  ? 'Sua proposta exclusiva de Parceiro Fundador já está disponível.'
                  : 'Há uma proposta comercial aguardando o seu aceite.'}
              </p>
            </div>
          </div>
          <div className="hub-assinatura__offer-cta">
            <span className="hub-assinatura__offer-price">
              {pendingView.planName} por {formatPlanPrice(pendingView.negotiatedCents)}
              <span>/mês</span>
            </span>
            <button type="button" className="pet-wizard__btn pet-wizard__btn--primary" onClick={onGoProposals}>
              Ver minha proposta
            </button>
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
  paying,
  reviewOpen,
  checkoutEligible,
  canCheckout,
  mpConfigured,
  selectedIsCurrent,
  selectedPlan,
  onSelect,
  onSoloModule,
  onOpenReview,
}: {
  paidPlans: HubPaidPlan[];
  selected: string | null;
  soloModule: SoloPrimaryModule;
  sub: HubSubscriptionMe['subscription'];
  paying: boolean;
  reviewOpen: boolean;
  checkoutEligible: boolean;
  canCheckout: boolean;
  mpConfigured: boolean;
  selectedIsCurrent: boolean;
  selectedPlan: HubPaidPlan | null;
  onSelect: (slug: string) => void;
  onSoloModule: (m: SoloPrimaryModule) => void;
  onOpenReview: () => void;
}) {
  return (
    <div className="hub-assinatura__tab-body">
      <section className="hub-assinatura__panel hub-assinatura__panel--plans">
        <div className="hub-assinatura__panel-head">
          <p className="hub-assinatura__eyebrow">Catálogo</p>
          <h2 className="hub-assinatura__panel-title">Planos e preços</h2>
          <p className="hub-assinatura__panel-lead">
            Explore e compare. Selecionar um plano não altera sua assinatura nem invalida propostas.
          </p>
        </div>

        <div className="hub-assinatura__choices hub-assinatura__choices--grid" role="radiogroup" aria-label="Planos">
          {paidPlans.map((plan) => (
            <PaidPlanCard
              key={plan.slug}
              plan={plan}
              selected={selected === plan.slug}
              current={plan.slug === sub?.base_plan_slug && sub?.status === 'active'}
              disabled={paying || reviewOpen}
              negotiatedCents={
                sub?.negotiated_plan_slug === plan.slug ? sub.chargeable_monthly_cents ?? null : null
              }
              onSelect={onSelect}
            />
          ))}
          <article className="hub-plan-offer hub-plan-offer--enterprise" aria-label="Enterprise">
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
          </article>
        </div>

        {selected === 'vet_solo' ? (
          <div className="hub-assinatura__solo" role="radiogroup" aria-label="Módulo incluso no Solo">
            <p className="hub-assinatura__solo-label">Escolha o módulo incluso no Solo</p>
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
                  disabled={paying || reviewOpen}
                  onClick={() => onSoloModule(m)}
                >
                  <span className="hub-assinatura__solo-card-icon">{SOLO_ICONS[m]}</span>
                  <span className="hub-assinatura__solo-card-name">{SOLO_PRIMARY_MODULE_LABELS[m]}</span>
                  <span className="hub-assinatura__solo-card-desc">{SOLO_PRIMARY_MODULE_DESCRIPTIONS[m]}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="hub-assinatura__actions hub-assinatura__actions--row">
          {checkoutEligible ? (
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--primary"
              disabled={!selectedPlan || selectedIsCurrent || paying || reviewOpen}
              onClick={onOpenReview}
            >
              {selectedIsCurrent
                ? 'Este já é o plano atual'
                : selectedPlan
                  ? `Revisar contratação · ${selectedPlan.name}`
                  : 'Selecione um plano'}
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

      <details
        className="hub-assinatura__compare-details"
        onToggle={(e) => {
          if (!(e.currentTarget as HTMLDetailsElement).open) return;
          // Ao expandir, o comparativo rola a coluna do plano selecionado para a vista.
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
      </details>
    </div>
  );
}

function PropostasTab({
  proposals,
  paidPlans,
  canManage,
  hasMpLink,
  checkoutEligible,
  isFounder,
  busy,
  onAccept,
  onGoPlans,
}: {
  proposals: HubCommercialProposal[];
  paidPlans: HubPaidPlan[];
  canManage: boolean;
  hasMpLink: boolean;
  checkoutEligible: boolean;
  isFounder: boolean;
  busy: string | null;
  onAccept: (p: HubCommercialProposal) => void;
  onGoPlans: () => void;
}) {
  if (!canManage) {
    return (
      <div className="hub-assinatura__tab-body">
        <p className="hub-clientes__empty-state">Somente o administrador vê propostas comerciais.</p>
      </div>
    );
  }

  const visible = proposals.filter((p) =>
    ['sent', 'accepted', 'expired', 'superseded'].includes(p.status),
  );

  return (
    <div className="hub-assinatura__tab-body">
      <section className="hub-assinatura__shell hub-assinatura__shell--proposals">
        <header className="hub-assinatura__shell-head">
          <h2 className="hub-assinatura__panel-title">Suas propostas</h2>
          <p className="hub-assinatura__panel-lead">
            Aceitar registra o acordo. Autorizar pagamento no Mercado Pago é um passo separado.
          </p>
        </header>

        {visible.length === 0 ? (
          <div className="hub-assinatura__empty-hero">
            <span className="hub-assinatura__empty-orb" aria-hidden>
              <Gift size={28} strokeWidth={1.5} />
            </span>
            <p className="hub-assinatura__empty-title">Nenhuma proposta no momento</p>
            <p className="hub-assinatura__empty-copy">
              Quando o time comercial enviar condições especiais, elas aparecem aqui.
            </p>
          </div>
        ) : (
          <div className="hub-assinatura__proposal-list">
            {visible.map((p) => (
              <ProposalCard
                key={p.id}
                proposal={p}
                paidPlans={paidPlans}
                hasMpLink={hasMpLink}
                checkoutEligible={checkoutEligible}
                isFounder={isFounder}
                busy={busy === `proposal:${p.id}`}
                onAccept={() => onAccept(p)}
                onGoPlans={onGoPlans}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function PagamentosTab({
  payments,
  canManage,
  periodEnd,
}: {
  payments: HubBillingPayment[];
  canManage: boolean;
  periodEnd: string | null;
}) {
  if (!canManage) {
    return (
      <div className="hub-assinatura__tab-body">
        <p className="hub-clientes__empty-state">Somente o administrador vê o histórico de pagamentos.</p>
      </div>
    );
  }

  return (
    <div className="hub-assinatura__tab-body">
      <section className="hub-assinatura__shell">
        <header className="hub-assinatura__shell-head">
          <h2 className="hub-assinatura__panel-title">Pagamentos</h2>
          <p className="hub-assinatura__panel-lead">
            Acompanhe suas mensalidades e o histórico da sua assinatura.
          </p>
        </header>

        <div className="hub-assinatura__pay-stats">
          <article className="hub-assinatura__card hub-assinatura__card--compact">
            <CreditCard className="hub-assinatura__pay-ico" size={18} strokeWidth={1.75} aria-hidden />
            <span className="hub-assinatura__micro-label">Forma de pagamento</span>
            <strong>Não cadastrada</strong>
          </article>
          <article className="hub-assinatura__card hub-assinatura__card--compact">
            <Calendar className="hub-assinatura__pay-ico" size={18} strokeWidth={1.75} aria-hidden />
            <span className="hub-assinatura__micro-label">Próxima cobrança</span>
            <strong>{periodEnd ? formatDate(periodEnd) : 'Não prevista'}</strong>
          </article>
        </div>

        <article className="hub-assinatura__card hub-assinatura__card--history">
          <h3 className="hub-assinatura__history-title">Histórico de pagamentos</h3>
          {payments.length === 0 ? (
            <div className="hub-assinatura__empty-hero hub-assinatura__empty-hero--inset">
              <span className="hub-assinatura__empty-orb" aria-hidden>
                <Receipt size={28} strokeWidth={1.5} />
              </span>
              <p className="hub-assinatura__empty-title">Tudo em dia por aqui!</p>
              <p className="hub-assinatura__empty-copy">
                Você ainda não possui cobranças. Quando contratar uma assinatura paga, poderá acompanhar
                seus pagamentos por aqui.
              </p>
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

function ProposalCard({
  proposal,
  paidPlans,
  hasMpLink,
  checkoutEligible,
  isFounder,
  busy,
  onAccept,
  onGoPlans,
}: {
  proposal: HubCommercialProposal;
  paidPlans: HubPaidPlan[];
  hasMpLink: boolean;
  checkoutEligible: boolean;
  isFounder: boolean;
  busy: boolean;
  onAccept: () => void;
  onGoPlans: () => void;
}) {
  const view = buildProposalView(proposal, paidPlans);
  const statusUi = proposalStatusLabel(proposal, hasMpLink);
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
          {proposal.expires_at
            ? `Disponível para aceite até ${formatDate(proposal.expires_at)}`
            : 'Sem prazo de aceite definido'}
        </p>
        {proposal.status === 'sent' ? (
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
        {proposal.status === 'accepted' && checkoutEligible && !hasMpLink ? (
          <button type="button" className="pet-wizard__btn pet-wizard__btn--primary" onClick={onGoPlans}>
            Continuar para autorização de pagamento
          </button>
        ) : null}
        {proposal.status === 'accepted' && hasMpLink ? (
          <p className="hub-assinatura__note">Aguardando ou acompanhando autorização no Mercado Pago.</p>
        ) : null}
      </div>
    </article>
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

function CheckoutReviewPanel({
  plan,
  priceCents,
  catalogCents,
  soloModule,
  onTrial,
  paymentAuth,
  paying,
  onPaymentAuthChange,
  onBack,
  onConfirm,
}: {
  plan: HubPaidPlan;
  priceCents: number | null;
  catalogCents: number | null;
  soloModule?: SoloPrimaryModule;
  onTrial: boolean;
  paymentAuth: boolean;
  paying: boolean;
  onPaymentAuthChange: (v: boolean) => void;
  onBack: () => void;
  onConfirm: () => void;
}) {
  const showStrike = catalogCents != null && priceCents != null && catalogCents !== priceCents;
  const caps = commercialCapabilitiesForPlan(plan.slug, { soloPrimary: soloModule });

  return (
    <section className="hub-assinatura__panel hub-assinatura__panel--review" aria-labelledby="hub-revisao">
      <div className="hub-assinatura__panel-head">
        <p className="hub-assinatura__eyebrow">Revisão</p>
        <h2 id="hub-revisao" className="hub-assinatura__panel-title">
          Revisar contratação
        </h2>
        <p className="hub-assinatura__panel-lead">
          Confira o resumo antes de ir ao Mercado Pago. Você ainda poderá cancelar lá.
        </p>
      </div>

      <dl className="hub-assinatura__review-dl">
        <div>
          <dt>Plano</dt>
          <dd>{plan.name}</dd>
        </div>
        <div>
          <dt>Mensalidade</dt>
          <dd>
            {showStrike ? (
              <>
                <span className="hub-assinatura__price-was">{formatPlanPrice(catalogCents)}</span>{' '}
                {formatPlanPrice(priceCents)}
              </>
            ) : (
              formatPlanPrice(priceCents)
            )}
            /mês
          </dd>
        </div>
        <div>
          <dt>Módulos</dt>
          <dd>{formatCapabilitiesLine(caps)}</dd>
        </div>
        <div>
          <dt>Porte</dt>
          <dd>
            {hubPlanUnitLine(plan)} · {hubPlanPeopleLine(plan)}
          </dd>
        </div>
        {onTrial ? (
          <div>
            <dt>Cobrança</dt>
            <dd>Somente após o fim do período de avaliação</dd>
          </div>
        ) : null}
      </dl>

      <label className="hub-assinatura__auth-check">
        <input
          type="checkbox"
          checked={paymentAuth}
          onChange={(e) => onPaymentAuthChange(e.target.checked)}
          disabled={paying}
        />
        <span>
          Autorizo o PetMi Hub a iniciar a cobrança mensal via Mercado Pago conforme as condições acima
          {onTrial ? ' (após o trial)' : ''}.
        </span>
      </label>

      <div className="hub-assinatura__actions hub-assinatura__actions--row">
        <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" disabled={paying} onClick={onBack}>
          Voltar
        </button>
        <button
          type="button"
          className="pet-wizard__btn pet-wizard__btn--primary"
          disabled={!paymentAuth || paying}
          onClick={onConfirm}
        >
          {paying ? 'Abrindo Mercado Pago…' : 'Ir para autorização de pagamento'}
        </button>
      </div>
    </section>
  );
}

function PaidPlanCard({
  plan,
  selected,
  current,
  disabled,
  negotiatedCents,
  onSelect,
}: {
  plan: HubPaidPlan;
  selected: boolean;
  current: boolean;
  disabled: boolean;
  negotiatedCents?: number | null;
  onSelect: (slug: string) => void;
}) {
  const highlight = HUB_PLAN_HIGHLIGHT[plan.slug];
  const showNegotiated =
    negotiatedCents != null &&
    plan.monthly_price_cents != null &&
    negotiatedCents !== plan.monthly_price_cents;
  const caps = commercialCapabilitiesForPlan(plan.slug);
  const className = [
    'hub-plan-offer',
    selected ? 'hub-plan-offer--selected' : '',
    current ? 'hub-plan-offer--current' : '',
    plan.slug === 'growth' ? 'hub-plan-offer--emphasis' : '',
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
        {!current ? <span className="hub-plan-offer__badge hub-plan-offer__badge--empty" /> : null}
        {highlight ? <span className="hub-plan-offer__kicker">{highlight}</span> : null}
      </div>
      <span className="hub-plan-offer__name">{plan.name}</span>
      {plan.description ? <span className="hub-plan-offer__desc">{plan.description}</span> : null}
      <span className="hub-plan-offer__price">
        {showNegotiated ? (
          <>
            <span className="hub-assinatura__price-was">{formatPlanPrice(plan.monthly_price_cents)}</span>
            {formatPlanPrice(negotiatedCents)}
          </>
        ) : (
          formatPlanPrice(plan.monthly_price_cents)
        )}
        <span className="hub-plan-offer__period">/mês</span>
      </span>
      <ul className="hub-plan-offer__limits">
        <li>{capabilityCountLabel(caps)}</li>
        <li>{hubPlanUnitLine(plan)}</li>
        <li>{hubPlanPeopleLine(plan)}</li>
      </ul>
    </button>
  );
}

/* ——— Helpers de apresentação ——— */

function buildProposalView(proposal: HubCommercialProposal, paidPlans: HubPaidPlan[]) {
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

  const extraUsers = items
    .filter((i) => i.item_kind === 'capacity_user' && i.is_gratuity)
    .reduce((s, i) => s + Math.max(0, Number(i.quantity) || 0), 0);
  const extraUnits = items
    .filter((i) => i.item_kind === 'capacity_unit' && i.is_gratuity)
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
      extraUsers > 0
        ? `${usersTotal} usuários no total (${baseUsers ?? 0} inclusos + ${extraUsers} em cortesia)`
        : baseUsers != null
          ? `Até ${baseUsers} usuários inclusos`
          : null;
  }
  if (unitLabel) {
    capacityLine = [capacityLine, unitLabel].filter(Boolean).join(' · ');
  }

  return {
    planName: commercialPlanDisplayName(planSlug, planItem?.display_name),
    originalCents,
    negotiatedCents,
    savings,
    included,
    gratuities,
    capacityLine,
    usersTotal,
    usersBase: baseUsers,
    usersExtra: extraUsers,
    unitLabel,
  };
}

function proposalStatusLabel(
  proposal: HubCommercialProposal,
  hasMpLink: boolean,
): { label: string; tone: 'pending' | 'ok' | 'muted' | 'wait' } {
  if (proposal.status === 'sent') return { label: 'Pendente de aceite', tone: 'pending' };
  if (proposal.status === 'expired') return { label: 'Expirada', tone: 'muted' };
  if (proposal.status === 'superseded') return { label: 'Substituída', tone: 'muted' };
  if (proposal.status === 'accepted') {
    if (!hasMpLink) return { label: 'Aceita · aguardando pagamento', tone: 'wait' };
    return { label: 'Aceita', tone: 'ok' };
  }
  return { label: proposal.status, tone: 'muted' };
}

function statusNotice(
  sub: HubSubscriptionMe['subscription'],
): { text: string; tone: 'info' | 'warn' | 'ok' } | null {
  if (!sub) return null;
  if (sub.notice_code === 'renewal_grace') {
    return {
      tone: 'warn',
      text: 'Renovação em atraso — tolerância com acesso completo. Regularize o pagamento quando puder.',
    };
  }
  if (sub.status === 'pending_payment') {
    return { tone: 'warn', text: 'Pagamento pendente no Mercado Pago.' };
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
    return { tone: 'info', text: 'Assinatura cancelada. Escolha um plano para voltar.' };
  }
  if (sub.status === 'trialing' && sub.access_grant_expires_at) {
    return {
      tone: 'ok',
      text: `Trial ativo até ${formatDate(sub.access_grant_expires_at)}. A cobrança só começa após o fim da avaliação.`,
    };
  }
  if (sub.status === 'active' && sub.current_period_end) {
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
      return 'Cancelada';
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
