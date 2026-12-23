/**
 * Identidade operacional da execução cobrável (Fase 1A).
 *
 * Catálogo: hub_service_type_id
 * Execução da agenda: hub_appointment_services.id
 * Execução clínica: hub_encounter_services.id / hub_surgery_services.id
 * Representação na comanda: (origin_type, origin_id)
 * Adoção agenda → clínica: hub_appointment_service_id
 *
 * Duas linhas do mesmo tipo são execuções distintas, salvo adoção explícita
 * da mesma linha da agenda ou pareamento histórico 1:1 não ambíguo.
 */

export type AppointmentComandaLine = {
  origin_type?: string | null;
  origin_id?: string | null;
  hub_service_type_id?: string | null;
  pet_id?: string | null;
};

export type ClinicalExecutionLine = {
  id: string;
  hub_service_type_id: string | null;
  hub_appointment_service_id: string | null;
};

function typePetKey(typeId: string | null | undefined, petId: string | null | undefined): string {
  return `${typeId ?? ''}::${petId ?? ''}`;
}

/**
 * IDs de linhas da agenda que a representação clínica substitui.
 * 1. Adoção explícita por hub_appointment_service_id.
 * 2. Histórico sem vínculo: só quando resta exatamente uma linha da agenda e
 *    exatamente uma execução clínica sem vínculo para o mesmo tipo e pet.
 * Pareamento ambíguo não associa automaticamente.
 */
export function resolveAdoptedAppointmentServiceIds(opts: {
  items: AppointmentComandaLine[];
  clinicalLines: ClinicalExecutionLine[];
  clinicalPetId: string | null;
}): Set<string> {
  const adopted = new Set<string>();
  for (const line of opts.clinicalLines) {
    if (line.hub_appointment_service_id) adopted.add(line.hub_appointment_service_id);
  }

  const unmatchedAppointmentByKey = new Map<string, string[]>();
  for (const item of opts.items) {
    if (item.origin_type !== 'appointment_service' || !item.origin_id) continue;
    if (adopted.has(item.origin_id)) continue;
    const typeId = item.hub_service_type_id ?? null;
    if (!typeId) continue;
    const petId = item.pet_id ?? opts.clinicalPetId;
    if (opts.clinicalPetId && item.pet_id && item.pet_id !== opts.clinicalPetId) continue;
    const key = typePetKey(typeId, petId);
    const list = unmatchedAppointmentByKey.get(key) ?? [];
    list.push(item.origin_id);
    unmatchedAppointmentByKey.set(key, list);
  }

  const unlinkedClinicalByType = new Map<string, number>();
  for (const line of opts.clinicalLines) {
    if (line.hub_appointment_service_id) continue;
    const typeId = line.hub_service_type_id;
    if (!typeId) continue;
    unlinkedClinicalByType.set(typeId, (unlinkedClinicalByType.get(typeId) ?? 0) + 1);
  }

  for (const [key, appointmentIds] of unmatchedAppointmentByKey) {
    const typeId = key.split('::')[0] ?? '';
    if (appointmentIds.length !== 1) continue;
    if ((unlinkedClinicalByType.get(typeId) ?? 0) !== 1) continue;
    adopted.add(appointmentIds[0]!);
  }

  return adopted;
}

export type AmbiguousUnlinkedGroup = {
  typeId: string;
  petId: string | null;
  appointmentOriginIds: string[];
  clinicalIds: string[];
};

/**
 * Grupos em que há linha da agenda sem adoção e linha clínica sem vínculo,
 * e o pareamento não é 1:1. Não associa; só sinaliza ambiguidade localizada.
 */
export function findAmbiguousUnlinkedGroups(opts: {
  items: AppointmentComandaLine[];
  clinicalLines: ClinicalExecutionLine[];
  clinicalPetId: string | null;
}): AmbiguousUnlinkedGroup[] {
  const adopted = resolveAdoptedAppointmentServiceIds(opts);
  const appointmentByKey = new Map<string, string[]>();
  for (const item of opts.items) {
    if (item.origin_type !== 'appointment_service' || !item.origin_id) continue;
    if (adopted.has(item.origin_id)) continue;
    const typeId = item.hub_service_type_id ?? null;
    if (!typeId) continue;
    const petId = item.pet_id ?? opts.clinicalPetId;
    if (opts.clinicalPetId && item.pet_id && item.pet_id !== opts.clinicalPetId) continue;
    const key = typePetKey(typeId, petId);
    const list = appointmentByKey.get(key) ?? [];
    list.push(item.origin_id);
    appointmentByKey.set(key, list);
  }

  const clinicalByType = new Map<string, string[]>();
  for (const line of opts.clinicalLines) {
    if (line.hub_appointment_service_id) continue;
    const typeId = line.hub_service_type_id;
    if (!typeId) continue;
    const list = clinicalByType.get(typeId) ?? [];
    list.push(line.id);
    clinicalByType.set(typeId, list);
  }

  const groups: AmbiguousUnlinkedGroup[] = [];
  for (const [key, appointmentOriginIds] of appointmentByKey) {
    const [typeId, petRaw] = key.split('::');
    const clinicalIds = clinicalByType.get(typeId ?? '') ?? [];
    if (appointmentOriginIds.length === 0 || clinicalIds.length === 0) continue;
    if (appointmentOriginIds.length === 1 && clinicalIds.length === 1) continue;
    groups.push({
      typeId: typeId ?? '',
      petId: petRaw ? petRaw : null,
      appointmentOriginIds,
      clinicalIds,
    });
  }
  return groups;
}

