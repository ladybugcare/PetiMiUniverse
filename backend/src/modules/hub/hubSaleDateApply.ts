/**
 * Persistência da data da venda e aplicação da competência no faturamento.
 */

import { supabaseAdmin } from '../../config/supabase.js';
import { checkPermission } from '../../middleware/authMiddleware.js';
import { recordComandaEvent } from './comandaEvents.js';
import { ymdTodaySaoPaulo } from './hubReportPeriod.js';
import {
  resolveCashDisposition,
  resolveSaleDateInput,
  SaleDatePolicyError,
  type ResolvedSaleDate,
  type SaleDateCashDisposition,
} from './hubSaleDatePolicy.js';

export async function actorCanAdjustSaleDate(userId: string | null | undefined, clinicId: string): Promise<boolean> {
  if (!userId) return false;
  return checkPermission(userId, clinicId, 'hub.financial.adjust');
}

export async function resolveSaleDateForActor(opts: {
  userId: string | null | undefined;
  clinicId: string;
  saleDate?: string | null;
  reason?: string | null;
}): Promise<ResolvedSaleDate> {
  const canAdjustOlder = await actorCanAdjustSaleDate(opts.userId, opts.clinicId);
  return resolveSaleDateInput({
    saleDate: opts.saleDate,
    reason: opts.reason,
    canAdjustOlder,
  });
}

