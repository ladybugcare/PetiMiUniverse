import { recoverCheckoutAfterPartialFailure } from '../hubCheckoutRollback';

jest.mock('../hubFinanceLedger.js', () => ({
  reversePaymentSoft: jest.fn(async ({ paymentId }: { paymentId: string }) => {
    if (paymentId === 'pay-fail') throw new Error('boom');
    return { ok: true };
  }),
  cancelReceivableAtomic: jest.fn(async ({ receivableId }: { receivableId: string }) => {
    if (receivableId === 'rec-fail') throw new Error('cancel boom');
    return { ok: true, already_cancelled: false };
  }),
}));

describe('recoverCheckoutAfterPartialFailure', () => {
  it('estorna pagamentos e cancela recebíveis sem hard-delete', async () => {
    const { reversePaymentSoft, cancelReceivableAtomic } = jest.requireMock('../hubFinanceLedger.js');
    const out = await recoverCheckoutAfterPartialFailure({
      clinicId: 'c1',
      userId: 'u1',
      receivableIds: ['r1', 'r2'],
      postedPaymentIds: ['p1', 'p2'],
    });
    expect(reversePaymentSoft).toHaveBeenCalledTimes(2);
    expect(cancelReceivableAtomic).toHaveBeenCalledTimes(2);
    expect(cancelReceivableAtomic.mock.calls[0][0].intent).toBe('void_sale');
    expect(cancelReceivableAtomic.mock.calls[0][0].confirmStockReturn).toBe(true);
    expect(out.reversedPayments).toBe(2);
    expect(out.cancelledReceivables).toBe(2);
    expect(out.errors).toEqual([]);
  });

  it('acumula erros sem interromper a recuperação dos demais', async () => {
    const out = await recoverCheckoutAfterPartialFailure({
      clinicId: 'c1',
      userId: null,
      receivableIds: ['rec-fail', 'r-ok'],
      postedPaymentIds: ['pay-fail', 'p-ok'],
    });
    expect(out.reversedPayments).toBe(1);
    expect(out.cancelledReceivables).toBe(1);
    expect(out.errors.length).toBeGreaterThanOrEqual(2);
  });
});
