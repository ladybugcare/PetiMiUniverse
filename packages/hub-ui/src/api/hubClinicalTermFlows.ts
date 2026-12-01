/**
 * Mapa fluxo clínico → categorias preferidas de termos.
 * Fonte única para QuickList nos call sites.
 */

import {
  isDeathFlowTermCategory,
  isOwnedFlowTermCategory,
  type HubTermCategory,
} from './hubClinicalTermTemplatesApi';

export type TermFlowId = 'consulta' | 'cirurgia' | 'internacao' | 'alta' | 'obito' | 'avulso';

export type TermFlowPreset = {
  /** Categorias exatas sugeridas («Neste fluxo»). */
  categories?: HubTermCategory[];
  /** Match livre (ex.: óbito / atestado / eutanásia legado). */
  categoryMatch?: (category: string) => boolean;
  /** false = só avulso no prontuário. */
  owned: boolean;
  /** Hint curto para a UI. */
  hint: string;
};

export const TERM_FLOW_PRESETS: Record<TermFlowId, TermFlowPreset> = {
  consulta: {
    categories: ['consulta'],
    owned: true,
    hint: 'Neste fluxo: consulta. Observação no Hub; comprovante assinado no prontuário → Termos.',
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
  avulso: {
    owned: false,
    hint: 'Modelos sem fluxo próprio (Outro e categorias livres). Comprovante na lista de emitidos.',
  },
};

/** Props prontas para HubClinicalTermsQuickList a partir do fluxo. */
export function termFlowQuickListProps(flow: TermFlowId): {
  categories?: HubTermCategory[];
  categoryMatch?: (category: string) => boolean;
  standaloneOnly?: boolean;
  hint: string;
} {
  const preset = TERM_FLOW_PRESETS[flow];
  if (flow === 'avulso') {
    return { standaloneOnly: true, hint: preset.hint };
  }
  return {
    categories: preset.categories,
    categoryMatch: preset.categoryMatch,
    hint: preset.hint,
  };
}

export function isTermCategoryOwnedByAnyFlow(category: string): boolean {
  return isOwnedFlowTermCategory(category);
}
