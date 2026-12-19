function hasNonEmptyClinicalText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasMeaningfulClinicalValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.some((item) => hasMeaningfulClinicalValue(item));
  if (typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((item) => hasMeaningfulClinicalValue(item));
  }
  return false;
}

/** Mínimo clínico para finalizar: queixa/resumo ou SOAP (anamnese, exame, diagnóstico). */
export function hasMinimumClinicalContent(enc: {
  chief_complaint?: string | null;
  summary_notes?: string | null;
  anamnesis?: unknown;
  physical_exam?: unknown;
  diagnosis?: unknown;
}): boolean {
  if (hasNonEmptyClinicalText(enc.chief_complaint) || hasNonEmptyClinicalText(enc.summary_notes)) {
    return true;
  }
  if (hasMeaningfulClinicalValue(enc.anamnesis)) return true;
  if (hasMeaningfulClinicalValue(enc.physical_exam)) return true;
  if (hasMeaningfulClinicalValue(enc.diagnosis)) return true;
  return false;
}
