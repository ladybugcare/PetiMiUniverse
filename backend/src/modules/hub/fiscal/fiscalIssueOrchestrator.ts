/**
 * Orquestrador de emissão NFS-e (homologação) no backend.
 *
 * Fluxo por pedido (request_key idempotente):
 *   planejamento a partir do banco → pré-validação da DPS (sem consumir numeração) →
 *   hub_fiscal_prepare_issue_request (pedido + obrigação + snapshot + número + documento
 *   + job, numa transação) → cada documento é processado de forma independente.
 *
 * Fluxo por documento (retomável a qualquer momento):
 *   contexto do banco → DPS assinada UMA vez e persistida antes do HTTP →
 *   lease do job da própria clínica → transmissão (consulta a SEFIN antes de reenviar
 *   quando uma tentativa anterior pode ter chegado) → resultado atômico com fencing.
 *
 * Eventos (cancelamento, substituição) só são registrados com o XML original da SEFIN.
 */

import { createHash } from 'node:crypto';
import type {
  DesfechoCancelamento,
  DesfechoTransmissao,
  EventoNfse,
  SessaoNfseHomologacao,
} from '@petimi/fiscal-engine/nfse';
import { FiscalBlockedError, isFiscalBlockedError } from './fiscalBlock';
import { loadApprovedEmitterConfig, loadUnitEmissionContext } from './fiscalEmissionContext';
import { lineGrossCents, planIssueItems, validateIssueItems, type FiscalIssueItemInput } from './fiscalIssueInput';
import {
  resolveNfseDps,
  type NfseApprovedEmitterConfig,
  type NfseApprovedProfileVersion,
  type NfseDocumentLine,
  type NfseDpsData,
  type NfseEmitterForDps,
  type NfseSubstitutionContext,
} from './fiscalNfseTaxResolution';
import { fiscalTomadorLookup } from './fiscalRepository';
import type { FiscalRpc } from './fiscalRpc';
import { resolveFiscalTomador, type FiscalTomadorInput, type ResolvedFiscalTomador } from './fiscalTomador';

const INLINE_B64_PREFIX = 'ephemeral:inline-b64:';
const NFSE_ACCESS_KEY = /^\d{50}$/;
const FINAL_LEGAL_STATUSES = new Set(['authorized', 'rejected', 'denied', 'cancelled', 'superseded']);

export type NfseEngine = {
  transmitirDpsAssinada(
    cliente: unknown,
    xml: string,
    opcoes: { tentativaAnteriorPodeTerChegado: boolean },
  ): Promise<DesfechoTransmissao>;
  cancelarNfse(
    cliente: unknown,
    pedido: { chave: string; cMotivo: '1' | '2' | '9'; xMotivo: string; autorCnpj: string },
  ): Promise<DesfechoCancelamento>;
  recuperarEventoNfse(
    cliente: unknown,
    chave: string,
    tpEvento: '101101' | '105102',
    nSeqEvento?: number,
  ): Promise<EventoNfse | null>;
  montarDps20261124(
    dados: Record<string, unknown>,
    opcoes: { ambiente: 'homologacao'; tempo: unknown; verAplic?: string },
  ): Promise<{ ok: true; valor: { id: string; xml: string } } | { ok: false; ocorrencias: unknown[] }>;
};

export type FiscalIssueDeps = {
  rpc: FiscalRpc;
  engine: NfseEngine;
  openSession: () => Promise<SessaoNfseHomologacao>;
  workerId: string;
  leaseMs?: number;
  /** Configuração aprovada vigente do emitente (pré-validação da substituição). */
  loadApprovedConfig?: (clinicId: string, emitterId: string) => Promise<NfseApprovedEmitterConfig | null>;
};

export type FrozenTaxCodes = NfseApprovedProfileVersion;

export type TransmissionContext = {
  document: {
    id: string;
    issue_request_id: string | null;
    request_doc_index: number | null;
    serie: string;
    document_number: string;
    legal_status: string;
    transmission_status: string;
    access_key: string | null;
    dps_id_42: string | null;
    dps_id_45: string | null;
    tomador_kind: 'cpf' | 'cnpj' | null;
    tomador_tax_id: string | null;
    tomador_name: string | null;
    hub_guardian_id: string | null;
    supersedes_document_id: string | null;
    substitution_reason_code: string | null;
    substitution_reason_text: string | null;
  };
  unit_id: string;
  emitter: (NfseEmitterForDps & { id: string }) | null;
  config: NfseApprovedEmitterConfig | null;
  lines: Array<{
    line_id: string;
    description: string | null;
    quantity: number | string | null;
    gross_cents: number;
    item_discount_cents: number;
    header_discount_cents: number;
    net_cents: number;
    fiscal_tax_profile_version_id: string | null;
    tax_resolution_origin: string | null;
    tax_codes_json: FrozenTaxCodes | null;
  }>;
  signed_dps: { storage_path: string; sha256_hex: string } | null;
  job: { id: string; status: string; attempt_no: number; fencing_token: number } | null;
  original: { id: string; access_key: string | null; legal_status: string } | null;
  substitute: { id: string; access_key: string | null; legal_status: string } | null;
};

