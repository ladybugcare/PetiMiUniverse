import React, { useEffect, useState } from 'react';
import { HubModal } from '../../components/HubModal';

type Props = {
  open: boolean;
  title: string;
  subtitle?: string;
  confirmLabel: string;
  minLength?: number;
  initialValue?: string;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
};

const HubFiscalReasonModal: React.FC<Props> = ({
  open,
  title,
  subtitle,
  confirmLabel,
  minLength = 15,
  initialValue = '',
  busy = false,
  onClose,
  onConfirm,
}) => {
  const [reason, setReason] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setReason(initialValue);
      setError(null);
    }
  }, [open, initialValue]);

  const submit = () => {
    const trimmed = reason.trim();
    if (trimmed.length < minLength) {
      setError(`Informe o motivo com pelo menos ${minLength} caracteres.`);
      return;
    }
    onConfirm(trimmed);
  };

  return (
    <HubModal
      open={open}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      size="md"
      footer={
        <div className="hub-fiscal__modal-footer">
          <button type="button" className="hub-fiscal__btn-secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="button" className="hub-fiscal__btn-primary" onClick={submit} disabled={busy}>
            {busy ? 'Enviando…' : confirmLabel}
          </button>
        </div>
      }
    >
      <label className="hub-fiscal__field">
        Motivo
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={4}
          disabled={busy}
          placeholder={`Descreva o motivo (mínimo de ${minLength} caracteres)`}
        />
      </label>
      {error ? (
        <p className="hub-fiscal__form-error" role="alert">
          {error}
        </p>
      ) : null}
    </HubModal>
  );
};

export default HubFiscalReasonModal;
