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
    ],
  },
  {
    id: 'clinica',
    label: 'Clínica',
    vars: [
      { key: 'clinica', label: 'Nome' },
      { key: 'cidade', label: 'Cidade' },
      { key: 'estado', label: 'UF' },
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
    id: 'obito',
    label: 'Óbito',
    vars: [
      { key: 'data_obito', label: 'Data' },
      { key: 'hora_obito', label: 'Hora' },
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
  tutor: 'João da Silva',
  cpf: '123.456.789-00',
  rg: '12.345.678-9',
  telefone: '(11) 98888-0000',
  endereco: 'Rua das Flores, 50 — Jardim, São Paulo/SP',
  clinica: 'Clínica Exemplo Vet',
  cidade: 'São Paulo',
  estado: 'SP',
  data: new Date().toLocaleDateString('pt-BR'),
  hora: '09:00',
  data_obito: new Date().toLocaleDateString('pt-BR'),
  hora_obito: '08:30',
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
