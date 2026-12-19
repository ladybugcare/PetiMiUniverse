import React, { useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import './HubImageLightbox.css';

export type HubLightboxImage = {
  src: string;
  title?: string | null;
  alt?: string;
};

export type HubImageLightboxProps = {
  open: boolean;
  images: HubLightboxImage[];
  index: number;
  onClose: () => void;
  onIndexChange: (index: number) => void;
};

/**
 * Overlay para ver fotos na própria tela (sem nova aba).
 * ESC fecha; ← → navegam quando há mais de uma imagem.
 */
export const HubImageLightbox: React.FC<HubImageLightboxProps> = ({
  open,
  images,
  index,
  onClose,
  onIndexChange,
}) => {
  const safeIndex = images.length === 0 ? 0 : Math.min(Math.max(index, 0), images.length - 1);
  const current = images[safeIndex] ?? null;
  const hasMany = images.length > 1;

  const goPrev = useCallback(() => {
    if (!hasMany) return;
    onIndexChange(safeIndex <= 0 ? images.length - 1 : safeIndex - 1);
  }, [hasMany, images.length, onIndexChange, safeIndex]);

  const goNext = useCallback(() => {
    if (!hasMany) return;
    onIndexChange(safeIndex >= images.length - 1 ? 0 : safeIndex + 1);
  }, [hasMany, images.length, onIndexChange, safeIndex]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      }
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose, goPrev, goNext]);

  if (!open || !current) return null;

  const handleOverlayClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) onClose();
  };

  return createPortal(
    <div
      className="hub-image-lightbox"
      onClick={handleOverlayClick}
      role="dialog"
      aria-modal="true"
      aria-label={current.title?.trim() || 'Foto'}
    >
      <button type="button" className="hub-image-lightbox__close" onClick={onClose} aria-label="Fechar">
        <X size={22} aria-hidden />
      </button>

      {hasMany ? (
        <button
          type="button"
          className="hub-image-lightbox__nav hub-image-lightbox__nav--prev"
          onClick={goPrev}
          aria-label="Foto anterior"
        >
          <ChevronLeft size={28} aria-hidden />
        </button>
      ) : null}

      <div className="hub-image-lightbox__stage">
        <img src={current.src} alt={current.alt || current.title || 'Foto'} className="hub-image-lightbox__img" />
        {current.title?.trim() ? <p className="hub-image-lightbox__caption">{current.title.trim()}</p> : null}
        {hasMany ? (
          <p className="hub-image-lightbox__counter">
            {safeIndex + 1} / {images.length}
          </p>
        ) : null}
      </div>

      {hasMany ? (
        <button
          type="button"
          className="hub-image-lightbox__nav hub-image-lightbox__nav--next"
          onClick={goNext}
          aria-label="Próxima foto"
        >
          <ChevronRight size={28} aria-hidden />
        </button>
      ) : null}
    </div>,
    document.body,
  );
};

export function isImageMimeType(mime: string | null | undefined): boolean {
  if (!mime) return false;
  const m = mime.toLowerCase();
  return m.startsWith('image/') || m === 'image/jpeg' || m === 'image/jpg' || m === 'image/png' || m === 'image/webp';
}