export type DocumentResult =
  | 'authorized'
  | 'recovered_authorized'
  | 'rejected'
  | 'unknown'
  | 'divergent'
  | 'in_progress'
  | 'already_final'
  | 'lease_lost'
  | 'blocked';

export type DocumentOutcome = {
  document_id: string;
  request_doc_index: number | null;
  result: DocumentResult;
  legal_status: string;
  transmission_status: string;
  access_key: string | null;
  n_nfse: string | null;
  c_stat: string | null;
  x_motivo: string | null;
  message: string;
  actions: string[];
  original_event?: 'registered' | 'pending';
};

function sha256Hex(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('hex');
}

function b64(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64');
}

function decodeInline(path: string): string | null {
  return path.startsWith(INLINE_B64_PREFIX)
    ? Buffer.from(path.slice(INLINE_B64_PREFIX.length), 'base64').toString('utf8')
    : null;
}

function notFound(): FiscalBlockedError {
  return new FiscalBlockedError('FISCAL_DOCUMENT_NOT_FOUND', 'Documento não encontrado nesta unidade.', [
    'Confira a unidade selecionada.',
  ], 404);
}

function tomadorFromDocument(doc: TransmissionContext['document']): ResolvedFiscalTomador | null {
  if (!doc.tomador_kind || !doc.tomador_tax_id || !doc.tomador_name) return null;
  return {
    kind: doc.tomador_kind,
    taxId: doc.tomador_tax_id,
    name: doc.tomador_name,
    hubGuardianId: doc.hub_guardian_id,
    source: doc.hub_guardian_id ? 'guardian' : 'informed',
  };
}

function linesFromContext(ctx: TransmissionContext): NfseDocumentLine[] {
  return ctx.lines.map((l) => ({
    description: String(l.description ?? '').trim(),
    quantity: l.quantity == null ? 1 : Number(l.quantity),
    grossCents: Number(l.gross_cents),
    discountCents: Number(l.item_discount_cents) + Number(l.header_discount_cents),
    profileVersion: l.tax_codes_json,
  }));
}

/** DPS do documento a partir SOMENTE do que está congelado no banco. */
export function dpsFromTransmissionContext(ctx: TransmissionContext): NfseDpsData {
  if (!ctx.emitter) {
    throw new FiscalBlockedError('FISCAL_EMITTER_NOT_FOUND', 'Emitente do documento não encontrado.', [
      'Revise o cadastro do emitente.',
    ]);
  }
  const tomador = tomadorFromDocument(ctx.document);
  if (!tomador) {
    throw new FiscalBlockedError('FISCAL_TOMADOR_MISSING', 'Documento sem tomador congelado.', [
      'Emita um novo pedido informando o tutor ou CPF/CNPJ do tomador.',
    ]);
  }
  let substitution: NfseSubstitutionContext | null = null;
  if (ctx.document.supersedes_document_id) {
    if (!ctx.original?.access_key) {
      throw new FiscalBlockedError('FISCAL_SUBSTITUTION_ORIGINAL_NOT_AUTHORIZED', 'NFS-e original sem chave de acesso.', [
        'Só é possível substituir NFS-e autorizada.',
      ], 409);
    }
    substitution = {
      chSubstda: ctx.original.access_key,
      cMotivo: ctx.document.substitution_reason_code as NfseSubstitutionContext['cMotivo'],
      ...(ctx.document.substitution_reason_text ? { xMotivo: ctx.document.substitution_reason_text } : {}),
    };
  }
  return resolveNfseDps({
    emitter: ctx.emitter,
    config: ctx.config,
    tomador,
    lines: linesFromContext(ctx),
    serie: ctx.document.serie,
    nDPS: ctx.document.document_number,
    substitution,
  });
}

async function loadContext(rpc: FiscalRpc, clinicId: string, documentId: string): Promise<TransmissionContext | null> {
  const ctx = await rpc<TransmissionContext | null>('hub_fiscal_document_transmission_context', {
    p_clinic_id: clinicId,
    p_document_id: documentId,
  });
  return ctx ?? null;
}

async function loadScopedContext(
  rpc: FiscalRpc,
  clinicId: string,
  unitId: string,
  documentId: string,
): Promise<TransmissionContext> {
  const ctx = await loadContext(rpc, clinicId, documentId);
  if (!ctx || ctx.unit_id !== unitId) throw notFound();
  return ctx;
}

function assertCertificateMatchesEmitter(session: SessaoNfseHomologacao, emitterCnpj: string): void {
  if (session.titularCnpj !== emitterCnpj) {
    throw new FiscalBlockedError(
      'FISCAL_CERTIFICATE_EMITTER_MISMATCH',
      'O certificado de homologação não pertence ao CNPJ do emitente desta unidade.',
      ['Use o certificado A1 do próprio emitente ou vincule a unidade ao emitente correto.'],
      409,
    );
  }
}

