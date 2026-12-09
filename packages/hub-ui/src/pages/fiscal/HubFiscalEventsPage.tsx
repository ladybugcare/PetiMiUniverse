import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStoredClinicId } from '@petimi/web-core';
import { History } from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalTimelineItem,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';
import {
  fiscalDocumentNumberLabel,
  fiscalLegalStatusLabel,
  fiscalLegalStatusTone,
  fiscalModelLabel,
  formatFiscalDate,
} from './fiscalUiLabels';

type TimelineRow = {
  key: string;
  at: string;
  model: string;
  documentLabel: string;
  description: string;
  detail: string | null;
  result: string;
  resultTone: ReturnType<typeof fiscalLegalStatusTone>;
};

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
        else setError(e instanceof Error ? e.message : 'Não foi possível carregar os eventos.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clinicId]);

  const rows = useMemo<TimelineRow[]>(() => {
    const out: TimelineRow[] = [];
    for (const item of items) {
      const docLabel = fiscalDocumentNumberLabel({
        id: String(item.document_id),
        access_key: item.access_key,
        document_number: item.document_number,
        serie: item.serie,
      });
      const status = item.display_status ?? item.legal_status ?? '';
      for (const ev of item.events ?? []) {
        const at = ev.at ?? item.updated_at ?? item.created_at ?? '';
        out.push({
          key: `${item.document_id}-${ev.code}`,
          at,
          model: fiscalModelLabel(item.model),
          documentLabel: docLabel,
          description: ev.label,
          detail: ev.detail ?? null,
          result: item.display_label ?? fiscalLegalStatusLabel(status),
          resultTone: fiscalLegalStatusTone(status),
        });
      }
    }
    return out.sort((a, b) => {
      const ta = a.at ? new Date(a.at).getTime() : 0;
      const tb = b.at ? new Date(b.at).getTime() : 0;
      return tb - ta;
    });
  }, [items]);

  if (loading) return <HubLoading label="Carregando eventos fiscais…" />;

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
          Linha do tempo das autorizações, cancelamentos, substituições e resultados indefinidos
          registrados nos documentos.
        </p>
      </div>

      {error ? (
        <div className="hub-fiscal__error-box" role="alert">
          {error}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="hub-fiscal__empty">
          <div className="hub-fiscal__empty-icon">
            <History size={28} strokeWidth={1.7} aria-hidden />
          </div>
          <h2 className="hub-fiscal__empty-title">Nenhum evento registrado</h2>
          <p className="hub-fiscal__empty-text">
            Quando você emitir, consultar ou cancelar documentos em homologação, o histórico
            aparecerá aqui.
          </p>
          <Link to="/hub/fiscal/documentos" className="hub-fiscal__btn-primary">
            Ir para Documentos
          </Link>
        </div>
      ) : (
        <ol className="hub-fiscal__timeline">
          {rows.map((row) => (
            <li key={row.key} className="hub-fiscal__timeline-item">
              <div className="hub-fiscal__timeline-dot" aria-hidden />
              <div className="hub-fiscal__timeline-body">
                <div className="hub-fiscal__timeline-meta">
                  <time dateTime={row.at || undefined}>{formatFiscalDate(row.at)}</time>
                  <span>{row.model}</span>
                  <span>{row.documentLabel}</span>
                </div>
                <p className="hub-fiscal__timeline-desc">{row.description}</p>
                {row.detail ? <p className="hub-fiscal__list-item-sub">{row.detail}</p> : null}
                <span className={`hub-fiscal__badge hub-fiscal__badge--${row.resultTone}`}>
                  {row.result}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};

export default HubFiscalEventsPage;
