/**
 * Handoff público InfiniteTap. Não chama a InfinitePay.
 */
jest.mock('../../../../config/supabase', () =>
  require('../../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);

jest.mock('../recebeEntitlements.js', () => ({
  assertRecebeCreateAccess: jest.fn(async () => ({ status: 'active' })),
}));

jest.mock('../recebeAllocateService.js', () => ({
  allocateProviderTransaction: jest.fn(async () => ({
    ok: true,
    result: { accounting_status: 'allocated', ledger_payment_ids: [] },
  })),
}));

import { configureSupabaseMock, getMockSupabaseClient } from '../../../../__tests__/helpers/supabaseTestDouble';
import { allocateProviderTransaction } from '../recebeAllocateService.js';
import { createTapIntent } from '../recebeTapIntentService.js';
import { getTapIntentStatus } from '../recebeTapHandoffService.js';
import {
  claimPublicTapHandoff,
  deriveTapReturnCredential,
  previewPublicTapHandoff,
  recordPublicTapReturn,
} from '../recebeTapPublicService.js';

const CLINIC = '11111111-1111-4111-8111-111111111101';
const COMANDA = '22222222-2222-4222-8222-222222222201';
const RECEIVABLE = '33333333-3333-4333-8333-333333333301';
const CONFIG = '55555555-5555-4555-8555-555555555501';
const VERSION = '66666666-6666-4666-8666-666666666601';
const DEVICE = 'a'.repeat(64);
const OTHER_DEVICE = 'b'.repeat(64);

function seed(tapEnabled = true) {
  configureSupabaseMock({
    tables: {
      hub_tutor_payment_provider_configs: [
        {
          id: CONFIG,
          clinic_id: CLINIC,
          unit_id: null,
          provider: 'infinitepay',
          status: 'ready',
          current_version_id: VERSION,
          public_config: { handle: 'clinica', infinite_tap_enabled: tapEnabled, doc_number: '12345678000190' },
        },
      ],
      hub_receivables: [
        {
          id: RECEIVABLE,
          clinic_id: CLINIC,
          final_amount: 10,
          status: 'pending',
          guardian_id: null,
          unit_id: null,
          comanda_id: COMANDA,
          created_at: '2026-01-01T00:00:00.000Z',
        },
      ],
      hub_payments: [],
      hub_financial_adjustments: [],
      hub_receivable_lines: [],
      hub_comanda_items: [],
      hub_payment_intents: [],
      hub_payment_intent_allocations: [],
      hub_payment_intent_events: [],
      hub_payment_tap_handoffs: [],
      hub_payment_provider_transactions: [],
      hub_payment_exceptions: [],
      hub_payment_webhook_inbox: [],
    },
  });
}

async function createCharge() {
  return createTapIntent({
    clinicId: CLINIC,
    sourceId: COMANDA,
    receivableIds: [RECEIVABLE],
    paymentMethod: 'credit',
    installments: 2,
  });
}

function handoffRow() {
  return getMockSupabaseClient()._state.tables.hub_payment_tap_handoffs[0];
}

describe('InfiniteTap handoff público', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env.HUB_RECEBE_ENABLED = 'true';
    process.env.HUB_RECEBE_TAP_ENABLED = 'true';
    process.env.HUB_WEB_URL = 'https://hub.example';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK = 'test-kek-recebe-secrets-32chars-min!!';
    jest.clearAllMocks();
    seed();
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('consulta o QR sem consumir o token e sem expor dados da clínica', async () => {
    const created = await createCharge();
    const preview = await previewPublicTapHandoff(created.handoff.token);
    expect(preview.status).toBe('pending');
    expect(preview.amount_cents).toBe(1000);
    expect(preview.installments).toBe(2);
    expect(handoffRow().status).toBe('pending');
    expect(preview).not.toHaveProperty('clinic_id');
    expect(preview).not.toHaveProperty('intent_id');
    expect(JSON.stringify(preview)).not.toContain(COMANDA);
  });

  it('claim concorrente só inicia uma vez e o mesmo aparelho recupera o link', async () => {
    const created = await createCharge();
    const results = await Promise.allSettled([
      claimPublicTapHandoff({ token: created.handoff.token, deviceKey: DEVICE }),
      claimPublicTapHandoff({ token: created.handoff.token, deviceKey: OTHER_DEVICE }),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const winner = results[0].status === 'fulfilled' ? DEVICE : OTHER_DEVICE;
    const recovered = await claimPublicTapHandoff({ token: created.handoff.token, deviceKey: winner });
    expect(recovered.recovered).toBe(true);
    expect(recovered.deeplink).toContain('infinitepaydash://infinitetap-app');
    const resultUrl = new URL(recovered.deeplink).searchParams.get('result_url') || '';
    expect(resultUrl).toContain(`handoff=${created.handoff.handoffId}`);
    expect(resultUrl).toContain('rt=');
    expect(JSON.stringify(handoffRow().return_payload)).not.toContain(winner);
  });

  it('outro aparelho não recupera o handoff já usado', async () => {
    const created = await createCharge();
    await claimPublicTapHandoff({ token: created.handoff.token, deviceKey: DEVICE });
    await expect(
      claimPublicTapHandoff({ token: created.handoff.token, deviceKey: OTHER_DEVICE }),
    ).rejects.toMatchObject({ status: 409, code: 'TAP_HANDOFF_CLAIMED' });
  });

  it('QR expirado não permite claim', async () => {
    const created = await createCharge();
    handoffRow().expires_at = new Date(Date.now() - 1000).toISOString();
    await expect(
      claimPublicTapHandoff({ token: created.handoff.token, deviceKey: DEVICE }),
    ).rejects.toMatchObject({ status: 410 });
    expect(handoffRow().status).toBe('expired');
  });

  it('clínica com aproximação desligada não usa o handoff público', async () => {
    const created = await createCharge();
    const config = getMockSupabaseClient()._state.tables.hub_tutor_payment_provider_configs[0];
    (config.public_config as Record<string, unknown>).infinite_tap_enabled = false;
    await expect(previewPublicTapHandoff(created.handoff.token)).rejects.toMatchObject({
      status: 403,
      code: 'RECEBE_TAP_DISABLED',
    });
    await expect(
      claimPublicTapHandoff({ token: created.handoff.token, deviceKey: DEVICE }),
    ).rejects.toMatchObject({ status: 403, code: 'RECEBE_TAP_DISABLED' });
    expect(handoffRow().status).toBe('pending');
  });

  it('retorno exige a credencial própria, persiste NSU e AUT e é idempotente', async () => {
    const created = await createCharge();
    await claimPublicTapHandoff({ token: created.handoff.token, deviceKey: DEVICE });
    await expect(
      recordPublicTapReturn({
        handoffId: created.handoff.handoffId,
        credential: 'credencial-incorreta',
        payload: { nsu: 'NSU-1' },
      }),
    ).rejects.toMatchObject({ status: 403 });

    const credential = deriveTapReturnCredential(created.handoff.handoffId);
    const first = await recordPublicTapReturn({
      handoffId: created.handoff.handoffId,
      credential,
      payload: { nsu: 'NSU-1', aut: 'AUT-1', card_brand: 'visa', merchant_document: '12345678000190' },
    });
    expect(first).toMatchObject({ persisted: true, allocated: false, conflict: false });

    const repeat = await recordPublicTapReturn({
      handoffId: created.handoff.handoffId,
      credential,
      payload: { nsu: 'NSU-1', aut: 'AUT-1', card_brand: 'visa', merchant_document: '12345678000190' },
    });
    expect(repeat.idempotent).toBe(true);

    const status = await getTapIntentStatus({ clinicId: CLINIC, intentId: String(created.intent.id) });
    expect(status.handoff?.return_payload).toMatchObject({ nsu: 'NSU-1', aut: 'AUT-1', card_brand: 'visa' });
    expect(JSON.stringify(status.handoff?.return_payload)).not.toContain('_return_credential_hash');
    expect(JSON.stringify(status.handoff?.return_payload)).not.toContain('12345678000190');
    expect(allocateProviderTransaction).not.toHaveBeenCalled();
    expect(getMockSupabaseClient()._state.tables.hub_payment_provider_transactions).toHaveLength(0);
  });

  it('retorno divergente preserva o primeiro valor e guarda a divergência', async () => {
    const created = await createCharge();
    await claimPublicTapHandoff({ token: created.handoff.token, deviceKey: DEVICE });
    const credential = deriveTapReturnCredential(created.handoff.handoffId);
    await recordPublicTapReturn({
      handoffId: created.handoff.handoffId,
      credential,
      payload: { nsu: 'NSU-1', aut: 'AUT-1' },
    });
    const conflict = await recordPublicTapReturn({
      handoffId: created.handoff.handoffId,
      credential,
      payload: { nsu: 'NSU-2', aut: 'AUT-1' },
    });
    expect(conflict.conflict).toBe(true);
    const status = await getTapIntentStatus({ clinicId: CLINIC, intentId: String(created.intent.id) });
    expect(status.handoff?.return_payload?.nsu).toBe('NSU-1');
    expect(status.handoff?.return_payload?.has_return_conflict).toBe(true);
    const events = getMockSupabaseClient()._state.tables.hub_payment_intent_events;
    expect(events.some((e) => e.event_type === 'tap_return_conflict')).toBe(true);
  });

  it('credencial de retorno não realiza claim', async () => {
    const created = await createCharge();
    const credential = deriveTapReturnCredential(created.handoff.handoffId);
    await expect(previewPublicTapHandoff(credential)).rejects.toMatchObject({ status: 404 });
    await expect(
      claimPublicTapHandoff({ token: credential, deviceKey: DEVICE }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('handoff antigo sem credencial aceita o retorno pelo identificador da URL', async () => {
    const created = await createCharge();
    const row = handoffRow();
    row.status = 'claimed';
    row.claimed_at = new Date().toISOString();
    const out = await recordPublicTapReturn({
      handoffId: created.handoff.handoffId,
      payload: { nsu: 'NSU-LEGADO', aut: 'AUT-LEGADO' },
    });
    expect(out.persisted).toBe(true);
    expect((handoffRow().return_payload as Record<string, unknown>).nsu).toBe('NSU-LEGADO');
  });

  it('handoff antigo sem credencial deixa de aceitar retorno após 24 horas do uso', async () => {
    const created = await createCharge();
    const row = handoffRow();
    row.status = 'expired';
    row.claimed_at = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    await expect(
      recordPublicTapReturn({
        handoffId: created.handoff.handoffId,
        payload: { nsu: 'NSU-LEGADO' },
      }),
    ).rejects.toMatchObject({ status: 410, code: 'TAP_RETURN_EXPIRED' });
    expect(JSON.stringify(handoffRow().return_payload ?? {})).not.toContain('NSU-LEGADO');
  });

  it('handoff sem credencial criado depois do limite de compatibilidade exige a credencial', async () => {
    const created = await createCharge();
    const row = handoffRow();
    row.status = 'claimed';
    row.claimed_at = new Date().toISOString();
    row.created_at = new Date().toISOString();
    process.env.HUB_RECEBE_TAP_LEGACY_RETURN_UNTIL = new Date(Date.now() - 60_000).toISOString();
    await expect(
      recordPublicTapReturn({
        handoffId: created.handoff.handoffId,
        payload: { nsu: 'NSU-NOVO' },
      }),
    ).rejects.toMatchObject({ status: 403, code: 'TAP_RETURN_CREDENTIAL' });
  });

  it('handoff antigo não usado no celular não aceita retorno público', async () => {
    const created = await createCharge();
    await expect(
      recordPublicTapReturn({
        handoffId: created.handoff.handoffId,
        payload: { nsu: 'NSU-X' },
      }),
    ).rejects.toMatchObject({ status: 409, code: 'TAP_RETURN_NOT_CLAIMED' });
  });
});