export async function persistComandaSaleDate(opts: {
  clinicId: string;
  comandaId: string;
  resolved: ResolvedSaleDate;
  userId: string | null;
}): Promise<void> {
  if (!opts.resolved.isPast || !opts.resolved.saleDate) return;
  const { data: current } = await supabaseAdmin
    .from('hub_comandas')
    .select('sale_date')
    .eq('id', opts.comandaId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  const previous = current?.sale_date ? String(current.sale_date).slice(0, 10) : null;
  if (previous === opts.resolved.saleDate) return;

  const { error } = await supabaseAdmin
    .from('hub_comandas')
    .update({
      sale_date: opts.resolved.saleDate,
      sale_date_reason: opts.resolved.reason,
      sale_date_set_by: opts.userId,
      sale_date_set_at: new Date().toISOString(),
    })
    .eq('id', opts.comandaId)
    .eq('clinic_id', opts.clinicId);
  if (error) throw new Error(error.message);

  await supabaseAdmin.from('hub_comanda_sale_date_events').insert({
    clinic_id: opts.clinicId,
    comanda_id: opts.comandaId,
    previous_sale_date: previous,
    sale_date: opts.resolved.saleDate,
    reason: opts.resolved.reason,
    actor_user_id: opts.userId,
  });

  await recordComandaEvent({
    clinic_id: opts.clinicId,
    comanda_id: opts.comandaId,
    event_type: 'sale_date_set',
    title: 'Data da venda',
    body: `Venda em ${opts.resolved.saleDate.split('-').reverse().join('/')}. ${opts.resolved.reason ?? ''}`.trim(),
    metadata: { sale_date: opts.resolved.saleDate, reason: opts.resolved.reason },
    actor_user_id: opts.userId,
  });
}

export async function applyCompetenceDateToReceivables(opts: {
  clinicId: string;
  receivableIds: string[];
  saleDate: string | null;
}): Promise<void> {
  if (!opts.saleDate || opts.receivableIds.length === 0) return;
  const { error } = await supabaseAdmin
    .from('hub_receivables')
    .update({ competence_date: opts.saleDate })
    .eq('clinic_id', opts.clinicId)
    .in('id', opts.receivableIds);
  if (error) throw new Error(error.message);
}

export function cashDispositionForPayments(opts: {
  payments: Array<{ payment_method?: string | null }>;
  saleIsPast: boolean;
  disposition?: string | null;
}): SaleDateCashDisposition | null {
  const hasCash = opts.payments.some((p) => String(p.payment_method ?? '') === 'cash');
  return resolveCashDisposition({
    hasCash,
    saleIsPast: opts.saleIsPast,
    disposition: opts.disposition,
  });
}

export function saleDateErrorPayload(err: unknown): { status: number; body: { error: string; code: string } } | null {
  if (err instanceof SaleDatePolicyError) {
    return { status: err.status, body: { error: err.message, code: err.code } };
  }
  return null;
}

export async function comandaHasAuthorizedFiscalDocument(clinicId: string, comandaId: string): Promise<boolean> {
  const { data: obligations, error: obErr } = await supabaseAdmin
    .from('fiscal_obligations')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('comanda_id', comandaId)
    .limit(50);
  if (obErr) {
    // Schema fiscal ainda não aplicado neste ambiente.
    if (/does not exist|schema cache|fiscal_obligations/i.test(obErr.message)) return false;
    throw new Error(obErr.message);
  }
  const ids = (obligations ?? []).map((row) => row.id as string);
  if (!ids.length) return false;
  const { data: docs, error: docErr } = await supabaseAdmin
    .from('fiscal_documents')
    .select('id, legal_status')
    .eq('clinic_id', clinicId)
    .in('obligation_id', ids)
    .eq('legal_status', 'authorized')
    .limit(1);
  if (docErr) {
    if (/does not exist|schema cache|fiscal_documents/i.test(docErr.message)) return false;
    throw new Error(docErr.message);
  }
  return (docs ?? []).length > 0;
}

/**
 * Correção posterior da data comercial. Não mexe em pagamento nem em sessão de caixa.
 * Mantém o histórico anterior em hub_comanda_sale_date_events.
 */
export async function correctComandaSaleDate(opts: {
  clinicId: string;
  comandaId: string;
  saleDate: string;
  reason: string;
  userId: string;
}): Promise<{ saleDate: string | null }> {
  const canAdjust = await actorCanAdjustSaleDate(opts.userId, opts.clinicId);
  if (!canAdjust) {
    throw new SaleDatePolicyError(
      'Só o financeiro, o gestor ou o admin pode corrigir a data da venda.',
      403,
      'SALE_DATE_CORRECTION_FORBIDDEN',
    );
  }
  if (await comandaHasAuthorizedFiscalDocument(opts.clinicId, opts.comandaId)) {
    throw new SaleDatePolicyError(
      'Não é possível corrigir a data: há documento fiscal autorizado.',
      409,
      'SALE_DATE_FISCAL_LOCKED',
    );
  }

  const today = ymdTodaySaoPaulo();
  const resolved =
    opts.saleDate === today
      ? (() => {
          const reason = String(opts.reason ?? '').trim();
          if (reason.length < 3) {
            throw new SaleDatePolicyError(
              'Informe o motivo da correção (mín. 3 caracteres).',
              400,
              'SALE_DATE_REASON_REQUIRED',
            );
          }
          return { saleDate: today, reason, isPast: false };
        })()
      : resolveSaleDateInput({
          saleDate: opts.saleDate,
          reason: opts.reason,
          canAdjustOlder: true,
        });

  const { data: comanda, error: cErr } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, sale_date')
    .eq('id', opts.comandaId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (cErr) throw new Error(cErr.message);
  if (!comanda) {
    throw new SaleDatePolicyError('Comanda não encontrada.', 404, 'COMANDA_NOT_FOUND');
  }

  const previous = comanda.sale_date ? String(comanda.sale_date).slice(0, 10) : null;
  const nextDate = resolved.saleDate;
  const { error: upErr } = await supabaseAdmin
    .from('hub_comandas')
    .update({
      sale_date: nextDate,
      sale_date_reason: resolved.reason,
      sale_date_set_by: opts.userId,
      sale_date_set_at: new Date().toISOString(),
    })
    .eq('id', opts.comandaId)
    .eq('clinic_id', opts.clinicId);
  if (upErr) throw new Error(upErr.message);

  const { error: evErr } = await supabaseAdmin.from('hub_comanda_sale_date_events').insert({
    clinic_id: opts.clinicId,
    comanda_id: opts.comandaId,
    previous_sale_date: previous,
    sale_date: nextDate,
    reason: resolved.reason,
    actor_user_id: opts.userId,
  });
  if (evErr) throw new Error(evErr.message);

  const { data: lineRows } = await supabaseAdmin
    .from('hub_receivable_lines')
    .select('receivable_id')
    .eq('comanda_id', opts.comandaId)
    .not('receivable_id', 'is', null);
  const receivableIds = [...new Set((lineRows ?? []).map((r) => String(r.receivable_id)))];
  if (receivableIds.length && nextDate) {
    await applyCompetenceDateToReceivables({
      clinicId: opts.clinicId,
      receivableIds,
      saleDate: nextDate,
    });
  }

  await recordComandaEvent({
    clinic_id: opts.clinicId,
    comanda_id: opts.comandaId,
    event_type: 'sale_date_set',
    title: 'Data da venda corrigida',
    body: `Venda em ${String(nextDate).split('-').reverse().join('/')}. ${resolved.reason ?? ''}`.trim(),
    metadata: { sale_date: nextDate, previous_sale_date: previous, reason: resolved.reason },
    actor_user_id: opts.userId,
  });

  return { saleDate: nextDate };
}
