/**
 * Fase 1A.3 — concorrência real da sincronização da comanda e recriação de IDs.
 *
 *   HUB_1A_PG_IT=1 HUB_1A_PG_URL=postgresql://postgres@127.0.0.1:55441/postgres \
 *     npx jest --config jest.config.ts src/modules/hub/__tests__/operationalServiceDedupe.pg.sync.integration.test.ts
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';

const ENABLED = process.env.HUB_1A_PG_IT === '1';
const URL = process.env.HUB_1A_PG_URL || '';
const describePg = ENABLED ? describe : describe.skip;

function assertLocalUrl(url: string) {
  if (!/^postgres(ql)?:\/\/([^@]+@)?(127\.0\.0\.1|localhost)[:/]/.test(url)) {
    throw new Error('HUB_1A_PG_URL precisa apontar para PostgreSQL local descartável');
  }
}

const MIGRATIONS = path.resolve(__dirname, '../../../../database_migrations/petimi_hub');

describePg('1A.3 PostgreSQL — replace da agenda e sync concorrente da comanda', () => {
  let admin: Client;
  const dbName = `hub_1a3_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

  beforeAll(async () => {
    assertLocalUrl(URL);
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
  });

  afterAll(async () => {
    if (!admin) return;
    await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
    const db = new Client({ connectionString: URL.replace(/\/postgres(\?|$)/, `/${dbName}$1`) });
    await db.connect();
    try {
      return await fn(db);
    } finally {
      await db.end();
    }
  }

  beforeEach(async () => {
    await withDb(async (db) => {
      await db.query(`
        CREATE EXTENSION IF NOT EXISTS pgcrypto;
        CREATE TABLE IF NOT EXISTS clinics (id uuid PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS hub_appointments (
          id uuid PRIMARY KEY,
          clinic_id uuid NOT NULL
        );
        CREATE TABLE IF NOT EXISTS hub_appointment_services (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          appointment_id uuid NOT NULL REFERENCES hub_appointments(id) ON DELETE CASCADE,
          hub_service_type_id uuid NOT NULL,
          duration_minutes int NOT NULL DEFAULT 30,
          order_index int NOT NULL DEFAULT 0,
          pricing_porte_tier_applied text,
          pricing_coat_type_applied text,
          cost_amount_applied numeric,
          sale_amount_applied numeric,
          pricing_variant jsonb,
          pricing_source text,
          special_price_id uuid
        );
        CREATE TABLE IF NOT EXISTS hub_encounter_services (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          hub_appointment_service_id uuid REFERENCES hub_appointment_services(id) ON DELETE SET NULL
        );
        CREATE TABLE IF NOT EXISTS hub_surgery_services (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          hub_appointment_service_id uuid REFERENCES hub_appointment_services(id) ON DELETE SET NULL
        );
        CREATE TABLE IF NOT EXISTS hub_comandas (
          id uuid PRIMARY KEY,
          clinic_id uuid NOT NULL,
          status text NOT NULL DEFAULT 'aberta',
          discount_amount numeric(14,2) NOT NULL DEFAULT 0,
          subtotal_amount numeric(14,2) NOT NULL DEFAULT 0,
          total_amount numeric(14,2) NOT NULL DEFAULT 0,
          financial_status text NOT NULL DEFAULT 'open',
          deleted_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS hub_comanda_items (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          clinic_id uuid NOT NULL,
          comanda_id uuid NOT NULL REFERENCES hub_comandas(id) ON DELETE CASCADE,
          pet_id uuid,
          item_kind text NOT NULL DEFAULT 'service',
          hub_service_type_id uuid,
          hub_inventory_item_id uuid,
          hub_inventory_lot_id uuid,
          description text NOT NULL DEFAULT '',
          quantity numeric(12,4) NOT NULL DEFAULT 1,
          unit_amount numeric(14,2) NOT NULL DEFAULT 0,
          discount_amount numeric(14,2) NOT NULL DEFAULT 0,
          line_total numeric(14,2) NOT NULL DEFAULT 0,
          service_date date,
          origin_type text,
          origin_id uuid,
          sort_order smallint NOT NULL DEFAULT 0,
          package_balance_id uuid
        );
        CREATE TABLE IF NOT EXISTS hub_receivables (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          clinic_id uuid NOT NULL,
          comanda_id uuid,
          status text NOT NULL DEFAULT 'pending',
          final_amount numeric(14,2) NOT NULL DEFAULT 0,
          original_amount numeric(14,2) NOT NULL DEFAULT 0,
          returned_amount numeric(14,2) NOT NULL DEFAULT 0,
          cancel_rebill boolean,
          parent_receivable_id uuid,
          header_discount_applied numeric(14,2),
          deleted_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS hub_receivable_lines (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          clinic_id uuid NOT NULL,
          receivable_id uuid NOT NULL REFERENCES hub_receivables(id),
          comanda_item_id uuid,
          line_total numeric(14,2) NOT NULL DEFAULT 0,
          covers_comanda_item boolean NOT NULL DEFAULT true
        );
        CREATE TABLE IF NOT EXISTS hub_payments (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          clinic_id uuid NOT NULL,
          receivable_id uuid,
          amount numeric(14,2) NOT NULL DEFAULT 0,
          status text NOT NULL DEFAULT 'posted',
          payment_method text,
          deleted_at timestamptz
        );
        CREATE TABLE IF NOT EXISTS hub_financial_adjustments (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          clinic_id uuid NOT NULL,
          receivable_id uuid,
          adjustment_type text,
          amount numeric(14,2) NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS hub_financial_idempotency_requests (
          clinic_id uuid NOT NULL,
          operation text NOT NULL,
          idempotency_key uuid NOT NULL,
          resource_id uuid,
          payload_hash text NOT NULL,
          response jsonb NOT NULL,
          created_by_user_id uuid,
          created_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (clinic_id, operation, idempotency_key)
        );
        TRUNCATE hub_financial_idempotency_requests, hub_receivable_lines, hub_receivables,
          hub_comanda_items, hub_comandas, hub_encounter_services, hub_surgery_services,
          hub_appointment_services, hub_appointments, clinics CASCADE;
      `);
      await db.query(readFileSync(path.join(MIGRATIONS, '180_hub_replace_appointment_services.sql'), 'utf8'));
      const settlement = readFileSync(path.join(MIGRATIONS, '205_hub_comanda_settlement.sql'), 'utf8');
      const hashStart = settlement.indexOf('CREATE OR REPLACE FUNCTION public.hub_comanda_settlement_state_hash');
      const hashEnd = settlement.indexOf('COMMENT ON FUNCTION public.hub_comanda_settlement_state_hash');
      const applyStart = settlement.indexOf('CREATE OR REPLACE FUNCTION public.hub_apply_comanda_items_change');
      const applyEnd = settlement.indexOf('COMMENT ON FUNCTION public.hub_apply_comanda_items_change');
      await db.query(settlement.slice(hashStart, hashEnd));
      await db.query(settlement.slice(applyStart, applyEnd));
    });
  });

  it('replace recria IDs mesmo quando o serviço permanece o mesmo e zera a adoção clínica', async () => {
    const clinicId = randomUUID();
    const appointmentId = randomUUID();
    const typeId = randomUUID();
    await withDb(async (db) => {
      await db.query('INSERT INTO clinics (id) VALUES ($1)', [clinicId]);
      await db.query('INSERT INTO hub_appointments (id, clinic_id) VALUES ($1, $2)', [appointmentId, clinicId]);
      const inserted = await db.query(
        `INSERT INTO hub_appointment_services (appointment_id, hub_service_type_id, duration_minutes, order_index, sale_amount_applied)
         VALUES ($1, $2, 30, 0, 50) RETURNING id`,
        [appointmentId, typeId],
      );
      const oldId = inserted.rows[0].id as string;
      await db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES ($1)', [oldId]);
      await db.query('INSERT INTO hub_surgery_services (hub_appointment_service_id) VALUES ($1)', [oldId]);

      await db.query(`SELECT hub_replace_appointment_services($1, $2::jsonb)`, [
        appointmentId,
        JSON.stringify([{ hub_service_type_id: typeId, duration_minutes: 30, order_index: 0, sale_amount_applied: 50 }]),
      ]);

      const lines = await db.query('SELECT id FROM hub_appointment_services WHERE appointment_id = $1', [appointmentId]);
      expect(lines.rowCount).toBe(1);
      expect(lines.rows[0].id).not.toBe(oldId);

      const enc = await db.query('SELECT hub_appointment_service_id FROM hub_encounter_services');
      const surg = await db.query('SELECT hub_appointment_service_id FROM hub_surgery_services');
      expect(enc.rows[0].hub_appointment_service_id).toBeNull();
      expect(surg.rows[0].hub_appointment_service_id).toBeNull();
    });
  });

  async function seedComanda(db: Client) {
    const clinicId = randomUUID();
    const comandaId = randomUUID();
    const originId = randomUUID();
    await db.query('INSERT INTO clinics (id) VALUES ($1)', [clinicId]);
    await db.query(
      `INSERT INTO hub_comandas (id, clinic_id, status, subtotal_amount, total_amount)
       VALUES ($1, $2, 'aberta', 50, 50)`,
      [comandaId, clinicId],
    );
    const item = await db.query(
      `INSERT INTO hub_comanda_items (clinic_id, comanda_id, description, quantity, unit_amount, line_total, origin_type, origin_id)
       VALUES ($1, $2, 'Curativo', 1, 50, 50, 'encounter_service', $3) RETURNING id`,
      [clinicId, comandaId, originId],
    );
    return { clinicId, comandaId, originId, itemId: item.rows[0].id as string };
  }

  async function applyChange(
    db: Client,
    opts: {
      clinicId: string;
      comandaId: string;
      deleteIds: string[];
      originId: string;
      amount?: number;
      expectedHash?: string | null;
    },
  ) {
    const amount = opts.amount ?? 50;
    return db.query(
      `SELECT hub_apply_comanda_items_change($1,$2,$3,$4,$5::uuid[],$6::jsonb,$7,null) AS result`,
      [
        opts.clinicId,
        opts.comandaId,
        randomUUID(),
        `hash-${randomUUID()}`,
        opts.deleteIds,
        JSON.stringify([
          {
            description: 'Curativo',
            quantity: 1,
            unit_amount: amount,
            line_total: amount,
            origin_type: 'encounter_service',
            origin_id: opts.originId,
            item_kind: 'service',
          },
        ]),
        opts.expectedHash ?? null,
      ],
    );
  }

  it('A: RPC G-04 sem hash de estado pode repetir a mesma origem em corrida serializada', async () => {
    await withDb(async (db) => {
      const seeded = await seedComanda(db);
      const locker = new Client({ connectionString: URL.replace(/\/postgres(\?|$)/, `/${dbName}$1`) });
      await locker.connect();
      try {
        await locker.query('BEGIN');
        await locker.query('SELECT id FROM hub_comandas WHERE id = $1 FOR UPDATE', [seeded.comandaId]);
        const pending = withDb((conn) =>
          applyChange(conn, {
            clinicId: seeded.clinicId,
            comandaId: seeded.comandaId,
            deleteIds: [seeded.itemId],
            originId: seeded.originId,
          }),
        );
        await new Promise((r) => setTimeout(r, 150));
        await locker.query('DELETE FROM hub_comanda_items WHERE id = $1', [seeded.itemId]);
        await locker.query(
          `INSERT INTO hub_comanda_items (clinic_id, comanda_id, description, quantity, unit_amount, line_total, origin_type, origin_id)
           VALUES ($1,$2,'Curativo',1,50,50,'encounter_service',$3)`,
          [seeded.clinicId, seeded.comandaId, seeded.originId],
        );
        await locker.query('COMMIT');
        await pending;
      } finally {
        await locker.end();
      }
      const rows = await db.query(
        `SELECT origin_id FROM hub_comanda_items WHERE comanda_id = $1 AND origin_id = $2`,
        [seeded.comandaId, seeded.originId],
      );
      expect(rows.rowCount).toBe(2);
    });
  });

  it('A/E: protocolo com hash de estado e retry deixa uma única origem ativa', async () => {
    await withDb(async (db) => {
      const seeded = await seedComanda(db);
      const run = () =>
        withDb(async (conn) => {
          for (let attempt = 0; attempt < 5; attempt++) {
            const hash = await conn.query(`SELECT hub_comanda_settlement_state_hash($1,$2) AS hash`, [
              seeded.clinicId,
              seeded.comandaId,
            ]);
            const current = await conn.query(
              `SELECT id FROM hub_comanda_items WHERE comanda_id = $1 AND origin_id = $2`,
              [seeded.comandaId, seeded.originId],
            );
            try {
              await applyChange(conn, {
                clinicId: seeded.clinicId,
                comandaId: seeded.comandaId,
                deleteIds: current.rows.map((r) => r.id as string),
                originId: seeded.originId,
                expectedHash: hash.rows[0].hash as string,
              });
              return;
            } catch (e) {
              if (!/BALANCE_CHANGED/.test(String((e as Error).message)) || attempt === 4) throw e;
            }
          }
        });
      const results = await Promise.allSettled([run(), run(), run()]);
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      const rows = await db.query(
        `SELECT origin_id FROM hub_comanda_items WHERE comanda_id = $1 AND origin_id = $2`,
        [seeded.comandaId, seeded.originId],
      );
      expect(rows.rowCount).toBe(1);
    });
  });

  it('B/D: rebuild concorrente com hash preserva duas origens distintas sem repetir', async () => {
    await withDb(async (db) => {
      const clinicId = randomUUID();
      const comandaId = randomUUID();
      const originA = randomUUID();
      const originB = randomUUID();
      await db.query('INSERT INTO clinics (id) VALUES ($1)', [clinicId]);
      await db.query(
        `INSERT INTO hub_comandas (id, clinic_id, status, subtotal_amount, total_amount) VALUES ($1,$2,'aberta',0,0)`,
        [comandaId, clinicId],
      );
      const insertBoth = (conn: Client) =>
        (async () => {
          for (let attempt = 0; attempt < 5; attempt++) {
            const hash = await conn.query(`SELECT hub_comanda_settlement_state_hash($1,$2) AS hash`, [
              clinicId,
              comandaId,
            ]);
            const current = await conn.query(`SELECT id, origin_id FROM hub_comanda_items WHERE comanda_id = $1`, [
              comandaId,
            ]);
            const origins = new Set(current.rows.map((r) => r.origin_id));
            if (origins.has(originA) && origins.has(originB) && current.rowCount === 2) return;
            try {
              await conn.query(`SELECT hub_apply_comanda_items_change($1,$2,$3,$4,$5::uuid[],$6::jsonb,$7,null)`, [
                clinicId,
                comandaId,
                randomUUID(),
                `hash-${randomUUID()}`,
                current.rows.map((r) => r.id),
                JSON.stringify([
                  {
                    description: 'Curativo A',
                    quantity: 1,
                    unit_amount: 50,
                    line_total: 50,
                    origin_type: 'encounter_service',
                    origin_id: originA,
                  },
                  {
                    description: 'Curativo B',
                    quantity: 1,
                    unit_amount: 50,
                    line_total: 50,
                    origin_type: 'encounter_service',
                    origin_id: originB,
                  },
                ]),
                hash.rows[0].hash,
              ]);
              return;
            } catch (e) {
              if (!/BALANCE_CHANGED/.test(String((e as Error).message)) || attempt === 4) throw e;
            }
          }
        })();
      await Promise.allSettled([withDb(insertBoth), withDb(insertBoth)]);
      const rows = await db.query(`SELECT origin_id FROM hub_comanda_items WHERE comanda_id = $1`, [comandaId]);
      expect(rows.rowCount).toBe(2);
      const origins = new Set(rows.rows.map((r) => r.origin_id));
      expect(origins.has(originA)).toBe(true);
      expect(origins.has(originB)).toBe(true);
    });
  });

  it('C: sync concorrente com faturamento não apaga item coberto nem duplica origem', async () => {
    await withDb(async (db) => {
      const seeded = await seedComanda(db);
      const hash = await db.query(`SELECT hub_comanda_settlement_state_hash($1,$2) AS hash`, [
        seeded.clinicId,
        seeded.comandaId,
      ]);
      const bill = withDb(async (conn) => {
        const rec = await conn.query(
          `INSERT INTO hub_receivables (clinic_id, comanda_id, status, final_amount, original_amount)
           VALUES ($1,$2,'pending',50,50) RETURNING id`,
          [seeded.clinicId, seeded.comandaId],
        );
        await conn.query(
          `INSERT INTO hub_receivable_lines (clinic_id, receivable_id, comanda_item_id, line_total, covers_comanda_item)
           VALUES ($1,$2,$3,50,true)`,
          [seeded.clinicId, rec.rows[0].id, seeded.itemId],
        );
      });
      const sync = withDb((conn) =>
        applyChange(conn, {
          clinicId: seeded.clinicId,
          comandaId: seeded.comandaId,
          deleteIds: [seeded.itemId],
          originId: seeded.originId,
          expectedHash: hash.rows[0].hash as string,
        }).catch((e) => e),
      );
      const [, syncResult] = await Promise.all([bill, sync]);
      const items = await db.query(`SELECT id, origin_id FROM hub_comanda_items WHERE comanda_id = $1`, [
        seeded.comandaId,
      ]);
      const originRows = items.rows.filter((r) => r.origin_id === seeded.originId);
      expect(originRows.length).toBe(1);
      expect(items.rowCount).toBeGreaterThanOrEqual(1);
      if (syncResult instanceof Error) {
        expect(String(syncResult.message)).toMatch(/COMANDA_ITEM_INVOICED|BALANCE_CHANGED/);
        const still = await db.query('SELECT id FROM hub_comanda_items WHERE id = $1', [seeded.itemId]);
        expect(still.rowCount).toBe(1);
      }
    });
  });

  it('C: item faturado não pode ser apagado pelo RPC', async () => {
    await withDb(async (db) => {
      const seeded = await seedComanda(db);
      const rec = await db.query(
        `INSERT INTO hub_receivables (clinic_id, comanda_id, status, final_amount, original_amount)
         VALUES ($1,$2,'pending',50,50) RETURNING id`,
        [seeded.clinicId, seeded.comandaId],
      );
      await db.query(
        `INSERT INTO hub_receivable_lines (clinic_id, receivable_id, comanda_item_id, line_total, covers_comanda_item)
         VALUES ($1,$2,$3,50,true)`,
        [seeded.clinicId, rec.rows[0].id, seeded.itemId],
      );
      await expect(
        applyChange(db, {
          clinicId: seeded.clinicId,
          comandaId: seeded.comandaId,
          deleteIds: [seeded.itemId],
          originId: seeded.originId,
        }),
      ).rejects.toThrow(/COMANDA_ITEM_INVOICED/);
      const still = await db.query('SELECT id FROM hub_comanda_items WHERE id = $1', [seeded.itemId]);
      expect(still.rowCount).toBe(1);
    });
  });

  it('E: retry com a mesma idempotency_key não duplica itens', async () => {
    await withDb(async (db) => {
      const seeded = await seedComanda(db);
      const key = randomUUID();
      const payload = JSON.stringify([
        {
          description: 'Curativo',
          quantity: 1,
          unit_amount: 50,
          line_total: 50,
          origin_type: 'encounter_service',
          origin_id: seeded.originId,
        },
      ]);
      const call = () =>
        db.query(`SELECT hub_apply_comanda_items_change($1,$2,$3,$4,$5::uuid[],$6::jsonb,null,null) AS result`, [
          seeded.clinicId,
          seeded.comandaId,
          key,
          'same-payload',
          [seeded.itemId],
          payload,
        ]);
      await call();
      const replay = await call();
      expect(replay.rows[0].result.replayed).toBe(true);
      const rows = await db.query(`SELECT id FROM hub_comanda_items WHERE comanda_id = $1`, [seeded.comandaId]);
      expect(rows.rowCount).toBe(1);
    });
  });
});
