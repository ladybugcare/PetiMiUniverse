/**
 * Regressão P0 G-03 — Integridade Financeira, Consumo Clínico, Descontos,
 * Idempotência com payload_hash, Permissões Delegáveis e Sincronismo de Agendamentos.
 */
jest.mock('../../../config/supabase', () =>
  require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);
jest.mock('../../../middleware/authMiddleware', () =>
  require('../../../__tests__/helpers/authTestDouble').getAuthMiddlewareModule(),
);

import request from 'supertest';
import app from '../../../app';
import { configureAuthMock, resetAuthMock } from '../../../__tests__/helpers/authTestDouble';
import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';
import { hasPermission } from '../../../utils/permissions';
import { betaClinicSubscription } from '../../../__tests__/helpers/fixtures/hubSubscription';
import { clearG03TestIdempotencyStore } from '../hubFinanceLedger';
import { clearPreventiveReversalTestIdempotencyStore } from '../hubPreventiveReversal';
import {
  clearAddComandaExtrasTestIdempotencyStore,
  clearResolveCancellationTestIdempotencyStore,
} from '../hubComandasController';
import { syncHubAppointmentPaidFromComanda, syncHubAppointmentPaidFromReceivable } from '../appointmentPaidFromBilling';

const CLINIC_ID = '11111111-1111-4111-8111-111111110301';
const UNIT_ID = '22222222-2222-4222-8222-222222220301';
const GUARDIAN_ID = '33333333-3333-4333-8333-333333330301';
const PET_ID = '44444444-4444-4444-8444-444444440301';
const APPT_ID = '55555555-5555-4555-8555-555555550301';
const COMANDA_ID = '66666666-6666-4666-8666-666666660301';
const RECEIVABLE_ID = '77777777-7777-4777-8777-777777770301';
const PAYMENT_ID = '88888888-8888-4888-8888-888888880301';
const LINE_ID = '99999999-9999-4999-8999-999999990301';
const LINE_ID_2 = '99999999-9999-4999-8999-999999990302';
const SERVICE_TYPE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0301';
const ITEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0301';
const LOT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0301';
const VAX_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0301';
const COMANDA_ITEM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0301';
const SERIES_INVOICE_ID = 'ffffffff-ffff-4fff-8fff-ffffffff0301';

