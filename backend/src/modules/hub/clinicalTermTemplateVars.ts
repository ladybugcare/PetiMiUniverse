import {
  formatAgeFromBirthDate,
  formatGuardianAddress,
  formatPostalCodeBr,
  formatTaxIdDisplay,
} from './prescriptionValidation';
import type { ClinicalPartySnapshot } from './clinicalDocumentValidation';

/** Variáveis disponíveis no corpo do termo — mesma sintaxe dos templates WhatsApp: `{pet}`. */
export const CLINICAL_TERM_VAR_KEYS = [
  'pet',
  'especie',
  'raca',
  'sexo',
  'idade',
  'pelagem',
  'microchip',
  'castrado',
  'porte',
  'peso',
  'tutor',
  'cpf',
  'rg',
  'telefone',
  'endereco',
  'cep',
  'clinica',
  'cidade',
  'estado',
  'telefone_clinica',
  'endereco_clinica',
  'data',
  'hora',
  'queixa',
  'diagnostico',
  'procedimento',
  'risco_asa',
  'data_cirurgia',
  'vacina',
  'vermifugo',
  'lote',
  'proxima_dose',
  'motivo_internacao',
  'data_internacao',
  'data_alta',
  'data_obito',
  'hora_obito',
  'tipo_obito',
  'causa_obito',
  'vet',
  'crmv',
] as const;

export type ClinicalTermVarKey = (typeof CLINICAL_TERM_VAR_KEYS)[number];

export type ClinicalTermVarMap = Partial<Record<ClinicalTermVarKey, string | null | undefined>>;

export type ClinicalTermPetExtras = {
  sex?: string | null;
  coat_color?: string | null;
  external_microchip?: string | null;
  neutered?: boolean | null;
  size_tier?: string | null;
};

/** Contexto clínico opcional (atendimento / cirurgia / internação / óbito). */
export type ClinicalTermContext = {
  /** Peso já resolvido (número ou string); formatado em `{peso}`. */
  weight_kg?: string | number | null;
  queixa?: string | null;
  diagnostico?: string | null;
  procedimento?: string | null;
  anesthetic_risk?: string | null;
  /** ISO — data da cirurgia (`started_at` ou `scheduled_at`). */
  surgery_at?: string | null;
  /** Nome da vacina aplicada no atendimento (in_clinic). */
  vacina?: string | null;
  /** Nome do vermífugo aplicado no atendimento. */
  vermifugo?: string | null;
  /**
   * Lote do preventivo: vacina se houver; senão vermífugo.
   * Preferência pela vacina quando ambos existem no mesmo atendimento.
   */
  lote?: string | null;
  /** Próxima dose (YYYY-MM-DD ou ISO) — mesma preferência do lote. */
  proxima_dose?: string | null;
  motivo_internacao?: string | null;
  /** ISO */
  admitted_at?: string | null;
  /** ISO — alta da internação ou discharge_at da cirurgia. */
  discharged_at?: string | null;
  death_type?: string | null;
  death_cause?: string | null;
  /** Fallback de óbito do pet quando o issue não manda `deceased_at`. */
  pet_deceased_at?: string | null;
};

const SIZE_TIER_LABELS: Record<string, string> = {
  mini: 'Mini',
  pequeno: 'Pequeno',
  medio: 'Médio',
  grande: 'Grande',
  gigante: 'Gigante',
};

const DEATH_TYPE_LABELS: Record<string, string> = {
  euthanasia: 'Eutanásia',
  natural: 'Natural',
  accidental: 'Acidental',
  other: 'Outro',
  unknown: 'Desconhecido',
};

function formatSexLabel(sex: string | null | undefined): string {
  const s = (sex || '').trim().toUpperCase();
  if (s === 'M') return 'Macho';
  if (s === 'F') return 'Fêmea';
  if (s === 'U') return 'Indefinido';
  return '';
}

function formatCrmv(
  crmv: string | null | undefined,
  uf: string | null | undefined,
): string {
  const n = (crmv || '').trim();
  const u = (uf || '').trim();
  if (n && u) return `${n}-${u}`;
  return n || u || '';
}

