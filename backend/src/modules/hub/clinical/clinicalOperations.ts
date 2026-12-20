import {
  ARRAY_ENUM_PATHS,
  ARRAY_PATHS,
  ENUM_PATHS,
  isClinicalPath,
  isKnownClinicalPath,
  MCP_FORBIDDEN_PATHS,
} from './clinicalFieldCatalog';
import { normalizeChatgptOperations } from './clinicalNormalize';

export type ClinicalOpName = 'append' | 'replace' | 'clear' | 'add' | 'remove';

export type ClinicalOperation = {
  op: ClinicalOpName;
  path: string;
  value?: unknown;
};

export type ClinicalDocument = {
  chief_complaint: string | null;
  summary_notes: string | null;
  anamnesis: Record<string, unknown>;
  physical_exam: Record<string, unknown>;
  diagnosis: Record<string, unknown>;
};

export type ApplyOpsResult =
  | { ok: true; document: ClinicalDocument; changedPaths: string[] }
  | { ok: false; message: string };

function cloneDoc(doc: ClinicalDocument): ClinicalDocument {
  return {
    chief_complaint: doc.chief_complaint,
    summary_notes: doc.summary_notes,
    anamnesis: { ...(doc.anamnesis ?? {}) },
    physical_exam: { ...(doc.physical_exam ?? {}) },
    diagnosis: { ...(doc.diagnosis ?? {}) },
  };
}

function asList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((v) => String(v).trim()).filter(Boolean);
}

function readPath(doc: ClinicalDocument, path: string): unknown {
  if (path === 'chief_complaint') return doc.chief_complaint;
  if (path === 'summary_notes') return doc.summary_notes;
  const [root, field] = path.split('.') as [keyof ClinicalDocument, string];
  const block = doc[root];
  if (!block || typeof block !== 'object') return undefined;
  return (block as Record<string, unknown>)[field];
}

function writePath(doc: ClinicalDocument, path: string, value: unknown): void {
  if (path === 'chief_complaint') {
    doc.chief_complaint = value == null ? null : String(value);
    return;
  }
  if (path === 'summary_notes') {
    doc.summary_notes = value == null ? null : String(value);
    return;
  }
  const [root, field] = path.split('.') as ['anamnesis' | 'physical_exam' | 'diagnosis', string];
  doc[root] = { ...doc[root], [field]: value };
}

function validateValue(path: string, value: unknown): string | null {
  const enums = ENUM_PATHS[path];
  if (enums && value != null && value !== '') {
    if (typeof value !== 'string' || !enums.includes(value)) {
      return `Valor inválido para ${path}.`;
    }
  }
  const arrayEnums = ARRAY_ENUM_PATHS[path];
  if (arrayEnums && value != null) {
    if (!Array.isArray(value)) return `${path} precisa ser uma lista.`;
    for (const item of value) {
      if (typeof item !== 'string' || !item.trim()) return `Valor inválido em ${path}.`;
      // behavior_today também guarda tags da ficha; dieta continua só com os chips do Hub.
      if (path === 'anamnesis.diet_types' && !arrayEnums.includes(item)) {
        return `Valor inválido em ${path}.`;
      }
    }
  }
  return null;
}

function appendText(current: unknown, incoming: unknown): string {
  const prev = typeof current === 'string' ? current.trim() : '';
  const next = typeof incoming === 'string' ? incoming.trim() : String(incoming ?? '').trim();
  if (!prev) return next;
  if (!next) return prev;
  return `${prev}\n${next}`;
}

