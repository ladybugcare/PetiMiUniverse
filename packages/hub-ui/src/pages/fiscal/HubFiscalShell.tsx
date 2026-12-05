import React from 'react';
import { Outlet } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import HubFiscalSubnav from './HubFiscalSubnav';
import '../clientes/clientes.css';
import '../servicos/servicos-page.css';
import './fiscal-page.css';

const HubFiscalShell: React.FC = () => {
  return (
    <div className="hub-clientes hub-servicos-shell hub-servicos-shell--tabs hub-fiscal-shell">
      <div className="hub-fiscal__env-banner" role="status" aria-live="polite">
        <div className="hub-fiscal__env-banner-main">
          <span className="hub-fiscal__env-pill">
            <ShieldAlert size={13} strokeWidth={2.2} aria-hidden />
            Homologação · Motor sim
          </span>
          <p className="hub-fiscal__env-text">
            <strong>Sem valor fiscal e sem emissão em produção (tpAmb=1 bloqueado).</strong>{' '}
            NFS-e sim pela UI autorizada; migrations `195–198` pendentes; Gate 0 fechado; Fatia 5
            bloqueada.
          </p>
        </div>
        <div className="hub-fiscal__env-meta">
          <span className="hub-fiscal__meta-chip">Escopo V1: NFS-e + NFC-e (SP)</span>
          <span className="hub-fiscal__meta-chip">NF-e 55 fora da V1</span>
        </div>
      </div>

      <HubFiscalSubnav />
      <Outlet />
    </div>
  );
};

export default HubFiscalShell;
