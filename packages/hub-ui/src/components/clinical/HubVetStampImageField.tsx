import React, { useId, useRef, useState } from 'react';
import { Camera, Check, ImagePlus, PenLine, Stamp, Trash2 } from 'lucide-react';
import { HubCreateVetStampModal } from './HubCreateVetStampModal';
import { HubSignaturePadModal } from './HubSignaturePadModal';
import type { HubVetStampIdentityContext, HubVetStampIdentityInput } from './hubVetStampLayout';
import './hub-vet-stamp.css';

const MAX_BYTES = 5 * 1024 * 1024;
const ACCEPT = 'image/jpeg,image/jpg,image/png,image/webp,image/*';

export type HubVetStampImageFieldProps = {
  label: string;
  hint?: string;
  imageUrl: string | null | undefined;
  disabled?: boolean;
  uploading?: boolean;
  onUpload: (file: File) => void | Promise<void>;
  onClear?: () => void | Promise<void>;
  /** Aspecto visual: assinatura (mais larga) ou carimbo (quadrado). */
  variant?: 'signature' | 'stamp';
  /** Dados usados para criar o carimbo (nome, CRMV e UF). */
  stampIdentity?: HubVetStampIdentityInput | null;
  /** Onde o CRMV é editado, para a mensagem de cadastro incompleto. */
  stampIdentityContext?: HubVetStampIdentityContext;
};

export const HubVetStampImageField: React.FC<HubVetStampImageFieldProps> = ({
  label,
  hint,
  imageUrl,
  disabled,
  uploading,
  onUpload,
  onClear,
  variant = 'signature',
  stampIdentity,
  stampIdentityContext = 'profile',
}) => {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [localPreview, setLocalPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [padOpen, setPadOpen] = useState(false);
  const [stampOpen, setStampOpen] = useState(false);

  const preview = localPreview || imageUrl?.trim() || '';
  const hasImage = Boolean(preview);
  const isSignature = variant === 'signature';
  const Icon = isSignature ? PenLine : Stamp;

  const openPad = () => {
    if (disabled || uploading) return;
    setError(null);
    setPadOpen(true);
  };

  const openStamp = () => {
    if (disabled || uploading) return;
    setError(null);
    setStampOpen(true);
  };

  const pickFile = () => {
    if (disabled || uploading) return;
    inputRef.current?.click();
  };

  const onPrimary = () => {
    if (isSignature) openPad();
    else openStamp();
  };

  const applyFile = async (file: File | null) => {
    setError(null);
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setError('Arquivo muito grande (máx. 5 MB).');
      return;
    }
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type) && !file.type.startsWith('image/')) {
      setError('Use PNG, JPG ou WEBP.');
      return;
    }
    const url = URL.createObjectURL(file);
    setLocalPreview(url);
    try {
      await onUpload(file);
    } catch (e) {
      setLocalPreview(null);
      setError((e as Error)?.message || 'Falha no upload');
      throw e;
    }
  };

  return (
    <div className={`hub-vet-stamp-field hub-vet-stamp-field--${variant}`}>
      <div className="hub-vet-stamp-field__label-row">
        <p className="hub-vet-stamp-field__label">{label}</p>
        {hasImage && !uploading ? (
          <span className="hub-vet-stamp-field__badge">
            <Check size={12} strokeWidth={2.5} aria-hidden />
            Cadastrado
          </span>
        ) : null}
      </div>

      <button
        type="button"
        className="hub-vet-stamp-field__preview"
        onClick={onPrimary}
        disabled={disabled || uploading}
        aria-label={
          hasImage
            ? `Alterar ${label.toLowerCase()}`
            : isSignature
              ? `Assinar ${label.toLowerCase()} na tela`
              : `Criar ${label.toLowerCase()}`
        }
      >
        {hasImage ? (
          <img src={preview} alt="" />
        ) : (
          <span className="hub-vet-stamp-field__empty">
            <span className="hub-vet-stamp-field__empty-icon" aria-hidden>
              <Icon size={18} strokeWidth={2} />
            </span>
            <span className="hub-vet-stamp-field__placeholder">
              {isSignature ? 'Assinar na tela' : 'Criar carimbo'}
            </span>
          </span>
        )}
        {uploading ? <span className="hub-vet-stamp-field__busy">Enviando…</span> : null}
      </button>

      <div className="hub-vet-stamp-field__actions">
        <button
          type="button"
          className={`hub-vet-stamp-field__btn ${hasImage ? 'hub-vet-stamp-field__btn--ghost' : 'hub-vet-stamp-field__btn--primary'}`}
          onClick={onPrimary}
          disabled={disabled || uploading}
        >
          <Icon size={14} strokeWidth={2.25} aria-hidden />
          {uploading
            ? 'Enviando…'
            : isSignature
              ? hasImage
                ? 'Assinar de novo'
                : 'Assinar'
              : hasImage
                ? 'Criar de novo'
                : 'Criar'}
        </button>
        <button
          type="button"
          className="hub-vet-stamp-field__btn hub-vet-stamp-field__btn--ghost"
          onClick={pickFile}
          disabled={disabled || uploading}
        >
          {isSignature ? (
            <Camera size={14} strokeWidth={2.25} aria-hidden />
          ) : (
            <ImagePlus size={14} strokeWidth={2.25} aria-hidden />
          )}
          Enviar imagem
        </button>
        {hasImage && onClear ? (
          <button
            type="button"
            className="hub-vet-stamp-field__btn hub-vet-stamp-field__btn--ghost"
            disabled={disabled || uploading}
            onClick={() => {
              setLocalPreview(null);
              setError(null);
              void onClear();
            }}
          >
            <Trash2 size={14} strokeWidth={2.25} aria-hidden />
            Remover
          </button>
        ) : null}
      </div>

      {hint ? <p className="hub-vet-stamp-field__hint">{hint}</p> : null}
      {error ? <p className="hub-vet-stamp-field__error">{error}</p> : null}

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={ACCEPT}
        capture={isSignature ? undefined : 'environment'}
        hidden
        disabled={disabled || uploading}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          void applyFile(f);
        }}
      />

      {isSignature ? (
        <HubSignaturePadModal
          open={padOpen}
          saving={uploading}
          onClose={() => setPadOpen(false)}
          onSave={async (file) => {
            await applyFile(file);
          }}
        />
      ) : (
        <HubCreateVetStampModal
          open={stampOpen}
          identity={stampIdentity}
          context={stampIdentityContext}
          saving={uploading}
          onClose={() => setStampOpen(false)}
          onSave={async (file) => {
            await applyFile(file);
          }}
        />
      )}
    </div>
  );
};
