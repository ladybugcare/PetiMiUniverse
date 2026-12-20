import { executeAction } from '../../executeAction';
import { resetActionsRegistrationForTests } from '../../registerAll';
import { clearConfirmationsForTests } from '../../confirmationStore';
import { supabaseAdmin } from '../../../../../config/supabase';

jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn(), rpc: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../../hubClinicalTimelineController', () => ({
  recordTimelineEvent: jest.fn(),
}));

jest.mock('../../../hubStaffResolve', () => ({
  resolveStaffIdForUser: jest.fn().mockResolvedValue('staff-1'),
}));

jest.mock('../../../hubCareLocation', () => ({
  resolveCareLocation: jest.fn().mockResolvedValue({
    ok: true,
    value: { care_location_kind: 'own_unit', hub_partner_clinic_id: null },
  }),
}));

const ENCOUNTER = '3a6a806b-95e6-4330-9f3a-5d8f8747bbfb';

type Row = Record<string, unknown>;

const db: Record<string, Row[]> = {};
const inserts: Array<{ table: string; rows: Row[] }> = [];

function chain(table: string) {
  const filters: Array<(row: Row) => boolean> = [];
  let inserted: Row[] | null = null;
  const api: Record<string, unknown> = {};
  const result = () => {
    if (inserted) {
      const rows = inserted.map((row, index) => ({ id: `${table}-${(db[table]?.length ?? 0) + index + 1}`, ...row }));
      db[table] = [...(db[table] ?? []), ...rows];
      inserts.push({ table, rows });
      return { data: rows, error: null };
    }
    return { data: (db[table] ?? []).filter((row) => filters.every((fn) => fn(row))), error: null };
  };
  api.select = () => api;
  api.order = () => api;
  api.limit = () => api;
  api.eq = (column: string, value: unknown) => {
    filters.push((row) => row[column] === value);
    return api;
  };
  api.in = (column: string, values: unknown[]) => {
    filters.push((row) => values.includes(row[column]));
    return api;
  };
  api.is = (column: string, value: unknown) => {
    filters.push((row) => (row[column] ?? null) === value);
    return api;
  };
  api.insert = (rows: Row | Row[]) => {
    inserted = Array.isArray(rows) ? rows : [rows];
    return api;
  };
  api.delete = () => api;
  api.maybeSingle = async () => {
    const current = result();
    return { data: (current.data as Row[])[0] ?? null, error: null };
  };
  api.single = async () => {
    const current = result();
    return { data: (current.data as Row[])[0] ?? null, error: null };
  };
  api.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result()).then(resolve, reject);
  return api;
}

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

