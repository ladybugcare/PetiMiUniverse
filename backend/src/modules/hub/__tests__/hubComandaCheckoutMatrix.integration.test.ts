jest.mock('../../../config/supabase', () => require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule());
jest.mock('../../../middleware/authMiddleware', () =>
  require('../../../__tests__/helpers/authTestDouble').getAuthMiddlewareModule()
);

import request from 'supertest';
import app from '../../../app';
import { configureSupabaseMock, getMockSupabaseClient } from '../../../__tests__/helpers/supabaseTestDouble';
import {
  emptyBoardingTables,
  hotelReservationCheckedOut,
  TEST_CLINIC_ID,
  TEST_GUARDIAN_ID,
  TEST_PET_ID,
  TEST_RESERVATION_ID,
  TEST_UNIT_ID,
} from '../../../__tests__/helpers/fixtures/boarding';
import {
  bathServiceType,
  emptyPackageTables,
  hubPackageItemRow,
  hubPackageRow,
  TEST_PACKAGE_ID,
  TEST_SERVICE_TYPE_ID,
  TEST_CLINIC_ID as PKG_CLINIC_ID,
  TEST_GUARDIAN_ID as PKG_GUARDIAN_ID,
  TEST_PET_ID as PKG_PET_ID,
  TEST_UNIT_ID as PKG_UNIT_ID,
} from '../../../__tests__/helpers/fixtures/packages';

const CASH_SESSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const BATH_SERVICE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0001';
const CLINIC_SERVICE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0002';
const LT_SERVICE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0003';
const APPT_BATH_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0001';
const APPT_CLINIC_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0002';
const APPT_LT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
const GROOMING_SESSION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0001';
const GROOMING_EXTRA_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0002';
const ENCOUNTER_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001';
const EXAM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002';
const QUOTE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffff01';
const QUOTE_LINE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffff02';

function cashSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CASH_SESSION_ID,
    clinic_id: TEST_CLINIC_ID,
    unit_id: TEST_UNIT_ID,
    status: 'open',
    opening_balance: 100,
    opened_at: '2026-06-15T10:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

function serviceType(id: string, group: string, name: string) {
  return {
    id,
    clinic_id: TEST_CLINIC_ID,
    service_group: group,
    name,
    sale_amount: 100,
    deleted_at: null,
    active: true,
  };
}

function appointmentRow(id: string, serviceTypeId: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    clinic_id: TEST_CLINIC_ID,
    unit_id: TEST_UNIT_ID,
    pet_id: TEST_PET_ID,
    guardian_id: TEST_GUARDIAN_ID,
    starts_at: '2026-06-15T14:00:00.000Z',
    ends_at: '2026-06-15T15:00:00.000Z',
    status: 'done',
    title,
    hub_service_type_id: serviceTypeId,
    billing_waived_at: null,
    deleted_at: null,
    ...overrides,
  };
}

function appointmentService(id: string, appointmentId: string, serviceTypeId: string, amount: number) {
  return {
    id,
    appointment_id: appointmentId,
    hub_service_type_id: serviceTypeId,
    sale_amount_applied: amount,
    order_index: 0,
  };
}

function baseFinanceTables(extra: Record<string, unknown[]> = {}) {
  return {
    ...emptyBoardingTables(),
    hub_cash_sessions: [cashSessionRow()],
    hub_cash_movements: [] as Record<string, unknown>[],
    hub_grooming_session_extras: [] as Record<string, unknown>[],
    hub_vaccination_records: [] as Record<string, unknown>[],
    hub_prescriptions: [] as Record<string, unknown>[],
    hub_clinical_exams: [] as Record<string, unknown>[],
    hub_quote_lines: [] as Record<string, unknown>[],
    hub_quote_pets: [] as Record<string, unknown>[],
    hub_quote_line_pets: [] as Record<string, unknown>[],
    hub_customer_package_balances: [] as Record<string, unknown>[],
    hub_package_redemptions: [] as Record<string, unknown>[],
    ...extra,
  };
}

async function openComanda(body: Record<string, unknown>) {
  return request(app).post('/api/hub/comandas/open').send(body);
}

async function checkoutReceiveNow(comandaId: string, amount: number, opts?: { cashSessionId?: string | null; method?: string }) {
  const method = opts?.method ?? 'cash';
  const cashSessionId = opts?.cashSessionId === undefined ? CASH_SESSION_ID : opts.cashSessionId;
  return request(app)
    .post(`/api/hub/comandas/${comandaId}/checkout`)
    .send({
      clinic_id: TEST_CLINIC_ID,
      grouping: 'all',
      action: 'receive_now',
      payments: [
        {
          group_index: 0,
          amount,
          payment_method: method,
          ...(cashSessionId ? { cash_session_id: cashSessionId } : {}),
        },
      ],
    });
}

async function checkoutLeavePending(comandaId: string) {
  return request(app)
    .post(`/api/hub/comandas/${comandaId}/checkout`)
    .send({
      clinic_id: TEST_CLINIC_ID,
      grouping: 'all',
      action: 'leave_pending',
      due_date: '2026-06-20',
    });
}

