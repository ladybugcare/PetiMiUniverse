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
