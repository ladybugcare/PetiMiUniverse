import React, { useEffect, useState } from 'react';
import { HubModal } from '../../components/HubModal';

export type HubFiscalReasonOption = { value: string; label: string };

/** Motivos do evento de cancelamento da NFS-e (e101101). */
export const CANCEL_REASON_OPTIONS: HubFiscalReasonOption[] = [
  { value: '1', label: 'Erro na emissão' },
  { value: '2', label: 'Serviço não prestado' },
  { value: '9', label: 'Outros' },
];

/** Motivos de substituição da NFS-e (e105102). */
export const SUBSTITUTION_REASON_OPTIONS: HubFiscalReasonOption[] = [
  { value: '01', label: 'Desenquadramento do Simples Nacional' },
  { value: '02', label: 'Enquadramento no Simples Nacional' },
  { value: '03', label: 'Inclusão retroativa de imunidade/isenção' },
  { value: '04', label: 'Exclusão retroativa de imunidade/isenção' },
  { value: '05', label: 'Rejeição pelo tomador ou intermediário' },
  { value: '99', label: 'Outros' },
];

const MIN_TEXT = 15;
const MAX_TEXT = 255;

type Props = {
  open: boolean;
  title: string;
  subtitle?: string;
  confirmLabel: string;
  options: HubFiscalReasonOption[];
  /** Descrição obrigatória para o código informado (opcional nos demais, mas validada se preenchida). */
  textRequired: (code: string) => boolean;
  busy?: boolean;
  onClose: () => void;
  onConfirm: (code: string, reason: string | null) => void;
};

const HubFiscalReasonModal: React.FC<Props> = ({
  open,
  title,
  subtitle,
  confirmLabel,
  options,
  textRequired,
  busy = false,
  onClose,
  onConfirm,
}) => {
  const [code, setCode] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setCode('');
      setReason('');
      setError(null);
    }
  }, [open]);

  const required = code ? textRequired(code) : false;

  const submit = () => {
    if (!code) {
      setError('Selecione o motivo.');
      return;
    }
    const trimmed = reason.trim();
    if ((required || trimmed) && (trimmed.length < MIN_TEXT || trimmed.length > MAX_TEXT)) {
      setError(`A descrição deve ter entre ${MIN_TEXT} e ${MAX_TEXT} caracteres.`);
      return;
    }
    onConfirm(code, trimmed || null);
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
            Voltar
          </button>
          <button type="button" className="hub-fiscal__btn-primary" onClick={submit} disabled={busy}>
            {busy ? 'Enviando…' : confirmLabel}
          </button>
        </div>
      }
    >
      <label className="hub-fiscal__field">
        Motivo
        <select value={code} onChange={(e) => setCode(e.target.value)} disabled={busy}>
          <option value="">Selecione…</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <label className="hub-fiscal__field">
        Descrição {required ? '' : '(opcional)'}
        <textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={4}
          maxLength={MAX_TEXT}
          disabled={busy}
          placeholder={`Entre ${MIN_TEXT} e ${MAX_TEXT} caracteres`}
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
