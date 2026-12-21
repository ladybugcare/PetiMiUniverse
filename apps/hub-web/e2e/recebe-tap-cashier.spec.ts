import { expect, test, type Page, type Route } from '@playwright/test';
import { installSupabaseAuthMocks, seedMockAuthSession } from './helpers/supabaseAuthMock';

/**
 * E2E do painel de confirmação do caixa do InfiniteTap, com API simulada.
 * Não cria cobrança real e não chama a InfinitePay.
 */

const CLINIC = '11111111-1111-4111-8111-111111111101';
const COMANDA = '22222222-2222-4222-8222-222222222201';
const RECEIVABLE = '33333333-3333-4333-8333-333333333301';
const INTENT = '77777777-7777-4777-8777-777777777701';
const HANDOFF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

type Scenario = {
  intentStatus?: string;
  handoffStatus?: string;
  returnPayload?: Record<string, unknown>;
  transaction?: Record<string, unknown> | null;
  confirmResult?: 'allocated' | 'review' | 'allocation_failed';
  newChargeStatus?: number;
  newChargeError?: { error: string; code: string };
};

type MockState = {
  intentStatus: string;
  handoffStatus: string;
  returnPayload: Record<string, unknown>;
  transaction: Record<string, unknown> | null;
  confirmBodies: Array<Record<string, unknown>>;
  createTapCalls: number;
  noPaymentCalls: number;
  requests: string[];
};

