/**
 * Listagem fiscal escopada contra PostgreSQL real: isolamento por clínica/unidade/emitente,
 * filtros no servidor, valores, contadores e paginação (RPC hub_fiscal_list_documents).
 *
 * Requer FISCAL_PG_URL; usa um banco próprio (<db>_lst). Sem FISCAL_PG_URL a suíte é pulada.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { Pool } from 'pg';

const BASE_URL = process.env.FISCAL_PG_URL;
const skip = BASE_URL ? false : 'FISCAL_PG_URL ausente — suíte de banco real não executada';

const CLINIC_A = 'd1a0a111-1111-4111-8111-111111111111';
const CLINIC_B = 'e2b0b222-2222-4222-8222-222222222222';
const UNIT_A1 = '3ed9bfaa-0000-4000-8000-00000000000a';
const UNIT_A2 = '3ed9bfaa-0000-4000-8000-00000000000b';
const UNIT_B1 = '4fe0c0bb-0000-4000-8000-00000000000c';
const EMITTER_A = 'd6896eca-0000-4000-8000-0000000000e1';
const EMITTER_A_FILIAL = 'd6896eca-0000-4000-8000-0000000000e2';
const EMITTER_B = 'f7000000-0000-4000-8000-0000000000e9';
const LEGACY_PREPARED_REJECTED = 'e442529e-0000-4000-8000-000000000003';
const LEGACY_AUTHORIZED = 'fde095db-0000-4000-8000-000000000005';
const DOC_A2 = 'a2000000-0000-4000-8000-0000000000d1';
const DOC_B1 = 'b1000000-0000-4000-8000-0000000000d1';

let pool: Pool;

type Listing = {
  total: number;
  total_net_cents: number;
  limit: number;
  offset: number;
  counters: Record<'all' | 'authorized' | 'pending' | 'cancelled' | 'rejected' | 'other', number>;
  documents: Array<Record<string, unknown> & { id: string; unit_id: string; status_group: string }>;
};

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query(sql, params);
  return res.rows as T[];
}

async function list(
  clinicId: string,
  unitId: string | null,
  filters: Record<string, unknown> = {},
  limit = 50,
  offset = 0,
): Promise<Listing> {
  const [row] = await q<{ r: Listing }>(
    'select public.hub_fiscal_list_documents($1, $2, $3::jsonb, $4, $5) as r',
    [clinicId, unitId, JSON.stringify(filters), limit, offset],
  );
  return row.r;
}

async function insertDocument(opts: {
  id: string;
  clinicId: string;
  unitId: string;
  emitterId: string;
  cents: number;
  number: number;
  tomadorName: string;
  tomadorTaxId: string;
}) {
  const [o] = await q<{ id: string }>(
    `insert into fiscal_obligations (clinic_id, unit_id, fiscal_emitter_id, environment, model,
       operation_nature, source_origin, obligation_status)
     values ($1, $2, $3, 'homologation', 'nfse', 'service_execution', 'manual_panel', 'snapshot_frozen')
     returning id`,
    [opts.clinicId, opts.unitId, opts.emitterId],
  );
  const [s] = await q<{ id: string }>(
    `insert into fiscal_allocation_snapshots (clinic_id, obligation_id, revision_no, net_amount_at_sale_cents,
       total_gross_cents, total_item_discount_cents, total_header_discount_cents, total_net_cents, frozen_at, payload_hash)
     values ($1, $2, 1, $3, $3, 0, 0, $3, now(), 'teste') returning id`,
    [opts.clinicId, o.id, opts.cents],
  );
  await q(
    `insert into fiscal_documents (id, clinic_id, obligation_id, snapshot_id, fiscal_emitter_id, environment, model,
       serie, document_number, legal_status, transmission_status, event_status, is_live,
       tomador_kind, tomador_tax_id, tomador_name)
     values ($1, $2, $3, $4, $5, 'homologation', 'nfse', '1', $6, 'prepared', 'queued', 'none', true,
       'cpf', $7, $8)`,
    [opts.id, opts.clinicId, o.id, s.id, opts.emitterId, opts.number, opts.tomadorTaxId, opts.tomadorName],
  );
}

describe('Listagem fiscal escopada — PostgreSQL real', { skip }, () => {
  before(async () => {
    const base = new URL(BASE_URL as string);
    const db = `${base.pathname.replace(/^\//, '') || 'fiscal_test'}_lst`;
    execFileSync(path.resolve(__dirname, '../../../../../test/fiscal-pg/reset-db.sh'), [], {
      env: {
        ...process.env,
        FISCAL_PG_HOST: base.hostname || '/tmp',
        FISCAL_PG_PORT: base.port || '5432',
        FISCAL_PG_USER: decodeURIComponent(base.username || 'postgres'),
        FISCAL_PG_DB: db,
      },
      stdio: 'pipe',
    });
    const url = new URL(base.toString());
    url.pathname = `/${db}`;
    pool = new Pool({ connectionString: url.toString(), max: 5 });

    await insertDocument({
      id: DOC_A2,
      clinicId: CLINIC_A,
      unitId: UNIT_A2,
      emitterId: EMITTER_A_FILIAL,
      cents: 2550,
      number: 7,
      tomadorName: 'Joana Filial',
      tomadorTaxId: '52998224725',
    });
    await insertDocument({
      id: DOC_B1,
      clinicId: CLINIC_B,
      unitId: UNIT_B1,
      emitterId: EMITTER_B,
      cents: 9900,
      number: 1,
      tomadorName: 'Outro Tenant',
      tomadorTaxId: '11144477735',
    });
  });

  after(async () => {
    await pool?.end();
  });

  it('isolamento: unidade só enxerga os próprios documentos; outra clínica nunca aparece', async () => {
    const a1 = await list(CLINIC_A, UNIT_A1);
    assert.equal(a1.total, 5);
    assert.ok(a1.documents.every((d) => d.unit_id === UNIT_A1));
    assert.ok(!a1.documents.some((d) => d.id === DOC_A2 || d.id === DOC_B1));

    const a2 = await list(CLINIC_A, UNIT_A2);
    assert.deepEqual(a2.documents.map((d) => d.id), [DOC_A2]);

    const allUnits = await list(CLINIC_A, null);
    assert.equal(allUnits.total, 6);
    assert.ok(!allUnits.documents.some((d) => d.id === DOC_B1));

    const b = await list(CLINIC_B, UNIT_B1);
    assert.deepEqual(b.documents.map((d) => d.id), [DOC_B1]);

    // Unidade de outra clínica não "vaza" documentos mesmo se o chamador combinar ids.
    assert.equal((await list(CLINIC_A, UNIT_B1)).total, 0);
    assert.equal((await list(CLINIC_B, null, { document_id: DOC_A2 })).total, 0);
    assert.equal((await list(CLINIC_A, UNIT_A1, { document_id: DOC_A2 })).total, 0);
  });

  it('filtro por emitente respeita o escopo', async () => {
    const filial = await list(CLINIC_A, null, { emitter_id: EMITTER_A_FILIAL });
    assert.deepEqual(filial.documents.map((d) => d.id), [DOC_A2]);
    assert.equal((await list(CLINIC_A, UNIT_A1, { emitter_id: EMITTER_A_FILIAL })).total, 0);
    assert.equal((await list(CLINIC_A, null, { emitter_id: EMITTER_B })).total, 0);
  });

  it('valores vêm do snapshot congelado (sem "—" na lista)', async () => {
    const a1 = await list(CLINIC_A, UNIT_A1);
    const byId = new Map(a1.documents.map((d) => [d.id, d]));
    assert.equal(Number(byId.get(LEGACY_AUTHORIZED)?.total_net_cents), 1000);
    assert.equal(Number(byId.get(LEGACY_PREPARED_REJECTED)?.total_net_cents), 100);
    assert.equal(Number(a1.total_net_cents), 1000 + 1000 + 100 + 100 + 1000);
  });

  it('contadores e filtro "Pendentes" incluem legado prepared e cancelado/substituído sem XML do evento', async () => {
    const a1 = await list(CLINIC_A, UNIT_A1);
    assert.deepEqual(a1.counters, { all: 5, authorized: 1, pending: 4, cancelled: 2, rejected: 0, other: 0 });

    const pending = await list(CLINIC_A, UNIT_A1, { status: 'pending' });
    const ids = pending.documents.map((d) => d.id);
    assert.ok(ids.includes(LEGACY_PREPARED_REJECTED));
    assert.equal(pending.total, 4);
    assert.ok(!ids.includes(LEGACY_AUTHORIZED));
    const legacyRejected = pending.documents.find((d) => d.id === LEGACY_PREPARED_REJECTED)!;
    assert.equal(legacyRejected.display_status, 'rejected_unreconciled');
    assert.equal(legacyRejected.legal_status, 'prepared');

    const cancelled = await list(CLINIC_A, UNIT_A1, { status: 'cancelled' });
    assert.ok(cancelled.documents.every((d) => d.needs_attention === true));

    const authorized = await list(CLINIC_A, UNIT_A1, { status: 'authorized' });
    assert.deepEqual(authorized.documents.map((d) => d.id), [LEGACY_AUTHORIZED]);
  });

  it('busca por número, tomador, CPF e CNPJ do emitente; período no fuso de São Paulo', async () => {
    assert.deepEqual((await list(CLINIC_A, UNIT_A1, { q: '208624' })).documents.map((d) => d.id), [LEGACY_AUTHORIZED]);
    assert.deepEqual((await list(CLINIC_A, null, { q: 'joana' })).documents.map((d) => d.id), [DOC_A2]);
    assert.deepEqual((await list(CLINIC_A, null, { q: '529.982.247-25' })).documents.map((d) => d.id), [DOC_A2]);
    assert.equal((await list(CLINIC_A, null, { q: '62.312.291/0001-00' })).total, 5);
    // CPF do tomador de outra clínica não aparece.
    assert.equal((await list(CLINIC_A, null, { q: '11144477735' })).total, 0);

    const [{ today }] = await q<{ today: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as today`,
    );
    const [{ tomorrow }] = await q<{ tomorrow: string }>(
      `select to_char((now() at time zone 'America/Sao_Paulo')::date + 1, 'YYYY-MM-DD') as tomorrow`,
    );
    assert.equal((await list(CLINIC_A, UNIT_A1, { from: today, to: today })).total, 5);
    assert.equal((await list(CLINIC_A, UNIT_A1, { from: tomorrow })).total, 0);
  });

  it('paginação estável e limite máximo', async () => {
    const p1 = await list(CLINIC_A, UNIT_A1, {}, 2, 0);
    const p2 = await list(CLINIC_A, UNIT_A1, {}, 2, 2);
    const p3 = await list(CLINIC_A, UNIT_A1, {}, 2, 4);
    const ids = [...p1.documents, ...p2.documents, ...p3.documents].map((d) => d.id);
    assert.equal(new Set(ids).size, 5);
    assert.equal(p1.total, 5);
    assert.equal((await list(CLINIC_A, UNIT_A1, {}, 10_000, 0)).limit, 500);
  });

  it('filtros inválidos são recusados (sem cair em "todos")', async () => {
    for (const filters of [
      { status: 'qualquer' },
      { model: 'nfe55x' },
      { emitter_id: 'abc' },
      { from: '09/12/2026' },
      { from: '2026-12-10', to: '2026-12-01' },
    ]) {
      await assert.rejects(list(CLINIC_A, UNIT_A1, filters), /FISCAL_FILTER_INVALID/);
    }
  });

  it('contadores do painel (/status) seguem o escopo e não são fixos em zero', async () => {
    const [{ r: a1 }] = await q<{ r: Record<string, number> }>(
      'select public.hub_fiscal_status_counters($1, $2) as r',
      [CLINIC_A, UNIT_A1],
    );
    assert.equal(Number(a1.emitters_configured), 1);
    assert.equal(Number(a1.documents_authorized), 1);
    assert.equal(Number(a1.documents_pending), 4);

    const [{ r: a2 }] = await q<{ r: Record<string, number> }>(
      'select public.hub_fiscal_status_counters($1, $2) as r',
      [CLINIC_A, UNIT_A2],
    );
    assert.equal(Number(a2.emitters_configured), 0);
    assert.equal(Number(a2.documents_pending), 1);
    assert.equal(Number(a2.documents_authorized), 0);
  });
});
