import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../../config/supabase';
import { restoreSaleStockIn } from './hubInventoryStockUtils.js';
import { recordTimelineEvent } from './hubClinicalTimelineController';
import { syncOpenComandasAfterEncounterChargeableChange } from './hubComandasController';
import { isMissingPostgrestRelation } from '../../utils/supabaseSchemaErrors.js';
import {
  FinanceLedgerError,
  reversePreventiveRecordAtomic,
  type PreventiveStockDisposition,
} from './hubFinanceLedger';
import { computeCanonicalPayloadHash } from './hubReceivableServiceLine';

export type PreventiveKind = 'vaccination' | 'deworming';
export type { PreventiveStockDisposition };

type KindConfig = {
  table: 'hub_vaccination_records' | 'hub_deworming_records';
  nameColumn: 'vaccine_name' | 'product_name';
  label: string;
  reversedRefType: string;
};

const KIND_CONFIG: Record<PreventiveKind, KindConfig> = {
  vaccination: {
    table: 'hub_vaccination_records',
    nameColumn: 'vaccine_name',
    label: 'Vacina',
    reversedRefType: 'hub_vaccination_reversed',
  },
  deworming: {
    table: 'hub_deworming_records',
    nameColumn: 'product_name',
    label: 'Vermífugo',
    reversedRefType: 'hub_deworming_reversed',
  },
};

export const PREVENTIVE_BILLED_ERROR =
  'A cobrança desta aplicação já foi faturada. Estorne a cobrança no Financeiro antes de estornar a aplicação.';

const preventiveReversalIdemFallback = new Map<
  string,
  { payloadHash: string; response: Extract<ReversePreventiveResult, { ok: true }> }
>();

export function clearPreventiveReversalTestIdempotencyStore(): void {
  preventiveReversalIdemFallback.clear();
}

export type ReversePreventiveResult =
  | {
      ok: true;
      replayed?: boolean;
      already_reversed: boolean;
      stock_disposition: PreventiveStockDisposition;
      stock_restored: boolean;
      comanda_synced: boolean;
    }
  | {
      ok: false;
      status: 400 | 404 | 409 | 500 | 503;
      error: string;
      code?: 'BILLED' | 'NOT_FOUND' | 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH';
    };

/**
 * Linha da comanda de origem vacina/vermífugo ativamente faturada (`covers_comanda_item = true`
 * e recebível não cancelado). Após cancelamento com `reissue_billing`, o estorno volta a ser permitido.
 */
export async function isPreventiveRecordBilled(
  kind: PreventiveKind,
  clinicId: string,
  recordId: string,
): Promise<boolean> {
  const { data: items, error } = await supabaseAdmin
    .from('hub_comanda_items')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('origin_type', kind)
    .eq('origin_id', recordId);
  if (error) throw new Error(error.message);
  const ids = (items ?? []).map((r) => (r as { id: string }).id);
  if (ids.length === 0) return false;
  const { data: lines, error: lErr } = await supabaseAdmin
    .from('hub_receivable_lines')
    .select('id, receivable_id, covers_comanda_item')
    .in('comanda_item_id', ids);
  if (lErr) throw new Error(lErr.message);
  const activeLines = (lines ?? []).filter(
    (l) => (l as { covers_comanda_item?: boolean | null }).covers_comanda_item !== false,
  );
  if (activeLines.length === 0) return false;
  const recIds = [...new Set(activeLines.map((l) => String((l as { receivable_id?: string }).receivable_id ?? '')).filter(Boolean))];
  if (recIds.length === 0) return true;
  const { data: recs, error: rErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, status')
    .in('id', recIds)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null);
  if (rErr) throw new Error(rErr.message);
  return (recs ?? []).some((r) => String((r as { status?: string }).status ?? '') !== 'cancelled');
}

