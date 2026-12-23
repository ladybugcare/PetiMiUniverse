import { supabaseAdmin } from '../../../config/supabase';
import { createAuditLog } from '../../../utils/auditLog';
import { isPetmiClinicalRevisionEnforce } from '../../integrations/mcp/mcpFeatureFlags';
import {
  applyClinicalOperations,
  documentFromEncounter,
  operationsFromLegacyPatch,
  type ClinicalDocument,
  type ClinicalOperation,
} from './clinicalOperations';

export type ClinicalWriteSource = 'hub_ui' | 'chatgpt' | 'system';

export type ClinicalWriteResult =
  | {
      ok: true;
      encounter: Record<string, unknown>;
      document: ClinicalDocument;
      clinicalRevision: number;
      changedPaths: string[];
    }
  | {
      ok: false;
      status: 400 | 404 | 409;
      code: string;
      message: string;
      current?: ClinicalDocument;
      currentRevision?: number;
    };

const CLINICAL_SELECT =
  'id, clinic_id, unit_id, pet_id, status, chief_complaint, summary_notes, anamnesis, physical_exam, diagnosis, clinical_revision, clinical_updated_by, clinical_updated_source, hub_case_id';

export function assertEncounterUnitAccess(opts: {
  encounterUnitId: string | null;
  connectionUnitId: string;
  mode: 'read' | 'write';
}): { ok: true } | { ok: false; message: string } {
  if (!opts.encounterUnitId) {
    if (opts.mode === 'write') {
      return {
        ok: false,
        message: 'Atendimento sem unidade não pode ser alterado pelo assistente.',
      };
    }
    return {
      ok: false,
      message: 'Atendimento sem unidade fica fora do assistente até haver regra explícita.',
    };
  }
  if (opts.encounterUnitId !== opts.connectionUnitId) {
    return { ok: false, message: 'Atendimento de outra unidade.' };
  }
  return { ok: true };
}

