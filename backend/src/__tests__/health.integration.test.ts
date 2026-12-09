import request from 'supertest';
import app from '../app';
import { buildVersionPayload } from '../routes/health';

describe('Health (integração)', () => {
  it('GET /health/live retorna status ok', async () => {
    const res = await request(app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', service: 'petivet-api' });
  });

  it('GET /health/version expõe commit e ambiente sem segredos', async () => {
    const res = await request(app).get('/health/version');
    expect(res.status).toBe(200);
    expect(res.body.service).toBe('petivet-api');
    expect(res.body).toHaveProperty('commitHash');
    expect(res.body).toHaveProperty('deployment_env');
    expect(res.body.fiscal.production_emission_compiled_lock).toBe(true);
    expect(res.body.fiscal.tp_amb_allowed).toBe(2);
    const raw = JSON.stringify(res.body);
    expect(raw).not.toMatch(/service-role|anon-key|SUPABASE|password|secret/i);
  });

  it('usa o SHA do Railway e o ambiente explícito', () => {
    const payload = buildVersionPayload({
      RAILWAY_GIT_COMMIT_SHA: 'ABCDEF1234',
      RAILWAY_ENVIRONMENT_NAME: 'staging',
      NODE_ENV: 'production',
      SUPABASE_SERVICE_ROLE_KEY: 'nao-pode-vazar',
    });
    expect(payload.commitHash).toBe('abcdef1234');
    expect(payload.deployment_env).toBe('staging');
    expect(JSON.stringify(payload)).not.toContain('nao-pode-vazar');
  });

  it('reporta trava fiscal quando o ambiente aponta produção', () => {
    const payload = buildVersionPayload({ NODE_ENV: 'production', HUB_FISCAL_ENABLED: 'true' });
    expect(payload.fiscal.module_gate).toBe('DEPLOYMENT_ENV_BLOCKED');
  });
});
