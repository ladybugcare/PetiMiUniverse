// @ts-nocheck — imports ESM dinâmicos (sinete / fiscal-engine); tipagem coberta em runtime/homolog.
/**
 * Consulta NFS-e e artefatos (XML autorizado, XML do evento, DANFSe) em homologação.
 * Emissão, retomada, substituição e cancelamento ficam no orquestrador
 * (fiscalIssueOrchestrator), que usa as RPCs transacionais.
 */

import { FiscalBlockedError } from './fiscalBlock';
import { decodeInlineArtifactPath, saveEphemeralArtifact } from './fiscalOutboxRepository';
import { getFiscalDocument, listDocumentArtifacts } from './fiscalRepository';
import { openEphemeralHomologNfseSession } from './fiscalEphemeralA1';
import { assertDanfseContent } from './fiscalDanfseAssert';

export { assertDanfseContent } from './fiscalDanfseAssert';

type ArtifactRow = {
  artifact_kind?: string;
  storage_path?: string;
  event_type?: string | null;
};

const EVENT_BY_LEGAL_STATUS: Record<string, { type: 'e101101' | 'e105102'; pattern: RegExp }> = {
  cancelled: { type: 'e101101', pattern: /<e101101[\s>]|101101/ },
  superseded: { type: 'e105102', pattern: /<e105102[\s>]|105102/ },
};

/** XML do evento que justifica o status (cancelado/substituído), ou null. */
export function findEventXmlForStatus(arts: ArtifactRow[], legalStatus: string): string | null {
  const expected = EVENT_BY_LEGAL_STATUS[legalStatus];
  if (!expected) return null;
  for (const a of arts) {
    if (a.artifact_kind !== 'event_xml') continue;
    if (a.event_type && a.event_type !== expected.type) continue;
    const buf = decodeInlineArtifactPath(String(a.storage_path ?? ''));
    if (!buf) continue;
    const xml = buf.toString('utf8');
    if (a.event_type === expected.type || expected.pattern.test(xml)) return xml;
  }
  return null;
}

export async function consultNfseHomologationLive(opts: { clinicId: string; documentId: string }) {
  const document = await getFiscalDocument(opts.clinicId, opts.documentId);
  if (!document) throw new Error('Documento não encontrado.');
  const accessKey = (document as { access_key?: string | null }).access_key;
  if (!accessKey) throw new Error('Documento sem chave de acesso — use "Retomar" para documentos sem resultado.');

  const { cliente } = await openEphemeralHomologNfseSession();
  const nfse = await cliente.consultar(accessKey);
  if (!nfse) {
    return {
      document,
      message: 'SEFIN não localizou a NFS-e pela chave.',
      found: false,
    };
  }

  const xml = (nfse as { xml?: string }).xml;
  if (xml && typeof xml === 'string') {
    const arts = (await listDocumentArtifacts(opts.clinicId, opts.documentId)) as ArtifactRow[];
    if (!arts.some((a) => a.artifact_kind === 'authorized_xml')) {
      await saveEphemeralArtifact({
        clinicId: opts.clinicId,
        documentId: opts.documentId,
        kind: 'authorized_xml',
        content: xml,
      });
    }
  }

  return {
    document,
    message: 'Consulta SEFIN (homologação) concluída.',
    found: true,
  };
}

export async function loadDocumentArtifactBytes(opts: {
  clinicId: string;
  documentId: string;
  kind: 'xml' | 'danfse' | 'event';
}): Promise<{ bytes: Buffer; filename: string; mime: string }> {
  const document = await getFiscalDocument(opts.clinicId, opts.documentId);
  if (!document) throw new FiscalBlockedError('FISCAL_DOCUMENT_NOT_FOUND', 'Documento não encontrado.', [], 404);
  const legal = (document as { legal_status?: string }).legal_status ?? '';
  const arts = (await listDocumentArtifacts(opts.clinicId, opts.documentId)) as ArtifactRow[];
  const shortId = opts.documentId.slice(0, 8);

  const eventXml = findEventXmlForStatus(arts, legal);
  const needsEvent = legal === 'cancelled' || legal === 'superseded';
  const missingEvent = () =>
    new FiscalBlockedError(
      'FISCAL_EVENT_EVIDENCE_MISSING',
      `Documento ${legal === 'cancelled' ? 'cancelado' : 'substituído'} sem o XML do evento da SEFIN.`,
      ['Use "Recuperar evento" para buscar o XML original do evento antes de gerar o DANFSe.'],
      409,
    );

  if (opts.kind === 'event') {
    if (!needsEvent) {
      throw new FiscalBlockedError('FISCAL_EVENT_NOT_APPLICABLE', 'Documento sem evento de cancelamento ou substituição.', [], 404);
    }
    if (!eventXml) throw missingEvent();
    return { bytes: Buffer.from(eventXml, 'utf8'), filename: `evento-${shortId}.xml`, mime: 'application/xml' };
  }

  const auth = arts.find((a) => a.artifact_kind === 'authorized_xml');
  if (!auth) throw new Error('XML autorizado não disponível para este documento.');
  const xmlBuf = decodeInlineArtifactPath(String(auth.storage_path ?? ''));
  if (!xmlBuf) {
    throw new Error('Artefato sem conteúdo inline (homologação efêmera). Reconsulte a SEFIN.');
  }

  if (opts.kind === 'xml') {
    return { bytes: xmlBuf, filename: `nfse-${shortId}.xml`, mime: 'application/xml' };
  }

  // DANFSe de cancelado/substituído só com o evento original (marca d'água correta).
  if (needsEvent && !eventXml) throw missingEvent();

  const xml = xmlBuf.toString('utf8');
  const signedArt = arts.find((a) => a.artifact_kind === 'signed_xml');
  if (signedArt) {
    const signedBuf = decodeInlineArtifactPath(String(signedArt.storage_path ?? ''));
    if (signedBuf) {
      const { assertDpsDigestMatch, extractDpsDigestValue } = await import('@petimi/fiscal-engine/nfse');
      const signedXml = signedBuf.toString('utf8');
      if (extractDpsDigestValue(signedXml) && extractDpsDigestValue(xml)) {
        assertDpsDigestMatch({ signedDpsXml: signedXml, authorizedNfseXml: xml });
      }
    }
  }

  const { danfse, gerarPdf } = await import('sinete/da/nfse');
  const { prepareNfseXmlForDanfseReader, assertDanfsePdfCompliance } = await import('@petimi/fiscal-engine/nfse');
  const prepared = prepareNfseXmlForDanfseReader(xml);
  const pdf = eventXml
    ? gerarPdf(
        danfse(
          prepared.xmlForPdf,
          legal === 'superseded' ? { substituicao: eventXml } : { cancelamento: eventXml },
        ),
      )
    : gerarPdf(danfse(prepared.xmlForPdf));
  const bytes = Buffer.from(pdf);
  const accessKey = (document as { access_key?: string | null }).access_key;
  assertDanfseContent({ xml, pdfBytes: bytes, accessKey });
  assertDanfsePdfCompliance({
    pdfBytes: bytes,
    accessKey,
    expectCancelledWatermark: legal === 'cancelled',
    expectSubstitutionRef: legal === 'superseded',
    minQrHintBytes: 4_000,
  });
  return { bytes, filename: `danfse-${shortId}.pdf`, mime: 'application/pdf' };
}
