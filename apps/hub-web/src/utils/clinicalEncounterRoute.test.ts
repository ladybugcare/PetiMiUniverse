import { describe, expect, it } from 'vitest';
import { isClinicalEncounterPage } from './clinicalEncounterRoute';

describe('isClinicalEncounterPage', () => {
  it('reconhece a tela de um atendimento clínico', () => {
    expect(isClinicalEncounterPage('/hub/clinica/atendimentos/1ae773e1-7432-4e17-9a48-b4011602af5b')).toBe(true);
    expect(isClinicalEncounterPage('/hub/clinica/atendimentos/1ae773e1-7432-4e17-9a48-b4011602af5b/')).toBe(true);
  });

  it('mantém os avisos nas demais telas', () => {
    expect(isClinicalEncounterPage('/hub/clinica/atendimentos')).toBe(false);
    expect(isClinicalEncounterPage('/hub/clinica')).toBe(false);
    expect(isClinicalEncounterPage('/hub/clinica/casos/1ae773e1-7432-4e17-9a48-b4011602af5b')).toBe(false);
    expect(isClinicalEncounterPage('/hub/dashboard')).toBe(false);
  });
});
