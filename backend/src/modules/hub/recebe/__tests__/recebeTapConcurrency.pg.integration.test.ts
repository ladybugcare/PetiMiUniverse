/**
 * Integração PostgreSQL das migrations 224 e 225 do InfiniteTap.
 *
 * Execução local, somente contra banco descartável:
 *   HUB_RECEBE_PG_IT=1 HUB_RECEBE_PG_URL=postgresql://postgres@127.0.0.1:55439/postgres \
 *     npx jest --config jest.config.ts src/modules/hub/recebe/__tests__/recebeTapConcurrency.pg.integration.test.ts
 *
 * O teste cria um banco temporário próprio e o remove ao final.
 * Recusa URLs que não sejam locais.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';

const ENABLED = process.env.HUB_RECEBE_PG_IT === '1';
const URL = process.env.HUB_RECEBE_PG_URL || '';
const describePg = ENABLED ? describe : describe.skip;

const MIGRATIONS = path.resolve(__dirname, '../../../../../database_migrations/petimi_hub');
const migration = (file: string) => readFileSync(path.join(MIGRATIONS, file), 'utf8');

const ROLLBACK_225 = `
DROP TRIGGER IF EXISTS trg_hub_payments_tap_guard ON public.hub_payments;
DROP TRIGGER IF EXISTS trg_hub_payment_intents_tap_guard ON public.hub_payment_intents;
DROP FUNCTION IF EXISTS public.hub_recebe_guard_manual_payment();
DROP FUNCTION IF EXISTS public.hub_recebe_guard_intent_insert();
DROP FUNCTION IF EXISTS public.hub_recebe_intent_receivables(uuid, uuid, text, uuid, jsonb);
DROP FUNCTION IF EXISTS public.hub_recebe_receivable_intents(uuid, uuid);
DROP FUNCTION IF EXISTS public.hub_recebe_intent_block_reason(uuid, uuid);
DROP FUNCTION IF EXISTS public.hub_recebe_tap_source_blocked(uuid, text, uuid);
DROP FUNCTION IF EXISTS public.hub_recebe_lock_keys(text[]);
DROP FUNCTION IF EXISTS public.hub_recebe_allocation_idempotency(uuid, uuid);
`;

const SCHEMA = `
CREATE TABLE public.hub_receivables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  comanda_id uuid,
  final_amount numeric(14,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',
  deleted_at timestamptz,
  returned_amount numeric(14,2) NOT NULL DEFAULT 0,
  cancel_rebill boolean,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.hub_charge_bundle_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id uuid NOT NULL,
  receivable_id uuid NOT NULL
);
CREATE TABLE public.hub_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  receivable_id uuid NOT NULL,
  amount numeric(14,2) NOT NULL,
  payment_method text NOT NULL,
  status text NOT NULL DEFAULT 'posted',
  idempotency_key uuid,
  notes text
);
CREATE TABLE public.hub_payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  provider text NOT NULL DEFAULT 'infinitepay' CHECK (provider IN ('infinitepay')),
  channel text NOT NULL DEFAULT 'checkout_link' CHECK (channel IN ('checkout_link', 'infinite_tap')),
  source_type text NOT NULL CHECK (source_type IN ('comanda', 'charge_bundle')),
  source_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'creating', 'creation_unknown', 'open', 'superseded', 'expired', 'cancelled_locally')),
  order_nsu text NOT NULL,
  amount_cents integer NOT NULL,
  items_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, order_nsu)
);
CREATE UNIQUE INDEX uniq_hub_payment_intents_open_source
  ON public.hub_payment_intents (clinic_id, source_type, source_id)
  WHERE status IN ('open', 'creating', 'creation_unknown');
CREATE TABLE public.hub_payment_intent_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  intent_id uuid NOT NULL,
  clinic_id uuid NOT NULL,
  receivable_id uuid NOT NULL,
  allocated_amount numeric(14,2) NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  UNIQUE (intent_id, receivable_id)
);
CREATE TABLE public.hub_payment_provider_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  provider text NOT NULL DEFAULT 'infinitepay' CHECK (provider IN ('infinitepay')),
  intent_id uuid,
  transaction_nsu text NOT NULL,
  provider_status text NOT NULL DEFAULT 'paid',
  accounting_status text NOT NULL DEFAULT 'unallocated',
  UNIQUE (clinic_id, transaction_nsu)
);
CREATE TABLE public.hub_payment_intent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  intent_id uuid,
  event_type text NOT NULL,
  details_sanitized jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE public.hub_payment_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  intent_id uuid,
  provider_transaction_id uuid,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'open'
);
CREATE TABLE public.hub_payment_tap_handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL,
  intent_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  claimed_at timestamptz,
  return_payload jsonb NOT NULL DEFAULT '{}'::jsonb
);
`;

type Fixture = {
  clinic: string;
  comanda: string;
  receivable: string;
};

describePg('InfiniteTap — migrations 224/225 e concorrência em PostgreSQL', () => {
  const dbName = `petmi_tap_it_${Date.now()}`;
  let admin: Client;
  let db: Client;
  let db2: Client;

  const connect = async () => {
    const url = new globalThis.URL(URL);
    url.pathname = `/${dbName}`;
    const client = new Client({ connectionString: url.toString() });
    await client.connect();
    return client;
  };

  beforeAll(async () => {
    const host = new globalThis.URL(URL).hostname;
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
      throw new Error('O teste de integração só executa em PostgreSQL local');
    }
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    db = await connect();
    db2 = await connect();
    await db.query(SCHEMA);
  });

  afterAll(async () => {
    await db?.end();
    await db2?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
      await admin.end();
    }
  });

  async function fixture(client: Client = db): Promise<Fixture> {
    const clinic = randomUUID();
    const comanda = randomUUID();
    const receivable = randomUUID();
    await client.query(
      'INSERT INTO hub_receivables (id, clinic_id, comanda_id, final_amount) VALUES ($1, $2, $3, 1)',
      [receivable, clinic, comanda],
    );
    return { clinic, comanda, receivable };
  }

  async function insertIntent(
    client: Client,
    f: Fixture,
    opts: {
      channel?: 'infinite_tap' | 'checkout_link';
      sourceType?: 'comanda' | 'charge_bundle';
      sourceId?: string;
      status?: string;
      receivable?: string;
      id?: string;
    } = {},
  ) {
    const id = opts.id || randomUUID();
    await client.query(
      `INSERT INTO hub_payment_intents
        (id, clinic_id, channel, source_type, source_id, status, order_nsu, amount_cents, items_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 100, $8::jsonb)`,
      [
        id,
        f.clinic,
        opts.channel || 'infinite_tap',
        opts.sourceType || 'comanda',
        opts.sourceId || f.comanda,
        opts.status || 'open',
        id,
        JSON.stringify([{ receivable_id: opts.receivable || f.receivable, allocated_amount: 1 }]),
      ],
    );
    return id;
  }

  async function manualPayment(client: Client, f: Fixture, key: string | null = null) {
    await client.query(
      `INSERT INTO hub_payments (clinic_id, receivable_id, amount, payment_method, idempotency_key)
       VALUES ($1, $2, 1, 'cash', $3)`,
      [f.clinic, f.receivable, key],
    );
  }

  it('migration 224 preserva os status existentes e aceita completed', async () => {
    const f = await fixture();
    await db.query('DROP TRIGGER IF EXISTS trg_hub_payment_intents_tap_guard ON public.hub_payment_intents');
    const id = await insertIntent(db, f, { status: 'expired' });
    await expect(db.query("UPDATE hub_payment_intents SET status = 'completed' WHERE id = $1", [id])).rejects.toThrow(
      /hub_payment_intents_status_check/,
    );
    await db.query(migration('224_hub_recebe_tap_intent_completed.sql'));
    const before = await db.query('SELECT status FROM hub_payment_intents WHERE id = $1', [id]);
    expect(before.rows[0].status).toBe('expired');
    await db.query("UPDATE hub_payment_intents SET status = 'completed' WHERE id = $1", [id]);
    const after = await db.query('SELECT status FROM hub_payment_intents WHERE id = $1', [id]);
    expect(after.rows[0].status).toBe('completed');
  });

  it('migration 225 aplica sobre os dados existentes sem alterá-los', async () => {
    const before = await db.query('SELECT id, status FROM hub_payment_intents ORDER BY id');
    await db.query(migration('225_hub_recebe_tap_concurrency_guards.sql'));
    await db.query(migration('225_hub_recebe_tap_concurrency_guards.sql'));
    const after = await db.query('SELECT id, status FROM hub_payment_intents ORDER BY id');
    expect(after.rows).toEqual(before.rows);
  });

  it('duas cobranças Tap concorrentes na mesma comanda: apenas uma é gravada', async () => {
    const f = await fixture();
    await db.query('BEGIN');
    await db2.query('BEGIN');
    await insertIntent(db, f);
    const second = insertIntent(db2, f).then(
      () => 'gravada',
      (e: Error) => e.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.query('COMMIT');
    const result = await second;
    await db2.query('ROLLBACK');
    expect(result).toMatch(/uniq_hub_payment_intents_open_source|bloqueada/);
    const count = await db.query(
      "SELECT count(*)::int AS n FROM hub_payment_intents WHERE clinic_id = $1 AND status = 'open'",
      [f.clinic],
    );
    expect(count.rows[0].n).toBe(1);
  });

  it('Tap na comanda e link no lote concorrentes sobre o mesmo recebível: apenas um fica aberto', async () => {
    const f = await fixture();
    const bundle = randomUUID();
    await db.query('INSERT INTO hub_charge_bundle_items (bundle_id, receivable_id) VALUES ($1, $2)', [
      bundle,
      f.receivable,
    ]);
    await db.query('BEGIN');
    await db2.query('BEGIN');
    await insertIntent(db, f);
    const second = insertIntent(db2, f, {
      channel: 'checkout_link',
      sourceType: 'charge_bundle',
      sourceId: bundle,
      status: 'creating',
    }).then(
      () => 'gravada',
      (e: Error) => e.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.query('COMMIT');
    expect(await second).toMatch(/bloqueada/);
    await db2.query('ROLLBACK');
  });

  it('baixa manual concorrente com criação de cobrança Tap é bloqueada', async () => {
    const f = await fixture();
    await db.query('BEGIN');
    await db2.query('BEGIN');
    await insertIntent(db, f);
    const payment = manualPayment(db2, f).then(
      () => 'gravada',
      (e: Error) => e.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.query('COMMIT');
    expect(await payment).toMatch(/Baixa manual bloqueada/);
    await db2.query('ROLLBACK');
  });

  it('cobrança Tap criada enquanto a baixa manual está em andamento aguarda e é bloqueada pelo recebível quitado', async () => {
    const f = await fixture();
    await db.query('BEGIN');
    await db2.query('BEGIN');
    await manualPayment(db, f);
    await db.query("UPDATE hub_receivables SET status = 'paid' WHERE id = $1", [f.receivable]);
    const charge = insertIntent(db2, f).then(
      () => 'gravada',
      (e: Error) => e.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.query('COMMIT');
    expect(await charge).toMatch(/quitado/);
    await db2.query('ROLLBACK');
  });

  it('pagamento confirmado pendente de alocação bloqueia novo link', async () => {
    const f = await fixture();
    const paidIntent = await insertIntent(db, f, { status: 'completed' });
    const txn = randomUUID();
    await db.query(
      `INSERT INTO hub_payment_provider_transactions (id, clinic_id, intent_id, transaction_nsu, accounting_status)
       VALUES ($1, $2, $3, $4, 'unallocated')`,
      [txn, f.clinic, paidIntent, `nsu-${txn}`],
    );
    await expect(insertIntent(db, f, { channel: 'checkout_link', status: 'creating' })).rejects.toThrow(
      /unresolved_payment/,
    );
  });

  it('Tap usado no celular, expirado e sem confirmação bloqueia nova cobrança e baixa manual', async () => {
    const f = await fixture();
    const intent = await insertIntent(db, f, { status: 'expired' });
    await db.query(
      `INSERT INTO hub_payment_tap_handoffs (clinic_id, intent_id, status, claimed_at)
       VALUES ($1, $2, 'expired', now())`,
      [f.clinic, intent],
    );
    await expect(insertIntent(db, f)).rejects.toThrow(/tap_payment_unconfirmed/);
    await expect(insertIntent(db, f, { channel: 'checkout_link', status: 'creating' })).rejects.toThrow(
      /tap_payment_unconfirmed/,
    );
    await expect(manualPayment(db, f)).rejects.toThrow(/tap_payment_unconfirmed/);

    await db.query(
      `INSERT INTO hub_payment_intent_events (clinic_id, intent_id, event_type)
       VALUES ($1, $2, 'tap_no_payment_confirmed')`,
      [f.clinic, intent],
    );
    await expect(manualPayment(db, f)).resolves.toBeUndefined();
    await db.query("DELETE FROM hub_payments WHERE clinic_id = $1", [f.clinic]);
    await expect(insertIntent(db, f)).resolves.toBeDefined();
  });

  it('pagamento tardio em intent cancelado fica em revisão e impede nova cobrança', async () => {
    const f = await fixture();
    const intent = await insertIntent(db, f, { status: 'cancelled_locally' });
    await db.query(
      `INSERT INTO hub_payment_provider_transactions (clinic_id, intent_id, transaction_nsu, accounting_status)
       VALUES ($1, $2, $3, 'needs_review')`,
      [f.clinic, intent, `late-${intent}`],
    );
    await expect(insertIntent(db, f)).rejects.toThrow(/unresolved_payment/);
    await expect(manualPayment(db, f)).rejects.toThrow(/unresolved_payment/);
  });

  it('alocação legítima da transação é permitida, e divergência aberta a bloqueia', async () => {
    const f = await fixture();
    const intent = await insertIntent(db, f, { status: 'open' });
    await db.query(
      'INSERT INTO hub_payment_intent_allocations (intent_id, clinic_id, receivable_id, allocated_amount) VALUES ($1, $2, $3, 1)',
      [intent, f.clinic, f.receivable],
    );
    const txn = randomUUID();
    await db.query(
      `INSERT INTO hub_payment_provider_transactions (id, clinic_id, intent_id, transaction_nsu)
       VALUES ($1, $2, $3, $4)`,
      [txn, f.clinic, intent, `alloc-${txn}`],
    );
    const key = await db.query('SELECT public.hub_recebe_allocation_idempotency($1, $2) AS k', [txn, f.receivable]);
    const expected = await db.query(
      `SELECT (
        substr(md5($1::text || ':' || $2::text), 1, 8) || '-' ||
        substr(md5($1::text || ':' || $2::text), 9, 4) || '-' ||
        '5' || substr(md5($1::text || ':' || $2::text), 13, 3) || '-' ||
        'a' || substr(md5($1::text || ':' || $2::text), 17, 3) || '-' ||
        substr(md5($1::text || ':' || $2::text), 21, 12)
      )::uuid AS k`,
      [txn, f.receivable],
    );
    expect(key.rows[0].k).toBe(expected.rows[0].k);

    await db.query(
      `INSERT INTO hub_payment_exceptions (clinic_id, intent_id, provider_transaction_id, kind)
       VALUES ($1, $2, $3, 'amount_mismatch')`,
      [f.clinic, intent, txn],
    );
    await expect(manualPayment(db, f, key.rows[0].k)).rejects.toThrow(/divergência/);
    await db.query("UPDATE hub_payment_exceptions SET status = 'resolved' WHERE clinic_id = $1", [f.clinic]);
    await expect(manualPayment(db, f, key.rows[0].k)).resolves.toBeUndefined();

    await db.query("UPDATE hub_payment_provider_transactions SET provider_status = 'refund_reported' WHERE id = $1", [
      txn,
    ]);
    await db.query('DELETE FROM hub_payments WHERE clinic_id = $1', [f.clinic]);
    await expect(manualPayment(db, f, key.rows[0].k)).rejects.toThrow(/estorno externo/);
  });

  it('colisão de NSU aberta na cobrança bloqueia a alocação', async () => {
    const f = await fixture();
    const intent = await insertIntent(db, f, { status: 'open' });
    const txn = randomUUID();
    await db.query(
      `INSERT INTO hub_payment_provider_transactions (id, clinic_id, intent_id, transaction_nsu)
       VALUES ($1, $2, $3, $4)`,
      [txn, f.clinic, intent, `col-${txn}`],
    );
    await db.query(
      `INSERT INTO hub_payment_exceptions (clinic_id, intent_id, provider_transaction_id, kind)
       VALUES ($1, $2, NULL, 'nsu_collision')`,
      [f.clinic, intent],
    );
    const key = await db.query('SELECT public.hub_recebe_allocation_idempotency($1, $2) AS k', [txn, f.receivable]);
    await expect(manualPayment(db, f, key.rows[0].k)).rejects.toThrow(/colisão de NSU/);
  });

  it('link aberto mantém a baixa manual disponível, como antes da migration', async () => {
    const f = await fixture();
    await insertIntent(db, f, { channel: 'checkout_link', status: 'open' });
    await expect(manualPayment(db, f)).resolves.toBeUndefined();
  });

  it('bloqueio de uma clínica não afeta recebível de outra clínica', async () => {
    const a = await fixture();
    const b = await fixture();
    const intent = await insertIntent(db, a, { status: 'expired' });
    await db.query(
      `INSERT INTO hub_payment_tap_handoffs (clinic_id, intent_id, status, claimed_at)
       VALUES ($1, $2, 'claimed', now())`,
      [a.clinic, intent],
    );
    await expect(insertIntent(db, a)).rejects.toThrow(/tap_payment_unconfirmed/);
    const otherIntent = await insertIntent(db, b);
    expect(otherIntent).toBeDefined();
    await db.query("UPDATE hub_payment_intents SET status = 'cancelled_locally' WHERE id = $1", [otherIntent]);
    await expect(manualPayment(db, b)).resolves.toBeUndefined();
    await expect(manualPayment(db, a)).rejects.toThrow(/tap_payment_unconfirmed/);
  });

  it('prepare-receivables concorrente: o mesmo item da comanda gera apenas uma linha de recebível', async () => {
    await db.query(`
      CREATE TABLE IF NOT EXISTS public.hub_receivable_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        receivable_id uuid NOT NULL,
        comanda_item_id uuid,
        covers_comanda_item boolean NOT NULL DEFAULT true
      );
    `);
    const indexStatement = migration('182_uniq_hub_receivable_lines_comanda_item_cover.sql').match(
      /CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_receivable_lines_comanda_item_cover[\s\S]*?;/,
    );
    if (!indexStatement) throw new Error('Índice de cobertura do item não encontrado na migration 182');
    await db.query('ALTER TABLE public.hub_receivable_lines ADD COLUMN IF NOT EXISTS covers_comanda_item boolean NOT NULL DEFAULT true');
    await db.query(indexStatement[0]);
    const index = await db.query(
      "SELECT indexname FROM pg_indexes WHERE indexname = 'uniq_hub_receivable_lines_comanda_item_cover'",
    );
    expect(index.rows).toHaveLength(1);
    const item = randomUUID();
    const first = await fixture();
    const secondReceivable = randomUUID();
    await db.query(
      'INSERT INTO hub_receivables (id, clinic_id, comanda_id, final_amount) VALUES ($1, $2, $3, 1)',
      [secondReceivable, first.clinic, first.comanda],
    );

    await db.query('BEGIN');
    await db2.query('BEGIN');
    await db.query(
      'INSERT INTO hub_receivable_lines (receivable_id, comanda_item_id) VALUES ($1, $2)',
      [first.receivable, item],
    );
    const concurrent = db2
      .query('INSERT INTO hub_receivable_lines (receivable_id, comanda_item_id) VALUES ($1, $2)', [
        secondReceivable,
        item,
      ])
      .then(
        () => 'gravada',
        (e: Error) => e.message,
      );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.query('COMMIT');
    expect(await concurrent).toMatch(/uniq_hub_receivable_lines_comanda_item_cover/);
    await db2.query('ROLLBACK');

    const lines = await db.query(
      'SELECT count(*)::int AS n FROM hub_receivable_lines WHERE comanda_item_id = $1 AND covers_comanda_item',
      [item],
    );
    expect(lines.rows[0].n).toBe(1);
  });

  it('duas abas gerando link e aproximação da mesma comanda: apenas uma cobrança fica aberta', async () => {
    const f = await fixture();
    await db.query('BEGIN');
    await db2.query('BEGIN');
    await insertIntent(db, f, { channel: 'checkout_link', status: 'creating' });
    const tap = insertIntent(db2, f, { channel: 'infinite_tap' }).then(
      () => 'gravada',
      (e: Error) => e.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.query('COMMIT');
    expect(await tap).toMatch(/uniq_hub_payment_intents_open_source|bloqueada/);
    await db2.query('ROLLBACK');
    const open = await db.query(
      `SELECT count(*)::int AS n FROM hub_payment_intents
       WHERE clinic_id = $1 AND source_id = $2 AND status IN ('open', 'creating', 'creation_unknown')`,
      [f.clinic, f.comanda],
    );
    expect(open.rows[0].n).toBe(1);
  });

  it('geração de intent por aproximação e baixa manual concorrentes não deixam pagamento duplicado', async () => {
    const f = await fixture();
    await db2.query('BEGIN');
    await manualPayment(db2, f);
    await db.query('BEGIN');
    const intent = insertIntent(db, f).then(
      () => 'gravada',
      (e: Error) => e.message,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db2.query("UPDATE hub_receivables SET status = 'paid' WHERE id = $1", [f.receivable]);
    await db2.query('COMMIT');
    expect(await intent).toMatch(/quitado|bloqueada/);
    await db.query('ROLLBACK');

    const payments = await db.query('SELECT count(*)::int AS n FROM hub_payments WHERE receivable_id = $1', [
      f.receivable,
    ]);
    const intents = await db.query(
      "SELECT count(*)::int AS n FROM hub_payment_intents WHERE clinic_id = $1 AND status = 'open'",
      [f.clinic],
    );
    expect(payments.rows[0].n).toBe(1);
    expect(intents.rows[0].n).toBe(0);
  });

  it('faturamento manual e preparação do link concorrentes compartilham a mesma proteção do item', async () => {
    const item = randomUUID();
    const f = await fixture();
    const other = randomUUID();
    await db.query(
      'INSERT INTO hub_receivables (id, clinic_id, comanda_id, final_amount) VALUES ($1, $2, $3, 1)',
      [other, f.clinic, f.comanda],
    );
    await db.query('BEGIN');
    await db2.query('BEGIN');
    await db.query('INSERT INTO hub_receivable_lines (receivable_id, comanda_item_id) VALUES ($1, $2)', [
      f.receivable,
      item,
    ]);
    const prepared = db2
      .query('INSERT INTO hub_receivable_lines (receivable_id, comanda_item_id) VALUES ($1, $2)', [other, item])
      .then(
        () => 'gravada',
        (e: Error) => e.message,
      );
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.query('COMMIT');
    expect(await prepared).toMatch(/uniq_hub_receivable_lines_comanda_item_cover/);
    await db2.query('ROLLBACK');
  });

  it('migration 226 restringe a execução das funções da 225 e mantém os triggers para service_role', async () => {
    await db.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated, service_role;
    `);
    const names = [
      'hub_recebe_allocation_idempotency',
      'hub_recebe_lock_keys',
      'hub_recebe_intent_receivables',
      'hub_recebe_receivable_intents',
      'hub_recebe_intent_block_reason',
      'hub_recebe_tap_source_blocked',
      'hub_recebe_guard_intent_insert',
      'hub_recebe_guard_manual_payment',
    ];
    const privileges = async () => {
      const result = await db.query(
        `SELECT p.proname,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role,
                has_function_privilege('postgres', p.oid, 'EXECUTE') AS postgres,
                EXISTS (
                  SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                  WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'
                ) AS public
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = ANY($1::text[])
         ORDER BY p.proname`,
        [names],
      );
      return result.rows;
    };

    const before = await privileges();
    expect(before).toHaveLength(8);
    expect(before.every((row) => row.anon && row.authenticated)).toBe(true);

    await db.query(migration('226_hub_recebe_tap_function_privileges.sql'));
    await db.query(migration('226_hub_recebe_tap_function_privileges.sql'));

    const after = await privileges();
    expect(after).toHaveLength(8);
    for (const row of after) {
      expect(row).toMatchObject({
        anon: false,
        authenticated: false,
        public: false,
        service_role: true,
        postgres: true,
      });
    }

    const callAs = async (role: string, sql: string) => {
      await db.query('BEGIN');
      try {
        await db.query(`SET LOCAL ROLE ${role}`);
        await db.query('SAVEPOINT attempt');
        try {
          await db.query(sql);
          await db.query('RELEASE SAVEPOINT attempt');
          return 'ok';
        } catch (error) {
          await db.query('ROLLBACK TO SAVEPOINT attempt');
          return (error as Error).message;
        }
      } finally {
        await db.query('ROLLBACK');
      }
    };

    const f = await fixture();
    const paymentSql = `INSERT INTO hub_payments (clinic_id, receivable_id, amount, payment_method)
      VALUES ('${f.clinic}', '${f.receivable}', 1, 'cash')`;
    const intentSql = `INSERT INTO hub_payment_intents
      (clinic_id, channel, source_type, source_id, status, order_nsu, amount_cents, items_snapshot)
      VALUES ('${f.clinic}', 'checkout_link', 'comanda', '${f.comanda}', 'open', '${randomUUID()}', 100,
        '${JSON.stringify([{ receivable_id: f.receivable, allocated_amount: 1 }])}'::jsonb)`;

    for (const role of ['anon', 'authenticated']) {
      expect(
        await callAs(role, `SELECT public.hub_recebe_intent_block_reason('${f.clinic}', '${randomUUID()}')`),
      ).toMatch(/permission denied for function hub_recebe_intent_block_reason/);
      expect(await callAs(role, `SELECT public.hub_recebe_lock_keys(ARRAY['x'])`)).toMatch(
        /permission denied for function hub_recebe_lock_keys/,
      );
      expect(await callAs(role, paymentSql)).toMatch(/permission denied for function hub_recebe_/);
    }

    expect(
      await callAs('service_role', `SELECT public.hub_recebe_intent_block_reason('${f.clinic}', '${randomUUID()}')`),
    ).toBe('ok');
    expect(
      await callAs(
        'service_role',
        `SELECT public.hub_recebe_allocation_idempotency('${randomUUID()}', '${f.receivable}')`,
      ),
    ).toBe('ok');
    expect(await callAs('service_role', paymentSql)).toBe('ok');
    expect(await callAs('service_role', intentSql)).toBe('ok');

    const blocked = await fixture();
    await insertIntent(db, blocked, { status: 'expired' });
    await db.query(
      `INSERT INTO hub_payment_tap_handoffs (clinic_id, intent_id, status, claimed_at)
       SELECT '${blocked.clinic}', id, 'expired', now() FROM hub_payment_intents WHERE clinic_id = '${blocked.clinic}'`,
    );
    expect(
      await callAs(
        'service_role',
        `INSERT INTO hub_payments (clinic_id, receivable_id, amount, payment_method)
         VALUES ('${blocked.clinic}', '${blocked.receivable}', 1, 'cash')`,
      ),
    ).toMatch(/tap_payment_unconfirmed/);
  });

  it('A1: migrations 227 e 228 preservam InfinitePay e bloqueiam link de outra origem no mesmo recebível', async () => {
    const before = await db.query('SELECT id, status, provider FROM hub_payment_intents ORDER BY id');
    await db.query(migration('227_hub_recebe_multiprovider_constraints.sql'));
    await db.query(migration('228_hub_recebe_shared_receivable_guards.sql'));
    const after = await db.query('SELECT id, status, provider FROM hub_payment_intents ORDER BY id');
    expect(after.rows).toEqual(before.rows);
    expect(after.rows.every((row) => row.provider === 'infinitepay')).toBe(true);

    const f = await fixture();
    const bundle = randomUUID();
    await db.query('INSERT INTO hub_charge_bundle_items (bundle_id, receivable_id) VALUES ($1, $2)', [
      bundle,
      f.receivable,
    ]);
    await insertIntent(db, f, { channel: 'checkout_link', status: 'open' });
    await expect(
      insertIntent(db, f, {
        channel: 'checkout_link',
        sourceType: 'charge_bundle',
        sourceId: bundle,
        status: 'creating',
      }),
    ).rejects.toThrow(/mesmo recebível/);

    await db.query(
      `INSERT INTO hub_payment_intents
        (clinic_id, provider, channel, source_type, source_id, status, order_nsu, amount_cents, items_snapshot)
       VALUES ($1, 'mercadopago', 'checkout_link', 'comanda', $2, 'expired', $3, 100, '[]'::jsonb)`,
      [f.clinic, randomUUID(), randomUUID()],
    );
  });

  it('rollback da migration 225 remove triggers e funções', async () => {
    await db.query(ROLLBACK_225);
    const triggers = await db.query(
      "SELECT tgname FROM pg_trigger WHERE tgname IN ('trg_hub_payments_tap_guard', 'trg_hub_payment_intents_tap_guard')",
    );
    expect(triggers.rows).toHaveLength(0);
    const functions = await db.query(
      "SELECT proname FROM pg_proc WHERE proname LIKE 'hub_recebe_%'",
    );
    expect(functions.rows).toHaveLength(0);
    const f = await fixture();
    await insertIntent(db, f);
    await expect(manualPayment(db, f)).resolves.toBeUndefined();
  });
});
