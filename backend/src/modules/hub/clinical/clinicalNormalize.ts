import {
  ARRAY_PATHS,
  BEHAVIOR_TODAY_KEYS,
  CHIP_LABELS,
  CRT_KEYS,
  DIET_TYPE_KEYS,
  ENUM_PATHS,
  GENERAL_STATE_KEYS,
  HYDRATION_KEYS,
  LYMPH_KEYS,
  MCP_FORBIDDEN_PATHS,
  MUCOSA_KEYS,
  NUMERIC_PATHS,
  PAIN_LEVEL_KEYS,
  isKnownClinicalPath,
} from './clinicalFieldCatalog';
import type { ClinicalOperation } from './clinicalOperations';

export type NormalizeResult =
  | { ok: true; operations: ClinicalOperation[] }
  | { ok: false; message: string };

const PATH_ALIASES: Record<string, string> = {
  'anamnesis.clinical_history': 'anamnesis.history',
  'anamnesis.historico': 'anamnesis.history',
  'anamnesis.current_medications': 'anamnesis.medications',
  'anamnesis.medicacoes': 'anamnesis.medications',
  'anamnesis.medicamentos': 'anamnesis.medications',
  'anamnesis.diet_details': 'anamnesis.diet',
  'anamnesis.diet_notes': 'anamnesis.diet',
  'anamnesis.alimentacao': 'anamnesis.diet',
  'anamnesis.dieta': 'anamnesis.diet',
  'anamnesis.diet_type': 'anamnesis.diet_types',
  'anamnesis.behavior_notes': 'anamnesis.behavior',
  'anamnesis.notas_comportamento': 'anamnesis.behavior',
  'anamnesis.behavior_chips': 'anamnesis.behavior_today',
  'anamnesis.visit_behavior': 'anamnesis.behavior_today',
  'anamnesis.pain_level': 'anamnesis.pain',
  'anamnesis.pain_detail': 'anamnesis.pain_notes',
  'anamnesis.ambiente': 'anamnesis.environment',
  'anamnesis.chief_complaint_details': 'anamnesis.chief_complaint_detail',
  'anamnesis.complaint_detail': 'anamnesis.chief_complaint_detail',
  'physical_exam.temperature': 'physical_exam.temperature_c',
  'physical_exam.temp': 'physical_exam.temperature_c',
  'physical_exam.temperatura': 'physical_exam.temperature_c',
  'physical_exam.heart_rate_bpm': 'physical_exam.heart_rate',
  'physical_exam.fc': 'physical_exam.heart_rate',
  'physical_exam.heartrate': 'physical_exam.heart_rate',
  'physical_exam.respiratory_rate_rpm': 'physical_exam.respiratory_rate',
  'physical_exam.fr': 'physical_exam.respiratory_rate',
  'physical_exam.weight': 'physical_exam.weight_kg',
  'physical_exam.peso': 'physical_exam.weight_kg',
  'physical_exam.capillary_refill_time': 'physical_exam.crt',
  'physical_exam.tpc': 'physical_exam.crt',
  'physical_exam.capillary_refill': 'physical_exam.crt',
  'physical_exam.hidratacao': 'physical_exam.hydration',
  'physical_exam.mucous_membranes': 'physical_exam.mucosa',
  'physical_exam.mucosas': 'physical_exam.mucosa',
  'physical_exam.mucous': 'physical_exam.mucosa',
  'physical_exam.linfonodos': 'physical_exam.lymph_nodes',
  'physical_exam.lymph': 'physical_exam.lymph_nodes',
  'physical_exam.general_condition': 'physical_exam.general_state',
  'physical_exam.estado_geral': 'physical_exam.general_state',
  'physical_exam.pain_level': 'physical_exam.pain',
  'physical_exam.exam_notes': 'physical_exam.notes',
  'physical_exam.observacoes': 'physical_exam.notes',
  'diagnosis.hypotheses': 'diagnosis.suspicions',
  'diagnosis.hypothesis': 'diagnosis.suspicions',
  'diagnosis.hipoteses': 'diagnosis.suspicions',
  'diagnosis.hipotese': 'diagnosis.suspicions',
  'diagnosis.diagnostico': 'diagnosis.conclusion',
};

