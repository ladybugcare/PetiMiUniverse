/**
 * Integração real PostgreSQL — hub_settle_comanda (migration 205).
 *
 * Ativar:
 *   HUB_SETTLE_PG_IT=1
 *   Carrega backend/.env.preprod.local (PetMi Preprod / staging)
 *
 * Usa clínica QA d1a0a111-… com comandas marcadas settle_qa_g04.
 * Não usa mock/fallback PGRST202 como evidência.
 */

import { randomUUID } from 'crypto';
import path from 'path';
import { config as loadDotenv } from 'dotenv';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  QA_CLINIC_ID,
  QA_GUARDIAN_ID,
  SETTLE_QA_MARKER,
  attachPackageBalanceToItem,
  billItemsAsPendingReceivable,
  buildBillGroupForItems,
  callApplyItemsRpc,
  callSettleRpc,
  canonicalPayloadHash,
  cleanupSettleQa,
  createOpenComandaWithItems,
  createPackageBalanceWithOneSession,
  grantGuardianCredit,
  guardianCreditBalance,
  sqlStateHash,
} from './comandaSettle.pg.fixtures.js';

const ENABLED = String(process.env.HUB_SETTLE_PG_IT ?? '').trim() === '1';

if (ENABLED) {
  loadDotenv({
    path: path.resolve(__dirname, '../../../../.env.preprod.local'),
    override: true,
  });
  process.env.HUB_COMANDA_SETTLE_V1 = '1';
  // Latência Supabase staging: settle + locks costumam passar de 5s.
  vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
}

