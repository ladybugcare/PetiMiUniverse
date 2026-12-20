type QueryResult = { data: unknown; error: unknown };

const tableResults: Record<string, QueryResult> = {};
const insertCalls: Array<{ table: string; row: Record<string, unknown> }> = [];

function makeQuery(table: string) {
  const query: Record<string, unknown> = {};
  const self = () => query;
  for (const method of ['select', 'eq', 'is', 'in', 'order', 'limit', 'update', 'neq']) {
    query[method] = jest.fn(self);
  }
  query.insert = jest.fn((row: Record<string, unknown>) => {
    insertCalls.push({ table, row });
    return query;
  });
  const result = () => tableResults[table] ?? { data: null, error: null };
  query.maybeSingle = jest.fn(async () => result());
  query.single = jest.fn(async () => {
    if (insertCalls.some((call) => call.table === table)) {
      return { data: { id: 'ev-2' }, error: null };
    }
    return result();
  });
  query.then = (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result()).then(resolve, reject);
  return query;
}

jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: {
    from: jest.fn((table: string) => makeQuery(table)),
  },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn(),
}));

jest.mock('../groomingDomain', () => {
  const actual = jest.requireActual('../groomingDomain');
  return {
    ...actual,
    loadDayTargets: jest.fn(),
  };
});

jest.mock('../../../hubGroomingDrawerController', () => ({
  getGroomingTypeIdSet: jest.fn(),
  groomingParentTypeIdsForAppointment: jest.fn(),
  listAvailableAddonsForParents: jest.fn(),
  listRequestableGroomingServices: jest.fn(),
  resolveDrawerChecklistTemplate: jest.fn(),
  insertGroomingSessionExtra: jest.fn(),
}));

jest.mock('../../../hubStaffResolve', () => ({
  resolveStaffIdForUser: jest.fn(),
}));

jest.mock('../../../hubNotifyEvents', () => ({
  notifyHubGroomingExtraRequest: jest.fn(),
}));

jest.mock('../../../receptionSync', () => ({
  scheduleReceptionSync: jest.fn(),
}));

import { checkPermission } from '../../../../../middleware/authMiddleware';
import {
  getGroomingTypeIdSet,
  groomingParentTypeIdsForAppointment,
  insertGroomingSessionExtra,
  listAvailableAddonsForParents,
  listRequestableGroomingServices,
} from '../../../hubGroomingDrawerController';
import { resolveStaffIdForUser } from '../../../hubStaffResolve';
import { notifyHubGroomingExtraRequest } from '../../../hubNotifyEvents';
import { applyGroomingExtra, previewGroomingExtra } from '../groomingAssistantOps';
import { loadDayTargets } from '../groomingDomain';

const checkPermissionMock = checkPermission as jest.Mock;
const loadDayTargetsMock = loadDayTargets as jest.Mock;
const insertExtraMock = insertGroomingSessionExtra as jest.Mock;
const notifyMock = notifyHubGroomingExtraRequest as jest.Mock;

const ctx = {
  userId: 'user-1',
  clinicId: 'clinic-1',
  unitId: 'unit-1',
  provider: 'chatgpt' as const,
  connectionId: 'conn-1',
};

const hydration = {
  id: 'addon-1',
  name: 'Hidratação',
  is_addon: true,
  sale_amount: 40,
  pricing_matrix: null,
};