function outcomeFrom(
  ctx: TransmissionContext,
  result: DocumentResult,
  message: string,
  extra: Partial<DocumentOutcome> = {},
): DocumentOutcome {
  return {
    document_id: ctx.document.id,
    request_doc_index: ctx.document.request_doc_index,
    result,
    legal_status: ctx.document.legal_status,
    transmission_status: ctx.document.transmission_status,
    access_key: ctx.document.access_key,
    n_nfse: null,
    c_stat: null,
    x_motivo: null,
    message,
    actions: [],
    ...extra,
  };
}

async function registerEvent(
  rpc: FiscalRpc,
  opts: {
    clinicId: string;
    documentId: string;
    evento: EventoNfse;
    source: 'sefin_response' | 'sefin_recovery';
    cStat?: string | null;
    xMotivo?: string | null;
    reasonCode?: string | null;
    reasonText?: string | null;
    relatedDocumentId?: string | null;
    actorUserId?: string | null;
  },
) {
  const dhProc = opts.evento.dhProc && !Number.isNaN(Date.parse(opts.evento.dhProc)) ? opts.evento.dhProc : null;
  return rpc<{ registered: boolean; event_id: string }>('hub_fiscal_register_document_event', {
    p_clinic_id: opts.clinicId,
    p_document_id: opts.documentId,
    p_event_type: `e${opts.evento.tpEvento}`,
    p_sequence_no: opts.evento.nSeqEvento,
    p_source: opts.source,
    p_event_xml_b64: b64(opts.evento.xml),
    p_event_sha256: sha256Hex(opts.evento.xml),
    p_c_stat: opts.cStat ?? null,
    p_x_motivo: opts.xMotivo ?? null,
    p_n_prot: null,
    p_dh_proc: dhProc,
    p_reason_code: opts.reasonCode ?? null,
    p_reason_text: opts.reasonText ?? null,
    p_related_document_id: opts.relatedDocumentId ?? null,
    p_actor_user_id: opts.actorUserId ?? null,
  });
}

/** Garante a DPS assinada persistida (uma única identidade por documento). */
async function ensureSignedDps(
  deps: FiscalIssueDeps,
  session: SessaoNfseHomologacao,
  clinicId: string,
  ctx: TransmissionContext,
): Promise<string> {
  const stored = ctx.signed_dps ? decodeInline(ctx.signed_dps.storage_path) : null;
  if (stored) return stored;

  const dps = dpsFromTransmissionContext(ctx);
  const assinada = await session.montarEAssinar(dps as unknown as Record<string, unknown>);
  try {
    await deps.rpc('hub_fiscal_attach_signed_dps', {
      p_clinic_id: clinicId,
      p_document_id: ctx.document.id,
      p_dps_id_45: assinada.idDps45,
      p_dps_id_42: assinada.idConsulta42,
      p_signed_xml_b64: b64(assinada.xml),
      p_signed_sha256: sha256Hex(assinada.xml),
    });
    return assinada.xml;
  } catch (e) {
    // Outro processo assinou primeiro: a identidade persistida prevalece.
    if (isFiscalBlockedError(e) && e.code === 'FISCAL_SIGNED_DPS_DIVERGENT') {
      const again = await loadContext(deps.rpc, clinicId, ctx.document.id);
      const xml = again?.signed_dps ? decodeInline(again.signed_dps.storage_path) : null;
      if (xml) return xml;
    }
    throw e;
  }
}

async function registerSubstitutionEventOnOriginal(
  deps: FiscalIssueDeps,
  session: SessaoNfseHomologacao,
  clinicId: string,
  ctx: TransmissionContext,
  actorUserId: string | null,
): Promise<'registered' | 'pending'> {
  if (!ctx.original?.access_key) return 'pending';
  try {
    const ev = await deps.engine.recuperarEventoNfse(session.cliente, ctx.original.access_key, '105102', 1);
    if (!ev) return 'pending';
    await registerEvent(deps.rpc, {
      clinicId,
      documentId: ctx.original.id,
      evento: ev,
      source: 'sefin_recovery',
      reasonCode: ctx.document.substitution_reason_code,
      reasonText: ctx.document.substitution_reason_text,
      relatedDocumentId: ctx.document.id,
      actorUserId,
    });
    return 'registered';
  } catch {
    return 'pending';
  }
}

/**
 * Processa (ou retoma) UM documento. Nunca cria nova identidade: reaproveita a DPS
 * assinada persistida e consulta a SEFIN antes de reenviar.
 */