function baseTables(extra: Record<string, unknown[]> = {}) {
  return {
    clinics: [{ id: CLINIC_ID, name: 'Clínica G03', is_active: true }],
    clinic_hub_subscriptions: [betaClinicSubscription(CLINIC_ID)],
    hub_clinic_settings: [
      { clinic_id: CLINIC_ID, allow_product_price_override: true, accepted_payment_methods: ['pix', 'cash', 'customer_credit'] },
    ],
    hub_units: [{ id: UNIT_ID, clinic_id: CLINIC_ID, name: 'Unidade Matriz', is_active: true, deleted_at: null }],
    hub_guardians: [{ id: GUARDIAN_ID, clinic_id: CLINIC_ID, full_name: 'Tutor G03', deleted_at: null }],
    hub_pets: [{ id: PET_ID, clinic_id: CLINIC_ID, guardian_id: GUARDIAN_ID, name: 'Bolt', deleted_at: null }],
    hub_pet_guardians: [{ clinic_id: CLINIC_ID, pet_id: PET_ID, guardian_id: GUARDIAN_ID }],
    hub_appointments: [
      {
        id: APPT_ID,
        clinic_id: CLINIC_ID,
        unit_id: UNIT_ID,
        pet_id: PET_ID,
        guardian_id: GUARDIAN_ID,
        status: 'paid',
        deleted_at: null,
      },
    ],
    hub_grooming_sessions: [],
    hub_encounters: [],
    hub_boarding_reservations: [],
    hub_service_types: [
      {
        id: SERVICE_TYPE_ID,
        clinic_id: CLINIC_ID,
        name: 'Hidratação',
        service_group: 'banho_tosa',
        sale_amount: 40,
        active: true,
        deleted_at: null,
      },
    ],
    hub_inventory_items: [
      {
        id: ITEM_ID,
        clinic_id: CLINIC_ID,
        name: 'Petisco Natural',
        item_kind: 'product',
        sale_amount: 30,
        cost_amount: 12,
        active: true,
        deleted_at: null,
      },
    ],
    hub_inventory_lots: [
      {
        id: LOT_ID,
        clinic_id: CLINIC_ID,
        item_id: ITEM_ID,
        lot_code: 'L-G03',
        qty_on_hand: 10,
      },
    ],
    hub_stock_movements: [
      {
        id: '12345678-1234-4123-8123-123456780301',
        clinic_id: CLINIC_ID,
        item_id: ITEM_ID,
        lot_id: LOT_ID,
        movement_type: 'purchase_in',
        qty: 10,
      },
    ],
    hub_comandas: [
      {
        id: COMANDA_ID,
        clinic_id: CLINIC_ID,
        unit_id: UNIT_ID,
        guardian_id: GUARDIAN_ID,
        pet_id: PET_ID,
        origin_type: 'appointment',
        origin_id: APPT_ID,
        status: 'fechada',
        subtotal_amount: 100,
        discount_amount: 10,
        total_amount: 90,
        finance_handoff_at: '2026-06-15T10:00:00.000Z',
        deleted_at: null,
      },
    ],
    hub_comanda_items: [
      {
        id: COMANDA_ITEM_ID,
        clinic_id: CLINIC_ID,
        comanda_id: COMANDA_ID,
        pet_id: PET_ID,
        description: 'Banho',
        quantity: 1,
        unit_amount: 100,
        discount_amount: 0,
        line_total: 100,
        item_kind: 'service',
        origin_type: 'appointment_service',
        origin_id: APPT_ID,
        sort_order: 0,
      },
    ],
    hub_comanda_events: [],
    hub_receivables: [
      {
        id: RECEIVABLE_ID,
        clinic_id: CLINIC_ID,
        unit_id: UNIT_ID,
        guardian_id: GUARDIAN_ID,
        comanda_id: COMANDA_ID,
        source_type: 'manual',
        source_id: COMANDA_ID,
        original_amount: 100,
        final_amount: 90,
        net_amount_at_sale: 90,
        header_discount_applied: 10,
        returned_amount: 0,
        status: 'paid',
        deleted_at: null,
      },
    ],
    hub_receivable_lines: [
      {
        id: LINE_ID,
        clinic_id: CLINIC_ID,
        receivable_id: RECEIVABLE_ID,
        comanda_id: COMANDA_ID,
        comanda_item_id: COMANDA_ITEM_ID,
        covers_comanda_item: true,
        line_kind: 'service',
        description: 'Banho',
        quantity: 1,
        unit_sale_amount: 100,
        line_total: 100,
      },
    ],
    hub_payments: [
      {
        id: PAYMENT_ID,
        clinic_id: CLINIC_ID,
        receivable_id: RECEIVABLE_ID,
        amount: 90,
        payment_method: 'pix',
        status: 'posted',
        payment_date: '2026-06-15T10:05:00.000Z',
      },
    ],
    hub_financial_adjustments: [],
    hub_product_return_events: [],
    hub_customer_credit_movements: [],
    hub_cash_sessions: [],
    hub_charge_bundles: [],
    hub_charge_bundle_items: [],
    hub_customer_package_balances: [],
    hub_package_redemptions: [],
    hub_series_invoices: [],
    hub_vaccination_records: [],
    hub_deworming_records: [],
    hub_clinical_timeline_events: [],
    hub_financial_idempotency_requests: [],
    audit_logs: [],
    ...extra,
  };
}