function intentOf(state: MockState) {
  return {
    id: INTENT,
    clinic_id: CLINIC,
    channel: 'infinite_tap',
    source_type: 'comanda',
    source_id: COMANDA,
    status: state.intentStatus,
    amount_cents: 100,
    checkout_url: null,
    request_payload: { payment_method: 'credit', installments: 1 },
    valid_until: new Date(Date.now() + 600_000).toISOString(),
    created_at: new Date().toISOString(),
  };
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function mockCashier(page: Page, scenario: Scenario = {}): Promise<MockState> {
  const state: MockState = {
    intentStatus: scenario.intentStatus ?? 'open',
    handoffStatus: scenario.handoffStatus ?? 'returned',
    returnPayload: scenario.returnPayload ?? {
      nsu: 'NSU-RETORNO-1',
      aut: 'AUT-RETORNO-1',
      amount: '100',
      payment_method: 'credit',
      installments: '1',
    },
    transaction: scenario.transaction ?? null,
    confirmBodies: [],
    createTapCalls: 0,
    noPaymentCalls: 0,
    requests: [],
  };

  await seedMockAuthSession(page);
  await installSupabaseAuthMocks(page);
  await page.addInitScript(
    ({ clinic }) => {
      window.localStorage.setItem(
        'clinic_user',
        JSON.stringify({ clinic_id: clinic, role: 'CADMIN', operational_areas: [] }),
      );
      window.localStorage.setItem('selected_unit_id', '55555555-5555-4555-8555-555555555501');
      const session = window.localStorage.getItem('sb-local-auth-token');
      if (session) {
        const parsed = JSON.parse(session);
        parsed.user.user_metadata = { role: 'CADMIN', clinic_id: clinic };
        for (const key of Object.keys(window.localStorage)) {
          if (key.startsWith('sb-') && key.endsWith('-auth-token')) {
            window.localStorage.setItem(key, JSON.stringify(parsed));
          }
        }
      }
    },
    { clinic: CLINIC },
  );

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const isApi = path.startsWith('/api/') || url.hostname.includes('supabase');
    if (!isApi) return route.fallback();
    state.requests.push(`${method} ${path}`);

    if (url.hostname.includes('supabase')) {
      if (path.includes('/auth/v1/user')) {
        return json(route, {
          id: '00000000-0000-4000-8000-000000000099',
          email: 'qa.reset.mock@petmi.test',
          aud: 'authenticated',
          role: 'authenticated',
          app_metadata: {},
          user_metadata: { role: 'CADMIN', clinic_id: CLINIC },
        });
      }
      return json(route, []);
    }

    if (path === '/api/hub/recebe/status') {
      return json(route, {
        addon: { slug: 'petmi-recebe', product_status: 'active_configured', grant_status: 'active', feature_enabled: true },
        tap_env_enabled: true,
        tap_enabled: true,
        config: { status: 'ready', handle: 'clinica', has_api_key: true, api_key_masked: '***', default_valid_hours: 72, infinite_tap_enabled: true },
      });
    }
    if (path === `/api/hub/recebe/comandas/${COMANDA}/prepare-receivables` && method === 'POST') {
      return json(route, {
        receivable_ids: [RECEIVABLE],
        billed: false,
        reused_open_intent: false,
        open_intent: null,
      });
    }
    if (path === '/api/hub/recebe/intents' && method === 'GET') {
      return json(route, { intents: [intentOf(state)] });
    }
    if (path === `/api/hub/recebe/tap/intents/${INTENT}` && method === 'GET') {
      return json(route, {
        intent: intentOf(state),
        handoff: {
          id: HANDOFF,
          status: state.handoffStatus,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          claimed_at: new Date().toISOString(),
          return_payload: state.returnPayload,
        },
        transaction: state.transaction,
      });
    }
    if (path === `/api/hub/recebe/tap/intents/${INTENT}/confirm` && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.confirmBodies.push(body);
      const result =
        state.confirmBodies.length > 1 && scenario.confirmResult === 'allocation_failed'
          ? 'allocated'
          : scenario.confirmResult ?? 'allocated';
      if (result === 'allocated') {
        state.intentStatus = 'completed';
        state.transaction = {
          id: 'txn-1',
          transaction_nsu: body.nsu,
          accounting_status: 'allocated',
          provider_status: 'paid',
        };
        return json(route, { already: false, allocated: true, transaction: state.transaction });
      }
      if (result === 'review') {
        state.transaction = {
          id: 'txn-1',
          transaction_nsu: body.nsu,
          accounting_status: 'needs_review',
          provider_status: 'paid',
        };
        return json(route, { already: false, allocated: false, reason: 'amount_mismatch', transaction: state.transaction });
      }
      state.transaction = {
        id: 'txn-1',
        transaction_nsu: body.nsu,
        accounting_status: 'unallocated',
        provider_status: 'paid',
      };
      return json(route, { already: false, allocated: false, reason: 'allocation_failed', transaction: state.transaction });
    }
    if (path === `/api/hub/recebe/tap/intents/${INTENT}/no-payment` && method === 'POST') {
      state.noPaymentCalls += 1;
      state.intentStatus = 'cancelled_locally';
      return json(route, { intent_id: INTENT, released: true });
    }
    if (path === '/api/hub/recebe/tap/intents' && method === 'POST') {
      state.createTapCalls += 1;
      if (scenario.newChargeStatus) {
        return json(route, scenario.newChargeError ?? { error: 'Bloqueado' }, scenario.newChargeStatus);
      }
      return json(route, {
        intent: intentOf(state),
        qr_url: 'http://localhost:3002/hub/recebe/tap/token-e2e',
        handoff_id: HANDOFF,
        handoff_expires_at: new Date(Date.now() + 600_000).toISOString(),
      });
    }
    if (path.includes(`/comandas/${COMANDA}/public-token`)) {
      return json(route, { public_token: 'token-publico-e2e' });
    }
    if (path.endsWith(`/comandas/${COMANDA}`)) {
      return json(route, {
        comanda: {
          id: COMANDA,
          clinic_id: CLINIC,
          status: 'aberta',
          unit_id: '55555555-5555-4555-8555-555555555501',
          total_amount: 1,
          guardian: { id: 'guardian-1', full_name: 'Tutor Teste', phone: null },
        },
        items: [],
        active_receivable_ids: [RECEIVABLE],
        open_item_ids: [],
        balance_due: 1,
        paid_total: 0,
        edit_scopes: { caixa: true, financeiro: true, locked_reason: null, extras: false },
      });
    }
    return json(route, {});
  });

  return state;
}

