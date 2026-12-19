import React from 'react';
import { useNavigate } from 'react-router-dom';
import { HubModal } from '../HubModal';
import { HubCancelButton } from '../HubCancelButton';

export type HubMissingStampConfirmModalProps = {
  open: boolean;
  missingSignature: boolean;
  missingStamp: boolean;
  veterinarianName?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  /** Destino do CTA “Cadastrar agora”. Default: Meu perfil. */
  registerPath?: string;
};

function missingLabel(missingSignature: boolean, missingStamp: boolean): string {
  if (missingSignature && missingStamp) return 'assinatura e carimbo';
  if (missingSignature) return 'assinatura';
  return 'carimbo';
}

export const HubMissingStampConfirmModal: React.FC<HubMissingStampConfirmModalProps> = ({
  open,
  missingSignature,
  missingStamp,
  veterinarianName,
  onCancel,
  onConfirm,
  registerPath = '/hub/meu-perfil',
}) => {
  const navigate = useNavigate();
  const what = missingLabel(missingSignature, missingStamp);
  const who = veterinarianName?.trim() || 'o veterinário responsável';

  return (
    <HubModal
      open={open}
      onClose={onCancel}
      title="Assinatura ou carimbo ausente"
      size="md"
      footer={
        <div className="hub-modal__footer-actions">
          <HubCancelButton onClick={onCancel} />
          <button
            type="button"
            className="hub-clientes__btn"
            onClick={() => {
              onCancel();
              navigate(registerPath);
            }}
          >
            Cadastrar agora
          </button>
          <button type="button" className="hub-clientes__btn hub-clientes__btn--primary" onClick={onConfirm}>
            Emitir mesmo assim
          </button>
        </div>
      }
    >
      <div className="hub-modal__notice" role="status">
        <p className="hub-modal__notice-title">Documento incompleto</p>
        <p>
          {who} ainda não tem {what} cadastrado(s). O PDF será emitido só com nome e CRMV.
        </p>
      </div>
      <p className="hub-modal__hint">
        Cadastre a assinatura (na tela ou por imagem) e o carimbo (criado no Hub ou por imagem) em Meu
        perfil (ou na Equipe) para aparecerem automaticamente nas próximas emissões.
      </p>
    </HubModal>
  );
};

export function resolveMissingStampFlags(staff: {
  signature_image_url?: string | null;
  stamp_image_url?: string | null;
} | null | undefined): { missingSignature: boolean; missingStamp: boolean; missingAny: boolean } {
  const missingSignature = !staff?.signature_image_url?.trim();
  const missingStamp = !staff?.stamp_image_url?.trim();
  return { missingSignature, missingStamp, missingAny: missingSignature || missingStamp };
}
