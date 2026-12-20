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

export const ANAMNESIS_FIELDS = [
  'chief_complaint_detail',
  'history',
  'diet',
  'diet_types',
  'behavior',
  'behavior_today',
  'medications',
  'pain',
  'pain_notes',
  'environment',
] as const;

export const PHYSICAL_EXAM_FIELDS = [
  'weight_kg',
  'temperature_c',
  'heart_rate',
  'respiratory_rate',
  'crt',
  'hydration',
  'mucosa',
  'pain',
  'lymph_nodes',
  'general_state',
  'notes',
] as const;

export const DIAGNOSIS_FIELDS = ['suspicions', 'conclusion', 'cid_code'] as const;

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

export const NUMERIC_PATHS = new Set([
  'physical_exam.temperature_c',
  'physical_exam.heart_rate',
  'physical_exam.respiratory_rate',
  'physical_exam.weight_kg',
]);

/** Campos que o MCP nunca pode gravar. CID permanece só no Hub. */
export const MCP_FORBIDDEN_PATHS = new Set(['diagnosis.cid_code']);

export const CLINICAL_FIELD_LABELS: Record<string, string> = {
  chief_complaint: 'Queixa principal',
  summary_notes: 'Notas',
  'anamnesis.chief_complaint_detail': 'Detalhamento da queixa',
  'anamnesis.history': 'História',
  'anamnesis.diet': 'Alimentação',
  'anamnesis.diet_types': 'Tipo de alimentação',
  'anamnesis.behavior': 'Notas de comportamento',
  'anamnesis.behavior_today': 'Comportamento nesta consulta',
  'anamnesis.medications': 'Medicamentos em uso',
  'anamnesis.pain': 'Dor relatada',
  'anamnesis.pain_notes': 'Local e observação da dor',
  'anamnesis.environment': 'Ambiente',
  'physical_exam.weight_kg': 'Peso',
  'physical_exam.temperature_c': 'Temperatura',
  'physical_exam.heart_rate': 'Frequência cardíaca',
  'physical_exam.respiratory_rate': 'Frequência respiratória',
  'physical_exam.crt': 'TPC',
  'physical_exam.hydration': 'Hidratação',
  'physical_exam.mucosa': 'Mucosas',
  'physical_exam.pain': 'Dor no exame',
  'physical_exam.lymph_nodes': 'Linfonodos',
  'physical_exam.general_state': 'Estado geral',
  'physical_exam.notes': 'Observações do exame',
  'diagnosis.suspicions': 'Hipóteses',
  'diagnosis.conclusion': 'Diagnóstico final / conclusão',
  'diagnosis.cid_code': 'CID',
};

export const CHIP_LABELS: Record<string, string> = {
  racao_seca: 'Ração seca',
  racao_umida: 'Ração úmida',
  racao_prescrita: 'Ração prescrita',
  dieta_caseira: 'Dieta caseira',
  dieta_natural: 'Natural / BARF',
  petiscos: 'Petiscos',
  inapetente: 'Inapetente',
  jejum: 'Em jejum',
  none: 'Sem sinais',
  mild: 'Leve',
  moderate: 'Moderada',
  severe: 'Intensa',
  apatico: 'Apático / quieto demais',
  irritado_toque: 'Irritado ao toque',
  protege_regiao: 'Protege a região',
  lambe_local: 'Lambe / morde o local',
  coxeia: 'Coxeia / evita apoiar',
  vocaliza: 'Vocaliza ao se mexer',
  ansioso_consulta: 'Ansioso / ofegante',
  agressivo_consulta: 'Agressivo na consulta',
  medo_manuseio: 'Medo de manuseio',
  sociavel: 'Sociável / tranquilo',
  esconde: 'Se esconde',
  agressivo_toque: 'Agressivo ao toque',
  menos_grooming: 'Menos grooming',
  evita_contato: 'Evita contato',
  lt2: '< 2 s',
  eq2: '2 s',
  gt2: '> 2 s',
  normal: 'Normal',
  leve: 'Desidratação leve',
  moderada: 'Moderada',
  grave: 'Grave',
  rosada: 'Rosada',
  palida: 'Pálida',
  congestionada: 'Congesta',
  cianotica: 'Cianótica',
  icterica: 'Ictérica',
  normais: 'Normais',
  aumentados: 'Aumentados',
  dolorosos: 'Dolorosos',
  alerta: 'Alerta',
  deprimido: 'Deprimido',
  prostrado: 'Prostrado',
};

