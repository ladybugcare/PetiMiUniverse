import React from 'react';
import { Outlet } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import HubFiscalSubnav from './HubFiscalSubnav';
import '../clientes/clientes.css';
import '../servicos/servicos-page.css';
import './fiscal-page.css';
import '../hub-compact-listings.css';

const HubFiscalShell: React.FC = () => {
  return (
    <div className="hub-clientes hub-servicos-shell hub-servicos-shell--tabs hub-fiscal-shell">
      <div className="hub-fiscal__env-banner" role="status" aria-live="polite">
        <div className="hub-fiscal__env-banner-main">
          <span className="hub-fiscal__env-pill">
            <ShieldAlert size={13} strokeWidth={2.2} aria-hidden />
            Homologação
          </span>
          <p className="hub-fiscal__env-text">
            Você está no ambiente de <strong>homologação</strong>. Documentos emitidos aqui não têm
            valor fiscal e a emissão em <strong>produção</strong> permanece desabilitada.
          </p>
        </div>
        <div className="hub-fiscal__env-meta">
          <span className="hub-fiscal__meta-chip">NFS-e e NFC-e (SP)</span>
          <span className="hub-fiscal__meta-chip">Simulação ≠ homologação ≠ produção</span>
        </div>
      </div>

      <HubFiscalSubnav />
      <Outlet />
    </div>
  );
};

export default HubFiscalShell;