export async function writeClinicalEncounter(opts: {
  encounterId: string;
  clinicId: string;
  expectedRevision?: number | null;
  actorUserId?: string | null;
  source: ClinicalWriteSource;
  operations?: ClinicalOperation[];
  legacyPatch?: {
    chief_complaint?: string | null;
    summary_notes?: string | null;
    anamnesis?: Record<string, unknown> | null;
    physical_exam?: Record<string, unknown> | null;
    diagnosis?: Record<string, unknown> | null;
  };
  allowCompleted?: boolean;
  requiredUnitId?: string | null;
}): Promise<ClinicalWriteResult> {
  const operations =
    opts.operations && opts.operations.length
      ? opts.operations
      : opts.legacyPatch
        ? operationsFromLegacyPatch(opts.legacyPatch)
        : [];
  if (!operations.length) {
    return { ok: false, status: 400, code: 'CLINICAL_OPS_REQUIRED', message: 'Nenhuma operação clínica informada.' };
  }

  const { data: existing, error } = await supabaseAdmin
    .from('hub_encounters')
    .select(CLINICAL_SELECT)
    .eq('id', opts.encounterId)
    .eq('clinic_id', opts.clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) {
    return { ok: false, status: 400, code: 'CLINICAL_READ_FAILED', message: error.message };
  }
  if (!existing) {
    return { ok: false, status: 404, code: 'ENCOUNTER_NOT_FOUND', message: 'Atendimento não encontrado' };
  }

  const row = existing as Record<string, unknown>;
  const status = String(row.status || '');
  if (opts.requiredUnitId) {
    const unit = assertEncounterUnitAccess({
      encounterUnitId: (row.unit_id as string | null) ?? null,
      connectionUnitId: opts.requiredUnitId,
      mode: 'write',
    });
    if (!unit.ok) {
      return { ok: false, status: 409, code: 'UNIT_MISMATCH', message: unit.message };
    }
  }

  if (opts.allowCompleted) {
    if (status !== 'completed') {
      return {
        ok: false,
        status: 400,
        code: 'AMEND_REQUIRES_COMPLETED',
        message: 'Emenda só é permitida em atendimentos finalizados',
      };
    }
  } else if (status === 'completed' || status === 'cancelled') {
    return {
      ok: false,
      status: 400,
      code: 'ENCOUNTER_CLOSED',
      message: 'Use o endpoint de emenda para editar atendimentos já finalizados.',
    };
  } else if (status !== 'waiting' && status !== 'in_progress') {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_STATUS',
      message: `Atendimento em status ${status} não aceita este patch.`,
    };
  }

  const currentRevision = Number(row.clinical_revision ?? 0);
  const enforce = isPetmiClinicalRevisionEnforce();
  if (enforce && (opts.expectedRevision === undefined || opts.expectedRevision === null)) {
    return {
      ok: false,
      status: 409,
      code: 'CLINICAL_REVISION_REQUIRED',
      message: 'Informe expected_revision para gravar o documento clínico.',
      current: documentFromEncounter(row),
      currentRevision,
    };
  }
  const expected = opts.expectedRevision ?? currentRevision;
  if (expected !== currentRevision) {
    return {
      ok: false,
      status: 409,
      code: 'CLINICAL_REVISION_CONFLICT',
      message: 'O prontuário mudou. Revise o que foi gravado e salve de novo.',
      current: documentFromEncounter(row),
      currentRevision,
    };
  }

  const applied = applyClinicalOperations(documentFromEncounter(row), operations, {
    source: opts.source === 'chatgpt' ? 'chatgpt' : opts.source,
  });
  if (!applied.ok) {
    return { ok: false, status: 400, code: 'CLINICAL_OP_INVALID', message: applied.message };
  }

  let updateQuery = supabaseAdmin
    .from('hub_encounters')
    .update({
      chief_complaint: applied.document.chief_complaint,
      summary_notes: applied.document.summary_notes,
      anamnesis: applied.document.anamnesis,
      physical_exam: applied.document.physical_exam,
      diagnosis: applied.document.diagnosis,
      clinical_revision: currentRevision + 1,
      clinical_updated_by: opts.actorUserId ?? null,
      clinical_updated_source: opts.source,
    })
    .eq('id', opts.encounterId)
    .eq('clinic_id', opts.clinicId)
    .eq('clinical_revision', expected)
    .is('deleted_at', null);

  if (opts.allowCompleted) updateQuery = updateQuery.eq('status', 'completed');
  else updateQuery = updateQuery.in('status', ['waiting', 'in_progress']);

  const { data: updated, error: upErr } = await updateQuery.select(CLINICAL_SELECT).maybeSingle();
  if (upErr) {
    return { ok: false, status: 400, code: 'CLINICAL_WRITE_FAILED', message: upErr.message };
  }
  if (!updated) {
    const { data: latest } = await supabaseAdmin
      .from('hub_encounters')
      .select(CLINICAL_SELECT)
      .eq('id', opts.encounterId)
      .eq('clinic_id', opts.clinicId)
      .maybeSingle();
    return {
      ok: false,
      status: 409,
      code: 'CLINICAL_REVISION_CONFLICT',
      message: 'O prontuário mudou durante o salvamento. Revise e tente de novo.',
      current: latest ? documentFromEncounter(latest as Record<string, unknown>) : undefined,
      currentRevision: latest ? Number((latest as { clinical_revision?: number }).clinical_revision ?? 0) : undefined,
    };
  }

  try {
    await createAuditLog({
      user_id: opts.actorUserId ?? 'system',
      clinic_id: opts.clinicId,
      unit_id: (row.unit_id as string | null) ?? undefined,
      action: 'encounter.clinical_write',
      entity_type: 'hub_encounter',
      entity_id: opts.encounterId,
      new_values: {
        source: opts.source,
        clinical_revision: currentRevision + 1,
        changed_paths: applied.changedPaths,
      },
    });
  } catch (e) {
    console.error('AUDIT_LOG_WRITE_FAILED', {
      action: 'encounter.clinical_write',
      clinic_id: opts.clinicId,
      message: (e as Error)?.message,
    });
  }

  return {
    ok: true,
    encounter: updated as Record<string, unknown>,
    document: applied.document,
    clinicalRevision: currentRevision + 1,
    changedPaths: applied.changedPaths,
  };
}
