import { describe, expect, it } from 'vitest';
import { isOwnSaveRevisionAdvance, mergeClinicalOps, type ClinicalOp } from './clinicalOpsQueue';

describe('mergeClinicalOps', () => {
  it('mantém o texto digitado depois de apagar e escrever de novo o mesmo campo', () => {
    let ops: ClinicalOp[] = [];
    ops = mergeClinicalOps(ops, [{ op: 'replace', path: 'chief_complaint', value: 'vômito' }]);
    ops = mergeClinicalOps(ops, [{ op: 'clear', path: 'chief_complaint' }]);
    ops = mergeClinicalOps(ops, [{ op: 'replace', path: 'chief_complaint', value: 'diarreia' }]);

    expect(ops).toEqual([{ op: 'replace', path: 'chief_complaint', value: 'diarreia' }]);
  });

  it('mantém a limpeza quando ela é a última alteração do campo', () => {
    let ops: ClinicalOp[] = [];
    ops = mergeClinicalOps(ops, [{ op: 'replace', path: 'summary_notes', value: 'retorno' }]);
    ops = mergeClinicalOps(ops, [{ op: 'clear', path: 'summary_notes' }]);

    expect(ops).toEqual([{ op: 'clear', path: 'summary_notes' }]);
  });

  it('preserva a ordem das alterações de campos diferentes', () => {
    let ops: ClinicalOp[] = [];
    ops = mergeClinicalOps(ops, [{ op: 'replace', path: 'chief_complaint', value: 'tosse' }]);
    ops = mergeClinicalOps(ops, [{ op: 'replace', path: 'anamnesis.history', value: 'há dois dias' }]);
    ops = mergeClinicalOps(ops, [{ op: 'replace', path: 'chief_complaint', value: 'tosse seca' }]);

    expect(ops).toEqual([
      { op: 'replace', path: 'anamnesis.history', value: 'há dois dias' },
      { op: 'replace', path: 'chief_complaint', value: 'tosse seca' },
    ]);
  });

  it('preserva append, add e remove na ordem em que ocorreram', () => {
    const ops = mergeClinicalOps(
      [
        { op: 'append', path: 'anamnesis.history', value: 'primeiro' },
        { op: 'add', path: 'anamnesis.diet_types', value: ['racao_seca'] },
      ],
      [
        { op: 'append', path: 'anamnesis.history', value: 'segundo' },
        { op: 'remove', path: 'anamnesis.diet_types', value: ['racao_seca'] },
      ],
    );

    expect(ops).toEqual([
      { op: 'append', path: 'anamnesis.history', value: 'primeiro' },
      { op: 'add', path: 'anamnesis.diet_types', value: ['racao_seca'] },
      { op: 'append', path: 'anamnesis.history', value: 'segundo' },
      { op: 'remove', path: 'anamnesis.diet_types', value: ['racao_seca'] },
    ]);
  });

  it('mantém append feito depois de replace, porque ele complementa o valor novo', () => {
    const ops = mergeClinicalOps(
      [{ op: 'replace', path: 'anamnesis.history', value: 'início' }],
      [{ op: 'append', path: 'anamnesis.history', value: 'continuação' }],
    );

    expect(ops).toEqual([
      { op: 'replace', path: 'anamnesis.history', value: 'início' },
      { op: 'append', path: 'anamnesis.history', value: 'continuação' },
    ]);
  });

  it('ao repetir uma gravação que falhou, a alteração mais nova do mesmo campo prevalece', () => {
    const failed: ClinicalOp[] = [{ op: 'replace', path: 'diagnosis.conclusion', value: 'otite' }];
    const newer: ClinicalOp[] = [{ op: 'clear', path: 'diagnosis.conclusion' }];

    expect(mergeClinicalOps(failed, newer)).toEqual([{ op: 'clear', path: 'diagnosis.conclusion' }]);
  });
});

describe('isOwnSaveRevisionAdvance', () => {
  it('reconhece o avanço de uma revisão causado pelo salvamento desta tela', () => {
    expect(isOwnSaveRevisionAdvance(4, 3, true)).toBe(true);
  });

  it('não trata como salvamento local uma revisão que mudou sem gravação em andamento', () => {
    expect(isOwnSaveRevisionAdvance(4, 3, false)).toBe(false);
  });

  it('não ignora avanço maior que uma revisão, que indica outra alteração', () => {
    expect(isOwnSaveRevisionAdvance(5, 3, true)).toBe(false);
  });
});
