import { describe, expect, it } from 'vitest';
import { nextOpenComandasAlertState } from './openComandasAlertState';

describe('nextOpenComandasAlertState', () => {
  it('atualiza a contagem quando o status responde', () => {
    expect(
      nextOpenComandasAlertState({ count: 4, total: 100 }, { ok: true, count: 1, total: 5500 }),
    ).toEqual({ count: 1, total: 5500 });
  });

  it('mantém o último aviso quando o status falha ou estoura o tempo', () => {
    expect(nextOpenComandasAlertState({ count: 3, total: 5500 }, { ok: false })).toEqual({
      count: 3,
      total: 5500,
    });
  });
});
