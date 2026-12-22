import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  BookOpen,
  Check,
  ClipboardList,
  FileText,
  History,
  LayoutList,
  MoreHorizontal,
  MessageSquare,
  Microscope,
  Paperclip,
  Plus,
  ImagePlus,
  HeartCrack,
  Stethoscope,
  Syringe,
  Coins,
  Scale,
  ShieldAlert,
  FlaskConical,
} from 'lucide-react';
import { RegisterPetDeathModal } from '../pets/RegisterPetDeathModal';
import { PetDeathReviewPanel } from '../pets/PetDeathReviewPanel';
import type { PetDeathType } from '../pets/petDeath';
import {
  hubPetsApi,
  shouldOpenPetDeathReview,
  type HubPetDeathPending,
} from '../../api/hubPetsApi';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { HubLoading } from '../../components/HubLoading';
import {
  HubImageLightbox,
  isImageMimeType,
  type HubLightboxImage,
} from '../../components/HubImageLightbox';
import { FinancialAdjustmentPendingBadge } from '../../components/FinancialAdjustmentPendingBadge';
import { CareLocationBadge } from '../../components/CareLocationFields';
import '../clientes/clientes.css';
import {
  hubClinicalApi,
  hubEncountersApi,
  hubClinicalExamsApi,
  hubSpecialistReferralsApi,
  type HubEncounter,
  type HubEncounterEvent,
  type HubPrescription,
  type HubClinicalAttachment,
  type HubClinicalExam,
  type HubVaccination,
} from '../../api/hubClinicalApi';
import CompleteEncounterCasePrompt from './CompleteEncounterCasePrompt.tsx';
import {
  applyCaseAfterCompleteChoice,
  buildCaseAfterCompletePrompt,
  caseAfterCompleteSuccessMessage,
  type CaseAfterCompleteChoice,
  type CaseAfterCompletePrompt,
} from './caseAfterCompletePrompt';
import { hubGuardiansApi } from '../../api/hubGuardiansApi';
import {
  consumePendingClinicalStartForPet,
  pendingStartResumePath,
} from './pendingClinicalStart';
import { unknownClinicalChartKeys } from './clinicalChartKeys';
import { HubWorkspacePrescriptions } from './HubWorkspacePrescriptions';
import { HubWorkspaceExamOrders } from './HubWorkspaceExamOrders';
import { HubWorkspaceSpecialistReferrals } from './HubWorkspaceSpecialistReferrals';
import { HubCwsStatusPills } from './HubCwsStatusPills';
import { HubWorkspaceVaccinations } from '../../components/clinical/HubWorkspaceVaccinations';
import { HubWorkspaceDewormings } from '../../components/clinical/HubWorkspaceDewormings';
import { HubClinicalTermsQuickList } from '../../components/clinical/HubClinicalTermsQuickList';
import { termFlowQuickListProps } from '../../api/hubClinicalTermFlows';
import { HubWorkspaceVaccineCard } from './HubWorkspaceVaccineCard';
import { HubWorkspaceInClinicMedications } from '../../components/clinical/HubWorkspaceInClinicMedications';
import { HubCwsTabbedCard, HubCwsTabPanel } from './HubCwsTabbedCard';
import {
  CWS_SECTION_CONTENT_EVENT,
  clearCwsSectionContent,
  HubCwsCollapsibleCard,
  readCwsSectionContent,
  requestCwsSectionExpand,
  useCwsSectionContentReport,
} from './HubCwsCollapsibleCard';
import { HubWorkspaceAplicadoRegistry } from './HubWorkspaceAplicadoRegistry';
import { HubWorkspaceEncounterServices } from './HubWorkspaceEncounterServices';
import { HubWorkspaceSolicitacoesRegistry } from './HubWorkspaceSolicitacoesRegistry';
import { HubWorkspaceAnamnesis } from './HubWorkspaceAnamnesis';
import { HubWorkspacePhysicalExam } from './HubWorkspacePhysicalExam';
import { asStringList } from './anamnesisOptions';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';
import type { HubComboboxOption } from '../../components/HubSearchableCombobox';
import {
  formatEventAt,
  formatEventBody,
  formatEventTitle,
  formatHubClinicalExamStatus,
  attachmentPublicUrl,
} from './clinicalDisplay';
import { clinicalCaseDisplayTitle } from './clinicalCaseTitle';
import {
  NEEDS_CLINICAL_CONTENT_COMPLETE_HINT,
  NEEDS_IDENTIFICATION_COMPLETE_HINT,
  resolveEncounterCompleteBlockReason,
  hasMeaningfulValue,
} from './clinicalCompleteBlockReason';
import { petAgeDetailedLabel } from '../pets/petAge';
import { EncounterMicrochip, EncounterTutorDetails } from './EncounterIdentityPanel';
import { PORTE_LABELS, type PetBodyPorteValue } from '../../utils/hubServiceTypesPricingMatrix';
import { useDebouncedSave, type ClinicalConflict } from '../../hooks/useDebouncedSave';
import { isOwnSaveRevisionAdvance } from '../../hooks/clinicalOpsQueue';
import './clinica-page.css';

// ── Debounced auto-save ──────────────────────────────────────────────────────
// (hook em ../../hooks/useDebouncedSave.ts)

function canonicalEncounterPrescription(enc: HubEncounter, prescriptions: HubPrescription[]): HubPrescription | null {
  const sameEncounter = prescriptions.filter(
    (p) =>
      p.hub_encounter_id === enc.id &&
      (p.status === undefined || p.status === 'active' || p.status === 'draft' || p.status === 'issued'),
  );
  sameEncounter.sort((a, b) => {
    const ta = new Date(a.prescribed_at || 0).getTime();
    const tb = new Date(b.prescribed_at || 0).getTime();
    return tb - ta;
  });
  return sameEncounter[0] ?? null;
}

const APLICADO_TAB_IDS = ['sec-medicacao', 'sec-vacinas', 'sec-vermifugacao'] as const;
const SOLICITACOES_TAB_IDS = ['sec-prescricoes', 'sec-exames', 'sec-encaminhamentos'] as const;

function navIdForSection(id: string): string {
  if (id === 'sec-aplicado' || (APLICADO_TAB_IDS as readonly string[]).includes(id)) return 'sec-aplicado';
  if (id === 'sec-solicitacoes' || (SOLICITACOES_TAB_IDS as readonly string[]).includes(id)) {
    return 'sec-solicitacoes';
  }
  return id;
}

const HUB_CWS_STATUS_ENCOUNTER: Record<string, { label: string; className: string }> = {
  waiting: { label: 'Aguardando', className: 'hub-cws-status--amber' },
  in_progress: { label: 'Em atendimento', className: 'hub-cws-status--green' },
  completed: { label: 'Finalizado', className: 'hub-cws-status--muted' },
  cancelled: { label: 'Cancelado', className: 'hub-cws-status--red' },
};

// ── Workspace principal ───────────────────────────────────────────────────────

export type HubClinicalWorkspaceProps = {
  encounterId: string;
  mode?: 'page' | 'drawer';
  onClose?: () => void;
  onCompleted?: () => void;
  initialSection?: string;
  hideFinancial?: boolean;
};