export async function processFiscalDocument(
  deps: FiscalIssueDeps,
  opts: { clinicId: string; documentId: string; actorUserId?: string | null; session?: SessaoNfseHomologacao },
): Promise<DocumentOutcome> {
  const { clinicId, documentId } = opts;
  let ctx = await loadContext(deps.rpc, clinicId, documentId);
  if (!ctx) throw notFound();

  if (FINAL_LEGAL_STATUSES.has(ctx.document.legal_status)) {
    if (ctx.document.legal_status === 'authorized' && ctx.document.supersedes_document_id) {
      const original = ctx.original;
      if (original && original.legal_status === 'authorized') {
        const session = opts.session ?? (await deps.openSession());
        const ev = await registerSubstitutionEventOnOriginal(deps, session, clinicId, ctx, opts.actorUserId ?? null);
        return outcomeFrom(ctx, 'already_final', 'Documento já autorizado.', { original_event: ev });
      }
    }
    return outcomeFrom(ctx, 'already_final', `Documento já em status final (${ctx.document.legal_status}).`);
  }
  if (!ctx.job) {
    throw new FiscalBlockedError('FISCAL_DOCUMENT_WITHOUT_JOB', 'Documento sem job de transmissão.', [
      'Documento legado: investigue antes de qualquer reenvio.',
    ], 409);
  }
  if (!ctx.emitter) {
    throw new FiscalBlockedError('FISCAL_EMITTER_NOT_FOUND', 'Emitente do documento não encontrado.', [
      'Revise o cadastro do emitente.',
    ]);
  }

  const session = opts.session ?? (await deps.openSession());
  assertCertificateMatchesEmitter(session, String(ctx.emitter.cnpj));

  const signedXml = await ensureSignedDps(deps, session, clinicId, ctx);

  const lease = await deps.rpc<{
    leased: boolean;
    reason?: string;
    job?: { id: string; fencing_token: number; attempt_no: number };
  }>('hub_fiscal_outbox_lease_job', {
    p_clinic_id: clinicId,
    p_job_id: ctx.job.id,
    p_worker_id: deps.workerId,
    p_lease_ms: deps.leaseMs ?? 120_000,
  });
  if (!lease.leased || !lease.job) {
    ctx = (await loadContext(deps.rpc, clinicId, documentId)) ?? ctx;
    if (lease.reason === 'busy') {
      return outcomeFrom(ctx, 'in_progress', 'Documento em transmissão por outro processo.', {
        actions: ['Aguarde alguns segundos e atualize o documento.'],
      });
    }
    return outcomeFrom(ctx, 'already_final', `Job sem transmissão pendente (${lease.reason ?? 'terminal'}).`);
  }

  const priorMayHaveReached =
    Number(lease.job.attempt_no) > 1 || ctx.document.transmission_status === 'unknown_outcome';
  const desfecho = await deps.engine.transmitirDpsAssinada(session.cliente, signedXml, {
    tentativaAnteriorPodeTerChegado: priorMayHaveReached,
  });

  const base = {
    p_clinic_id: clinicId,
    p_job_id: lease.job.id,
    p_fencing_token: lease.job.fencing_token,
    p_http_status: null,
    p_access_key: null,
    p_n_nfse: null,
    p_authorized_xml_b64: null,
    p_authorized_sha256: null,
    p_c_stat: null,
    p_x_motivo: null,
    p_error_sanitized: null,
  };
  let args: Record<string, unknown>;
  let result: DocumentResult;
  let message: string;
  let actions: string[] = [];
  switch (desfecho.tipo) {
    case 'autorizado':
      result = desfecho.recuperado ? 'recovered_authorized' : 'authorized';
      message = desfecho.recuperado
        ? 'NFS-e localizada na SEFIN (tentativa anterior já tinha sido autorizada).'
        : 'NFS-e autorizada pela SEFIN (homologação).';
      args = {
        ...base,
        p_outcome: result,
        p_c_stat: desfecho.cStat,
        p_x_motivo: desfecho.xMotivo,
        p_access_key: desfecho.chaveAcesso,
        p_n_nfse: desfecho.nNFSe,
        p_authorized_xml_b64: b64(desfecho.xml),
        p_authorized_sha256: sha256Hex(desfecho.xml),
      };
      break;
    case 'recusado':
      result = 'rejected';
      message = `SEFIN rejeitou: ${desfecho.cStat} — ${desfecho.xMotivo}`;
      actions = ['Corrija o dado apontado pela SEFIN e emita um novo pedido.'];
      args = { ...base, p_outcome: 'rejected', p_c_stat: desfecho.cStat, p_x_motivo: desfecho.xMotivo };
      break;
    case 'divergente':
      result = 'divergent';
      message = 'Existe NFS-e na SEFIN para esta identidade com conteúdo diferente.';
      actions = ['Não reenvie. Investigue o documento com o time fiscal.'];
      args = { ...base, p_outcome: 'unknown', p_error_sanitized: `divergente: ${desfecho.motivo}` };
      break;
    default:
      result = 'unknown';
      message = 'Resultado desconhecido: a SEFIN não respondeu de forma conclusiva.';
      actions = ['Use "Retomar" neste documento: a SEFIN será consultada antes de qualquer reenvio.'];
      args = { ...base, p_outcome: 'unknown', p_error_sanitized: desfecho.motivo };
  }

  const recorded = await deps.rpc<{ ok: boolean; reason?: string }>('hub_fiscal_record_transmission_outcome', args);
  ctx = (await loadContext(deps.rpc, clinicId, documentId)) ?? ctx;
  if (!recorded.ok) {
    return outcomeFrom(ctx, 'lease_lost', 'O lease do job expirou antes do registro do resultado.', {
      actions: ['Use "Retomar": a SEFIN será consultada antes de reenviar.'],
    });
  }

  const extra: Partial<DocumentOutcome> = {
    c_stat: desfecho.tipo === 'recusado' ? desfecho.cStat : desfecho.tipo === 'autorizado' ? desfecho.cStat : null,
    x_motivo:
      desfecho.tipo === 'recusado' ? desfecho.xMotivo : desfecho.tipo === 'autorizado' ? desfecho.xMotivo : null,
    n_nfse: desfecho.tipo === 'autorizado' ? desfecho.nNFSe : null,
    actions,
  };
  if ((result === 'authorized' || result === 'recovered_authorized') && ctx.document.supersedes_document_id) {
    extra.original_event = await registerSubstitutionEventOnOriginal(deps, session, clinicId, ctx, opts.actorUserId ?? null);
    if (extra.original_event === 'pending') {
      extra.actions = ['Use "Recuperar evento" na NFS-e original para anexar o evento de substituição da SEFIN.'];
    }
  }
  return outcomeFrom(ctx, result, message, extra);
}

