/** Mesma regra de `backend/src/modules/hub/inventoryEan.ts`. */

export const INVENTORY_BARCODE_MAX_LEN = 32;

export const INVENTORY_BARCODE_INVALID_EAN = 'EAN com dígito verificador inválido.';
export const INVENTORY_BARCODE_INVALID = 'Código de barras inválido.';
export const INVENTORY_BARCODE_TOO_LONG = 'Código de barras deve ter no máximo 32 caracteres.';

export type InventoryBarcodeKind = 'ean' | 'external';

export type InventoryBarcodeClassification =
  | { ok: true; kind: InventoryBarcodeKind; value: string }
  | { ok: false; error: string };

function checksumEan13Body(body12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const n = parseInt(body12[i]!, 10);
    if (Number.isNaN(n)) return -1;
    sum += i % 2 === 0 ? n : n * 3;
  }
  return (10 - (sum % 10)) % 10;
}

function checksumEan8Body(body7: string): number {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const n = parseInt(body7[i]!, 10);
    if (Number.isNaN(n)) return -1;
    sum += i % 2 === 0 ? n * 3 : n;
  }
  return (10 - (sum % 10)) % 10;
}

function isValidEanChecksum(digits: string): boolean {
  if (digits.length === 13) {
    const check = parseInt(digits[12]!, 10);
    if (Number.isNaN(check)) return false;
    return checksumEan13Body(digits.slice(0, 12)) === check;
  }
  if (digits.length === 8) {
    const check = parseInt(digits[7]!, 10);
    if (Number.isNaN(check)) return false;
    return checksumEan8Body(digits.slice(0, 7)) === check;
  }
  return false;
}

export function classifyInventoryBarcode(raw: string): InventoryBarcodeClassification {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: INVENTORY_BARCODE_INVALID };

  const compact = trimmed.replace(/[\s-]/g, '');
  if (!compact) return { ok: false, error: INVENTORY_BARCODE_INVALID };

  if (/^\d+$/.test(compact)) {
    if (compact.length > INVENTORY_BARCODE_MAX_LEN) {
      return { ok: false, error: INVENTORY_BARCODE_TOO_LONG };
    }
    if (compact.length === 8 || compact.length === 13) {
      if (!isValidEanChecksum(compact)) {
        return { ok: false, error: INVENTORY_BARCODE_INVALID_EAN };
      }
      return { ok: true, kind: 'ean', value: compact };
    }
    return { ok: true, kind: 'external', value: compact };
  }

  if (trimmed.length > INVENTORY_BARCODE_MAX_LEN) {
    return { ok: false, error: INVENTORY_BARCODE_TOO_LONG };
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(trimmed)) {
    return { ok: false, error: INVENTORY_BARCODE_INVALID };
  }
  return { ok: true, kind: 'external', value: trimmed };
}

export function inventoryBarcodeKindLabel(stored: string | null | undefined): 'EAN' | 'SKU externo' | null {
  if (!stored?.trim()) return null;
  const classified = classifyInventoryBarcode(stored);
  if (!classified.ok) return null;
  return classified.kind === 'ean' ? 'EAN' : 'SKU externo';
}

export function inventoryBarcodeFieldHint(raw: string): { tone: 'muted' | 'error'; text: string } {
  if (!raw.trim()) {
    return { tone: 'muted', text: 'Leitor USB: foque aqui e escaneie.' };
  }
  const classified = classifyInventoryBarcode(raw);
  if (!classified.ok) return { tone: 'error', text: classified.error };
  if (classified.kind === 'ean') return { tone: 'muted', text: 'Reconhecido como EAN.' };
  return { tone: 'muted', text: 'Reconhecido como SKU externo.' };
}
