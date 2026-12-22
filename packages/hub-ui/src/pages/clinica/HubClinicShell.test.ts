import { describe, expect, it } from 'vitest';
import { isClinicalEncounterDetailPath } from './HubClinicShell';

describe('isClinicalEncounterDetailPath', () => {
  it('identifica a tela de um atendimento, onde as abas da Clínica ficam ocultas', () => {
    expect(isClinicalEncounterDetailPath('/hub/clinica/atendimentos/1ae773e1-7432-4e17-9a48-b4011602af5b')).toBe(true);
    expect(isClinicalEncounterDetailPath('/hub/clinica/atendimentos/1ae773e1-7432-4e17-9a48-b4011602af5b/')).toBe(true);
  });

  it('mantém as abas nas listas e nas demais telas da Clínica', () => {
    expect(isClinicalEncounterDetailPath('/hub/clinica')).toBe(false);
    expect(isClinicalEncounterDetailPath('/hub/clinica/atendimentos')).toBe(false);
    expect(isClinicalEncounterDetailPath('/hub/clinica/prontuarios')).toBe(false);
    expect(isClinicalEncounterDetailPath('/hub/clinica/casos/1ae773e1-7432-4e17-9a48-b4011602af5b')).toBe(false);
  });
});
