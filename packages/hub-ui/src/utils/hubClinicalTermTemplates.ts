/**
 * Variáveis de termos clínicos — mesma sintaxe dos templates WhatsApp: `{pet}`.
 * A resolução no PDF acontece no backend na emissão; aqui serve o editor + preview.
 */

export type ClinicalTermVarDef = {
  key: string;
  label: string;
};

export type ClinicalTermVarGroup = {
  id: string;
  label: string;
  vars: readonly ClinicalTermVarDef[];
};

/** Grupos para o editor (ordem de exibição). */
export const CLINICAL_TERM_VAR_GROUPS: readonly ClinicalTermVarGroup[] = [
  {
    id: 'pet',
    label: 'Pet',
    vars: [
      { key: 'pet', label: 'Nome' },
      { key: 'especie', label: 'Espécie' },
      { key: 'raca', label: 'Raça' },
      { key: 'sexo', label: 'Sexo' },
      { key: 'idade', label: 'Idade' },
      { key: 'pelagem', label: 'Pelagem' },
      { key: 'microchip', label: 'Microchip' },
      { key: 'castrado', label: 'Castrado' },
      { key: 'porte', label: 'Porte' },
      { key: 'peso', label: 'Peso' },
    ],
  },
  {
    id: 'tutor',
    label: 'Tutor',
    vars: [
      { key: 'tutor', label: 'Nome' },
      { key: 'cpf', label: 'CPF' },
      { key: 'rg', label: 'RG' },
      { key: 'telefone', label: 'Telefone' },
      { key: 'endereco', label: 'Endereço' },
      { key: 'cep', label: 'CEP' },
    ],
  },
  {
    id: 'clinica',
    label: 'Clínica',
    vars: [
      { key: 'clinica', label: 'Nome' },
      { key: 'cidade', label: 'Cidade' },
      { key: 'estado', label: 'UF' },
      { key: 'telefone_clinica', label: 'Telefone' },
      { key: 'endereco_clinica', label: 'Endereço' },
    ],
  },
  {
    id: 'emissao',
    label: 'Emissão do documento',
    vars: [
      { key: 'data', label: 'Data' },
      { key: 'hora', label: 'Hora' },
    ],
  },
  {
    id: 'atendimento',
    label: 'Atendimento',
    vars: [
      { key: 'queixa', label: 'Queixa' },
      { key: 'diagnostico', label: 'Diagnóstico' },
    ],
  },
  {
    id: 'cirurgia',
    label: 'Cirurgia',
    vars: [
      { key: 'procedimento', label: 'Procedimento' },
      { key: 'risco_asa', label: 'Risco ASA' },
      { key: 'data_cirurgia', label: 'Data' },
    ],
  },
  {
    id: 'preventivo',
    label: 'Vacina / vermífugo',
    vars: [
      { key: 'vacina', label: 'Vacina' },
      { key: 'vermifugo', label: 'Vermífugo' },
      { key: 'lote', label: 'Lote' },
      { key: 'proxima_dose', label: 'Próxima dose' },
    ],
  },
  {
    id: 'internacao',
    label: 'Internação / alta',
    vars: [
      { key: 'motivo_internacao', label: 'Motivo' },
      { key: 'data_internacao', label: 'Data da internação' },
      { key: 'data_alta', label: 'Data da alta' },
    ],
  },
  {
    id: 'obito',
    label: 'Óbito',
    vars: [
      { key: 'data_obito', label: 'Data' },
      { key: 'hora_obito', label: 'Hora' },
      { key: 'tipo_obito', label: 'Tipo' },
      { key: 'causa_obito', label: 'Causa' },
    ],
  },
  {
    id: 'vet',
    label: 'Veterinário(a)',
    vars: [
      { key: 'vet', label: 'Nome' },
      { key: 'crmv', label: 'CRMV' },
    ],
  },
] as const;

/** Lista plana (compatível com usos antigos). */
export const CLINICAL_TERM_VARS: readonly ClinicalTermVarDef[] =
  CLINICAL_TERM_VAR_GROUPS.flatMap((g) => [...g.vars]);

/** Grupos usados em quase todo termo (filtro «Essenciais»). */
export const CLINICAL_TERM_CORE_GROUP_IDS = ['pet', 'tutor', 'clinica', 'emissao', 'vet'] as const;

