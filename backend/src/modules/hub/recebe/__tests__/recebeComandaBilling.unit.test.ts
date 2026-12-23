/**
 * Preparação dos recebíveis antes de gerar link ou QR no painel unificado.
 */
jest.mock('../../../../config/supabase', () =>
  require('../../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);

jest.mock('../recebeEntitlements.js', () => ({
  assertRecebeCreateAccess: jest.fn(async () => ({ status: 'active' })),
}));

jest.mock('../../hubFinancialWritePause.js', () => ({
  assertFinancialWritesEnabled: jest.fn(async () => undefined),
}));

jest.mock('../../hubCommissionAccrual.js', () => ({
  assertServiceLinesHaveExecutor: jest.fn(async () => ({ ok: true })),
}));

const settleMock = jest.fn(async (_input: Record<string, unknown>) => ({ receivable_ids: ['rec-new'], payment_ids: [] }));
jest.mock('../../comandaSettlementService.js', () => ({
  settleComanda: settleMock,
  SettlementError: class SettlementError extends Error {
    status = 409;
    code = 'BALANCE_CHANGED';
  },
}));

jest.mock('../../comandaSettlementTypes.js', () => ({
  isComandaSettleV1Enabled: () => true,
}));

const previewMock = jest.fn();
jest.mock('../../comandaSettlementPreview.js', () => ({
  buildComandaSettlementPreview: (...args: unknown[]) => previewMock(...args),
}));

const detailMock = jest.fn();
const groupsMock = jest.fn(async (_opts: unknown) => ({ ok: true, groups: [{ final_amount: 80 }], stockOuts: [] }));
jest.mock('../../hubComandasController.js', () => ({
  getHubComandaDetailPayload: (...args: unknown[]) => detailMock(...args),
  buildSettlementBillGroups: groupsMock,
  postHubComandaCheckout: jest.fn(),
}));

const unresolvedMock = jest.fn(async (_opts: unknown) => undefined);
jest.mock('../recebeSourceOwnership.js', () => ({
  assertNoUnresolvedPaymentForSource: unresolvedMock,
}));

import { configureSupabaseMock } from '../../../../__tests__/helpers/supabaseTestDouble';
import { prepareComandaReceivablesForRecebe } from '../recebeComandaBillingService.js';

const CLINIC = '11111111-1111-4111-8111-111111111101';
const COMANDA = '22222222-2222-4222-8222-222222222201';
const REC_OLD = '33333333-3333-4333-8333-333333333301';
const REC_NEW = '33333333-3333-4333-8333-333333333302';
const INTENT = '77777777-7777-4777-8777-777777777701';

function seed(tables: Record<string, Array<Record<string, unknown>>>) {
  configureSupabaseMock({
    tables: {
      hub_comandas: [{ id: COMANDA, clinic_id: CLINIC, status: 'aberta', unit_id: null }],
      hub_payment_intents: [],
      hub_payment_intent_allocations: [],
      hub_receivables: [],
      ...tables,
    },
  });
}

describe('prepareComandaReceivablesForRecebe', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    unresolvedMock.mockResolvedValue(undefined);
    detailMock.mockResolvedValue({
      comanda: { id: COMANDA, status: 'aberta' },
      open_item_ids: ['item-1'],
      items: [{ id: 'item-1', line_total: 80 }],
    });
    previewMock.mockResolvedValue({
      preview_token: 'token-1',
      balance_due: 80,
      open_item_ids: ['item-1'],
    });
  });

  it('fatura itens ainda não faturados sem registrar pagamento e devolve todos os recebíveis da comanda', async () => {
    seed({
      hub_receivables: [
        { id: REC_OLD, clinic_id: CLINIC, comanda_id: COMANDA, status: 'partially_paid', created_at: '2026-12-01' },
        { id: REC_NEW, clinic_id: CLINIC, comanda_id: COMANDA, status: 'pending', created_at: '2026-12-02' },
        { id: '33333333-3333-4333-8333-333333333399', clinic_id: CLINIC, comanda_id: COMANDA, status: 'paid', created_at: '2026-11-01' },
      ],
    });

    const out = await prepareComandaReceivablesForRecebe({
      clinicId: CLINIC,
      comandaId: COMANDA,
      saleDate: '2026-12-19',
      saleDateReason: 'Venda de ontem',
    });

    expect(settleMock).toHaveBeenCalledTimes(1);
    expect(settleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'bill_only',
        payments: [],
        preserveOpenIntents: true,
        skipFinanceHandoff: true,
        saleDate: '2026-12-19',
        saleDateReason: 'Venda de ontem',
        comandaId: COMANDA,
      }),
    );
    expect(out.receivable_ids).toEqual([REC_OLD, REC_NEW]);
    expect(out.billed).toBe(true);
  });

  it('não fatura de novo quando os recebíveis já existem e não há itens em aberto', async () => {
    detailMock.mockResolvedValue({
      comanda: { id: COMANDA, status: 'aberta' },
      open_item_ids: [],
      items: [],
    });
    seed({
      hub_receivables: [
        { id: REC_OLD, clinic_id: CLINIC, comanda_id: COMANDA, status: 'pending', created_at: '2026-12-01' },
      ],
    });

    const out = await prepareComandaReceivablesForRecebe({ clinicId: CLINIC, comandaId: COMANDA });
    expect(settleMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ receivable_ids: [REC_OLD], billed: false });
  });

  it('mantém os recebíveis da cobrança integrada em aberto e não fatura itens incluídos depois', async () => {
    seed({
      hub_payment_intents: [
        {
          id: INTENT,
          clinic_id: CLINIC,
          source_type: 'comanda',
          source_id: COMANDA,
          channel: 'infinite_tap',
          status: 'open',
          amount_cents: 8000,
          created_at: '2026-12-20',
        },
      ],
      hub_payment_intent_allocations: [
        { intent_id: INTENT, clinic_id: CLINIC, receivable_id: REC_OLD, sort_order: 0 },
      ],
      hub_receivables: [
        { id: REC_OLD, clinic_id: CLINIC, comanda_id: COMANDA, status: 'pending', created_at: '2026-12-01' },
        { id: REC_NEW, clinic_id: CLINIC, comanda_id: COMANDA, status: 'pending', created_at: '2026-12-20' },
      ],
    });

    const out = await prepareComandaReceivablesForRecebe({ clinicId: CLINIC, comandaId: COMANDA });
    expect(settleMock).not.toHaveBeenCalled();
    expect(out.receivable_ids).toEqual([REC_OLD]);
    expect(out.reused_open_intent).toBe(true);
    expect(out.open_intent?.amount_cents).toBe(8000);
  });

  it('repete a mesma chave de idempotência quando a tentativa de faturamento é refeita no mesmo estado', async () => {
    seed({
      hub_receivables: [
        { id: REC_NEW, clinic_id: CLINIC, comanda_id: COMANDA, status: 'pending', created_at: '2026-12-02' },
      ],
    });
    settleMock.mockRejectedValueOnce(Object.assign(new Error('falha do provedor'), { status: 500 }));
    await expect(
      prepareComandaReceivablesForRecebe({ clinicId: CLINIC, comandaId: COMANDA }),
    ).rejects.toThrow('falha do provedor');
    await prepareComandaReceivablesForRecebe({ clinicId: CLINIC, comandaId: COMANDA });
    const keys = settleMock.mock.calls.map((call) => String(call[0].idempotencyKey));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it('não fatura itens novos enquanto a cobrança Mercado Pago expired ainda pode ser paga', async () => {
    seed({
      hub_payment_intents: [
        {
          id: INTENT,
          clinic_id: CLINIC,
          source_type: 'comanda',
          source_id: COMANDA,
          channel: 'checkout_link',
          provider: 'mercadopago',
          status: 'expired',
          amount_cents: 8000,
          created_at: '2026-12-20',
        },
      ],
      hub_payment_intent_allocations: [
        { intent_id: INTENT, clinic_id: CLINIC, receivable_id: REC_OLD, sort_order: 0 },
      ],
      hub_receivables: [
        { id: REC_OLD, clinic_id: CLINIC, comanda_id: COMANDA, status: 'pending', created_at: '2026-12-01' },
        { id: REC_NEW, clinic_id: CLINIC, comanda_id: COMANDA, status: 'pending', created_at: '2026-12-20' },
      ],
    });

    const out = await prepareComandaReceivablesForRecebe({ clinicId: CLINIC, comandaId: COMANDA });
    expect(settleMock).not.toHaveBeenCalled();
    expect(out.receivable_ids).toEqual([REC_OLD]);
    expect(out.reused_open_intent).toBe(true);
  });

  it('recusa preparar nova cobrança enquanto houver pagamento pendente de regularização', async () => {
    seed({});
    unresolvedMock.mockRejectedValue(
      Object.assign(new Error('Há pagamento confirmado pendente de alocação'), {
        status: 409,
        code: 'RECEBE_PAYMENT_UNRESOLVED',
      }),
    );
    await expect(
      prepareComandaReceivablesForRecebe({ clinicId: CLINIC, comandaId: COMANDA }),
    ).rejects.toMatchObject({ code: 'RECEBE_PAYMENT_UNRESOLVED' });
    expect(settleMock).not.toHaveBeenCalled();
  });
});