async function openPanel(page: Page) {
  await page.goto(`/hub/caixa/comanda/${COMANDA}/pronto-para-envio`);
  const open = page.getByRole('button', { name: 'Cobrar', exact: true });
  await expect(open).toBeVisible({ timeout: 20_000 });
  await open.click();
  await expect(page.getByRole('dialog', { name: /Cobrar — Comanda/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel('NSU', { exact: true })).toBeVisible({ timeout: 15_000 });
}

test.describe('InfiniteTap — painel de confirmação do caixa', () => {
  test('preenche NSU e AUT automaticamente a partir do retorno', async ({ page }) => {
    await mockCashier(page);
    await openPanel(page);
    await expect(page.getByLabel('NSU', { exact: true })).toHaveValue('NSU-RETORNO-1');
    await expect(page.getByLabel('AUT (opcional)')).toHaveValue('AUT-RETORNO-1');
    await expect(page.getByLabel('Valor do comprovante (R$)')).toHaveValue('1,00');
  });

  test('mantém NSU e AUT preenchidos depois de recarregar a página', async ({ page }) => {
    await mockCashier(page);
    await openPanel(page);
    await expect(page.getByLabel('NSU', { exact: true })).toHaveValue('NSU-RETORNO-1');
    await page.reload();
    await openPanel(page);
    await expect(page.getByLabel('NSU', { exact: true })).toHaveValue('NSU-RETORNO-1');
    await expect(page.getByLabel('AUT (opcional)')).toHaveValue('AUT-RETORNO-1');
  });

  test('preserva alterações manuais durante a atualização e depois do recarregamento', async ({ page }) => {
    const state = await mockCashier(page);
    await openPanel(page);
    await page.getByLabel('NSU', { exact: true }).fill('NSU-MANUAL-9');
    await page.getByLabel('AUT (opcional)').fill('AUT-MANUAL-9');
    state.returnPayload = { ...state.returnPayload, nsu: 'NSU-OUTRO', aut: 'AUT-OUTRO' };
    await page.waitForTimeout(3200);
    await expect(page.getByLabel('NSU', { exact: true })).toHaveValue('NSU-MANUAL-9');
    await expect(page.getByLabel('AUT (opcional)')).toHaveValue('AUT-MANUAL-9');

    await page.reload();
    await openPanel(page);
    await expect(page.getByLabel('NSU', { exact: true })).toHaveValue('NSU-MANUAL-9');
    await expect(page.getByLabel('AUT (opcional)')).toHaveValue('AUT-MANUAL-9');
  });

  test('confirma e lança o pagamento e encerra o intent', async ({ page }) => {
    const state = await mockCashier(page);
    await openPanel(page);
    await page.getByRole('button', { name: 'Confirmar e lançar' }).click();
    await expect(page.getByText('Pagamento confirmado e lançado no caixa')).toBeVisible();
    expect(state.confirmBodies).toHaveLength(1);
    expect(state.confirmBodies[0]).toMatchObject({
      nsu: 'NSU-RETORNO-1',
      aut: 'AUT-RETORNO-1',
      amount_cents: 100,
      capture_method: 'credit_card',
      installments: 1,
    });
    expect(state.intentStatus).toBe('completed');
    await expect(page.getByRole('button', { name: 'Confirmar e lançar' })).toHaveCount(0);
  });

  test('divergência é encaminhada para revisão sem lançamento', async ({ page }) => {
    const state = await mockCashier(page, {
      confirmResult: 'review',
      returnPayload: {
        nsu: 'NSU-RETORNO-1',
        aut: 'AUT-RETORNO-1',
        amount: '250',
        payment_method: 'credit',
        installments: '1',
        warning: 'valor diferente',
      },
    });
    await openPanel(page);
    await expect(page.getByText(/O retorno do InfinitePay trouxe um aviso/)).toBeVisible();
    await page.getByRole('button', { name: 'Confirmar e lançar' }).click();
    await expect(
      page.getByText(/Pagamento registrado para revisão em Financeiro/),
    ).toBeVisible();
    expect(state.transaction?.accounting_status).toBe('needs_review');
    expect(state.intentStatus).toBe('open');
  });

  test('falha de alocação permite tentar lançar novamente', async ({ page }) => {
    const scenario: Scenario = { confirmResult: 'allocation_failed' };
    const state = await mockCashier(page, scenario);
    await openPanel(page);
    await page.getByRole('button', { name: 'Confirmar e lançar' }).click();
    await expect(page.getByText(/o lançamento falhou/)).toBeVisible();
    await page.getByRole('button', { name: 'OK' }).click();
    await expect(page.getByRole('button', { name: 'Tentar lançar novamente' })).toBeVisible();
    await page.getByRole('button', { name: 'Tentar lançar novamente' }).click();
    await expect.poll(() => state.confirmBodies.length).toBe(2);
    await expect(page.getByText('Pagamento confirmado e lançado no caixa')).toBeVisible();
    expect(state.intentStatus).toBe('completed');
  });

  test('pagamento pendente de alocação mantém a recuperação e não oferece nova cobrança', async ({ page }) => {
    const state = await mockCashier(page, {
      intentStatus: 'completed',
      transaction: {
        id: 'txn-1',
        transaction_nsu: 'NSU-RETORNO-1',
        accounting_status: 'unallocated',
        provider_status: 'paid',
      },
      newChargeStatus: 409,
      newChargeError: {
        error: 'Há pagamento confirmado pendente de alocação ou revisão nesta cobrança. Regularize antes de cobrar de novo.',
        code: 'RECEBE_PAYMENT_UNRESOLVED',
      },
    });
    await page.goto(`/hub/caixa/comanda/${COMANDA}/pronto-para-envio`);
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    await expect(page.getByRole('dialog', { name: /Cobrar — Comanda/ })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Tentar lançar novamente' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Gerar QR Code' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Gerar link' })).toHaveCount(0);
    expect(state.createTapCalls).toBe(0);
  });

  test('nova aproximação recusada pelo backend exibe o motivo do bloqueio', async ({ page }) => {
    const state = await mockCashier(page, {
      intentStatus: 'completed',
      transaction: {
        id: 'txn-1',
        transaction_nsu: 'NSU-RETORNO-1',
        accounting_status: 'allocated',
        provider_status: 'paid',
      },
      newChargeStatus: 409,
      newChargeError: {
        error:
          'Há cobrança por aproximação iniciada no celular sem pagamento confirmado. Confirme o pagamento ou registre que o aplicativo InfinitePay não teve pagamento antes de cobrar de novo.',
        code: 'RECEBE_TAP_PAYMENT_UNCONFIRMED',
      },
    });
    await page.goto(`/hub/caixa/comanda/${COMANDA}/pronto-para-envio`);
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    await page.getByRole('radio', { name: 'Aproximação' }).click();
    await page.getByRole('button', { name: 'Gerar QR Code' }).click();
    await expect.poll(() => state.createTapCalls).toBe(1);
    await expect(page.getByText(/iniciada no celular sem pagamento confirmado/)).toBeVisible();
  });

  test('cobrança usada sem confirmação oferece registro de que não houve pagamento', async ({ page }) => {
    const state = await mockCashier(page, {
      intentStatus: 'expired',
      handoffStatus: 'expired',
      returnPayload: {},
    });
    await page.goto(`/hub/caixa/comanda/${COMANDA}/pronto-para-envio`);
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    const release = page.getByRole('button', { name: 'Registrar que não houve pagamento' });
    await expect(release).toBeVisible({ timeout: 15_000 });
    page.once('dialog', (dialog) => dialog.accept('Conferido no aplicativo InfinitePay: sem pagamento'));
    await release.click();
    await expect.poll(() => state.noPaymentCalls).toBe(1);
  });
});