type QueryResult = { data: unknown; error: unknown };

let queryResult: QueryResult = { data: [], error: null };
const eqCalls: Array<[string, unknown]> = [];

function makeQuery() {
  const query: Record<string, unknown> = {};
  const self = () => query;
  query.select = jest.fn(self);
  query.eq = jest.fn((column: string, value: unknown) => {
    eqCalls.push([column, value]);
    return query;
  });
  query.is = jest.fn(self);
  query.order = jest.fn(async () => queryResult);
  return query;
}

jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn(() => makeQuery()) },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

import { executeAction } from '../../executeAction';
import { resetActionsRegistrationForTests } from '../../registerAll';
import {
  formatHospitalizationAdmittedAt,
  listActiveHospitalizationCensus,
  mapHospitalizationCensusItem,
} from '../hospitalizationCensus';

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

const bidu = {
  id: 'hosp-1',
  pet_id: 'pet-1',
  unit_id: 'unit-1',
  status: 'active',
  admitted_at: '2026-12-18T17:30:00.000Z',
  reason: 'Pós-cirúrgico',
  hub_hospital_bed_id: 'bed-1',
  hub_pets: { name: 'Bidu' },
  hub_hospital_beds: { code: 'L3', label: '3' },
  hub_guardians: { full_name: 'Ana' },
};

const thor = {
  id: 'hosp-2',
  pet_id: 'pet-2',
  unit_id: 'unit-1',
  status: 'active',
  admitted_at: '2026-12-19T12:00:00.000Z',
  reason: 'Observação',
  hub_hospital_bed_id: null,
  hub_pets: { name: 'Thor' },
  hub_hospital_beds: null,
  hub_guardians: { full_name: 'Bruno' },
};

describe('censo de internação', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    eqCalls.length = 0;
    queryResult = { data: [bidu, thor], error: null };
  });

  it('formata entrada no fuso de São Paulo', () => {
    expect(formatHospitalizationAdmittedAt('2026-12-18T17:30:00.000Z')).toBe('18/12/2026, 14:30');
  });

  it('marca pet sem leito', () => {
    expect(mapHospitalizationCensusItem(thor).without_bed).toBe(true);
    expect(mapHospitalizationCensusItem(bidu)).toMatchObject({
      pet_name: 'Bidu',
      bed: '3',
      without_bed: false,
    });
  });

  it('lista internados da unidade com leito, motivo e entrada', async () => {
    const result = await listActiveHospitalizationCensus(ctx);
    expect(eqCalls).toEqual(
      expect.arrayContaining([
        ['clinic_id', 'clinic-1'],
        ['status', 'active'],
        ['unit_id', 'unit-1'],
      ]),
    );
    expect(result.status).toBe('executed');
    expect(result.message).toMatch(/Bidu/);
    expect(result.message).toMatch(/Sem leito/);
    expect(result.data?.pets).toHaveLength(2);
  });

  it('ignora internação de outra unidade mesmo se a consulta devolver', async () => {
    queryResult = {
      data: [bidu, { ...thor, unit_id: 'unit-2' }],
      error: null,
    };
    const result = await listActiveHospitalizationCensus(ctx);
    expect(result.data?.pets).toEqual([expect.objectContaining({ pet_name: 'Bidu' })]);
  });

  it('filtra pelo nome e recusa homônimo', async () => {
    queryResult = {
      data: [
        bidu,
        { ...bidu, id: 'hosp-3', pet_id: 'pet-3', hub_guardians: { full_name: 'Carla' }, hub_hospital_beds: { code: 'L4', label: '4' } },
      ],
      error: null,
    };
    const result = await listActiveHospitalizationCensus(ctx, 'bidu');
    expect(result.status).toBe('needs_disambiguation');
    expect(result.data?.candidates).toHaveLength(2);
  });

  it('não lista quando a flag clínica está desligada', async () => {
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'false';
    const result = await executeAction({
      actionId: 'clinical.list_hospitalizations',
      context: ctx,
      params: {},
    });
    expect(result.status).toBe('forbidden');
    expect(result.message).toMatch(/desligadas/);
  });
});
