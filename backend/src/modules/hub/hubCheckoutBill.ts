/**
 * Faturamento atômico de comanda (recebível + linhas + sale_out).
 * Em preprod/produção exige RPC `hub_checkout_comanda_bill`.
 * Fallback TS (sem FOR UPDATE) só em testes / HUB_CHECKOUT_BILL_TS_FALLBACK=1.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import {
  comandaProductOriginAlreadyStockedOut,
  vaccinationComandaLineMissingLot,
} from './comandaStockOut.js';
import {
  COMANDA_ITEM_ALREADY_BILLED_MESSAGE,
  isComandaItemCoverUniqueViolation,
} from './hubComandaItemCoverUnique.js';
import { createSaleStockOut } from './hubInventoryStockUtils.js';

export type CheckoutBillLine = {
  comanda_item_id: string;
  pet_id?: string | null;
  line_kind: string;
  source_line_id?: string | null;
  hub_service_type_id?: string | null;
  hub_inventory_item_id?: string | null;
  hub_inventory_lot_id?: string | null;
  description: string;
  quantity: number;
  unit_sale_amount: number;
  unit_cost_amount?: number | null;
  line_total: number;
  sort_order: number;
  commission_staff_member_id?: string | null;
  commission_staff_source?: string | null;
  commission_attributed_at?: string | null;
  commission_rule_id?: string | null;
  commission_rule_basis?: string | null;
  commission_rule_rate?: number | null;
  commission_basis_amount?: number | null;
  commission_original_amount?: number | null;
  commission_accrued_at?: string | null;
};

export type CheckoutBillGroup = {
  source_id: string;
  unit_id: string | null;
  guardian_id: string | null;
  original_amount: number;
  final_amount: number;
  header_discount_applied?: number;
  due_date: string | null;
  lines: CheckoutBillLine[];
};

export type CheckoutStockOutSpec = {
  item_id: string;
  lot_id: string;
  qty: number;
  unit_cost: number | null;
  notes: string | null;
  reference_type: string;
  reference_id: string;
};

export type BillComandaCheckoutResult =
  | { ok: true; receivableIds: string[]; movementIds: string[] }
  | { ok: false; error: string; status: number; code?: string };

/** Fallback TS só em testes / opt-in explícito. */
export function allowCheckoutBillTsFallback(): boolean {
  if (process.env.HUB_CHECKOUT_BILL_TS_FALLBACK === '1') return true;
  if (process.env.HUB_CHECKOUT_BILL_TS_FALLBACK === '0') return false;
  return process.env.NODE_ENV === 'test';
}

function isCheckoutBillRpcUnavailableError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    !m.trim() ||
    m.includes('rpc_unavailable') ||
    m.includes('does not exist') ||
    m.includes('could not find the function') ||
    m.includes('schema cache') ||
    m.includes('pgrst202') ||
    m.includes('42883') ||
    m.includes('is not a function')
  );
}

function mapCheckoutBillBusinessError(message: string): { error: string; status: number; code?: string } | null {
  if (/COMANDA_ITEM_ALREADY_BILLED/i.test(message)) {
    return { error: COMANDA_ITEM_ALREADY_BILLED_MESSAGE, status: 409, code: 'COMANDA_ITEM_ALREADY_BILLED' };
  }
  if (/Quantidade insuficiente no lote/i.test(message)) return { error: message, status: 400 };
  if (/lote vencido/i.test(message)) return { error: message, status: 400 };
  if (/Lote inválido/i.test(message)) return { error: message, status: 400 };
  if (/Lote não pertence/i.test(message)) return { error: message, status: 400 };
  if (/Saída de estoque inválida/i.test(message)) return { error: message, status: 400 };
  if (/Nenhum grupo de faturamento/i.test(message)) return { error: message, status: 400 };
  if (/Grupo sem linhas/i.test(message)) return { error: message, status: 400 };
  return null;
}

/**
 * Monta saídas sale_out do checkout a partir dos itens da comanda.
 * Retorna erro se vacina cobrável estiver sem lote.
 */
