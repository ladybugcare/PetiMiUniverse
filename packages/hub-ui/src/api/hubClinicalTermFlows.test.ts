import { describe, expect, it } from 'vitest';
import {
  isDeathFlowTermCategory,
  isOwnedFlowTermCategory,
  isStandaloneTermCategory,
  resolveHubTermCategoryValue,
  HUB_TERM_CATEGORIES,
} from './hubClinicalTermTemplatesApi';
import { TERM_FLOW_PRESETS, termFlowQuickListProps } from './hubClinicalTermFlows';

describe('HUB_TERM_CATEGORIES (ação / momento)', () => {
  it('inclui consulta, cirurgia, alta e óbito', () => {
    expect(HUB_TERM_CATEGORIES).toEqual([
      'consulta',
      'cirurgia',
      'castracao',
      'anestesia',
      'internacao',
      'alta',
      'obito',
      'outro',
    ]);
  });

  it('resolve Eutanásia e eutanasia legado para obito', () => {
    expect(resolveHubTermCategoryValue('Eutanásia')).toBe('obito');
    expect(resolveHubTermCategoryValue('eutanasia')).toBe('obito');
    expect(resolveHubTermCategoryValue('Óbito')).toBe('obito');
    expect(resolveHubTermCategoryValue('Consulta')).toBe('consulta');
  });
});

describe('isDeathFlowTermCategory', () => {
  it('aceita obito, eutanasia legado e livres', () => {
    expect(isDeathFlowTermCategory('obito')).toBe(true);
    expect(isDeathFlowTermCategory('eutanasia')).toBe(true);
    expect(isDeathFlowTermCategory('Atestado de óbito')).toBe(true);
    expect(isDeathFlowTermCategory('cirurgia')).toBe(false);
    expect(isDeathFlowTermCategory('outro')).toBe(false);
  });
});

describe('owned vs standalone', () => {
  it('presets de fluxo são owned; outro e livres genéricos são avulso', () => {
    expect(isOwnedFlowTermCategory('consulta')).toBe(true);
    expect(isOwnedFlowTermCategory('cirurgia')).toBe(true);
    expect(isOwnedFlowTermCategory('alta')).toBe(true);
    expect(isOwnedFlowTermCategory('obito')).toBe(true);
    expect(isOwnedFlowTermCategory('eutanasia')).toBe(true);
    expect(isOwnedFlowTermCategory('outro')).toBe(false);
    expect(isStandaloneTermCategory('outro')).toBe(true);
    expect(isStandaloneTermCategory('Termo de imagem')).toBe(true);
    expect(isStandaloneTermCategory('Atestado de óbito')).toBe(false);
  });
});

describe('TERM_FLOW_PRESETS', () => {
  it('cirurgia sugere cirurgia + castração + anestesia', () => {
    const p = termFlowQuickListProps('cirurgia');
    expect(p.categories).toEqual(['cirurgia', 'castracao', 'anestesia']);
    expect(p.standaloneOnly).toBeUndefined();
  });

  it('óbito usa categoryMatch', () => {
    const p = termFlowQuickListProps('obito');
    expect(p.categoryMatch?.('obito')).toBe(true);
    expect(p.categoryMatch?.('eutanasia')).toBe(true);
    expect(p.categoryMatch?.('consulta')).toBe(false);
  });

  it('avulso usa standaloneOnly', () => {
    const p = termFlowQuickListProps('avulso');
    expect(p.standaloneOnly).toBe(true);
    expect(TERM_FLOW_PRESETS.avulso.owned).toBe(false);
  });

  it('consulta e alta têm slug único', () => {
    expect(termFlowQuickListProps('consulta').categories).toEqual(['consulta']);
    expect(termFlowQuickListProps('alta').categories).toEqual(['alta']);
    expect(termFlowQuickListProps('internacao').categories).toEqual(['internacao']);
  });
});
