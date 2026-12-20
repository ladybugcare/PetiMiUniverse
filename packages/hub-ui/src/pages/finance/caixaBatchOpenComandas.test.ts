import { describe, expect, it, vi } from 'vitest';
import type { HubFinanceDayBoardItem } from '../../api/hubFinancialApi';
import type { HubComandaDetailResponse } from '../../api/hubComandaApi';
import { isDayBoardBatchSelectable } from './batchChargeItems';
import {
  dedupeBatchChargeItems,
  isCaixaDayBoardBatchSelectable,
  isCaixaUnopenedComandaSelectable,
  mapWithConcurrency,
  openUnopenedDayBoardComandas,
} from './caixaBatchOpenComandas';

function board(
  partial: Partial<HubFinanceDayBoardItem> & Pick<HubFinanceDayBoardItem, 'origin_id'>,
): HubFinanceDayBoardItem {
  return {
    origin_type: 'appointment',
    origin_label: 'Agenda',
    starts_at: null,
    guardian_id: 'g1',
    guardian: { id: 'g1', full_name: 'Tutor' },
    pet_id: 'p1',
    pet: { id: 'p1', name: 'Pet' },
    operational_status: 'confirmed',
    estimated_amount: 80,
    services: [{ name: 'Consulta', amount: 80 }],
    billing: {
      comanda_id: null,
      comanda_status: null,
      has_receivable: false,
      receivable_status: null,
    },
    ...partial,
  };
}

function detail(id: string, balance = 80, status = 'aberta'): HubComandaDetailResponse {
  return {
    comanda: { id, status, total_amount: balance, guardian_id: 'g1' },
    items: [],
    open_item_ids: [],
    invoiced_item_ids: [],
    balance_due: balance,
  };
}

describe('seleção do caixa sem comanda', () => {
  it('permite selecionar atendimento sem comanda, que o lote antigo ignorava', () => {
    const item = board({ origin_id: 'a1' });
    expect(isDayBoardBatchSelectable(item)).toBe(false);
    expect(isCaixaUnopenedComandaSelectable(item)).toBe(true);
    expect(isCaixaDayBoardBatchSelectable(item)).toBe(true);
  });

  it('mantém a seleção de comanda aberta', () => {
    const item = board({
      origin_id: 'a2',
      billing: {
        comanda_id: 'c2',
        comanda_status: 'aberta',
        has_receivable: false,
        receivable_status: null,
      },
    });
    expect(isCaixaDayBoardBatchSelectable(item)).toBe(true);
    expect(isCaixaUnopenedComandaSelectable(item)).toBe(false);
  });

  it('não seleciona série com fatura mensal pendente, cancelamento ou falta', () => {
    expect(
      isCaixaUnopenedComandaSelectable(board({ origin_id: 's1', coverage_kind: 'series_pending' })),
    ).toBe(false);
    expect(
      isCaixaUnopenedComandaSelectable(board({ origin_id: 'c1', operational_status: 'cancelled' })),
    ).toBe(false);
    expect(
      isCaixaUnopenedComandaSelectable(board({ origin_id: 'n1', operational_status: 'no_show' })),
    ).toBe(false);
  });

  it('não seleciona internação sem origem de cobrança', () => {
    expect(
      isCaixaUnopenedComandaSelectable(board({ origin_id: 'h1', origin_type: 'hospitalization' })),
    ).toBe(false);
  });

  it('não seleciona recebível já encerrado', () => {
    expect(
      isCaixaUnopenedComandaSelectable(
        board({
          origin_id: 'p1',
          billing: {
            comanda_id: null,
            comanda_status: null,
            has_receivable: true,
            receivable_status: 'paid',
          },
        }),
      ),
    ).toBe(false);
  });
});

describe('openUnopenedDayBoardComandas', () => {
  it('abre as comandas e devolve os itens do lote com o saldo retornado', async () => {
    const open = vi.fn(async (origin: { origin_id: string }) => detail(`c-${origin.origin_id}`, 45));
    const result = await openUnopenedDayBoardComandas(
      [board({ origin_id: 'a1' }), board({ origin_id: 'a2' })],
      open,
    );
    expect(open).toHaveBeenCalledTimes(2);
    expect(result.failures).toHaveLength(0);
    expect(result.opened.map((row) => row.batch.comandaId)).toEqual(['c-a1', 'c-a2']);
    expect(result.opened[0].batch.amount).toBe(45);
  });

  it('registra falha de uma linha e mantém as demais abertas', async () => {
    const open = vi.fn(async (origin: { origin_id: string }) => {
      if (origin.origin_id === 'bad') throw new Error('Não é possível abrir a comanda sem tutor responsável.');
      return detail(`c-${origin.origin_id}`);
    });
    const result = await openUnopenedDayBoardComandas(
      [board({ origin_id: 'ok' }), board({ origin_id: 'bad' })],
      open,
    );
    expect(result.opened).toHaveLength(1);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0].message).toMatch(/tutor/);
  });

  it('usa a fatura da série sem chamar a abertura por origem', async () => {
    const open = vi.fn(async () => detail('unused'));
    const result = await openUnopenedDayBoardComandas(
      [
        board({
          origin_id: 'serie',
          coverage_kind: 'series_invoice',
          series_invoice_comanda_id: 'invoice-1',
        }),
      ],
      open,
    );
    expect(open).not.toHaveBeenCalled();
    expect(result.opened[0].batch.comandaId).toBe('invoice-1');
  });

  it('resolve a origem de cobrança da internação', async () => {
    const open = vi.fn(async () => detail('c-enc'));
    await openUnopenedDayBoardComandas(
      [
        board({
          origin_id: 'hosp',
          origin_type: 'hospitalization',
          billing_origin_type: 'encounter',
          billing_origin_id: 'enc-1',
        }),
      ],
      open,
    );
    expect(open).toHaveBeenCalledWith({ origin_type: 'encounter', origin_id: 'enc-1' });
  });
});

describe('dedupe e concorrência', () => {
  it('remove comandas repetidas quando duas linhas abrem a mesma comanda', () => {
    const base = {
      kind: 'comanda' as const,
      receivableId: null,
      title: 'Banho',
      amount: 10,
      dueDate: null,
      tone: 'none' as const,
      petLabel: 'Pet',
      guardianId: 'g1',
    };
    const items = dedupeBatchChargeItems([
      { ...base, id: 'c1', comandaId: 'c1' },
      { ...base, id: 'c1', comandaId: 'c1' },
      { ...base, id: 'c2', comandaId: 'c2' },
    ]);
    expect(items.map((item) => item.comandaId)).toEqual(['c1', 'c2']);
  });

  it('respeita o limite de chamadas simultâneas e preserva a ordem', async () => {
    let active = 0;
    let peak = 0;
    const result = await mapWithConcurrency([1, 2, 3, 4, 5], 2, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return n * 10;
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(result).toEqual([10, 20, 30, 40, 50]);
  });
});