export const HubClinicalWorkspace: React.FC<HubClinicalWorkspaceProps> = ({
  encounterId,
  mode = 'page',
  onClose,
  onCompleted,
  initialSection,
  hideFinancial = false,
}) => {
  const navigate = useNavigate();
  const clinicId = getStoredClinicId();
  const { showError, showSuccess } = useAlert();
  const { hasPermission } = usePermissions();
  const canWrite = hasPermission('hub.clinic.write');
  const canCreateReceivable = hasPermission('hub.receivables.create');
  const canViewFinancial = hasPermission('hub.financial.read');

  const [encounter, setEncounter] = useState<HubEncounter | null>(null);
  const [flags, setFlags] = useState<Array<{ flag_key: string; label: string }>>([]);
  const [events, setEvents] = useState<HubEncounterEvent[]>([]);
  const [evTitle, setEvTitle] = useState('');
  const [evBody, setEvBody] = useState('');
  const [saveHint, setSaveHint] = useState('');
  const [clinicalConflict, setClinicalConflict] = useState<ClinicalConflict | null>(null);
  const clinicalRevisionRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [deathModalOpen, setDeathModalOpen] = useState(false);
  const [deathReview, setDeathReview] = useState<{
    petName: string;
    pending: HubPetDeathPending;
  } | null>(null);
  const [casePrompt, setCasePrompt] = useState<CaseAfterCompletePrompt | null>(null);
  const [casePromptSaving, setCasePromptSaving] = useState(false);
  const loadedEncounterIdRef = useRef<string | null>(null);
  const [encounterExams, setEncounterExams] = useState<HubClinicalExam[]>([]);
  const [encounterVaccinations, setEncounterVaccinations] = useState<HubVaccination[]>([]);
  const [rxItemsCount, setRxItemsCount] = useState(0);
  const [reportedSectionContent, setReportedSectionContent] = useState<Record<string, boolean>>(() =>
    readCwsSectionContent(),
  );
  const [evolutionDrawerOpen, setEvolutionDrawerOpen] = useState(false);
  const [activeNav, setActiveNav] = useState(() => navIdForSection(initialSection || 'sec-resumo'));
  const [aplicadoTab, setAplicadoTab] = useState(() =>
    APLICADO_TAB_IDS.includes(initialSection as (typeof APLICADO_TAB_IDS)[number])
      ? (initialSection as string)
      : 'sec-medicacao',
  );
  const [solicitacoesTab, setSolicitacoesTab] = useState(() =>
    SOLICITACOES_TAB_IDS.includes(initialSection as (typeof SOLICITACOES_TAB_IDS)[number])
      ? (initialSection as string)
      : 'sec-prescricoes',
  );
  const [aplicadoRegistryKey, setAplicadoRegistryKey] = useState(0);
  const [solicitacoesRegistryKey, setSolicitacoesRegistryKey] = useState(0);
  const solicitacoesFingerprintRef = useRef<string | null>(null);
  const solicitacoesEncounterRef = useRef<string | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const petPhotoInputRef = useRef<HTMLInputElement>(null);
  const deathMenuRef = useRef<HTMLDetailsElement>(null);

  const backTo = '/hub/clinica';
  const backLabel = 'Voltar ao consultório';

  useEffect(() => {
    if (initialSection) {
      if ((APLICADO_TAB_IDS as readonly string[]).includes(initialSection)) {
        setAplicadoTab(initialSection);
      }
      if ((SOLICITACOES_TAB_IDS as readonly string[]).includes(initialSection)) {
        setSolicitacoesTab(initialSection);
      }
      setActiveNav(navIdForSection(initialSection));
      requestCwsSectionExpand(navIdForSection(initialSection));
      window.requestAnimationFrame(() => {
        const el = document.getElementById(navIdForSection(initialSection));
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }, [initialSection, encounterId]);

  // Amend (edição pós-finalização)
  const [amendOpen, setAmendOpen] = useState(false);
  const [amendReason, setAmendReason] = useState('');
  const [amending, setAmending] = useState(false);
  const [versions, setVersions] = useState<Array<{
    id: string;
    version_no: number;
    change_reason: string | null;
    created_at: string;
    changed_by_member: { id: string; full_name: string } | null;
  }>>([]);

  const onSaved = useCallback((clinicalRevision?: number) => {
    if (typeof clinicalRevision === 'number') {
      clinicalRevisionRef.current = clinicalRevision;
      setEncounter((prev) => (prev ? { ...prev, clinical_revision: clinicalRevision } : prev));
    }
    setClinicalConflict(null);
    setSaveHint('Salvo');
    setTimeout(() => setSaveHint(''), 2000);
  }, []);

  const onClinicalConflict = useCallback((conflict: ClinicalConflict) => {
    setClinicalConflict(conflict);
    setSaveHint('Conflito de revisão');
  }, []);

  const { queueOps, flush, releaseConflict, discardPending, hasPending, isSaveInFlight } = useDebouncedSave(
    encounterId,
    clinicId,
    canWrite,
    onSaved,
    700,
    () => clinicalRevisionRef.current,
    onClinicalConflict,
  );

  const load = useCallback(async () => {
    if (!clinicId || !encounterId) return;
    const keepContent = loadedEncounterIdRef.current === encounterId;
    if (keepContent) setRefreshing(true);
    else setLoading(true);
    try {
      const { encounter: enc } = await hubEncountersApi.get(encounterId, clinicId);
      setEncounter(enc);
      clinicalRevisionRef.current = enc.clinical_revision ?? 0;
      if (!keepContent) setClinicalConflict(null);
      const [fl, ev] = await Promise.all([
        enc.pet_id ? hubClinicalApi.listPetFlags(clinicId, enc.pet_id) : Promise.resolve({ flags: [] }),
        enc.pet_id ? hubClinicalApi.listEvents(clinicId, enc.pet_id) : Promise.resolve({ events: [] }),
      ]);
      setFlags(fl.flags ?? []);
      setEvents(ev.events ?? []);

      let examsList: HubClinicalExam[] = [];
      let vacList: HubVaccination[] = [];
      let rxCount = 0;
      try {
        const exP = hubClinicalExamsApi.list(clinicId, { encounterId: enc.id });
        const vacP = enc.pet_id
          ? hubClinicalApi.listVaccinations(clinicId, enc.pet_id)
          : Promise.resolve({ vaccinations: [] as HubVaccination[] });
        const rxP = enc.pet_id
          ? hubClinicalApi.listPrescriptions(clinicId, enc.pet_id)
          : Promise.resolve({ prescriptions: [] as HubPrescription[] });
        const [exRes, vacRes, rxRes] = await Promise.all([exP, vacP, rxP]);
        examsList = exRes.exams ?? [];
        vacList = vacRes.vaccinations ?? [];
        const canonical = canonicalEncounterPrescription(enc, rxRes.prescriptions ?? []);
        rxCount = canonical?.items?.length ?? 0;
      } catch {
        examsList = [];
        vacList = [];
        rxCount = 0;
      }
      setEncounterExams(examsList);
      setEncounterVaccinations(vacList);
      setRxItemsCount(rxCount);

      if (enc.status === 'completed') {
        const vRes = await hubEncountersApi.getVersions(encounterId, clinicId);
        setVersions(vRes.versions ?? []);
      } else {
        setVersions([]);
      }
      loadedEncounterIdRef.current = encounterId;
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar atendimento');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [clinicId, encounterId, showError]);

  useEffect(() => {
    void load();
  }, [load]);

  const applyRemoteEncounter = useCallback((enc: HubEncounter) => {
    setEncounter((prev) =>
      prev
        ? {
            ...prev,
            status: enc.status,
            chief_complaint: enc.chief_complaint,
            summary_notes: enc.summary_notes,
            anamnesis: enc.anamnesis,
            physical_exam: enc.physical_exam,
            diagnosis: enc.diagnosis,
            clinical_revision: enc.clinical_revision,
            clinical_updated_source: enc.clinical_updated_source,
            clinical_updated_by: enc.clinical_updated_by,
          }
        : enc,
    );
    clinicalRevisionRef.current = enc.clinical_revision ?? 0;
  }, []);

  useEffect(() => {
    if (!clinicId || !encounterId) return;
    let cancelled = false;
    const syncRemote = async () => {
      if (cancelled || document.hidden) return;
      if (loadedEncounterIdRef.current !== encounterId) return;
      try {
        const { encounter: remote } = await hubEncountersApi.get(encounterId, clinicId);
        if (cancelled) return;
        const remoteRevision = remote.clinical_revision ?? 0;
        const localRevision = clinicalRevisionRef.current;
        if (remoteRevision === localRevision) return;
        if (
          isOwnSaveRevisionAdvance(remoteRevision, localRevision, isSaveInFlight()) &&
          remote.clinical_updated_source !== 'chatgpt'
        ) {
          return;
        }
        if (hasPending() || clinicalConflict) {
          setClinicalConflict({
            message: 'O atendimento foi atualizado em outro lugar. O que você digitou continua nesta tela.',
            currentRevision: remoteRevision,
            current: {
              chief_complaint: remote.chief_complaint,
              summary_notes: remote.summary_notes,
              anamnesis: remote.anamnesis,
              physical_exam: remote.physical_exam,
              diagnosis: remote.diagnosis,
            },
          });
          setSaveHint('Conflito de revisão');
          return;
        }
        applyRemoteEncounter(remote);
        setSaveHint(
          remote.clinical_updated_source === 'chatgpt' ? 'Atualizado pelo assistente' : 'Atendimento atualizado',
        );
      } catch {
        /* polling silencioso: o próximo ciclo tenta de novo */
      }
    };
    const onVisible = () => {
      if (!document.hidden) void syncRemote();
    };
    const timer = window.setInterval(() => void syncRemote(), 4000);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [applyRemoteEncounter, clinicId, clinicalConflict, encounterId, hasPending, isSaveInFlight]);

  const encounterStatus = encounter?.status;
  const encounterPetId = encounter?.pet_id ?? null;
  useEffect(() => {
    if (!clinicId || !encounterId) return;
    if (encounterStatus !== 'waiting' && encounterStatus !== 'in_progress') return;
    if (solicitacoesEncounterRef.current !== encounterId) {
      solicitacoesEncounterRef.current = encounterId;
      solicitacoesFingerprintRef.current = null;
    }
    let cancelled = false;
    const syncSolicitacoes = async () => {
      if (cancelled || document.hidden) return;
      try {
        const [rxRes, examRes, refRes] = await Promise.all([
          encounterPetId
            ? hubClinicalApi.listPrescriptions(clinicId, encounterPetId)
            : Promise.resolve({ prescriptions: [] as HubPrescription[] }),
          hubClinicalExamsApi.list(clinicId, { encounterId }),
          hubSpecialistReferralsApi.list(clinicId, { encounterId }),
        ]);
        if (cancelled) return;
        const prescriptions = (rxRes.prescriptions ?? []).filter((p) => p.hub_encounter_id === encounterId);
        const exams = examRes.exams ?? [];
        const referrals = refRes.referrals ?? [];
        const fingerprint = JSON.stringify({
          prescriptions: prescriptions
            .map((p) => [
              p.id,
              p.status,
              (p as HubPrescription & { updated_at?: string }).updated_at ?? null,
              p.notes ?? null,
              (p.items ?? []).map((item) => [
                item.id,
                item.medication_name,
                item.posology,
                item.frequency,
                item.concentration,
                item.dosage,
                item.duration,
                item.instructions,
                item.use_route,
                item.quantity,
              ]),
            ])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          exams: exams
            .map((ex) => [
              ex.id,
              ex.status,
              ex.document_status,
              ex.exam_type,
              ex.lab_kind,
              (ex as HubClinicalExam & { updated_at?: string }).updated_at ?? null,
            ])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
          referrals: referrals
            .map((ref) => [
              ref.id,
              ref.status,
              ref.specialty,
              ref.referral_reason,
              (ref as { updated_at?: string }).updated_at ?? null,
            ])
            .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
        });
        const previous = solicitacoesFingerprintRef.current;
        solicitacoesFingerprintRef.current = fingerprint;
        if (previous === null || previous === fingerprint) return;
        setSolicitacoesRegistryKey((k) => k + 1);
        setEncounterExams(exams);
        const canonical = canonicalEncounterPrescription(
          { id: encounterId } as HubEncounter,
          rxRes.prescriptions ?? [],
        );
        setRxItemsCount(canonical?.items?.length ?? 0);
      } catch {
        /* polling silencioso: o próximo ciclo tenta de novo */
      }
    };
    const onVisible = () => {
      if (!document.hidden) void syncSolicitacoes();
    };
    void syncSolicitacoes();
    const timer = window.setInterval(() => void syncSolicitacoes(), 4000);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [clinicId, encounterId, encounterStatus, encounterPetId]);

  const patchField = (key: string, value: unknown) => {
    setEncounter((prev) => (prev ? { ...prev, [key]: value } : prev));
    queueOps([
      value == null || value === ''
        ? { op: 'clear', path: key }
        : { op: 'replace', path: key, value },
    ]);
  };

  const patchNested = (root: 'anamnesis' | 'physical_exam' | 'diagnosis', field: string, value: unknown) => {
    setEncounter((prev) => {
      if (!prev) return prev;
      const block = { ...(prev[root] as Record<string, unknown>), [field]: value };
      queueOps([
        value == null || value === ''
          ? { op: 'clear', path: `${root}.${field}` }
          : { op: 'replace', path: `${root}.${field}`, value },
      ]);
      return { ...prev, [root]: block };
    });
  };

  const patchAnamnesis = (fields: Record<string, unknown>) => {
    setEncounter((prev) => {
      if (!prev) return prev;
      const block = { ...(prev.anamnesis as Record<string, unknown>), ...fields };
      queueOps(
        Object.entries(fields).map(([field, value]) =>
          value == null || value === ''
            ? { op: 'clear' as const, path: `anamnesis.${field}` }
            : { op: 'replace' as const, path: `anamnesis.${field}`, value },
        ),
      );
      return { ...prev, anamnesis: block };
    });
  };

  const finish = async () => {
    if (!clinicId || !encounterId || !canWrite || !encounter) return;
    const blockReason = resolveEncounterCompleteBlockReason(encounter);
    if (blockReason) {
      showError(blockReason);
      return;
    }
    setCompleting(true);
    try {
      const flushed = await flush();
      if (flushed === 'conflict') {
        showError('O prontuário mudou. Revise antes de finalizar.');
        return;
      }
      if (flushed === 'error') {
        showError('Não foi possível salvar as alterações locais antes de finalizar.');
        return;
      }
      const { encounter: enc } = await hubEncountersApi.complete(
        encounterId,
        clinicId,
        null,
        clinicalRevisionRef.current,
      );
      setEncounter(enc);
      showSuccess('Atendimento finalizado');

      const caseId = enc.case?.id ?? enc.hub_case_id;
      let hasOpenHospitalization = false;
      if (caseId) {
        try {
          const { hospitalizations } = await hubClinicalApi.listHospitalizations(clinicId, 'active', caseId);
          hasOpenHospitalization = (hospitalizations ?? []).some((h) => h.status === 'active' || !h.discharged_at);
        } catch {
          hasOpenHospitalization = false;
        }
      }

      const pendingExamsCount = encounterExams.filter(
        (ex) => ex.status !== 'completed' && ex.status !== 'result_received' && ex.status !== 'cancelled',
      ).length;

      const prompt = buildCaseAfterCompletePrompt({
        caseId,
        status: enc.case?.status,
        title: enc.case?.title,
        chiefComplaint: enc.chief_complaint ?? encounter.chief_complaint,
        hasOpenHospitalization,
        pendingExamsCount,
      });
      if (prompt) {
        setCasePrompt(prompt);
        return;
      }

      const pending = consumePendingClinicalStartForPet(clinicId, enc.pet_id ?? encounter.pet_id);
      if (pending) {
        navigate(pendingStartResumePath(pending));
        return;
      }

      if (mode === 'drawer') onCompleted?.();
      else navigate(backTo);
    } catch (e: unknown) {
      const err = e as Error & { status?: number; body?: { current_revision?: number; error?: string } };
      if (err.status === 409 && typeof err.body?.current_revision === 'number') {
        setClinicalConflict({
          message: err.body.error || 'O prontuário mudou. Recarregue o atendimento antes de finalizar.',
          currentRevision: err.body.current_revision,
        });
        showError('O atendimento está desatualizado. Revise antes de finalizar.');
        return;
      }
      showError((e as Error)?.message || 'Erro ao finalizar');
    } finally {
      setCompleting(false);
    }
  };

  const leaveAfterComplete = useCallback(() => {
    if (clinicId) {
      const pending = consumePendingClinicalStartForPet(clinicId, encounter?.pet_id);
      if (pending) {
        navigate(pendingStartResumePath(pending));
        return;
      }
    }
    if (mode === 'drawer') onCompleted?.();
    else navigate(backTo);
  }, [clinicId, encounter?.pet_id, mode, onCompleted, navigate, backTo]);

  const handleCaseAfterComplete = async (choice: CaseAfterCompleteChoice) => {
    if (!clinicId || !casePrompt) {
      leaveAfterComplete();
      return;
    }
    if (choice === 'keep_open') {
      setCasePrompt(null);
      leaveAfterComplete();
      return;
    }
    setCasePromptSaving(true);
    try {
      const result = await applyCaseAfterCompleteChoice(clinicId, casePrompt.caseId, choice);
      const msg = caseAfterCompleteSuccessMessage(result);
      if (msg) showSuccess(msg);
      setCasePrompt(null);
      leaveAfterComplete();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao atualizar o caso');
    } finally {
      setCasePromptSaving(false);
    }
  };

  const handleAmend = async () => {
    if (!clinicId || !encounterId || !canWrite || !amendReason.trim()) return;
    setAmending(true);
    try {
      const { encounter: enc } = await hubEncountersApi.amend(encounterId, {
        clinic_id: clinicId,
        change_reason: amendReason.trim(),
        chief_complaint: encounter?.chief_complaint,
        summary_notes: encounter?.summary_notes,
        anamnesis: encounter?.anamnesis,
        physical_exam: encounter?.physical_exam,
        diagnosis: encounter?.diagnosis,
        hub_staff_member_id: encounter?.hub_staff_member_id,
        expected_revision: encounter?.clinical_revision ?? clinicalRevisionRef.current,
      });
      setEncounter(enc);
      setAmendOpen(false);
      setAmendReason('');
      showSuccess('Atendimento atualizado com registro de alteração');
      await load();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao salvar alteração');
    } finally {
      setAmending(false);
    }
  };

  const timelineEvents = useMemo(() => {
    if (!encounter) return [];
    const list = [...events];
    list.sort((a, b) => {
      const ma = a.hub_encounter_id === encounter.id ? 1 : 0;
      const mb = b.hub_encounter_id === encounter.id ? 1 : 0;
      if (ma !== mb) return mb - ma;
      return new Date(b.event_at).getTime() - new Date(a.event_at).getTime();
    });
    return list;
  }, [events, encounter]);

  const allergyQuickLabel = useMemo(() => {
    const hit = flags.find(
      (f) => /alerg|dermat|hipersens|food/i.test(f.flag_key) || /alerg/i.test(f.label),
    );
    if (hit) return hit.label;
    if (flags.length === 0) return 'Nenhuma registrada';
    return flags.map((f) => f.label).join(' · ');
  }, [flags]);

  const vaccineQuickLabel = useMemo(() => {
    const n = encounterVaccinations.length;
    if (n === 0) return 'Sem doses registradas';
    return `${n} registro${n > 1 ? 's' : ''} no prontuário`;
  }, [encounterVaccinations]);

  const lastExamQuickLabel = useMemo(() => {
    if (encounterExams.length === 0) return 'Nenhum neste atendimento';
    const sorted = [...encounterExams].sort(
      (a, b) => new Date(b.requested_at).getTime() - new Date(a.requested_at).getTime(),
    );
    const last = sorted[0];
    return `${last.exam_type} · ${formatHubClinicalExamStatus(last.status)}`;
  }, [encounterExams]);

  const filledSections = useMemo(() => {
    const filled = new Set<string>();
    if (!encounter) return filled;
    const pe0 = (encounter.physical_exam || {}) as Record<string, unknown>;
    const dx0 = (encounter.diagnosis || {}) as Record<string, unknown>;
    const an0 = (encounter.anamnesis || {}) as Record<string, unknown>;
    if (encounter.chief_complaint?.trim() || encounter.summary_notes?.trim()) filled.add('sec-resumo');
    if (Object.values(an0).some((value) => hasMeaningfulValue(value))) filled.add('sec-anamnese');
    if (
      pe0.weight_kg ||
      pe0.temperature_c ||
      pe0.heart_rate ||
      pe0.respiratory_rate ||
      pe0.hydration ||
      pe0.mucosa
    ) {
      filled.add('sec-exame');
    }
    if (String(dx0.suspicions ?? '').trim() || String(dx0.conclusion ?? '').trim()) filled.add('sec-diagnostico');
    if (timelineEvents.length > 0) filled.add('sec-evolucao');
    if (rxItemsCount > 0 || encounterExams.length > 0) filled.add('sec-solicitacoes');
    if (versions.length > 0) filled.add('sec-historico');
    for (const [id, hasContent] of Object.entries(reportedSectionContent)) {
      if (hasContent) filled.add(id);
      else filled.delete(id);
    }
    return filled;
  }, [
    encounter,
    rxItemsCount,
    encounterExams.length,
    timelineEvents.length,
    versions.length,
    reportedSectionContent,
  ]);

  useEffect(() => {
    const onContent = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; filled?: boolean }>).detail;
      if (!detail?.id) return;
      setReportedSectionContent((prev) =>
        prev[detail.id as string] === Boolean(detail.filled)
          ? prev
          : { ...prev, [detail.id as string]: Boolean(detail.filled) },
      );
    };
    window.addEventListener(CWS_SECTION_CONTENT_EVENT, onContent);
    setReportedSectionContent(readCwsSectionContent());
    return () => window.removeEventListener(CWS_SECTION_CONTENT_EVENT, onContent);
  }, []);

  useEffect(() => {
    return () => clearCwsSectionContent();
  }, [encounterId]);

  useEffect(() => {
    const closeMenu = (event: Event) => {
      const menu = deathMenuRef.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key === 'Escape') {
          menu.open = false;
          menu.querySelector('summary')?.focus();
        }
        return;
      }
      if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('pointerdown', closeMenu);
    document.addEventListener('keydown', closeMenu);
    return () => {
      document.removeEventListener('pointerdown', closeMenu);
      document.removeEventListener('keydown', closeMenu);
    };
  }, []);

  const encounterCode = useMemo(() => {
    if (!encounter) return 'AT-';
    return `AT-${encounter.id.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
  }, [encounter]);

  const caseProgressUi = useMemo(() => {
    if (!encounter?.case) return { label: 'Sem caso vinculado', tone: 'muted' as const };
    const map: Record<string, { label: string; tone: 'amber' | 'green' | 'muted' | 'red' }> = {
      active: { label: 'Em investigação', tone: 'amber' },
      monitoring: { label: 'Em monitoramento', tone: 'amber' },
      resolved: { label: 'Resolvido', tone: 'muted' },
      cancelled: { label: 'Cancelado', tone: 'red' },
    };
    return map[encounter.case.status] ?? { label: 'Em andamento', tone: 'muted' };
  }, [encounter]);

  const examStats = useMemo(() => {
    let pendentes = 0;
    let concluidos = 0;
    for (const ex of encounterExams) {
      if (ex.status === 'completed' || ex.status === 'result_received') concluidos += 1;
      else if (ex.status !== 'cancelled') pendentes += 1;
    }
    return { total: encounterExams.length, pendentes, concluidos };
  }, [encounterExams]);

  const scrollToSection = useCallback((id: string) => {
    if ((APLICADO_TAB_IDS as readonly string[]).includes(id)) {
      setAplicadoTab(id);
    }
    if ((SOLICITACOES_TAB_IDS as readonly string[]).includes(id)) {
      setSolicitacoesTab(id);
    }
    const navId = navIdForSection(id);
    requestCwsSectionExpand(navId);
    setActiveNav(navId);
    window.requestAnimationFrame(() => {
      const el = document.getElementById(navId === 'sec-footer-actions' ? 'sec-footer-actions' : navId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

  useEffect(() => {
    if (!encounter || loading) return;
    const ids = [
      'sec-resumo',
      'sec-anamnese',
      'sec-exame',
      'sec-diagnostico',
      'sec-evolucao',
      'sec-aplicado',
      'sec-servicos',
      'sec-carteirinha',
      'sec-solicitacoes',
      'sec-anexos',
      'sec-historico',
    ];
    let frame = 0;
    const updateActive = () => {
      frame = 0;
      const marker = 140;
      let current = ids[0];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= marker) current = id;
      }
      const atBottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 8;
      if (atBottom) {
        for (let i = ids.length - 1; i >= 0; i -= 1) {
          if (document.getElementById(ids[i])) {
            current = ids[i];
            break;
          }
        }
      }
      setActiveNav((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(updateActive);
    };
    updateActive();
    document.addEventListener('scroll', onScroll, { passive: true, capture: true });
    window.addEventListener('resize', onScroll);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [encounter?.id, loading]);

  useEffect(() => {
    if (!evolutionDrawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEvolutionDrawerOpen(false);
    };
    window.addEventListener('keydown', onKey);
    const input = document.getElementById('ev_title_drawer');
    input?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [evolutionDrawerOpen]);

  const canEditPetAvatar =
    canWrite && Boolean(encounter?.pet_id) && encounter?.status !== 'completed';

  const uploadPetAvatar = useCallback(
    async (file: File | null) => {
      if (!clinicId || !encounter?.pet_id || !file || !canEditPetAvatar) return;
      if (file.size > 5 * 1024 * 1024) {
        showError('Imagem grande demais (máx. 5 MB).');
        return;
      }
      setAvatarUploading(true);
      try {
        const { url } = await hubPetsApi.uploadPhoto(clinicId, encounter.pet_id, file);
        setEncounter((prev) =>
          prev?.pet ? { ...prev, pet: { ...prev.pet, avatar_url: url } } : prev,
        );
        showSuccess('Foto de perfil do pet atualizada');
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao enviar foto do pet');
      } finally {
        setAvatarUploading(false);
        if (petPhotoInputRef.current) petPhotoInputRef.current.value = '';
      }
    },
    [clinicId, encounter?.pet_id, canEditPetAvatar, showError, showSuccess],
  );

  const statusUi = useMemo(() => {
    if (!encounter) return HUB_CWS_STATUS_ENCOUNTER.waiting;
    return HUB_CWS_STATUS_ENCOUNTER[encounter.status] ?? HUB_CWS_STATUS_ENCOUNTER.waiting;
  }, [encounter]);

  if (!encounter || encounter.id !== encounterId) {
    if (loading) {
      return (
        <div style={{ padding: 24 }}>
          <HubLoading variant="block" label="Carregando atendimento…" />
        </div>
      );
    }
    return <p style={{ padding: 24 }}>Atendimento não encontrado.</p>;
  }

  const pet = encounter.pet;
  const pe = (encounter.physical_exam || {}) as Record<string, unknown>;
  const an = (encounter.anamnesis || {}) as Record<string, unknown>;
  const dx = (encounter.diagnosis || {}) as Record<string, unknown>;
  const suspicionsText = String(dx.suspicions ?? '').trim();
  const unknownChartKeys = unknownClinicalChartKeys({
    anamnesis: an,
    physical_exam: pe,
    diagnosis: dx,
  });
  const weight = pe.weight_kg != null && pe.weight_kg !== '' ? `${pe.weight_kg} kg` : '—';
  const readOnly = !canWrite || encounter.status === 'completed';
  const completeBlockReason =
    encounter.status === 'completed' ? null : resolveEncounterCompleteBlockReason(encounter);
  const needsIdentificationForCheckout = completeBlockReason === NEEDS_IDENTIFICATION_COMPLETE_HINT;
  const needsClinicalContentForCheckout =
    completeBlockReason === NEEDS_CLINICAL_CONTENT_COMPLETE_HINT;

  const NAV_GROUPS: Array<{
    label: string;
    items: Array<{ id: string; label: string; Icon: typeof LayoutList }>;
  }> = [
    {
      label: 'Avaliação',
      items: [
        { id: 'sec-resumo', label: 'Resumo', Icon: LayoutList },
        { id: 'sec-anamnese', label: 'Anamnese', Icon: ClipboardList },
        { id: 'sec-exame', label: 'Exame físico', Icon: Stethoscope },
        { id: 'sec-diagnostico', label: 'Diagnóstico', Icon: Microscope },
        { id: 'sec-evolucao', label: 'Evolução clínica', Icon: MessageSquare },
      ],
    },
    {
      label: 'Condutas',
      items: [
        { id: 'sec-aplicado', label: 'Aplicado agora', Icon: Syringe },
        { id: 'sec-servicos', label: 'Serviços realizados', Icon: Coins },
        { id: 'sec-carteirinha', label: 'Carteirinha', Icon: BookOpen },
        { id: 'sec-solicitacoes', label: 'Solicitações', Icon: FileText },
      ],
    },
    {
      label: 'Registros',
      items: [
        { id: 'sec-anexos', label: 'Anexos', Icon: Paperclip },
        ...(versions.length > 0
          ? [{ id: 'sec-historico', label: 'Histórico de alterações', Icon: History }]
          : []),
      ],
    },
  ];

  return (
    <>
      <div className={`hub-clientes hub-clinic-workspace hub-clinic-workspace--prontuario${mode === 'drawer' ? ' hub-clinic-workspace--drawer' : ''}`}>
        {mode === 'drawer' ? (
          onClose ? (
            <button
              type="button"
              className="hub-clinic-workspace__back hub-cws-back"
              onClick={onClose}
            >
              <span className="hub-cws-back__icon" aria-hidden>
                <ArrowLeft size={15} />
              </span>
              Fechar prontuário
            </button>
          ) : null
        ) : (
          <Link to={backTo} className="hub-clinic-workspace__back hub-cws-back">
            <span className="hub-cws-back__icon" aria-hidden>
              <ArrowLeft size={15} />
            </span>
            {backLabel}
          </Link>
        )}

        <header className="hub-cws-header">
          <div className="hub-cws-header__primary">
            <div className="hub-cws-header__pet">
              <div className="hub-cws-avatar-wrap">
                <button
                  type="button"
                  className={`hub-cws-avatar${pet?.avatar_url ? ' hub-cws-avatar--photo' : ''}${
                    canEditPetAvatar && !avatarUploading ? ' hub-cws-avatar--editable' : ''
                  }`}
                  disabled={!canEditPetAvatar || avatarUploading}
                  onClick={() => {
                    if (!canEditPetAvatar || avatarUploading) return;
                    petPhotoInputRef.current?.click();
                  }}
                  aria-label={
                    pet?.avatar_url
                      ? 'Alterar foto de perfil do pet'
                      : 'Adicionar foto de perfil do pet (opcional)'
                  }
                  title="Foto de perfil do pet (opcional)"
                >
                  {pet?.avatar_url ? (
                    <img src={pet.avatar_url} alt="" className="hub-cws-avatar__img" />
                  ) : (
                    (pet?.name || 'P').slice(0, 1).toUpperCase()
                  )}
                  {avatarUploading ? (
                    <span className="hub-cws-avatar__uploading" aria-live="polite">
                      …
                    </span>
                  ) : null}
                </button>
                <input
                  ref={petPhotoInputRef}
                  type="file"
                  accept="image/jpeg,image/jpg,image/png,image/webp"
                  className="hub-cws-avatar__input"
                  disabled={!canEditPetAvatar || avatarUploading}
                  onChange={(e) => void uploadPetAvatar(e.target.files?.[0] ?? null)}
                />
              </div>
              <div className="hub-cws-header__pet-text">
                <div className="hub-cws-header__title-row">
                  <h1 className="hub-cws-header__pet-name">{pet?.name || 'Pet'}</h1>
                  <CareLocationBadge
                    care_location_kind={encounter.care_location_kind}
                    partner_clinic={encounter.partner_clinic}
                  />
                  <span className={`hub-cws-status ${statusUi.className}`}>{statusUi.label}</span>
                </div>
                {!hideFinancial && canViewFinancial ? (
                  <FinancialAdjustmentPendingBadge
                    pending={Boolean(encounter.financial_adjustment_pending)}
                    showFinanceLink={canViewFinancial}
                  />
                ) : null}
                <div className="hub-cws-header__pet-line">
                  <span>
                    {[
                      pet?.species || 'Espécie não informada',
                      pet?.breed || null,
                      `Porte ${pet?.size_tier ? PORTE_LABELS[pet.size_tier as PetBodyPorteValue] ?? pet.size_tier : '—'}`,
                      petAgeDetailedLabel(pet?.birth_date ?? null) !== '—' ? petAgeDetailedLabel(pet?.birth_date ?? null) : null,
                      weight !== '—' ? weight : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <EncounterMicrochip microchip={pet?.external_microchip} onCopyError={showError} />
                </div>
                <EncounterTutorDetails
                  guardian={encounter.guardian}
                  petId={encounter.pet_id}
                  onCopyError={showError}
                />
              </div>
            </div>
            <div className="hub-cws-header__case-block" aria-label="Dados do atendimento">
              <p className="hub-cws-header__case-id">
                Atendimento <strong>#{encounterCode}</strong>
              </p>
              <p className="hub-cws-header__case-meta">
                {encounter.started_at
                  ? `Aberto em ${new Date(encounter.started_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`
                  : 'Horário de abertura não registrado'}
                {encounter.staff_member?.full_name ? ` · ${encounter.staff_member.full_name}` : ''}
              </p>
              {encounter.case ? (
                <p className="hub-cws-header__case-link">
                  Caso:{' '}
                  <Link to={`/hub/clinica/casos/${encounter.hub_case_id}`} className="hub-clientes__link">
                    {clinicalCaseDisplayTitle(encounter.case.title, [
                      encounter.chief_complaint,
                      encounter.summary_notes,
                    ])}
                  </Link>
                  {encounter.hub_case_id ? (
                    <>
                      {' · '}
                      <Link
                        to={`/hub/clinica/casos/${encounter.hub_case_id}?tab=anexos`}
                        className="hub-clientes__link"
                      >
                        Fotos do caso
                      </Link>
                    </>
                  ) : null}
                </p>
              ) : null}
            </div>
          </div>
          {flags.length > 0 ? (
            <div className="hub-cws-header__flags">
              {flags.map((f) => (
                <span key={f.flag_key} className="hub-clinic-alert-chip">
                  {f.label}
                </span>
              ))}
            </div>
          ) : null}
          {encounter.status === 'completed' ? (
            <div className="hub-clinic-workspace__completed-banner hub-cws-completed">
              <span>
                Atendimento finalizado em{' '}
                {encounter.completed_at ? new Date(encounter.completed_at).toLocaleDateString('pt-BR') : '—'}
              </span>
              {canWrite ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                  onClick={() => setAmendOpen(true)}
                >
                  Editar com motivo
                </button>
              ) : null}
            </div>
          ) : null}
        </header>

        <div className="hub-cws-quick" aria-label="Resumo rápido do pet">
          <button
            type="button"
            className="hub-cws-quick-card hub-cws-quick-card--link"
            onClick={() => scrollToSection('sec-exame')}
            title="Ir para o exame físico"
          >
            <span className="hub-cws-quick-card__label">
              <Scale size={14} aria-hidden /> Último peso
            </span>
            <strong className="hub-cws-quick-card__value">{weight}</strong>
            <span className="hub-cws-quick-card__hint">Ver exame físico</span>
          </button>
          <button
            type="button"
            className="hub-cws-quick-card hub-cws-quick-card--link"
            onClick={() => scrollToSection('sec-carteirinha')}
            title="Ir para a carteirinha"
          >
            <span className="hub-cws-quick-card__label">
              <Syringe size={14} aria-hidden /> Vacinas
            </span>
            <strong className="hub-cws-quick-card__value hub-cws-quick-card__value--ok">{vaccineQuickLabel}</strong>
            <span className="hub-cws-quick-card__hint">Ver carteirinha</span>
          </button>
          <button
            type="button"
            className="hub-cws-quick-card hub-cws-quick-card--link"
            onClick={() => scrollToSection('sec-anamnese')}
            title="Ir para a anamnese"
          >
            <span className="hub-cws-quick-card__label">
              <ShieldAlert size={14} aria-hidden /> Alertas / alergias
            </span>
            <strong className="hub-cws-quick-card__value">{allergyQuickLabel}</strong>
            <span className="hub-cws-quick-card__hint">Ver anamnese</span>
          </button>
          <button
            type="button"
            className="hub-cws-quick-card hub-cws-quick-card--link"
            onClick={() => scrollToSection('sec-exames')}
            title="Ir para os exames solicitados"
          >
            <span className="hub-cws-quick-card__label">
              <FlaskConical size={14} aria-hidden /> Últimos exames
            </span>
            <strong className="hub-cws-quick-card__value hub-cws-quick-card__value--sm">{lastExamQuickLabel}</strong>
            <span className="hub-cws-quick-card__hint">Ver exames solicitados</span>
          </button>
        </div>

        {needsIdentificationForCheckout ? (
          <div className="hub-clinic-banner hub-cws-banner">
            <p style={{ margin: 0 }}>
              <strong>Identificação pendente.</strong> Para <strong>finalizar</strong>
              {canCreateReceivable ? (
                <>
                  {' '}
                  ou <strong>abrir comanda/checkout</strong>
                </>
              ) : null}
              , é necessário{' '}
              {encounter.hub_case_id
                ? 'um tutor e pet vinculados (direto no atendimento ou via caso clínico com pet cadastrado)'
                : 'associar tutor e pet a este atendimento ou vincular um caso clínico com pet/tutor cadastrado'}
              .
            </p>
            {!readOnly && clinicId && encounter.pet_id ? (
              <HubEncounterGuardianPicker encounter={encounter} clinicId={clinicId} onLinked={() => void load()} />
            ) : null}
            <p className="hub-clientes__muted" style={{ marginTop: 8, marginBottom: 0 }}>
              Cadastro de tutores: <Link to="/hub/clientes">Clientes</Link>
            </p>
          </div>
        ) : null}

        {needsClinicalContentForCheckout ? (
          <div className="hub-clinic-banner hub-cws-banner">
            <p style={{ margin: 0 }}>
              <strong>Conteúdo clínico pendente.</strong> Para <strong>finalizar</strong>, registre a{' '}
              <strong>queixa principal</strong> ou preencha o <strong>SOAP</strong> (anamnese, exame físico ou
              diagnóstico). Receita, exame e encaminhamento vazios não bloqueiam a finalização.
            </p>
            <p className="hub-clientes__muted" style={{ marginTop: 8, marginBottom: 0 }}>
              Comece pelo campo Queixa principal, na seção Resumo, ou por Anamnese, Exame físico ou Diagnóstico.
            </p>
          </div>
        ) : null}

        {unknownChartKeys.length > 0 ? (
          <div className="hub-clinic-banner hub-cws-banner hub-clinic-banner--warning" role="status">
            <div>
              <p style={{ margin: 0 }}>
                <strong>Há dados gravados que esta tela não mostra.</strong> Eles ficaram em campos que o
                formulário não lê. Copie o conteúdo para o campo certo se ainda for válido.
              </p>
              <ul className="hub-cws-unknown-keys">
                {unknownChartKeys.map((item) => (
                  <li key={item.path}>
                    <code>{item.path}</code>: {item.value}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}

        {clinicalConflict ? (
          <div className="hub-clinic-banner hub-cws-banner" role="alert">
            <p style={{ margin: 0 }}>
              <strong>O prontuário mudou em outro lugar.</strong> O que você digitou continua nesta tela.
            </p>
            <p className="hub-clientes__muted" style={{ marginTop: 8 }}>{clinicalConflict.message}</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <button
                type="button"
                className="hub-btn"
                onClick={() => {
                  if (typeof clinicalConflict.currentRevision === 'number') {
                    clinicalRevisionRef.current = clinicalConflict.currentRevision;
                  }
                  releaseConflict();
                  setClinicalConflict(null);
                  setSaveHint('Revise e salve de novo');
                  void flush();
                }}
              >
                Revisar e salvar o que digitei
              </button>
              <button
                type="button"
                className="hub-btn hub-btn--ghost"
                onClick={() => {
                  discardPending();
                  setClinicalConflict(null);
                  void load();
                }}
              >
                Recarregar o prontuário
              </button>
            </div>
          </div>
        ) : null}

        <div className="hub-cws-body-grid">
          <nav className="hub-cws-rail" aria-label="Seções do prontuário">
            <p className="hub-cws-rail__title">Prontuário</p>
            {NAV_GROUPS.map((group) => (
              <div key={group.label} className="hub-cws-rail__group">
                <p className="hub-cws-rail__group-label">{group.label}</p>
                {group.items.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    className={`hub-cws-rail__btn ${activeNav === id ? 'hub-cws-rail__btn--active' : ''}`}
                    aria-current={activeNav === id ? 'location' : undefined}
                    onClick={() => scrollToSection(id)}
                  >
                    <Icon size={17} className="hub-cws-rail__icon" aria-hidden />
                    <span className="hub-cws-rail__label">{label}</span>
                    {filledSections.has(id) ? (
                      <span className="hub-cws-rail__done" title="Seção com conteúdo registrado">
                        <Check size={13} strokeWidth={2.6} aria-hidden />
                        <span className="hub-cws-sr-only">Com conteúdo registrado</span>
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            ))}
          </nav>

          <div className="hub-cws-main-col">
            <HubCwsCollapsibleCard
              id="sec-resumo"
              title="Resumo do caso"
              extra={<span className={`hub-cws-pill hub-cws-pill--${caseProgressUi.tone}`}>{caseProgressUi.label}</span>}
            >
              <div className="hub-cws-resumo-fields">
                <div className="hub-clinic-field hub-cws-field-tight hub-cws-resumo-lead">
                  <label htmlFor="chief_complaint">Queixa principal</label>
                  <textarea
                    id="chief_complaint"
                    className="hub-cws-textarea"
                    value={encounter.chief_complaint || ''}
                    disabled={readOnly}
                    onChange={(e) => patchField('chief_complaint', e.target.value || null)}
                    rows={2}
                    placeholder="Motivo da consulta, em uma frase"
                  />
                </div>
                <div className="hub-clinic-field hub-cws-field-tight hub-cws-resumo-notes">
                  <label htmlFor="summary_notes">Resumo / notas do caso</label>
                  <textarea
                    id="summary_notes"
                    className="hub-cws-textarea"
                    value={encounter.summary_notes || ''}
                    disabled={readOnly}
                    onChange={(e) => patchField('summary_notes', e.target.value || null)}
                    rows={3}
                    placeholder="Contexto breve para o time acompanhar o caso"
                  />
                </div>
              </div>
              <div className="hub-cws-resumo-meta">
                <div className="hub-cws-resumo-meta__body">
                  <span className="hub-cws-k">Hipóteses</span>
                  <p className={`hub-cws-v${suspicionsText ? '' : ' hub-cws-v--empty'}`}>
                    {suspicionsText || 'Nenhuma hipótese registrada ainda.'}
                  </p>
                </div>
                {!readOnly || suspicionsText ? (
                  <button
                    type="button"
                    className="hub-cws-resumo-meta__link"
                    onClick={() => scrollToSection('sec-diagnostico')}
                  >
                    {suspicionsText ? 'Ver diagnóstico' : 'Registrar hipóteses'}
                  </button>
                ) : null}
              </div>
            </HubCwsCollapsibleCard>

            <HubWorkspaceAnamnesis
              anamnesis={an}
              examPain={String(pe.pain ?? '')}
              flags={flags}
              behaviorTags={asStringList(pet?.behavior_tags)}
              petId={encounter.pet_id}
              species={pet?.species}
              readOnly={readOnly}
              onPatch={patchAnamnesis}
            />

            <HubWorkspacePhysicalExam
              exam={pe}
              anamnesis={an}
              behaviorTags={asStringList(pet?.behavior_tags)}
              species={pet?.species}
              readOnly={readOnly}
              onPatch={(field, value) => patchNested('physical_exam', field, value)}
            />

            <HubCwsCollapsibleCard id="sec-diagnostico" title="Diagnóstico">
              <div className="hub-clinic-field hub-cws-field-tight">
                <label htmlFor="dx_suspicions">Hipóteses</label>
                <textarea
                  id="dx_suspicions"
                  className="hub-cws-textarea"
                  value={String(dx.suspicions ?? '')}
                  disabled={readOnly}
                  onChange={(e) => patchNested('diagnosis', 'suspicions', e.target.value)}
                  rows={3}
                />
              </div>
              <div className="hub-clinic-field hub-cws-field-tight">
                <label htmlFor="dx_conclusion">Diagnóstico final / conclusão</label>
                <textarea
                  id="dx_conclusion"
                  className="hub-cws-textarea"
                  value={String(dx.conclusion ?? '')}
                  disabled={readOnly}
                  onChange={(e) => patchNested('diagnosis', 'conclusion', e.target.value)}
                  rows={3}
                />
              </div>
              <div className="hub-cws-cid-placeholder">
                <span className="hub-cws-k">CID veterinário</span>
                <p className="hub-clientes__muted" style={{ margin: '4px 0 0' }}>
                  Campo reservado para classificação futura.
                </p>
              </div>
            </HubCwsCollapsibleCard>

            <HubCwsCollapsibleCard
              id="sec-evolucao"
              title="Evolução clínica"
              extra={
                !readOnly ? (
                  <button
                    type="button"
                    className="hub-cws-timeline-add"
                    onClick={() => setEvolutionDrawerOpen(true)}
                  >
                    <Plus size={16} /> Registrar
                  </button>
                ) : null
              }
            >
              {timelineEvents.length === 0 ? (
                <p className="hub-clientes__muted" style={{ margin: 0 }}>
                  Sem eventos registrados ainda.
                </p>
              ) : (
                <div className="hub-cws-timeline-list">
                  {timelineEvents.map((ev) => (
                    <article key={ev.id} className="hub-cws-tl-card">
                      <div className="hub-cws-tl-card__dot" aria-hidden />
                      <div className="hub-cws-tl-card__body">
                        <div className="hub-cws-tl-card__meta">
                          <span className="hub-cws-tl-card__time">{formatEventAt(ev)}</span>
                        </div>
                        <h3 className="hub-cws-tl-card__title">{formatEventTitle(ev)}</h3>
                        {formatEventBody(ev) ? (
                          <p className="hub-cws-tl-card__text">{formatEventBody(ev)}</p>
                        ) : null}
                        <span className="hub-cws-pill hub-cws-pill--muted">
                          {ev.hub_encounter_id === encounter.id ? 'Este atendimento' : 'Prontuário'}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </HubCwsCollapsibleCard>

            <HubCwsTabbedCard
              id="sec-aplicado"
              title="Aplicado agora"
              description="O que foi aplicado nesta consulta. Vacina da carteirinha fica na seção Carteirinha."
              tabs={[
                { id: 'sec-medicacao', label: 'Medicação' },
                { id: 'sec-vacinas', label: 'Vacina' },
                { id: 'sec-vermifugacao', label: 'Vermifugação' },
              ]}
              activeTab={aplicadoTab}
              onTabChange={(id) => {
                setAplicadoTab(id);
                setActiveNav('sec-aplicado');
              }}
              footer={
                <HubWorkspaceAplicadoRegistry
                  encounter={encounter}
                  clinicId={clinicId!}
                  refreshKey={aplicadoRegistryKey}
                />
              }
            >
              <HubCwsTabPanel id="sec-medicacao" active={aplicadoTab === 'sec-medicacao'} labelledBy="tab-sec-medicacao">
                <HubWorkspaceInClinicMedications
                  encounter={encounter}
                  clinicId={clinicId!}
                  readOnly={readOnly}
                  formOnly
                  onClinicalRefresh={() => {
                    setAplicadoRegistryKey((k) => k + 1);
                    void load();
                  }}
                />
              </HubCwsTabPanel>
              <HubCwsTabPanel id="sec-vacinas" active={aplicadoTab === 'sec-vacinas'} labelledBy="tab-sec-vacinas">
                <HubWorkspaceVaccinations
                  encounter={encounter}
                  clinicId={clinicId!}
                  readOnly={readOnly}
                  formOnly
                  onClinicalRefresh={() => {
                    setAplicadoRegistryKey((k) => k + 1);
                    void load();
                  }}
                />
              </HubCwsTabPanel>
              <HubCwsTabPanel
                id="sec-vermifugacao"
                active={aplicadoTab === 'sec-vermifugacao'}
                labelledBy="tab-sec-vermifugacao"
              >
                <HubWorkspaceDewormings
                  encounter={encounter}
                  clinicId={clinicId!}
                  readOnly={readOnly}
                  onClinicalRefresh={() => {
                    setAplicadoRegistryKey((k) => k + 1);
                    void load();
                  }}
                />
              </HubCwsTabPanel>
            </HubCwsTabbedCard>

            <HubCwsCollapsibleCard
              id="sec-servicos"
              title="Serviços realizados"
              description="Procedimentos e serviços clínicos cobrados nesta consulta. Eles entram na comanda aberta."
            >
              <HubWorkspaceEncounterServices
                encounter={encounter}
                clinicId={clinicId!}
                readOnly={readOnly}
                onClinicalRefresh={() => void load()}
              />
            </HubCwsCollapsibleCard>

            <HubCwsCollapsibleCard
              id="sec-carteirinha"
              title="Carteirinha"
              description="Histórico vacinal do pet: transcreva o que já está na carteirinha e veja o que foi aplicado na clínica."
            >
              <HubWorkspaceVaccineCard
                encounter={encounter}
                clinicId={clinicId!}
                readOnly={readOnly}
                canEditHistory={canWrite}
                onClinicalRefresh={() => {
                  setAplicadoRegistryKey((k) => k + 1);
                  void load();
                }}
              />
            </HubCwsCollapsibleCard>

            <HubCwsTabbedCard
              id="sec-solicitacoes"
              title="Solicitações"
              description="O que o tutor leva ou faz depois da consulta: receita, exames e encaminhamentos."
              tabs={[
                { id: 'sec-prescricoes', label: 'Receita' },
                { id: 'sec-exames', label: 'Exames' },
                { id: 'sec-encaminhamentos', label: 'Encaminhamentos' },
              ]}
              activeTab={solicitacoesTab}
              onTabChange={(id) => {
                setSolicitacoesTab(id);
                setActiveNav('sec-solicitacoes');
              }}
              footer={
                <HubWorkspaceSolicitacoesRegistry
                  encounter={encounter}
                  clinicId={clinicId!}
                  refreshKey={solicitacoesRegistryKey}
                />
              }
            >
              <HubCwsTabPanel
                id="sec-prescricoes"
                active={solicitacoesTab === 'sec-prescricoes'}
                labelledBy="tab-sec-prescricoes"
              >
                <HubWorkspacePrescriptions
                  encounter={encounter}
                  clinicId={clinicId!}
                  readOnly={readOnly}
                  refreshKey={solicitacoesRegistryKey}
                  onClinicalRefresh={() => {
                    setSolicitacoesRegistryKey((k) => k + 1);
                    void load();
                  }}
                />
              </HubCwsTabPanel>
              <HubCwsTabPanel id="sec-exames" active={solicitacoesTab === 'sec-exames'} labelledBy="tab-sec-exames">
                <HubCwsStatusPills
                  items={[
                    { label: 'Total', value: examStats.total },
                    { label: 'Pendentes', value: examStats.pendentes, tone: 'amber' },
                    { label: 'Concluídos', value: examStats.concluidos, tone: 'green' },
                  ]}
                />
                <HubWorkspaceExamOrders
                  encounter={encounter}
                  clinicId={clinicId!}
                  readOnly={readOnly}
                  refreshKey={solicitacoesRegistryKey}
                  onClinicalRefresh={() => {
                    setSolicitacoesRegistryKey((k) => k + 1);
                    void load();
                  }}
                />
              </HubCwsTabPanel>
              <HubCwsTabPanel
                id="sec-encaminhamentos"
                active={solicitacoesTab === 'sec-encaminhamentos'}
                labelledBy="tab-sec-encaminhamentos"
              >
                <HubWorkspaceSpecialistReferrals
                  encounter={encounter}
                  clinicId={clinicId!}
                  readOnly={readOnly}
                  refreshKey={solicitacoesRegistryKey}
                  onClinicalRefresh={() => {
                    setSolicitacoesRegistryKey((k) => k + 1);
                    void load();
                  }}
                />
              </HubCwsTabPanel>
            </HubCwsTabbedCard>

            <HubCwsCollapsibleCard
              id="sec-anexos"
              title="Anexos"
              description="Fotos do pet para acompanhar a evolução do caso."
            >
              <HubWorkspaceAttachments encounter={encounter} clinicId={clinicId!} readOnly={readOnly} />
            </HubCwsCollapsibleCard>

            {versions.length > 0 ? (
              <HubCwsCollapsibleCard id="sec-historico" title={`Histórico de alterações (${versions.length})`}>
                <ul className="hub-clinic-records__list">
                  {versions.map((v) => (
                    <li key={v.id}>
                      <strong>v{v.version_no}</strong>
                      {' — '}
                      {v.change_reason || '(sem motivo informado)'}
                      {v.changed_by_member ? ` · ${v.changed_by_member.full_name}` : ''}
                      <small className="hub-clientes__muted" style={{ marginLeft: 8 }}>
                        {new Date(v.created_at).toLocaleString('pt-BR')}
                      </small>
                    </li>
                  ))}
                </ul>
              </HubCwsCollapsibleCard>
            ) : null}

            <div id="sec-footer-actions" className="hub-cws-footer-anchor" aria-hidden />
          </div>
        </div>

        <footer className="hub-cws-footer">
          <div className="hub-cws-footer__left">
            <div
              id="hub-cws-complete-hint"
              className={`hub-cws-footer__hint${completeBlockReason ? ' hub-cws-footer__hint--warn' : ''}`}
            >
              {refreshing ? (
                <HubLoading variant="inline" size="sm" label="Atualizando…" />
              ) : completeBlockReason ? (
                completeBlockReason
              ) : saveHint ? (
                saveHint
              ) : !readOnly ? (
                <span className="hub-cws-footer__autosave">As alterações são salvas automaticamente</span>
              ) : null}
            </div>
          </div>
          <div className="hub-cws-footer__actions">
            {canWrite &&
            encounter.clinical_outcome !== 'death' &&
            encounter.pet_id &&
            encounter.status !== 'cancelled' ? (
              <details className="hub-cws-footer__more" ref={deathMenuRef}>
                <summary
                  className="hub-clientes__btn hub-clientes__btn--ghost hub-cws-footer__btn hub-cws-footer__more-summary"
                  aria-label="Mais ações"
                >
                  <MoreHorizontal size={18} aria-hidden />
                  Mais ações
                </summary>
                <div className="hub-cws-footer__more-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="hub-cws-footer__more-item hub-cws-footer__btn--death"
                    onClick={() => {
                      if (deathMenuRef.current) deathMenuRef.current.open = false;
                      setDeathModalOpen(true);
                    }}
                  >
                    <HeartCrack size={16} aria-hidden /> Registrar óbito
                  </button>
                </div>
              </details>
            ) : null}
            {canWrite && encounter.status !== 'completed' ? (
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary hub-cws-footer__btn hub-cws-footer__btn--primary"
                disabled={completing || Boolean(completeBlockReason)}
                aria-describedby={completeBlockReason ? 'hub-cws-complete-hint' : undefined}
                title={
                  needsIdentificationForCheckout
                    ? 'Associe um tutor ao atendimento antes de finalizar.'
                    : needsClinicalContentForCheckout
                      ? NEEDS_CLINICAL_CONTENT_COMPLETE_HINT
                      : undefined
                }
                onClick={() => void finish()}
              >
                <Check size={16} /> {completing ? 'Finalizando…' : 'Finalizar atendimento'}
              </button>
            ) : null}
          </div>
        </footer>

        <RegisterPetDeathModal
          open={deathModalOpen}
          onClose={() => setDeathModalOpen(false)}
          clinicId={clinicId || ''}
          pet={
            encounter.pet_id
              ? {
                  id: encounter.pet_id,
                  name: encounter.pet?.name || 'Pet',
                  species: encounter.pet?.species || '',
                }
              : null
          }
          deathSource="encounter"
          deathRefId={encounter.id}
          hubCaseId={encounter.hub_case_id}
          hubEncounterId={encounter.id}
          onClinicalSubmit={async (payload) => {
            if (!clinicId) return;
            const res = await hubEncountersApi.patch(encounter.id, {
              clinic_id: clinicId,
              clinical_outcome: 'death',
              pet_death: {
                deceased_at: payload.deceased_at,
                death_type: payload.death_type as PetDeathType,
                death_cause: payload.death_cause,
                death_notes: payload.death_notes,
                archive: payload.archive,
              },
            });
            const pending = res.pet_death_pending;
            setDeathModalOpen(false);
            if (shouldOpenPetDeathReview(pending) && pending) {
              setDeathReview({
                petName: encounter.pet?.name || 'Pet',
                pending,
              });
              return;
            }
            window.location.reload();
          }}
        />

        <PetDeathReviewPanel
          open={Boolean(deathReview)}
          onClose={() => {
            setDeathReview(null);
            window.location.reload();
          }}
          petName={deathReview?.petName || 'Pet'}
          pending={deathReview?.pending ?? null}
          clinicId={clinicId || ''}
        />

        {evolutionDrawerOpen ? (
          <div
            className="hub-cws-drawer-overlay"
            role="presentation"
            onClick={() => setEvolutionDrawerOpen(false)}
          />
        ) : null}
        {evolutionDrawerOpen ? (
          <div className="hub-cws-drawer" role="dialog" aria-modal="true" aria-labelledby="hub-cws-drawer-title">
            <div className="hub-cws-drawer__head">
              <h2 id="hub-cws-drawer-title">Nova evolução</h2>
              <button type="button" className="hub-cws-drawer__close" onClick={() => setEvolutionDrawerOpen(false)}>
                Fechar
              </button>
            </div>
            <div className="hub-cws-drawer__body">
              <label className="hub-clientes__label" htmlFor="ev_title_drawer">
                Título
              </label>
              <input
                id="ev_title_drawer"
                className="hub-clientes__input"
                value={evTitle}
                onChange={(e) => setEvTitle(e.target.value)}
              />
              <label className="hub-clientes__label" htmlFor="ev_body_drawer">
                Texto
              </label>
              <textarea
                id="ev_body_drawer"
                className="hub-clientes__textarea"
                rows={5}
                value={evBody}
                onChange={(e) => setEvBody(e.target.value)}
              />
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary"
                disabled={!evTitle.trim() || readOnly}
                onClick={() => {
                  if (!clinicId || !encounter) return;
                  void hubClinicalApi
                    .createEvent({
                      clinic_id: clinicId,
                      pet_id: encounter.pet_id ?? '',
                      hub_encounter_id: encounter.id,
                      event_type: 'note',
                      title: evTitle.trim(),
                      body: evBody.trim() || null,
                    })
                    .then((r) => {
                      setEvents((prev) => [r.event, ...prev]);
                      setEvTitle('');
                      setEvBody('');
                      setEvolutionDrawerOpen(false);
                      showSuccess('Evolução registrada');
                    })
                    .catch((e: unknown) => showError((e as Error)?.message || 'Erro ao salvar evolução'));
                }}
              >
                Salvar evolução
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <CompleteEncounterCasePrompt
        open={Boolean(casePrompt)}
        prompt={casePrompt}
        saving={casePromptSaving}
        onChoose={(choice) => void handleCaseAfterComplete(choice)}
      />

      {/* Modal de emenda (edição pós-finalização) */}
      {amendOpen && (
        <div className="hub-clinic-amend-overlay">
          <div className="hub-clinic-amend-modal">
            <h3>Editar atendimento finalizado</h3>
            <p className="hub-clientes__muted">
              Este atendimento foi finalizado. Informe o motivo da alteração para continuar.
            </p>
            <label className="hub-clientes__label" htmlFor="amend_reason">
              Motivo da alteração <span style={{ color: 'var(--color-error)' }}>*</span>
            </label>
            <textarea
              id="amend_reason"
              className="hub-clientes__textarea"
              rows={3}
              value={amendReason}
              onChange={(e) => setAmendReason(e.target.value)}
              placeholder="Ex.: Correção de diagnóstico após resultado de exame"
            />
            <div className="hub-clinic-amend-modal__footer">
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--ghost"
                onClick={() => { setAmendOpen(false); setAmendReason(''); }}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary"
                disabled={amending || !amendReason.trim()}
                onClick={() => void handleAmend()}
              >
                {amending ? 'Salvando…' : 'Salvar com motivo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Checkout centralizado no Caixa — removido daqui */}
    </>
  );
};

// ── Sub-componentes ───────────────────────────────────────────────────────────

function HubEncounterGuardianPicker({
  encounter,
  clinicId,
  onLinked,
}: {
  encounter: HubEncounter;
  clinicId: string;
  onLinked: () => void;
}) {
  const { showError, showSuccess } = useAlert();
  const [guardianId, setGuardianId] = useState('');
  const [options, setOptions] = useState<HubComboboxOption[]>([]);

  useEffect(() => {
    void hubGuardiansApi.list(clinicId, false, { status: 'active' }).then((r) => {
      const petId = encounter.pet_id;
      const rows = (r.guardians ?? []).filter((g) => (g.pets ?? []).some((p) => p.id === petId));
      setOptions(rows.map((x) => ({ value: x.id, label: x.full_name })));
    });
  }, [clinicId, encounter.pet_id]);

  const assign = async () => {
    if (!guardianId) return;
    try {
      await hubEncountersApi.patch(encounter.id, { clinic_id: clinicId, guardian_id: guardianId });
      showSuccess('Tutor associado ao atendimento');
      setGuardianId('');
      onLinked();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao associar tutor');
    }
  };

  return (
    <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end', maxWidth: 560 }}>
      <div style={{ flex: '1 1 220px' }}>
        <span className="hub-clientes__label">Tutor vinculado ao pet</span>
        <HubSearchableCombobox
          id="encounter-guardian-picker"
          className="hub-combobox--clientes"
          options={options}
          value={guardianId}
          onChange={setGuardianId}
          placeholder="Buscar tutor…"
          allowCreate={false}
          enterCommitsUniqueMatch={false}
        />
      </div>
      <button
        type="button"
        className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
        disabled={!guardianId}
        onClick={() => void assign()}
      >
        Associar ao atendimento
      </button>
      {options.length === 0 ? (
        <p className="hub-clientes__muted" style={{ width: '100%', marginBottom: 0 }}>
          Nenhum tutor desta clínica está vinculado a este pet. Vincule na ficha do cliente ou do animal.
        </p>
      ) : null}
    </div>
  );
}

function formatAttachmentVisitLabel(uploadedAt?: string | null): string {
  if (!uploadedAt) return '';
  try {
    return new Date(uploadedAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return String(uploadedAt).slice(0, 16);
  }
}

function HubWorkspaceAttachmentCards({
  items,
  onOpenImage,
}: {
  items: HubClinicalAttachment[];
  onOpenImage: (attachment: HubClinicalAttachment, imageItems: HubClinicalAttachment[]) => void;
}) {
  const imageItems = items.filter((a) => isImageMimeType(a.mime_type));
  const otherItems = items.filter((a) => !isImageMimeType(a.mime_type));

  return (
    <>
      {imageItems.length > 0 ? (
        <div className="hub-cws-attach-block">
          <p className="hub-cws-attach-block__label">Fotos do caso</p>
          <div className="hub-cws-attach-grid">
            {imageItems.map((a) => {
              const url = attachmentPublicUrl(a.storage_path);
              return (
                <button
                  key={a.id}
                  type="button"
                  className="hub-cws-attach-card hub-cws-attach-card--image"
                  onClick={() => onOpenImage(a, imageItems)}
                >
                  <span className="hub-cws-attach-card__thumb">
                    <img src={url} alt="" loading="lazy" />
                  </span>
                  <span className="hub-cws-attach-card__name">{a.title || a.file_name}</span>
                  <span className="hub-cws-attach-card__meta">
                    {formatAttachmentVisitLabel(a.uploaded_at) || 'Imagem'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {otherItems.length > 0 ? (
        <div className="hub-cws-attach-block">
          <p className="hub-cws-attach-block__label">Outros arquivos</p>
          <div className="hub-cws-attach-grid">
            {otherItems.map((a) => (
              <a
                key={a.id}
                href={attachmentPublicUrl(a.storage_path)}
                target="_blank"
                rel="noreferrer"
                className="hub-cws-attach-card"
              >
                <span className="hub-cws-attach-card__name">{a.title || a.file_name}</span>
                <span className="hub-cws-attach-card__meta">{a.mime_type || 'Arquivo'}</span>
              </a>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

function HubWorkspaceAttachments({
  encounter,
  clinicId,
  readOnly,
}: {
  encounter: HubEncounter;
  clinicId: string;
  readOnly: boolean;
}) {
  const { showError } = useAlert();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<HubClinicalAttachment[]>([]);
  const [priorItems, setPriorItems] = useState<HubClinicalAttachment[]>([]);
  const [title, setTitle] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<{ images: HubLightboxImage[]; index: number } | null>(null);

  const reload = useCallback(async () => {
    const currentRes = await hubClinicalApi.listAttachments(clinicId, { encounterId: encounter.id });
    setItems(currentRes.attachments ?? []);

    if (!encounter.pet_id || !encounter.hub_case_id) {
      setPriorItems([]);
      return;
    }

    const [petAttRes, encRes] = await Promise.all([
      hubClinicalApi.listAttachments(clinicId, { petId: encounter.pet_id }),
      hubEncountersApi.listByPet(clinicId, encounter.pet_id),
    ]);
    const caseEncIds = new Set(
      (encRes.encounters ?? [])
        .filter((e) => e.hub_case_id === encounter.hub_case_id && e.id !== encounter.id)
        .map((e) => e.id),
    );
    const prior = (petAttRes.attachments ?? []).filter(
      (a) => a.hub_encounter_id && caseEncIds.has(a.hub_encounter_id) && !a.clinical_term_document_id,
    );
    prior.sort((a, b) => new Date(b.uploaded_at || 0).getTime() - new Date(a.uploaded_at || 0).getTime());
    setPriorItems(prior);
  }, [clinicId, encounter.id, encounter.pet_id, encounter.hub_case_id]);

  useEffect(() => {
    void reload().catch((e: unknown) => {
      showError((e as Error)?.message || 'Erro ao carregar anexos');
    });
  }, [reload, showError]);

  useCwsSectionContentReport('sec-anexos', items.length > 0 || priorItems.length > 0);

  const openImage = (attachment: HubClinicalAttachment, imageItems: HubClinicalAttachment[]) => {
    const images: HubLightboxImage[] = imageItems.map((a) => ({
      src: attachmentPublicUrl(a.storage_path),
      title: a.title || a.file_name,
    }));
    const index = Math.max(
      0,
      imageItems.findIndex((a) => a.id === attachment.id),
    );
    setLightbox({ images, index });
  };

  const onFiles = async (fileList: FileList | File[] | null) => {
    if (!fileList || readOnly || !encounter.pet_id || uploading) return;
    const incoming = Array.from(fileList);
    if (incoming.length === 0) return;
    const allowed = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf']);
    const files = incoming.filter((file) => allowed.has(file.type));
    if (files.length === 0) {
      showError('Envie fotos do pet (JPG, PNG ou WEBP) ou um PDF.');
      return;
    }
    if (files.length < incoming.length) {
      showError('Alguns arquivos foram ignorados. Use fotos JPG, PNG, WEBP ou PDF.');
    }
    setUploading(true);
    try {
      for (const file of files) {
        await hubClinicalApi.uploadAttachmentFile({
          clinicId,
          petId: encounter.pet_id,
          encounterId: encounter.id,
          file,
          title: title.trim() || file.name,
        });
      }
      setTitle('');
      await reload();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao enviar anexo');
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <HubClinicalTermsQuickList
        clinicId={clinicId}
        {...termFlowQuickListProps('atendimento')}
        petId={encounter.pet_id}
        staffId={encounter.hub_staff_member_id}
        encounterId={encounter.id}
        lockEncounter
        caseId={encounter.hub_case_id}
        title="Termos do atendimento"
      />

      <div className="hub-cws-attach-section">
        <h3 className="hub-cws-attach-section__title">Neste atendimento</h3>
        {!readOnly && encounter.pet_id ? (
          <div className="hub-cws-attach-upload">
            <label className="hub-cws-attach-upload__caption" htmlFor="cws-attach-caption">
              Legenda (opcional)
            </label>
            <input
              id="cws-attach-caption"
              className="hub-clientes__input"
              placeholder="Ex.: lesão na orelha, ferida, pós-procedimento…"
              value={title}
              disabled={uploading}
              onChange={(e) => setTitle(e.target.value)}
            />
            <div
              className={`hub-cws-attach-drop${dragging ? ' hub-cws-attach-drop--active' : ''}${uploading ? ' hub-cws-attach-drop--busy' : ''}`}
              role="button"
              tabIndex={uploading ? -1 : 0}
              aria-disabled={uploading}
              aria-label="Adicionar fotos do pet"
              onClick={() => {
                if (!uploading) fileInputRef.current?.click();
              }}
              onKeyDown={(e) => {
                if (uploading) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragEnter={(e) => {
                e.preventDefault();
                if (!uploading) setDragging(true);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (!uploading) setDragging(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                setDragging(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void onFiles(e.dataTransfer.files);
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf"
                multiple
                className="hub-cws-attach-drop__input"
                disabled={uploading}
                onChange={(e) => {
                  void onFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <span className="hub-cws-attach-drop__icon" aria-hidden>
                <ImagePlus size={22} strokeWidth={1.8} />
              </span>
              <span className="hub-cws-attach-drop__title">
                {uploading ? 'Enviando fotos…' : 'Adicionar fotos do pet'}
              </span>
              <span className="hub-cws-attach-drop__hint">
                Arraste as imagens aqui ou clique para escolher. JPG, PNG ou WEBP.
              </span>
            </div>
          </div>
        ) : null}
        {items.length === 0 ? (
          <p className="hub-clientes__muted">Nenhuma foto neste atendimento ainda.</p>
        ) : (
          <HubWorkspaceAttachmentCards items={items} onOpenImage={openImage} />
        )}
      </div>

      {encounter.hub_case_id ? (
        <div className="hub-cws-attach-section">
          <h3 className="hub-cws-attach-section__title">Anteriores neste caso</h3>
          {priorItems.length === 0 ? (
            <p className="hub-clientes__muted">Nenhuma foto das visitas anteriores deste caso.</p>
          ) : (
            <HubWorkspaceAttachmentCards items={priorItems} onOpenImage={openImage} />
          )}
        </div>
      ) : null}

      <HubImageLightbox
        open={Boolean(lightbox)}
        images={lightbox?.images ?? []}
        index={lightbox?.index ?? 0}
        onClose={() => setLightbox(null)}
        onIndexChange={(next) => setLightbox((prev) => (prev ? { ...prev, index: next } : prev))}
      />
    </>
  );
}

const HubClinicalWorkspacePage: React.FC = () => {
  const { encounterId } = useParams<{ encounterId: string }>();
  const [searchParams] = useSearchParams();
  const section = searchParams.get('section') ?? undefined;
  if (!encounterId) return <p style={{ padding: 24 }}>Atendimento não encontrado.</p>;
  return <HubClinicalWorkspace encounterId={encounterId} mode="page" initialSection={section} />;
};

export default HubClinicalWorkspacePage;
