import { supabaseAdmin } from '../../config/supabase';
import {
  embedOne,
  recordClinicalDocumentEvent,
  resolveEncounterGuardianId,
  truncateContentHash,
  type ClinicalPartySnapshot,
} from './clinicalDocumentValidation';
import {
  buildClinicalTermSnapshot,
  computeClinicalTermContentHash,
  normalizeClinicalTermBody,
  type ClinicalTermSnapshot,
} from './clinicalTermValidation';
import type { ClinicalTermPetExtras } from './clinicalTermTemplateVars';
import { recordTimelineEvent } from './hubClinicalTimelineController';

const TERM_DOC_TABLE = 'hub_clinical_term_documents';
const TERM_EVENT_TABLE = 'hub_clinical_term_document_events';

const GUARDIAN_SELECT =
  'id, full_name, phone, tax_id, id_doc_number, street, street_number, district, city, state, postal_code';

const MIGRATION_HINT =
  'Banco desatualizado: execute as migrations 187 e 189 (termos clínicos + comprovante).';

function mapTermDocumentRow(row: Record<string, unknown>): Record<string, unknown> {
  const snapshot = row.snapshot as ClinicalTermSnapshot | null | undefined;
  const title =
    (typeof snapshot?.title === 'string' && snapshot.title) ||
    (typeof row.title === 'string' ? row.title : null);
  const category =
    (typeof snapshot?.category === 'string' && snapshot.category) ||
    (typeof row.category === 'string' ? row.category : null);
  const { snapshot: _snap, ...rest } = row;
  return {
    ...rest,
    title,
    category,
    has_signed_proof: Boolean(row.signed_attachment_id),
    content_hash_short: truncateContentHash(String(row.content_hash ?? '')),
  };
}

