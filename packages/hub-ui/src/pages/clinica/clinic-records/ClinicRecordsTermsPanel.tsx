import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, FileUp, Paperclip, Printer } from 'lucide-react';
import { HubModal } from '../../../components/HubModal';
import { HubSidePanel } from '../../../components/HubSidePanel';
import { HubCancelButton } from '../../../components/HubCancelButton';
import { HubClinicalTermsQuickList } from '../../../components/clinical/HubClinicalTermsQuickList';
import {
  prontuarioTermQuickListProps,
  type PetTermEligibilityContext,
} from '../../../api/hubClinicalTermFlows';
import { useAlert } from '../../../components/AlertProvider';
import {
  clinicalTermDocumentPdfPath,
  hubClinicalTermTemplatesApi,
  hubTermCategoryLabel,
  type HubClinicalTermDocument,
} from '../../../api/hubClinicalTermTemplatesApi';
import {
  hubClinicalApi,
  openBlankPdfPreviewTab,
  openHubClinicalDocumentPdf,
} from '../../../api/hubClinicalApi';
import { attachmentPublicUrl } from '../clinicalDisplay';

type Props = {
  clinicId: string;
  petId: string;
  canWrite: boolean;
  deceasedAt?: string | null;
  eligibility?: PetTermEligibilityContext;
};

function formatIssuedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ClinicRecordsTermsPanel: React.FC<Props> = ({
  clinicId,
  petId,
  canWrite,
  deceasedAt = null,
  eligibility = {},
}) => {
  const { showError, showSuccess } = useAlert();
  const [docs, setDocs] = useState<HubClinicalTermDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emitOpen, setEmitOpen] = useState(false);
  const [proofDoc, setProofDoc] = useState<HubClinicalTermDocument | null>(null);
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [proofSaving, setProofSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [docsRes, attRes] = await Promise.all([
        hubClinicalTermTemplatesApi.listDocumentsByPet(clinicId, petId),
        hubClinicalApi.listAttachments(clinicId, { petId }).catch(() => ({ attachments: [] })),
      ]);
      const attachments = attRes.attachments ?? [];
      const attById = new Map(attachments.map((a) => [a.id, a]));
      const attByDocId = new Map(
        attachments
          .filter((a) => a.clinical_term_document_id)
          .map((a) => [a.clinical_term_document_id as string, a]),
      );

      const enriched = (docsRes.documents ?? []).map((doc) => {
        if (doc.signed_attachment?.storage_path) return doc;
        const fromId = doc.signed_attachment_id
          ? attById.get(doc.signed_attachment_id)
          : undefined;
        const fromLink = attByDocId.get(doc.id);
        const att = fromId || fromLink;
        if (!att?.storage_path) return doc;
        return {
          ...doc,
          has_signed_proof: true,
          signed_attachment_id: doc.signed_attachment_id || att.id,
          signed_attachment: {
            id: att.id,
            storage_path: att.storage_path,
            file_name: att.file_name,
            mime_type: att.mime_type,
            title: att.title,
          },
        };
      });
      setDocs(enriched);
    } catch (e: unknown) {
      setDocs([]);
      setError((e as Error)?.message || 'Erro ao carregar termos emitidos');
    } finally {
      setLoading(false);
    }
  }, [clinicId, petId]);

  useEffect(() => {
    void load();
  }, [load]);

  const issuedTemplateIds = useMemo(
    () =>
      Array.from(
        new Set(
          docs
            .filter((d) => !d.revoked_at && d.document_status !== 'revoked')
            .map((d) => d.template_id)
            .filter(Boolean),
        ),
      ),
    [docs],
  );

  const emitProps = useMemo(
    () =>
      prontuarioTermQuickListProps(
        {
          ...eligibility,
          isDeceased: eligibility.isDeceased || Boolean(deceasedAt),
        },
        issuedTemplateIds,
      ),
    [eligibility, deceasedAt, issuedTemplateIds],
  );

  const openHubPdf = async (doc: HubClinicalTermDocument) => {
    const win = openBlankPdfPreviewTab();
    try {
      await openHubClinicalDocumentPdf(
        clinicalTermDocumentPdfPath(doc.id, clinicId),
        `termo-${(doc.title || 'emitido').slice(0, 24)}.pdf`,
        win,
      );
    } catch (e: unknown) {
      win?.close();
      showError((e as Error)?.message || 'Erro ao abrir PDF do Hub');
    }
  };

  const uploadProof = async () => {
    if (!proofDoc || !proofFile) {
      showError('Selecione o arquivo assinado (PDF ou imagem).');
      return;
    }
    setProofSaving(true);
    try {
      const { attachment } = await hubClinicalApi.uploadAttachmentFile({
        clinicId,
        petId,
        encounterId: proofDoc.hub_encounter_id,
        clinicalTermDocumentId: proofDoc.id,
        file: proofFile,
        title: `Comprovante — ${proofDoc.title || 'termo'}`,
      });
      // Garante vínculo mesmo se o upload não atualizou o doc (migration parcial).
      if (!proofDoc.signed_attachment_id) {
        try {
          await hubClinicalTermTemplatesApi.attachSignedProof(proofDoc.id, clinicId, attachment.id);
        } catch {
          /* upload já pode ter vinculado */
        }
      }
      showSuccess('Comprovante assinado anexado ao termo');
      setProofDoc(null);
      setProofFile(null);
      await load();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao anexar comprovante');
    } finally {
      setProofSaving(false);
    }
  };

  return (
    <div className="hub-clinic-records__section hub-clinic-records__terms">
      <div className="hub-clinic-records__terms-head">
        <div>
          <h3 className="hub-clinic-records__block-title" style={{ margin: 0 }}>
            Termos emitidos
          </h3>
          <p className="hub-clientes__muted" style={{ margin: '4px 0 0', fontSize: 12 }}>
            Termos deste pet, inclusive os ligados a vacina, alta, cirurgia ou óbito.
          </p>
        </div>
        {canWrite ? (
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--ghost"
            onClick={() => setEmitOpen(true)}
          >
            <Printer size={16} aria-hidden />
            Emitir termo
          </button>
        ) : null}
      </div>

      {loading && docs.length === 0 ? (
        <p className="hub-clinic-records__tab-empty">Carregando emissões…</p>
      ) : error ? (
        <p className="hub-clinic-records__tab-empty" role="alert">
          {error}
        </p>
      ) : docs.length === 0 ? (
        <div className="hub-clinic-records__empty">
          <p className="hub-clinic-records__empty-title">Nenhum termo emitido ainda</p>
          <p className="hub-clinic-records__empty-hint">
            Emita um termo para este pet e acompanhe o comprovante assinado aqui.
          </p>
          {canWrite ? (
            <div className="hub-clinic-records__empty-action">
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                onClick={() => setEmitOpen(true)}
              >
                <Printer size={14} aria-hidden />
                Emitir termo
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        <ul className="hub-clinic-records__terms-list">
          {docs.map((doc) => {
            const hasProof = Boolean(doc.has_signed_proof || doc.signed_attachment_id);
            const proofPath = doc.signed_attachment?.storage_path?.trim() || '';
            const proofUrl = proofPath ? attachmentPublicUrl(proofPath) : null;
            return (
              <li key={doc.id} className="hub-clinic-records__terms-item">
                <div className="hub-clinic-records__terms-item-main">
                  <span className="hub-clinic-records__terms-item-title">
                    {doc.title || 'Termo clínico'}
                  </span>
                  <span className="hub-clinic-records__terms-item-meta">
                    {hubTermCategoryLabel(doc.category || 'outro')}
                    {' · '}
                    {formatIssuedAt(doc.issued_at)}
                    {doc.hub_encounter_id ? ' · vinculado a atendimento' : ''}
                    {doc.notes ? ` · Obs.: ${doc.notes}` : ''}
                  </span>
                  {hasProof && proofUrl ? (
                    <a
                      href={proofUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="hub-clinic-records__terms-status hub-clinic-records__terms-status--ok hub-clinic-records__terms-status--link"
                      title="Abrir comprovante assinado"
                    >
                      Com comprovante · ver
                    </a>
                  ) : (
                    <span
                      className={
                        hasProof
                          ? 'hub-clinic-records__terms-status hub-clinic-records__terms-status--ok'
                          : 'hub-clinic-records__terms-status'
                      }
                    >
                      {hasProof ? 'Com comprovante' : 'Emitido'}
                    </span>
                  )}
                </div>
                <div className="hub-clinic-records__terms-actions">
                  <button
                    type="button"
                    className="hub-ct-quick__icon-btn"
                    title="Abrir PDF do Hub"
                    aria-label="Abrir PDF do Hub"
                    onClick={() => void openHubPdf(doc)}
                  >
                    <Printer size={16} />
                  </button>
                  {proofUrl ? (
                    <a
                      href={proofUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="hub-ct-quick__icon-btn"
                      title="Ver comprovante assinado"
                      aria-label="Ver comprovante assinado"
                    >
                      <Eye size={16} />
                    </a>
                  ) : null}
                  {canWrite ? (
                    <button
                      type="button"
                      className="hub-ct-quick__icon-btn"
                      title={hasProof ? 'Substituir comprovante' : 'Anexar comprovante assinado'}
                      aria-label="Anexar comprovante"
                      onClick={() => {
                        setProofDoc(doc);
                        setProofFile(null);
                      }}
                    >
                      <FileUp size={16} />
                    </button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <HubSidePanel
        open={emitOpen}
        onClose={() => setEmitOpen(false)}
        title="Emitir termo"
        subtitle="Avulsos e elegíveis ao histórico deste pet"
        size="wide"
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', width: '100%' }}>
            <HubCancelButton onClick={() => setEmitOpen(false)} />
          </div>
        }
      >
        <HubClinicalTermsQuickList
          clinicId={clinicId}
          {...emitProps}
          petId={petId}
          deceasedAt={deceasedAt}
          lockEncounter={false}
          title="Modelos disponíveis"
          hideWithoutPermission={false}
          onIssued={() => {
            setEmitOpen(false);
            void load();
          }}
        />
      </HubSidePanel>

      <HubModal
        open={Boolean(proofDoc)}
        onClose={() => {
          if (proofSaving) return;
          setProofDoc(null);
          setProofFile(null);
        }}
        title="Comprovante assinado"
        subtitle={proofDoc?.title || 'Termo'}
        size="md"
        footer={
          <div className="hub-modal__footer-actions">
            <HubCancelButton
              onClick={() => {
                setProofDoc(null);
                setProofFile(null);
              }}
              disabled={proofSaving}
            />
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary"
              disabled={proofSaving || !proofFile}
              onClick={() => void uploadProof()}
            >
              <Paperclip size={16} aria-hidden />
              {proofSaving ? 'Enviando…' : 'Anexar'}
            </button>
          </div>
        }
      >
        <p className="hub-clientes__muted" style={{ marginTop: 0 }}>
          Envie o PDF ou a foto do termo assinado pelo responsável. Fica ligado a esta emissão.
        </p>
        <div className="hub-clientes__field">
          <span className="hub-clientes__label" id="term-proof-file-label">
            Arquivo
          </span>
          <div className="hub-clinic-records__file-pick">
            <input
              id="term-proof-file"
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              className="hub-clinic-records__file-pick-input"
              disabled={proofSaving}
              aria-labelledby="term-proof-file-label"
              onChange={(e) => {
                setProofFile(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
            <label
              htmlFor="term-proof-file"
              className={`hub-clientes__btn hub-clientes__btn--outline hub-clinic-records__file-pick-btn${
                proofSaving ? ' hub-clinic-records__file-pick-btn--disabled' : ''
              }`}
              aria-disabled={proofSaving || undefined}
            >
              <FileUp size={16} aria-hidden />
              {proofFile ? 'Trocar arquivo' : 'Escolher arquivo'}
            </label>
            <p className="hub-clinic-records__file-pick-name" aria-live="polite">
              {proofFile ? proofFile.name : 'Nenhum arquivo selecionado'}
            </p>
          </div>
          <p className="hub-clientes__muted" style={{ margin: '8px 0 0', fontSize: 12 }}>
            PDF, JPG, PNG ou WEBP.
          </p>
        </div>
        {proofDoc?.signed_attachment_id ? (
          <p className="hub-clientes__muted" style={{ fontSize: 12 }}>
            Já existe comprovante. Enviar outro substitui o vínculo no documento.
          </p>
        ) : null}
      </HubModal>
    </div>
  );
};

export default ClinicRecordsTermsPanel;
