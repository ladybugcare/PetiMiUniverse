import type { ClinicalOperation } from './clinicalOperations';

const PATH_LABELS: Record<string, string> = {
  chief_complaint: 'Queixa principal',
  summary_notes: 'Notas',
  'anamnesis.history': 'História',
  'anamnesis.diet': 'Alimentação',
  'physical_exam.temperature_c': 'Temperatura',
  'physical_exam.weight_kg': 'Peso',
  'physical_exam.heart_rate': 'Frequência cardíaca',
  'diagnosis.suspicions': 'Hipóteses',
  'diagnosis.notes': 'Diagnóstico',
};

const OP_LABELS: Record<ClinicalOperation['op'], string> = {
  append: 'Complementar',
  replace: 'Substituir',
  clear: 'Limpar',
  add: 'Acrescentar',
  remove: 'Remover',
};

function pathLabel(path: string): string {
  return PATH_LABELS[path] ?? path;
}

function formatValue(value: unknown): string {
  if (value == null || value === '') return '(vazio)';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => String(item)).join(', ');
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function describeClinicalOperations(operations: ClinicalOperation[]): string[] {
  return operations.map((operation) => {
    const label = pathLabel(operation.path);
    const verb = OP_LABELS[operation.op] ?? operation.op;
    if (operation.op === 'clear') return `${verb} ${label}.`;
    return `${verb} ${label}: ${formatValue(operation.value)}`;
  });
}

export function formatClinicalDiff(
  diff: Array<{ path: string; before: unknown; after: unknown }>,
): string[] {
  return diff.map((item) => {
    const label = pathLabel(item.path);
    return `${label}: ${formatValue(item.before)} → ${formatValue(item.after)}`;
  });
}

export function buildClinicalSavePreview(opts: {
  operations: ClinicalOperation[];
  diff: Array<{ path: string; before: unknown; after: unknown }>;
}): { lines: string[]; text: string } {
  const operationLines = describeClinicalOperations(opts.operations);
  const diffLines = formatClinicalDiff(opts.diff);
  const lines = [
    'Revise o que será gravado no atendimento aberto:',
    ...operationLines.map((line) => `• ${line}`),
  ];
  if (diffLines.length) {
    lines.push('Como o prontuário fica:');
    lines.push(...diffLines.map((line) => `• ${line}`));
  }
  lines.push('Campos que não aparecem aqui permanecem como estão.');
  return { lines, text: lines.join('\n') };
}
