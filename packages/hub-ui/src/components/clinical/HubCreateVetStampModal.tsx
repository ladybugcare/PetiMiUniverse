import React, { useEffect, useRef, useState } from 'react';
import { Stamp } from 'lucide-react';
import { HubModal } from '../HubModal';
import { drawVetStamp, vetStampCanvasToPngFile } from './hubVetStampImage';
import {
  formatVetStampCrmvLine,
  missingVetStampFieldsMessage,
  resolveVetStampIdentity,
  VET_STAMP_ROLE_LABEL,
  type HubVetStampIdentityContext,
  type HubVetStampIdentityInput,
} from './hubVetStampLayout';
import './hub-create-vet-stamp.css';

export type HubCreateVetStampModalProps = {
  open: boolean;
  identity: HubVetStampIdentityInput | null | undefined;
  context?: HubVetStampIdentityContext;
  saving?: boolean;
  onClose: () => void;
  onSave: (file: File) => void | Promise<void>;
};

export const HubCreateVetStampModal: React.FC<HubCreateVetStampModalProps> = ({
  open,
  identity,
  context = 'profile',
  saving,
  onClose,
  onSave,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [localSaving, setLocalSaving] = useState(false);

  const resolved = resolveVetStampIdentity(identity);
  const busy = Boolean(saving || localSaving);
  const blockedMessage = missingVetStampFieldsMessage(resolved.missing, context);
  const stampName = resolved.identity?.fullName ?? '';
  const stampCrmv = resolved.identity?.crmv ?? '';
  const stampUf = resolved.identity?.crmvUf ?? '';

  useEffect(() => {
    if (!open) return;
    setError(null);
    const canvas = canvasRef.current;
    if (!canvas || !stampName || !stampCrmv || !stampUf) return;
    try {
      drawVetStamp(canvas, { fullName: stampName, crmv: stampCrmv, crmvUf: stampUf });
    } catch (e) {
      setError((e as Error)?.message || 'Não foi possível montar o carimbo.');
    }
  }, [open, stampName, stampCrmv, stampUf]);

  const handleSave = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !resolved.identity || busy) return;
    setLocalSaving(true);
    setError(null);
    try {
      drawVetStamp(canvas, resolved.identity);
      const file = await vetStampCanvasToPngFile(canvas);
      await onSave(file);
      onClose();
    } catch (e) {
      setError((e as Error)?.message || 'Falha ao salvar o carimbo.');
    } finally {
      setLocalSaving(false);
    }
  };

  return (
    <HubModal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="Criar carimbo"
      subtitle="O carimbo usa o nome e o CRMV cadastrados agora. Não substitui o carimbo físico nem assinatura ICP-Brasil."
      size="md"
      footer={
        <>
          <button
            type="button"
            className="hub-create-stamp__btn hub-create-stamp__btn--ghost"
            onClick={() => {
              if (!busy) onClose();
            }}
            disabled={busy}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="hub-create-stamp__btn hub-create-stamp__btn--primary"
            onClick={() => void handleSave()}
            disabled={busy || !resolved.identity}
          >
            <Stamp size={14} strokeWidth={2.25} aria-hidden />
            {busy ? 'Salvando…' : 'Salvar carimbo'}
          </button>
        </>
      }
    >
      <div className="hub-create-stamp">
        <div className="hub-create-stamp__stage">
          {resolved.identity ? (
            <canvas
              ref={canvasRef}
              className="hub-create-stamp__canvas"
              width={512}
              height={512}
              aria-label="Prévia do carimbo"
            />
          ) : (
            <p className="hub-create-stamp__blocked">{blockedMessage}</p>
          )}
        </div>

        {resolved.identity ? (
          <dl className="hub-create-stamp__facts">
            <div className="hub-create-stamp__fact">
              <dt>Nome</dt>
              <dd>{resolved.identity.fullName}</dd>
            </div>
            <div className="hub-create-stamp__fact">
              <dt>Função</dt>
              <dd>{VET_STAMP_ROLE_LABEL}</dd>
            </div>
            <div className="hub-create-stamp__fact">
              <dt>Registro</dt>
              <dd>{formatVetStampCrmvLine(resolved.identity.crmv, resolved.identity.crmvUf)}</dd>
            </div>
          </dl>
        ) : null}

        <p className="hub-create-stamp__note">
          Se o CRMV mudar depois, crie o carimbo de novo para atualizar os documentos.
        </p>
        {error ? <p className="hub-create-stamp__error">{error}</p> : null}
      </div>
    </HubModal>
  );
};
