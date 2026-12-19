import {
  expandBoardingAppointmentOriginKeys,
} from './boardingOriginKeys';
import {
  expandGroomingAppointmentOriginKeys,
} from './groomingOriginKeys';

/**
 * Banho e hotel podem estar cobrados pelo agendamento (ou o inverso).
 * As duas expansões partem do mesmo conjunto e não dependem uma da outra.
 */
export async function expandAppointmentAliasKeys(
  clinicId: string,
  keys: Set<string>,
): Promise<Set<string>> {
  if (!keys.size) return keys;
  const [boarding, grooming] = await Promise.all([
    expandBoardingAppointmentOriginKeys(clinicId, new Set(keys)),
    expandGroomingAppointmentOriginKeys(clinicId, new Set(keys)),
  ]);
  return new Set([...boarding, ...grooming]);
}

export function mergeOriginKeySets(...sets: Array<Iterable<string>>): Set<string> {
  const merged = new Set<string>();
  for (const set of sets) {
    for (const key of set) merged.add(key);
  }
  return merged;
}
