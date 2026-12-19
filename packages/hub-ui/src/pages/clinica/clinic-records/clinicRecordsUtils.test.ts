import { describe, expect, it } from 'vitest';
import type { HubEncounter } from '../../../api/hubClinicalApi';
import {
  clinicRecordsTabBadge,
  findOpenEncounter,
  listOpenEncounters,
  matchesClinicRecordsPetSearch,
  solicitacaoDedicatedPath,
  solicitacaoExamOrderPath,
  solicitacaoReferralPath,
} from './clinicRecordsUtils';

function enc(partial: Partial<HubEncounter> & Pick<HubEncounter, 'id' | 'status'>): HubEncounter {
  return {
    clinic_id: 'c1',
    unit_id: null,
    pet_id: 'p1',
    guardian_id: null,
    hub_appointment_id: null,
    hub_staff_member_id: null,
    hub_case_id: null,
    encounter_type: 'consultation',
    chief_complaint: null,
    summary_notes: null,
    anamnesis: {},
    physical_exam: {},
    diagnosis: {},
    started_at: null,
    completed_at: null,
    ...partial,
  };
}

describe('findOpenEncounter', () => {
  it('retorna null quando não há aberto', () => {
    expect(
      findOpenEncounter([
        enc({ id: '1', status: 'completed' }),
        enc({ id: '2', status: 'cancelled' }),
      ]),
    ).toBeNull();
  });

  it('prioriza in_progress sobre waiting', () => {
    const found = findOpenEncounter([
      enc({ id: 'w', status: 'waiting', started_at: '2026-03-01T12:00:00.000Z' }),
      enc({ id: 'p', status: 'in_progress', started_at: '2026-02-01T12:00:00.000Z' }),
    ]);
    expect(found?.id).toBe('p');
  });

  it('entre iguais, pega o mais recente', () => {
    const found = findOpenEncounter([
      enc({ id: 'old', status: 'in_progress', started_at: '2026-01-01T12:00:00.000Z' }),
      enc({ id: 'new', status: 'in_progress', started_at: '2026-02-01T12:00:00.000Z' }),
    ]);
    expect(found?.id).toBe('new');
  });
});

describe('listOpenEncounters', () => {
  it('retorna todos os abertos ordenados', () => {
    const list = listOpenEncounters([
      enc({ id: 'done', status: 'completed' }),
      enc({ id: 'w', status: 'waiting', started_at: '2026-03-01T12:00:00.000Z' }),
      enc({ id: 'p', status: 'in_progress', started_at: '2026-02-01T12:00:00.000Z' }),
    ]);
    expect(list.map((e) => e.id)).toEqual(['p', 'w']);
  });

  it('retorna vazio quando não há aberto', () => {
    expect(listOpenEncounters([enc({ id: '1', status: 'cancelled' })])).toEqual([]);
  });
});

describe('matchesClinicRecordsPetSearch', () => {
  const pet = {
    name: 'Cacau',
    species: 'Cão',
    primary_guardian: { guardian_name: 'Júlio César' },
  };

  it('encontra pet, tutor ou espécie sem depender de acento', () => {
    expect(matchesClinicRecordsPetSearch(pet, 'julio')).toBe(true);
    expect(matchesClinicRecordsPetSearch(pet, 'CAO')).toBe(true);
    expect(matchesClinicRecordsPetSearch(pet, 'cacau')).toBe(true);
    expect(matchesClinicRecordsPetSearch(pet, 'melancia')).toBe(false);
  });

  it('sem busca, qualquer pet entra', () => {
    expect(matchesClinicRecordsPetSearch(pet, '   ')).toBe(true);
  });
});

describe('clinicRecordsTabBadge', () => {
  it('esconde zero e mostra contagem positiva', () => {
    expect(clinicRecordsTabBadge(0)).toBeNull();
    expect(clinicRecordsTabBadge(3)).toBe(3);
  });
});

describe('solicitacaoDedicatedPath', () => {
  it('monta rota de exame', () => {
    expect(solicitacaoExamOrderPath('pet-1', 'enc-1')).toBe(
      '/hub/clinica/exames/nova?petId=pet-1&encounterId=enc-1',
    );
    expect(solicitacaoDedicatedPath('exam', 'pet-1', 'enc-1')).toBe(
      '/hub/clinica/exames/nova?petId=pet-1&encounterId=enc-1',
    );
  });

  it('monta rota de encaminhamento', () => {
    expect(solicitacaoReferralPath('pet-1', 'enc-1')).toBe(
      '/hub/clinica/encaminhamentos/nova?petId=pet-1&encounterId=enc-1',
    );
    expect(solicitacaoDedicatedPath('referral', 'pet-1', 'enc-1')).toBe(
      '/hub/clinica/encaminhamentos/nova?petId=pet-1&encounterId=enc-1',
    );
  });
});