const VALUE_ALIASES: Record<string, Record<string, string>> = {
  'anamnesis.diet_types': {
    racao_seca: 'racao_seca',
    racao_umida: 'racao_umida',
    racao_prescrita: 'racao_prescrita',
    dieta_caseira: 'dieta_caseira',
    dieta_natural: 'dieta_natural',
    natural: 'dieta_natural',
    barf: 'dieta_natural',
    petiscos: 'petiscos',
    inapetente: 'inapetente',
    jejum: 'jejum',
    em_jejum: 'jejum',
  },
  'anamnesis.behavior_today': {
    sociavel: 'sociavel',
    sociavel_tranquilo: 'sociavel',
    sociavel_tranquila: 'sociavel',
    tranquilo: 'sociavel',
    tranquila: 'sociavel',
    irritado_toque: 'irritado_toque',
    irritado_ao_toque: 'irritado_toque',
    apatico: 'apatico',
    quieto: 'apatico',
    protege_regiao: 'protege_regiao',
    lambe_local: 'lambe_local',
    coxeia: 'coxeia',
    vocaliza: 'vocaliza',
    ansioso_consulta: 'ansioso_consulta',
    ansioso: 'ansioso_consulta',
    agressivo_consulta: 'agressivo_consulta',
    medo_manuseio: 'medo_manuseio',
    esconde: 'esconde',
    se_esconde: 'esconde',
    agressivo_toque: 'agressivo_toque',
    menos_grooming: 'menos_grooming',
    evita_contato: 'evita_contato',
  },
  pain: {
    none: 'none',
    sem_sinais: 'none',
    ausente: 'none',
    sem_dor: 'none',
    mild: 'mild',
    leve: 'mild',
    moderate: 'moderate',
    moderada: 'moderate',
    severe: 'severe',
    intensa: 'severe',
    grave: 'severe',
  },
  'physical_exam.crt': {
    lt2: 'lt2',
    eq2: 'eq2',
    gt2: 'gt2',
  },
  'physical_exam.hydration': {
    normal: 'normal',
    leve: 'leve',
    desidratacao_leve: 'leve',
    moderada: 'moderada',
    grave: 'grave',
  },
  'physical_exam.mucosa': {
    rosada: 'rosada',
    palida: 'palida',
    congestionada: 'congestionada',
    congesta: 'congestionada',
    cianotica: 'cianotica',
    icterica: 'icterica',
  },
  'physical_exam.lymph_nodes': {
    normais: 'normais',
    normal: 'normais',
    aumentados: 'aumentados',
    dolorosos: 'dolorosos',
  },
  'physical_exam.general_state': {
    alerta: 'alerta',
    apatico: 'apatico',
    deprimido: 'deprimido',
    prostrado: 'prostrado',
  },
};

function fold(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
}

function labelIndex(keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    out[fold(key)] = key;
    const label = CHIP_LABELS[key];
    if (label) out[fold(label)] = key;
  }
  return out;
}

const LABEL_INDEX: Record<string, Record<string, string>> = {
  'anamnesis.diet_types': labelIndex(DIET_TYPE_KEYS),
  'anamnesis.behavior_today': labelIndex(BEHAVIOR_TODAY_KEYS),
  pain: labelIndex(PAIN_LEVEL_KEYS),
  'physical_exam.crt': labelIndex(CRT_KEYS),
  'physical_exam.hydration': labelIndex(HYDRATION_KEYS),
  'physical_exam.mucosa': labelIndex(MUCOSA_KEYS),
  'physical_exam.lymph_nodes': labelIndex(LYMPH_KEYS),
  'physical_exam.general_state': labelIndex(GENERAL_STATE_KEYS),
};

function aliasBucket(path: string): string {
  if (path === 'anamnesis.pain' || path === 'physical_exam.pain') return 'pain';
  return path;
}

function resolveCanonicalValue(path: string, raw: string): string | null {
  if (path === 'physical_exam.crt') {
    const crt = resolveCrt(raw);
    if (crt) return crt;
  }
  const folded = fold(raw);
  if (!folded) return null;
  const bucket = aliasBucket(path);
  const aliases = VALUE_ALIASES[bucket];
  if (aliases?.[folded]) return aliases[folded];
  if (path === 'physical_exam.crt') return null;
  const labels = LABEL_INDEX[bucket];
  if (labels?.[folded]) return labels[folded];
  return null;
}

function resolveCrt(raw: string): string | null {
  const text = raw.trim().toLowerCase();
  if (!text) return null;
  if (/(^|[^\d])<\s*2|menos de\s*2|menor que\s*2|lt2/.test(text)) return 'lt2';
  if (/(^|[^\d])>\s*2|mais de\s*2|maior que\s*2|gt2/.test(text)) return 'gt2';
  if (text === '2 s' || /^=?\s*2(\s*s)?$|igual a\s*2|eq2/.test(text)) return 'eq2';
  return null;
}