type PreparedRequestState = {
  request: { id: string; status: string; request_key: string; documents_expected: number };
  documents: Array<{ document_id: string; request_doc_index: number; legal_status: string }>;
  replayed: boolean;
};

async function processRequestDocuments(
  deps: FiscalIssueDeps,
  clinicId: string,
  state: PreparedRequestState,
  actorUserId: string | null,
) {
  let session: SessaoNfseHomologacao | undefined;
  const outcomes: DocumentOutcome[] = [];
  for (const d of state.documents) {
    try {
      if (!session && !FINAL_LEGAL_STATUSES.has(d.legal_status)) session = await deps.openSession();
      outcomes.push(
        await processFiscalDocument(deps, { clinicId, documentId: d.document_id, actorUserId, session }),
      );
    } catch (e) {
      // Falha de um documento não interrompe os demais; cada um é retomável.
      outcomes.push({
        document_id: d.document_id,
        request_doc_index: d.request_doc_index,
        result: 'blocked',
        legal_status: d.legal_status,
        transmission_status: 'queued',
        access_key: null,
        n_nfse: null,
        c_stat: null,
        x_motivo: null,
        message: e instanceof Error ? e.message : 'Falha ao processar o documento.',
        actions: isFiscalBlockedError(e) ? e.actions : ['Use "Retomar" neste documento.'],
      });
    }
  }
  const final = await deps.rpc<PreparedRequestState>('hub_fiscal_issue_request_state', {
    p_clinic_id: clinicId,
    p_request_id: state.request.id,
  });
  return { request: final.request, replayed: state.replayed, documents: outcomes };
}

function assertRequestKey(key: string): void {
  if (!/^[A-Za-z0-9:_-]{8,200}$/.test(key)) {
    throw new FiscalBlockedError('FISCAL_REQUEST_KEY_INVALID', 'Chave do pedido inválida.', [
      'Envie request_key com 8 a 200 caracteres (letras, números, ":", "_" ou "-").',
    ], 400);
  }
}

async function preValidateDps(engine: NfseEngine, dps: NfseDpsData): Promise<void> {
  const relogio = { agora: () => new Date() };
  const m = await engine.montarDps20261124(dps as unknown as Record<string, unknown>, {
    ambiente: 'homologacao',
    tempo: { emissao: relogio, fatoGerador: relogio },
    verAplic: 'PetMiHubFiscal 0.1',
  });
  if (!m.ok) {
    throw new FiscalBlockedError(
      'FISCAL_DPS_INVALID',
      'A DPS não passa na validação do leiaute oficial (20261124).',
      [JSON.stringify(m.ocorrencias).slice(0, 500)],
    );
  }
}

function frozenCodes(v: NfseApprovedProfileVersion): FrozenTaxCodes {
  return {
    id: v.id,
    approval_status: v.approval_status,
    has_valid_tax_codes: v.has_valid_tax_codes,
    c_trib_nac: v.c_trib_nac,
    c_trib_mun: v.c_trib_mun,
    nbs: v.nbs,
    iss_trib_issqn: v.iss_trib_issqn,
    iss_tp_ret_issqn: v.iss_tp_ret_issqn,
    iss_p_aliq: v.iss_p_aliq,
  };
}

