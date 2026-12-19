import { describe, expect, it } from 'vitest';
import type { HubHospitalBed, HubHospitalization, HubSurgery } from '../../../api/hubClinicalApi';
import {
  computeOpsCounts,
  filterHospitalizations,
  filterSurgeries,
  hospitalizationHasBed,
  matchesOpsSearch,
} from './cockpitOpsBoard';

const hosp = (partial: Partial<HubHospitalization> & Pick<HubHospitalization, 'id' | 'pet_id'>): HubHospitalization => ({
  status: 'active',
  ...partial,
});

const surg = (partial: Partial<HubSurgery> & Pick<HubSurgery, 'id' | 'pet_id' | 'title' | 'status'>): HubSurgery => ({
  clinic_id: 'c1',
  ...partial,
});

describe('cockpitOpsBoard', () => {
  it('conta internados, sem leito, leitos livres e cirurgias abertas', () => {
    const counts = computeOpsCounts(
      [
        hosp({ id: 'h1', pet_id: 'p1', hub_hospital_bed_id: 'b1' }),
        hosp({ id: 'h2', pet_id: 'p2' }),
      ],
      [
        surg({ id: 's1', pet_id: 'p3', title: 'Castração', status: 'scheduled' }),
        surg({ id: 's2', pet_id: 'p4', title: 'Limpeza', status: 'in_progress' }),
        surg({ id: 's3', pet_id: 'p5', title: 'Antiga', status: 'completed' }),
      ],
      [
        { id: 'b1', code: 'L1', status: 'occupied' } as HubHospitalBed,
        { id: 'b2', code: 'L2', status: 'available' } as HubHospitalBed,
      ],
    );
    expect(counts).toEqual({
      internados: 2,
      semLeito: 1,
      leitosLivres: 1,
      cirurgias: 2,
      emCirurgia: 1,
    });
  });

  it('filtra internações sem leito e busca por tutor', () => {
    const items = [
      hosp({
        id: 'h1',
        pet_id: 'p1',
        hub_hospital_bed_id: 'b1',
        hub_pets: { name: 'Melancia' },
        hub_guardians: { full_name: 'Paula Mendes' },
      }),
      hosp({
        id: 'h2',
        pet_id: 'p2',
        hub_pets: { name: 'Cacau' },
        hub_guardians: { full_name: 'Paula Mendes' },
      }),
    ];
    expect(hospitalizationHasBed(items[0]!)).toBe(true);
    expect(filterHospitalizations(items, 'sem_leito', '').map((i) => i.id)).toEqual(['h2']);
    expect(filterHospitalizations(items, 'tudo', 'cacau').map((i) => i.id)).toEqual(['h2']);
    expect(filterHospitalizations(items, 'cirurgias', '')).toEqual([]);
  });

  it('filtra cirurgias em andamento e ignora encerradas no modo aberto', () => {
    const items = [
      surg({ id: 's1', pet_id: 'p1', title: 'Castração', status: 'scheduled', hub_pets: { name: 'Joca' } }),
      surg({ id: 's2', pet_id: 'p2', title: 'Limpeza', status: 'in_progress', hub_pets: { name: 'Nina' } }),
      surg({ id: 's3', pet_id: 'p3', title: 'Antiga', status: 'completed', hub_pets: { name: 'Thor' } }),
    ];
    expect(filterSurgeries(items, 'tudo', '', { openOnly: true }).map((i) => i.id)).toEqual(['s1', 's2']);
    expect(filterSurgeries(items, 'em_cirurgia', '', { openOnly: true }).map((i) => i.id)).toEqual(['s2']);
    expect(matchesOpsSearch(['Joca', 'Júlio César'], 'julio')).toBe(true);
  });
});
