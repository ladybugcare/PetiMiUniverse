jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

jest.mock('../groomingAssistantOps', () => ({
  previewGroomingExtra: jest.fn(),
  applyGroomingExtra: jest.fn(),
  loadGroomingAttendanceView: jest.fn(),
  setGroomingChecklistItem: jest.fn(),
}));

import { executeAction } from '../../executeAction';
import { resetActionsRegistrationForTests } from '../../registerAll';
import { clearConfirmationsForTests } from '../../confirmationStore';
import { applyGroomingExtra, previewGroomingExtra } from '../groomingAssistantOps';

const previewMock = previewGroomingExtra as jest.Mock;
const applyMock = applyGroomingExtra as jest.Mock;

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

describe('grooming.add_extra no ChatGPT', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    clearConfirmationsForTests();
    process.env.PETMI_ACTION_CONFIRMATIONS_DB = 'false';
    delete process.env.PETMI_MCP_GROOMING_HUB_APPROVAL;
    previewMock.mockReset();
    applyMock.mockReset();
    previewMock.mockResolvedValue({
      ok: true,
      petName: 'Thor',
      sessionId: 'session-1',
      addonId: 'addon-1',
      addonName: 'Hidratação · Completo',
      variantLabel: 'Completo',
      pricingVariant: { custom_tier_index: 1 },
      mode: 'launch',
      preview: 'Thor: lançar o adicional Hidratação · Completo na comanda.',
    });
    applyMock.mockResolvedValue({
      status: 'executed',
      message: 'Adicional Hidratação · Completo lançado em Thor.',
      petName: 'Thor',
      sessionId: 'session-1',
    });
  });

  it('não lança adicional antes da confirmação', async () => {
    const prepared = await executeAction({
      actionId: 'grooming.add_extra',
      context: ctx,
      params: { pet_name: 'Thor', addon_name: 'Hidratação', variant: 'Completo', confirmed: true },
    });
    expect(prepared.status).toBe('needs_confirmation');
    expect(prepared.data?.approval_url).toBeUndefined();
    expect(applyMock).not.toHaveBeenCalled();
  });

  it('lança o adicional depois da confirmação', async () => {
    const prepared = await executeAction({
      actionId: 'grooming.add_extra',
      context: ctx,
      params: { pet_name: 'Thor', addon_name: 'Hidratação', variant: 'Completo' },
    });
    const confirmationId = String(prepared.data?.confirmation_id);
    const confirmed = await executeAction({
      actionId: 'grooming.add_extra',
      context: ctx,
      params: {
        pet_name: 'Thor',
        addon_name: 'Hidratação',
        variant: 'Completo',
        confirmation_id: confirmationId,
      },
    });
    expect(confirmed.status).toBe('executed');
    expect(applyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ addonId: 'addon-1', sessionId: 'session-1', mode: 'launch' }),
    );
  });

  it('sem permissão de lançar, confirma o pedido à recepção', async () => {
    previewMock.mockResolvedValue({
      ok: true,
      petName: 'Thor',
      sessionId: 'session-1',
      addonId: 'addon-1',
      addonName: 'Hidratação · Completo',
      variantLabel: 'Completo',
      pricingVariant: { custom_tier_index: 1 },
      mode: 'request',
      preview: 'Thor: pedir Hidratação · Completo à recepção. Ela pede autorização ao tutor e inclui o serviço.',
    });
    applyMock.mockResolvedValue({
      status: 'executed',
      message: 'Pedido de Hidratação · Completo enviado à recepção para Thor.',
      petName: 'Thor',
      sessionId: 'session-1',
    });
    const prepared = await executeAction({
      actionId: 'grooming.add_extra',
      context: ctx,
      params: { pet_name: 'Thor', addon_name: 'Hidratação', variant: 'Completo' },
    });
    expect(prepared.status).toBe('needs_confirmation');
    expect(String(prepared.message)).toMatch(/recepção/);
    const confirmationId = String(prepared.data?.confirmation_id);
    const confirmed = await executeAction({
      actionId: 'grooming.add_extra',
      context: ctx,
      params: {
        pet_name: 'Thor',
        addon_name: 'Hidratação',
        variant: 'Completo',
        confirmation_id: confirmationId,
      },
    });
    expect(confirmed.status).toBe('executed');
    expect(applyMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: 'request', addonId: 'addon-1' }),
    );
  });
});
