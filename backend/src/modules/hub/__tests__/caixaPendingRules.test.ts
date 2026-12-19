import {
  formatLeftoverChargeableHandoffNote,
  isOpenComandaPendingCaixaCount,
  resolveOrphanHandoffAction,
  shouldHealStaleEmptyZeroComanda,
} from '../caixaPendingRules';

describe('isOpenComandaPendingCaixaCount', () => {
  it('não conta fantasma zerada', () => {
    expect(
      isOpenComandaPendingCaixaCount({
        status: 'aberta',
        finance_handoff_at: null,
        balance_due: 0,
        scopesCaixa: true,
      }),
    ).toBe(false);
  });

  it('conta comanda cobrável R$ 5.500', () => {
    expect(
      isOpenComandaPendingCaixaCount({
        status: 'aberta',
        finance_handoff_at: null,
        balance_due: 5500,
        scopesCaixa: true,
      }),
    ).toBe(true);
  });
});

describe('shouldHealStaleEmptyZeroComanda', () => {
  it('cura comanda manual vazia de dia anterior', () => {
    expect(
      shouldHealStaleEmptyZeroComanda({
        status: 'aberta',
        origin_type: 'manual',
        total_amount: 0,
        itemCount: 0,
        activeReceivableCount: 0,
        opened_at: '2026-12-17T15:00:00.000Z',
        todayYmd: '2026-12-18',
      }),
    ).toBe(true);
  });

  it('não cura venda rápida vazia aberta no mesmo dia', () => {
    expect(
      shouldHealStaleEmptyZeroComanda({
        status: 'aberta',
        origin_type: 'manual',
        total_amount: 0,
        itemCount: 0,
        activeReceivableCount: 0,
        opened_at: '2026-12-18T15:00:00.000Z',
        todayYmd: '2026-12-18',
      }),
    ).toBe(false);
  });

  it('cura fantasma com itens zerados e sem recebível', () => {
    expect(
      shouldHealStaleEmptyZeroComanda({
        status: 'aberta',
        origin_type: 'manual',
        total_amount: 0,
        itemCount: 2,
        chargeableItemCount: 0,
        activeReceivableCount: 0,
        opened_at: '2026-12-16T12:00:00.000Z',
        todayYmd: '2026-12-18',
      }),
    ).toBe(true);
  });
});

describe('resolveOrphanHandoffAction', () => {
  it('devolve ao caixa após cancelamento reissue sem recebível ativo', () => {
    expect(
      resolveOrphanHandoffAction({
        status: 'aberta',
        finance_handoff_at: '2026-12-18T12:00:00.000Z',
        chargeableReceivableCount: 0,
        receivableCount: 1,
        hasReissueCancel: true,
      }),
    ).toBe('release_to_caixa');
  });

  it('anula quando a venda já acabou e não há recebível ativo', () => {
    expect(
      resolveOrphanHandoffAction({
        status: 'aberta',
        finance_handoff_at: '2026-12-18T12:00:00.000Z',
        chargeableReceivableCount: 0,
        receivableCount: 1,
        hasReissueCancel: false,
      }),
    ).toBe('void_sale');
  });

  it('mantém handoff enquanto houver recebível cobrável', () => {
    expect(
      resolveOrphanHandoffAction({
        status: 'aberta',
        finance_handoff_at: '2026-12-18T12:00:00.000Z',
        chargeableReceivableCount: 1,
        receivableCount: 1,
        hasReissueCancel: false,
      }),
    ).toBe('none');
  });
});

describe('formatLeftoverChargeableHandoffNote', () => {
  it('registra comandas cobráveis que o handoff não enviou', () => {
    expect(
      formatLeftoverChargeableHandoffNote({
        count: 1,
        total: 5500,
        ids: ['6375cf2e-aaaa-bbbb-cccc-ddddeeeeffff'],
      }),
    ).toMatch(/1 comanda cobrável permaneceu aberta/);
  });
});
