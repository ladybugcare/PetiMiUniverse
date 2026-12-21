import { resolveRecebeIntentPaymentState } from '../recebeIntentService';

const intentId = '11111111-1111-4111-8111-111111111111';

describe('situação do pagamento do link persistida no Hub', () => {
  it('informa pendente quando o link está aberto e não há transação', () => {
    expect(resolveRecebeIntentPaymentState({ id: intentId, status: 'open' }, [])).toBe('pending');
  });

  it('informa pago quando a transação do link foi recebida e alocada, mesmo com o intent expirado', () => {
    expect(
      resolveRecebeIntentPaymentState(
        { id: intentId, status: 'expired' },
        [{ intent_id: intentId, provider_status: 'paid', accounting_status: 'allocated' }],
      ),
    ).toBe('paid');
  });

  it('informa pago quando o intent InfiniteTap está completed', () => {
    expect(resolveRecebeIntentPaymentState({ id: intentId, status: 'completed' }, [])).toBe('paid');
  });

  it('separa pagamento recebido sem lançamento e pagamento em revisão', () => {
    expect(
      resolveRecebeIntentPaymentState(
        { id: intentId, status: 'open' },
        [{ intent_id: intentId, provider_status: 'paid', accounting_status: 'unallocated' }],
      ),
    ).toBe('received_unallocated');
    expect(
      resolveRecebeIntentPaymentState(
        { id: intentId, status: 'open' },
        [{ intent_id: intentId, provider_status: 'paid', accounting_status: 'needs_review' }],
      ),
    ).toBe('needs_review');
  });

  it('informa estorno externo registrado', () => {
    expect(
      resolveRecebeIntentPaymentState(
        { id: intentId, status: 'expired' },
        [{ intent_id: intentId, provider_status: 'refund_reported', accounting_status: 'allocated' }],
      ),
    ).toBe('refund_reported');
  });

  it('ignora transação de outro intent', () => {
    expect(
      resolveRecebeIntentPaymentState(
        { id: intentId, status: 'open' },
        [
          {
            intent_id: '22222222-2222-4222-8222-222222222222',
            provider_status: 'paid',
            accounting_status: 'allocated',
          },
        ],
      ),
    ).toBe('pending');
  });
});
