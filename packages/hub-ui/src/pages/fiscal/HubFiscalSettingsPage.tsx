import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, KeyRound, Layers, ListOrdered, Settings2 } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalEmitter,
  type HubFiscalStatusResponse,
  type HubFiscalTaxCoverageResponse,
} from '../../api/hubFiscalApi';
import HubFiscalDiagnosticPanel from './HubFiscalDiagnosticPanel';
import { formatFiscalCnpj } from './fiscalUiLabels';

const HubFiscalSettingsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [status, setStatus] = useState<HubFiscalStatusResponse | null>(null);
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [emittersUnavailable, setEmittersUnavailable] = useState(false);
  const [coverage, setCoverage] = useState<HubFiscalTaxCoverageResponse | null>(null);
  const [coverageError, setCoverageError] = useState<string | null>(null);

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
    hubFiscalApi
      .listEmitters(clinicId)
      .then((res) => {
        if (!cancelled) {
          setEmitters(res.emitters ?? []);
          setEmittersUnavailable(false);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        if (isHubFiscalApiUnavailable(e)) {
          setEmitters([]);
          setEmittersUnavailable(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId]);

  useEffect(() => {
    let cancelled = false;
    if (!clinicId || emitters.length === 0) {
      setCoverage(null);
      return undefined;
    }
    const emitterId = emitters[0]!.id;
    hubFiscalApi
      .getTaxCoverage(clinicId, emitterId)
      .then((res) => {
        if (!cancelled) {
          setCoverage(res);
          setCoverageError(null);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setCoverage(null);
        setCoverageError(e instanceof Error ? e.message : 'Cobertura indisponível.');
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, emitters]);

  const vaultApproved = status?.governance_gates.certificate_vault_approved ?? false;
  const svcReady =
    (coverage?.services.ready_specific ?? 0) + (coverage?.services.ready_inherited ?? 0);

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
          Organize emitentes, unidades, perfis tributários, séries e certificados. Itens ainda não
          disponíveis mostram o motivo real — sem simular funcionamento.
        </p>
      </div>

      <div className="hub-fiscal__grid">
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Building2 size={18} strokeWidth={1.8} aria-hidden />
            Emitentes e unidades
          </h2>
          <p className="hub-fiscal__card-desc">
            Cadastro do CNPJ emitente e vínculo com as unidades da clínica. Gerencie o fluxo guiado
            no onboarding.
          </p>
          {emittersUnavailable ? (
            <span className="hub-fiscal__badge hub-fiscal__badge--pending">
              Serviço indisponível neste ambiente
            </span>
          ) : emitters.length === 0 ? (
            <p className="hub-fiscal__list-item-sub">Nenhum emitente cadastrado ainda.</p>
          ) : (
            <ul className="hub-fiscal__list">
              {emitters.slice(0, 5).map((em) => (
                <li key={em.id} className="hub-fiscal__list-item">
                  <div>
                    <p className="hub-fiscal__list-item-title">{em.legal_name}</p>
                    <p className="hub-fiscal__list-item-sub">
                      {formatFiscalCnpj(em.cnpj)} ·{' '}
                      {em.homologation_ready ? 'Pronto para homologação' : 'Em configuração'}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Link to="/hub/fiscal/onboarding" className="hub-fiscal__link">
            Abrir configuração guiada
          </Link>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Layers size={18} strokeWidth={1.8} aria-hidden />
            Perfis tributários e cobertura
          </h2>
          <p className="hub-fiscal__card-desc">
            Herança por grupo + emitente (G-02): serviço específico, padrão do grupo ou adiamento
            explícito. Sem códigos inventados. Fatia 5 permanece bloqueada.
          </p>
          {coverageError ? (
            <p className="hub-fiscal__config-hint" role="status">
              {coverageError}
            </p>
          ) : coverage ? (
            <ul className="hub-fiscal__list">
              <li className="hub-fiscal__list-item">
                <div>
                  <p className="hub-fiscal__list-item-title">Serviços</p>
                  <p className="hub-fiscal__list-item-sub">
                    {svcReady}/{coverage.services.total} prontos (
                    {coverage.services.ready_specific} específicos ·{' '}
                    {coverage.services.ready_inherited} herdados) · {coverage.services.deferred}{' '}
                    adiados · {coverage.services.pending} pendentes · {coverage.services.invalid}{' '}
                    inválidos
                  </p>
                </div>
              </li>
              <li className="hub-fiscal__list-item">
                <div>
                  <p className="hub-fiscal__list-item-title">Produtos</p>
                  <p className="hub-fiscal__list-item-sub">
                    {coverage.products.ready}/{coverage.products.total} prontos ·{' '}
                    {coverage.products.deferred} adiados · {coverage.products.pending} pendentes ·{' '}
                    {coverage.products.invalid} inválidos
                  </p>
                </div>
              </li>
            </ul>
          ) : emitters.length === 0 ? (
            <p className="hub-fiscal__list-item-sub">Cadastre um emitente para ver a cobertura.</p>
          ) : (
            <p className="hub-fiscal__muted-note">Carregando cobertura…</p>
          )}
          <Link to="/hub/fiscal/perfis" className="hub-fiscal__link">
            Abrir perfis e vínculos
          </Link>
          <span className="hub-fiscal__badge hub-fiscal__badge--pending">
            Homologação não substitui parecer contábil de produção
          </span>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <ListOrdered size={18} strokeWidth={1.8} aria-hidden />
            Séries e numeração
          </h2>
          <p className="hub-fiscal__card-desc">
            A gestão dedicada de séries e numeração ainda não está disponível na interface. Na
            homologação atual, a numeração é reservada automaticamente na emissão.
          </p>
          <span className="hub-fiscal__badge hub-fiscal__badge--pending">
            Indisponível na interface
          </span>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <KeyRound size={18} strokeWidth={1.8} aria-hidden />
            Certificados digitais
          </h2>
          <p className="hub-fiscal__card-desc">
            {vaultApproved
              ? 'Custódia de certificados habilitada.'
              : 'A custódia definitiva de certificados ainda não está disponível. Não há upload de certificado ou senha pela interface. Em homologação, o certificado é configurado pela equipe PetMi no servidor. Download de chave privada é permanentemente proibido.'}
          </p>
          <span className="hub-fiscal__badge hub-fiscal__badge--blocked">
            {vaultApproved ? 'Custódia ativa' : 'Custódia real bloqueada'}
          </span>
        </section>
      </div>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <Settings2 size={18} strokeWidth={1.8} aria-hidden />
          Ambiente e produção
        </h2>
        <ul className="hub-fiscal__list">
          <li className="hub-fiscal__list-item">
            <div>
              <p className="hub-fiscal__list-item-title">Ambiente atual</p>
              <p className="hub-fiscal__list-item-sub">Homologação — documentos sem valor fiscal</p>
            </div>
            <span className="hub-fiscal__badge hub-fiscal__badge--pending">Homologação</span>
          </li>
          <li className="hub-fiscal__list-item">
            <div>
              <p className="hub-fiscal__list-item-title">Emissão em produção</p>
              <p className="hub-fiscal__list-item-sub">
                Permanecerá desabilitada até as liberações de segurança e homologação estarem
                concluídas. Contratar o Fiscal não libera produção automaticamente.
              </p>
            </div>
            <span className="hub-fiscal__badge hub-fiscal__badge--blocked">Desabilitada</span>
          </li>
        </ul>
      </section>

      <HubFiscalDiagnosticPanel status={status} />
    </div>
  );
};

export default HubFiscalSettingsPage;
