import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BedDouble,
  Check,
  CheckCircle2,
  Copy,
  DoorOpen,
  FlaskConical,
  Pill,
  Play,
  RotateCcw,
  Scissors,
  Send,
  Share2,
  Stethoscope,
  Syringe,
  Undo2,
} from 'lucide-react';
import type { DayBoardItem } from '../../../api/hubClinicalApi';
import type { VetCockpitPatientContext } from '../../../api/hubClinicalApi';
import type { HubEncounterOperationalPhase } from '../../../api/hubClinicalApi';
import { HubLoading } from '../../../components/HubLoading';
import { HubPetAvatar } from '../../../components/HubPetAvatar';
import { formatHubClinicalExamStatus, formatPrescriptionLine } from '../clinicalDisplay';
import { petAgeDetailedLabel } from '../../pets/petAge';
import { formatBrPhoneDisplay } from '../../../utils/formatBrPhone';
import {
  caseStatusLabel,
  dayBoardPrimaryActionLabel,
  formatCockpitShortDate,
  isDayBoardHospitalization,
  isDayBoardSurgery,
  isFinalOperationalStatus,
  isItemEmergency,
  isSurgeryPendingDestination,
  itemOperationalStatus,
  resolveDayBoardPrimaryAction,
  sexLabel,
  VET_QUEUE_STATUS_LABEL,
} from './vetCockpitUtils';

export type VetCockpitDrawerSection =
  | 'sec-resumo'
  | 'sec-aplicado'
  | 'sec-medicacao'
  | 'sec-vacinas'
  | 'sec-carteirinha'
  | 'sec-exames'
  | 'sec-prescricoes'
  | 'sec-encaminhamentos';

type Props = {
  item: DayBoardItem | null;
  context: VetCockpitPatientContext | null;
  loading: boolean;
  canWrite: boolean;
  completing: boolean;
  phaseBusy: boolean;
  onStartConsultation: () => void;
  onOpenSurgery?: () => void;
  onOpenHospitalization?: (hospitalizationId: string) => void;
  onOpenRecord: (section?: VetCockpitDrawerSection) => void;
  onAdmit?: () => void;
  /** Alta clínica ambulatorial após cirurgia concluída (sem discharge_at). */
  onClinicalDischarge?: () => void;
  onComplete: () => void;
  onSetOperationalPhase: (phase: HubEncounterOperationalPhase | null) => void;
};

function statusPillClass(status: string): string {
  if (status === 'in_progress') return 'vet-cockpit-queue__pill--progress';
  if (status === 'awaiting_exams') return 'vet-cockpit-queue__pill--exams';
  if (status === 'exams_returned') return 'vet-cockpit-queue__pill--returned';
  if (status === 'completed' || status === 'done') return 'vet-cockpit-queue__pill--done';
  if (status === 'checked_in') return 'vet-cockpit-queue__pill--checked';
  return 'vet-cockpit-queue__pill--waiting';
}

function ExamCountRow({
  requested,
  awaiting,
  available,
}: {
  requested: number;
  awaiting: number;
  available: number;
}) {
  return (
    <div className="vet-cockpit-exam-groups" aria-label="Contagem de exames">
      <div>
        <span className="vet-cockpit-panel__k" title="Solicitados">
          Solicitados
        </span>
        <strong>{requested}</strong>
      </div>
      <div>
        <span className="vet-cockpit-panel__k" title="Aguardando">
          Aguardando
        </span>
        <strong>{awaiting}</strong>
      </div>
      <div>
        <span className="vet-cockpit-panel__k" title="Prontos">
          Prontos
        </span>
        <strong className={available > 0 ? 'vet-cockpit-panel__accent-value' : undefined}>{available}</strong>
      </div>
    </div>
  );
}

function normalizeFactText(value: string): string {
  return value.trim().toLocaleLowerCase('pt-BR').replace(/\s+/g, ' ');
}

