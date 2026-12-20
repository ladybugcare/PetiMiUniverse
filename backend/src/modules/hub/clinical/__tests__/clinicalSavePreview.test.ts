import { buildClinicalSavePreview } from '../clinicalSavePreview';

describe('buildClinicalSavePreview', () => {
  it('descreve complementação e substituição em português', () => {
    const preview = buildClinicalSavePreview({
      operations: [
        { op: 'append', path: 'anamnesis.history', value: 'também teve diarreia' },
        { op: 'replace', path: 'physical_exam.temperature_c', value: 39.1 },
      ],
      diff: [
        { path: 'anamnesis.history', before: 'vômito', after: 'vômito\ntambém teve diarreia' },
        { path: 'physical_exam.temperature_c', before: 38.5, after: 39.1 },
      ],
    });
    expect(preview.text).toMatch(/Complementar História/);
    expect(preview.text).toMatch(/Substituir Temperatura/);
    expect(preview.text).toMatch(/Campos que não aparecem aqui permanecem como estão/);
    expect(preview.text).not.toMatch(/\{/);
  });

  it('mostra o chip de comportamento com o rótulo do Hub', () => {
    const preview = buildClinicalSavePreview({
      operations: [{ op: 'replace', path: 'anamnesis.behavior', value: 'Sociável / tranquilo' }],
      diff: [{ path: 'anamnesis.behavior_today', before: [], after: ['sociavel'] }],
    });
    expect(preview.text).toMatch(/Comportamento nesta consulta/);
    expect(preview.text).toMatch(/Sociável \/ tranquilo/);
    expect(preview.text).not.toMatch(/sociavel_tranquilo/);
  });
});
