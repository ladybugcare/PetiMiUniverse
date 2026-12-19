import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Coins,
  Loader2,
  ExternalLink,
  MessageCircle,
  Pencil,
  Phone,
  SendHorizonal,
  UserCheck,
} from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubLoading } from '../../components/HubLoading';
import { hubEncountersApi } from '../../api/hubClinicalApi';
import {
  hubComandaApi,
  type HubComandaDetailResponse,
  type HubComandaGuardianEmbed,
  type HubPublicComandaPet,
} from '../../api/hubComandaApi';
import { hubGroomingApi } from '../../api/hubGroomingApi';
import { hubFinancialApi, type HubServiceExecutionLine } from '../../api/hubFinancialApi';
import { useMyStaffMember } from '../../hooks/useMyStaffMember';
import {
  caixaCarryoverConferenceLabel,
  resolveCaixaCarryoverConferenceKind,
  resolveComandaOperationalHref,
} from './hubComandaEditUtils';
import {
  resolveCaixaConferenceActionPlan,
  type CaixaConferencePermissions,
} from './caixaConferenceActions';
import {
  appointmentStatusLabelPt,
  concludeAppointmentForCaixa,
} from './caixaConferenceAppointmentAdvance';
import { formatComandaListTitle, formatComandaOriginLabel } from './comandaListPreview';
import { MarkExecutionForm, type MarkExecutionSavedResult } from './MarkExecutionForm';
import { sizeTierLabelPt } from '../orcamentos/hubQuoteViewUtils';
import { waMeBaseUrl } from './hubComandaShareUtils';
import { formatBrPhoneDisplay } from '../../utils/formatBrPhone';
import './caixa-conference-panel.css';
import './hub-finance-page.css';

function formatBrl(n: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
}

