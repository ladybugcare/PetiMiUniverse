import { useCallback, useEffect, useRef } from 'react';
import { hubEncountersApi } from '../api/hubClinicalApi';

export type ClinicalOp = {
  op: 'append' | 'replace' | 'clear' | 'add' | 'remove';
  path: string;
  value?: unknown;
};

export type ClinicalConflict = {
  message: string;
  currentRevision?: number;
  current?: Record<string, unknown>;
};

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

  const flush = useCallback(async (): Promise<'saved' | 'empty' | 'error' | 'conflict'> => {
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
      pendingOps.current = [...ops, ...pendingOps.current];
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
      const byPath = new Map(pendingOps.current.map((op) => [`${op.path}:${op.op}`, op]));
      for (const op of ops) byPath.set(`${op.path}:${op.op}`, op);
      pendingOps.current = [...byPath.values()];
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
    return Object.keys(pending.current).length > 0 || pendingOps.current.length > 0 || Boolean(timer.current);
  }, []);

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
      if (!conflictHold.current && (Object.keys(pending.current).length > 0 || pendingOps.current.length > 0)) {
        void flush();
      }
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [flush]);

  return { queue, queueOps, flush, releaseConflict, discardPending, hasPending };
}
