import type { Request, Response } from 'express';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import { isMissingPostgrestRelation } from '../../utils/supabaseSchemaErrors.js';
import {
  attachSignedProofToTermDocument,
  checkClinicalTermMissingVars,
  issueClinicalTermDocument,
  listClinicalTermDocuments,
  loadClinicalTermDocumentForPdf,
  previewClinicalTermDocument,
  MIGRATION_HINT as DOCS_MIGRATION_HINT,
  TERM_EVENT_TABLE,
} from './clinicalTermDocumentIssue';
import { recordClinicalDocumentEvent } from './clinicalDocumentValidation';
import {
  CLINICAL_TERM_BODY_MAX,
  normalizeClinicalTermBody,
} from './clinicalTermValidation';
import { streamValidatableClinicalTermPdf } from './hubClinicalTermPdf';

const uuidStr = z.string().uuid();

/** Presets ou texto livre cadastrado na clínica (1–80). */
const categorySchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((v) => !/[\r\n]/.test(v), { message: 'Categoria inválida' });

const MIGRATION_HINT =
  'Tabela hub_clinical_term_templates ausente. Execute a migration 168_create_hub_clinical_term_templates.sql (e 187 para body_text/documentos).';

const SELECT_COLS =
  'id, clinic_id, title, category, description, body_text, file_name, storage_path, mime_type, file_size_bytes, is_active, sort_order, uploaded_by, created_at, updated_at';

const createSchema = z.object({
  clinic_id: uuidStr,
  title: z.string().trim().min(1).max(200),
  category: categorySchema,
  description: z.string().trim().max(2000).optional().nullable(),
  body_text: z.string().min(1).max(CLINICAL_TERM_BODY_MAX),
  is_active: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(9999).optional(),
});

const patchSchema = z.object({
  clinic_id: uuidStr,
  title: z.string().trim().min(1).max(200).optional(),
  category: categorySchema.optional(),
  description: z.string().trim().max(2000).optional().nullable(),
  body_text: z.string().min(1).max(CLINICAL_TERM_BODY_MAX).optional(),
  is_active: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(9999).optional(),
});

const issueSchema = z.object({
  clinic_id: uuidStr,
  pet_id: uuidStr,
  issued_by: uuidStr,
  hub_encounter_id: uuidStr.optional().nullable(),
  /** ISO da data/hora do óbito (preenche `{data_obito}` / `{hora_obito}`). */
  deceased_at: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .refine((v) => !Number.isNaN(new Date(v).getTime()), { message: 'deceased_at inválido' })
    .optional()
    .nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  hub_case_id: uuidStr.optional().nullable(),
  hub_surgery_id: uuidStr.optional().nullable(),
  hub_hospitalization_id: uuidStr.optional().nullable(),
});

