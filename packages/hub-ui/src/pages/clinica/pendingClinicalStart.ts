const STORAGE_KEY = 'hub.pendingClinicalStart';

export type PendingClinicalStart = {
  clinicId: string;
  petId: string;
  returnTo: string;
  appointmentId?: string | null;
};

export function savePendingClinicalStart(pending: PendingClinicalStart): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    /* ignore quota / private mode */
  }
}

export function readPendingClinicalStart(): PendingClinicalStart | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingClinicalStart;
    if (!parsed?.clinicId || !parsed?.petId || !parsed?.returnTo) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingClinicalStart(): void {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function consumePendingClinicalStartForPet(clinicId: string, petId: string | null | undefined): PendingClinicalStart | null {
  const pending = readPendingClinicalStart();
  if (!pending) return null;
  if (pending.clinicId !== clinicId) return null;
  if (petId && pending.petId !== petId) return null;
  clearPendingClinicalStart();
  return pending;
}

export function pendingStartResumePath(pending: PendingClinicalStart): string {
  const url = new URL(pending.returnTo, 'http://local.invalid');
  if (pending.appointmentId) url.searchParams.set('start_appointment_id', pending.appointmentId);
  else url.searchParams.set('resume_start', '1');
  return `${url.pathname}${url.search}`;
}
