/** @vitest-environment jsdom */
import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertProvider } from '../../components/AlertProvider';
import HubRecebeSettingsPage from './HubRecebeSettingsPage';

const getStatus = vi.fn();

vi.mock('@petimi/web-core', () => ({
  getStoredClinicId: () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  usePermissions: () => ({
    loading: false,
    hasPermission: (permission: string) =>
      permission === 'hub.recebe.read' || permission === 'hub.recebe.manage',
  }),
}));

vi.mock('../../api/hubRecebeApi', () => ({
  hubRecebeApi: {
    getStatus: (...args: unknown[]) => getStatus(...args),
    putInfinitePayConfig: vi.fn(),
    startMercadoPagoOAuth: vi.fn(),
    deactivateMercadoPago: vi.fn(),
    disconnectMercadoPago: vi.fn(),
  },
}));

function renderPage() {
  return render(
    <MemoryRouter>
      <AlertProvider>
        <HubRecebeSettingsPage />
      </AlertProvider>
    </MemoryRouter>,
  );
}

describe('HubRecebeSettingsPage', () => {
  beforeEach(() => {
    getStatus.mockReset();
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
    getStatus.mockResolvedValue({
      addon: {
        slug: 'recebe',
        product_status: 'active_configured',
        grant_status: 'active',
        feature_enabled: true,
      },
      tap_env_enabled: true,
      tap_enabled: false,
      config: {
        status: 'ready',
        handle: 'clinicaexemplo',
        has_api_key: true,
        api_key_masked: '****1234',
        default_valid_hours: 72,
        infinite_tap_enabled: false,
        doc_number: null,
      },
      mercadopago: {
        feature_enabled: false,
        oauth_feature_enabled: false,
        available: false,
        connection: {
          status: 'not_connected',
          account_nickname: null,
          user_id_suffix: null,
          charges_available: false,
        },
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renderiza o componente real com InfinitePay e Mercado Pago', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Petmi Recebe' })).toBeTruthy();
    });
    expect(screen.getByText('Gerencie suas contas e formas de recebimento.')).toBeTruthy();
    expect(screen.getByTestId('recebe-provider-infinitepay')).toBeTruthy();
    expect(screen.getByTestId('recebe-provider-mercadopago')).toBeTruthy();
    expect(screen.getByText('$clinicaexemplo')).toBeTruthy();
    expect(screen.queryByText('access_token')).toBeNull();
    expect(screen.queryByText('Client Secret')).toBeNull();
  });
});
