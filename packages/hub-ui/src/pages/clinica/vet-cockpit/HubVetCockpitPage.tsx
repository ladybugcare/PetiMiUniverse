import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { BedDouble, Plus, Scissors, Search } from 'lucide-react';
import { useAuth, usePermissions, type AppRole } from '@petimi/web-core';
import { useAlert } from '../../../components/AlertProvider';
import { HubLoading } from '../../../components/HubLoading';
import { useKeepContentLoad } from '../../../hooks/useKeepContentLoad';
import { HubDayNav } from '../../../components/HubDayNav';
import { HubTabs } from '../../../components/HubTabs';
import {
  hubClinicalApi,
  hubEncountersApi,
  hubVetCockpitApi,
  type DayBoardItem,
  type HubEncounterOperationalPhase,
  type HubHospitalBed,
  type HubHospitalization,
  type HubSurgery,
  type VetCockpitPatientContext,
} from '../../../api/hubClinicalApi';
import CompleteEncounterCasePrompt from '../CompleteEncounterCasePrompt.tsx';
import {
  applyCaseAfterCompleteChoice,
  buildCaseAfterCompletePrompt,
  caseAfterCompleteSuccessMessage,
  type CaseAfterCompleteChoice,
  type CaseAfterCompletePrompt,
} from '../caseAfterCompletePrompt';
import { useMyStaffMember } from '../../../hooks/useMyStaffMember';
import { redirectAwayFromHub } from '../../../utils/redirectAwayFromHub';
import { getSelectedUnitId } from '../../../utils/useSelectedUnitId';
import { dayRangeIsoLocal } from '../../agenda/agendaFilters';
import { hubAgendaApi } from '../../../api/hubAgendaApi';
import type { NewAppointmentInitial } from '../../agenda/NewAppointmentModal';
import type { CareLocationValue } from '../../../components/CareLocationFields';
import { continueOpenClinicalPresencePath } from '../../../utils/petOpenClinicalPresence';
import { ymdSaoPauloFromIso } from '../../../utils/ymdSaoPaulo';
import StartEncounterModal from '../StartEncounterModal';
import { OpenClinicalPresenceDialogHost } from '../OpenClinicalPresenceDialogHost';
import { useOpenClinicalPresenceFlow } from '../useOpenClinicalPresenceFlow';
import {
  consumePendingClinicalStartForPet,
  pendingStartResumePath,
} from '../pendingClinicalStart';
import ClinicWalkInPanel from '../ClinicWalkInPanel';
import HubClinicHospitalPage from '../HubClinicHospitalPage';
import HubClinicSurgeriesPage from '../HubClinicSurgeriesPage';
import VetCockpitHeader from './VetCockpitHeader';
import VetCockpitHistory from './VetCockpitHistory';
import VetCockpitOpsKpiStrip from './VetCockpitOpsKpiStrip';
import {
  cockpitOpsFilterLabel,
  computeOpsCounts,
  type CockpitOpsCounts,
  type CockpitOpsFilter,
} from './cockpitOpsBoard';
import VetCockpitQueue from './VetCockpitQueue';
import VetCockpitPatientPanel, { type VetCockpitDrawerSection } from './VetCockpitPatientPanel';
import {
  clinicCursorFromYmd,
  cockpitEncounterPath,
  computeTurnSummary,
  dayBoardItemFromHubAppointment,
  filterCockpitQueue,
  formatCockpitDayLabel,
  isDayBoardHospitalization,
  isDayBoardSurgery,
  itemKey,
  readStoredSelection,
  resolveDayBoardPrimaryAction,
  writeStoredSelection,
  type CockpitQueueFilter,
} from './vetCockpitUtils';
import '../clinica-page.css';
import '../../clientes/clientes.css';
import '../../../components/HubViewDateToolbar.css';
import './vet-cockpit.css';

const POLL_MS = 30_000;

const EMPTY_OPS_COUNTS: CockpitOpsCounts = {
  internados: 0,
  semLeito: 0,
  leitosLivres: 0,
  cirurgias: 0,
  emCirurgia: 0,
};

type CockpitTab = 'hoje' | 'andamento' | 'historico';

const COCKPIT_TABS: Array<{ id: CockpitTab; label: string }> = [
  { id: 'hoje', label: 'Operação do dia' },
  { id: 'andamento', label: 'Cirurgias e internações' },
  { id: 'historico', label: 'Histórico' },
];

const HubVetCockpitPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { showError, showSuccess, showConfirm } = useAlert();
  const { role: authRole } = useAuth();
  const { hasPermission, loading: permLoading } = usePermissions();
  const { clinicId, myStaffMember, loading: staffLoading, linked } = useMyStaffMember();
  const canWrite = hasPermission('hub.clinic.write');
  const accessAllowed = hasPermission('hub.clinic.read');

  const [cursor, setCursor] = useState(() => clinicCursorFromYmd(searchParams.get('date')) ?? new Date());
  const [items, setItems] = useState<DayBoardItem[]>([]);
  const [loadedDateYmd, setLoadedDateYmd] = useState<string | null>(null);
  const [selected, setSelected] = useState<DayBoardItem | null>(null);
  const [patientContext, setPatientContext] = useState<VetCockpitPatientContext | null>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [startModalItem, setStartModalItem] = useState<DayBoardItem | null>(null);
  const [startingEncounter, setStartingEncounter] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [casePrompt, setCasePrompt] = useState<CaseAfterCompletePrompt | null>(null);
  const [casePromptSaving, setCasePromptSaving] = useState(false);
  const [phaseBusy, setPhaseBusy] = useState(false);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [creatingWalkIn, setCreatingWalkIn] = useState(false);
  const [admitOpen, setAdmitOpen] = useState(false);
  const [surgeryCreateOpen, setSurgeryCreateOpen] = useState(false);
  const [cockpitTab, setCockpitTab] = useState<CockpitTab>('hoje');
  const [queueFilter, setQueueFilter] = useState<CockpitQueueFilter>('tudo');
  const [queueSearch, setQueueSearch] = useState('');
  const [opsFilter, setOpsFilter] = useState<CockpitOpsFilter>('tudo');
  const [opsSearch, setOpsSearch] = useState('');
  const [opsCounts, setOpsCounts] = useState<CockpitOpsCounts>(EMPTY_OPS_COUNTS);
  const [opsLoading, setOpsLoading] = useState(false);
  const [opsPresetPetId, setOpsPresetPetId] = useState<string | null>(null);
  const [opsPresetCaseId, setOpsPresetCaseId] = useState<string | null>(null);
  const [opsPresetGuardianId, setOpsPresetGuardianId] = useState<string | null>(null);
  const [opsPresetAppointmentId, setOpsPresetAppointmentId] = useState<string | null>(null);
  const [opsPresetDailyServiceTypeId, setOpsPresetDailyServiceTypeId] = useState<string | null>(null);
  const [badgeHints, setBadgeHints] = useState<
    Record<string, { examsAvailable?: boolean; rxDraft?: boolean; hospitalized?: boolean }>
  >({});

  const dayRange = useMemo(() => dayRangeIsoLocal(cursor), [cursor]);
  const staffId = myStaffMember?.id;
  const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(
    clinicId && staffId ? `${clinicId}:${staffId}` : null,
  );
  const contextPetIdRef = useRef<string | null>(null);
  const resumeBusyRef = useRef<string | null>(null);

  const loadQueue = useCallback(async () => {
    if (!clinicId || !staffId) {
      setItems([]);
      setLoadedDateYmd(null);
      finish();
      return;
    }
    const requestedYmd = dayRange.dateYmd;
    setLoadedDateYmd((prev) => (prev === requestedYmd ? prev : null));
    begin();
    try {
      const res = await hubEncountersApi.dayBoard(clinicId, dayRange, { staffId });
      setItems(res.items ?? []);
      setLoadedDateYmd(requestedYmd);
      succeed();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar fila');
      setItems([]);
      setLoadedDateYmd(requestedYmd);
    } finally {
      finish();
    }
  }, [clinicId, staffId, dayRange, showError, begin, succeed, finish]);

  useEffect(() => {
    if (permLoading) return;
    if (!accessAllowed) redirectAwayFromHub(authRole as AppRole);
  }, [permLoading, accessAllowed, authRole]);

  /** Links de Internar/Cirurgia chegam no Consultório com ?admit=1 ou ?surgery=1. */
  useEffect(() => {
    const wantAdmit = searchParams.get('admit') === '1';
    const wantSurgery = searchParams.get('surgery') === '1';
    if (!wantAdmit && !wantSurgery) return;
    const qPet = searchParams.get('pet_id');
    const qCase = searchParams.get('hub_case_id');
    if (qPet) setOpsPresetPetId(qPet);
    if (qCase) setOpsPresetCaseId(qCase);
    if (wantAdmit) {
      setAdmitOpen(true);
      setOpsFilter('tudo');
      setCockpitTab('andamento');
    }
    if (wantSurgery) {
      setSurgeryCreateOpen(true);
      setOpsFilter('tudo');
      setCockpitTab('andamento');
    }
    const next = new URLSearchParams(searchParams);
    next.delete('admit');
    next.delete('surgery');
    next.delete('pet_id');
    next.delete('hub_case_id');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    const resumeId = searchParams.get('start_appointment_id');
    const dateYmd = searchParams.get('date');
    if (!resumeId || !dateYmd) return;
    const nextCursor = clinicCursorFromYmd(dateYmd);
    if (!nextCursor) return;
    setCockpitTab('hoje');
    setCursor((prev) => (dayRangeIsoLocal(prev).dateYmd === dateYmd ? prev : nextCursor));
  }, [searchParams]);

  useEffect(() => {
    const resumeId = searchParams.get('start_appointment_id');
    if (!resumeId) {
      resumeBusyRef.current = null;
      return;
    }
    if (!clinicId || !staffId) return;
    const dateYmd = searchParams.get('date');
    if (dateYmd && dayRange.dateYmd !== dateYmd) return;
    if (loadedDateYmd !== dayRange.dateYmd) return;
    if (resumeBusyRef.current === resumeId) return;
    resumeBusyRef.current = resumeId;

    let cancelled = false;
    const stripResumeParams = () => {
      const next = new URLSearchParams(searchParams);
      next.delete('start_appointment_id');
      next.delete('resume_start');
      next.delete('date');
      setSearchParams(next, { replace: true });
    };

    const openFound = (found: DayBoardItem) => {
      setSelected(found);
      writeStoredSelection(itemKey(found));
      if (found.encounter_id) {
        navigate(cockpitEncounterPath(found.encounter_id), { state: { from: 'cockpit' } });
        return;
      }
      setStartModalItem(found);
    };

    void (async () => {
      let found = items.find((row) => row.appointment_id === resumeId) ?? null;
      if (!found) {
        try {
          const listed = await hubAgendaApi.list({
            clinic_id: clinicId,
            from: dayRange.from,
            to: dayRange.to,
          });
          const appt = (listed.appointments ?? []).find((row) => row.id === resumeId) ?? null;
          if (appt) found = dayBoardItemFromHubAppointment(appt);
        } catch {
          found = null;
        }
      }
      if (cancelled) return;
      if (found) openFound(found);
      else {
        showError(
          'Não achei o encaixe em aberto nesta fila. Confira a data do atendimento e tente continuar de novo.',
        );
      }
      stripResumeParams();
    })();

    return () => {
      cancelled = true;
      if (resumeBusyRef.current === resumeId) resumeBusyRef.current = null;
    };
  }, [
    clinicId,
    staffId,
    dayRange,
    items,
    loadedDateYmd,
    navigate,
    searchParams,
    setSearchParams,
    showError,
  ]);

  const loadOpsBoard = useCallback(async () => {
    if (!clinicId) return;
    setOpsLoading(true);
    try {
      const [bedsRes, hospRes, surgRes] = await Promise.all([
        hubClinicalApi.listBeds(clinicId),
        hubClinicalApi.listHospitalizations(clinicId, 'active'),
        hubClinicalApi.listSurgeries(clinicId),
      ]);
      const beds: HubHospitalBed[] = bedsRes.beds ?? [];
      const hospitalizations: HubHospitalization[] = hospRes.hospitalizations ?? [];
      const surgeries: HubSurgery[] = surgRes.surgeries ?? [];
      setOpsCounts(computeOpsCounts(hospitalizations, surgeries, beds));
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar cirurgias e internações');
    } finally {
      setOpsLoading(false);
    }
  }, [clinicId, showError]);

  useEffect(() => {
    if (!clinicId || !accessAllowed) return;
    void loadQueue();
  }, [clinicId, accessAllowed, loadQueue]);

  useEffect(() => {
    if (cockpitTab !== 'andamento' || !clinicId || !accessAllowed) return;
    void loadOpsBoard();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadOpsBoard();
    }, POLL_MS);
    const onVis = () => {
      if (document.visibilityState === 'visible') void loadOpsBoard();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [cockpitTab, clinicId, accessAllowed, loadOpsBoard]);

  useEffect(() => {
    if (!clinicId || !accessAllowed || !staffId) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadQueue();
    }, POLL_MS);
    const onVis = () => {
      if (document.visibilityState === 'visible') void loadQueue();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [clinicId, accessAllowed, loadQueue, staffId]);

  useEffect(() => {
    if (items.length === 0) return;
    const stored = readStoredSelection();
    if (stored) {
      const hit = items.find((i) => itemKey(i) === stored);
      if (hit) {
        setSelected(hit);
        return;
      }
    }
    if (!selected) setSelected(items[0] ?? null);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadPatientContext = useCallback(
    async (item: DayBoardItem) => {
      if (!clinicId) {
        setPatientContext(null);
        contextPetIdRef.current = null;
        return;
      }
      // Sem pet_id ainda dá para resolver via encounter/appointment no backend.
      if (!item.pet_id && !item.encounter_id && !item.appointment_id) {
        setPatientContext(null);
        contextPetIdRef.current = null;
        return;
      }
      const contextKey = item.pet_id || item.encounter_id || item.appointment_id || null;
      const keepContext = contextKey != null && contextPetIdRef.current === contextKey;
      if (!keepContext) {
        setPatientContext(null);
        setContextLoading(true);
      }
      try {
        const ctx = await hubVetCockpitApi.patientContext(clinicId, {
          petId: item.pet_id ?? undefined,
          encounterId: item.encounter_id,
          appointmentId: item.appointment_id,
        });
        setPatientContext(ctx);
        contextPetIdRef.current = ctx.pet?.id || contextKey;
        const hintPetId = ctx.pet?.id || item.pet_id;
        if (hintPetId) {
          setBadgeHints((prev) => ({
            ...prev,
            [hintPetId]: {
              examsAvailable: ctx.exams_grouped.available.length > 0,
              rxDraft: ctx.draft_prescriptions_count > 0,
              hospitalized: Boolean(ctx.active_hospitalization),
            },
          }));
        }
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao carregar contexto do paciente');
        setPatientContext(null);
      } finally {
        setContextLoading(false);
      }
    },
    [clinicId, showError],
  );

  useEffect(() => {
    if (selected) void loadPatientContext(selected);
    else setPatientContext(null);
  }, [selected, loadPatientContext]);

  const handleSelect = (item: DayBoardItem) => {
    setSelected(item);
    writeStoredSelection(itemKey(item));
  };

  const openEncounter = (encounterId: string, section?: VetCockpitDrawerSection) => {
    navigate(cockpitEncounterPath(encounterId, section), { state: { from: 'cockpit' } });
  };

  const presenceFlow = useOpenClinicalPresenceFlow({
    clinicId,
    retryLabel: 'iniciar este',
    returnTo: '/hub/clinica',
    onContinueAppointment: (appointmentId, conflict) => {
      const conflictDay = ymdSaoPauloFromIso(conflict.started_at);
      const found = items.find((row) => row.appointment_id === appointmentId) ?? null;
      if (found && (!conflictDay || conflictDay === dayRange.dateYmd)) {
        setSelected(found);
        if (found.encounter_id) openEncounter(found.encounter_id);
        else setStartModalItem(found);
        return;
      }
      navigate(continueOpenClinicalPresencePath(conflict));
    },
  });

  const clearOpsPresets = () => {
    setOpsPresetPetId(null);
    setOpsPresetCaseId(null);
    setOpsPresetGuardianId(null);
    setOpsPresetAppointmentId(null);
    setOpsPresetDailyServiceTypeId(null);
  };

  const openAdmitFromItem = (item: DayBoardItem | null) => {
    const activeHospId = patientContext?.active_hospitalization?.id;
    if (activeHospId && item && isDayBoardHospitalization(item)) {
      navigate(`/hub/clinica/internacoes/${activeHospId}`);
      return;
    }
    setOpsPresetPetId(item?.pet_id ?? patientContext?.pet?.id ?? null);
    setOpsPresetCaseId(
      patientContext?.encounter?.hub_case_id ?? patientContext?.active_case?.id ?? null,
    );
    setOpsPresetGuardianId(item?.guardian_id ?? patientContext?.guardian?.id ?? null);
    setOpsPresetAppointmentId(item?.appointment_id ?? null);
    setOpsPresetDailyServiceTypeId(
      item?.service_type?.service_group === 'internacao' ? item.service_type.id : null,
    );
    setAdmitOpen(true);
    setOpsFilter('tudo');
    setCockpitTab('andamento');
  };

  const handleStartConsultation = () => {
    if (!selected) return;
    const action = resolveDayBoardPrimaryAction(selected);
    if (action.kind === 'open_surgery') {
      navigate(`/hub/clinica/cirurgias/${action.surgeryId}`);
      return;
    }
    if (action.kind === 'admit_hospitalization') {
      openAdmitFromItem(selected);
      return;
    }
    if (selected.encounter_id && !isDayBoardSurgery(selected)) {
      openEncounter(selected.encounter_id);
      return;
    }
    if (selected.appointment_id) {
      setStartModalItem(selected);
      return;
    }
    if (selected.surgery_id) {
      navigate(`/hub/clinica/cirurgias/${selected.surgery_id}`);
    }
  };

  const handleStartEncounter = async (
    item: DayBoardItem,
    opts: { hub_case_id?: string | null; create_new_case?: boolean; new_case_title?: string | null },
  ) => {
    if (!clinicId || !item.appointment_id) return;
    const asSurgery = isDayBoardSurgery(item);
    setStartingEncounter(true);
    try {
      const { encounter } = await hubEncountersApi.openFromAppointment(clinicId, item.appointment_id, opts);
      setStartModalItem(null);
      begin();
      let matched: DayBoardItem | null = null;
      try {
        const board = await hubEncountersApi.dayBoard(clinicId, dayRange, { staffId });
        const nextItems = board.items ?? [];
        setItems(nextItems);
        matched =
          nextItems.find(
            (row) => row.appointment_id === item.appointment_id || row.encounter_id === encounter.id,
          ) ?? null;
        succeed();
      } catch {
        await loadQueue();
      } finally {
        finish();
      }
      const surgeryId = matched?.surgery_id || item.surgery_id || null;
      const updated: DayBoardItem = {
        ...item,
        ...(matched ?? {}),
        kind: 'encounter',
        encounter_id: encounter.id,
        status: encounter.status,
        operational_phase: encounter.operational_phase,
        surgery_id: surgeryId,
      };
      setSelected(updated);
      if (asSurgery && surgeryId) {
        navigate(`/hub/clinica/cirurgias/${surgeryId}`);
        showSuccess('Atendimento vinculado à cirurgia');
        return;
      }
      openEncounter(encounter.id);
      showSuccess(asSurgery ? 'Atendimento iniciado' : 'Consulta iniciada');
    } catch (e: unknown) {
      if (
        presenceFlow.handleError(e, () => handleStartEncounter(item, opts), {
          petId: item.pet_id,
          appointmentId: item.appointment_id,
        })
      ) {
        return;
      }
      showError((e as Error)?.message || 'Erro ao iniciar atendimento');
    } finally {
      setStartingEncounter(false);
    }
  };

  const handleClinicalDischarge = () => {
    const surgeryId = selected?.surgery_id;
    if (!clinicId || !surgeryId || !canWrite) return;
    showConfirm(
      'Isso libera o paciente para a Recepção entregar ao tutor. Não use se o pet for internar no pós-operatório.',
      () => {
        void (async () => {
          try {
            await hubClinicalApi.patchSurgery(surgeryId, {
              clinic_id: clinicId,
              discharge_at: new Date().toISOString(),
            });
            showSuccess('Alta clínica registrada — a Recepção pode liberar a retirada.');
            await loadQueue();
            // Com alta, a ficha sai do limbo operacional — limpa seleção para o efeito da fila reescolher.
            setSelected((prev) => (prev?.surgery_id === surgeryId ? null : prev));
            setPatientContext(null);
            contextPetIdRef.current = null;
          } catch (e: unknown) {
            showError((e as Error)?.message || 'Erro ao registrar alta clínica');
          }
        })();
      },
      'Registrar alta clínica?',
    );
  };

  const handleComplete = async () => {
    const encId = selected?.encounter_id ?? patientContext?.encounter?.id;
    if (!clinicId || !encId || !canWrite) return;
    setCompleting(true);
    try {
      const { encounter: enc } = await hubEncountersApi.complete(encId, clinicId);
      showSuccess('Atendimento finalizado');
      await loadQueue();

      const caseId = enc.case?.id ?? enc.hub_case_id ?? patientContext?.encounter?.hub_case_id;
      const hosp = patientContext?.active_hospitalization;
      const hasOpenHospitalization = Boolean(hosp && (!hosp.hub_case_id || hosp.hub_case_id === caseId));
      const pendingExamsCount = patientContext?.exams_grouped.awaiting.length ?? 0;
      const linkedCase =
        (patientContext?.active_case && patientContext.active_case.id === caseId
          ? patientContext.active_case
          : patientContext?.cases.find((c) => c.id === caseId)) ?? null;

      const prompt = buildCaseAfterCompletePrompt({
        caseId,
        status: enc.case?.status ?? linkedCase?.status,
        title: enc.case?.title ?? linkedCase?.title,
        chiefComplaint: enc.chief_complaint ?? patientContext?.chief_complaint,
        hasOpenHospitalization,
        pendingExamsCount,
      });
      setPatientContext(null);
      if (prompt) {
        setCasePrompt(prompt);
        return;
      }
      const pending = consumePendingClinicalStartForPet(clinicId, selected?.pet_id ?? enc.pet_id);
      if (pending) navigate(pendingStartResumePath(pending));
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao finalizar atendimento');
    } finally {
      setCompleting(false);
    }
  };

  const handleCaseAfterComplete = async (choice: CaseAfterCompleteChoice) => {
    if (!clinicId || !casePrompt) {
      setCasePrompt(null);
      return;
    }
    if (choice === 'keep_open') {
      setCasePrompt(null);
      const pending = consumePendingClinicalStartForPet(clinicId, selected?.pet_id);
      if (pending) navigate(pendingStartResumePath(pending));
      return;
    }
    setCasePromptSaving(true);
    try {
      const result = await applyCaseAfterCompleteChoice(clinicId, casePrompt.caseId, choice);
      const msg = caseAfterCompleteSuccessMessage(result);
      if (msg) showSuccess(msg);
      setCasePrompt(null);
      const pending = consumePendingClinicalStartForPet(clinicId, selected?.pet_id);
      if (pending) navigate(pendingStartResumePath(pending));
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao atualizar o caso');
    } finally {
      setCasePromptSaving(false);
    }
  };

  const handleSetOperationalPhase = async (phase: HubEncounterOperationalPhase | null) => {
    const encId = selected?.encounter_id ?? patientContext?.encounter?.id;
    if (!clinicId || !encId || !canWrite) return;
    setPhaseBusy(true);
    try {
      await hubEncountersApi.patch(encId, { clinic_id: clinicId, operational_phase: phase });
      await loadQueue();
      if (selected) await loadPatientContext(selected);
      showSuccess(phase === 'awaiting_exams' ? 'Paciente enviado para exames' : phase === 'exams_returned' ? 'Retorno registrado' : 'Consulta retomada');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao atualizar fase operacional');
    } finally {
      setPhaseBusy(false);
    }
  };

  const summary = useMemo(() => computeTurnSummary(items, selected), [items, selected]);
  const visibleQueue = useMemo(
    () => filterCockpitQueue(items, queueFilter, queueSearch),
    [items, queueFilter, queueSearch],
  );

  useEffect(() => {
    if (visibleQueue.length === 0) return;
    if (selected && visibleQueue.some((item) => itemKey(item) === itemKey(selected))) return;
    const next = visibleQueue[0] ?? null;
    setSelected(next);
    writeStoredSelection(next ? itemKey(next) : null);
  }, [visibleQueue, selected]);
  const queueFilterLabel =
    queueFilter === 'restantes'
      ? 'restantes'
      : queueFilter === 'atendimento'
        ? 'em atendimento'
        : queueFilter === 'atrasados'
          ? 'atrasados'
          : queueFilter === 'finalizados'
            ? 'finalizados'
            : null;
  const opsFilterLabel = cockpitOpsFilterLabel(opsFilter);
  const showHospSection = opsFilter === 'tudo' || opsFilter === 'internados' || opsFilter === 'sem_leito';
  const showSurgSection = opsFilter === 'tudo' || opsFilter === 'cirurgias' || opsFilter === 'em_cirurgia';
  const hospSectionCount = opsFilter === 'sem_leito' ? opsCounts.semLeito : opsCounts.internados;
  const surgSectionCount = opsFilter === 'em_cirurgia' ? opsCounts.emCirurgia : opsCounts.cirurgias;
  const surgSectionTitle = opsFilter === 'em_cirurgia' ? 'Cirurgias em andamento' : 'Cirurgias abertas';

  const openAgendaForScheduling = useCallback(
    (initial: NewAppointmentInitial) => {
      setWalkInOpen(false);
      navigate('/hub/appointments', {
        state: { openClinicalCreate: true, clinicalIntakeInitial: initial },
      });
    },
    [navigate],
  );

  const createWalkIn = async (
    payload: {
      petId?: string | null;
      guardianId?: string | null;
      staffId?: string | null;
      complaint: string;
      hubServiceTypeId: string;
      entryKind: 'routine' | 'emergency';
      durationMinutes: number;
      careLocation?: CareLocationValue;
    },
  ) => {
    if (!clinicId) return;
    setCreatingWalkIn(true);
    try {
      await hubEncountersApi.checkIn({
        clinic_id: clinicId,
        unit_id: getSelectedUnitId(),
        hub_service_type_id: payload.hubServiceTypeId,
        hub_staff_member_id: payload.staffId ?? staffId ?? null,
        pet_id: payload.petId ?? null,
        guardian_id: payload.guardianId ?? null,
        chief_complaint: payload.complaint.trim() || null,
        encounter_type: payload.entryKind === 'emergency' ? 'emergency' : 'consultation',
        care_location_kind: payload.careLocation?.care_location_kind ?? 'own_unit',
        hub_partner_clinic_id:
          payload.careLocation?.care_location_kind === 'partner_clinic'
            ? payload.careLocation.hub_partner_clinic_id
            : null,
      });
      setWalkInOpen(false);
      showSuccess('Encaixe registrado na agenda e na fila');
      await loadQueue();
    } catch (e: unknown) {
      if (
        presenceFlow.handleError(e, () => createWalkIn(payload), {
          petId: payload.petId,
        })
      ) {
        return;
      }
      showError((e as Error)?.message || 'Erro ao registrar entrada na fila');
      throw e;
    } finally {
      setCreatingWalkIn(false);
    }
  };

  if (permLoading || !accessAllowed) {
    return (
      <div className="vet-cockpit-page__pad">
        <HubLoading variant="block" />
      </div>
    );
  }

  if (!clinicId) {
    return (
      <p className="hub-clientes__muted vet-cockpit-page__pad">
        Selecione uma clínica para acessar o consultório.
      </p>
    );
  }

  return (
    <div className="vet-cockpit-page">
      {!linked && !staffLoading ? (
        <div className="vet-cockpit-banner">
          <p>
            Seu usuário não está vinculado a um profissional na equipe. Peça à administração para associar seu login em{' '}
            <Link to="/hub/equipe" className="hub-clientes__link">
              Equipe
            </Link>
            .
          </p>
        </div>
      ) : null}

      <div className="hub-view-date-toolbar vet-cockpit-toolbar">
        {cockpitTab === 'hoje' ? (
          <HubDayNav dateFieldId="vet-cockpit-date" value={cursor} onChange={setCursor} />
        ) : (
          <p className="hub-clientes__muted vet-cockpit-toolbar__hint" style={{ margin: 0 }}>
            {cockpitTab === 'historico'
              ? 'Atendimentos, cirurgias e internações já encerrados.'
              : 'Internados, leitos e cirurgias em aberto.'}
          </p>
        )}
        {cockpitTab === 'hoje' || cockpitTab === 'andamento' ? (
          <label className="vet-cockpit-toolbar__search">
            <Search size={16} aria-hidden />
            <input
              type="search"
              value={cockpitTab === 'hoje' ? queueSearch : opsSearch}
              onChange={(e) =>
                cockpitTab === 'hoje' ? setQueueSearch(e.target.value) : setOpsSearch(e.target.value)
              }
              placeholder={cockpitTab === 'hoje' ? 'Buscar pet ou tutor' : 'Buscar pet, tutor ou procedimento'}
              aria-label={cockpitTab === 'hoje' ? 'Buscar pet ou tutor' : 'Buscar pet, tutor ou procedimento'}
              autoComplete="off"
            />
          </label>
        ) : null}
        {canWrite ? (
          <div className="vet-cockpit-toolbar__actions" role="group" aria-label="Operação do dia">
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary"
              disabled={!linked}
              title={!linked ? 'Vincule seu usuário a um profissional na Equipe' : undefined}
              onClick={() => {
                setCockpitTab('hoje');
                setWalkInOpen(true);
              }}
            >
              <Plus size={16} aria-hidden />
              Novo atendimento
            </button>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost"
              onClick={() => {
                clearOpsPresets();
                setAdmitOpen(true);
                setOpsFilter('tudo');
                setCockpitTab('andamento');
              }}
            >
              <BedDouble size={16} aria-hidden />
              Internar
            </button>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost"
              onClick={() => {
                clearOpsPresets();
                setSurgeryCreateOpen(true);
                setOpsFilter('tudo');
                setCockpitTab('andamento');
              }}
            >
              <Scissors size={16} aria-hidden />
              Nova cirurgia
            </button>
          </div>
        ) : null}
      </div>

      <HubTabs
        className="vet-cockpit-tabs"
        ariaLabel="Áreas do consultório"
        variant="page"
        activeId={cockpitTab}
        onTabChange={(id) => setCockpitTab(id as CockpitTab)}
        items={COCKPIT_TABS}
      />

      <div className="vet-cockpit-ops-sections">
        {cockpitTab === 'hoje' ? (
          <section className="vet-cockpit-day" aria-label="Operação do dia">
            <VetCockpitHeader
              summary={summary}
              dateLabel={formatCockpitDayLabel(cursor, summary.total)}
              filter={queueFilter}
              loading={loading || staffLoading}
              onFilterChange={setQueueFilter}
            />
            {queueFilterLabel ? (
              <p className="vet-cockpit-day__filter-hint">
                Mostrando só {queueFilterLabel}.
                <button type="button" className="vet-cockpit-day__filter-clear" onClick={() => setQueueFilter('tudo')}>
                  Ver tudo
                </button>
              </p>
            ) : null}
            <div className="vet-cockpit-layout">
              <VetCockpitQueue
                items={visibleQueue}
                selectedKey={selected ? itemKey(selected) : null}
                onSelect={handleSelect}
                loading={loading || staffLoading}
                refreshing={refreshing}
                badgeHints={badgeHints}
                filter={queueFilter}
                searchActive={Boolean(queueSearch.trim())}
                onClearFilters={() => {
                  setQueueFilter('tudo');
                  setQueueSearch('');
                }}
              />
              <VetCockpitPatientPanel
                item={selected}
                context={patientContext}
                loading={contextLoading}
                canWrite={canWrite}
                completing={completing}
                phaseBusy={phaseBusy}
                onStartConsultation={handleStartConsultation}
                onOpenSurgery={
                  selected?.surgery_id
                    ? () => navigate(`/hub/clinica/cirurgias/${selected.surgery_id}`)
                    : undefined
                }
                onOpenHospitalization={(hospitalizationId) =>
                  navigate(`/hub/clinica/internacoes/${hospitalizationId}`)
                }
                onOpenRecord={(section) => {
                  const encId = selected?.encounter_id ?? patientContext?.encounter?.id;
                  if (encId) openEncounter(encId, section);
                }}
                onAdmit={() => openAdmitFromItem(selected)}
                onClinicalDischarge={handleClinicalDischarge}
                onComplete={() => void handleComplete()}
                onSetOperationalPhase={(phase) => void handleSetOperationalPhase(phase)}
              />
            </div>
          </section>
        ) : null}

        {cockpitTab === 'andamento' ? (
          <section className="vet-cockpit-ops-board" aria-label="Cirurgias e internações">
            <VetCockpitOpsKpiStrip
              counts={opsCounts}
              filter={opsFilter}
              loading={opsLoading && opsCounts.internados + opsCounts.cirurgias === 0}
              onChange={setOpsFilter}
            />
            {opsFilterLabel ? (
              <p className="vet-cockpit-day__filter-hint">
                Mostrando só {opsFilterLabel}.
                <button type="button" className="vet-cockpit-day__filter-clear" onClick={() => setOpsFilter('tudo')}>
                  Ver tudo
                </button>
              </p>
            ) : null}

            {showHospSection ? (
              <div className="vet-cockpit-ops-board__head">
                <h2>{opsFilter === 'sem_leito' ? 'Internados sem leito' : 'Internações ativas'}</h2>
                <span>{opsLoading && hospSectionCount === 0 ? '—' : hospSectionCount}</span>
              </div>
            ) : null}
            <HubClinicHospitalPage
              embedded
              admitOpen={admitOpen}
              onAdmitOpenChange={setAdmitOpen}
              presetPetId={opsPresetPetId}
              presetCaseId={opsPresetCaseId}
              presetGuardianId={opsPresetGuardianId}
              presetAppointmentId={opsPresetAppointmentId}
              presetDailyServiceTypeId={opsPresetDailyServiceTypeId}
              opsFilter={opsFilter}
              opsSearch={opsSearch}
              onMutated={() => void loadOpsBoard()}
            />

            {showSurgSection ? (
              <div className="vet-cockpit-ops-board__head">
                <h2>{surgSectionTitle}</h2>
                <span>{opsLoading && surgSectionCount === 0 ? '—' : surgSectionCount}</span>
              </div>
            ) : null}
            <HubClinicSurgeriesPage
              embedded
              createOpen={surgeryCreateOpen}
              onCreateOpenChange={setSurgeryCreateOpen}
              presetPetId={opsPresetPetId}
              presetCaseId={opsPresetCaseId}
              opsFilter={opsFilter}
              opsSearch={opsSearch}
              onMutated={() => void loadOpsBoard()}
            />
          </section>
        ) : null}

        {cockpitTab === 'historico' ? (
          <section className="vet-cockpit-ops" aria-label="Histórico clínico">
            <div className="vet-cockpit-ops__body">
              <VetCockpitHistory clinicId={clinicId} staffId={staffId} />
            </div>
          </section>
        ) : null}
      </div>

      <CompleteEncounterCasePrompt
        open={Boolean(casePrompt)}
        prompt={casePrompt}
        saving={casePromptSaving}
        onChoose={(choice) => void handleCaseAfterComplete(choice)}
      />

      <StartEncounterModal
        open={Boolean(startModalItem)}
        clinicId={clinicId}
        item={startModalItem}
        onClose={() => setStartModalItem(null)}
        onStart={handleStartEncounter}
        starting={startingEncounter}
        onPresenceConflict={(conflict) => {
          const item = startModalItem;
          presenceFlow.armRetry(
            () => {
              if (item) setStartModalItem(item);
            },
            { petId: item?.pet_id, appointmentId: item?.appointment_id },
          );
          presenceFlow.openConflict(conflict);
        }}
      />

      <OpenClinicalPresenceDialogHost flow={presenceFlow} retryLabel="iniciar este" />

      <ClinicWalkInPanel
        open={walkInOpen}
        clinicId={clinicId}
        defaultStaffId={staffId}
        onClose={() => setWalkInOpen(false)}
        onSubmit={createWalkIn}
        onScheduleAgenda={openAgendaForScheduling}
        submitting={creatingWalkIn}
      />
    </div>
  );
};

export default HubVetCockpitPage;
