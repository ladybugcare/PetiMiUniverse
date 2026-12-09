/**
 * Normaliza CPF/CNPJ: remove máscara e põe letras em maiúsculas
 * (o CNPJ alfanumérico da IN RFB 2.229/2024 tem letras na raiz e na ordem).
 */
export function normalizeBrTaxId(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

/** Valida CPF (11 dígitos + dígitos verificadores). */
export function isValidCpf(raw: string | null | undefined): boolean {
  const v = normalizeBrTaxId(raw);
  if (!/^\d{11}$/.test(v)) return false;
  if (/^(\d)\1{10}$/.test(v)) return false;
  const dv = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(v[i]) * (len + 1 - i);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return dv(9) === Number(v[9]) && dv(10) === Number(v[10]);
}

function cnpjMod11(base: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = base.length - 1; i >= 0; i--) {
    sum += (base.charCodeAt(i) - 48) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  return rest < 2 ? 0 : 11 - rest;
}

/** DV do CNPJ a partir da base de 12 posições [0-9A-Z] (valor do caractere = ASCII − 48). */
export function computeCnpjCheckDigits(base12: string): string {
  const first = cnpjMod11(base12);
  return `${first}${cnpjMod11(base12 + String(first))}`;
}

/** Valida CNPJ numérico ou alfanumérico (12 posições [0-9A-Z] + 2 DV numéricos). */
export function isValidCnpj(raw: string | null | undefined): boolean {
  const v = normalizeBrTaxId(raw);
  if (!/^[0-9A-Z]{12}[0-9]{2}$/.test(v)) return false;
  if (/^(\d)\1{13}$/.test(v)) return false;
  return computeCnpjCheckDigits(v.slice(0, 12)) === v.slice(12);
}

/** CPF (11) ou CNPJ (14) com dígitos verificadores válidos. */
export function isValidBrTaxId(raw: string | null | undefined): boolean {
  const d = normalizeBrTaxId(raw);
  if (d.length === 11) return isValidCpf(d);
  if (d.length === 14) return isValidCnpj(d);
  return false;
}

/** Telefone BR: 10 (fixixo) ou 11 (celular) dígitos. */
export function isValidBrPhone(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const d = String(raw).replace(/\D/g, '');
  return d.length === 10 || d.length === 11;
}

/** Primeira mensagem legível de um flatten do Zod. */
export function firstZodFieldMessage(
  flatten: { formErrors: string[]; fieldErrors: Record<string, string[] | undefined> },
  fallback = 'Dados inválidos',
): string {
  for (const msgs of Object.values(flatten.fieldErrors)) {
    if (msgs?.[0]) return msgs[0];
  }
  if (flatten.formErrors[0]) return flatten.formErrors[0];
  return fallback;
}
