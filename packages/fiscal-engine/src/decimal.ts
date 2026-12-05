/**
 * Normalização lexical XSD (TSDec2V2 / TSDec1V2 / TSDec15V2) antes da assinatura.
 * Evita desperdício de numeração fiscal por rejeição de schema.
 */

export type XsdDecimalKind = 'TSDec2V2' | 'TSDec1V2' | 'TSDec15V2';

const PATTERN: Record<XsdDecimalKind, RegExp> = {
  TSDec2V2: /^\d+\.\d{2}$/,
  TSDec1V2: /^\d+\.\d{1}$/,
  TSDec15V2: /^\d+\.\d{1,15}$/,
};

/**
 * Converte string decimal (aceita vírgula ou ponto, com casas variáveis) para o
 * formato lexical exigido pelo XSD, sem aritmética de ponto flutuante imprecisa.
 */
export function normalizarDecimalXsd(raw: string, kind: XsdDecimalKind): string {
  const cleaned = raw.trim().replace(',', '.');
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    throw new Error(`Valor decimal inválido para ${kind}: '${raw}'`);
  }
  const negative = cleaned.startsWith('-');
  if (negative) {
    throw new Error(`${kind} não admite valores negativos no domínio fiscal: '${raw}'`);
  }
  const [intPart, fracPart = ''] = cleaned.split('.');

  if (kind === 'TSDec2V2') {
    const frac = (fracPart + '00').slice(0, 2);
    const out = `${intPart}.${frac}`;
    if (!PATTERN.TSDec2V2.test(out)) throw new Error(`Falha ao normalizar TSDec2V2: ${out}`);
    return out;
  }
  if (kind === 'TSDec1V2') {
    const frac = (fracPart + '0').slice(0, 1);
    const out = `${intPart}.${frac}`;
    if (!PATTERN.TSDec1V2.test(out)) throw new Error(`Falha ao normalizar TSDec1V2: ${out}`);
    return out;
  }
  // TSDec15V2: remove zeros à direita, mantém ao menos 1 casa se houver fração
  const fracTrimmed = fracPart.replace(/0+$/, '') || (fracPart.length > 0 ? '0' : '0');
  const out = `${intPart}.${fracTrimmed.slice(0, 15)}`;
  if (!PATTERN.TSDec15V2.test(out)) throw new Error(`Falha ao normalizar TSDec15V2: ${out}`);
  return out;
}

export function assertXsdDecimal(raw: string, kind: XsdDecimalKind): void {
  if (!PATTERN[kind].test(raw.trim())) {
    throw new Error(`Valor '${raw}' não satisfaz o padrão lexical ${kind}`);
  }
}
