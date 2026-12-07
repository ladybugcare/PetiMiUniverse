import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStoredClinicId } from '@petimi/web-core';
import { AlertCircle, Scale } from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalCapabilitiesResponse,
  type HubFiscalOperationalPendingsResponse,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';
import {
  fiscalAccountingDecisionCopy,
  fiscalDocumentNumberLabel,
  fiscalEventCodeLabel,
  fiscalLegalStatusLabel,
  fiscalModelLabel,
  formatFiscalDate,
} from './fiscalUiLabels';

type OpDoc = {
  id?: string;
  model?: string;
  legal_status?: string;
  transmission_status?: string;
  event_status?: string;
  access_key?: string;
  document_number?: string;
  serie?: string;
  updated_at?: string;
};

type OpJob = {
  id?: string;
  kind?: string;
  status?: string;
  document_id?: string;
  last_error_sanitized?: string;
  updated_at?: string;
};

function jobKindLabel(kind?: string): string {
  switch (kind) {
    case 'transmit_document':
      return 'Transmissão do documento';
    case 'recover_unknown':
      return 'Recuperação de resultado indefinido';
    case 'transmit_event':
      return 'Transmissão de evento';
    case 'sync_contingency':
      return 'Sincronização de contingência';
    case 'deliver_customer_artifact':
      return 'Entrega de artefato ao cliente';
    default:
      return kind || 'Tarefa automática';
  }
}

function jobStatusLabel(status?: string): string {
  switch (status) {
    case 'failed_transient':
      return 'Falha temporária';
    case 'failed_permanent':
      return 'Falha permanente';
    case 'pending':
      return 'Aguardando processamento';
    default:
      return status || '—';
  }
}

function operationalWhatHappened(doc: OpDoc): string {
  if (doc.transmission_status === 'unknown_outcome') {
    return 'A transmissão ficou com resultado indefinido. Consulte ou recupere a situação em Documentos.';
  }
  if (doc.event_status === 'cancel_unknown') {
    return 'O cancelamento ficou com resultado indefinido. Recupere a situação antes de tentar de novo.';
  }
  if (doc.event_status === 'substitute_unknown') {
    return 'A substituição ficou com resultado indefinido. Recupere a situação do documento.';
  }
  if (doc.legal_status === 'draft') {
    return 'O documento ainda está em rascunho e não foi concluído.';
  }
  return 'Há uma pendência operacional neste documento.';
}

const HubFiscalPendingsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [loading, setLoading] = useState(true);
  const [caps, setCaps] = useState<HubFiscalCapabilitiesResponse | null>(null);
  const [ops, setOps] = useState<HubFiscalOperationalPendingsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      .catch((e: unknown) => {
        if (!active) return;
        setError(e instanceof Error ? e.message : 'Não foi possível carregar as pendências.');
        setCaps(null);
        setOps(null);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clinicId]);

  if (loading) {
    return <HubLoading label="Carregando pendências…" />;
  }

  const docs = (ops?.documents ?? []) as OpDoc[];
  const jobs = (ops?.outbox_jobs ?? []) as OpJob[];
  const hasOps = docs.length > 0 || jobs.length > 0;
  const accounting = caps?.pending_accounting_decisions ?? [];

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
          Problemas operacionais que você pode tratar agora, e decisões que dependem do parecer
          contábil antes de virarem regra definitiva.
        </p>
      </div>

      {error ? (
        <div className="hub-fiscal__error-box" role="alert">
          {error}
        </div>
      ) : null}

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <AlertCircle size={18} strokeWidth={1.8} aria-hidden />
          Problemas operacionais
        </h2>
        <p className="hub-fiscal__card-desc">
          Documentos com resultado indefinido ou tarefas automáticas que falharam. A emissão
          automática a partir do Caixa ainda não está disponível.
        </p>

        {!hasOps ? (
          <div className="hub-fiscal__empty hub-fiscal__empty--compact">
            <h3 className="hub-fiscal__empty-title">Nenhuma pendência operacional</h3>
            <p className="hub-fiscal__empty-text">
              Quando um envio ficar sem resposta clara ou uma tarefa automática falhar, o item
              aparecerá aqui com as ações sugeridas.
            </p>
          </div>
        ) : (
          <ul className="hub-fiscal__list">
            {docs.map((d) => (
              <li key={String(d.id)} className="hub-fiscal__list-item hub-fiscal__list-item--stack">
                <div>
                  <p className="hub-fiscal__list-item-title">
                    {fiscalModelLabel(d.model)} ·{' '}
                    {fiscalDocumentNumberLabel({
                      id: d.id,
                      access_key: d.access_key,
                      document_number: d.document_number,
                      serie: d.serie,
                    })}
                  </p>
                  <p className="hub-fiscal__list-item-sub">{operationalWhatHappened(d)}</p>
                  <p className="hub-fiscal__list-item-sub">
                    Situação: {fiscalLegalStatusLabel(d.legal_status)}
                    {d.event_status && d.event_status !== 'none'
                      ? ` · ${fiscalEventCodeLabel(d.event_status)}`
                      : ''}
                    {d.updated_at ? ` · ${formatFiscalDate(d.updated_at)}` : ''}
                  </p>
                </div>
                <div className="hub-fiscal__row-actions">
                  <Link to="/hub/fiscal/documentos" className="hub-fiscal__btn-secondary">
                    Abrir em Documentos
                  </Link>
                </div>
              </li>
            ))}
            {jobs.map((j) => (
              <li key={String(j.id)} className="hub-fiscal__list-item hub-fiscal__list-item--stack">
                <div>
                  <p className="hub-fiscal__list-item-title">{jobKindLabel(j.kind)}</p>
                  <p className="hub-fiscal__list-item-sub">
                    {j.last_error_sanitized ||
                      'A tarefa automática ainda não concluiu ou falhou. Tente recuperar o documento correspondente.'}
                  </p>
                  <p className="hub-fiscal__list-item-sub">
                    Status: {jobStatusLabel(j.status)}
                    {j.document_id ? ` · Doc. ${j.document_id.slice(0, 8)}` : ''}
                    {j.updated_at ? ` · ${formatFiscalDate(j.updated_at)}` : ''}
                  </p>
                </div>
                <div className="hub-fiscal__row-actions">
                  <Link to="/hub/fiscal/documentos" className="hub-fiscal__btn-secondary">
                    Ver documentos
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <Scale size={18} strokeWidth={1.8} aria-hidden />
          Dependências da contabilidade
        </h2>
        <p className="hub-fiscal__card-desc">
          Estes itens não podem ser resolvidos só pela operação da clínica. Aguarde o parecer do
          contador responsável antes de tratar as regras como definitivas.
        </p>
        {accounting.length === 0 ? (
          <p className="hub-fiscal__list-item-sub">Nenhuma decisão contábil pendente no momento.</p>
        ) : (
          <ul className="hub-fiscal__list">
            {accounting.map((item) => {
              const copy = fiscalAccountingDecisionCopy(item.code, item.topic);
              return (
                <li key={item.code} className="hub-fiscal__list-item hub-fiscal__list-item--stack">
                  <div className="hub-fiscal__pending-accounting-head">
                    <div>
                      <p className="hub-fiscal__list-item-title">{copy.title}</p>
                      <p className="hub-fiscal__list-item-sub">{copy.howResolved}</p>
                    </div>
                    <span className="hub-fiscal__badge hub-fiscal__badge--pending">
                      Aguardando contador
                    </span>
                  </div>
                  <p className="hub-fiscal__pending-next">
                    Próximo passo: envie o tema ao contador da clínica. Depois do parecer, a equipe
                    PetMi aplica a regra no Fiscal — sem ação operacional sua até lá.
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
};

export default HubFiscalPendingsPage;