describe('grooming extra por permissão', () => {
  beforeEach(() => {
    insertCalls.length = 0;
    for (const key of Object.keys(tableResults)) delete tableResults[key];
    checkPermissionMock.mockReset();
    loadDayTargetsMock.mockReset();
    insertExtraMock.mockReset();
    notifyMock.mockReset();
    (listAvailableAddonsForParents as jest.Mock).mockReset();
    (listRequestableGroomingServices as jest.Mock).mockReset();
    (resolveStaffIdForUser as jest.Mock).mockResolvedValue('staff-1');
    (getGroomingTypeIdSet as jest.Mock).mockResolvedValue(new Set(['parent-1']));
    (groomingParentTypeIdsForAppointment as jest.Mock).mockResolvedValue(['parent-1']);
    (listAvailableAddonsForParents as jest.Mock).mockResolvedValue([hydration]);
    (listRequestableGroomingServices as jest.Mock).mockResolvedValue([hydration]);
    loadDayTargetsMock.mockResolvedValue([
      {
        sessionId: 'session-1',
        appointmentId: 'appt-1',
        petId: 'pet-1',
        petName: 'Thor',
        stage: 'in_service',
        unitId: 'unit-1',
        startsAt: null,
      },
    ]);
    tableResults.hub_grooming_sessions = {
      data: {
        id: 'session-1',
        unit_id: 'unit-1',
        pet_id: 'pet-1',
        hub_appointment_id: 'appt-1',
        grooming_stage: 'in_service',
        checklist: {},
      },
      error: null,
    };
    tableResults.hub_grooming_session_extras = { data: [], error: null };
    tableResults.hub_grooming_events = { data: [], error: null };
  });

  it('com hub.appointments.write prepara o lançamento na comanda', async () => {
    checkPermissionMock.mockResolvedValue(true);
    const preview = await previewGroomingExtra(ctx, { pet_name: 'Thor', addon_name: 'Hidratação' });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.mode).toBe('launch');
      expect(preview.preview).toMatch(/lançar/);
    }
    expect(listRequestableGroomingServices).not.toHaveBeenCalled();
  });

  it('sem hub.appointments.write prepara o pedido à recepção', async () => {
    checkPermissionMock.mockResolvedValue(false);
    const preview = await previewGroomingExtra(ctx, { pet_name: 'Thor', addon_name: 'Hidratação' });
    expect(preview.ok).toBe(true);
    if (preview.ok) {
      expect(preview.mode).toBe('request');
      expect(preview.preview).toMatch(/recepção/);
    }
    expect(listAvailableAddonsForParents).not.toHaveBeenCalled();
    expect(listRequestableGroomingServices).toHaveBeenCalled();
  });

  it('pedido ainda pendente não se repete', async () => {
    checkPermissionMock.mockResolvedValue(false);
    tableResults.hub_grooming_events = {
      data: [{ id: 'ev-1', payload: { hub_service_type_id: 'addon-1', name: 'Hidratação' } }],
      error: null,
    };
    const preview = await previewGroomingExtra(ctx, { pet_name: 'Thor', addon_name: 'Hidratação' });
    expect(preview.ok).toBe(false);
    if (!preview.ok) expect(preview.result.status).toBe('already_applied');
  });

  it('pedido dispensado pode ser feito de novo', async () => {
    checkPermissionMock.mockResolvedValue(false);
    tableResults.hub_grooming_events = {
      data: [
        {
          id: 'ev-1',
          payload: { hub_service_type_id: 'addon-1', name: 'Hidratação', resolution: 'dispensado' },
        },
      ],
      error: null,
    };
    const preview = await previewGroomingExtra(ctx, { pet_name: 'Thor', addon_name: 'Hidratação' });
    expect(preview.ok).toBe(true);
    if (preview.ok) expect(preview.mode).toBe('request');
  });

  it('confirmação sem permissão de lançar avisa a recepção e não grava adicional', async () => {
    checkPermissionMock.mockResolvedValue(false);
    const written = await applyGroomingExtra(ctx, {
      sessionId: 'session-1',
      addonId: 'addon-1',
      pricingVariant: null,
      petName: 'Thor',
      addonName: 'Hidratação',
      mode: 'request',
    });
    expect(written.status).toBe('executed');
    expect(written.message).toMatch(/recepção/);
    expect(insertExtraMock).not.toHaveBeenCalled();
    expect(insertCalls).toEqual([
      expect.objectContaining({
        table: 'hub_grooming_events',
        row: expect.objectContaining({
          event_type: 'extra_request',
          title: 'Pedido de serviço',
          body: 'Hidratação',
          payload: expect.objectContaining({ hub_service_type_id: 'addon-1', name: 'Hidratação' }),
        }),
      }),
    ]);
    expect(notifyMock).toHaveBeenCalled();
  });

  it('não lança na comanda se a permissão de lançar sumiu depois da preparação', async () => {
    checkPermissionMock.mockResolvedValue(false);
    const written = await applyGroomingExtra(ctx, {
      sessionId: 'session-1',
      addonId: 'addon-1',
      pricingVariant: null,
      petName: 'Thor',
      addonName: 'Hidratação',
      mode: 'launch',
    });
    expect(written.status).toBe('forbidden');
    expect(insertExtraMock).not.toHaveBeenCalled();
    expect(insertCalls).toHaveLength(0);
  });
});
