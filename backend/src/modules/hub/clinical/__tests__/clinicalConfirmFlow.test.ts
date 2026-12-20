jest.mock('../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn(), auth: { admin: { getUserById: jest.fn() } } },
  supabase: { from: jest.fn(() => ({ insert: jest.fn().mockResolvedValue({ error: null }) })) },
}));

jest.mock('../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../encounterClinicalWriteService', () => ({
  writeClinicalEncounter: jest.fn(),
}));

import { supabaseAdmin } from '../../../../config/supabase';
import { writeClinicalEncounter } from '../encounterClinicalWriteService';
import {
  clearClinicalDraftsForTests,
  createClinicalContext,
} from '../clinicalDraftStore';
import { clearConfirmationsForTests, getConfirmation } from '../../actions/confirmationStore';
import { executeAction } from '../../actions/executeAction';
import { resetActionsRegistrationForTests } from '../../actions/registerAll';

const writeMock = writeClinicalEncounter as jest.Mock;
const fromMock = supabaseAdmin.from as jest.Mock;

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

function encounterRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    pet_id: 'pet-1',
    unit_id: 'unit-1',
    status: 'in_progress',
    chief_complaint: 'vômito',
    summary_notes: null,
    anamnesis: { history: 'começou ontem' },
    physical_exam: { temperature_c: 38.5 },
    diagnosis: {},
    clinical_revision: 2,
    ...overrides,
  };
}

function mockEncounter(row: Record<string, unknown>) {
  fromMock.mockImplementation((table: string) => {
    const api: Record<string, unknown> = {};
    const self = () => api;
    api.select = jest.fn(self);
    api.eq = jest.fn(self);
    api.is = jest.fn(self);
    api.update = jest.fn(self);
    api.maybeSingle = jest.fn().mockResolvedValue({
      data: table === 'hub_encounters' ? row : null,
      error: null,
    });
    return api;
  });
}

