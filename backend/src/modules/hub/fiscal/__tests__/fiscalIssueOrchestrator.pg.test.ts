/**
 * Orquestrador de emissão contra PostgreSQL real (RPCs da migration 206) + @sinete/sefaz-sim.
 * Sem mocks de banco nem de SEFIN: multi-documento, perda de resposta, falha intermediária,
 * concorrência, retomada após queda, isolamento por clínica/unidade, cancelamento,
 * substituição com evento e documento legado sem evento.
 *
 * Requer FISCAL_PG_URL e o dist do @petimi/fiscal-engine (npm run build no pacote).
 * Usa um banco próprio (<db>_orq) para não disputar o reset com outras suítes.
 */
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import type { SessaoNfseHomologacao } from '@petimi/fiscal-engine/nfse';
import { isFiscalBlockedError } from '../fiscalBlock';
import { findEventXmlForStatus } from '../fiscalHomologationLive';
import {
  cancelHomologationDocument,
  processFiscalDocument,
  recoverHomologationDocumentEvent,
  retryHomologationDocument,
  substituteHomologationDocument,
  type FiscalIssueDeps,
  type NfseEngine,
} from '../fiscalIssueOrchestrator';
import type { NfseApprovedEmitterConfig } from '../fiscalNfseTaxResolution';
import { fiscalRpcError, type FiscalRpc } from '../fiscalRpc';

const BASE_URL = process.env.FISCAL_PG_URL;
const skip = BASE_URL ? false : 'FISCAL_PG_URL ausente — suíte de banco real não executada';

const CLINIC_A = 'd1a0a111-1111-4111-8111-111111111111';
const CLINIC_B = 'e2b0b222-2222-4222-8222-222222222222';
const UNIT_A1 = '3ed9bfaa-0000-4000-8000-00000000000a';
const UNIT_A2 = '3ed9bfaa-0000-4000-8000-00000000000b';
const EMITTER_A = 'd6896eca-0000-4000-8000-0000000000e1';
const EMITTER_A_CNPJ = '62312291000100';
const PROFILE_VET = '7a000000-0000-4000-8000-000000000001';
const VERSION_VET = '7b000000-0000-4000-8000-000000000001';
const SERVICE_CONS = '5e000000-0000-4000-8000-000000000001';
const LEGACY_CANCELLED = '6f0b0d28-0000-4000-8000-000000000001';

const ENGINE_DIST = pathToFileURL(
  path.resolve(__dirname, '../../../../../../packages/fiscal-engine/dist/nfse/index.js'),
).href;

let pool: Pool;
let engine: NfseEngine & {
  criarSessaoNfseSimHomologacao: (o: Record<string, unknown>) => Promise<SessaoNfseHomologacao>;
};

/** Controle da rede simulada: conta envios e pode "perder" a resposta do próximo envio. */
const net = { posts: 0, dropNextIssueResponse: false };
let session: SessaoNfseHomologacao;

async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}

const pgRpc: FiscalRpc = async <T>(fn: string, args: Record<string, unknown>) => {
  const keys = Object.keys(args);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
  const values = keys.map((k) => {
    const v = args[k];
    return v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
  });
  try {
    return (await pool.query(sql, values)).rows[0].r as T;
  } catch (e) {
    throw fiscalRpcError(e instanceof Error ? e.message : String(e));
  }
};

async function loadApprovedConfig(clinicId: string, emitterId: string) {
  const [row] = await q<NfseApprovedEmitterConfig>(
    `select * from fiscal_emitter_config_versions
     where clinic_id = $1 and fiscal_emitter_id = $2 and environment = 'homologation'
       and approval_status = 'approved' and effective_until is null
     order by version_no desc limit 1`,
    [clinicId, emitterId],
  );
  return row ?? null;
}

function deps(over: Partial<FiscalIssueDeps> = {}): FiscalIssueDeps {
  return {
    rpc: pgRpc,
    engine,
    openSession: async () => session,
    workerId: `teste-${Math.random().toString(36).slice(2, 8)}`,
    leaseMs: 60_000,
    loadApprovedConfig,
    ...over,
  };
}

