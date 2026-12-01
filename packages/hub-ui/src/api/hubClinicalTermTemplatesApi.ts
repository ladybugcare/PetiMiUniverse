import { apiRequest } from '@petimi/web-core';

const base = '/api/hub/clinical/term-templates';
const docsBase = '/api/hub/clinical/term-documents';

/**
 * Presets do Hub — ação / momento clínico.
 * A clínica também pode cadastrar categorias livres (1–80).
 * Legado `eutanasia` continua válido no banco; UI usa `obito`.
 */
export const HUB_TERM_CATEGORIES = [
  'consulta',
  'cirurgia',
  'castracao',
  'anestesia',
  'internacao',
  'alta',
  'obito',
  'outro',
] as const;

export type HubTermCategoryPreset = (typeof HUB_TERM_CATEGORIES)[number];
/** Preset ou texto livre (ex.: «Atestado de óbito»). */
export type HubTermCategory = HubTermCategoryPreset | (string & {});

export const HUB_TERM_CATEGORY_LABELS: Record<HubTermCategoryPreset, string> = {
  consulta: 'Consulta',
  cirurgia: 'Cirurgia',
  castracao: 'Castração',
  anestesia: 'Anestesia',
  internacao: 'Internação',
  alta: 'Alta',
  obito: 'Óbito',
  outro: 'Outro',
};

/** Slugs de fluxo próprio (exceto `outro`). */
export const HUB_TERM_OWNED_PRESETS: readonly HubTermCategoryPreset[] = [
  'consulta',
  'cirurgia',
  'castracao',
  'anestesia',
  'internacao',
  'alta',
  'obito',
] as const;

export function isHubTermCategoryPreset(value: string): value is HubTermCategoryPreset {
  return (HUB_TERM_CATEGORIES as readonly string[]).includes(value);
}

export function hubTermCategoryLabel(category: string): string {
  if (isHubTermCategoryPreset(category)) return HUB_TERM_CATEGORY_LABELS[category];
  // Legado
  if (category === 'eutanasia') return 'Eutanásia';
  return category.trim() || 'Outro';
}

/** Se o texto digitado for o rótulo de um preset, devolve o slug; senão o texto livre. */
export function resolveHubTermCategoryValue(input: string): string {
  const t = input.trim().slice(0, 80);
  if (!t) return 'outro';
  if (isHubTermCategoryPreset(t)) return t;
  // Legado: slug antigo
  if (t === 'eutanasia') return 'obito';
  const byLabel = HUB_TERM_CATEGORIES.find(
    (c) => HUB_TERM_CATEGORY_LABELS[c].localeCompare(t, 'pt-BR', { sensitivity: 'accent' }) === 0,
  );
  if (byLabel) return byLabel;
  // «Eutanásia» → preset óbito
  if (t.localeCompare('Eutanásia', 'pt-BR', { sensitivity: 'accent' }) === 0) return 'obito';
  return t;
}

