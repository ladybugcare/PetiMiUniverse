import type { ClinicPublicBranding } from './resolveClinicPublicLogo.js';

/** Campos públicos de item — sem IDs internos de staff/estoque/origem. */
export type PublicComandaItem = {
  id: string;
  pet_id: string | null;
  pet_name: string | null;
  item_kind: string;
  description: string;
  quantity: number;
  unit_amount: number;
  discount_amount: number;
  line_total: number;
  sort_order: number;
  service_date: string | null;
};

export type PublicComandaPet = {
  id: string;
  name: string;
  species: string;
  breed: string | null;
  size_tier: string;
  sex: string | null;
  avatar_url: string | null;
};

/**
 * Monta o JSON da comanda pública (tutor).
 * Allow-list explícita — não espalhar o detail interno.
 */
export function buildPublicComandaResponse(opts: {
  comanda: Record<string, unknown>;
  items: Record<string, unknown>[];
  pets: Record<string, unknown>[];
  paid_total: number;
  balance_due: number;
  clinicBranding: ClinicPublicBranding;
  payment_checkout_url: string | null;
  payment_provider?: 'infinitepay' | 'mercadopago' | null;
}) {
  const c = opts.comanda;
  const guardianRaw = c.guardian as Record<string, unknown> | null | undefined;
  const guardianName =
    guardianRaw && typeof guardianRaw.full_name === 'string' ? guardianRaw.full_name.trim() : '';

  return {
    comanda: {
      id: c.id,
      status: c.status,
      opened_at: c.opened_at ?? null,
      closed_at: c.closed_at ?? null,
      client_notes: c.client_notes ?? null,
      subtotal_amount: c.subtotal_amount ?? 0,
      discount_amount: c.discount_amount ?? 0,
      total_amount: c.total_amount ?? 0,
      financial_status: c.financial_status ?? null,
      guardian: guardianName ? { full_name: guardianName } : null,
      clinic: {
        name: opts.clinicBranding.name,
        photo_url: opts.clinicBranding.photo_url,
        phone: opts.clinicBranding.phone,
        address: opts.clinicBranding.address,
        city: opts.clinicBranding.city,
        state: opts.clinicBranding.state,
      },
    },
    items: opts.items.map(mapPublicComandaItem),
    pets: opts.pets.map(mapPublicComandaPet),
    paid_total: opts.paid_total,
    balance_due: opts.balance_due,
    payment_checkout_url: opts.payment_checkout_url,
    payment_provider: opts.payment_checkout_url ? opts.payment_provider ?? 'infinitepay' : null,
  };
}

export function mapPublicComandaItem(it: Record<string, unknown>): PublicComandaItem {
  return {
    id: String(it.id ?? ''),
    pet_id: (it.pet_id as string | null) ?? null,
    pet_name: (it.pet_name as string | null) ?? null,
    item_kind: String(it.item_kind ?? ''),
    description: String(it.description ?? ''),
    quantity: Number(it.quantity ?? 0),
    unit_amount: Number(it.unit_amount ?? 0),
    discount_amount: Number(it.discount_amount ?? 0),
    line_total: Number(it.line_total ?? 0),
    sort_order: Number(it.sort_order ?? 0),
    service_date: (it.service_date as string | null) ?? null,
  };
}

export function mapPublicComandaPet(p: Record<string, unknown>): PublicComandaPet {
  const avatar =
    typeof p.avatar_url === 'string' && p.avatar_url.trim() ? p.avatar_url.trim() : null;
  return {
    id: String(p.id ?? ''),
    name: String(p.name ?? ''),
    species: String(p.species ?? ''),
    breed: (p.breed as string | null) ?? null,
    size_tier: String(p.size_tier ?? ''),
    sex: (p.sex as string | null) ?? null,
    avatar_url: avatar,
  };
}