export function buildCheckoutStockOuts(opts: {
  comandaId: string;
  items: Array<Record<string, unknown>>;
  costByItem: Map<string, number>;
  createdByUserId?: string | null;
}): { stockOuts: CheckoutStockOutSpec[]; error?: string } {
  const stockOuts: CheckoutStockOutSpec[] = [];
  for (const it of opts.items) {
    if (String(it.item_kind ?? '') !== 'product') continue;
    const missingLotErr = vaccinationComandaLineMissingLot(it);
    if (missingLotErr) return { stockOuts: [], error: missingLotErr };
    if (comandaProductOriginAlreadyStockedOut((it.origin_type as string | null) ?? null)) continue;
    const invItemId = (it.hub_inventory_item_id as string | null) ?? null;
    const invLotId = (it.hub_inventory_lot_id as string | null) ?? null;
    if (!invItemId || !invLotId) continue;
    const qty = Number(it.quantity ?? 1);
    if (!(qty > 0)) continue;
    stockOuts.push({
      item_id: invItemId,
      lot_id: invLotId,
      qty,
      unit_cost: opts.costByItem.get(invItemId) ?? null,
      notes: `Venda na comanda ${opts.comandaId}: ${String(it.description ?? 'Produto')}`,
      reference_type: 'hub_comanda_item',
      reference_id: it.id as string,
    });
  }
  return { stockOuts };
}

async function billComandaCheckoutTsFallback(opts: {
  clinicId: string;
  comandaId: string;
  createdByUserId: string | null;
  groups: CheckoutBillGroup[];
  stockOuts: CheckoutStockOutSpec[];
}): Promise<BillComandaCheckoutResult> {
  const receivableIds: string[] = [];
  const movementIds: string[] = [];

  const rollback = async () => {
    for (const mid of movementIds.splice(0)) {
      await supabaseAdmin.from('hub_stock_movements').delete().eq('id', mid);
    }
    for (const rid of receivableIds.splice(0)) {
      await supabaseAdmin.from('hub_receivable_lines').delete().eq('receivable_id', rid);
      await supabaseAdmin.from('hub_receivables').delete().eq('id', rid);
    }
  };

  try {
    const { data: comandaSale } = await supabaseAdmin
      .from('hub_comandas')
      .select('sale_date')
      .eq('id', opts.comandaId)
      .eq('clinic_id', opts.clinicId)
      .maybeSingle();
    const competenceDate =
      comandaSale?.sale_date && /^\d{4}-\d{2}-\d{2}$/.test(String(comandaSale.sale_date).slice(0, 10))
        ? String(comandaSale.sale_date).slice(0, 10)
        : null;

    for (const g of opts.groups) {
      const { data: rec, error: rErr } = await supabaseAdmin
        .from('hub_receivables')
        .insert({
          clinic_id: opts.clinicId,
          unit_id: g.unit_id,
          guardian_id: g.guardian_id,
          source_type: 'manual',
          source_id: g.source_id,
          comanda_id: opts.comandaId,
          original_amount: g.original_amount,
          final_amount: g.final_amount,
          net_amount_at_sale: g.final_amount,
          header_discount_applied:
            g.header_discount_applied ??
            Math.max(0, Math.round(((g.original_amount - g.final_amount) + Number.EPSILON) * 100) / 100),
          returned_amount: 0,
          status: 'pending',
          due_date: g.due_date,
          notes: null,
          competence_date: competenceDate,
        })
        .select('id')
        .single();
      if (rErr || !rec) {
        await rollback();
        return { ok: false, error: rErr?.message || 'Erro ao criar recebível', status: 500 };
      }
      const receivableId = rec.id as string;
      receivableIds.push(receivableId);

      const lineRows = g.lines.map((line) => ({
        clinic_id: opts.clinicId,
        receivable_id: receivableId,
        comanda_id: opts.comandaId,
        ...line,
      }));
      const { error: lnErr } = await supabaseAdmin.from('hub_receivable_lines').insert(lineRows);
      if (lnErr) {
        await rollback();
        if (isComandaItemCoverUniqueViolation(lnErr)) {
          return {
            ok: false,
            error: COMANDA_ITEM_ALREADY_BILLED_MESSAGE,
            status: 409,
            code: 'COMANDA_ITEM_ALREADY_BILLED',
          };
        }
        return { ok: false, error: lnErr.message, status: 500 };
      }
    }

    for (const so of opts.stockOuts) {
      const stockResult = await createSaleStockOut({
        clinicId: opts.clinicId,
        itemId: so.item_id,
        lotId: so.lot_id,
        qty: so.qty,
        unitCost: so.unit_cost,
        notes: so.notes,
        referenceType: so.reference_type,
        referenceId: so.reference_id,
        createdBy: opts.createdByUserId,
      });
      if ('error' in stockResult) {
        await rollback();
        return { ok: false, error: stockResult.error, status: 400 };
      }
      if (!stockResult.skipped) {
        movementIds.push(stockResult.id);
      }
    }

    return { ok: true, receivableIds, movementIds };
  } catch (e: unknown) {
    await rollback();
    return { ok: false, error: (e as Error)?.message || 'Erro ao faturar comanda', status: 500 };
  }
}