const FROZEN_VET = {
  id: VERSION_VET,
  approval_status: 'approved',
  has_valid_tax_codes: true,
  c_trib_nac: '050801',
  c_trib_mun: null,
  nbs: null,
  iss_trib_issqn: 1,
  iss_tp_ret_issqn: 1,
  iss_p_aliq: null,
};

function line(grossCents: number, discountCents = 0, codes: Record<string, unknown> = FROZEN_VET) {
  return {
    line_id: `l-${Math.random().toString(36).slice(2, 9)}`,
    gross_cents: grossCents,
    item_discount_cents: discountCents,
    header_discount_cents: 0,
    net_cents: grossCents - discountCents,
    hub_service_type_id: SERVICE_CONS,
    fiscal_tax_profile_id: PROFILE_VET,
    fiscal_tax_profile_version_id: VERSION_VET,
    tax_resolution_origin: 'service_specific',
    tax_codes_json: codes,
    description: 'Consulta veterinaria',
    quantity: 1,
  };
}

function doc(lines: unknown[]) {
  return { model: 'nfse', tomador: { kind: 'cpf', tax_id: '52998224725', name: 'Maria Tutora' }, lines };
}

let keySeq = 0;
async function prepare(documents: unknown[], unitId = UNIT_A1) {
  keySeq += 1;
  return pgRpc<{
    request: { id: string; status: string };
    documents: Array<{ document_id: string; request_doc_index: number; legal_status: string }>;
  }>('hub_fiscal_prepare_issue_request', {
    p_clinic_id: CLINIC_A,
    p_unit_id: unitId,
    p_request_key: `orq-teste-${keySeq}-${Date.now()}`,
    p_request_hash: `h-${keySeq}`,
    p_actor_user_id: null,
    p_request_kind: 'issue',
    p_documents: documents,
  });
}

async function docRow(id: string) {
  const [row] = await q<{
    legal_status: string;
    transmission_status: string;
    access_key: string | null;
    dps_id_42: string | null;
    last_cstat: string | null;
    obligation_id: string;
    event_status: string;
  }>(`select * from fiscal_documents where id = $1`, [id]);
  return row;
}

async function artifacts(id: string) {
  return q<{ artifact_kind: string; sha256_hex: string; storage_path: string; event_type: string | null }>(
    `select artifact_kind, sha256_hex, storage_path, event_type from fiscal_document_artifacts
     where document_id = $1 order by created_at`,
    [id],
  );
}

function decode(p: string): string {
  return Buffer.from(p.replace(/^ephemeral:inline-b64:/, ''), 'base64').toString('utf8');
}

async function authorizedDocument(gross = 15000) {
  const prep = await prepare([doc([line(gross)])]);
  const out = await processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: prep.documents[0].document_id });
  assert.equal(out.result, 'authorized');
  return prep.documents[0].document_id;
}

