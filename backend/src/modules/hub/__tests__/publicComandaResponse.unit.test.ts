import {
  buildPublicComandaResponse,
  mapPublicComandaItem,
  mapPublicComandaPet,
} from '../publicComandaResponse';

describe('buildPublicComandaResponse', () => {
  const branding = {
    name: 'Clínica QA',
    photo_url: 'https://cdn.example/logo.png',
    phone: '11999990000',
    address: 'Rua A, 1',
    city: 'São Paulo',
    state: 'SP',
  };

  it('expõe só allow-list e omite PII do tutor', () => {
    const body = buildPublicComandaResponse({
      comanda: {
        id: 'c1',
        status: 'aberta',
        opened_at: '2026-01-01T10:00:00.000Z',
        closed_at: null,
        client_notes: 'obs tutor',
        notes: 'interna',
        finance_notes: 'caixa',
        subtotal_amount: 200,
        discount_amount: 30,
        total_amount: 170,
        financial_status: 'open',
        public_token: 'secret-token',
        cancellation_resolution_reason: 'motivo interno',
        guardian_id: 'g1',
        guardian: {
          id: 'g1',
          full_name: 'Tutor QA',
          phone: '11988887777',
          email: 'tutor@qa.test',
          tax_id: '52998224725',
        },
      },
      items: [
        {
          id: 'i1',
          pet_id: 'p1',
          pet_name: 'Nina',
          item_kind: 'service',
          description: 'Banho',
          quantity: 1,
          unit_amount: 120,
          discount_amount: 0,
          line_total: 120,
          sort_order: 0,
          service_date: null,
          sold_by_staff_id: 'staff-secret',
          origin_id: 'origin-secret',
          package_balance_id: 'pkg-secret',
        },
      ],
      pets: [
        {
          id: 'p1',
          name: 'Nina',
          species: 'Cão',
          breed: 'Golden',
          size_tier: 'grande',
          sex: 'F',
          avatar_url: 'https://cdn.example/nina.jpg',
        },
      ],
      paid_total: 0,
      balance_due: 170,
      clinicBranding: branding,
      payment_checkout_url: 'https://checkout.infinitepay.io/x',
    });

    expect(body.comanda).toEqual({
      id: 'c1',
      status: 'aberta',
      opened_at: '2026-01-01T10:00:00.000Z',
      closed_at: null,
      client_notes: 'obs tutor',
      subtotal_amount: 200,
      discount_amount: 30,
      total_amount: 170,
      financial_status: 'open',
      guardian: { full_name: 'Tutor QA' },
      clinic: branding,
    });
    expect(body.comanda).not.toHaveProperty('notes');
    expect(body.comanda).not.toHaveProperty('finance_notes');
    expect(body.comanda).not.toHaveProperty('public_token');
    expect(body.comanda).not.toHaveProperty('cancellation_resolution_reason');
    expect(body.comanda).not.toHaveProperty('guardian_id');
    expect(body.comanda.guardian).not.toHaveProperty('tax_id');
    expect(body.comanda.guardian).not.toHaveProperty('phone');
    expect(body.comanda.guardian).not.toHaveProperty('email');

    expect(body.items[0]).toEqual({
      id: 'i1',
      pet_id: 'p1',
      pet_name: 'Nina',
      item_kind: 'service',
      description: 'Banho',
      quantity: 1,
      unit_amount: 120,
      discount_amount: 0,
      line_total: 120,
      sort_order: 0,
      service_date: null,
    });
    expect(body.items[0]).not.toHaveProperty('sold_by_staff_id');
    expect(body.items[0]).not.toHaveProperty('origin_id');

    expect(body.pets[0].avatar_url).toBe('https://cdn.example/nina.jpg');
    expect(body.paid_total).toBe(0);
    expect(body.balance_due).toBe(170);
    expect(body.payment_checkout_url).toBe('https://checkout.infinitepay.io/x');
    expect(body.payment_provider).toBe('infinitepay');
  });

  it('expõe o provedor Mercado Pago sem credenciais', () => {
    const body = buildPublicComandaResponse({
      comanda: { id: 'c1', status: 'aberta' },
      items: [],
      pets: [],
      paid_total: 0,
      balance_due: 10,
      clinicBranding: branding,
      payment_checkout_url: 'https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORD1',
      payment_provider: 'mercadopago',
    });
    expect(body.payment_provider).toBe('mercadopago');
    expect(JSON.stringify(body)).not.toMatch(/access_token|oauth|secret/i);
  });

  it('mapa de pet sem avatar usa null (nunca inventa URL)', () => {
    expect(mapPublicComandaPet({ id: 'p', name: 'Thor', species: 'Cão', breed: null, size_tier: 'm', sex: null }))
      .toMatchObject({ avatar_url: null });
  });

  it('mapa de item zera numéricos ausentes', () => {
    expect(mapPublicComandaItem({ id: 'x', description: 'Produto' })).toMatchObject({
      quantity: 0,
      unit_amount: 0,
      discount_amount: 0,
      line_total: 0,
      pet_id: null,
    });
  });
});
