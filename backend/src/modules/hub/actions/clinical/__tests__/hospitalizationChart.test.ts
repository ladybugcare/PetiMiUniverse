type QueryResult = { data: unknown; error: unknown };

const tableResults: Record<string, QueryResult> = {};
let hospitalizationCalls = 0;

function makeQuery(table: string) {
  const query: Record<string, unknown> = {};
  const self = () => query;
  for (const method of ['select', 'eq', 'is', 'in', 'order', 'limit']) {
    query[method] = jest.fn(self);
  }
  const result = () => {
    if (table === 'hub_hospitalizations') {
      hospitalizationCalls += 1;
      return hospitalizationCalls === 1
        ? tableResults.hub_hospitalizations_list ?? { data: [], error: null }
        : tableResults.hub_hospitalizations_one ?? { data: null, error: null };
    }
    return tableResults[table] ?? { data: [], error: null };
  };
  query.maybeSingle = jest.fn(async () => result());
  query.then = (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result()).then(resolve, reject);
  return query;
}

jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn((table: string) => makeQuery(table)) },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../../hospitalizationMedPlanService', () => ({
  reconcileHospitalizationMedDoses: jest.fn().mockResolvedValue(undefined),
}));

import { executeAction } from '../../executeAction';
import { resetActionsRegistrationForTests } from '../../registerAll';
import { loadHospitalizationChart, summarizeHospitalizationEvent } from '../hospitalizationChart';
import { reconcileHospitalizationMedDoses } from '../../../hospitalizationMedPlanService';

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

const hospId = '11111111-1111-4111-8111-111111111111';

const bidu = {
  id: hospId,
  pet_id: 'pet-1',
  unit_id: 'unit-1',
  status: 'active',
  admitted_at: '2026-12-18T17:30:00.000Z',
  reason: 'Pós-cirúrgico',
  admission_notes: 'Manter jejum',
  hub_encounter_id: 'enc-1',
  hub_case_id: 'case-1',
  hub_hospital_bed_id: 'bed-1',
  hub_pets: { name: 'Bidu' },
  hub_hospital_beds: { code: 'L3', label: '3' },
  hub_guardians: { full_name: 'Ana' },
};

describe('ficha de internação', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    hospitalizationCalls = 0;
    for (const key of Object.keys(tableResults)) delete tableResults[key];
    (reconcileHospitalizationMedDoses as jest.Mock).mockClear();
    tableResults.hub_hospitalizations_list = { data: [bidu], error: null };
    tableResults.hub_hospitalizations_one = { data: bidu, error: null };
    tableResults.hub_hospitalization_events = {
      data: [
        {
          id: 'ev-1',
          kind: 'vital',
          recorded_at: '2026-12-19T15:00:00.000Z',
          payload: { temperature_c: 38.5, heart_rate: 110 },
        },
      ],
      error: null,
    };
    tableResults.hub_hospitalization_med_orders = {
      data: [{ id: 'ord-1', status: 'active', current_version_id: 'ver-1' }],
      error: null,
    };
    tableResults.hub_hospitalization_med_doses = {
      data: [
        {
          id: 'dose-1',
          order_id: 'ord-1',
          order_version_id: 'ver-1',
          status: 'pending',
          scheduled_for: '2020-01-01T11:00:00.000Z',
          task_date: '2026-12-19',
        },
      ],
      error: null,
    };
    tableResults.hub_hospitalization_med_order_versions = {
      data: [
        {
          id: 'ver-1',
          order_id: 'ord-1',
          medication_name: 'Dipirona',
          dose_value: 25,
          dose_unit: 'mg',
          route: 'IV',
          schedule_kind: 'fixed_times',
          times: ['08:00', '20:00'],
        },
      ],
      error: null,
    };
  });

  it('resume sinal vital em português operacional', () => {
    expect(
      summarizeHospitalizationEvent({
        id: 'ev-1',
        kind: 'vital',
        recorded_at: '2026-12-19T15:00:00.000Z',
        payload: { temperature_c: 38.5, heart_rate: 110 },
      }).summary,
    ).toBe('38.5 °C · FC 110');
  });

  it('lê ficha, eventos, plano e dose atrasada', async () => {
    const result = await loadHospitalizationChart(ctx, { pet_name: 'Bidu' });
    expect(result.status).toBe('executed');
    expect(result.petName).toBe('Bidu');
    expect(result.data).toMatchObject({
      hospitalization_id: hospId,
      bed: '3',
      reason: 'Pós-cirúrgico',
      encounter_id: 'enc-1',
    });
    expect(result.data?.events).toEqual([
      expect.objectContaining({ kind: 'vital', summary: '38.5 °C · FC 110' }),
    ]);
    expect(result.data?.medication_plan).toEqual([
      expect.objectContaining({ medication_name: 'Dipirona', dose_label: '25 mg', schedule: '08:00, 20:00' }),
    ]);
    expect(result.data?.doses_today).toEqual([
      expect.objectContaining({ medication_name: 'Dipirona', overdue: true, status_label: 'Atrasada' }),
    ]);
    expect(reconcileHospitalizationMedDoses).toHaveBeenCalledWith({
      clinicId: 'clinic-1',
      hospitalizationId: hospId,
    });
  });

  it('não abre ficha de pet que não está internado', async () => {
    tableResults.hub_hospitalizations_list = { data: [], error: null };
    const result = await loadHospitalizationChart(ctx, { pet_name: 'Thor' });
    expect(result.status).toBe('not_found');
  });

  it('não lê ficha com a flag clínica desligada', async () => {
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'false';
    const result = await executeAction({
      actionId: 'clinical.get_hospitalization',
      context: ctx,
      params: { pet_name: 'Bidu' },
    });
    expect(result.status).toBe('forbidden');
  });
});
