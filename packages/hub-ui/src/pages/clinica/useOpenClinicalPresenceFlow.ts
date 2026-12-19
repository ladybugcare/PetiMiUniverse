import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { hubAgendaApi } from '../../api/hubAgendaApi';
import { hubEncountersApi } from '../../api/hubClinicalApi';
import { useAlert } from '../../components/AlertProvider';
import {
  continueOpenClinicalPresencePath,
  openClinicalPresenceFromError,
  parseOpenClinicalPresenceConflict,
  type OpenClinicalPresenceConflict,
} from '../../utils/petOpenClinicalPresence';
import { savePendingClinicalStart } from './pendingClinicalStart';
import {
  applyCaseAfterCompleteChoice,
  buildCaseAfterCompletePrompt,
  caseAfterCompleteSuccessMessage,
  type CaseAfterCompleteChoice,
  type CaseAfterCompletePrompt,
} from './caseAfterCompletePrompt';

type RetryFn = () => Promise<void> | void;

type Options = {
  clinicId: string | null | undefined;
  petId?: string | null;
  retryLabel?: string;
  returnTo?: string;
  appointmentIdToResume?: string | null;
  onContinueAppointment?: (appointmentId: string, conflict: OpenClinicalPresenceConflict) => void;
};

export function useOpenClinicalPresenceFlow(opts: Options) {
  const navigate = useNavigate();
  const { showError, showConfirm, showSuccess } = useAlert();
  const retryRef = useRef<RetryFn | null>(null);
  const petIdRef = useRef<string | null>(opts.petId ?? null);
  const appointmentResumeRef = useRef<string | null>(opts.appointmentIdToResume ?? null);
  const pendingRetryAfterCaseRef = useRef(false);
  const [conflict, setConflict] = useState<OpenClinicalPresenceConflict | null>(null);
  const [busy, setBusy] = useState(false);
  const [casePrompt, setCasePrompt] = useState<CaseAfterCompletePrompt | null>(null);
  const [casePromptSaving, setCasePromptSaving] = useState(false);

  petIdRef.current = opts.petId ?? petIdRef.current;
  appointmentResumeRef.current = opts.appointmentIdToResume ?? appointmentResumeRef.current;

  const armRetry = useCallback((retry: RetryFn, extra?: { petId?: string | null; appointmentId?: string | null }) => {
    retryRef.current = retry;
    if (extra?.petId) petIdRef.current = extra.petId;
    if (extra?.appointmentId !== undefined) appointmentResumeRef.current = extra.appointmentId;
  }, []);

  const openConflict = useCallback((next: OpenClinicalPresenceConflict) => {
    setConflict(next);
  }, []);

  const handleError = useCallback((err: unknown, retry?: RetryFn, extra?: { petId?: string | null; appointmentId?: string | null }): boolean => {
    const parsed = openClinicalPresenceFromError(err);
    if (!parsed) return false;
    if (retry) armRetry(retry, extra);
    else if (extra) armRetry(retryRef.current ?? (async () => {}), extra);
    setConflict(parsed);
    return true;
  }, [armRetry]);

  const preflight = useCallback(
    async (
      petId: string,
      excludeAppointmentId?: string | null,
      retry?: RetryFn,
    ): Promise<boolean> => {
      if (!opts.clinicId || !petId) return false;
      try {
        const { presence } = await hubEncountersApi.openPresence(opts.clinicId, petId, {
          excludeAppointmentId: excludeAppointmentId ?? undefined,
        });
        const parsed = parseOpenClinicalPresenceConflict(presence);
        if (!parsed) return false;
        if (retry) armRetry(retry, { petId, appointmentId: excludeAppointmentId ?? appointmentResumeRef.current });
        else petIdRef.current = petId;
        setConflict(parsed);
        return true;
      } catch {
        return false;
      }
    },
    [armRetry, opts.clinicId],
  );

  const dismiss = useCallback(() => {
    if (busy) return;
    setConflict(null);
  }, [busy]);

  const continueOpen = useCallback(() => {
    if (!conflict) return;
    const current = conflict;
    setConflict(null);
    if (current.open_kind === 'appointment' && opts.onContinueAppointment) {
      opts.onContinueAppointment(current.open_id, current);
      return;
    }
    navigate(continueOpenClinicalPresencePath(current));
  }, [conflict, navigate, opts]);

  const goComplete = useCallback(() => {
    if (!conflict || !opts.clinicId) return;
    const petId = petIdRef.current;
    if (petId) {
      savePendingClinicalStart({
        clinicId: opts.clinicId,
        petId,
        returnTo: opts.returnTo || `${window.location.pathname}${window.location.search}`,
        appointmentId: appointmentResumeRef.current,
      });
    }
    const path =
      conflict.open_kind === 'encounter'
        ? `/hub/clinica/atendimentos/${conflict.open_id}`
        : continueOpenClinicalPresencePath(conflict);
    setConflict(null);
    navigate(path);
  }, [conflict, navigate, opts.clinicId, opts.returnTo]);

  const retryAfterClose = useCallback(async () => {
    setConflict(null);
    const retry = retryRef.current;
    if (retry) await retry();
  }, []);

  const completeAndRetry = useCallback(async () => {
    if (!conflict || !opts.clinicId || conflict.open_kind !== 'encounter') return;
    setBusy(true);
    try {
      const { encounter: enc } = await hubEncountersApi.complete(conflict.open_id, opts.clinicId);
      setConflict(null);
      const prompt = buildCaseAfterCompletePrompt({
        caseId: enc.case?.id ?? enc.hub_case_id,
        status: enc.case?.status,
        title: enc.case?.title,
        chiefComplaint: enc.chief_complaint,
      });
      if (prompt) {
        pendingRetryAfterCaseRef.current = true;
        setCasePrompt(prompt);
        return;
      }
      await retryAfterClose();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao finalizar o atendimento atual');
    } finally {
      setBusy(false);
    }
  }, [conflict, opts.clinicId, retryAfterClose, showError]);

  const handleCaseAfterComplete = useCallback(
    async (choice: CaseAfterCompleteChoice) => {
      if (!opts.clinicId || !casePrompt) {
        setCasePrompt(null);
        if (pendingRetryAfterCaseRef.current) {
          pendingRetryAfterCaseRef.current = false;
          await retryAfterClose();
        }
        return;
      }
      if (choice === 'keep_open') {
        setCasePrompt(null);
        if (pendingRetryAfterCaseRef.current) {
          pendingRetryAfterCaseRef.current = false;
          await retryAfterClose();
        }
        return;
      }
      setCasePromptSaving(true);
      try {
        const result = await applyCaseAfterCompleteChoice(opts.clinicId, casePrompt.caseId, choice);
        const msg = caseAfterCompleteSuccessMessage(result);
        if (msg) showSuccess(msg);
        setCasePrompt(null);
        if (pendingRetryAfterCaseRef.current) {
          pendingRetryAfterCaseRef.current = false;
          await retryAfterClose();
        }
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao atualizar o caso');
      } finally {
        setCasePromptSaving(false);
      }
    },
    [casePrompt, opts.clinicId, retryAfterClose, showError, showSuccess],
  );

  const cancelAndRetry = useCallback(() => {
    if (!conflict || !opts.clinicId) return;
    const current = conflict;
    const clinicId = opts.clinicId;
    showConfirm(
      current.open_kind === 'encounter'
        ? 'Cancelar o atendimento atual? Isso pode anular comanda sem pagamento e estornar preventivos ainda não faturados.'
        : 'Cancelar o encaixe/agendamento em aberto deste pet?',
      () => {
        void (async () => {
          setBusy(true);
          try {
            if (current.open_kind === 'encounter') {
              await hubEncountersApi.patch(current.open_id, {
                clinic_id: clinicId,
                status: 'cancelled',
              });
            } else {
              await hubAgendaApi.patch(current.open_id, {
                clinic_id: clinicId,
                status: 'cancelled',
              });
            }
            await retryAfterClose();
          } catch (e: unknown) {
            showError((e as Error)?.message || 'Erro ao cancelar o atendimento atual');
          } finally {
            setBusy(false);
          }
        })();
      },
      'Cancelar o atual',
    );
  }, [conflict, opts.clinicId, retryAfterClose, showConfirm, showError]);

  return {
    conflict,
    busy,
    dialogOpen: Boolean(conflict),
    retryLabel: opts.retryLabel,
    casePrompt,
    casePromptSaving,
    armRetry,
    openConflict,
    handleError,
    preflight,
    dismiss,
    continueOpen,
    goComplete,
    completeAndRetry,
    cancelAndRetry,
    handleCaseAfterComplete,
  };
}
