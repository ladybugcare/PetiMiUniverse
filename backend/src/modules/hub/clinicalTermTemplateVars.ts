import {
  formatAgeFromBirthDate,
  formatGuardianAddress,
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
  'tutor',
  'cpf',
  'rg',
  'telefone',
  'endereco',
  'clinica',
  'cidade',
  'estado',
  'data',
  'hora',
  'data_obito',
  'hora_obito',
  'vet',
  'crmv',
] as const;

export type ClinicalTermVarKey = (typeof CLINICAL_TERM_VAR_KEYS)[number];

export type ClinicalTermVarMap = Partial<Record<ClinicalTermVarKey, string | null | undefined>>;

export type ClinicalTermPetExtras = {
  sex?: string | null;
  coat_color?: string | null;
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

/** Monta o mapa de variáveis a partir do snapshot de partes + datas. */
export function buildClinicalTermVarMap(opts: {
  parties: ClinicalPartySnapshot;
  issuedAt: string;
  /** Data/hora do óbito (fluxo de registro). Opcional. */
  deceasedAt?: string | null;
  petExtras?: ClinicalTermPetExtras | null;
}): ClinicalTermVarMap {
  const { parties, issuedAt, deceasedAt, petExtras } = opts;

  const idade = formatAgeFromBirthDate(parties.pet.birth_date);
  const endereco = formatGuardianAddress(parties.guardian);
  const cpf = formatTaxIdDisplay(parties.guardian.tax_id);

  return {
    pet: parties.pet.name || '',
    especie: parties.pet.species || '',
    raca: parties.pet.breed || '',
    sexo: formatSexLabel(petExtras?.sex),
    idade: idade === 'Não informado' ? '' : idade,
    pelagem: (petExtras?.coat_color || '').trim(),
    tutor: parties.guardian.full_name || '',
    cpf: cpf === 'Não informado' ? '' : cpf,
    rg: (parties.guardian.id_doc_number || '').trim(),
    telefone: (parties.guardian.phone || '').trim(),
    endereco: endereco === 'Não informado' ? '' : endereco,
    clinica: parties.clinic.name || '',
    cidade: (parties.clinic.city || '').trim(),
    estado: (parties.clinic.state || '').trim(),
    data: formatDatePtBr(issuedAt),
    hora: formatTimePtBr(issuedAt),
    data_obito: formatDatePtBr(deceasedAt),
    hora_obito: formatTimePtBr(deceasedAt),
    vet: parties.veterinarian.full_name || '',
    crmv: formatCrmv(parties.veterinarian.crmv, parties.veterinarian.crmv_uf),
  };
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
