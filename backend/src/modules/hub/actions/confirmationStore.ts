import { createHash, randomUUID } from 'crypto';
import { supabaseAdmin } from '../../../config/supabase';

export type ConfirmationRecord = {
  id: string;
  userId: string;
  clinicId: string;
  unitId: string;
  actionId: string;
  payloadHash: string;
  payload: Record<string, unknown>;
  entityIds: Record<string, string | null>;
  expiresAt: string;
  status: 'pending' | 'consumed' | 'expired';
  connectionId?: string | null;
  requiresHumanApproval: boolean;
  humanApprovedAt: string | null;
  approvedBy: string | null;
  draftId: string | null;
  expectedRevision: number | null;
  frozenPatch: Record<string, unknown> | null;
};

const MEMORY = new Map<string, ConfirmationRecord>();
const DEFAULT_TTL_MS = 5 * 60 * 1000;

/**
 * A forma canônica segue a serialização JSON gravada no banco.
 * JSON descarta propriedades com valor undefined e grava undefined dentro de array como null.
 * Se o hash contasse essas propriedades, a confirmação lida de volta do banco não conferiria.
 */
function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function canonicalPayloadHash(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

function useDb(): boolean {
  return String(process.env.PETMI_ACTION_CONFIRMATIONS_DB ?? 'true').toLowerCase() !== 'false';
}

function fromRow(data: Record<string, unknown>): ConfirmationRecord {
  return {
    id: data.id as string,
    userId: data.user_id as string,
    clinicId: data.clinic_id as string,
    unitId: data.unit_id as string,
    actionId: data.action_id as string,
    payloadHash: data.payload_hash as string,
    payload: (data.payload as Record<string, unknown>) ?? {},
    entityIds: (data.entity_ids as Record<string, string | null>) ?? {},
    expiresAt: data.expires_at as string,
    status: data.status as ConfirmationRecord['status'],
    connectionId: (data.connection_id as string | null) ?? null,
    requiresHumanApproval: Boolean(data.requires_human_approval),
    humanApprovedAt: (data.human_approved_at as string | null) ?? null,
    approvedBy: (data.approved_by as string | null) ?? null,
    draftId: (data.draft_id as string | null) ?? null,
    expectedRevision:
      data.expected_revision === null || data.expected_revision === undefined
        ? null
        : Number(data.expected_revision),
    frozenPatch: (data.frozen_patch as Record<string, unknown> | null) ?? null,
  };
}

export async function createConfirmation(opts: {
  userId: string;
  clinicId: string;
  unitId: string;
  actionId: string;
  payload: Record<string, unknown>;
  entityIds?: Record<string, string | null>;
  ttlMs?: number;
  connectionId?: string | null;
  requiresHumanApproval?: boolean;
  draftId?: string | null;
  expectedRevision?: number | null;
  frozenPatch?: Record<string, unknown> | null;
}): Promise<ConfirmationRecord> {
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + (opts.ttlMs ?? DEFAULT_TTL_MS)).toISOString();
  const payloadHash = canonicalPayloadHash(opts.payload);
  const record: ConfirmationRecord = {
    id,
    userId: opts.userId,
    clinicId: opts.clinicId,
    unitId: opts.unitId,
    actionId: opts.actionId,
    payloadHash,
    payload: opts.payload,
    entityIds: opts.entityIds ?? {},
    expiresAt,
    status: 'pending',
    connectionId: opts.connectionId ?? null,
    requiresHumanApproval: Boolean(opts.requiresHumanApproval),
    humanApprovedAt: null,
    approvedBy: null,
    draftId: opts.draftId ?? null,
    expectedRevision: opts.expectedRevision ?? null,
    frozenPatch: opts.frozenPatch ?? null,
  };

  if (useDb()) {
    const { error } = await supabaseAdmin.from('hub_action_confirmations').insert({
      id: record.id,
      user_id: record.userId,
      clinic_id: record.clinicId,
      unit_id: record.unitId,
      action_id: record.actionId,
      payload_hash: record.payloadHash,
      payload: record.payload,
      entity_ids: record.entityIds,
      expires_at: record.expiresAt,
      status: record.status,
      connection_id: record.connectionId,
      requires_human_approval: record.requiresHumanApproval,
      draft_id: record.draftId,
      expected_revision: record.expectedRevision,
      frozen_patch: record.frozenPatch,
    });
    if (error) {
      console.warn('[actions] confirmation DB insert failed, using memory', error.message);
      MEMORY.set(id, record);
    }
  } else {
    MEMORY.set(id, record);
  }

  return record;
}

async function loadConfirmation(confirmationId: string): Promise<ConfirmationRecord | null> {
  const memory = MEMORY.get(confirmationId);
  if (memory) return memory;
  if (!useDb()) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_action_confirmations')
    .select('*')
    .eq('id', confirmationId)
    .maybeSingle();
  if (error) console.warn('[actions] confirmation DB read failed', error.message);
  if (!data) return null;
  return fromRow(data as Record<string, unknown>);
}

export async function getConfirmation(confirmationId: string): Promise<ConfirmationRecord | null> {
  return loadConfirmation(confirmationId);
}

