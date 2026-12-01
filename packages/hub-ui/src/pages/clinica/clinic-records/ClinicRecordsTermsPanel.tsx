import React, { useCallback, useEffect, useState } from 'react';
import { FileUp, Paperclip, Printer } from 'lucide-react';
import { HubModal } from '../../../components/HubModal';
import { HubSidePanel } from '../../../components/HubSidePanel';
import { HubCancelButton } from '../../../components/HubCancelButton';
import { HubClinicalTermsQuickList } from '../../../components/clinical/HubClinicalTermsQuickList';
import { termFlowQuickListProps } from '../../../api/hubClinicalTermFlows';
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

type Props = {
  clinicId: string;
  petId: string;
  canWrite: boolean;
  deceasedAt?: string | null;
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
      const res = await hubClinicalTermTemplatesApi.listDocumentsByPet(clinicId, petId);
      setDocs(res.documents ?? []);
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
            Histórico e comprovante assinado. Castração, internação e óbito emitem-se nos fluxos
            clínicos correspondentes. Aqui sobem só avulsos (Outro / categorias livres).
          </p>
        </div>
        {canWrite ? (
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--ghost"
            onClick={() => setEmitOpen(true)}
          >
            <Printer size={16} aria-hidden />
            Emitir avulso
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
        <p className="hub-clinic-records__tab-empty">
          Nenhum termo emitido para este pet ainda.
        </p>
      ) : (
        <ul className="hub-clinic-records__terms-list">
          {docs.map((doc) => {
            const hasProof = Boolean(doc.has_signed_proof || doc.signed_attachment_id);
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
                  <span
                    className={
                      hasProof
                        ? 'hub-clinic-records__terms-status hub-clinic-records__terms-status--ok'
                        : 'hub-clinic-records__terms-status'
                    }
                  >
                    {hasProof ? 'Com comprovante' : 'Emitido'}
                  </span>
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
        title="Emitir termo avulso"
        subtitle="Modelos sem fluxo próprio (Outro e categorias livres)"
        size="wide"
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', width: '100%' }}>
            <HubCancelButton onClick={() => setEmitOpen(false)} />
          </div>
        }
      >
        <HubClinicalTermsQuickList
          clinicId={clinicId}
          {...termFlowQuickListProps('avulso')}
          petId={petId}
          deceasedAt={deceasedAt}
          lockEncounter={false}
          title="Modelos avulsos"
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
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, width: '100%' }}>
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
          <label className="hub-clientes__label" htmlFor="term-proof-file">
            Arquivo
          </label>
          <input
            id="term-proof-file"
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
            disabled={proofSaving}
          />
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
