export const VET_STAMP_ROLE_LABEL = 'Médico(a) Veterinário(a)';

export type HubVetStampIdentityInput = {
  fullName?: string | null;
  displayName?: string | null;
  crmv?: string | null;
  crmvUf?: string | null;
};

export type HubVetStampIdentity = {
  fullName: string;
  crmv: string;
  crmvUf: string;
};

export type HubVetStampMissingField = 'name' | 'crmv' | 'crmvUf';

export type HubVetStampIdentityContext = 'profile' | 'equipe';

const UF_RE = /^[A-Z]{2}$/;

function trimOrEmpty(value: string | null | undefined): string {
  return (value ?? '').trim();
}

export function resolveVetStampIdentity(input: HubVetStampIdentityInput | null | undefined): {
  identity: HubVetStampIdentity | null;
  missing: HubVetStampMissingField[];
} {
  const fullName = trimOrEmpty(input?.fullName) || trimOrEmpty(input?.displayName);
  const crmv = trimOrEmpty(input?.crmv);
  const crmvUf = trimOrEmpty(input?.crmvUf).toUpperCase();

  const missing: HubVetStampMissingField[] = [];
  if (!fullName) missing.push('name');
  if (!crmv) missing.push('crmv');
  if (!UF_RE.test(crmvUf)) missing.push('crmvUf');

  if (missing.length > 0) {
    return { identity: null, missing };
  }

  return {
    identity: { fullName, crmv, crmvUf },
    missing: [],
  };
}

export function formatVetStampCrmvLine(crmv: string, crmvUf: string): string {
  return `CRMV ${crmv.trim()} / ${crmvUf.trim().toUpperCase()}`;
}

export function wrapStampLines(
  text: string,
  maxWidth: number,
  measureWidth: (value: string) => number,
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const lines: string[] = [];
  let current = words[0];

  for (const word of words.slice(1)) {
    const next = `${current} ${word}`;
    if (measureWidth(next) <= maxWidth) {
      current = next;
    } else {
      lines.push(current);
      current = word;
    }
  }

  lines.push(current);
  return lines;
}

function missingFieldLabel(field: HubVetStampMissingField): string {
  if (field === 'name') return 'nome';
  if (field === 'crmv') return 'CRMV';
  return 'UF';
}

function joinPt(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} e ${items[1]}`;
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

export function missingVetStampFieldsMessage(
  missing: HubVetStampMissingField[],
  context: HubVetStampIdentityContext = 'profile',
): string {
  if (missing.length === 0) return '';
  const fields = joinPt(missing.map(missingFieldLabel));
  if (context === 'equipe') {
    return `Preencha ${fields} no cadastro para criar o carimbo.`;
  }
  if (missing.includes('crmv') || missing.includes('crmvUf')) {
    return `Para criar o carimbo, peça à clínica para completar ${fields} na Equipe.`;
  }
  return `Para criar o carimbo, complete o ${fields} no cadastro.`;
}
