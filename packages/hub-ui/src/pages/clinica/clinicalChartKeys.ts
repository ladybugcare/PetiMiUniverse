const ANAMNESIS_KEYS = new Set([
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
]);

const PHYSICAL_EXAM_KEYS = new Set([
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
]);

const DIAGNOSIS_KEYS = new Set(['suspicions', 'conclusion', 'cid_code']);

export type UnknownClinicalChartKey = {
  path: string;
  value: string;
};

function formatUnknownValue(value: unknown): string {
  if (value == null || value === '') return '(vazio)';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => String(item)).join(', ');
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function collectUnknown(
  root: string,
  block: Record<string, unknown> | null | undefined,
  known: Set<string>,
): UnknownClinicalChartKey[] {
  if (!block || typeof block !== 'object') return [];
  return Object.entries(block)
    .filter(([key, value]) => !known.has(key) && value != null && value !== '')
    .map(([key, value]) => ({ path: `${root}.${key}`, value: formatUnknownValue(value) }));
}

/** Chaves gravadas no prontuário que o formulário do Hub não lê. */
export function unknownClinicalChartKeys(chart: {
  anamnesis?: Record<string, unknown> | null;
  physical_exam?: Record<string, unknown> | null;
  diagnosis?: Record<string, unknown> | null;
}): UnknownClinicalChartKey[] {
  return [
    ...collectUnknown('anamnesis', chart.anamnesis, ANAMNESIS_KEYS),
    ...collectUnknown('physical_exam', chart.physical_exam, PHYSICAL_EXAM_KEYS),
    ...collectUnknown('diagnosis', chart.diagnosis, DIAGNOSIS_KEYS),
  ];
}
