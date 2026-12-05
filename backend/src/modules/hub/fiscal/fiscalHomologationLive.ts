// @ts-nocheck — imports ESM dinâmicos (sinete / fiscal-engine); tipagem coberta em runtime/homolog.
/**
 * Emissão / consulta / cancelamento NFS-e homologação com A1 efêmero (Ladybug Labs).
 * - PFX apenas via env path fora do Git + senha em arquivo/env (nunca logada).
 * - Sem persistência no vault (ADR-F03 KMS pendente).
 * - Identidade + outbox persistidos ANTES do HTTP na emissão.
 */

import {
  completeOutboxJob,
  createManualHomologObligation,
  decodeInlineArtifactPath,
  enqueueRecoverUnknownJob,
  hashPayload,
  leaseOutboxJob,
  markDocumentAuthorized,
  markDocumentCancelled,
  markDocumentSuperseded,
  markDocumentUnknownOutcome,
  reserveIdentityAndEnqueue,
  saveEphemeralArtifact,
} from './fiscalOutboxRepository';
import { getFiscalDocument, listDocumentArtifacts } from './fiscalRepository';
import {
  openEphemeralHomologNfseClient,
  openEphemeralHomologNfseSession,
} from './fiscalEphemeralA1';
import { assertDanfseContent } from './fiscalDanfseAssert';

export { assertDanfseContent } from './fiscalDanfseAssert';

export type LiveHomologIssueInput = {
  clinicId: string;
  unitId: string;
  fiscalEmitterId: string;
  cnpj: string;
  im?: string;
  xNome: string;
  cMun: string;
  cTribNac: string;
  xDescServ: string;
  vServ: string;
  tomador: { cpf?: string; cnpj?: string; xNome: string };
  serie?: string;
  nDPS?: string;
};

