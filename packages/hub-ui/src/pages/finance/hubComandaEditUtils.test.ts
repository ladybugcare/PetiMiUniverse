import { describe, expect, it } from 'vitest';
import type { HubComandaDetailResponse } from '../../api/hubComandaApi';
import type { HubFinanceDayBoardItem } from '../../api/hubFinancialApi';
import {
  canSendToFinanceiroHandoff,
  canCaixaEditOpenComanda,
  canHandoffCarryoverComanda,
  caixaCarryoverNeedsConference,
  formatCaixaCarryoverHint,
  formatCaixaCarryoverSummary,
  sortCaixaCarryoverComandas,
  summarizeCaixaCarryover,
  isCaixaCarryoverPendingComanda,
  isCaixaChargeablePendingComanda,
  isCaixaOwnedDayBoardItem,
  resolveCaixaCarryoverConferenceKind,
  resolveComandaOperationalHref,
  caixaCarryoverConferenceLabel,
  isOriginOperationallyComplete,
  resolveComandaCheckoutCTA,
  resolveDayBoardCheckoutLabel,
  resolveSendToFinanceiroConfirmMessage,
} from './hubComandaEditUtils';

function comandaInput(
  partial: Partial<Pick<HubComandaDetailResponse, 'open_item_ids' | 'active_receivable_ids' | 'balance_due' | 'edit_scopes'>>,
): Pick<HubComandaDetailResponse, 'open_item_ids' | 'active_receivable_ids' | 'balance_due' | 'edit_scopes'> {
  return {
    open_item_ids: [],
    active_receivable_ids: [],
    balance_due: 0,
    edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
    ...partial,
  };
}

function dayBoardItem(partial: Partial<HubFinanceDayBoardItem['billing']>): HubFinanceDayBoardItem {
  return {
    origin_type: 'appointment',
    origin_id: 'appt-1',
    origin_label: 'Consulta',
    starts_at: null,
    guardian_id: null,
    guardian: null,
    pet_id: null,
    pet: null,
    operational_status: 'done',
    estimated_amount: 100,
    services: [],
    billing: {
      comanda_id: 'cmd-1',
      comanda_status: 'aberta',
      has_receivable: false,
      receivable_status: null,
      ...partial,
    },
  };
}

describe('isOriginOperationallyComplete', () => {
  it('boarding_reservation exige checked_out', () => {
    expect(isOriginOperationallyComplete('boarding_reservation', 'checked_out')).toBe(true);
    expect(isOriginOperationallyComplete('boarding_reservation', 'checked_in')).toBe(false);
    expect(isOriginOperationallyComplete('boarding_reservation', 'reserved')).toBe(false);
  });

  it('grooming_session exige closed', () => {
    expect(isOriginOperationallyComplete('grooming_session', 'closed')).toBe(true);
    expect(isOriginOperationallyComplete('grooming_session', 'ready')).toBe(false);
  });
});

