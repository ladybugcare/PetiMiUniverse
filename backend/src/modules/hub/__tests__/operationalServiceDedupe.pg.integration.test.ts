/**
 * Concorrência real em PostgreSQL descartável — unique de adoção da agenda.
 *
 *   HUB_1A_PG_IT=1 HUB_1A_PG_URL=postgresql://postgres@127.0.0.1:55441/postgres \
 *     npx jest --config jest.config.ts src/modules/hub/__tests__/operationalServiceDedupe.pg.integration.test.ts
 *
 * Recusa URL que não seja local.
 */
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';

const ENABLED = process.env.HUB_1A_PG_IT === '1';
const URL = process.env.HUB_1A_PG_URL || '';
const describePg = ENABLED ? describe : describe.skip;

function assertLocalUrl(url: string) {
  if (!/^postgres(ql)?:\/\/([^@]+@)?(127\.0\.0\.1|localhost)[:/]/.test(url)) {
    throw new Error('HUB_1A_PG_URL precisa apontar para PostgreSQL local descartável');
  }
}

describePg('1A PostgreSQL — unique de adoção e concorrência', () => {
  let admin: Client;
  const dbName = `hub_1a_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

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
        CREATE TABLE IF NOT EXISTS hub_encounter_services (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          hub_appointment_service_id uuid,
          deleted_at timestamptz
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_encounter_services_appt_svc
          ON hub_encounter_services (hub_appointment_service_id)
          WHERE deleted_at IS NULL AND hub_appointment_service_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS hub_surgery_services (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          hub_appointment_service_id uuid,
          deleted_at timestamptz
        );
        CREATE UNIQUE INDEX IF NOT EXISTS uniq_hub_surgery_services_appt_svc
          ON hub_surgery_services (hub_appointment_service_id)
          WHERE deleted_at IS NULL AND hub_appointment_service_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS hub_comanda_items (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          origin_type text,
          origin_id uuid
        );
        TRUNCATE hub_encounter_services, hub_surgery_services, hub_comanda_items;
      `);
    });
  });

  it('impede duas adoções simultâneas da mesma linha da agenda', async () => {
    const appointmentServiceId = randomUUID();
    const insert = () =>
      withDb((db) =>
        db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES ($1)', [
          appointmentServiceId,
        ]),
      );

    const results = await Promise.allSettled([insert(), insert()]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const err = (rejected[0] as PromiseRejectedResult).reason as { code?: string };
    expect(err.code).toBe('23505');
  });

  it('permite duas execuções legítimas concorrentes sem vínculo de agenda', async () => {
    const insert = () => withDb((db) => db.query('INSERT INTO hub_encounter_services DEFAULT VALUES'));
    const results = await Promise.allSettled([insert(), insert()]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    await withDb(async (db) => {
      const count = await db.query('SELECT count(*)::int AS n FROM hub_encounter_services');
      expect(count.rows[0].n).toBe(2);
    });
  });

  it('retry após unique grava a segunda execução sem roubar a adoção', async () => {
    const appointmentServiceId = randomUUID();
    await withDb(async (db) => {
      await db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES ($1)', [
        appointmentServiceId,
      ]);
      try {
        await db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES ($1)', [
          appointmentServiceId,
        ]);
        throw new Error('unique deveria ter falhado');
      } catch (e) {
        expect((e as { code?: string }).code).toBe('23505');
      }
      await db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES (NULL)');
      const rows = await db.query(
        'SELECT hub_appointment_service_id FROM hub_encounter_services ORDER BY hub_appointment_service_id NULLS LAST',
      );
      expect(rows.rowCount).toBe(2);
      expect(rows.rows[0].hub_appointment_service_id).toBe(appointmentServiceId);
      expect(rows.rows[1].hub_appointment_service_id).toBeNull();
    });
  });

  it('impede duas adoções simultâneas da mesma linha na cirurgia', async () => {
    const appointmentServiceId = randomUUID();
    const insert = () =>
      withDb((db) =>
        db.query('INSERT INTO hub_surgery_services (hub_appointment_service_id) VALUES ($1)', [
          appointmentServiceId,
        ]),
      );
    const results = await Promise.allSettled([insert(), insert()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });

  it('após unique, a segunda adoção pega a próxima linha livre da agenda', async () => {
    const firstAppt = randomUUID();
    const secondAppt = randomUUID();
    await withDb(async (db) => {
      await db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES ($1)', [firstAppt]);
      try {
        await db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES ($1)', [firstAppt]);
        throw new Error('unique deveria ter falhado');
      } catch (e) {
        expect((e as { code?: string }).code).toBe('23505');
      }
      await db.query('INSERT INTO hub_encounter_services (hub_appointment_service_id) VALUES ($1)', [secondAppt]);
      const rows = await db.query(
        'SELECT hub_appointment_service_id FROM hub_encounter_services ORDER BY hub_appointment_service_id',
      );
      expect(rows.rowCount).toBe(2);
      expect(rows.rows.map((r) => r.hub_appointment_service_id).sort()).toEqual([firstAppt, secondAppt].sort());
    });
  });

  it('rebuild da mesma origem permanece com uma representação após sync repetida', async () => {
    const originA = randomUUID();
    const originB = randomUUID();
    await withDb(async (db) => {
      const rebuild = async () => {
        await db.query(`DELETE FROM hub_comanda_items WHERE origin_type = 'encounter_service'`);
        await db.query(
          `INSERT INTO hub_comanda_items (origin_type, origin_id) VALUES ('encounter_service', $1), ('encounter_service', $2)`,
          [originA, originB],
        );
      };
      await rebuild();
      await rebuild();
      const rows = await db.query(
        `SELECT origin_id FROM hub_comanda_items WHERE origin_type = 'encounter_service' ORDER BY origin_id`,
      );
      expect(rows.rowCount).toBe(2);
      expect(rows.rows.map((r) => r.origin_id).sort()).toEqual([originA, originB].sort());
    });
  });

  it('o schema atual da comanda ainda admite origem repetida; a 1A não adicionou unique', async () => {
    const originId = randomUUID();
    await withDb(async (db) => {
      await db.query(
        `INSERT INTO hub_comanda_items (origin_type, origin_id) VALUES ('encounter_service', $1), ('encounter_service', $1)`,
        [originId],
      );
      const count = await db.query(
        `SELECT count(*)::int AS n FROM hub_comanda_items WHERE origin_id = $1`,
        [originId],
      );
      expect(count.rows[0].n).toBe(2);
    });
  });
});
