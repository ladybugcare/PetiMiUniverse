import type { HubHospitalBed, HubHospitalization, HubSurgery } from '../../../api/hubClinicalApi';

export type CockpitOpsFilter = 'tudo' | 'internados' | 'sem_leito' | 'cirurgias' | 'em_cirurgia';

export type CockpitOpsCounts = {
  internados: number;
  semLeito: number;
  leitosLivres: number;
  cirurgias: number;
  emCirurgia: number;
};

function normalizeOpsSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
}

export function matchesOpsSearch(
  parts: Array<string | null | undefined>,
  rawQuery: string,
): boolean {
  const q = normalizeOpsSearch(rawQuery.trim());
  if (!q) return true;
  return normalizeOpsSearch(parts.filter(Boolean).join(' ')).includes(q);
}

export function hospitalizationHasBed(item: HubHospitalization): boolean {
  return Boolean(item.hub_hospital_bed_id || item.hub_hospital_beds?.code || item.hub_hospital_beds?.label);
}

export function isOpenSurgery(item: HubSurgery): boolean {
  return item.status === 'scheduled' || item.status === 'in_progress';
}

export function computeOpsCounts(
  hospitalizations: HubHospitalization[],
  surgeries: HubSurgery[],
  beds: HubHospitalBed[],
): CockpitOpsCounts {
  const openSurgeries = surgeries.filter(isOpenSurgery);
  return {
    internados: hospitalizations.length,
    semLeito: hospitalizations.filter((item) => !hospitalizationHasBed(item)).length,
    leitosLivres: beds.filter((bed) => String(bed.status || 'available') === 'available').length,
    cirurgias: openSurgeries.length,
    emCirurgia: openSurgeries.filter((item) => item.status === 'in_progress').length,
  };
}

export function filterHospitalizations(
  items: HubHospitalization[],
  filter: CockpitOpsFilter,
  search: string,
): HubHospitalization[] {
  if (filter === 'cirurgias' || filter === 'em_cirurgia') return [];
  return items.filter((item) => {
    if (filter === 'sem_leito' && hospitalizationHasBed(item)) return false;
    return matchesOpsSearch(
      [item.hub_pets?.name, item.hub_guardians?.full_name, item.reason, item.hub_hospital_beds?.label, item.hub_hospital_beds?.code],
      search,
    );
  });
}

export function filterSurgeries(
  items: HubSurgery[],
  filter: CockpitOpsFilter,
  search: string,
  opts?: { openOnly?: boolean },
): HubSurgery[] {
  if (filter === 'internados' || filter === 'sem_leito') return [];
  const base = opts?.openOnly ? items.filter(isOpenSurgery) : items;
  return base.filter((item) => {
    if (filter === 'em_cirurgia' && item.status !== 'in_progress') return false;
    return matchesOpsSearch(
      [item.hub_pets?.name, item.hub_guardians?.full_name, item.title, item.hub_clinical_cases?.title],
      search,
    );
  });
}

export function cockpitOpsFilterLabel(filter: CockpitOpsFilter): string | null {
  if (filter === 'internados') return 'internados';
  if (filter === 'sem_leito') return 'internados sem leito';
  if (filter === 'cirurgias') return 'cirurgias abertas';
  if (filter === 'em_cirurgia') return 'cirurgias em andamento';
  return null;
}
