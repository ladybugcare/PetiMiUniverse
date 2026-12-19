/**
 * Política da data comercial da venda.
 * Hoje: livre. Ontem: quem já fatura. Antes de ontem: hub.financial.adjust.
 * Dia civil America/Sao_Paulo. Não reescreve created_at.
 */

import { ymdTodaySaoPaulo } from './hubReportPeriod.js';

export const SALE_DATE_REASON_MIN = 3;

export type SaleDateCashDisposition = 'drawer_today' | 'already_closed';

export class SaleDatePolicyError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export function addDaysYmd(ymd: string, delta: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function yesterdayYmdSaoPaulo(now: Date = new Date()): string {
  return addDaysYmd(ymdTodaySaoPaulo(now), -1);
}

/** Meio-dia em São Paulo — mesma convenção da correção histórica. */
export function saleDateNoonIso(ymd: string): string {
  return `${ymd}T12:00:00.000-03:00`;
}

export function isSaleDateYmd(value: unknown): value is string {
  return typeof value === 'string' && YMD.test(value);
}

export type ResolvedSaleDate = {
  /** null = venda do dia (comportamento atual, competence_date permanece null). */
  saleDate: string | null;
  reason: string | null;
  isPast: boolean;
};

export function resolveSaleDateInput(opts: {
  saleDate?: string | null;
  reason?: string | null;
  canAdjustOlder: boolean;
  now?: Date;
}): ResolvedSaleDate {
  const today = ymdTodaySaoPaulo(opts.now ?? new Date());
  const raw = opts.saleDate == null ? '' : String(opts.saleDate).trim();
  if (!raw || raw === today) {
    return { saleDate: null, reason: null, isPast: false };
  }
  if (!YMD.test(raw)) {
    throw new SaleDatePolicyError('Data da venda inválida.', 400, 'SALE_DATE_INVALID');
  }
  if (raw > today) {
    throw new SaleDatePolicyError('A data da venda não pode ser futura.', 400, 'SALE_DATE_FUTURE');
  }
  const reason = String(opts.reason ?? '').trim();
  if (reason.length < SALE_DATE_REASON_MIN) {
    throw new SaleDatePolicyError(
      'Informe o motivo da venda com data anterior (mín. 3 caracteres).',
      400,
      'SALE_DATE_REASON_REQUIRED',
    );
  }
  const yesterday = addDaysYmd(today, -1);
  if (raw < yesterday && !opts.canAdjustOlder) {
    throw new SaleDatePolicyError(
      'Só o financeiro, o gestor ou o admin pode lançar venda com data anterior a ontem.',
      403,
      'SALE_DATE_FORBIDDEN',
    );
  }
  return { saleDate: raw, reason, isPast: true };
}

export function resolveCashDisposition(opts: {
  hasCash: boolean;
  saleIsPast: boolean;
  disposition?: string | null;
}): SaleDateCashDisposition | null {
  if (!opts.hasCash || !opts.saleIsPast) return null;
  const raw = String(opts.disposition ?? '').trim();
  if (raw === 'drawer_today' || raw === 'already_closed') return raw;
  throw new SaleDatePolicyError(
    'Informe se o dinheiro ainda está na gaveta de hoje ou se já foi conferido no caixa daquele dia.',
    400,
    'CASH_DISPOSITION_REQUIRED',
  );
}

export type SalePaymentPosting = {
  paymentDate: string;
  effectivePaymentDate: string;
  cashSessionId: string | null;
  postingKind: 'operational' | 'historical_correction';
  correctionReason: string | null;
  skipCashSession: boolean;
};

/**
 * Define como postar um pagamento quando a venda tem data passada.
 * Dinheiro na gaveta de hoje permanece operacional com data de agora.
 */
export function resolveSalePaymentPosting(opts: {
  paymentMethod: string;
  saleDate: string | null;
  reason: string | null;
  cashDisposition: SaleDateCashDisposition | null;
  cashSessionId: string | null;
  nowIso?: string;
}): SalePaymentPosting {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  if (!opts.saleDate) {
    return {
      paymentDate: nowIso,
      effectivePaymentDate: nowIso,
      cashSessionId: opts.paymentMethod === 'cash' ? opts.cashSessionId : null,
      postingKind: 'operational',
      correctionReason: null,
      skipCashSession: opts.paymentMethod !== 'cash',
    };
  }

  if (opts.paymentMethod === 'cash' && opts.cashDisposition === 'drawer_today') {
    return {
      paymentDate: nowIso,
      effectivePaymentDate: nowIso,
      cashSessionId: opts.cashSessionId,
      postingKind: 'operational',
      correctionReason: null,
      skipCashSession: false,
    };
  }

  const noon = saleDateNoonIso(opts.saleDate);
  if (opts.paymentMethod === 'cash') {
    return {
      paymentDate: noon,
      effectivePaymentDate: noon,
      cashSessionId: null,
      postingKind: 'historical_correction',
      correctionReason: opts.reason,
      skipCashSession: true,
    };
  }

  return {
    paymentDate: noon,
    effectivePaymentDate: noon,
    cashSessionId: null,
    postingKind: 'operational',
    correctionReason: null,
    skipCashSession: true,
  };
}

/** Competência efetiva do relatório comercial: competence_date ou dia civil de created_at. */
export function commercialCompetenceYmd(row: {
  competence_date?: string | null;
  created_at?: string | null;
}): string | null {
  const competence = String(row.competence_date ?? '').slice(0, 10);
  if (YMD.test(competence)) return competence;
  if (!row.created_at) return null;
  const d = new Date(row.created_at);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

export function commercialPeriodOrFilter(fromYmd: string, toYmd: string, fromIso: string, toIso: string): string {
  return [
    `and(competence_date.gte.${fromYmd},competence_date.lte.${toYmd})`,
    `and(competence_date.is.null,created_at.gte.${fromIso},created_at.lte.${toIso})`,
  ].join(',');
}