describe('Matriz Caixa — open → checkout por origem', () => {
  describe('boarding_reservation', () => {
    beforeEach(() => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_boarding_reservations: [hotelReservationCheckedOut()],
        }),
      });
    });

    it('receive_now em dinheiro com sessão gera receivable + payment vinculados', async () => {
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'boarding_reservation',
        origin_id: TEST_RESERVATION_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;
      const total = Number(open.body.comanda.total_amount ?? open.body.items?.[0]?.line_total ?? 450);

      const pay = await checkoutReceiveNow(comandaId, total);
      expect(pay.status).toBe(201);
      expect(pay.body.receivable_ids?.length).toBeGreaterThanOrEqual(1);

      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments.length).toBeGreaterThanOrEqual(1);
      expect(payments[0]).toMatchObject({
        payment_method: 'cash',
        cash_session_id: CASH_SESSION_ID,
        amount: total,
      });

      const receivables = getMockSupabaseClient()._state.tables.hub_receivables ?? [];
      expect(receivables.length).toBeGreaterThanOrEqual(1);
      expect(Number(receivables[0].final_amount ?? receivables[0].original_amount)).toBe(total);
    });

    it('receive_now em dinheiro sem cash_session_id retorna 409', async () => {
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'boarding_reservation',
        origin_id: TEST_RESERVATION_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;
      const total = Number(open.body.comanda.total_amount ?? 450);

      const pay = await checkoutReceiveNow(comandaId, total, { cashSessionId: null });
      expect(pay.status).toBe(409);
      expect(pay.body.error).toMatch(/abra o caixa/i);
    });

    it('leave_pending cria receivable sem payment e marca handoff', async () => {
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'boarding_reservation',
        origin_id: TEST_RESERVATION_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const pending = await checkoutLeavePending(comandaId);
      expect(pending.status).toBe(201);
      expect(pending.body.receivable_ids?.length).toBeGreaterThanOrEqual(1);

      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments).toHaveLength(0);

      const comanda = (getMockSupabaseClient()._state.tables.hub_comandas ?? []).find((c) => c.id === comandaId);
      expect(comanda?.finance_handoff_at).toBeTruthy();
    });
  });

  describe.each([
    {
      label: 'banho_tosa',
      apptId: APPT_BATH_ID,
      serviceId: BATH_SERVICE_ID,
      group: 'banho_tosa',
      name: 'Banho E2E',
      amount: 80,
    },
    {
      label: 'clinica',
      apptId: APPT_CLINIC_ID,
      serviceId: CLINIC_SERVICE_ID,
      group: 'clinica',
      name: 'Consulta E2E',
      amount: 120,
    },
    {
      label: 'leva_traz',
      apptId: APPT_LT_ID,
      serviceId: LT_SERVICE_ID,
      group: 'leva_traz',
      name: 'Leva e Traz E2E',
      amount: 45,
    },
  ])('appointment ($label)', ({ apptId, serviceId, group, name, amount }) => {
    beforeEach(() => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_service_types: [serviceType(serviceId, group, name)],
          hub_appointments: [appointmentRow(apptId, serviceId, name)],
          hub_appointment_services: [
            appointmentService(`${apptId}-svc`, apptId, serviceId, amount),
          ],
        }),
      });
    });

    it('open + receive_now liquida o agendamento', async () => {
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'appointment',
        origin_id: apptId,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const pay = await checkoutReceiveNow(comandaId, amount);
      expect(pay.status).toBe(201);
      expect(pay.body.receivable_ids?.length).toBe(1);

      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments[0]).toMatchObject({
        payment_method: 'cash',
        cash_session_id: CASH_SESSION_ID,
        amount,
      });
    });
  });

  describe('herança financial_notes do agendamento', () => {
    it('copia financial_notes para notes da comanda na abertura', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_service_types: [serviceType(CLINIC_SERVICE_ID, 'clinica', 'Consulta')],
          hub_appointments: [
            appointmentRow(APPT_CLINIC_ID, CLINIC_SERVICE_ID, 'Consulta', {
              financial_notes: 'Tutor pediu parcelamento em 2x',
            }),
          ],
          hub_appointment_services: [
            appointmentService(`${APPT_CLINIC_ID}-svc`, APPT_CLINIC_ID, CLINIC_SERVICE_ID, 120),
          ],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'appointment',
        origin_id: APPT_CLINIC_ID,
      });
      expect(open.status).toBe(201);
      expect(open.body.comanda.notes).toBe('Tutor pediu parcelamento em 2x');
    });
  });

  describe('grooming_session (walk-in closed)', () => {
    beforeEach(() => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_grooming_sessions: [
            {
              id: GROOMING_SESSION_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              hub_appointment_id: null,
              grooming_stage: 'closed',
              billing_waived_at: null,
              deleted_at: null,
            },
          ],
          hub_grooming_session_extras: [
            {
              id: GROOMING_EXTRA_ID,
              clinic_id: TEST_CLINIC_ID,
              hub_grooming_session_id: GROOMING_SESSION_ID,
              hub_service_type_id: BATH_SERVICE_ID,
              name_snapshot: 'Banho walk-in',
              sale_amount_snapshot: 70,
              deleted_at: null,
            },
          ],
          hub_service_types: [serviceType(BATH_SERVICE_ID, 'banho_tosa', 'Banho')],
        }),
      });
    });

    it('open + receive_now liquida extras da sessão', async () => {
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'grooming_session',
        origin_id: GROOMING_SESSION_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const pay = await checkoutReceiveNow(comandaId, 70);
      expect(pay.status).toBe(201);
      expect(pay.body.receivable_ids?.length).toBe(1);

      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments[0]).toMatchObject({ amount: 70, cash_session_id: CASH_SESSION_ID });
    });
  });

  describe('banho agendado: appointment ↔ grooming_session (mesma cobrança)', () => {
    function linkedBathTables() {
      return baseFinanceTables({
        hub_service_types: [serviceType(BATH_SERVICE_ID, 'banho_tosa', 'Banho')],
        hub_appointments: [appointmentRow(APPT_BATH_ID, BATH_SERVICE_ID, 'Banho')],
        hub_appointment_services: [
          appointmentService(`${APPT_BATH_ID}-svc`, APPT_BATH_ID, BATH_SERVICE_ID, 80),
        ],
        hub_grooming_sessions: [
          {
            id: GROOMING_SESSION_ID,
            clinic_id: TEST_CLINIC_ID,
            unit_id: TEST_UNIT_ID,
            guardian_id: TEST_GUARDIAN_ID,
            pet_id: TEST_PET_ID,
            hub_appointment_id: APPT_BATH_ID,
            grooming_stage: 'closed',
            billing_waived_at: null,
            deleted_at: null,
            created_at: '2026-06-15T14:30:00.000Z',
          },
        ],
      });
    }

    it('abre pela sessão e reusa ao abrir pelo agendamento', async () => {
      configureSupabaseMock({ tables: linkedBathTables() });
      const first = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'grooming_session',
        origin_id: GROOMING_SESSION_ID,
      });
      expect(first.status).toBe(201);
      const comandaId = first.body.comanda.id as string;
      expect(Number(first.body.comanda.total_amount)).toBe(80);

      const second = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'appointment',
        origin_id: APPT_BATH_ID,
      });
      expect(second.status).toBe(200);
      expect(second.body.comanda.id).toBe(comandaId);
      expect(
        (getMockSupabaseClient()._state.tables.hub_comandas ?? []).filter(
          (c) => !c.deleted_at && c.status === 'aberta',
        ),
      ).toHaveLength(1);
    });

    it('abre pelo agendamento e reusa ao abrir pela sessão', async () => {
      configureSupabaseMock({ tables: linkedBathTables() });
      const first = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'appointment',
        origin_id: APPT_BATH_ID,
      });
      expect(first.status).toBe(201);
      const comandaId = first.body.comanda.id as string;

      const second = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'grooming_session',
        origin_id: GROOMING_SESSION_ID,
      });
      expect(second.status).toBe(200);
      expect(second.body.comanda.id).toBe(comandaId);
      expect(
        (getMockSupabaseClient()._state.tables.hub_comandas ?? []).filter(
          (c) => !c.deleted_at && c.status === 'aberta',
        ),
      ).toHaveLength(1);
    });

    it('opens paralelos appointment + sessão geram uma única comanda', async () => {
      configureSupabaseMock({ tables: linkedBathTables() });
      const [a, b] = await Promise.all([
        openComanda({
          clinic_id: TEST_CLINIC_ID,
          origin_type: 'appointment',
          origin_id: APPT_BATH_ID,
        }),
        openComanda({
          clinic_id: TEST_CLINIC_ID,
          origin_type: 'grooming_session',
          origin_id: GROOMING_SESSION_ID,
        }),
      ]);
      expect([a.status, b.status].every((s) => s === 200 || s === 201)).toBe(true);
      expect(a.body.comanda.id).toBe(b.body.comanda.id);
      expect(
        (getMockSupabaseClient()._state.tables.hub_comandas ?? []).filter(
          (c) => !c.deleted_at && c.status === 'aberta',
        ),
      ).toHaveLength(1);
    });
  });

  describe('encounter (completed + exame)', () => {
    beforeEach(() => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_encounters: [
            {
              id: ENCOUNTER_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              pet_id: TEST_PET_ID,
              status: 'completed',
              billing_waived_at: null,
              hub_appointment_id: null,
              hub_case_id: null,
              deleted_at: null,
            },
          ],
          hub_clinical_exams: [
            {
              id: EXAM_ID,
              clinic_id: TEST_CLINIC_ID,
              hub_encounter_id: ENCOUNTER_ID,
              exam_type: 'Hemograma',
              lab_kind: 'internal',
              lab_name: 'Lab interno',
              external_lab_name: null,
              price: 95,
              status: 'requested',
              deleted_at: null,
            },
          ],
        }),
      });
    });

    it('open encounter não cobra pedido de exame PDF (regra clínica vigente)', async () => {
      // Regra (ecba733b / hubComandasController): pedido de exame PDF não entra na comanda.
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'encounter',
        origin_id: ENCOUNTER_ID,
      });
      expect(open.status).toBe(201);
      const items = (open.body.detail?.items ?? open.body.items ?? []) as Array<{
        origin_type?: string | null;
        description?: string;
        line_total?: number;
      }>;
      const examLines = items.filter(
        (it) =>
          String(it.origin_type ?? '') === 'clinical_exam' ||
          /hemograma|exame/i.test(String(it.description ?? '')),
      );
      expect(examLines).toHaveLength(0);
      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments.some((p: { amount?: number }) => Number(p.amount) === 95)).toBe(false);
    });
  });

  describe('quote (accepted)', () => {
    beforeEach(() => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_quotes: [
            {
              id: QUOTE_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              status: 'accepted',
              billing_state: 'awaiting_billing',
              billing_waived_at: null,
              client_notes: null,
              deleted_at: null,
            },
          ],
          hub_quote_lines: [
            {
              id: QUOTE_LINE_ID,
              quote_id: QUOTE_ID,
              hub_service_type_id: BATH_SERVICE_ID,
              description: 'Banho orçado',
              quantity: 1,
              unit_price: 90,
              discount_amount: 0,
              line_total: 90,
              sort_order: 0,
            },
          ],
          hub_service_types: [serviceType(BATH_SERVICE_ID, 'banho_tosa', 'Banho')],
        }),
      });
    });

    it('open + receive_now marca quote como receivable_created', async () => {
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'quote',
        origin_id: QUOTE_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const pay = await checkoutReceiveNow(comandaId, 90);
      expect(pay.status).toBe(201);

      const quote = (getMockSupabaseClient()._state.tables.hub_quotes ?? [])[0];
      expect(quote?.billing_state).toBe('receivable_created');

      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments[0]).toMatchObject({ amount: 90, cash_session_id: CASH_SESSION_ID });
    });

    it('herda notes e client_notes do orçamento na abertura', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_quotes: [
            {
              id: QUOTE_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              status: 'accepted',
              billing_state: 'awaiting_billing',
              billing_waived_at: null,
              notes: 'Desconto 10% acordado no comercial',
              client_notes: 'Mensagem ao tutor no PDF',
              deleted_at: null,
            },
          ],
          hub_quote_lines: [
            {
              id: QUOTE_LINE_ID,
              quote_id: QUOTE_ID,
              hub_service_type_id: BATH_SERVICE_ID,
              description: 'Banho orçado',
              quantity: 1,
              unit_price: 90,
              discount_amount: 0,
              line_total: 90,
              sort_order: 0,
            },
          ],
          hub_service_types: [serviceType(BATH_SERVICE_ID, 'banho_tosa', 'Banho')],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'quote',
        origin_id: QUOTE_ID,
      });
      expect(open.status).toBe(201);
      expect(open.body.comanda.notes).toBe('Desconto 10% acordado no comercial');
      expect(open.body.comanda.client_notes).toBe('Mensagem ao tutor no PDF');
    });

    it('comanda e recebível usam o total com desconto percentual', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_quotes: [
            {
              id: QUOTE_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              status: 'accepted',
              billing_state: 'awaiting_billing',
              billing_waived_at: null,
              client_notes: null,
              discount_kind: 'percent',
              discount_value: 10,
              total_amount: 81,
              deleted_at: null,
            },
          ],
          hub_quote_lines: [
            {
              id: QUOTE_LINE_ID,
              quote_id: QUOTE_ID,
              hub_service_type_id: BATH_SERVICE_ID,
              description: 'Banho orçado',
              quantity: 1,
              unit_price: 90,
              discount_amount: 0,
              line_total: 90,
              sort_order: 0,
            },
          ],
          hub_service_types: [serviceType(BATH_SERVICE_ID, 'banho_tosa', 'Banho')],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'quote',
        origin_id: QUOTE_ID,
      });
      expect(open.status).toBe(201);
      expect(Number(open.body.comanda.subtotal_amount)).toBe(90);
      expect(Number(open.body.comanda.discount_amount)).toBe(9);
      expect(Number(open.body.comanda.total_amount)).toBe(81);

      const rec = await request(app).post('/api/hub/finance/receivables').send({
        clinic_id: TEST_CLINIC_ID,
        source_type: 'quote',
        source_id: QUOTE_ID,
      });
      expect(rec.status).toBe(201);
      expect(Number(rec.body.receivable.original_amount)).toBe(90);
      expect(Number(rec.body.receivable.final_amount)).toBe(81);
    });

    it('comanda e recebível usam o total com desconto fixo', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_quotes: [
            {
              id: QUOTE_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              status: 'accepted',
              billing_state: 'awaiting_billing',
              billing_waived_at: null,
              client_notes: null,
              discount_kind: 'fixed',
              discount_value: 15,
              total_amount: 75,
              deleted_at: null,
            },
          ],
          hub_quote_lines: [
            {
              id: QUOTE_LINE_ID,
              quote_id: QUOTE_ID,
              hub_service_type_id: BATH_SERVICE_ID,
              description: 'Banho orçado',
              quantity: 1,
              unit_price: 90,
              discount_amount: 0,
              line_total: 90,
              sort_order: 0,
            },
          ],
          hub_service_types: [serviceType(BATH_SERVICE_ID, 'banho_tosa', 'Banho')],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'quote',
        origin_id: QUOTE_ID,
      });
      expect(open.status).toBe(201);
      expect(Number(open.body.comanda.discount_amount)).toBe(15);
      expect(Number(open.body.comanda.total_amount)).toBe(75);

      const rec = await request(app).post('/api/hub/finance/receivables').send({
        clinic_id: TEST_CLINIC_ID,
        source_type: 'quote',
        source_id: QUOTE_ID,
      });
      expect(rec.status).toBe(201);
      expect(Number(rec.body.receivable.original_amount)).toBe(90);
      expect(Number(rec.body.receivable.final_amount)).toBe(75);
    });

    it('reabrir quote (2º open e concorrentes) devolve a mesma comanda com desconto', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_quotes: [
            {
              id: QUOTE_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              status: 'accepted',
              billing_state: 'awaiting_billing',
              billing_waived_at: null,
              client_notes: null,
              discount_kind: 'fixed',
              discount_value: 10,
              total_amount: 95,
              deleted_at: null,
            },
          ],
          hub_quote_lines: [
            {
              id: QUOTE_LINE_ID,
              quote_id: QUOTE_ID,
              hub_service_type_id: BATH_SERVICE_ID,
              description: 'Banho',
              quantity: 1,
              unit_price: 80,
              discount_amount: 0,
              line_total: 80,
              sort_order: 0,
            },
            {
              id: 'ffffffff-ffff-4fff-8fff-ffffffffff03',
              quote_id: QUOTE_ID,
              hub_service_type_id: BATH_SERVICE_ID,
              description: 'Hidratação',
              quantity: 1,
              unit_price: 25,
              discount_amount: 0,
              line_total: 25,
              sort_order: 1,
            },
          ],
          hub_service_types: [serviceType(BATH_SERVICE_ID, 'banho_tosa', 'Banho')],
        }),
      });

      const body = {
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'quote',
        origin_id: QUOTE_ID,
        unit_id: TEST_UNIT_ID,
      };

      const first = await openComanda(body);
      expect(first.status).toBe(201);
      const comandaId = first.body.comanda.id as string;
      expect(Number(first.body.comanda.discount_amount)).toBe(10);
      expect(Number(first.body.comanda.total_amount)).toBe(95);
      expect(Number(first.body.balance_due)).toBe(95);
      expect((first.body.items as unknown[]).length).toBe(2);

      const second = await openComanda(body);
      expect(second.status).toBe(200);
      expect(second.body.comanda.id).toBe(comandaId);
      expect(Number(second.body.comanda.total_amount)).toBe(95);
      expect(Number(second.body.balance_due)).toBe(95);
      expect((second.body.items as unknown[]).length).toBe(2);

      const [a, b] = await Promise.all([openComanda(body), openComanda(body)]);
      expect([a.status, b.status].every((s) => s === 200 || s === 201)).toBe(true);
      expect(a.body.comanda.id).toBe(comandaId);
      expect(b.body.comanda.id).toBe(comandaId);
      expect((getMockSupabaseClient()._state.tables.hub_comandas ?? []).filter((c) => c.origin_id === QUOTE_ID)).toHaveLength(1);
    });
  });

  describe('package', () => {
    const PKG_CASH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0099';

    beforeEach(() => {
      configureSupabaseMock({
        tables: {
          ...emptyPackageTables(),
          hub_service_types: [bathServiceType()],
          hub_packages: [hubPackageRow()],
          hub_package_items: [hubPackageItemRow()],
          hub_cash_sessions: [
            {
              id: PKG_CASH_ID,
              clinic_id: PKG_CLINIC_ID,
              unit_id: PKG_UNIT_ID,
              status: 'open',
              opening_balance: 50,
              opened_at: '2026-06-15T10:00:00.000Z',
              deleted_at: null,
            },
          ],
        },
      });
    });

    it('open + receive_now liquida venda de pacote', async () => {
      const open = await openComanda({
        clinic_id: PKG_CLINIC_ID,
        origin_type: 'package',
        package_id: TEST_PACKAGE_ID,
        guardian_id: PKG_GUARDIAN_ID,
        pet_id: PKG_PET_ID,
        unit_id: PKG_UNIT_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;
      const total = Number(open.body.comanda.total_amount ?? open.body.items?.[0]?.line_total ?? 500);

      const pay = await request(app)
        .post(`/api/hub/comandas/${comandaId}/checkout`)
        .send({
          clinic_id: PKG_CLINIC_ID,
          grouping: 'all',
          action: 'receive_now',
          payments: [
            {
              group_index: 0,
              amount: total,
              payment_method: 'cash',
              cash_session_id: PKG_CASH_ID,
            },
          ],
        });

      expect(pay.status).toBe(201);
      expect(pay.body.receivable_ids?.length).toBeGreaterThanOrEqual(1);

      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments.some((p) => p.cash_session_id === PKG_CASH_ID)).toBe(true);

      const balances = getMockSupabaseClient()._state.tables.hub_customer_package_balances ?? [];
      expect(balances.length).toBeGreaterThanOrEqual(1);
      expect(balances.every((b) => b.status === 'active')).toBe(true);
    });

    it('leave_pending cria saldo pending (não usável)', async () => {
      const open = await openComanda({
        clinic_id: PKG_CLINIC_ID,
        origin_type: 'package',
        package_id: TEST_PACKAGE_ID,
        guardian_id: PKG_GUARDIAN_ID,
        pet_id: PKG_PET_ID,
        unit_id: PKG_UNIT_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const handoff = await request(app)
        .post(`/api/hub/comandas/${comandaId}/checkout`)
        .send({
          clinic_id: PKG_CLINIC_ID,
          grouping: 'all',
          action: 'leave_pending',
          due_date: '2026-07-01',
        });
      expect(handoff.status).toBe(201);

      const balances = getMockSupabaseClient()._state.tables.hub_customer_package_balances ?? [];
      expect(balances.length).toBeGreaterThanOrEqual(1);
      expect(balances.every((b) => b.status === 'pending')).toBe(true);

      const list = await request(app)
        .get(`/api/hub/guardians/${PKG_GUARDIAN_ID}/package-balances`)
        .query({ clinic_id: PKG_CLINIC_ID });
      expect(list.status).toBe(200);
      const rows = Array.isArray(list.body) ? list.body : list.body.balances ?? [];
      expect((rows as unknown[]).length).toBe(0);
    });

    it('pagamento parcial mantém saldo pending; quitação ativa', async () => {
      const open = await openComanda({
        clinic_id: PKG_CLINIC_ID,
        origin_type: 'package',
        package_id: TEST_PACKAGE_ID,
        guardian_id: PKG_GUARDIAN_ID,
        pet_id: PKG_PET_ID,
        unit_id: PKG_UNIT_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;
      const total = Number(open.body.comanda.total_amount ?? open.body.items?.[0]?.line_total ?? 500);
      const half = Math.round((total / 2) * 100) / 100;

      const partial = await request(app)
        .post(`/api/hub/comandas/${comandaId}/checkout`)
        .send({
          clinic_id: PKG_CLINIC_ID,
          grouping: 'all',
          action: 'receive_now',
          payments: [
            {
              group_index: 0,
              amount: half,
              payment_method: 'pix',
            },
          ],
        });
      expect(partial.status).toBe(201);
      let balances = getMockSupabaseClient()._state.tables.hub_customer_package_balances ?? [];
      expect(balances.every((b) => b.status === 'pending')).toBe(true);

      const receivableId = partial.body.receivable_ids[0] as string;
      const rest = Math.round((total - half) * 100) / 100;
      const settle = await request(app)
        .post(`/api/hub/finance/receivables/${receivableId}/payments`)
        .send({
          clinic_id: PKG_CLINIC_ID,
          amount: rest,
          payment_method: 'pix',
        });
      expect(settle.status).toBe(201);
      expect(settle.body.receivable_status).toBe('paid');

      balances = getMockSupabaseClient()._state.tables.hub_customer_package_balances ?? [];
      expect(balances.every((b) => b.status === 'active')).toBe(true);
    });
  });

  describe('pagamento misto + troco', () => {
    it('receive_now aceita PIX + cartão no mesmo group_index', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_boarding_reservations: [hotelReservationCheckedOut()],
        }),
      });
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'boarding_reservation',
        origin_id: TEST_RESERVATION_ID,
        unit_id: TEST_UNIT_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;
      const total = Number(open.body.comanda.total_amount ?? 0);
      expect(total).toBeGreaterThan(0);
      const half = Math.round((total / 2) * 100) / 100;
      const rest = Math.round((total - half) * 100) / 100;

      const pay = await request(app)
        .post(`/api/hub/comandas/${comandaId}/checkout`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          grouping: 'all',
          action: 'receive_now',
          payments: [
            {
              group_index: 0,
              amount: half,
              payment_method: 'pix',
              idempotency_key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0201',
            },
            {
              group_index: 0,
              amount: rest,
              payment_method: 'credit_card',
              idempotency_key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0202',
            },
          ],
        });
      expect(pay.status).toBe(201);
      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments).toHaveLength(2);
      expect(payments.map((p) => p.payment_method).sort()).toEqual(['credit_card', 'pix']);
    });

    it('cash com tendered grava colunas de troco e amount = valor aplicado', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_boarding_reservations: [hotelReservationCheckedOut()],
        }),
      });
      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'boarding_reservation',
        origin_id: TEST_RESERVATION_ID,
        unit_id: TEST_UNIT_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;
      const total = Number(open.body.comanda.total_amount ?? 0);

      const pay = await request(app)
        .post(`/api/hub/comandas/${comandaId}/checkout`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          grouping: 'all',
          action: 'receive_now',
          payments: [
            {
              group_index: 0,
              amount: total,
              payment_method: 'cash',
              cash_session_id: CASH_SESSION_ID,
              tendered_amount: total + 50,
              idempotency_key: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0203',
            },
          ],
        });
      expect(pay.status).toBe(201);
      const payment = (getMockSupabaseClient()._state.tables.hub_payments ?? [])[0];
      expect(Number(payment.amount)).toBe(total);
      expect(Number(payment.tendered_amount)).toBe(total + 50);
      expect(Number(payment.change_amount)).toBe(50);
      expect(String(payment.notes ?? '')).toMatch(/Troco/i);
    });
  });

  describe('sessão de caixa', () => {
    it('POST /finance/cash-sessions/open retorna 409 se já houver sessão aberta', async () => {
      configureSupabaseMock({
        tables: {
          ...emptyBoardingTables(),
          hub_cash_sessions: [cashSessionRow()],
          hub_staff_members: [],
        },
      });

      const res = await request(app)
        .post('/api/hub/finance/cash-sessions/open')
        .send({
          clinic_id: TEST_CLINIC_ID,
          unit_id: TEST_UNIT_ID,
          opening_balance: 50,
        });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/já existe caixa aberto/i);
      expect(res.body.previous_session_id).toBe(CASH_SESSION_ID);
    });

    it('receive_now com pix sem sessão também liquida (não exige caixa)', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_boarding_reservations: [hotelReservationCheckedOut()],
          hub_cash_sessions: [],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'boarding_reservation',
        origin_id: TEST_RESERVATION_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;
      const total = Number(open.body.comanda.total_amount ?? 450);

      const pay = await checkoutReceiveNow(comandaId, total, { method: 'pix', cashSessionId: null });
      expect(pay.status).toBe(201);

      const payments = getMockSupabaseClient()._state.tables.hub_payments ?? [];
      expect(payments[0]).toMatchObject({ payment_method: 'pix' });
      expect(payments[0].cash_session_id == null).toBe(true);
    });
  });

  describe('manual + produto (venda balcão)', () => {
    const INV_ITEM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0099';
    const INV_LOT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0099';

    function productStockTables(purchaseQty: number) {
      return baseFinanceTables({
        hub_inventory_items: [
          {
            id: INV_ITEM_ID,
            clinic_id: TEST_CLINIC_ID,
            name: 'Coleira',
            sale_amount: 45,
            cost_amount: 20,
            deleted_at: null,
            active: true,
          },
        ],
        hub_inventory_lots: [
          {
            id: INV_LOT_ID,
            clinic_id: TEST_CLINIC_ID,
            item_id: INV_ITEM_ID,
            lot_code: 'L-BALCAO',
            expiry_date: null,
          },
        ],
        hub_stock_movements: [
          {
            clinic_id: TEST_CLINIC_ID,
            item_id: INV_ITEM_ID,
            lot_id: INV_LOT_ID,
            movement_type: 'purchase_in',
            qty: purchaseQty,
          },
        ],
      });
    }

    it('checkout com produto+lote gera sale_out', async () => {
      configureSupabaseMock({ tables: productStockTables(5) });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'manual',
        guardian_id: TEST_GUARDIAN_ID,
        unit_id: TEST_UNIT_ID,
        manual_lines: [],
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const add = await request(app)
        .post(`/api/hub/comandas/${comandaId}/items`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          items: [
            {
              description: 'Coleira',
              quantity: 2,
              unit_amount: 45,
              item_kind: 'product',
              hub_inventory_item_id: INV_ITEM_ID,
              hub_inventory_lot_id: INV_LOT_ID,
            },
          ],
        });
      expect(add.status).toBe(201);

      const pay = await checkoutReceiveNow(comandaId, 90);
      expect(pay.status).toBe(201);
      expect(pay.body.receivable_ids?.length).toBeGreaterThanOrEqual(1);

      const movements = getMockSupabaseClient()._state.tables.hub_stock_movements ?? [];
      const saleOuts = movements.filter((m) => m.movement_type === 'sale_out');
      expect(saleOuts).toHaveLength(1);
      expect(saleOuts[0]).toMatchObject({
        item_id: INV_ITEM_ID,
        lot_id: INV_LOT_ID,
        qty: 2,
        reference_type: 'hub_comanda_item',
      });
    });

    it('venda avulsa sem tutor: open + checkout cash gera sale_out e recebível sem guardian', async () => {
      configureSupabaseMock({ tables: productStockTables(5) });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'manual',
        unit_id: TEST_UNIT_ID,
        manual_lines: [],
      });
      expect(open.status).toBe(201);
      expect(open.body.comanda.guardian_id == null).toBe(true);
      const comandaId = open.body.comanda.id as string;

      const add = await request(app)
        .post(`/api/hub/comandas/${comandaId}/items`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          items: [
            {
              description: 'Coleira',
              quantity: 1,
              unit_amount: 45,
              item_kind: 'product',
              hub_inventory_item_id: INV_ITEM_ID,
              hub_inventory_lot_id: INV_LOT_ID,
            },
          ],
        });
      expect(add.status).toBe(201);

      const pay = await checkoutReceiveNow(comandaId, 45);
      expect(pay.status).toBe(201);

      const receivables = getMockSupabaseClient()._state.tables.hub_receivables ?? [];
      expect(receivables).toHaveLength(1);
      expect(receivables[0].guardian_id == null).toBe(true);

      const saleOuts = (getMockSupabaseClient()._state.tables.hub_stock_movements ?? []).filter(
        (m) => m.movement_type === 'sale_out',
      );
      expect(saleOuts).toHaveLength(1);
    });

    it('venda avulsa sem tutor: crédito do cliente retorna 409', async () => {
      configureSupabaseMock({ tables: productStockTables(5) });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'manual',
        unit_id: TEST_UNIT_ID,
        manual_lines: [],
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const add = await request(app)
        .post(`/api/hub/comandas/${comandaId}/items`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          items: [
            {
              description: 'Coleira',
              quantity: 1,
              unit_amount: 45,
              item_kind: 'product',
              hub_inventory_item_id: INV_ITEM_ID,
              hub_inventory_lot_id: INV_LOT_ID,
            },
          ],
        });
      expect(add.status).toBe(201);

      const pay = await checkoutReceiveNow(comandaId, 45, { method: 'customer_credit' });
      expect(pay.status).toBe(409);
      expect(pay.body.error).toMatch(/sem tutor/i);
    });

    it('addItems com estoque insuficiente retorna 400 (falha cedo)', async () => {
      configureSupabaseMock({ tables: productStockTables(1) });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'manual',
        guardian_id: TEST_GUARDIAN_ID,
        unit_id: TEST_UNIT_ID,
        manual_lines: [],
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const add = await request(app)
        .post(`/api/hub/comandas/${comandaId}/items`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          items: [
            {
              description: 'Coleira',
              quantity: 3,
              unit_amount: 45,
              item_kind: 'product',
              hub_inventory_item_id: INV_ITEM_ID,
              hub_inventory_lot_id: INV_LOT_ID,
            },
          ],
        });
      expect(add.status).toBe(400);
      expect(add.body.error).toMatch(/insuficiente/i);

      const items = getMockSupabaseClient()._state.tables.hub_comanda_items ?? [];
      expect(items.filter((it) => it.comanda_id === comandaId)).toHaveLength(0);
      const saleOuts = (getMockSupabaseClient()._state.tables.hub_stock_movements ?? []).filter(
        (m) => m.movement_type === 'sale_out',
      );
      expect(saleOuts).toHaveLength(0);
    });

    it('addItems rejeita lote que não pertence ao item', async () => {
      const OTHER_ITEM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0199';
      const OTHER_LOT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0199';
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_inventory_items: [
            {
              id: INV_ITEM_ID,
              clinic_id: TEST_CLINIC_ID,
              name: 'Coleira',
              sale_amount: 45,
              cost_amount: 20,
              deleted_at: null,
              active: true,
            },
            {
              id: OTHER_ITEM_ID,
              clinic_id: TEST_CLINIC_ID,
              name: 'Shampoo',
              sale_amount: 50,
              cost_amount: 10,
              deleted_at: null,
              active: true,
            },
          ],
          hub_inventory_lots: [
            {
              id: INV_LOT_ID,
              clinic_id: TEST_CLINIC_ID,
              item_id: INV_ITEM_ID,
              lot_code: 'L-BALCAO',
              expiry_date: null,
            },
            {
              id: OTHER_LOT_ID,
              clinic_id: TEST_CLINIC_ID,
              item_id: OTHER_ITEM_ID,
              lot_code: 'L-OUTRO',
              expiry_date: null,
            },
          ],
          hub_stock_movements: [
            {
              clinic_id: TEST_CLINIC_ID,
              item_id: INV_ITEM_ID,
              lot_id: INV_LOT_ID,
              movement_type: 'purchase_in',
              qty: 5,
            },
            {
              clinic_id: TEST_CLINIC_ID,
              item_id: OTHER_ITEM_ID,
              lot_id: OTHER_LOT_ID,
              movement_type: 'purchase_in',
              qty: 5,
            },
          ],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'manual',
        guardian_id: TEST_GUARDIAN_ID,
        unit_id: TEST_UNIT_ID,
        manual_lines: [],
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const add = await request(app)
        .post(`/api/hub/comandas/${comandaId}/items`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          items: [
            {
              description: 'Coleira',
              quantity: 1,
              unit_amount: 45,
              item_kind: 'product',
              hub_inventory_item_id: INV_ITEM_ID,
              hub_inventory_lot_id: OTHER_LOT_ID,
            },
          ],
        });
      expect(add.status).toBe(400);
      expect(add.body.error).toMatch(/não pertence/i);
    });

    it('patchItem corrige lote inconsistente e permite checkout', async () => {
      const OTHER_ITEM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0299';
      const OTHER_LOT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0299';
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_inventory_items: [
            {
              id: INV_ITEM_ID,
              clinic_id: TEST_CLINIC_ID,
              name: 'Coleira',
              sale_amount: 45,
              cost_amount: 20,
              deleted_at: null,
              active: true,
            },
            {
              id: OTHER_ITEM_ID,
              clinic_id: TEST_CLINIC_ID,
              name: 'Shampoo',
              sale_amount: 50,
              cost_amount: 10,
              deleted_at: null,
              active: true,
            },
          ],
          hub_inventory_lots: [
            {
              id: INV_LOT_ID,
              clinic_id: TEST_CLINIC_ID,
              item_id: INV_ITEM_ID,
              lot_code: 'L-BALCAO',
              expiry_date: null,
            },
            {
              id: OTHER_LOT_ID,
              clinic_id: TEST_CLINIC_ID,
              item_id: OTHER_ITEM_ID,
              lot_code: 'L-ERRADO',
              expiry_date: null,
            },
          ],
          hub_stock_movements: [
            {
              clinic_id: TEST_CLINIC_ID,
              item_id: INV_ITEM_ID,
              lot_id: INV_LOT_ID,
              movement_type: 'purchase_in',
              qty: 5,
            },
          ],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'manual',
        guardian_id: TEST_GUARDIAN_ID,
        unit_id: TEST_UNIT_ID,
        manual_lines: [],
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const add = await request(app)
        .post(`/api/hub/comandas/${comandaId}/items`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          items: [
            {
              description: 'Coleira',
              quantity: 1,
              unit_amount: 45,
              item_kind: 'product',
              hub_inventory_item_id: INV_ITEM_ID,
              hub_inventory_lot_id: INV_LOT_ID,
            },
          ],
        });
      expect(add.status).toBe(201);

      const inserted = (getMockSupabaseClient()._state.tables.hub_comanda_items ?? []).find(
        (it) => it.comanda_id === comandaId,
      );
      expect(inserted?.id).toBeTruthy();
      // Simula dado inconsistente legado (ex.: QA / bug antigo de persistência).
      inserted!.hub_inventory_lot_id = OTHER_LOT_ID;

      const badPatch = await request(app)
        .patch(`/api/hub/comandas/${comandaId}/items/${inserted!.id}`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          quantity: 1,
          unit_amount: 45,
          discount_amount: 0,
        });
      expect(badPatch.status).toBe(400);
      expect(badPatch.body.error).toMatch(/não pertence/i);

      const fix = await request(app)
        .patch(`/api/hub/comandas/${comandaId}/items/${inserted!.id}`)
        .send({
          clinic_id: TEST_CLINIC_ID,
          quantity: 1,
          unit_amount: 45,
          discount_amount: 0,
          hub_inventory_lot_id: INV_LOT_ID,
        });
      expect(fix.status).toBe(200);
      const fixed = (getMockSupabaseClient()._state.tables.hub_comanda_items ?? []).find(
        (it) => it.id === inserted!.id,
      );
      expect(fixed?.hub_inventory_lot_id).toBe(INV_LOT_ID);

      const pay = await checkoutReceiveNow(comandaId, 45);
      expect(pay.status).toBe(201);
    });
  });

  describe('vaccination sem lote', () => {
    const VAX_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0099';
    const VAX_ITEM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0099';

    it('checkout recusa linha de vacina com item e sem lote', async () => {
      configureSupabaseMock({
        tables: baseFinanceTables({
          hub_encounters: [
            {
              id: ENCOUNTER_ID,
              clinic_id: TEST_CLINIC_ID,
              unit_id: TEST_UNIT_ID,
              guardian_id: TEST_GUARDIAN_ID,
              pet_id: TEST_PET_ID,
              status: 'completed',
              billing_waived_at: null,
              hub_appointment_id: null,
              hub_case_id: null,
              deleted_at: null,
            },
          ],
          hub_inventory_items: [
            {
              id: VAX_ITEM_ID,
              clinic_id: TEST_CLINIC_ID,
              name: 'Vacina Raiva',
              sale_amount: 120,
              cost_amount: 16,
              deleted_at: null,
              active: true,
            },
          ],
          hub_vaccination_records: [
            {
              id: VAX_ID,
              clinic_id: TEST_CLINIC_ID,
              hub_encounter_id: ENCOUNTER_ID,
              vaccine_name: 'Vacina Raiva',
              source: 'in_clinic',
              hub_inventory_item_id: VAX_ITEM_ID,
              hub_inventory_lot_id: null,
              price: 120,
              stock_movement_id: null,
              deleted_at: null,
            },
          ],
        }),
      });

      const open = await openComanda({
        clinic_id: TEST_CLINIC_ID,
        origin_type: 'encounter',
        origin_id: ENCOUNTER_ID,
      });
      expect(open.status).toBe(201);
      const comandaId = open.body.comanda.id as string;

      const items = getMockSupabaseClient()._state.tables.hub_comanda_items ?? [];
      const vaxLine = items.find((it) => it.origin_type === 'vaccination');
      expect(vaxLine).toBeTruthy();
      expect(vaxLine?.hub_inventory_lot_id ?? null).toBeNull();

      const pay = await checkoutReceiveNow(comandaId, 120);
      expect(pay.status).toBe(400);
      expect(String(pay.body.error)).toMatch(/lote/i);

      const saleOuts = (getMockSupabaseClient()._state.tables.hub_stock_movements ?? []).filter(
        (m) => m.movement_type === 'sale_out',
      );
      expect(saleOuts).toHaveLength(0);
    });
  });
});
