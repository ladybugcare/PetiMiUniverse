import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  BedDouble,
  ChevronRight,
  FileSearch,
  FlaskConical,
  Home,
  Paperclip,
  Pill,
  Scissors,
  Share2,
  Stethoscope,
  Syringe,
  User,
} from 'lucide-react';
import { useAlert } from '../../../components/AlertProvider';
import { HubLoading } from '../../../components/HubLoading';
import { HubSearchableCombobox } from '../../../components/HubSearchableCombobox';
import { HubTabs } from '../../../components/HubTabs';
import {
  HubImageLightbox,
  isImageMimeType,
  type HubLightboxImage,
} from '../../../components/HubImageLightbox';
import { ClinicRecordsTermsPanel } from './ClinicRecordsTermsPanel';
import { HubPrescriptionHistoryList } from '../../../components/clinical/HubPrescriptionHistoryList';
import { HubPreventiveApplyPanel } from '../HubPreventiveApplyPanel';
import {
  hubClinicalApi,
  type HubClinicalAttachment,
  type HubClinicalCase,
  type HubClinicalExam,
  type HubClinicalTimelineEvent,
  type HubDeworming,
  type HubEncounter,
  type HubHospitalization,
  type HubPetClinicalFlag,
  type HubPrescription,
  type HubSpecialistReferral,
  type HubSurgery,
  type HubVaccination,
} from '../../../api/hubClinicalApi';
import type { HubPet, HubPetProfileChange } from '../../../api/hubPetsApi';
import { attachmentPublicUrl, formatHubClinicalExamStatus, formatPrescriptionLine } from '../clinicalDisplay';
import { clinicalCaseDisplayTitle, clinicalCaseTitleFallbacks } from '../clinicalCaseTitle';
import { petAgeDetailedLabel } from '../../pets/petAge';
import { PetBehaviorTagsPicker } from '../../pets/PetBehaviorTagsPicker';
import { PetBehaviorTagsDisplay } from '../../pets/PetBehaviorTagsDisplay';
import { PetProfileHistoryList } from '../../pets/PetProfileHistoryList';
import { PET_CLINICAL_FLAG_OPTIONS, defaultClinicalFlagLabel, neuteredLabel } from '../../pets/petClinicalFlags';
import { behaviorTagLabel } from '../../pets/petBehaviorTags';
import { hasValidPetDeath, isPetEligibleForNewOp, petSituationLabel } from '../../pets/petDeath';
import { sexLabel } from '../vet-cockpit/vetCockpitUtils';
import { HubPetAvatar } from '../../../components/HubPetAvatar';
import { HOSP_STATUS_LABEL } from '../hospital/hospDisplay';
import { SURGERY_STATUS_LABEL } from '../surgery/surgDisplay';
import {
  CLINIC_RECORDS_TABS,
  clinicRecordsTabBadge,
  encounterStatusLabel,
  encounterTypeLabel,
  examLabKindLabel,
  examStatusTone,
  formatRecordDate,
  formatRecordDateTime,
  referralPriorityLabel,
  referralStatusLabel,
  vaccineSourceLabel,
  type ClinicRecordsTabId,
} from './clinicRecordsUtils';
import { ClinicRecordsExamResultModal } from './ClinicRecordsExamResultModal';
import { canRegisterExamResult, examNeedsResultAttachment } from './registerExamResult';
import './clinic-records.css';

type Props = {
  pet?: HubPet;
  loading: boolean;
  refreshing?: boolean;
  tab: ClinicRecordsTabId;
  onTabChange: (tab: ClinicRecordsTabId) => void;
  canWrite: boolean;
  canWritePets: boolean;
  clinicId: string | null;
  cases: HubClinicalCase[];
  encounters: HubEncounter[];
  timelineEvents: HubClinicalTimelineEvent[];
  flags: HubPetClinicalFlag[];
  prescriptions: HubPrescription[];
  vaccinations: HubVaccination[];
  attachments: HubClinicalAttachment[];
  exams: HubClinicalExam[];
  referrals: HubSpecialistReferral[];
  surgeries: HubSurgery[];
  hospitalizations: HubHospitalization[];
  profileChanges: HubPetProfileChange[];
  newFlagKey: string;
  newFlagLabel: string;
  onNewFlagKeyChange: (value: string) => void;
  onNewFlagLabelChange: (value: string) => void;
  startingEncounter: boolean;
  savingFicha: boolean;
  onStartEncounter: () => void;
  /** Abre/cria atendimento e cai em Solicitações → Exames. */
  onRequestExamOrder: () => void;
  /** Abre/cria atendimento e cai em Solicitações → Encaminhamentos. */
  onRequestReferral: () => void;
  onAddFlag: () => void;
  onRemoveFlag: (flag: HubPetClinicalFlag) => void;
  onSaveHealthFicha: (patch: { neutered?: boolean | null; behavior_tags?: string[] | null }) => void;
  onExamResultSaved?: () => void;
  onPreventiveCompleted?: () => void;
};

function caseStatusLabel(status: HubClinicalCase['status']): string {
  if (status === 'active') return 'Ativo';
  if (status === 'monitoring') return 'Monitoramento';
  if (status === 'resolved') return 'Resolvido';
  return 'Cancelado';
}

const CASE_STATUS_ORDER: Record<HubClinicalCase['status'], number> = {
  active: 0,
  monitoring: 1,
  resolved: 2,
  cancelled: 3,
};

function sortCases(items: HubClinicalCase[]): HubClinicalCase[] {
  return [...items].sort((a, b) => {
    const byStatus = CASE_STATUS_ORDER[a.status] - CASE_STATUS_ORDER[b.status];
    if (byStatus !== 0) return byStatus;
    return new Date(b.opened_at).getTime() - new Date(a.opened_at).getTime();
  });
}

