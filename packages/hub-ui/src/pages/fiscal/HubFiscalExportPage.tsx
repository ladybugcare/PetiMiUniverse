import React, { useState } from 'react';
import { getStoredClinicId } from '@petimi/web-core';
import { Archive, Download, Loader2 } from 'lucide-react';
import { hubFiscalApi } from '../../api/hubFiscalApi';

const HubFiscalExportPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const onExport = async () => {
    if (!clinicId) {
      setError('Clínica não selecionada.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await hubFiscalApi.downloadHomologExportZip(clinicId);
      setNotice('ZIP de homologação baixado (artefatos efêmeros + manifesto). Retenção ≠ produção.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha na exportação.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Exportação Contábil</h1>
          <p className="hub-fiscal__subtitle">
            Pacote ZIP de homologação com XMLs/artefatos inline e manifesto. Sem bucket de produção
            nem retenção de 6 anos nesta fase.
          </p>
        </div>
      </div>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <Archive size={18} strokeWidth={1.8} aria-hidden />
          Exportação homologação
        </h2>
        <p className="hub-fiscal__card-desc">
          Gera um ZIP a partir dos documentos já persistidos em development/preprod. Gate 0 fechado;
          não use este pacote como entrega fiscal definitiva.
        </p>
        {error ? (
          <p className="hub-fiscal__form-error" role="alert">
            {error}
          </p>
        ) : null}
        {notice ? <p className="hub-fiscal__list-item-sub">{notice}</p> : null}
        <button
          type="button"
          className="hub-fiscal__btn-primary"
          disabled={busy || !clinicId}
          onClick={() => void onExport()}
        >
          {busy ? <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> : <Download size={14} aria-hidden />}
          {busy ? ' Gerando…' : ' Baixar ZIP homologação'}
        </button>
      </section>
    </div>
  );
};

export default HubFiscalExportPage;
