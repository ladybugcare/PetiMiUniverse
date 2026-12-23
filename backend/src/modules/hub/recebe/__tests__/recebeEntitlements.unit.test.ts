import {
  combineRecebeOperationalConfigStatus,
  deriveRecebeProductStatus,
  type RecebeAddonGrant,
} from '../recebeEntitlements.js';

function grant(partial: Partial<RecebeAddonGrant>): RecebeAddonGrant {
  return {
    id: 'g1',
    clinic_id: 'c1',
    module_slug: 'recebe',
    status: 'active',
    source: 'founder_comp',
    starts_at: new Date(Date.now() - 3600_000).toISOString(),
    ends_at: null,
    reason: null,
    notes: null,
    activated_at: new Date().toISOString(),
    suspended_at: null,
    canceled_at: null,
    ...partial,
  };
}

describe('deriveRecebeProductStatus', () => {
  it('unavailable sem flag', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({}),
        configStatus: 'ready',
        featureEnabled: false,
      }),
    ).toBe('unavailable');
  });

  it('active_configured', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({}),
        configStatus: 'ready',
        featureEnabled: true,
      }),
    ).toBe('active_configured');
  });

  it('suspended', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({ status: 'suspended' }),
        configStatus: 'ready',
        featureEnabled: true,
      }),
    ).toBe('suspended');
  });

  it('awaiting config', () => {
    expect(
      deriveRecebeProductStatus({
        grant: grant({}),
        configStatus: 'incomplete',
        featureEnabled: true,
      }),
    ).toBe('active_awaiting_config');
  });

  it('só Mercado Pago conectado configura o produto sem InfinitePay', () => {
    expect(
      combineRecebeOperationalConfigStatus([
        { provider: 'mercadopago', status: 'ready', connection_status: 'connected' },
      ]),
    ).toBe('ready');
    expect(
      deriveRecebeProductStatus({
        grant: grant({}),
        configStatus: combineRecebeOperationalConfigStatus([
          { provider: 'mercadopago', status: 'ready', connection_status: 'connected' },
        ]),
        featureEnabled: true,
      }),
    ).toBe('active_configured');
  });

  it('InfinitePay pronta continua configurando o produto', () => {
    expect(
      combineRecebeOperationalConfigStatus([{ provider: 'infinitepay', status: 'ready' }]),
    ).toBe('ready');
  });

  it('conexão Mercado Pago indisponível não configura o produto sozinha', () => {
    expect(
      combineRecebeOperationalConfigStatus([
        { provider: 'mercadopago', status: 'incomplete', connection_status: 'not_connected' },
      ]),
    ).toBe('incomplete');
  });
});
