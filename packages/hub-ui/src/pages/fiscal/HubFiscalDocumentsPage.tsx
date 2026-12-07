import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import HubFiscalDocumentsPanel from './HubFiscalDocumentsPanel';
import HubFiscalIssueDrawer from './HubFiscalIssueDrawer';

const HubFiscalDocumentsPage: React.FC = () => {
  const [issueOpen, setIssueOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
          Consulte NFS-e e NFC-e deste ambiente, filtre por período e situação, e use o menu de ações
          para consultar, baixar ou cancelar. A emissão em produção permanece desabilitada.
        </p>
        <button type="button" className="hub-fiscal__btn-primary" onClick={() => setIssueOpen(true)}>
          <Plus size={16} aria-hidden />
          Emitir documento
        </button>
      </div>

      <HubFiscalDocumentsPanel
        refreshKey={refreshKey}
        onEmitClick={() => setIssueOpen(true)}
      />

      <HubFiscalIssueDrawer
        open={issueOpen}
        onClose={() => setIssueOpen(false)}
        onIssued={() => {
          setRefreshKey((k) => k + 1);
        }}
      />
    </div>
  );
};

export default HubFiscalDocumentsPage;
