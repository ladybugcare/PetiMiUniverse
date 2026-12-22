jest.mock('../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

import { resetActionsRegistrationForTests } from '../../../hub/actions/registerAll';
import { callMcpTool, listMcpTools, scopeAllowsAction } from '../mcpServer';
import { buildMcpIdempotencyKey } from '../mcpIdempotency';
import { isAllowedOAuthRedirectUri } from '../../oauth/redirectAllowlist';
import { defaultMcpScopes, parseScopes, resolveGrantedMcpScopes } from '../../oauth/connectionService';
import { isAlexaRbacEnforced, isPetmiMcpClinicalEnabled } from '../mcpFeatureFlags';
import { clearIdempotencyForTests } from '../../../hub/actions/idempotency';
import { clearConfirmationsForTests } from '../../../hub/actions/confirmationStore';

describe('mcp security contracts', () => {
  beforeEach(() => {
    resetActionsRegistrationForTests();
    clearIdempotencyForTests();
    clearConfirmationsForTests();
    process.env.PETMI_ACTION_CONFIRMATIONS_DB = 'false';
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'false';
    delete process.env.PETMI_ALEXA_ENFORCE_RBAC;
  });

  it('desafio OAuth pede escrita e, com a flag, escopo clínico', () => {
    expect(defaultMcpScopes({ PETMI_MCP_CLINICAL_ENABLED: 'false' })).toEqual([
      'petmi.grooming.read',
      'petmi.grooming.write',
      'offline_access',
    ]);
    expect(defaultMcpScopes({ PETMI_MCP_CLINICAL_ENABLED: 'true' })).toContain('petmi.clinical.write');
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    expect(parseScopes('petmi.grooming.read')).toEqual(['petmi.grooming.read']);
    expect(parseScopes('')).toEqual(defaultMcpScopes());
    expect(resolveGrantedMcpScopes('petmi.grooming.read')).toEqual(defaultMcpScopes());
    expect(resolveGrantedMcpScopes('petmi.grooming.read petmi.grooming.write')).toEqual([
      'petmi.grooming.read',
      'petmi.grooming.write',
    ]);
  });

  it('escopo vazio nega', () => {
    expect(scopeAllowsAction([], 'grooming.list_active_appointments')).toBe(false);
    expect(scopeAllowsAction(undefined, 'grooming.start_bath')).toBe(false);
    expect(scopeAllowsAction([], 'auth.whoami')).toBe(false);
  });

  it('whoami vale para qualquer escopo autenticado', () => {
    expect(scopeAllowsAction(['petmi.grooming.read'], 'auth.whoami')).toBe(true);
  });

  it('tools clínicas ficam fora com a flag desligada', async () => {
    expect(isPetmiMcpClinicalEnabled()).toBe(false);
    const names = listMcpTools().map((t) => t.name);
    expect(names.some((n) => n.startsWith('clinical.'))).toBe(false);
    expect(names).not.toContain('clinical.list_hospitalizations');
    expect(names).not.toContain('clinical.get_hospitalization');
    expect(names).not.toContain('clinical.record_hospitalization_event');
    expect(names).toContain('auth.whoami');
    const called = await callMcpTool({
      name: 'clinical.open_context',
      args: { pet_name: 'Thor' },
      context: {
        userId: 'u',
        clinicId: 'c',
        unitId: 'un',
        provider: 'chatgpt',
        connectionId: 'conn',
      },
      scopes: ['petmi.clinical.read', 'petmi.clinical.write'],
    });
    expect(called.isError).toBe(true);
    expect(called.content[0]?.text).toMatch(/desligadas/);
  });

  it('annotations vêm da tool, não do kind', () => {
    const tools = listMcpTools();
    const list = tools.find((t) => t.name === 'grooming.list_active_appointments');
    const hint = tools.find((t) => t.name === 'grooming.finish_bath_hint');
    const ready = tools.find((t) => t.name === 'grooming.mark_ready');
    expect(list?.annotations.readOnlyHint).toBe(true);
    expect(hint?.annotations.readOnlyHint).toBe(true);
    expect(ready?.annotations.readOnlyHint).toBe(false);
    expect(ready?.annotations.destructiveHint).toBe(true);
    expect(ready?.annotations.openWorldHint).toBe(false);
    expect(ready?.description).toMatch(/nesta conversa/);
    expect(ready?.description).not.toMatch(/confirm-ui|oauth\/confirm/i);
    expect(tools.some((t) => t.name === 'grooming.cancel_mark_ready')).toBe(true);
    expect(tools.some((t) => t.name === 'grooming.get_attendance')).toBe(true);
    expect(tools.some((t) => t.name === 'grooming.set_checklist_item')).toBe(true);
    expect(tools.some((t) => t.name === 'grooming.add_extra')).toBe(true);
    expect(scopeAllowsAction(['petmi.grooming.read'], 'grooming.get_attendance')).toBe(true);
    expect(scopeAllowsAction(['petmi.grooming.read'], 'grooming.add_extra')).toBe(false);
  });

  it('reabrir contexto clínico não reusa replay de idempotência', async () => {
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    process.env.PETMI_CLINICAL_DRAFTS_DB = 'false';
    resetActionsRegistrationForTests();
    const { supabaseAdmin } = require('../../../../config/supabase');
    const encounter = {
      id: '11111111-1111-4111-8111-111111111111',
      pet_id: 'pet-1',
      unit_id: 'un',
      status: 'in_progress',
      chief_complaint: 'QA',
      summary_notes: null,
      anamnesis: {},
      physical_exam: {},
      diagnosis: {},
      clinical_revision: 1,
    };
    (supabaseAdmin.from as jest.Mock).mockImplementation(() => {
      const api: Record<string, unknown> = {};
      const self = () => api;
      api.select = jest.fn(self);
      api.eq = jest.fn(self);
      api.is = jest.fn(self);
      api.maybeSingle = jest.fn().mockResolvedValue({ data: encounter, error: null });
      return api;
    });
    const ctx = {
      userId: 'u',
      clinicId: 'c',
      unitId: 'un',
      provider: 'chatgpt' as const,
      connectionId: 'conn',
    };
    const first = await callMcpTool({
      name: 'clinical.open_context',
      args: { encounter_id: encounter.id },
      context: ctx,
      scopes: ['petmi.clinical.write'],
      idempotencyKey: 'same-open',
      idempotencyRequestHash: 'hash-open',
    });
    const second = await callMcpTool({
      name: 'clinical.open_context',
      args: { encounter_id: encounter.id },
      context: ctx,
      scopes: ['petmi.clinical.write'],
      idempotencyKey: 'same-open',
      idempotencyRequestHash: 'hash-open',
    });
    const a = JSON.parse(first.content[0]?.text || '{}');
    const b = JSON.parse(second.content[0]?.text || '{}');
    expect(a.status).toBe('executed');
    expect(b.status).toBe('executed');
    expect(a.data.draft_id).not.toBe(b.data.draft_id);
  });

  it('idempotência não usa o id JSON-RPC', () => {
    const a = buildMcpIdempotencyKey({
      connectionId: 'conn',
      tool: 'grooming.start_bath',
      args: { pet_name: 'Thor' },
      nowMs: 1_000,
    });
    const b = buildMcpIdempotencyKey({
      connectionId: 'conn',
      tool: 'grooming.start_bath',
      args: { pet_name: 'Thor' },
      nowMs: 2_000,
    });
    const other = buildMcpIdempotencyKey({
      connectionId: 'conn',
      tool: 'grooming.start_bath',
      args: { pet_name: 'Nina' },
      nowMs: 1_000,
    });
    expect(a.key).toBe(b.key);
    expect(a.key).not.toBe(other.key);
    expect(a.requestHash).not.toBe(other.requestHash);
  });

  it('redirect fora da allowlist é recusado', () => {
    expect(isAllowedOAuthRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect')).toBe(true);
    expect(isAllowedOAuthRedirectUri('https://evil.example/callback')).toBe(false);
  });

  it('RBAC da Alexa fica ligado por padrão', () => {
    expect(isAlexaRbacEnforced({})).toBe(true);
    expect(isAlexaRbacEnforced({ PETMI_ALEXA_ENFORCE_RBAC: 'false' })).toBe(false);
  });

  it('tool clínica legada fica oculta e recusa execução', async () => {
    process.env.PETMI_MCP_CLINICAL_ENABLED = 'true';
    resetActionsRegistrationForTests();
    const names = listMcpTools().map((t) => t.name);
    expect(names).toContain('clinical.open_context');
    expect(names).toContain('clinical.list_active_encounters');
    expect(scopeAllowsAction(['petmi.clinical.read'], 'clinical.list_active_encounters')).toBe(true);
    expect(scopeAllowsAction(['petmi.grooming.read'], 'clinical.list_active_encounters')).toBe(false);
    expect(names).toContain('clinical.list_hospitalizations');
    expect(names).toContain('clinical.get_hospitalization');
    expect(scopeAllowsAction(['petmi.clinical.read'], 'clinical.list_hospitalizations')).toBe(true);
    expect(scopeAllowsAction(['petmi.clinical.read'], 'clinical.get_hospitalization')).toBe(true);
    expect(scopeAllowsAction(['petmi.grooming.read'], 'clinical.list_hospitalizations')).toBe(false);
    expect(scopeAllowsAction(['petmi.grooming.read'], 'clinical.get_hospitalization')).toBe(false);
    expect(names).toContain('clinical.record_hospitalization_event');
    expect(names).toContain('clinical.complete_hospitalization_dose');
    expect(scopeAllowsAction(['petmi.clinical.read'], 'clinical.record_hospitalization_event')).toBe(false);
    expect(scopeAllowsAction(['petmi.clinical.write'], 'clinical.record_hospitalization_event')).toBe(true);
    expect(scopeAllowsAction(['petmi.clinical.write'], 'clinical.complete_hospitalization_dose')).toBe(true);
    expect(scopeAllowsAction(['petmi.clinical.read'], 'clinical.cancel_hospitalization_event')).toBe(false);
    expect(scopeAllowsAction(['petmi.clinical.write'], 'clinical.cancel_hospitalization_dose')).toBe(true);
    expect(names).toContain('clinical.list_solicitations');
    expect(names).toContain('clinical.add_prescription_items');
    expect(names).toContain('clinical.add_exam_requests');
    expect(names).toContain('clinical.add_referral');
    expect(scopeAllowsAction(['petmi.clinical.read'], 'clinical.list_solicitations')).toBe(true);
    expect(scopeAllowsAction(['petmi.clinical.read'], 'clinical.add_prescription_items')).toBe(false);
    expect(scopeAllowsAction(['petmi.clinical.write'], 'clinical.add_prescription_items')).toBe(true);
    expect(scopeAllowsAction(['petmi.clinical.write'], 'clinical.add_exam_requests')).toBe(true);
    expect(scopeAllowsAction(['petmi.clinical.write'], 'clinical.add_referral')).toBe(true);
    expect(names).toContain('clinical.confirm_save');
    expect(names).toContain('clinical.cancel_save');
    expect(names).toContain('auth.whoami');
    expect(names).not.toContain('clinical.prepare_anamnesis_draft');
    expect(names).not.toContain('clinical.confirm_save_anamnesis');
    const confirm = listMcpTools().find((t) => t.name === 'clinical.confirm_save');
    expect(confirm?.annotations.destructiveHint).toBe(true);
    expect(confirm?.description).toMatch(/payload congelado/);
    const prepare = listMcpTools().find((t) => t.name === 'clinical.prepare_save');
    expect(prepare?.description).toMatch(/nesta conversa/);
    expect(prepare?.description).not.toMatch(/confirm-ui|oauth\/confirm/i);
    const called = await callMcpTool({
      name: 'clinical.confirm_save_anamnesis',
      args: { confirmation_id: '00000000-0000-0000-0000-000000000001' },
      context: {
        userId: 'u',
        clinicId: 'c',
        unitId: 'un',
        provider: 'chatgpt',
        connectionId: 'conn',
      },
      scopes: ['petmi.clinical.write'],
    });
    expect(called.isError).toBe(true);
    expect(called.content[0]?.text).toMatch(/desligada/);
  });

  it('mark_ready no MCP ignora confirmed do modelo', async () => {
    const { supabaseAdmin } = require('../../../../config/supabase');
    const thenable = {
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      is: jest.fn().mockReturnThis(),
      in: jest.fn().mockReturnThis(),
      neq: jest.fn().mockReturnThis(),
      lt: jest.fn().mockReturnThis(),
      gt: jest.fn().mockReturnThis(),
      limit: jest.fn().mockResolvedValue({ data: [], error: null }),
    };
    (supabaseAdmin.from as jest.Mock).mockReturnValue(thenable);

    const called = await callMcpTool({
      name: 'grooming.mark_ready',
      args: { pet_name: 'Thor', confirmed: true },
      context: {
        userId: 'u',
        clinicId: 'c',
        unitId: 'un',
        provider: 'chatgpt',
        connectionId: 'conn',
        enforceRbac: true,
      },
      scopes: ['petmi.grooming.write'],
    });
    const body = JSON.parse(called.content[0]?.text || '{}');
    expect(body.status).not.toBe('executed');
  });
});