export async function approveConfirmation(opts: {
  confirmationId: string;
  userId: string;
  clinicId: string;
}): Promise<
  | { ok: true; record: ConfirmationRecord }
  | { ok: false; reason: 'not_found' | 'expired' | 'mismatch' | 'consumed' }
> {
  const record = await loadConfirmation(opts.confirmationId);
  if (!record) return { ok: false, reason: 'not_found' };
  if (record.status === 'consumed') return { ok: false, reason: 'consumed' };
  if (new Date(record.expiresAt).getTime() < Date.now()) return { ok: false, reason: 'expired' };
  if (record.userId !== opts.userId || record.clinicId !== opts.clinicId) {
    return { ok: false, reason: 'mismatch' };
  }
  const approvedAt = new Date().toISOString();
  record.humanApprovedAt = approvedAt;
  record.approvedBy = opts.userId;
  MEMORY.set(record.id, record);
  if (useDb()) {
    const { data, error } = await supabaseAdmin
      .from('hub_action_confirmations')
      .update({ human_approved_at: approvedAt, approved_by: opts.userId })
      .eq('id', record.id)
      .eq('status', 'pending')
      .is('human_approved_at', null)
      .select('id')
      .maybeSingle();
    if (error || !data) {
      const latest = await loadConfirmation(record.id);
      if (latest?.humanApprovedAt) return { ok: true, record: latest };
      return { ok: false, reason: 'consumed' };
    }
  }
  return { ok: true, record };
}

export async function consumeConfirmation(opts: {
  confirmationId: string;
  userId: string;
  clinicId: string;
  unitId: string;
  actionId: string;
  payload: Record<string, unknown>;
  connectionId?: string | null;
}): Promise<
  | { ok: true; record: ConfirmationRecord }
  | { ok: false; reason: 'not_found' | 'expired' | 'mismatch' | 'consumed' | 'not_approved' }
> {
  const expectedHash = canonicalPayloadHash(opts.payload);
  const record = await loadConfirmation(opts.confirmationId);

  if (!record) return { ok: false, reason: 'not_found' };
  if (record.status === 'consumed') return { ok: false, reason: 'consumed' };
  if (record.status === 'expired' || new Date(record.expiresAt).getTime() < Date.now()) {
    return { ok: false, reason: 'expired' };
  }
  if (
    record.userId !== opts.userId ||
    record.clinicId !== opts.clinicId ||
    record.unitId !== opts.unitId ||
    record.actionId !== opts.actionId ||
    record.payloadHash !== expectedHash ||
    (opts.connectionId != null && record.connectionId && record.connectionId !== opts.connectionId)
  ) {
    return { ok: false, reason: 'mismatch' };
  }
  if (record.requiresHumanApproval && !record.humanApprovedAt) {
    return { ok: false, reason: 'not_approved' };
  }

  if (useDb() && !MEMORY.has(record.id)) {
    const { data, error } = await supabaseAdmin
      .from('hub_action_confirmations')
      .update({ status: 'consumed', consumed_at: new Date().toISOString() })
      .eq('id', record.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();
    if (error || !data) return { ok: false, reason: 'consumed' };
  } else if (record.status !== 'pending') {
    return { ok: false, reason: 'consumed' };
  }

  record.status = 'consumed';
  MEMORY.set(record.id, record);

  if (useDb() && MEMORY.has(record.id)) {
    await supabaseAdmin
      .from('hub_action_confirmations')
      .update({ status: 'consumed', consumed_at: new Date().toISOString() })
      .eq('id', record.id)
      .eq('status', 'pending');
  }

  return { ok: true, record };
}

/** Expira um challenge pendente sem gravar nada. */
export async function expireConfirmation(confirmationId: string): Promise<boolean> {
  const record = await loadConfirmation(confirmationId);
  if (!record || record.status !== 'pending') return false;
  record.status = 'expired';
  MEMORY.set(record.id, record);
  if (useDb()) {
    await supabaseAdmin
      .from('hub_action_confirmations')
      .update({ status: 'expired' })
      .eq('id', confirmationId)
      .eq('status', 'pending');
  }
  return true;
}

export async function expirePendingConfirmationsForDraft(draftId: string): Promise<void> {
  for (const record of MEMORY.values()) {
    if (record.draftId === draftId && record.status === 'pending') {
      record.status = 'expired';
      MEMORY.set(record.id, record);
    }
  }
  if (useDb()) {
    await supabaseAdmin
      .from('hub_action_confirmations')
      .update({ status: 'expired' })
      .eq('draft_id', draftId)
      .eq('status', 'pending');
  }
}

/** Devolve o challenge a pending se a escrita falhou depois do consumo. */
export async function releaseConfirmation(confirmationId: string): Promise<void> {
  const record = MEMORY.get(confirmationId);
  if (record && record.status === 'consumed') {
    record.status = 'pending';
    MEMORY.set(record.id, record);
  }
  if (useDb()) {
    await supabaseAdmin
      .from('hub_action_confirmations')
      .update({ status: 'pending', consumed_at: null })
      .eq('id', confirmationId)
      .eq('status', 'consumed');
  }
}

export function clearConfirmationsForTests(): void {
  MEMORY.clear();
}
