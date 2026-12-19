/** Persistência do fechamento do banner «Séries a renovar» na agenda. */

export const SERIES_ENDING_DISMISS_STORAGE_PREFIX = 'hub:agenda:series-ending-dismissed:';

export type SeriesEndingDismissRecord = {
  date: string;
  seriesIds: string[];
};

function storageKey(clinicId: string): string {
  return `${SERIES_ENDING_DISMISS_STORAGE_PREFIX}${clinicId}`;
}

export function loadSeriesEndingDismiss(
  clinicId: string,
  todayYmd: string,
): SeriesEndingDismissRecord | null {
  if (!clinicId) return null;
  try {
    const raw = localStorage.getItem(storageKey(clinicId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SeriesEndingDismissRecord>;
    if (parsed.date !== todayYmd) return null;
    if (!Array.isArray(parsed.seriesIds)) return null;
    return {
      date: todayYmd,
      seriesIds: parsed.seriesIds.filter((id): id is string => typeof id === 'string' && id.length > 0),
    };
  } catch {
    return null;
  }
}

export function saveSeriesEndingDismiss(
  clinicId: string,
  todayYmd: string,
  seriesIds: string[],
): void {
  if (!clinicId) return;
  try {
    const rec: SeriesEndingDismissRecord = {
      date: todayYmd,
      seriesIds: [...new Set(seriesIds.filter(Boolean))],
    };
    localStorage.setItem(storageKey(clinicId), JSON.stringify(rec));
  } catch {
    /* ignore quota / private mode */
  }
}

export function clearSeriesEndingDismiss(clinicId: string): void {
  if (!clinicId) return;
  try {
    localStorage.removeItem(storageKey(clinicId));
  } catch {
    /* ignore */
  }
}

/** Mostra o banner se houver série nova em relação ao conjunto fechado hoje. */
export function shouldShowSeriesEndingBanner(
  seriesIds: string[],
  dismissedIds: string[],
): boolean {
  if (seriesIds.length === 0) return false;
  if (dismissedIds.length === 0) return true;
  const dismissed = new Set(dismissedIds);
  return seriesIds.some((id) => !dismissed.has(id));
}