function formatDatePtBr(iso: string | null | undefined): string {
  if (!iso) return '';
  const raw = String(iso).trim();
  // Data civil YYYY-MM-DD (vacina/vermífugo) — sem parse UTC para não mudar o dia.
  const civil = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (civil) return `${civil[3]}/${civil[2]}/${civil[1]}`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('pt-BR');
}

function formatTimePtBr(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function formatNeuteredLabel(neutered: boolean | null | undefined): string {
  if (neutered === true) return 'Sim';
  if (neutered === false) return 'Não';
  return '';
}

function formatSizeTierLabel(sizeTier: string | null | undefined): string {
  const key = (sizeTier || '').trim().toLowerCase();
  if (!key) return '';
  return SIZE_TIER_LABELS[key] || sizeTier!.trim();
}

export function formatWeightKgLabel(raw: string | number | null | undefined): string {
  if (raw == null) return '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return '';
    return `${raw.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} kg`;
  }
  const s = String(raw).trim();
  if (!s) return '';
  const n = Number.parseFloat(s.replace(',', '.'));
  if (Number.isFinite(n)) {
    return `${n.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} kg`;
  }
  return /kg$/i.test(s) ? s : `${s} kg`;
}

function formatAsaRisk(risk: string | null | undefined): string {
  const r = (risk || '').trim();
  if (!r) return '';
  return r.toUpperCase().startsWith('ASA') ? r : `ASA ${r}`;
}

function formatDeathTypeLabel(type: string | null | undefined): string {
  const key = (type || '').trim().toLowerCase();
  if (!key) return '';
  return DEATH_TYPE_LABELS[key] || type!.trim();
}

/** Extrai texto legível de `hub_encounters.diagnosis` (objeto ou string). */
export function formatDiagnosisLabel(diagnosis: unknown): string {
  if (diagnosis == null) return '';
  if (typeof diagnosis === 'string') return diagnosis.trim();
  if (typeof diagnosis !== 'object' || Array.isArray(diagnosis)) return '';
  const obj = diagnosis as Record<string, unknown>;
  const conclusion = typeof obj.conclusion === 'string' ? obj.conclusion.trim() : '';
  if (conclusion) return conclusion;
  const suspicions = typeof obj.suspicions === 'string' ? obj.suspicions.trim() : '';
  if (suspicions) return suspicions;
  const cid = typeof obj.cid_code === 'string' ? obj.cid_code.trim() : '';
  return cid;
}

/** Monta o mapa de variáveis a partir do snapshot de partes + datas + contexto. */
export function buildClinicalTermVarMap(opts: {
  parties: ClinicalPartySnapshot;
  issuedAt: string;
  /** Data/hora do óbito (fluxo de registro). Opcional. */
  deceasedAt?: string | null;
  petExtras?: ClinicalTermPetExtras | null;
  termContext?: ClinicalTermContext | null;
}): ClinicalTermVarMap {
  const { parties, issuedAt, deceasedAt, petExtras, termContext } = opts;

  const idade = formatAgeFromBirthDate(parties.pet.birth_date);
  const endereco = formatGuardianAddress(parties.guardian);
  const cpf = formatTaxIdDisplay(parties.guardian.tax_id);
  const deceasedResolved = deceasedAt || termContext?.pet_deceased_at || null;

  return {
    pet: parties.pet.name || '',
    especie: parties.pet.species || '',
    raca: parties.pet.breed || '',
    sexo: formatSexLabel(petExtras?.sex),
    idade: idade === 'Não informado' ? '' : idade,
    pelagem: (petExtras?.coat_color || '').trim(),
    microchip: (petExtras?.external_microchip || '').trim(),
    castrado: formatNeuteredLabel(petExtras?.neutered),
    porte: formatSizeTierLabel(petExtras?.size_tier),
    peso: formatWeightKgLabel(termContext?.weight_kg),
    tutor: parties.guardian.full_name || '',
    cpf: cpf === 'Não informado' ? '' : cpf,
    rg: (parties.guardian.id_doc_number || '').trim(),
    telefone: (parties.guardian.phone || '').trim(),
    endereco: endereco === 'Não informado' ? '' : endereco,
    cep: formatPostalCodeBr(parties.guardian.postal_code) || '',
    clinica: parties.clinic.name || '',
    cidade: (parties.clinic.city || '').trim(),
    estado: (parties.clinic.state || '').trim(),
    telefone_clinica: (parties.clinic.phone || '').trim(),
    endereco_clinica: (parties.clinic.address || '').trim(),
    data: formatDatePtBr(issuedAt),
    hora: formatTimePtBr(issuedAt),
    queixa: (termContext?.queixa || '').trim(),
    diagnostico: (termContext?.diagnostico || '').trim(),
    procedimento: (termContext?.procedimento || '').trim(),
    risco_asa: formatAsaRisk(termContext?.anesthetic_risk),
    data_cirurgia: formatDatePtBr(termContext?.surgery_at),
    vacina: (termContext?.vacina || '').trim(),
    vermifugo: (termContext?.vermifugo || '').trim(),
    lote: (termContext?.lote || '').trim(),
    proxima_dose: formatDatePtBr(termContext?.proxima_dose),
    motivo_internacao: (termContext?.motivo_internacao || '').trim(),
    data_internacao: formatDatePtBr(termContext?.admitted_at),
    data_alta: formatDatePtBr(termContext?.discharged_at),
    data_obito: formatDatePtBr(deceasedResolved),
    hora_obito: formatTimePtBr(deceasedResolved),
    tipo_obito: formatDeathTypeLabel(termContext?.death_type),
    causa_obito: (termContext?.death_cause || '').trim(),
    vet: parties.veterinarian.full_name || '',
    crmv: formatCrmv(parties.veterinarian.crmv, parties.veterinarian.crmv_uf),
  };
}