describe('P0 G-03 — Integridade Financeira, Consumo Clínico, Permissões e Idempotência', () => {
  beforeEach(() => {
    clearG03TestIdempotencyStore();
    clearPreventiveReversalTestIdempotencyStore();
    clearAddComandaExtrasTestIdempotencyStore();
    clearResolveCancellationTestIdempotencyStore();
    configureAuthMock({
      user: { id: '11111111-1111-4111-8111-111111119999', email: 'admin@test.com', role: 'CADMIN' },
      checkPermission: (_u, _c, permission) => hasPermission('CADMIN', permission),
    });
    configureSupabaseMock({ tables: baseTables() });
  });

  afterEach(() => {
    resetAuthMock();
  });

  describe('1) Complementação de cobrança via recebível complementar + permissão delegável (Recepção)', () => {
    it('CASSISTANT (Recepção) complementa recebível pago criando recebível complementar vinculado, preservando original e revertendo agendamento paid → done', async () => {
      configureAuthMock({
        user: { id: '11111111-1111-4111-8111-111111118888', email: 'recepcao@test.com', role: 'CASSISTANT' },
        checkPermission: (_u, _c, permission) => hasPermission('CASSISTANT', permission),
      });

      const idemKey = '10000000-0000-4000-8000-000000000001';
      const res = await request(app)
        .post(`/api/hub/finance/receivables/${RECEIVABLE_ID}/service-lines`)
        .send({
          clinic_id: CLINIC_ID,
          hub_service_type_id: SERVICE_TYPE_ID,
          pet_id: PET_ID,
          quantity: 1,
          unit_sale_amount: 40,
          reason: 'Hidratação adicionada na saída',
          idempotency_key: idemKey,
        });

      expect(res.status).toBe(201);
      expect(res.body.complementary).toBe(true);
      expect(res.body.parent_receivable_id).toBe(RECEIVABLE_ID);
      expect(res.body.receivable?.id).not.toBe(RECEIVABLE_ID);
      expect(Number(res.body.receivable?.final_amount)).toBe(40);
      expect(res.body.receivable?.status).toBe('pending');

      // Recebível original preservado intacto!
      const state = getMockSupabaseClient()._state.tables;
      const parentRec = state.hub_receivables.find((r) => r.id === RECEIVABLE_ID);
      expect(parentRec?.status).toBe('paid');
      expect(Number(parentRec?.original_amount)).toBe(100);
      expect(Number(parentRec?.final_amount)).toBe(90);

      // Agendamento volta paid -> done enquanto houver complementar pendente!
      await syncHubAppointmentPaidFromReceivable({
        clinicId: CLINIC_ID,
        receivableId: res.body.receivable.id as string,
      });
      const appt = state.hub_appointments.find((a) => a.id === APPT_ID);
      expect(appt?.status).toBe('done');

      // Retry com mesma chave + mesmo payload -> replay idempotente (não cria 2º complementar)
      const retry = await request(app)
        .post(`/api/hub/finance/receivables/${RECEIVABLE_ID}/service-lines`)
        .send({
          clinic_id: CLINIC_ID,
          hub_service_type_id: SERVICE_TYPE_ID,
          pet_id: PET_ID,
          quantity: 1,
          unit_sale_amount: 40,
          reason: 'Hidratação adicionada na saída',
          idempotency_key: idemKey,
        });
      expect(retry.status).toBe(200);
      expect(retry.body.replayed).toBe(true);
      expect(state.hub_receivables.filter((r) => r.parent_receivable_id === RECEIVABLE_ID)).toHaveLength(1);

      // Reuso da mesma chave com payload diferente -> 409 Conflict
      const mismatch = await request(app)
        .post(`/api/hub/finance/receivables/${RECEIVABLE_ID}/service-lines`)
        .send({
          clinic_id: CLINIC_ID,
          hub_service_type_id: SERVICE_TYPE_ID,
          pet_id: PET_ID,
          quantity: 2,
          unit_sale_amount: 40,
          reason: 'Hidratação adicionada na saída',
          idempotency_key: idemKey,
        });
      expect(mismatch.status).toBe(409);
    });

    it('CVET (sem permissão de complementação) recebe 403 e apenas hub.inventory.write recebe 403', async () => {
      configureAuthMock({
        user: { id: '11111111-1111-4111-8111-111111117777', email: 'vet@test.com', role: 'CVET_INTERNAL' },
        checkPermission: (_u, _c, permission) => permission === 'hub.inventory.write',
      });

      const res = await request(app)
        .post(`/api/hub/finance/receivables/${RECEIVABLE_ID}/product-lines`)
        .send({
          clinic_id: CLINIC_ID,
          item_id: ITEM_ID,
          lot_id: LOT_ID,
          quantity: 1,
          unit_sale_amount: 30,
          reason: 'Tentativa sem permissão financeira',
          idempotency_key: '10000000-0000-4000-8000-000000000002',
        });
      expect(res.status).toBe(403);
    });

    it('rejeita 400 quando idempotency_key é omitida em product-lines e service-lines', async () => {
      const res = await request(app)
        .post(`/api/hub/finance/receivables/${RECEIVABLE_ID}/product-lines`)
        .send({
          clinic_id: CLINIC_ID,
          item_id: ITEM_ID,
          lot_id: LOT_ID,
          quantity: 1,
          unit_sale_amount: 30,
          reason: 'Sem chave de idempotência',
        });
      expect(res.status).toBe(400);
    });
  });

  describe('2) Proteção contra hard-delete de linhas de recebível', () => {
    it('bloqueia (409) remoção de linha em recebível pago ou linha vinculada a comanda', async () => {
      const resPaid = await request(app)
        .delete(`/api/hub/finance/receivables/${RECEIVABLE_ID}/product-lines/${LINE_ID}`)
        .query({
          clinic_id: CLINIC_ID,
          idempotency_key: '10000000-0000-4000-8000-000000000010',
        });
      expect(resPaid.status).toBe(409);

      // Mesmo em recebível pending puro, linha com comanda_item_id NÃO pode ser deletada!
      configureSupabaseMock({
        tables: baseTables({
          hub_receivables: [
            {
              id: RECEIVABLE_ID,
              clinic_id: CLINIC_ID,
              unit_id: UNIT_ID,
              guardian_id: GUARDIAN_ID,
              comanda_id: COMANDA_ID,
              original_amount: 140,
              final_amount: 140,
              returned_amount: 0,
              status: 'pending',
              deleted_at: null,
            },
          ],
          hub_payments: [],
          hub_receivable_lines: [
            {
              id: LINE_ID,
              clinic_id: CLINIC_ID,
              receivable_id: RECEIVABLE_ID,
              comanda_item_id: COMANDA_ITEM_ID,
              line_kind: 'product',
              hub_inventory_item_id: ITEM_ID,
              hub_inventory_lot_id: LOT_ID,
              quantity: 1,
              line_total: 100,
              description: 'Produto de comanda',
            },
            {
              id: LINE_ID_2,
              clinic_id: CLINIC_ID,
              receivable_id: RECEIVABLE_ID,
              comanda_item_id: null,
              source_line_id: null,
              line_kind: 'manual',
              hub_service_type_id: SERVICE_TYPE_ID,
              quantity: 1,
              line_total: 40,
              description: 'Avulso',
            },
          ],
        }),
      });

      const resComandaLine = await request(app)
        .delete(`/api/hub/finance/receivables/${RECEIVABLE_ID}/product-lines/${LINE_ID}`)
        .query({
          clinic_id: CLINIC_ID,
          idempotency_key: '10000000-0000-4000-8000-000000000011',
        });
      expect(resComandaLine.status).toBe(409);
    });
  });

  describe('3) Consumo clínico: bloqueio de restock vendável em product-returns e liberação após reissue_billing', () => {
    it('bloqueia (409) devolução sellable em product-returns para linha de consumo clínico (vacina/vermífugo)', async () => {
      configureSupabaseMock({
        tables: baseTables({
          hub_receivable_lines: [
            {
              id: LINE_ID,
              clinic_id: CLINIC_ID,
              receivable_id: RECEIVABLE_ID,
              comanda_item_id: COMANDA_ITEM_ID,
              line_kind: 'vaccination',
              hub_inventory_item_id: ITEM_ID,
              hub_inventory_lot_id: LOT_ID,
              quantity: 1,
              line_total: 90,
              description: 'Vacina V10',
            },
          ],
        }),
      });

      const res = await request(app)
        .post(`/api/hub/finance/receivables/${RECEIVABLE_ID}/product-returns`)
        .send({
          clinic_id: CLINIC_ID,
          reason: 'Tentativa de devolver vacina ao estoque vendável',
          stock_return_condition: 'sellable',
          stock_return_lines: [{ line_id: LINE_ID, qty: 1 }],
          refund_method: 'pix',
          refund_effective_date: '2026-06-16',
          idempotency_key: '10000000-0000-4000-8000-000000000020',
        });

      expect(res.status).toBe(409);
      const restocks = (getMockSupabaseClient()._state.tables.hub_stock_movements ?? []).filter(
        (m) => m.movement_type === 'adjustment_in',
      );
      expect(restocks).toHaveLength(0);
    });

    it('exige permissão hub.payments.reverse (403) em product-returns quando há reembolso financeiro', async () => {
      configureAuthMock({
        user: { id: '11111111-1111-4111-8111-111111116666', email: 'fin-no-rev@test.com', role: 'CFINANCE' },
        checkPermission: (_u, _c, permission) => permission === 'hub.financial.write',
      });
      configureSupabaseMock({
        tables: baseTables({
          hub_receivable_lines: [
            {
              id: LINE_ID,
              clinic_id: CLINIC_ID,
              receivable_id: RECEIVABLE_ID,
              line_kind: 'product',
              hub_inventory_item_id: ITEM_ID,
              hub_inventory_lot_id: LOT_ID,
              quantity: 1,
              line_total: 90,
              description: 'Petisco Natural',
            },
          ],
        }),
      });

      const res = await request(app)
        .post(`/api/hub/finance/receivables/${RECEIVABLE_ID}/product-returns`)
        .send({
          clinic_id: CLINIC_ID,
          reason: 'Devolução com reembolso sem permissão de estorno',
          stock_return_condition: 'sellable',
          stock_return_lines: [{ line_id: LINE_ID, qty: 1 }],
          refund_method: 'pix',
          refund_effective_date: '2026-06-16',
          idempotency_key: '10000000-0000-4000-8000-000000000021',
        });

      expect(res.status).toBe(403);
    });

    it('libera estorno clínico após cancelamento com reissue_billing (covers_comanda_item = false)', async () => {
      configureSupabaseMock({
        tables: baseTables({
          hub_vaccination_records: [
            {
              id: VAX_ID,
              clinic_id: CLINIC_ID,
              pet_id: PET_ID,
              vaccine_name: 'V10',
              hub_inventory_item_id: ITEM_ID,
              hub_inventory_lot_id: LOT_ID,
              stock_movement_id: null,
              deleted_at: null,
            },
          ],
          hub_comanda_items: [
            {
              id: COMANDA_ITEM_ID,
              clinic_id: CLINIC_ID,
              comanda_id: COMANDA_ID,
              origin_type: 'vaccination',
              origin_id: VAX_ID,
              line_total: 90,
            },
          ],
          hub_receivables: [
            {
              id: RECEIVABLE_ID,
              clinic_id: CLINIC_ID,
              status: 'cancelled',
              cancel_rebill: true,
              returned_amount: 0,
              deleted_at: null,
            },
          ],
          hub_receivable_lines: [
            {
              id: LINE_ID,
              clinic_id: CLINIC_ID,
              receivable_id: RECEIVABLE_ID,
              comanda_item_id: COMANDA_ITEM_ID,
              covers_comanda_item: false,
              line_kind: 'vaccination',
            },
          ],
        }),
      });

      const res = await request(app)
        .post(`/api/hub/clinical/vaccinations/${VAX_ID}/reverse`)
        .send({
          clinic_id: CLINIC_ID,
          stock_disposition: 'unsellable',
          reason: 'Dose inutilizada após cancelamento da cobrança',
          idempotency_key: '10000000-0000-4000-8000-000000000022',
        });
      expect(res.status).toBe(200);
      expect(res.body.stock_disposition).toBe('unsellable');
      expect(res.body.stock_restored).toBe(false);
    });
  });

  describe('4) Desconto de cabeçalho travado após faturamento & preservação de original_amount em series_invoice', () => {
    it('bloqueia (409) alteração de discount_amount em comanda com itens faturados, mas permite editar observações', async () => {
      configureSupabaseMock({
        tables: baseTables({
          hub_comandas: [
            {
              id: COMANDA_ID,
              clinic_id: CLINIC_ID,
              unit_id: UNIT_ID,
              guardian_id: GUARDIAN_ID,
              pet_id: PET_ID,
              origin_type: 'appointment',
              origin_id: APPT_ID,
              status: 'aberta',
              subtotal_amount: 125,
              discount_amount: 10,
              total_amount: 115,
              finance_handoff_at: null,
              deleted_at: null,
            },
          ],
          hub_comanda_items: [
            {
              id: COMANDA_ITEM_ID,
              clinic_id: CLINIC_ID,
              comanda_id: COMANDA_ID,
              pet_id: PET_ID,
              description: 'Banho',
              quantity: 1,
              unit_amount: 100,
              discount_amount: 0,
              line_total: 100,
              item_kind: 'service',
              origin_type: 'appointment_service',
              origin_id: APPT_ID,
              sort_order: 0,
            },
            {
              id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0302',
              clinic_id: CLINIC_ID,
              comanda_id: COMANDA_ID,
              pet_id: PET_ID,
              description: 'Adicional aberto',
              quantity: 1,
              unit_amount: 25,
              discount_amount: 0,
              line_total: 25,
              item_kind: 'service',
              origin_type: 'manual',
              origin_id: null,
              sort_order: 1,
            },
          ],
        }),
      });

      const blocked = await request(app)
        .patch(`/api/hub/comandas/${COMANDA_ID}`)
        .send({
          clinic_id: CLINIC_ID,
          edit_context: 'caixa',
          discount_amount: 25,
        });
      expect(blocked.status).toBe(409);

      // Edição de observação mantendo mesmo desconto segue permitida!
      const notesOk = await request(app)
        .patch(`/api/hub/comandas/${COMANDA_ID}`)
        .send({
          clinic_id: CLINIC_ID,
          edit_context: 'caixa',
          discount_amount: 10,
          notes: 'Observação do caixa atualizada',
        });
      expect(notesOk.status).toBe(200);
    });

    it('series_invoice pending puro atualiza final_amount preservando original_amount intacto', async () => {
      configureSupabaseMock({
        tables: baseTables({
          hub_comandas: [
            {
              id: COMANDA_ID,
              clinic_id: CLINIC_ID,
              unit_id: UNIT_ID,
              guardian_id: GUARDIAN_ID,
              pet_id: PET_ID,
              origin_type: 'series_invoice',
              origin_id: SERIES_INVOICE_ID,
              status: 'aberta',
              subtotal_amount: 200,
              discount_amount: 0,
              total_amount: 200,
              finance_handoff_at: '2026-06-15T10:00:00.000Z',
              deleted_at: null,
            },
          ],
          hub_comanda_items: [
            {
              id: COMANDA_ITEM_ID,
              clinic_id: CLINIC_ID,
              comanda_id: COMANDA_ID,
              description: 'Pacote mensal',
              quantity: 1,
              unit_amount: 200,
              discount_amount: 0,
              line_total: 200,
              item_kind: 'service',
            },
          ],
          hub_receivables: [
            {
              id: RECEIVABLE_ID,
              clinic_id: CLINIC_ID,
              comanda_id: COMANDA_ID,
              original_amount: 200,
              final_amount: 200,
              net_amount_at_sale: 200,
              header_discount_applied: 0,
              returned_amount: 0,
              status: 'pending',
              deleted_at: null,
            },
          ],
          hub_payments: [],
          hub_series_invoices: [
            { id: SERIES_INVOICE_ID, clinic_id: CLINIC_ID, total_amount: 200 },
          ],
        }),
      });

      const ok = await request(app)
        .patch(`/api/hub/comandas/${COMANDA_ID}`)
        .send({
          clinic_id: CLINIC_ID,
          edit_context: 'financeiro',
          discount_amount: 30,
        });
      expect(ok.status).toBe(200);

      const rec = getMockSupabaseClient()._state.tables.hub_receivables.find((r) => r.id === RECEIVABLE_ID);
      expect(Number(rec?.original_amount)).toBe(200);
      expect(Number(rec?.final_amount)).toBe(170);
      expect(Number(rec?.header_discount_applied)).toBe(30);
    });

    function reopenedComandaTables(receivable: Record<string, unknown>) {
      return baseTables({
        hub_comandas: [
          {
            id: COMANDA_ID,
            clinic_id: CLINIC_ID,
            unit_id: UNIT_ID,
            guardian_id: GUARDIAN_ID,
            pet_id: PET_ID,
            origin_type: 'manual',
            origin_id: null,
            status: 'aberta',
            subtotal_amount: 100,
            discount_amount: 0,
            total_amount: 100,
            finance_handoff_at: null,
            deleted_at: null,
          },
        ],
        hub_comanda_items: [
          {
            id: COMANDA_ITEM_ID,
            clinic_id: CLINIC_ID,
            comanda_id: COMANDA_ID,
            pet_id: PET_ID,
            description: 'Banho',
            quantity: 1,
            unit_amount: 100,
            discount_amount: 0,
            line_total: 100,
            item_kind: 'service',
            origin_type: 'manual',
            origin_id: null,
            sort_order: 0,
          },
        ],
        hub_receivables: [
          {
            id: RECEIVABLE_ID,
            clinic_id: CLINIC_ID,
            comanda_id: COMANDA_ID,
            original_amount: 100,
            final_amount: 100,
            net_amount_at_sale: 100,
            returned_amount: 0,
            deleted_at: null,
            ...receivable,
          },
        ],
        hub_receivable_lines: [
          {
            id: LINE_ID,
            clinic_id: CLINIC_ID,
            receivable_id: RECEIVABLE_ID,
            comanda_id: COMANDA_ID,
            comanda_item_id: COMANDA_ITEM_ID,
            covers_comanda_item: receivable.status !== 'cancelled',
            line_kind: 'service',
          },
        ],
      });
    }

    it('permite editar desconto de item após cancelamento com reissue_billing (Corrigir cobrança)', async () => {
      configureSupabaseMock({ tables: reopenedComandaTables({ status: 'cancelled', cancel_rebill: true }) });

      const res = await request(app)
        .patch(`/api/hub/comandas/${COMANDA_ID}/items/${COMANDA_ITEM_ID}`)
        .send({ clinic_id: CLINIC_ID, edit_context: 'caixa', discount_amount: 10 });
      expect(res.status).toBe(200);
    });

    it('mantém bloqueio (409) de edição de item coberto por recebível ativo', async () => {
      configureSupabaseMock({ tables: reopenedComandaTables({ status: 'pending', cancel_rebill: null }) });

      const res = await request(app)
        .patch(`/api/hub/comandas/${COMANDA_ID}/items/${COMANDA_ITEM_ID}`)
        .send({ clinic_id: CLINIC_ID, edit_context: 'caixa', discount_amount: 10 });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/já faturado/);
    });
  });

  describe('5) resolve-cancellation idempotente + extras pós-fechamento sincronizando agendamento', () => {
    it('resolve-cancellation exige idempotency_key, faz replay idempotente e rejeita payload diferente (409)', async () => {
      configureSupabaseMock({
        tables: baseTables({
          hub_comandas: [
            {
              id: COMANDA_ID,
              clinic_id: CLINIC_ID,
              unit_id: UNIT_ID,
              guardian_id: GUARDIAN_ID,
              pet_id: PET_ID,
              origin_type: 'appointment',
              origin_id: APPT_ID,
              status: 'aberta',
              subtotal_amount: 100,
              discount_amount: 10,
              total_amount: 90,
              cancellation_pending_at: '2026-06-15T12:00:00.000Z',
              cancellation_resolved_at: null,
              deleted_at: null,
            },
          ],
        }),
      });

      // Sem idempotency_key -> 400
      const noKey = await request(app)
        .post(`/api/hub/comandas/${COMANDA_ID}/resolve-cancellation`)
        .send({
          clinic_id: CLINIC_ID,
          resolution: 'customer_credit',
          reason: 'Tutor solicitou crédito para próxima visita',
        });
      expect(noKey.status).toBe(400);

      const idemKey = '10000000-0000-4000-8000-000000000030';
      const first = await request(app)
        .post(`/api/hub/comandas/${COMANDA_ID}/resolve-cancellation`)
        .send({
          clinic_id: CLINIC_ID,
          resolution: 'customer_credit',
          reason: 'Tutor solicitou crédito para próxima visita',
          idempotency_key: idemKey,
        });
      expect(first.status).toBe(200);

      const credits = getMockSupabaseClient()._state.tables.hub_customer_credit_movements.filter(
        (m) => m.direction === 'in',
      );
      expect(credits).toHaveLength(1);
      expect(Number(credits[0].amount)).toBe(90);

      // Retry com mesma chave + mesmo payload -> replay idempotente (continua 1 crédito)
      const replay = await request(app)
        .post(`/api/hub/comandas/${COMANDA_ID}/resolve-cancellation`)
        .send({
          clinic_id: CLINIC_ID,
          resolution: 'customer_credit',
          reason: 'Tutor solicitou crédito para próxima visita',
          idempotency_key: idemKey,
        });
      expect(replay.status).toBe(200);
      expect(replay.body.replayed).toBe(true);
      expect(
        getMockSupabaseClient()._state.tables.hub_customer_credit_movements.filter(
          (m) => m.direction === 'in',
        ),
      ).toHaveLength(1);

      // Reuso da mesma chave com resolution diferente -> 409
      const mismatch = await request(app)
        .post(`/api/hub/comandas/${COMANDA_ID}/resolve-cancellation`)
        .send({
          clinic_id: CLINIC_ID,
          resolution: 'refund',
          reason: 'Tutor solicitou crédito para próxima visita',
          idempotency_key: idemKey,
        });
      expect(mismatch.status).toBe(409);
    });

    it('lançar adicional pós-fechamento exige idempotency_key, reabre comanda e reverte agendamento paid → done (sem desconto fantasma)', async () => {
      configureSupabaseMock({
        tables: baseTables({
          hub_comandas: [
            {
              id: COMANDA_ID,
              clinic_id: CLINIC_ID,
              unit_id: UNIT_ID,
              guardian_id: GUARDIAN_ID,
              pet_id: PET_ID,
              origin_type: 'appointment',
              origin_id: APPT_ID,
              status: 'fechada',
              subtotal_amount: 100,
              discount_amount: 10,
              total_amount: 90,
              finance_handoff_at: null,
              deleted_at: null,
            },
          ],
        }),
      });

      // Sem idempotency_key -> 400
      const noKey = await request(app)
        .post(`/api/hub/comandas/${COMANDA_ID}/items`)
        .send({
          clinic_id: CLINIC_ID,
          edit_context: 'caixa',
          items: [
            {
              description: 'Corte de unhas adicional',
              quantity: 1,
              unit_amount: 25,
              discount_amount: 0,
              item_kind: 'service',
            },
          ],
        });
      expect(noKey.status).toBe(400);

      const idemKey = '10000000-0000-4000-8000-000000000040';
      const added = await request(app)
        .post(`/api/hub/comandas/${COMANDA_ID}/items`)
        .send({
          clinic_id: CLINIC_ID,
          edit_context: 'caixa',
          idempotency_key: idemKey,
          items: [
            {
              description: 'Corte de unhas adicional',
              quantity: 1,
              unit_amount: 25,
              discount_amount: 0,
              item_kind: 'service',
            },
          ],
        });
      expect(added.status).toBe(201);
      // Saldo cobrável deve ser exatamente R$ 25,00 (sem desconto fantasma dos R$ 10 já consumidos!)
      expect(Number(added.body.balance_due)).toBe(25);

      await syncHubAppointmentPaidFromComanda({ clinicId: CLINIC_ID, comandaId: COMANDA_ID });
      const appt = getMockSupabaseClient()._state.tables.hub_appointments.find((a) => a.id === APPT_ID);
      expect(appt?.status).toBe('done');

      // Replay idempotente -> não duplica item adicional
      const replay = await request(app)
        .post(`/api/hub/comandas/${COMANDA_ID}/items`)
        .send({
          clinic_id: CLINIC_ID,
          edit_context: 'caixa',
          idempotency_key: idemKey,
          items: [
            {
              description: 'Corte de unhas adicional',
              quantity: 1,
              unit_amount: 25,
              discount_amount: 0,
              item_kind: 'service',
            },
          ],
        });
      expect(replay.status).toBe(200);
      expect(replay.body.replayed).toBe(true);
      expect(getMockSupabaseClient()._state.tables.hub_comanda_items).toHaveLength(2);
    });
  });
});
