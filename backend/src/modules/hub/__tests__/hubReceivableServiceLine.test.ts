import {
  buildServiceLineEventBody,
  isRemovableManualServiceLine,
  receivableServiceLineRemoveSchema,
  receivableServiceLineSchema,
  receivableStatusAcceptsServiceLine,
} from '../hubReceivableServiceLine';

const uuid = '4e8d1f37-79ac-4c18-bca3-052f43ade56b';

describe('receivableServiceLineSchema', () => {
  const base = {
    clinic_id: uuid,
    hub_service_type_id: uuid,
    quantity: 1,
    unit_sale_amount: 45,
    reason: 'Hidratação esquecida na comanda',
  };

  it('aceita payload válido', () => {
    expect(receivableServiceLineSchema.safeParse(base).success).toBe(true);
  });

  it('exige motivo com ao menos 3 caracteres', () => {
    expect(receivableServiceLineSchema.safeParse({ ...base, reason: 'ab' }).success).toBe(false);
    expect(receivableServiceLineSchema.safeParse({ ...base, reason: '   ' }).success).toBe(false);
  });

  it('rejeita campos desconhecidos e quantidade inválida', () => {
    expect(receivableServiceLineSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(receivableServiceLineSchema.safeParse({ ...base, quantity: 0 }).success).toBe(false);
    expect(receivableServiceLineSchema.safeParse({ ...base, unit_sale_amount: -1 }).success).toBe(false);
  });
});

describe('receivableServiceLineRemoveSchema', () => {
  it('exige motivo', () => {
    expect(receivableServiceLineRemoveSchema.safeParse({ clinic_id: uuid, reason: '' }).success).toBe(false);
    expect(receivableServiceLineRemoveSchema.safeParse({ clinic_id: uuid, reason: 'Lançado por engano' }).success).toBe(
      true,
    );
  });
});

describe('receivableStatusAcceptsServiceLine', () => {
  it('aceita recebível pago (gestão de cobrança) e bloqueia cancelado/estornado', () => {
    expect(receivableStatusAcceptsServiceLine('paid')).toBe(true);
    expect(receivableStatusAcceptsServiceLine('pending')).toBe(true);
    expect(receivableStatusAcceptsServiceLine('cancelled')).toBe(false);
    expect(receivableStatusAcceptsServiceLine('refunded')).toBe(false);
  });
});

describe('isRemovableManualServiceLine', () => {
  it('só linhas manuais de serviço', () => {
    expect(isRemovableManualServiceLine({ line_kind: 'manual', hub_service_type_id: uuid })).toBe(true);
    expect(isRemovableManualServiceLine({ line_kind: 'appointment_service', hub_service_type_id: uuid })).toBe(false);
    expect(isRemovableManualServiceLine({ line_kind: 'manual', hub_service_type_id: null })).toBe(false);
    expect(
      isRemovableManualServiceLine({ line_kind: 'manual', hub_service_type_id: uuid, hub_inventory_item_id: uuid }),
    ).toBe(false);
  });
});

describe('buildServiceLineEventBody', () => {
  it('inclui descrição, quantidade, total e motivo', () => {
    const body = buildServiceLineEventBody({
      description: 'Hidratação',
      quantity: 1,
      lineTotal: 45,
      reason: 'Esquecida',
    });
    expect(body).toContain('Hidratação');
    expect(body).toContain('1 un.');
    expect(body).toContain('Motivo: Esquecida');
  });
});