describe('resolveComandaCheckoutCTA', () => {
  it('financeiro com itens em aberto abre drawer de faturamento', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({ open_item_ids: ['item-a'], balance_due: 50 }),
      ),
    ).toEqual({ kind: 'checkout_drawer', label: 'Faturar itens' });
  });

  it('financeiro só com recebível pendente abre drawer de settle (Receber saldo)', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({
          open_item_ids: [],
          active_receivable_ids: ['recv-1'],
          balance_due: 80,
        }),
      ),
    ).toEqual({ kind: 'checkout_drawer', label: 'Receber saldo' });
  });

  it('financeiro com recebível ativo + itens abertos usa Receber saldo', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({
          open_item_ids: ['extra-desembolo'],
          active_receivable_ids: ['recv-banho'],
          balance_due: 270,
        }),
      ),
    ).toEqual({ kind: 'checkout_drawer', label: 'Receber saldo' });
  });

  it('financeiro com recebível + itens abertos e saldo zero encerra cobertura', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({
          open_item_ids: ['extra-pacote'],
          active_receivable_ids: ['recv-banho'],
          balance_due: 0,
        }),
      ),
    ).toEqual({ kind: 'checkout_drawer', label: 'Encerrar (cobertura)' });
  });

  it('financeiro com recebível quitado abre drawer Ver cobrança', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({
          open_item_ids: [],
          active_receivable_ids: ['recv-1'],
          balance_due: 0,
        }),
      ),
    ).toEqual({ kind: 'receivable_drawer', label: 'Ver cobrança' });
  });

  it('caixa com saldo abre drawer Cobrar', () => {
    expect(
      resolveComandaCheckoutCTA('caixa', comandaInput({ balance_due: 120 })),
    ).toEqual({ kind: 'checkout_drawer', label: 'Cobrar' });
  });

  it('caixa com itens abertos e saldo zero abre Encerrar (cobertura)', () => {
    expect(
      resolveComandaCheckoutCTA(
        'caixa',
        comandaInput({ open_item_ids: ['item-pkg'], balance_due: 0 }),
      ),
    ).toEqual({ kind: 'checkout_drawer', label: 'Encerrar (cobertura)' });
  });

  it('caixa sem itens e saldo zero não exibe CTA', () => {
    expect(
      resolveComandaCheckoutCTA('caixa', comandaInput({ open_item_ids: [], balance_due: 0 })),
    ).toEqual({ kind: 'none' });
  });

  it('financeiro quitada não exibe CTA', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({ balance_due: 0, open_item_ids: [], active_receivable_ids: [] }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('respeita edit_scopes.financeiro sem recebível ativo', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({
          open_item_ids: ['item-a'],
          balance_due: 50,
          active_receivable_ids: [],
          edit_scopes: { caixa: false, financeiro: false, locked_reason: 'paid_and_complete' },
        }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('financeiro quitada ainda oferece Ver cobrança para devolução/estorno', () => {
    expect(
      resolveComandaCheckoutCTA(
        'financeiro',
        comandaInput({
          open_item_ids: [],
          balance_due: 0,
          active_receivable_ids: ['recv-1'],
          edit_scopes: { caixa: false, financeiro: false, locked_reason: 'paid_and_complete' },
        }),
      ),
    ).toEqual({ kind: 'receivable_drawer', label: 'Ver cobrança' });
  });
});

describe('resolveDayBoardCheckoutLabel', () => {
  it('financeiro com comanda + recebível pendente usa Receber saldo (settle)', () => {
    expect(
      resolveDayBoardCheckoutLabel(
        'financeiro',
        dayBoardItem({
          has_receivable: true,
          receivable_status: 'pending',
          active_receivable_id: 'recv-1',
        }),
      ),
    ).toBe('Receber saldo');
  });

  it('financeiro com recebível pago mas comanda_balance_due > 0 usa Receber saldo', () => {
    expect(
      resolveDayBoardCheckoutLabel(
        'financeiro',
        dayBoardItem({
          has_receivable: true,
          receivable_status: 'paid',
          active_receivable_id: 'recv-1',
          unbilled_amount: 30,
          comanda_balance_due: 30,
        }),
      ),
    ).toBe('Receber saldo');
  });

  it('financeiro com recebível direto (sem comanda) permite Registrar pagamento', () => {
    expect(
      resolveDayBoardCheckoutLabel(
        'financeiro',
        dayBoardItem({
          comanda_id: null,
          comanda_status: null,
          has_receivable: true,
          receivable_status: 'pending',
          active_receivable_id: 'recv-grooming',
        }),
      ),
    ).toBe('Registrar pagamento');
  });

  it('financeiro sem recebível usa Faturar itens', () => {
    expect(resolveDayBoardCheckoutLabel('financeiro', dayBoardItem({ has_receivable: false }))).toBe(
      'Faturar itens',
    );
  });

  it('caixa usa Receber', () => {
    expect(resolveDayBoardCheckoutLabel('caixa', dayBoardItem({ has_receivable: false }))).toBe('Receber');
  });
});

describe('canSendToFinanceiroHandoff', () => {
  it('permite handoff com saldo em recebível parcial', () => {
    expect(
      canSendToFinanceiroHandoff({
        open_item_ids: [],
        active_receivable_ids: ['recv-1'],
        balance_due: 100,
        finance_handoff_at: null,
      }),
    ).toBe(true);
  });

  it('bloqueia após finance_handoff_at', () => {
    expect(
      canSendToFinanceiroHandoff({
        open_item_ids: [],
        active_receivable_ids: ['recv-1'],
        balance_due: 100,
        finance_handoff_at: '2026-07-06T12:00:00.000Z',
      }),
    ).toBe(false);
  });
});

describe('isCaixaOwnedDayBoardItem', () => {
  it('exclui item já enviado ao financeiro', () => {
    expect(
      isCaixaOwnedDayBoardItem(
        dayBoardItem({ finance_handoff_at: '2026-09-04T12:00:00.000Z', receivable_status: 'pending' }),
      ),
    ).toBe(false);
  });

  it('mantém item ainda no caixa', () => {
    expect(isCaixaOwnedDayBoardItem(dayBoardItem({ finance_handoff_at: null }))).toBe(true);
  });
});

describe('canCaixaEditOpenComanda / isCaixaChargeablePendingComanda', () => {
  it('não trata fantasma zerada como pendência mesmo com edit_scopes.caixa', () => {
    const ghost = {
      status: 'aberta',
      finance_handoff_at: null,
      total_amount: 0,
      paid_total: 0,
      balance_due: 0,
      edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
    };
    expect(canCaixaEditOpenComanda(ghost)).toBe(false);
    expect(isCaixaChargeablePendingComanda(ghost)).toBe(false);
  });

  it('mantém cobertura de pacote editável quando ainda há itens abertos', () => {
    expect(
      canCaixaEditOpenComanda({
        status: 'aberta',
        finance_handoff_at: null,
        balance_due: 0,
        open_item_ids: ['item-pkg'],
        edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
      }),
    ).toBe(true);
    expect(
      isCaixaChargeablePendingComanda({
        status: 'aberta',
        finance_handoff_at: null,
        balance_due: 0,
        open_item_ids: ['item-pkg'],
        edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
      }),
    ).toBe(false);
  });

  it('conta comanda com saldo como pendência cobrável', () => {
    expect(
      isCaixaChargeablePendingComanda({
        status: 'aberta',
        finance_handoff_at: null,
        balance_due: 5500,
        edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
      }),
    ).toBe(true);
  });
});

describe('isCaixaCarryoverPendingComanda', () => {
  it('mantém comanda aberta de dia anterior sem handoff', () => {
    expect(
      isCaixaCarryoverPendingComanda(
        {
          status: 'aberta',
          opened_at: '2026-09-04T10:00:00.000Z',
          finance_handoff_at: null,
          total_amount: 80,
          paid_total: 0,
          balance_due: 80,
        },
        '2026-09-05',
      ),
    ).toBe(true);
  });

  it('exclui comanda já enviada ao financeiro', () => {
    expect(
      isCaixaCarryoverPendingComanda(
        {
          status: 'aberta',
          opened_at: '2026-09-04T10:00:00.000Z',
          finance_handoff_at: '2026-09-04T20:00:00.000Z',
          edit_scopes: { caixa: false, financeiro: true, locked_reason: 'finance_handoff' },
        },
        '2026-09-05',
      ),
    ).toBe(false);
  });

  it('exclui comanda aberta no mesmo dia', () => {
    expect(
      isCaixaCarryoverPendingComanda(
        {
          status: 'aberta',
          opened_at: '2026-09-05T09:00:00.000Z',
          finance_handoff_at: null,
          total_amount: 80,
          paid_total: 0,
          balance_due: 80,
        },
        '2026-09-05',
      ),
    ).toBe(false);
  });

  it('exclui venda estornada/reembolsada sem saldo a cobrar', () => {
    expect(
      isCaixaCarryoverPendingComanda(
        {
          status: 'aberta',
          opened_at: '2026-09-04T10:00:00.000Z',
          finance_handoff_at: null,
          total_amount: 20,
          paid_total: 0,
          balance_due: 0,
          edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
        },
        '2026-09-05',
      ),
    ).toBe(false);
  });

  it('opened_at 2026-12-19T00:06:59Z ainda é 18/12 em São Paulo', () => {
    expect(
      isCaixaCarryoverPendingComanda(
        {
          id: 'hosp-5500',
          status: 'aberta',
          opened_at: '2026-12-19T00:06:59.000Z',
          finance_handoff_at: null,
          total_amount: 5500,
          paid_total: 0,
          balance_due: 5500,
        },
        '2026-12-19',
      ),
    ).toBe(true);
    expect(
      isCaixaCarryoverPendingComanda(
        {
          id: 'hosp-5500',
          status: 'aberta',
          opened_at: '2026-12-19T00:06:59.000Z',
          finance_handoff_at: null,
          total_amount: 5500,
          paid_total: 0,
          balance_due: 5500,
        },
        '2026-12-18',
      ),
    ).toBe(false);
  });

  it('inclui comanda cobrável de hoje fora do day board', () => {
    expect(
      isCaixaCarryoverPendingComanda(
        {
          id: 'c-today',
          status: 'aberta',
          opened_at: '2026-09-05T09:00:00.000Z',
          finance_handoff_at: null,
          total_amount: 80,
          paid_total: 0,
          balance_due: 80,
        },
        '2026-09-05',
        { dayBoardComandaIds: new Set(['other']) },
      ),
    ).toBe(true);
    expect(
      isCaixaCarryoverPendingComanda(
        {
          id: 'c-today',
          status: 'aberta',
          opened_at: '2026-09-05T09:00:00.000Z',
          finance_handoff_at: null,
          total_amount: 80,
          paid_total: 0,
          balance_due: 80,
        },
        '2026-09-05',
        { dayBoardComandaIds: new Set(['c-today']) },
      ),
    ).toBe(false);
  });
});

describe('resolveCaixaCarryoverConferenceKind', () => {
  it('separa operação incompleta de pronta', () => {
    expect(resolveCaixaCarryoverConferenceKind({ operational_complete: false })).toBe(
      'operational_incomplete',
    );
    expect(resolveCaixaCarryoverConferenceKind({ operational_complete: true })).toBe('ready');
    expect(
      resolveCaixaCarryoverConferenceKind({
        operational_complete: true,
        handoff_block_code: 'COMMISSION_EXECUTOR_REQUIRED',
      }),
    ).toBe('needs_executor');
    expect(caixaCarryoverConferenceLabel('ready')).toBe('Pronta para cobrança');
  });

  it('origem cancelada tem prioridade sobre operação incompleta', () => {
    expect(
      resolveCaixaCarryoverConferenceKind({
        operational_complete: false,
        handoff_block_code: 'ORIGIN_CANCELLED',
      }),
    ).toBe('origin_cancelled');
    expect(caixaCarryoverConferenceLabel('origin_cancelled')).toBe('Atendimento cancelado');
  });

  it('monta deep link operacional', () => {
    expect(resolveComandaOperationalHref({ origin_type: 'encounter', origin_id: 'enc-1' })).toBe(
      '/hub/clinica/atendimentos/enc-1',
    );
    expect(
      resolveComandaOperationalHref({ origin_type: 'grooming_session', origin_id: 'gs-1' }),
    ).toBe('/hub/banho-tosa?session=gs-1');
    expect(
      resolveComandaOperationalHref({
        origin_type: 'appointment',
        origin_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        opened_at: '2026-11-26T15:00:00.000Z',
      }),
    ).toBe(
      '/hub/appointments?appointment_id=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee&date=2026-11-26',
    );
    expect(
      resolveComandaOperationalHref(
        {
          origin_type: 'appointment',
          origin_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          opened_at: '2026-11-26T15:00:00.000Z',
        },
        { markExecution: true },
      ),
    ).toContain('mark_execution=1');
  });

  it('só permite lote quando pronta', () => {
    expect(
      canHandoffCarryoverComanda({
        status: 'aberta',
        finance_handoff_at: null,
        balance_due: 80,
        operational_complete: true,
        edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
      }),
    ).toBe(true);
    expect(
      canHandoffCarryoverComanda({
        status: 'aberta',
        finance_handoff_at: null,
        balance_due: 80,
        operational_complete: false,
        edit_scopes: { caixa: true, financeiro: true, locked_reason: null },
      }),
    ).toBe(false);
  });

  it('conferência obrigatória ignora falta de executor', () => {
    expect(caixaCarryoverNeedsConference('origin_cancelled')).toBe(true);
    expect(caixaCarryoverNeedsConference('operational_incomplete')).toBe(true);
    expect(caixaCarryoverNeedsConference('needs_executor')).toBe(false);
    expect(caixaCarryoverNeedsConference('ready')).toBe(false);
  });

  it('resume leftover e omite executor quando não há bloqueio de comissão', () => {
    const withoutExecutor = summarizeCaixaCarryover([
      { operational_complete: true },
      { operational_complete: false },
    ]);
    expect(withoutExecutor).toEqual({
      total: 2,
      ready: 1,
      operationalIncomplete: 1,
      originCancelled: 0,
      needsExecutor: 0,
    });
    expect(formatCaixaCarryoverSummary(withoutExecutor)).toBe(
      '2 fora do painel · 1 para cobrar · 1 operação incompleta',
    );
    expect(formatCaixaCarryoverHint(withoutExecutor)).toBe(
      'Pode cobrar agora. Operação incompleta e cancelamento pedem conferência. As prontas podem ir ao financeiro.',
    );
    expect(formatCaixaCarryoverHint(withoutExecutor)).not.toMatch(/executor/i);

    const withExecutor = summarizeCaixaCarryover([
      { operational_complete: true, handoff_block_code: 'COMMISSION_EXECUTOR_REQUIRED' },
      { operational_complete: true, handoff_block_code: 'COMMISSION_EXECUTOR_REQUIRED' },
    ]);
    expect(formatCaixaCarryoverSummary(withExecutor)).toBe(
      '2 fora do painel · 2 sem executor',
    );
    expect(formatCaixaCarryoverHint(withExecutor)).toMatch(/quem executou/i);
  });

  it('ordena leftover com conferência primeiro e executor por último', () => {
    const sorted = sortCaixaCarryoverComandas([
      { id: 'exec', operational_complete: true, handoff_block_code: 'COMMISSION_EXECUTOR_REQUIRED' },
      { id: 'ready', operational_complete: true },
      { id: 'cancel', operational_complete: true, handoff_block_code: 'ORIGIN_CANCELLED' },
      { id: 'ops', operational_complete: false },
    ]);
    expect(sorted.map((c) => c.id)).toEqual(['cancel', 'ops', 'ready', 'exec']);
  });
});

describe('resolveSendToFinanceiroConfirmMessage', () => {
  it('mensagem específica para saldo restante após parcial', () => {
    expect(
      resolveSendToFinanceiroConfirmMessage({
        open_item_ids: [],
        active_receivable_ids: ['recv-1'],
        balance_due: 100,
      }),
    ).toContain('saldo restante');
  });

  it('mensagem padrão com itens em aberto', () => {
    expect(
      resolveSendToFinanceiroConfirmMessage({
        open_item_ids: ['item-a'],
        active_receivable_ids: [],
        balance_due: 190,
      }),
    ).toContain('recebíveis pendentes');
  });
});
