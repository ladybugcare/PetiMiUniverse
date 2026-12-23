import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { HubComandaItem, HubPublicComandaPet } from '../../api/hubComandaApi';
import { clientNotesSectionTitle } from '../orcamentos/hubQuoteViewUtils';
import { PublicDocHeaderLogo } from '../orcamentos/hubPublicDocumentUi';
import { shouldShowPublicPayCta } from './publicPayCta';
import { derivePublicPayUiState } from './publicPayUiState';
import { HubPublicPayCta } from './HubPublicPayCta';
import { PublicPayStatusCard } from './public/PublicPayStatusCard';
import { PublicAttendanceGroups } from './public/PublicAttendanceGroups';
import { PublicFinancialSummary } from './public/PublicFinancialSummary';
import { PublicClinicHelp } from './public/PublicClinicHelp';
import { PublicPetMiFooter } from './public/PublicPetMiFooter';

export type HubComandaPublicPayload = {
  comanda: Record<string, unknown> & {
    client_notes?: string | null;
    clinic?: {
      name: string | null;
      photo_url?: string | null;
      phone?: string | null;
      address?: string | null;
      city?: string | null;
      state?: string | null;
    } | null;
    guardian?: {
      full_name?: string;
    } | null;
  };
  items: HubComandaItem[];
  pets?: HubPublicComandaPet[];
  paid_total?: number;
  balance_due?: number;
  /** Checkout Petmi Recebe — complementar ao resumo; não substitui a página. */
  payment_checkout_url?: string | null;
  payment_provider?: 'infinitepay' | 'mercadopago' | null;
};

