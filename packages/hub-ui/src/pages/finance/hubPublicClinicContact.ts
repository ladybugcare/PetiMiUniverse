export type HubPublicClinicContact = {
  name?: string | null;
  photo_url?: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
};

/** Linha de endereço para documentos públicos (comanda / lote). */
export function formatPublicClinicAddress(clinic: HubPublicClinicContact | null | undefined): string | null {
  if (!clinic) return null;
  const street = clinic.address?.trim() || '';
  const cityState = [clinic.city?.trim(), clinic.state?.trim()].filter(Boolean).join(' — ');
  const parts = [street, cityState].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}
