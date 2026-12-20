import { applyClinicalOperations, operationsFromLegacyPatch } from '../clinicalOperations';
import { assertEncounterUnitAccess } from '../encounterClinicalWriteService';

const base = {
  chief_complaint: 'vômito',
  summary_notes: null,
  anamnesis: { history: 'começou ontem', diet_types: ['racao_seca'] },
  physical_exam: { temperature_c: 38.5 },
  diagnosis: { suspicions: 'gastrite' },
};

describe('applyClinicalOperations', () => {
  it('append não apaga o texto anterior', () => {
    const result = applyClinicalOperations(base, [
      { op: 'append', path: 'anamnesis.history', value: 'teve diarreia' },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.document.anamnesis.history).toBe('começou ontem\nteve diarreia');
      expect(result.document.physical_exam.temperature_c).toBe(38.5);
    }
  });

  it('replace corrige um campo sem apagar os demais', () => {
    const result = applyClinicalOperations(base, [
      { op: 'replace', path: 'physical_exam.temperature_c', value: 39.1 },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.document.physical_exam.temperature_c).toBe(39.1);
      expect(result.document.anamnesis.history).toBe('começou ontem');
    }
  });

  it('clear explícito limpa só o campo pedido', () => {
    const result = applyClinicalOperations(base, [{ op: 'clear', path: 'anamnesis.history' }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.document.anamnesis.history).toBeNull();
      expect(result.document.anamnesis.diet_types).toEqual(['racao_seca']);
    }
  });

  it('add e remove em lista', () => {
    const added = applyClinicalOperations(base, [
      { op: 'add', path: 'anamnesis.diet_types', value: ['inapetente'] },
    ]);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    expect(added.document.anamnesis.diet_types).toEqual(['racao_seca', 'inapetente']);
    const removed = applyClinicalOperations(added.document, [
      { op: 'remove', path: 'anamnesis.diet_types', value: ['racao_seca'] },
    ]);
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.document.anamnesis.diet_types).toEqual(['inapetente']);
  });

  it('rejeita CID pelo assistente', () => {
    const result = applyClinicalOperations(
      base,
      [{ op: 'replace', path: 'diagnosis.cid_code', value: 'A00' }],
      { source: 'chatgpt' },
    );
    expect(result.ok).toBe(false);
  });

  it('assistente marca chip de comportamento no campo que o Hub lê', () => {
    const result = applyClinicalOperations(
      base,
      [{ op: 'replace', path: 'anamnesis.behavior', value: 'sociavel_tranquilo' }],
      { source: 'chatgpt' },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.document.anamnesis.behavior_today).toEqual(['sociavel']);
      expect(result.document.anamnesis.behavior).toBeUndefined();
    }
  });

  it('assistente converte rótulo e alias para a chave do Hub', () => {
    const result = applyClinicalOperations(
      base,
      [
        { op: 'replace', path: 'anamnesis.behavior_today', value: 'Sociável / tranquilo' },
        { op: 'replace', path: 'anamnesis.pain_level', value: 'leve' },
        { op: 'replace', path: 'physical_exam.heart_rate_bpm', value: '120 bpm' },
        { op: 'replace', path: 'physical_exam.capillary_refill_time', value: '< 2 s' },
        { op: 'add', path: 'anamnesis.diet_types', value: 'Ração úmida' },
      ],
      { source: 'chatgpt' },
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.document.anamnesis.behavior_today).toEqual(['sociavel']);
      expect(result.document.anamnesis.pain).toBe('mild');
      expect(result.document.physical_exam.heart_rate).toBe(120);
      expect(result.document.physical_exam.crt).toBe('lt2');
      expect(result.document.anamnesis.diet_types).toEqual(['racao_seca', 'racao_umida']);
    }
  });

  it('assistente não grava campo inventado', () => {
    const invented = applyClinicalOperations(
      base,
      [{ op: 'replace', path: 'anamnesis.chief_complaint_details', value: 'desde ontem' }],
      { source: 'chatgpt' },
    );
    expect(invented.ok).toBe(true);
    if (invented.ok) expect(invented.document.anamnesis.chief_complaint_detail).toBe('desde ontem');

    const unknown = applyClinicalOperations(
      base,
      [{ op: 'replace', path: 'anamnesis.campo_inventado', value: 'x' }],
      { source: 'chatgpt' },
    );
    expect(unknown.ok).toBe(false);
  });

  it('Hub continua podendo gravar chave estrutural fora do catálogo do assistente', () => {
    const result = applyClinicalOperations(base, [
      { op: 'replace', path: 'anamnesis.campo_legado', value: 'fica' },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.document.anamnesis.campo_legado).toBe('fica');
  });

  it('patch legado vira replace só das chaves presentes', () => {
    const ops = operationsFromLegacyPatch({ anamnesis: { history: 'novo' } });
    expect(ops).toEqual([{ op: 'replace', path: 'anamnesis.history', value: 'novo' }]);
  });
});

describe('assertEncounterUnitAccess', () => {
  it('bloqueia unidade nula e outra unidade', () => {
    expect(
      assertEncounterUnitAccess({ encounterUnitId: null, connectionUnitId: 'u1', mode: 'write' }).ok,
    ).toBe(false);
    expect(
      assertEncounterUnitAccess({ encounterUnitId: 'u2', connectionUnitId: 'u1', mode: 'read' }).ok,
    ).toBe(false);
    expect(
      assertEncounterUnitAccess({ encounterUnitId: 'u1', connectionUnitId: 'u1', mode: 'write' }).ok,
    ).toBe(true);
  });
});
