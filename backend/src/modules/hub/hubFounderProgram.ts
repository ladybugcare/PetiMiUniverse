/**
 * Participação no Programa Parceiros Fundadores — identidade persistente.
 * Não confundir com is_beta (limites ilimitados) nem com access_grant_origin vigente.
 */

export type FounderProgramSubject = {
  is_beta?: boolean | null;
  status?: string | null;
  access_grant_origin?: string | null;
  access_grant_conditions?: Record<string, unknown> | null;
};

export function isFounderProgramMember(sub: FounderProgramSubject | null | undefined): boolean {
  if (!sub) return false;
  const conditions = (sub.access_grant_conditions || {}) as Record<string, unknown>;
  if (conditions.founder_program_member === true) return true;
  if (sub.is_beta || sub.status === 'beta') return true;
  if (sub.access_grant_origin === 'founder_beta') return true;
  const history = Array.isArray(conditions.origin_history) ? conditions.origin_history : [];
  return history.some((h) => {
    if (!h || typeof h !== 'object') return false;
    return String((h as { origin?: string }).origin || '').toLowerCase() === 'founder_beta';
  });
}

/** Garante a marca imutável no JSON de conditions (idempotente). */
export function withFounderProgramMember(
  conditions: Record<string, unknown> | null | undefined,
  member = true,
): Record<string, unknown> {
  const base = { ...(conditions || {}) };
  if (member) base.founder_program_member = true;
  return base;
}