function formatDateTimeRange(startIso: string | null, endIso: string | null): string | null {
  if (!startIso) return null;
  const start = new Date(startIso);
  if (Number.isNaN(start.getTime())) return null;
  const day = start.toLocaleDateString('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });
  const t = (d: Date) =>
    d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
  const end = endIso ? new Date(endIso) : null;
  return end && !Number.isNaN(end.getTime()) ? `${day} · ${t(start)}–${t(end)}` : `${day} · ${t(start)}`;
}

const SPECIES_PT: Record<string, string> = { dog: 'Cão', cat: 'Gato', bird: 'Ave', other: 'Outro' };

const GROOMING_DONE = new Set(['ready', 'delivered', 'closed']);

const GROOMING_STAGE_PT: Record<string, string> = {
  scheduled: 'Agendado',
  checked_in: 'Check-in',
  queued: 'Aguardando',
  in_service: 'Em atendimento',
  finishing: 'Finalização',
  ready: 'Pronto',
  delivered: 'Entregue',
  closed: 'Encerrado',
};

type OriginContext = {
  starts_at: string | null;
  ends_at: string | null;
  staff_id: string | null;
  staff_name: string | null;
};

type StepState = 'done' | 'current' | 'blocked';

const StepHeader: React.FC<{
  index: number;
  title: string;
  state: StepState;
  summary?: string | null;
  open: boolean;
  onToggle: () => void;
}> = ({ index, title, state, summary, open, onToggle }) => {
  return (
    <button
      type="button"
      className="hub-caixa-conf__step-toggle"
      aria-expanded={open}
      onClick={onToggle}
    >
      <span className="hub-caixa-conf__step-head">
        <span
          aria-hidden
          className={`hub-caixa-conf__step-index${
            state === 'done'
              ? ' hub-caixa-conf__step-index--done'
              : state === 'current'
                ? ' hub-caixa-conf__step-index--current'
                : ''
          }`}
        >
          {state === 'done' ? <CheckCircle2 size={14} strokeWidth={2.5} /> : index}
        </span>
        <span>
          <span className="hub-caixa-conf__step-title">{title}</span>
          {summary ? (
            <span className={`hub-caixa-conf__step-summary hub-caixa-conf__step-summary--${state}`}>{summary}</span>
          ) : null}
        </span>
      </span>
      {open ? <ChevronUp size={16} strokeWidth={2} aria-hidden /> : <ChevronDown size={16} strokeWidth={2} aria-hidden />}
    </button>
  );
};

export type CaixaConferencePanelProps = {
  open: boolean;
  comanda: Record<string, unknown> | null;
  onClose: () => void;
  /** Após mutação operacional / executor — recarregar listas do caixa. */
  onRefresh: () => void | Promise<void>;
  onCheckout: (comandaId: string) => void;
  onEditComanda: (comandaId: string) => void;
  onSendToFinanceiro: (comandaId: string) => void | Promise<unknown>;
  /** Posição 1-based da comanda na fila de conferência (null se fora da fila). */
  queuePosition?: number | null;
  queueTotal?: number;
  onPrev?: () => void;
  onNext?: () => void;
  /** Comanda saiu da conferência (ex.: anulada) — avançar para a próxima. */
  onResolved?: (comandaId: string) => void;
  /** Envio ao financeiro desta comanda em andamento. */
  sendingToFinanceiro?: boolean;
  showError: (msg: string) => void;
  showSuccess: (msg: string) => void;
  busy?: boolean;
};

export const CaixaConferencePanel: React.FC<CaixaConferencePanelProps> = ({
  open,
  comanda,
  onClose,
  onRefresh,
  onCheckout,
  onEditComanda,
  onSendToFinanceiro,
  queuePosition = null,
  queueTotal = 0,
  onPrev,
  onNext,
  onResolved,
  sendingToFinanceiro = false,
  showError,
  showSuccess,
  busy = false,
}) => {
  const clinicId = getStoredClinicId();
  const { hasPermission } = usePermissions();
  const [actionBusy, setActionBusy] = useState(false);
  const [executorOpen, setExecutorOpen] = useState(false);
  const [executorSaved, setExecutorSaved] = useState<MarkExecutionSavedResult | null>(null);
  const [detail, setDetail] = useState<HubComandaDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTick, setDetailTick] = useState(0);
  const [execLines, setExecLines] = useState<HubServiceExecutionLine[] | null>(null);
  const [atendimentoOpen, setAtendimentoOpen] = useState(false);
  const [operationOpen, setOperationOpen] = useState(true);
  const [executorSectionOpen, setExecutorSectionOpen] = useState(false);
  const [closingOpen, setClosingOpen] = useState(false);
  const [originStatusOverride, setOriginStatusOverride] = useState<string | null>(null);
  const { staffList } = useMyStaffMember();

  const permissions: CaixaConferencePermissions = useMemo(
    () => ({
      canAppointmentsWrite: hasPermission('hub.appointments.write'),
      canGroomingManage: hasPermission('grooming.queue.manage'),
      canClinicWrite: hasPermission('hub.clinic.write'),
      canMarkExecution:
        hasPermission('hub.financial.write') || hasPermission('hub.receivables.create'),
      canCreateReceivable: hasPermission('hub.receivables.create'),
    }),
    [hasPermission],
  );

  const originType = String(comanda?.origin_type ?? '');
  const originId = String(comanda?.origin_id ?? '');
  const comandaId = String(comanda?.id ?? '');
  const originStatus =
    originStatusOverride ?? ((comanda?.origin_status as string | null | undefined) ?? null);
  const originContext = (comanda?.origin_context as OriginContext | null | undefined) ?? null;
  const conferenceComanda = comanda
    ? {
        ...comanda,
        operational_complete: detail?.operational_complete ?? comanda.operational_complete,
        handoff_block_code: detail?.handoff_block_code ?? comanda.handoff_block_code ?? null,
        origin_status: originStatus,
      }
    : null;
  const kind = conferenceComanda ? resolveCaixaCarryoverConferenceKind(conferenceComanda) : 'ready';
  const moduleHref = conferenceComanda
    ? resolveComandaOperationalHref(conferenceComanda, { markExecution: kind === 'needs_executor' })
    : null;

  const plan = useMemo(
    () =>
      resolveCaixaConferenceActionPlan({
        originType,
        conferenceKind: kind,
        permissions,
        moduleHref,
        paidTotal: Number(comanda?.paid_total ?? 0),
      }),
    [originType, kind, permissions, moduleHref, comanda?.paid_total],
  );
  const [voidConfirm, setVoidConfirm] = useState(false);
  const [focusLineId, setFocusLineId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setExecutorOpen(false);
      setExecutorSaved(null);
    }
  }, [open]);

  useEffect(() => {
    setExecutorOpen(false);
    setExecutorSaved(null);
    setDetail(null);
    setVoidConfirm(false);
    setAtendimentoOpen(false);
    setOriginStatusOverride(null);
  }, [comandaId]);

  useEffect(() => {
    if (!open || !clinicId || !comandaId) return;
    let cancelled = false;
    setDetailLoading(true);
    void hubComandaApi
      .getComandaDetail(comandaId, clinicId, { scope: 'checkout' })
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch(() => {
        if (!cancelled) setDetail(null);
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, comandaId, detailTick]);

  useEffect(() => {
    if (!open || !clinicId || !originId || !plan.showMarkExecution) {
      setExecLines(null);
      return;
    }
    let cancelled = false;
    void hubFinancialApi
      .getServiceExecutionLines(clinicId, originType, originId)
      .then((res) => {
        if (!cancelled) setExecLines(res.lines ?? []);
      })
      .catch(() => {
        if (!cancelled) setExecLines(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, originType, originId, plan.showMarkExecution, detailTick]);

  // Auto-abre executor quando o bloqueio é só comissão.
  useEffect(() => {
    if (open && kind === 'needs_executor' && plan.showMarkExecution) {
      setExecutorOpen(true);
    }
  }, [open, kind, plan.showMarkExecution, comandaId]);

  useEffect(() => {
    setOperationOpen(kind === 'operational_incomplete');
    setExecutorSectionOpen(kind === 'needs_executor');
    setClosingOpen(kind === 'ready');
  }, [comandaId, kind]);

  useEffect(() => {
    if (executorOpen) setExecutorSectionOpen(true);
  }, [executorOpen]);

  const detailComanda = (detail?.comanda ?? null) as Record<string, unknown> | null;
  const guardian =
    ((detailComanda?.guardian as HubComandaGuardianEmbed | null) ??
      (comanda?.guardian as HubComandaGuardianEmbed | null)) ||
    null;
  const pets: HubPublicComandaPet[] = detail?.pets?.length
    ? detail.pets
    : comanda?.pet
      ? [comanda.pet as HubPublicComandaPet]
      : [];
  const primaryPet = pets[0] ?? null;
  const primaryPetId = primaryPet?.id ?? null;
  const guardianId = guardian?.id ?? null;
  // Objeto estável: o formulário recarrega as linhas quando `item` muda.
  const executionItem = useMemo(
    () => ({ origin_type: originType, origin_id: originId, pet: primaryPet, guardian }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [originType, originId, primaryPetId, guardianId],
  );
  const amount = Number(detail?.balance_due ?? comanda?.balance_due ?? comanda?.total_amount ?? 0);
  const servicesTitle = comanda ? formatComandaListTitle(comanda) : '';
  const originLabel = formatComandaOriginLabel(originType);
  const items = detail?.items ?? [];
  const phoneDisplay = guardian?.phone ? formatBrPhoneDisplay(guardian.phone, '') : '';
  const wa = guardian?.phone ? waMeBaseUrl(guardian.phone) : null;
  const whenLabel = formatDateTimeRange(originContext?.starts_at ?? null, originContext?.ends_at ?? null);
  const openedLabel = comanda?.opened_at
    ? new Date(String(comanda.opened_at)).toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      })
    : null;

  const originStatusLabel =
    originType === 'appointment'
      ? appointmentStatusLabelPt(originStatus)
      : originType === 'grooming_session'
        ? GROOMING_STAGE_PT[String(originStatus ?? '')] ?? originStatus
        : originStatus;

  const badgeClass =
    kind === 'ready'
      ? 'hub-dayboard__badge hub-dayboard__badge--open'
      : kind === 'needs_executor'
        ? 'hub-dayboard__badge hub-dayboard__badge--warn'
        : kind === 'origin_cancelled'
          ? 'hub-dayboard__badge hub-dayboard__badge--cancelled'
          : 'hub-dayboard__badge hub-dayboard__badge--pending';

  const panelTitle =
    kind === 'origin_cancelled'
      ? 'Conferência do cancelamento'
      : kind === 'needs_executor'
        ? 'Conferência do executor'
        : kind === 'operational_incomplete'
          ? 'Conferência da operação'
          : 'Conferência da comanda';

  const tutorPetLabel = [guardian?.full_name, pets.map((p) => p.name).filter(Boolean).join(', ')]
    .filter(Boolean)
    .join(' · ') || '—';

  const needsCheckIn =
    plan.operationalAction === 'conclude_appointment' &&
    (originStatus === 'confirmed' || originStatus === 'pending_confirm');

  const staffNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of staffList) m.set(s.id, s.full_name || s.display_name || 'Profissional');
    return m;
  }, [staffList]);
  const executedLines = (execLines ?? []).filter((l) => l.executed_by_staff_id);
  const pendingExecLines = (execLines ?? []).filter(
    (l) => l.commission_requires_executor && !l.executed_by_staff_id,
  );
  const executorNames = Array.from(
    new Set(
      executedLines.map((l) => staffNameById.get(String(l.executed_by_staff_id)) ?? 'Profissional'),
    ),
  );
  const executorSummaryText = executorNames.length
    ? executorNames.length <= 2
      ? executorNames.join(' e ')
      : `${executorNames.slice(0, 2).join(', ')} +${executorNames.length - 2}`
    : null;

  const operationState: StepState = kind === 'operational_incomplete' ? 'current' : 'done';
  const executorDone = kind === 'ready' || Boolean(executorSaved);
  const executorState: StepState = executorDone
    ? 'done'
    : kind === 'needs_executor'
      ? 'current'
      : 'blocked';

  const refreshConferenceAfterMutation = async (opts?: {
    syncOrigin?: boolean;
    originStatus?: string | null;
  }) => {
    if (opts?.originStatus) setOriginStatusOverride(opts.originStatus);
    if (opts?.syncOrigin && clinicId && comandaId) {
      try {
        await hubComandaApi.syncComandaFromOrigin(comandaId, clinicId, 'caixa');
      } catch {
        // sync é best-effort; o detalhe da conferência ainda atualiza o passo
      }
    }
    if (clinicId && comandaId) {
      try {
        const [nextDetail, execRes] = await Promise.all([
          hubComandaApi.getComandaDetail(comandaId, clinicId, { scope: 'checkout' }),
          originId
            ? hubFinancialApi
                .getServiceExecutionLines(clinicId, originType, originId)
                .catch(() => null)
            : Promise.resolve(null),
        ]);
        setDetail(nextDetail);
        if (execRes) setExecLines(execRes.lines ?? []);
      } catch {
        setDetailTick((t) => t + 1);
      }
    }
    void onRefresh();
  };

  const runVoidComanda = async () => {
    if (!clinicId || !comandaId) return;
    setActionBusy(true);
    try {
      await hubComandaApi.checkout(comandaId, {
        clinic_id: clinicId,
        grouping: 'all',
        action: 'cancel',
        waive_reason: 'Atendimento cancelado — comanda anulada na conferência do caixa',
      });
      showSuccess('Comanda anulada.');
      await onRefresh();
      onResolved?.(comandaId);
    } catch (e) {
      showError((e as Error)?.message || 'Não foi possível anular a comanda.');
    } finally {
      setActionBusy(false);
      setVoidConfirm(false);
    }
  };

  const runOperational = async () => {
    if (!clinicId || !originId || !comanda) return;
    setActionBusy(true);
    try {
      if (plan.operationalAction === 'conclude_appointment') {
        const { stepsApplied } = await concludeAppointmentForCaixa({
          appointmentId: originId,
          clinicId,
          currentStatus: originStatus,
        });
        showSuccess(
          stepsApplied.includes('checked_in')
            ? 'Check-in feito e agendamento concluído.'
            : 'Agendamento concluído.',
        );
        await refreshConferenceAfterMutation({ originStatus: 'done' });
        setExecutorOpen(true);
        return;
      }
      if (plan.operationalAction === 'complete_encounter') {
        await hubEncountersApi.complete(originId, clinicId);
        showSuccess('Atendimento clínico finalizado.');
        await refreshConferenceAfterMutation({ syncOrigin: true });
        setExecutorOpen(true);
        return;
      }
      if (plan.operationalAction === 'advance_grooming') {
        let stage = '';
        for (let i = 0; i < 6; i += 1) {
          const res = await hubGroomingApi.advanceSession(originId, clinicId, { skipResource: true });
          stage = String(res.session?.grooming_stage ?? '');
          if (GROOMING_DONE.has(stage)) break;
        }
        if (!GROOMING_DONE.has(stage)) {
          showError(
            'Não foi possível avançar até Pronto. Abra Banho & Tosa para concluir o estágio.',
          );
          void onRefresh();
          return;
        }
        showSuccess('Sessão de Banho & Tosa avançada até Pronto.');
        await refreshConferenceAfterMutation({ syncOrigin: true });
        setExecutorOpen(true);
        return;
      }
    } catch (e) {
      showError((e as Error)?.message || 'Não foi possível concluir a operação.');
    } finally {
      setActionBusy(false);
    }
  };

  const footer = comanda ? (
    <div className="hub-caixa-conf__footer">
      <button
        type="button"
        className="hub-clientes__btn hub-clientes__btn--ghost"
        disabled={busy || actionBusy}
        onClick={() => onEditComanda(comandaId)}
      >
        <Pencil size={15} strokeWidth={2} aria-hidden />
        Editar comanda
      </button>
      <span className="hub-caixa-conf__footer-spacer" />
      {plan.showHandoff ? (
        <button
          type="button"
          className="hub-clientes__btn hub-clientes__btn--ghost"
          disabled={busy || actionBusy || sendingToFinanceiro || !plan.handoffEnabled}
          aria-busy={sendingToFinanceiro}
          title={plan.handoffDisabledReason ?? 'Enviar ao financeiro sem receber agora'}
          onClick={() => {
            if (!plan.handoffEnabled) return;
            void onSendToFinanceiro(comandaId);
          }}
        >
          {sendingToFinanceiro ? (
            <Loader2 size={15} strokeWidth={2} className="hub-finance-page__spin" aria-hidden />
          ) : (
            <SendHorizonal size={15} strokeWidth={2} aria-hidden />
          )}
          {sendingToFinanceiro ? 'Enviando…' : 'Enviar ao financeiro'}
        </button>
      ) : null}
      {plan.showCharge ? (
        <button
          type="button"
          className={
            kind === 'ready' || kind === 'needs_executor'
              ? 'hub-clientes__btn hub-clientes__btn--primary'
              : 'hub-clientes__btn hub-clientes__btn--ghost'
          }
          disabled={busy || actionBusy}
          onClick={() => onCheckout(comandaId)}
        >
          <Coins size={15} strokeWidth={2} aria-hidden />
          Cobrar {formatBrl(amount)}
        </button>
      ) : null}
    </div>
  ) : null;

  const petMeta = pets
    .map((p) =>
      [p.species ? SPECIES_PT[p.species] ?? p.species : null, p.breed, p.size_tier ? sizeTierLabelPt(p.size_tier) : null]
        .filter(Boolean)
        .join(' · '),
    )
    .filter(Boolean)
    .join(' · ');

  return (
    <HubSidePanel
      open={open && !!comanda}
      onClose={onClose}
      title={panelTitle}
      subtitle={[originLabel, servicesTitle].filter(Boolean).join(' · ') || undefined}
      size="wide"
      contentKey={comandaId || 'conference'}
      footer={footer}
    >
      {comanda ? (
        <div className="hub-caixa-conf">
          {queueTotal > 1 ? (
            <div className="hub-caixa-conf__queue">
              <span className="hub-clientes__muted">
                Pendência{' '}
                <strong>
                  {queuePosition ?? '–'}/{queueTotal}
                </strong>
              </span>
              <div className="hub-caixa-conf__queue-nav">
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                  disabled={busy || actionBusy || !onPrev}
                  onClick={onPrev}
                  aria-label="Pendência anterior"
                  title="Anterior"
                >
                  <ChevronLeft size={15} strokeWidth={2} aria-hidden />
                </button>
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                  disabled={busy || actionBusy || !onNext}
                  onClick={onNext}
                  aria-label="Próxima pendência"
                  title="Próxima"
                >
                  Próxima
                  <ChevronRight size={15} strokeWidth={2} aria-hidden />
                </button>
              </div>
            </div>
          ) : null}

          <div className="hub-caixa-conf__summary">
            <div className="hub-caixa-conf__who">
              <span className={badgeClass}>{caixaCarryoverConferenceLabel(kind)}</span>
              <p className="hub-caixa-conf__name">{tutorPetLabel}</p>
              <p className="hub-caixa-conf__meta">
                {[servicesTitle, petMeta, openedLabel ? `aberta em ${openedLabel}` : null]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {phoneDisplay ? (
                <div className="hub-caixa-conf__contacts">
                  <a
                    className="hub-clientes__link"
                    href={`tel:${String(guardian?.phone ?? '').replace(/\D/g, '')}`}
                  >
                    <Phone size={13} aria-hidden />
                    {phoneDisplay}
                  </a>
                  {wa ? (
                    <a className="hub-clientes__link" href={wa} target="_blank" rel="noreferrer">
                      <MessageCircle size={13} aria-hidden />
                      WhatsApp
                    </a>
                  ) : null}
                </div>
              ) : detailLoading ? null : (
                <p className="hub-caixa-conf__meta">Sem telefone cadastrado</p>
              )}
            </div>
            <div className="hub-caixa-conf__amount">
              <div className="hub-caixa-conf__amount-value">{formatBrl(amount)}</div>
              <div className="hub-caixa-conf__amount-label">a receber</div>
            </div>
          </div>

          <section className="hub-caixa-conf__card">
            <button
              type="button"
              className="hub-caixa-conf__section-toggle"
              aria-expanded={atendimentoOpen}
              onClick={() => setAtendimentoOpen((v) => !v)}
            >
              <span>
                <span className="hub-caixa-conf__label">Atendimento</span>
                <span className="hub-caixa-conf__section-summary">
                  {[originLabel, originStatusLabel, items.length ? `${items.length} ${items.length === 1 ? 'item' : 'itens'}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              {atendimentoOpen ? (
                <ChevronUp size={16} strokeWidth={2} aria-hidden />
              ) : (
                <ChevronDown size={16} strokeWidth={2} aria-hidden />
              )}
            </button>
            {atendimentoOpen ? (
              <>
                <div className="hub-caixa-conf__origin">
                  <span className="hub-caixa-conf__origin-name">{originLabel}</span>
                  {whenLabel ? (
                    <span className="hub-caixa-conf__when">
                      <CalendarClock size={13} aria-hidden />
                      {whenLabel}
                    </span>
                  ) : null}
                  {originContext?.staff_name ? (
                    <span className="hub-caixa-conf__staff">Agendado com {originContext.staff_name}</span>
                  ) : null}
                  {originStatusLabel ? <span className="hub-clientes__pill">{originStatusLabel}</span> : null}
                </div>
                {detailLoading && !detail ? (
                  <HubLoading variant="inline" label="Carregando serviços…" />
                ) : items.length > 0 ? (
                  <ul className="hub-caixa-conf__items">
                    {items.map((it) => (
                      <li key={it.id} className="hub-caixa-conf__item">
                        <span>
                          {it.quantity > 1 ? `${it.quantity}× ` : ''}
                          {it.description}
                          {it.pet_name && pets.length > 1 ? (
                            <span className="hub-clientes__muted"> · {it.pet_name}</span>
                          ) : null}
                        </span>
                        <span className="hub-caixa-conf__item-price">{formatBrl(Number(it.line_total ?? 0))}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hub-caixa-conf__meta">{servicesTitle || 'Sem itens'}</p>
                )}
              </>
            ) : null}
          </section>

          {kind === 'origin_cancelled' ? (
            <section className="hub-caixa-conf__card hub-caixa-conf__card--danger">
              <div className="hub-caixa-conf__danger-title">
                <Ban size={16} strokeWidth={2.2} aria-hidden />
                Atendimento {originStatus === 'no_show' ? 'com falta' : 'cancelado'}
              </div>
              <p className="hub-caixa-conf__danger-copy">{plan.operationalHint}</p>
              {plan.operationalAction === 'void_comanda' ? (
                voidConfirm ? (
                  <div className="hub-caixa-conf__actions">
                    <span className="hub-caixa-conf__danger-copy hub-caixa-conf__danger-copy--inline">
                      Anular {formatBrl(amount)}? Não gera cobrança.
                    </span>
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--primary hub-caixa-conf__danger-btn"
                      disabled={busy || actionBusy}
                      onClick={() => void runVoidComanda()}
                    >
                      {actionBusy ? 'Anulando…' : 'Confirmar anulação'}
                    </button>
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--ghost"
                      disabled={actionBusy}
                      onClick={() => setVoidConfirm(false)}
                    >
                      Voltar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--primary hub-caixa-conf__danger-btn"
                    disabled={busy || actionBusy}
                    onClick={() => setVoidConfirm(true)}
                  >
                    <Ban size={15} strokeWidth={2} aria-hidden />
                    Anular comanda
                  </button>
                )
              ) : plan.operationalAction === 'resolve_cancellation' ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--primary"
                  disabled={busy || actionBusy}
                  onClick={() => onEditComanda(comandaId)}
                >
                  <Pencil size={15} strokeWidth={2} aria-hidden />
                  {plan.operationalLabel}
                </button>
              ) : (
                <p className="hub-caixa-conf__meta">Sem permissão para anular — peça a quem opera o caixa.</p>
              )}
            </section>
          ) : (
            <>
              <section
                className={`hub-caixa-conf__card${operationState === 'current' ? ' hub-caixa-conf__card--current' : ''}`}
              >
                <StepHeader
                  index={1}
                  title="Operação"
                  state={operationState}
                  summary={
                    operationState === 'done'
                      ? 'Concluída'
                      : originStatusLabel
                        ? `Atual: ${originStatusLabel}`
                        : 'Pendente'
                  }
                  open={operationOpen}
                  onToggle={() => setOperationOpen((v) => !v)}
                />
                {operationOpen ? (
                  operationState === 'current' ? (
                    <div className="hub-caixa-conf__step-body">
                      <p className="hub-caixa-conf__hint">
                        {needsCheckIn
                          ? 'O agendamento ainda está como confirmado. O caixa faz o check-in e conclui em seguida.'
                          : plan.operationalHint}
                      </p>
                      <div className="hub-caixa-conf__actions">
                        {plan.operationalAction !== 'none' &&
                        plan.operationalAction !== 'open_module' &&
                        plan.operationalLabel ? (
                          <button
                            type="button"
                            className="hub-clientes__btn hub-clientes__btn--primary"
                            disabled={busy || actionBusy || !originId}
                            onClick={() => void runOperational()}
                          >
                            <CheckCircle2 size={15} strokeWidth={2} aria-hidden />
                            {actionBusy ? 'Aplicando…' : needsCheckIn ? 'Fazer check-in e concluir' : plan.operationalLabel}
                          </button>
                        ) : null}
                        {plan.moduleHref ? (
                          <a
                            className={
                              plan.operationalAction === 'open_module'
                                ? 'hub-clientes__btn hub-clientes__btn--ghost'
                                : 'hub-clientes__link hub-caixa-conf__module-link'
                            }
                            href={plan.moduleHref}
                          >
                            <ExternalLink size={14} strokeWidth={2} aria-hidden />
                            {plan.operationalAction === 'open_module'
                              ? plan.operationalLabel ?? 'Abrir módulo operacional'
                              : 'Abrir no módulo'}
                          </a>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <p className="hub-caixa-conf__hint hub-caixa-conf__step-body">Operação concluída.</p>
                  )
                ) : null}
              </section>

              <section
                className={`hub-caixa-conf__card${executorState === 'current' ? ' hub-caixa-conf__card--current' : ''}`}
              >
                <StepHeader
                  index={2}
                  title="Executor"
                  state={executorState}
                  summary={
                    executorSummaryText && pendingExecLines.length === 0
                      ? executorSummaryText
                      : executorSaved
                        ? `${executorSaved.staffLabel} · salvo`
                        : executorState === 'done'
                          ? executorSummaryText ?? 'Registrado'
                          : executorState === 'current'
                            ? 'Falta marcar quem executou'
                            : 'Marque depois de concluir a operação'
                  }
                  open={executorSectionOpen}
                  onToggle={() => setExecutorSectionOpen((v) => !v)}
                />
                {executorSectionOpen && plan.showMarkExecution && originId ? (
                  <div className="hub-caixa-conf__step-body">
                    {!executorOpen && execLines && execLines.length > 0 ? (
                      <ul className="hub-caixa-conf__exec-list">
                        {execLines.map((l) => {
                          const who = l.executed_by_staff_id
                            ? staffNameById.get(l.executed_by_staff_id) ?? 'Profissional'
                            : null;
                          return (
                            <li key={l.id} className="hub-caixa-conf__exec-row">
                              <span>
                                <span className="hub-caixa-conf__exec-name">{l.name}</span>
                                {who ? (
                                  <span className="hub-caixa-conf__exec-who">
                                    <CheckCircle2 size={12} aria-hidden />
                                    {who}
                                  </span>
                                ) : (
                                  <span
                                    className={
                                      l.commission_requires_executor
                                        ? 'hub-caixa-conf__exec-missing'
                                        : 'hub-clientes__muted'
                                    }
                                  >
                                    {l.commission_requires_executor ? 'Sem executor' : 'Executor opcional'}
                                  </span>
                                )}
                              </span>
                              <button
                                type="button"
                                className={
                                  who
                                    ? 'hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm'
                                    : 'hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm'
                                }
                                disabled={busy || actionBusy}
                                onClick={() => {
                                  setFocusLineId(l.id);
                                  setExecutorOpen(true);
                                }}
                              >
                                <UserCheck size={14} strokeWidth={2} aria-hidden />
                                {who ? 'Alterar' : 'Marcar'}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : !executorOpen ? (
                      <button
                        type="button"
                        className={
                          executorState === 'current'
                            ? 'hub-clientes__btn hub-clientes__btn--primary'
                            : 'hub-clientes__btn hub-clientes__btn--ghost'
                        }
                        disabled={busy || actionBusy}
                        onClick={() => {
                          setFocusLineId(null);
                          setExecutorOpen(true);
                        }}
                      >
                        <UserCheck size={15} strokeWidth={2} aria-hidden />
                        {executorDone || executedLines.length > 0 ? 'Alterar executor' : 'Marcar execução'}
                      </button>
                    ) : (
                      <MarkExecutionForm
                        open={executorOpen}
                        item={executionItem}
                        variant="compact"
                        idPrefix={`conf-exec-${comandaId.slice(0, 8)}`}
                        defaultStaffId={
                          (focusLineId
                            ? execLines?.find((l) => l.id === focusLineId)?.executed_by_staff_id
                            : null) ??
                          originContext?.staff_id ??
                          null
                        }
                        focusLineId={focusLineId}
                        initialLines={execLines}
                        keepOpenAfterSave={false}
                        onCancel={() => setExecutorOpen(false)}
                        onDone={async (result) => {
                          if (result) {
                            setExecutorSaved(result);
                            const saved = new Set(result.lineIds);
                            setExecLines((prev) =>
                              prev
                                ? prev.map((l) =>
                                    saved.has(l.id)
                                      ? {
                                          ...l,
                                          executed_by_staff_id: result.staffId,
                                          executed_at: new Date().toISOString(),
                                        }
                                      : l,
                                  )
                                : prev,
                            );
                          }
                          setExecutorOpen(false);
                          await refreshConferenceAfterMutation();
                        }}
                        showError={showError}
                        showSuccess={showSuccess}
                      />
                    )}
                  </div>
                ) : executorSectionOpen ? (
                  <p className="hub-caixa-conf__hint hub-caixa-conf__step-body">
                    {permissions.canMarkExecution
                      ? 'Esta origem não exige marcar executor no caixa.'
                      : 'Sem permissão para marcar executor.'}
                  </p>
                ) : null}
              </section>

              <section className="hub-caixa-conf__card">
                <StepHeader
                  index={3}
                  title="Cobrar ou enviar ao financeiro"
                  state={kind === 'ready' ? 'current' : 'blocked'}
                  summary={
                    kind === 'ready'
                      ? 'Tudo certo — escolha no rodapé.'
                      : plan.handoffDisabledReason ?? 'Resolva os passos acima.'
                  }
                  open={closingOpen}
                  onToggle={() => setClosingOpen((v) => !v)}
                />
                {closingOpen ? (
                  <p className="hub-caixa-conf__hint hub-caixa-conf__step-body">
                    {kind === 'ready'
                      ? 'Use o rodapé para cobrar agora ou enviar ao financeiro.'
                      : 'Cobrar já é possível. Enviar ao financeiro libera quando a conferência estiver pronta.'}
                  </p>
                ) : null}
              </section>
            </>
          )}
        </div>
      ) : null}
    </HubSidePanel>
  );
};

export default CaixaConferencePanel;
