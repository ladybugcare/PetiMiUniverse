/** Enums reais do Hub para validar operações clínicas. */

export const DIET_TYPE_KEYS = [
  'racao_seca',
  'racao_umida',
  'racao_prescrita',
  'dieta_caseira',
  'dieta_natural',
  'petiscos',
  'inapetente',
  'jejum',
] as const;

export const PAIN_LEVEL_KEYS = ['none', 'mild', 'moderate', 'severe'] as const;

export const BEHAVIOR_TODAY_KEYS = [
  'apatico',
  'irritado_toque',
  'protege_regiao',
  'lambe_local',
  'coxeia',
  'vocaliza',
  'ansioso_consulta',
  'agressivo_consulta',
  'medo_manuseio',
  'sociavel',
  'esconde',
  'agressivo_toque',
  'menos_grooming',
  'evita_contato',
] as const;

export const CRT_KEYS = ['lt2', 'eq2', 'gt2'] as const;
export const HYDRATION_KEYS = ['normal', 'leve', 'moderada', 'grave'] as const;
export const MUCOSA_KEYS = ['rosada', 'palida', 'congestionada', 'cianotica', 'icterica'] as const;
export const LYMPH_KEYS = ['normais', 'aumentados', 'dolorosos'] as const;
export const GENERAL_STATE_KEYS = ['alerta', 'apatico', 'deprimido', 'prostrado'] as const;

export const CLINICAL_ROOTS = [
  'chief_complaint',
  'summary_notes',
  'anamnesis',
  'physical_exam',
  'diagnosis',
] as const;

export type ClinicalRoot = (typeof CLINICAL_ROOTS)[number];

export const ARRAY_PATHS = new Set(['anamnesis.diet_types', 'anamnesis.behavior_today']);

export const ENUM_PATHS: Record<string, readonly string[]> = {
  'anamnesis.pain': PAIN_LEVEL_KEYS,
  'physical_exam.crt': CRT_KEYS,
  'physical_exam.hydration': HYDRATION_KEYS,
  'physical_exam.mucosa': MUCOSA_KEYS,
  'physical_exam.lymph_nodes': LYMPH_KEYS,
  'physical_exam.general_state': GENERAL_STATE_KEYS,
  'physical_exam.pain': PAIN_LEVEL_KEYS,
};

export const ARRAY_ENUM_PATHS: Record<string, readonly string[]> = {
  'anamnesis.diet_types': DIET_TYPE_KEYS,
  'anamnesis.behavior_today': BEHAVIOR_TODAY_KEYS,
};

/** Campos que o MCP nunca pode gravar. CID permanece só no Hub. */
export const MCP_FORBIDDEN_PATHS = new Set(['diagnosis.cid_code']);

export function isClinicalPath(path: string): boolean {
  if (path === 'chief_complaint' || path === 'summary_notes') return true;
  const [root, field, ...rest] = path.split('.');
  if (rest.length) return false;
  if (!field) return false;
  return root === 'anamnesis' || root === 'physical_exam' || root === 'diagnosis';
}
