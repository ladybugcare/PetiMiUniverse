/**
 * Política de carga do caixa.
 * A tela fechada libera depois de `cash-sessions/open`.
 * O day-board só bloqueia a UI quando há turno aberto.
 * `load()` já inclui o board: mutação não dispara um segundo GET.
 */

export function caixaLoadWaitsForDayBoard(cashSessionId: string | null | undefined): boolean {
  return Boolean(cashSessionId);
}

export function caixaShouldRefetchDayBoardAfterFullLoad(): boolean {
  return false;
}

export function caixaClosedScreenReady(opts: {
  cashChecked: boolean;
  cashOpen: boolean;
}): boolean {
  return opts.cashChecked && !opts.cashOpen;
}
