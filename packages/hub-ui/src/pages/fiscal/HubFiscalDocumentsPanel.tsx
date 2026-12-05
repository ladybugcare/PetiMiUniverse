import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileText, Loader2, RefreshCw, XCircle } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalDocument,
} from '../../api/hubFiscalApi';

type Props = { refreshKey?: number; modelFilter?: 'all' | 'nfse' | 'nfce' };

const HubFiscalDocumentsPanel: React.FC<Props> = ({ refreshKey = 0, modelFilter = 'all' }) => {
  const clinicId = getStoredClinicId();
  const [docs, setDocs] = useState<HubFiscalDocument[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!clinicId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await hubFiscalApi.listDocuments(clinicId);
      const raw = res.documents ?? [];
      setDocs(
        raw.map((d) => ({
          id: d.id,
          status: (d as { legal_status?: string }).legal_status ?? d.status ?? 'draft',
          transmission_status: (d as { transmission_status?: string }).transmission_status,
          access_key: (d as { access_key?: string }).access_key ?? d.access_key,
          model: (d as { model?: string }).model ?? 'nfse',
          environment: (d as { environment?: string }).environment ?? 'homologation',
          created_at: (d as { created_at?: string }).created_at,
        })),
      );
    } catch (e) {
      if (isHubFiscalApiUnavailable(e)) {
        setDocs([]);
      } else {
        setError(e instanceof Error ? e.message : 'Falha ao listar documentos.');
      }
    } finally {
      setLoading(false);
    }
  }, [clinicId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha na ação.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="hub-fiscal__card" style={{ marginTop: 20 }}>
      <div className="hub-fiscal__header" style={{ marginBottom: 12 }}>
        <h2 className="hub-fiscal__card-title">
          <FileText size={18} strokeWidth={1.8} aria-hidden />
          Documentos persistidos
        </h2>
        <button type="button" className="hub-fiscal__btn-primary" onClick={() => void load()} disabled={loading}>
          <RefreshCw size={14} aria-hidden />
          Atualizar
        </button>
      </div>
      {error ? (
        <p className="hub-fiscal__form-error" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? (
        <p className="hub-fiscal__list-item-sub">
          <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> Carregando…
        </p>
      ) : docs.length === 0 ? (
        <p className="hub-fiscal__list-item-sub">Nenhum documento fiscal persistido ainda.</p>
      ) : (
        <ul className="hub-fiscal__list">
          {docs
            .filter((d) => modelFilter === 'all' || d.model === modelFilter)
            .map((d) => (
            <li key={d.id} className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">
                  {d.model?.toUpperCase()} · {d.status}
                  {d.transmission_status === 'unknown_outcome' ? ' · UNKNOWN' : ''}
                </p>
                <p className="hub-fiscal__list-item-sub">
                  {d.access_key ? `Chave ${d.access_key}` : d.id}
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="hub-fiscal__btn-primary"
                  disabled={busyId === d.id || !clinicId || d.model !== 'nfse'}
                  onClick={() =>
                    void run(d.id, async () => {
                      await hubFiscalApi.consultNfseHomolog(clinicId!, d.id);
                    })
                  }
                >
                  Consultar
                </button>
                <button
                  type="button"
                  className="hub-fiscal__btn-primary"
                  disabled={
                    busyId === d.id ||
                    !clinicId ||
                    d.model !== 'nfse' ||
                    d.status === 'authorized' ||
                    d.status === 'cancelled' ||
                    d.status === 'superseded'
                  }
                  title="Recupera resultado SEFIN sem nova emissão"
                  onClick={() =>
                    void run(d.id, async () => {
                      await hubFiscalApi.recoverNfseHomolog(clinicId!, d.id);
                    })
                  }
                >
                  Recuperar UNKNOWN
                </button>
                <button
                  type="button"
                  className="hub-fiscal__btn-primary"
                  disabled={busyId === d.id || !clinicId}
                  onClick={() =>
                    void run(d.id, async () => {
                      await hubFiscalApi.downloadDocumentArtifact(clinicId!, d.id, 'xml');
                    })
                  }
                >
                  <Download size={14} aria-hidden /> XML
                </button>
                <button
                  type="button"
                  className="hub-fiscal__btn-primary"
                  disabled={busyId === d.id || !clinicId || d.model !== 'nfse'}
                  onClick={() =>
                    void run(d.id, async () => {
                      await hubFiscalApi.downloadDocumentArtifact(clinicId!, d.id, 'danfse');
                    })
                  }
                >
                  <Download size={14} aria-hidden /> DANFSe
                </button>
                <button
                  type="button"
                  className="hub-fiscal__btn-primary"
                  disabled={busyId === d.id || !clinicId || d.model !== 'nfse' || d.status !== 'authorized'}
                  title="Substituição e105102 — nova NFS-e e original superseded"
                  onClick={() =>
                    void run(d.id, async () => {
                      const reason = window.prompt(
                        'Motivo da substituição (homologação, mín. 15 caracteres):',
                        'Substituicao de teste em homologacao PetMi Hub',
                      );
                      if (!reason || reason.trim().length < 15) {
                        throw new Error('Substituição exige motivo com pelo menos 15 caracteres.');
                      }
                      await hubFiscalApi.substituteNfseHomolog(clinicId!, d.id, reason.trim());
                    })
                  }
                >
                  Substituir
                </button>
                <button
                  type="button"
                  className="hub-fiscal__btn-primary"
                  disabled={
                    busyId === d.id ||
                    !clinicId ||
                    d.model !== 'nfse' ||
                    d.status === 'cancelled' ||
                    d.status === 'superseded' ||
                    d.status !== 'authorized'
                  }
                  onClick={() =>
                    void run(d.id, async () => {
                      const reason = window.prompt(
                        'Motivo do cancelamento (homologação, mín. 15 caracteres):',
                        'Cancelamento de teste em homologação PetMi Hub',
                      );
                      if (!reason || reason.trim().length < 15) {
                        throw new Error('Cancelamento exige motivo com pelo menos 15 caracteres.');
                      }
                      await hubFiscalApi.cancelNfseHomolog(clinicId!, d.id, reason.trim());
                    })
                  }
                >
                  <XCircle size={14} aria-hidden /> Cancelar
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

export default HubFiscalDocumentsPanel;
