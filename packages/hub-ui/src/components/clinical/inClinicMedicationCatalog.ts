/** Regras de catálogo para medicação aplicada na consulta. */

export function isInternalSalePurpose(purpose: string | null | undefined): boolean {
  return String(purpose ?? '')
    .trim()
    .toUpperCase() === 'INTERNAL';
}

export function filterMedicationItemsForInClinic<
  T extends { active?: boolean | null; sale_purpose?: string | null },
>(items: T[]): T[] {
  return items.filter((it) => it.active !== false && !isInternalSalePurpose(it.sale_purpose));
}

export function filterEncounterApplicationServices<
  T extends { active?: boolean | null; is_encounter_application?: boolean | null },
>(services: T[]): T[] {
  return services.filter((s) => s.active && Boolean(s.is_encounter_application));
}

/** Serviços realizados: dual ou só-comanda; exclui taxas só-Medicação. */
export function isListedInEncounterServices(s: {
  is_encounter_application?: boolean | null;
  list_in_encounter_services?: boolean | null;
}): boolean {
  if (s.list_in_encounter_services == null) {
    return !Boolean(s.is_encounter_application);
  }
  return Boolean(s.list_in_encounter_services);
}

export function filterListInEncounterServices<
  T extends {
    is_encounter_application?: boolean | null;
    list_in_encounter_services?: boolean | null;
  },
>(services: T[]): T[] {
  return services.filter(isListedInEncounterServices);
}
