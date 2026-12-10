import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAlert } from '@petimi/hub-ui';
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
  commercialPlanDisplayName,
  hubPlanPeopleLine,
  hubPlanUnitLine,
  mergeLaunchPaidPlans,
  SOLO_PRIMARY_MODULE_LABELS,
} from '../constants/hubLaunchPlans';
import HubPlanCompareTable from '../components/HubPlanCompareTable';

const SOLO_MODULES = Object.keys(SOLO_PRIMARY_MODULE_LABELS) as SoloPrimaryModule[];

type ReviewState = {
  planSlug: string;
  soloModule?: SoloPrimaryModule;
};

const HubAssinaturaPage: React.FC = () => {
  const { showError, showSuccess } = useAlert();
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
        /* histórico/propostas opcionais se migration ausente */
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
    // só na entrada e na volta do Mercado Pago
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openReview = () => {
    if (!selected) return;
    setPaymentAuth(false);
    setReview({
      planSlug: selected,
      soloModule: selected === 'vet_solo' ? soloModule : undefined,
    });
  };

  const confirmCheckout = async () => {
    if (!review || !paymentAuth) return;
    setPaying(true);
    try {
      const onTrial = data?.subscription?.status === 'trialing';
      const res = await hubSubscriptionApi.checkout(review.planSlug, {
        primaryModule: review.planSlug === 'vet_solo' ? review.soloModule : undefined,
        financialAuthorization: onTrial || paymentAuth ? true : undefined,
      });
      window.location.assign(res.init_point);
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível abrir o Mercado Pago');
      setPaying(false);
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

  const cancelSub = async () => {
    if (
      !window.confirm(
        'Cancelar a assinatura paga? O acesso operacional segue até o fim do período já pago.',
      )
    ) {
      return;
    }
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
  };

  const acceptProposal = async (id: string) => {
    if (
      !window.confirm(
        'Aceitar as condições comerciais desta proposta?\n\nIsso registra o acordo (plano, valor e benefícios). A cobrança mensal só começa depois, quando você autorizar o pagamento no Mercado Pago.',
      )
    ) {
      return;
    }
    setBusy(`proposal:${id}`);
    try {
      await hubSubscriptionApi.acceptProposal(id);
      await load();
      showSuccess('Condições comerciais aceitas. A cobrança só ocorre no checkout.');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível aceitar a proposta');
    } finally {
      setBusy(null);
    }
  };

  const sub = data?.subscription;
  const isFounder = Boolean(
    sub && (sub.access_grant_origin === 'founder_beta' || sub.is_beta || sub.status === 'beta'),
  );
  const onTrial = sub?.status === 'trialing';
  const onPaidActive = sub?.status === 'active';
  const checkoutOpen = Boolean(data?.mercado_pago_configured);
  const homologUnlock = Boolean(data?.billing_homolog);
  const catalogInteractive = Boolean(
    data && data.can_checkout && checkoutOpen && (!isFounder || homologUnlock || onTrial || onPaidActive),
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

  return (
    <div className="hub-clientes hub-assinatura">
      <header className="hub-assinatura__head">
        <h1 className="hub-clientes__title">Assinatura</h1>
        <p className="hub-clientes__subtitle">
          Gerencie o acesso do estabelecimento, propostas comerciais e contratação dos planos do PetMi
          Hub.
        </p>
      </header>

      {loading ? (
        <div className="hub-assinatura__state" role="status" aria-live="polite">
          <div className="hub-assinatura__skeleton" />
          <p>Carregando informações da assinatura…</p>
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

          <CurrentAccessSection
            sub={sub ?? null}
            isFounder={isFounder}
            onTrial={onTrial}
            paidPlans={paidPlans}
            canCancel={canCancel}
            cancelBusy={busy === 'cancel'}
            onCancel={() => {
              void cancelSub();
            }}
          />

          {canStartTrial ? (
            <section className="hub-assinatura__panel" aria-labelledby="hub-assinatura-trial">
              <div className="hub-assinatura__panel-head">
                <p className="hub-assinatura__eyebrow">Avaliação</p>
                <h2 id="hub-assinatura-trial" className="hub-assinatura__panel-title">
                  Trial de 30 dias
                </h2>
                <p className="hub-assinatura__panel-lead">
                  Experimente a experiência Essencial sem cartão. Um trial por estabelecimento — distinto
                  do Programa Fundador e dos planos pagos.
                </p>
              </div>
              <button
                type="button"
                className="pet-wizard__btn pet-wizard__btn--primary"
                disabled={busy === 'trial'}
                onClick={() => {
                  void startTrial();
                }}
              >
                {busy === 'trial' ? 'Iniciando…' : 'Começar trial (Essencial)'}
              </button>
            </section>
          ) : null}

          {data.can_manage_billing ? (
            <ProposalsSection
              proposals={sentProposals}
              paidPlans={paidPlans}
              busy={busy}
              onAccept={(id) => {
                void acceptProposal(id);
              }}
            />
          ) : null}

          <section className="hub-assinatura__panel" aria-labelledby="hub-assinatura-catalog">
            <div className="hub-assinatura__panel-head">
              <p className="hub-assinatura__eyebrow">Planos</p>
              <h2 id="hub-assinatura-catalog" className="hub-assinatura__panel-title">
                Catálogo comercial
              </h2>
              <p className="hub-assinatura__panel-lead">
                {catalogInteractive
                  ? 'Escolha um plano para revisar a contratação. Solo inclui um módulo à escolha; os demais cobrem a operação completa.'
                  : isFounder
                    ? 'Valores públicos de referência. Sua condição de Parceiro Fundador é tratada na seção acima e nas propostas comerciais.'
                    : !data.can_checkout
                      ? 'Somente o administrador da clínica pode contratar planos.'
                      : 'Catálogo de referência. A contratação fica disponível quando o pagamento estiver configurado.'}
              </p>
            </div>

            <div
              className="hub-assinatura__choices hub-assinatura__choices--grid"
              role={catalogInteractive ? 'radiogroup' : undefined}
              aria-label="Planos pagos"
            >
              {paidPlans.map((plan) => (
                <PaidPlanCard
                  key={plan.slug}
                  plan={plan}
                  selected={catalogInteractive && selected === plan.slug}
                  current={plan.slug === sub?.base_plan_slug && sub?.status === 'active'}
                  locked={!catalogInteractive}
                  disabled={!catalogInteractive || paying || Boolean(review)}
                  negotiatedCents={
                    sub?.negotiated_plan_slug === plan.slug ? sub.chargeable_monthly_cents ?? null : null
                  }
                  onSelect={setSelected}
                />
              ))}
            </div>

            {catalogInteractive && selected === 'vet_solo' ? (
              <div className="hub-assinatura__solo" role="radiogroup" aria-label="Módulo incluso no Solo">
                <p className="hub-assinatura__solo-label">Módulo incluso no Solo</p>
                <p className="hub-assinatura__note">
                  O Solo inclui o Core e um módulo operacional. Os demais módulos podem ser contratados
                  depois, quando disponíveis.
                </p>
                <div className="hub-assinatura__solo-grid">
                  {SOLO_MODULES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={soloModule === m}
                      className={[
                        'hub-assinatura__solo-chip',
                        soloModule === m ? 'hub-assinatura__solo-chip--on' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      disabled={paying || Boolean(review)}
                      onClick={() => setSoloModule(m)}
                    >
                      {SOLO_PRIMARY_MODULE_LABELS[m]}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {catalogInteractive ? (
              <div className="hub-assinatura__actions hub-assinatura__actions--row">
                <button
                  type="button"
                  className="pet-wizard__btn pet-wizard__btn--primary"
                  disabled={!selectedPlan || selectedIsCurrent || paying}
                  onClick={openReview}
                >
                  {selectedIsCurrent
                    ? 'Este já é o plano atual'
                    : selectedPlan
                      ? `Revisar contratação · ${selectedPlan.name}`
                      : 'Selecione um plano'}
                </button>
                {selectedPlan && sub?.status === 'active' && !selectedIsCurrent ? (
                  <p className="hub-assinatura__note">
                    O plano atual continua válido até o Mercado Pago confirmar a troca.
                  </p>
                ) : null}
              </div>
            ) : null}
          </section>

          {review && reviewPlan ? (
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
              }}
              onConfirm={() => {
                void confirmCheckout();
              }}
            />
          ) : null}

          {data.can_manage_billing ? (
            <PaymentsSection payments={payments} />
          ) : null}

          <HubPlanCompareTable
            className="hub-assinatura__compare"
            title="Comparativo de funcionalidades"
          />
        </>
      ) : null}
    </div>
  );
};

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
    return { tone: 'warn', text: 'Pagamento pendente no Mercado Pago. Conclua a autorização para ativar.' };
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
    return { tone: 'info', text: 'Assinatura cancelada. Escolha um plano para voltar a operar com cobrança.' };
  }
  if (sub.status === 'trialing' && sub.access_grant_expires_at) {
    return {
      tone: 'ok',
      text: `Trial ativo até ${formatDate(sub.access_grant_expires_at)}. Você pode contratar agora — a cobrança só começa após o fim da avaliação.`,
    };
  }
  if (sub.status === 'active' && sub.current_period_end) {
    return {
      tone: 'ok',
      text: `Próxima cobrança prevista em ${formatDate(sub.current_period_end)}.`,
    };
  }
  return null;
}

function CurrentAccessSection({
  sub,
  isFounder,
  onTrial,
  paidPlans,
  canCancel,
  cancelBusy,
  onCancel,
}: {
  sub: HubSubscriptionMe['subscription'];
  isFounder: boolean;
  onTrial: boolean;
  paidPlans: HubPaidPlan[];
  canCancel: boolean;
  cancelBusy: boolean;
  onCancel: () => void;
}) {
  if (!sub) {
    return (
      <section className="hub-assinatura__panel">
        <div className="hub-assinatura__panel-head">
          <p className="hub-assinatura__eyebrow">Situação atual</p>
          <h2 className="hub-assinatura__panel-title">Sem assinatura registrada</h2>
          <p className="hub-assinatura__panel-lead">
            Inicie um trial ou escolha um plano no catálogo para começar.
          </p>
        </div>
      </section>
    );
  }

  if (isFounder && !onTrial) {
    const negotiated =
      sub.override_monthly_cents != null &&
      sub.negotiated_plan_slug &&
      sub.negotiated_plan_slug !== 'beta';
    const planName = commercialPlanDisplayName(sub.negotiated_plan_slug || sub.base_plan_slug, sub.plan_name);
    const catalog = paidPlans.find((p) => p.slug === (sub.negotiated_plan_slug || sub.base_plan_slug));
    const catalogCents = catalog?.monthly_price_cents ?? sub.monthly_price_cents ?? null;
    const negotiatedCents = sub.chargeable_monthly_cents ?? sub.override_monthly_cents ?? null;
    const savings =
      catalogCents != null && negotiatedCents != null && catalogCents > negotiatedCents
        ? catalogCents - negotiatedCents
        : null;

    return (
      <section className="hub-assinatura__panel hub-assinatura__panel--founder" aria-labelledby="hub-acesso-atual">
        <div className="hub-assinatura__panel-head">
          <p className="hub-assinatura__eyebrow">Programa Fundador</p>
          <h2 id="hub-acesso-atual" className="hub-assinatura__panel-title">
            Parceria ativa — acesso antecipado
          </h2>
          <p className="hub-assinatura__panel-lead">
            Isso não é um plano comercial da vitrine. É o benefício de quem entrou antes do lançamento:
            acesso completo enquanto a cobrança pública ainda não começou.
          </p>
        </div>

        <div className="hub-assinatura__founder-grid">
          <article className="hub-assinatura__stat">
            <span className="hub-assinatura__stat-label">Participação</span>
            <strong className="hub-assinatura__stat-value">Parceiro Fundador</strong>
            <span className="hub-assinatura__stat-meta">Acesso gratuito até o início das cobranças</span>
          </article>
          <article className="hub-assinatura__stat">
            <span className="hub-assinatura__stat-label">Operação liberada</span>
            <strong className="hub-assinatura__stat-value">
              {(sub.enabled_modules || []).filter((m) => m !== 'hub_core').length || '—'} módulos
            </strong>
            <span className="hub-assinatura__stat-meta">
              {(sub.enabled_modules || [])
                .filter((m) => m !== 'hub_core')
                .map(moduleLabel)
                .join(' · ') || 'Conforme acordo'}
            </span>
          </article>
          {negotiated ? (
            <article className="hub-assinatura__stat hub-assinatura__stat--accent">
              <span className="hub-assinatura__stat-label">Condição negociada</span>
              <strong className="hub-assinatura__stat-value">
                {formatPlanPrice(negotiatedCents)}
                <span className="hub-assinatura__stat-period">/mês</span>
              </strong>
              <span className="hub-assinatura__stat-meta">
                Plano {planName}
                {catalogCents != null ? ` · tabela ${formatPlanPrice(catalogCents)}` : ''}
                {savings != null ? ` · economia ${formatPlanPrice(savings)}` : ''}
              </span>
            </article>
          ) : (
            <article className="hub-assinatura__stat">
              <span className="hub-assinatura__stat-label">Próximo passo comercial</span>
              <strong className="hub-assinatura__stat-value">Proposta personalizada</strong>
              <span className="hub-assinatura__stat-meta">
                Antes de qualquer cobrança, você recebe (ou já verá abaixo) sua condição exclusiva.
              </span>
            </article>
          )}
        </div>
      </section>
    );
  }

  if (onTrial) {
    return (
      <section className="hub-assinatura__panel hub-assinatura__panel--trial" aria-labelledby="hub-acesso-atual">
        <div className="hub-assinatura__panel-head">
          <p className="hub-assinatura__eyebrow">Período de avaliação</p>
          <h2 id="hub-acesso-atual" className="hub-assinatura__panel-title">
            Trial ativo — experiência Essencial
          </h2>
          <p className="hub-assinatura__panel-lead">
            Sem cartão nesta fase. Contratar um plano agora só agenda a cobrança para depois do trial.
          </p>
        </div>
        <div className="hub-assinatura__founder-grid">
          <article className="hub-assinatura__stat">
            <span className="hub-assinatura__stat-label">Vigência</span>
            <strong className="hub-assinatura__stat-value">
              {sub.access_grant_expires_at ? `Até ${formatDate(sub.access_grant_expires_at)}` : '30 dias'}
            </strong>
          </article>
          <article className="hub-assinatura__stat">
            <span className="hub-assinatura__stat-label">Equivalente a</span>
            <strong className="hub-assinatura__stat-value">Essencial</strong>
            <span className="hub-assinatura__stat-meta">Operação completa em uma unidade</span>
          </article>
          {canCancel ? (
            <div className="hub-assinatura__stat hub-assinatura__stat--action">
              <button
                type="button"
                className="pet-wizard__btn pet-wizard__btn--outline"
                disabled={cancelBusy}
                onClick={onCancel}
              >
                {cancelBusy ? 'Cancelando…' : 'Encerrar trial'}
              </button>
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  const planName = commercialPlanDisplayName(sub.base_plan_slug, sub.plan_name);
  const price =
    sub.chargeable_monthly_cents ?? sub.override_monthly_cents ?? sub.monthly_price_cents ?? null;
  const catalogCents = sub.monthly_price_cents;
  const showStrike =
    catalogCents != null && price != null && catalogCents !== price && sub.override_monthly_cents != null;

  return (
    <section className="hub-assinatura__panel" aria-labelledby="hub-acesso-atual">
      <div className="hub-assinatura__panel-head">
        <p className="hub-assinatura__eyebrow">Assinatura atual</p>
        <h2 id="hub-acesso-atual" className="hub-assinatura__panel-title">
          {planName}
        </h2>
        <p className="hub-assinatura__panel-lead">{statusLabel(sub.status)}</p>
      </div>
      <div className="hub-assinatura__founder-grid">
        <article className="hub-assinatura__stat">
          <span className="hub-assinatura__stat-label">Mensalidade</span>
          <strong className="hub-assinatura__stat-value">
            {showStrike ? (
              <>
                <span className="hub-assinatura__price-was">{formatPlanPrice(catalogCents)}</span>{' '}
                {formatPlanPrice(price)}
              </>
            ) : (
              formatPlanPrice(price)
            )}
            <span className="hub-assinatura__stat-period">/mês</span>
          </strong>
          {showStrike ? (
            <span className="hub-assinatura__stat-meta">Condição negociada em vigor</span>
          ) : null}
        </article>
        <article className="hub-assinatura__stat">
          <span className="hub-assinatura__stat-label">Capacidade</span>
          <strong className="hub-assinatura__stat-value">
            {sub.max_units != null ? `${sub.max_units} un.` : '—'} ·{' '}
            {sub.max_users != null ? `${sub.max_users} pessoas` : '—'}
          </strong>
          {sub.usage ? (
            <span className="hub-assinatura__stat-meta">
              Em uso: {sub.usage.units} un. · {sub.usage.users} pessoas
            </span>
          ) : null}
        </article>
        {canCancel ? (
          <div className="hub-assinatura__stat hub-assinatura__stat--action">
            <button
              type="button"
              className="pet-wizard__btn pet-wizard__btn--outline"
              disabled={cancelBusy}
              onClick={onCancel}
            >
              {cancelBusy ? 'Cancelando…' : 'Cancelar assinatura'}
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function ProposalsSection({
  proposals,
  paidPlans,
  busy,
  onAccept,
}: {
  proposals: HubCommercialProposal[];
  paidPlans: HubPaidPlan[];
  busy: string | null;
  onAccept: (id: string) => void;
}) {
  return (
    <section className="hub-assinatura__panel" aria-labelledby="hub-propostas">
      <div className="hub-assinatura__panel-head">
        <p className="hub-assinatura__eyebrow">Condições especiais</p>
        <h2 id="hub-propostas" className="hub-assinatura__panel-title">
          Propostas comerciais
        </h2>
        <p className="hub-assinatura__panel-lead">
          Aceitar uma proposta registra o acordo comercial. Isso é diferente de autorizar pagamento —
          a cobrança só acontece no checkout do Mercado Pago.
        </p>
      </div>

      {proposals.length === 0 ? (
        <p className="hub-assinatura__empty">Nenhuma proposta aguardando aceite no momento.</p>
      ) : (
        <div className="hub-assinatura__proposal-list">
          {proposals.map((p) => (
            <ProposalCard
              key={p.id}
              proposal={p}
              paidPlans={paidPlans}
              busy={busy === `proposal:${p.id}`}
              onAccept={() => onAccept(p.id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ProposalCard({
  proposal,
  paidPlans,
  busy,
  onAccept,
}: {
  proposal: HubCommercialProposal;
  paidPlans: HubPaidPlan[];
  busy: boolean;
  onAccept: () => void;
}) {
  // Extensões ainda não contratáveis ficam fora da UI comercial.
  const items = (proposal.items || []).filter((i) => i.included && i.item_kind !== 'extension');
  const planItem = items.find((i) => i.item_kind === 'plan_base');
  const modules = items.filter((i) => i.item_kind === 'module');
  const capacities = items.filter(
    (i) => i.item_kind === 'capacity_user' || i.item_kind === 'capacity_unit',
  );
  const others = items.filter(
    (i) => !['plan_base', 'module', 'capacity_user', 'capacity_unit'].includes(i.item_kind),
  );
  // Composição do plano (módulos) ≠ cortesias extras (capacidade/outros com is_gratuity).
  const includedBenefits = [
    ...modules.map((m) => ({
      key: `m-${m.item_key}`,
      label: m.display_name,
      qty: m.quantity,
    })),
    ...capacities
      .filter((c) => !c.is_gratuity)
      .map((c) => ({
        key: `c-${c.item_key}`,
        label: c.display_name,
        qty: c.quantity,
      })),
    ...others
      .filter((o) => !o.is_gratuity)
      .map((o) => ({
        key: `o-${o.item_kind}-${o.item_key}`,
        label: o.display_name,
        qty: o.quantity,
      })),
  ];
  const gratuities = [
    ...capacities
      .filter((c) => c.is_gratuity)
      .map((c) => ({
        key: `g-c-${c.item_key}`,
        label: c.display_name,
        qty: c.quantity,
      })),
    ...others
      .filter((o) => o.is_gratuity)
      .map((o) => ({
        key: `g-o-${o.item_kind}-${o.item_key}`,
        label: o.display_name,
        qty: o.quantity,
      })),
  ];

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

  return (
    <article className="hub-assinatura__proposal">
      <header className="hub-assinatura__proposal-head">
        <div>
          <h3 className="hub-assinatura__proposal-title">{proposal.title}</h3>
          {proposal.notes ? <p className="hub-assinatura__proposal-notes">{proposal.notes}</p> : null}
        </div>
        {proposal.expires_at ? (
          <span className="hub-assinatura__proposal-expiry">
            Válida até {formatDate(proposal.expires_at)}
          </span>
        ) : (
          <span className="hub-assinatura__proposal-expiry">Sem data de expiração</span>
        )}
      </header>

      <div className="hub-assinatura__proposal-pricing">
        <div>
          <span className="hub-assinatura__stat-label">Preço de tabela</span>
          <p className="hub-assinatura__price-was">{formatPlanPrice(originalCents)}</p>
        </div>
        <div>
          <span className="hub-assinatura__stat-label">Valor negociado</span>
          <p className="hub-assinatura__price-now">
            {formatPlanPrice(negotiatedCents)}
            <span className="hub-assinatura__stat-period">/mês</span>
          </p>
        </div>
        {savings != null ? (
          <div>
            <span className="hub-assinatura__stat-label">Economia</span>
            <p className="hub-assinatura__price-save">{formatPlanPrice(savings)}/mês</p>
          </div>
        ) : null}
        <div>
          <span className="hub-assinatura__stat-label">Plano base</span>
          <p className="hub-assinatura__price-now">
            {commercialPlanDisplayName(planSlug, planItem?.display_name)}
          </p>
        </div>
      </div>

      <div className="hub-assinatura__proposal-cols">
        <div>
          <h4 className="hub-assinatura__subhead">Incluso no plano</h4>
          <ul className="hub-assinatura__checklist">
            {includedBenefits.length === 0 ? (
              <li>Composição padrão do plano {commercialPlanDisplayName(planSlug)}</li>
            ) : (
              includedBenefits.map((b) => (
                <li key={b.key}>
                  {b.label}
                  {b.qty && b.qty > 1 ? ` · qtd. ${b.qty}` : ''}
                </li>
              ))
            )}
          </ul>
        </div>
        <div>
          <h4 className="hub-assinatura__subhead">Cortesias negociadas</h4>
          {gratuities.length === 0 ? (
            <p className="hub-assinatura__empty">Nenhuma cortesia além do preço do plano.</p>
          ) : (
            <ul className="hub-assinatura__checklist hub-assinatura__checklist--gift">
              {gratuities.map((g) => (
                <li key={g.key}>
                  {g.label}
                  {g.qty && g.qty > 1 ? ` · qtd. ${g.qty}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="hub-assinatura__proposal-actions">
        <button
          type="button"
          className="pet-wizard__btn pet-wizard__btn--primary"
          disabled={busy}
          onClick={onAccept}
        >
          {busy ? 'Registrando aceite…' : 'Aceitar condições comerciais'}
        </button>
        <p className="hub-assinatura__note">
          Não autoriza cobrança. O pagamento é um passo separado, no Mercado Pago.
        </p>
      </div>
    </article>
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
  const showStrike =
    catalogCents != null && priceCents != null && catalogCents !== priceCents;

  return (
    <section className="hub-assinatura__panel hub-assinatura__panel--review" aria-labelledby="hub-revisao">
      <div className="hub-assinatura__panel-head">
        <p className="hub-assinatura__eyebrow">Etapa final</p>
        <h2 id="hub-revisao" className="hub-assinatura__panel-title">
          Revisar contratação
        </h2>
        <p className="hub-assinatura__panel-lead">
          Confira o resumo antes de ir ao Mercado Pago. Você ainda poderá cancelar lá, se preferir.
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
        {plan.slug === 'vet_solo' && soloModule ? (
          <div>
            <dt>Módulo incluso</dt>
            <dd>{SOLO_PRIMARY_MODULE_LABELS[soloModule]}</dd>
          </div>
        ) : null}
        <div>
          <dt>Capacidade</dt>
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
          Autorizo o PetMi Hub a iniciar a cobrança mensal via Mercado Pago conforme as condições
          acima
          {onTrial ? ' (após o trial)' : ''}.
        </span>
      </label>

      <div className="hub-assinatura__actions hub-assinatura__actions--row">
        <button
          type="button"
          className="pet-wizard__btn pet-wizard__btn--outline"
          disabled={paying}
          onClick={onBack}
        >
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

function PaymentsSection({ payments }: { payments: HubBillingPayment[] }) {
  return (
    <section className="hub-assinatura__panel" aria-labelledby="hub-pagamentos">
      <div className="hub-assinatura__panel-head">
        <p className="hub-assinatura__eyebrow">Financeiro</p>
        <h2 id="hub-pagamentos" className="hub-assinatura__panel-title">
          Histórico de pagamentos
        </h2>
      </div>
      {payments.length === 0 ? (
        <p className="hub-assinatura__empty">Nenhuma cobrança registrada ainda.</p>
      ) : (
        <div className="hub-assinatura__payments">
          <table>
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Valor</th>
                <th scope="col">Situação</th>
              </tr>
            </thead>
            <tbody>
              {payments.slice(0, 12).map((p) => (
                <tr key={p.id}>
                  <td>{formatDate(p.created_at)}</td>
                  <td>{formatPlanPrice(p.amount_cents)}</td>
                  <td>{paymentLabel(p)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function PaidPlanCard({
  plan,
  selected,
  current,
  locked,
  disabled,
  negotiatedCents,
  onSelect,
}: {
  plan: HubPaidPlan;
  selected: boolean;
  current: boolean;
  locked?: boolean;
  disabled: boolean;
  negotiatedCents?: number | null;
  onSelect: (slug: string) => void;
}) {
  const highlight = HUB_PLAN_HIGHLIGHT[plan.slug];
  const showNegotiated =
    negotiatedCents != null &&
    plan.monthly_price_cents != null &&
    negotiatedCents !== plan.monthly_price_cents;
  const className = [
    'hub-plan-offer',
    locked ? 'hub-plan-offer--quiet' : '',
    selected ? 'hub-plan-offer--selected' : '',
    current ? 'hub-plan-offer--current' : '',
    plan.slug === 'growth' ? 'hub-plan-offer--emphasis' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const content = (
    <>
      <div className="hub-plan-offer__top">
        {current ? <span className="hub-plan-offer__badge">Plano atual</span> : null}
        {selected && !current ? <span className="hub-plan-offer__badge">Selecionado</span> : null}
        {!current && !selected ? <span className="hub-plan-offer__badge hub-plan-offer__badge--empty" /> : null}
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
        <li>{hubPlanUnitLine(plan)}</li>
        <li>{hubPlanPeopleLine(plan)}</li>
      </ul>
      {locked ? <span className="hub-plan-offer__public">Valor público de referência</span> : null}
    </>
  );

  if (locked) {
    return (
      <article className={className} aria-disabled="true">
        {content}
      </article>
    );
  }

  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      className={className}
      onClick={() => onSelect(plan.slug)}
    >
      {content}
    </button>
  );
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString('pt-BR');
  } catch {
    return iso;
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'active':
      return 'Assinatura paga ativa';
    case 'past_due':
      return 'Pagamento em atraso';
    case 'pending_payment':
      return 'Aguardando confirmação de pagamento';
    case 'canceled':
      return 'Cancelada';
    case 'trialing':
      return 'Em período de avaliação';
    default:
      return 'Situação comercial atual';
  }
}

function paymentLabel(p: HubBillingPayment): string {
  const raw = (p.payment_outcome || p.status || '').toLowerCase();
  if (raw.includes('approved') || raw === 'paid') return 'Pago';
  if (raw.includes('pending')) return 'Pendente';
  if (raw.includes('rejected') || raw.includes('cancelled') || raw.includes('canceled')) {
    return 'Não concluído';
  }
  if (p.period_applied) return 'Pago · período aplicado';
  return 'Registrado';
}

function moduleLabel(slug: string): string {
  return SOLO_PRIMARY_MODULE_LABELS[slug] || slug.replace(/_/g, ' ');
}

export default HubAssinaturaPage;