function tomadorPayload(t: ResolvedFiscalTomador) {
  return { hub_guardian_id: t.hubGuardianId, kind: t.kind, tax_id: t.taxId, name: t.name };
}

/** Emissão NFS-e de homologação a partir de itens do catálogo da unidade. */
export async function issueHomologationRequest(
  deps: FiscalIssueDeps,
  opts: {
    clinicId: string;
    unitId: string;
    actorUserId: string | null;
    requestKey: string;
    tomador: FiscalTomadorInput | null;
    items: FiscalIssueItemInput[];
  },
) {
  assertRequestKey(opts.requestKey);
  validateIssueItems(opts.items);
  const ctx = await loadUnitEmissionContext(opts.clinicId, opts.unitId);
  const tomador = await resolveFiscalTomador(opts.clinicId, opts.tomador, fiscalTomadorLookup);
  const { plan, byKey } = await planIssueItems({ clinicId: opts.clinicId, ctx, tomador, items: opts.items });

  if (plan.documents.some((d) => d.model !== 'nfse')) {
    throw new FiscalBlockedError(
      'FISCAL_MODEL_LIVE_BLOCKED',
      'O pedido inclui produtos (NFC-e), e a NFC-e live permanece bloqueada.',
      ['Emita somente serviços em homologação; use a simulação para validar a NFC-e.'],
      409,
    );
  }

  const documents: Array<Record<string, unknown>> = [];
  for (const doc of plan.documents) {
    const planned = doc.item_keys.map((k) => byKey.get(k)!);
    const lines: NfseDocumentLine[] = planned.map(({ plan: p, input }) => ({
      description: p.description,
      quantity: input.quantity,
      grossCents: lineGrossCents(input),
      discountCents: input.discount_cents ?? 0,
      profileVersion: p.resolve.version,
    }));
    // Pré-validação completa antes de reservar numeração (número provisório).
    const dpsPreview = resolveNfseDps({
      emitter: ctx.emitter,
      config: ctx.config,
      tomador,
      lines,
      serie: String(ctx.config?.nfse_serie ?? ''),
      nDPS: 1,
    });
    await preValidateDps(deps.engine, dpsPreview);

    documents.push({
      model: 'nfse',
      tomador: tomadorPayload(tomador),
      lines: planned.map(({ plan: p, input, resolve }, idx) => ({
        line_id: `${doc.key}:${idx}`,
        gross_cents: lineGrossCents(input),
        item_discount_cents: input.discount_cents ?? 0,
        header_discount_cents: 0,
        net_cents: lineGrossCents(input) - (input.discount_cents ?? 0),
        hub_service_type_id: input.kind === 'service' ? input.id : null,
        hub_inventory_item_id: input.kind === 'product' ? input.id : null,
        hub_service_group_id: resolve.hub_service_group_id,
        fiscal_tax_profile_id: resolve.profile?.id ?? null,
        fiscal_tax_profile_version_id: resolve.version?.id ?? null,
        tax_resolution_origin: resolve.resolution_origin,
        tax_codes_json: frozenCodes(resolve.version!),
        description: p.description,
        quantity: input.quantity,
      })),
    });
  }

  const requestHash = sha256Hex(
    JSON.stringify({
      kind: 'issue',
      unit_id: opts.unitId,
      tomador: tomadorPayload(tomador),
      items: opts.items.map((i) => ({ ...i, discount_cents: i.discount_cents ?? 0 })),
    }),
  );
  const state = await deps.rpc<PreparedRequestState>('hub_fiscal_prepare_issue_request', {
    p_clinic_id: opts.clinicId,
    p_unit_id: opts.unitId,
    p_request_key: opts.requestKey,
    p_request_hash: requestHash,
    p_actor_user_id: opts.actorUserId,
    p_request_kind: 'issue',
    p_documents: documents,
  });
  return processRequestDocuments(deps, opts.clinicId, state, opts.actorUserId);
}

const SUBSTITUTION_CODES = new Set(['01', '02', '03', '04', '05', '99']);

