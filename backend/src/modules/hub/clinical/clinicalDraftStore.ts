import { randomUUID } from 'crypto';
import { supabaseAdmin } from '../../../config/supabase';
import type { ClinicalOperation } from './clinicalOperations';

export const CLINICAL_DRAFT_TTL_MS = 12 * 60 * 60 * 1000;

export type ClinicalContextRecord = {
  id: string;
  connectionId: string;
  userId: string;
  clinicId: string;
  unitId: string;
  encounterId: string;
  petId: string | null;
  clinicalRevision: number;
  draftId: string | null;
  status: 'open' | 'expired' | 'closed';
  expiresAt: string;
  lastUsedAt: string;
};

export type ClinicalDraftRecord = {
  id: string;
  contextId: string;
  connectionId: string;
  userId: string;
  clinicId: string;
  unitId: string;
  encounterId: string;
  petId: string | null;
  clinicalRevision: number;
  draftRevision: number;
  operations: ClinicalOperation[];
  status: 'open' | 'frozen' | 'saved' | 'expired' | 'purged';
  expiresAt: string;
  lastUsedAt: string;
};

const CONTEXTS = new Map<string, ClinicalContextRecord>();
const DRAFTS = new Map<string, ClinicalDraftRecord>();

function useDb(): boolean {
  return String(process.env.PETMI_CLINICAL_DRAFTS_DB ?? 'true').toLowerCase() !== 'false';
}

function nextExpiry(): string {
  return new Date(Date.now() + CLINICAL_DRAFT_TTL_MS).toISOString();
}

function contextFromRow(row: Record<string, unknown>): ClinicalContextRecord {
  return {
    id: row.id as string,
    connectionId: row.connection_id as string,
    userId: row.user_id as string,
    clinicId: row.clinic_id as string,
    unitId: row.unit_id as string,
    encounterId: row.encounter_id as string,
    petId: (row.pet_id as string | null) ?? null,
    clinicalRevision: Number(row.clinical_revision ?? 0),
    draftId: (row.draft_id as string | null) ?? null,
    status: row.status as ClinicalContextRecord['status'],
    expiresAt: row.expires_at as string,
    lastUsedAt: row.last_used_at as string,
  };
}

function draftFromRow(row: Record<string, unknown>): ClinicalDraftRecord {
  const patch = (row.patch as { operations?: ClinicalOperation[] } | null) ?? {};
  return {
    id: row.id as string,
    contextId: row.context_id as string,
    connectionId: row.connection_id as string,
    userId: row.user_id as string,
    clinicId: row.clinic_id as string,
    unitId: row.unit_id as string,
    encounterId: row.encounter_id as string,
    petId: (row.pet_id as string | null) ?? null,
    clinicalRevision: Number(row.clinical_revision ?? 0),
    draftRevision: Number(row.draft_revision ?? 0),
    operations: Array.isArray(patch.operations) ? patch.operations : [],
    status: row.status as ClinicalDraftRecord['status'],
    expiresAt: row.expires_at as string,
    lastUsedAt: row.last_used_at as string,
  };
}