export const listHubClinicalTermTemplates = async (req: Request, res: Response) => {
  try {
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    if (!clinic_id.success) return res.status(400).json({ error: 'clinic_id obrigatório' });

    const includeInactive = req.query.include_inactive === 'true';

    let q = supabaseAdmin
      .from('hub_clinical_term_templates')
      .select(SELECT_COLS)
      .eq('clinic_id', clinic_id.data)
      .is('deleted_at', null)
      .order('sort_order', { ascending: true })
      .order('title', { ascending: true });

    if (!includeInactive) q = q.eq('is_active', true);

    const { data, error } = await q;
    if (error) {
      if (isMissingPostgrestRelation(error)) {
        return res.json({ term_templates: [], schema_ready: false, migration_hint: MIGRATION_HINT });
      }
      // body_text column missing — fall back without it until migration 187
      if (/body_text/i.test(error.message)) {
        const fallback = await supabaseAdmin
          .from('hub_clinical_term_templates')
          .select(
            'id, clinic_id, title, category, description, file_name, storage_path, mime_type, file_size_bytes, is_active, sort_order, uploaded_by, created_at, updated_at',
          )
          .eq('clinic_id', clinic_id.data)
          .is('deleted_at', null)
          .order('sort_order', { ascending: true })
          .order('title', { ascending: true });
        if (fallback.error) {
          return res.status(500).json({ error: fallback.error.message });
        }
        const rows = (fallback.data ?? []).map((r) => ({ ...r, body_text: null }));
        return res.json({
          term_templates: includeInactive ? rows : rows.filter((r) => r.is_active),
          schema_ready: true,
          migration_hint: DOCS_MIGRATION_HINT,
        });
      }
      return res.status(500).json({ error: error.message });
    }
    return res.json({ term_templates: data ?? [], schema_ready: true });
  } catch (e) {
    console.error('[clinical_term_templates] list', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** POST /api/hub/clinical/term-templates — JSON: título + corpo do termo */
export const createHubClinicalTermTemplate = async (req: Request, res: Response) => {
  try {
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.error.flatten() });
    }
    const b = parsed.data;
    const bodyText = normalizeClinicalTermBody(b.body_text);
    if (!bodyText) {
      return res.status(400).json({ error: 'Informe o texto do termo' });
    }

    const { data, error } = await supabaseAdmin
      .from('hub_clinical_term_templates')
      .insert({
        clinic_id: b.clinic_id,
        title: b.title,
        category: b.category,
        description: b.description?.trim() || null,
        body_text: bodyText,
        file_name: null,
        storage_path: null,
        mime_type: null,
        file_size_bytes: null,
        is_active: b.is_active ?? true,
        sort_order: b.sort_order ?? 0,
        uploaded_by: req.user?.id ?? null,
      })
      .select(SELECT_COLS)
      .single();

    if (error) {
      if (isMissingPostgrestRelation(error)) {
        return res.status(503).json({ error: MIGRATION_HINT });
      }
      if (/body_text|null value.*file_name|null value.*storage_path/i.test(error.message)) {
        return res.status(503).json({ error: DOCS_MIGRATION_HINT });
      }
      return res.status(500).json({ error: error.message });
    }
    return res.status(201).json({ term_template: data });
  } catch (e) {
    console.error('[clinical_term_templates] create', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const patchHubClinicalTermTemplate = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const body = patchSchema.safeParse(req.body);
    if (!idParsed.success || !body.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: body.error?.flatten() });
    }
    const { clinic_id, ...fields } = body.data;
    if (Object.keys(fields).length === 0) {
      return res.status(400).json({ error: 'Nada para atualizar' });
    }

    const update: Record<string, unknown> = { ...fields };
    if (typeof fields.body_text === 'string') {
      const normalized = normalizeClinicalTermBody(fields.body_text);
      if (!normalized) {
        return res.status(400).json({ error: 'Informe o texto do termo' });
      }
      update.body_text = normalized;
    }

    const { data, error } = await supabaseAdmin
      .from('hub_clinical_term_templates')
      .update(update)
      .eq('id', idParsed.data)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .select(SELECT_COLS)
      .single();

    if (error) {
      if (isMissingPostgrestRelation(error)) {
        return res.status(503).json({ error: MIGRATION_HINT });
      }
      if (/body_text/i.test(error.message)) {
        return res.status(503).json({ error: DOCS_MIGRATION_HINT });
      }
      if (error.code === 'PGRST116') {
        return res.status(404).json({ error: 'Termo não encontrado' });
      }
      return res.status(500).json({ error: error.message });
    }
    return res.json({ term_template: data });
  } catch (e) {
    console.error('[clinical_term_templates] patch', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const deleteHubClinicalTermTemplate = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinic_id = uuidStr.safeParse(req.query.clinic_id ?? req.body?.clinic_id);
    if (!idParsed.success || !clinic_id.success) {
      return res.status(400).json({ error: 'id e clinic_id obrigatórios' });
    }

    const { data, error } = await supabaseAdmin
      .from('hub_clinical_term_templates')
      .update({ deleted_at: new Date().toISOString(), is_active: false })
      .eq('id', idParsed.data)
      .eq('clinic_id', clinic_id.data)
      .is('deleted_at', null)
      .select('id')
      .single();

    if (error) {
      if (isMissingPostgrestRelation(error)) {
        return res.status(503).json({ error: MIGRATION_HINT });
      }
      if (error.code === 'PGRST116') {
        return res.status(404).json({ error: 'Termo não encontrado' });
      }
      return res.status(500).json({ error: error.message });
    }
    return res.json({ ok: true, id: data.id });
  } catch (e) {
    console.error('[clinical_term_templates] delete', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** POST /clinical/term-templates/:id/check-vars — variáveis usadas no modelo que ficariam vazias. */
export const checkHubClinicalTermMissingVars = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const body = issueSchema.safeParse(req.body);
    if (!idParsed.success || !body.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: body.error?.flatten() });
    }

    const result = await checkClinicalTermMissingVars({
      clinicId: body.data.clinic_id,
      templateId: idParsed.data,
      petId: body.data.pet_id,
      issuedBy: body.data.issued_by,
      hubEncounterId: body.data.hub_encounter_id ?? null,
      deceasedAt: body.data.deceased_at ?? null,
      hubSurgeryId: body.data.hub_surgery_id ?? null,
      hubHospitalizationId: body.data.hub_hospitalization_id ?? null,
    });

    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    return res.json({
      missing: result.missing,
      used: result.used,
      has_missing: result.missing.length > 0,
    });
  } catch (e) {
    console.error('[clinical_term_documents] check_vars', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** GET /clinical/term-templates/:id/preview-pdf — PDF preenchido sem gravar emissão. */
export const previewHubClinicalTermDocumentPdf = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    const pet_id = uuidStr.safeParse(req.query.pet_id);
    const issued_by = uuidStr.safeParse(req.query.issued_by);
    const hub_encounter_id = req.query.hub_encounter_id
      ? uuidStr.safeParse(req.query.hub_encounter_id)
      : null;
    const hub_surgery_id = req.query.hub_surgery_id
      ? uuidStr.safeParse(req.query.hub_surgery_id)
      : null;
    const hub_hospitalization_id = req.query.hub_hospitalization_id
      ? uuidStr.safeParse(req.query.hub_hospitalization_id)
      : null;
    const deceasedRaw =
      typeof req.query.deceased_at === 'string' ? req.query.deceased_at.trim() : '';
    const deceased_at =
      deceasedRaw && !Number.isNaN(new Date(deceasedRaw).getTime()) ? deceasedRaw : null;

    if (!idParsed.success || !clinic_id.success || !pet_id.success || !issued_by.success) {
      return res.status(400).json({
        error: 'id, clinic_id, pet_id e issued_by obrigatórios',
      });
    }
    if (req.query.hub_encounter_id && !hub_encounter_id?.success) {
      return res.status(400).json({ error: 'hub_encounter_id inválido' });
    }
    if (req.query.hub_surgery_id && !hub_surgery_id?.success) {
      return res.status(400).json({ error: 'hub_surgery_id inválido' });
    }
    if (req.query.hub_hospitalization_id && !hub_hospitalization_id?.success) {
      return res.status(400).json({ error: 'hub_hospitalization_id inválido' });
    }

    const result = await previewClinicalTermDocument({
      clinicId: clinic_id.data,
      templateId: idParsed.data,
      petId: pet_id.data,
      issuedBy: issued_by.data,
      hubEncounterId: hub_encounter_id?.success ? hub_encounter_id.data : null,
      deceasedAt: deceased_at,
      hubSurgeryId: hub_surgery_id?.success ? hub_surgery_id.data : null,
      hubHospitalizationId: hub_hospitalization_id?.success
        ? hub_hospitalization_id.data
        : null,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    const safeTitle = (result.snapshot.title || 'termo')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .toLowerCase() || 'termo';

    await streamValidatableClinicalTermPdf(res, result.snapshot, {
      filename: `preview-${safeTitle}.pdf`,
    });
  } catch (e) {
    console.error('[clinical_term_documents] preview_pdf', e);
    if (!res.headersSent) {
      return res.status(500).json({ error: (e as Error)?.message || 'Erro ao gerar pré-visualização' });
    }
  }
};

/** POST /clinical/term-templates/:id/documents */
export const issueHubClinicalTermDocument = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const body = issueSchema.safeParse(req.body);
    if (!idParsed.success || !body.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: body.error?.flatten() });
    }

    const result = await issueClinicalTermDocument({
      clinicId: body.data.clinic_id,
      templateId: idParsed.data,
      petId: body.data.pet_id,
      issuedBy: body.data.issued_by,
      hubEncounterId: body.data.hub_encounter_id ?? null,
      deceasedAt: body.data.deceased_at ?? null,
      notes: body.data.notes ?? null,
      hubCaseId: body.data.hub_case_id ?? null,
      hubSurgeryId: body.data.hub_surgery_id ?? null,
      hubHospitalizationId: body.data.hub_hospitalization_id ?? null,
      actorUserId: req.user?.id ?? null,
    });

    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    return res.status(201).json({
      document: result.result.document,
      content_hash_short: result.result.content_hash_short,
    });
  } catch (e) {
    console.error('[clinical_term_documents] issue', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** GET /clinical/term-templates/:id/documents?clinic_id=&pet_id= */
export const listHubClinicalTermDocuments = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    const pet_id = req.query.pet_id ? uuidStr.safeParse(req.query.pet_id) : null;
    if (!idParsed.success || !clinic_id.success) {
      return res.status(400).json({ error: 'id e clinic_id obrigatórios' });
    }
    if (req.query.pet_id && !pet_id?.success) {
      return res.status(400).json({ error: 'pet_id inválido' });
    }

    const result = await listClinicalTermDocuments({
      clinicId: clinic_id.data,
      templateId: idParsed.data,
      petId: pet_id?.success ? pet_id.data : null,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ documents: result.documents });
  } catch (e) {
    console.error('[clinical_term_documents] list', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** GET /clinical/term-documents?clinic_id=&pet_id= — histórico do pet (prontuário). */
export const listHubClinicalTermDocumentsByPet = async (req: Request, res: Response) => {
  try {
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    const pet_id = uuidStr.safeParse(req.query.pet_id);
    if (!clinic_id.success || !pet_id.success) {
      return res.status(400).json({ error: 'clinic_id e pet_id obrigatórios' });
    }

    const result = await listClinicalTermDocuments({
      clinicId: clinic_id.data,
      petId: pet_id.data,
      limit: 80,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ documents: result.documents, schema_ready: true });
  } catch (e) {
    console.error('[clinical_term_documents] list_by_pet', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** POST /clinical/term-documents/:docId/signed-proof — vincula anexo como comprovante. */
export const attachHubClinicalTermSignedProof = async (req: Request, res: Response) => {
  try {
    const docId = uuidStr.safeParse(req.params.docId);
    const body = z
      .object({
        clinic_id: uuidStr,
        attachment_id: uuidStr,
      })
      .safeParse(req.body);
    if (!docId.success || !body.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: body.error?.flatten() });
    }

    const result = await attachSignedProofToTermDocument({
      clinicId: body.data.clinic_id,
      documentId: docId.data,
      attachmentId: body.data.attachment_id,
      actorUserId: req.user?.id ?? null,
    });
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ document: result.document });
  } catch (e) {
    console.error('[clinical_term_documents] signed_proof', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** GET /clinical/term-documents/:docId/pdf?clinic_id= */
export const getHubClinicalTermDocumentPdf = async (req: Request, res: Response) => {
  try {
    const docId = uuidStr.safeParse(req.params.docId);
    const clinic_id = uuidStr.safeParse(req.query.clinic_id);
    if (!docId.success || !clinic_id.success) {
      return res.status(400).json({ error: 'docId e clinic_id obrigatórios' });
    }

    const loaded = await loadClinicalTermDocumentForPdf(docId.data, clinic_id.data);
    if (!loaded.ok) {
      return res.status(loaded.status).json({ error: loaded.error });
    }

    await recordClinicalDocumentEvent({
      table: TERM_EVENT_TABLE,
      clinic_id: clinic_id.data,
      document_id: docId.data,
      event_type: 'pdf_downloaded',
      actor_user_id: req.user?.id ?? null,
      actor_ip: typeof req.ip === 'string' ? req.ip : null,
      actor_user_agent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    });

    await streamValidatableClinicalTermPdf(res, loaded.snapshot);
  } catch (e) {
    console.error('[clinical_term_documents] pdf', e);
    if (!res.headersSent) {
      return res.status(500).json({ error: (e as Error)?.message || 'Erro ao gerar PDF' });
    }
  }
};
