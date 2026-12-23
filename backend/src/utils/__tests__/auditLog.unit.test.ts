const insert = jest.fn();
const from = jest.fn(() => ({ insert }));

jest.mock('../../config/supabase', () => ({
  supabase: {
    from: () => {
      throw new Error('createAuditLog não deve usar o client anon');
    },
  },
  supabaseAdmin: { from },
}));

import { AuditLogWriteError, createAuditLog } from '../auditLog';

describe('createAuditLog', () => {
  beforeEach(() => {
    insert.mockReset();
    from.mockClear();
    insert.mockResolvedValue({ data: [{ id: 'log-1' }], error: null });
  });

  it('grava pelo client privilegiado e preserva identidade e tenant do contexto', async () => {
    await createAuditLog({
      user_id: 'user-1',
      clinic_id: 'clinic-a',
      unit_id: 'unit-a',
      action: 'comanda_add_items',
      entity_type: 'hub_comandas',
      entity_id: 'comanda-1',
      new_values: { count: 1 },
    });

    expect(from).toHaveBeenCalledWith('audit_logs');
    expect(insert).toHaveBeenCalledWith([
      expect.objectContaining({
        user_id: 'user-1',
        clinic_id: 'clinic-a',
        unit_id: 'unit-a',
        action: 'comanda_add_items',
      }),
    ]);
  });

  it('falha de escrita não passa em silêncio', async () => {
    insert.mockResolvedValue({ data: null, error: { message: 'permission denied' } });
    await expect(
      createAuditLog({
        user_id: 'user-1',
        clinic_id: 'clinic-a',
        action: 'comanda_add_items',
      }),
    ).rejects.toBeInstanceOf(AuditLogWriteError);
  });

  it('recusa auditoria sem identidade autenticada', async () => {
    await expect(createAuditLog({ user_id: '', action: 'comanda_add_items' })).rejects.toBeInstanceOf(
      AuditLogWriteError,
    );
    expect(insert).not.toHaveBeenCalled();
  });
});
