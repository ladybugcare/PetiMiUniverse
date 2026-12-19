import { describe, expect, it } from 'vitest';
import { FINANCEIRO_OPEN_BOARD_DAYS, financeiroOpenBoardFromYmd } from './financeiroOpenBoardWindow';

describe('financeiroOpenBoardFromYmd', () => {
  it('abre a janela de 90 dias incluindo o dia de hoje', () => {
    expect(FINANCEIRO_OPEN_BOARD_DAYS).toBe(90);
    expect(financeiroOpenBoardFromYmd('2026-12-19')).toBe('2026-09-21');
  });
});
