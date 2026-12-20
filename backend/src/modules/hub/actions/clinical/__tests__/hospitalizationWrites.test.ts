import { executeAction } from '../../executeAction';
import { resetActionsRegistrationForTests } from '../../registerAll';
import { clearConfirmationsForTests } from '../../confirmationStore';
import {
  normalizeDoseTime,
  normalizeHospitalizationEventPayload,
  normalizeNotAdminReason,
} from '../hospitalizationWrites';

const previewEvent = jest.fn();
const applyEvent = jest.fn();
const previewDose = jest.fn();
const applyDose = jest.fn();

jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn(), rpc: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../hospitalizationWrites', () => {
  const actual = jest.requireActual('../hospitalizationWrites');
  return {
    ...actual,
    previewHospitalizationEvent: (...args: unknown[]) => previewEvent(...args),
    applyHospitalizationEvent: (...args: unknown[]) => applyEvent(...args),
    previewHospitalizationDose: (...args: unknown[]) => previewDose(...args),
    applyHospitalizationDose: (...args: unknown[]) => applyDose(...args),
  };
});

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

describe('escrita da ficha de internação', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    clearConfirmationsForTests();
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    process.env.PETMI_ACTION_CONFIRMATIONS_DB = 'false';
    delete process.env.PETMI_MCP_CLINICAL_HUB_APPROVAL;
    previewEvent.mockReset();
    applyEvent.mockReset();
    previewDose.mockReset();
    applyDose.mockReset();
    previewEvent.mockResolvedValue({
      ok: true,
      petName: 'Bidu',
      hospitalizationId: '11111111-1111-4111-8111-111111111111',
      kind: 'vital',
      payload: { temperature_c: 38.5, pain: 'mild' },
      preview: 'Bidu: registrar sinais vitais (temperature_c: 38.5; pain: mild).',
    });
    applyEvent.mockResolvedValue({
      status: 'executed',
      message: 'Bidu: registrar sinais vitais. Registrado na ficha.',
      petName: 'Bidu',
    });
    previewDose.mockResolvedValue({
      ok: true,
      petName: 'Bidu',
      hospitalizationId: '11111111-1111-4111-8111-111111111111',
      doseId: '22222222-2222-4222-8222-222222222222',
      medicationName: 'Dipirona',
      time: '08:00',
      outcome: 'administered',
      reasonCode: null,
      notes: null,
      preview: 'Bidu: registrar Dipirona das 08:00 como administrada.',
    });
    applyDose.mockResolvedValue({
      status: 'executed',
      message: 'Dose registrada como administrada em Bidu.',
      petName: 'Bidu',
    });
  });

  it('normaliza dor leve para a chave do Hub', () => {
    const normalized = normalizeHospitalizationEventPayload('vital', { pain: 'leve', temperature_c: 38.5 });
    expect(normalized.ok).toBe(true);
    if (normalized.ok) expect(normalized.payload.pain).toBe('mild');
  });

  it('normaliza motivo e horário da dose', () => {
    expect(normalizeNotAdminReason('Recusou')).toBe('recusou');
    expect(normalizeNotAdminReason('vomitou')).toBe('vomito');
    expect(normalizeDoseTime('8:00')).toBe('08:00');
  });

  it('não grava evento antes da confirmação', async () => {
    const prepared = await executeAction({
      actionId: 'clinical.record_hospitalization_event',
      context: ctx,
      params: { pet_name: 'Bidu', kind: 'vital', payload: { temperature_c: 38.5, pain: 'leve' } },
    });
    expect(prepared.status).toBe('needs_confirmation');
    expect(applyEvent).not.toHaveBeenCalled();
  });

  it('grava o evento depois da confirmação', async () => {
    const prepared = await executeAction({
      actionId: 'clinical.record_hospitalization_event',
      context: ctx,
      params: { pet_name: 'Bidu', kind: 'vital', payload: { temperature_c: 38.5, pain: 'leve' } },
    });
    const confirmed = await executeAction({
      actionId: 'clinical.record_hospitalization_event',
      context: ctx,
      params: {
        pet_name: 'Bidu',
        kind: 'vital',
        payload: { temperature_c: 38.5, pain: 'leve' },
        confirmation_id: String(prepared.data?.confirmation_id),
      },
    });
    expect(confirmed.status).toBe('executed');
    expect(applyEvent).toHaveBeenCalled();
  });

  it('não administra dose antes da confirmação', async () => {
    const prepared = await executeAction({
      actionId: 'clinical.complete_hospitalization_dose',
      context: ctx,
      params: { pet_name: 'Bidu', medication_name: 'Dipirona', time: '08:00', outcome: 'administered' },
    });
    expect(prepared.status).toBe('needs_confirmation');
    expect(applyDose).not.toHaveBeenCalled();
  });

  it('administra a dose depois da confirmação', async () => {
    const prepared = await executeAction({
      actionId: 'clinical.complete_hospitalization_dose',
      context: ctx,
      params: { pet_name: 'Bidu', medication_name: 'Dipirona', time: '08:00', outcome: 'administered' },
    });
    const confirmed = await executeAction({
      actionId: 'clinical.complete_hospitalization_dose',
      context: ctx,
      params: {
        pet_name: 'Bidu',
        medication_name: 'Dipirona',
        time: '08:00',
        outcome: 'administered',
        confirmation_id: String(prepared.data?.confirmation_id),
      },
    });
    expect(confirmed.status).toBe('executed');
    expect(applyDose).toHaveBeenCalled();
  });

  it('não registra com a flag clínica desligada', async () => {
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'false';
    const result = await executeAction({
      actionId: 'clinical.record_hospitalization_event',
      context: ctx,
      params: { pet_name: 'Bidu', kind: 'note', payload: { text: 'Dormiu bem' } },
    });
    expect(result.status).toBe('forbidden');
    expect(applyEvent).not.toHaveBeenCalled();
  });
});
