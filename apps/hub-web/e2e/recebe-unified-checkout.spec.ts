import { expect, test, type Page, type Route } from '@playwright/test';
import { installSupabaseAuthMocks, seedMockAuthSession } from './helpers/supabaseAuthMock';

/**
 * Painel unificado «Cobrar — Comanda», com API simulada.
 * Não cria cobrança real e não chama a InfinitePay.
 */

const CLINIC = '11111111-1111-4111-8111-111111111101';
const UNIT = '55555555-5555-4555-8555-555555555501';
const COMANDA = '22222222-2222-4222-8222-222222222201';
const RECEIVABLE = '33333333-3333-4333-8333-333333333301';
const ITEM = '44444444-4444-4444-8444-444444444401';
const INTENT = '77777777-7777-4777-8777-777777777701';
const HANDOFF = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

type Options = {
  recebe?: boolean;
  tap?: boolean;
  intents?: Array<Record<string, unknown>>;
  openItems?: boolean;
  tapStatus?: {
    handoffStatus?: string;
    returnPayload?: Record<string, unknown>;
    transaction?: Record<string, unknown> | null;
    intentStatus?: string;
  };
  linkFails?: boolean;
};

type State = {
  requests: string[];
  prepareBodies: Array<Record<string, unknown>>;
  settleBodies: Array<Record<string, unknown>>;
  linkBodies: Array<Record<string, unknown>>;
  tapBodies: Array<Record<string, unknown>>;
  paymentBodies: Array<Record<string, unknown>>;
  checkoutBodies: Array<Record<string, unknown>>;
  confirmBodies: Array<Record<string, unknown>>;
  cancelCalls: number;
  intents: Array<Record<string, unknown>>;
};

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

function detail(options: Options) {
  const open = options.openItems !== false;
  return {
    comanda: {
      id: COMANDA,
      clinic_id: CLINIC,
      unit_id: UNIT,
      status: 'aberta',
      origin_type: 'grooming_session',
      total_amount: 80,
      discount_amount: 0,
      opened_at: '2026-12-20T20:46:00.000Z',
      guardian_id: 'guardian-1',
      guardian: { id: 'guardian-1', full_name: 'Paula Mendes', phone: '11999999999', email: null },
      pet: { id: 'pet-1', name: 'Cacau' },
    },
    items: [
      {
        id: ITEM,
        clinic_id: CLINIC,
        comanda_id: COMANDA,
        description: 'Banho',
        quantity: 1,
        unit_amount: 80,
        line_total: 80,
        pet_id: 'pet-1',
        pet_name: 'Cacau',
        item_kind: 'service',
      },
    ],
    open_item_ids: open ? [ITEM] : [],
    active_receivable_ids: open ? [] : [RECEIVABLE],
    balance_due: 80,
    paid_total: 0,
    net_total: 80,
    operational_complete: false,
    edit_scopes: { caixa: true, financeiro: true, extras: true },
    events: [],
    payments: [],
    pets: [{ id: 'pet-1', name: 'Cacau' }],
    allowed_guardians: [],
  };
}