export async function issueNfseHomologationLiveEphemeral(input: LiveHomologIssueInput) {
  const serie = (input.serie ?? '1').replace(/\D+/g, '') || '1';
  const nDPS =
    input.nDPS?.replace(/\D+/g, '') ||
    String((Math.floor(Date.now() / 1000) % 899_999) + 100_000);
  const cnpj = input.cnpj.replace(/\D+/g, '');
  const cMun = input.cMun.replace(/\D+/g, '');
  const vServNum = Number(String(input.vServ).replace(',', '.'));
  const vServCents = Math.round(vServNum * 100);
  if (!Number.isSafeInteger(vServCents) || vServCents <= 0) {
    throw new Error('vServ inválido.');
  }

  const payloadHash = hashPayload({
    cnpj,
    cMun,
    serie,
    nDPS,
    vServ: input.vServ,
    xDescServ: input.xDescServ,
    tomador: input.tomador,
  });

  const { obligationId, snapshotId } = await createManualHomologObligation({
    clinicId: input.clinicId,
    unitId: input.unitId,
    fiscalEmitterId: input.fiscalEmitterId,
    netCents: vServCents,
    headerDiscountAppliedCents: 0,
    headerDiscountAppliedKnown: true,
    payloadHash,
  });

  const nfse = await import('@petimi/fiscal-engine/nfse');
  const { cliente, assinador, relogio } = await openEphemeralHomologNfseSession();
  const tempo = { emissao: relogio, fatoGerador: relogio };

  const dados = {
    serie,
    nDPS,
    cLocEmi: cMun,
    finNFSe: '0' as const,
    indDest: '0' as const,
    prestador: {
      CNPJ: cnpj,
      ...(input.im ? { IM: input.im } : {}),
      regTrib: { opSimpNac: '3' as const, regApTribSN: '1' as const, regEspTrib: '0' as const },
    },
    tomador: {
      ...(input.tomador.cpf ? { CPF: input.tomador.cpf.replace(/\D+/g, '') } : {}),
      ...(input.tomador.cnpj ? { CNPJ: input.tomador.cnpj.replace(/\D+/g, '') } : {}),
      xNome: input.tomador.xNome,
    },
    servico: {
      local: { cLocPrestacao: cMun },
      cTribNac: input.cTribNac.replace(/\D+/g, ''),
      xDescServ: input.xDescServ,
    },
    valores: { vServ: vServNum.toFixed(2) },
    tributacao: {
      issqn: { tribISSQN: '1' as const, tpRetISSQN: '1' as const },
      totTrib: { pTotTribSN: '6.00' },
    },
  };

  const montagem = await nfse.montarDps20261124(dados, {
    ambiente: 'homologacao',
    tempo,
    verAplic: 'PetMiHubFiscal 0.1',
  });
  if (!montagem.ok) {
    throw new Error(`Falha XSD DPS: ${JSON.stringify(montagem.ocorrencias)}`);
  }
  const ids = nfse.normalizarIdDpsConsulta(montagem.valor.id);
  const dpsAssinada = await nfse.assinarDps20261124(montagem.valor, assinador);

  const reserved = await reserveIdentityAndEnqueue({
    clinicId: input.clinicId,
    obligationId,
    snapshotId,
    fiscalEmitterId: input.fiscalEmitterId,
    environment: 'homologation',
    model: 'nfse',
    serie,
    documentNumber: nDPS,
    payloadHash,
    operationFingerprint: ids.idConsulta42,
    dpsId45: ids.idDps45,
    dpsId42: ids.idConsulta42,
  });

  const lease = await leaseOutboxJob(`live-${process.pid}`, 60_000);
  if (!lease.leased || !lease.job) {
    throw new Error('Falha ao obter lease do outbox após reserva.');
  }
  const fencingToken = Number((lease.job as { fencing_token?: number }).fencing_token ?? 0);
  const jobId = String((lease.job as { id?: string }).id ?? reserved.outbox_job_id);

  try {
    const res = await cliente.autorizar(dpsAssinada);
    if (res.tipo !== 'autorizado') {
      await completeOutboxJob({
        jobId,
        fencingToken,
        status: 'failed_permanent',
        errorSanitized: 'sefin_rejected',
      });
      throw new Error('SEFIN rejeitou a NFS-e (homologação).');
    }

    await markDocumentAuthorized({
      clinicId: input.clinicId,
      documentId: reserved.document_id,
      accessKey: res.valor.chaveAcesso,
      nNfse: res.valor.nNFSe ?? null,
    });
    await saveEphemeralArtifact({
      clinicId: input.clinicId,
      documentId: reserved.document_id,
      kind: 'authorized_xml',
      content: res.valor.xml,
    });
    await saveEphemeralArtifact({
      clinicId: input.clinicId,
      documentId: reserved.document_id,
      kind: 'signed_xml',
      content: dpsAssinada,
    });
    await completeOutboxJob({ jobId, fencingToken, status: 'succeeded' });

    return {
      mode: 'live_ephemeral' as const,
      environment: 'homologation' as const,
      tpAmb: 2 as const,
      documentId: reserved.document_id,
      document: {
        id: reserved.document_id,
        status: 'authorized',
        access_key: res.valor.chaveAcesso,
        n_nfse: res.valor.nNFSe ?? null,
        model: 'nfse',
        environment: 'homologation',
        tp_amb: 2,
      },
      outboxJobId: jobId,
      accessKey: res.valor.chaveAcesso,
      nNfse: res.valor.nNFSe ?? null,
      idDps45: ids.idDps45,
      idConsulta42: ids.idConsulta42,
      identityReservedBeforeHttp: true,
      realCertificatePersisted: false,
      vaultUsed: false,
      gate0Status: 'closed' as const,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'erro_transporte';
    const looksTransient =
      /tempo|rede|timeout|ECONN|ENOTFOUND|EAI_AGAIN|socket|sem.?resposta|UNKNOWN|abort/i.test(msg) ||
      msg === 'erro_transporte';

    // Pós-reserva + falha de transporte: unknown_outcome + recover_unknown (sem nova identidade).
    if (looksTransient && reserved?.document_id) {
      await markDocumentUnknownOutcome({
        clinicId: input.clinicId,
        documentId: reserved.document_id,
      }).catch(() => undefined);
      await enqueueRecoverUnknownJob({
        clinicId: input.clinicId,
        fiscalEmitterId: input.fiscalEmitterId,
        documentId: reserved.document_id,
        operationFingerprint: ids.idConsulta42,
        payloadHash,
      }).catch(() => undefined);
      await completeOutboxJob({
        jobId,
        fencingToken,
        status: 'failed_transient',
        errorSanitized: `unknown_outcome:${msg.slice(0, 160)}`,
      }).catch(() => undefined);
    } else {
      await completeOutboxJob({
        jobId,
        fencingToken,
        status: looksTransient ? 'failed_transient' : 'failed_permanent',
        errorSanitized: msg.slice(0, 200),
      }).catch(() => undefined);
    }
    throw e;
  }
}

export async function consultNfseHomologationLive(opts: {
  clinicId: string;
  documentId: string;
}) {
  const document = await getFiscalDocument(opts.clinicId, opts.documentId);
  if (!document) throw new Error('Documento não encontrado.');
  const accessKey = (document as { access_key?: string | null }).access_key;
  if (!accessKey) throw new Error('Documento sem access_key — consulte após autorização.');

  const { cliente } = await openEphemeralHomologNfseClient();
  const nfse = await cliente.consultar(accessKey);
  if (!nfse) {
    return {
      document: { ...document, last_consulted_at: new Date().toISOString() },
      message: 'SEFIN não localizou a NFS-e pela chave (ainda).',
      found: false,
    };
  }

  const xml = (nfse as { xml?: string }).xml ?? (nfse as { nfse?: { xml?: string } }).nfse?.xml;
  if (xml && typeof xml === 'string') {
    const arts = await listDocumentArtifacts(opts.clinicId, opts.documentId);
    const hasAuth = arts.some(
      (a) => (a as { artifact_kind?: string }).artifact_kind === 'authorized_xml',
    );
    if (!hasAuth) {
      await saveEphemeralArtifact({
        clinicId: opts.clinicId,
        documentId: opts.documentId,
        kind: 'authorized_xml',
        content: xml,
      });
    }
  }

  return {
    document: {
      ...document,
      status: (document as { legal_status?: string }).legal_status ?? 'authorized',
      last_consulted_at: new Date().toISOString(),
    },
    message: 'Consulta SEFIN (homologação) concluída.',
    found: true,
  };
}

export async function cancelNfseHomologationLive(opts: {
  clinicId: string;
  documentId: string;
  reason: string;
  cnpjAutor?: string;
}) {
  const document = await getFiscalDocument(opts.clinicId, opts.documentId);
  if (!document) throw new Error('Documento não encontrado.');
  const legal = (document as { legal_status?: string }).legal_status;
  if (legal === 'cancelled') {
    return { document, message: 'Documento já cancelado.' };
  }
  const accessKey = (document as { access_key?: string | null }).access_key;
  if (!accessKey) throw new Error('Documento sem access_key — cancelamento exige NFS-e autorizada.');

  const reason = opts.reason.trim() || 'Cancelamento de teste em homologação PetMi Hub';
  const { cliente } = await openEphemeralHomologNfseClient();
  let autorCnpj = opts.cnpjAutor?.replace(/\D+/g, '');
  if (!autorCnpj) {
    const emitterId = (document as { fiscal_emitter_id?: string }).fiscal_emitter_id;
    if (emitterId) {
      const { data: emitter } = await (
        await import('../../../config/supabase')
      ).supabaseAdmin
        .from('fiscal_emitters')
        .select('cnpj')
        .eq('clinic_id', opts.clinicId)
        .eq('id', emitterId)
        .maybeSingle();
      autorCnpj = emitter?.cnpj ? String(emitter.cnpj).replace(/\D+/g, '') : undefined;
    }
  }
  const pedido: {
    chave: string;
    cMotivo: string;
    xMotivo: string;
    autor?: { CNPJ: string };
  } = {
    chave: accessKey,
    cMotivo: '1',
    xMotivo: reason.slice(0, 255),
  };
  if (autorCnpj) {
    pedido.autor = { CNPJ: autorCnpj };
  }

  const res = await cliente.cancelar(pedido);
  const tipo = (res as { tipo?: string }).tipo;
  if (tipo !== 'registrado' && tipo !== 'autorizado') {
    const motivo =
      (res as { xMotivo?: string; motivo?: string }).xMotivo ??
      (res as { motivo?: string }).motivo ??
      'rejeitado';
    throw new Error(`Cancelamento SEFIN não autorizado: ${motivo}`);
  }

  await markDocumentCancelled({ clinicId: opts.clinicId, documentId: opts.documentId });
  const procXml =
    (res as { procEvento?: string; evento?: { xml?: string } }).procEvento ??
    (res as { evento?: { xml?: string } }).evento?.xml;
  if (procXml && typeof procXml === 'string') {
    await saveEphemeralArtifact({
      clinicId: opts.clinicId,
      documentId: opts.documentId,
      kind: 'event_xml',
      content: procXml,
    });
  }

  const updated = await getFiscalDocument(opts.clinicId, opts.documentId);
  return {
    document: {
      ...updated,
      status: 'cancelled',
      cancelled_at: new Date().toISOString(),
    },
    message: 'Cancelamento registrado na SEFIN (homologação).',
  };
}

/**
 * Recuperação pós-UNKNOWN / perda de resposta: consulta SEFIN pela identidade já
 * reservada (access_key ou dps_id_42). Nunca reserva nova identidade.
 */
export async function recoverNfseHomologationUnknown(opts: {
  clinicId: string;
  documentId: string;
}) {
  const document = await getFiscalDocument(opts.clinicId, opts.documentId);
  if (!document) throw new Error('Documento não encontrado.');

  const legal = (document as { legal_status?: string }).legal_status;
  if (legal === 'authorized' || legal === 'cancelled') {
    return {
      document,
      message: `Documento já em status ${legal}; nenhuma nova emissão.`,
      recovered: false,
      newIdentityCreated: false,
    };
  }

  const accessKey = (document as { access_key?: string | null }).access_key;
  const dps42 = (document as { dps_id_42?: string | null }).dps_id_42;
  const nfse = await import('@petimi/fiscal-engine/nfse');
  const { cliente } = await openEphemeralHomologNfseClient();

  let chave = accessKey ?? null;
  let xml: string | null = null;

  if (!chave && dps42) {
    // Cliente adaptado expõe consultarDps (42 posições, sem prefixo DPS).
    const dpsHit = await (cliente as { consultarDps?: (id: string) => Promise<{ chaveAcesso?: string } | undefined> })
      .consultarDps?.(dps42);
    if (dpsHit?.chaveAcesso) chave = dpsHit.chaveAcesso;
    void nfse;
  }

  if (chave) {
    const consultada = await cliente.consultar(chave);
    if (consultada) {
      xml =
        (consultada as { xml?: string }).xml ??
        (consultada as { nfse?: { xml?: string } }).nfse?.xml ??
        null;
      if (!accessKey) {
        await markDocumentAuthorized({
          clinicId: opts.clinicId,
          documentId: opts.documentId,
          accessKey: chave,
        });
      } else if (legal !== 'authorized') {
        await markDocumentAuthorized({
          clinicId: opts.clinicId,
          documentId: opts.documentId,
          accessKey: chave,
        });
      }
      if (xml) {
        const arts = await listDocumentArtifacts(opts.clinicId, opts.documentId);
        const hasAuth = arts.some(
          (a) => (a as { artifact_kind?: string }).artifact_kind === 'authorized_xml',
        );
        if (!hasAuth) {
          await saveEphemeralArtifact({
            clinicId: opts.clinicId,
            documentId: opts.documentId,
            kind: 'authorized_xml',
            content: xml,
          });
        }
      }
      const updated = await getFiscalDocument(opts.clinicId, opts.documentId);
      return {
        document: updated,
        message: 'Recuperação SEFIN sem nova identidade fiscal.',
        recovered: true,
        newIdentityCreated: false,
        accessKey: chave,
      };
    }
  }

  return {
    document,
    message: 'SEFIN ainda não localizou a NFS-e; mantenha o job em recover_unknown (sem reemitir).',
    recovered: false,
    newIdentityCreated: false,
  };
}

export async function loadDocumentArtifactBytes(opts: {
  clinicId: string;
  documentId: string;
  kind: 'xml' | 'danfse';
}): Promise<{ bytes: Buffer; filename: string; mime: string }> {
  const document = await getFiscalDocument(opts.clinicId, opts.documentId);
  if (!document) throw new Error('Documento não encontrado.');
  const arts = await listDocumentArtifacts(opts.clinicId, opts.documentId);
  const auth = arts.find(
    (a) => (a as { artifact_kind?: string }).artifact_kind === 'authorized_xml',
  );
  if (!auth) throw new Error('XML autorizado não disponível para este documento.');

  const pathStr = String((auth as { storage_path?: string }).storage_path ?? '');
  const xmlBuf = decodeInlineArtifactPath(pathStr);
  if (!xmlBuf) {
    throw new Error('Artefato sem conteúdo inline (homologação efêmera). Reconsulte a SEFIN.');
  }

  const shortId = opts.documentId.slice(0, 8);
  if (opts.kind === 'xml') {
    return {
      bytes: xmlBuf,
      filename: `nfse-${shortId}.xml`,
      mime: 'application/xml',
    };
  }

  const xml = xmlBuf.toString('utf8');
  const legal = (document as { legal_status?: string }).legal_status;
  const eventArt = arts.find(
    (a) => (a as { artifact_kind?: string }).artifact_kind === 'event_xml',
  );
  const eventPath = eventArt
    ? String((eventArt as { storage_path?: string }).storage_path ?? '')
    : '';
  const eventBuf = eventPath ? decodeInlineArtifactPath(eventPath) : null;

  // Digest XMLDSig: DPS assinada (signed_xml) ≡ DPS embutida no retorno SEFIN (authorized_xml).
  const signedArt = arts.find(
    (a) => (a as { artifact_kind?: string }).artifact_kind === 'signed_xml',
  );
  if (signedArt) {
    const signedPath = String((signedArt as { storage_path?: string }).storage_path ?? '');
    const signedBuf = decodeInlineArtifactPath(signedPath);
    if (signedBuf) {
      const { assertDpsDigestMatch, extractDpsDigestValue } = await import(
        '@petimi/fiscal-engine/nfse'
      );
      const signedXml = signedBuf.toString('utf8');
      const hasBothDigests =
        Boolean(extractDpsDigestValue(signedXml)) && Boolean(extractDpsDigestValue(xml));
      if (hasBothDigests) {
        assertDpsDigestMatch({
          signedDpsXml: signedXml,
          authorizedNfseXml: xml,
        });
      }
    }
  }

  // DANFSe via @sinete/da — compat 20261124 + watermark cancel/subst (XML persistido intacto).
  const { danfse, gerarPdf } = await import('sinete/da/nfse');
  const { prepareNfseXmlForDanfseReader, assertDanfsePdfCompliance } = await import(
    '@petimi/fiscal-engine/nfse'
  );
  const prepared = prepareNfseXmlForDanfseReader(xml);
  let pdf: Uint8Array;
  if (eventBuf && (legal === 'cancelled' || legal === 'superseded')) {
    const isSubst = legal === 'superseded';
    pdf = gerarPdf(
      danfse(
        prepared.xmlForPdf,
        isSubst
          ? { substituicao: eventBuf.toString('utf8') }
          : { cancelamento: eventBuf.toString('utf8') },
      ),
    );
  } else {
    pdf = gerarPdf(danfse(prepared.xmlForPdf));
  }
  const bytes = Buffer.from(pdf);
  assertDanfseContent({
    xml,
    pdfBytes: bytes,
    accessKey: (document as { access_key?: string | null }).access_key,
  });
  assertDanfsePdfCompliance({
    pdfBytes: bytes,
    accessKey: (document as { access_key?: string | null }).access_key,
    expectCancelledWatermark: legal === 'cancelled',
    expectSubstitutionRef: legal === 'superseded',
    minQrHintBytes: 4_000,
  });
  return {
    bytes,
    filename: `danfse-${shortId}.pdf`,
    mime: 'application/pdf',
  };
}

/**
 * Substituição e105102 (homologação): nova identidade + DPS com grupo substituicao,
 * marca original como superseded. A1 efêmero; sem vault.
 */
export async function substituteNfseHomologationLive(opts: {
  clinicId: string;
  documentId: string;
  reason: string;
  serie?: string;
  nDPS?: string;
  vServ?: string;
  xDescServ?: string;
}) {
  const original = await getFiscalDocument(opts.clinicId, opts.documentId);
  if (!original) throw new Error('Documento original não encontrado.');
  const legal = (original as { legal_status?: string }).legal_status;
  if (legal !== 'authorized') {
    throw new Error(`Substituição exige documento authorized (atual: ${legal ?? 'n/a'}).`);
  }
  const accessKey = (original as { access_key?: string | null }).access_key;
  if (!accessKey) throw new Error('Documento original sem access_key.');

  const emitterId = String((original as { fiscal_emitter_id?: string }).fiscal_emitter_id ?? '');
  const obligationIdOrig = String((original as { obligation_id?: string }).obligation_id ?? '');
  if (!emitterId) throw new Error('Documento sem fiscal_emitter_id.');

  const { supabaseAdmin } = await import('../../../config/supabase');
  const { data: emitter, error: emitterErr } = await supabaseAdmin
    .from('fiscal_emitters')
    .select('cnpj, im, legal_name, address_cmun')
    .eq('clinic_id', opts.clinicId)
    .eq('id', emitterId)
    .maybeSingle();

  if (emitterErr) throw new Error(`Falha ao carregar emitente: ${emitterErr.message}`);
  if (!emitter?.cnpj) throw new Error('Emitente do documento não encontrado.');

  let unitId = '';
  if (obligationIdOrig) {
    const { data: obl } = await supabaseAdmin
      .from('fiscal_obligations')
      .select('unit_id')
      .eq('clinic_id', opts.clinicId)
      .eq('id', obligationIdOrig)
      .maybeSingle();
    unitId = obl?.unit_id ? String(obl.unit_id) : '';
  }
  if (!unitId) throw new Error('Não foi possível resolver unit_id da obrigação original.');

  const cnpj = String(emitter.cnpj).replace(/\D+/g, '');
  const cMun = String(emitter.address_cmun ?? '').replace(/\D+/g, '');
  if (cMun.length !== 7) {
    throw new Error('Emitente sem address_cmun (IBGE) válido para substituição.');
  }

  // E0058: município pode bloquear alteração da identificação do não-emitente (tomador).
  // Reusa tomador/serviço/valor do XML autorizado original sempre que possível.
  let tomadorCpf = '11144477735';
  let tomadorNome = 'Tomador Homologacao';
  let cTribNac = '080201';
  let xDescServ = opts.xDescServ?.trim() || 'Servico homologacao Ladybug Labs — PetMi Hub';
  let vServFromXml: number | null = null;
  try {
    const arts = await listDocumentArtifacts(opts.clinicId, opts.documentId);
    const authArt = arts.find(
      (a) => (a as { artifact_kind?: string }).artifact_kind === 'authorized_xml',
    );
    const pathStr = authArt
      ? String((authArt as { storage_path?: string }).storage_path ?? '')
      : '';
    const xmlBuf = pathStr ? decodeInlineArtifactPath(pathStr) : null;
    const xml = xmlBuf?.toString('utf8') ?? '';
    const cpfM = xml.match(/<toma[\s\S]*?<CPF>(\d{11})<\/CPF>/);
    const nomeM = xml.match(/<toma[\s\S]*?<xNome>([^<]+)<\/xNome>/);
    const tribM = xml.match(/<cTribNac>(\d{6})<\/cTribNac>/);
    const descM = xml.match(/<xDescServ>([^<]+)<\/xDescServ>/);
    const vServM = xml.match(/<vServ>([0-9]+(?:\.[0-9]+)?)<\/vServ>/);
    if (cpfM?.[1]) tomadorCpf = cpfM[1];
    if (nomeM?.[1]) tomadorNome = nomeM[1].trim();
    if (tribM?.[1]) cTribNac = tribM[1];
    if (descM?.[1]) xDescServ = descM[1].trim();
    if (vServM?.[1]) vServFromXml = Number(vServM[1]);
  } catch {
    // fallback nos defaults de homologação
  }

  const serie = (opts.serie ?? '1').replace(/\D+/g, '') || '1';
  const nDPS =
    opts.nDPS?.replace(/\D+/g, '') ||
    String((Math.floor(Date.now() / 1000) % 899_999) + 100_000);
  const vServNum = Number(
    String(opts.vServ ?? (vServFromXml != null ? String(vServFromXml) : '10.00')).replace(',', '.'),
  );
  const vServCents = Math.round(vServNum * 100);
  const reason = opts.reason.trim();
  if (reason.length < 15) {
    throw new Error('Motivo da substituição deve ter ao menos 15 caracteres.');
  }

  const payloadHash = hashPayload({
    kind: 'substitute',
    supersedes: opts.documentId,
    accessKey,
    serie,
    nDPS,
    vServ: vServNum,
  });

  const { obligationId, snapshotId } = await createManualHomologObligation({
    clinicId: opts.clinicId,
    unitId,
    fiscalEmitterId: emitterId,
    netCents: vServCents > 0 ? vServCents : 100,
    headerDiscountAppliedCents: 0,
    headerDiscountAppliedKnown: true,
    payloadHash,
  });

  const nfse = await import('@petimi/fiscal-engine/nfse');
  const { cliente, assinador, relogio } = await openEphemeralHomologNfseSession();
  const tempo = { emissao: relogio, fatoGerador: relogio };

  const dados = {
    serie,
    nDPS,
    cLocEmi: cMun,
    // Schema 20261124: TSRTCFinNFSe enumera apenas "0"; substituição = grupo <subst>, não finNFSe=1.
    finNFSe: '0' as const,
    indDest: '0' as const,
    substituicao: {
      chSubstda: accessKey,
      // 99 = Outros (genérico homologação); 01–05 são motivos tributários específicos.
      cMotivo: '99' as const,
      xMotivo: reason.slice(0, 255),
    },
    prestador: {
      CNPJ: cnpj,
      ...(emitter.im ? { IM: String(emitter.im) } : {}),
      regTrib: { opSimpNac: '3' as const, regApTribSN: '1' as const, regEspTrib: '0' as const },
    },
    tomador: {
      CPF: tomadorCpf,
      xNome: tomadorNome,
    },
    servico: {
      local: { cLocPrestacao: cMun },
      cTribNac,
      xDescServ,
    },
    valores: { vServ: vServNum.toFixed(2) },
    tributacao: {
      issqn: { tribISSQN: '1' as const, tpRetISSQN: '1' as const },
      totTrib: { pTotTribSN: '6.00' },
    },
  };

  const montagem = await nfse.montarDps20261124(dados, {
    ambiente: 'homologacao',
    tempo,
    verAplic: 'PetMiHubFiscal 0.1',
  });
  if (!montagem.ok) {
    throw new Error(`Falha XSD DPS substituição: ${JSON.stringify(montagem.ocorrencias)}`);
  }
  const ids = nfse.normalizarIdDpsConsulta(montagem.valor.id);
  const dpsAssinada = await nfse.assinarDps20261124(montagem.valor, assinador);

  const reserved = await reserveIdentityAndEnqueue({
    clinicId: opts.clinicId,
    obligationId,
    snapshotId,
    fiscalEmitterId: emitterId,
    environment: 'homologation',
    model: 'nfse',
    serie,
    documentNumber: nDPS,
    payloadHash,
    operationFingerprint: ids.idConsulta42,
    dpsId45: ids.idDps45,
    dpsId42: ids.idConsulta42,
  });

  const lease = await leaseOutboxJob(`subst-${process.pid}`, 60_000);
  if (!lease.leased || !lease.job) {
    throw new Error('Falha ao obter lease do outbox após reserva (substituição).');
  }
  const fencingToken = Number((lease.job as { fencing_token?: number }).fencing_token ?? 0);
  const jobId = String((lease.job as { id?: string }).id ?? reserved.outbox_job_id);

  try {
    // DPS com grupo substituicao + autorizar (adapter Sinete / SEFIN Produção Restrita).
    const res = (await cliente.autorizar(dpsAssinada)) as {
      tipo?: string;
      cStat?: string;
      xMotivo?: string;
      valor?: { chaveAcesso?: string; nNFSe?: string; xml?: string };
    };
    if (res.tipo !== 'autorizado' || !res.valor?.chaveAcesso) {
      await completeOutboxJob({
        jobId,
        fencingToken,
        status: 'failed_permanent',
        errorSanitized: 'sefin_substitute_rejected',
      });
      const detail = [res.cStat, res.xMotivo].filter(Boolean).join(' — ');
      throw new Error(
        `SEFIN rejeitou a substituição NFS-e (homologação)${detail ? `: ${detail}` : ''}.`,
      );
    }

    await markDocumentAuthorized({
      clinicId: opts.clinicId,
      documentId: reserved.document_id,
      accessKey: res.valor.chaveAcesso,
      nNfse: res.valor.nNFSe ?? null,
    });
    if (res.valor.xml) {
      await saveEphemeralArtifact({
        clinicId: opts.clinicId,
        documentId: reserved.document_id,
        kind: 'authorized_xml',
        content: res.valor.xml,
      });
    }
    await saveEphemeralArtifact({
      clinicId: opts.clinicId,
      documentId: reserved.document_id,
      kind: 'signed_xml',
      content: dpsAssinada,
    });
    await markDocumentSuperseded({
      clinicId: opts.clinicId,
      documentId: opts.documentId,
      supersededByDocumentId: reserved.document_id,
    });
    await completeOutboxJob({ jobId, fencingToken, status: 'succeeded' });

    return {
      mode: 'live_ephemeral' as const,
      environment: 'homologation' as const,
      tpAmb: 2 as const,
      originalDocumentId: opts.documentId,
      documentId: reserved.document_id,
      accessKey: res.valor.chaveAcesso,
      nNfse: res.valor.nNFSe ?? null,
      idConsulta42: ids.idConsulta42,
      identityReservedBeforeHttp: true,
      newIdentityCreated: true,
      supersedes: opts.documentId,
      realCertificatePersisted: false,
      vaultUsed: false,
      gate0Status: 'closed' as const,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'erro_transporte';
    const looksTransient =
      /tempo|rede|timeout|ECONN|UNKNOWN|abort|sem.?resposta/i.test(msg) || msg === 'erro_transporte';
    if (looksTransient) {
      await markDocumentUnknownOutcome({
        clinicId: opts.clinicId,
        documentId: reserved.document_id,
      }).catch(() => undefined);
      await enqueueRecoverUnknownJob({
        clinicId: opts.clinicId,
        fiscalEmitterId: emitterId,
        documentId: reserved.document_id,
        operationFingerprint: ids.idConsulta42,
        payloadHash,
      }).catch(() => undefined);
    }
    await completeOutboxJob({
      jobId,
      fencingToken,
      status: looksTransient ? 'failed_transient' : 'failed_permanent',
      errorSanitized: msg.slice(0, 200),
    }).catch(() => undefined);
    throw e;
  }
}
