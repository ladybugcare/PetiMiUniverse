import { canAddExtrasInContext, computeComandaEditScopes } from '../comandaEditScopes';

describe('computeComandaEditScopes', () => {
  it('comanda manual vazia (total 0) permanece editável no caixa', () => {
    expect(
      computeComandaEditScopes(
        { status: 'aberta', total_amount: 0, finance_handoff_at: null },
        true,
        0,
      ),
    ).toEqual({ caixa: true, financeiro: true, locked_reason: null, extras: false });
  });

  it('comanda com valor quitado e operação concluída trava edição', () => {
    expect(
      computeComandaEditScopes(
        { status: 'aberta', total_amount: 150, finance_handoff_at: null },
        true,
        0,
      ),
    ).toEqual({ caixa: false, financeiro: false, locked_reason: 'paid_and_complete', extras: true });
  });

  it('comanda com saldo pendente continua editável mesmo com operação concluída', () => {
    expect(
      computeComandaEditScopes(
        { status: 'aberta', total_amount: 150, finance_handoff_at: null },
        true,
        50,
      ),
    ).toEqual({ caixa: true, financeiro: true, locked_reason: null, extras: false });
  });

  it('após handoff, só financeiro edita', () => {
    expect(
      computeComandaEditScopes(
        { status: 'aberta', total_amount: 80, finance_handoff_at: '2026-09-02T12:00:00.000Z' },
        false,
        80,
      ),
    ).toEqual({ caixa: false, financeiro: true, locked_reason: 'finance_handoff', extras: false });
  });

  it('comanda fechada fica só leitura', () => {
    expect(
      computeComandaEditScopes(
        { status: 'fechada', total_amount: 100, finance_handoff_at: null },
        true,
        0,
      ),
    ).toEqual({ caixa: false, financeiro: false, locked_reason: 'closed', extras: true });
  });

  it('comanda cancelada não permite adicional', () => {
    expect(
      computeComandaEditScopes({ status: 'cancelada', total_amount: 100 }, true, 0).extras,
    ).toBe(false);
  });

  it('adicional no caixa bloqueado após handoff; financeiro permitido', () => {
    const scopes = computeComandaEditScopes(
      { status: 'fechada', total_amount: 100, finance_handoff_at: '2026-09-02T12:00:00.000Z' },
      true,
      0,
    );
    expect(canAddExtrasInContext(scopes, 'caixa', '2026-09-02T12:00:00.000Z')).toBe(false);
    expect(canAddExtrasInContext(scopes, 'financeiro', '2026-09-02T12:00:00.000Z')).toBe(true);
  });
});