function timelineBodyForDisposition(
  stockDisposition: PreventiveStockDisposition,
  reason?: string | null,
): string {
  const prefix =
    stockDisposition === 'entry_error'
      ? 'Erro de lançamento (dose não aplicada; estoque vendável reposto).'
      : stockDisposition === 'unsellable'
        ? 'Produto inutilizado/descartado (perda registrada; sem retorno ao estoque vendável).'
        : 'Produto efetivamente aplicado no pet (sem retorno ao estoque vendável).';
  const trimmed = reason?.trim();
  return trimmed ? `${trimmed} — ${prefix}` : prefix;
}

/**
 * Estorna uma aplicação de vacina/vermífugo de forma atômica e idempotente.
 * Por segurança sanitária e de estoque, o padrão é `stockDisposition = 'applied'`
 * (NÃO devolve automaticamente ao estoque vendável). Somente `entry_error`
 * (erro de lançamento antes da aplicação efetiva) repõe estoque vendável (1x).
 * Bloqueia (409) se a cobrança estiver ativamente faturada.
 */
export async function reversePreventiveRecord(opts: {
  kind: PreventiveKind;
  clinicId: string;
  recordId: string;
  actorUserId?: string | null;
  reason?: string | null;
  stockDisposition?: PreventiveStockDisposition;
  idempotencyKey?: string;
  /** Evita sync por registro quando o chamador sincroniza em lote. */
  skipComandaSync?: boolean;
}): Promise<ReversePreventiveResult> {
  const cfg = KIND_CONFIG[opts.kind];
  const stockDisposition: PreventiveStockDisposition = opts.stockDisposition ?? 'applied';
  const idempotencyKey = opts.idempotencyKey ?? randomUUID();
  const payloadHash = computeCanonicalPayloadHash({
    kind: opts.kind,
    record_id: opts.recordId,
    stock_disposition: stockDisposition,
    reason: opts.reason?.trim() || null,
  });

  // Tenta caminho atômico via RPC PostgreSQL
  try {
    const rpcRes = await reversePreventiveRecordAtomic({
      clinicId: opts.clinicId,
      kind: opts.kind,
      recordId: opts.recordId,
      idempotencyKey,
      payloadHash,
      stockDisposition,
      reason: opts.reason ?? null,
      actorUserId: opts.actorUserId ?? null,
    });

    if (!rpcRes.already_reversed && !rpcRes.replayed && rpcRes.pet_id) {
      void recordTimelineEvent({
        clinic_id: opts.clinicId,
        pet_id: rpcRes.pet_id,
        hub_case_id: rpcRes.hub_case_id,
        hub_encounter_id: rpcRes.hub_encounter_id,
        event_type: 'note',
        ref_type: opts.kind,
        ref_id: opts.recordId,
        title: `${cfg.label} estornada: ${String(rpcRes.item_name ?? '')}`.trim(),
        body: timelineBodyForDisposition(stockDisposition, opts.reason),
        created_by: opts.actorUserId ?? null,
      });
    }

    let comandaSynced = false;
    if (rpcRes.hub_encounter_id && !opts.skipComandaSync) {
      await syncOpenComandasAfterEncounterChargeableChange(opts.clinicId, rpcRes.hub_encounter_id);
      comandaSynced = true;
    }

    return {
      ok: true,
      replayed: rpcRes.replayed,
      already_reversed: rpcRes.already_reversed,
      stock_disposition: rpcRes.stock_disposition,
      stock_restored: rpcRes.stock_restored,
      comanda_synced: comandaSynced,
    };
  } catch (e: unknown) {
    if (e instanceof FinanceLedgerError) {
      if (!(e.status === 501 && e.message === 'RPC_FALLBACK_TEST')) {
        const code =
          e.code === 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH'
            ? 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH'
            : e.status === 404
              ? 'NOT_FOUND'
              : e.status === 409
                ? 'BILLED'
                : undefined;
        return {
          ok: false,
          status:
            e.status === 400 || e.status === 404 || e.status === 409 || e.status === 503
              ? e.status
              : 500,
          error: e.message,
          code,
        };
      }
    } else {
      return { ok: false, status: 500, error: (e as Error)?.message || 'Erro ao estornar aplicação' };
    }
  }

  // Fallback exclusivo de testes (Jest/mock sem RPC PostgreSQL)
  const idemStoreKey = `${opts.clinicId}:reverse_preventive:${idempotencyKey}`;
  const existingIdem = preventiveReversalIdemFallback.get(idemStoreKey);
  if (existingIdem) {
    if (existingIdem.payloadHash !== payloadHash) {
      return {
        ok: false,
        status: 409,
        error: 'Esta idempotency_key já foi usada com outro payload. Gere uma nova chave.',
        code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
      };
    }
    return { ...existingIdem.response, replayed: true };
  }

  const { data: rec, error: recErr } = await supabaseAdmin
    .from(cfg.table)
    .select('*')
    .eq('id', opts.recordId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (recErr) {
    if (isMissingPostgrestRelation(recErr)) {
      return { ok: false, status: 404, error: `${cfg.label} não encontrada`, code: 'NOT_FOUND' };
    }
    return { ok: false, status: 500, error: recErr.message };
  }
  if (!rec) return { ok: false, status: 404, error: `${cfg.label} não encontrada`, code: 'NOT_FOUND' };
  const row = rec as Record<string, unknown>;
  const alreadyReversed = row.deleted_at != null;

  if (!alreadyReversed) {
    try {
      if (await isPreventiveRecordBilled(opts.kind, opts.clinicId, opts.recordId)) {
        return { ok: false, status: 409, error: PREVENTIVE_BILLED_ERROR, code: 'BILLED' };
      }
    } catch (e: unknown) {
      return { ok: false, status: 500, error: (e as Error).message };
    }
  }

  // Reentrada de estoque vendável SOMENTE em `entry_error` (erro de lançamento).
  // `applied` (produto efetivamente aplicado) e `unsellable` (inutilizado/descartado)
  // nunca retornam ao estoque vendável.
  let stockRestored = false;
  const movementId = (row.stock_movement_id as string | null) ?? null;
  if (stockDisposition === 'entry_error' && movementId) {
    const { data: mov } = await supabaseAdmin
      .from('hub_stock_movements')
      .select('item_id, lot_id, qty')
      .eq('id', movementId)
      .eq('clinic_id', opts.clinicId)
      .maybeSingle();
    const itemId =
      ((mov as { item_id?: string } | null)?.item_id as string | undefined) ??
      (row.hub_inventory_item_id as string | null) ??
      null;
    const lotId =
      ((mov as { lot_id?: string } | null)?.lot_id as string | undefined) ??
      (row.hub_inventory_lot_id as string | null) ??
      null;
    const qty = Number((mov as { qty?: number } | null)?.qty ?? 1) || 1;
    if (itemId && lotId) {
      const restored = await restoreSaleStockIn({
        clinicId: opts.clinicId,
        itemId,
        lotId,
        qty,
        referenceType: cfg.reversedRefType,
        referenceId: opts.recordId,
        notes: `Estorno por erro de lançamento (${cfg.label.toLowerCase()}): ${String(row[cfg.nameColumn] ?? '')}`.trim(),
        createdBy: opts.actorUserId ?? null,
      });
      if ('error' in restored) {
        return { ok: false, status: 500, error: restored.error };
      }
      stockRestored = !restored.skipped;
    }
  }

  if (!alreadyReversed) {
    const { error: delErr } = await supabaseAdmin
      .from(cfg.table)
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', opts.recordId)
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null);
    if (delErr) return { ok: false, status: 500, error: delErr.message };

    const petId = row.pet_id as string | null;
    if (petId) {
      void recordTimelineEvent({
        clinic_id: opts.clinicId,
        pet_id: petId,
        hub_case_id: (row.hub_case_id as string | null) ?? null,
        hub_encounter_id: (row.hub_encounter_id as string | null) ?? null,
        event_type: 'note',
        ref_type: opts.kind,
        ref_id: opts.recordId,
        title: `${cfg.label} estornada: ${String(row[cfg.nameColumn] ?? '')}`.trim(),
        body: timelineBodyForDisposition(stockDisposition, opts.reason),
        created_by: opts.actorUserId ?? null,
      });
    }
  }

  const encounterId = (row.hub_encounter_id as string | null) ?? null;
  let comandaSynced = false;
  if (encounterId && !opts.skipComandaSync) {
    await syncOpenComandasAfterEncounterChargeableChange(opts.clinicId, encounterId);
    comandaSynced = true;
  }

  const finalRes: Extract<ReversePreventiveResult, { ok: true }> = {
    ok: true,
    replayed: false,
    already_reversed: alreadyReversed,
    stock_disposition: stockDisposition,
    stock_restored: stockRestored,
    comanda_synced: comandaSynced,
  };
  preventiveReversalIdemFallback.set(idemStoreKey, { payloadHash, response: finalRes });
  return finalRes;
}