const KNOWN_PATHS = new Set<string>([
  'chief_complaint',
  'summary_notes',
  ...ANAMNESIS_FIELDS.map((field) => `anamnesis.${field}`),
  ...PHYSICAL_EXAM_FIELDS.map((field) => `physical_exam.${field}`),
  ...DIAGNOSIS_FIELDS.map((field) => `diagnosis.${field}`),
]);

export function isClinicalPath(path: string): boolean {
  if (path === 'chief_complaint' || path === 'summary_notes') return true;
  const [root, field, ...rest] = path.split('.');
  if (rest.length) return false;
  if (!field) return false;
  return root === 'anamnesis' || root === 'physical_exam' || root === 'diagnosis';
}

export function isKnownClinicalPath(path: string): boolean {
  return KNOWN_PATHS.has(path);
}

export function clinicalFieldCatalogForMcp() {
  const chip = (path: string, keys: readonly string[]) =>
    keys.map((key) => ({
      key,
      label:
        path === 'physical_exam.hydration' && key === 'leve'
          ? 'Desidratação leve'
          : path === 'physical_exam.general_state' && key === 'apatico'
            ? 'Apático'
            : (CHIP_LABELS[key] ?? key),
    }));

  return {
    regras: [
      'Use somente os paths deste catálogo.',
      'Texto: append complementa, replace corrige.',
      'Chips de lista (diet_types e behavior_today): add marca, remove desmarca. Não use append.',
      'Chip único: replace com a chave canônica, nunca com o rótulo solto se a chave existir.',
      'Campo omitido não apaga o que já está no prontuário.',
      'CID não pode ser gravado pelo assistente.',
    ],
    campos: [
      { path: 'chief_complaint', label: CLINICAL_FIELD_LABELS.chief_complaint, tipo: 'texto' },
      { path: 'summary_notes', label: CLINICAL_FIELD_LABELS.summary_notes, tipo: 'texto' },
      ...ANAMNESIS_FIELDS.map((field) => {
        const path = `anamnesis.${field}`;
        if (path === 'anamnesis.diet_types') {
          return { path, label: CLINICAL_FIELD_LABELS[path], tipo: 'chips', chaves: chip(path, DIET_TYPE_KEYS) };
        }
        if (path === 'anamnesis.behavior_today') {
          return { path, label: CLINICAL_FIELD_LABELS[path], tipo: 'chips', chaves: chip(path, BEHAVIOR_TODAY_KEYS) };
        }
        if (path === 'anamnesis.pain') {
          return { path, label: CLINICAL_FIELD_LABELS[path], tipo: 'chip_unico', chaves: chip(path, PAIN_LEVEL_KEYS) };
        }
        return { path, label: CLINICAL_FIELD_LABELS[path], tipo: 'texto' };
      }),
      ...PHYSICAL_EXAM_FIELDS.map((field) => {
        const path = `physical_exam.${field}`;
        const enums = ENUM_PATHS[path];
        if (enums) {
          return { path, label: CLINICAL_FIELD_LABELS[path], tipo: 'chip_unico', chaves: chip(path, enums) };
        }
        if (NUMERIC_PATHS.has(path)) {
          return { path, label: CLINICAL_FIELD_LABELS[path], tipo: 'numero' };
        }
        return { path, label: CLINICAL_FIELD_LABELS[path], tipo: 'texto' };
      }),
      { path: 'diagnosis.suspicions', label: CLINICAL_FIELD_LABELS['diagnosis.suspicions'], tipo: 'texto' },
      { path: 'diagnosis.conclusion', label: CLINICAL_FIELD_LABELS['diagnosis.conclusion'], tipo: 'texto' },
    ],
  };
}
