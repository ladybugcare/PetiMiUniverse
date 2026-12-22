import { useCallback, useEffect, useRef } from 'react';
import { hubEncountersApi } from '../api/hubClinicalApi';
import { mergeClinicalOps, type ClinicalOp } from './clinicalOpsQueue';

export type { ClinicalOp } from './clinicalOpsQueue';

export type ClinicalConflict = {
  message: string;
  currentRevision?: number;
  current?: Record<string, unknown>;
};

type FlushResult = 'saved' | 'empty' | 'error' | 'conflict';

export function useDebouncedSave(
  encounterId: string | undefined,
  clinicId: string | null,
  canWrite: boolean,
  onSaved: (clinicalRevision?: number) => void,
  debounceMs = 700,
  getExpectedRevision?: () => number,
  onConflict?: (conflict: ClinicalConflict) => void,
) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Record<string, unknown>>({});
  const pendingOps = useRef<ClinicalOp[]>([]);
  const conflictHold = useRef(false);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const activeSaves = useRef(0);

  const hasQueuedChanges = () =>
    Object.keys(pending.current).length > 0 || pendingOps.current.length > 0;

  const sendPending = useCallback(async (): Promise<FlushResult> => {
    if (!encounterId || !clinicId || !canWrite) return 'empty';
    if (conflictHold.current) return 'conflict';
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const keys = Object.keys(pending.current);
    const ops = pendingOps.current;
    if (keys.length === 0 && ops.length === 0) return 'empty';
    const body = {
      ...pending.current,
      clinic_id: clinicId,
      ...(ops.length
        ? {
            clinical_ops: ops,
            expected_revision: getExpectedRevision?.() ?? 0,
          }
        : {}),
    };
    pending.current = {};
    pendingOps.current = [];
    try {
      const res = await hubEncountersApi.patch(encounterId, body);
      onSaved(res.encounter?.clinical_revision);
      return 'saved';
    } catch (e: unknown) {
      const err = e as Error & { status?: number; body?: { current_revision?: number; current?: Record<string, unknown>; error?: string } };
      pending.current = { ...body, ...pending.current };
      delete pending.current.clinic_id;
      delete pending.current.clinical_ops;
      delete pending.current.expected_revision;
      pendingOps.current = mergeClinicalOps(ops, pendingOps.current);
      if (err.status === 409) {
        conflictHold.current = true;
        onConflict?.({
          message: err.body?.error || err.message || 'O prontuário mudou. Revise antes de salvar de novo.',
          currentRevision: err.body?.current_revision,
          current: err.body?.current,
        });
        return 'conflict';
      }
      return 'error';
    }
  }, [encounterId, clinicId, canWrite, onSaved, getExpectedRevision, onConflict]);

  const drain = useCallback(async (): Promise<FlushResult> => {
    let result = await sendPending();
    while (result === 'saved' && hasQueuedChanges() && !conflictHold.current) {
      result = await sendPending();
    }
    return result;
  }, [sendPending]);

  const flush = useCallback((): Promise<FlushResult> => {
    activeSaves.current += 1;
    const task = chain.current.then(drain, drain);
    chain.current = task.then(
      () => undefined,
      () => undefined,
    );
    return task.finally(() => {
      activeSaves.current = Math.max(0, activeSaves.current - 1);
    });
  }, [drain]);

  const queue = useCallback(
    (patch: Record<string, unknown>) => {
      if (!canWrite) return;
      pending.current = { ...pending.current, ...patch };
      if (conflictHold.current) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void flush();
      }, debounceMs);
    },
    [canWrite, flush, debounceMs],
  );

  const queueOps = useCallback(
    (ops: ClinicalOp[]) => {
      if (!canWrite || ops.length === 0) return;
      pendingOps.current = mergeClinicalOps(pendingOps.current, ops);
      if (conflictHold.current) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void flush();
      }, debounceMs);
    },
    [canWrite, flush, debounceMs],
  );

  const releaseConflict = useCallback(() => {
    conflictHold.current = false;
  }, []);

  const hasPending = useCallback(() => {
    return hasQueuedChanges() || Boolean(timer.current) || activeSaves.current > 0;
  }, []);

  const isSaveInFlight = useCallback(() => activeSaves.current > 0, []);

  const discardPending = useCallback(() => {
    pending.current = {};
    pendingOps.current = [];
    conflictHold.current = false;
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => {
    const onOnline = () => {
      if (!conflictHold.current && hasQueuedChanges()) {
        void flush();
      }
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [flush]);

  return { queue, queueOps, flush, releaseConflict, discardPending, hasPending, isSaveInFlight };
}
