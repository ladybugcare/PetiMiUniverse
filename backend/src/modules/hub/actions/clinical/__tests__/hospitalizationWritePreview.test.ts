type QueryResult = { data: unknown; error: unknown };

const tableResults: Record<string, QueryResult> = {};

function makeQuery(table: string) {
  const query: Record<string, unknown> = {};
  const self = () => query;
  for (const method of ['select', 'eq', 'is', 'in', 'order', 'limit']) {
    query[method] = jest.fn(self);
  }
  const result = () => tableResults[table] ?? { data: [], error: null };
  query.maybeSingle = jest.fn(async () => result());
  query.then = (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result()).then(resolve, reject);
  return query;
}

jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn((table: string) => makeQuery(table)), rpc: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../../hospitalizationMedPlanService', () => ({
  reconcileHospitalizationMedDoses: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../../hubHospitalizationMedPlanController', () => ({
  canAdminHospMedDoses: jest.fn().mockResolvedValue(true),
}));

jest.mock('../hospitalizationChart', () => ({
  resolveActiveHospitalization: jest.fn(),
}));

import { resolveActiveHospitalization } from '../hospitalizationChart';
import { previewHospitalizationDose, previewHospitalizationEvent } from '../hospitalizationWrites';

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

describe('preparo da escrita de internação', () => {
  beforeEach(() => {
    for (const key of Object.keys(tableResults)) delete tableResults[key];
    (resolveActiveHospitalization as jest.Mock).mockResolvedValue({
      ok: true,
      item: {
        hospitalization_id: '11111111-1111-4111-8111-111111111111',
        pet_name: 'Bidu',
      },
    });
    tableResults.hub_hospitalization_med_doses = {
      data: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          order_version_id: 'ver-1',
          status: 'pending',
          scheduled_for: '2026-12-19T11:00:00.000Z',
        },
      ],
      error: null,
    };
    tableResults.hub_hospitalization_med_order_versions = {
      data: [{ id: 'ver-1', medication_name: 'Dipirona' }],
      error: null,
    };
  });

  it('recusa medicação avulsa quando a dose do plano ainda está pendente', async () => {
    const preview = await previewHospitalizationEvent(ctx, {
      pet_name: 'Bidu',
      kind: 'medication',
      payload: { medication_name: 'Dipirona', dosage: '25 mg' },
    });
    expect(preview.ok).toBe(false);
    if (!preview.ok) {
      expect(preview.result.status).toBe('invalid_state');
      expect(preview.result.message).toMatch(/plano/);
    }
  });

  it('exige motivo para dose não administrada', async () => {
    const preview = await previewHospitalizationDose(ctx, {
      pet_name: 'Bidu',
      medication_name: 'Dipirona',
      time: '8:00',
      outcome: 'not_administered',
    });
    expect(preview.ok).toBe(false);
    if (!preview.ok) expect(preview.result.status).toBe('validation_error');
  });

  it('prepara dose administrada pelo nome e horário', async () => {
    const preview = await previewHospitalizationDose(ctx, {
      pet_name: 'Bidu',
      medication_name: 'Dipirona',
      time: '8:00',
      outcome: 'administered',
    });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.doseId).toBe('22222222-2222-4222-8222-222222222222');
      expect(preview.preview).toMatch(/Dipirona/);
    }
  });
});
