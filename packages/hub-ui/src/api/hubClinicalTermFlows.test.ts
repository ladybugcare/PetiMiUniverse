import { describe, expect, it } from 'vitest';
import {
  isDeathFlowTermCategory,
  isOwnedFlowTermCategory,
  isStandaloneTermCategory,
  resolveHubTermCategoryValue,
  HUB_TERM_CATEGORIES,
} from './hubClinicalTermTemplatesApi';
import {
  TERM_FLOW_PRESETS,
  isPreventiveTermCategory,
  matchesPetTermEligibility,
  prontuarioTermQuickListProps,
  termFlowQuickListProps,
} from './hubClinicalTermFlows';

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

describe('preventivo / elegibilidade', () => {
  it('detecta categorias de vacina/vermífugo', () => {
    expect(isPreventiveTermCategory('Vacinação')).toBe(true);
    expect(isPreventiveTermCategory('vermifugo')).toBe(true);
    expect(isPreventiveTermCategory('preventivo')).toBe(true);
    expect(isPreventiveTermCategory('outro')).toBe(false);
    expect(isPreventiveTermCategory('consulta')).toBe(false);
  });

  it('prontuário: avulsos sempre; owned só com contexto', () => {
    expect(matchesPetTermEligibility('outro', {})).toBe(true);
    expect(matchesPetTermEligibility('Vacinação', { hasPreventive: true })).toBe(true);
    expect(matchesPetTermEligibility('Vacinação', {})).toBe(true); // livre = avulso
    expect(matchesPetTermEligibility('cirurgia', {})).toBe(false);
    expect(matchesPetTermEligibility('cirurgia', { hasSurgery: true })).toBe(true);
    expect(matchesPetTermEligibility('alta', { hasAlta: true })).toBe(true);
    expect(matchesPetTermEligibility('obito', { isDeceased: true })).toBe(true);
  });

  it('prontuarioTermQuickListProps monta match + issued', () => {
    const p = prontuarioTermQuickListProps({ hasPreventive: true }, ['tpl-1']);
    expect(p.standaloneOnly).toBeUndefined();
    expect(p.preferredFilterLabel).toBe('Elegíveis');
    expect(p.excludeIssuedTemplateIds).toEqual(['tpl-1']);
    expect(p.categoryMatch?.('Vacinação')).toBe(true);
    expect(p.categoryMatch?.('cirurgia')).toBe(false);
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

  it('atendimento inclui consulta e preventivo', () => {
    const p = termFlowQuickListProps('atendimento');
    expect(p.categories).toEqual(['consulta']);
    expect(p.categoryMatch?.('consulta')).toBe(true);
    expect(p.categoryMatch?.('Vacinação')).toBe(true);
    expect(p.categoryMatch?.('cirurgia')).toBe(false);
    expect(p.preferredFilterLabel).toBe('Elegíveis na consulta');
  });

  it('consulta e alta têm slug único', () => {
    expect(termFlowQuickListProps('consulta').categories).toEqual(['consulta']);
    expect(termFlowQuickListProps('alta').categories).toEqual(['alta']);
    expect(termFlowQuickListProps('internacao').categories).toEqual(['internacao']);
  });
});