describe('Orquestrador de emissão — PostgreSQL real + sefaz-sim', { skip }, () => {
  before(async () => {
    const url = new URL(BASE_URL as string);
    const db = `${url.pathname.replace(/^\//, '') || 'fiscal_test'}_orq`;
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
    pool = new Pool({ connectionString: url.toString(), max: 10 });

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

    engine = (await import(ENGINE_DIST)) as typeof engine;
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
  });

  after(async () => {
    await pool?.end();
  });

  beforeEach(() => {
    net.posts = 0;
    net.dropNextIssueResponse = false;
  });

  it('pedido com 2 documentos: cada um com identidade própria, autorizado, artefatos e pedido concluído', async () => {
    const prep = await prepare([doc([line(10000, 1500)]), doc([line(5000)])]);
    assert.equal(prep.documents.length, 2);
    for (const d of prep.documents) {
      const out = await processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: d.document_id });
      assert.equal(out.result, 'authorized', out.message);
      assert.equal(out.legal_status, 'authorized');
      assert.equal(out.access_key?.length, 50);
    }
    const [req] = await q<{ status: string }>(`select status from fiscal_issue_requests where id = $1`, [prep.request.id]);
    assert.equal(req.status, 'completed');

    const arts = await artifacts(prep.documents[0].document_id);
    assert.deepEqual(arts.map((a) => a.artifact_kind).sort(), ['authorized_xml', 'signed_xml']);
    const signed = decode(arts.find((a) => a.artifact_kind === 'signed_xml')!.storage_path);
    // Configuração aprovada, desconto e tomador chegam ao XML assinado.
    assert.match(signed, /<opSimpNac>3<\/opSimpNac>/);
    assert.match(signed, /<pTotTribSN>6\.00<\/pTotTribSN>/);
    assert.match(signed, /<vDescIncond>15\.00<\/vDescIncond>/);
    assert.match(signed, /<CPF>52998224725<\/CPF>/);
    assert.equal(net.posts, 2);
  });

  it('resposta perdida → unknown_outcome; retomada consulta a SEFIN e recupera sem reenviar nem nova identidade', async () => {
    const prep = await prepare([doc([line(12000)])]);
    const id = prep.documents[0].document_id;
    net.dropNextIssueResponse = true;

    const first = await processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: id });
    assert.equal(first.result, 'unknown');
    const mid = await docRow(id);
    assert.equal(mid.legal_status, 'prepared');
    assert.equal(mid.transmission_status, 'unknown_outcome');
    const dpsId = mid.dps_id_42;
    assert.ok(dpsId);

    const retry = await retryHomologationDocument(deps(), {
      clinicId: CLINIC_A,
      unitId: UNIT_A1,
      documentId: id,
      actorUserId: null,
    });
    assert.equal(retry.result, 'recovered_authorized');
    assert.equal(net.posts, 1, 'só houve um envio à SEFIN');
    const end = await docRow(id);
    assert.equal(end.legal_status, 'authorized');
    assert.equal(end.dps_id_42, dpsId);
    const attempts = await q<{ outcome: string }>(
      `select outcome from fiscal_transmission_attempts where document_id = $1 order by attempt_no`,
      [id],
    );
    assert.deepEqual(attempts.map((a) => a.outcome), ['unknown', 'recovered_authorized']);
  });

  it('falha intermediária: documento rejeitado fica "rejected" com cStat real, o outro segue autorizado', async () => {
    const invalid = { ...FROZEN_VET, c_trib_nac: '010101' };
    const prep = await prepare([doc([line(8000)]), doc([line(9000, 0, invalid)])]);
    const [ok, bad] = prep.documents;
    const outBad = await processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: bad.document_id });
    const outOk = await processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: ok.document_id });
    assert.equal(outOk.result, 'authorized');
    assert.equal(outBad.result, 'rejected');
    assert.match(String(outBad.c_stat), /^E\d{4}$/);

    const row = await docRow(bad.document_id);
    assert.equal(row.legal_status, 'rejected');
    assert.match(String(row.last_cstat), /^E\d{4}$/);
    const [obl] = await q<{ obligation_status: string }>(`select obligation_status from fiscal_obligations where id = $1`, [
      row.obligation_id,
    ]);
    assert.equal(obl.obligation_status, 'cancelled', 'obrigação do rejeitado não fica órfã');
    const cov = await q<{ is_live: boolean }>(`select is_live from fiscal_obligation_coverages where document_id = $1`, [
      bad.document_id,
    ]);
    assert.ok(cov.length > 0 && cov.every((c) => c.is_live === false));
    const [req] = await q<{ status: string }>(`select status from fiscal_issue_requests where id = $1`, [prep.request.id]);
    assert.equal(req.status, 'partially_failed');
    const [view] = await q<{ display_status: string }>(
      `select display_status from fiscal_documents_overview where id = $1`,
      [bad.document_id],
    );
    assert.equal(view.display_status, 'rejected');
  });

  it('concorrência: dois processos no mesmo documento transmitem uma única vez', async () => {
    const prep = await prepare([doc([line(7000)])]);
    const id = prep.documents[0].document_id;
    const results = await Promise.all([
      processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: id }),
      processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: id }),
    ]);
    const kinds = results.map((r) => r.result).sort();
    assert.ok(kinds.includes('authorized'), JSON.stringify(kinds));
    assert.ok(
      kinds.filter((k) => k === 'authorized').length === 1,
      `apenas um processo autoriza: ${JSON.stringify(kinds)}`,
    );
    assert.equal(net.posts, 1);
    const sigs = (await artifacts(id)).filter((a) => a.artifact_kind === 'signed_xml');
    assert.equal(sigs.length, 1, 'uma única DPS assinada');
  });

  it('queda depois do lease e antes do registro: retomada após expirar reaproveita os mesmos bytes', async () => {
    const prep = await prepare([doc([line(6000)])]);
    const id = prep.documents[0].document_id;
    const crashing: NfseEngine = {
      ...engine,
      transmitirDpsAssinada: async () => {
        throw new Error('processo encerrado');
      },
    };
    await assert.rejects(
      processFiscalDocument(deps({ engine: crashing, leaseMs: 1000 }), { clinicId: CLINIC_A, documentId: id }),
      /processo encerrado/,
    );
    const signedBefore = (await artifacts(id)).find((a) => a.artifact_kind === 'signed_xml')!.sha256_hex;

    const busy = await processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: id });
    assert.equal(busy.result, 'in_progress', 'lease vigente impede segunda transmissão');

    await new Promise((r) => setTimeout(r, 1200));
    const out = await processFiscalDocument(deps(), { clinicId: CLINIC_A, documentId: id });
    assert.equal(out.result, 'authorized');
    const sigs = (await artifacts(id)).filter((a) => a.artifact_kind === 'signed_xml');
    assert.equal(sigs.length, 1);
    assert.equal(sigs[0].sha256_hex, signedBefore);
    const [job] = await q<{ attempt_no: number; status: string }>(
      `select attempt_no, status from fiscal_outbox_jobs where document_id = $1`,
      [id],
    );
    // Lease ocupado não conta tentativa: queda (1) + retomada (2), que consultou antes de enviar.
    assert.equal(job.attempt_no, 2);
    assert.equal(job.status, 'succeeded');
  });

  it('isolamento: outra unidade e outra clínica não enxergam nem processam o documento', async () => {
    const prep = await prepare([doc([line(4000)])]);
    const id = prep.documents[0].document_id;
    for (const scope of [
      { clinicId: CLINIC_A, unitId: UNIT_A2 },
      { clinicId: CLINIC_B, unitId: UNIT_A1 },
    ]) {
      await assert.rejects(
        retryHomologationDocument(deps(), { ...scope, documentId: id, actorUserId: null }),
        (e: unknown) => isFiscalBlockedError(e) && e.code === 'FISCAL_DOCUMENT_NOT_FOUND' && e.httpStatus === 404,
      );
    }
    const lease = await pgRpc<{ leased: boolean; reason: string }>('hub_fiscal_outbox_lease_job', {
      p_clinic_id: CLINIC_B,
      p_job_id: (await q<{ id: string }>(`select id from fiscal_outbox_jobs where document_id = $1`, [id]))[0].id,
      p_worker_id: 'intruso',
      p_lease_ms: 1000,
    });
    assert.equal(lease.leased, false);
    assert.equal(net.posts, 0);
    assert.equal((await docRow(id)).legal_status, 'prepared');
  });

  it('cancelamento registra o evento e101101 com o XML original; DANFSe encontra a evidência', async () => {
    const id = await authorizedDocument();
    const out = await cancelHomologationDocument(deps(), {
      clinicId: CLINIC_A,
      unitId: UNIT_A1,
      documentId: id,
      actorUserId: null,
      reasonCode: '1',
      reasonText: 'Erro na emissao do documento de teste',
    });
    assert.equal(out.legal_status, 'cancelled');
    const arts = await artifacts(id);
    const ev = arts.find((a) => a.artifact_kind === 'event_xml');
    assert.equal(ev?.event_type, 'e101101');
    assert.match(decode(ev!.storage_path), /101101/);
    assert.ok(findEventXmlForStatus(arts, 'cancelled'));
    const [evRow] = await q<{ source: string; reason_code: string }>(
      `select source, reason_code from fiscal_document_events where document_id = $1`,
      [id],
    );
    assert.equal(evRow.source, 'sefin_response');
    assert.equal(evRow.reason_code, '1');

    const again = await cancelHomologationDocument(deps(), {
      clinicId: CLINIC_A,
      unitId: UNIT_A1,
      documentId: id,
      actorUserId: null,
      reasonCode: '1',
      reasonText: 'Erro na emissao do documento de teste',
    });
    assert.equal(again.result, 'already_final');
  });

  it('substituição: copia dados congelados, nova NFS-e autorizada e original "superseded" com evento e105102', async () => {
    const originalId = await authorizedDocument(20000);
    const res = await substituteHomologationDocument(deps(), {
      clinicId: CLINIC_A,
      unitId: UNIT_A1,
      actorUserId: null,
      requestKey: `subst-${Date.now()}`,
      documentId: originalId,
      reasonCode: '99',
      reasonText: 'Correcao de descricao do servico',
    });
    assert.equal(res.documents.length, 1);
    const [d] = res.documents;
    assert.equal(d.result, 'authorized', d.message);
    assert.equal(d.original_event, 'registered');

    const orig = await docRow(originalId);
    assert.equal(orig.legal_status, 'superseded');
    const arts = await artifacts(originalId);
    assert.equal(arts.find((a) => a.artifact_kind === 'event_xml')?.event_type, 'e105102');
    const [evRow] = await q<{ related_document_id: string }>(
      `select related_document_id from fiscal_document_events where document_id = $1`,
      [originalId],
    );
    assert.equal(evRow.related_document_id, d.document_id);
    const signed = decode((await artifacts(d.document_id)).find((a) => a.artifact_kind === 'signed_xml')!.storage_path);
    assert.match(signed, new RegExp(`<chSubstda>${orig.access_key}</chSubstda>`));
    assert.match(signed, /<vServ>200\.00<\/vServ>/);

    await assert.rejects(
      substituteHomologationDocument(deps(), {
        clinicId: CLINIC_A,
        unitId: UNIT_A2,
        actorUserId: null,
        requestKey: `subst-outra-unidade-${Date.now()}`,
        documentId: d.document_id,
        reasonCode: '01',
        reasonText: null,
      }),
      (e: unknown) => isFiscalBlockedError(e) && e.httpStatus === 404,
    );
  });

  it('legado cancelado sem evento e com chave inconsistente: bloqueia para investigação sem alterar nada', async () => {
    const before = await docRow(LEGACY_CANCELLED);
    await assert.rejects(
      recoverHomologationDocumentEvent(deps(), {
        clinicId: CLINIC_A,
        unitId: UNIT_A1,
        documentId: LEGACY_CANCELLED,
        actorUserId: null,
      }),
      (e: unknown) => isFiscalBlockedError(e) && e.code === 'FISCAL_ACCESS_KEY_INVALID',
    );
    const after = await docRow(LEGACY_CANCELLED);
    assert.deepEqual(after, before);
    assert.equal((await artifacts(LEGACY_CANCELLED)).filter((a) => a.artifact_kind === 'event_xml').length, 0);
  });

  it('autorizado sem evento na SEFIN: recuperação responde "não encontrado" e o documento segue autorizado', async () => {
    const id = await authorizedDocument(3000);
    await assert.rejects(
      recoverHomologationDocumentEvent(deps(), { clinicId: CLINIC_A, unitId: UNIT_A1, documentId: id, actorUserId: null }),
      (e: unknown) => isFiscalBlockedError(e) && e.code === 'FISCAL_EVENT_NOT_FOUND_AT_SEFIN',
    );
    assert.equal((await docRow(id)).legal_status, 'authorized');
  });
});