export const CLINICAL_TERM_VAR_FILTER_ALL = '__all__';
export const CLINICAL_TERM_VAR_FILTER_CORE = '__core__';

/** Sugere o filtro de variáveis a partir da categoria do modelo. */
export function suggestedClinicalTermVarFilter(category: string): string {
  const c = category.trim();
  const n = c
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (c === 'consulta') return 'atendimento';
  if (c === 'cirurgia' || c === 'castracao' || c === 'anestesia') return 'cirurgia';
  if (c === 'internacao' || c === 'alta') return 'internacao';
  if (c === 'obito' || c === 'eutanasia' || n.includes('obito') || n.includes('eutanasia') || n.includes('atestado')) {
    return 'obito';
  }
  if (n.includes('vacin') || n.includes('vermif') || n.includes('prevent')) return 'preventivo';
  return CLINICAL_TERM_VAR_FILTER_CORE;
}

export type ClinicalTermVarKey = (typeof CLINICAL_TERM_VARS)[number]['key'];

export type ClinicalTermVarMap = Partial<Record<ClinicalTermVarKey | string, string | null | undefined>>;

/** Valores fictícios para o preview ao vivo em Configurações. */
export const CLINICAL_TERM_PREVIEW_VARS: Record<string, string> = {
  pet: 'Mel',
  especie: 'Canina',
  raca: 'SRD',
  sexo: 'Fêmea',
  idade: '4 anos',
  pelagem: 'Caramelo',
  microchip: '985112004567890',
  castrado: 'Sim',
  porte: 'Médio',
  peso: '12,4 kg',
  tutor: 'João da Silva',
  cpf: '123.456.789-00',
  rg: '12.345.678-9',
  telefone: '(11) 98888-0000',
  endereco: 'Rua das Flores, 50 — Jardim, São Paulo/SP',
  cep: '01310-100',
  clinica: 'Clínica Exemplo Vet',
  cidade: 'São Paulo',
  estado: 'SP',
  telefone_clinica: '(11) 3000-0000',
  endereco_clinica: 'Av. Paulista, 1000',
  data: new Date().toLocaleDateString('pt-BR'),
  hora: '09:00',
  queixa: 'Vômito há 2 dias',
  diagnostico: 'Gastroenterite',
  procedimento: 'Ovariohisterectomia',
  risco_asa: 'ASA II',
  data_cirurgia: new Date().toLocaleDateString('pt-BR'),
  vacina: 'V10',
  vermifugo: 'Drontal',
  lote: 'L001',
  proxima_dose: new Date().toLocaleDateString('pt-BR'),
  motivo_internacao: 'Pós-operatório',
  data_internacao: new Date().toLocaleDateString('pt-BR'),
  data_alta: new Date().toLocaleDateString('pt-BR'),
  data_obito: new Date().toLocaleDateString('pt-BR'),
  hora_obito: '08:30',
  tipo_obito: 'Eutanásia',
  causa_obito: 'Insuficiência renal',
  vet: 'Dra. Ana Exemplo',
  crmv: '12345-SP',
};

/**
 * Substitui `{chave}` no texto. Placeholders sem valor saem do texto.
 * Preserva quebras de linha do modelo.
 */
export function renderClinicalTermBody(
  template: string,
  vars: ClinicalTermVarMap,
): string {
  let text = template.replace(/\r\n/g, '\n');
  const keys = new Set<string>([
    ...CLINICAL_TERM_VARS.map((v) => v.key),
    'pet_nome',
    'tutor_nome',
    'veterinario',
  ]);

  for (const key of keys) {
    const raw =
      key === 'pet_nome'
        ? vars.pet
        : key === 'tutor_nome'
          ? vars.tutor
          : key === 'veterinario'
            ? vars.vet
            : vars[key];
    const value = (raw ?? '').toString().trim();
    text = text.replace(new RegExp(`\\{${key}\\}`, 'g'), value);
  }

  text = text.replace(/\{[a-z0-9_]+\}/gi, '');
  // Limpa só espaços horizontais por linha — preserva Enters / linhas em branco.
  text = text
    .split('\n')
    .map((line) => line.replace(/[^\S\n]{2,}/g, ' ').replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');

  return text;
}

export function insertAtCursor(
  value: string,
  insert: string,
  start: number,
  end: number,
): { next: string; caret: number } {
  const next = `${value.slice(0, start)}${insert}${value.slice(end)}`;
  return { next, caret: start + insert.length };
}
