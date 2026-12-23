/** @vitest-environment jsdom */
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertProvider } from '../../components/AlertProvider';
import { ComandaCheckoutDrawer } from './ComandaCheckoutDrawer';

const getStatus = vi.fn();
const listIntents = vi.fn();
const getComandaDetail = vi.fn();

vi.mock('@petimi/web-core', () => ({
  usePermissions: () => ({
    loading: false,
    hasPermission: () => true,
  }),
}));

vi.mock('../../api/hubRecebeApi', () => ({
  hubRecebeApi: {
    getStatus: (...args: unknown[]) => getStatus(...args),
    listIntents: (...args: unknown[]) => listIntents(...args),
    prepareComandaReceivables: vi.fn(),
    createIntent: vi.fn(),
    cancelIntent: vi.fn(),
    getTapIntent: vi.fn(),
  },
}));

vi.mock('../../api/hubComandaApi', () => ({
  hubComandaApi: {
    getComandaDetail: (...args: unknown[]) => getComandaDetail(...args),
    getSettlementPreview: vi.fn(async () => ({ settle_available: false, balance_due: 10 })),
    checkout: vi.fn(),
    syncComandaFromOrigin: vi.fn(),
  },
  downloadHubComandaPdf: vi.fn(),
  openHubComandaCupomPdf: vi.fn(),
}));

vi.mock('../../api/hubFinancialApi', () => ({
  hubFinancialApi: {
    getCashSessionOpen: vi.fn(async () => ({ cash_session: null })),
    getPaymentMethodSettings: vi.fn(async () => ({
      methods: ['pix', 'cash'],
      card_machine_fees: {},
    })),
    getReceivableDetail: vi.fn(),
    createReceivablePayment: vi.fn(),
  },
}));

function renderDrawer() {
  return render(
    <MemoryRouter>
      <AlertProvider>
        <ComandaCheckoutDrawer
          open
          onClose={() => undefined}
          clinicId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
          unitId="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
          comandaId="cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        />
      </AlertProvider>
    </MemoryRouter>,
  );
}

