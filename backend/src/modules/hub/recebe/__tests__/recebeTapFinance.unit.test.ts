/**
 * Integridade financeira do InfiniteTap, com banco simulado. Não chama a InfinitePay.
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
import { createOrReusePaymentIntent, cancelLocalRecebeIntent } from '../recebeIntentService.js';
import { resolvePaymentException } from '../recebeExceptions.js';
import { confirmTapPayment, reportTapExternalRefund } from '../recebeTapConfirmService.js';
import { cancelTapIntent, createTapIntent } from '../recebeTapIntentService.js';

const CLINIC = '11111111-1111-4111-8111-111111111101';
const COMANDA = '22222222-2222-4222-8222-222222222201';
const OTHER_COMANDA = '22222222-2222-4222-8222-222222222299';
const RECEIVABLE = '33333333-3333-4333-8333-333333333301';
const USER = '44444444-4444-4444-8444-444444444401';
const CONFIG = '55555555-5555-4555-8555-555555555501';
const VERSION = '66666666-6666-4666-8666-666666666601';
const OTHER_INTENT = '77777777-7777-4777-8777-777777777701';

function seed(extra?: Record<string, Row[]>) {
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
          public_config: { handle: 'clinica', infinite_tap_enabled: true },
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
      hub_receivable_lines: [],
      hub_comanda_items: [],
      hub_charge_bundle_items: [],
      hub_payment_intents: extra?.hub_payment_intents ?? [],
      hub_payment_intent_allocations: [],
      hub_payment_intent_events: [],
      hub_payment_tap_handoffs: extra?.hub_payment_tap_handoffs ?? [],
      hub_payment_provider_transactions: extra?.hub_payment_provider_transactions ?? [],
      hub_payment_exceptions: extra?.hub_payment_exceptions ?? [],
      hub_payment_webhook_inbox: [],
    },
  });
}

const receipt = { amountCents: 1000, captureMethod: 'debit_card', installments: 1 };

async function debitCharge() {
  return createTapIntent({
    clinicId: CLINIC,
    sourceId: COMANDA,
    receivableIds: [RECEIVABLE],
    paymentMethod: 'debit',
    installments: 1,
    actorUserId: USER,
  });
}

describe('InfiniteTap integridade financeira', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env.HUB_RECEBE_ENABLED = 'true';
    process.env.HUB_RECEBE_TAP_ENABLED = 'true';
    process.env.HUB_WEB_URL = 'https://hub.example';
    allocateMock.mockReset();
    allocateMock.mockResolvedValue({
      ok: true,
      result: { accounting_status: 'allocated', ledger_payment_ids: [] },
    });
    seed();
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('recusa recebível de outra comanda no Tap e no link', async () => {
    await expect(
      createTapIntent({
        clinicId: CLINIC,
        sourceId: OTHER_COMANDA,
        receivableIds: [RECEIVABLE],
        paymentMethod: 'credit',
        installments: 1,
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_RECEIVABLE_SOURCE' });

    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC,
        sourceType: 'comanda',
        sourceId: OTHER_COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_RECEIVABLE_SOURCE' });
  });

  it('recusa NSU já usado por outra cobrança', async () => {
    const created = await debitCharge();
    getMockSupabaseClient()._state.tables.hub_payment_provider_transactions.push({
      id: 'txn-other',
      clinic_id: CLINIC,
      provider: 'infinitepay',
      intent_id: OTHER_INTENT,
      transaction_nsu: 'NSU-COLISAO',
      accounting_status: 'allocated',
      provider_status: 'paid',
      capture_method: 'credit_card',
    });
    await expect(
      confirmTapPayment({
        clinicId: CLINIC,
        intentId: String(created.intent.id),
        nsu: 'NSU-COLISAO',
        ...receipt,
        actorUserId: USER,
      }),
    ).rejects.toMatchObject({ code: 'TAP_NSU_COLLISION', status: 409 });
    expect(allocateMock).not.toHaveBeenCalled();
    const exceptions = getMockSupabaseClient()._state.tables.hub_payment_exceptions;
    expect(exceptions.some((e) => e.kind === 'nsu_collision')).toBe(true);
  });

  it('repete a alocação da mesma cobrança quando a primeira tentativa falhou', async () => {
    const created = await debitCharge();
    allocateMock.mockResolvedValueOnce({ ok: false, error: 'falha temporária' } as never);
    const first = await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-RETRY',
      ...receipt,
      actorUserId: USER,
    });
    expect(first.allocated).toBe(false);

    const second = await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-RETRY',
      actorUserId: USER,
    });
    expect(second.already).toBe(true);
    expect(second.allocated).toBe(true);
    expect(allocateMock).toHaveBeenCalledTimes(2);
    expect(allocateMock).toHaveBeenLastCalledWith(expect.objectContaining({ captureMethod: 'debit_card' }));
    const intent = getMockSupabaseClient()._state.tables.hub_payment_intents.find((i) => i.id === created.intent.id);
    expect(intent?.status).toBe('completed');
  });

  it('exige os dados do comprovante e encaminha divergência para revisão', async () => {
    const created = await debitCharge();
    await expect(
      confirmTapPayment({
        clinicId: CLINIC,
        intentId: String(created.intent.id),
        nsu: 'NSU-SEM-COMPROVANTE',
      }),
    ).rejects.toMatchObject({ code: 'TAP_RECEIPT_REQUIRED' });

    const out = await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-DIVERGE',
      amountCents: 900,
      captureMethod: 'credit_card',
      installments: 1,
      actorUserId: USER,
    });
    expect(out.allocated).toBe(false);
    expect(allocateMock).not.toHaveBeenCalled();
    expect(getMockSupabaseClient()._state.tables.hub_payment_exceptions.length).toBeGreaterThan(0);
  });

  it('aviso do retorno impede a alocação', async () => {
    const created = await debitCharge();
    const handoff = getMockSupabaseClient()._state.tables.hub_payment_tap_handoffs[0];
    handoff.status = 'returned';
    handoff.return_payload = { nsu: 'NSU-WARN', warning: 'falha' };
    const out = await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-WARN',
      ...receipt,
    });
    expect(out.allocated).toBe(false);
    expect(out.reason).toBe('tap_warning');
    expect(allocateMock).not.toHaveBeenCalled();
  });

  it('resolução de pendência usa o meio gravado e não cai em Pix', async () => {
    seed({
      hub_payment_provider_transactions: [
        {
          id: 'txn-debit',
          clinic_id: CLINIC,
          provider: 'infinitepay',
          intent_id: OTHER_INTENT,
          transaction_nsu: 'NSU-D',
          capture_method: 'debit_card',
          accounting_status: 'unallocated',
          provider_status: 'paid',
        },
        {
          id: 'txn-unknown',
          clinic_id: CLINIC,
          provider: 'infinitepay',
          intent_id: null,
          transaction_nsu: 'NSU-U',
          capture_method: null,
          accounting_status: 'unallocated',
          provider_status: 'paid',
        },
      ],
      hub_payment_exceptions: [
        {
          id: 'exc-debit',
          clinic_id: CLINIC,
          provider_transaction_id: 'txn-debit',
          kind: 'allocation_failed',
          status: 'open',
        },
        {
          id: 'exc-unknown',
          clinic_id: CLINIC,
          provider_transaction_id: 'txn-unknown',
          kind: 'allocation_failed',
          status: 'open',
        },
      ],
    });
    await resolvePaymentException({
      clinicId: CLINIC,
      exceptionId: 'exc-debit',
      action: 'allocate_now',
      actorUserId: USER,
    });
    expect(allocateMock).toHaveBeenCalledWith(expect.objectContaining({ captureMethod: 'debit_card' }));

    await expect(
      resolvePaymentException({
        clinicId: CLINIC,
        exceptionId: 'exc-unknown',
        action: 'allocate_now',
        actorUserId: USER,
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_METHOD_UNKNOWN' });
  });

  it.each([
    ['amount_mismatch', 'RECEBE_DIVERGENCE_NOT_ALLOCATABLE'],
    ['tap_return_conflict', 'RECEBE_DIVERGENCE_NOT_ALLOCATABLE'],
    ['stale_link_payment', 'RECEBE_DIVERGENCE_NOT_ALLOCATABLE'],
    ['nsu_collision', 'RECEBE_NSU_COLLISION_NOT_ALLOCATABLE'],
    ['external_refund', 'RECEBE_REFUND_NOT_ALLOCATABLE'],
  ])('Tentar alocar não resolve a pendência %s', async (kind, code) => {
    seed({
      hub_payment_provider_transactions: [
        {
          id: 'txn-div',
          clinic_id: CLINIC,
          provider: 'infinitepay',
          intent_id: OTHER_INTENT,
          transaction_nsu: 'NSU-DIV',
          capture_method: 'credit_card',
          accounting_status: 'needs_review',
          provider_status: 'paid',
        },
      ],
      hub_payment_exceptions: [
        {
          id: 'exc-div',
          clinic_id: CLINIC,
          intent_id: OTHER_INTENT,
          provider_transaction_id: kind === 'nsu_collision' ? null : 'txn-div',
          kind,
          status: 'open',
        },
      ],
    });
    await expect(
      resolvePaymentException({
        clinicId: CLINIC,
        exceptionId: 'exc-div',
        action: 'allocate_now',
        actorUserId: USER,
      }),
    ).rejects.toMatchObject({ code });
    expect(allocateMock).not.toHaveBeenCalled();
    expect(getMockSupabaseClient()._state.tables.hub_payment_exceptions[0].status).toBe('open');
  });

  it('falha técnica de alocação não contorna divergência aberta na mesma transação', async () => {
    seed({
      hub_payment_provider_transactions: [
        {
          id: 'txn-sib',
          clinic_id: CLINIC,
          provider: 'infinitepay',
          intent_id: OTHER_INTENT,
          transaction_nsu: 'NSU-SIB',
          capture_method: 'credit_card',
          accounting_status: 'unallocated',
          provider_status: 'paid',
        },
      ],
      hub_payment_exceptions: [
        {
          id: 'exc-fail',
          clinic_id: CLINIC,
          intent_id: OTHER_INTENT,
          provider_transaction_id: 'txn-sib',
          kind: 'allocation_failed',
          status: 'open',
        },
        {
          id: 'exc-mismatch',
          clinic_id: CLINIC,
          intent_id: OTHER_INTENT,
          provider_transaction_id: 'txn-sib',
          kind: 'method_mismatch',
          status: 'open',
        },
      ],
    });
    await expect(
      resolvePaymentException({
        clinicId: CLINIC,
        exceptionId: 'exc-fail',
        action: 'allocate_now',
        actorUserId: USER,
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_OPEN_DIVERGENCE' });
    expect(allocateMock).not.toHaveBeenCalled();
  });

  it('nova confirmação do mesmo NSU não lança transação com divergência aberta', async () => {
    const created = await debitCharge();
    getMockSupabaseClient()._state.tables.hub_payment_provider_transactions.push({
      id: 'txn-retry',
      clinic_id: CLINIC,
      provider: 'infinitepay',
      intent_id: created.intent.id,
      transaction_nsu: 'NSU-RETRY',
      capture_method: 'debit_card',
      accounting_status: 'unallocated',
      provider_status: 'paid',
    });
    getMockSupabaseClient()._state.tables.hub_payment_exceptions.push({
      id: 'exc-retry',
      clinic_id: CLINIC,
      intent_id: created.intent.id,
      provider_transaction_id: 'txn-retry',
      kind: 'amount_mismatch',
      status: 'open',
    });
    const out = await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-RETRY',
    });
    expect(out.allocated).toBe(false);
    expect(out.reason).toBe('needs_review');
    expect(allocateMock).not.toHaveBeenCalled();
  });

  it('Tap usado no celular e expirado sem confirmação bloqueia nova cobrança até a conferência', async () => {
    const created = await debitCharge();
    const tables = getMockSupabaseClient()._state.tables;
    const intent = tables.hub_payment_intents.find((row) => row.id === created.intent.id)!;
    intent.status = 'expired';
    const handoff = tables.hub_payment_tap_handoffs[0];
    handoff.status = 'expired';
    handoff.claimed_at = new Date().toISOString();

    await expect(debitCharge()).rejects.toMatchObject({ code: 'RECEBE_TAP_PAYMENT_UNCONFIRMED' });
    await expect(
      createOrReusePaymentIntent({
        clinicId: CLINIC,
        sourceType: 'comanda',
        sourceId: COMANDA,
        receivableIds: [RECEIVABLE],
        description: 'Cobrança',
      }),
    ).rejects.toMatchObject({ code: 'RECEBE_TAP_PAYMENT_UNCONFIRMED' });

    const { confirmTapNoPayment } = await import('../recebeTapConfirmService.js');
    await confirmTapNoPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      notes: 'Conferido no app InfinitePay: sem pagamento',
      actorUserId: USER,
    });
    expect(tables.hub_payment_intent_events.some((row) => row.event_type === 'tap_no_payment_confirmed')).toBe(true);
    await expect(debitCharge()).resolves.toBeDefined();
  });

  it('não libera nova cobrança quando a conferência sem pagamento diverge de retorno com NSU', async () => {
    const created = await debitCharge();
    const tables = getMockSupabaseClient()._state.tables;
    const handoff = tables.hub_payment_tap_handoffs[0];
    handoff.status = 'returned';
    handoff.claimed_at = new Date().toISOString();
    handoff.return_payload = { nsu: 'NSU-SOMENTE' };

    const { confirmTapNoPayment } = await import('../recebeTapConfirmService.js');
    const result = await confirmTapNoPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      notes: 'Conferido no app InfinitePay: sem pagamento',
      actorUserId: USER,
    });

    expect(result).toMatchObject({ released: false, review: true });
    expect(tables.hub_payment_intents.find((row) => row.id === created.intent.id)?.status).toBe('open');
    expect(tables.hub_payment_intent_events.some((row) => row.event_type === 'tap_no_payment_confirmed')).toBe(false);
    expect(tables.hub_payment_intent_events.some((row) => row.event_type === 'tap_no_payment_conflict')).toBe(true);
    expect(
      tables.hub_payment_exceptions.some(
        (row) => row.kind === 'tap_return_conflict' && row.status === 'open' && row.intent_id === created.intent.id,
      ),
    ).toBe(true);
    await expect(debitCharge()).rejects.toMatchObject({ status: 409 });
  });

  it('cancelamento genérico cancela os handoffs do Tap', async () => {
    const created = await debitCharge();
    await cancelLocalRecebeIntent({ clinicId: CLINIC, intentId: String(created.intent.id), actorUserId: USER });
    expect(getMockSupabaseClient()._state.tables.hub_payment_tap_handoffs[0].status).toBe('cancelled');
  });

  it('pagamento confirmado sem alocação bloqueia nova cobrança', async () => {
    const created = await debitCharge();
    await cancelTapIntent({ clinicId: CLINIC, intentId: String(created.intent.id) });
    getMockSupabaseClient()._state.tables.hub_payment_provider_transactions.push({
      id: 'txn-pending',
      clinic_id: CLINIC,
      provider: 'infinitepay',
      intent_id: created.intent.id,
      transaction_nsu: 'NSU-P',
      accounting_status: 'needs_review',
      provider_status: 'paid',
    });
    await expect(debitCharge()).rejects.toMatchObject({ code: 'RECEBE_PAYMENT_UNRESOLVED' });
  });

  it('estorno externo registrado abre a pendência existente', async () => {
    const created = await debitCharge();
    await confirmTapPayment({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      nsu: 'NSU-REFUND',
      ...receipt,
      actorUserId: USER,
    });
    await reportTapExternalRefund({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      notes: 'Estorno feito no aplicativo InfinitePay',
      actorUserId: USER,
    });
    const txn = getMockSupabaseClient()._state.tables.hub_payment_provider_transactions[0];
    expect(txn.provider_status).toBe('refund_reported');
    expect(
      getMockSupabaseClient()._state.tables.hub_payment_exceptions.some((e) => e.kind === 'external_refund'),
    ).toBe(true);
  });
});
