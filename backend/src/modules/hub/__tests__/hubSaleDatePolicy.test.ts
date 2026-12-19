import { describe, expect, it } from 'vitest';
import {
  commercialCompetenceYmd,
  commercialPeriodOrFilter,
  resolveCashDisposition,
  resolveSaleDateInput,
  resolveSalePaymentPosting,
  SaleDatePolicyError,
  yesterdayYmdSaoPaulo,
} from '../hubSaleDatePolicy';
import { saleDateBoardLabel } from '../hubFinanceDayBoardManual';

const NOW = new Date('2026-12-19T15:00:00.000-03:00');

describe('hubSaleDatePolicy', () => {
  it('hoje não exige motivo e não grava competência', () => {
    const resolved = resolveSaleDateInput({
      saleDate: '2026-12-19',
      reason: '',
      canAdjustOlder: false,
      now: NOW,
    });
    expect(resolved).toEqual({ saleDate: null, reason: null, isPast: false });
  });

  it('ontem exige motivo e aceita quem vende', () => {
    expect(yesterdayYmdSaoPaulo(NOW)).toBe('2026-12-18');
    const resolved = resolveSaleDateInput({
      saleDate: '2026-12-18',
      reason: 'Esqueceram de lançar',
      canAdjustOlder: false,
      now: NOW,
    });
    expect(resolved.saleDate).toBe('2026-12-18');
    expect(resolved.isPast).toBe(true);
  });

  it('anteontem sem ajuste financeiro é 403', () => {
    expect(() =>
      resolveSaleDateInput({
        saleDate: '2026-12-17',
        reason: 'Venda antiga',
        canAdjustOlder: false,
        now: NOW,
      }),
    ).toThrow(SaleDatePolicyError);
    try {
      resolveSaleDateInput({
        saleDate: '2026-12-17',
        reason: 'Venda antiga',
        canAdjustOlder: false,
        now: NOW,
      });
    } catch (e) {
      expect((e as SaleDatePolicyError).status).toBe(403);
    }
  });

  it('data futura e motivo curto são 400', () => {
    expect(() =>
      resolveSaleDateInput({ saleDate: '2026-12-20', reason: 'abc', canAdjustOlder: true, now: NOW }),
    ).toThrow(/futura/);
    expect(() =>
      resolveSaleDateInput({ saleDate: '2026-12-18', reason: 'ok', canAdjustOlder: false, now: NOW }),
    ).toThrow(/motivo/);
  });

  it('dinheiro retroativo exige destino da gaveta', () => {
    expect(() =>
      resolveCashDisposition({ hasCash: true, saleIsPast: true, disposition: null }),
    ).toThrow(/gaveta/);
    expect(resolveCashDisposition({ hasCash: true, saleIsPast: true, disposition: 'drawer_today' })).toBe(
      'drawer_today',
    );
  });

  it('PIX retroativo usa meio-dia da data da venda; dinheiro na gaveta usa agora', () => {
    const pix = resolveSalePaymentPosting({
      paymentMethod: 'pix',
      saleDate: '2026-12-18',
      reason: 'Esqueceram',
      cashDisposition: null,
      cashSessionId: null,
      nowIso: '2026-12-19T15:00:00.000Z',
    });
    expect(pix.paymentDate).toBe('2026-12-18T12:00:00.000-03:00');
    expect(pix.postingKind).toBe('operational');

    const cashDrawer = resolveSalePaymentPosting({
      paymentMethod: 'cash',
      saleDate: '2026-12-18',
      reason: 'Esqueceram',
      cashDisposition: 'drawer_today',
      cashSessionId: 'sess-1',
      nowIso: '2026-12-19T15:00:00.000Z',
    });
    expect(cashDrawer.paymentDate).toBe('2026-12-19T15:00:00.000Z');
    expect(cashDrawer.cashSessionId).toBe('sess-1');
    expect(cashDrawer.postingKind).toBe('operational');

    const cashClosed = resolveSalePaymentPosting({
      paymentMethod: 'cash',
      saleDate: '2026-12-18',
      reason: 'Esqueceram',
      cashDisposition: 'already_closed',
      cashSessionId: 'sess-1',
    });
    expect(cashClosed.postingKind).toBe('historical_correction');
    expect(cashClosed.cashSessionId).toBeNull();
    expect(cashClosed.paymentDate).toBe('2026-12-18T12:00:00.000-03:00');
  });

  it('competência efetiva prefere competence_date', () => {
    expect(
      commercialCompetenceYmd({
        competence_date: '2026-12-18',
        created_at: '2026-12-19T15:00:00.000Z',
      }),
    ).toBe('2026-12-18');
    expect(commercialCompetenceYmd({ competence_date: null, created_at: '2026-12-19T15:00:00.000Z' })).toBe(
      '2026-12-19',
    );
  });

  it('filtro comercial inclui competência e o lançamento sem competência', () => {
    const filter = commercialPeriodOrFilter(
      '2026-12-18',
      '2026-12-18',
      '2026-12-18T03:00:00.000Z',
      '2026-12-19T02:59:59.999Z',
    );
    expect(filter).toContain('competence_date.gte.2026-12-18');
    expect(filter).toContain('competence_date.is.null');
    expect(filter).toContain('created_at.gte.2026-12-18T03:00:00.000Z');
  });

  it('anteontem com ajuste financeiro passa; checkout de hoje segue sem competência', () => {
    const older = resolveSaleDateInput({
      saleDate: '2026-12-17',
      reason: 'Venda antiga',
      canAdjustOlder: true,
      now: NOW,
    });
    expect(older.saleDate).toBe('2026-12-17');
    const today = resolveSalePaymentPosting({
      paymentMethod: 'cash',
      saleDate: null,
      reason: null,
      cashDisposition: null,
      cashSessionId: 'sess-1',
      nowIso: '2026-12-19T15:00:00.000Z',
    });
    expect(today.paymentDate).toBe('2026-12-19T15:00:00.000Z');
    expect(today.cashSessionId).toBe('sess-1');
    expect(today.postingKind).toBe('operational');
  });

  it('board marca venda lançada depois', () => {
    expect(saleDateBoardLabel('Venda rápida', '2026-12-18', '2026-12-19T15:00:00.000Z')).toBe(
      'Venda rápida · Venda de 18/12/2026 · lançada depois',
    );
  });
});