async function nextVersionNo(templateId: string, petId: string): Promise<number> {
  const { data } = await supabaseAdmin
    .from(TERM_DOC_TABLE)
    .select('version_no')
    .eq('template_id', templateId)
    .eq('pet_id', petId)
    .order('version_no', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ? (data.version_no as number) + 1 : 1;
}

async function loadStaffParty(
  clinicId: string,
  staffId: string,
): Promise<ClinicalPartySnapshot['veterinarian'] | null> {
  const { data } = await supabaseAdmin
    .from('hub_staff_members')
    .select('id, full_name, crmv, crmv_uf, signature_image_url, stamp_image_url, clinic_id')
    .eq('id', staffId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (!data) return null;
  return {
    id: data.id as string,
    full_name: (data.full_name as string) || 'Veterinário responsável',
    crmv: (data.crmv as string | null) ?? null,
    crmv_uf: (data.crmv_uf as string | null) ?? null,
    signature_image_url: (data.signature_image_url as string | null) ?? null,
    stamp_image_url: (data.stamp_image_url as string | null) ?? null,
  };
}

export async function loadPetIssueParties(opts: {
  clinicId: string;
  petId: string;
  issuedBy: string;
  hubEncounterId?: string | null;
}): Promise<
  | {
      ok: true;
      parties: ClinicalPartySnapshot & { pet_id: string; hub_case_id: string | null };
      petExtras: ClinicalTermPetExtras;
    }
  | { ok: false; status: number; error: string }
> {
  if (opts.hubEncounterId) {
    const { data: enc, error } = await supabaseAdmin
      .from('hub_encounters')
      .select('id, pet_id, clinic_id, hub_case_id')
      .eq('id', opts.hubEncounterId)
      .eq('clinic_id', opts.clinicId)
      .maybeSingle();
    if (error) return { ok: false, status: 500, error: error.message };
    if (!enc) return { ok: false, status: 404, error: 'Atendimento não encontrado' };
    if (String(enc.pet_id) !== opts.petId) {
      return { ok: false, status: 409, error: 'Pet não corresponde ao atendimento' };
    }
  }

  const { data: petRow, error: petErr } = await supabaseAdmin
    .from('hub_pets')
    .select(
      `
      id, name, species, breed, birth_date, sex, coat_color, clinic_id,
      clinic:clinics(id, name, phone, email, address, city, state)
    `,
    )
    .eq('id', opts.petId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();

  if (petErr) return { ok: false, status: 500, error: petErr.message };
  if (!petRow) return { ok: false, status: 404, error: 'Pet não encontrado' };

  const vet = await loadStaffParty(opts.clinicId, opts.issuedBy);
  if (!vet) return { ok: false, status: 404, error: 'Veterinário responsável não encontrado' };

  const guardianId = await resolveEncounterGuardianId(opts.hubEncounterId ?? null, opts.petId);
  let guardianRow: ClinicalPartySnapshot['guardian'] | null = null;
  if (guardianId) {
    const { data: gRow } = await supabaseAdmin
      .from('hub_guardians')
      .select(GUARDIAN_SELECT)
      .eq('id', guardianId)
      .maybeSingle();
    if (gRow) {
      guardianRow = {
        id: gRow.id as string,
        full_name: (gRow.full_name as string) || 'Tutor não informado',
        phone: (gRow.phone as string | null) ?? null,
        tax_id: (gRow.tax_id as string | null) ?? null,
        id_doc_number: (gRow.id_doc_number as string | null) ?? null,
        street: (gRow.street as string | null) ?? null,
        street_number: (gRow.street_number as string | null) ?? null,
        district: (gRow.district as string | null) ?? null,
        city: (gRow.city as string | null) ?? null,
        state: (gRow.state as string | null) ?? null,
        postal_code: (gRow.postal_code as string | null) ?? null,
      };
    }
  }

  const clinicEmbed = embedOne(
    (petRow as { clinic?: ClinicalPartySnapshot['clinic'] | ClinicalPartySnapshot['clinic'][] | null })
      .clinic,
  );
  const clinic = clinicEmbed ?? {
    id: opts.clinicId,
    name: 'Clínica veterinária',
  };

  let hubCaseId: string | null = null;
  if (opts.hubEncounterId) {
    const { data: enc } = await supabaseAdmin
      .from('hub_encounters')
      .select('hub_case_id')
      .eq('id', opts.hubEncounterId)
      .maybeSingle();
    hubCaseId = (enc?.hub_case_id as string | null) ?? null;
  }

  return {
    ok: true,
    parties: {
      pet_id: opts.petId,
      hub_case_id: hubCaseId,
      clinic: {
        id: clinic.id,
        name: clinic.name,
        phone: clinic.phone ?? null,
        email: clinic.email ?? null,
        address: clinic.address ?? null,
        city: clinic.city ?? null,
        state: clinic.state ?? null,
      },
      pet: {
        id: String(petRow.id),
        name: (petRow.name as string) || '—',
        species: (petRow.species as string | null) ?? null,
        breed: (petRow.breed as string | null) ?? null,
        birth_date: (petRow.birth_date as string | null) ?? null,
      },
      guardian: guardianRow ?? {
        id: null,
        full_name: 'Tutor não informado',
        phone: null,
        tax_id: null,
        id_doc_number: null,
        street: null,
        street_number: null,
        district: null,
        city: null,
        state: null,
        postal_code: null,
      },
      veterinarian: vet,
    },
    petExtras: {
      sex: ((petRow as { sex?: string | null }).sex as string | null) ?? null,
      coat_color: ((petRow as { coat_color?: string | null }).coat_color as string | null) ?? null,
    },
  };
}

type LoadedTermTemplate = {
  id: string;
  title: string;
  category: string;
  bodyText: string;
};

async function loadActiveTermTemplate(
  clinicId: string,
  templateId: string,
): Promise<{ ok: true; template: LoadedTermTemplate } | { ok: false; status: number; error: string }> {
  const { data: template, error: tplErr } = await supabaseAdmin
    .from('hub_clinical_term_templates')
    .select('id, clinic_id, title, category, body_text, is_active, deleted_at')
    .eq('id', templateId)
    .eq('clinic_id', clinicId)
    .maybeSingle();

  if (tplErr) {
    if (/column|relation|schema|does not exist/i.test(tplErr.message)) {
      return { ok: false, status: 503, error: MIGRATION_HINT };
    }
    return { ok: false, status: 500, error: tplErr.message };
  }
  if (!template || template.deleted_at) {
    return { ok: false, status: 404, error: 'Modelo de termo não encontrado' };
  }
  if (!template.is_active) {
    return { ok: false, status: 409, error: 'Modelo de termo inativo' };
  }

  const bodyText = normalizeClinicalTermBody(String(template.body_text ?? ''));
  if (!bodyText) {
    return {
      ok: false,
      status: 409,
      error: 'Este modelo ainda não tem texto. Edite o termo em Configurações e adicione o conteúdo.',
    };
  }

  return {
    ok: true,
    template: {
      id: String(template.id),
      title: String(template.title),
      category: String(template.category),
      bodyText,
    },
  };
}

/**
 * Monta o PDF do termo com dados do pet/vet **sem** gravar emissão (pré-visualização).
 */
export async function previewClinicalTermDocument(opts: {
  clinicId: string;
  templateId: string;
  petId: string;
  issuedBy: string;
  hubEncounterId?: string | null;
  deceasedAt?: string | null;
}): Promise<
  | { ok: true; snapshot: ClinicalTermSnapshot }
  | { ok: false; status: number; error: string }
> {
  const loaded = await loadActiveTermTemplate(opts.clinicId, opts.templateId);
  if (!loaded.ok) return loaded;

  const partiesLoaded = await loadPetIssueParties({
    clinicId: opts.clinicId,
    petId: opts.petId,
    issuedBy: opts.issuedBy,
    hubEncounterId: opts.hubEncounterId ?? null,
  });
  if (!partiesLoaded.ok) return partiesLoaded;

  const snapshot = buildClinicalTermSnapshot({
    templateId: opts.templateId,
    title: loaded.template.title,
    category: loaded.template.category,
    bodyTemplate: loaded.template.bodyText,
    documentVersion: 0,
    hubEncounterId: opts.hubEncounterId ?? null,
    petId: opts.petId,
    issuedAt: new Date().toISOString(),
    deceasedAt: opts.deceasedAt ?? null,
    parties: partiesLoaded.parties,
    petExtras: partiesLoaded.petExtras,
  });

  return { ok: true, snapshot };
}

export async function issueClinicalTermDocument(opts: {
  clinicId: string;
  templateId: string;
  petId: string;
  issuedBy: string;
  hubEncounterId?: string | null;
  /** ISO da data/hora do óbito (opcional; preenche `{data_obito}` / `{hora_obito}`). */
  deceasedAt?: string | null;
  /** Observação do vet (Hub only — não entra no PDF). */
  notes?: string | null;
  hubCaseId?: string | null;
  hubSurgeryId?: string | null;
  hubHospitalizationId?: string | null;
  actorUserId?: string | null;
}): Promise<
  | {
      ok: true;
      result: {
        document: Record<string, unknown>;
        snapshot: ClinicalTermSnapshot;
        content_hash_short: string;
      };
    }
  | { ok: false; status: number; error: string }
> {
  const loaded = await loadActiveTermTemplate(opts.clinicId, opts.templateId);
  if (!loaded.ok) return loaded;

  const partiesLoaded = await loadPetIssueParties({
    clinicId: opts.clinicId,
    petId: opts.petId,
    issuedBy: opts.issuedBy,
    hubEncounterId: opts.hubEncounterId ?? null,
  });
  if (!partiesLoaded.ok) return partiesLoaded;

  const issuedAt = new Date().toISOString();
  let nextVersion: number;
  try {
    nextVersion = await nextVersionNo(opts.templateId, opts.petId);
  } catch (e) {
    const msg = (e as Error).message;
    if (/column|relation|schema|does not exist/i.test(msg)) {
      return { ok: false, status: 503, error: MIGRATION_HINT };
    }
    return { ok: false, status: 500, error: msg };
  }

  const snapshot = buildClinicalTermSnapshot({
    templateId: opts.templateId,
    title: loaded.template.title,
    category: loaded.template.category,
    bodyTemplate: loaded.template.bodyText,
    documentVersion: nextVersion,
    hubEncounterId: opts.hubEncounterId ?? null,
    petId: opts.petId,
    issuedAt,
    deceasedAt: opts.deceasedAt ?? null,
    parties: partiesLoaded.parties,
    petExtras: partiesLoaded.petExtras,
  });
  const contentHash = computeClinicalTermContentHash(snapshot);
  const notes = (opts.notes || '').trim().slice(0, 2000) || null;
  const hubCaseId = opts.hubCaseId ?? partiesLoaded.parties.hub_case_id ?? null;
  const templateTitle = loaded.template.title;

  const insertPayload: Record<string, unknown> = {
    clinic_id: opts.clinicId,
    template_id: opts.templateId,
    pet_id: opts.petId,
    hub_encounter_id: opts.hubEncounterId ?? null,
    version_no: nextVersion,
    issued_by: opts.issuedBy,
    issued_at: issuedAt,
    document_status: 'valid',
    content_hash: contentHash,
    snapshot,
    notes,
    hub_case_id: hubCaseId,
    hub_surgery_id: opts.hubSurgeryId ?? null,
    hub_hospitalization_id: opts.hubHospitalizationId ?? null,
    metadata: {
      notes,
      hub_case_id: hubCaseId,
      hub_surgery_id: opts.hubSurgeryId ?? null,
      hub_hospitalization_id: opts.hubHospitalizationId ?? null,
    },
  };

  let { data: doc, error: docErr } = await supabaseAdmin
    .from(TERM_DOC_TABLE)
    .insert(insertPayload)
    .select('*')
    .single();

  // Fallback se migration 189 ainda não rodou: sem colunas novas.
  if (docErr && /notes|hub_case_id|hub_surgery_id|hub_hospitalization_id|column/i.test(docErr.message)) {
    const legacy = await supabaseAdmin
      .from(TERM_DOC_TABLE)
      .insert({
        clinic_id: opts.clinicId,
        template_id: opts.templateId,
        pet_id: opts.petId,
        hub_encounter_id: opts.hubEncounterId ?? null,
        version_no: nextVersion,
        issued_by: opts.issuedBy,
        issued_at: issuedAt,
        document_status: 'valid',
        content_hash: contentHash,
        snapshot,
        metadata: insertPayload.metadata,
      })
      .select('*')
      .single();
    doc = legacy.data;
    docErr = legacy.error;
  }

  if (docErr || !doc) {
    const msg = docErr?.message || 'Erro ao emitir termo';
    if (/column|relation|schema|does not exist/i.test(msg)) {
      return { ok: false, status: 503, error: MIGRATION_HINT };
    }
    return { ok: false, status: 500, error: msg };
  }

  const docId = (doc as { id: string }).id;
  await recordClinicalDocumentEvent({
    table: TERM_EVENT_TABLE,
    clinic_id: opts.clinicId,
    document_id: docId,
    event_type: 'created',
    actor_user_id: opts.actorUserId ?? null,
    metadata: {
      template_id: opts.templateId,
      version_no: nextVersion,
      has_notes: Boolean(notes),
    },
  });

  const timelineBody = [
    `Versão ${nextVersion}`,
    notes ? `Obs.: ${notes}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  void recordTimelineEvent({
    clinic_id: opts.clinicId,
    pet_id: opts.petId,
    hub_case_id: hubCaseId,
    hub_encounter_id: opts.hubEncounterId ?? null,
    event_type: 'note',
    title: `Termo emitido: ${templateTitle}`,
    body: timelineBody,
    ref_type: 'clinical_term',
    ref_id: docId,
    created_by: opts.actorUserId ?? null,
  }).catch(() => undefined);

  return {
    ok: true,
    result: {
      document: mapTermDocumentRow(doc as Record<string, unknown>),
      snapshot,
      content_hash_short: truncateContentHash(contentHash),
    },
  };
}

export async function loadClinicalTermDocumentForPdf(
  documentId: string,
  clinicId: string,
): Promise<
  | { ok: true; document: Record<string, unknown>; snapshot: ClinicalTermSnapshot }
  | { ok: false; status: number; error: string }
> {
  const { data, error } = await supabaseAdmin
    .from(TERM_DOC_TABLE)
    .select('*')
    .eq('id', documentId)
    .eq('clinic_id', clinicId)
    .maybeSingle();

  if (error) {
    if (/column|relation|schema|does not exist/i.test(error.message)) {
      return { ok: false, status: 503, error: MIGRATION_HINT };
    }
    return { ok: false, status: 500, error: error.message };
  }
  if (!data) return { ok: false, status: 404, error: 'Documento de termo não encontrado' };
  if ((data as { document_status?: string }).document_status === 'revoked') {
    return { ok: false, status: 409, error: 'Documento de termo revogado' };
  }

  const snapshot = (data as { snapshot?: ClinicalTermSnapshot }).snapshot;
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, status: 500, error: 'Snapshot do termo inválido' };
  }

  return {
    ok: true,
    document: data as Record<string, unknown>,
    snapshot,
  };
}

const TERM_DOC_LIST_COLS =
  'id, clinic_id, template_id, pet_id, hub_encounter_id, hub_case_id, hub_surgery_id, hub_hospitalization_id, notes, signed_attachment_id, version_no, issued_by, issued_at, document_status, content_hash, metadata, snapshot, revoked_at, created_at';

const TERM_DOC_LIST_COLS_LEGACY =
  'id, clinic_id, template_id, pet_id, hub_encounter_id, version_no, issued_by, issued_at, document_status, content_hash, metadata, snapshot, revoked_at, created_at';

export async function listClinicalTermDocuments(opts: {
  clinicId: string;
  templateId?: string | null;
  petId?: string | null;
  limit?: number;
}): Promise<
  | { ok: true; documents: Record<string, unknown>[] }
  | { ok: false; status: number; error: string }
> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);

  const run = async (cols: string) => {
    let q = supabaseAdmin
      .from(TERM_DOC_TABLE)
      .select(cols)
      .eq('clinic_id', opts.clinicId)
      .order('issued_at', { ascending: false })
      .limit(limit);
    if (opts.templateId) q = q.eq('template_id', opts.templateId);
    if (opts.petId) q = q.eq('pet_id', opts.petId);
    return q;
  };

  let { data, error } = await run(TERM_DOC_LIST_COLS);
  if (error && /notes|hub_case_id|signed_attachment|column/i.test(error.message)) {
    ({ data, error } = await run(TERM_DOC_LIST_COLS_LEGACY));
  }

  if (error) {
    if (/column|relation|schema|does not exist/i.test(error.message)) {
      return { ok: false, status: 503, error: MIGRATION_HINT };
    }
    return { ok: false, status: 500, error: error.message };
  }

  return {
    ok: true,
    documents: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) =>
      mapTermDocumentRow(row),
    ),
  };
}

/** Marca o comprovante assinado no documento de termo. */
export async function attachSignedProofToTermDocument(opts: {
  clinicId: string;
  documentId: string;
  attachmentId: string;
  actorUserId?: string | null;
}): Promise<
  | { ok: true; document: Record<string, unknown> }
  | { ok: false; status: number; error: string }
> {
  const { data: doc, error: loadErr } = await supabaseAdmin
    .from(TERM_DOC_TABLE)
    .select('id, clinic_id, pet_id, document_status')
    .eq('id', opts.documentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();

  if (loadErr) {
    if (/column|relation|schema|does not exist/i.test(loadErr.message)) {
      return { ok: false, status: 503, error: MIGRATION_HINT };
    }
    return { ok: false, status: 500, error: loadErr.message };
  }
  if (!doc) return { ok: false, status: 404, error: 'Documento de termo não encontrado' };
  if ((doc as { document_status?: string }).document_status === 'revoked') {
    return { ok: false, status: 409, error: 'Documento de termo revogado' };
  }

  const { data: att, error: attErr } = await supabaseAdmin
    .from('hub_clinical_attachments')
    .select('id, clinic_id, pet_id, deleted_at')
    .eq('id', opts.attachmentId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();

  if (attErr) {
    return { ok: false, status: 500, error: attErr.message };
  }
  if (!att || att.deleted_at) {
    return { ok: false, status: 404, error: 'Anexo não encontrado' };
  }
  if (att.pet_id !== (doc as { pet_id: string }).pet_id) {
    return { ok: false, status: 400, error: 'Anexo não pertence ao mesmo pet do termo' };
  }

  await supabaseAdmin
    .from('hub_clinical_attachments')
    .update({ clinical_term_document_id: opts.documentId })
    .eq('id', opts.attachmentId)
    .eq('clinic_id', opts.clinicId);

  const { data: updated, error: updErr } = await supabaseAdmin
    .from(TERM_DOC_TABLE)
    .update({ signed_attachment_id: opts.attachmentId })
    .eq('id', opts.documentId)
    .eq('clinic_id', opts.clinicId)
    .select(TERM_DOC_LIST_COLS)
    .maybeSingle();

  if (updErr) {
    if (/signed_attachment|column/i.test(updErr.message)) {
      return { ok: false, status: 503, error: MIGRATION_HINT };
    }
    return { ok: false, status: 500, error: updErr.message };
  }
  if (!updated) return { ok: false, status: 404, error: 'Documento de termo não encontrado' };

  await recordClinicalDocumentEvent({
    table: TERM_EVENT_TABLE,
    clinic_id: opts.clinicId,
    document_id: opts.documentId,
    event_type: 'signed_uploaded',
    actor_user_id: opts.actorUserId ?? null,
    metadata: { attachment_id: opts.attachmentId },
  });

  return { ok: true, document: mapTermDocumentRow(updated as Record<string, unknown>) };
}

export { TERM_DOC_TABLE, TERM_EVENT_TABLE, MIGRATION_HINT };
