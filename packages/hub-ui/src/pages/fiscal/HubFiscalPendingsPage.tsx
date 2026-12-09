import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStoredClinicId } from '@petimi/web-core';
import { AlertCircle, Scale } from 'lucide-react';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalCapabilitiesResponse,
  type HubFiscalOperationalPendingsResponse,
  type HubFiscalPendingAction,
} from '../../api/hubFiscalApi';
import { HubLoading } from '../../components/HubLoading';
import {
  fiscalAccountingDecisionCopy,
  fiscalDocumentNumberLabel,
  fiscalModelLabel,
  formatFiscalCents,
  formatFiscalDate,
} from './fiscalUiLabels';

const ACTION_COPY: Record<HubFiscalPendingAction, string> = {
  consult_sefin: 'Em Documentos, use "Consultar situação" ou "Recuperar resultado". Nada é reenviado sem consultar a SEFIN antes.',
  retry: 'Em Documentos, use "Recuperar resultado": a retomada consulta a SEFIN e reaproveita a mesma DPS.',
  recover_event: 'Recupere o XML original do evento na SEFIN antes de gerar a DANFSe.',
  reconcile: 'Registro antigo: confira na SEFIN e trate com o time fiscal. O histórico não é alterado automaticamente.',
  review_rejection: 'Revise o motivo da rejeição e emita um novo pedido com os dados corrigidos.',
  wait: 'O envio está em andamento. Atualize em alguns instantes.',
};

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

  const docs = ops?.documents ?? [];
  const hasOps = docs.length > 0;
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
          Documentos que exigem ação: resultado não confirmado, envio interrompido, evento sem XML
          original ou registro antigo pendente de conciliação. A emissão automática a partir do
          Caixa ainda não está disponível.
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
              <li key={d.document_id} className="hub-fiscal__list-item hub-fiscal__list-item--stack">
                <div>
                  <p className="hub-fiscal__list-item-title">
                    {fiscalModelLabel(d.model)} ·{' '}
                    {fiscalDocumentNumberLabel({
                      id: d.document_id,
                      document_number: d.document_number,
                      serie: d.serie,
                    })}{' '}
                    · {formatFiscalCents(d.total_net_cents)}
                  </p>
                  <p className="hub-fiscal__list-item-sub">{d.reason}</p>
                  {d.detail ? <p className="hub-fiscal__list-item-sub">Retorno: {d.detail}</p> : null}
                  <p className="hub-fiscal__list-item-sub">
                    Situação: {d.display_label}
                    {d.updated_at ? ` · ${formatFiscalDate(d.updated_at)}` : ''}
                  </p>
                  <p className="hub-fiscal__pending-next">Próximo passo: {ACTION_COPY[d.action]}</p>
                </div>
                <div className="hub-fiscal__row-actions">
                  <Link to="/hub/fiscal/documentos" className="hub-fiscal__btn-secondary">
                    Abrir em Documentos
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
