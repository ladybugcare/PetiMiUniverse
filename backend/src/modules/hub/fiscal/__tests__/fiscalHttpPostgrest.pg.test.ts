/**
 * Integração ponta a ponta: HTTP (Express + rotas reais) → authenticateUser (GoTrue local) →
 * middleware fiscal → controller → supabase-js → gateway (Kong) → PostgREST v13.0.7 → PostgreSQL
 * com paridade de roles/grants/RLS do Supabase → RPCs da 206 → orquestrador → @sinete/sefaz-sim.
 *
 * Única fronteira substituída: a sessão com a SEFIN (certificado A1 + rede), trocada pelo
 * simulador, como no teste do orquestrador. Nada de mock de banco, PostgREST, auth ou RBAC.
 *
 * Requer FISCAL_PG_URL (banco local) e o dist do @petimi/fiscal-engine. Usa o banco <db>_http.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import Module from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Express } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import type { SessaoNfseHomologacao } from '@petimi/fiscal-engine/nfse';
import { startLocalSupabase, type LocalSupabase } from './support/localSupabase';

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
const EMITTER_A_CNPJ = '62312291000100';
const SERVICE_CONS = '5e000000-0000-4000-8000-000000000001';
const PROFILE_VET = '7a000000-0000-4000-8000-000000000001';

const USERS = {
  adminA: { id: 'aa000000-0000-4000-8000-0000000000a1', clinic: CLINIC_A, role: 'CADMIN', unit: null, status: 'active' },
  assistantA: { id: 'aa000000-0000-4000-8000-0000000000a2', clinic: CLINIC_A, role: 'CASSISTANT', unit: UNIT_A1, status: 'active' },
  managerA2: { id: 'aa000000-0000-4000-8000-0000000000a3', clinic: CLINIC_A, role: 'CMANAGER', unit: UNIT_A2, status: 'active' },
  inactiveA: { id: 'aa000000-0000-4000-8000-0000000000a4', clinic: CLINIC_A, role: 'CADMIN', unit: null, status: 'inactive' },
  adminB: { id: 'bb000000-0000-4000-8000-0000000000b1', clinic: CLINIC_B, role: 'CADMIN', unit: null, status: 'active' },
} as const;
type UserKey = keyof typeof USERS;

const ENGINE_DIST = pathToFileURL(
  path.resolve(__dirname, '../../../../../../packages/fiscal-engine/dist/nfse/index.js'),
).href;

let pool: Pool;
let supa: LocalSupabase;
let app: Express;
let session: SessaoNfseHomologacao;
const net = { posts: 0, dropNextIssueResponse: false };
const savedEnv: Record<string, string | undefined> = {};

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}

function token(user: UserKey): string {
  return supa.signJwt({
    sub: USERS[user].id,
    role: 'authenticated',
    aud: 'authenticated',
    email: `${user}@teste.invalid`,
    exp: Math.floor(Date.now() / 1000) + 600,
  });
}

const api = (method: 'get' | 'post', url: string, user?: UserKey) => {
  const r = request(app)[method](`/api/hub/fiscal${url}`);
  return user ? r.set('Authorization', `Bearer ${token(user)}`) : r;
};

let keySeq = 0;
const newKey = () => `http-${Date.now()}-${(keySeq += 1)}`;

function issueBody(extra: Record<string, unknown> = {}, cents = 10000) {
  return {
    clinic_id: CLINIC_A,
    unit_id: UNIT_A1,
    tomador: { tax_id: '52998224725', name: 'Maria Tutora' },
    items: [{ kind: 'service', id: SERVICE_CONS, quantity: 1, unit_price_cents: cents, discount_cents: 0 }],
    ...extra,
  };
}

/** Argumentos nomeados de cada RPC (PostgREST resolve a função pelo conjunto de nomes). */
async function fiscalRpcs(): Promise<Array<{ name: string; args: Record<string, null> }>> {
  const rows = await q<{ proname: string; argnames: string[] | null; nargs: number }>(
    `select p.proname, p.proargnames argnames, p.pronargs nargs
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'hub\\_fiscal\\_%' and p.prorettype <> 'trigger'::regtype`,
  );
  return rows.map((r) => ({
    name: r.proname,
    args: Object.fromEntries((r.argnames ?? []).slice(0, r.nargs).map((a) => [a, null])),
  }));
}