/** Substituição: copia o que está congelado no original; sem dado inventado. */
export async function substituteHomologationDocument(
  deps: FiscalIssueDeps,
  opts: {
    clinicId: string;
    unitId: string;
    actorUserId: string | null;
    requestKey: string;
    documentId: string;
    reasonCode: string;
    reasonText: string | null;
  },
) {
  assertRequestKey(opts.requestKey);
  const reasonText = opts.reasonText?.trim() || null;
  if (
    !SUBSTITUTION_CODES.has(opts.reasonCode) ||
    (reasonText !== null && (reasonText.length < 15 || reasonText.length > 255)) ||
    (opts.reasonCode === '99' && reasonText === null)
  ) {
    throw new FiscalBlockedError('FISCAL_SUBSTITUTION_REASON_INVALID', 'Motivo de substituição inválido.', [
      'Informe o código do motivo (01 a 05 ou 99) e, para 99, a descrição (15 a 255 caracteres).',
    ], 400);
  }

  const orig = await loadScopedContext(deps.rpc, opts.clinicId, opts.unitId, opts.documentId);
  if (orig.document.legal_status !== 'authorized' || !orig.document.access_key) {
    throw new FiscalBlockedError('FISCAL_SUBSTITUTION_ORIGINAL_NOT_AUTHORIZED', 'Só é possível substituir NFS-e autorizada.', [
      `Status atual: ${orig.document.legal_status}.`,
    ], 409);
  }
  const tomador = tomadorFromDocument(orig.document);
  const incompleteLines = orig.lines.length === 0 || orig.lines.some((l) => !l.tax_codes_json);
  if (!tomador || incompleteLines || !orig.emitter) {
    throw new FiscalBlockedError(
      'FISCAL_SUBSTITUTION_ORIGINAL_INCOMPLETE',
      'O documento original não tem tomador e dados tributários congelados (emitido antes da trilha auditável).',
      [
        'A substituição não reconstrói dados por aproximação.',
        'Cancele o documento original e emita um novo pedido pelo fluxo atual.',
      ],
      409,
    );
  }

  const config = await (deps.loadApprovedConfig ?? loadApprovedEmitterConfig)(opts.clinicId, orig.emitter.id);
  const preview = resolveNfseDps({
    emitter: orig.emitter,
    config,
    tomador,
    lines: linesFromContext(orig),
    serie: String(config?.nfse_serie ?? ''),
    nDPS: 1,
    substitution: {
      chSubstda: orig.document.access_key,
      cMotivo: opts.reasonCode as NfseSubstitutionContext['cMotivo'],
      ...(reasonText ? { xMotivo: reasonText } : {}),
    },
  });
  await preValidateDps(deps.engine, preview);

  const documents = [
    {
      model: 'nfse',
      supersedes_document_id: orig.document.id,
      substitution: { reason_code: opts.reasonCode, reason_text: reasonText },
      tomador: tomadorPayload(tomador),
      lines: orig.lines.map((l, idx) => ({
        line_id: `subst:${idx}`,
        gross_cents: l.gross_cents,
        item_discount_cents: l.item_discount_cents,
        header_discount_cents: l.header_discount_cents,
        net_cents: l.net_cents,
        fiscal_tax_profile_version_id: l.fiscal_tax_profile_version_id,
        tax_resolution_origin: 'substitution_original',
        tax_codes_json: l.tax_codes_json,
        description: l.description,
        quantity: l.quantity,
      })),
    },
  ];
  const requestHash = sha256Hex(
    JSON.stringify({ kind: 'substitute', original: orig.document.id, reason: [opts.reasonCode, reasonText] }),
  );
  const state = await deps.rpc<PreparedRequestState>('hub_fiscal_prepare_issue_request', {
    p_clinic_id: opts.clinicId,
    p_unit_id: opts.unitId,
    p_request_key: opts.requestKey,
    p_request_hash: requestHash,
    p_actor_user_id: opts.actorUserId,
    p_request_kind: 'substitute',
    p_documents: documents,
  });
  return processRequestDocuments(deps, opts.clinicId, state, opts.actorUserId);
}

/** Retomada individual de um documento (resultado desconhecido, lease perdido, falha intermediária). */
export async function retryHomologationDocument(
  deps: FiscalIssueDeps,
  opts: { clinicId: string; unitId: string; documentId: string; actorUserId: string | null },
) {
  await loadScopedContext(deps.rpc, opts.clinicId, opts.unitId, opts.documentId);
  return processFiscalDocument(deps, opts);
}

const CANCEL_CODES = new Set(['1', '2', '9']);

