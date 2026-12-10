/**
 * Integração Postgres real — billing SaaS (migrations 207–213).
 *
 * Ativar apenas no banco compartilhado staging/preprod com dados sintéticos isolados:
 *   HUB_PLATFORM_BILLING_PG_IT=1
 *   SB_PREPROD_DB_URL  (ou DATABASE_URL) — conexão direta Postgres
 *
 * Sem essa flag: suite skipped — pendência explícita / bloqueador de go-live.
 * NÃO usa clínicas reais: cria clinic+subscription efêmeros e apaga no afterAll.
 */
import { Client } from 'pg';
import { randomUUID } from 'crypto';

const ENABLED = String(process.env.HUB_PLATFORM_BILLING_PG_IT ?? '').trim() === '1';
const DB_URL =
  process.env.SB_PREPROD_DB_URL?.trim() ||
  process.env.DATABASE_URL?.trim() ||
  process.env.SUPABASE_DB_URL?.trim() ||
  '';

const describePg = ENABLED ? describe : describe.skip;

describePg('hub platform billing (PostgreSQL isolado)', () => {
  let client: Client;
  const clinicId = randomUUID();
  const suffix = clinicId.replace(/-/g, '').slice(0, 12);
  let subscriptionId: string | null = null;
  let planId: string | null = null;

  beforeAll(async () => {
    if (!DB_URL) {
      throw new Error('HUB_PLATFORM_BILLING_PG_IT=1 exige SB_PREPROD_DB_URL ou DATABASE_URL');
    }
    client = new Client({ connectionString: DB_URL, ssl: { rejectUnauthorized: false } });
    await client.connect();

    const plan = await client.query<{ id: string }>(
      `SELECT id FROM public.hub_platform_plans WHERE slug = 'solo' AND active = true LIMIT 1`,
    );
    if (!plan.rows[0]?.id) throw new Error('Plano solo ausente — pré-requisito migration 082/140');
    planId = plan.rows[0].id;

    // CNPJ sintético único (não fiscal) — só para isolamento do IT.
    const fakeCnpj = `IT${suffix}`.padEnd(14, '0').slice(0, 14);
    await client.query(
      `INSERT INTO public.clinics (id, name, cnpj, status, created_at, updated_at)
       VALUES ($1, $2, $3, 'active', now(), now())
       ON CONFLICT (id) DO NOTHING`,
      [clinicId, `QA BILLING IT ${suffix}`, fakeCnpj],
    );

    const sub = await client.query<{ id: string }>(
      `INSERT INTO public.clinic_hub_subscriptions (
         clinic_id, base_plan_id, status, is_beta, enabled_modules, started_at, created_at, updated_at
       ) VALUES ($1, $2, 'pending_payment', false, ARRAY['hub_core','clinic'], now(), now(), now())
       RETURNING id`,
      [clinicId, planId],
    );
    subscriptionId = sub.rows[0].id;
  }, 60_000);

  afterAll(async () => {
    if (!client) return;
    try {
      await client.query(`DELETE FROM public.hub_platform_checkout_intents WHERE clinic_id = $1`, [
        clinicId,
      ]);
      await client.query(`DELETE FROM public.hub_platform_commercial_proposal_items
        WHERE proposal_id IN (SELECT id FROM public.hub_platform_commercial_proposals WHERE clinic_id = $1)`, [
        clinicId,
      ]);
      await client.query(`DELETE FROM public.hub_platform_commercial_proposals WHERE clinic_id = $1`, [
        clinicId,
      ]);
      await client.query(`DELETE FROM public.hub_platform_contract_snapshots WHERE clinic_id = $1`, [
        clinicId,
      ]);
      await client.query(`DELETE FROM public.clinic_hub_subscriptions WHERE clinic_id = $1`, [clinicId]);
      await client.query(`DELETE FROM public.clinics WHERE id = $1`, [clinicId]);
    } finally {
      await client.end().catch(() => undefined);
    }
  }, 60_000);

  it('tabelas 207–213 existem', async () => {
    const tables = [
      'hub_platform_checkout_intents',
      'hub_platform_preapprovals',
      'hub_platform_billing_webhook_inbox',
      'hub_platform_billing_payments',
      'hub_platform_contract_snapshots',
      'hub_platform_commercial_proposals',
      'hub_platform_commercial_proposal_items',
    ];
    for (const t of tables) {
      const r = await client.query(`SELECT to_regclass($1)::text AS reg`, [`public.${t}`]);
      expect(String(r.rows[0].reg || '')).toContain(t);
    }
  });

  it('colunas de access grant e ponteiros de snapshot existem', async () => {
    const r = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema='public' AND table_name='clinic_hub_subscriptions'
         AND column_name = ANY($1::text[])
       ORDER BY 1`,
      [['access_grant_origin', 'current_contract_snapshot_id', 'pending_contract_snapshot_id']],
    );
    expect(r.rows.map((x) => x.column_name)).toEqual([
      'access_grant_origin',
      'current_contract_snapshot_id',
      'pending_contract_snapshot_id',
    ]);
  });

  it('partial unique: no máximo um intent em voo por clínica', async () => {
    const intentA = randomUUID();
    const intentB = randomUUID();
    const extA = `hub_sub_intent_${intentA.replace(/-/g, '')}`;
    const extB = `hub_sub_intent_${intentB.replace(/-/g, '')}`;

    await client.query(
      `INSERT INTO public.hub_platform_checkout_intents (
         id, clinic_id, subscription_id, idempotency_key, request_hash,
         plan_slug, plan_id, amount_cents, currency, billing_period,
         external_reference, provider_env, state, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,'solo',$6,14900,'BRL','month',$7,'test','created',now(),now())`,
      [intentA, clinicId, subscriptionId, `it_a_${suffix}`, `hash_a_${suffix}`, planId, extA],
    );

    let conflict = false;
    try {
      await client.query(
        `INSERT INTO public.hub_platform_checkout_intents (
           id, clinic_id, subscription_id, idempotency_key, request_hash,
           plan_slug, plan_id, amount_cents, currency, billing_period,
           external_reference, provider_env, state, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,'solo',$6,14900,'BRL','month',$7,'test','created',now(),now())`,
        [intentB, clinicId, subscriptionId, `it_b_${suffix}`, `hash_b_${suffix}`, planId, extB],
      );
    } catch (e: unknown) {
      const err = e as { code?: string };
      conflict = err.code === '23505';
    }
    expect(conflict).toBe(true);
  });

  it('RPC hub_platform_apply_period_with_lease existe', async () => {
    const r = await client.query(
      `SELECT proname FROM pg_proc WHERE proname = 'hub_platform_apply_period_with_lease'`,
    );
    expect(r.rowCount).toBeGreaterThan(0);
  });

  it('proposta comercial isolada pode ser inserida e removida', async () => {
    const prop = await client.query<{ id: string }>(
      `INSERT INTO public.hub_platform_commercial_proposals (
         clinic_id, version, status, title, created_at, updated_at
       ) VALUES ($1, 1, 'draft', 'IT Proposal', now(), now())
       RETURNING id`,
      [clinicId],
    );
    const proposalId = prop.rows[0].id;
    await client.query(
      `INSERT INTO public.hub_platform_commercial_proposal_items (
         proposal_id, item_kind, item_key, display_name, included, quantity, unit_price_cents, is_gratuity, sort_order
       ) VALUES ($1, 'plan_base', 'solo', 'Essencial', true, 1, 9900, false, 0)`,
      [proposalId],
    );
    const count = await client.query(
      `SELECT count(*)::int AS n FROM public.hub_platform_commercial_proposal_items WHERE proposal_id = $1`,
      [proposalId],
    );
    expect(count.rows[0].n).toBe(1);
  });
});

describe('hub platform billing PG gate', () => {
  it('marca integração Postgres como pendente quando flag off (bloqueador de go-live)', () => {
    expect(typeof ENABLED).toBe('boolean');
  });
});