describe('clinical confirm flow', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    clearClinicalDraftsForTests();
    clearConfirmationsForTests();
    writeMock.mockReset();
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    process.env.PETMI_CLINICAL_DRAFTS_DB = 'false';
    process.env.PETMI_ACTION_CONFIRMATIONS_DB = 'false';
    delete process.env.PETMI_MCP_CLINICAL_HUB_APPROVAL;
    mockEncounter(encounterRow());
    writeMock.mockResolvedValue({
      ok: true,
      clinicalRevision: 3,
      changedPaths: ['anamnesis.history'],
      encounter: {},
      document: {},
    });
  });

  async function openAndPatch() {
    const created = await createClinicalContext({
      connectionId: 'conn-1',
      userId: 'user-1',
      clinicId: 'clinic-1',
      unitId: 'unit-1',
      encounterId: '11111111-1111-4111-8111-111111111111',
      petId: 'pet-1',
      clinicalRevision: 2,
    });
    const patched = await executeAction({
      actionId: 'clinical.patch_draft',
      context: ctx,
      params: {
        draft_id: created.draft.id,
        draft_revision: 0,
        operations: [{ op: 'append', path: 'anamnesis.history', value: 'também diarreia' }],
      },
    });
    expect(patched.status).toBe('executed');
    expect(writeMock).not.toHaveBeenCalled();
    return created;
  }

  it('patch_draft não grava o atendimento', async () => {
    await openAndPatch();
    expect(writeMock).not.toHaveBeenCalled();
  });

  it('confirma no ChatGPT e grava pelo writeClinicalEncounter', async () => {
    const created = await openAndPatch();
    const prepared = await executeAction({
      actionId: 'clinical.prepare_save',
      context: ctx,
      params: { draft_id: created.draft.id },
    });
    expect(prepared.status).toBe('needs_confirmation');
    expect(prepared.data?.approval_url).toBeUndefined();
    expect(String(prepared.data?.preview || '')).toMatch(/Complementar/);
    const confirmationId = String(prepared.data?.confirmation_id);
    const confirmed = await executeAction({
      actionId: 'clinical.confirm_save',
      context: ctx,
      params: { confirmation_id: confirmationId, draft_id: created.draft.id },
    });
    expect(confirmed.status).toBe('executed');
    expect(writeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'chatgpt',
        expectedRevision: 2,
        requiredUnitId: 'unit-1',
      }),
    );
  });

  it('repete a mesma confirmação sem gravar de novo', async () => {
    const created = await openAndPatch();
    const prepared = await executeAction({
      actionId: 'clinical.prepare_save',
      context: ctx,
      params: { draft_id: created.draft.id },
    });
    const confirmationId = String(prepared.data?.confirmation_id);
    await executeAction({
      actionId: 'clinical.confirm_save',
      context: ctx,
      params: { confirmation_id: confirmationId, draft_id: created.draft.id },
    });
    writeMock.mockClear();
    const again = await executeAction({
      actionId: 'clinical.confirm_save',
      context: ctx,
      params: { confirmation_id: confirmationId, draft_id: created.draft.id },
    });
    expect(again.status).not.toBe('executed');
    expect(writeMock).not.toHaveBeenCalled();
  });

  it('cancela a confirmação e não grava', async () => {
    const created = await openAndPatch();
    const prepared = await executeAction({
      actionId: 'clinical.prepare_save',
      context: ctx,
      params: { draft_id: created.draft.id },
    });
    const confirmationId = String(prepared.data?.confirmation_id);
    const cancelled = await executeAction({
      actionId: 'clinical.cancel_save',
      context: ctx,
      params: { confirmation_id: confirmationId, draft_id: created.draft.id },
    });
    expect(cancelled.status).toBe('executed');
    const confirmed = await executeAction({
      actionId: 'clinical.confirm_save',
      context: ctx,
      params: { confirmation_id: confirmationId, draft_id: created.draft.id },
    });
    expect(confirmed.status).not.toBe('executed');
    expect(writeMock).not.toHaveBeenCalled();
  });

  it('confirmação expirada não grava', async () => {
    const created = await openAndPatch();
    const prepared = await executeAction({
      actionId: 'clinical.prepare_save',
      context: ctx,
      params: { draft_id: created.draft.id },
    });
    const confirmationId = String(prepared.data?.confirmation_id);
    const record = await getConfirmation(confirmationId);
    if (record) record.expiresAt = new Date(Date.now() - 1000).toISOString();
    const confirmed = await executeAction({
      actionId: 'clinical.confirm_save',
      context: ctx,
      params: { confirmation_id: confirmationId, draft_id: created.draft.id },
    });
    expect(confirmed.message).toMatch(/expirada/i);
    expect(writeMock).not.toHaveBeenCalled();
  });

  it('payload extra na confirmação não substitui o congelado', async () => {
    const created = await openAndPatch();
    const prepared = await executeAction({
      actionId: 'clinical.prepare_save',
      context: ctx,
      params: { draft_id: created.draft.id },
    });
    const confirmed = await executeAction({
      actionId: 'clinical.confirm_save',
      context: ctx,
      params: {
        confirmation_id: String(prepared.data?.confirmation_id),
        draft_id: created.draft.id,
        operations: [{ op: 'replace', path: 'chief_complaint', value: 'texto inventado' }],
      },
    });
    expect(confirmed.status).toBe('executed');
    expect(writeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        operations: [{ op: 'append', path: 'anamnesis.history', value: 'também diarreia' }],
      }),
    );
  });

  it('atendimento finalizado não aceita rascunho', async () => {
    mockEncounter(encounterRow({ status: 'completed' }));
    const created = await createClinicalContext({
      connectionId: 'conn-1',
      userId: 'user-1',
      clinicId: 'clinic-1',
      unitId: 'unit-1',
      encounterId: '11111111-1111-4111-8111-111111111111',
      petId: 'pet-1',
      clinicalRevision: 2,
    });
    const patched = await executeAction({
      actionId: 'clinical.patch_draft',
      context: ctx,
      params: {
        draft_id: created.draft.id,
        draft_revision: 0,
        operations: [{ op: 'append', path: 'anamnesis.history', value: 'x' }],
      },
    });
    expect(patched.status).toBe('invalid_state');
    expect(writeMock).not.toHaveBeenCalled();
  });
});
