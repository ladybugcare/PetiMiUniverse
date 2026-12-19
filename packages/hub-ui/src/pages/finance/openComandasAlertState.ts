export type OpenComandasAlertSnapshot = {
  count: number;
  total: number;
};

/** Mantém o último aviso conhecido quando o status do caixa falha ou estoura o tempo. */
export function nextOpenComandasAlertState(
  prev: OpenComandasAlertSnapshot,
  result:
    | { ok: true; count: number; total: number }
    | { ok: false },
): OpenComandasAlertSnapshot {
  if (!result.ok) return prev;
  return {
    count: Number.isFinite(result.count) ? result.count : 0,
    total: Number.isFinite(result.total) ? result.total : 0,
  };
}
