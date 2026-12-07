import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStoredClinicId } from '@petimi/web-core';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileText,
  Lock,
  Settings2,
  Upload,
} from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalDocument,
  type HubFiscalEligibilityPreviewResponse,
  type HubFiscalEmitter,
  type HubFiscalStatusResponse,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';
import HubFiscalDiagnosticPanel from './HubFiscalDiagnosticPanel';
import { fiscalEligibilityLabel } from './fiscalUiLabels';

function normalizeDoc(raw: HubFiscalDocument): HubFiscalDocument {
  return {
    ...raw,
    status: raw.legal_status ?? raw.status ?? 'draft',
    model: raw.model ?? 'nfse',
    environment: raw.environment ?? 'homologation',
  };
}

const HubFiscalOverviewPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<HubFiscalStatusResponse | null>(null);
  const [eligibility, setEligibility] =
    useState<HubFiscalEligibilityPreviewResponse | null>(null);
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [documents, setDocuments] = useState<HubFiscalDocument[]>([]);
  const [pendingOpsCount, setPendingOpsCount] = useState(0);
  const [accountingPendingCount, setAccountingPendingCount] = useState(0);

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
      hubFiscalApi.getCapabilities(clinicId).catch(() => null),
      hubFiscalApi.listEmitters(clinicId).catch((e) => {
        if (isHubFiscalApiUnavailable(e)) return { emitters: [] as HubFiscalEmitter[] };
        throw e;
      }),
      hubFiscalApi.listDocuments(clinicId).catch((e) => {
        if (isHubFiscalApiUnavailable(e)) return { documents: [] as HubFiscalDocument[] };
        throw e;
      }),
      hubFiscalApi.listOperationalPendings(clinicId).catch((e) => {
        if (isHubFiscalApiUnavailable(e)) return { documents: [], outbox_jobs: [] };
        throw e;
      }),
    ])
      .then(([st, el, caps, em, docs, ops]) => {
        if (!active) return;
        setStatus(st);
        setEligibility(el);
        setEmitters(em.emitters ?? []);
        setDocuments((docs.documents ?? []).map(normalizeDoc));
        setPendingOpsCount((ops?.documents?.length ?? 0) + (ops?.outbox_jobs?.length ?? 0));
        setAccountingPendingCount(caps?.pending_accounting_decisions?.length ?? 0);
      })
      .catch((e: unknown) => {
        if (!active) return;
        setError((e as Error)?.message || 'Não foi possível carregar a visão geral fiscal.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [clinicId]);

  const metrics = useMemo(() => {
    const authorized = documents.filter((d) => d.status === 'authorized').length;
    const readyEmitters = emitters.filter((e) => e.homologation_ready).length;
    const linkedUnits = emitters.reduce((acc, e) => acc + (e.unit_links?.length ?? 0), 0);
    const pendingTotal = pendingOpsCount + accountingPendingCount;
    return {
      emitters: emitters.length,
      readyEmitters,
      linkedUnits,
      authorized,
      documents: documents.length,
      pendingTotal,
    };
  }, [documents, emitters, pendingOpsCount, accountingPendingCount]);

  if (loading) {
    return <HubLoading label="Carregando visão geral fiscal…" />;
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
        <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
          Acompanhe documentos emitidos, situação dos emitentes e o que ainda falta configurar para
          usar o Fiscal com segurança.
        </p>
        <div className="hub-fiscal__header-actions">
          <Link to="/hub/fiscal/documentos" className="hub-fiscal__btn-primary">
            <FileText size={16} aria-hidden />
            Ver documentos
          </Link>
          <Link to="/hub/fiscal/onboarding" className="hub-fiscal__btn-secondary">
            Configurar emitente
          </Link>
        </div>
      </div>

      <div className="hub-fiscal__metrics">
        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Emitentes</div>
            <div className="hub-fiscal__metric-value">{metrics.emitters}</div>
            <div className="hub-fiscal__metric-sub">
              {metrics.readyEmitters} prontos para homologação · {metrics.linkedUnits} vínculo(s) com
              unidade
            </div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <Building2 size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>

        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Documentos autorizados</div>
            <div className="hub-fiscal__metric-value">{metrics.authorized}</div>
            <div className="hub-fiscal__metric-sub">
              {metrics.documents} documento(s) registrados neste ambiente
            </div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <FileText size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>

        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Pendências</div>
            <div className="hub-fiscal__metric-value">{metrics.pendingTotal}</div>
            <div className="hub-fiscal__metric-sub">
              {pendingOpsCount} operacional(is) · {accountingPendingCount} da contabilidade
            </div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <AlertTriangle size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>

        <div className="hub-fiscal__metric-card">
          <div>
            <div className="hub-fiscal__metric-label">Produção</div>
            <div className="hub-fiscal__metric-value">Desabilitada</div>
            <div className="hub-fiscal__metric-sub">Somente homologação e simulação</div>
          </div>
          <div className="hub-fiscal__metric-icon">
            <Lock size={20} strokeWidth={1.8} aria-hidden />
          </div>
        </div>
      </div>

      <div className="hub-fiscal__grid">
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <CheckCircle2 size={18} strokeWidth={1.8} aria-hidden />
            Situação dos estabelecimentos
          </h2>
          <p className="hub-fiscal__card-desc">
            Elegibilidade para NFC-e com base no cadastro das unidades. Cada unidade precisa de vínculo
            explícito com um emitente — não há uso automático da unidade principal.
          </p>
          {eligibility && eligibility.units.length > 0 ? (
            <ul className="hub-fiscal__list">
              {eligibility.units.map((u) => {
                const badge = fiscalEligibilityLabel(u.nfce_eligibility);
                return (
                  <li key={u.unit_id} className="hub-fiscal__list-item">
                    <div>
                      <p className="hub-fiscal__list-item-title">
                        {u.unit_name}
                        {u.uf ? ` · ${u.uf}` : ''}
                      </p>
                      <p className="hub-fiscal__list-item-sub">
                        {u.has_unit_cnpj
                          ? 'CNPJ informado na unidade. Confirme o vínculo fiscal no onboarding.'
                          : 'Sem CNPJ próprio na unidade. Complete o cadastro antes de emitir NFC-e.'}
                      </p>
                    </div>
                    <span className={`hub-fiscal__badge hub-fiscal__badge--${badge.tone}`}>
                      {badge.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="hub-fiscal__card-desc">Nenhuma unidade encontrada para esta clínica.</p>
          )}
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Settings2 size={18} strokeWidth={1.8} aria-hidden />
            Configuração fiscal
          </h2>
          <ul className="hub-fiscal__list">
            <li className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Ambiente atual</p>
                <p className="hub-fiscal__list-item-sub">Homologação — sem valor fiscal</p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--pending">Homologação</span>
            </li>
            <li className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Certificados digitais</p>
                <p className="hub-fiscal__list-item-sub">
                  A custódia definitiva de certificados ainda não está disponível. Em homologação, o
                  certificado é gerenciado pela equipe PetMi no servidor.
                </p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--blocked">Indisponível</span>
            </li>
            <li className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">Integração com Caixa e Comanda</p>
                <p className="hub-fiscal__list-item-sub">
                  A emissão automática a partir do financeiro ainda não está liberada. Use a emissão
                  manual em Documentos.
                </p>
              </div>
              <span className="hub-fiscal__badge hub-fiscal__badge--blocked">Bloqueada</span>
            </li>
          </ul>
        </section>
      </div>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">Ações rápidas</h2>
        <div className="hub-fiscal__quick-actions">
          <Link to="/hub/fiscal/documentos" className="hub-fiscal__quick-action">
            <FileText size={18} aria-hidden />
            <span>
              <strong>Documentos fiscais</strong>
              <small>Listar, consultar e baixar XMLs</small>
            </span>
          </Link>
          <Link to="/hub/fiscal/onboarding" className="hub-fiscal__quick-action">
            <Building2 size={18} aria-hidden />
            <span>
              <strong>Configurar emitente</strong>
              <small>Cadastro guiado por estabelecimento</small>
            </span>
          </Link>
          <Link to="/hub/fiscal/pendencias" className="hub-fiscal__quick-action">
            <AlertTriangle size={18} aria-hidden />
            <span>
              <strong>Resolver pendências</strong>
              <small>
                {metrics.pendingTotal > 0
                  ? `${metrics.pendingTotal} item(ns) para revisar`
                  : 'Nenhuma pendência aberta'}
              </small>
            </span>
          </Link>
          <Link to="/hub/fiscal/exportacao" className="hub-fiscal__quick-action">
            <Upload size={18} aria-hidden />
            <span>
              <strong>Exportação contábil</strong>
              <small>Baixar pacote de documentos da homologação</small>
            </span>
          </Link>
        </div>
      </section>

      <HubFiscalDiagnosticPanel status={status} />
    </div>
  );
};

export default HubFiscalOverviewPage;