/** Aplica operações de campo sem apagar chaves omitidas. */
export function applyClinicalOperations(
  current: ClinicalDocument,
  operations: ClinicalOperation[],
  opts?: { source?: 'hub_ui' | 'chatgpt' | 'system' },
): ApplyOpsResult {
  if (!operations.length) return { ok: false, message: 'Nenhuma operação clínica informada.' };
  let ops = operations;
  if (opts?.source === 'chatgpt') {
    const normalized = normalizeChatgptOperations(operations);
    if (!normalized.ok) return normalized;
    ops = normalized.operations;
  }
  const doc = cloneDoc(current);
  const changedPaths: string[] = [];

  for (const operation of ops) {
    const path = String(operation.path || '').trim();
    if (!isClinicalPath(path)) return { ok: false, message: `Caminho clínico inválido: ${path}` };
    if (opts?.source === 'chatgpt' && !isKnownClinicalPath(path)) {
      return { ok: false, message: `Campo clínico desconhecido: ${path}. Use somente os campos do catálogo do Hub.` };
    }
    if (opts?.source === 'chatgpt' && MCP_FORBIDDEN_PATHS.has(path)) {
      return { ok: false, message: 'CID não pode ser gravado pelo assistente.' };
    }
    const op = operation.op;
    if (!['append', 'replace', 'clear', 'add', 'remove'].includes(op)) {
      return { ok: false, message: `Operação inválida em ${path}.` };
    }

    if (op === 'clear') {
      writePath(doc, path, ARRAY_PATHS.has(path) ? [] : null);
      changedPaths.push(path);
      continue;
    }

    if (operation.value === undefined) {
      return { ok: false, message: `A operação ${op} em ${path} exige valor.` };
    }

    if (op === 'append') {
      if (ARRAY_PATHS.has(path)) {
        return { ok: false, message: `${path} usa add/remove, não append.` };
      }
      const next = appendText(readPath(doc, path), operation.value);
      const invalid = validateValue(path, next);
      if (invalid) return { ok: false, message: invalid };
      writePath(doc, path, next);
      changedPaths.push(path);
      continue;
    }

    if (op === 'replace') {
      const invalid = validateValue(path, operation.value);
      if (invalid) return { ok: false, message: invalid };
      writePath(doc, path, operation.value);
      changedPaths.push(path);
      continue;
    }

    if (!ARRAY_PATHS.has(path)) {
      return { ok: false, message: `${path} não aceita ${op}.` };
    }
    const incoming = Array.isArray(operation.value) ? asList(operation.value) : [String(operation.value)];
    const invalid = validateValue(path, incoming);
    if (invalid) return { ok: false, message: invalid };
    const prev = asList(readPath(doc, path));
    if (op === 'add') {
      const seen = new Set(prev);
      for (const item of incoming) {
        if (!seen.has(item)) {
          prev.push(item);
          seen.add(item);
        }
      }
      writePath(doc, path, prev);
    } else {
      const remove = new Set(incoming);
      writePath(
        doc,
        path,
        prev.filter((item) => !remove.has(item)),
      );
    }
    changedPaths.push(path);
  }

  return { ok: true, document: doc, changedPaths };
}

/** Converte um patch legado (objeto inteiro) em operações de replace por chave presente. */
export function operationsFromLegacyPatch(patch: {
  chief_complaint?: string | null;
  summary_notes?: string | null;
  anamnesis?: Record<string, unknown> | null;
  physical_exam?: Record<string, unknown> | null;
  diagnosis?: Record<string, unknown> | null;
}): ClinicalOperation[] {
  const ops: ClinicalOperation[] = [];
  if (patch.chief_complaint !== undefined) {
    ops.push(
      patch.chief_complaint == null
        ? { op: 'clear', path: 'chief_complaint' }
        : { op: 'replace', path: 'chief_complaint', value: patch.chief_complaint },
    );
  }
  if (patch.summary_notes !== undefined) {
    ops.push(
      patch.summary_notes == null
        ? { op: 'clear', path: 'summary_notes' }
        : { op: 'replace', path: 'summary_notes', value: patch.summary_notes },
    );
  }
  for (const root of ['anamnesis', 'physical_exam', 'diagnosis'] as const) {
    const block = patch[root];
    if (!block || typeof block !== 'object') continue;
    for (const [field, value] of Object.entries(block)) {
      const path = `${root}.${field}`;
      if (value === null) ops.push({ op: 'clear', path });
      else ops.push({ op: 'replace', path, value });
    }
  }
  return ops;
}

export function documentFromEncounter(row: Record<string, unknown>): ClinicalDocument {
  return {
    chief_complaint: (row.chief_complaint as string | null) ?? null,
    summary_notes: (row.summary_notes as string | null) ?? null,
    anamnesis:
      row.anamnesis && typeof row.anamnesis === 'object' ? { ...(row.anamnesis as Record<string, unknown>) } : {},
    physical_exam:
      row.physical_exam && typeof row.physical_exam === 'object'
        ? { ...(row.physical_exam as Record<string, unknown>) }
        : {},
    diagnosis:
      row.diagnosis && typeof row.diagnosis === 'object' ? { ...(row.diagnosis as Record<string, unknown>) } : {},
  };
}

export function diffClinicalDocuments(before: ClinicalDocument, after: ClinicalDocument): Array<{
  path: string;
  before: unknown;
  after: unknown;
}> {
  const paths = new Set<string>(['chief_complaint', 'summary_notes']);
  for (const root of ['anamnesis', 'physical_exam', 'diagnosis'] as const) {
    for (const key of Object.keys(before[root] ?? {})) paths.add(`${root}.${key}`);
    for (const key of Object.keys(after[root] ?? {})) paths.add(`${root}.${key}`);
  }
  const out: Array<{ path: string; before: unknown; after: unknown }> = [];
  for (const path of paths) {
    const a = readPath(before, path) ?? null;
    const b = readPath(after, path) ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) out.push({ path, before: a, after: b });
  }
  return out;
}