const PLACEHOLDER_ALIASES: Record<string, ClinicalTermVarKey> = {
  pet_nome: 'pet',
  tutor_nome: 'tutor',
  veterinario: 'vet',
};

const CLINICAL_TERM_VAR_KEY_SET = new Set<string>(CLINICAL_TERM_VAR_KEYS);

/** Placeholders canônicos usados no modelo (aliases resolvidos; ignora chaves desconhecidas). */
export function extractClinicalTermPlaceholders(template: string): ClinicalTermVarKey[] {
  const found = new Set<ClinicalTermVarKey>();
  const re = /\{([a-z0-9_]+)\}/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(template)) != null) {
    const raw = (match[1] || '').toLowerCase();
    const canonical = (PLACEHOLDER_ALIASES[raw] ?? raw) as string;
    if (CLINICAL_TERM_VAR_KEY_SET.has(canonical)) {
      found.add(canonical as ClinicalTermVarKey);
    }
  }
  return CLINICAL_TERM_VAR_KEYS.filter((k) => found.has(k));
}

/** Chaves usadas no modelo cujo valor está vazio após o mapa. */
export function listMissingClinicalTermVars(
  template: string,
  vars: ClinicalTermVarMap,
): ClinicalTermVarKey[] {
  return extractClinicalTermPlaceholders(template).filter((key) => {
    const value = (vars[key] ?? '').toString().trim();
    return !value;
  });
}

/**
 * Substitui `{chave}` no texto. Placeholders desconhecidos ou vazios saem do texto.
 * Preserva quebras de linha do modelo.
 */
export function renderClinicalTermBody(
  template: string,
  vars: ClinicalTermVarMap,
): string {
  let text = template.replace(/\r\n/g, '\n');

  for (const key of CLINICAL_TERM_VAR_KEYS) {
    const value = (vars[key] ?? '').toString().trim();
    text = text.replace(new RegExp(`\\{${key}\\}`, 'g'), value);
  }

  // Aliases amigáveis (espelho WhatsApp / nomes longos)
  const aliases: Record<string, string> = {
    pet_nome: (vars.pet ?? '').toString().trim(),
    tutor_nome: (vars.tutor ?? '').toString().trim(),
    veterinario: (vars.vet ?? '').toString().trim(),
  };
  for (const [k, v] of Object.entries(aliases)) {
    text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), v);
  }

  // Remove placeholders restantes; limpa só espaços horizontais — preserva Enters.
  text = text.replace(/\{[a-z0-9_]+\}/gi, '');
  text = text
    .split('\n')
    .map((line) => line.replace(/[^\S\n]{2,}/g, ' ').replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');

  return text;
}
