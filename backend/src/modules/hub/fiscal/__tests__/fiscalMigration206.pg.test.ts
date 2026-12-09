/**
 * Migration 206 contra PostgreSQL real (sem mocks): numeração, pedido idempotente,
 * lease escopado, resultado de transmissão, eventos, imutabilidade e constraints.
 *
 * Requer FISCAL_PG_URL (ex.: postgres://postgres@localhost:55432/fiscal_test) e o
 * script test/fiscal-pg/reset-db.sh. Sem FISCAL_PG_URL a suíte é pulada explicitamente.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

const PG_URL = process.env.FISCAL_PG_URL;
const skip = PG_URL ? false : 'FISCAL_PG_URL ausente — suíte de banco real não executada';

const CLINIC_A = 'd1a0a111-1111-4111-8111-111111111111';
const CLINIC_B = 'e2b0b222-2222-4222-8222-222222222222';
const UNIT_A1 = '3ed9bfaa-0000-4000-8000-00000000000a';
const UNIT_A2 = '3ed9bfaa-0000-4000-8000-00000000000b';
const UNIT_B1 = '4fe0c0bb-0000-4000-8000-00000000000c';
const EMITTER_A = 'd6896eca-0000-4000-8000-0000000000e1';
const EMITTER_A_FILIAL = 'd6896eca-0000-4000-8000-0000000000e2';
const PROFILE_VET = '7a000000-0000-4000-8000-000000000001';
const PROFILE_BT = '7a000000-0000-4000-8000-000000000002';
const PROFILE_FILIAL = '7a000000-0000-4000-8000-000000000003';
const SERVICE_CONS = '5e000000-0000-4000-8000-000000000001';
const SERVICE_BANHO = '5e000000-0000-4000-8000-000000000002';
const ITEM_RACAO = '1e000000-0000-4000-8000-000000000001';
const LEGACY_CANCELLED = '6f0b0d28-0000-4000-8000-000000000001';
const LEGACY_PREPARED_REJECTED = 'e442529e-0000-4000-8000-000000000003';
const LEGACY_AUTHORIZED = 'fde095db-0000-4000-8000-000000000005';

let pool: Pool;

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query(sql, params);
  return res.rows as T[];
}

async function rpc<T = Record<string, unknown>>(fn: string, args: unknown[]): Promise<T> {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const rows = await q<{ r: T }>(`select public.${fn}(${placeholders}) as r`, args);
  return rows[0].r;
}

async function expectPgError(promise: Promise<unknown>, pattern: RegExp) {
  await assert.rejects(promise, (err: Error) => {
    assert.match(err.message, pattern);
    return true;
  });
}

function line(netCents: number, extra: Record<string, unknown> = {}) {
  return {
    line_id: `l-${netCents}-${Math.random().toString(36).slice(2, 7)}`,
    gross_cents: netCents,
    item_discount_cents: 0,
    header_discount_cents: 0,
    net_cents: netCents,
    hub_service_type_id: SERVICE_CONS,
    fiscal_tax_profile_id: PROFILE_VET,
    tax_resolution_origin: 'service_specific',
    tax_codes_json: { c_trib_nac: '050801' },
    description: 'Consulta veterinária',
    ...extra,
  };
}

function nfseDoc(lines: unknown[], extra: Record<string, unknown> = {}) {
  return {
    model: 'nfse',
    tomador: { kind: 'cpf', tax_id: '52998224725', name: 'Maria Tutora' },
    lines,
    ...extra,
  };
}

async function approveEmitterA() {
  await q(`update fiscal_emitters set tax_regime = 'simples_me_epp', crt = 1 where id = $1`, [EMITTER_A]);
  await q(
    `insert into fiscal_emitter_config_versions (clinic_id, fiscal_emitter_id, version_no, environment,
       nfse_serie, effective_from, approval_status, nfse_op_simp_nac, nfse_reg_ap_trib_sn,
       nfse_reg_esp_trib, nfse_tot_trib_mode, nfse_p_tot_trib_sn)
     values ($1, $2, 1, 'homologation', '1', now(), 'approved', 3, 1, 0, 'p_tot_trib_sn', 6.00)`,
    [CLINIC_A, EMITTER_A],
  );
}

describe('Migration 206 — PostgreSQL real', { skip }, () => {
  before(() => {
    const url = new URL(PG_URL as string);
    execFileSync(path.resolve(__dirname, '../../../../../test/fiscal-pg/reset-db.sh'), [], {
      env: {
        ...process.env,
        FISCAL_PG_HOST: url.hostname || '/tmp',
        FISCAL_PG_PORT: url.port || '5432',
        FISCAL_PG_USER: decodeURIComponent(url.username || 'postgres'),
        FISCAL_PG_DB: url.pathname.replace(/^\//, '') || 'fiscal_test',
      },
      stdio: 'pipe',
    });
    pool = new Pool({ connectionString: PG_URL, max: 20 });
  });

  after(async () => {
    await pool?.end();
  });

  describe('paridade com o Supabase e superfície exposta pela API', () => {
    const parity = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../../../../test/fiscal-pg/supabase-parity.json'), 'utf8'),
    ) as {
      roles: Record<string, { login: boolean; inherit: boolean; bypassrls: boolean }>;
      authenticator_members: string[];
      role_config: Record<string, string[]>;
      default_acl_postgres_public: Record<string, string[]>;
      auth_functions: string[];
    };

    it('roles, herança, timeouts, default privileges e auth.* iguais ao snapshot do preprod', async () => {
      const roles = await q<{ rolname: string; rolcanlogin: boolean; rolinherit: boolean; rolbypassrls: boolean }>(
        `select rolname, rolcanlogin, rolinherit, rolbypassrls from pg_roles where rolname = any($1)`,
        [Object.keys(parity.roles)],
      );
      assert.deepEqual(
        Object.fromEntries(
          roles.map((r) => [r.rolname, { login: r.rolcanlogin, inherit: r.rolinherit, bypassrls: r.rolbypassrls }]),
        ),
        parity.roles,
      );
      const members = await q<{ rolname: string }>(
        `select r.rolname from pg_auth_members am join pg_roles r on r.oid = am.roleid
         join pg_roles m on m.oid = am.member where m.rolname = 'authenticator' order by 1`,
      );
      assert.deepEqual(members.map((m) => m.rolname), [...parity.authenticator_members].sort());
      const cfg = await q<{ rolname: string; cfg: string[] }>(
        `select rolname, array(select unnest(rolconfig) order by 1) cfg from pg_roles
         where rolname = any($1) and rolconfig is not null`,
        [Object.keys(parity.role_config)],
      );
      assert.deepEqual(Object.fromEntries(cfg.map((c) => [c.rolname, c.cfg])), parity.role_config);
      const acl = await q<{ objtype: string; entries: string[] }>(
        `select d.defaclobjtype::text objtype,
                array(select regexp_replace(e::text, '/.*$', '') from unnest(d.defaclacl) e order by 1) entries
         from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
         where n.nspname = 'public' and pg_get_userbyid(d.defaclrole) = 'postgres'`,
      );
      assert.deepEqual(Object.fromEntries(acl.map((a) => [a.objtype, a.entries])), parity.default_acl_postgres_public);
      const authFns = await q<{ sig: string }>(
        `select format('%s(%s) %s', p.proname, pg_get_function_identity_arguments(p.oid), pg_get_function_result(p.oid)) sig
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'auth' and p.proname in ('uid', 'role', 'jwt') order by 1`,
      );
      assert.deepEqual(authFns.map((f) => f.sig), parity.auth_functions);
    });

    it('nenhuma função fiscal é executável por anon ou authenticated; RPCs hub_fiscal_* só por service_role', async () => {
      const fns = await q<{ sig: string; anon: boolean; authn: boolean; svc: boolean; rpc: boolean }>(
        `select p.oid::regprocedure::text sig,
                has_function_privilege('anon', p.oid, 'EXECUTE') anon,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') authn,
                has_function_privilege('service_role', p.oid, 'EXECUTE') svc,
                p.proname like 'hub\\_fiscal\\_%' rpc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and (p.proname like '%fiscal%')`,
      );
      assert.ok(fns.length >= 20, `esperava as funções fiscais, achou ${fns.length}`);
      const exposed = fns.filter((f) => f.anon || f.authn).map((f) => f.sig);
      assert.deepEqual(exposed, [], `expostas a anon/authenticated: ${exposed.join(', ')}`);
      const rpcWithoutService = fns.filter((f) => f.rpc && !f.svc).map((f) => f.sig);
      assert.deepEqual(rpcWithoutService, []);
    });

    it('tabelas, views e sequências fiscais sem privilégio para anon/authenticated e com RLS', async () => {
      const rels = await q<{ relname: string; relkind: string; rls: boolean; anon: boolean; authn: boolean }>(
        `select c.relname, c.relkind::text, c.relrowsecurity rls,
                exists (select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                        where a.grantee = 'anon'::regrole) anon,
                exists (select 1 from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                        where a.grantee = 'authenticated'::regrole) authn
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname like 'fiscal%' and c.relkind in ('r', 'v', 'm', 'S')`,
      );
      assert.ok(rels.length >= 20, `esperava as relações fiscais, achou ${rels.length}`);
      const exposed = rels.filter((r) => r.anon || r.authn).map((r) => `${r.relname}(${r.relkind})`);
      assert.deepEqual(exposed, [], `com privilégio para anon/authenticated: ${exposed.join(', ')}`);
      const withoutRls = rels.filter((r) => r.relkind === 'r' && !r.rls).map((r) => r.relname);
      assert.deepEqual(withoutRls, []);
    });
  });

  describe('dados legados preservados', () => {
    it('documentos legados mantêm status originais e código inválido aprovado não é reescrito', async () => {
      const docs = await q<{ id: string; legal_status: string; transmission_status: string }>(
        `select id, legal_status, transmission_status from fiscal_documents order by document_number`,
      );
      assert.deepEqual(
        docs.map((d) => d.legal_status),
        ['cancelled', 'superseded', 'prepared', 'prepared', 'authorized'],
      );
      const [tpv] = await q<{ c_trib_nac: string; approval_status: string }>(
        `select c_trib_nac, approval_status from fiscal_tax_profile_versions where id = '7b000000-0000-4000-8000-000000000002'`,
      );
      assert.equal(tpv.c_trib_nac, '05938');
      assert.equal(tpv.approval_status, 'approved');
    });

    it('view exibe legado prepared com job falho como rejeição pendente de conciliação, sem alterar o dado', async () => {
      const [row] = await q<{ display_status: string; legal_status: string; total_net_cents: string; unit_id: string }>(
        `select display_status, legal_status, total_net_cents, unit_id from fiscal_documents_overview where id = $1`,
        [LEGACY_PREPARED_REJECTED],
      );
      assert.equal(row.display_status, 'rejected_unreconciled');
      assert.equal(row.legal_status, 'prepared');
      assert.equal(Number(row.total_net_cents), 100);
      assert.equal(row.unit_id, UNIT_A1);
    });
  });

  describe('numeração durável', () => {
    it('semeia com max(existente)+1 e é única sob concorrência', async () => {
      const calls = Array.from({ length: 25 }, () =>
        rpc<string>('hub_fiscal_next_document_number', [CLINIC_A, EMITTER_A, 'homologation', 'nfse', '1']),
      );
      const numbers = (await Promise.all(calls)).map(Number).sort((a, b) => a - b);
      assert.equal(new Set(numbers).size, 25);
      assert.equal(numbers[0], 208625);
      assert.equal(numbers[24], 208649);
    });

    it('série inválida é recusada', async () => {
      await expectPgError(
        rpc('hub_fiscal_next_document_number', [CLINIC_A, EMITTER_A, 'homologation', 'nfse', 'A1']),
        /FISCAL_SERIE_INVALID/,
      );
    });

    it('anon/authenticated não executam as RPCs fiscais', async () => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query('set local role anon');
        await expectPgError(
          client.query(`select public.hub_fiscal_next_document_number($1,$2,'homologation','nfse','1')`, [
            CLINIC_A,
            EMITTER_A,
          ]),
          /permission denied/,
        );
      } finally {
        await client.query('rollback');
        client.release();
      }
    });
  });

  describe('configuração tributária do emitente', () => {
    it('não aprova com regime desconhecido', async () => {
      await expectPgError(
        q(
          `insert into fiscal_emitter_config_versions (clinic_id, fiscal_emitter_id, version_no, environment,
             nfse_serie, effective_from, approval_status, nfse_op_simp_nac, nfse_reg_ap_trib_sn,
             nfse_reg_esp_trib, nfse_tot_trib_mode, nfse_p_tot_trib_sn)
           values ($1, $2, 9, 'homologation', '1', now(), 'approved', 3, 1, 0, 'p_tot_trib_sn', 6.00)`,
          [CLINIC_A, EMITTER_A],
        ),
        /^FISCAL_CONFIG_NOT_APPROVABLE: regime tributário do emitente desconhecido/,
      );
    });

    it('recusa combinação de totTrib incompatível com o regime (MEI com pTotTribSN)', async () => {
      await q(`update fiscal_emitters set tax_regime = 'simples_mei' where id = $1`, [EMITTER_A_FILIAL]);
      await expectPgError(
        q(
          `insert into fiscal_emitter_config_versions (clinic_id, fiscal_emitter_id, version_no, environment,
             nfse_serie, effective_from, approval_status, nfse_op_simp_nac, nfse_reg_esp_trib,
             nfse_tot_trib_mode, nfse_p_tot_trib_sn)
           values ($1, $2, 1, 'homologation', '1', now(), 'approved', 2, 0, 'p_tot_trib_sn', 6.00)`,
          [CLINIC_A, EMITTER_A_FILIAL],
        ),
        /^FISCAL_CONFIG_NOT_APPROVABLE: .*MEI não aceita pTotTribSN/,
      );
      await q(`update fiscal_emitters set tax_regime = 'simples_me_epp' where id = $1`, [EMITTER_A_FILIAL]);
    });

    it('emissão é bloqueada sem configuração aprovada', async () => {
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-sem-config-0001', 'h1', null, 'issue', JSON.stringify([nfseDoc([line(1000)])]),
        ]),
        /FISCAL_EMITTER_CONFIG_NOT_APPROVED/,
      );
    });

    it('aprova com regime ME/EPP coerente e a versão aprovada fica imutável', async () => {
      await approveEmitterA();
      await expectPgError(
        q(`update fiscal_emitter_config_versions set nfse_p_tot_trib_sn = 9.99 where fiscal_emitter_id = $1`, [
          EMITTER_A,
        ]),
        /FISCAL_CONFIG_APPROVED_IMMUTABLE/,
      );
    });

    it('troca de regime depois da aprovação bloqueia a emissão até nova configuração', async () => {
      await q(`update fiscal_emitters set tax_regime = 'normal' where id = $1`, [EMITTER_A]);
      try {
        await expectPgError(
          rpc('hub_fiscal_prepare_issue_request', [
            CLINIC_A, UNIT_A1, 'req-regime-mudou-0001', 'h1', null, 'issue', JSON.stringify([nfseDoc([line(1000)])]),
          ]),
          /FISCAL_EMITTER_REGIME_CONFIG_MISMATCH/,
        );
      } finally {
        await q(`update fiscal_emitters set tax_regime = 'simples_me_epp' where id = $1`, [EMITTER_A]);
      }
    });
  });

  describe('pedido de emissão idempotente', () => {
    it('prepara 2 documentos com identidade própria, snapshot congelado, coberturas e jobs', async () => {
      const state = await rpc<{
        replayed: boolean;
        request: { id: string; status: string; fiscal_emitter_id: string };
        documents: Array<{ document_id: string; document_number: string; job_status: string; total_net_cents: number }>;
      }>('hub_fiscal_prepare_issue_request', [
        CLINIC_A, UNIT_A1, 'req-multi-0001', 'hash-multi', null, 'issue',
        JSON.stringify([
          nfseDoc([line(1500), line(500, { gross_cents: 700, item_discount_cents: 200 })]),
          nfseDoc([line(2500)], { tomador: { kind: 'cnpj', tax_id: '11222333000181', name: 'Pet Shop LTDA' } }),
        ]),
      ]);
      assert.equal(state.replayed, false);
      assert.equal(state.request.fiscal_emitter_id, EMITTER_A);
      assert.equal(state.documents.length, 2);
      assert.notEqual(state.documents[0].document_number, state.documents[1].document_number);
      assert.deepEqual(state.documents.map((d) => Number(d.total_net_cents)), [2000, 2500]);
      assert.ok(state.documents.every((d) => d.job_status === 'pending'));

      const [snap] = await q<{ frozen: boolean; gross: string; disc: string }>(
        `select s.frozen_at is not null frozen, s.total_gross_cents gross, s.total_item_discount_cents disc
         from fiscal_documents d join fiscal_allocation_snapshots s on s.id = d.snapshot_id where d.id = $1`,
        [state.documents[0].document_id],
      );
      assert.equal(snap.frozen, true);
      assert.equal(Number(snap.gross), 2200);
      assert.equal(Number(snap.disc), 200);
      const cov = await q(`select 1 from fiscal_obligation_coverages where document_id = $1`, [
        state.documents[0].document_id,
      ]);
      assert.equal(cov.length, 2);
    });

    it('reenvio com mesma chave e mesmo conteúdo devolve os mesmos documentos', async () => {
      const again = await rpc<{ replayed: boolean; documents: Array<{ document_id: string }> }>(
        'hub_fiscal_prepare_issue_request',
        [CLINIC_A, UNIT_A1, 'req-multi-0001', 'hash-multi', null, 'issue', JSON.stringify([nfseDoc([line(1)])])],
      );
      assert.equal(again.replayed, true);
      assert.equal(again.documents.length, 2);
    });

    it('mesma chave com conteúdo diferente é conflito explícito', async () => {
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-multi-0001', 'outro-hash', null, 'issue', JSON.stringify([nfseDoc([line(1)])]),
        ]),
        /FISCAL_REQUEST_KEY_REUSED/,
      );
    });

    it('requisições concorrentes com a mesma chave criam um único pedido', async () => {
      const docs = JSON.stringify([nfseDoc([line(900)]), nfseDoc([line(800)])]);
      const results = await Promise.all(
        Array.from({ length: 8 }, () =>
          rpc<{ request: { id: string } }>('hub_fiscal_prepare_issue_request', [
            CLINIC_A, UNIT_A1, 'req-concorrente-01', 'hash-conc', null, 'issue', docs,
          ]),
        ),
      );
      assert.equal(new Set(results.map((r) => r.request.id)).size, 1);
      const [{ n }] = await q<{ n: string }>(
        `select count(*) n from fiscal_documents d join fiscal_issue_requests r on r.id = d.issue_request_id
         where r.request_key = 'req-concorrente-01'`,
      );
      assert.equal(Number(n), 2);
    });

    it('falha intermediária (2º documento inválido) não deixa obrigação/documento órfão', async () => {
      const before = await q<{ n: string }>(`select count(*) n from fiscal_obligations`);
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-falha-meio-01', 'hash-fm', null, 'issue',
          JSON.stringify([nfseDoc([line(1000)]), nfseDoc([line(1000, { gross_cents: 999 })])]),
        ]),
        /conservation|check/i,
      );
      const after = await q<{ n: string }>(`select count(*) n from fiscal_obligations`);
      assert.equal(after[0].n, before[0].n);
      const req = await q(`select 1 from fiscal_issue_requests where request_key = 'req-falha-meio-01'`);
      assert.equal(req.length, 0);
    });

    it('emitente vem do vínculo da unidade; unidade sem vínculo ou de outra clínica é recusada', async () => {
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A2, 'req-unidade-sem-01', 'h', null, 'issue', JSON.stringify([nfseDoc([line(100)])]),
        ]),
        /FISCAL_UNIT_WITHOUT_EMITTER/,
      );
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_B1, 'req-unidade-outra-01', 'h', null, 'issue', JSON.stringify([nfseDoc([line(100)])]),
        ]),
        /FISCAL_UNIT_WITHOUT_EMITTER/,
      );
    });

    it('NFC-e live permanece bloqueada', async () => {
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-nfce-live-01', 'h', null, 'issue',
          JSON.stringify([{ model: 'nfce', lines: [line(100)] }]),
        ]),
        /FISCAL_MODEL_LIVE_BLOCKED/,
      );
    });

    it('tomador com documento malformado é recusado pela constraint', async () => {
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-tomador-ruim-1', 'h', null, 'issue',
          JSON.stringify([nfseDoc([line(100)], { tomador: { kind: 'cpf', tax_id: '123', name: 'X' } })]),
        ]),
        /fiscal_documents_tomador_check/,
      );
    });
  });

  describe('lease escopado, DPS assinada e resultado de transmissão', () => {
    let docId: string;
    let jobId: string;

    before(async () => {
      const state = await rpc<{ documents: Array<{ document_id: string; outbox_job_id: string }> }>(
        'hub_fiscal_prepare_issue_request',
        [CLINIC_A, UNIT_A1, 'req-lease-000001', 'hash-lease', null, 'issue', JSON.stringify([nfseDoc([line(1200)])])],
      );
      docId = state.documents[0].document_id;
      jobId = state.documents[0].outbox_job_id;
    });

    it('outra clínica não enxerga o job', async () => {
      const r = await rpc<{ leased: boolean; reason: string }>('hub_fiscal_outbox_lease_job', [
        CLINIC_B, jobId, 'w-b', 60000,
      ]);
      assert.equal(r.leased, false);
      assert.equal(r.reason, 'not_found');
    });

    it('DPS assinada é persistida antes do HTTP e não pode divergir', async () => {
      const first = await rpc<{ attached: boolean }>('hub_fiscal_attach_signed_dps', [
        CLINIC_A, docId, 'DPS351300926231229100010000100000000020862', '351300926231229100010000100000000020862', 'PGRwcz4=', 'sha-dps-1',
      ]);
      assert.equal(first.attached, true);
      const replay = await rpc<{ attached: boolean }>('hub_fiscal_attach_signed_dps', [
        CLINIC_A, docId, 'DPS351300926231229100010000100000000020862', '351300926231229100010000100000000020862', 'PGRwcz4=', 'sha-dps-1',
      ]);
      assert.equal(replay.attached, false);
      await expectPgError(
        rpc('hub_fiscal_attach_signed_dps', [CLINIC_A, docId, 'x', 'y', 'b3V0cmE=', 'sha-outra']),
        /FISCAL_SIGNED_DPS_DIVERGENT/,
      );
    });

    it('lease concorrente: só um worker obtém o job', async () => {
      const leases = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          rpc<{ leased: boolean }>('hub_fiscal_outbox_lease_job', [CLINIC_A, jobId, `w-${i}`, 60000]),
        ),
      );
      assert.equal(leases.filter((l) => l.leased).length, 1);
    });

    it('token de fencing antigo é recusado; UNKNOWN mantém identidade e permite novo lease', async () => {
      const [job] = await q<{ fencing_token: string }>(`select fencing_token from fiscal_outbox_jobs where id = $1`, [jobId]);
      const stale = await rpc<{ ok: boolean; reason: string }>('hub_fiscal_record_transmission_outcome', [
        CLINIC_A, jobId, Number(job.fencing_token) - 1, 'authorized', 200, '100', 'ok', 'chave', null, 'eA==', 'sha', null,
      ]);
      assert.equal(stale.ok, false);
      assert.equal(stale.reason, 'stale_fencing_token');

      const unknown = await rpc<{ ok: boolean; job_status: string }>('hub_fiscal_record_transmission_outcome', [
        CLINIC_A, jobId, Number(job.fencing_token), 'unknown', null, null, null, null, null, null, null, 'timeout',
      ]);
      assert.equal(unknown.ok, true);
      const [doc] = await q<{ transmission_status: string; legal_status: string; document_number: string }>(
        `select transmission_status, legal_status, document_number from fiscal_documents where id = $1`,
        [docId],
      );
      assert.equal(doc.transmission_status, 'unknown_outcome');
      assert.equal(doc.legal_status, 'prepared');

      const relet = await rpc<{ leased: boolean; job: { fencing_token: number } }>('hub_fiscal_outbox_lease_job', [
        CLINIC_A, jobId, 'w-retry', 60000,
      ]);
      assert.equal(relet.leased, true);
      const ok = await rpc<{ ok: boolean }>('hub_fiscal_record_transmission_outcome', [
        CLINIC_A, jobId, relet.job.fencing_token, 'recovered_authorized', 200, '100', 'Autorizada',
        '35130092623122910001000010000000002086212345678', '2086', 'PE5GU2U+', 'sha-auth-novo', null,
      ]);
      assert.equal(ok.ok, true);
      const [after] = await q<{ legal_status: string; document_number: string; attempts: string }>(
        `select d.legal_status, d.document_number,
           (select count(*) from fiscal_transmission_attempts a where a.document_id = d.id) attempts
         from fiscal_documents d where d.id = $1`,
        [docId],
      );
      assert.equal(after.legal_status, 'authorized');
      assert.equal(after.document_number, doc.document_number);
      assert.equal(Number(after.attempts), 2);
    });

    it('rejeição real vira documento rejected (terminal) e libera coberturas', async () => {
      const state = await rpc<{ request: { id: string }; documents: Array<{ document_id: string; outbox_job_id: string }> }>(
        'hub_fiscal_prepare_issue_request',
        [CLINIC_A, UNIT_A1, 'req-rejeicao-0001', 'hash-rej', null, 'issue', JSON.stringify([nfseDoc([line(300)]), nfseDoc([line(400)])])],
      );
      const [d0, d1] = state.documents;
      const l0 = await rpc<{ job: { fencing_token: number } }>('hub_fiscal_outbox_lease_job', [CLINIC_A, d0.outbox_job_id, 'w', 60000]);
      await rpc('hub_fiscal_record_transmission_outcome', [
        CLINIC_A, d0.outbox_job_id, l0.job.fencing_token, 'rejected', 200, 'E0058', 'Tomador não pode ser alterado', null, null, null, null, null,
      ]);
      const [doc] = await q<{ legal_status: string; last_cstat: string; is_live: boolean }>(
        `select legal_status, last_cstat, is_live from fiscal_documents where id = $1`,
        [d0.document_id],
      );
      assert.deepEqual(doc, { legal_status: 'rejected', last_cstat: 'E0058', is_live: false });
      const live = await q(`select 1 from fiscal_obligation_coverages where document_id = $1 and is_live`, [d0.document_id]);
      assert.equal(live.length, 0);
      const [req] = await q<{ status: string }>(`select status from fiscal_issue_requests where id = $1`, [state.request.id]);
      assert.equal(req.status, 'processing');

      const l1 = await rpc<{ job: { fencing_token: number } }>('hub_fiscal_outbox_lease_job', [CLINIC_A, d1.outbox_job_id, 'w', 60000]);
      await rpc('hub_fiscal_record_transmission_outcome', [
        CLINIC_A, d1.outbox_job_id, l1.job.fencing_token, 'authorized', 200, '100', 'ok',
        '35130092623122910001000010000000002086299999999', null, 'PE5GU2U+', 'sha-auth-d1', null,
      ]);
      const [req2] = await q<{ status: string }>(`select status from fiscal_issue_requests where id = $1`, [state.request.id]);
      assert.equal(req2.status, 'partially_failed');

      await expectPgError(
        q(`update fiscal_documents set legal_status = 'authorized' where id = $1`, [d0.document_id]),
        /FISCAL_DOCUMENT_INVALID_TRANSITION: rejected -> authorized/,
      );
      const term = await rpc<{ leased: boolean; reason: string }>('hub_fiscal_outbox_lease_job', [CLINIC_A, d0.outbox_job_id, 'w', 60000]);
      assert.equal(term.reason, 'terminal');
    });

    it('autorização sem XML original é recusada', async () => {
      const state = await rpc<{ documents: Array<{ outbox_job_id: string }> }>(
        'hub_fiscal_prepare_issue_request',
        [CLINIC_A, UNIT_A1, 'req-sem-xml-00001', 'hash-sx', null, 'issue', JSON.stringify([nfseDoc([line(300)])])],
      );
      const l = await rpc<{ job: { fencing_token: number } }>('hub_fiscal_outbox_lease_job', [
        CLINIC_A, state.documents[0].outbox_job_id, 'w', 60000,
      ]);
      await expectPgError(
        rpc('hub_fiscal_record_transmission_outcome', [
          CLINIC_A, state.documents[0].outbox_job_id, l.job.fencing_token, 'authorized', 200, '100', 'ok', 'chave-x', null, null, null, null,
        ]),
        /FISCAL_AUTHORIZED_WITHOUT_XML/,
      );
    });
  });

  describe('eventos governamentais e imutabilidade', () => {
    it('registra o evento de cancelamento de documento legado já cancelado sem reescrever seu status', async () => {
      const r = await rpc<{ registered: boolean }>('hub_fiscal_register_document_event', [
        CLINIC_A, LEGACY_CANCELLED, 'e101101', 1, 'sefin_recovery', 'PGV2ZW50by8+', 'sha-ev-1',
        '135', 'Evento registrado', 'prot-1', null, '1', 'Erro na emissão', null, null,
      ]);
      assert.equal(r.registered, true);
      const replay = await rpc<{ registered: boolean }>('hub_fiscal_register_document_event', [
        CLINIC_A, LEGACY_CANCELLED, 'e101101', 1, 'sefin_recovery', 'PGV2ZW50by8+', 'sha-ev-1',
        null, null, null, null, null, null, null, null,
      ]);
      assert.equal(replay.registered, false);
      await expectPgError(
        rpc('hub_fiscal_register_document_event', [
          CLINIC_A, LEGACY_CANCELLED, 'e101101', 1, 'sefin_recovery', 'b3V0cm8=', 'sha-outro',
          null, null, null, null, null, null, null, null,
        ]),
        /FISCAL_EVENT_XML_DIVERGENT/,
      );
      const [view] = await q<{ display_status: string; has_event_xml: boolean }>(
        `select display_status, has_event_xml from fiscal_documents_overview where id = $1`,
        [LEGACY_CANCELLED],
      );
      assert.deepEqual(view, { display_status: 'cancelled', has_event_xml: true });
    });

    it('cancelamento de documento autorizado aplica a transição junto com o evento', async () => {
      await rpc('hub_fiscal_register_document_event', [
        CLINIC_A, LEGACY_AUTHORIZED, 'e101101', 1, 'sefin_response', 'PGNhbmMvPg==', 'sha-ev-2',
        '135', 'ok', null, null, '1', 'teste', null, null,
      ]);
      const [doc] = await q<{ legal_status: string; event_status: string }>(
        `select legal_status, event_status from fiscal_documents where id = $1`,
        [LEGACY_AUTHORIZED],
      );
      assert.deepEqual(doc, { legal_status: 'cancelled', event_status: 'cancel_authorized' });
    });

    it('artefatos, eventos, tentativas e documentos não podem ser apagados ou reescritos', async () => {
      await expectPgError(q(`update fiscal_document_artifacts set storage_path = 'x'`), /FISCAL_ARTIFACT_IMMUTABLE/);
      await expectPgError(q(`delete from fiscal_document_artifacts`), /FISCAL_ARTIFACT_IMMUTABLE/);
      await expectPgError(q(`delete from fiscal_document_events`), /FISCAL_APPEND_ONLY/);
      await expectPgError(q(`update fiscal_transmission_attempts set outcome = 'authorized'`), /FISCAL_APPEND_ONLY/);
      await expectPgError(q(`delete from fiscal_documents where id = $1`, [LEGACY_CANCELLED]), /FISCAL_APPEND_ONLY/);
      await expectPgError(
        q(`update fiscal_documents set document_number = '1' where id = $1`, [LEGACY_CANCELLED]),
        /FISCAL_DOCUMENT_IDENTITY_IMMUTABLE/,
      );
      await expectPgError(
        q(`update fiscal_documents set access_key = 'outra' where id = $1`, [LEGACY_CANCELLED]),
        /FISCAL_DOCUMENT_SET_ONCE_FIELD/,
      );
      await q(`update fiscal_document_artifacts set legal_hold_until = current_date + 30 where document_id = $1`, [
        LEGACY_CANCELLED,
      ]);
    });
  });

  describe('substituição', () => {
    it('exige original autorizado do mesmo emitente/unidade e só admite uma substituição ativa', async () => {
      const prep = await rpc<{ documents: Array<{ document_id: string; outbox_job_id: string }> }>(
        'hub_fiscal_prepare_issue_request',
        [CLINIC_A, UNIT_A1, 'req-original-0001', 'h-orig', null, 'issue', JSON.stringify([nfseDoc([line(1000)])])],
      );
      const orig = prep.documents[0];
      const l = await rpc<{ job: { fencing_token: number } }>('hub_fiscal_outbox_lease_job', [CLINIC_A, orig.outbox_job_id, 'w', 60000]);
      await rpc('hub_fiscal_record_transmission_outcome', [
        CLINIC_A, orig.outbox_job_id, l.job.fencing_token, 'authorized', 200, '100', 'ok',
        '35130092623122910001000010000000002086277777777', null, 'PE5GU2U+', 'sha-auth-orig', null,
      ]);

      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-subst-legado-1', 'h', null, 'substitute',
          JSON.stringify([nfseDoc([line(1000)], { supersedes_document_id: LEGACY_PREPARED_REJECTED })]),
        ]),
        /FISCAL_SUBSTITUTION_ORIGINAL_NOT_AUTHORIZED/,
      );

      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-subst-sem-motivo', 'h', null, 'substitute',
          JSON.stringify([nfseDoc([line(1000)], { supersedes_document_id: orig.document_id })]),
        ]),
        /^FISCAL_SUBSTITUTION_REASON_INVALID/,
      );
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-subst-99-sem-texto', 'h', null, 'substitute',
          JSON.stringify([
            nfseDoc([line(1000)], { supersedes_document_id: orig.document_id, substitution: { reason_code: '99' } }),
          ]),
        ]),
        /fiscal_documents_substitution_reason_check/,
      );

      const motivo = { reason_code: '99', reason_text: 'Correcao de descricao do servico' };
      const subst = await rpc<{ documents: Array<{ document_id: string }> }>('hub_fiscal_prepare_issue_request', [
        CLINIC_A, UNIT_A1, 'req-subst-000001', 'h-s1', null, 'substitute',
        JSON.stringify([nfseDoc([line(1000)], { supersedes_document_id: orig.document_id, substitution: motivo })]),
      ]);
      assert.equal(subst.documents.length, 1);
      const ctx = await rpc<{
        document: { substitution_reason_code: string; supersedes_document_id: string };
        original: { access_key: string };
        config: { id: string } | null;
        lines: unknown[];
      }>('hub_fiscal_document_transmission_context', [CLINIC_A, subst.documents[0].document_id]);
      assert.equal(ctx.document.substitution_reason_code, '99');
      assert.equal(ctx.original.access_key, '35130092623122910001000010000000002086277777777');
      assert.ok(ctx.config?.id, 'contexto traz a versão de configuração aprovada usada no preparo');
      assert.equal(ctx.lines.length, 1);
      await expectPgError(
        rpc('hub_fiscal_prepare_issue_request', [
          CLINIC_A, UNIT_A1, 'req-subst-000002', 'h-s2', null, 'substitute',
          JSON.stringify([nfseDoc([line(1000)], { supersedes_document_id: orig.document_id, substitution: motivo })]),
        ]),
        /uniq_fiscal_documents_one_substitute/,
      );
    });
  });

  describe('vínculos de catálogo e unidade→emitente', () => {
    it('perfil de outro emitente não pode ser vinculado', async () => {
      await expectPgError(
        q(
          `insert into fiscal_catalog_links (clinic_id, fiscal_emitter_id, fiscal_tax_profile_id, binding_mode, hub_service_type_id)
           values ($1, $2, $3, 'specific', $4)`,
          [CLINIC_A, EMITTER_A, PROFILE_FILIAL, SERVICE_BANHO],
        ),
        /fiscal_catalog_links_profile_same_emitter_fk/,
      );
    });

    it('produto não aceita perfil de serviço NFS-e', async () => {
      await expectPgError(
        q(
          `insert into fiscal_catalog_links (clinic_id, fiscal_emitter_id, fiscal_tax_profile_id, binding_mode, hub_inventory_item_id)
           values ($1, $2, $3, 'specific', $4)`,
          [CLINIC_A, EMITTER_A, PROFILE_VET, ITEM_RACAO],
        ),
        /FISCAL_LINK_MODEL_MISMATCH/,
      );
    });

    it('lote é atômico: um item inválido desfaz todos', async () => {
      const before = await q<{ n: string }>(`select count(*) n from fiscal_catalog_links`);
      await expectPgError(
        rpc('hub_fiscal_batch_upsert_catalog_links', [
          CLINIC_A, EMITTER_A,
          JSON.stringify([
            { target: 'service', id: SERVICE_BANHO, binding_mode: 'specific', fiscal_tax_profile_id: PROFILE_VET },
            { target: 'product', id: ITEM_RACAO, binding_mode: 'specific', fiscal_tax_profile_id: PROFILE_VET },
          ]),
          null,
        ]),
        /FISCAL_LINK_MODEL_MISMATCH/,
      );
      const after = await q<{ n: string }>(`select count(*) n from fiscal_catalog_links`);
      assert.equal(after[0].n, before[0].n);

      const ok = await rpc<{ created: number; unchanged: number }>('hub_fiscal_batch_upsert_catalog_links', [
        CLINIC_A, EMITTER_A,
        JSON.stringify([
          { target: 'service', id: SERVICE_BANHO, binding_mode: 'specific', fiscal_tax_profile_id: PROFILE_VET },
          { target: 'service', id: SERVICE_CONS, binding_mode: 'specific', fiscal_tax_profile_id: PROFILE_VET },
        ]),
        null,
      ]);
      assert.deepEqual({ created: ok.created, unchanged: ok.unchanged }, { created: 1, unchanged: 1 });
    });

    it('aprovação de versão com cTribNac de 5 dígitos é bloqueada', async () => {
      await expectPgError(
        q(
          `insert into fiscal_tax_profile_versions (clinic_id, fiscal_tax_profile_id, version_no, effective_from,
             approval_status, c_trib_nac, has_valid_tax_codes, iss_trib_issqn, iss_tp_ret_issqn)
           values ($1, $2, 5, now() + interval '1 year', 'approved', '05938', true, 1, 1)`,
          [CLINIC_A, PROFILE_VET],
        ),
        /^FISCAL_TAX_CODES_INVALID: cTribNac deve ter 6 dígitos/,
      );
    });

    it('troca de emitente da unidade é bloqueada com emissão em andamento e serializada', async () => {
      await expectPgError(
        rpc('hub_fiscal_switch_unit_emitter', [CLINIC_A, UNIT_A1, EMITTER_A_FILIAL, null]),
        /FISCAL_UNIT_HAS_IN_FLIGHT_DOCUMENTS/,
      );
      const results = await Promise.all([
        rpc<{ changed: boolean }>('hub_fiscal_switch_unit_emitter', [CLINIC_A, UNIT_A2, EMITTER_A_FILIAL, null]),
        rpc<{ changed: boolean }>('hub_fiscal_switch_unit_emitter', [CLINIC_A, UNIT_A2, EMITTER_A_FILIAL, null]),
      ]);
      assert.equal(results.filter((r) => r.changed).length, 1);
      const open = await q(`select 1 from fiscal_unit_emitters where unit_id = $1 and effective_until is null`, [UNIT_A2]);
      assert.equal(open.length, 1);
      await expectPgError(
        rpc('hub_fiscal_switch_unit_emitter', [CLINIC_B, UNIT_A2, null, null]),
        /FISCAL_UNIT_NOT_IN_CLINIC/,
      );
    });
  });

  describe('aprovação de versão de perfil (hub_fiscal_approve_tax_profile_version)', () => {
    async function draft(profileId: string, versionNo: number, cTribNac: string, from: string) {
      const [row] = await q<{ id: string }>(
        `insert into fiscal_tax_profile_versions (clinic_id, fiscal_tax_profile_id, version_no, effective_from,
           approval_status, c_trib_nac, has_valid_tax_codes, iss_trib_issqn, iss_tp_ret_issqn)
         values ($1, $2, $3, ${from}, 'draft', $4, false, 1, 1) returning id`,
        [CLINIC_A, profileId, versionNo, cTribNac],
      );
      return row.id;
    }
    const versions = (profileId: string) =>
      q<{ version_no: number; approval_status: string; effective_from: Date; effective_until: Date | null }>(
        `select version_no, approval_status, effective_from, effective_until
         from fiscal_tax_profile_versions where fiscal_tax_profile_id = $1 order by version_no`,
        [profileId],
      );

    it('falha na liberação desfaz tudo: a versão vigente continua aprovada', async () => {
      const id = await draft(PROFILE_BT, 2, '1234', 'now()');
      await expectPgError(
        rpc('hub_fiscal_approve_tax_profile_version', [CLINIC_A, PROFILE_BT, id, null, null]),
        /FISCAL_TAX_CODES_INVALID/,
      );
      const [v1, v2] = await versions(PROFILE_BT);
      assert.equal(v1.approval_status, 'approved');
      assert.equal(v1.effective_until, null);
      assert.equal(v2.approval_status, 'draft');
    });

    it('liberação imediata encerra a anterior na mesma transação; vigência no passado vira agora', async () => {
      const id = await draft(PROFILE_BT, 3, '050801', "now() - interval '5 days'");
      const res = await rpc<{ scheduled: boolean; version: { effective_from: string } }>(
        'hub_fiscal_approve_tax_profile_version',
        [CLINIC_A, PROFILE_BT, id, null, 'Contador X'],
      );
      assert.equal(res.scheduled, false);
      assert.ok(Date.now() - Date.parse(res.version.effective_from) < 60_000);
      const list = await versions(PROFILE_BT);
      assert.equal(list[0].approval_status, 'superseded');
      assert.equal(list[2].approval_status, 'approved');
      assert.equal(list.filter((v) => v.approval_status === 'approved').length, 1);
      await expectPgError(
        rpc('hub_fiscal_approve_tax_profile_version', [CLINIC_A, PROFILE_BT, id, null, null]),
        /FISCAL_TAX_PROFILE_VERSION_NOT_DRAFT/,
      );
    });

    it('vigência futura: anterior segue vigente até o início da nova, sem lacuna', async () => {
      const id = await draft(PROFILE_VET, 2, '050801', "now() + interval '10 days'");
      const res = await rpc<{ scheduled: boolean }>('hub_fiscal_approve_tax_profile_version', [
        CLINIC_A, PROFILE_VET, id, null, null,
      ]);
      assert.equal(res.scheduled, true);
      const [v1, v2] = await versions(PROFILE_VET);
      assert.equal(v1.approval_status, 'approved');
      assert.equal(v2.approval_status, 'approved');
      assert.equal(v1.effective_until?.getTime(), v2.effective_from.getTime());
      const inForce = await q<{ version_no: number }>(
        `select version_no from fiscal_tax_profile_versions
         where fiscal_tax_profile_id = $1 and approval_status = 'approved' and validity_period @> now()`,
        [PROFILE_VET],
      );
      assert.deepEqual(inForce.map((r) => r.version_no), [1]);

      const other = await draft(PROFILE_VET, 3, '050801', 'now()');
      await expectPgError(
        rpc('hub_fiscal_approve_tax_profile_version', [CLINIC_A, PROFILE_VET, other, null, null]),
        /FISCAL_TAX_PROFILE_FUTURE_VERSION_PENDING/,
      );
    });

    it('perfil de outra clínica é recusado', async () => {
      const id = await draft(PROFILE_VET, 4, '050801', 'now()');
      await expectPgError(
        rpc('hub_fiscal_approve_tax_profile_version', [CLINIC_B, PROFILE_VET, id, null, null]),
        /FISCAL_TAX_PROFILE_NOT_FOUND/,
      );
    });
  });

  describe('aprovação da configuração do emitente (hub_fiscal_approve_emitter_config)', () => {
    async function configDraft(versionNo: number, pTotTribSn: string | null) {
      const [row] = await q<{ id: string }>(
        `insert into fiscal_emitter_config_versions (clinic_id, fiscal_emitter_id, version_no, environment,
           nfse_serie, effective_from, approval_status, nfse_op_simp_nac, nfse_reg_ap_trib_sn,
           nfse_reg_esp_trib, nfse_tot_trib_mode, nfse_p_tot_trib_sn)
         values ($1, $2, $3, 'homologation', '1', now(), 'draft', 3, 1, 0, 'p_tot_trib_sn', $4) returning id`,
        [CLINIC_A, EMITTER_A_FILIAL, versionNo, pTotTribSn],
      );
      return row.id;
    }
    const configs = () =>
      q<{ version_no: number; approval_status: string; effective_until: Date | null }>(
        `select version_no, approval_status, effective_until from fiscal_emitter_config_versions
         where fiscal_emitter_id = $1 and version_no >= 11 order by version_no`,
        [EMITTER_A_FILIAL],
      );

    it('rascunho incoerente com o regime não é aprovado e continua rascunho', async () => {
      const id = await configDraft(11, null);
      await expectPgError(
        rpc('hub_fiscal_approve_emitter_config', [CLINIC_A, id, null]),
        /FISCAL_CONFIG_NOT_APPROVABLE: .*pTotTribSN/,
      );
      assert.deepEqual((await configs()).map((c) => c.approval_status), ['draft']);
    });

    it('nova aprovação encerra a vigente na mesma transação', async () => {
      const first = await configDraft(12, '6.00');
      await rpc('hub_fiscal_approve_emitter_config', [CLINIC_A, first, null]);
      const second = await configDraft(13, '7.50');
      const res = await rpc<{ closed_config_ids: string[] }>('hub_fiscal_approve_emitter_config', [
        CLINIC_A, second, null,
      ]);
      assert.deepEqual(res.closed_config_ids, [first]);
      const list = await configs();
      assert.deepEqual(
        list.map((c) => [c.version_no, c.approval_status]),
        [[11, 'draft'], [12, 'superseded'], [13, 'approved']],
      );
      assert.ok(list[1].effective_until);
      await expectPgError(
        rpc('hub_fiscal_approve_emitter_config', [CLINIC_A, second, null]),
        /FISCAL_CONFIG_NOT_DRAFT/,
      );
    });

    it('configuração de outra clínica é recusada', async () => {
      const id = await configDraft(14, '6.00');
      await expectPgError(rpc('hub_fiscal_approve_emitter_config', [CLINIC_B, id, null]), /FISCAL_CONFIG_NOT_FOUND/);
    });
  });
});
