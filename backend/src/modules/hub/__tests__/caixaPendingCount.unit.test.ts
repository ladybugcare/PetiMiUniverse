/**
 * Contagem em lote, heal de fantasma e handoff órfão — mock Supabase.
 */
jest.mock('../../../config/supabase', () =>
  require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);

import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';
import {
  countOpenComandasPendingCaixa,
  tryHealStaleEmptyZeroComanda,
  tryReleaseOrphanFinanceHandoff,
} from '../hubComandasController';

const CLINIC_ID = '11111111-1111-4111-8111-111111111101';
const UNIT_ID = '22222222-2222-4222-8222-222222222201';
const GHOST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const HOSP_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0002';
const ORPHAN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
const HEAL_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0004';

function daysAgoIso(days: number): string {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const [y, m, d] = today.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - days, 15, 0, 0)).toISOString();
}

describe('countOpenComandasPendingCaixa', () => {
  beforeEach(() => {
    configureSupabaseMock({
      tables: {
        hub_comandas: [
          {
            id: GHOST_ID,
            clinic_id: CLINIC_ID,
            unit_id: UNIT_ID,
            status: 'aberta',
            finance_handoff_at: null,
            origin_type: 'manual',
            origin_id: null,
            total_amount: 0,
            opened_at: daysAgoIso(2),
            deleted_at: null,
          },
          {
            id: HOSP_ID,
            clinic_id: CLINIC_ID,
            unit_id: UNIT_ID,
            status: 'aberta',
            finance_handoff_at: null,
            origin_type: 'hospitalization',
            origin_id: 'hosp-1',
            total_amount: 5500,
            opened_at: '2026-12-19T00:06:59.000Z',
            deleted_at: null,
          },
        ],
        hub_comanda_items: [
          {
            id: 'item-hosp',
            clinic_id: CLINIC_ID,
            comanda_id: HOSP_ID,
            line_total: 5500,
            origin_type: 'hospitalization',
            origin_id: 'hosp-1',
            item_kind: 'service',
            description: 'Internação',
            sort_order: 1,
          },
        ],
        hub_receivables: [],
        hub_payments: [],
        hub_financial_adjustments: [],
        hub_receivable_lines: [],
        hub_appointments: [],
        hub_grooming_sessions: [],
        hub_encounters: [],
        hub_boarding_reservations: [],
      },
    });
  });

  it('não conta fantasma zerada e conta comanda R$ 5.500', async () => {
    const result = await countOpenComandasPendingCaixa(CLINIC_ID, UNIT_ID);
    expect(result.count).toBe(1);
    expect(result.total).toBe(5500);
    expect(result.ids).toEqual([HOSP_ID]);
  });
});

describe('tryHealStaleEmptyZeroComanda', () => {
  it('cancela comanda manual vazia de dia anterior', async () => {
    configureSupabaseMock({
      tables: {
        hub_comandas: [
          {
            id: HEAL_ID,
            clinic_id: CLINIC_ID,
            unit_id: UNIT_ID,
            status: 'aberta',
            origin_type: 'manual',
            total_amount: 0,
            opened_at: daysAgoIso(2),
            finance_handoff_at: null,
          },
        ],
        hub_comanda_items: [],
        hub_receivables: [],
      },
    });
    await expect(tryHealStaleEmptyZeroComanda(HEAL_ID, CLINIC_ID)).resolves.toBe(true);
    const row = getMockSupabaseClient()._state.tables.hub_comandas?.[0];
    expect(row?.status).toBe('cancelada');
  });

  it('não cancela venda rápida vazia do mesmo dia', async () => {
    configureSupabaseMock({
      tables: {
        hub_comandas: [
          {
            id: HEAL_ID,
            clinic_id: CLINIC_ID,
            unit_id: UNIT_ID,
            status: 'aberta',
            origin_type: 'manual',
            total_amount: 0,
            opened_at: new Date().toISOString(),
            finance_handoff_at: null,
          },
        ],
        hub_comanda_items: [],
        hub_receivables: [],
      },
    });
    await expect(tryHealStaleEmptyZeroComanda(HEAL_ID, CLINIC_ID)).resolves.toBe(false);
    const row = getMockSupabaseClient()._state.tables.hub_comandas?.[0];
    expect(row?.status).toBe('aberta');
  });
});

describe('tryReleaseOrphanFinanceHandoff', () => {
  it('devolve ao caixa após cancelamento reissue sem recebível ativo', async () => {
    configureSupabaseMock({
      tables: {
        hub_comandas: [
          {
            id: ORPHAN_ID,
            clinic_id: CLINIC_ID,
            unit_id: UNIT_ID,
            status: 'aberta',
            origin_type: 'appointment',
            origin_id: 'appt-1',
            total_amount: 80,
            finance_handoff_at: '2026-12-18T12:00:00.000Z',
          },
        ],
        hub_receivables: [
          {
            id: 'recv-reissue',
            clinic_id: CLINIC_ID,
            comanda_id: ORPHAN_ID,
            status: 'cancelled',
            returned_amount: 0,
            cancel_rebill: true,
            deleted_at: null,
          },
        ],
      },
    });
    await expect(tryReleaseOrphanFinanceHandoff(ORPHAN_ID, CLINIC_ID)).resolves.toBe('release_to_caixa');
    const row = getMockSupabaseClient()._state.tables.hub_comandas?.[0];
    expect(row?.status).toBe('aberta');
    expect(row?.finance_handoff_at).toBeNull();
  });
});
