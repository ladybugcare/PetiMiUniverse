jest.mock('../../../../../config/supabase', () => ({
  supabaseAdmin: { from: jest.fn() },
  supabase: { from: jest.fn() },
}));

jest.mock('../../../../../middleware/authMiddleware', () => ({
  checkPermission: jest.fn().mockResolvedValue(true),
}));

import {
  addonVariantOptions,
  foldGroomingLabel,
  isPendingGroomingExtraRequest,
  matchNamedOption,
  resolveAddonVariant,
} from '../groomingAssistantOps';

describe('grooming assistant matching', () => {
  it('acha item da checklist pelo rótulo', () => {
    const matched = matchNamedOption(
      [
        { key: 'ears', label: 'Ouvidos limpos' },
        { key: 'nails', label: 'Unhas cortadas' },
      ],
      'ouvidos',
    );
    expect(matched.kind).toBe('one');
    if (matched.kind === 'one') expect(matched.item.key).toBe('ears');
  });

  it('recusa item que não existe', () => {
    const matched = matchNamedOption([{ key: 'ears', label: 'Ouvidos limpos' }], 'perfume');
    expect(matched.kind).toBe('none');
  });

  it('exige tipo quando o adicional é personalizado', () => {
    const matrix = {
      kind: 'personalizado',
      tiers: [
        { label: 'Simples', cost_amount: 10, sale_amount: 20 },
        { label: 'Completo', cost_amount: 20, sale_amount: 40 },
      ],
    };
    expect(addonVariantOptions(matrix).map((item) => item.label)).toEqual(['Simples', 'Completo']);
    expect(resolveAddonVariant(matrix, null).ok).toBe(false);
    const resolved = resolveAddonVariant(matrix, 'completo');
    expect(resolved.ok).toBe(true);
    if (resolved.ok) expect(resolved.pricingVariant).toEqual({ custom_tier_index: 1 });
  });

  it('normaliza acento no nome', () => {
    expect(foldGroomingLabel('Hidratação')).toBe('hidratacao');
  });

  it('só trata pedido ainda pendente como pedido em aberto', () => {
    expect(isPendingGroomingExtraRequest({ hub_service_type_id: 'svc-1' })).toBe(true);
    expect(isPendingGroomingExtraRequest({ hub_service_type_id: 'svc-1', resolution: 'dispensado' })).toBe(false);
    expect(isPendingGroomingExtraRequest({ hub_service_type_id: 'svc-1', resolution: 'autorizado' })).toBe(false);
  });
});
