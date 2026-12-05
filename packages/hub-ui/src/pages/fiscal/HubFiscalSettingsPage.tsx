import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound, Layers, Settings2 } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import { hubFiscalApi, type HubFiscalStatusResponse } from '../../api/hubFiscalApi';

const HubFiscalSettingsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [status, setStatus] = useState<HubFiscalStatusResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!clinicId) return undefined;
    hubFiscalApi
      .getStatus(clinicId)
      .then((res) => {
        if (!cancelled) setStatus(res);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId]);

  const vaultApproved = status?.governance_gates.certificate_vault_approved ?? false;

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Configurações Fiscais</h1>
          <p className="hub-fiscal__subtitle">
            Gestão de emitentes fiscais, associação temporal unidade → emitente, séries/numeração,
            perfis tributários versionados e credenciais sob custódia.
          </p>
        </div>
      </div>

      <div className="hub-fiscal__grid">
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Settings2 size={18} strokeWidth={1.8} aria-hidden />
            Emitentes, Unidades e Séries (ADR-F02)
          </h2>
          <p className="hub-fiscal__card-desc">
            Cadastro de emitentes, vínculo unidade → emitente e marcação de homologação ficam no
            onboarding fiscal. Séries/numeração e perfis seguem dependentes das migrations
            estruturais (`190_+`).
          </p>
          <div>
            <Link to="/hub/fiscal/onboarding" className="hub-fiscal__link">
              Abrir onboarding fiscal
            </Link>
          </div>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Layers size={18} strokeWidth={1.8} aria-hidden />
            Perfis Fiscais Versionados (G-02 / G-05)
          </h2>
          <p className="hub-fiscal__card-desc">
            Serviços e produtos existentes serão vinculados a perfis fiscais versionados sem criar
            catálogos paralelos e sem atribuir códigos tributários fictícios.
          </p>
          <div>
            <span className="hub-fiscal__badge hub-fiscal__badge--pending">
              Pendente parecer contábil + ADR-F02
            </span>
          </div>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <KeyRound size={18} strokeWidth={1.8} aria-hidden />
            Cofre de certificados (somente leitura)
          </h2>
          <p className="hub-fiscal__card-desc">
            <strong>Status do cofre: sintético / infra vazia — custódia real bloqueada até KMS.</strong>{' '}
            Não há upload de certificado nem de senha pela UI. Em homologação, o A1 é efêmero e vem de
            variáveis de ambiente do servidor. Download de chave privada é permanentemente proibido.
            Comercialização: Fiscal como add-on (incluso em planos superiores no futuro) — cobrança e
            franquia ainda não enforçadas; o add-on nunca libera emissão em produção sozinho.
          </p>
          <ul className="hub-fiscal__result-meta">
            <li>
              <span>Modo</span>
              <code>sintético (sem custódia real)</code>
            </li>
            <li>
              <span>Infra KMS</span>
              <code>vazia</code>
            </li>
            <li>
              <span>Gate do cofre</span>
              <code>
                {status ? (vaultApproved ? 'aprovado' : 'não aprovado (ADR-F03)') : 'indisponível'}
              </code>
            </li>
          </ul>
          <div>
            <span className="hub-fiscal__badge hub-fiscal__badge--blocked">
              Custódia real bloqueada · aguardando KMS
            </span>
          </div>
        </section>
      </div>
    </div>
  );
};

export default HubFiscalSettingsPage;