function CopyPhoneButton({ phone }: { phone: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    };
  }, []);

  const copy = async () => {
    const value = phone.replace(/\D/g, '') || phone;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const area = document.createElement('textarea');
        area.value = value;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(area);
        if (!ok) throw new Error('copy failed');
      }
      setCopied(true);
      if (timer.current != null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      className={`vet-cockpit-panel__copy${copied ? ' vet-cockpit-panel__copy--done' : ''}`}
      onClick={() => void copy()}
      aria-label={copied ? 'Telefone copiado' : 'Copiar telefone'}
      title={copied ? 'Copiado' : 'Copiar telefone'}
    >
      {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
      <span aria-live="polite">{copied ? 'Copiado' : 'Copiar'}</span>
    </button>
  );
}

const VetCockpitPatientPanel: React.FC<Props> = ({
  item,
  context,
  loading,
  canWrite,
  completing,
  phaseBusy,
  onStartConsultation,
  onOpenSurgery,
  onOpenHospitalization,
  onOpenRecord,
  onAdmit,
  onClinicalDischarge,
  onComplete,
  onSetOperationalPhase,
}) => {
  const [historyExpanded, setHistoryExpanded] = useState(false);

  if (!item) {
    return (
      <div className="vet-cockpit-panel vet-cockpit-panel--empty">
        <span className="vet-cockpit-panel__empty-icon" aria-hidden>
          <Stethoscope size={22} strokeWidth={1.75} />
        </span>
        <p className="vet-cockpit-panel__empty-title">Nenhum paciente selecionado</p>
        <p className="hub-clientes__muted">Escolha um pet na fila para ver o contexto clínico e iniciar o atendimento.</p>
      </div>
    );
  }

  const isSurgery = isDayBoardSurgery(item);
  const isHospitalization = isDayBoardHospitalization(item);
  const primaryAction = resolveDayBoardPrimaryAction(item);
  const primaryLabel = dayBoardPrimaryActionLabel(primaryAction);

  const runPrimaryAction = () => {
    switch (primaryAction.kind) {
      case 'open_surgery':
        onOpenSurgery?.();
        return;
      case 'start_surgery_from_appointment':
      case 'start_consultation':
        onStartConsultation();
        return;
      case 'admit_hospitalization':
        onAdmit?.();
        return;
      case 'open_encounter':
        onOpenRecord('sec-resumo');
        return;
      default:
        return;
    }
  };

  const renderPendingDestinationFooter = (hasActiveHospitalization: boolean) => {
    if (!canWrite) return null;
    if (!isSurgeryPendingDestination(item, { hasActiveHospitalization })) return null;
    return (
      <div className="vet-cockpit-panel__footer vet-cockpit-panel__footer--destination">
        <p className="vet-cockpit-panel__footer-note">
          Procedimento concluído — falta alta clínica ou internação.
        </p>
        <div className="vet-cockpit-panel__footer-actions">
          {onClinicalDischarge ? (
            <button
              type="button"
              className="vet-cockpit-action-btn vet-cockpit-action-btn--primary"
              onClick={onClinicalDischarge}
            >
              <DoorOpen size={16} aria-hidden />
              Dar alta
            </button>
          ) : null}
          {onAdmit ? (
            <button type="button" className="vet-cockpit-action-btn" onClick={onAdmit}>
              <BedDouble size={16} aria-hidden />
              Internar
            </button>
          ) : null}
          {onOpenSurgery ? (
            <button type="button" className="vet-cockpit-action-btn" onClick={onOpenSurgery}>
              <Scissors size={16} aria-hidden />
              Ver ficha
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  if (!context) {
    const pendingDestinationFooter = renderPendingDestinationFooter(false);
    return (
      <div className="vet-cockpit-panel">
        {loading ? <HubLoading variant="block" label="Carregando paciente…" /> : (
          <>
            <p className="hub-clientes__muted">Sem contexto clínico para este paciente.</p>
            {pendingDestinationFooter}
            {!pendingDestinationFooter && canWrite && primaryAction.kind !== 'none' && primaryLabel ? (
              <div className="vet-cockpit-panel__footer">
                <button
                  type="button"
                  className="vet-cockpit-action-btn vet-cockpit-action-btn--primary"
                  onClick={runPrimaryAction}
                >
                  {isSurgery ? <Scissors size={18} aria-hidden /> : isHospitalization ? <BedDouble size={18} aria-hidden /> : <Play size={18} aria-hidden />}
                  {primaryLabel}
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    );
  }

  const pet = context.pet;
  const st = itemOperationalStatus(item);
  const encounterId = item.encounter_id ?? context.encounter?.id;
  const activeHospId = context.active_hospitalization?.id ?? null;
  const pendingSurgeryDestination = isSurgeryPendingDestination(item, {
    hasActiveHospitalization: Boolean(activeHospId),
  });
  const pendingDestinationFooter = renderPendingDestinationFooter(Boolean(activeHospId));
  const inProgress = st === 'in_progress' || st === 'awaiting_exams' || st === 'exams_returned';
  const writeActionsLocked = isFinalOperationalStatus(st);
  const writeActionsTitle = writeActionsLocked ? 'Disponível apenas durante o atendimento' : undefined;
  const opPhase = context.encounter?.operational_phase ?? null;
  const hasWeight = context.weight_kg != null && context.weight_kg !== '';
  const weight = hasWeight ? `${context.weight_kg} kg` : 'Não informado';
  const guardianPhone = context.guardian?.phone?.trim() || '';
  const emergency = isItemEmergency(item);
  const examCounts = context.exams_grouped;
  const previousEncounters = context.recent_encounters.filter((e) => e.id !== encounterId);

  const showPrimaryStart =
    canWrite &&
    (primaryAction.kind === 'open_surgery' ||
      primaryAction.kind === 'start_surgery_from_appointment' ||
      primaryAction.kind === 'admit_hospitalization' ||
      primaryAction.kind === 'start_consultation');

  const showOpenActiveHosp =
    Boolean(activeHospId && onOpenHospitalization) &&
    (isHospitalization || Boolean(context.active_hospitalization));

  const surgeryTitle = isSurgery
    ? item.surgery_title || item.title || item.service_type?.name || 'Procedimento'
    : null;
  const complaint = context.chief_complaint?.trim() || '';
  const complaintRedundant =
    Boolean(surgeryTitle && complaint) &&
    complaint.toLowerCase().replace(/^cirurgia:\s*/i, '') ===
      surgeryTitle.toLowerCase().replace(/^cirurgia:\s*/i, '');
  const showComplaint = Boolean(complaint) && !(isSurgery && complaintRedundant);
  const showFacts = Boolean(surgeryTitle || showComplaint || context.active_case);
  const caseMatchesComplaint =
    showComplaint &&
    Boolean(context.active_case?.title) &&
    normalizeFactText(context.active_case?.title || '') === normalizeFactText(complaint);
  const petDetails = [
    pet.species,
    pet.breed && normalizeFactText(pet.breed) !== normalizeFactText(pet.species || '') ? pet.breed : null,
    sexLabel(pet.sex),
    petAgeDetailedLabel(pet.birth_date ?? null),
    hasWeight ? weight : null,
  ]
    .filter((part) => part && part !== '—')
    .join(' · ');
  const examTotal =
    examCounts.requested.length + examCounts.awaiting.length + examCounts.available.length;
  const examsEmpty = examTotal === 0;

  return (
    <div className="vet-cockpit-panel vet-cockpit-panel--with-footer">
      <div className="vet-cockpit-panel__scroll">
        <header className="vet-cockpit-panel__header">
          <div className="vet-cockpit-panel__identity">
            <HubPetAvatar
              name={pet.name}
              avatarUrl={item.pet?.avatar_url}
              className="vet-cockpit-panel__avatar"
            />
            <div className="vet-cockpit-panel__identity-text">
              <div className="vet-cockpit-panel__title-row">
                <h1 className="vet-cockpit-panel__pet-name">{pet.name}</h1>
                <span className={`vet-cockpit-queue__pill ${statusPillClass(st)}`}>
                  {isSurgery && st === 'in_progress' ? 'Em cirurgia' : VET_QUEUE_STATUS_LABEL[st] || st}
                </span>
              </div>
              {petDetails ? <p className="vet-cockpit-panel__pet-line">{petDetails}</p> : null}
              <div className="vet-cockpit-panel__subtitle-row">
                <p className="vet-cockpit-panel__pet-line vet-cockpit-panel__tutor-line">
                  {context.guardian?.full_name ? (
                    <span>
                      Tutor: <strong>{context.guardian.full_name}</strong>
                    </span>
                  ) : (
                    <span>Tutor não informado</span>
                  )}
                  {guardianPhone ? (
                    <span className="vet-cockpit-panel__phone-group">
                      <a
                        className="vet-cockpit-panel__phone vet-cockpit-panel__phone--inline"
                        href={`tel:${guardianPhone.replace(/\D/g, '') || guardianPhone}`}
                      >
                        {formatBrPhoneDisplay(guardianPhone)}
                      </a>
                      <CopyPhoneButton phone={guardianPhone} />
                    </span>
                  ) : null}
                  {pet.id ? (
                    <Link
                      to={`/hub/clinica/prontuarios?petId=${encodeURIComponent(pet.id)}`}
                      className="hub-clientes__link vet-cockpit-panel__prontuario-link"
                    >
                      Ver prontuário
                    </Link>
                  ) : null}
                </p>
              </div>
            </div>
          </div>

          {emergency || isSurgery || context.flags.length > 0 ? (
            <div className="vet-cockpit-panel__alerts">
              {isSurgery ? <span className="vet-cockpit-alert-chip">Cirurgia</span> : null}
              {emergency ? <span className="vet-cockpit-alert-chip">Emergência</span> : null}
              {context.flags.map((f) => (
                <span key={f.flag_key} className="vet-cockpit-alert-chip">
                  {f.label}
                </span>
              ))}
            </div>
          ) : null}

          {pendingSurgeryDestination ? (
            <p className="vet-cockpit-panel__banner" role="status">
              Falta alta clínica ou internação.
            </p>
          ) : null}

          {showFacts ? (
            <div className="vet-cockpit-panel__facts">
              {surgeryTitle ? (
                <div>
                  <span className="vet-cockpit-panel__k">Cirurgia</span>
                  <strong>{surgeryTitle}</strong>
                </div>
              ) : null}
              {showComplaint ? (
                <div>
                  <span className="vet-cockpit-panel__k">{caseMatchesComplaint ? 'Motivo e caso' : 'Motivo'}</span>
                  <strong>{complaint}</strong>
                  {caseMatchesComplaint && context.active_case ? (
                    <span className="vet-cockpit-panel__fact-meta">
                      {caseStatusLabel(context.active_case.status)}
                      {' · '}
                      <Link to={`/hub/clinica/casos/${context.active_case.id}`} className="hub-clientes__link">
                        Ver caso
                      </Link>
                    </span>
                  ) : null}
                </div>
              ) : null}
              {context.active_case && !caseMatchesComplaint ? (
                <div>
                  <span className="vet-cockpit-panel__k">Caso</span>
                  <strong>{context.active_case.title}</strong>
                  <span className="vet-cockpit-panel__fact-meta">
                    {caseStatusLabel(context.active_case.status)}
                    {' · '}
                    <Link to={`/hub/clinica/casos/${context.active_case.id}`} className="hub-clientes__link">
                      Ver caso
                    </Link>
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
        </header>

        {context.active_hospitalization ? (
          <section className="vet-cockpit-panel__section vet-cockpit-panel__section--warn">
            <h3>Internado</h3>
            <p className="hub-clientes__muted">
              Desde {formatCockpitShortDate(context.active_hospitalization.admitted_at)}
              {' · '}
              <Link to={`/hub/clinica/internacoes/${context.active_hospitalization.id}`} className="hub-clientes__link">
                Abrir internação
              </Link>
            </p>
          </section>
        ) : null}

        {examsEmpty && previousEncounters.length === 0 ? (
          <p className="vet-cockpit-panel__snapshot-empty">
            Nenhum exame registrado · Nenhum atendimento anterior
          </p>
        ) : (
          <section
            className={`vet-cockpit-panel__snapshot${
              examsEmpty || previousEncounters.length === 0 ? ' vet-cockpit-panel__snapshot--single' : ''
            }`}
            aria-label="Contexto clínico"
          >
            {examsEmpty ? (
              <p className="vet-cockpit-panel__snapshot-empty">Nenhum exame registrado</p>
            ) : encounterId ? (
              <button type="button" className="vet-cockpit-snapshot-card" onClick={() => onOpenRecord('sec-exames')}>
                <span className="vet-cockpit-panel__k">Exames</span>
                <ExamCountRow
                  requested={examCounts.requested.length}
                  awaiting={examCounts.awaiting.length}
                  available={examCounts.available.length}
                />
              </button>
            ) : (
              <div className="vet-cockpit-snapshot-card">
                <span className="vet-cockpit-panel__k">Exames</span>
                <ExamCountRow
                  requested={examCounts.requested.length}
                  awaiting={examCounts.awaiting.length}
                  available={examCounts.available.length}
                />
              </div>
            )}
            {previousEncounters.length === 0 ? (
              <p className="vet-cockpit-panel__snapshot-empty">Nenhum atendimento anterior</p>
            ) : (
              <div className="vet-cockpit-snapshot-card">
                <span className="vet-cockpit-panel__k">Atendimentos anteriores</span>
                <ul className="vet-cockpit-panel__mini-list vet-cockpit-panel__mini-list--flush">
                  {previousEncounters.slice(0, 2).map((e) => (
                    <li key={e.id}>
                      {formatCockpitShortDate(e.started_at)} — {e.chief_complaint || 'Atendimento'}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {examCounts.available.length > 0 ? (
          <ul className="vet-cockpit-panel__mini-list">
            {examCounts.available.slice(0, 3).map((ex) => (
              <li key={ex.id}>
                {ex.exam_type}
                {ex.result_text ? ` — ${ex.result_text.slice(0, 80)}` : ''}
              </li>
            ))}
          </ul>
        ) : null}

        {context.active_prescriptions.length > 0 ? (
          <section className="vet-cockpit-panel__section">
            <h3>Prescrições ativas</h3>
            <ul className="vet-cockpit-panel__mini-list">
              {context.active_prescriptions.slice(0, 5).map((rx) => (
                <li key={rx.id}>
                  {formatPrescriptionLine(rx)} — {formatCockpitShortDate(rx.prescribed_at)}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="vet-cockpit-panel__section">
          <div className="vet-cockpit-panel__section-head">
            <h3>Histórico relevante</h3>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
              onClick={() => setHistoryExpanded((v) => !v)}
            >
              {historyExpanded ? 'Recolher' : 'Expandir'}
            </button>
          </div>
          {historyExpanded ? (
            <div className="vet-cockpit-panel__history-grid">
              <div>
                <h4>Atendimentos</h4>
                <ul>
                  {previousEncounters.length === 0 ? (
                    <li className="hub-clientes__muted">Sem atendimentos anteriores.</li>
                  ) : (
                    previousEncounters.map((e) => (
                      <li key={e.id}>
                        {formatCockpitShortDate(e.started_at)} — {e.chief_complaint || '—'}
                      </li>
                    ))
                  )}
                </ul>
              </div>
              <div>
                <h4>Exames</h4>
                <ul>
                  {context.recent_exams.length === 0 ? (
                    <li className="hub-clientes__muted">Nenhum exame recente.</li>
                  ) : (
                    context.recent_exams.map((ex) => (
                      <li key={ex.id}>
                        {ex.exam_type} — {formatHubClinicalExamStatus(ex.status)}
                      </li>
                    ))
                  )}
                </ul>
              </div>
              <div>
                <h4>Prescrições</h4>
                <ul>
                  {context.active_prescriptions.length === 0 ? (
                    <li className="hub-clientes__muted">Nenhuma prescrição ativa.</li>
                  ) : (
                    context.active_prescriptions.map((rx) => (
                      <li key={rx.id}>{formatCockpitShortDate(rx.prescribed_at)} — ativa</li>
                    ))
                  )}
                </ul>
              </div>
              <div>
                <h4>Vacinas</h4>
                <ul>
                  {context.recent_vaccinations.length === 0 ? (
                    <li className="hub-clientes__muted">Nenhuma vacina recente.</li>
                  ) : (
                    context.recent_vaccinations.map((v) => (
                      <li key={v.id}>
                        {v.vaccine_name} — {formatCockpitShortDate(String(v.administered_at || ''))}
                      </li>
                    ))
                  )}
                </ul>
              </div>
            </div>
          ) : (
            <p className="hub-clientes__muted vet-cockpit-panel__history-hint">
              {[
                `${previousEncounters.length} atendimento${previousEncounters.length === 1 ? '' : 's'} anterior${previousEncounters.length === 1 ? '' : 'es'}`,
                `${context.recent_exams.length} exame${context.recent_exams.length === 1 ? '' : 's'}`,
                `${context.recent_vaccinations.length} vacina${context.recent_vaccinations.length === 1 ? '' : 's'}`,
              ].join(' · ')}
            </p>
          )}
        </section>
      </div>

      {encounterId && canWrite ? (
        <div className="vet-cockpit-actions">
          <button
            type="button"
            className="vet-cockpit-action-btn"
            disabled={writeActionsLocked}
            title={writeActionsTitle}
            onClick={() => onOpenRecord('sec-exames')}
          >
            <FlaskConical size={16} aria-hidden />
            Solicitar exame
          </button>
          <button
            type="button"
            className="vet-cockpit-action-btn"
            disabled={writeActionsLocked}
            title={writeActionsTitle}
            onClick={() => onOpenRecord('sec-medicacao')}
          >
            <Syringe size={16} aria-hidden />
            Aplicar medicação
          </button>
          <button
            type="button"
            className="vet-cockpit-action-btn"
            disabled={writeActionsLocked}
            title={writeActionsTitle}
            onClick={() => onOpenRecord('sec-prescricoes')}
          >
            <Pill size={16} aria-hidden />
            Prescrever
          </button>
          <button
            type="button"
            className="vet-cockpit-action-btn"
            disabled={writeActionsLocked}
            title={writeActionsTitle}
            onClick={() => onOpenRecord('sec-encaminhamentos')}
          >
            <Share2 size={16} aria-hidden />
            Encaminhar
          </button>
          {onAdmit && !pendingSurgeryDestination ? (
            <button
              type="button"
              className="vet-cockpit-action-btn"
              disabled={writeActionsLocked}
              title={writeActionsTitle}
              onClick={onAdmit}
            >
              <BedDouble size={16} aria-hidden />
              Internar
            </button>
          ) : null}
          {inProgress ? (
            <>
              {opPhase !== 'awaiting_exams' ? (
                <button
                  type="button"
                  className="vet-cockpit-action-btn vet-cockpit-action-btn--phase"
                  disabled={phaseBusy}
                  onClick={() => onSetOperationalPhase('awaiting_exams')}
                >
                  <Send size={16} aria-hidden />
                  Enviar para exames
                </button>
              ) : null}
              {opPhase === 'awaiting_exams' ? (
                <button
                  type="button"
                  className="vet-cockpit-action-btn vet-cockpit-action-btn--phase"
                  disabled={phaseBusy}
                  onClick={() => onSetOperationalPhase('exams_returned')}
                >
                  <Undo2 size={16} aria-hidden />
                  Paciente retornou
                </button>
              ) : null}
              {opPhase === 'exams_returned' ? (
                <button
                  type="button"
                  className="vet-cockpit-action-btn vet-cockpit-action-btn--phase"
                  disabled={phaseBusy}
                  onClick={() => onSetOperationalPhase(null)}
                >
                  <RotateCcw size={16} aria-hidden />
                  Retomar consulta
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {pendingDestinationFooter ? (
        pendingDestinationFooter
      ) : (
        <div className="vet-cockpit-panel__footer">
          {showPrimaryStart && primaryLabel ? (
            <button
              type="button"
              className="vet-cockpit-action-btn vet-cockpit-action-btn--primary"
              onClick={
                primaryAction.kind === 'admit_hospitalization' && activeHospId && onOpenHospitalization
                  ? () => onOpenHospitalization(activeHospId)
                  : runPrimaryAction
              }
            >
              {isSurgery ? (
                <Scissors size={18} aria-hidden />
              ) : isHospitalization || (primaryAction.kind === 'admit_hospitalization' && activeHospId) ? (
                <BedDouble size={18} aria-hidden />
              ) : (
                <Play size={18} aria-hidden />
              )}
              {primaryAction.kind === 'admit_hospitalization' && activeHospId
                ? 'Abrir ficha da internação'
                : primaryLabel}
            </button>
          ) : null}
          {encounterId && !isSurgery && isHospitalization && activeHospId && onOpenHospitalization ? (
            <button
              type="button"
              className="vet-cockpit-action-btn vet-cockpit-action-btn--primary"
              onClick={() => onOpenHospitalization(activeHospId)}
            >
              <BedDouble size={18} aria-hidden />
              Abrir ficha da internação
            </button>
          ) : null}
          {showOpenActiveHosp && activeHospId && !isHospitalization ? (
            <button
              type="button"
              className="vet-cockpit-action-btn"
              onClick={() => onOpenHospitalization?.(activeHospId)}
            >
              <BedDouble size={18} aria-hidden />
              Abrir ficha da internação
            </button>
          ) : null}
          {encounterId && !isSurgery && !isHospitalization ? (
            <button
              type="button"
              className="vet-cockpit-action-btn vet-cockpit-action-btn--primary"
              onClick={() => onOpenRecord('sec-resumo')}
            >
              <Stethoscope size={18} aria-hidden />
              {inProgress ? 'Continuar atendimento' : 'Abrir prontuário'}
            </button>
          ) : null}
          {encounterId && !isSurgery && isHospitalization ? (
            <button type="button" className="vet-cockpit-action-btn" onClick={() => onOpenRecord('sec-resumo')}>
              <Stethoscope size={18} aria-hidden />
              {inProgress ? 'Abrir atendimento clínico' : 'Abrir prontuário'}
            </button>
          ) : null}
          {encounterId && isSurgery ? (
            <button type="button" className="vet-cockpit-action-btn" onClick={() => onOpenRecord('sec-resumo')}>
              <Stethoscope size={18} aria-hidden />
              {inProgress ? 'Abrir atendimento clínico' : 'Abrir prontuário'}
            </button>
          ) : null}
          {encounterId && inProgress && canWrite && !isSurgery ? (
            <button
              type="button"
              className="vet-cockpit-action-btn vet-cockpit-action-btn--finish"
              disabled={completing}
              onClick={onComplete}
            >
              <CheckCircle2 size={16} aria-hidden />
              {completing ? 'Finalizando…' : 'Finalizar atendimento'}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
};

export default VetCockpitPatientPanel;
