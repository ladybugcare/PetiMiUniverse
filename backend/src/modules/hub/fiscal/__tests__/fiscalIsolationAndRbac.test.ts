import express from 'express';
import request from 'supertest';
import {
  hasExplicitFiscalPermission,
  rejectFiscalMutationsInFoundation,
  requireFiscalFoundationAccess,
  type FiscalAccessDependencies,
} from '../fiscalMiddleware';
import { createGetHubFiscalStatus, getHubFiscalCapabilities } from '../fiscalController';
import type { ClinicUserMembership } from '../../hubReportUnitScope';

const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLINIC_A = '11111111-1111-4111-8111-111111111111';
const CLINIC_B = '22222222-2222-4222-8222-222222222222';
const UNIT_1 = '33333333-3333-4333-8333-333333333333';
const UNIT_2 = '44444444-4444-4444-8444-444444444444';

const statusRpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
const fakeStatusRpc = async <T,>(fn: string, args: Record<string, unknown>): Promise<T> => {
  statusRpcCalls.push({ fn, args });
  return {
    emitters_configured: 1,
    documents_authorized: '3',
    documents_pending: 2,
    documents_rejected: 1,
    pending_actions_open: 4,
    external_documents_recorded: 0,
  } as T;
};

function buildTestApp(opts: {
  authenticated?: boolean;
  membershipClinicId?: string;
  membership: ClinicUserMembership | null;
  unitsInClinic?: Set<string>;
  linkedEmitterUnits?: Set<string>;
  env?: Record<string, string | undefined>;
}) {
  const app = express();
  app.use(express.json());

  app.use((req, _res, next) => {
    if (opts.authenticated !== false) {
      req.user = { id: USER_ID } as Express.Request['user'];
    }
    next();
  });

  const membershipClinicId = opts.membershipClinicId ?? CLINIC_A;
  const deps: FiscalAccessDependencies = {
    loadMembership: async (_uid, cid) =>
      opts.membership && membershipClinicId === cid ? opts.membership : null,
    isUnitInClinic: async (_cid, unitId) => opts.unitsInClinic?.has(unitId) ?? false,
    hasExplicitUnitEmitterLink: async (_cid, unitId) =>
      opts.linkedEmitterUnits?.has(unitId) ?? false,
    env: opts.env ?? {
      NODE_ENV: 'staging',
      RAILWAY_ENVIRONMENT_NAME: 'staging',
      HUB_FISCAL_DEPLOYMENT_ENV: 'staging',
      HUB_FISCAL_ENABLED: 'true',
      HUB_FISCAL_ALLOWED_CLINIC_IDS: CLINIC_A,
    },
  };

  const router = express.Router();
  router.use(rejectFiscalMutationsInFoundation);
  router.get(
    '/status',
    requireFiscalFoundationAccess({ permission: 'hub.fiscal.read', deps }),
    createGetHubFiscalStatus(fakeStatusRpc),
  );
  router.get(
    '/capabilities',
    requireFiscalFoundationAccess({ permission: 'hub.fiscal.read', deps }),
    getHubFiscalCapabilities,
  );
  router.get(
    '/require-unit',
    requireFiscalFoundationAccess({
      permission: 'hub.fiscal.read',
      requireUnitId: true,
      deps,
    }),
    (req, res) => res.json({ unit: req.fiscalContext?.scopedUnitId }),
  );
  router.get(
    '/require-emitter',
    requireFiscalFoundationAccess({
      permission: 'hub.fiscal.issue',
      requireUnitId: true,
      requireExplicitEmitterLink: true,
      deps,
    }),
    (_req, res) => res.json({ ok: true }),
  );
  router.get(
    '/activate-prod-check',
    requireFiscalFoundationAccess({ permission: 'hub.fiscal.activate_prod', deps }),
    (_req, res) => res.json({ ok: true }),
  );

  app.use('/api/hub/fiscal', router);
  return app;
}

