import {
  formatVetStampCrmvLine,
  VET_STAMP_ROLE_LABEL,
  wrapStampLines,
  type HubVetStampIdentity,
} from './hubVetStampLayout';

export const VET_STAMP_CANVAS_SIZE = 512;

const INK = '#1a1714';
const FONT_STACK = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

type FittedBlock = {
  nameLines: string[];
  roleLines: string[];
  crmvLine: string;
  nameSize: number;
  roleSize: number;
  crmvSize: number;
};

function font(weight: number, size: number): string {
  return `${weight} ${size}px ${FONT_STACK}`;
}

function fitStampText(ctx: CanvasRenderingContext2D, identity: HubVetStampIdentity, maxWidth: number): FittedBlock {
  const crmvLine = formatVetStampCrmvLine(identity.crmv, identity.crmvUf);

  for (let nameSize = 40; nameSize >= 22; nameSize -= 2) {
    const roleSize = Math.max(18, Math.round(nameSize * 0.52));
    const crmvSize = Math.max(20, Math.round(nameSize * 0.58));

    ctx.font = font(700, nameSize);
    const nameLines = wrapStampLines(identity.fullName, maxWidth, (value) => ctx.measureText(value).width);

    ctx.font = font(500, roleSize);
    const roleLines = wrapStampLines(VET_STAMP_ROLE_LABEL, maxWidth, (value) => ctx.measureText(value).width);

    ctx.font = font(700, crmvSize);
    const crmvFits = ctx.measureText(crmvLine).width <= maxWidth;

    const nameFits = nameLines.every((line) => {
      ctx.font = font(700, nameSize);
      return ctx.measureText(line).width <= maxWidth;
    });

    if (nameLines.length <= 3 && roleLines.length <= 2 && nameFits && crmvFits) {
      return { nameLines, roleLines, crmvLine, nameSize, roleSize, crmvSize };
    }
  }

  ctx.font = font(700, 22);
  return {
    nameLines: wrapStampLines(identity.fullName, maxWidth, (value) => ctx.measureText(value).width).slice(0, 4),
    roleLines: [VET_STAMP_ROLE_LABEL],
    crmvLine,
    nameSize: 22,
    roleSize: 16,
    crmvSize: 18,
  };
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function drawVetStamp(canvas: HTMLCanvasElement, identity: HubVetStampIdentity): void {
  const size = VET_STAMP_CANVAS_SIZE;
  canvas.width = size;
  canvas.height = size;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Não foi possível gerar o carimbo neste navegador.');
  }

  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.lineWidth = 8;
  roundRectPath(ctx, 28, 28, size - 56, size - 56, 28);
  ctx.stroke();

  ctx.lineWidth = 2.5;
  roundRectPath(ctx, 44, 44, size - 88, size - 88, 20);
  ctx.stroke();

  const maxWidth = size - 120;
  const fitted = fitStampText(ctx, identity, maxWidth);

  const nameLineH = fitted.nameSize * 1.18;
  const roleLineH = fitted.roleSize * 1.22;
  const crmvLineH = fitted.crmvSize * 1.2;
  const gapNameRole = 18;
  const gapRoleCrmv = 16;

  const blockH =
    fitted.nameLines.length * nameLineH +
    gapNameRole +
    fitted.roleLines.length * roleLineH +
    gapRoleCrmv +
    crmvLineH;

  let y = (size - blockH) / 2 + nameLineH / 2;

  ctx.font = font(700, fitted.nameSize);
  for (const line of fitted.nameLines) {
    ctx.fillText(line, size / 2, y, maxWidth);
    y += nameLineH;
  }

  y += gapNameRole - nameLineH / 2 + roleLineH / 2;
  ctx.font = font(500, fitted.roleSize);
  for (const line of fitted.roleLines) {
    ctx.fillText(line, size / 2, y, maxWidth);
    y += roleLineH;
  }

  y += gapRoleCrmv - roleLineH / 2 + crmvLineH / 2;
  ctx.font = font(700, fitted.crmvSize);
  ctx.fillText(fitted.crmvLine, size / 2, y, maxWidth);
}

export function vetStampCanvasToPngFile(canvas: HTMLCanvasElement): Promise<File> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Não foi possível gerar a imagem do carimbo.'));
          return;
        }
        resolve(new File([blob], 'carimbo.png', { type: 'image/png' }));
      },
      'image/png',
      1,
    );
  });
}
