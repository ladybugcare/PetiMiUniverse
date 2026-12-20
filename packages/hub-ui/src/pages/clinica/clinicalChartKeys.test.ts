import { describe, expect, it } from 'vitest';
import { unknownClinicalChartKeys } from './clinicalChartKeys';

describe('unknownClinicalChartKeys', () => {
  it('ignora os campos que o formulário lê', () => {
    expect(
      unknownClinicalChartKeys({
        anamnesis: { behavior_today: ['sociavel'], diet_types: ['racao_seca'] },
        physical_exam: { heart_rate: 120, mucosa: 'rosada' },
        diagnosis: { suspicions: 'gastrite' },
      }),
    ).toEqual([]);
  });

  it('lista chave inventada que a tela não mostra', () => {
    expect(
      unknownClinicalChartKeys({
        anamnesis: { behavior: 'notas', behavior_notes: 'irritado', pain_level: 'leve' },
        physical_exam: { heart_rate_bpm: 120 },
        diagnosis: { hypotheses: 'gastrite' },
      }),
    ).toEqual([
      { path: 'anamnesis.behavior_notes', value: 'irritado' },
      { path: 'anamnesis.pain_level', value: 'leve' },
      { path: 'physical_exam.heart_rate_bpm', value: '120' },
      { path: 'diagnosis.hypotheses', value: 'gastrite' },
    ]);
  });
});
