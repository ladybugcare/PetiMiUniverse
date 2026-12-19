/** Dia civil em America/Sao_Paulo (YYYY-MM-DD). */
export function ymdSaoPaulo(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Converte ISO/`YYYY-MM-DD` para o dia civil em America/Sao_Paulo. */
export function ymdSaoPauloFromIso(iso?: string | null): string | null {
  if (!iso) return null;
  const raw = String(iso).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return ymdSaoPaulo(parsed);
}

/** Compara se `openedAtIso` é de um dia civil SP anterior a `today` (padrão: agora). */
export function isPreviousDaySaoPaulo(
  openedAtIso: string | null | undefined,
  today: Date = new Date(),
): boolean {
  if (!openedAtIso) return false;
  const opened = new Date(openedAtIso);
  if (Number.isNaN(opened.getTime())) return false;
  return ymdSaoPaulo(opened) < ymdSaoPaulo(today);
}