function RecordFacts({ facts }: { facts: Array<{ label: string; value: string }> }) {
  if (facts.length === 0) return null;
  return (
    <dl className="hub-rx-med__facts">
      {facts.map((fact) => (
        <div key={`${fact.label}-${fact.value}`} className="hub-rx-med__fact">
          <dt>{fact.label}</dt>
          <dd>{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RecordGroup({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="hub-rx-group" aria-label={hint ? `${title} — ${hint}` : title}>
      <header className="hub-rx-group__head">
        <h3 className="hub-rx-group__title">{title}</h3>
        {hint ? <p className="hub-rx-group__hint">{hint}</p> : null}
      </header>
      {children}
    </section>
  );
}

function TabEmpty({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="hub-clinic-records__empty">
      <p className="hub-clinic-records__empty-title">{title}</p>
      {hint ? <p className="hub-clinic-records__empty-hint">{hint}</p> : null}
      {action ? <div className="hub-clinic-records__empty-action">{action}</div> : null}
    </div>
  );
}

const ClinicRecordsDetail: React.FC<Props> = ({
  pet,
  loading,
  refreshing = false,
  tab,
  onTabChange,
  canWrite,
  canWritePets,
  clinicId,
  cases,
  encounters,
  timelineEvents,
  flags,
  prescriptions,
  vaccinations,
  attachments,
  exams,
  referrals,
  surgeries,
  hospitalizations,
  profileChanges,
  newFlagKey,
  newFlagLabel,
  onNewFlagKeyChange,
  onNewFlagLabelChange,
  startingEncounter,
  savingFicha,
  onStartEncounter,
  onRequestExamOrder,
  onRequestReferral,
  onAddFlag,
  onRemoveFlag,
  onSaveHealthFicha,
  onExamResultSaved,
  onPreventiveCompleted,
}) => {
  const [resultExam, setResultExam] = useState<HubClinicalExam | null>(null);
  const [resultAttachmentOnly, setResultAttachmentOnly] = useState(false);
  const [preventiveOpen, setPreventiveOpen] = useState(false);
  const [dewormings, setDewormings] = useState<HubDeworming[]>([]);
  const [lightbox, setLightbox] = useState<{ images: HubLightboxImage[]; index: number } | null>(null);
  const { showConfirm, showError, showSuccess } = useAlert();
  const navigate = useNavigate();

  const orphanAttachments = useMemo(
    () => attachments.filter((a) => !a.hub_exam_id || !exams.some((ex) => ex.id === a.hub_exam_id)),
    [attachments, exams],
  );
  const orphanImages = useMemo(
    () => orphanAttachments.filter((a) => isImageMimeType(a.mime_type)),
    [orphanAttachments],
  );
  const orphanFiles = useMemo(
    () => orphanAttachments.filter((a) => !isImageMimeType(a.mime_type)),
    [orphanAttachments],
  );

  const reversePreventive = (
    kind: 'vaccination' | 'deworming',
    id: string,
    label: string,
    opts?: { fromCarteirinha?: boolean },
  ) => {
    if (!clinicId || !pet?.id) return;
    const petId = pet.id;
    const fromCarteirinha = Boolean(opts?.fromCarteirinha);
    showConfirm(
      fromCarteirinha
        ? `Remover «${label}» do histórico da carteirinha? Não mexe em estoque nem comanda.`
        : `Estornar «${label}»? Por segurança sanitária, o medicamento NÃO retorna automaticamente ao estoque vendável (estorno registrado como aplicado/consumido). Se a cobrança já foi faturada, estorne antes no Financeiro.`,
      () => {
        const call =
          kind === 'vaccination'
            ? hubClinicalApi.reverseVaccination(clinicId, id, { stock_disposition: 'applied' })
            : hubClinicalApi.reverseDeworming(clinicId, id, { stock_disposition: 'applied' });
        void call
          .then((res) => {
            showSuccess(
              fromCarteirinha
                ? 'Registro removido da carteirinha.'
                : res.stock_restored
                  ? 'Aplicação estornada; estoque reposto (erro de lançamento).'
                  : 'Aplicação estornada (sem retorno ao estoque vendável).',
            );
            void hubClinicalApi
              .listDewormings(clinicId, { petId })
              .then((r) => setDewormings(r.dewormings ?? []))
              .catch(() => undefined);
            onPreventiveCompleted?.();
          })
          .catch((e: unknown) => {
            showError(
              (e as Error)?.message ||
                (fromCarteirinha ? 'Erro ao remover da carteirinha' : 'Erro ao estornar aplicação'),
            );
          });
      },
      fromCarteirinha ? 'Remover da carteirinha' : 'Estornar aplicação',
    );
  };

  useEffect(() => {
    if (!clinicId || !pet?.id) return;
    let cancelled = false;
    setDewormings([]);
    void hubClinicalApi
      .listDewormings(clinicId, { petId: pet.id })
      .then((r) => {
        if (!cancelled) setDewormings(r.dewormings ?? []);
      })
      .catch(() => {
        if (!cancelled) setDewormings([]);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, pet?.id, vaccinations.length]);

  if (loading && !refreshing && !pet) {
    return (
      <div className="hub-clinic-records__detail">
        <HubLoading variant="block" label="Carregando prontuário…" />
      </div>
    );
  }

  if (!pet) {
    return (
      <div className="hub-clinic-records__detail hub-clinic-records__detail--empty">
        <FileSearch size={32} aria-hidden />
        <p>Escolha um pet na lista para abrir o prontuário.</p>
        <p className="hub-clientes__muted">
          Busque por nome, tutor ou espécie. A operação do dia fica em{' '}
          <Link to="/hub/clinica" className="hub-clientes__link">
            Consultório
          </Link>
          .
        </p>
      </div>
    );
  }

  if (loading && !refreshing) {
    return (
      <div className="hub-clinic-records__detail">
        <HubLoading variant="block" label="Carregando prontuário…" />
      </div>
    );
  }

  const activeCasesCount = cases.filter((c) => c.status === 'active' || c.status === 'monitoring').length;
  const guardianName = pet.primary_guardian?.guardian_name;
  const guardianId = pet.primary_guardian?.guardian_id ?? null;
  const deceased = hasValidPetDeath(pet);
  const situation = petSituationLabel(pet);
  const canStartNewOps = canWrite && isPetEligibleForNewOp(pet);
  const examsBundleCount = exams.length + referrals.length + attachments.length;
  const metaParts = [
    pet.breed || pet.species || null,
    sexLabel(pet.sex),
    petAgeDetailedLabel(pet.birth_date ?? null),
    pet.neutered === true || pet.neutered === false ? `Castrado(a): ${neuteredLabel(pet.neutered)}` : null,
    situation !== 'Ativo' ? situation : null,
  ].filter((part) => part && part !== '—');

  const tabCounts: Partial<Record<ClinicRecordsTabId, number>> = {
    casos: activeCasesCount,
    timeline: encounters.length,
    prescricoes: prescriptions.length,
    vacinas: vaccinations.length + dewormings.length,
    cirurgias: surgeries.length,
    internacoes: hospitalizations.length,
    exames: examsBundleCount,
    flags: flags.length,
  };
  const tabItems = CLINIC_RECORDS_TABS.map((item) => ({
    ...item,
    badge: clinicRecordsTabBadge(tabCounts[item.id] ?? 0),
  }));

  return (
    <div className="hub-clinic-records__detail hub-clinic-records__detail--with-footer hub-loading-host">
      {refreshing ? <HubLoading variant="banner" label="Atualizando prontuário…" /> : null}
      <div className="hub-clinic-records__detail-scroll">
        <header className="hub-clinic-records__header">
          <div className="hub-clinic-records__title-row">
            <HubPetAvatar
              name={pet.name}
              avatarUrl={pet.avatar_url}
              className="hub-clinic-records__avatar hub-clinic-records__avatar--lg"
            />
            <div className="hub-clinic-records__title-text">
              <h1 className="hub-clinic-records__pet-name">
                <Link
                  to={`/hub/pets/${pet.id}`}
                  className="hub-clinic-records__pet-name-link"
                  title="Abrir perfil do pet"
                >
                  {pet.name}
                </Link>
                {deceased ? (
                  <span className="hub-clinic-records__sit-badge hub-clinic-records__sit-badge--deceased hub-clinic-records__sit-badge--inline">
                    Falecido
                  </span>
                ) : null}
              </h1>
              {guardianName ? (
                guardianId ? (
                  <Link
                    to={`/hub/clientes/${guardianId}`}
                    className="hub-clinic-records__tutor-link"
                    title="Abrir perfil do tutor"
                  >
                    <User size={14} strokeWidth={2} aria-hidden />
                    <span>{guardianName}</span>
                  </Link>
                ) : (
                  <p className="hub-clinic-records__tutor-link hub-clinic-records__tutor-link--static">
                    <User size={14} strokeWidth={2} aria-hidden />
                    <span>{guardianName}</span>
                  </p>
                )
              ) : (
                <p className="hub-clinic-records__tutor-link hub-clinic-records__tutor-link--muted">
                  <User size={14} strokeWidth={2} aria-hidden />
                  <span>Sem tutor principal</span>
                </p>
              )}
              {metaParts.length > 0 ? (
                <p className="hub-clinic-records__pet-meta">{metaParts.join(' · ')}</p>
              ) : null}
            </div>
          </div>

          {flags.length > 0 || (pet.behavior_tags?.length ?? 0) > 0 ? (
            <div className="hub-clinic-records__alerts" aria-label="Alertas do pet">
              {flags.map((f) => (
                <span key={f.flag_key} className="hub-clinic-alert-chip">
                  {f.label || defaultClinicalFlagLabel(f.flag_key)}
                </span>
              ))}
              {(pet.behavior_tags ?? []).map((t) => (
                <span key={`b-${t}`} className="hub-clinic-alert-chip hub-clinic-alert-chip--behavior">
                  {behaviorTagLabel(t)}
                </span>
              ))}
            </div>
          ) : null}

        </header>

        <HubTabs
          className="hub-clinic-records__tabs"
          ariaLabel="Seções do prontuário"
          variant="page"
          activeId={tab}
          onTabChange={(id) => onTabChange(id as ClinicRecordsTabId)}
          items={tabItems}
        />

        {tab === 'casos' ? (
          <div className="hub-clinic-records__section">
            {cases.length === 0 ? (
              <TabEmpty
                title="Nenhum caso clínico ainda"
                hint="Os casos aparecem quando um atendimento é aberto e vinculado a um problema clínico."
                action={
                  canStartNewOps ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                      disabled={startingEncounter}
                      onClick={onStartEncounter}
                    >
                      <Stethoscope size={14} aria-hidden />
                      Iniciar atendimento
                    </button>
                  ) : null
                }
              />
            ) : (
              <div className="hub-clinic-records__cases">
                {sortCases(cases).map((c) => {
                  const open = c.status === 'active' || c.status === 'monitoring';
                  return (
                    <article
                      key={c.id}
                      className={[
                        'hub-clinic-records__case',
                        'hub-clinic-records__case--clickable',
                        open ? 'hub-clinic-records__case--open' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => navigate(`/hub/clinica/casos/${c.id}`)}
                    >
                      <div className="hub-clinic-records__case-main">
                        <div className="hub-clinic-records__card-head">
                          <strong className="hub-clinic-records__card-title">
                            {clinicalCaseDisplayTitle(c.title, clinicalCaseTitleFallbacks(encounters, c.id))}
                          </strong>
                          <span className={`hub-clinic-cases__badge hub-clinic-cases__badge--${c.status}`}>
                            {caseStatusLabel(c.status)}
                          </span>
                        </div>
                        {c.summary ? <p className="hub-clinic-records__card-body">{c.summary}</p> : null}
                        <p className="hub-clinic-records__card-meta">
                          Aberto em {formatRecordDate(c.opened_at)}
                          {c.closed_at ? ` · Fechado em ${formatRecordDate(c.closed_at)}` : ''}
                        </p>
                      </div>
                      <Link
                        to={`/hub/clinica/casos/${c.id}`}
                        className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm hub-clinic-records__case-action"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Ver caso
                        <ChevronRight size={14} aria-hidden />
                      </Link>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'timeline' ? (
          <div className="hub-clinic-records__section">
            {timelineEvents.length === 0 && encounters.length === 0 ? (
              <TabEmpty
                title="Sem histórico clínico"
                hint="Consultas, procedimentos e demais eventos deste pet aparecem aqui."
                action={
                  canStartNewOps ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                      disabled={startingEncounter}
                      onClick={onStartEncounter}
                    >
                      <Stethoscope size={14} aria-hidden />
                      Iniciar atendimento
                    </button>
                  ) : null
                }
              />
            ) : timelineEvents.length > 0 ? (
              <ol className="hub-clinic-records__timeline">
                {timelineEvents.map((ev) => (
                  <li key={ev.id} className="hub-clinic-records__timeline-item">
                    <span className="hub-clinic-records__timeline-dot" aria-hidden />
                    <div className="hub-clinic-records__timeline-body">
                      <strong>{ev.title}</strong>
                      {ev.body ? <p className="hub-clinic-records__card-body">{ev.body}</p> : null}
                      <p className="hub-clinic-records__card-meta">
                        {formatRecordDateTime(ev.event_at)}
                        {ev.created_by_member ? ` · ${ev.created_by_member.full_name}` : ''}
                      </p>
                      {ev.hub_encounter_id ? (
                        <Link
                          to={`/hub/clinica/atendimentos/${ev.hub_encounter_id}`}
                          className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                        >
                          Abrir atendimento
                          <ChevronRight size={14} aria-hidden />
                        </Link>
                      ) : ev.hub_case_id ? (
                        <Link
                          to={`/hub/clinica/casos/${ev.hub_case_id}`}
                          className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                        >
                          Ver caso
                          <ChevronRight size={14} aria-hidden />
                        </Link>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="hub-clinic-records__cases">
                {[...encounters]
                  .sort(
                    (a, b) =>
                      new Date(b.started_at || 0).getTime() - new Date(a.started_at || 0).getTime(),
                  )
                  .map((e) => (
                    <article
                      key={e.id}
                      className="hub-clinic-records__case hub-clinic-records__case--clickable"
                      onClick={() => navigate(`/hub/clinica/atendimentos/${e.id}`)}
                    >
                      <div className="hub-clinic-records__case-main">
                        <div className="hub-clinic-records__card-head">
                          <strong className="hub-clinic-records__card-title">
                            {encounterTypeLabel(e.encounter_type)}
                          </strong>
                          <span className={`hub-clinic-records__status hub-clinic-records__status--${e.status}`}>
                            {encounterStatusLabel(e.status)}
                          </span>
                        </div>
                        <p className="hub-clinic-records__card-body">
                          {e.chief_complaint || e.summary_notes || 'Sem descrição.'}
                        </p>
                        <p className="hub-clinic-records__card-meta">{formatRecordDateTime(e.started_at)}</p>
                      </div>
                      <Link
                        to={`/hub/clinica/atendimentos/${e.id}`}
                        className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm hub-clinic-records__case-action"
                        onClick={(ev) => ev.stopPropagation()}
                      >
                        Abrir atendimento
                        <ChevronRight size={14} aria-hidden />
                      </Link>
                    </article>
                  ))}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'prescricoes' ? (
          <div className="hub-clinic-records__section">
            {canStartNewOps && pet && prescriptions.length > 0 ? (
              <div className="hub-clinic-records__section-actions">
                <Link
                  to={`/hub/clinica/receitas/nova?petId=${encodeURIComponent(pet.id)}`}
                  className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                >
                  <Pill size={14} aria-hidden />
                  Receita rápida
                </Link>
              </div>
            ) : null}
            {prescriptions.length === 0 ? (
              <TabEmpty
                title="Nenhuma prescrição ou receita"
                hint="Receitas emitidas neste prontuário ficam listadas aqui."
                action={
                  canStartNewOps && pet ? (
                    <Link
                      to={`/hub/clinica/receitas/nova?petId=${encodeURIComponent(pet.id)}`}
                      className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                    >
                      <Pill size={14} aria-hidden />
                      Receita rápida
                    </Link>
                  ) : null
                }
              />
            ) : clinicId ? (
              <HubPrescriptionHistoryList
                prescriptions={prescriptions}
                clinicId={clinicId}
                canWrite={canWrite}
              />
            ) : (
              <ul className="hub-clinic-records__list">
                {prescriptions.map((p) => (
                  <li key={p.id}>{formatPrescriptionLine(p)}</li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {tab === 'vacinas' ? (
          <div className="hub-clinic-records__section">
            {canStartNewOps && (vaccinations.length > 0 || dewormings.length > 0) ? (
              <div className="hub-clinic-records__section-actions">
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                  onClick={() => setPreventiveOpen(true)}
                >
                  <Syringe size={14} aria-hidden />
                  Vacinar / vermifugar
                </button>
              </div>
            ) : null}
            {vaccinations.length === 0 && dewormings.length === 0 ? (
              <TabEmpty
                title="Nenhuma vacina ou vermifugação"
                hint="Aplicações da clínica e da carteirinha entram neste histórico."
                action={
                  canStartNewOps ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                      onClick={() => setPreventiveOpen(true)}
                    >
                      <Syringe size={14} aria-hidden />
                      Vacinar / vermifugar
                    </button>
                  ) : null
                }
              />
            ) : (
              <div className="hub-rx-history-list">
                {(['clinic', 'external'] as const).map((group) => {
                  const rows = [...vaccinations]
                    .filter((v) => (group === 'external' ? v.source === 'external' : v.source !== 'external'))
                    .sort(
                      (a, b) =>
                        new Date(b.administered_at || 0).getTime() - new Date(a.administered_at || 0).getTime(),
                    );
                  if (rows.length === 0) return null;
                  return (
                    <RecordGroup
                      key={group}
                      title={group === 'external' ? 'Carteirinha' : 'Vacinas na clínica'}
                      hint={
                        group === 'external'
                          ? 'Histórico transcrito da carteirinha (sem estoque/comanda)'
                          : 'Aplicadas no atendimento'
                      }
                    >
                      <ul className="hub-rx-cards">
                        {rows.map((v) => (
                          <li
                            key={v.id}
                            className={`hub-rx-card ${group === 'external' ? 'hub-rx-card--home' : 'hub-rx-card--clinic'}`}
                          >
                            <div className="hub-rx-card__head">
                              <span className={`hub-rx-kind ${group === 'external' ? 'hub-rx-kind--home' : 'hub-rx-kind--clinic'}`}>
                                {group === 'external' ? <Home size={12} aria-hidden /> : <Syringe size={12} aria-hidden />}
                                {group === 'external' ? 'Carteirinha' : vaccineSourceLabel(v.source)}
                              </span>
                              <span className="hub-clientes__muted hub-rx-card__date">
                                {formatRecordDate(v.administered_at)}
                              </span>
                            </div>
                            <strong className="hub-rx-med__name">{v.vaccine_name}</strong>
                            <RecordFacts
                              facts={[
                                { label: 'Aplicada', value: formatRecordDate(v.administered_at) },
                                v.next_dose_at ? { label: 'Próxima dose', value: formatRecordDate(v.next_dose_at) } : null,
                                v.batch_number ? { label: 'Lote', value: v.batch_number } : null,
                                v.expiry_date ? { label: 'Validade', value: formatRecordDate(v.expiry_date) } : null,
                              ].filter((f): f is { label: string; value: string } => Boolean(f))}
                            />
                            {v.notes ? <p className="hub-rx-card__notes">{v.notes}</p> : null}
                            {canWrite && clinicId ? (
                              <div className="hub-clinic-records__chip-row">
                                <button
                                  type="button"
                                  className={
                                    group === 'external'
                                      ? 'hub-clientes__btn hub-clientes__btn--danger-outline hub-clientes__btn--sm'
                                      : 'hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm'
                                  }
                                  onClick={() =>
                                    reversePreventive('vaccination', v.id, v.vaccine_name, {
                                      fromCarteirinha: group === 'external',
                                    })
                                  }
                                >
                                  {group === 'external' ? 'Remover' : 'Estornar'}
                                </button>
                              </div>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </RecordGroup>
                  );
                })}
                {dewormings.length > 0 ? (
                  <RecordGroup title="Vermifugações" hint="Na clínica (estoque e cobrança) ou da carteirinha">
                    <ul className="hub-rx-cards">
                      {[...dewormings]
                        .sort(
                          (a, b) =>
                            new Date(b.administered_at || 0).getTime() -
                            new Date(a.administered_at || 0).getTime(),
                        )
                        .map((d) => (
                          <li
                            key={d.id}
                            className={`hub-rx-card ${d.source === 'external' ? 'hub-rx-card--home' : 'hub-rx-card--clinic'}`}
                          >
                            <div className="hub-rx-card__head">
                              <span
                                className={`hub-rx-kind ${d.source === 'external' ? 'hub-rx-kind--home' : 'hub-rx-kind--clinic'}`}
                              >
                                {d.source === 'external' ? <Home size={12} aria-hidden /> : <Syringe size={12} aria-hidden />}
                                {d.source === 'external' ? 'Vermífugo (carteirinha)' : 'Vermífugo'}
                              </span>
                              <span className="hub-clientes__muted hub-rx-card__date">
                                {formatRecordDate(d.administered_at)}
                              </span>
                            </div>
                            <strong className="hub-rx-med__name">{d.product_name}</strong>
                            <RecordFacts
                              facts={[
                                { label: 'Aplicada', value: formatRecordDate(d.administered_at) },
                                d.next_dose_at
                                  ? { label: 'Próxima dose', value: formatRecordDate(d.next_dose_at) }
                                  : null,
                                d.batch_number ? { label: 'Lote', value: d.batch_number } : null,
                                d.expiry_date
                                  ? { label: 'Validade', value: formatRecordDate(d.expiry_date) }
                                  : null,
                              ].filter((f): f is { label: string; value: string } => Boolean(f))}
                            />
                            {d.notes ? <p className="hub-rx-card__notes">{d.notes}</p> : null}
                            {canWrite && clinicId ? (
                              <div className="hub-clinic-records__chip-row">
                                <button
                                  type="button"
                                  className={
                                    d.source === 'external'
                                      ? 'hub-clientes__btn hub-clientes__btn--danger-outline hub-clientes__btn--sm'
                                      : 'hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm'
                                  }
                                  onClick={() =>
                                    reversePreventive('deworming', d.id, d.product_name, {
                                      fromCarteirinha: d.source === 'external',
                                    })
                                  }
                                >
                                  {d.source === 'external' ? 'Remover' : 'Estornar'}
                                </button>
                              </div>
                            ) : null}
                          </li>
                        ))}
                    </ul>
                  </RecordGroup>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'cirurgias' ? (
          <div className="hub-clinic-records__section">
            {surgeries.length === 0 ? (
              <TabEmpty
                title="Nenhuma cirurgia neste prontuário"
                hint="Cirurgias agendadas, em andamento ou concluídas aparecem aqui."
                action={
                  canStartNewOps && pet ? (
                    <Link
                      to={`/hub/clinica?surgery=1&pet_id=${encodeURIComponent(pet.id)}`}
                      className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                    >
                      <Scissors size={14} aria-hidden />
                      Nova cirurgia
                    </Link>
                  ) : null
                }
              />
            ) : (
              <div className="hub-clinic-records__cases">
                {[...surgeries]
                  .sort(
                    (a, b) =>
                      new Date(b.completed_at || b.started_at || b.scheduled_at || 0).getTime() -
                      new Date(a.completed_at || a.started_at || a.scheduled_at || 0).getTime(),
                  )
                  .map((s) => (
                    <article
                      key={s.id}
                      className="hub-clinic-records__case hub-clinic-records__case--clickable"
                      onClick={() => navigate(`/hub/clinica/cirurgias/${s.id}`)}
                    >
                      <div className="hub-clinic-records__case-main">
                        <div className="hub-clinic-records__card-head">
                          <strong className="hub-clinic-records__card-title">{s.title}</strong>
                          <span className={`hub-dayboard__op-badge hub-dayboard__op-badge--${s.status}`}>
                            {SURGERY_STATUS_LABEL[s.status] || s.status}
                          </span>
                        </div>
                        <p className="hub-clinic-records__card-meta">
                          {s.completed_at
                            ? `Concluída em ${formatRecordDateTime(s.completed_at)}`
                            : s.scheduled_at
                              ? `Agendada para ${formatRecordDateTime(s.scheduled_at)}`
                              : 'Sem data'}
                          {s.anesthetic_risk ? ` · ASA ${s.anesthetic_risk}` : ''}
                        </p>
                      </div>
                      <div className="hub-clinic-records__case-actions">
                        <Link
                          to={`/hub/clinica/cirurgias/${s.id}`}
                          className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                          onClick={(e) => e.stopPropagation()}
                        >
                          Abrir ficha
                          <ChevronRight size={14} aria-hidden />
                        </Link>
                        {s.hub_case_id ? (
                          <Link
                            to={`/hub/clinica/casos/${s.hub_case_id}`}
                            className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                            onClick={(e) => e.stopPropagation()}
                          >
                            Ver caso
                            <ChevronRight size={14} aria-hidden />
                          </Link>
                        ) : null}
                      </div>
                    </article>
                  ))}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'internacoes' ? (
          <div className="hub-clinic-records__section">
            {hospitalizations.length === 0 ? (
              <TabEmpty
                title="Nenhuma internação neste prontuário"
                hint="Internações ativas e já encerradas ficam neste histórico."
                action={
                  canStartNewOps && pet ? (
                    <Link
                      to={`/hub/clinica?admit=1&pet_id=${encodeURIComponent(pet.id)}`}
                      className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                    >
                      <BedDouble size={14} aria-hidden />
                      Internar
                    </Link>
                  ) : null
                }
              />
            ) : (
              <div className="hub-clinic-records__cases">
                {[...hospitalizations]
                  .sort(
                    (a, b) =>
                      new Date(b.admitted_at || 0).getTime() - new Date(a.admitted_at || 0).getTime(),
                  )
                  .map((h) => {
                    const bed = h.hub_hospital_beds?.label || h.hub_hospital_beds?.code;
                    return (
                      <article
                        key={h.id}
                        className={[
                          'hub-clinic-records__case',
                          'hub-clinic-records__case--clickable',
                          h.status === 'active' ? 'hub-clinic-records__case--open' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onClick={() => navigate(`/hub/clinica/internacoes/${h.id}`)}
                      >
                        <div className="hub-clinic-records__case-main">
                          <div className="hub-clinic-records__card-head">
                            <strong className="hub-clinic-records__card-title">
                              {h.reason?.trim() || 'Internação'}
                            </strong>
                            <span className={`hub-dayboard__op-badge hub-dayboard__op-badge--${h.status === 'active' ? 'in_progress' : h.status}`}>
                              {HOSP_STATUS_LABEL[h.status] || h.status}
                            </span>
                          </div>
                          <p className="hub-clinic-records__card-meta">
                            Entrada {formatRecordDateTime(h.admitted_at)}
                            {h.discharged_at ? ` · Alta ${formatRecordDateTime(h.discharged_at)}` : ''}
                            {bed ? ` · Leito ${bed}` : h.status === 'active' ? ' · Sem leito' : ''}
                          </p>
                        </div>
                        <div className="hub-clinic-records__case-actions">
                          <Link
                            to={`/hub/clinica/internacoes/${h.id}`}
                            className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                            onClick={(e) => e.stopPropagation()}
                          >
                            Abrir ficha
                            <ChevronRight size={14} aria-hidden />
                          </Link>
                          {h.hub_case_id ? (
                            <Link
                              to={`/hub/clinica/casos/${h.hub_case_id}`}
                              className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                              onClick={(e) => e.stopPropagation()}
                            >
                              Ver caso
                              <ChevronRight size={14} aria-hidden />
                            </Link>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'exames' ? (
          <div className="hub-clinic-records__section">
            {canStartNewOps && (exams.length > 0 || referrals.length > 0 || attachments.length > 0) ? (
              <div className="hub-clinic-records__section-actions">
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                  disabled={startingEncounter}
                  onClick={onRequestExamOrder}
                >
                  <FlaskConical size={14} aria-hidden />
                  Pedir exame
                </button>
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                  disabled={startingEncounter}
                  onClick={onRequestReferral}
                >
                  <Share2 size={14} aria-hidden />
                  Encaminhar
                </button>
              </div>
            ) : null}
            {exams.length === 0 && referrals.length === 0 && attachments.length === 0 ? (
              <TabEmpty
                title="Nenhum exame, encaminhamento ou anexo"
                hint="O pedido fica vinculado a um atendimento deste pet."
                action={
                  canStartNewOps ? (
                    <>
                      <button
                        type="button"
                        className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                        disabled={startingEncounter}
                        onClick={onRequestExamOrder}
                      >
                        <FlaskConical size={14} aria-hidden />
                        Pedir exame
                      </button>
                      <button
                        type="button"
                        className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                        disabled={startingEncounter}
                        onClick={onRequestReferral}
                      >
                        <Share2 size={14} aria-hidden />
                        Encaminhar
                      </button>
                    </>
                  ) : null
                }
              />
            ) : (
              <div className="hub-rx-history-list">
                {exams.length > 0 ? (
                  <RecordGroup title="Exames" hint="Solicitados e resultados">
                    <ul className="hub-rx-cards">
                      {[...exams]
                        .sort(
                          (a, b) =>
                            new Date(b.requested_at || 0).getTime() - new Date(a.requested_at || 0).getTime(),
                        )
                        .map((ex) => {
                          const examFiles = attachments.filter((a) => a.hub_exam_id === ex.id);
                          return (
                            <li
                              key={ex.id}
                              className={`hub-rx-card ${ex.lab_kind === 'external' ? 'hub-rx-card--home' : 'hub-rx-card--clinic'}`}
                            >
                              <div className="hub-rx-card__head">
                                <span
                                  className={`hub-rx-kind ${ex.lab_kind === 'external' ? 'hub-rx-kind--home' : 'hub-rx-kind--clinic'}`}
                                >
                                  <FlaskConical size={12} aria-hidden />
                                  {examLabKindLabel(ex.lab_kind)}
                                </span>
                                <span className={`hub-clinic-records__status hub-clinic-records__status--${examStatusTone(ex.status)}`}>
                                  {formatHubClinicalExamStatus(ex.status)}
                                </span>
                              </div>
                              <strong className="hub-rx-med__name">{ex.exam_type}</strong>
                              <RecordFacts
                                facts={[
                                  ex.lab_name || ex.external_lab_name
                                    ? { label: 'Laboratório', value: ex.lab_name || ex.external_lab_name || '' }
                                    : null,
                                  { label: 'Solicitado', value: formatRecordDateTime(ex.requested_at) },
                                  ex.collected_at ? { label: 'Coletado', value: formatRecordDateTime(ex.collected_at) } : null,
                                  ex.result_at ? { label: 'Resultado', value: formatRecordDateTime(ex.result_at) } : null,
                                  ex.urgency === 'urgent' ? { label: 'Prioridade', value: 'Urgente' } : null,
                                  ex.requested_by_member?.full_name
                                    ? { label: 'Solicitado por', value: ex.requested_by_member.full_name }
                                    : null,
                                ].filter((f): f is { label: string; value: string } => Boolean(f))}
                              />
                              {ex.clinical_indication ? (
                                <p className="hub-rx-card__notes">{ex.clinical_indication}</p>
                              ) : null}
                              {ex.result_text ? <p className="hub-rx-card__notes">{ex.result_text}</p> : null}
                              <div className="hub-clinic-records__chip-row">
                                {canWrite && clinicId && pet && canRegisterExamResult(ex) ? (
                                  <button
                                    type="button"
                                    className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                                    onClick={() => {
                                      setResultAttachmentOnly(false);
                                      setResultExam(ex);
                                    }}
                                  >
                                    Registrar resultado
                                  </button>
                                ) : null}
                                {canWrite &&
                                clinicId &&
                                pet &&
                                examNeedsResultAttachment(ex, attachments) ? (
                                  <button
                                    type="button"
                                    className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                                    onClick={() => {
                                      setResultAttachmentOnly(true);
                                      setResultExam(ex);
                                    }}
                                  >
                                    Anexar PDF do laudo
                                  </button>
                                ) : null}
                                {ex.hub_encounter_id ? (
                                  <Link
                                    to={`/hub/clinica/atendimentos/${ex.hub_encounter_id}`}
                                    className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                                  >
                                    Ver atendimento
                                    <ChevronRight size={14} aria-hidden />
                                  </Link>
                                ) : null}
                                {ex.external_result_url ? (
                                  <a
                                    href={ex.external_result_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                                  >
                                    Resultado externo
                                    <ChevronRight size={14} aria-hidden />
                                  </a>
                                ) : null}
                                {examFiles.map((a) => (
                                  <a
                                    key={a.id}
                                    href={attachmentPublicUrl(a.storage_path)}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                                  >
                                    <Paperclip size={14} aria-hidden />
                                    {a.title || a.file_name}
                                  </a>
                                ))}
                              </div>
                            </li>
                          );
                        })}
                    </ul>
                  </RecordGroup>
                ) : null}

                {referrals.length > 0 ? (
                  <RecordGroup title="Encaminhamentos" hint="Para especialista">
                    <ul className="hub-rx-cards">
                      {[...referrals]
                        .sort(
                          (a, b) =>
                            new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime(),
                        )
                        .map((ref) => (
                          <li
                            key={ref.id}
                            className={`hub-rx-card ${ref.priority === 'urgent' ? 'hub-rx-card--mixed' : 'hub-rx-card--home'}`}
                          >
                            <div className="hub-rx-card__head">
                              <span className={`hub-rx-kind ${ref.priority === 'urgent' ? 'hub-rx-kind--mixed' : 'hub-rx-kind--home'}`}>
                                <Share2 size={12} aria-hidden />
                                Encaminhamento
                              </span>
                              <span
                                className={`hub-clinic-records__status hub-clinic-records__status--${
                                  ref.status === 'cancelled' ? 'cancelled' : ref.status === 'issued' ? 'completed' : 'waiting'
                                }`}
                              >
                                {referralStatusLabel(ref.status)}
                              </span>
                            </div>
                            <strong className="hub-rx-med__name">{ref.specialty}</strong>
                            <RecordFacts
                              facts={[
                                { label: 'Prioridade', value: referralPriorityLabel(ref.priority) },
                                ref.specialist_name ? { label: 'Especialista', value: ref.specialist_name } : null,
                                ref.specialist_contact ? { label: 'Contato', value: ref.specialist_contact } : null,
                                { label: 'Solicitado', value: formatRecordDateTime(ref.created_at) },
                                ref.requested_by_member?.full_name
                                  ? { label: 'Por', value: ref.requested_by_member.full_name }
                                  : null,
                              ].filter((f): f is { label: string; value: string } => Boolean(f))}
                            />
                            {ref.referral_reason ? <p className="hub-rx-card__notes">{ref.referral_reason}</p> : null}
                            {ref.clinical_summary ? <p className="hub-rx-card__notes">{ref.clinical_summary}</p> : null}
                            {ref.hub_encounter_id ? (
                              <Link
                                to={`/hub/clinica/atendimentos/${ref.hub_encounter_id}`}
                                className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                              >
                                Ver atendimento
                                <ChevronRight size={14} aria-hidden />
                              </Link>
                            ) : null}
                          </li>
                        ))}
                    </ul>
                  </RecordGroup>
                ) : null}

                {orphanAttachments.length > 0 ? (
                  <RecordGroup title="Anexos" hint="Fotos e arquivos do atendimento">
                    {orphanImages.length > 0 ? (
                      <div className="hub-cws-attach-grid" style={{ marginBottom: orphanFiles.length ? 16 : 0 }}>
                        {orphanImages.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            className="hub-cws-attach-card hub-cws-attach-card--image"
                            onClick={() => {
                              const images: HubLightboxImage[] = orphanImages.map((img) => ({
                                src: attachmentPublicUrl(img.storage_path),
                                title: img.title || img.file_name,
                              }));
                              const index = Math.max(
                                0,
                                orphanImages.findIndex((img) => img.id === a.id),
                              );
                              setLightbox({ images, index });
                            }}
                          >
                            <span className="hub-cws-attach-card__thumb">
                              <img src={attachmentPublicUrl(a.storage_path)} alt="" loading="lazy" />
                            </span>
                            <span className="hub-cws-attach-card__name">{a.title || a.file_name}</span>
                            <span className="hub-cws-attach-card__meta">
                              {a.uploaded_at ? formatRecordDateTime(a.uploaded_at) : 'Imagem'}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                    {orphanFiles.length > 0 ? (
                      <ul className="hub-rx-cards">
                        {orphanFiles.map((a) => (
                          <li key={a.id} className="hub-rx-card">
                            <div className="hub-rx-card__head">
                              <span className="hub-rx-kind hub-rx-kind--home">
                                <Paperclip size={12} aria-hidden />
                                Anexo
                              </span>
                              {a.uploaded_at ? (
                                <span className="hub-clientes__muted hub-rx-card__date">
                                  {formatRecordDateTime(a.uploaded_at)}
                                </span>
                              ) : null}
                            </div>
                            <strong className="hub-rx-med__name">{a.title || a.file_name}</strong>
                            <a
                              href={attachmentPublicUrl(a.storage_path)}
                              target="_blank"
                              rel="noreferrer"
                              className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                            >
                              Abrir anexo
                              <ChevronRight size={14} aria-hidden />
                            </a>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </RecordGroup>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {tab === 'termos' ? (
          clinicId ? (
            <ClinicRecordsTermsPanel
              clinicId={clinicId}
              petId={pet.id}
              canWrite={canWrite}
              deceasedAt={deceased ? pet.deceased_at ?? null : null}
              eligibility={{
                hasPreventive: vaccinations.length > 0 || dewormings.length > 0,
                hasSurgery: surgeries.length > 0,
                hasHospitalization: hospitalizations.length > 0,
                hasAlta: hospitalizations.some(
                  (h) =>
                    Boolean(h.discharged_at) ||
                    h.status === 'discharged' ||
                    h.status === 'death' ||
                    h.status === 'transferred',
                ),
                hasConsulta: encounters.length > 0,
                isDeceased: deceased,
              }}
            />
          ) : (
            <div className="hub-clinic-records__section">
              <p className="hub-clinic-records__tab-empty">
                Clínica não identificada para carregar os termos.
              </p>
            </div>
          )
        ) : null}

        {tab === 'flags' ? (
          <div className="hub-clinic-records__section hub-clinic-records__flags">
            <section className="hub-clinic-records__block">
              <h3>Castrado(a)</h3>
              <p className="hub-clinic-records__card-meta">
                {pet.neutered === true || pet.neutered === false
                  ? `Atual: ${neuteredLabel(pet.neutered)}`
                  : 'Ainda não informado'}
              </p>
              {canWritePets ? (
                <div className="hub-clinic-records__chip-row" role="group" aria-label="Castrado ou não">
                  <button
                    type="button"
                    className={[
                      'hub-clientes__btn hub-clientes__btn--sm',
                      pet.neutered === true ? 'hub-clientes__btn--primary' : 'hub-clientes__btn--outline',
                    ].join(' ')}
                    disabled={savingFicha || pet.neutered === true}
                    aria-pressed={pet.neutered === true}
                    onClick={() => onSaveHealthFicha({ neutered: true })}
                  >
                    Sim
                  </button>
                  <button
                    type="button"
                    className={[
                      'hub-clientes__btn hub-clientes__btn--sm',
                      pet.neutered === false ? 'hub-clientes__btn--primary' : 'hub-clientes__btn--outline',
                    ].join(' ')}
                    disabled={savingFicha || pet.neutered === false}
                    aria-pressed={pet.neutered === false}
                    onClick={() => onSaveHealthFicha({ neutered: false })}
                  >
                    Não
                  </button>
                </div>
              ) : null}
            </section>

            <section className="hub-clinic-records__block">
              <h3>Alertas clínicos</h3>
              {flags.length === 0 ? (
                <p className="hub-clientes__muted">Nenhum alerta ativo. Alergias e condições importantes aparecem no topo do prontuário.</p>
              ) : (
                <ul className="hub-clinic-records__flag-list">
                  {flags.map((f) => (
                    <li key={f.flag_key}>
                      <span>
                        <strong>{f.label || defaultClinicalFlagLabel(f.flag_key)}</strong>
                        {f.label && f.label !== defaultClinicalFlagLabel(f.flag_key) ? (
                          <span className="hub-clientes__muted"> · {defaultClinicalFlagLabel(f.flag_key)}</span>
                        ) : null}
                      </span>
                      {canWrite ? (
                        <button
                          type="button"
                          className="hub-clientes__link-btn"
                          onClick={() => onRemoveFlag(f)}
                        >
                          Remover
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {canWrite ? (
                <div className="hub-clinic-records__flag-form">
                  <label className="hub-clientes__label" htmlFor="clinic-records-flag-type">
                    Tipo de alerta
                    <HubSearchableCombobox
                      id="clinic-records-flag-type"
                      className="hub-combobox--clientes"
                      options={PET_CLINICAL_FLAG_OPTIONS.map((o) => ({
                        value: o.key,
                        label: o.label,
                      }))}
                      value={newFlagKey}
                      onChange={onNewFlagKeyChange}
                      clearable={false}
                      ariaLabel="Tipo de alerta"
                    />
                  </label>
                  <label className="hub-clientes__label" htmlFor="clinic-records-flag-label">
                    Descrição
                    <input
                      id="clinic-records-flag-label"
                      className="hub-clientes__input"
                      value={newFlagLabel}
                      onChange={(e) => onNewFlagLabelChange(e.target.value)}
                      placeholder={
                        newFlagKey === 'other'
                          ? 'Descreva o alerta'
                          : `Opcional. Ex.: ${defaultClinicalFlagLabel(newFlagKey)}`
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                    onClick={onAddFlag}
                    disabled={newFlagKey === 'other' && !newFlagLabel.trim()}
                  >
                    Adicionar alerta
                  </button>
                </div>
              ) : null}
            </section>

            <section className="hub-clinic-records__block">
              <h3>Comportamento</h3>
              {canWritePets ? (
                <PetBehaviorTagsPicker
                  value={pet.behavior_tags ?? []}
                  onChange={(behaviorTags) =>
                    onSaveHealthFicha({ behavior_tags: behaviorTags.length ? behaviorTags : [] })
                  }
                  variant="hub-pets-behavior"
                  disabled={savingFicha}
                />
              ) : (
                <PetBehaviorTagsDisplay tags={pet.behavior_tags ?? []} />
              )}
            </section>

            <section className="hub-clinic-records__block">
              <h3>Histórico da ficha</h3>
              <PetProfileHistoryList changes={profileChanges} />
            </section>
          </div>
        ) : null}
      </div>

      {canWrite ? (
        <div className="hub-clinic-records__footer" role="group" aria-label="Ações a partir do prontuário">
          {canStartNewOps ? (
            <>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary"
                disabled={startingEncounter}
                onClick={onStartEncounter}
              >
                <Stethoscope size={16} aria-hidden />
                {startingEncounter ? 'Abrindo…' : 'Iniciar atendimento'}
              </button>
              <div className="hub-clinic-records__footer-actions">
                <Link
                  to={`/hub/clinica/receitas/nova?petId=${encodeURIComponent(pet.id)}`}
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                >
                  <Pill size={16} aria-hidden />
                  Receita
                </Link>
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                  disabled={startingEncounter}
                  onClick={onRequestExamOrder}
                >
                  <FlaskConical size={16} aria-hidden />
                  Exames
                </button>
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                  disabled={startingEncounter}
                  onClick={onRequestReferral}
                >
                  <Share2 size={16} aria-hidden />
                  Encaminhar
                </button>
                <Link
                  to={`/hub/clinica?admit=1&pet_id=${encodeURIComponent(pet.id)}`}
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                >
                  <BedDouble size={16} aria-hidden />
                  Internar
                </Link>
                <Link
                  to={`/hub/clinica?surgery=1&pet_id=${encodeURIComponent(pet.id)}`}
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                >
                  <Scissors size={16} aria-hidden />
                  Cirurgia
                </Link>
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                  onClick={() => setPreventiveOpen(true)}
                >
                  <Syringe size={16} aria-hidden />
                  Vacinar
                </button>
              </div>
            </>
          ) : (
            <p className="hub-clinic-records__footer-note">
              {deceased
                ? 'Pet falecido — só consulta do histórico. Não há atendimento, cirurgia nem internação ativos ou novos.'
                : 'Pet arquivado — só consulta do histórico. Novos atendimentos, cirurgias e internações ficam bloqueados.'}
            </p>
          )}
        </div>
      ) : null}

      {canWrite && clinicId && pet ? (
        <HubPreventiveApplyPanel
          open={preventiveOpen}
          onClose={() => setPreventiveOpen(false)}
          clinicId={clinicId}
          petId={pet.id}
          petName={pet.name}
          guardianId={pet.primary_guardian?.guardian_id}
          onCompleted={() => {
            // Dewormings são locais; vacinas vêm do pai via onPreventiveCompleted → loadPetClinical.
            void hubClinicalApi.listDewormings(clinicId, { petId: pet.id }).then((r) => {
              setDewormings(r.dewormings ?? []);
            });
            onPreventiveCompleted?.();
          }}
        />
      ) : null}

      {canWrite && clinicId && pet ? (
        <ClinicRecordsExamResultModal
          open={Boolean(resultExam)}
          exam={resultExam}
          clinicId={clinicId}
          petId={pet.id}
          attachmentOnly={resultAttachmentOnly}
          onClose={() => {
            setResultExam(null);
            setResultAttachmentOnly(false);
          }}
          onSaved={() => {
            onExamResultSaved?.();
          }}
        />
      ) : null}

      <HubImageLightbox
        open={Boolean(lightbox)}
        images={lightbox?.images ?? []}
        index={lightbox?.index ?? 0}
        onClose={() => setLightbox(null)}
        onIndexChange={(next) => setLightbox((prev) => (prev ? { ...prev, index: next } : prev))}
      />
    </div>
  );
};

export default ClinicRecordsDetail;