describe('solicitações pelo assistente', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    clearConfirmationsForTests();
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    process.env.PETMI_ACTION_CONFIRMATIONS_DB = 'false';
    delete process.env.PETMI_MCP_CLINICAL_HUB_APPROVAL;
    inserts.length = 0;
    for (const key of Object.keys(db)) delete db[key];
    db.hub_encounters = [
      {
        id: ENCOUNTER,
        clinic_id: 'clinic-1',
        unit_id: 'unit-1',
        pet_id: 'pet-1',
        status: 'in_progress',
        guardian_id: 'guardian-1',
        hub_case_id: null,
        hub_staff_member_id: 'staff-1',
        care_location_kind: 'own_unit',
        hub_partner_clinic_id: null,
        deleted_at: null,
        hub_pets: { name: 'Bidu' },
      },
    ];
    db.hub_prescriptions = [];
    db.hub_prescription_items = [];
    db.hub_clinical_exams = [];
    db.hub_clinical_specialist_referrals = [];
    (supabaseAdmin.from as jest.Mock).mockImplementation((table: string) => chain(table));
  });

  it('prepara itens da receita sem gravar e grava depois da confirmação sem emitir documento', async () => {
    const params = {
      encounter_id: ENCOUNTER,
      items: [
        {
          medication_name: 'Dipirona',
          concentration: '500 mg/ml',
          use_route: 'oral',
          posology: '1 gota por kg a cada 8 horas',
          duration: '3 dias',
        },
      ],
    };
    const prepared = await executeAction({ actionId: 'clinical.add_prescription_items', context: ctx, params });
    expect(prepared.status).toBe('needs_confirmation');
    expect(prepared.message).toContain('Dipirona');
    expect(prepared.message).toContain('1 gota por kg a cada 8 horas');
    expect(inserts).toHaveLength(0);

    const confirmed = await executeAction({
      actionId: 'clinical.add_prescription_items',
      context: ctx,
      params: { ...params, confirmation_id: prepared.confirmationId },
    });
    expect(confirmed.status).toBe('executed');
    expect(confirmed.message).toContain('ainda não foi emitido');
    expect(db.hub_prescriptions).toHaveLength(1);
    expect(db.hub_prescriptions[0]?.status).toBe('active');
    expect(db.hub_prescription_items[0]).toMatchObject({
      medication_name: 'Dipirona',
      posology: '1 gota por kg a cada 8 horas',
      use_route: 'oral',
    });
    expect(inserts.some((entry) => entry.table.includes('document'))).toBe(false);

    const reused = await executeAction({
      actionId: 'clinical.add_prescription_items',
      context: ctx,
      params: { ...params, confirmation_id: prepared.confirmationId },
    });
    expect(reused.status).not.toBe('executed');
    expect(db.hub_prescription_items).toHaveLength(1);
  });

  it('não altera receita já emitida', async () => {
    db.hub_prescriptions = [
      {
        id: 'rx-issued',
        clinic_id: 'clinic-1',
        hub_encounter_id: ENCOUNTER,
        pet_id: 'pet-1',
        status: 'issued',
        deleted_at: null,
      },
    ];
    const result = await executeAction({
      actionId: 'clinical.add_prescription_items',
      context: ctx,
      params: { encounter_id: ENCOUNTER, items: [{ medication_name: 'Dipirona' }] },
    });
    expect(result.status).toBe('invalid_state');
    expect(inserts).toHaveLength(0);
  });

  it('recusa confirmação se o conteúdo mudou', async () => {
    const prepared = await executeAction({
      actionId: 'clinical.add_prescription_items',
      context: ctx,
      params: { encounter_id: ENCOUNTER, items: [{ medication_name: 'Dipirona', posology: 'a cada 8 horas' }] },
    });
    const confirmed = await executeAction({
      actionId: 'clinical.add_prescription_items',
      context: ctx,
      params: {
        encounter_id: ENCOUNTER,
        items: [{ medication_name: 'Dipirona', posology: 'a cada 12 horas' }],
        confirmation_id: prepared.confirmationId,
      },
    });
    expect(confirmed.status).toBe('invalid_state');
    expect(db.hub_prescription_items).toHaveLength(0);
  });

  it('inclui solicitação de exame externo sem emitir e sem cobrança', async () => {
    const params = {
      encounter_id: ENCOUNTER,
      exams: [{ exam_type: 'Hemograma', lab_kind: 'externo', lab_name: 'Laboratório Central', fasting_required: true }],
    };
    const prepared = await executeAction({ actionId: 'clinical.add_exam_requests', context: ctx, params });
    expect(prepared.status).toBe('needs_confirmation');
    expect(prepared.message).toContain('laboratório externo');
    expect(prepared.message).toContain('não gera cobrança');
    expect(db.hub_clinical_exams).toHaveLength(0);

    const confirmed = await executeAction({
      actionId: 'clinical.add_exam_requests',
      context: ctx,
      params: { ...params, confirmation_id: prepared.confirmationId },
    });
    expect(confirmed.status).toBe('executed');
    expect(confirmed.data).toMatchObject({ issued: false, charge: false });
    expect(db.hub_clinical_exams[0]).toMatchObject({
      exam_type: 'Hemograma',
      lab_kind: 'external',
      external_lab_name: 'Laboratório Central',
      status: 'requested',
      document_status: 'active',
      metadata: { source: 'chatgpt' },
      hub_encounter_id: ENCOUNTER,
    });
  });

  it('inclui encaminhamento pendente depois da confirmação', async () => {
    const params = {
      encounter_id: ENCOUNTER,
      specialty: 'Cardiologia',
      referral_reason: 'Sopro cardíaco',
      priority: 'urgent',
    };
    const prepared = await executeAction({ actionId: 'clinical.add_referral', context: ctx, params });
    expect(prepared.status).toBe('needs_confirmation');
    expect(prepared.message).toContain('Cardiologia');
    expect(db.hub_clinical_specialist_referrals).toHaveLength(0);

    const confirmed = await executeAction({
      actionId: 'clinical.add_referral',
      context: ctx,
      params: { ...params, confirmation_id: prepared.confirmationId },
    });
    expect(confirmed.status).toBe('executed');
    expect(db.hub_clinical_specialist_referrals[0]).toMatchObject({
      specialty: 'Cardiologia',
      referral_reason: 'Sopro cardíaco',
      priority: 'urgent',
      status: 'active',
      metadata: { source: 'chatgpt' },
    });
  });

  it('cancela confirmação pendente sem gravar', async () => {
    const prepared = await executeAction({
      actionId: 'clinical.add_referral',
      context: ctx,
      params: { encounter_id: ENCOUNTER, specialty: 'Dermatologia', referral_reason: 'Prurido' },
    });
    const cancelled = await executeAction({
      actionId: 'clinical.cancel_referral',
      context: ctx,
      params: { confirmation_id: prepared.confirmationId },
    });
    expect(cancelled.status).toBe('executed');
    const confirmed = await executeAction({
      actionId: 'clinical.add_referral',
      context: ctx,
      params: {
        encounter_id: ENCOUNTER,
        specialty: 'Dermatologia',
        referral_reason: 'Prurido',
        confirmation_id: prepared.confirmationId,
      },
    });
    expect(confirmed.status).not.toBe('executed');
    expect(db.hub_clinical_specialist_referrals).toHaveLength(0);
  });

  it('não grava em atendimento de outra unidade ou encerrado', async () => {
    db.hub_encounters[0]!.unit_id = 'unit-2';
    const otherUnit = await executeAction({
      actionId: 'clinical.add_exam_requests',
      context: ctx,
      params: { encounter_id: ENCOUNTER, exams: [{ exam_type: 'Hemograma' }] },
    });
    expect(otherUnit.status).toBe('forbidden');

    db.hub_encounters[0]!.unit_id = 'unit-1';
    db.hub_encounters[0]!.status = 'completed';
    const closed = await executeAction({
      actionId: 'clinical.add_exam_requests',
      context: ctx,
      params: { encounter_id: ENCOUNTER, exams: [{ exam_type: 'Hemograma' }] },
    });
    expect(closed.status).toBe('invalid_state');
  });

  it('lista as solicitações do atendimento', async () => {
    db.hub_clinical_exams = [
      {
        id: 'exam-1',
        clinic_id: 'clinic-1',
        hub_encounter_id: ENCOUNTER,
        pet_id: 'pet-1',
        exam_type: 'Ultrassom',
        lab_kind: 'internal',
        status: 'requested',
        document_status: 'active',
        deleted_at: null,
      },
    ];
    const listed = await executeAction({
      actionId: 'clinical.list_solicitations',
      context: ctx,
      params: { encounter_id: ENCOUNTER },
    });
    expect(listed.status).toBe('executed');
    expect(listed.data?.exams).toEqual([
      expect.objectContaining({ exam_type: 'Ultrassom', issued: false }),
    ]);
  });
});