/** True se alguma aplicação na clínica deste atendimento já está faturada. */
export async function encounterHasBilledPreventive(clinicId: string, encounterId: string): Promise<boolean> {
  for (const kind of ['vaccination', 'deworming'] as PreventiveKind[]) {
    const cfg = KIND_CONFIG[kind];
    const { data, error } = await supabaseAdmin
      .from(cfg.table)
      .select('id, source')
      .eq('clinic_id', clinicId)
      .eq('hub_encounter_id', encounterId)
      .is('deleted_at', null);
    if (error) {
      if (isMissingPostgrestRelation(error)) continue;
      throw new Error(error.message);
    }
    for (const r of data ?? []) {
      const rec = r as Record<string, unknown>;
      if (rec.source === 'external') continue;
      if (await isPreventiveRecordBilled(kind, clinicId, rec.id as string)) return true;
    }
  }
  return false;
}

/**
 * Estorna todas as aplicações na clínica de um atendimento (cancelamento/rollback).
 * Pré-valida faturamento: se alguma estiver faturada, nada é estornado (409).
 * Registros de carteirinha (`source = external`) não mexem em estoque/cobrança e são preservados.
 * Default de `stockDisposition` é `'applied'` (não devolve automaticamente ao estoque vendável);
 * rollbacks de falha técnica antes da aplicação devem passar `'entry_error'` explicitamente.
 */
