import {
  findConflictingStaffForClinicUser,
  revokeStaffHubAccess,
  syncStaffHubAccessLink,
} from '../hubStaffLinkUtils.js';

const mockFrom = jest.fn();
const mockListUsers = jest.fn();

jest.mock('../../../config/supabase.js', () => ({
  supabaseAdmin: {
    auth: { admin: { listUsers: (...args: unknown[]) => mockListUsers(...args) } },
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

jest.mock('../hubInvitationUtils.js', () => ({
  linkStaffMemberToClinicUser: jest.fn().mockResolvedValue(undefined),
}));

function chain(result: unknown) {
  const c: Record<string, jest.Mock> = {};
  c.select = jest.fn().mockReturnValue(c);
  c.eq = jest.fn().mockReturnValue(c);
  c.is = jest.fn().mockReturnValue(c);
  c.ilike = jest.fn().mockReturnValue(c);
  c.maybeSingle = jest.fn().mockResolvedValue(result);
  c.update = jest.fn().mockReturnValue(c);
  c.single = jest.fn().mockResolvedValue(result);
  return c;
}

describe('syncStaffHubAccessLink', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('revoga membership quando sem acesso ao Hub', async () => {
    const staffChain = chain({
      data: { clinic_user_id: 'cu-1', hub_access_email: 'a@b.com', email: 'a@b.com' },
      error: null,
    });
    const cuChain = chain({ data: null, error: null });
    const inviteChain = chain({ data: null, error: null });
    const clearChain = chain({ data: null, error: null });
    let staffCalls = 0;
    mockFrom.mockImplementation((table: string) => {
      if (table === 'hub_staff_members') {
        staffCalls += 1;
        return staffCalls === 1 ? staffChain : clearChain;
      }
      if (table === 'clinic_users') return cuChain;
      if (table === 'user_invitations') return inviteChain;
      return chain({ data: null, error: null });
    });

    const res = await syncStaffHubAccessLink({
      staffId: 'staff-1',
      clinicId: 'clinic-1',
      hasHubAccess: false,
      hubAccessEmail: 'a@b.com',
      hubAccessRole: 'CADMIN',
    });

    expect(res.linked).toBe(false);
    expect(cuChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'inactive' }),
    );
    expect(clearChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ clinic_user_id: null }),
    );
  });

  it('revokeStaffHubAccess inativa clinic_users e limpa vínculo', async () => {
    const cuChain = chain({ data: null, error: null });
    const inviteChain = chain({ data: null, error: null });
    const clearChain = chain({ data: null, error: null });
    mockFrom.mockImplementation((table: string) => {
      if (table === 'clinic_users') return cuChain;
      if (table === 'user_invitations') return inviteChain;
      if (table === 'hub_staff_members') return clearChain;
      return chain({ data: null, error: null });
    });

    const res = await revokeStaffHubAccess({
      staffId: 'staff-1',
      clinicId: 'clinic-1',
      clinicUserId: 'cu-1',
      hubAccessEmail: 'a@b.com',
    });

    expect(res.linked).toBe(false);
    expect(cuChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'inactive' }),
    );
    expect(clearChain.update).toHaveBeenCalledWith(
      expect.objectContaining({ clinic_user_id: null }),
    );
  });

  it('vincula quando e-mail corresponde a clinic_users ativo', async () => {
    mockListUsers.mockResolvedValue({
      data: { users: [{ id: 'user-1', email: 'vet@clinic.com' }] },
    });

    let call = 0;
    mockFrom.mockImplementation((table: string) => {
      call += 1;
      if (table === 'clinic_users' && call === 1) {
        return chain({
          data: { id: 'cu-1', role: 'CASSISTANT', user_id: 'user-1', status: 'active' },
          error: null,
        });
      }
      if (table === 'hub_staff_members' && call === 2) {
        return chain({ data: null, error: null });
      }
      if (table === 'clinic_users' && call === 3) {
        return chain({ data: null, error: null });
      }
      return chain({ data: null, error: null });
    });

    const res = await syncStaffHubAccessLink({
      staffId: 'staff-1',
      clinicId: 'clinic-1',
      hasHubAccess: true,
      hubAccessEmail: 'vet@clinic.com',
      hubAccessRole: 'CVET_INTERNAL',
    });

    expect(res.linked).toBe(true);
    expect(res.role_synced).toBe(true);
    expect(res.clinic_user_id).toBe('cu-1');
  });
});

describe('findConflictingStaffForClinicUser', () => {
  it('ignora o próprio staff', async () => {
    mockFrom.mockReturnValue(
      chain({ data: { id: 'staff-1' }, error: null }),
    );
    const conflict = await findConflictingStaffForClinicUser('clinic-1', 'cu-1', 'staff-1');
    expect(conflict).toBeNull();
  });
});