describe('ComandaCheckoutDrawer — checkout unificado A4', () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = () => undefined;
    window.matchMedia = ((query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
        onchange: null,
      })) as typeof window.matchMedia;
    getComandaDetail.mockResolvedValue({
      comanda: {
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        status: 'open',
        total_amount: 10,
        guardian: { id: 'g1', full_name: 'Tutor Teste', email: null },
      },
      items: [
        {
          id: 'item-1',
          clinic_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          comanda_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          pet_id: null,
          item_kind: 'service',
          description: 'Consulta',
          quantity: 1,
          unit_amount: 10,
          discount_amount: 0,
          line_total: 10,
          sort_order: 0,
        },
      ],
      open_item_ids: ['item-1'],
      invoiced_item_ids: [],
      active_receivable_ids: ['dddddddd-dddd-4ddd-8ddd-dddddddddddd'],
      balance_due: 10,
      paid_total: 0,
    });
    listIntents.mockResolvedValue({ intents: [] });
    getStatus.mockResolvedValue({
      addon: {
        slug: 'recebe',
        product_status: 'active_awaiting_config',
        grant_status: 'active',
        feature_enabled: true,
      },
      tap_enabled: false,
      config: { status: 'incomplete' },
      checkout: {
        eligible_providers: ['mercadopago'],
        providers: [
          {
            id: 'infinitepay',
            name: 'InfinitePay',
            eligible: false,
            configured: false,
            status: 'incomplete',
          },
          {
            id: 'mercadopago',
            name: 'Mercado Pago',
            eligible: true,
            configured: true,
            status: 'connected',
          },
        ],
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('renderiza o componente real com Manual, Link ao tutor e seleção automática do Mercado Pago', async () => {
    renderDrawer();
    await waitFor(() => {
      expect(screen.getByText('Cobrar — Comanda')).toBeTruthy();
    });
    expect(screen.getByRole('radio', { name: 'Manual' })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Link ao tutor' })).toBeTruthy();
    });
    expect(screen.queryByRole('radio', { name: 'Aproximação' })).toBeNull();
    screen.getByRole('radio', { name: 'Link ao tutor' }).click();
    await waitFor(() => {
      expect(screen.getByTestId('checkout-provider-single').textContent).toMatch(/Mercado Pago/);
    });
  });

  it('permite escolha quando InfinitePay e Mercado Pago estão elegíveis', async () => {
    getStatus.mockResolvedValue({
      addon: {
        slug: 'recebe',
        product_status: 'active_configured',
        grant_status: 'active',
        feature_enabled: true,
      },
      tap_enabled: true,
      config: { status: 'ready' },
      checkout: {
        eligible_providers: ['infinitepay', 'mercadopago'],
        providers: [
          { id: 'infinitepay', name: 'InfinitePay', eligible: true, configured: true, status: 'ready' },
          { id: 'mercadopago', name: 'Mercado Pago', eligible: true, configured: true, status: 'connected' },
        ],
      },
    });
    renderDrawer();
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Link ao tutor' })).toBeTruthy();
    });
    expect(screen.getByRole('radio', { name: 'Aproximação' })).toBeTruthy();
    screen.getByRole('radio', { name: 'Link ao tutor' }).click();
    await waitFor(() => {
      expect(screen.getByTestId('checkout-provider-selector')).toBeTruthy();
    });
  });

  it('renderiza seleção automática quando somente InfinitePay está elegível', async () => {
    getStatus.mockResolvedValue({
      addon: {
        slug: 'recebe',
        product_status: 'active_configured',
        grant_status: 'active',
        feature_enabled: true,
      },
      tap_enabled: true,
      config: { status: 'ready' },
      checkout: {
        eligible_providers: ['infinitepay'],
        providers: [
          { id: 'infinitepay', name: 'InfinitePay', eligible: true, configured: true, status: 'ready' },
        ],
      },
    });
    renderDrawer();
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Link ao tutor' })).toBeTruthy();
    });
    screen.getByRole('radio', { name: 'Link ao tutor' }).click();
    await waitFor(() => {
      expect(screen.getByTestId('checkout-provider-single').textContent).toMatch(/InfinitePay/);
    });
  });

  it('lista vazia de elegíveis não reabilita InfinitePay por product_status', async () => {
    getStatus.mockResolvedValue({
      addon: {
        slug: 'recebe',
        product_status: 'active_configured',
        grant_status: 'active',
        feature_enabled: true,
      },
      tap_enabled: false,
      config: { status: 'ready' },
      checkout: { eligible_providers: [], providers: [] },
    });
    renderDrawer();
    await waitFor(() => {
      expect(screen.getByText('Cobrar — Comanda')).toBeTruthy();
    });
    expect(screen.queryByRole('radio', { name: 'Link ao tutor' })).toBeNull();
    expect(screen.getByText('Consulta')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirmar recebimento' })).toBeTruthy();
  });

  it('mostra cobrança Mercado Pago ativa sem oferecer substituição do link', async () => {
    listIntents.mockResolvedValue({
      intents: [
        {
          id: 'intent-mp-open',
          status: 'open',
          provider: 'mercadopago',
          channel: 'checkout_link',
          source_type: 'comanda',
          source_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          amount_cents: 1000,
          checkout_url: 'https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORDTESTA4',
          valid_until: new Date(Date.now() + 3600_000).toISOString(),
          order_nsu: 'intent-mp-open',
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    renderDrawer();
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: 'Link ao tutor' })).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByText(/Esta cobrança Mercado Pago permanece ativa/)).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Gerar novo link' })).toBeNull();
  });

  it('preserva cobrança manual quando nenhum provedor de link está elegível', async () => {
    getStatus.mockResolvedValue({
      addon: {
        slug: 'recebe',
        product_status: 'active_awaiting_config',
        grant_status: 'active',
        feature_enabled: true,
      },
      tap_enabled: false,
      config: { status: 'incomplete' },
      checkout: { eligible_providers: [], providers: [] },
    });
    renderDrawer();
    await waitFor(() => {
      expect(screen.getByText('Cobrar — Comanda')).toBeTruthy();
    });
    expect(screen.queryByRole('radio', { name: 'Link ao tutor' })).toBeNull();
    expect(screen.getByText('Cobrar — Comanda')).toBeTruthy();
    expect(screen.getByText('Consulta')).toBeTruthy();
  });
});
