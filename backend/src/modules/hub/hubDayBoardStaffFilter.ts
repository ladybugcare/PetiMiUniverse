/**
 * Filtro de profissional na fila do dia (day-board).
 *
 * Sem responsável = fila compartilhada: aparece para qualquer vet filtrado.
 * Com responsável = só na fila daquele profissional.
 * `__na__` = somente itens sem profissional (filtro explícito da Agenda/Clínica).
 */

/** Expressão PostgREST `.or(...)` — meus + sem responsável. */
export function dayBoardAssignedOrUnclaimedStaffOrFilter(staffId: string): string {
  return `hub_staff_member_id.eq.${staffId},hub_staff_member_id.is.null`;
}

export function matchesDayBoardStaffFilter(
  itemStaffId: string | null | undefined,
  filterStaffId: string | null | undefined,
): boolean {
  if (!filterStaffId) return true;
  if (filterStaffId === '__na__') return itemStaffId == null;
  return itemStaffId == null || itemStaffId === filterStaffId;
}
