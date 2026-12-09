import React, { useEffect, useState } from 'react';
import { Download, Loader2, RefreshCw } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  type HubFiscalDocument,
  type HubFiscalEmitter,
  type HubFiscalGetDocumentResponse,
  type HubFiscalTimelineItem,
} from '../../api/hubFiscalApi';
import { HubSidePanel } from '../../components/HubSidePanel';
import { useAlert } from '../../components/AlertProvider';
import {
  fiscalDocumentNumberLabel,
  fiscalLegalStatusLabel,
  fiscalLegalStatusTone,
  fiscalModelLabel,
  fiscalTransmissionLabel,
  formatFiscalCnpj,
  formatFiscalCents,
  formatFiscalDate,
  formatFiscalTaxIdInput,
} from './fiscalUiLabels';

function fromResponse(res: HubFiscalGetDocumentResponse): HubFiscalDocument {
  const raw = res.document;
  return {
    ...raw,
    status: raw.display_status ?? raw.legal_status ?? raw.status ?? 'draft',
    emitter_id: raw.emitter_id ?? raw.fiscal_emitter_id ?? null,
    n_nfse: raw.n_nfse ?? raw.document_number ?? null,
  };
}

type Props = {
  open: boolean;
  documentId: string | null;
  emitters: HubFiscalEmitter[];
  onClose: () => void;
  onChanged?: () => void;
};