export async function cancelHomologationDocument(
  deps: FiscalIssueDeps,
  opts: {
    clinicId: string;
    unitId: string;
    documentId: string;
    actorUserId: string | null;
    reasonCode: string;
    reasonText: string;
  },
) {
  const reasonText = opts.reasonText.trim();
  if (!CANCEL_CODES.has(opts.reasonCode) || reasonText.length < 15 || reasonText.length > 255) {
    throw new FiscalBlockedError('FISCAL_CANCEL_REASON_INVALID', 'Motivo de cancelamento inválido.', [
      'Informe o código (1 erro na emissão, 2 serviço não prestado, 9 outros) e a descrição (15 a 255 caracteres).',
    ], 400);
  }
  const ctx = await loadScopedContext(deps.rpc, opts.clinicId, opts.unitId, opts.documentId);
  if (ctx.document.legal_status === 'cancelled') {
    return outcomeFrom(ctx, 'already_final', 'Documento já cancelado.');
  }
  if (ctx.document.legal_status !== 'authorized' || !ctx.document.access_key || !ctx.emitter) {
    throw new FiscalBlockedError('FISCAL_CANCEL_NOT_ALLOWED', 'Só é possível cancelar NFS-e autorizada.', [
      `Status atual: ${ctx.document.legal_status}.`,
    ], 409);
  }
  const session = await deps.openSession();
  assertCertificateMatchesEmitter(session, String(ctx.emitter.cnpj));

  const d = await deps.engine.cancelarNfse(session.cliente, {
    chave: ctx.document.access_key,
    cMotivo: opts.reasonCode as '1' | '2' | '9',
    xMotivo: reasonText,
    autorCnpj: String(ctx.emitter.cnpj),
  });
  if (d.tipo === 'recusado') {
    throw new FiscalBlockedError('FISCAL_CANCEL_REJECTED', `SEFIN recusou o cancelamento: ${d.cStat} — ${d.xMotivo}`, [
      'O documento continua autorizado. Corrija o motivo apontado e tente de novo.',
    ], 422);
  }
  if (d.tipo === 'desconhecido') {
    throw new FiscalBlockedError(
      'FISCAL_CANCEL_OUTCOME_UNKNOWN',
      'A SEFIN não respondeu de forma conclusiva ao cancelamento.',
      ['Use "Recuperar evento" antes de repetir o cancelamento.'],
      502,
    );
  }
  await registerEvent(deps.rpc, {
    clinicId: opts.clinicId,
    documentId: ctx.document.id,
    evento: d.evento,
    source: d.recuperado ? 'sefin_recovery' : 'sefin_response',
    cStat: d.cStat,
    xMotivo: d.xMotivo,
    reasonCode: opts.reasonCode,
    reasonText,
    actorUserId: opts.actorUserId,
  });
  const updated = (await loadContext(deps.rpc, opts.clinicId, opts.documentId)) ?? ctx;
  return outcomeFrom(updated, 'already_final', 'Cancelamento registrado na SEFIN com o XML do evento.');
}

/**
 * Recupera na SEFIN o evento de cancelamento/substituição (XML original) de um documento,
 * inclusive legados que mudaram de status sem guardar o evento.
 */
export async function recoverHomologationDocumentEvent(
  deps: FiscalIssueDeps,
  opts: { clinicId: string; unitId: string; documentId: string; actorUserId: string | null },
) {
  const ctx = await loadScopedContext(deps.rpc, opts.clinicId, opts.unitId, opts.documentId);
  const legal = ctx.document.legal_status;
  const candidates: Array<'101101' | '105102'> =
    legal === 'cancelled' ? ['101101'] : legal === 'superseded' ? ['105102'] : legal === 'authorized' ? ['101101', '105102'] : [];
  if (candidates.length === 0 || !ctx.document.access_key || !ctx.emitter) {
    throw new FiscalBlockedError('FISCAL_EVENT_NOT_APPLICABLE', 'Este documento não tem evento a recuperar.', [
      `Status atual: ${legal}.`,
    ], 409);
  }
  if (!NFSE_ACCESS_KEY.test(ctx.document.access_key)) {
    throw new FiscalBlockedError(
      'FISCAL_ACCESS_KEY_INVALID',
      'A chave de acesso registrada neste documento não tem o formato da NFS-e Nacional.',
      ['Dado legado inconsistente: registre no relatório de investigação; o histórico não é alterado.'],
      409,
    );
  }
  const session = await deps.openSession();
  assertCertificateMatchesEmitter(session, String(ctx.emitter.cnpj));
  for (const tp of candidates) {
    let ev: EventoNfse | null;
    try {
      ev = await deps.engine.recuperarEventoNfse(session.cliente, ctx.document.access_key, tp, 1);
    } catch (e) {
      throw new FiscalBlockedError(
        'FISCAL_EVENT_RECOVERY_FAILED',
        `Consulta de eventos na SEFIN sem resposta conclusiva: ${e instanceof Error ? e.message : 'erro'}`,
        ['Tente novamente em alguns minutos; nada foi alterado no documento.'],
        502,
      );
    }
    if (!ev) continue;
    const r = await registerEvent(deps.rpc, {
      clinicId: opts.clinicId,
      documentId: ctx.document.id,
      evento: ev,
      source: 'sefin_recovery',
      relatedDocumentId: tp === '105102' ? (ctx.substitute?.id ?? null) : null,
      actorUserId: opts.actorUserId,
    });
    const updated = (await loadContext(deps.rpc, opts.clinicId, opts.documentId)) ?? ctx;
    return {
      ...outcomeFrom(updated, 'already_final', r.registered ? 'Evento recuperado e registrado.' : 'Evento já registrado.'),
      event_type: `e${tp}`,
      event_registered: r.registered,
    };
  }
  throw new FiscalBlockedError('FISCAL_EVENT_NOT_FOUND_AT_SEFIN', 'A SEFIN não tem evento registrado para este documento.', [
    legal === 'authorized'
      ? 'O documento continua autorizado na SEFIN.'
      : 'O status local diverge da SEFIN: registre a divergência no relatório de investigação, sem alterar o histórico.',
  ], 404);
}
