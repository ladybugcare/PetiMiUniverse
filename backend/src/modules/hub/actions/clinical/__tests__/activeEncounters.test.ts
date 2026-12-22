import { executeAction } from '../../executeAction';
import { resetActionsRegistrationForTests } from '../../registerAll';
import { supabaseAdmin } from '../../../../../config/supabase';
import { checkPermission } from '../../../../../middleware/authMiddleware';
import { formatEncounterStart, listActiveClinicalEncounters } from '../activeEncounters';

jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const filters: Array<{ table: string; column: string; value: unknown }> = [];

function chain(table: string) {
  const conditions: Array<(row: Row) => boolean> = [];
  const api: Record<string, unknown> = {};
  api.select = () => api;
  api.limit = () => api;
  api.order = () => api;
  api.eq = (column: string, value: unknown) => {
    filters.push({ table, column, value });
    conditions.push((row) => row[column] === value);
    return api;
  };
  api.in = (column: string, values: unknown[]) => {
    filters.push({ table, column, value: values });
    conditions.push((row) => values.includes(row[column]));
    return api;
  };
  api.is = (column: string, value: unknown) => {
    conditions.push((row) => (row[column] ?? null) === value);
    return api;
  };
  api.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve({
      data: (db[table] ?? []).filter((row) => conditions.every((fn) => fn(row))),
      error: null,
    }).then(resolve, reject);
  return api;
}

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

function encounter(overrides: Row): Row {
  return {
    clinic_id: 'clinic-1',
    unit_id: 'unit-1',
    guardian_id: 'guardian-1',
    hub_staff_member_id: 'staff-1',
    status: 'in_progress',
    started_at: '2026-12-20T13:15:00.000Z',
    created_at: '2026-12-20T13:15:00.000Z',
    deleted_at: null,
    pet_id: 'pet-1',
    ...overrides,
  };
}

describe('atendimentos clínicos abertos', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    filters.length = 0;
    (checkPermission as jest.Mock).mockResolvedValue(true);
    for (const key of Object.keys(db)) delete db[key];
    db.hub_pets = [
      { id: 'pet-1', clinic_id: 'clinic-1', name: 'Bidu' },
      { id: 'pet-2', clinic_id: 'clinic-1', name: 'Luna' },
      { id: 'pet-3', clinic_id: 'clinic-1', name: 'Thor' },
      { id: 'pet-4', clinic_id: 'clinic-1', name: 'Mel' },
      { id: 'pet-5', clinic_id: 'clinic-2', name: 'Outro' },
    ];
    db.hub_guardians = [
      { id: 'guardian-1', clinic_id: 'clinic-1', full_name: 'João' },
      { id: 'guardian-2', clinic_id: 'clinic-1', full_name: 'Maria' },
    ];
    db.hub_staff_members = [{ id: 'staff-1', clinic_id: 'clinic-1', full_name: 'Diana Paixão' }];
    db.hub_pet_guardians = [{ pet_id: 'pet-2', guardian_id: 'guardian-2', role: 'primary' }];
    db.hub_encounters = [
      encounter({ id: 'enc-1' }),
      encounter({
        id: 'enc-2',
        pet_id: 'pet-2',
        guardian_id: null,
        hub_staff_member_id: null,
        status: 'waiting',
        started_at: null,
        created_at: '2026-12-20T13:32:00.000Z',
      }),
      encounter({ id: 'enc-3', pet_id: 'pet-3', status: 'completed' }),
      encounter({ id: 'enc-4', pet_id: 'pet-4', unit_id: 'unit-2' }),
      encounter({ id: 'enc-5', pet_id: 'pet-5', clinic_id: 'clinic-2' }),
      encounter({ id: 'enc-6', pet_id: 'pet-3', deleted_at: '2026-12-20T13:00:00.000Z' }),
      encounter({ id: 'enc-7', pet_id: 'pet-4', status: 'cancelled' }),
    ];
    (supabaseAdmin.from as jest.Mock).mockImplementation((table: string) => chain(table));
  });

  it('formata o início no horário de Brasília', () => {
    expect(formatEncounterStart('2026-12-20T13:15:00.000Z')).toBe('20/12/2026, 10:15');
  });

  it('lista atendimentos abertos da unidade com pet, tutor, início, veterinário e status', async () => {
    const result = await executeAction({
      actionId: 'clinical.list_active_encounters',
      context: ctx,
      params: {},
    });
    expect(result.status).toBe('executed');
    expect(filters).toEqual(
      expect.arrayContaining([
        { table: 'hub_encounters', column: 'clinic_id', value: 'clinic-1' },
        { table: 'hub_encounters', column: 'unit_id', value: 'unit-1' },
      ]),
    );
    const encounters = result.data?.encounters as Array<Record<string, unknown>>;
    expect(encounters).toHaveLength(2);
    expect(encounters[0]).toEqual({
      pet_name: 'Bidu',
      guardian_name: 'João',
      started_at: '2026-12-20T13:15:00.000Z',
      started_label: '20/12/2026, 10:15',
      started_from_creation: false,
      veterinarian_name: 'Diana Paixão',
      status: 'in_progress',
      status_label: 'Em atendimento',
    });
    expect(encounters[1]).toMatchObject({
      pet_name: 'Luna',
      guardian_name: 'Maria',
      started_label: '20/12/2026, 10:32',
      started_from_creation: true,
      veterinarian_name: null,
      status_label: 'Aguardando',
    });
    expect(JSON.stringify(result)).not.toContain('enc-1');
    expect(result.message).toContain('Bidu · tutor João · Em atendimento · desde 20/12/2026, 10:15 · Diana Paixão');
    expect(result.message).toContain('Luna · tutor Maria · Aguardando · registrado em 20/12/2026, 10:32 · Sem veterinário responsável');
    expect(result.message).not.toContain('Thor');
    expect(result.message).not.toContain('Mel');
  });

  it('filtra somente quem está em atendimento', async () => {
    const result = await listActiveClinicalEncounters(ctx, { status: 'Em atendimento' });
    const encounters = result.data?.encounters as Array<Record<string, unknown>>;
    expect(encounters.map((item) => item.pet_name)).toEqual(['Bidu']);
  });

  it('recusa status desconhecido', async () => {
    const result = await listActiveClinicalEncounters(ctx, { status: 'completed' });
    expect(result.status).toBe('validation_error');
  });

  it('informa quando não há atendimento aberto', async () => {
    db.hub_encounters = [];
    const result = await listActiveClinicalEncounters(ctx);
    expect(result.status).toBe('executed');
    expect(result.message).toBe('Nenhum atendimento clínico aberto nesta unidade.');
  });

  it('exige permissão de leitura clínica', async () => {
    (checkPermission as jest.Mock).mockResolvedValue(false);
    const result = await executeAction({
      actionId: 'clinical.list_active_encounters',
      context: ctx,
      params: {},
    });
    expect(result.status).toBe('forbidden');
  });

  it('fica indisponível com as ferramentas clínicas desligadas', async () => {
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'false';
    const result = await executeAction({
      actionId: 'clinical.list_active_encounters',
      context: ctx,
      params: {},
    });
    expect(result.status).toBe('forbidden');
  });
});
