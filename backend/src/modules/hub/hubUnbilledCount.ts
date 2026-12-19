/**
 * Coalesce da contagem de não faturados.
 * Sidebar, caixa, financeiro e dashboard pedem o mesmo número ao mesmo tempo.
 */

const inflight = new Map<string, Promise<number>>();

export function unbilledCountCacheKey(clinicId: string, unitId?: string): string {
  return `${clinicId}:${unitId ?? ''}`;
}

export async function coalesceUnbilledCount(
  key: string,
  factory: () => Promise<number>,
): Promise<number> {
  const existing = inflight.get(key);
  if (existing) return existing;
  const pending = factory().finally(() => {
    if (inflight.get(key) === pending) inflight.delete(key);
  });
  inflight.set(key, pending);
  return pending;
}

/** Só para testes: limpa promises em voo. */
export function resetUnbilledCountInflightForTests(): void {
  inflight.clear();
}