export function ambiguousUnlinkedClinicalIds(groups: AmbiguousUnlinkedGroup[]): Set<string> {
  return new Set(groups.flatMap((g) => g.clinicalIds));
}

export type InvoicedClinicalCoverageLine = {
  origin_type?: string | null;
  origin_id?: string | null;
  hub_service_type_id?: string | null;
  pet_id?: string | null;
};

export type ClinicalAdoptionLookup = {
  id: string;
  hub_service_type_id: string | null;
  hub_appointment_service_id: string | null;
};

/**
 * Impede nova cobrança de espelho da agenda quando já existe linha clínica
 * faturada sem vínculo no mesmo tipo/pet. Não pareia IDs; só bloqueia
 * cobrança adicional não confirmada. Não remove a linha clínica faturada.
 */
export function appointmentOriginIdsBlockedByInvoicedUnlinkedClinical(opts: {
  desiredAppointmentLines: AppointmentComandaLine[];
  invoicedItems: InvoicedClinicalCoverageLine[];
  clinicalLines: ClinicalAdoptionLookup[];
  clinicalPetId: string | null;
}): Set<string> {
  const clinicalById = new Map(opts.clinicalLines.map((line) => [line.id, line]));
  const blockedKeys = new Set<string>();
  for (const item of opts.invoicedItems) {
    const ot = item.origin_type ?? '';
    if (ot !== 'encounter_service' && ot !== 'surgery_service') continue;
    const oid = item.origin_id;
    if (!oid) continue;
    const clinical = clinicalById.get(oid);
    if (!clinical || clinical.hub_appointment_service_id) continue;
    const typeId = clinical.hub_service_type_id ?? item.hub_service_type_id ?? null;
    if (!typeId) continue;
    blockedKeys.add(typePetKey(typeId, item.pet_id ?? opts.clinicalPetId));
  }

  const blocked = new Set<string>();
  if (blockedKeys.size === 0) return blocked;
  for (const item of opts.desiredAppointmentLines) {
    if (item.origin_type !== 'appointment_service' || !item.origin_id) continue;
    const typeId = item.hub_service_type_id ?? null;
    if (!typeId) continue;
    const key = typePetKey(typeId, item.pet_id ?? opts.clinicalPetId);
    if (blockedKeys.has(key)) blocked.add(item.origin_id);
  }
  return blocked;
}

/** Mesma quantidade e mesmo tipo em cada order_index: a execução da agenda permanece. */
export function appointmentServicesShareExecutionShape(
  existing: Array<{ order_index: number; hub_service_type_id: string }>,
  next: Array<{ order_index: number; hub_service_type_id: string }>,
): boolean {
  if (existing.length === 0 || existing.length !== next.length) return false;
  const left = [...existing].sort((a, b) => a.order_index - b.order_index);
  const right = [...next].sort((a, b) => a.order_index - b.order_index);
  return left.every(
    (row, i) =>
      row.order_index === right[i]!.order_index && row.hub_service_type_id === right[i]!.hub_service_type_id,
  );
}

/** Tentativas de adoção após corrida no unique parcial da linha da agenda. */
export const APPOINTMENT_ADOPTION_MAX_ATTEMPTS = 5;

export function isAppointmentServiceUniqueViolation(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = String(error.message ?? '');
  return (
    error.code === '23505' ||
    msg.includes('uniq_hub_encounter_services_appt_svc') ||
    msg.includes('uniq_hub_surgery_services_appt_svc')
  );
}

export function shouldRetryAppointmentAdoption(
  error: { code?: string; message?: string } | null | undefined,
  attemptedAppointmentServiceId: string | null,
): boolean {
  return Boolean(attemptedAppointmentServiceId) && isAppointmentServiceUniqueViolation(error);
}
