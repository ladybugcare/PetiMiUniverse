jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../groomingDomain', () => {
  const actual = jest.requireActual('../groomingDomain');
  return {
    ...actual,
    handleMarkReady: jest.fn(),
    handleListPending: jest.fn(),
    handleStartService: jest.fn(),
    handleFinishBath: jest.fn(),
  };
});

import { executeAction } from '../../executeAction';
import { resetActionsRegistrationForTests } from '../../registerAll';
import { clearConfirmationsForTests, getConfirmation } from '../../confirmationStore';
import { handleMarkReady } from '../groomingDomain';

const markReadyMock = handleMarkReady as jest.Mock;

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

function previewReady() {
  markReadyMock.mockImplementation(async (_scope, _pet, confirmed: boolean) => {
    if (!confirmed) {
      return {
        status: 'needs_confirmation',
        message: 'Thor, atendimento de banho e tosa. Confirmar que está pronta?',
        sessionId: 'session-1',
        petName: 'Thor',
      };
    }
    return {
      status: 'executed',
      message: 'Atendimento de Thor finalizado. Está aguardando retirada.',
      sessionId: 'session-1',
      petName: 'Thor',
    };
  });
}

describe('grooming.mark_ready no ChatGPT', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    clearConfirmationsForTests();
    process.env.PETMI_ACTION_CONFIRMATIONS_DB = 'false';
    delete process.env.PETMI_MCP_GROOMING_HUB_APPROVAL;
    markReadyMock.mockReset();
    previewReady();
  });

  it('confirmed do modelo não marca pronto', async () => {
    const prepared = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor', confirmed: true },
    });
    expect(prepared.status).toBe('needs_confirmation');
    expect(prepared.data?.approval_url).toBeUndefined();
    expect(String(prepared.message)).toMatch(/nesta conversa/);
    expect(markReadyMock).toHaveBeenCalledWith(expect.anything(), 'Thor', false);
    expect(markReadyMock).not.toHaveBeenCalledWith(expect.anything(), 'Thor', true);
  });

  it('confirma na conversa e só então marca pronto', async () => {
    const prepared = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor' },
    });
    const confirmationId = String(prepared.data?.confirmation_id);
    const confirmed = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor', confirmation_id: confirmationId },
    });
    expect(confirmed.status).toBe('executed');
    expect(markReadyMock).toHaveBeenCalledWith(expect.anything(), 'Thor', true);
  });

  it('não reusa a mesma confirmação', async () => {
    const prepared = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor' },
    });
    const confirmationId = String(prepared.data?.confirmation_id);
    await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor', confirmation_id: confirmationId },
    });
    markReadyMock.mockClear();
    previewReady();
    const again = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor', confirmation_id: confirmationId },
    });
    expect(again.status).toBe('invalid_state');
    expect(markReadyMock).not.toHaveBeenCalledWith(expect.anything(), 'Thor', true);
  });

  it('cancelar não marca pronto', async () => {
    const prepared = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor' },
    });
    const confirmationId = String(prepared.data?.confirmation_id);
    const cancelled = await executeAction({
      actionId: 'grooming.cancel_mark_ready',
      context: ctx,
      params: { confirmation_id: confirmationId },
    });
    expect(cancelled.status).toBe('executed');
    const pending = await getConfirmation(confirmationId);
    expect(pending?.status).toBe('expired');
    const confirmed = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor', confirmation_id: confirmationId },
    });
    expect(confirmed.status).toBe('invalid_state');
    expect(markReadyMock).not.toHaveBeenCalledWith(expect.anything(), 'Thor', true);
  });

  it('fallback do Hub continua pedindo aprovação autenticada', async () => {
    process.env.PETMI_MCP_GROOMING_HUB_APPROVAL = 'true';
    const prepared = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor' },
    });
    expect(prepared.status).toBe('needs_confirmation');
    expect(String(prepared.data?.approval_url || '')).toMatch(/confirm-ui/);
    const confirmationId = String(prepared.data?.confirmation_id);
    const blocked = await executeAction({
      actionId: 'grooming.mark_ready',
      context: ctx,
      params: { pet_name: 'Thor', confirmation_id: confirmationId },
    });
    expect(blocked.status).toBe('needs_confirmation');
    expect(markReadyMock).not.toHaveBeenCalledWith(expect.anything(), 'Thor', true);
  });
});