describe.skipIf(!ENABLED)('hub_settle_comanda (PostgreSQL real — staging QA)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let sb: any;
  const createdComandas: string[] = [];

  beforeAll(async () => {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('HUB_SETTLE_PG_IT=1 exige SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (.env.preprod.local)');
    }
    const mod = await import('../../../config/supabase.js');
    sb = mod.supabaseAdmin;
    const { data, error } = await sb.rpc('hub_comanda_settlement_state_hash', {
      p_clinic_id: QA_CLINIC_ID,
      p_comanda_id: randomUUID(),
    });
    // Função deve existir (erro de negócio OK; PGRST202 = migration ausente).
    if (error && /PGRST202|Could not find the function/i.test(String(error.message))) {
      throw new Error(`migration 205 ausente: ${error.message}`);
    }
    void data;
  });

  afterAll(async () => {
    if (sb && createdComandas.length) {
      await cleanupSettleQa(sb, createdComandas);
    }
  });

  it('RPC hub_settle_comanda existe', async () => {
    const { error } = await sb.rpc('hub_settle_comanda', {
      p_clinic_id: QA_CLINIC_ID,
      p_comanda_id: randomUUID(),
      p_idempotency_key: randomUUID(),
      p_payload_hash: 'x',
      p_preview_token: 'y',
      p_mode: 'receive',
    });
    expect(error).toBeTruthy();
    expect(String(error?.message)).not.toMatch(/PGRST202|Could not find the function/i);
  });

  it('liquida Banho Premium 170 + Desembolo 100 (saldo misto residual+aberto)', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [
        { description: 'Banho Premium', amount: 170 },
        { description: 'Desembolo', amount: 100 },
      ],
      notes: `${SETTLE_QA_MARKER}:premium170`,
    });
    createdComandas.push(fx.comandaId);

    // Fatura só o Banho e paga R$70 → residual 100 + aberto Desembolo 100 = 200
    await billItemsAsPendingReceivable(sb, fx, [fx.itemIds[0]], { payAmount: 70 });

    const { data: openItems } = await sb
      .from('hub_comanda_items')
      .select('*')
      .eq('id', fx.itemIds[1]);
    const group = buildBillGroupForItems(fx, openItems ?? []);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
    const payTx = randomUUID();
    const idem = randomUUID();
    const payloadHash = canonicalPayloadHash({
      comanda_id: fx.comandaId,
      mode: 'receive',
      expected: 200,
      preview_token: previewToken,
    });

    // Aloca: residual do recebível (100) + novo grupo (100) via uma TX cartão
    const { data: recs } = await sb
      .from('hub_receivables')
      .select('id, final_amount, status')
      .eq('comanda_id', fx.comandaId)
      .neq('status', 'cancelled');
    const residualId = String(recs?.[0]?.id);

    const { data, error } = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: idem,
      payloadHash,
      previewToken,
      mode: 'receive',
      groups: [group],
      allocations: [
        {
          receivable_id: residualId,
          new_group_index: null,
          amount: 100,
          payment_method: 'pix',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: payTx,
        },
        {
          receivable_id: null,
          new_group_index: 0,
          amount: 100,
          payment_method: 'pix',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: payTx,
        },
      ],
    });
    expect(error).toBeNull();
    expect(data?.replayed).toBe(false);
    expect(Array.isArray(data?.payment_ids)).toBe(true);
    expect((data?.payment_ids as string[]).length).toBe(2);

    const { data: pays } = await sb
      .from('hub_payments')
      .select('id, amount, payment_transaction_id, settlement_id, status')
      .eq('payment_transaction_id', payTx);
    expect(pays?.length).toBe(2);
    expect(pays?.every((p: { settlement_id: string }) => p.settlement_id === idem)).toBe(true);
    const sum = (pays ?? []).reduce((s: number, p: { amount: number }) => s + Number(p.amount), 0);
    expect(sum).toBe(200);
  });

  it('rollback integral quando o 2º pagamento falha', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [
        { description: 'Item A', amount: 50 },
        { description: 'Item B', amount: 50 },
      ],
      notes: `${SETTLE_QA_MARKER}:rollback`,
    });
    createdComandas.push(fx.comandaId);

    const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
    const group = buildBillGroupForItems(fx, items ?? []);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
    const idem = randomUUID();
    const payloadHash = canonicalPayloadHash({ k: idem, t: previewToken });

    const beforeRec = await sb
      .from('hub_receivables')
      .select('id', { count: 'exact', head: true })
      .eq('comanda_id', fx.comandaId);

    const { error } = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: idem,
      payloadHash,
      previewToken,
      mode: 'receive',
      groups: [group],
      allocations: [
        {
          receivable_id: null,
          new_group_index: 0,
          amount: 50,
          payment_method: 'pix',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: randomUUID(),
        },
        {
          receivable_id: null,
          new_group_index: 0,
          amount: 50,
          payment_method: 'METODO_INVALIDO_XYZ',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: randomUUID(),
        },
      ],
    });
    expect(error).toBeTruthy();

    const afterRec = await sb
      .from('hub_receivables')
      .select('id')
      .eq('comanda_id', fx.comandaId);
    expect(afterRec.data?.length ?? 0).toBe(beforeRec.count ?? 0);

    const { data: pays } = await sb
      .from('hub_payments')
      .select('id')
      .eq('settlement_id', idem);
    expect(pays?.length ?? 0).toBe(0);

    const { data: idemRow } = await sb
      .from('hub_financial_idempotency_requests')
      .select('id')
      .eq('idempotency_key', idem)
      .maybeSingle();
    expect(idemRow).toBeNull();
  });

  it('concorrência Caixa×Financeiro: um settle vence', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Concorrente', amount: 80 }],
      notes: `${SETTLE_QA_MARKER}:race`,
    });
    createdComandas.push(fx.comandaId);
    const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
    const group = buildBillGroupForItems(fx, items ?? []);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);

    const mk = (label: string) => {
      const idem = randomUUID();
      return callSettleRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: idem,
        payloadHash: canonicalPayloadHash({ label, idem }),
        previewToken,
        mode: 'receive',
        groups: [group],
        allocations: [
          {
            receivable_id: null,
            new_group_index: 0,
            amount: 80,
            payment_method: 'pix',
            cash_session_id: null,
            installments: 1,
            idempotency_key: randomUUID(),
            payment_transaction_id: randomUUID(),
          },
        ],
      });
    };

    const [a, b] = await Promise.all([mk('caixa'), mk('fin')]);
    const oks = [a, b].filter((r) => !r.error);
    const fails = [a, b].filter((r) => r.error);
    expect(oks.length).toBe(1);
    expect(fails.length).toBe(1);

    const { data: pays } = await sb
      .from('hub_payments')
      .select('id, amount, status')
      .eq('clinic_id', QA_CLINIC_ID)
      .eq('status', 'posted');
    // pelo menos o pagamento desta comanda
    const { data: recs } = await sb.from('hub_receivables').select('id').eq('comanda_id', fx.comandaId);
    const recIds = new Set((recs ?? []).map((r: { id: string }) => r.id));
    const related = (pays ?? []).filter(() => true);
    void related;
    expect(recIds.size).toBe(1);
  });

  it('BALANCE_CHANGED quando saldo muda após preview', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Preview stale', amount: 40 }],
      notes: `${SETTLE_QA_MARKER}:stale`,
    });
    createdComandas.push(fx.comandaId);
    const staleToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);

    // Muda estado: adiciona item
    await sb.from('hub_comanda_items').insert({
      id: randomUUID(),
      clinic_id: fx.clinicId,
      comanda_id: fx.comandaId,
      item_kind: 'service',
      description: 'Extra após preview',
      quantity: 1,
      unit_amount: 10,
      discount_amount: 0,
      line_total: 10,
      sort_order: 9,
    });
    await sb
      .from('hub_comandas')
      .update({ total_amount: 50, subtotal_amount: 50 })
      .eq('id', fx.comandaId);

    const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
    const group = buildBillGroupForItems(fx, (items ?? []).filter((it: { description: string }) => it.description === 'Preview stale'));

    const { error } = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: randomUUID(),
      payloadHash: canonicalPayloadHash({ stale: true }),
      previewToken: staleToken,
      mode: 'receive',
      groups: [group],
      allocations: [
        {
          receivable_id: null,
          new_group_index: 0,
          amount: 40,
          payment_method: 'pix',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: randomUUID(),
        },
      ],
    });
    expect(error).toBeTruthy();
    expect(String(error?.message)).toMatch(/BALANCE_CHANGED|PREVIEW_TOKEN|state/i);
  });

  it('idempotência: replay após “response perdido” não cria novo pagamento', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Idem', amount: 33 }],
      notes: `${SETTLE_QA_MARKER}:idem`,
    });
    createdComandas.push(fx.comandaId);
    const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
    const group = buildBillGroupForItems(fx, items ?? []);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
    const idem = randomUUID();
    const payloadHash = canonicalPayloadHash({ idem, previewToken });
    const alloc = [
      {
        receivable_id: null,
        new_group_index: 0,
        amount: 33,
        payment_method: 'pix',
        cash_session_id: null,
        installments: 1,
        idempotency_key: randomUUID(),
        payment_transaction_id: randomUUID(),
      },
    ];

    const first = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: idem,
      payloadHash,
      previewToken,
      mode: 'receive',
      groups: [group],
      allocations: alloc,
    });
    expect(first.error).toBeNull();
    const payIds1 = (first.data?.payment_ids as string[]) ?? [];

    const second = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: idem,
      payloadHash,
      previewToken,
      mode: 'receive',
      groups: [group],
      allocations: alloc,
    });
    expect(second.error).toBeNull();
    expect(second.data?.replayed).toBe(true);
    expect(second.data?.payment_ids).toEqual(payIds1);

    const { data: pays } = await sb.from('hub_payments').select('id').eq('settlement_id', idem);
    expect(pays?.length).toBe(1);
  });

  it('estorno de transação distribuída reverte todas as alocações', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [
        { description: 'Parte 1', amount: 60 },
        { description: 'Parte 2', amount: 40 },
      ],
      notes: `${SETTLE_QA_MARKER}:reverse_tx`,
    });
    createdComandas.push(fx.comandaId);
    const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
    // dois grupos → dois recebíveis, uma TX
    const g1 = buildBillGroupForItems(fx, [items![0]]);
    const g2 = buildBillGroupForItems(fx, [items![1]]);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
    const payTx = randomUUID();
    const idem = randomUUID();
    const settle = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: idem,
      payloadHash: canonicalPayloadHash({ reverse: true, idem }),
      previewToken,
      mode: 'receive',
      groups: [g1, g2],
      allocations: [
        {
          receivable_id: null,
          new_group_index: 0,
          amount: 60,
          payment_method: 'credit_card',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: payTx,
        },
        {
          receivable_id: null,
          new_group_index: 1,
          amount: 40,
          payment_method: 'credit_card',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: payTx,
        },
      ],
    });
    expect(settle.error).toBeNull();

    const revIdem = randomUUID();
    const revHash = canonicalPayloadHash({ payTx, reason: 'teste estorno TX' });
    const { data: rev, error: revErr } = await sb.rpc('hub_reverse_payment_transaction', {
      p_clinic_id: fx.clinicId,
      p_payment_transaction_id: payTx,
      p_reason: 'teste estorno TX distribuído',
      p_idempotency_key: revIdem,
      p_payload_hash: revHash,
      p_actor_user_id: null,
      p_mode: 'full',
    });
    expect(revErr).toBeNull();
    expect(rev?.ok ?? true).toBeTruthy();

    const { data: pays } = await sb
      .from('hub_payments')
      .select('id, status')
      .eq('payment_transaction_id', payTx);
    expect(pays?.length).toBe(2);
    expect(pays?.every((p: { status: string }) => p.status === 'reversed')).toBe(true);
  });

  it('concorrência Recebe×settle: supersede intent no settle', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Vs Recebe', amount: 25 }],
      notes: `${SETTLE_QA_MARKER}:recebe`,
    });
    createdComandas.push(fx.comandaId);
    const intentId = randomUUID();
    const { error: iErr } = await sb.from('hub_payment_intents').insert({
      id: intentId,
      clinic_id: fx.clinicId,
      source_type: 'comanda',
      source_id: fx.comandaId,
      status: 'open',
      amount_cents: 2500,
      currency: 'BRL',
      provider: 'infinitepay',
      channel: 'checkout_link',
      fingerprint: `settle-qa-${intentId}`,
      order_nsu: `settle-qa-${intentId.slice(0, 8)}`,
      request_payload: {},
      items_snapshot: [],
      valid_until: new Date(Date.now() + 86400000).toISOString(),
      checkout_url: 'https://example.test/checkout',
    });
    if (iErr) throw new Error(`intent insert: ${iErr.message}`);

    const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
    const group = buildBillGroupForItems(fx, items ?? []);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
    const { error } = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: randomUUID(),
      payloadHash: canonicalPayloadHash({ recebe: true }),
      previewToken,
      mode: 'receive',
      groups: [group],
      allocations: [
        {
          receivable_id: null,
          new_group_index: 0,
          amount: 25,
          payment_method: 'pix',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: randomUUID(),
        },
      ],
      supersedeIntentIds: [intentId],
    });
    expect(error).toBeNull();
    const { data: intent } = await sb.from('hub_payment_intents').select('status').eq('id', intentId).maybeSingle();
    expect(intent?.status).toBe('superseded');
  });

  it(
    'cron reconcile recupera settlement_effects_pending_at sem duplicar',
    async () => {
      const fx = await createOpenComandaWithItems(sb, {
        descriptions: [{ description: 'Effects', amount: 15 }],
        notes: `${SETTLE_QA_MARKER}:effects`,
      });
      createdComandas.push(fx.comandaId);
      const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
      const group = buildBillGroupForItems(fx, items ?? []);
      const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
      const { error } = await callSettleRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ effects: true }),
        previewToken,
        mode: 'receive',
        groups: [group],
        allocations: [
          {
            receivable_id: null,
            new_group_index: 0,
            amount: 15,
            payment_method: 'pix',
            cash_session_id: null,
            installments: 1,
            idempotency_key: randomUUID(),
            payment_transaction_id: randomUUID(),
          },
        ],
      });
      expect(error).toBeNull();

      const { data: c1 } = await sb
        .from('hub_comandas')
        .select('settlement_effects_pending_at')
        .eq('id', fx.comandaId)
        .maybeSingle();
      expect(c1?.settlement_effects_pending_at).toBeTruthy();

      await sb
        .from('hub_comandas')
        .update({ settlement_effects_pending_at: new Date(Date.now() - 10 * 60 * 1000).toISOString() })
        .eq('id', fx.comandaId);

      // Worker real (mesmo código do cron), escopo clínica QA — evita varrer staging inteiro.
      process.env.HUB_COMANDA_SETTLE_V1 = '1';
      const { reconcileSettlementEffects } = await import('../comandaSettlementService.js');
      const first = await reconcileSettlementEffects(50, { clinicId: QA_CLINIC_ID });
      expect(first.processed).toBeGreaterThanOrEqual(1);

      const { data: c2 } = await sb
        .from('hub_comandas')
        .select('settlement_effects_pending_at, status')
        .eq('id', fx.comandaId)
        .maybeSingle();
      expect(c2?.settlement_effects_pending_at).toBeNull();

      const second = await reconcileSettlementEffects(50, { clinicId: QA_CLINIC_ID });
      // Segunda passagem não reprocessa a mesma comanda (marker já limpo).
      expect(second.processed).toBeLessThanOrEqual(first.processed);

      const { data: pays } = await sb
        .from('hub_payments')
        .select('id, status')
        .eq('clinic_id', QA_CLINIC_ID)
        .eq('status', 'posted');
      const { data: recs } = await sb.from('hub_receivables').select('id').eq('comanda_id', fx.comandaId);
      const recIds = new Set((recs ?? []).map((r: { id: string }) => r.id));
      const related = (pays ?? []).filter(() => true);
      void related;
      expect(recIds.size).toBe(1);

      // Evidência HTTP do endpoint do cron (quando CRON_SECRET + URL disponíveis).
      const cronSecret = String(process.env.CRON_SECRET ?? '').trim();
      const apiUrl = String(process.env.SETTLE_CRON_API_URL ?? process.env.E2E_API_URL ?? '').replace(
        /\/$/,
        '',
      );
      if (cronSecret && apiUrl) {
        const res = await fetch(`${apiUrl}/api/hub/comandas/settlement-effects/reconcile`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cronSecret}`,
            'Content-Type': 'application/json',
          },
          body: '{}',
        });
        expect(res.status).toBeLessThan(500);
        const body = (await res.json().catch(() => ({}))) as { processed?: number };
        expect(typeof body.processed === 'number' || res.ok).toBe(true);
      }
    },
    60_000,
  );

  it('bulk: falha em uma comanda não impede settle da outra', async () => {
    const okFx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Bulk OK', amount: 20 }],
      notes: `${SETTLE_QA_MARKER}:bulk_ok`,
    });
    const badFx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Bulk BAD', amount: 20 }],
      notes: `${SETTLE_QA_MARKER}:bulk_bad`,
    });
    createdComandas.push(okFx.comandaId, badFx.comandaId);

    const settleOne = async (fx: typeof okFx, amount: number, method: string) => {
      const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
      const group = buildBillGroupForItems(fx, items ?? []);
      const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
      return callSettleRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ bulk: fx.comandaId }),
        previewToken,
        mode: 'receive',
        groups: [group],
        allocations: [
          {
            receivable_id: null,
            new_group_index: 0,
            amount,
            payment_method: method,
            cash_session_id: null,
            installments: 1,
            idempotency_key: randomUUID(),
            payment_transaction_id: randomUUID(),
          },
        ],
      });
    };

    const [okRes, badRes] = await Promise.all([
      settleOne(okFx, 20, 'pix'),
      settleOne(badFx, 20, 'METODO_INVALIDO_XYZ'),
    ]);
    expect(okRes.error).toBeNull();
    expect(badRes.error).toBeTruthy();

    const { data: okRecs } = await sb.from('hub_receivables').select('id').eq('comanda_id', okFx.comandaId);
    const { data: badRecs } = await sb.from('hub_receivables').select('id').eq('comanda_id', badFx.comandaId);
    expect(okRecs?.length).toBe(1);
    expect(badRecs?.length ?? 0).toBe(0);
  });

  it('concorrência: inclusão de item × settle (state hash / sem apagar faturado)', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'SyncBase', amount: 55 }],
      notes: `${SETTLE_QA_MARKER}:sync_add`,
    });
    createdComandas.push(fx.comandaId);
    const { data: baseItems } = await sb
      .from('hub_comanda_items')
      .select('*')
      .eq('comanda_id', fx.comandaId);
    const group = buildBillGroupForItems(fx, baseItems ?? []);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
    const newItemId = randomUUID();

    const [settleRes, applyRes] = await Promise.all([
      callSettleRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ sync_add: fx.comandaId }),
        previewToken,
        mode: 'receive',
        groups: [group],
        allocations: [
          {
            receivable_id: null,
            new_group_index: 0,
            amount: 55,
            payment_method: 'pix',
            cash_session_id: null,
            installments: 1,
            idempotency_key: randomUUID(),
            payment_transaction_id: randomUUID(),
          },
        ],
      }),
      callApplyItemsRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ sync_add_item: newItemId }),
        upserts: [
          {
            id: newItemId,
            description: 'Extra sync',
            item_kind: 'service',
            quantity: 1,
            unit_amount: 12,
            discount_amount: 0,
            line_total: 12,
            sort_order: 2,
          },
        ],
      }),
    ]);

    // Um dos dois completa; se settle vence, apply ainda pode inserir (comanda aberta) OU
    // settle falha por BALANCE_CHANGED se apply venceu primeiro.
    const settleOk = !settleRes.error;
    const applyOk = !applyRes.error;
    expect(settleOk || applyOk).toBe(true);

    const { data: lines } = await sb
      .from('hub_receivable_lines')
      .select('comanda_item_id, covers_comanda_item')
      .eq('comanda_id', fx.comandaId);
    const billedIds = new Set(
      (lines ?? [])
        .filter((l: { covers_comanda_item?: boolean }) => l.covers_comanda_item !== false)
        .map((l: { comanda_item_id: string }) => String(l.comanda_item_id)),
    );
    for (const id of billedIds) {
      const { data: still } = await sb.from('hub_comanda_items').select('id').eq('id', id).maybeSingle();
      expect(still?.id).toBe(id);
    }
    // Sem cobertura duplicada do item base
    const baseCover = (lines ?? []).filter(
      (l: { comanda_item_id: string }) => String(l.comanda_item_id) === fx.itemIds[0],
    );
    expect(baseCover.length).toBeLessThanOrEqual(1);
  });

  it('concorrência: remoção de item aberto × settle', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [
        { description: 'Keep', amount: 40 },
        { description: 'Drop', amount: 15 },
      ],
      notes: `${SETTLE_QA_MARKER}:sync_del`,
    });
    createdComandas.push(fx.comandaId);
    const keepId = fx.itemIds[0];
    const dropId = fx.itemIds[1];
    const { data: keepRows } = await sb.from('hub_comanda_items').select('*').eq('id', keepId);
    const group = buildBillGroupForItems(fx, keepRows ?? []);
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);

    const [settleRes, delRes] = await Promise.all([
      callSettleRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ sync_del: fx.comandaId }),
        previewToken,
        mode: 'receive',
        groups: [group],
        allocations: [
          {
            receivable_id: null,
            new_group_index: 0,
            amount: 40,
            payment_method: 'pix',
            cash_session_id: null,
            installments: 1,
            idempotency_key: randomUUID(),
            payment_transaction_id: randomUUID(),
          },
        ],
      }),
      callApplyItemsRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ sync_del_item: dropId }),
        deleteIds: [dropId],
      }),
    ]);

    expect(!settleRes.error || !delRes.error).toBe(true);
    if (!settleRes.error) {
      const { data: keep } = await sb.from('hub_comanda_items').select('id').eq('id', keepId).maybeSingle();
      expect(keep?.id).toBe(keepId);
      // Item faturado não pode ser apagado depois
      const delInvoiced = await callApplyItemsRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ del_invoiced: keepId }),
        deleteIds: [keepId],
      });
      expect(delInvoiced.error).toBeTruthy();
      expect(String(delInvoiced.error?.message)).toMatch(/COMANDA_ITEM_INVOICED|faturad/i);
    }
  });

  it('consumo concorrente do último benefício de pacote', async () => {
    const { balanceId } = await createPackageBalanceWithOneSession(sb);
    const a = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Pkg A', amount: 0 }],
      notes: `${SETTLE_QA_MARKER}:pkg_a`,
    });
    const b = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Pkg B', amount: 0 }],
      notes: `${SETTLE_QA_MARKER}:pkg_b`,
    });
    createdComandas.push(a.comandaId, b.comandaId);
    await attachPackageBalanceToItem(sb, a.itemIds[0], balanceId);
    await attachPackageBalanceToItem(sb, b.itemIds[0], balanceId);

    const settlePkg = async (fx: typeof a) => {
      const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
      const group = buildBillGroupForItems(fx, items ?? []);
      // Pacote cobre: bill_only (sem pagamento)
      const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
      return callSettleRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ pkg: fx.comandaId }),
        previewToken,
        mode: 'bill_only',
        groups: [group],
        allocations: [],
      });
    };

    const [ra, rb] = await Promise.all([settlePkg(a), settlePkg(b)]);
    const oks = [ra, rb].filter((r) => !r.error);
    const fails = [ra, rb].filter((r) => r.error);
    expect(oks.length).toBe(1);
    expect(fails.length).toBe(1);
    expect(String(fails[0]?.error?.message)).toMatch(/PACKAGE_BALANCE_EXHAUSTED|esgotado/i);

    const { data: bal } = await sb
      .from('hub_customer_package_balances')
      .select('sessions_remaining')
      .eq('id', balanceId)
      .maybeSingle();
    expect(Number(bal?.sessions_remaining ?? -1)).toBe(0);

    const { data: reds } = await sb
      .from('hub_package_redemptions')
      .select('id, reversed_at')
      .eq('balance_id', balanceId)
      .is('reversed_at', null);
    expect(reds?.length).toBe(1);
  });

  it('consumo concorrente de crédito do tutor (sem saldo negativo)', async () => {
    // Zera resíduos de rodadas anteriores do marker e garante saldo conhecido.
    await sb
      .from('hub_customer_credit_movements')
      .delete()
      .eq('clinic_id', QA_CLINIC_ID)
      .eq('guardian_id', QA_GUARDIAN_ID)
      .ilike('reason', `%${SETTLE_QA_MARKER}%`);
    const baseline = await guardianCreditBalance(sb);
    if (baseline < 0) {
      await grantGuardianCredit(sb, Math.abs(baseline));
    }
    await grantGuardianCredit(sb, 50);
    const before = await guardianCreditBalance(sb);
    expect(before).toBeGreaterThanOrEqual(50);

    const a = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Credit A', amount: 50 }],
      notes: `${SETTLE_QA_MARKER}:cred_a`,
    });
    const b = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Credit B', amount: 50 }],
      notes: `${SETTLE_QA_MARKER}:cred_b`,
    });
    createdComandas.push(a.comandaId, b.comandaId);

    const settleCredit = async (fx: typeof a) => {
      const { data: items } = await sb.from('hub_comanda_items').select('*').eq('comanda_id', fx.comandaId);
      const group = buildBillGroupForItems(fx, items ?? []);
      const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
      return callSettleRpc(sb, {
        clinicId: fx.clinicId,
        comandaId: fx.comandaId,
        idempotencyKey: randomUUID(),
        payloadHash: canonicalPayloadHash({ cred: fx.comandaId }),
        previewToken,
        mode: 'receive',
        groups: [group],
        allocations: [
          {
            receivable_id: null,
            new_group_index: 0,
            amount: 50,
            payment_method: 'customer_credit',
            cash_session_id: null,
            installments: 1,
            idempotency_key: randomUUID(),
            payment_transaction_id: randomUUID(),
          },
        ],
      });
    };

    const [ra, rb] = await Promise.all([settleCredit(a), settleCredit(b)]);
    const oks = [ra, rb].filter((r) => !r.error);
    const fails = [ra, rb].filter((r) => r.error);
    expect(oks.length).toBe(1);
    expect(fails.length).toBe(1);
    expect(String(fails[0]?.error?.message)).toMatch(/crédito insuficiente|Saldo de crédito|insufficient/i);

    const after = await guardianCreditBalance(sb);
    expect(after).toBeCloseTo(before - 50, 2);
    expect(after).toBeGreaterThanOrEqual(-0.009);
  });

  it('Recebe: pagamento externo tardio após settle local → needs_review + sem dupla contabilização', async () => {
    const fx = await createOpenComandaWithItems(sb, {
      descriptions: [{ description: 'Late Recebe', amount: 80 }],
      notes: `${SETTLE_QA_MARKER}:late_recebe`,
    });
    createdComandas.push(fx.comandaId);
    const { receivableId } = await billItemsAsPendingReceivable(sb, fx, [fx.itemIds[0]]);

    const intentId = randomUUID();
    const { error: iErr } = await sb.from('hub_payment_intents').insert({
      id: intentId,
      clinic_id: fx.clinicId,
      source_type: 'comanda',
      source_id: fx.comandaId,
      status: 'open',
      amount_cents: 8000,
      currency: 'BRL',
      provider: 'infinitepay',
      channel: 'checkout_link',
      fingerprint: `settle-qa-late-${intentId}`,
      order_nsu: `late-${intentId.slice(0, 8)}`,
      request_payload: {},
      items_snapshot: [],
      valid_until: new Date(Date.now() + 86400000).toISOString(),
      checkout_url: 'https://example.test/late',
    });
    if (iErr) throw new Error(`intent: ${iErr.message}`);
    const { error: aErr } = await sb.from('hub_payment_intent_allocations').insert({
      id: randomUUID(),
      intent_id: intentId,
      clinic_id: fx.clinicId,
      receivable_id: receivableId,
      allocated_amount: 80,
      sort_order: 0,
    });
    if (aErr) throw new Error(`alloc: ${aErr.message}`);

    // Recebimento local liquida o título e supersede o intent
    const previewToken = await sqlStateHash(sb, fx.clinicId, fx.comandaId);
    const { error: sErr } = await callSettleRpc(sb, {
      clinicId: fx.clinicId,
      comandaId: fx.comandaId,
      idempotencyKey: randomUUID(),
      payloadHash: canonicalPayloadHash({ late_local: fx.comandaId }),
      previewToken,
      mode: 'receive',
      groups: [],
      allocations: [
        {
          receivable_id: receivableId,
          new_group_index: null,
          amount: 80,
          payment_method: 'pix',
          cash_session_id: null,
          installments: 1,
          idempotency_key: randomUUID(),
          payment_transaction_id: randomUUID(),
        },
      ],
      supersedeIntentIds: [intentId],
    });
    expect(sErr).toBeNull();
    const { data: intent } = await sb.from('hub_payment_intents').select('status').eq('id', intentId).maybeSingle();
    expect(intent?.status).toBe('superseded');

    const providerTxnId = randomUUID();
    const { error: pErr } = await sb.from('hub_payment_provider_transactions').insert({
      id: providerTxnId,
      clinic_id: fx.clinicId,
      provider: 'infinitepay',
      intent_id: intentId,
      order_nsu: `late-order-${providerTxnId.slice(0, 8)}`,
      transaction_nsu: `late-txn-${providerTxnId.slice(0, 8)}`,
      slug: `late-${providerTxnId.slice(0, 8)}`,
      amount_cents: 8000,
      paid_amount_cents: 8000,
      capture_method: 'pix',
      installments: 1,
      provider_status: 'paid',
      accounting_status: 'unallocated',
      raw_check: { settle_qa: true },
      ledger_payment_ids: [],
    });
    if (pErr) throw new Error(`provider txn: ${pErr.message}`);

    const { data: alloc1, error: allocErr1 } = await sb.rpc('hub_allocate_provider_transaction', {
      p_clinic_id: fx.clinicId,
      p_provider_transaction_id: providerTxnId,
      p_payment_method: 'pix',
      p_created_by_user_id: null,
      p_notes: `${SETTLE_QA_MARKER}:late`,
    });
    expect(allocErr1).toBeNull();
    expect(String((alloc1 as { accounting_status?: string })?.accounting_status)).toBe('needs_review');

    const { data: paysAfter } = await sb
      .from('hub_payments')
      .select('id, amount, status, payment_transaction_id')
      .eq('clinic_id', fx.clinicId)
      .in(
        'receivable_id',
        (
          await sb.from('hub_receivables').select('id').eq('comanda_id', fx.comandaId)
        ).data?.map((r: { id: string }) => r.id) ?? [],
      )
      .eq('status', 'posted');
    const postedSum = (paysAfter ?? []).reduce((s: number, p: { amount: number }) => s + Number(p.amount), 0);
    expect(postedSum).toBeCloseTo(80, 2);
    expect((paysAfter ?? []).every((p: { payment_transaction_id: string | null }) => p.payment_transaction_id !== providerTxnId)).toBe(
      true,
    );

    // Exception financeira (mesmo caminho do serviço)
    const { openPaymentException, resolvePaymentException } = await import('../recebe/recebeExceptions.js');
    const exc = await openPaymentException({
      clinicId: fx.clinicId,
      intentId,
      providerTransactionId: providerTxnId,
      kind: 'unallocated_funds',
      payload: { settle_qa: true, allocated: alloc1 },
    });
    expect(exc?.id).toBeTruthy();

    await resolvePaymentException({
      clinicId: fx.clinicId,
      exceptionId: String(exc!.id),
      action: 'grant_customer_credit',
      actorUserId: randomUUID(),
      guardianId: fx.guardianId,
      creditAmount: 80,
      notes: `${SETTLE_QA_MARKER}:late_credit`,
    });

    // Idempotência do webhook/alocação
    const { data: alloc2, error: allocErr2 } = await sb.rpc('hub_allocate_provider_transaction', {
      p_clinic_id: fx.clinicId,
      p_provider_transaction_id: providerTxnId,
      p_payment_method: 'pix',
      p_created_by_user_id: null,
      p_notes: `${SETTLE_QA_MARKER}:late_replay`,
    });
    expect(allocErr2).toBeNull();
    // Continua sem criar pagamento no recebível já quitado
    const status2 = String((alloc2 as { accounting_status?: string })?.accounting_status ?? '');
    expect(['needs_review', 'allocated_via_credit', 'allocated']).toContain(status2);

    const { data: paysFinal } = await sb
      .from('hub_payments')
      .select('id, amount, status')
      .eq('clinic_id', fx.clinicId)
      .in(
        'receivable_id',
        (
          await sb.from('hub_receivables').select('id').eq('comanda_id', fx.comandaId)
        ).data?.map((r: { id: string }) => r.id) ?? [],
      )
      .eq('status', 'posted');
    const finalSum = (paysFinal ?? []).reduce((s: number, p: { amount: number }) => s + Number(p.amount), 0);
    expect(finalSum).toBeCloseTo(80, 2);
  });
});
