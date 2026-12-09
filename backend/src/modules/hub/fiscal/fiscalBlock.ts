/**
 * Bloqueio fiscal acionável: a emissão não segue e o usuário recebe o que
 * precisa cadastrar/corrigir. Nunca é resolvido com valor padrão inventado.
 */
export class FiscalBlockedError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly actions: string[];

  constructor(code: string, message: string, actions: string[] = [], httpStatus = 422) {
    super(message);
    this.name = 'FiscalBlockedError';
    this.code = code;
    this.actions = actions;
    this.httpStatus = httpStatus;
  }

  toJSON(): { error: string; code: string; actions: string[] } {
    return { error: this.message, code: this.code, actions: this.actions };
  }
}

export function isFiscalBlockedError(e: unknown): e is FiscalBlockedError {
  return e instanceof FiscalBlockedError;
}
