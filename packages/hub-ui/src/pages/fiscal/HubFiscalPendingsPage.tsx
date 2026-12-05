import React, { useEffect, useState } from 'react';
import { getStoredClinicId } from '@petimi/web-core';
import { AlertCircle, Scale } from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalCapabilitiesResponse,
  type HubFiscalOperationalPendingsResponse,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';

const HubFiscalPendingsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [loading, setLoading] = useState(true);
  const [caps, setCaps] = useState<HubFiscalCapabilitiesResponse | null>(null);
  const [ops, setOps] = useState<HubFiscalOperationalPendingsResponse | null>(null);

  useEffect(() => {
    let active = true;
    if (!clinicId) {
      setLoading(false);
      return;
    }
    Promise.all([
      hubFiscalApi.getCapabilities(clinicId),
      hubFiscalApi.listOperationalPendings(clinicId).catch((e: unknown) => {
        if (isHubFiscalApiUnavailable(e)) return null;
        throw e;
      }),
    ])
      .then(([c, o]) => {
        if (!active) return;
        setCaps(c);
        setOps(o);
      })
      .catch(() => {
        if (active) {
          setCaps(null);
          setOps(null);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clinicId]);

  if (loading) {
    return <HubLoading label="Carregando conciliação e pendências..." />;
  }

  const docs = ops?.documents ?? [];
  const jobs = ops?.outbox_jobs ?? [];
  const hasOps = docs.length > 0 || jobs.length > 0;

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Pendências Fiscais e Conciliação</h1>
          <p className="hub-fiscal__subtitle">
            UNKNOWN / falhas de outbox em homologação e decisões contábeis pendentes. Sem geração de
            obrigação via Caixa (Fatia 5 bloqueada).
          </p>
        </div>
      </div>

      {!hasOps ? (
        <div className="hub-fiscal__empty">
          <div className="hub-fiscal__empty-icon">
            <AlertCircle size={28} strokeWidth={1.7} aria-hidden />
          </div>
          <h2 className="hub-fiscal__empty-title">Nenhuma pendência operacional aberta</h2>
          <p className="hub-fiscal__empty-text">
            Documentos em unknown_outcome ou jobs de outbox com falha aparecerão aqui. A integração
            operacional (Caixa/Comanda) permanece bloqueada.
          </p>
        </div>
      ) : (
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">Pendências de homologação</h2>
          <ul className="hub-fiscal__list">
            {docs.map((d) => (
              <li key={String((d as { id?: string }).id)} className="hub-fiscal__list-item">
                <div>
                  <p className="hub-fiscal__list-item-title">
                    Doc {(d as { id?: string }).id?.slice(0, 8)} ·{' '}
                    {String((d as { legal_status?: string }).legal_status)} ·{' '}
                    {String((d as { transmission_status?: string }).transmission_status)}
                  </p>
                  <p className="hub-fiscal__list-item-sub">
                    event: {String((d as { event_status?: string }).event_status ?? 'none')}
                  </p>
                </div>
              </li>
            ))}
            {jobs.map((j) => (
              <li key={String((j as { id?: string }).id)} className="hub-fiscal__list-item">
                <div>
                  <p className="hub-fiscal__list-item-title">
                    Outbox {(j as { kind?: string }).kind} · {(j as { status?: string }).status}
                  </p>
                  <p className="hub-fiscal__list-item-sub">
                    {(j as { last_error_sanitized?: string }).last_error_sanitized ?? 'sem detalhe'}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {caps && caps.pending_accounting_decisions.length > 0 ? (
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Scale size={18} strokeWidth={1.8} aria-hidden />
            Regras Tributárias Aguardando Parecer Contábil
          </h2>
          <p className="hub-fiscal__card-desc">
            Nenhuma regra pendente é assumida como definitiva nos contratos da fundação.
          </p>
          <ul className="hub-fiscal__list">
            {caps.pending_accounting_decisions.map((item) => (
              <li key={item.code} className="hub-fiscal__list-item">
                <div>
                  <p className="hub-fiscal__list-item-title">{item.topic}</p>
                  <p className="hub-fiscal__list-item-sub">Referência: {item.code}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
};

export default HubFiscalPendingsPage;