const HubFiscalDocumentDetailDrawer: React.FC<Props> = ({
  open,
  documentId,
  emitters,
  onClose,
  onChanged,
}) => {
  const clinicId = getStoredClinicId();
  const { showError, showSuccess } = useAlert();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [doc, setDoc] = useState<HubFiscalDocument | null>(null);
  const [artifactKinds, setArtifactKinds] = useState<string[]>([]);
  const [timeline, setTimeline] = useState<HubFiscalTimelineItem | null>(null);

  useEffect(() => {
    if (!open || !clinicId || !documentId) {
      setDoc(null);
      setArtifactKinds([]);
      setTimeline(null);
      return;
    }
    let active = true;
    setLoading(true);
    hubFiscalApi
      .getDocument(clinicId, documentId)
      .then((res) => {
        if (!active) return;
        setDoc(fromResponse(res));
        setTimeline(res.timeline ?? null);
        setArtifactKinds(
          (res.artifacts ?? [])
            .map((a) => String(a.artifact_kind ?? ''))
            .filter(Boolean),
        );
      })
      .catch((e) => {
        if (!active) return;
        showError(e instanceof Error ? e.message : 'Não foi possível abrir o documento.');
        onClose();
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
    // onClose intencional omitido: callback estável o suficiente no pai; evita loop de fetch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, clinicId, documentId, showError]);

  const emitter = emitters.find((e) => e.id === (doc?.emitter_id ?? doc?.fiscal_emitter_id));
  const isNfse = doc?.model === 'nfse';
  const unitId = doc?.unit_id ?? null;
  const hasAuthorizedXml = doc?.has_authorized_xml !== false && Boolean(doc?.access_key);

  const run = async (fn: () => Promise<void>, ok: string) => {
    if (!clinicId || !documentId) return;
    setBusy(true);
    try {
      await fn();
      showSuccess(ok);
      const refreshed = await hubFiscalApi.getDocument(clinicId, documentId);
      setDoc(fromResponse(refreshed));
      setTimeline(refreshed.timeline ?? null);
      onChanged?.();
    } catch (e) {
      showError(e instanceof Error ? e.message : 'Falha na ação.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title={doc ? fiscalDocumentNumberLabel(doc) : 'Documento fiscal'}
      subtitle={doc ? `${fiscalModelLabel(doc.model)} · ${doc.display_label ?? fiscalLegalStatusLabel(doc.status)}` : undefined}
      size="default"
      contentKey={documentId ?? 'closed'}
      footer={
        doc ? (
          <div className="hub-fiscal__modal-footer hub-fiscal__modal-footer--wrap">
            <button type="button" className="hub-fiscal__btn-secondary" onClick={onClose}>
              Fechar
            </button>
            {isNfse ? (
              <button
                type="button"
                className="hub-fiscal__btn-secondary"
                disabled={busy || !clinicId || !unitId || !doc.access_key}
                onClick={() =>
                  void run(
                    () => hubFiscalApi.consultNfseHomolog(clinicId!, unitId!, documentId!).then(() => undefined),
                    'Consulta concluída.',
                  )
                }
              >
                <RefreshCw size={14} aria-hidden />
                Consultar situação
              </button>
            ) : null}
            <button
              type="button"
              className="hub-fiscal__btn-primary"
              disabled={busy || !clinicId || !hasAuthorizedXml}
              onClick={() =>
                void run(
                  () => hubFiscalApi.downloadDocumentArtifact(clinicId!, documentId!, 'xml'),
                  'Download do XML iniciado.',
                )
              }
            >
              <Download size={14} aria-hidden />
              Baixar XML
            </button>
            {isNfse ? (
              <button
                type="button"
                className="hub-fiscal__btn-primary"
                disabled={busy || !clinicId || !hasAuthorizedXml}
                title={!hasAuthorizedXml ? 'Disponível para documentos autorizados pela SEFIN' : undefined}
                onClick={() =>
                  void run(
                    () => hubFiscalApi.downloadDocumentArtifact(clinicId!, documentId!, 'danfse'),
                    'Download da DANFSe iniciado.',
                  )
                }
              >
                <Download size={14} aria-hidden />
                Baixar DANFSe
              </button>
            ) : null}
            {doc.has_event_xml ? (
              <button
                type="button"
                className="hub-fiscal__btn-secondary"
                disabled={busy || !clinicId}
                onClick={() =>
                  void run(
                    () => hubFiscalApi.downloadDocumentArtifact(clinicId!, documentId!, 'event'),
                    'Download do XML do evento iniciado.',
                  )
                }
              >
                <Download size={14} aria-hidden />
                XML do evento
              </button>
            ) : null}
          </div>
        ) : undefined
      }
    >
      {loading || !doc ? (
        <p className="hub-fiscal__list-item-sub">
          <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> Carregando documento…
        </p>
      ) : (
        <div className="hub-fiscal__detail-grid">
          <div className="hub-fiscal__detail-block">
            <span className="hub-date-field__label">Situação</span>
            <span className={`hub-fiscal__badge hub-fiscal__badge--${fiscalLegalStatusTone(doc.status)}`}>
              {doc.display_label ?? fiscalLegalStatusLabel(doc.status)}
            </span>
            {fiscalTransmissionLabel(doc.transmission_status) ? (
              <p className="hub-fiscal__list-item-sub" style={{ marginTop: 8 }}>
                {fiscalTransmissionLabel(doc.transmission_status)}
              </p>
            ) : null}
          </div>

          <dl className="hub-fiscal__detail-dl">
            <div>
              <dt>Tipo</dt>
              <dd>{fiscalModelLabel(doc.model)}</dd>
            </div>
            <div>
              <dt>Número</dt>
              <dd>{fiscalDocumentNumberLabel(doc)}</dd>
            </div>
            <div>
              <dt>Tomador</dt>
              <dd>
                {doc.tomador_name ?? '—'}
                {doc.tomador_tax_id ? (
                  <>
                    <br />
                    <span className="hub-clientes__muted">{formatFiscalTaxIdInput(doc.tomador_tax_id)}</span>
                  </>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Emitente</dt>
              <dd>
                {doc.emitter_legal_name ?? emitter?.legal_name ?? '—'}
                {doc.emitter_cnpj ?? emitter?.cnpj ? (
                  <>
                    <br />
                    <span className="hub-clientes__muted">{formatFiscalCnpj(doc.emitter_cnpj ?? emitter?.cnpj)}</span>
                  </>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Valor líquido</dt>
              <dd>
                {formatFiscalCents(doc.total_net_cents)}
                {doc.total_discount_cents ? (
                  <>
                    <br />
                    <span className="hub-clientes__muted">
                      Desconto {formatFiscalCents(doc.total_discount_cents)}
                    </span>
                  </>
                ) : null}
              </dd>
            </div>
            <div>
              <dt>Emitido em</dt>
              <dd>{formatFiscalDate(doc.issued_at || doc.created_at)}</dd>
            </div>
            <div>
              <dt>Ambiente</dt>
              <dd>Homologação</dd>
            </div>
            {doc.access_key ? (
              <div className="hub-fiscal__detail-span">
                <dt>Chave de acesso</dt>
                <dd className="hub-fiscal__detail-key">{doc.access_key}</dd>
              </div>
            ) : null}
            {artifactKinds.length > 0 ? (
              <div>
                <dt>Arquivos</dt>
                <dd>
                  {artifactKinds.includes('authorized_xml') || artifactKinds.includes('signed_xml')
                    ? 'XML disponível'
                    : null}
                  {artifactKinds.includes('aux_pdf')
                    ? `${artifactKinds.some((k) => k.includes('xml')) ? ' · ' : ''}DANFSe disponível`
                    : null}
                  {!artifactKinds.some((k) => k.includes('xml') || k === 'aux_pdf')
                    ? artifactKinds.join(', ')
                    : null}
                </dd>
              </div>
            ) : null}
          </dl>

          {timeline?.events?.length ? (
            <div className="hub-fiscal__detail-block">
              <span className="hub-date-field__label">Histórico</span>
              <ul className="hub-fiscal__list">
                {timeline.events.map((ev) => (
                  <li key={`${ev.code}-${ev.at ?? ''}`} className="hub-fiscal__list-item hub-fiscal__list-item--stack">
                    <p className="hub-fiscal__list-item-title">{ev.label}</p>
                    {ev.at || ev.detail ? (
                      <p className="hub-fiscal__list-item-sub">
                        {ev.at ? formatFiscalDate(ev.at) : null}
                        {ev.at && ev.detail ? ' · ' : null}
                        {ev.detail}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </HubSidePanel>
  );
};

export default HubFiscalDocumentDetailDrawer;
