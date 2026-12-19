import { describe, expect, it } from 'vitest';
import {
  computeHubDateFloating,
  sameHubDateFloating,
} from './hubDateFieldFloating';

const viewport = { width: 1200, height: 800 };

describe('computeHubDateFloating', () => {
  it('abre para baixo quando o painel cabe abaixo do campo', () => {
    const pos = computeHubDateFloating(
      { top: 100, bottom: 140, left: 40, width: 320 },
      346,
      viewport,
    );
    expect(pos.top).toBe(144);
    expect(pos.maxHeight).toBe(800 - 140 - 8);
  });

  it('abre para cima quando falta espaço abaixo e sobra acima', () => {
    const pos = computeHubDateFloating(
      { top: 700, bottom: 740, left: 40, width: 320 },
      346,
      viewport,
    );
    expect(pos.top).toBe(Math.round(700 - 4 - 346));
    expect(pos.maxHeight).toBe(700 - 8);
  });

  it('na primeira medição, sem altura do painel, posiciona abaixo', () => {
    const pos = computeHubDateFloating(
      { top: 700, bottom: 740, left: 40, width: 320 },
      0,
      viewport,
    );
    expect(pos.top).toBe(744);
  });

  it('arredonda left/width para a comparação de posição ficar estável', () => {
    const pos = computeHubDateFloating(
      { top: 100, bottom: 140, left: 40.6, width: 320.4 },
      200,
      viewport,
    );
    expect(pos.left).toBe(41);
    expect(pos.width).toBe(320);
    expect(sameHubDateFloating(pos, { ...pos })).toBe(true);
  });
});
