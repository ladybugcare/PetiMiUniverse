import { describe, expect, it } from 'vitest';
import {
  filterOpenOriginKeysByDueWindow,
  openDayBoardKeyInWindow,
  openDayBoardWindowKeyYmd,
  openOriginDueDatesMayOverlapWindow,
  resolveOpenOriginKeysFromParts,
} from '../hubFinanceDayBoardOpen';

describe('resolveOpenOriginKeysFromParts', () => {
  it('usa origem da comanda em vez do source_id aleatório do checkout', () => {
    const comandasById = new Map([
      [
        'cmd-1',
        { origin_type: 'appointment', origin_id: 'appt-1' },
      ],
    ]);
    const keys = resolveOpenOriginKeysFromParts({
      receivables: [
        {
          source_type: 'manual',
          source_id: 'random-uuid',
          comanda_id: 'cmd-1',
          final_amount: 100,
        },
      ],
      handoffs: [],
      comandasById,
    });
    expect(keys).toEqual([{ origin_type: 'appointment', origin_id: 'appt-1' }]);
  });

  it('mantém manual quando a comanda é venda rápida', () => {
    const comandasById = new Map([
      ['cmd-q', { origin_type: 'manual', origin_id: 'quick-origin' }],
    ]);
    const keys = resolveOpenOriginKeysFromParts({
      receivables: [
        {
          source_type: 'manual',
          source_id: 'other-uuid',
          comanda_id: 'cmd-q',
          final_amount: 50,
        },
      ],
      handoffs: [],
      comandasById,
    });
    expect(keys).toEqual([{ origin_type: 'manual', origin_id: 'quick-origin' }]);
  });

  it('cai no source_type/source_id quando não há comanda', () => {
    const keys = resolveOpenOriginKeysFromParts({
      receivables: [
        {
          source_type: 'manual',
          source_id: 'standalone',
          comanda_id: null,
          final_amount: 30,
        },
      ],
      handoffs: [],
      comandasById: new Map(),
    });
    expect(keys).toEqual([{ origin_type: 'manual', origin_id: 'standalone' }]);
  });

  it('não duplica handoff já coberto por recebível', () => {
    const keys = resolveOpenOriginKeysFromParts({
      receivables: [
        {
          source_type: 'manual',
          source_id: 'x',
          comanda_id: 'cmd-1',
          final_amount: 80,
        },
      ],
      handoffs: [
        { origin_type: 'appointment', origin_id: 'appt-1', total_amount: 80 },
      ],
      comandasById: new Map([['cmd-1', { origin_type: 'appointment', origin_id: 'appt-1' }]]),
    });
    expect(keys).toHaveLength(1);
    expect(keys[0]).toEqual({ origin_type: 'appointment', origin_id: 'appt-1' });
  });

  it('ignora recebível com valor zerado', () => {
    const keys = resolveOpenOriginKeysFromParts({
      receivables: [
        {
          source_type: 'manual',
          source_id: 'z',
          comanda_id: null,
          final_amount: 0,
        },
      ],
      handoffs: [],
      comandasById: new Map(),
    });
    expect(keys).toEqual([]);
  });
});

describe('openDayBoardKeyInWindow', () => {
  it('usa o vencimento quando existe', () => {
    expect(
      openDayBoardWindowKeyYmd({ dueDate: '2026-11-02', startsAtYmd: '2026-10-01' }),
    ).toBe('2026-11-02');
  });

  it('cai no dia do atendimento sem vencimento', () => {
    expect(openDayBoardWindowKeyYmd({ dueDate: null, startsAtYmd: '2026-10-01' })).toBe('2026-10-01');
  });

  it('mantém item sem data na janela', () => {
    expect(openDayBoardKeyInWindow(null, '2026-09-20', null)).toBe(true);
  });

  it('esconde cobrança anterior ao início da janela', () => {
    expect(openDayBoardKeyInWindow('2026-08-01', '2026-09-20', null)).toBe(false);
  });

  it('mantém cobrança no dia inicial e vencimentos futuros', () => {
    expect(openDayBoardKeyInWindow('2026-09-20', '2026-09-20', null)).toBe(true);
    expect(openDayBoardKeyInWindow('2026-12-30', '2026-09-20', null)).toBe(true);
  });
});

describe('filterOpenOriginKeysByDueWindow', () => {
  it('descarta origem só quando todos os vencimentos estão fora da janela', () => {
    expect(openOriginDueDatesMayOverlapWindow(['2026-08-01'], '2026-09-20', null)).toBe(false);
    expect(openOriginDueDatesMayOverlapWindow(['2026-08-01', '2026-10-01'], '2026-09-20', null)).toBe(
      true,
    );
    expect(openOriginDueDatesMayOverlapWindow([null], '2026-09-20', null)).toBe(true);
    expect(openOriginDueDatesMayOverlapWindow([], '2026-09-20', null)).toBe(true);
  });

  it('mantém handoff sem vencimento e esconde recebível antigo', () => {
    const kept = filterOpenOriginKeysByDueWindow(
      [
        { origin_type: 'appointment', origin_id: 'old', due_dates: ['2026-07-01'] },
        { origin_type: 'appointment', origin_id: 'open', due_dates: ['2026-11-02'] },
        { origin_type: 'quote', origin_id: 'handoff', due_dates: [] },
      ],
      '2026-09-20',
      null,
    );
    expect(kept.map((k) => k.origin_id)).toEqual(['open', 'handoff']);
  });
});
