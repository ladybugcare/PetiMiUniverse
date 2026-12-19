import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { getSelectedUnitId } from '../../utils/useSelectedUnitId';
import { useAlert } from '../../components/AlertProvider';
import {
  hubClinicalApi,
  hubClinicalCasesApi,
  hubClinicalExamsApi,
  hubClinicalTimelineApi,
  hubEncountersApi,
  hubSpecialistReferralsApi,
  type DayBoardItem,
  type HubClinicalAttachment,
  type HubClinicalCase,
  type HubClinicalExam,
  type HubClinicalTimelineEvent,
  type HubEncounter,
  type HubHospitalization,
  type HubPetClinicalFlag,
  type HubPrescription,
  type HubSpecialistReferral,
  type HubSurgery,
  type HubVaccination,
} from '../../api/hubClinicalApi';
import { hubPetsApi, type HubPet, type HubPetProfileChange } from '../../api/hubPetsApi';
import ClinicRecordsDetail from './clinic-records/ClinicRecordsDetail';
import ClinicRecordsPetList from './clinic-records/ClinicRecordsPetList';
import {
  listOpenEncounters,
  solicitacaoDedicatedPath,
  type ClinicRecordsSolicitacaoKind,
  type ClinicRecordsTabId,
} from './clinic-records/clinicRecordsUtils';
import { SolicitacaoEncounterPickerPanel } from './clinic-records/SolicitacaoEncounterPickerPanel';
import { defaultClinicalFlagLabel } from '../pets/petClinicalFlags';
import { hasValidPetDeath, isPetEligibleForNewOp, type PetSituationFilter } from '../pets/petDeath';
import StartEncounterModal from './StartEncounterModal';
import ClinicWalkInPanel, { type ClinicWalkInSubmitPayload } from './ClinicWalkInPanel';
import { OpenClinicalPresenceDialogHost } from './OpenClinicalPresenceDialogHost';
import { useOpenClinicalPresenceFlow } from './useOpenClinicalPresenceFlow';
import '../clientes/clientes.css';
import '../pets/pets-page.css';
import './clinica-page.css';
import './clinic-records/clinic-records.css';

const TAB_IDS = new Set<ClinicRecordsTabId>([
  'casos',
  'timeline',
  'prescricoes',
  'vacinas',
  'cirurgias',
  'internacoes',
  'exames',
  'termos',
  'flags',
]);

function parseTab(value: string | null): ClinicRecordsTabId {
  return value && TAB_IDS.has(value as ClinicRecordsTabId) ? (value as ClinicRecordsTabId) : 'casos';
}

/** Pet mínimo a partir do atendimento — CVET tem clinic.read, mas nem sempre pets.read. */
function petFromEncounterContext(
  petId: string,
  clinicId: string,
  encounters: HubEncounter[],
): HubPet | undefined {
  const encounter = encounters.find((e) => e.pet_id === petId && e.pet);
  if (!encounter?.pet) return undefined;
  const p = encounter.pet;
  return {
    id: petId,
    petmi_pet_id: '',
    clinic_id: clinicId,
    name: p.name,
    species: p.species || '',
    breed: p.breed ?? null,
    sex: null,
    birth_date: p.birth_date ?? null,
    notes: null,
    behavior_tags: p.behavior_tags ?? null,
    neutered: p.neutered ?? null,
    size_tier: (p.size_tier as HubPet['size_tier']) || 'medio',
    coat_color: null,
    coat_type: (p.coat_type as HubPet['coat_type']) ?? null,
    created_at: encounter.created_at || '',
    updated_at: encounter.updated_at || '',
    primary_guardian: encounter.guardian
      ? { guardian_id: encounter.guardian.id, guardian_name: encounter.guardian.full_name }
      : null,
    secondary_guardian: null,
  };
}

const HubClinicRecordsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { showError, showSuccess } = useAlert();
  const { hasPermission } = usePermissions();
  const canRead = hasPermission('hub.clinic.read');
  const canReadPets = hasPermission('hub.pets.read');
  const canWrite = hasPermission('hub.clinic.write');
  const canWritePets = hasPermission('hub.pets.write') || canWrite;

  const initialPetId = searchParams.get('petId') || '';
  const initialTab = parseTab(searchParams.get('tab'));

  const [pets, setPets] = useState<HubPet[]>([]);
  const [petsLoading, setPetsLoading] = useState(false);
  const [search, setSearch] = useState('');
  /** Prontuário é arquivo clínico: inclui falecidos por padrão. */
  const [situationFilter, setSituationFilter] = useState<PetSituationFilter>('all');
  const [selectedId, setSelectedId] = useState(initialPetId);
  const [tab, setTab] = useState<ClinicRecordsTabId>(initialTab);
  const [encounters, setEncounters] = useState<HubEncounter[]>([]);
  const [cases, setCases] = useState<HubClinicalCase[]>([]);
  const [timelineEvents, setTimelineEvents] = useState<HubClinicalTimelineEvent[]>([]);
  const [flags, setFlags] = useState<HubPetClinicalFlag[]>([]);
  const [profileChanges, setProfileChanges] = useState<HubPetProfileChange[]>([]);
  const [prescriptions, setPrescriptions] = useState<HubPrescription[]>([]);
  const [vaccinations, setVaccinations] = useState<HubVaccination[]>([]);
  const [attachments, setAttachments] = useState<HubClinicalAttachment[]>([]);
  const [exams, setExams] = useState<HubClinicalExam[]>([]);
  const [referrals, setReferrals] = useState<HubSpecialistReferral[]>([]);
  const [surgeries, setSurgeries] = useState<HubSurgery[]>([]);
  const [hospitalizations, setHospitalizations] = useState<HubHospitalization[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const loadedPetIdRef = useRef<string | null>(null);
  const [newFlagKey, setNewFlagKey] = useState('allergy');
  const [newFlagLabel, setNewFlagLabel] = useState('');
  const [startingEncounter, setStartingEncounter] = useState(false);
  const [startEncounterOpen, setStartEncounterOpen] = useState(false);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [walkInIntake, setWalkInIntake] = useState<ClinicWalkInSubmitPayload | null>(null);
  const presenceFlow = useOpenClinicalPresenceFlow({
    clinicId,
    petId: selectedId,
    retryLabel: 'iniciar este',
    returnTo: `/hub/clinica/prontuarios?petId=${encodeURIComponent(selectedId || '')}`,
  });
  const [solicitacaoPickerKind, setSolicitacaoPickerKind] = useState<ClinicRecordsSolicitacaoKind | null>(
    null,
  );
  const [savingFicha, setSavingFicha] = useState(false);

  const syncUrl = useCallback(
    (petId: string, nextTab: ClinicRecordsTabId) => {
      const next = new URLSearchParams(searchParams);
      if (petId) next.set('petId', petId);
      else next.delete('petId');
      if (nextTab && nextTab !== 'casos') next.set('tab', nextTab);
      else next.delete('tab');
      setSearchParams(next, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  useEffect(() => {
    if (!clinicId || !canRead) return;
    // CVET tem clinic.read, mas não pets.read — evita 403/timeout inútil na lista.
    if (!canReadPets) {
      setPets([]);
      setPetsLoading(false);
      return;
    }
    setPetsLoading(true);
    void hubPetsApi
      .list(clinicId, false, situationFilter)
      .then((r) => setPets(r.pets ?? []))
      .catch(() => setPets([]))
      .finally(() => setPetsLoading(false));
  }, [clinicId, canRead, canReadPets, situationFilter]);

  useEffect(() => {
    if (initialPetId) setSelectedId(initialPetId);
  }, [initialPetId]);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const filteredPets = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? pets.filter((p) => {
          const name = p.name.toLowerCase();
          const guardian = (p.primary_guardian?.guardian_name ?? '').toLowerCase();
          return name.includes(q) || guardian.includes(q);
        })
      : pets;
    return [...list].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [pets, search]);

  const selectedPetFromList = pets.find((p) => p.id === selectedId);
  const selectedPet =
    selectedPetFromList ||
    (clinicId && selectedId ? petFromEncounterContext(selectedId, clinicId, encounters) : undefined);

  const petsForList = useMemo(() => {
    if (!selectedPet || pets.some((p) => p.id === selectedPet.id)) return filteredPets;
    return [selectedPet, ...filteredPets];
  }, [filteredPets, pets, selectedPet]);

  const loadPetClinical = useCallback(async () => {
    if (!clinicId || !selectedId) return;
    const keepContent = loadedPetIdRef.current === selectedId;
    if (keepContent) setRefreshing(true);
    else setLoading(true);

    const pickSettled = <T,>(r: PromiseSettledResult<T>, fallback: T): T =>
      r.status === 'fulfilled' ? r.value : fallback;

    // Fase 1: exames + anexos (caminho do laudo). Evita listByPet no caminho crítico —
    // a listagem enriquecida de atendimentos pode estourar o timeout do cliente.
    const core = await Promise.allSettled([
      hubClinicalExamsApi.list(clinicId, { petId: selectedId }),
      hubClinicalApi.listAttachments(clinicId, { petId: selectedId }),
      hubClinicalCasesApi.list(clinicId, { petId: selectedId }),
    ]);
    const examsCore = pickSettled(core[0], { exams: [] }).exams ?? [];
    setExams(examsCore);
    setAttachments(pickSettled(core[1], { attachments: [] }).attachments ?? []);
    setCases(pickSettled(core[2], { cases: [] }).cases ?? []);

    const examEncounterId = examsCore.find((e) => e.hub_encounter_id)?.hub_encounter_id ?? null;
    if (examEncounterId) {
      try {
        const { encounter } = await hubEncountersApi.get(examEncounterId, clinicId);
        setEncounters([encounter]);
      } catch {
        // cabeçalho do pet fica para a fase 2
      }
    }

    if (core[0]?.status === 'rejected') {
      const first = core.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
      showError((first?.reason as Error)?.message || 'Erro ao carregar prontuário');
    } else {
      loadedPetIdRef.current = selectedId;
    }
    setLoading(false);

    // Fase 2: histórico completo em background (não bloqueia Exames).
    const rest = await Promise.allSettled([
      hubEncountersApi.listByPet(clinicId, selectedId),
      hubClinicalTimelineApi.list(clinicId, { petId: selectedId }),
      hubClinicalApi.listPetFlags(clinicId, selectedId),
      hubClinicalApi.listPrescriptions(clinicId, selectedId),
      hubClinicalApi.listVaccinations(clinicId, selectedId),
      canReadPets
        ? hubPetsApi.listProfileChanges(clinicId, selectedId)
        : Promise.resolve({ changes: [] as HubPetProfileChange[] }),
      hubSpecialistReferralsApi.list(clinicId, { petId: selectedId }),
      hubClinicalApi.listSurgeries(clinicId, undefined, undefined, selectedId),
      hubClinicalApi.listHospitalizations(clinicId, undefined, undefined, selectedId),
    ]);
    const encList = pickSettled(rest[0], { encounters: [] }).encounters ?? [];
    if (encList.length) setEncounters(encList);
    setTimelineEvents(pickSettled(rest[1], { events: [] }).events ?? []);
    setFlags(pickSettled(rest[2], { flags: [] }).flags ?? []);
    setPrescriptions(pickSettled(rest[3], { prescriptions: [] }).prescriptions ?? []);
    setVaccinations(pickSettled(rest[4], { vaccinations: [] }).vaccinations ?? []);
    setProfileChanges(pickSettled(rest[5], { changes: [] }).changes ?? []);
    setReferrals(pickSettled(rest[6], { referrals: [] }).referrals ?? []);
    setSurgeries(pickSettled(rest[7], { surgeries: [] }).surgeries ?? []);
    setHospitalizations(pickSettled(rest[8], { hospitalizations: [] }).hospitalizations ?? []);
    setRefreshing(false);
  }, [clinicId, selectedId, showError, canReadPets]);

  useEffect(() => {
    void loadPetClinical();
  }, [loadPetClinical]);

  useEffect(() => {
    if (!selectedId) return;
    if (typeof window === 'undefined' || !window.matchMedia('(max-width: 960px)').matches) return;
    document
      .querySelector('.hub-clinic-records__detail')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [selectedId]);

  const handleSelect = (petId: string) => {
    setSelectedId(petId);
    syncUrl(petId, tab);
  };

  const handleTabChange = (nextTab: ClinicRecordsTabId) => {
    setTab(nextTab);
    syncUrl(selectedId, nextTab);
  };

  const addFlag = async () => {
    if (!clinicId || !selectedId || !newFlagLabel.trim() || !canWrite) return;
    try {
      await hubClinicalApi.upsertPetFlag({
        clinic_id: clinicId,
        pet_id: selectedId,
        flag_key: newFlagKey,
        label: newFlagLabel.trim(),
        profile_source: 'clinic',
      });
      setNewFlagLabel('');
      await loadPetClinical();
      showSuccess('Alerta clínico salvo');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao salvar alerta');
    }
  };

  const removeFlag = async (flag: HubPetClinicalFlag) => {
    if (!clinicId || !selectedId || !canWrite) return;
    try {
      await hubClinicalApi.upsertPetFlag({
        clinic_id: clinicId,
        pet_id: selectedId,
        flag_key: flag.flag_key,
        label: flag.label || defaultClinicalFlagLabel(flag.flag_key),
        notes: flag.notes ?? null,
        active: false,
        profile_source: 'clinic',
      });
      await loadPetClinical();
      showSuccess('Alerta removido da ficha');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao remover alerta');
    }
  };

  const saveHealthFicha = async (patch: {
    neutered?: boolean | null;
    behavior_tags?: string[] | null;
  }) => {
    if (!clinicId || !selectedId || !canWritePets) return;
    setSavingFicha(true);
    try {
      const { pet } = await hubPetsApi.update(selectedId, {
        clinic_id: clinicId,
        ...patch,
        behavior_tags_mode: 'replace',
        profile_source: 'clinic',
      });
      setPets((prev) => prev.map((p) => (p.id === pet.id ? { ...p, ...pet } : p)));
      await loadPetClinical();
      showSuccess('Ficha atualizada');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao atualizar ficha');
    } finally {
      setSavingFicha(false);
    }
  };

  const startEncounterBoardItem = useMemo((): DayBoardItem | null => {
    if (!startEncounterOpen || !selectedPet) return null;
    return {
      kind: 'appointment_slot',
      pet_id: selectedPet.id,
      guardian_id: selectedPet.primary_guardian?.guardian_id ?? null,
      pet: {
        id: selectedPet.id,
        name: selectedPet.name,
        species: selectedPet.species,
        breed: selectedPet.breed ?? null,
      },
      guardian: selectedPet.primary_guardian
        ? {
            id: selectedPet.primary_guardian.guardian_id,
            full_name: selectedPet.primary_guardian.guardian_name,
          }
        : null,
      title: 'Novo atendimento',
    };
  }, [startEncounterOpen, selectedPet]);

  const assertCanStartEncounter = (): boolean => {
    if (!clinicId || !selectedId || !canWrite) return false;
    if (selectedPet && !isPetEligibleForNewOp(selectedPet)) {
      showError(
        hasValidPetDeath(selectedPet)
          ? 'Pet falecido — não é possível iniciar atendimento, cirurgia ou internação.'
          : 'Pet arquivado — não é possível iniciar atendimento, cirurgia ou internação.',
      );
      return false;
    }
    if (!getSelectedUnitId()) {
      showError('Selecione uma unidade no cabeçalho para abrir o atendimento.');
      return false;
    }
    return true;
  };

  const openStartEncounterModal = () => {
    if (!assertCanStartEncounter()) return;
    setWalkInIntake(null);
    setStartEncounterOpen(false);
    setWalkInOpen(true);
  };

  useEffect(() => {
    if (searchParams.get('resume_start') !== '1') return;
    if (!selectedPet) return;
    openStartEncounterModal();
    const next = new URLSearchParams(searchParams);
    next.delete('resume_start');
    setSearchParams(next, { replace: true });
  }, [searchParams, selectedPet, setSearchParams]);

  /** Exame/encaminhamento: picker de atendimento → página dedicada. */
  const openSolicitacaoFromRecord = (kind: ClinicRecordsSolicitacaoKind) => {
    if (!assertCanStartEncounter()) return;
    setSolicitacaoPickerKind(kind);
  };

  const resolveSolicitacaoEncounter = (encounterId: string) => {
    if (!selectedId || !solicitacaoPickerKind) return;
    const kind = solicitacaoPickerKind;
    setSolicitacaoPickerKind(null);
    navigate(solicitacaoDedicatedPath(kind, selectedId, encounterId), { state: { from: 'records' } });
  };

  const startEncounterFromRecord = async (
    _item: DayBoardItem,
    opts: { hub_case_id?: string | null; create_new_case?: boolean; new_case_title?: string | null },
  ) => {
    if (!assertCanStartEncounter() || !clinicId || !selectedId) return;
    const unitId = getSelectedUnitId();
    if (!unitId) {
      showError('Selecione uma unidade no cabeçalho para abrir o atendimento.');
      return;
    }
    if (!walkInIntake?.hubServiceTypeId) {
      showError('Selecione o serviço clínico para iniciar o atendimento.');
      setStartEncounterOpen(false);
      setWalkInOpen(true);
      return;
    }
    setStartingEncounter(true);
    try {
      const { encounter } = await hubEncountersApi.create({
        clinic_id: clinicId,
        pet_id: selectedId,
        unit_id: unitId,
        guardian_id: walkInIntake.guardianId ?? selectedPet?.primary_guardian?.guardian_id ?? null,
        hub_staff_member_id: walkInIntake.staffId ?? null,
        hub_service_type_id: walkInIntake.hubServiceTypeId,
        chief_complaint: walkInIntake.complaint.trim() || null,
        encounter_type: walkInIntake.entryKind === 'emergency' ? 'emergency' : 'consultation',
        care_location_kind: walkInIntake.careLocation?.care_location_kind ?? 'own_unit',
        hub_partner_clinic_id:
          walkInIntake.careLocation?.care_location_kind === 'partner_clinic'
            ? walkInIntake.careLocation.hub_partner_clinic_id
            : null,
        hub_case_id: opts.hub_case_id ?? null,
        create_new_case: opts.create_new_case,
        new_case_title: opts.new_case_title ?? null,
      });
      setStartEncounterOpen(false);
      setWalkInIntake(null);
      navigate(`/hub/clinica/atendimentos/${encounter.id}`, { state: { from: 'records' } });
    } catch (e: unknown) {
      if (
        presenceFlow.handleError(e, () => startEncounterFromRecord(_item, opts), {
          petId: selectedId,
        })
      ) {
        return;
      }
      showError((e as Error)?.message || 'Erro ao iniciar atendimento');
      throw e;
    } finally {
      setStartingEncounter(false);
    }
  };

  const openEncountersForPet = useMemo(() => listOpenEncounters(encounters), [encounters]);

  if (!canRead) {
    return <p className="hub-clientes__muted hub-clinic-page__pad">Sem permissão para prontuários.</p>;
  }

  return (
    <div className="hub-clientes hub-clinic-records">
      <ClinicRecordsPetList
        pets={petsForList}
        selectedId={selectedId}
        search={search}
        onSearchChange={setSearch}
        situationFilter={situationFilter}
        onSituationFilterChange={setSituationFilter}
        onSelect={handleSelect}
        loading={petsLoading && !selectedPet}
      />
      <ClinicRecordsDetail
        pet={selectedPet}
        loading={Boolean(selectedId) && (loading || (!selectedPet && (petsLoading || loading)))}
        refreshing={refreshing}
        tab={tab}
        onTabChange={handleTabChange}
        canWrite={canWrite}
        canWritePets={canWritePets}
        clinicId={clinicId}
        cases={cases}
        encounters={encounters}
        timelineEvents={timelineEvents}
        flags={flags}
        prescriptions={prescriptions}
        vaccinations={vaccinations}
        attachments={attachments}
        exams={exams}
        referrals={referrals}
        surgeries={surgeries}
        hospitalizations={hospitalizations}
        profileChanges={profileChanges}
        newFlagKey={newFlagKey}
        newFlagLabel={newFlagLabel}
        onNewFlagKeyChange={setNewFlagKey}
        onNewFlagLabelChange={setNewFlagLabel}
        startingEncounter={startingEncounter}
        savingFicha={savingFicha}
        onStartEncounter={openStartEncounterModal}
        onRequestExamOrder={() => openSolicitacaoFromRecord('exam')}
        onRequestReferral={() => openSolicitacaoFromRecord('referral')}
        onAddFlag={() => void addFlag()}
        onRemoveFlag={(flag) => void removeFlag(flag)}
        onSaveHealthFicha={(patch) => void saveHealthFicha(patch)}
        onExamResultSaved={() => void loadPetClinical()}
        onPreventiveCompleted={() => void loadPetClinical()}
      />
      {clinicId ? (
        <ClinicWalkInPanel
          open={walkInOpen}
          clinicId={clinicId}
          mode="start_now"
          lockPatient
          presetPetId={selectedPet?.id ?? selectedId}
          presetPetName={selectedPet?.name ?? null}
          presetGuardianId={selectedPet?.primary_guardian?.guardian_id ?? null}
          presetGuardianName={selectedPet?.primary_guardian?.guardian_name ?? null}
          onClose={() => setWalkInOpen(false)}
          onSubmit={async (payload) => {
            setWalkInIntake(payload);
            setWalkInOpen(false);
            setStartEncounterOpen(true);
          }}
          submitting={startingEncounter}
        />
      ) : null}
      {clinicId ? (
        <StartEncounterModal
          open={startEncounterOpen}
          clinicId={clinicId}
          item={startEncounterBoardItem}
          onClose={() => {
            setStartEncounterOpen(false);
            setWalkInIntake(null);
          }}
          onStart={startEncounterFromRecord}
          starting={startingEncounter}
          onPresenceConflict={(conflict) => {
            presenceFlow.armRetry(() => setStartEncounterOpen(true), { petId: selectedId });
            presenceFlow.openConflict(conflict);
          }}
        />
      ) : null}
      <OpenClinicalPresenceDialogHost flow={presenceFlow} retryLabel="iniciar este" />
      {clinicId && selectedPet && solicitacaoPickerKind ? (
        <SolicitacaoEncounterPickerPanel
          open
          clinicId={clinicId}
          pet={selectedPet}
          kind={solicitacaoPickerKind}
          openEncounters={openEncountersForPet}
          onClose={() => setSolicitacaoPickerKind(null)}
          onResolved={resolveSolicitacaoEncounter}
        />
      ) : null}
    </div>
  );
};

export default HubClinicRecordsPage;
