/**
 * Hardening de audit_logs em PostgreSQL descartável.
 *
 *   HUB_1A_PG_IT=1 HUB_1A_PG_URL=postgresql://postgres@127.0.0.1:55441/postgres \
 *     npx jest --config jest.config.ts src/utils/__tests__/auditLogs.pg.integration.test.ts
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';

const ENABLED = process.env.HUB_1A_PG_IT === '1';
const URL = process.env.HUB_1A_PG_URL || '';
const describePg = ENABLED ? describe : describe.skip;
const MIGRATION = resolve(__dirname, '../../../database_migrations/petimi_hub/240_hub_audit_logs_rls_hardening.sql');

function assertLocalUrl(url: string) {
  if (!/^postgres(ql)?:\/\/([^@]+@)?(127\.0\.0\.1|localhost)[:/]/.test(url)) {
    throw new Error('HUB_1A_PG_URL precisa apontar para PostgreSQL local descartável');
  }
}

describePg('P0 PostgreSQL — audit_logs', () => {
  let admin: Client;
  const dbName = `hub_p0_audit_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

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

  function dbUrl() {
    return URL.replace(/\/postgres(\?|$)/, `/${dbName}$1`);
  }

  async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
    const db = new Client({ connectionString: dbUrl() });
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
        DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        DO $$ BEGIN CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
        CREATE TABLE IF NOT EXISTS audit_logs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid,
          clinic_id uuid,
          unit_id uuid,
          action text NOT NULL,
          entity_type text,
          entity_id uuid,
          old_values jsonb,
          new_values jsonb,
          created_at timestamptz DEFAULT now()
        );
        GRANT ALL ON TABLE audit_logs TO anon, authenticated, service_role;
        ALTER TABLE audit_logs DISABLE ROW LEVEL SECURITY;
        TRUNCATE audit_logs;
      `);
      await db.query(readFileSync(MIGRATION, 'utf8'));
    });
  });

  it('anon e authenticated não leem, inserem, atualizam, apagam nem truncam', async () => {
    await withDb(async (db) => {
      for (const role of ['anon', 'authenticated']) {
        const priv = await db.query(
          `SELECT
             has_table_privilege($1, 'public.audit_logs', 'SELECT') AS sel,
             has_table_privilege($1, 'public.audit_logs', 'INSERT') AS ins,
             has_table_privilege($1, 'public.audit_logs', 'UPDATE') AS upd,
             has_table_privilege($1, 'public.audit_logs', 'DELETE') AS del,
             has_table_privilege($1, 'public.audit_logs', 'TRUNCATE') AS trunc`,
          [role],
        );
        expect(priv.rows[0]).toEqual({ sel: false, ins: false, upd: false, del: false, trunc: false });
        await db.query(`SET ROLE ${role}`);
        await expect(db.query('SELECT * FROM audit_logs')).rejects.toThrow(/permission denied/i);
        await expect(db.query(`INSERT INTO audit_logs (action) VALUES ('probe')`)).rejects.toThrow(/permission denied/i);
        await db.query('RESET ROLE');
      }
    });
  });

  it('service_role lê e insere, sem UPDATE DELETE ou TRUNCATE', async () => {
    await withDb(async (db) => {
      const priv = await db.query(
        `SELECT
           has_table_privilege('service_role', 'public.audit_logs', 'SELECT') AS sel,
           has_table_privilege('service_role', 'public.audit_logs', 'INSERT') AS ins,
           has_table_privilege('service_role', 'public.audit_logs', 'UPDATE') AS upd,
           has_table_privilege('service_role', 'public.audit_logs', 'DELETE') AS del,
           has_table_privilege('service_role', 'public.audit_logs', 'TRUNCATE') AS trunc`,
      );
      expect(priv.rows[0]).toEqual({ sel: true, ins: true, upd: false, del: false, trunc: false });

      await db.query('SET ROLE service_role');
      await db.query(
        `INSERT INTO audit_logs (user_id, clinic_id, unit_id, action)
         VALUES ($1, $2, $3, 'p0_fixture')`,
        [randomUUID(), randomUUID(), randomUUID()],
      );
      const rows = await db.query(`SELECT action FROM audit_logs`);
      expect(rows.rows).toEqual([{ action: 'p0_fixture' }]);
      await db.query('RESET ROLE');
    });
  });

  it('RLS permanece ligada e sem policy pública', async () => {
    await withDb(async (db) => {
      const rls = await db.query(
        `SELECT relrowsecurity FROM pg_class WHERE oid = 'public.audit_logs'::regclass`,
      );
      expect(rls.rows[0].relrowsecurity).toBe(true);
      const policies = await db.query(`SELECT polname FROM pg_policy WHERE polrelid = 'public.audit_logs'::regclass`);
      expect(policies.rows).toEqual([]);
    });
  });
});
