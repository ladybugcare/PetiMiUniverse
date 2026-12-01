import React, { useMemo } from 'react';
import { HubModal } from '../HubModal';
import { HubCancelButton } from '../HubCancelButton';
import { CLINICAL_TERM_VAR_GROUPS } from '../../utils/hubClinicalTermTemplates';

export type HubMissingTermVarsConfirmModalProps = {
  open: boolean;
  missingKeys: string[];
  onCancel: () => void;
  onConfirm: () => void;
};

function labelForKey(key: string): string {
  for (const group of CLINICAL_TERM_VAR_GROUPS) {
    const found = group.vars.find((v) => v.key === key);
    if (found) return `${found.label} (${group.label})`;
  }
  return `{${key}}`;
}

export const HubMissingTermVarsConfirmModal: React.FC<HubMissingTermVarsConfirmModalProps> = ({
  open,
  missingKeys,
  onCancel,
  onConfirm,
}) => {
  const labels = useMemo(
    () => missingKeys.map((k) => labelForKey(k)).filter(Boolean),
    [missingKeys],
  );

  return (
    <HubModal
      open={open}
      onClose={onCancel}
      title="Informações em falta no termo"
      size="md"
      footer={
        <div className="hub-modal__footer-actions">
          <HubCancelButton onClick={onCancel} />
          <button type="button" className="hub-clientes__btn hub-clientes__btn--primary" onClick={onConfirm}>
            Emitir mesmo assim
          </button>
        </div>
      }
    >
      <div className="hub-modal__notice" role="status">
        <p className="hub-modal__notice-title">Variáveis vazias</p>
        <p>
          Este modelo usa variáveis que estão vazias no cadastro ou na ficha. No PDF esses trechos
          ficam em branco.
        </p>
        {labels.length > 0 ? (
          <ul>
            {labels.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        ) : null}
      </div>
      <p className="hub-modal__hint">
        Preencha o pet, o atendimento ou a ficha de cirurgia/internação e emita de novo, ou continue
        se o documento puder sair incompleto.
      </p>
    </HubModal>
  );
};

export default HubMissingTermVarsConfirmModal;