export async function createClinicalContext(opts: {
  connectionId: string;
  userId: string;
  clinicId: string;
  unitId: string;
  encounterId: string;
  petId: string | null;
  clinicalRevision: number;
}): Promise<{ context: ClinicalContextRecord; draft: ClinicalDraftRecord }> {
  const now = new Date().toISOString();
  const expiresAt = nextExpiry();
  const context: ClinicalContextRecord = {
    id: randomUUID(),
    connectionId: opts.connectionId,
    userId: opts.userId,
    clinicId: opts.clinicId,
    unitId: opts.unitId,
    encounterId: opts.encounterId,
    petId: opts.petId,
    clinicalRevision: opts.clinicalRevision,
    draftId: null,
    status: 'open',
    expiresAt,
    lastUsedAt: now,
  };
  const draft: ClinicalDraftRecord = {
    id: randomUUID(),
    contextId: context.id,
    connectionId: opts.connectionId,
    userId: opts.userId,
    clinicId: opts.clinicId,
    unitId: opts.unitId,
    encounterId: opts.encounterId,
    petId: opts.petId,
    clinicalRevision: opts.clinicalRevision,
    draftRevision: 0,
    operations: [],
    status: 'open',
    expiresAt,
    lastUsedAt: now,
  };
  context.draftId = draft.id;

  if (useDb()) {
    const { error: cErr } = await supabaseAdmin.from('hub_assistant_clinical_contexts').insert({
      id: context.id,
      connection_id: context.connectionId,
      user_id: context.userId,
      clinic_id: context.clinicId,
      unit_id: context.unitId,
      encounter_id: context.encounterId,
      pet_id: context.petId,
      clinical_revision: context.clinicalRevision,
      draft_id: draft.id,
      status: context.status,
      expires_at: context.expiresAt,
      last_used_at: context.lastUsedAt,
    });
    const { error: dErr } = await supabaseAdmin.from('hub_assistant_clinical_drafts').insert({
      id: draft.id,
      context_id: draft.contextId,
      connection_id: draft.connectionId,
      user_id: draft.userId,
      clinic_id: draft.clinicId,
      unit_id: draft.unitId,
      encounter_id: draft.encounterId,
      pet_id: draft.petId,
      clinical_revision: draft.clinicalRevision,
      draft_revision: draft.draftRevision,
      patch: { operations: draft.operations },
      status: draft.status,
      expires_at: draft.expiresAt,
      last_used_at: draft.lastUsedAt,
    });
    if (cErr || dErr) {
      console.warn('[clinical-draft] DB insert failed, using memory', cErr?.message || dErr?.message);
      CONTEXTS.set(context.id, context);
      DRAFTS.set(draft.id, draft);
    }
  } else {
    CONTEXTS.set(context.id, context);
    DRAFTS.set(draft.id, draft);
  }
  return { context, draft };
}

async function loadContext(id: string): Promise<ClinicalContextRecord | null> {
  if (CONTEXTS.has(id)) return CONTEXTS.get(id) ?? null;
  if (!useDb()) return null;
  const { data } = await supabaseAdmin
    .from('hub_assistant_clinical_contexts')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  return data ? contextFromRow(data as Record<string, unknown>) : null;
}

async function loadDraft(id: string): Promise<ClinicalDraftRecord | null> {
  if (DRAFTS.has(id)) return DRAFTS.get(id) ?? null;
  if (!useDb()) return null;
  const { data } = await supabaseAdmin
    .from('hub_assistant_clinical_drafts')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  return data ? draftFromRow(data as Record<string, unknown>) : null;
}

function expired(expiresAt: string): boolean {
  return new Date(expiresAt).getTime() < Date.now();
}

export async function getBoundDraft(opts: {
  connectionId: string;
  userId: string;
  clinicId: string;
  unitId: string;
  contextId?: string | null;
  draftId?: string | null;
}): Promise<
  | { ok: true; context: ClinicalContextRecord; draft: ClinicalDraftRecord }
  | { ok: false; message: string }
> {
  if (!opts.contextId && !opts.draftId) {
    return { ok: false, message: 'Informe context_id ou draft_id. Não uso o último paciente da conexão.' };
  }
  let context: ClinicalContextRecord | null = null;
  let draft: ClinicalDraftRecord | null = null;
  if (opts.draftId) draft = await loadDraft(opts.draftId);
  if (opts.contextId) context = await loadContext(opts.contextId);
  if (!context && draft) context = await loadContext(draft.contextId);
  if (!draft && context?.draftId) draft = await loadDraft(context.draftId);
  if (!context || !draft) return { ok: false, message: 'Contexto clínico não encontrado. Identifique o paciente de novo.' };
  if (
    context.connectionId !== opts.connectionId ||
    context.userId !== opts.userId ||
    context.clinicId !== opts.clinicId ||
    context.unitId !== opts.unitId ||
    draft.connectionId !== opts.connectionId
  ) {
    return { ok: false, message: 'Este contexto pertence a outra conexão ou unidade.' };
  }
  if (expired(context.expiresAt) || expired(draft.expiresAt) || draft.status === 'purged') {
    await purgeDraft(draft.id);
    return { ok: false, message: 'O rascunho expirou. Abra o atendimento de novo.' };
  }
  return { ok: true, context, draft };
}

