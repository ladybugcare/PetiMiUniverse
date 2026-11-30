/**
 * P2-02 — L&T planned_driver, backfill, grooming_extra, grupo.
 */
jest.mock('../../../config/supabase', () =>
  require('../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);

import { configureSupabaseMock } from '../../../__tests__/helpers/supabaseTestDouble';
import {
  accrueCommissionSnapshots,
  backfillPickupLegCommissionStaff,
  resolveServiceExecutorStaff,
} from '../hubCommissionAccrual';
import type { CommissionRuleRow } from '../hubCommissionCalc';

const CLINIC = '11111111-1111-4111-8111-111111111111';
const SVC_TYPE_LT = 'cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd';
const SVC_TYPE_ADDON = 'acacacac-acac-4aca-8aca-acacacacacac';
const RULE_LT = '67676767-6767-4676-8676-676767676767';
const RULE_ADDON = '78787878-7878-4787-8787-787878787878';
const RULE_GROUP = '89898989-8989-4898-8898-898989898989';
const APPT_PICKUP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SVC_PICKUP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const STAFF_PLANNED = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const STAFF_DRIVER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const STAFF_GROOMER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STAFF_CREATED = 'cececece-cece-4cec-8cec-cececececece';
const EXTRA_ID = '12121212-1212-4121-8121-121212121212';
const SESSION_ID = '34343434-3434-4343-8343-343434343434';
const ROUTE_ID = '99999999-9999-4999-8999-999999999999';
const LINE_PLANNED = '56565656-5656-4565-8565-565656565656';
const LINE_DEFINITIVE = '67676767-6767-4676-8676-676767676767';

const ltRule: CommissionRuleRow = {
  id: RULE_LT,
  hub_service_type_id: SVC_TYPE_LT,
  hub_inventory_item_id: null,
  service_group: null,
  basis: 'percent_of_sale',
  rate: 15,
};

const addonRule: CommissionRuleRow = {
  id: RULE_ADDON,
  hub_service_type_id: SVC_TYPE_ADDON,
  hub_inventory_item_id: null,
  service_group: null,
  basis: 'percent_of_sale',
  rate: 20,
};

const groupRule: CommissionRuleRow = {
  id: RULE_GROUP,
  hub_service_type_id: null,
  hub_inventory_item_id: null,
  service_group: 'banho_tosa',
  basis: 'percent_of_sale',
  rate: 12,
};

describe('P2-02 — L&T planned_driver e grooming_extra', () => {
  it('L&T sem rota usa motorista previsto como planned_driver', async () => {
    configureSupabaseMock({
      tables: {
        hub_appointment_services: [
          {
            id: SVC_PICKUP,
            appointment_id: APPT_PICKUP,
            executed_by_staff_id: null,
            hub_service_type_id: SVC_TYPE_LT,
          },
        ],
        hub_appointments: [
          {
            id: APPT_PICKUP,
            clinic_id: CLINIC,
            appointment_kind: 'pickup_route',
            hub_staff_member_id: STAFF_PLANNED,
          },
        ],
        hub_pickup_stops: [],
        hub_pickup_routes: [],
        hub_staff_members: [{ id: STAFF_PLANNED, clinic_id: CLINIC, deleted_at: null }],
      },
    });

    const resolved = await resolveServiceExecutorStaff({
      clinicId: CLINIC,
      originType: 'appointment_service',
      originId: SVC_PICKUP,
    });
    expect(resolved).toEqual({ staffId: STAFF_PLANNED, source: 'planned_driver' });

    const snaps = await accrueCommissionSnapshots({
      clinicId: CLINIC,
      originalAmount: 45,
      netAmountAtSale: 45,
      rules: [ltRule],
      groupByTypeId: new Map(),
      lines: [
        {
          key: 'lt-leg',
          line_total: 45,
          quantity: 1,
          hub_service_type_id: SVC_TYPE_LT,
          hub_inventory_item_id: null,
          item_kind: 'service',
          origin_type: 'appointment_service',
          origin_id: SVC_PICKUP,
          sold_by_staff_id: null,
        },
      ],
    });
    const snap = snaps.get('lt-leg')!;
    expect(snap.commission_original_amount).toBe(6.75);
    expect(snap.commission_staff_member_id).toBe(STAFF_PLANNED);
    expect(snap.commission_staff_source).toBe('planned_driver');
  });

  it('backfill promove planned_driver para motorista da rota e não toca service_executor', async () => {
    configureSupabaseMock({
      tables: {
        hub_pickup_routes: [
          {
            id: ROUTE_ID,
            clinic_id: CLINIC,
            driver_staff_id: STAFF_DRIVER,
            deleted_at: null,
          },
        ],
        hub_pickup_stops: [{ hub_pickup_route_id: ROUTE_ID, hub_appointment_id: APPT_PICKUP }],
        hub_appointment_services: [{ id: SVC_PICKUP, appointment_id: APPT_PICKUP }],
        hub_staff_members: [{ id: STAFF_DRIVER, clinic_id: CLINIC, deleted_at: null }],
        hub_receivable_lines: [
          {
            id: LINE_PLANNED,
            clinic_id: CLINIC,
            source_line_id: SVC_PICKUP,
            commission_staff_member_id: STAFF_PLANNED,
            commission_staff_source: 'planned_driver',
            commission_original_amount: 6.75,
          },
          {
            id: LINE_DEFINITIVE,
            clinic_id: CLINIC,
            source_line_id: SVC_PICKUP,
            commission_staff_member_id: STAFF_PLANNED,
            commission_staff_source: 'service_executor',
            commission_original_amount: 6.75,
          },
        ],
      },
    });

    const result = await backfillPickupLegCommissionStaff(CLINIC, ROUTE_ID);
    expect(result.updated).toBe(1);

    const { getMockSupabaseClient } = require('../../../__tests__/helpers/supabaseTestDouble');
    const client = getMockSupabaseClient() as {
      _state?: { tables: Record<string, Array<Record<string, unknown>>> };
    };
    const lines = client._state?.tables?.hub_receivable_lines ?? [];
    const promoted = lines.find((l) => l.id === LINE_PLANNED);
    const kept = lines.find((l) => l.id === LINE_DEFINITIVE);
    expect(promoted?.commission_staff_member_id).toBe(STAFF_DRIVER);
    expect(promoted?.commission_staff_source).toBe('service_executor');
    expect(promoted?.commission_original_amount).toBe(6.75);
    expect(kept?.commission_staff_member_id).toBe(STAFF_PLANNED);
    expect(kept?.commission_staff_source).toBe('service_executor');
  });

  it('grooming_extra usa tosador da sessão, nunca created_by', async () => {
    configureSupabaseMock({
      tables: {
        hub_grooming_session_extras: [
          {
            id: EXTRA_ID,
            clinic_id: CLINIC,
            hub_grooming_session_id: SESSION_ID,
            hub_service_type_id: SVC_TYPE_ADDON,
            created_by_staff_id: STAFF_CREATED,
          },
        ],
        hub_grooming_sessions: [
          {
            id: SESSION_ID,
            clinic_id: CLINIC,
            hub_staff_member_id: STAFF_GROOMER,
            deleted_at: null,
          },
        ],
        hub_staff_members: [
          { id: STAFF_GROOMER, clinic_id: CLINIC, deleted_at: null },
          { id: STAFF_CREATED, clinic_id: CLINIC, deleted_at: null },
        ],
        hub_service_types: [
          { id: SVC_TYPE_ADDON, clinic_id: CLINIC, service_group: 'banho_tosa' },
        ],
      },
    });

    const resolved = await resolveServiceExecutorStaff({
      clinicId: CLINIC,
      originType: 'grooming_extra',
      originId: EXTRA_ID,
    });
    expect(resolved).toEqual({ staffId: STAFF_GROOMER, source: 'service_executor' });

    const snaps = await accrueCommissionSnapshots({
      clinicId: CLINIC,
      originalAmount: 30,
      netAmountAtSale: 30,
      rules: [addonRule, groupRule],
      groupByTypeId: new Map([[SVC_TYPE_ADDON, 'banho_tosa']]),
      lines: [
        {
          key: 'extra-1',
          line_total: 30,
          quantity: 1,
          hub_service_type_id: SVC_TYPE_ADDON,
          hub_inventory_item_id: null,
          item_kind: 'service',
          origin_type: 'grooming_extra',
          origin_id: EXTRA_ID,
          sold_by_staff_id: null,
        },
      ],
    });
    const snap = snaps.get('extra-1')!;
    expect(snap.commission_rule_id).toBe(RULE_ADDON);
    expect(snap.commission_original_amount).toBe(6);
    expect(snap.commission_staff_member_id).toBe(STAFF_GROOMER);
    expect(snap.commission_staff_source).toBe('service_executor');
  });

  it('grooming_extra sem tosador na sessão: valor permanece, staff null', async () => {
    configureSupabaseMock({
      tables: {
        hub_grooming_session_extras: [
          {
            id: EXTRA_ID,
            clinic_id: CLINIC,
            hub_grooming_session_id: SESSION_ID,
            hub_service_type_id: SVC_TYPE_ADDON,
            created_by_staff_id: STAFF_CREATED,
          },
        ],
        hub_grooming_sessions: [
          {
            id: SESSION_ID,
            clinic_id: CLINIC,
            hub_staff_member_id: null,
            deleted_at: null,
          },
        ],
        hub_staff_members: [],
      },
    });

    const snaps = await accrueCommissionSnapshots({
      clinicId: CLINIC,
      originalAmount: 30,
      netAmountAtSale: 30,
      rules: [addonRule],
      groupByTypeId: new Map(),
      lines: [
        {
          key: 'extra-1',
          line_total: 30,
          quantity: 1,
          hub_service_type_id: SVC_TYPE_ADDON,
          hub_inventory_item_id: null,
          item_kind: 'service',
          origin_type: 'grooming_extra',
          origin_id: EXTRA_ID,
          sold_by_staff_id: null,
        },
      ],
    });
    const snap = snaps.get('extra-1')!;
    expect(snap.commission_original_amount).toBe(6);
    expect(snap.commission_staff_member_id).toBeNull();
    expect(snap.commission_staff_source).toBe('none');
  });
});