async function mockHub(page: Page, options: Options = {}): Promise<State> {
  const state: State = {
    requests: [],
    prepareBodies: [],
    settleBodies: [],
    linkBodies: [],
    tapBodies: [],
    paymentBodies: [],
    checkoutBodies: [],
    confirmBodies: [],
    cancelCalls: 0,
    intents: options.intents ?? [],
  };
  await seedMockAuthSession(page);
  await installSupabaseAuthMocks(page);
  await page.addInitScript(
    ({ clinic, unit }) => {
      window.localStorage.setItem(
        'clinic_user',
        JSON.stringify({ clinic_id: clinic, role: 'CADMIN', operational_areas: [], unit_id: unit }),
      );
      window.localStorage.setItem('selected_unit_id', unit);
    },
    { clinic: CLINIC, unit: UNIT },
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

    if (path === '/api/hub/session/context') {
      return json(route, {
        clinic_id: CLINIC,
        role: 'CADMIN',
        permissions: [
          'hub.receivables.create',
          'hub.receivables.read',
          'hub.financial.read',
          'hub.financial.write',
          'hub.recebe.read',
          'hub.recebe.create',
          'hub.comandas.read',
          'hub.comandas.write',
        ],
        units: [{ id: UNIT, name: 'Unidade' }],
        addons: [],
      });
    }

    if (path === '/api/hub/recebe/status') {
      const configured = options.recebe !== false;
      return json(route, {
        addon: {
          slug: 'recebe',
          product_status: configured ? 'active_configured' : 'unavailable',
          grant_status: configured ? 'active' : null,
          feature_enabled: configured,
        },
        tap_env_enabled: options.tap !== false,
        tap_enabled: configured && options.tap !== false,
        config: configured
          ? { status: 'ready', handle: 'clinica', has_api_key: true, api_key_masked: '***', default_valid_hours: 72, infinite_tap_enabled: options.tap !== false }
          : null,
      });
    }

    if (path === `/api/hub/recebe/comandas/${COMANDA}/prepare-receivables` && method === 'POST') {
      state.prepareBodies.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
      return json(route, {
        receivable_ids: [RECEIVABLE],
        billed: options.openItems !== false,
        reused_open_intent: false,
        open_intent: null,
      });
    }

    if (path === '/api/hub/recebe/intents' && method === 'GET') {
      return json(route, { intents: state.intents });
    }
    if (path === '/api/hub/recebe/intents' && method === 'POST') {
      state.linkBodies.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
      if (options.linkFails) return json(route, { error: 'Falha ao gerar o link na InfinitePay' }, 502);
      const intent = {
        id: INTENT,
        status: 'open',
        provider: 'infinitepay',
        channel: 'checkout_link',
        source_type: 'comanda',
        source_id: COMANDA,
        amount_cents: 8000,
        checkout_url: 'https://checkout.example/link-e2e',
        valid_until: new Date(Date.now() + 3_600_000).toISOString(),
        order_nsu: INTENT,
        created_at: new Date().toISOString(),
      };
      state.intents = [intent];
      return json(route, { intent, reused: false });
    }

    if (path === '/api/hub/recebe/tap/intents' && method === 'POST') {
      state.tapBodies.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
      const intent = {
        id: INTENT,
        status: 'open',
        provider: 'infinitepay',
        channel: 'infinite_tap',
        source_type: 'comanda',
        source_id: COMANDA,
        amount_cents: 8000,
        checkout_url: null,
        request_payload: { payment_method: 'credit', installments: 1 },
        valid_until: new Date(Date.now() + 900_000).toISOString(),
        order_nsu: INTENT,
        created_at: new Date().toISOString(),
      };
      state.intents = [intent];
      return json(route, {
        intent,
        qr_url: 'http://localhost:3002/hub/recebe/tap/token-unificado',
        handoff_id: HANDOFF,
        handoff_expires_at: new Date(Date.now() + 600_000).toISOString(),
      });
    }

    if (path === `/api/hub/recebe/tap/intents/${INTENT}/confirm` && method === 'POST') {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      state.confirmBodies.push(body);
      state.intents = state.intents.map((item) => ({ ...item, status: 'completed' }));
      options.tapStatus = {
        ...(options.tapStatus ?? {}),
        intentStatus: 'completed',
        transaction: {
          id: 'txn-1',
          transaction_nsu: body.nsu,
          accounting_status: 'allocated',
          provider_status: 'paid',
        },
      };
      return json(route, {
        already: false,
        allocated: true,
        transaction: options.tapStatus.transaction,
      });
    }

    if (
      method === 'POST' &&
      (path === `/api/hub/recebe/tap/intents/${INTENT}/cancel` || path === `/api/hub/recebe/intents/${INTENT}/cancel`)
    ) {
      state.cancelCalls += 1;
      state.intents = state.intents.map((item) => ({ ...item, status: 'cancelled_locally' }));
      return json(route, { intent: { ...state.intents[0], status: 'cancelled_locally' }, already: false });
    }

    if (path === `/api/hub/recebe/tap/intents/${INTENT}` && method === 'GET') {
      const tap = options.tapStatus ?? {};
      const intent = state.intents.find((item) => item.id === INTENT) ?? {
        id: INTENT,
        status: tap.intentStatus ?? 'open',
        channel: 'infinite_tap',
        source_type: 'comanda',
        source_id: COMANDA,
        amount_cents: 8000,
        request_payload: { payment_method: 'credit', installments: 1 },
        valid_until: new Date(Date.now() + 900_000).toISOString(),
      };
      return json(route, {
        intent: { ...intent, status: tap.intentStatus ?? intent.status },
        handoff: {
          id: HANDOFF,
          status: tap.handoffStatus ?? 'pending',
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          claimed_at: tap.handoffStatus === 'returned' ? new Date().toISOString() : null,
          return_payload: tap.returnPayload ?? {},
        },
        transaction: tap.transaction ?? null,
      });
    }

    if (path.endsWith(`/comandas/${COMANDA}/settlement-preview`)) {
      const open = options.openItems !== false;
      return json(route, {
        comanda_id: COMANDA,
        clinic_id: CLINIC,
        balance_due: 80,
        open_net: open ? 80 : 0,
        header_discount_on_open: 0,
        receivables: open
          ? []
          : [{ receivable_id: RECEIVABLE, balance_amount: 80, final_amount: 80, paid_amount: 0, lines: [], due_date: '2026-12-20', created_at: '2026-12-20' }],
        open_items: [],
        open_item_ids: open ? [ITEM] : [],
        active_receivable_ids: open ? [] : [RECEIVABLE],
        preview_token: 'preview-unificado',
        allow_by_pet: true,
        origin_in_sync: true,
        settle_available: true,
        active_payment_link: null,
        paid_total: 0,
        total_amount: 80,
        net_total: 80,
      });
    }

    if (path.endsWith(`/comandas/${COMANDA}/settle`) && method === 'POST') {
      const body = (request.postDataJSON() ?? {}) as Record<string, unknown>;
      state.settleBodies.push(body);
      if (Array.isArray(body.payments)) state.paymentBodies.push(...(body.payments as Array<Record<string, unknown>>));
      return json(route, {
        replayed: false,
        settlement_id: 'settlement-1',
        receivable_ids: [RECEIVABLE],
        payment_ids: body.mode === 'receive' ? ['payment-1'] : [],
        allocations: [],
        comanda: { id: COMANDA, status: 'aberta' },
        detail: detail(options),
      }, 201);
    }

    if (path.endsWith(`/comandas/${COMANDA}/checkout`) && method === 'POST') {
      state.checkoutBodies.push((request.postDataJSON() ?? {}) as Record<string, unknown>);
      return json(route, { receivable_ids: [RECEIVABLE], detail: detail(options) });
    }

    if (path.endsWith(`/comandas/${COMANDA}`) || path.includes(`/comandas/${COMANDA}?`)) {
      return json(route, detail(options));
    }
    if (path.includes('/payment-methods') || path.includes('payment-method')) {
      return json(route, {
        accepted_payment_methods: ['pix', 'cash', 'credit_card', 'debit_card'],
        card_machine_fees: {},
      });
    }
    if (path.includes('cash-session') || path.includes('cash_session')) {
      return json(route, { cash_session: { id: 'session-1', status: 'open' } });
    }
    if (path.includes('/units')) return json(route, { units: [{ id: UNIT, name: 'Unidade', is_active: true }] });
    return json(route, {});
  });
  return state;
}

