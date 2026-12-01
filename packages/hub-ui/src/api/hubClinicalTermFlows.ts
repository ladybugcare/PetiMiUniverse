/**
 * Mapa fluxo clínico → categorias preferidas de termos.
 * Fonte única para QuickList nos call sites.
 */

import {
  isDeathFlowTermCategory,
  isOwnedFlowTermCategory,
  isStandaloneTermCategory,
  normalizeHubTermCategoryKey,
  type HubTermCategory,
} from './hubClinicalTermTemplatesApi';

export type TermFlowId =
  | 'consulta'
  | 'atendimento'
  | 'cirurgia'
  | 'internacao'
  | 'alta'
  | 'obito'
  | 'preventivo'
  | 'avulso'
  | 'prontuario';

export type TermFlowPreset = {
  /** Categorias exatas sugeridas («Neste fluxo»). */
  categories?: HubTermCategory[];
  /** Match livre (ex.: óbito / atestado / eutanásia legado). */
  categoryMatch?: (category: string) => boolean;
  /** false = só avulso no prontuário. */
  owned: boolean;
  /** Hint curto para a UI. */
  hint: string;
  /** Rótulo do filtro preferido (default: Neste fluxo). */
  preferredFilterLabel?: string;
};

/** Vacina / vermífugo / preventivo (categorias livres ou título no slug). */
export function isPreventiveTermCategory(category: string): boolean {
  const n = normalizeHubTermCategoryKey(category);
  return n.includes('vacin') || n.includes('vermif') || n.includes('prevent');
}

const SURGERY_CATEGORIES = new Set(['cirurgia', 'castracao', 'anestesia']);

export type PetTermEligibilityContext = {
  hasPreventive?: boolean;
  hasSurgery?: boolean;
  hasHospitalization?: boolean;
  hasAlta?: boolean;
  hasConsulta?: boolean;
  isDeceased?: boolean;
};

/** Categoria faz sentido para o histórico clínico do pet (ou é avulso). */
export function matchesPetTermEligibility(
  category: string,
  ctx: PetTermEligibilityContext,
): boolean {
  if (isStandaloneTermCategory(category)) return true;
  if (ctx.isDeceased && isDeathFlowTermCategory(category)) return true;
  if (ctx.hasSurgery && SURGERY_CATEGORIES.has(category.trim())) return true;
  if (ctx.hasHospitalization && category.trim() === 'internacao') return true;
  if (ctx.hasAlta && category.trim() === 'alta') return true;
  if (ctx.hasPreventive && isPreventiveTermCategory(category)) return true;
  if (ctx.hasConsulta && category.trim() === 'consulta') return true;
  return false;
}

export const TERM_FLOW_PRESETS: Record<TermFlowId, TermFlowPreset> = {
  consulta: {
    categories: ['consulta'],
    owned: true,
    hint: 'Neste fluxo: consulta. Observação no Hub; comprovante assinado no prontuário → Termos.',
  },
  /** Atendimento aberto: consulta + preventivo (vacina/vermífugo na mesma visita). */
  atendimento: {
    categories: ['consulta'],
    categoryMatch: (c) => c.trim() === 'consulta' || isPreventiveTermCategory(c) || c.trim() === 'outro',
    owned: true,
    preferredFilterLabel: 'Elegíveis na consulta',
    hint: 'Consulta e termos de vacina/vermífugo. Troque o filtro para ver outras categorias. Comprovante no prontuário → Termos.',
  },
  cirurgia: {
    categories: ['cirurgia', 'castracao', 'anestesia'],
    owned: true,
    hint: 'Neste fluxo: cirurgia, castração e anestesia. Comprovante no prontuário → Termos.',
  },
  internacao: {
    categories: ['internacao'],
    owned: true,
    hint: 'Neste fluxo: internação. Comprovante no prontuário → Termos.',
  },
  alta: {
    categories: ['alta'],
    owned: true,
    hint: 'Neste fluxo: alta. Comprovante no prontuário → Termos.',
  },
  obito: {
    categoryMatch: (c) => isDeathFlowTermCategory(c),
    owned: true,
    hint: 'Neste fluxo: óbito / eutanásia / atestado. {data_obito}/{hora_obito} no PDF; comprovante no prontuário.',
  },
  preventivo: {
    categories: ['outro'],
    categoryMatch: (c) => isPreventiveTermCategory(c) || c.trim() === 'outro',
    owned: true,
    preferredFilterLabel: 'Preventivo',
    hint: 'Neste fluxo: vacinação / vermifugação e categorias livres relacionadas. Comprovante no prontuário → Termos.',
  },
  avulso: {
    owned: false,
    hint: 'Modelos sem fluxo próprio (Outro e categorias livres). Comprovante na lista de emitidos.',
  },
  prontuario: {
    owned: true,
    preferredFilterLabel: 'Elegíveis',
    hint: 'Avulsos e termos do histórico do pet ainda sem emissão (vacina, alta, cirurgia, óbito…). Use «Todas» para reemitir.',
  },
};

export type TermQuickListFlowProps = {
  categories?: HubTermCategory[];
  categoryMatch?: (category: string) => boolean;
  standaloneOnly?: boolean;
  preferredFilterLabel?: string;
  /** No filtro elegíveis, oculta modelos já emitidos para o pet (ainda aparecem em «Todas»). */
  excludeIssuedTemplateIds?: string[];
  hint: string;
};

/** Props prontas para HubClinicalTermsQuickList a partir do fluxo. */
export function termFlowQuickListProps(flow: TermFlowId): TermQuickListFlowProps {
  const preset = TERM_FLOW_PRESETS[flow];
  if (flow === 'avulso') {
    return { standaloneOnly: true, hint: preset.hint };
  }
  return {
    categories: preset.categories,
    categoryMatch: preset.categoryMatch,
    preferredFilterLabel: preset.preferredFilterLabel,
    hint: preset.hint,
  };
}

/**
 * Prontuário → Termos: avulsos + categorias elegíveis ao histórico.
 * Modelos já emitidos saem do filtro «Elegíveis», mas continuam em «Todas».
 */
export function prontuarioTermQuickListProps(
  ctx: PetTermEligibilityContext,
  issuedTemplateIds: string[] = [],
): TermQuickListFlowProps {
  const preset = TERM_FLOW_PRESETS.prontuario;
  return {
    preferredFilterLabel: preset.preferredFilterLabel,
    categoryMatch: (c) => matchesPetTermEligibility(c, ctx),
    excludeIssuedTemplateIds: issuedTemplateIds,
    hint: preset.hint,
  };
}

export function isTermCategoryOwnedByAnyFlow(category: string): boolean {
  return isOwnedFlowTermCategory(category);
}
