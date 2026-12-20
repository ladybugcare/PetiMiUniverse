import {
  ARRAY_ENUM_PATHS,
  CHIP_LABELS,
  CLINICAL_FIELD_LABELS,
  ENUM_PATHS,
} from './clinicalFieldCatalog';
import { normalizeChatgptOperations } from './clinicalNormalize';
import type { ClinicalOperation } from './clinicalOperations';

const OP_LABELS: Record<ClinicalOperation['op'], string> = {
  append: 'Complementar',
  replace: 'Substituir',
  clear: 'Limpar',
  add: 'Acrescentar',
  remove: 'Remover',
};

function pathLabel(path: string): string {
  return CLINICAL_FIELD_LABELS[path] ?? path;
}

function chipLabel(path: string, key: string): string {
  if (path === 'physical_exam.hydration' && key === 'leve') return 'Desidratação leve';
  if (path === 'physical_exam.general_state' && key === 'apatico') return 'Apático';
  if ((path === 'anamnesis.pain' || path === 'physical_exam.pain') && CHIP_LABELS[key]) return CHIP_LABELS[key];
  if ((ENUM_PATHS[path] || ARRAY_ENUM_PATHS[path]) && CHIP_LABELS[key]) return CHIP_LABELS[key];
  return key;
}

function formatValue(path: string, value: unknown): string {
  if (value == null || value === '') return '(vazio)';
  if (typeof value === 'string') return chipLabel(path, value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map((item) => chipLabel(path, String(item))).join(', ');
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function describeClinicalOperations(operations: ClinicalOperation[]): string[] {
  const normalized = normalizeChatgptOperations(operations);
  const rows = normalized.ok ? normalized.operations : operations;
  return rows.map((operation) => {
    const label = pathLabel(operation.path);
    const verb = OP_LABELS[operation.op] ?? operation.op;
    if (operation.op === 'clear') return `${verb} ${label}.`;
    return `${verb} ${label}: ${formatValue(operation.path, operation.value)}`;
  });
}

export function formatClinicalDiff(
  diff: Array<{ path: string; before: unknown; after: unknown }>,
): string[] {
  return diff.map((item) => {
    const label = pathLabel(item.path);
    return `${label}: ${formatValue(item.path, item.before)} → ${formatValue(item.path, item.after)}`;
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
