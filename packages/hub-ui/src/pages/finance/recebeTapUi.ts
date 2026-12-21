export type TapPanelPhase =
  | 'idle'
  | 'awaiting_scan'
  | 'claimed'
  | 'returned'
  | 'needs_confirm'
  | 'allocated'
  | 'cancelled'
  | 'expired';

export function shouldShowTapCta(opts: {
  sourceType: 'comanda' | 'charge_bundle';
  tapEnabled: boolean;
  canCreate: boolean;
}): boolean {
  return opts.sourceType === 'comanda' && opts.tapEnabled && opts.canCreate;
}

export function isTapQrHttpsUrl(url: string | null | undefined): boolean {
  const raw = String(url || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return parsed.pathname.includes('/hub/recebe/tap/') && !parsed.pathname.endsWith('/retorno');
  } catch {
    return false;
  }
}

export function tokenFromTapQrUrl(url: string | null | undefined): string | null {
  if (!isTapQrHttpsUrl(url)) return null;
  try {
    const parsed = new URL(String(url));
    const parts = parsed.pathname.split('/').filter(Boolean);
    const token = parts[parts.length - 1];
    return token && token !== 'tap' ? decodeURIComponent(token) : null;
  } catch {
    return null;
  }
}

export function tapPanelPhase(opts: {
  intentStatus?: string | null;
  handoffStatus?: string | null;
  allocated?: boolean;
  hasReturnNsu?: boolean;
}): TapPanelPhase {
  if (opts.allocated) return 'allocated';
  const intent = String(opts.intentStatus || '');
  if (intent === 'cancelled_locally') return 'cancelled';
  if (intent === 'expired') return 'expired';
  const handoff = String(opts.handoffStatus || '');
  if (handoff === 'returned' || opts.hasReturnNsu) return 'needs_confirm';
  if (handoff === 'claimed') return 'claimed';
  if (handoff === 'pending') return 'awaiting_scan';
  if (handoff === 'expired') return 'expired';
  if (intent === 'open') return 'awaiting_scan';
  return 'idle';
}

export function tapStatusLabel(phase: TapPanelPhase): string {
  switch (phase) {
    case 'awaiting_scan':
      return 'Aguardando leitura do QR';
    case 'claimed':
      return 'Pagamento iniciado no celular';
    case 'returned':
    case 'needs_confirm':
      return 'Retorno recebido — confirme o NSU';
    case 'allocated':
      return 'Pagamento confirmado';
    case 'cancelled':
      return 'Cobrança cancelada';
    case 'expired':
      return 'Cobrança expirada';
    default:
      return 'Sem cobrança por aproximação';
  }
}

export function isHubMobileViewport(width = typeof window !== 'undefined' ? window.innerWidth : 1024): boolean {
  return width <= 768;
}

export const TAP_CANCEL_COPY =
  'Cancelar o QR não desfaz uma cobrança já iniciada no InfinitePay. Confira o app antes de cobrar de novo.';
