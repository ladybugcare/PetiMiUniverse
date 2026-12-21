export type ClinicalOp = {
  op: 'append' | 'replace' | 'clear' | 'add' | 'remove';
  path: string;
  value?: unknown;
};

/**
 * Junta operações pendentes na ordem em que foram feitas.
 * `replace` e `clear` definem o valor final do campo, então substituem
 * as operações anteriores desse mesmo campo. `append`, `add` e `remove`
 * dependem do valor anterior e permanecem na sequência original.
 */
export function mergeClinicalOps(current: ClinicalOp[], incoming: ClinicalOp[]): ClinicalOp[] {
  const next = [...current];
  for (const op of incoming) {
    if (op.op === 'replace' || op.op === 'clear') {
      for (let i = next.length - 1; i >= 0; i -= 1) {
        if (next[i].path === op.path) next.splice(i, 1);
      }
    }
    next.push(op);
  }
  return next;
}

/**
 * Durante o salvamento local, a revisão do servidor sobe 1 quando a gravação
 * desta tela é concluída. Essa diferença não é alteração feita em outro lugar.
 */
export function isOwnSaveRevisionAdvance(
  remoteRevision: number,
  localRevision: number,
  saveInFlight: boolean,
): boolean {
  return saveInFlight && remoteRevision === localRevision + 1;
}
