import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Eraser, PenLine } from 'lucide-react';
import { HubModal } from '../HubModal';
import './hub-signature-pad.css';

export type HubSignaturePadModalProps = {
  open: boolean;
  onClose: () => void;
  onSave: (file: File) => void | Promise<void>;
  saving?: boolean;
};

type Point = { x: number; y: number };

function canvasToPngFile(canvas: HTMLCanvasElement): Promise<File> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Não foi possível gerar a imagem da assinatura.'));
          return;
        }
        resolve(new File([blob], 'assinatura.png', { type: 'image/png' }));
      },
      'image/png',
      1,
    );
  });
}

export const HubSignaturePadModal: React.FC<HubSignaturePadModalProps> = ({
  open,
  onClose,
  onSave,
  saving,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<Point | null>(null);
  const [isEmpty, setIsEmpty] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [localSaving, setLocalSaving] = useState(false);

  const busy = Boolean(saving || localSaving);

  const syncCanvasSize = useCallback(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    const rect = wrap.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(Math.floor(rect.width), 1);
    const cssH = Math.max(Math.floor(rect.height), 1);

    canvas.width = Math.floor(cssW * dpr);
    canvas.height = Math.floor(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#1a1714';
    ctx.lineWidth = 2.4;
    ctx.clearRect(0, 0, cssW, cssH);
    setIsEmpty(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const id = window.requestAnimationFrame(() => syncCanvasSize());
    const onResize = () => syncCanvasSize();
    window.addEventListener('resize', onResize);
    return () => {
      window.cancelAnimationFrame(id);
      window.removeEventListener('resize', onResize);
    };
  }, [open, syncCanvasSize]);

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const startStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (busy) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastPointRef.current = getPoint(e);
    setError(null);
  };

  const moveStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || busy) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const last = lastPointRef.current;
    if (!ctx || !last) return;
    const next = getPoint(e);
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(next.x, next.y);
    ctx.stroke();
    lastPointRef.current = next;
    setIsEmpty(false);
  };

  const endStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* captura já liberada */
    }
  };

  const clearPad = () => {
    if (busy) return;
    syncCanvasSize();
    setError(null);
  };

  const handleSave = async () => {
    const canvas = canvasRef.current;
    if (!canvas || isEmpty || busy) {
      setError('Desenhe sua assinatura antes de salvar.');
      return;
    }
    setLocalSaving(true);
    setError(null);
    try {
      const file = await canvasToPngFile(canvas);
      await onSave(file);
      onClose();
    } catch (e) {
      setError((e as Error)?.message || 'Falha ao salvar assinatura.');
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
      title="Assinar na tela"
      subtitle="Escreva com o dedo ou com o mouse. A imagem será salva em PNG transparente."
      size="lg"
      footer={
        <>
          <button
            type="button"
            className="hub-sig-pad__btn hub-sig-pad__btn--ghost"
            onClick={() => {
              if (!busy) onClose();
            }}
            disabled={busy}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="hub-sig-pad__btn hub-sig-pad__btn--ghost"
            onClick={clearPad}
            disabled={busy || isEmpty}
          >
            <Eraser size={14} strokeWidth={2.25} aria-hidden />
            Limpar
          </button>
          <button
            type="button"
            className="hub-sig-pad__btn hub-sig-pad__btn--primary"
            onClick={() => void handleSave()}
            disabled={busy || isEmpty}
          >
            <PenLine size={14} strokeWidth={2.25} aria-hidden />
            {busy ? 'Salvando…' : 'Salvar assinatura'}
          </button>
        </>
      }
    >
      <div className="hub-sig-pad">
        <div ref={wrapRef} className="hub-sig-pad__stage">
          <canvas
            ref={canvasRef}
            className="hub-sig-pad__canvas"
            onPointerDown={startStroke}
            onPointerMove={moveStroke}
            onPointerUp={endStroke}
            onPointerCancel={endStroke}
            onPointerLeave={endStroke}
          />
          {isEmpty ? (
            <p className="hub-sig-pad__hint" aria-hidden>
              Assine aqui
            </p>
          ) : null}
        </div>
        {error ? <p className="hub-sig-pad__error">{error}</p> : null}
      </div>
    </HubModal>
  );
};