/**
 * Cria recebíveis, linhas e sale_out atomicamente via RPC (ou fallback TS em teste).
 */
export async function billComandaCheckoutAtomic(opts: {
  clinicId: string;
  comandaId: string;
  createdByUserId?: string | null;
  groups: CheckoutBillGroup[];
  stockOuts: CheckoutStockOutSpec[];
}): Promise<BillComandaCheckoutResult> {
  if (!opts.groups.length) {
    return { ok: false, error: 'Nenhum grupo de faturamento informado', status: 400 };
  }
  try {
    const { assertFinancialWritesEnabled } = await import('./hubFinancialWritePause.js');
    await assertFinancialWritesEnabled();
  } catch (e) {
    const err = e as Error & { status?: number; code?: string };
    if (err.code === 'FINANCIAL_WRITES_PAUSED' || err.message === 'FINANCIAL_WRITES_PAUSED') {
      return {
        ok: false,
        error: 'Escritas financeiras pausadas para manutenção/cutover. Tente novamente em instantes.',
        status: 503,
        code: 'FINANCIAL_WRITES_PAUSED',
      };
    }
    throw e;
  }

  const createdByUserId = opts.createdByUserId ?? null;
  const rpcPayload = {
    p_clinic_id: opts.clinicId,
    p_comanda_id: opts.comandaId,
    p_created_by_user_id: createdByUserId,
    p_groups: opts.groups,
    p_stock_outs: opts.stockOuts,
  };

  let rpcMsg = '';
  try {
    const rpcRes = await supabaseAdmin.rpc('hub_checkout_comanda_bill', rpcPayload);
    if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object' && (rpcRes.data as { ok?: boolean }).ok) {
      const body = rpcRes.data as {
        receivable_ids?: unknown;
        movement_ids?: unknown;
      };
      const receivableIds = Array.isArray(body.receivable_ids)
        ? body.receivable_ids.map(String)
        : [];
      const movementIds = Array.isArray(body.movement_ids) ? body.movement_ids.map(String) : [];
      return { ok: true, receivableIds, movementIds };
    }
    rpcMsg = String(rpcRes.error?.message ?? (rpcRes.data as { message?: string })?.message ?? '');
    const business = mapCheckoutBillBusinessError(rpcMsg);
    if (business) return { ok: false, ...business };
    if (!isCheckoutBillRpcUnavailableError(rpcMsg)) {
      return {
        ok: false,
        error: rpcMsg || 'Falha ao faturar comanda via ledger atômico',
        status: 500,
      };
    }
  } catch (e: unknown) {
    rpcMsg = (e as Error)?.message || 'rpc_unavailable';
    const business = mapCheckoutBillBusinessError(rpcMsg);
    if (business) return { ok: false, ...business };
    if (!isCheckoutBillRpcUnavailableError(rpcMsg) && !allowCheckoutBillTsFallback()) {
      return {
        ok: false,
        error: rpcMsg || 'Falha ao faturar comanda via ledger atômico',
        status: 500,
      };
    }
  }

  if (!allowCheckoutBillTsFallback()) {
    console.error('[hub_checkout] hub_checkout_comanda_bill unavailable', rpcMsg);
    return {
      ok: false,
      error:
        'Faturamento atômico indisponível (RPC hub_checkout_comanda_bill). Tente novamente em instantes; nenhum lançamento foi criado.',
      status: 503,
    };
  }

  return billComandaCheckoutTsFallback({
    clinicId: opts.clinicId,
    comandaId: opts.comandaId,
    createdByUserId,
    groups: opts.groups,
    stockOuts: opts.stockOuts,
  });
}
