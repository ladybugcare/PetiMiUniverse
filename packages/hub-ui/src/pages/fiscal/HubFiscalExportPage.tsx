import React from 'react';
import { Archive } from 'lucide-react';

const HubFiscalExportPage: React.FC = () => {
  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Exportação Contábil</h1>
          <p className="hub-fiscal__subtitle">
            Pacote ZIP por competência e emitente contendo XMLs autorizados, eventos, documentos
            auxiliares, relatório de pendências e documentos externos validados.
          </p>
        </div>
      </div>

      <div className="hub-fiscal__empty">
        <div className="hub-fiscal__empty-icon">
          <Archive size={28} strokeWidth={1.7} aria-hidden />
        </div>
        <h2 className="hub-fiscal__empty-title">Nenhuma competência disponível para exportação</h2>
        <p className="hub-fiscal__empty-text">
          Ainda não existem documentos fiscais ou artefatos privados armazenados no bucket dedicado
          (`hub-fiscal-documents`). A geração de pacotes contábeis será habilitada após a aprovação
          da camada de persistência e retenção documental.
        </p>
      </div>
    </div>
  );
};

export default HubFiscalExportPage;
