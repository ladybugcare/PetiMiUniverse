import React from 'react';
import {
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Coins,
  Loader2,
  Pencil,
  SendHorizonal,
  UserCheck,
} from 'lucide-react';
import {
  caixaCarryoverConferenceLabel,
  caixaCarryoverNeedsConference,
  formatCaixaCarryoverHint,
  formatCaixaCarryoverSummary,
  resolveCaixaCarryoverConferenceKind,
  summarizeCaixaCarryover,
} from './hubComandaEditUtils';
import { ClientesPagination } from '../clientes/ClientesPagination';
import { formatComandaListTitle, formatComandaOriginLabel } from './comandaListPreview';

function formatBrl(n: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
}

export type CaixaCarryoverSectionProps = {
  comandas: Array<Record<string, unknown>>;
  paged: Array<Record<string, unknown>>;
  open: boolean;
  onToggle: () => void;
  canCreateReceivable: boolean;
  readyCount: number;
  handoffReadyBusy: boolean;
  dayBoardBusy: boolean;
  sendingComandaId: string | null;
  page: number;
  pageSize: number;
  onHandoffReady: () => void;
  onConference: (comanda: Record<string, unknown>) => void;
  onSendToFinanceiro: (comandaId: string) => void;
  onEdit: (comandaId: string) => void;
  onCharge: (comandaId: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
};

export const CaixaCarryoverSection: React.FC<CaixaCarryoverSectionProps> = ({
  comandas,
  paged,
  open,
  onToggle,
  canCreateReceivable,
  readyCount,
  handoffReadyBusy,
  dayBoardBusy,
  sendingComandaId,
  page,
  pageSize,
  onHandoffReady,
  onConference,
  onSendToFinanceiro,
  onEdit,
  onCharge,
  onPageChange,
  onPageSizeChange,
}) => {
  const summary = summarizeCaixaCarryover(comandas);
  const hasConferenceBlock = summary.operationalIncomplete + summary.originCancelled > 0;
  const sectionClass = hasConferenceBlock
    ? 'hub-caixa-page__carryover hub-caixa-page__carryover--alert'
    : 'hub-caixa-page__carryover';

  return (
    <div className={sectionClass}>
      <div className="hub-caixa-conference__head">
        <button
          type="button"
          className="hub-caixa-conference__toggle"
          aria-expanded={open}
          aria-controls="hub-caixa-conference-list"
          onClick={onToggle}
        >
          {open ? (
            <ChevronUp size={16} strokeWidth={2} aria-hidden />
          ) : (
            <ChevronDown size={16} strokeWidth={2} aria-hidden />
          )}
          <span>
            <span className="hub-caixa-conference__title">
              Pendências fora do painel ({comandas.length})
            </span>
            <span className="hub-caixa-conference__hint">
              {open ? formatCaixaCarryoverHint(summary) : formatCaixaCarryoverSummary(summary)}
            </span>
          </span>
        </button>
        {canCreateReceivable && readyCount > 0 ? (
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
            disabled={handoffReadyBusy || dayBoardBusy}
            onClick={onHandoffReady}
          >
            <SendHorizonal size={14} strokeWidth={2} aria-hidden />
            Enviar prontos ao financeiro ({readyCount})
          </button>
        ) : null}
      </div>
      {open ? (
        <>
          <div
            id="hub-caixa-conference-list"
            className="hub-clientes__table-wrap hub-caixa-conference__table-wrap"
          >
            <table className="hub-clientes__table hub-caixa-conference-table">
              <thead>
                <tr>
                  <th>Tutor / Pet</th>
                  <th>Situação</th>
                  <th className="hub-finance-page__th-num">A receber</th>
                  <th className="hub-clientes__th-actions">Ações</th>
                </tr>
              </thead>
              <tbody>
                {paged.map((c) => {
                  const guardian = c.guardian as { full_name?: string } | null;
                  const pet = c.pet as { name?: string } | null;
                  const tutorPet =
                    [guardian?.full_name, pet?.name].filter(Boolean).join(' / ') || '—';
                  const servicesTitle = formatComandaListTitle(c);
                  const originLabel = formatComandaOriginLabel(c.origin_type);
                  const kind = resolveCaixaCarryoverConferenceKind(c);
                  const amount = Number(c.balance_due ?? c.total_amount ?? 0);
                  const openedLabel = c.opened_at
                    ? new Date(String(c.opened_at)).toLocaleDateString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                      })
                    : null;
                  const meta = [servicesTitle, originLabel, openedLabel].filter(Boolean).join(' · ');
                  const badgeClass =
                    kind === 'ready'
                      ? 'hub-dayboard__badge hub-dayboard__badge--open'
                      : kind === 'needs_executor'
                        ? 'hub-dayboard__badge hub-dayboard__badge--warn'
                        : kind === 'origin_cancelled'
                          ? 'hub-dayboard__badge hub-dayboard__badge--cancelled'
                          : 'hub-dayboard__badge hub-dayboard__badge--pending';
                  const needsConference = caixaCarryoverNeedsConference(kind);
                  const conferenceLabel =
                    kind === 'origin_cancelled' ? 'Conferir cancelamento' : 'Conferir operação';
                  return (
                    <tr
                      key={String(c.id)}
                      onClick={() => {
                        if (needsConference) onConference(c);
                      }}
                    >
                      <td>
                        <div className="hub-caixa-conference__who">{tutorPet}</div>
                        <div className="hub-caixa-conference__meta">{meta}</div>
                      </td>
                      <td>
                        <span className={badgeClass}>{caixaCarryoverConferenceLabel(kind)}</span>
                      </td>
                      <td className="hub-finance-page__td-num">{formatBrl(amount)}</td>
                      <td
                        className="hub-clientes__td-actions"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="hub-caixa-conference__actions">
                          {needsConference ? (
                            <button
                              type="button"
                              className="hub-dayboard__action-btn hub-dayboard__action-btn--labeled hub-dayboard__action-btn--primary-fill"
                              title={conferenceLabel}
                              aria-label={conferenceLabel}
                              onClick={() => onConference(c)}
                            >
                              <ClipboardCheck size={14} strokeWidth={2} aria-hidden />
                              {conferenceLabel}
                            </button>
                          ) : null}
                          {canCreateReceivable && kind === 'ready' ? (
                            <button
                              type="button"
                              className="hub-dayboard__action-btn hub-dayboard__action-btn--labeled hub-dayboard__action-btn--primary-fill"
                              title="Enviar ao financeiro"
                              aria-label="Enviar ao financeiro"
                              aria-busy={sendingComandaId === String(c.id)}
                              disabled={dayBoardBusy}
                              onClick={() => onSendToFinanceiro(String(c.id))}
                            >
                              {sendingComandaId === String(c.id) ? (
                                <Loader2
                                  size={14}
                                  strokeWidth={2}
                                  className="hub-finance-page__spin"
                                  aria-hidden
                                />
                              ) : (
                                <SendHorizonal size={14} strokeWidth={2} aria-hidden />
                              )}
                              {sendingComandaId === String(c.id) ? 'Enviando…' : 'Financeiro'}
                            </button>
                          ) : null}
                          {canCreateReceivable && kind === 'needs_executor' ? (
                            <button
                              type="button"
                              className="hub-dayboard__action-btn hub-dayboard__action-btn--labeled hub-dayboard__action-btn--primary-fill"
                              title="Cobrar agora"
                              aria-label="Cobrar agora"
                              onClick={() => onCharge(String(c.id))}
                            >
                              <Coins size={14} strokeWidth={2} aria-hidden />
                              Cobrar
                            </button>
                          ) : null}
                          {kind === 'needs_executor' ? (
                            <button
                              type="button"
                              className="hub-dayboard__action-btn hub-dayboard__action-btn--labeled"
                              title="Marcar execução"
                              aria-label="Marcar execução"
                              onClick={() => onConference(c)}
                            >
                              <UserCheck size={14} strokeWidth={2} aria-hidden />
                              Marcar execução
                            </button>
                          ) : null}
                          {canCreateReceivable && (
                            <button
                              type="button"
                              className="hub-dayboard__action-btn"
                              title="Editar comanda"
                              aria-label="Editar comanda"
                              onClick={() => onEdit(String(c.id))}
                            >
                              <Pencil size={15} strokeWidth={2} />
                            </button>
                          )}
                          {canCreateReceivable && kind !== 'needs_executor' && (
                            <button
                              type="button"
                              className="hub-dayboard__action-btn"
                              title="Cobrar agora"
                              aria-label="Cobrar agora"
                              onClick={() => onCharge(String(c.id))}
                            >
                              <Coins size={15} strokeWidth={2} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {comandas.length > pageSize ? (
            <ClientesPagination
              page={page}
              pageSize={pageSize}
              total={comandas.length}
              entityLabel="pendentes"
              onPageChange={onPageChange}
              onPageSizeChange={onPageSizeChange}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
};
