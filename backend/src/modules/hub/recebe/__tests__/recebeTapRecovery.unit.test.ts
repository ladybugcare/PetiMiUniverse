jest.mock('../../../../config/supabase', () =>
  require('../../../../__tests__/helpers/supabaseTestDouble').getSupabaseModule(),
);

jest.mock('../recebeEntitlements.js', () => ({
  assertRecebeCreateAccess: jest.fn(async () => ({ status: 'active' })),
}));

import { configureSupabaseMock, getMockSupabaseClient } from '../../../../__tests__/helpers/supabaseTestDouble';
import { createTapIntent } from '../recebeTapIntentService.js';
import { reissueTapHandoff } from '../recebeTapHandoffService.js';
import { claimPublicTapHandoff } from '../recebeTapPublicService.js';

const CLINIC = '11111111-1111-4111-8111-111111111101';
const COMANDA = '22222222-2222-4222-8222-222222222201';
const RECEIVABLE = '33333333-3333-4333-8333-333333333301';

describe('InfiniteTap recuperação do QR', () => {
  const env = { ...process.env };

  beforeEach(() => {
    process.env.HUB_RECEBE_ENABLED = 'true';
    process.env.HUB_RECEBE_TAP_ENABLED = 'true';
    process.env.HUB_WEB_URL = 'https://hub.example';
    process.env.HUB_TUTOR_PAYMENT_SECRETS_KEK = 'test-kek-recebe-secrets-32chars-min!!';
    configureSupabaseMock({
      tables: {
        hub_tutor_payment_provider_configs: [
          {
            id: '55555555-5555-4555-8555-555555555501',
            clinic_id: CLINIC,
            unit_id: null,
            provider: 'infinitepay',
            status: 'ready',
            current_version_id: '66666666-6666-4666-8666-666666666601',
            public_config: { handle: 'clinica', infinite_tap_enabled: true },
          },
        ],
        hub_receivables: [
          {
            id: RECEIVABLE,
            clinic_id: CLINIC,
            final_amount: 10,
            status: 'pending',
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
  });

  afterEach(() => {
    process.env = { ...env };
  });

  it('regenera QR expirado antes do claim', async () => {
    const created = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'credit',
      installments: 1,
    });
    const row = getMockSupabaseClient()._state.tables.hub_payment_tap_handoffs[0];
    row.status = 'expired';
    row.expires_at = new Date(Date.now() - 1000).toISOString();
    const next = await reissueTapHandoff({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      expectedHandoffId: created.handoff.handoffId,
    });
    expect(next.handoffId).not.toBe(created.handoff.handoffId);
    expect(next.qrUrl).toContain('/hub/recebe/tap/');
  });

  it('recusa regeneração pedida por outra aba com QR desatualizado', async () => {
    const created = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'credit',
      installments: 1,
    });
    await reissueTapHandoff({
      clinicId: CLINIC,
      intentId: String(created.intent.id),
      expectedHandoffId: created.handoff.handoffId,
    });
    await expect(
      reissueTapHandoff({
        clinicId: CLINIC,
        intentId: String(created.intent.id),
        expectedHandoffId: created.handoff.handoffId,
      }),
    ).rejects.toMatchObject({ code: 'TAP_HANDOFF_CHANGED' });
  });

  it('não gera outro QR depois que o celular iniciou a cobrança', async () => {
    const created = await createTapIntent({
      clinicId: CLINIC,
      sourceId: COMANDA,
      receivableIds: [RECEIVABLE],
      paymentMethod: 'credit',
      installments: 1,
    });
    await claimPublicTapHandoff({ token: created.handoff.token, deviceKey: 'c'.repeat(64) });
    await expect(
      reissueTapHandoff({
        clinicId: CLINIC,
        intentId: String(created.intent.id),
        expectedHandoffId: created.handoff.handoffId,
      }),
    ).rejects.toMatchObject({ code: 'TAP_HANDOFF_CLAIMED' });
  });
});
