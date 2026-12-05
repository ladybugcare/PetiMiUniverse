import React, { useEffect, useState } from 'react';
import { getStoredClinicId } from '@petimi/web-core';
import { AlertCircle, Scale } from 'lucide-react';
import {
  hubFiscalApi,
  type HubFiscalCapabilitiesResponse,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';

const HubFiscalPendingsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [loading, setLoading] = useState(true);
  const [caps, setCaps] = useState<HubFiscalCapabilitiesResponse | null>(null);

  useEffect(() => {
    let active = true;
    if (!clinicId) {
      setLoading(false);
      return;
    }
    hubFiscalApi
      .getCapabilities(clinicId)
      .then((data) => {
        if (active) setCaps(data);
      })
      .catch(() => {
        if (active) setCaps(null);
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

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Pendências Fiscais e Conciliação</h1>
          <p className="hub-fiscal__subtitle">
            Itens sem perfil fiscal, classificações ambíguas, devoluções que exigem NF-e 55 externa
            (POP-01 a POP-11) e resultados desconhecidos em acompanhamento.
          </p>
        </div>
      </div>

      <div className="hub-fiscal__empty">
        <div className="hub-fiscal__empty-icon">
          <AlertCircle size={28} strokeWidth={1.7} aria-hidden />
        </div>
        <h2 className="hub-fiscal__empty-title">Nenhuma pendência operacional aberta</h2>
        <p className="hub-fiscal__empty-text">
          Nenhuma obrigação fiscal foi gerada nesta etapa. Quando a integração operacional for
          autorizada, qualquer item ambíguo ou sem perfil abrirá uma pendência rastreável aqui sem
          bloquear o Caixa ou o Financeiro.
        </p>
      </div>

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
                <span className="hub-fiscal__badge hub-fiscal__badge--pending">
                  Não aprovada · Pendente contábil
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
};

export default HubFiscalPendingsPage;