export async function reversePreventiveRecordsForEncounter(opts: {
  clinicId: string;
  encounterId: string;
  actorUserId?: string | null;
  reason?: string | null;
  stockDisposition?: PreventiveStockDisposition;
}): Promise<
  | { ok: true; reversed: number }
  | { ok: false; status: 409 | 500; error: string }
> {
  const targets: Array<{ kind: PreventiveKind; id: string }> = [];
  for (const kind of ['vaccination', 'deworming'] as PreventiveKind[]) {
    const cfg = KIND_CONFIG[kind];
    const { data, error } = await supabaseAdmin
      .from(cfg.table)
      .select('*')
      .eq('clinic_id', opts.clinicId)
      .eq('hub_encounter_id', opts.encounterId)
      .is('deleted_at', null);
    if (error) {
      if (isMissingPostgrestRelation(error)) continue;
      return { ok: false, status: 500, error: error.message };
    }
    for (const r of data ?? []) {
      const rec = r as Record<string, unknown>;
      if (rec.source === 'external') continue;
      targets.push({ kind, id: rec.id as string });
    }
  }

  try {
    for (const t of targets) {
      if (await isPreventiveRecordBilled(t.kind, opts.clinicId, t.id)) {
        return { ok: false, status: 409, error: PREVENTIVE_BILLED_ERROR };
      }
    }
  } catch (e: unknown) {
    return { ok: false, status: 500, error: (e as Error).message };
  }

  const stockDisposition: PreventiveStockDisposition = opts.stockDisposition ?? 'applied';
  let reversed = 0;
  for (const t of targets) {
    const res = await reversePreventiveRecord({
      kind: t.kind,
      clinicId: opts.clinicId,
      recordId: t.id,
      actorUserId: opts.actorUserId ?? null,
      reason: opts.reason ?? null,
      stockDisposition,
      skipComandaSync: true,
    });
    if (!res.ok) return { ok: false, status: res.status === 409 ? 409 : 500, error: res.error };
    reversed += 1;
  }
  return { ok: true, reversed };
}
