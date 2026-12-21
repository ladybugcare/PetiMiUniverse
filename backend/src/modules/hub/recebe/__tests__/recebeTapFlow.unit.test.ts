/**
 * Fluxo InfiniteTap assistido com mock Supabase.
 * Não chama InfinitePay /links nem payment_check.
 */
jest.mock('../../../../config/supabase', () =>
  require('../../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);

jest.mock('../recebeEntitlements.js', () => ({
  assertRecebeCreateAccess: jest.fn(async () => ({ status: 'active' })),
}));

const allocateMock = jest.fn(async (_opts: Record<string, unknown>) => ({
  ok: true as const,
  result: { accounting_status: 'allocated', ledger_payment_ids: [] },
}));

jest.mock('../recebeAllocateService.js', () => ({
  allocateProviderTransaction: (opts: Record<string, unknown>) => allocateMock(opts),
}));

import { configureSupabaseMock, getMockSupabaseClient } from '../../../../__tests__/helpers/supabaseTestDouble';
import type { Row } from '../../../../__tests__/helpers/mockSupabase';
import { createOrReusePaymentIntent } from '../recebeIntentService.js';
import { processInboxItem } from '../recebeInbox.js';
import { confirmTapPayment } from '../recebeTapConfirmService.js';
import { claimTapHandoff, recordTapReturn } from '../recebeTapHandoffService.js';
import { cancelTapIntent, createTapIntent } from '../recebeTapIntentService.js';
import { hashTapToken } from '../recebeTapLogic.js';

const CLINIC = '11111111-1111-4111-8111-111111111101';
const OTHER_CLINIC = '11111111-1111-4111-8111-111111111199';
const COMANDA = '22222222-2222-4222-8222-222222222201';
const RECEIVABLE = '33333333-3333-4333-8333-333333333301';
const USER = '44444444-4444-4444-8444-444444444401';
const CONFIG = '55555555-5555-4555-8555-555555555501';
const VERSION = '66666666-6666-4666-8666-666666666601';

function seedBase(extra?: Record<string, Row[]>) {
  configureSupabaseMock({
    tables: {
      hub_tutor_payment_provider_configs: [
        {
          id: CONFIG,
          clinic_id: CLINIC,
          unit_id: null,
          provider: 'infinitepay',
          status: 'ready',
          current_version_id: VERSION,
          public_config: {
            handle: 'clinica',
            infinite_tap_enabled: true,
            doc_number: '12345678000190',
          },
        },
      ],
      hub_receivables: [
        {
          id: RECEIVABLE,
          clinic_id: CLINIC,
          final_amount: 10,
          status: 'pending',
          guardian_id: null,
          unit_id: null,
          comanda_id: COMANDA,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      hub_payments: [],
      hub_financial_adjustments: [],
      hub_receivable_lines: [
        {
          clinic_id: CLINIC,
          receivable_id: RECEIVABLE,
          description: 'Consulta',
          quantity: 1,
          unit_sale_amount: 10,
          line_total: 10,
          sort_order: 0,
        },
      ],
      hub_comanda_items: [],
      hub_payment_intents: extra?.hub_payment_intents ?? [],
      hub_payment_intent_allocations: [],
      hub_payment_intent_events: [],
      hub_payment_tap_handoffs: extra?.hub_payment_tap_handoffs ?? [],
      hub_payment_provider_transactions: extra?.hub_payment_provider_transactions ?? [],
      hub_payment_exceptions: [],
      hub_payment_webhook_inbox: extra?.hub_payment_webhook_inbox ?? [],
    },
  });
}

describe('InfiniteTap MVP assistido', () => {
  const originalFetch = global.fetch;
  const env = { ...process.env };

  beforeEach(() => {
    process.env.HUB_RECEBE_ENABLED = 'true';
    process.env.HUB_RECEBE_TAP_ENABLED = 'true';
    process.env.HUB_WEB_URL = 'http://localhost:3002';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK = 'test-kek-recebe-secrets-32chars-min!!';
    allocateMock.mockClear();
    seedBase();
    global.fetch = jest.fn(async () => {
      throw new Error('InfinitePay /links não deve ser chamado no Tap');
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...env };
  });

  it('flag Tap fail-closed recusa create', async () => {
    process.env.HUB_RECEBE_TAP_ENABLED = 'false';
    await expect(
      createTapIntent({
        clinicId: CLINIC,
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        paymentMethod: 'credit',
        installments: 1,
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_TAP_FLAG_DISABLED', status: 403 });
  });

  it('create Tap não chama /links e devolve QR HTTPS', async () => {
    const out = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'debit',
      installments: 1,
      actorUserId: USER,
    });
    expect(global.fetch).not.toHaveBeenCalled();
    expect(out.intent.channel).toBe('infinite_tap');
    expect(out.intent.checkout_url).toBeNull();
    expect(out.handoff.qrUrl).toContain('/hub/recebe/tap/');
    expect(out.handoff.qrUrl.startsWith('http://localhost:3002')).toBe(true);
    const tables = getMockSupabaseClient()._state.tables;
    expect(tables.hub_payment_tap_handoffs[0].token_hash).toBe(hashTapToken(out.handoff.token));
  });

  it('link aberto bloqueia Tap e Tap aberto bloqueia link', async () => {
    seedBase({
      hub_payment_intents: [
        {
          id: 'intent-link',
          clinic_id: CLINIC,
          source_type: 'comanda',
          source_id: COMANDA,
          channel: 'checkout_link',
          status: 'open',
          checkout_url: 'https://checkout.example/x',
          fingerprint: 'fp',
          valid_until: new Date(Date.now() + 3600_000).toISOString(),
          amount_cents: 1000,
        },
      ],
    });
    await expect(
      createTapIntent({
        clinicId: CLINIC,
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        paymentMethod: 'credit',
        installments: 1,
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_LINK_OPEN', status: 409 });

    seedBase({
      hub_payment_intents: [
        {
          id: 'intent-tap',
          clinic_id: CLINIC,
          source_type: 'comanda',
          source_id: COMANDA,
          channel: 'infinite_tap',
          status: 'open',
          checkout_url: null,
          fingerprint: 'fp-tap',
          valid_until: new Date(Date.now() + 3600_000).toISOString(),
          amount_cents: 1000,
        },
      ],
    });
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança comanda',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_TAP_OPEN', status: 409 });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('claim único, expirado e outra clínica', async () => {
    const created = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'credit',
      installments: 1,
      actorUserId: USER,
    });
    const claimed = await claimTapHandoff({
      clinicId: CLINIC,
      token: created.handoff.token,
      actorUserId: USER,
    });
    expect(claimed.deeplink).toContain('infinitepaydash://infinitetap-app');
    await expect(
      claimTapHandoff({ clinicId: CLINIC, token: created.handoff.token, actorUserId: USER }),
    ).rejects.toMatchObject({ status: 409, code: 'TAP_HANDOFF_CLAIMED' });

    await expect(
      claimTapHandoff({
        clinicId: OTHER_CLINIC,
        token: created.handoff.token,
        actorUserId: USER,
      }),
    ).rejects.toMatchObject({ status: 403 });

    const tables = getMockSupabaseClient()._state.tables;
    tables.hub_payment_tap_handoffs[0].status = 'pending';
    tables.hub_payment_tap_handoffs[0].expires_at = new Date(Date.now() - 1000).toISOString();
    tables.hub_payment_tap_handoffs[0].claimed_at = null;
    await expect(
      claimTapHandoff({ clinicId: CLINIC, token: created.handoff.token, actorUserId: USER }),
    ).rejects.toMatchObject({ status: 410 });
  });

  it('tap_return não aloca', async () => {
    const created = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'credit',
      installments: 1,
      actorUserId: USER,
    });
    await claimTapHandoff({
      clinicId: CLINIC,
      token: created.handoff.token,
      actorUserId: USER,
    });
    const ret = await recordTapReturn({
      clinicId: CLINIC,
      handoffId: created.handoff.handoffId,
      actorUserId: USER,
      payload: { nsu: 'NSU1', aut: 'AUT1', order_id: created.intent.order_nsu },
    });
    expect(ret.allocated).toBe(false);
    expect(allocateMock).not.toHaveBeenCalled();

    const inboxId = 'inbox-tap-return';
    getMockSupabaseClient()._state.tables.hub_payment_webhook_inbox.push({
      id: inboxId,
      clinic_id: CLINIC,
      source: 'tap_return',
      status: 'received',
      attempts: 0,
      event_type: 'tap_return',
      payload: { nsu: 'NSU1' },
    });
    const processed = await processInboxItem(inboxId, 'test');
    expect(processed).toMatchObject({ ok: true, kind: 'tap_signal_ignored' });
    expect(allocateMock).not.toHaveBeenCalled();
  });

  it('confirm assistido aloca com debit_card e audita', async () => {
    const created = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'debit',
      installments: 1,
      actorUserId: USER,
    });
    const out = await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-DEBIT',
      aut: 'AUT',
      amountCents: 1000,
      captureMethod: 'debit_card',
      installments: 1,
      actorUserId: USER,
    });
    expect(out.allocated).toBe(true);
    expect(allocateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        captureMethod: 'debit_card',
        requireKnownMethod: true,
      }),
    );
    const events = getMockSupabaseClient()._state.tables.hub_payment_intent_events;
    expect(events.some((e) => e.event_type === 'tap_manual_confirm')).toBe(true);
    const txn = getMockSupabaseClient()._state.tables.hub_payment_provider_transactions[0];
    expect(txn.slug).toBeNull();
    expect(txn.capture_method).toBe('debit_card');
  });

  it('pagamento tardio após cancel gera exception sem allocate', async () => {
    const created = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'credit',
      installments: 1,
      actorUserId: USER,
    });
    await cancelTapIntent({ clinicId: CLINIC, intentId: String(created.intent.id), actorUserId: USER });
    const out = await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-LATE',
      amountCents: 1000,
      captureMethod: 'credit_card',
      installments: 1,
      actorUserId: USER,
    });
    expect(out.allocated).toBe(false);
    expect(allocateMock).not.toHaveBeenCalled();
    const exceptions = getMockSupabaseClient()._state.tables.hub_payment_exceptions;
    expect(exceptions.length).toBeGreaterThan(0);
    expect(String(exceptions[0].kind)).toMatch(/stale|needs_review|late/);
  });
});