export async function touchDraft(draft: ClinicalDraftRecord, context: ClinicalContextRecord): Promise<void> {
  const now = new Date().toISOString();
  const expiresAt = nextExpiry();
  draft.lastUsedAt = now;
  draft.expiresAt = expiresAt;
  context.lastUsedAt = now;
  context.expiresAt = expiresAt;
  CONTEXTS.set(context.id, context);
  DRAFTS.set(draft.id, draft);
  if (useDb()) {
    await supabaseAdmin
      .from('hub_assistant_clinical_drafts')
      .update({ last_used_at: now, expires_at: expiresAt, updated_at: now })
      .eq('id', draft.id);
    await supabaseAdmin
      .from('hub_assistant_clinical_contexts')
      .update({ last_used_at: now, expires_at: expiresAt })
      .eq('id', context.id);
  }
}

export async function saveDraftOperations(opts: {
  draft: ClinicalDraftRecord;
  context: ClinicalContextRecord;
  operations: ClinicalOperation[];
  expectedDraftRevision: number;
}): Promise<{ ok: true; draft: ClinicalDraftRecord } | { ok: false; message: string }> {
  if (opts.draft.draftRevision !== opts.expectedDraftRevision) {
    return { ok: false, message: 'O rascunho mudou. Recarregue antes de corrigir.' };
  }
  opts.draft.operations = opts.operations;
  opts.draft.draftRevision += 1;
  opts.draft.status = 'open';
  await touchDraft(opts.draft, opts.context);
  if (useDb()) {
    const { data } = await supabaseAdmin
      .from('hub_assistant_clinical_drafts')
      .update({
        patch: { operations: opts.draft.operations },
        draft_revision: opts.draft.draftRevision,
        status: 'open',
        updated_at: new Date().toISOString(),
      })
      .eq('id', opts.draft.id)
      .eq('draft_revision', opts.expectedDraftRevision)
      .select('id')
      .maybeSingle();
    if (!data && !DRAFTS.has(opts.draft.id)) {
      return { ok: false, message: 'O rascunho mudou. Recarregue antes de corrigir.' };
    }
  }
  DRAFTS.set(opts.draft.id, opts.draft);
  return { ok: true, draft: opts.draft };
}

export async function listOpenDrafts(opts: {
  connectionId: string;
  userId: string;
  clinicId: string;
  unitId: string;
}): Promise<ClinicalDraftRecord[]> {
  if (!useDb()) {
    return [...DRAFTS.values()].filter(
      (d) =>
        d.connectionId === opts.connectionId &&
        d.userId === opts.userId &&
        d.clinicId === opts.clinicId &&
        d.unitId === opts.unitId &&
        d.status !== 'purged' &&
        d.status !== 'saved' &&
        !expired(d.expiresAt),
    );
  }
  const { data } = await supabaseAdmin
    .from('hub_assistant_clinical_drafts')
    .select('*')
    .eq('connection_id', opts.connectionId)
    .eq('user_id', opts.userId)
    .eq('clinic_id', opts.clinicId)
    .eq('unit_id', opts.unitId)
    .in('status', ['open', 'frozen'])
    .gt('expires_at', new Date().toISOString());
  return (data ?? []).map((row) => draftFromRow(row as Record<string, unknown>));
}

export async function markDraftSaved(draftId: string): Promise<void> {
  const draft = await loadDraft(draftId);
  if (draft) {
    draft.status = 'saved';
    DRAFTS.set(draft.id, draft);
  }
  if (useDb()) {
    await supabaseAdmin.from('hub_assistant_clinical_drafts').update({ status: 'saved' }).eq('id', draftId);
  }
}

export async function purgeDraft(draftId: string): Promise<void> {
  const draft = DRAFTS.get(draftId);
  if (draft) {
    draft.operations = [];
    draft.status = 'purged';
    DRAFTS.set(draftId, draft);
  }
  if (useDb()) {
    await supabaseAdmin
      .from('hub_assistant_clinical_drafts')
      .update({ patch: {}, status: 'purged', updated_at: new Date().toISOString() })
      .eq('id', draftId);
  }
}

export async function invalidateDraftChallenges(draftId: string): Promise<void> {
  if (!useDb()) return;
  await supabaseAdmin
    .from('hub_action_confirmations')
    .update({ status: 'expired' })
    .eq('draft_id', draftId)
    .eq('status', 'pending');
}

export function clearClinicalDraftsForTests(): void {
  CONTEXTS.clear();
  DRAFTS.clear();
}
