import { supabaseAdmin } from '../../config/supabase.js';

export type ClinicPublicBranding = {
  name: string | null;
  /** Logo público: override do perfil, senão photo_url da clínica. */
  photo_url: string | null;
  phone: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
};

/** Preferência: logo do perfil público → foto da clínica. */
export function pickClinicPublicLogo(
  logoOverride: string | null | undefined,
  clinicPhoto: string | null | undefined,
): string | null {
  return logoOverride?.trim() || clinicPhoto?.trim() || null;
}

function trimOrNull(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/**
 * Branding para documentos públicos (comanda, lote, etc.).
 * Preferência: hub_clinic_public_profiles.logo_override_url → clinics.photo_url.
 * Endereço/telefone vêm de `clinics` (documento de cobrança — sempre úteis ao tutor).
 */
export async function resolveClinicPublicBranding(clinicId: string): Promise<ClinicPublicBranding> {
  const [{ data: clinic }, { data: profile }] = await Promise.all([
    supabaseAdmin
      .from('clinics')
      .select('name, photo_url, phone, address, city, state')
      .eq('id', clinicId)
      .maybeSingle(),
    supabaseAdmin
      .from('hub_clinic_public_profiles')
      .select('logo_override_url')
      .eq('clinic_id', clinicId)
      .maybeSingle(),
  ]);

  const clinicRow = clinic as {
    name: string | null;
    photo_url: string | null;
    phone: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
  } | null;
  const profileRow = profile as { logo_override_url: string | null } | null;

  return {
    name: clinicRow?.name ?? null,
    photo_url: pickClinicPublicLogo(profileRow?.logo_override_url, clinicRow?.photo_url),
    phone: trimOrNull(clinicRow?.phone),
    address: trimOrNull(clinicRow?.address),
    city: trimOrNull(clinicRow?.city),
    state: trimOrNull(clinicRow?.state),
  };
}
