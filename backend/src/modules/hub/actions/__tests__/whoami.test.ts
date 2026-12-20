jest.mock('../../../../config/supabase', () => ({
  supabaseAdmin: {
    auth: { admin: { getUserById: jest.fn() } },
    from: jest.fn(),
  },
  supabase: {
    from: jest.fn(() => ({ insert: jest.fn().mockResolvedValue({ error: null }) })),
  },
}));

jest.mock('../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn(),
}));

import { supabaseAdmin } from '../../../../config/supabase';
import { checkPermission } from '../../../../middleware/authMiddleware';
import { resetActionsRegistrationForTests } from '../registerAll';
import { executeAction } from '../executeAction';

const checkPermissionMock = checkPermission as jest.Mock;
const fromMock = supabaseAdmin.from as jest.Mock;
const getUserMock = supabaseAdmin.auth.admin.getUserById as jest.Mock;

function chain(result: { data: unknown; error: null }) {
  const api: Record<string, unknown> = {};
  const self = () => api;
  api.select = jest.fn(self);
  api.eq = jest.fn(self);
  api.maybeSingle = jest.fn().mockResolvedValue(result);
  return api;
}

describe('auth.whoami', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    checkPermissionMock.mockReset();
    fromMock.mockReset();
    getUserMock.mockReset();
    getUserMock.mockResolvedValue({ data: { user: { email: 'diana@example.com' } } });
    checkPermissionMock.mockImplementation(async (_u: string, _c: string, perm: string) =>
      perm === 'hub.clinic.read' || perm === 'hub.clinic.write',
    );
    fromMock.mockImplementation((table: string) => {
      if (table === 'clinics') return chain({ data: { id: 'c1', name: 'Clínica QA' }, error: null });
      if (table === 'units') return chain({ data: { id: 'u1', name: 'Unidade Centro', clinic_id: 'c1' }, error: null });
      return chain({ data: { role: 'CADMIN', operational_areas: [], status: 'active' }, error: null });
    });
    process.env.PETMI_ENV = 'staging';
  });

  it('devolve e-mail, clínica, unidade, permissões e ambiente da credencial', async () => {
    const result = await executeAction({
      actionId: 'auth.whoami',
      params: {},
      context: {
        userId: 'user-1',
        clinicId: 'c1',
        unitId: 'u1',
        provider: 'chatgpt',
        connectionId: 'conn-1',
      },
    });
    expect(result.status).toBe('executed');
    expect(result.data?.email).toBe('diana@example.com');
    expect(result.data?.clinic_name).toBe('Clínica QA');
    expect(result.data?.unit_name).toBe('Unidade Centro');
    expect(result.data?.environment).toBe('staging');
    expect(result.data?.permissions).toEqual(['hub.clinic.read', 'hub.clinic.write']);
    expect(result.data?.id).toBe('user-1:c1:u1');
  });
});