/** Normaliza para match (sem acento, minúsculo). */
export function normalizeHubTermCategoryKey(category: string): string {
  return category
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Termos relevantes no fluxo de óbito: slug `obito`, legado `eutanasia`,
 * e categorias livres com óbito/atestado/morte/eutanásia.
 */
export function isDeathFlowTermCategory(category: string, _deathType?: string | null): boolean {
  const c = category.trim();
  const n = normalizeHubTermCategoryKey(c);
  if (c === 'obito' || c === 'eutanasia') return true;
  if (n.includes('eutanasia') || n.includes('obito') || n.includes('atestado') || n.includes('morte')) {
    return true;
  }
  return false;
}

/** Categorias com fluxo clínico próprio (consulta, cirurgia, alta, óbito…). */
export function isOwnedFlowTermCategory(category: string): boolean {
  const c = category.trim();
  if ((HUB_TERM_OWNED_PRESETS as readonly string[]).includes(c)) return true;
  // Legado eutanasia + livres de óbito
  return isDeathFlowTermCategory(c);
}

/** Modelos emitíveis no prontuário como «avulso» (sem casa própria). */
export function isStandaloneTermCategory(category: string): boolean {
  return !isOwnedFlowTermCategory(category);
}

export type HubClinicalTermTemplate = {
  id: string;
  clinic_id: string;
  title: string;
  category: HubTermCategory;
  description?: string | null;
  body_text?: string | null;
  file_name?: string | null;
  storage_path?: string | null;
  mime_type?: string | null;
  file_size_bytes?: number | null;
  is_active: boolean;
  sort_order: number;
  uploaded_by?: string | null;
  created_at: string;
  updated_at: string;
};

export type HubClinicalTermSignedAttachment = {
  id: string;
  storage_path: string;
  file_name?: string | null;
  mime_type?: string | null;
  title?: string | null;
};

export type HubClinicalTermDocument = {
  id: string;
  clinic_id: string;
  template_id: string;
  pet_id: string;
  hub_encounter_id?: string | null;
  hub_case_id?: string | null;
  hub_surgery_id?: string | null;
  hub_hospitalization_id?: string | null;
  notes?: string | null;
  signed_attachment_id?: string | null;
  has_signed_proof?: boolean;
  /** Comprovante assinado (quando listado com join). */
  signed_attachment?: HubClinicalTermSignedAttachment | null;
  title?: string | null;
  category?: string | null;
  version_no: number;
  issued_by?: string | null;
  issued_at: string;
  document_status: string;
  content_hash?: string;
  content_hash_short?: string;
  revoked_at?: string | null;
  created_at?: string;
  metadata?: Record<string, unknown> | null;
};

export type CreateHubClinicalTermTemplatePayload = {
  clinic_id: string;
  title: string;
  category: HubTermCategory;
  body_text: string;
  description?: string | null;
  is_active?: boolean;
  sort_order?: number;
};

export type PatchHubClinicalTermTemplatePayload = {
  clinic_id: string;
  title?: string;
  category?: HubTermCategory;
  description?: string | null;
  body_text?: string;
  is_active?: boolean;
  sort_order?: number;
};

export function formatTermFileSize(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function termHasEmitableBody(row: HubClinicalTermTemplate): boolean {
  return Boolean(row.body_text && row.body_text.trim().length > 0);
}

export function clinicalTermDocumentPdfPath(documentId: string, clinicId: string): string {
  const q = new URLSearchParams({ clinic_id: clinicId });
  return `${docsBase}/${encodeURIComponent(documentId)}/pdf?${q}`;
}

/** PDF preenchido com pet/vet — não grava emissão. */
export function clinicalTermTemplatePreviewPdfPath(
  templateId: string,
  opts: {
    clinicId: string;
    petId: string;
    issuedBy: string;
    hubEncounterId?: string | null;
    deceasedAt?: string | null;
    hubSurgeryId?: string | null;
    hubHospitalizationId?: string | null;
  },
): string {
  const q = new URLSearchParams({
    clinic_id: opts.clinicId,
    pet_id: opts.petId,
    issued_by: opts.issuedBy,
  });
  if (opts.hubEncounterId) q.set('hub_encounter_id', opts.hubEncounterId);
  if (opts.deceasedAt) q.set('deceased_at', opts.deceasedAt);
  if (opts.hubSurgeryId) q.set('hub_surgery_id', opts.hubSurgeryId);
  if (opts.hubHospitalizationId) q.set('hub_hospitalization_id', opts.hubHospitalizationId);
  return `${base}/${encodeURIComponent(templateId)}/preview-pdf?${q}`;
}

export const hubClinicalTermTemplatesApi = {
  list(clinicId: string, opts?: { includeInactive?: boolean }) {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.includeInactive) q.set('include_inactive', 'true');
    return apiRequest(`${base}?${q}`) as Promise<{
      term_templates: HubClinicalTermTemplate[];
      schema_ready?: boolean;
      migration_hint?: string;
    }>;
  },

  create(payload: CreateHubClinicalTermTemplatePayload) {
    return apiRequest(base, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{ term_template: HubClinicalTermTemplate }>;
  },

  patch(id: string, payload: PatchHubClinicalTermTemplatePayload) {
    return apiRequest(`${base}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }) as Promise<{ term_template: HubClinicalTermTemplate }>;
  },

  remove(id: string, clinicId: string) {
    const q = new URLSearchParams({ clinic_id: clinicId });
    return apiRequest(`${base}/${encodeURIComponent(id)}?${q}`, {
      method: 'DELETE',
    }) as Promise<{ ok: boolean; id: string }>;
  },

  checkMissingVars(
    templateId: string,
    payload: {
      clinic_id: string;
      pet_id: string;
      issued_by: string;
      hub_encounter_id?: string | null;
      deceased_at?: string | null;
      hub_surgery_id?: string | null;
      hub_hospitalization_id?: string | null;
    },
  ) {
    return apiRequest(`${base}/${encodeURIComponent(templateId)}/check-vars`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{
      missing: string[];
      used: string[];
      has_missing: boolean;
    }>;
  },

  issueDocument(
    templateId: string,
    payload: {
      clinic_id: string;
      pet_id: string;
      issued_by: string;
      hub_encounter_id?: string | null;
      /** ISO da data/hora do óbito — preenche `{data_obito}` / `{hora_obito}`. */
      deceased_at?: string | null;
      notes?: string | null;
      hub_case_id?: string | null;
      hub_surgery_id?: string | null;
      hub_hospitalization_id?: string | null;
    },
  ) {
    return apiRequest(`${base}/${encodeURIComponent(templateId)}/documents`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{
      document: HubClinicalTermDocument;
      content_hash_short?: string;
    }>;
  },

  listDocuments(templateId: string, clinicId: string, opts?: { petId?: string }) {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.petId) q.set('pet_id', opts.petId);
    return apiRequest(`${base}/${encodeURIComponent(templateId)}/documents?${q}`) as Promise<{
      documents: HubClinicalTermDocument[];
    }>;
  },

  listDocumentsByPet(clinicId: string, petId: string) {
    const q = new URLSearchParams({ clinic_id: clinicId, pet_id: petId });
    return apiRequest(`${docsBase}?${q}`) as Promise<{
      documents: HubClinicalTermDocument[];
      schema_ready?: boolean;
    }>;
  },

  attachSignedProof(documentId: string, clinicId: string, attachmentId: string) {
    return apiRequest(`${docsBase}/${encodeURIComponent(documentId)}/signed-proof`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, attachment_id: attachmentId }),
    }) as Promise<{ document: HubClinicalTermDocument }>;
  },
};