describe('isolamento multi-tenant, RBAC sem wildcard e somente leitura da Fatia 1', () => {
  const cadminMembership: ClinicUserMembership = {
    role: 'CADMIN',
    status: 'active',
    unit_id: null,
    operational_areas: [],
  };

  it('bloqueia usuário não autenticado com 401', async () => {
    const app = buildTestApp({ authenticated: false, membership: cadminMembership });
    const res = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });

  it('bloqueia acesso com feature flag desligada mesmo para CADMIN ativo', async () => {
    const app = buildTestApp({
      membership: cadminMembership,
      env: {
        NODE_ENV: 'staging',
        HUB_FISCAL_ENABLED: 'false',
        HUB_FISCAL_ALLOWED_CLINIC_IDS: CLINIC_A,
      },
    });
    const res = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FISCAL_MODULE_DISABLED');
  });

  it('bloqueia acesso cross-tenant (clínica B fora da allowlist ou sem membership)', async () => {
    const app = buildTestApp({
      membership: cadminMembership,
      env: {
        NODE_ENV: 'staging',
        HUB_FISCAL_ENABLED: 'true',
        HUB_FISCAL_ALLOWED_CLINIC_IDS: `${CLINIC_A},${CLINIC_B}`,
      },
    });
    const res = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_B}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FISCAL_MEMBERSHIP_REQUIRED');
  });

  it('bloqueia membership inativo', async () => {
    const app = buildTestApp({
      membership: { ...cadminMembership, status: 'inactive' },
    });
    const res = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FISCAL_MEMBERSHIP_REQUIRED');
  });

  it('bloqueia papéis sem hub.fiscal.read (CASSISTANT, CVET_INTERNAL, CGROOMER)', async () => {
    for (const role of ['CASSISTANT', 'CVET_INTERNAL', 'CGROOMER']) {
      const app = buildTestApp({
        membership: {
          role,
          status: 'active',
          unit_id: UNIT_1,
          operational_areas: ['caixa', 'financeiro'],
        },
        unitsInClinic: new Set([UNIT_1]),
      });
      const res = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('FISCAL_PERMISSION_DENIED');
    }
  });

  it('bloqueia CADMIN em hub.fiscal.activate_prod (sem bypass por wildcard)', async () => {
    expect(hasExplicitFiscalPermission('CADMIN', [], 'hub.fiscal.activate_prod')).toBe(false);
    expect(hasExplicitFiscalPermission('CADMIN', [], 'hub.fiscal.read')).toBe(true);

    const app = buildTestApp({ membership: cadminMembership });
    const res = await request(app).get(
      `/api/hub/fiscal/activate-prod-check?clinic_id=${CLINIC_A}`,
    );
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('FISCAL_PERMISSION_DENIED');
  });

  it('valida escopo de unidade: bloqueia unidade de outra clínica e bloqueia unidade fora do escopo do usuário', async () => {
    const financeMembership: ClinicUserMembership = {
      role: 'CFINANCE',
      status: 'active',
      unit_id: UNIT_1,
      operational_areas: [],
    };
    const app = buildTestApp({
      membership: financeMembership,
      unitsInClinic: new Set([UNIT_1, UNIT_2]),
    });

    // Unidade fora da clínica → 403
    const outClinic = await request(app).get(
      `/api/hub/fiscal/status?clinic_id=${CLINIC_A}&unit_id=55555555-5555-4555-8555-555555555555`,
    );
    expect(outClinic.status).toBe(403);
    expect(outClinic.body.code).toBe('FISCAL_UNIT_OUT_OF_CLINIC');

    // Unidade da mesma clínica porém fora do escopo do CFINANCE (UNIT_1) → 403
    const outScope = await request(app).get(
      `/api/hub/fiscal/status?clinic_id=${CLINIC_A}&unit_id=${UNIT_2}`,
    );
    expect(outScope.status).toBe(403);
    expect(outScope.body.code).toBe('FISCAL_UNIT_SCOPE_DENIED');

    // Unidade dentro do escopo → 200
    const allowed = await request(app).get(
      `/api/hub/fiscal/status?clinic_id=${CLINIC_A}&unit_id=${UNIT_1}`,
    );
    expect(allowed.status).toBe(200);
    expect(allowed.body.scoped_unit_id).toBe(UNIT_1);
  });

  it('exige unit_id explícito sem fallback para unidade principal e exige vínculo explícito unidade → emitente', async () => {
    const app = buildTestApp({
      membership: cadminMembership,
      unitsInClinic: new Set([UNIT_1]),
      linkedEmitterUnits: new Set(),
    });

    const missingUnit = await request(app).get(
      `/api/hub/fiscal/require-unit?clinic_id=${CLINIC_A}`,
    );
    expect(missingUnit.status).toBe(400);
    expect(missingUnit.body.code).toBe('FISCAL_UNIT_ID_REQUIRED');

    const missingLink = await request(app).get(
      `/api/hub/fiscal/require-emitter?clinic_id=${CLINIC_A}&unit_id=${UNIT_1}`,
    );
    expect(missingLink.status).toBe(409);
    expect(missingLink.body.code).toBe('FISCAL_MISSING_UNIT_EMITTER_LINK');
  });

  it('recusa unit_id/clinic_id divergente entre query, corpo ou repetido (sem prevalecer a query)', async () => {
    const app = buildTestApp({ membership: cadminMembership, unitsInClinic: new Set([UNIT_1, UNIT_2]) });
    const bodyConflict = await request(app)
      .get(`/api/hub/fiscal/require-unit?clinic_id=${CLINIC_A}&unit_id=${UNIT_1}`)
      .send({ unit_id: UNIT_2 });
    expect(bodyConflict.status).toBe(400);
    expect(bodyConflict.body).toMatchObject({ code: 'FISCAL_SCOPE_CONFLICT', field: 'unit_id' });

    const clinicConflict = await request(app)
      .get(`/api/hub/fiscal/require-unit?clinic_id=${CLINIC_A}&unit_id=${UNIT_1}`)
      .send({ clinic_id: CLINIC_B });
    expect(clinicConflict.status).toBe(400);
    expect(clinicConflict.body.field).toBe('clinic_id');

    const repeated = await request(app).get(
      `/api/hub/fiscal/require-unit?clinic_id=${CLINIC_A}&unit_id=${UNIT_1}&unit_id=${UNIT_2}`,
    );
    expect(repeated.status).toBe(400);
    expect(repeated.body.code).toBe('FISCAL_SCOPE_CONFLICT');

    const same = await request(app)
      .get(`/api/hub/fiscal/require-unit?clinic_id=${CLINIC_A}&unit_id=${UNIT_1}`)
      .send({ unit_id: UNIT_1.toUpperCase() });
    expect(same.status).toBe(200);
    expect(same.body.unit).toBe(UNIT_1);
  });

  it('rejeita mutações genéricas (POST/PUT/PATCH/DELETE) fora da exceção issue-sim com 405', async () => {
    const app = buildTestApp({ membership: cadminMembership });
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await request(app)[method](`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`);
      expect(res.status).toBe(405);
      expect(res.body.code).toBe('FISCAL_FOUNDATION_READ_ONLY');
    }
  });

  it('retorna status e capabilities reais (contadores do banco no escopo, Gate 0 fechado, pendências contábeis explícitas)', async () => {
    const app = buildTestApp({ membership: cadminMembership });
    statusRpcCalls.length = 0;
    const statusRes = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toMatchObject({
      authorization: 'DEV-FISCAL-001',
      slice: 'fatia_3_persist_homolog',
      gate0_status: 'closed',
      environment: 'homologation',
      tp_amb: 2,
      production_emission_blocked: true,
      transmission_enabled: false,
      transmission_sim_enabled: true,
      nfe55_commercial_enabled: false,
      counters: {
        emitters_configured: 1,
        documents_authorized: 3,
        documents_pending: 2,
        documents_rejected: 1,
        pending_actions_open: 4,
      },
    });
    expect(statusRpcCalls).toEqual([
      { fn: 'hub_fiscal_status_counters', args: { p_clinic_id: CLINIC_A, p_unit_id: null } },
    ]);

    const restricted = buildTestApp({
      membership: { role: 'CMANAGER', status: 'active', unit_id: UNIT_1, operational_areas: [] },
      unitsInClinic: new Set([UNIT_1]),
    });
    statusRpcCalls.length = 0;
    const scopedRes = await request(restricted).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`);
    expect(scopedRes.status).toBe(200);
    expect(statusRpcCalls[0].args).toEqual({ p_clinic_id: CLINIC_A, p_unit_id: UNIT_1 });

    const capsRes = await request(app).get(`/api/hub/fiscal/capabilities?clinic_id=${CLINIC_A}`);
    expect(capsRes.status).toBe(200);
    expect(capsRes.body.activate_prod_blocked).toBe(true);
    expect(capsRes.body.granted_permissions).not.toContain('hub.fiscal.activate_prod');
    expect(capsRes.body.pending_accounting_decisions.length).toBeGreaterThanOrEqual(4);
    for (const d of capsRes.body.pending_accounting_decisions) {
      expect(d.status).toBe('pending_accountant_approval');
    }
  });

  it('isola novas rotas (events, export ZIP, onboarding) por clínica e permissão', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: USER_ID } as Express.Request['user'];
      next();
    });
    const deps: FiscalAccessDependencies = {
      loadMembership: async (_uid, cid) => (cid === CLINIC_A ? cadminMembership : null),
      isUnitInClinic: async () => true,
      hasExplicitUnitEmitterLink: async () => true,
      env: {
        NODE_ENV: 'staging',
        HUB_FISCAL_ENABLED: 'true',
        HUB_FISCAL_ALLOWED_CLINIC_IDS: CLINIC_A,
      },
    };
    const router = express.Router();
    router.get(
      '/events',
      requireFiscalFoundationAccess({ permission: 'hub.fiscal.read', deps }),
      (req, res) => res.json({ clinic_id: req.fiscalContext?.clinicId, items: [] }),
    );
    router.get(
      '/export/homolog-zip',
      requireFiscalFoundationAccess({ permission: 'hub.fiscal.export', deps }),
      (req, res) => {
        res.setHeader('Content-Type', 'application/zip');
        return res.send(Buffer.from('PK'));
      },
    );
    router.patch(
      '/emitters/:emitterId/onboarding',
      requireFiscalFoundationAccess({ permission: 'hub.fiscal.config', deps }),
      (req, res) => res.json({ clinic_id: req.fiscalContext?.clinicId, ok: true }),
    );
    app.use('/api/hub/fiscal', router);

    const okEvents = await request(app).get(`/api/hub/fiscal/events?clinic_id=${CLINIC_A}`);
    expect(okEvents.status).toBe(200);
    expect(okEvents.body.clinic_id).toBe(CLINIC_A);

    const crossEvents = await request(app).get(`/api/hub/fiscal/events?clinic_id=${CLINIC_B}`);
    expect(crossEvents.status).toBe(403);

    const okExport = await request(app).get(
      `/api/hub/fiscal/export/homolog-zip?clinic_id=${CLINIC_A}`,
    );
    expect(okExport.status).toBe(200);

    const crossExport = await request(app).get(
      `/api/hub/fiscal/export/homolog-zip?clinic_id=${CLINIC_B}`,
    );
    expect(crossExport.status).toBe(403);

    const okOnboarding = await request(app)
      .patch(`/api/hub/fiscal/emitters/eee/onboarding?clinic_id=${CLINIC_A}`)
      .send({ status: 'homologation_ready' });
    expect(okOnboarding.status).toBe(200);

    const crossOnboarding = await request(app)
      .patch(`/api/hub/fiscal/emitters/eee/onboarding?clinic_id=${CLINIC_B}`)
      .send({ status: 'homologation_ready' });
    expect(crossOnboarding.status).toBe(403);

    // CASSISTANT sem hub.fiscal.export → 403
    const assistApp = express();
    assistApp.use(express.json());
    assistApp.use((req, _res, next) => {
      req.user = { id: USER_ID } as Express.Request['user'];
      next();
    });
    const assistDeps: FiscalAccessDependencies = {
      loadMembership: async () => ({
        role: 'CASSISTANT',
        status: 'active',
        unit_id: UNIT_1,
        operational_areas: ['caixa'],
      }),
      isUnitInClinic: async () => true,
      hasExplicitUnitEmitterLink: async () => true,
      env: {
        NODE_ENV: 'staging',
        HUB_FISCAL_ENABLED: 'true',
        HUB_FISCAL_ALLOWED_CLINIC_IDS: CLINIC_A,
      },
    };
    const assistRouter = express.Router();
    assistRouter.get(
      '/export/homolog-zip',
      requireFiscalFoundationAccess({ permission: 'hub.fiscal.export', deps: assistDeps }),
      (_req, res) => res.send(Buffer.from('PK')),
    );
    assistApp.use('/api/hub/fiscal', assistRouter);
    const deniedExport = await request(assistApp).get(
      `/api/hub/fiscal/export/homolog-zip?clinic_id=${CLINIC_A}`,
    );
    expect(deniedExport.status).toBe(403);
    expect(deniedExport.body.code).toBe('FISCAL_PERMISSION_DENIED');
  });
});
