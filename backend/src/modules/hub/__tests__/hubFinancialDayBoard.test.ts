import {
  aggregateReceivableStatus,
  hasFinanceiroChargeableAmount,
  isDayBoardOperationallyComplete,
  isDayBoardPaidAndComplete,
  matchesFinanceiroDayBoardScope,
  matchesPaidDayBoardScope,
  pickActiveReceivableId,
} from '../hubFinancialDayBoard';

describe('hubFinancialDayBoard', () => {
  describe('isDayBoardOperationallyComplete', () => {
    it('boarding_reservation checked_out é operacionalmente completo', () => {
      expect(isDayBoardOperationallyComplete('boarding_reservation', 'checked_out')).toBe(true);
    });

    it('boarding_reservation checked_in não é completo', () => {
      expect(isDayBoardOperationallyComplete('boarding_reservation', 'checked_in')).toBe(false);
    });

    it('appointment done é completo', () => {
      expect(isDayBoardOperationallyComplete('appointment', 'done')).toBe(true);
    });

    it('grooming_session closed é completo', () => {
      expect(isDayBoardOperationallyComplete('grooming_session', 'closed')).toBe(true);
    });

    it('grooming_session ready (Pronto) é completo', () => {
      expect(isDayBoardOperationallyComplete('grooming_session', 'ready')).toBe(true);
    });

    it('grooming_session in_service não é completo', () => {
      expect(isDayBoardOperationallyComplete('grooming_session', 'in_service')).toBe(false);
    });
  });

  describe('matchesFinanceiroDayBoardScope', () => {
    it('inclui com finance_handoff_at', () => {
      expect(
        matchesFinanceiroDayBoardScope({
          comanda_id: 'c1',
          comanda_status: 'fechada',
          has_receivable: true,
          receivable_status: 'pending',
          finance_handoff_at: '2026-06-04T12:00:00.000Z',
          active_receivable_id: 'r1',
        due_date: null,
        })
      ).toBe(true);
    });

    it('inclui recebível pendente', () => {
      expect(
        matchesFinanceiroDayBoardScope({
          comanda_id: 'c1',
          comanda_status: 'fechada',
          has_receivable: true,
          receivable_status: 'pending',
          finance_handoff_at: null,
          active_receivable_id: 'r1',
        due_date: null,
        })
      ).toBe(true);
    });

    it('exclui sem handoff nem recebível pendente', () => {
      expect(
        matchesFinanceiroDayBoardScope({
          comanda_id: null,
          comanda_status: null,
          has_receivable: false,
          receivable_status: null,
          finance_handoff_at: null,
          active_receivable_id: null,
        due_date: null,
        })
      ).toBe(false);
    });

    it('exclui recebível reembolsado mesmo com handoff', () => {
      expect(
        matchesFinanceiroDayBoardScope({
          comanda_id: 'c1',
          comanda_status: 'fechada',
          has_receivable: true,
          receivable_status: 'refunded',
          finance_handoff_at: '2026-06-04T12:00:00.000Z',
          active_receivable_id: 'r1',
          due_date: null,
        }),
      ).toBe(false);
    });
  });

  describe('matchesPaidDayBoardScope', () => {
    const billing = (receivable_status: 'paid' | 'pending' | 'refunded' | null, active_receivable_id: string | null) => ({
      comanda_id: 'c1',
      comanda_status: 'fechada',
      has_receivable: Boolean(active_receivable_id),
      receivable_status,
      finance_handoff_at: null,
      active_receivable_id,
      due_date: null,
    });

    it('inclui recebível pago com recebível ativo (gestão de cobrança)', () => {
      expect(matchesPaidDayBoardScope(billing('paid', 'r1'))).toBe(true);
    });

    it('exclui pendente, estornado e pago sem recebível ativo', () => {
      expect(matchesPaidDayBoardScope(billing('pending', 'r1'))).toBe(false);
      expect(matchesPaidDayBoardScope(billing('refunded', 'r1'))).toBe(false);
      expect(matchesPaidDayBoardScope(billing('paid', null))).toBe(false);
    });
  });

  describe('hasFinanceiroChargeableAmount', () => {
    it('exclui recebível pendente com valor zerado', () => {
      expect(
        hasFinanceiroChargeableAmount({
          estimated_amount: 0,
          billing: {
            comanda_id: 'c1',
            comanda_status: 'fechada',
            has_receivable: true,
            receivable_status: 'pending',
            finance_handoff_at: null,
            active_receivable_id: 'r1',
            due_date: null,
            receivable_amount: 0,
          },
        })
      ).toBe(false);
    });

    it('inclui recebível pendente com valor', () => {
      expect(
        hasFinanceiroChargeableAmount({
          estimated_amount: 0,
          billing: {
            comanda_id: 'c1',
            comanda_status: 'fechada',
            has_receivable: true,
            receivable_status: 'pending',
            finance_handoff_at: null,
            active_receivable_id: 'r1',
            due_date: null,
            receivable_amount: 50,
          },
        })
      ).toBe(true);
    });
  });

  describe('hasFinanceiroChargeableAmount com comanda_balance_due', () => {
    const base = {
      comanda_id: 'c1',
      comanda_status: 'aberta',
      has_receivable: true,
      receivable_status: 'paid' as const,
      finance_handoff_at: null,
      active_receivable_id: 'r1',
      due_date: null,
      receivable_amount: 0,
    };

    it('inclui quando comanda_balance_due > 0 mesmo com recebível pago/zerado', () => {
      expect(
        hasFinanceiroChargeableAmount({
          estimated_amount: 0,
          billing: { ...base, comanda_balance_due: 25 },
        }),
      ).toBe(true);
    });

    it('exclui quando comanda_balance_due = 0 mesmo com estimativa > 0', () => {
      expect(
        hasFinanceiroChargeableAmount({
          estimated_amount: 100,
          billing: { ...base, comanda_balance_due: 0 },
        }),
      ).toBe(false);
    });
  });

  describe('aggregateReceivableStatus', () => {
    it('pending tem prioridade', () => {
      expect(aggregateReceivableStatus(['paid', 'pending'])).toBe('pending');
    });

    it('partially_paid quando não há pending', () => {
      expect(aggregateReceivableStatus(['paid', 'partially_paid'])).toBe('partially_paid');
    });

    it('paid quando todos pagos', () => {
      expect(aggregateReceivableStatus(['paid', 'paid'])).toBe('paid');
    });

    it('null quando vazio', () => {
      expect(aggregateReceivableStatus([])).toBeNull();
    });

    it('refunded quando só há estornos', () => {
      expect(aggregateReceivableStatus(['refunded', 'cancelled'])).toBe('refunded');
    });
  });

  describe('pickActiveReceivableId', () => {
    it('prioriza pending', () => {
      expect(
        pickActiveReceivableId([
          { id: 'paid-1', status: 'paid' },
          { id: 'pending-1', status: 'pending' },
        ])
      ).toBe('pending-1');
    });
  });

  describe('isDayBoardPaidAndComplete', () => {
    it('true quando pago e operação completa', () => {
      expect(isDayBoardPaidAndComplete('boarding_reservation', 'checked_out', 'paid')).toBe(true);
    });

    it('false quando pendente', () => {
      expect(isDayBoardPaidAndComplete('boarding_reservation', 'checked_out', 'pending')).toBe(false);
    });

    it('true quando reembolsado e operação completa', () => {
      expect(isDayBoardPaidAndComplete('manual', 'closed', 'refunded')).toBe(true);
    });
  });
});