function formatOpenedAtPt(iso: unknown): string {
  if (!iso) return '—';
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function derivePetsFromItems(items: HubComandaItem[]): HubPublicComandaPet[] {
  const byId = new Map<string, HubPublicComandaPet>();
  for (const it of items) {
    if (!it.pet_id || !it.pet_name) continue;
    if (!byId.has(it.pet_id)) {
      byId.set(it.pet_id, {
        id: it.pet_id,
        name: it.pet_name,
        species: '—',
        breed: null,
        size_tier: '',
        avatar_url: null,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

export interface HubComandaPublicViewProps {
  payload: HubComandaPublicPayload;
}

export const HubComandaPublicView: React.FC<HubComandaPublicViewProps> = ({ payload }) => {
  const comanda = payload.comanda;
  const guardianName = comanda.guardian?.full_name?.trim() || null;
  const clinicName = comanda.clinic?.name?.trim() || 'Clínica';
  const clinicLogoUrl = comanda.clinic?.photo_url?.trim() || null;
  const clinicPhone = comanda.clinic?.phone?.trim() || null;
  const items = useMemo(
    () => [...(payload.items ?? [])].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
    [payload.items],
  );
  const pets = useMemo(() => {
    const fromApi = payload.pets ?? [];
    if (fromApi.length > 0) return fromApi;
    return derivePetsFromItems(items);
  }, [payload.pets, items]);

  const brl = (n: number) => Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const refShort = String(comanda.id ?? '').slice(0, 8).toUpperCase();
  const balanceDue = Number(payload.balance_due ?? 0);
  const paidTotal = Number(payload.paid_total ?? 0);
  const status = String(comanda.status ?? '');
  const checkoutUrl = payload.payment_checkout_url ?? '';
  const providerLabel = payload.payment_provider === 'mercadopago' ? 'Mercado Pago' : 'InfinitePay';
  const payUi = derivePublicPayUiState({
    status,
    balanceDue,
    paidTotal,
    paymentCheckoutUrl: payload.payment_checkout_url,
  });
  /** Dupla guarda: regra Recebe + estado financeiro (ex.: cancelada nunca paga). */
  const showPayCta =
    shouldShowPublicPayCta(balanceDue, payload.payment_checkout_url) && payUi.showPayCta;
  const amountLabel = brl(
    payUi.kind === 'paid' ? paidTotal : payUi.kind === 'cancelled' ? Number(comanda.total_amount ?? 0) : balanceDue,
  );
  const amountCaption =
    payUi.kind === 'paid'
      ? 'Total pago'
      : payUi.kind === 'partial_payment'
        ? 'Saldo a pagar'
        : payUi.kind === 'cancelled'
          ? 'Total da comanda'
          : 'Valor a pagar';

  const payMessage =
    payUi.kind === 'online_unavailable'
      ? 'O pagamento online não está disponível no momento. Entre em contato com o estabelecimento.'
      : payUi.kind === 'cancelled'
        ? 'Esta comanda foi cancelada e não aceita pagamento.'
        : payUi.kind === 'paid'
          ? 'Obrigado. O pagamento desta comanda foi confirmado.'
          : null;

  const payCardRef = useRef<HTMLDivElement | null>(null);
  const [stickyVisible, setStickyVisible] = useState(false);

  useEffect(() => {
    if (!showPayCta) {
      setStickyVisible(false);
      return;
    }

    const updateSticky = () => {
      if (window.innerWidth > 720) {
        setStickyVisible(false);
        return;
      }
      // Mede o botão «Pagar agora» do card (não o card inteiro).
      const node =
        payCardRef.current?.querySelector<HTMLElement>('.hub-public-quote__pay-status-cta') ??
        payCardRef.current;
      if (!node) {
        setStickyVisible(false);
        return;
      }
      const rect = node.getBoundingClientRect();
      const vh = window.innerHeight || 0;
      const visiblePx = Math.max(0, Math.min(rect.bottom, vh) - Math.max(rect.top, 0));
      const ratio = visiblePx / Math.max(rect.height, 1);
      setStickyVisible(ratio < 0.45);
    };

    updateSticky();
    window.addEventListener('scroll', updateSticky, { passive: true });
    window.addEventListener('resize', updateSticky);
    return () => {
      window.removeEventListener('scroll', updateSticky);
      window.removeEventListener('resize', updateSticky);
    };
  }, [showPayCta, checkoutUrl]);

  const rootClass = [
    'hub-public-quote',
    'hub-public-quote--comanda',
    'hub-public-quote--comanda-v2',
    showPayCta ? 'hub-public-quote--pay-ready' : '',
    stickyVisible ? 'hub-public-quote--sticky-pay' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={rootClass}>
      <div className="hub-public-quote__shell hub-public-quote__shell--comanda">
        <header className="hub-public-quote__header hub-public-quote__header--compact">
          <div className="hub-public-quote__header-main">
            <PublicDocHeaderLogo logoUrl={clinicLogoUrl} clinicName={clinicName} />
            <div className="hub-public-quote__header-copy">
              <h1 className="hub-public-quote__clinic">{clinicName}</h1>
              <p className="hub-public-quote__header-meta">
                Comanda {refShort}
                <span aria-hidden> · </span>
                {formatOpenedAtPt(comanda.opened_at)}
              </p>
              {guardianName ? (
                <p className="hub-public-quote__header-tutor">Tutor: {guardianName}</p>
              ) : null}
            </div>
          </div>
        </header>

        <div ref={payCardRef}>
          <PublicPayStatusCard
            kind={payUi.kind}
            title={payUi.title}
            amountLabel={
              payUi.kind === 'online_unavailable' && balanceDue > 0.009
                ? brl(balanceDue)
                : amountLabel
            }
            amountCaption={amountCaption}
            showPayCta={showPayCta}
            checkoutUrl={checkoutUrl}
            providerLabel={providerLabel}
            message={payMessage}
          />
        </div>

        <PublicAttendanceGroups items={items} pets={pets} />

        {comanda.client_notes ? (
          <section className="hub-public-quote__card hub-public-quote__card--notes">
            <h2 className="hub-public-quote__section-title">{clientNotesSectionTitle(clinicName)}</h2>
            <p className="hub-public-quote__notes-body">{String(comanda.client_notes)}</p>
          </section>
        ) : null}

        <PublicFinancialSummary
          subtotal={Number(comanda.subtotal_amount ?? 0)}
          discount={Number(comanda.discount_amount ?? 0)}
          total={Number(comanda.total_amount ?? 0)}
          paidTotal={paidTotal}
          balanceDue={balanceDue}
          highlightBalance={payUi.highlightBalance}
          isPartial={payUi.kind === 'partial_payment'}
        />

        <PublicClinicHelp
          clinicName={clinicName}
          phone={clinicPhone}
          address={comanda.clinic?.address}
          city={comanda.clinic?.city}
          state={comanda.clinic?.state}
        />

        <PublicPetMiFooter />

        {showPayCta && stickyVisible ? (
          <div className="hub-public-quote__pay-bar-spacer" aria-hidden />
        ) : null}
      </div>

      {showPayCta && stickyVisible ? (
        <HubPublicPayCta
          checkoutUrl={checkoutUrl}
          amountLabel={brl(balanceDue)}
          providerLabel={providerLabel}
          variant="bar"
        />
      ) : null}
    </div>
  );
};

export default HubComandaPublicView;
