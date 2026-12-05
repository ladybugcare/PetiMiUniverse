import React, { useEffect, useState } from 'react';
import { getStoredClinicId } from '@petimi/web-core';
import { History } from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalTimelineItem,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';

const HubFiscalEventsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<HubFiscalTimelineItem[]>([]);

  useEffect(() => {
    let active = true;
    if (!clinicId) {
      setLoading(false);
      return;
    }
    hubFiscalApi
      .listEvents(clinicId)
      .then((res) => {
        if (active) setItems(res.items ?? []);
      })
      .catch((e: unknown) => {
        if (!active) return;
        if (isHubFiscalApiUnavailable(e)) setItems([]);
        else setError(e instanceof Error ? e.message : 'Falha ao carregar eventos.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clinicId]);

  if (loading) return <HubLoading label="Carregando eventos fiscais..." />;

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Eventos Fiscais</h1>
          <p className="hub-fiscal__subtitle">
            Timeline somente leitura a partir dos documentos persistidos (autorização, UNKNOWN,
            cancelamento, substituição). Sem integração operacional (Fatia 5 bloqueada).
          </p>
        </div>
      </div>

      {error ? (
        <div className="hub-fiscal__error-box" role="alert">
          {error}
        </div>
      ) : null}

      {items.length === 0 ? (
        <div className="hub-fiscal__empty">
          <div className="hub-fiscal__empty-icon">
            <History size={28} strokeWidth={1.7} aria-hidden />
          </div>
          <h2 className="hub-fiscal__empty-title">Nenhum evento registrado</h2>
          <p className="hub-fiscal__empty-text">
            Emita ou recupere NFS-e de homologação em Documentos para popular esta timeline.
          </p>
        </div>
      ) : (
        <ul className="hub-fiscal__list">
          {items.map((item) => (
            <li key={String(item.document_id)} className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">
                  {String(item.model ?? '').toUpperCase()} · {String(item.legal_status)}
                  {item.transmission_status === 'unknown_outcome' ? ' · UNKNOWN' : ''}
                </p>
                <p className="hub-fiscal__list-item-sub">
                  {(item.events ?? []).map((e) => e.label).join(' · ') || 'Sem eventos derivados'}
                </p>
                <p className="hub-fiscal__list-item-sub">
                  {item.access_key
                    ? `Chave ${String(item.access_key).slice(0, 20)}…`
                    : String(item.document_id)}
                  {item.updated_at ? ` · ${String(item.updated_at)}` : ''}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default HubFiscalEventsPage;
