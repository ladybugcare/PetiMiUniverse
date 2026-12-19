export type HubDateFloatingRect = {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
};

const VIEW_MARGIN = 8;
const GAP = 4;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 120;

/** Altura natural do calendário, sem o recorte de maxHeight do portal. */
export function measureHubDatePanelHeight(panel: HTMLElement | null): number {
  if (!panel) return 0;
  const inner = panel.firstElementChild;
  if (inner instanceof HTMLElement && inner.offsetHeight > 0) return inner.offsetHeight;
  return panel.scrollHeight;
}

/**
 * Posiciona o calendário na viewport: abre para baixo quando cabe;
 * senão abre para cima. maxHeight nunca ultrapassa o espaço disponível
 * (com piso de 120px para o painel continuar utilizável).
 */
export function computeHubDateFloating(
  trigger: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'width'>,
  panelHeight: number,
  viewport: { width: number; height: number } = {
    width: window.innerWidth,
    height: window.innerHeight,
  },
): HubDateFloatingRect {
  const width = Math.max(trigger.width, MIN_WIDTH);
  let left = trigger.left;
  if (left + width > viewport.width - VIEW_MARGIN) {
    left = Math.max(VIEW_MARGIN, viewport.width - VIEW_MARGIN - width);
  }
  if (left < VIEW_MARGIN) left = VIEW_MARGIN;

  const spaceBelow = viewport.height - trigger.bottom - VIEW_MARGIN;
  const spaceAbove = trigger.top - VIEW_MARGIN;
  const openUp = panelHeight > 0 && spaceBelow < panelHeight && spaceAbove > spaceBelow;
  const available = Math.max(MIN_HEIGHT, Math.floor(openUp ? spaceAbove : spaceBelow));
  const top = Math.round(
    openUp
      ? Math.max(VIEW_MARGIN, trigger.top - GAP - Math.min(panelHeight || available, available))
      : trigger.bottom + GAP,
  );

  return {
    top,
    left: Math.round(left),
    width: Math.round(width),
    maxHeight: available,
  };
}

export function sameHubDateFloating(
  prev: HubDateFloatingRect | null,
  next: HubDateFloatingRect,
): boolean {
  return (
    !!prev &&
    prev.top === next.top &&
    prev.left === next.left &&
    prev.width === next.width &&
    prev.maxHeight === next.maxHeight
  );
}