function asItems(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (value == null) return [];
  const text = String(value).trim();
  return text ? [text] : [];
}

function coerceNumber(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return value;
  const match = value.trim().replace(',', '.').match(/-?\d+(?:\.\d+)?/);
  if (!match) return value;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) ? parsed : value;
}

function unknownPathMessage(path: string): string {
  if (path === 'diagnosis.conduct' || path === 'diagnosis.conduta') {
    return 'diagnosis.conduct não existe no Hub. Use diagnosis.conclusion para a conclusão ditada pelo veterinário.';
  }
  return `Campo clínico desconhecido: ${path}. Use somente os campos do catálogo do Hub.`;
}

function normalizeChipItems(path: string, value: unknown): { ok: true; items: string[] } | { ok: false; message: string } {
  const items = asItems(value);
  if (!items.length) return { ok: false, message: `A operação em ${path} exige valor.` };
  const normalized: string[] = [];
  for (const item of items) {
    const canonical = resolveCanonicalValue(path, item);
    if (path === 'anamnesis.diet_types') {
      if (!canonical) return { ok: false, message: `Valor inválido em ${path}: ${item}.` };
      normalized.push(canonical);
      continue;
    }
    normalized.push(canonical ?? item);
  }
  return { ok: true, items: normalized };
}

function behaviorChipFromNotes(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return resolveCanonicalValue('anamnesis.behavior_today', value);
}

function normalizeOne(operation: ClinicalOperation): NormalizeResult {
  const rawPath = String(operation.path || '').trim();
  if (!rawPath) return { ok: false, message: 'Caminho clínico inválido.' };
  if (MCP_FORBIDDEN_PATHS.has(rawPath) || MCP_FORBIDDEN_PATHS.has(PATH_ALIASES[rawPath] ?? '')) {
    return { ok: false, message: 'CID não pode ser gravado pelo assistente.' };
  }

  const path = PATH_ALIASES[rawPath] ?? rawPath;
  if (!isKnownClinicalPath(path)) return { ok: false, message: unknownPathMessage(rawPath) };

  const op = operation.op;
  if (op === 'clear') return { ok: true, operations: [{ op: 'clear', path }] };

  if (operation.value === undefined) {
    return { ok: false, message: `A operação ${op} em ${path} exige valor.` };
  }

  if (path === 'anamnesis.behavior') {
    const chip = behaviorChipFromNotes(operation.value);
    if (chip) {
      return { ok: true, operations: [{ op: 'add', path: 'anamnesis.behavior_today', value: chip }] };
    }
  }

  if (ARRAY_PATHS.has(path)) {
    if (op === 'remove') {
      const chips = normalizeChipItems(path, operation.value);
      if (!chips.ok) return chips;
      return { ok: true, operations: [{ op: 'remove', path, value: chips.items }] };
    }
    const chips = normalizeChipItems(path, operation.value);
    if (!chips.ok) return chips;
    if (op === 'replace' && Array.isArray(operation.value)) {
      return { ok: true, operations: [{ op: 'replace', path, value: chips.items }] };
    }
    return { ok: true, operations: [{ op: 'add', path, value: chips.items }] };
  }

  if (op === 'add' || op === 'remove') {
    return { ok: false, message: `${path} não aceita ${op}.` };
  }

  let value: unknown = operation.value;
  if (NUMERIC_PATHS.has(path)) value = coerceNumber(value);

  const enums = ENUM_PATHS[path];
  if (enums && value != null && value !== '') {
    const canonical = resolveCanonicalValue(path, String(value));
    if (!canonical || !enums.includes(canonical)) {
      return { ok: false, message: `Valor inválido para ${path}. Use ${enums.join(', ')}.` };
    }
    value = canonical;
  }

  return { ok: true, operations: [{ op, path, value }] };
}

/** Converte aliases, rótulos e chips soltos para o catálogo real do Hub. */
export function normalizeChatgptOperations(operations: ClinicalOperation[]): NormalizeResult {
  const out: ClinicalOperation[] = [];
  for (const operation of operations) {
    const normalized = normalizeOne(operation);
    if (!normalized.ok) return normalized;
    out.push(...normalized.operations);
  }
  return { ok: true, operations: out };
}