async function openFromComanda(page: Page, route = `/hub/caixa/comanda/${COMANDA}`) {
  await page.goto(route);
  await expect(page.getByRole('heading', { name: /Comanda/i }).first()).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Cobrar — Comanda' })).toBeVisible({ timeout: 15_000 });
}

test.describe('Cobrança unificada — Cobrar — Comanda', () => {
  test('página da comanda abre o painel do Caixa com Cobrar e sem Pagamento online', async ({ page }) => {
    await mockHub(page);
    await page.goto(`/hub/caixa/comanda/${COMANDA}`);
    await expect(page.getByRole('heading', { name: /Comanda/i }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Pagamento online' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Cobrar — Comanda/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Como deseja receber?')).toBeVisible();
    await expect(dialog.getByRole('radio', { name: 'Manual' })).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByRole('radio', { name: 'Link ao tutor' })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: 'Aproximação' })).toBeVisible();
    await expect(dialog.getByText('Total da comanda')).toBeVisible();
    await expect(dialog.getByRole('tab', { name: 'Deixar pendente' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Confirmar recebimento' })).toBeVisible();
    await page.waitForTimeout(600);
    await page.screenshot({ path: 'test-results/unificado-manual.png' });
    await dialog.getByText('Como deseja receber?').scrollIntoViewIfNeeded();
    await page.screenshot({ path: 'test-results/unificado-manual-canais.png' });
  });

  test('ficha do Financeiro abre o mesmo painel pelo botão Cobrar', async ({ page }) => {
    await mockHub(page, { openItems: false });
    await page.goto(`/hub/financeiro/comanda/${COMANDA}`);
    await expect(page.getByRole('heading', { name: /Comanda/i }).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Ver cobrança' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pagamento online' })).toHaveCount(0);
    await openFromComanda(page, `/hub/financeiro/comanda/${COMANDA}`);
    await expect(page.getByRole('dialog', { name: /Cobrar — Comanda/ })).toBeVisible();
    await expect(page.getByText('Como deseja receber?')).toBeVisible();
    await expect(page.getByText('Itens já faturados. Registre o pagamento no painel à direita.')).toHaveCount(0);
  });

  test('estabelecimento sem PetMi Recebe mantém somente o recebimento manual', async ({ page }) => {
    const state = await mockHub(page, { recebe: false });
    await openFromComanda(page);
    await expect(page.getByText('Como deseja receber?')).toHaveCount(0);
    await expect(page.getByRole('radio', { name: 'Link ao tutor' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Confirmar recebimento' }).click();
    await expect.poll(() => state.settleBodies.length).toBe(1);
    expect(state.settleBodies[0]).toMatchObject({ mode: 'receive' });
    expect(state.prepareBodies).toHaveLength(0);
  });

  test('Recebe sem InfiniteTap oferece Link ao tutor e não oferece Aproximação', async ({ page }) => {
    await mockHub(page, { tap: false });
    await openFromComanda(page);
    await expect(page.getByRole('radio', { name: 'Link ao tutor' })).toBeVisible();
    await expect(page.getByRole('radio', { name: 'Aproximação' })).toHaveCount(0);
  });

  test('link ao tutor prepara os recebíveis antes de gerar o link e não registra pagamento', async ({ page }) => {
    const state = await mockHub(page);
    await openFromComanda(page);
    await page.getByRole('radio', { name: 'Link ao tutor' }).click();
    await expect(page.getByTestId('checkout-recebe-embedded')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await page.getByRole('button', { name: 'Gerar link' }).click();
    await expect.poll(() => state.linkBodies.length).toBe(1);
    expect(state.prepareBodies).toHaveLength(1);
    expect(state.linkBodies[0]).toMatchObject({ receivable_ids: [RECEIVABLE], source_id: COMANDA });
    expect(state.settleBodies.filter((body) => body.mode === 'receive')).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'Copiar link' })).toBeVisible();
    await expect(page.getByText('Provedor: InfinitePay · Petmi Recebe')).toBeVisible();
    await page.waitForTimeout(600);
    await page.screenshot({ path: 'test-results/unificado-link.png' });

    await page.getByRole('dialog', { name: /Cobrar — Comanda/ }).getByRole('button', { name: 'Fechar', exact: true }).last().click();
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Link ao tutor' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('button', { name: 'Copiar link' })).toBeVisible();
    expect(state.linkBodies).toHaveLength(1);
  });

  test('falha ao gerar o link permite nova tentativa sem registrar pagamento', async ({ page }) => {
    const state = await mockHub(page, { linkFails: true });
    await openFromComanda(page);
    await page.getByRole('radio', { name: 'Link ao tutor' }).click();
    await page.getByRole('button', { name: 'Gerar link' }).click();
    await expect(page.getByText('Falha ao gerar o link na InfinitePay')).toBeVisible();
    await page.getByRole('button', { name: 'OK' }).click().catch(() => undefined);
    await page.getByRole('button', { name: 'Gerar link' }).click();
    await expect.poll(() => state.linkBodies.length).toBe(2);
    expect(state.settleBodies.filter((body) => body.mode === 'receive')).toHaveLength(0);
  });

  test('aproximação gera o QR dentro do mesmo painel', async ({ page }) => {
    const state = await mockHub(page);
    await openFromComanda(page);
    await page.getByRole('radio', { name: 'Aproximação' }).click();
    await expect(page.getByLabel('Meio')).toBeVisible();
    await page.getByRole('button', { name: 'Gerar QR Code' }).click();
    await expect.poll(() => state.tapBodies.length).toBe(1);
    expect(state.prepareBodies).toHaveLength(1);
    expect(state.tapBodies[0]).toMatchObject({ receivable_ids: [RECEIVABLE], payment_method: 'credit' });
    await expect(page.locator('[data-testid="checkout-recebe-embedded"] svg').first()).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    expect(state.settleBodies.filter((body) => body.mode === 'receive')).toHaveLength(0);
    await page.locator('[data-testid="checkout-recebe-embedded"] svg').first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(3500);
    await page.screenshot({ path: 'test-results/unificado-qr.png' });

    await page.getByRole('dialog', { name: /Cobrar — Comanda/ }).getByRole('button', { name: 'Fechar', exact: true }).last().click();
    await openFromComanda(page, `/hub/financeiro/comanda/${COMANDA}`);
    await expect(page.getByRole('radio', { name: 'Aproximação' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('button', { name: 'Cancelar aproximação' })).toBeVisible();
    expect(state.tapBodies).toHaveLength(1);
    await expect(page.getByRole('dialog')).toHaveCount(1);
  });

  test('retorno da aproximação abre a conferência com NSU e AUT preenchidos', async ({ page }) => {
    const state = await mockHub(page, {
      intents: [
        {
          id: INTENT,
          status: 'open',
          provider: 'infinitepay',
          channel: 'infinite_tap',
          source_type: 'comanda',
          source_id: COMANDA,
          amount_cents: 8000,
          checkout_url: null,
          request_payload: { payment_method: 'credit', installments: 1 },
          valid_until: new Date(Date.now() + 900_000).toISOString(),
          order_nsu: INTENT,
          created_at: new Date().toISOString(),
        },
      ],
      tapStatus: {
        handoffStatus: 'returned',
        returnPayload: { nsu: '123456789', aut: '456789', amount: '8000', payment_method: 'credit', installments: '1' },
      },
    });
    await openFromComanda(page);
    await expect(page.getByRole('radio', { name: 'Aproximação' })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByPlaceholder('NSU')).toHaveValue('123456789');
    await expect(page.getByPlaceholder('AUT (opcional)')).toHaveValue('456789');
    await expect(page.getByRole('button', { name: 'Confirmar e lançar' })).toBeVisible();
    await page.getByPlaceholder('NSU').scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await page.screenshot({ path: 'test-results/unificado-conferencia.png' });
    expect(state.confirmBodies).toHaveLength(0);

    await page.getByRole('button', { name: 'Confirmar e lançar' }).click();
    await expect.poll(() => state.confirmBodies.length).toBe(1);
    expect(state.confirmBodies[0]).toMatchObject({ nsu: '123456789', aut: '456789' });
    await expect(page.getByText('Pagamento confirmado', { exact: true })).toBeVisible();
  });

  test('pagamento manual com duas formas e pagamento antecipado continua disponível', async ({ page }) => {
    const state = await mockHub(page);
    await openFromComanda(page);
    const dialog = page.getByRole('dialog', { name: /Cobrar — Comanda/ });
    await expect(dialog.getByText('Pagamento antecipado')).toBeVisible();
    const amount = dialog.getByLabel('Valor').first();
    await amount.fill('30,00');
    await dialog.getByRole('button', { name: /Adicionar forma de pagamento/ }).click();
    await expect(dialog.getByLabel('Valor')).toHaveCount(2);
    await dialog.getByLabel('Valor').nth(1).fill('50,00');
    await dialog.getByText('Pagamento antecipado').click();
    await dialog.getByRole('button', { name: 'Confirmar recebimento' }).click();
    await expect.poll(() => state.settleBodies.length).toBe(1);
    const payments = state.settleBodies[0].payments as Array<Record<string, unknown>>;
    expect(payments).toHaveLength(2);
    expect(payments.map((payment) => Number(payment.amount)).sort()).toEqual([30, 50]);
    expect(state.prepareBodies).toHaveLength(0);
    expect(state.linkBodies).toHaveLength(0);
    expect(state.tapBodies).toHaveLength(0);
  });

  test('deixar pendente fatura sem registrar pagamento', async ({ page }) => {
    const state = await mockHub(page);
    await openFromComanda(page);
    const dialog = page.getByRole('dialog', { name: /Cobrar — Comanda/ });
    await dialog.getByRole('tab', { name: 'Deixar pendente' }).click();
    await expect(dialog.getByText('Como deseja receber?')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect.poll(() => state.settleBodies.length + state.checkoutBodies.length).toBeGreaterThan(0);
    if (state.settleBodies.length) {
      expect(state.settleBodies[0]).toMatchObject({ mode: 'bill_only' });
      expect(state.settleBodies[0].payments ?? []).toHaveLength(0);
    } else {
      expect(state.checkoutBodies[0]).toMatchObject({ action: 'leave_pending' });
    }
    expect(state.prepareBodies).toHaveLength(0);
  });

  test('cancelar a comanda pelo painel continua disponível', async ({ page }) => {
    const state = await mockHub(page);
    await openFromComanda(page);
    const dialog = page.getByRole('dialog', { name: /Cobrar — Comanda/ });
    await dialog.getByRole('tab', { name: 'Cancelar' }).click();
    await dialog.locator('#checkout-waive-reason').fill('Cancelamento solicitado pelo tutor');
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect.poll(() => state.checkoutBodies.filter((body) => body.action === 'cancel').length).toBe(1);
  });

  test('cancelar a aproximação exige confirmação explícita', async ({ page }) => {
    const state = await mockHub(page);
    await openFromComanda(page);
    await page.getByRole('radio', { name: 'Aproximação' }).click();
    await page.getByRole('button', { name: 'Gerar QR Code' }).click();
    await expect(page.getByRole('button', { name: 'Cancelar aproximação' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancelar aproximação' }).click();
    expect(state.cancelCalls).toBe(0);
    await page.getByRole('button', { name: 'Sim, cancelar cobrança' }).click();
    await expect.poll(() => state.cancelCalls).toBe(1);
    await expect(page.getByText('Cobrança cancelada neste Hub.')).toBeVisible();
  });

  test('fechar o painel não cancela a cobrança por aproximação', async ({ page }) => {
    const state = await mockHub(page);
    await openFromComanda(page);
    await page.getByRole('radio', { name: 'Aproximação' }).click();
    await page.getByRole('button', { name: 'Gerar QR Code' }).click();
    await expect.poll(() => state.tapBodies.length).toBe(1);
    await page.getByRole('dialog', { name: /Cobrar — Comanda/ }).getByRole('button', { name: 'Fechar', exact: true }).last().click();
    expect(state.requests.some((entry) => entry.includes('/cancel'))).toBe(false);
    await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Aproximação' })).toHaveAttribute('aria-checked', 'true');
    expect(state.tapBodies).toHaveLength(1);
  });
});
