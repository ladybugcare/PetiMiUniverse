import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { HubCancelButton } from '../../components/HubCancelButton';
import {
  describeOpenClinicalPresence,
  PET_OPEN_CLINICAL_CONFIRM_TITLE,
  type OpenClinicalPresenceConflict,
} from '../../utils/petOpenClinicalPresence';
import './open-clinical-presence-dialog.css';

type Step = 'main' | 'close';

type Props = {
  open: boolean;
  conflict: OpenClinicalPresenceConflict | null;
  busy?: boolean;
  retryLabel?: string;
  onDismiss: () => void;
  onContinue: () => void;
  onCompleteAndRetry?: () => void;
  onCancelAndRetry?: () => void;
  onGoComplete?: () => void;
};

export const OpenClinicalPresenceDialog: React.FC<Props> = ({
  open,
  conflict,
  busy = false,
  retryLabel = 'iniciar este',
  onDismiss,
  onContinue,
  onCompleteAndRetry,
  onCancelAndRetry,
  onGoComplete,
}) => {
  const [step, setStep] = useState<Step>('main');

  useEffect(() => {
    if (!open) setStep('main');
  }, [open]);

  if (!open || !conflict) return null;

  const blockedByOps = Boolean(conflict.linked_hospitalization_id || conflict.linked_surgery_id);
  const canClose = !blockedByOps && (conflict.can_complete || conflict.can_cancel || Boolean(onGoComplete));
  const summary = describeOpenClinicalPresence(conflict);

  const closeAndReset = () => {
    setStep('main');
    onDismiss();
  };

  const stepIndex = step === 'main' ? 1 : 2;

  return createPortal(
    <div className="hub-open-presence" role="dialog" aria-modal="true" aria-labelledby="hub-open-presence-title">
      <div className="hub-open-presence__card">
        <h2 id="hub-open-presence-title">{PET_OPEN_CLINICAL_CONFIRM_TITLE}</h2>
        {canClose ? (
          <nav className="hub-open-presence__steps" aria-label={`Passo ${stepIndex} de 2`}>
            <ol>
              <li
                className={step === 'main' ? 'is-current' : 'is-done'}
                aria-current={step === 'main' ? 'step' : undefined}
              >
                {step === 'close' ? (
                  <button
                    type="button"
                    className="hub-open-presence__step-btn"
                    disabled={busy}
                    onClick={() => setStep('main')}
                  >
                    <span className="hub-open-presence__step-num">1</span>
                    <span className="hub-open-presence__step-label">Escolher</span>
                  </button>
                ) : (
                  <>
                    <span className="hub-open-presence__step-num">1</span>
                    <span className="hub-open-presence__step-label">Escolher</span>
                  </>
                )}
              </li>
              <li className="hub-open-presence__step-rule" aria-hidden />
              <li
                className={step === 'close' ? 'is-current' : undefined}
                aria-current={step === 'close' ? 'step' : undefined}
              >
                <span className="hub-open-presence__step-num">2</span>
                <span className="hub-open-presence__step-label">Encerrar</span>
              </li>
            </ol>
            <p className="hub-open-presence__step-meta">Passo {stepIndex} de 2</p>
          </nav>
        ) : null}
        {step === 'main' ? (
          <>
            <p>
              Este pet já possui {summary}. Não é possível manter dois atendimentos clínicos abertos ao
              mesmo tempo.
            </p>
            {blockedByOps ? (
              <p className="hub-open-presence__hint">
                {conflict.cancel_block_reason ||
                  'Há internação ou cirurgia ativa. Continue a ficha correspondente.'}
              </p>
            ) : null}
            {retryLabel.includes('encaixe') ? (
              <p className="hub-open-presence__hint">
                Um novo encaixe não abre um segundo atendimento clínico para o mesmo pet.
              </p>
            ) : null}
            <div className="hub-open-presence__actions">
              <button
                type="button"
                className="hub-btn hub-btn--primary"
                disabled={busy}
                onClick={() => {
                  setStep('main');
                  onContinue();
                }}
                data-testid="hub-open-presence-continue"
              >
                Continuar o atendimento em aberto
              </button>
              {canClose ? (
                <button
                  type="button"
                  className="hub-btn hub-btn--outline"
                  disabled={busy}
                  onClick={() => setStep('close')}
                  data-testid="hub-open-presence-close"
                >
                  Encerrar o atual e {retryLabel}
                </button>
              ) : null}
              <HubCancelButton onClick={closeAndReset} disabled={busy}>
                Voltar
              </HubCancelButton>
            </div>
          </>
        ) : (
          <>
            <p>
              Encerrar o atendimento atual libera o pet para {retryLabel}. Finalizar exige conteúdo
              clínico; cancelar é para abertura indevida e pode anular comanda sem pagamento.
            </p>
            {conflict.complete_block_reason && !conflict.can_complete ? (
              <p className="hub-open-presence__hint">{conflict.complete_block_reason}</p>
            ) : null}
            {conflict.cancel_block_reason && !conflict.can_cancel ? (
              <p className="hub-open-presence__hint">{conflict.cancel_block_reason}</p>
            ) : null}
            <div className="hub-open-presence__actions">
              {conflict.can_complete && onCompleteAndRetry ? (
                <button
                  type="button"
                  className="hub-btn hub-btn--primary"
                  disabled={busy}
                  onClick={() => onCompleteAndRetry()}
                  data-testid="hub-open-presence-complete"
                >
                  {busy ? 'Finalizando…' : `Finalizar o atual e ${retryLabel}`}
                </button>
              ) : null}
              {!conflict.can_complete && conflict.open_kind === 'encounter' && onGoComplete ? (
                <button
                  type="button"
                  className="hub-btn hub-btn--primary"
                  disabled={busy}
                  onClick={() => onGoComplete()}
                  data-testid="hub-open-presence-go-complete"
                >
                  Ir ao atendimento para completar
                </button>
              ) : null}
              {conflict.can_cancel && onCancelAndRetry ? (
                <button
                  type="button"
                  className="hub-btn hub-btn--outline"
                  disabled={busy}
                  onClick={() => onCancelAndRetry()}
                  data-testid="hub-open-presence-cancel"
                >
                  {busy ? 'Cancelando…' : `Cancelar o atual e ${retryLabel}`}
                </button>
              ) : null}
              <HubCancelButton
                onClick={() => {
                  setStep('main');
                }}
                disabled={busy}
              >
                Voltar
              </HubCancelButton>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
};
