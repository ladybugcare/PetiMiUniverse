import { describe, expect, it } from 'vitest';
import {
  HUB_CLINICAL_TERM_LIBRARY,
  HUB_CLINICAL_TERM_LIBRARY_GROUPS,
  hubClinicalTermLibraryImportedIds,
} from './hubClinicalTermLibrary';
import { CLINICAL_TERM_VARS } from './hubClinicalTermTemplates';

const KNOWN_VARS = new Set<string>([
  ...CLINICAL_TERM_VARS.map((v) => v.key),
  'pet_nome',
  'tutor_nome',
  'veterinario',
]);

describe('hubClinicalTermLibrary', () => {
  it('tem ids e títulos únicos', () => {
    const ids = HUB_CLINICAL_TERM_LIBRARY.map((i) => i.id);
    const titles = HUB_CLINICAL_TERM_LIBRARY.map((i) => i.title);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('usa só grupos conhecidos e respeita limites do backend', () => {
    for (const item of HUB_CLINICAL_TERM_LIBRARY) {
      expect(HUB_CLINICAL_TERM_LIBRARY_GROUPS).toContain(item.group);
      expect(item.title.length).toBeLessThanOrEqual(200);
      expect(item.category.length).toBeGreaterThan(0);
      expect(item.category.length).toBeLessThanOrEqual(80);
      expect(item.description.length).toBeLessThanOrEqual(2000);
      expect(item.body.trim().length).toBeGreaterThan(0);
      expect(item.body.length).toBeLessThanOrEqual(20_000);
    }
  });

  it('só usa variáveis {x} que o Hub resolve', () => {
    for (const item of HUB_CLINICAL_TERM_LIBRARY) {
      const used = [...item.body.matchAll(/\{([a-z0-9_]+)\}/gi)].map((m) => m[1].toLowerCase());
      for (const key of used) {
        expect(KNOWN_VARS.has(key), `${item.id}: {${key}} desconhecida`).toBe(true);
      }
    }
  });

  it('marca como importado por título (sem acento/caixa)', () => {
    const first = HUB_CLINICAL_TERM_LIBRARY[0];
    const ids = hubClinicalTermLibraryImportedIds([first.title.toUpperCase()]);
    expect(ids.has(first.id)).toBe(true);
  });
});
