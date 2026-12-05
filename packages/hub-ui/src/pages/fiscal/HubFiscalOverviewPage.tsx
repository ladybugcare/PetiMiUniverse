import React, { useEffect, useState } from 'react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileText,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  hubFiscalApi,
  type HubFiscalEligibilityPreviewResponse,
  type HubFiscalStatusResponse,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';

const ELIGIBILITY_LABELS: Record<
  'eligible' | 'requires_review' | 'blocked',
  { label: string; cls: string }
> = {
  eligible: { label: 'Elegível', cls: 'hub-fiscal__badge--ok' },
  requires_review: { label: 'Requer revisão', cls: 'hub-fiscal__badge--pending' },
  blocked: { label: 'Bloqueada', cls: 'hub-fiscal__badge--blocked' },
};

const HubFiscalOverviewPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<HubFiscalStatusResponse | null>(null);
  const [eligibility, setEligibility] =
    useState<HubFiscalEligibilityPreviewResponse | null>(null);

  useEffect(() => {
    let active = true;
    if (!clinicId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    Promise.all([
      hubFiscalApi.getStatus(clinicId),
      hubFiscalApi.getEligibilityPreview(clinicId),
    ])
      .then(([st, el]) => {
        if (!active) return;
        setStatus(st);
        setEligibility(el);
      })
      .catch((e: unknown) => {
        if (!active) return;
        setError((e as Error)?.message || 'Não foi possível carregar o status fiscal.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [clinicId]);

  if (loading) {
    return <HubLoading label="Carregando fundação fiscal..." />;
  }

  if (error) {
    return (
      <div className="hub-fiscal__page">
        <div className="hub-fiscal__error-box" role="alert">
          {error}
        </div>
      </div>
    );
  }

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Visão Geral Fiscal</h1>
          <p className="hub-fiscal__subtitle">
            Painel da fundação fiscal ({status?.authorization ?? 'DEV-FISCAL-001'}). Todos os
            contadores abaixo refletem o estado real do ambiente — nenhum documento fictício é
            exibido como autorizado.
          </p>
        </div>
      </div>

      <div className="hub-fiscal__metrics">
        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Emitentes configurados</div>
            <div className="hub-fiscal__metric-value">
              {status?.counters.emitters_configured ?? 0}
            </div>
            <div className="hub-fiscal__metric-sub">Add-on / incluso no plano — cobrança futura</div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <Building2 size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>

        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Documentos autorizados</div>
            <div className="hub-fiscal__metric-value">
              {status?.counters.documents_authorized ?? 0}
            </div>
            <div className="hub-fiscal__metric-sub">Homologação UI · produção bloqueada</div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <FileText size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>

        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Pendências abertas</div>
            <div className="hub-fiscal__metric-value">
              {status?.counters.pending_actions_open ?? 0}
            </div>
            <div className="hub-fiscal__metric-sub">Conciliação pronta para integração</div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <AlertTriangle size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>

        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Produção (tpAmb=1)</div>
            <div className="hub-fiscal__metric-value">Bloqueada</div>
            <div className="hub-fiscal__metric-sub">Gate 0 fechado · apenas leitura</div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <Lock size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>
      </div>

      <div className="hub-fiscal__grid">
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <ShieldCheck size={18} strokeWidth={1.8} aria-hidden />
            Gates e Controles Ativos
          </h2>
          <p className="hub-fiscal__card-desc">
            A ativação comercial exige aprovação integral do Gate 0, parecer contábil e homologação
            integrada de NFS-e + NFC-e em conjunto (DP-FISCAL-001).
          </p>
          <ul className="hub-fiscal__list">
            <li className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Gate 0 (PoCs 1, 2, 3 + Contábil + mTLS Linux)</p>
                <p className="hub-fiscal__list-item-sub">
                  PoC 1 aprovada em Produção Restrita; PoC 2, PoC 3 (DA-01), contábil e mTLS Linux pendentes.
                </p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--blocked">Fechado</span>
            </li>
            <li className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Migrations `195_+` e Cofre A1 (ADR-F03)</p>
                <p className="hub-fiscal__list-item-sub">
                  Migrations em development/preprod. Custódia real bloqueada até GO ADR-F03/KMS. Zero
                  certificados reais no vault. Comercial: add-on preparado, enforcement desligado.
                </p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--pending">Cofre sintético</span>
            </li>
            <li className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Modelo comercial (add-on)</p>
                <p className="hub-fiscal__list-item-sub">
                  Feature flag, entitlement, RBAC e autorização governamental são controles
                  independentes. Contratar o add-on não libera emissão em produção.
                  {status?.commercial
                    ? ` Enforcement: ${status.commercial.enforcement}.`
                    : ''}
                </p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--ok">addon_ready</span>
            </li>
            <li className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Frente Financeira Independente (G-03 P0)</p>
                <p className="hub-fiscal__list-item-sub">
                  Plano isolado de correção de mutações em recebíveis pagos sem alterar o Financeiro agora.
                </p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--pending">Frente separada</span>
            </li>
          </ul>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <CheckCircle2 size={18} strokeWidth={1.8} aria-hidden />
            Diagnóstico Preliminar de Unidades (G-04)
          </h2>
          <p className="hub-fiscal__card-desc">
            {eligibility?.note ??
              'Análise somente leitura de vínculo unidade → emitente e elegibilidade NFC-e.'}
          </p>
          {eligibility && eligibility.units.length > 0 ? (
            <ul className="hub-fiscal__list">
              {eligibility.units.map((u) => {
                const badge = ELIGIBILITY_LABELS[u.nfce_eligibility];
                return (
                  <li key={u.unit_id} className="hub-fiscal__list-item">
                    <div>
                      <p className="hub-fiscal__list-item-title">
                        {u.unit_name} {u.uf ? `· ${u.uf}` : ''}
                      </p>
                      <p className="hub-fiscal__list-item-sub">
                        {u.has_unit_cnpj
                          ? 'CNPJ preenchido na unidade (vínculo fiscal formal ainda não configurado).'
                          : 'Sem CNPJ próprio na unidade; fallback silencioso é proibido.'}
                      </p>
                    </div>
                    <span className={`hub-fiscal__badge ${badge.cls}`}>{badge.label}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="hub-fiscal__card-desc">Nenhuma unidade encontrada no escopo atual.</p>
          )}
        </section>
      </div>
    </div>
  );
};

export default HubFiscalOverviewPage;