describe('HTTP → backend → PostgREST → PostgreSQL (paridade Supabase) + sefaz-sim', { skip }, () => {
  before(async () => {
    const url = new URL(BASE_URL as string);
    const db = `${url.pathname.replace(/^\//, '') || 'fiscal_test'}_http`;
    execFileSync(path.resolve(__dirname, '../../../../../test/fiscal-pg/reset-db.sh'), [], {
      env: {
        ...process.env,
        FISCAL_PG_HOST: url.hostname || '/tmp',
        FISCAL_PG_PORT: url.port || '5432',
        FISCAL_PG_USER: decodeURIComponent(url.username || 'postgres'),
        FISCAL_PG_DB: db,
      },
      stdio: 'pipe',
    });
    url.pathname = `/${db}`;
    pool = new Pool({ connectionString: url.toString(), max: 5 });

    await q(
      `update fiscal_emitters set tax_regime = 'simples_me_epp', crt = 1,
         address_street = 'Rua Teste', address_number = '10', address_district = 'Centro',
         address_city = 'Franca', address_uf = 'SP', address_cep = '14400000'
       where id = $1`,
      [EMITTER_A],
    );
    await q(
      `insert into fiscal_emitter_config_versions (clinic_id, fiscal_emitter_id, version_no, environment,
         nfse_serie, effective_from, approval_status, nfse_op_simp_nac, nfse_reg_ap_trib_sn,
         nfse_reg_esp_trib, nfse_tot_trib_mode, nfse_p_tot_trib_sn)
       values ($1, $2, 1, 'homologation', '1', now(), 'approved', 3, 1, 0, 'p_tot_trib_sn', 6.00)`,
      [CLINIC_A, EMITTER_A],
    );
    // Perfil VET completo (ISS informado), aprovado pela RPC oficial; a v1 legada fica intacta.
    const [v2] = await q<{ id: string }>(
      `insert into fiscal_tax_profile_versions (clinic_id, fiscal_tax_profile_id, version_no, effective_from,
         approval_status, c_trib_nac, iss_trib_issqn, iss_tp_ret_issqn, has_valid_tax_codes)
       values ($1, $2, 2, now(), 'draft', '050801', 1, 1, false) returning id`,
      [CLINIC_A, PROFILE_VET],
    );
    await q(`select public.hub_fiscal_approve_tax_profile_version($1, $2, $3, null, null)`, [
      CLINIC_A,
      PROFILE_VET,
      v2.id,
    ]);
    for (const [key, u] of Object.entries(USERS)) {
      await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [
        u.id,
        `${key}@teste.invalid`,
        JSON.stringify({ role: u.role }),
      ]);
      await q(
        `insert into clinic_users (user_id, clinic_id, unit_id, role, status) values ($1, $2, $3, $4, $5)`,
        [u.id, u.clinic, u.unit, u.role, u.status],
      );
    }

    supa = await startLocalSupabase({ pgUrl: url.toString() });
    for (const k of [
      'SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'SUPABASE_SERVICE_ROLE_KEY',
      'HUB_FISCAL_ENABLED',
      'HUB_FISCAL_ALLOWED_CLINIC_IDS',
      'HUB_FISCAL_TP_AMB',
      'HUB_FISCAL_DEPLOYMENT_ENV',
    ]) {
      savedEnv[k] = process.env[k];
    }
    process.env.SUPABASE_URL = supa.url;
    process.env.SUPABASE_ANON_KEY = supa.anonKey;
    process.env.SUPABASE_SERVICE_ROLE_KEY = supa.serviceRoleKey;
    process.env.HUB_FISCAL_ENABLED = 'true';
    process.env.HUB_FISCAL_ALLOWED_CLINIC_IDS = `${CLINIC_A},${CLINIC_B}`;
    delete process.env.HUB_FISCAL_TP_AMB;
    delete process.env.HUB_FISCAL_DEPLOYMENT_ENV;

    const engine = (await import(ENGINE_DIST)) as {
      criarSessaoNfseSimHomologacao: (o: Record<string, unknown>) => Promise<SessaoNfseHomologacao>;
    };
    session = await engine.criarSessaoNfseSimHomologacao({
      cnpj: EMITTER_A_CNPJ,
      prestadorNome: 'Ladybug Labs LTDA',
      municipio: { cMun: '3513009', nome: 'Franca' },
      endereco: { xLgr: 'Rua Teste', nro: '10', xBairro: 'Centro', UF: 'SP', CEP: '14400000' },
      servicos: [{ codigo: '050801', descricao: 'Consulta veterinaria', aliquota: '2.00' }],
      interceptor: async (
        ctx: { metodo: string; path: string; request: unknown },
        next: (r: unknown) => Promise<unknown>,
      ) => {
        const isIssue = ctx.metodo === 'POST' && /\/nfse$/.test(ctx.path);
        if (isIssue) net.posts += 1;
        const resp = await next(ctx.request);
        if (isIssue && net.dropNextIssueResponse) {
          net.dropNextIssueResponse = false;
          throw Object.assign(new Error('tempo esgotado aguardando a SEFIN'), { code: 'tempo_esgotado' });
        }
        return resp;
      },
    });

    // Fronteira SEFIN: o módulo que abre a sessão com certificado real passa a devolver o simulador.
    const sefinModule = require.resolve('../fiscalEphemeralA1');
    const stub = new Module(sefinModule);
    stub.filename = sefinModule;
    stub.loaded = true;
    stub.exports = {
      openEphemeralHomologNfseSession: async () => session,
      requireHomologPfxPathOutsideRepo: () => {
        throw new Error('certificado real indisponível no teste');
      },
      readHomologPfxPassword: () => {
        throw new Error('certificado real indisponível no teste');
      },
    };
    require.cache[sefinModule] = stub;

    const express = (await import('express')).default;
    const { default: fiscalRoutes } = await import('../fiscalRoutes');
    const { supabaseAdmin } = await import('../../../../config/supabase');
    assert.equal(
      (supabaseAdmin as unknown as { supabaseUrl?: string; rest?: { url?: string } }).rest?.url?.startsWith(supa.url) ??
        process.env.SUPABASE_URL === supa.url,
      true,
      'o backend precisa falar com o Supabase local',
    );
    app = express();
    app.use(express.json());
    app.use('/api/hub/fiscal', fiscalRoutes);
  });

  after(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await supa?.stop();
    await pool?.end();
  });

  beforeEach(() => {
    net.posts = 0;
    net.dropNextIssueResponse = false;
  });

  describe('PostgREST com as chaves públicas', () => {
    it('anon e authenticated não executam nenhuma RPC fiscal (42501), com os argumentos corretos', async () => {
      const rpcs = await fiscalRpcs();
      assert.ok(rpcs.length >= 15, `RPCs encontradas: ${rpcs.length}`);
      const userJwt = token('adminA');
      for (const fn of rpcs) {
        const asAnon = await fetch(`${supa.url}/rest/v1/rpc/${fn.name}`, {
          method: 'POST',
          headers: { apikey: supa.anonKey, 'content-type': 'application/json' },
          body: JSON.stringify(fn.args),
        });
        const anonBody = (await asAnon.json()) as { code?: string };
        assert.equal(asAnon.status, 401, `${fn.name} (anon) → ${asAnon.status} ${JSON.stringify(anonBody)}`);
        assert.equal(anonBody.code, '42501', `${fn.name} (anon)`);

        const asUser = await fetch(`${supa.url}/rest/v1/rpc/${fn.name}`, {
          method: 'POST',
          headers: { apikey: supa.anonKey, authorization: `Bearer ${userJwt}`, 'content-type': 'application/json' },
          body: JSON.stringify(fn.args),
        });
        const userBody = (await asUser.json()) as { code?: string };
        assert.equal(asUser.status, 403, `${fn.name} (authenticated) → ${asUser.status} ${JSON.stringify(userBody)}`);
        assert.equal(userBody.code, '42501', `${fn.name} (authenticated)`);
      }
    });

    it('anon e authenticated não leem nem gravam tabelas/views fiscais', async () => {
      const rels = await q<{ relname: string; relkind: string }>(
        `select c.relname, c.relkind::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname like 'fiscal%' and c.relkind in ('r', 'v')`,
      );
      const userJwt = token('adminA');
      for (const { relname, relkind } of rels) {
        const read = await fetch(`${supa.url}/rest/v1/${relname}?select=*&limit=1`, {
          headers: { apikey: supa.anonKey },
        });
        assert.equal(read.status, 401, `${relname} leitura anon → ${read.status}`);
        const readUser = await fetch(`${supa.url}/rest/v1/${relname}?select=*&limit=1`, {
          headers: { apikey: supa.anonKey, authorization: `Bearer ${userJwt}` },
        });
        assert.equal(readUser.status, 403, `${relname} leitura authenticated → ${readUser.status}`);
        if (relkind === 'v') {
          // View não atualizável: o PostgreSQL recusa a escrita (55000) antes da checagem de permissão.
          const w = await fetch(`${supa.url}/rest/v1/${relname}`, {
            method: 'POST',
            headers: { apikey: supa.anonKey, authorization: `Bearer ${userJwt}`, 'content-type': 'application/json' },
            body: JSON.stringify({}),
          });
          assert.ok(w.status >= 400, `${relname} escrita em view → ${w.status}`);
          continue;
        }
        const write = await fetch(`${supa.url}/rest/v1/${relname}`, {
          method: 'POST',
          headers: { apikey: supa.anonKey, authorization: `Bearer ${userJwt}`, 'content-type': 'application/json' },
          body: JSON.stringify({}),
        });
        const writeBody = await write.text();
        assert.equal(write.status, 403, `${relname} escrita authenticated → ${write.status} ${writeBody}`);
      }
      const docs = await q<{ n: string }>(`select count(*) n from fiscal_documents`);
      assert.ok(Number(docs[0].n) > 0, 'os dados existem; a recusa é de permissão, não de tabela vazia');
    });

    it('sem apikey, com apikey desconhecida ou JWT de outro segredo: recusado', async () => {
      assert.equal((await fetch(`${supa.url}/rest/v1/fiscal_documents`)).status, 401);
      assert.equal(
        (await fetch(`${supa.url}/rest/v1/fiscal_documents`, { headers: { apikey: 'chave-qualquer' } })).status,
        401,
      );
      const forged = supa.signJwt({ role: 'service_role' }, 'outro-segredo-com-tamanho-suficiente-1234');
      const res = await fetch(`${supa.url}/rest/v1/fiscal_documents?select=id`, {
        headers: { apikey: supa.anonKey, authorization: `Bearer ${forged}` },
      });
      assert.equal(res.status, 401);
    });

    it('service_role continua operando (o backend depende disso)', async () => {
      const res = await fetch(`${supa.url}/rest/v1/rpc/hub_fiscal_status_counters`, {
        method: 'POST',
        headers: { apikey: supa.serviceRoleKey, 'content-type': 'application/json' },
        body: JSON.stringify({ p_clinic_id: CLINIC_A, p_unit_id: null }),
      });
      assert.equal(res.status, 200, await res.text());
    });
  });

  describe('autenticação e RBAC pela API do backend', () => {
    it('sem token, token de outro segredo ou usuário inexistente: 401', async () => {
      assert.equal((await api('get', `/status?clinic_id=${CLINIC_A}`)).status, 401);
      const forged = supa.signJwt(
        { sub: USERS.adminA.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600 },
        'segredo-errado-com-tamanho-suficiente-000000',
      );
      const r1 = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`).set('Authorization', `Bearer ${forged}`);
      assert.equal(r1.status, 401);
      const ghost = supa.signJwt({
        sub: 'cc000000-0000-4000-8000-0000000000c1',
        role: 'authenticated',
        exp: Math.floor(Date.now() / 1000) + 600,
      });
      const r2 = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`).set('Authorization', `Bearer ${ghost}`);
      assert.equal(r2.status, 401);
      const expired = supa.signJwt({ sub: USERS.adminA.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) - 5 });
      const r3 = await request(app).get(`/api/hub/fiscal/status?clinic_id=${CLINIC_A}`).set('Authorization', `Bearer ${expired}`);
      assert.equal(r3.status, 401);
    });

    it('papel sem permissão fiscal, outra clínica e vínculo inativo: 403', async () => {
      const ok = await api('get', `/status?clinic_id=${CLINIC_A}`, 'adminA');
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const assistant = await api('get', `/status?clinic_id=${CLINIC_A}&unit_id=${UNIT_A1}`, 'assistantA');
      assert.equal(assistant.status, 403);
      assert.equal(assistant.body.code, 'FISCAL_PERMISSION_DENIED');
      const crossTenant = await api('get', `/documents?clinic_id=${CLINIC_A}`, 'adminB');
      assert.equal(crossTenant.status, 403);
      assert.equal(crossTenant.body.code, 'FISCAL_MEMBERSHIP_REQUIRED');
      const inactive = await api('get', `/status?clinic_id=${CLINIC_A}`, 'inactiveA');
      assert.equal(inactive.status, 403);
      const managerIssue = await api('post', `/homologation/nfse/issue`, 'managerA2').send(
        issueBody({ unit_id: UNIT_A2, request_key: newKey() }),
      );
      assert.equal(managerIssue.status, 403, 'gerente não tem hub.fiscal.issue');
    });

    it('travas: tpAmb=1 ou ambiente de produção derrubam o módulo inteiro, mesmo para CADMIN', async () => {
      try {
        process.env.HUB_FISCAL_TP_AMB = '1';
        const r = await api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: newKey() }));
        assert.equal(r.status, 403);
        assert.equal(r.body.code, 'FISCAL_MODULE_DISABLED');
        delete process.env.HUB_FISCAL_TP_AMB;
        process.env.HUB_FISCAL_DEPLOYMENT_ENV = 'production';
        const r2 = await api('get', `/status?clinic_id=${CLINIC_A}`, 'adminA');
        assert.equal(r2.status, 403);
      } finally {
        delete process.env.HUB_FISCAL_TP_AMB;
        delete process.env.HUB_FISCAL_DEPLOYMENT_ENV;
      }
      assert.equal(net.posts, 0, 'nada chegou à SEFIN');
    });
  });

  describe('emissão em homologação pela API', () => {
    it('emite, persiste via PostgREST e o replay da mesma chave não reenvia', async () => {
      const key = newKey();
      const first = await api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: key }));
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.equal(first.body.replayed, false);
      assert.equal(first.body.documents.length, 1);
      const out = first.body.documents[0];
      assert.equal(out.legal_status, 'authorized', JSON.stringify(out));
      assert.equal(out.access_key?.length, 50);
      assert.equal(net.posts, 1);

      const again = await api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: key }));
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(again.body.replayed, true);
      assert.equal(again.body.documents[0].document_id, out.document_id);
      assert.equal(net.posts, 1, 'replay não transmite de novo');

      const conflict = await api('post', '/homologation/nfse/issue', 'adminA').send(
        issueBody({ request_key: key }, 20000),
      );
      assert.equal(conflict.status, 409, JSON.stringify(conflict.body));

      const [doc] = await q<{ fiscal_emitter_id: string; clinic_id: string; legal_status: string }>(
        `select fiscal_emitter_id, clinic_id, legal_status from fiscal_documents where id = $1`,
        [out.document_id],
      );
      assert.deepEqual(doc, { fiscal_emitter_id: EMITTER_A, clinic_id: CLINIC_A, legal_status: 'authorized' });
    });

    it('não confia no corpo: emitente, clínica ou unidade alheios são ignorados ou recusados', async () => {
      const spoofEmitter = await api('post', '/homologation/nfse/issue', 'adminA').send(
        issueBody({ request_key: newKey(), fiscal_emitter_id: EMITTER_B, emitter_cnpj: '11222333000181' }),
      );
      assert.equal(spoofEmitter.status, 201, JSON.stringify(spoofEmitter.body));
      const [doc] = await q<{ fiscal_emitter_id: string }>(`select fiscal_emitter_id from fiscal_documents where id = $1`, [
        spoofEmitter.body.documents[0].document_id,
      ]);
      assert.equal(doc.fiscal_emitter_id, EMITTER_A, 'emitente vem do vínculo da unidade');

      const otherClinicInBody = await api('post', `/homologation/nfse/issue?clinic_id=${CLINIC_A}`, 'adminA').send(
        issueBody({ request_key: newKey(), clinic_id: CLINIC_B }),
      );
      assert.equal(otherClinicInBody.status, 400, JSON.stringify(otherClinicInBody.body));

      const foreignUnit = await api('post', '/homologation/nfse/issue', 'adminA').send(
        issueBody({ request_key: newKey(), unit_id: UNIT_B1 }),
      );
      assert.equal(foreignUnit.status, 403);
      assert.equal(foreignUnit.body.code, 'FISCAL_UNIT_OUT_OF_CLINIC');
      assert.equal(net.posts, 1, 'só a emissão legítima transmitiu');
    });

    it('resposta perdida vira "resultado desconhecido" e a retomada recupera sem reenviar', async () => {
      net.dropNextIssueResponse = true;
      const r = await api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: newKey() }, 12000));
      assert.ok([200, 201, 202].includes(r.status), JSON.stringify(r.body));
      const out = r.body.documents[0];
      assert.equal(out.transmission_status, 'unknown_outcome', JSON.stringify(out));
      assert.equal(net.posts, 1);

      const rec = await api('post', `/homologation/nfse/${out.document_id}/recover`, 'adminA').send({
        clinic_id: CLINIC_A,
        unit_id: UNIT_A1,
      });
      assert.equal(rec.status, 200, JSON.stringify(rec.body));
      assert.equal(rec.body.document.result, 'recovered_authorized');
      assert.equal(net.posts, 1, 'retomada consultou, não reenviou');
    });

    it('requisições concorrentes com a mesma chave transmitem uma única vez', async () => {
      const key = newKey();
      const [a, b] = await Promise.all([
        api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: key }, 13000)),
        api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: key }, 13000)),
      ]);
      assert.ok([200, 201].includes(a.status), JSON.stringify(a.body));
      assert.ok([200, 201].includes(b.status), JSON.stringify(b.body));
      assert.equal(a.body.documents[0].document_id, b.body.documents[0].document_id);
      const [{ n }] = await q<{ n: string }>(
        `select count(*) n from fiscal_issue_requests where clinic_id = $1 and request_key = $2`,
        [CLINIC_A, key],
      );
      assert.equal(Number(n), 1);
      assert.equal(net.posts, 1);
    });

    it('cancelamento exige motivo codificado e registra o evento', async () => {
      const issued = await api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: newKey() }, 14000));
      const id = issued.body.documents[0].document_id;
      const bad = await api('post', `/homologation/nfse/${id}/cancel`, 'adminA').send({
        clinic_id: CLINIC_A,
        unit_id: UNIT_A1,
        reason_code: '7',
        reason: 'motivo qualquer com tamanho suficiente',
      });
      assert.equal(bad.status >= 400 && bad.status < 500, true, JSON.stringify(bad.body));
      const ok = await api('post', `/homologation/nfse/${id}/cancel`, 'adminA').send({
        clinic_id: CLINIC_A,
        unit_id: UNIT_A1,
        reason_code: '1',
        reason: 'Erro na emissão do documento de teste',
      });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const [doc] = await q<{ legal_status: string }>(`select legal_status from fiscal_documents where id = $1`, [id]);
      assert.equal(doc.legal_status, 'cancelled');
      const events = await q<{ event_type: string; status: string; reason_code: string | null }>(
        `select event_type, status, reason_code from fiscal_document_events where document_id = $1`,
        [id],
      );
      assert.ok(
        events.some((e) => e.event_type === 'e101101' && e.reason_code === '1'),
        JSON.stringify(events),
      );
    });

    it('troca de regime após a aprovação bloqueia a emissão pela API', async () => {
      await q(`update fiscal_emitters set tax_regime = 'normal' where id = $1`, [EMITTER_A]);
      try {
        const r = await api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: newKey() }));
        assert.equal(r.status, 422, JSON.stringify(r.body));
        assert.match(JSON.stringify(r.body), /regime/i);
      } finally {
        await q(`update fiscal_emitters set tax_regime = 'simples_me_epp' where id = $1`, [EMITTER_A]);
      }
      assert.equal(net.posts, 0);
    });
  });

  describe('isolamento de leitura pela API', () => {
    it('outra clínica e outra unidade não enxergam documentos', async () => {
      const issued = await api('post', '/homologation/nfse/issue', 'adminA').send(issueBody({ request_key: newKey() }, 15000));
      const id = issued.body.documents[0].document_id;

      const listB = await api('get', `/documents?clinic_id=${CLINIC_B}`, 'adminB');
      assert.equal(listB.status, 200, JSON.stringify(listB.body));
      const idsB = (listB.body.documents ?? listB.body.items ?? []).map((d: { id: string }) => d.id);
      assert.ok(!idsB.includes(id));
      const detailB = await api('get', `/documents/${id}?clinic_id=${CLINIC_B}`, 'adminB');
      assert.equal(detailB.status, 404);

      const detailA2 = await api('get', `/documents/${id}?clinic_id=${CLINIC_A}&unit_id=${UNIT_A2}`, 'managerA2');
      assert.equal(detailA2.status, 404, JSON.stringify(detailA2.body));
      const xmlA2 = await api('get', `/documents/${id}/artifacts/xml?clinic_id=${CLINIC_A}&unit_id=${UNIT_A2}`, 'managerA2');
      assert.equal(xmlA2.status, 404);

      const detailA = await api('get', `/documents/${id}?clinic_id=${CLINIC_A}`, 'adminA');
      assert.equal(detailA.status, 200, JSON.stringify(detailA.body));
    });
  });

  describe('configuração do emitente pela API', () => {
    it('rascunho incoerente é recusado com o detalhe; coerente é aprovado e encerra o vigente', async () => {
      const bad = await api('post', '/emitter-configs/homologation', 'adminA').send({
        clinic_id: CLINIC_A,
        fiscal_emitter_id: EMITTER_A_FILIAL,
        nfse_serie: '1',
        nfse_op_simp_nac: 3,
        nfse_reg_ap_trib_sn: 1,
        nfse_reg_esp_trib: 0,
        nfse_tot_trib_mode: 'p_tot_trib_sn',
      });
      assert.equal(bad.status, 201, JSON.stringify(bad.body));
      const refused = await api('post', `/emitter-configs/${bad.body.config.id}/approve`, 'adminA').send({ clinic_id: CLINIC_A });
      assert.equal(refused.status, 422, JSON.stringify(refused.body));
      assert.match(String(refused.body.error), /pTotTribSN/);

      const good = await api('post', '/emitter-configs/homologation', 'adminA').send({
        clinic_id: CLINIC_A,
        fiscal_emitter_id: EMITTER_A_FILIAL,
        nfse_serie: '2',
        nfse_op_simp_nac: 3,
        nfse_reg_ap_trib_sn: 1,
        nfse_reg_esp_trib: 0,
        nfse_tot_trib_mode: 'p_tot_trib_sn',
        nfse_p_tot_trib_sn: 4.5,
      });
      const approved = await api('post', `/emitter-configs/${good.body.config.id}/approve`, 'adminA').send({ clinic_id: CLINIC_A });
      assert.equal(approved.status, 200, JSON.stringify(approved.body));

      const fromOtherClinic = await api('post', `/emitter-configs/${good.body.config.id}/approve`, 'adminB').send({
        clinic_id: CLINIC_B,
      });
      assert.ok([404, 409].includes(fromOtherClinic.status), JSON.stringify(fromOtherClinic.body));
      const list = await api('get', `/emitter-configs?clinic_id=${CLINIC_B}&emitter_id=${EMITTER_A_FILIAL}`, 'adminB');
      assert.deepEqual(list.body.configs ?? [], []);
    });
  });
});
