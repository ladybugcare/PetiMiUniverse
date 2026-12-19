import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { User, Dog, Loader2, Stethoscope, Calendar, Siren, Zap, Plus } from 'lucide-react';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';
import type { HubComboboxOption } from '../../components/HubSearchableCombobox';
import { hubStaffApi, type HubStaffMember } from '../../api/hubStaffApi';
import { HubCancelButton } from '../../components/HubCancelButton';
import { hubGuardiansApi, type HubGuardianPet } from '../../api/hubGuardiansApi';
import { hubServiceTypesApi, type HubServiceType } from '../../api/hubServiceTypesApi';
import { normalizeServiceGroupSlug } from '../../utils/serviceTypeSlug';
import type { NewAppointmentInitial } from '../agenda/NewAppointmentModal';
import {
  ReceptionQuickRegisterPanel,
  type QuickRegisterSaveResult,
} from '../agenda/ReceptionQuickRegisterPanel';
import {
  CareLocationFields,
  type CareLocationValue,
} from '../../components/CareLocationFields';
import { todayYmd } from './clinicalDisplay';
import {
  clinicWalkInPrimaryCtaLabel,
  clinicWalkInRoutineHint,
  shouldShowClinicWalkInScheduleStep,
  type ClinicWalkInPanelMode,
  type ClinicWalkInSubmitPayload,
} from './clinicWalkInIntake';
import '../agenda/new-appointment-modal.css';
import './ClinicWalkInPanel.css';

export type { ClinicWalkInPanelMode, ClinicWalkInSubmitPayload };

type Props = {
  open: boolean;
  clinicId: string;
  onClose: () => void;
  /** Pré-seleciona o profissional (ex.: usuário logado no consultório). */
  defaultStaffId?: string | null;
  presetGuardianId?: string | null;
  presetPetId?: string | null;
  presetGuardianName?: string | null;
  presetPetName?: string | null;
  /** Trava tutor/pet quando o atendimento já parte do prontuário, ficha ou caso. */
  lockPatient?: boolean;
  /**
   * `queue`: registra na fila (cockpit/recepção).
   * `start_now`: inicia o atendimento na hora, sem agendar.
   */
  mode?: ClinicWalkInPanelMode;
  /** Abre a agenda principal em modo encaixe (recepção unificada). */
  onWalkInAgenda?: (initial: NewAppointmentInitial) => void;
  /** Abre a agenda para agendamento futuro (consulta de rotina). */
  onScheduleAgenda?: (initial: NewAppointmentInitial) => void;
  /**
   * Chamado ao confirmar a entrada. Cria apenas um `hub_appointments` com status `checked_in`.
   * A seleção de caso clínico acontece mais tarde no modal "Iniciar atendimento".
   */
  onSubmit: (payload: ClinicWalkInSubmitPayload) => Promise<void>;
  submitting: boolean;
};

const ClinicWalkInPanel: React.FC<Props> = ({
  open,
  clinicId,
  onClose,
  defaultStaffId,
  presetGuardianId,
  presetPetId,
  presetGuardianName,
  presetPetName,
  lockPatient = false,
  mode = 'queue',
  onSubmit,
  onScheduleAgenda,
  onWalkInAgenda,
  submitting,
}) => {
  const [staff, setStaff] = useState<HubStaffMember[]>([]);
  const [guardianOptions, setGuardianOptions] = useState<HubComboboxOption[]>([]);
  const [guardiansLoading, setGuardiansLoading] = useState(false);
  const [guardianId, setGuardianId] = useState('');
  const [guardianPets, setGuardianPets] = useState<HubGuardianPet[]>([]);
  const [petId, setPetId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [serviceTypeId, setServiceTypeId] = useState('');
  const [clinicalServiceOptions, setClinicalServiceOptions] = useState<HubComboboxOption[]>([]);
  const [complaint, setComplaint] = useState('');
  const [entryKind, setEntryKind] = useState<'routine' | 'emergency'>('routine');
  /** Rotina: atender já (encaixe na agenda) ou só abrir o fluxo de agendamento. */
  const [routineAgendaMode, setRoutineAgendaMode] = useState<'immediate' | 'schedule'>('immediate');
  const [clinicalServiceRows, setClinicalServiceRows] = useState<HubServiceType[]>([]);
  const [careLocation, setCareLocation] = useState<CareLocationValue>({
    care_location_kind: 'own_unit',
    hub_partner_clinic_id: null,
  });
  const [quickRegisterOpen, setQuickRegisterOpen] = useState(false);
  const [quickRegisterPetsOnly, setQuickRegisterPetsOnly] = useState(false);
  /** Pet recém-criado no cadastro rápido — aplicado após o reload da lista. */
  const pendingPetIdRef = useRef<string | null>(null);

  const reloadGuardianOptions = useCallback(async () => {
    if (!clinicId) return;
    setGuardiansLoading(true);
    try {
      const { guardians } = await hubGuardiansApi.list(clinicId, false, { status: 'active' });
      setGuardianOptions(
        guardians.map((g) => ({
          value: g.id,
          label: g.full_name,
          icon: <User size={18} strokeWidth={2} aria-hidden />,
        })),
      );
    } catch {
      setGuardianOptions([]);
    } finally {
      setGuardiansLoading(false);
    }
  }, [clinicId]);

  useEffect(() => {
    if (!open) {
      setGuardianId('');
      setGuardianPets([]);
      setPetId('');
      setStaffId('');
      setServiceTypeId('');
      setComplaint('');
      setEntryKind('routine');
      setRoutineAgendaMode('immediate');
      setClinicalServiceRows([]);
      setCareLocation({ care_location_kind: 'own_unit', hub_partner_clinic_id: null });
      setQuickRegisterOpen(false);
      setQuickRegisterPetsOnly(false);
      pendingPetIdRef.current = null;
      return;
    }
    if (presetGuardianId) setGuardianId(presetGuardianId);
    if (presetPetId) {
      pendingPetIdRef.current = presetPetId;
      setPetId(presetPetId);
    }
    if (!clinicId) return;
    void hubStaffApi.list(clinicId).then((r) => {
      setStaff(r.staff ?? []);
      if (defaultStaffId) setStaffId(defaultStaffId);
    });
  }, [open, clinicId, defaultStaffId, presetGuardianId, presetPetId]);

  useEffect(() => {
    if (!open || !clinicId) return;
    void reloadGuardianOptions();
  }, [open, clinicId, reloadGuardianOptions]);

  useEffect(() => {
    if (!open || !clinicId) return;
    void hubServiceTypesApi.list(clinicId, false, false).then((r) => {
      // Só grupo Clínica: internação e cirurgia têm fluxos próprios (Nova internação / Nova cirurgia).
      const rows = (r.service_types ?? []).filter((st) => {
        if (st.active === false) return false;
        if (st.deleted_at) return false;
        return normalizeServiceGroupSlug(st.service_group) === 'clinica';
      });
      setClinicalServiceRows(rows);
      setClinicalServiceOptions(rows.map((st) => ({ value: st.id, label: st.name })));
    });
  }, [open, clinicId]);

  useEffect(() => {
    if (!guardianId || !clinicId) {
      setGuardianPets([]);
      if (lockPatient && presetPetId) {
        setPetId(presetPetId);
        return;
      }
      setPetId('');
      return;
    }
    void hubGuardiansApi.getById(guardianId, clinicId).then(({ pets }) => {
      const list = pets ?? [];
      setGuardianPets(list);
      const pending = pendingPetIdRef.current;
      if (pending && list.some((p) => p.id === pending)) {
        pendingPetIdRef.current = null;
        setPetId(pending);
        return;
      }
      setPetId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        if (list.length === 1) return list[0]!.id;
        return '';
      });
    });
  }, [guardianId, clinicId, lockPatient, presetPetId]);

  const applyQuickRegisterResult = useCallback(
    async (result: QuickRegisterSaveResult) => {
      await reloadGuardianOptions();
      const focusPetId =
        result.pets.length > 0 ? result.pets[result.pets.length - 1]!.id : null;
      pendingPetIdRef.current = focusPetId;

      if (result.guardian.id === guardianId) {
        if (!clinicId) return;
        const { pets } = await hubGuardiansApi.getById(result.guardian.id, clinicId);
        const list = pets ?? [];
        setGuardianPets(list);
        if (focusPetId && list.some((p) => p.id === focusPetId)) {
          pendingPetIdRef.current = null;
          setPetId(focusPetId);
        } else if (list.length === 1) {
          pendingPetIdRef.current = null;
          setPetId(list[0]!.id);
        }
        return;
      }

      setGuardianId(result.guardian.id);
    },
    [clinicId, guardianId, reloadGuardianOptions],
  );

  const openQuickRegisterFull = useCallback(() => {
    setQuickRegisterPetsOnly(false);
    setQuickRegisterOpen(true);
  }, []);

  const openQuickRegisterPetsOnly = useCallback(() => {
    setQuickRegisterPetsOnly(true);
    setQuickRegisterOpen(true);
  }, []);

  const guardianName = useMemo(
    () =>
      guardianOptions.find((g) => g.value === guardianId)?.label ||
      presetGuardianName ||
      '',
    [guardianOptions, guardianId, presetGuardianName],
  );

  const lockedPetName = useMemo(
    () => guardianPets.find((p) => p.id === petId)?.name || presetPetName || '',
    [guardianPets, petId, presetPetName],
  );

  const patientLocked = Boolean(lockPatient && presetPetId);

  const staffOptions: HubComboboxOption[] = useMemo(
    () => staff.filter((s) => s.active !== false).map((s) => ({ value: s.id, label: s.full_name })),
    [staff],
  );

  const petOptions: HubComboboxOption[] = useMemo(
    () => guardianPets.map((p) => ({ value: p.id, label: p.name })),
    [guardianPets],
  );

  const canStartNow =
    Boolean(serviceTypeId) &&
    !submitting &&
    (entryKind === 'emergency' || routineAgendaMode === 'immediate') &&
    // Rotina: exige tutor e pet; emergência: pode abrir sem eles.
    // Com paciente travado, o pet já veio do prontuário/ficha/caso; o tutor pode ser resolvido na API.
    (entryKind === 'emergency' ||
      (Boolean(petId) && (Boolean(guardianId) || patientLocked)));

  const canScheduleAgenda =
    mode !== 'start_now' &&
    Boolean(onScheduleAgenda) &&
    Boolean(guardianId) &&
    Boolean(petId) &&
    Boolean(serviceTypeId) &&
    !submitting &&
    entryKind === 'routine' &&
    routineAgendaMode === 'schedule';

  const showScheduleStep = shouldShowClinicWalkInScheduleStep({
    mode,
    entryKind,
    hasScheduleHandler: Boolean(onScheduleAgenda),
  });

  const buildAgendaInitial = (): NewAppointmentInitial | null => {
    const st = clinicalServiceRows.find((x) => x.id === serviceTypeId);
    if (!st) return null;
    const petName = guardianPets.find((p) => p.id === petId)?.name ?? '';
    const guardianName = guardianOptions.find((g) => g.value === guardianId)?.label ?? '';
    const dur =
      typeof st.default_duration_minutes === 'number' && st.default_duration_minutes > 0
        ? st.default_duration_minutes
        : 30;
    const q = complaint.trim();
    return {
      date: todayYmd(),
      guardian_id: guardianId,
      guardian_name: guardianName,
      pet_id: petId,
      pet_name: petName,
      hub_staff_member_id: staffId || null,
      walk_in_emergency: entryKind === 'emergency',
      services: [
        {
          hub_service_type_id: serviceTypeId,
          name: st.name,
          duration_minutes: dur,
        },
      ],
      notes: q || null,
      title: q ? q.slice(0, 200) : `${st.name} — ${petName}`,
    };
  };

  const handleStartNow = () => {
    if (!canStartNow) return;
    if (mode !== 'start_now' && onWalkInAgenda) {
      const initial = buildAgendaInitial();
      if (!initial) return;
      onWalkInAgenda(initial);
      onClose();
      return;
    }
    const st = clinicalServiceRows.find((x) => x.id === serviceTypeId);
    const dur =
      typeof st?.default_duration_minutes === 'number' && st.default_duration_minutes > 0
        ? st.default_duration_minutes
        : 60;
    void onSubmit({
      petId: petId || null,
      guardianId: guardianId || null,
      staffId: staffId || null,
      complaint,
      hubServiceTypeId: serviceTypeId,
      entryKind,
      durationMinutes: dur,
      careLocation,
    })
      .then(() => {
        setGuardianId('');
        setGuardianPets([]);
        setPetId('');
        setStaffId('');
        setServiceTypeId('');
        setComplaint('');
        setEntryKind('routine');
        setRoutineAgendaMode('immediate');
      })
      .catch(() => {
        /* erro tratado na página */
      });
  };

  const goScheduleOnMainAgenda = () => {
    if (!canScheduleAgenda || !onScheduleAgenda) return;
    const initial = buildAgendaInitial();
    if (!initial) return;
    onScheduleAgenda(initial);
  };

  const footer = (
    <>
      <HubCancelButton onClick={onClose} disabled={submitting} />
      {entryKind === 'routine' && routineAgendaMode === 'schedule' && onScheduleAgenda ? (
        <button type="button" className="hub-btn hub-btn--primary nam-intake-footer-primary" disabled={!canScheduleAgenda} onClick={goScheduleOnMainAgenda}>
          <Calendar size={18} strokeWidth={2} aria-hidden />
          Abrir agenda para agendar
        </button>
      ) : (
        <button type="button" className="hub-btn hub-btn--primary nam-intake-footer-primary" disabled={!canStartNow} onClick={handleStartNow}>
          {submitting ? (
            clinicWalkInPrimaryCtaLabel({
              mode,
              submitting: true,
              usesAgendaWalkIn: Boolean(onWalkInAgenda),
              entryKind,
            })
          ) : (
            <>
              {mode === 'start_now' ? (
                <Stethoscope size={18} strokeWidth={2} aria-hidden />
              ) : onWalkInAgenda || entryKind === 'emergency' ? (
                <Zap size={18} strokeWidth={2} aria-hidden />
              ) : (
                <Stethoscope size={18} strokeWidth={2} aria-hidden />
              )}
              {clinicWalkInPrimaryCtaLabel({
                mode,
                submitting: false,
                usesAgendaWalkIn: Boolean(onWalkInAgenda),
                entryKind,
              })}
            </>
          )}
        </button>
      )}
    </>
  );

  return (
    <>
    <HubSidePanel
      open={open}
      onClose={onClose}
      title="Atendimento clínico"
      titleIcon={<Stethoscope size={22} strokeWidth={2} aria-hidden />}
      footer={footer}
    >
      <div className="nam-form clinic-walkin">
        <div className="nam-section nam-section--quick">
          <div className="nam-quick-card">
            <div className="nam-row nam-row--cols2">
              <div className="nam-field">
                <label className="nam-label" htmlFor="clinic-walkin-guardian">
                  Tutor
                </label>
                {patientLocked ? (
                  <div className="nam-field-shell" role="status">
                    <span className="nam-field-shell__icon" aria-hidden>
                      <User size={18} strokeWidth={2} />
                    </span>
                    <span className="nam-field-shell__text">{guardianName || 'Tutor do pet'}</span>
                  </div>
                ) : guardiansLoading ? (
                  <div className="nam-field-shell nam-field-shell--waiting" aria-busy="true">
                    <span className="nam-field-shell__icon">
                      <Loader2 size={18} strokeWidth={2} className="nam-field-shell__spin" aria-hidden />
                    </span>
                    <span className="nam-field-shell__text">Carregando tutores…</span>
                  </div>
                ) : (
                  <HubSearchableCombobox
                    id="clinic-walkin-guardian"
                    className="hub-combobox--clientes"
                    options={guardianOptions}
                    value={guardianId}
                    onChange={setGuardianId}
                    placeholder="Buscar tutor…"
                    triggerIcon={<User size={18} strokeWidth={2} aria-hidden />}
                    ariaLabel="Selecionar tutor"
                    allowCreate={false}
                    enterCommitsUniqueMatch={false}
                  />
                )}
              </div>
              <div className="nam-field">
                <label className="nam-label" htmlFor={guardianId ? 'clinic-walkin-pet' : undefined}>
                  Pet
                </label>
                {patientLocked ? (
                  <div className="nam-field-shell" role="status">
                    <span className="nam-field-shell__icon" aria-hidden>
                      <Dog size={18} strokeWidth={2} />
                    </span>
                    <span className="nam-field-shell__text">{lockedPetName || 'Pet selecionado'}</span>
                  </div>
                ) : guardianId ? (
                  petOptions.length > 0 ? (
                    <HubSearchableCombobox
                      id="clinic-walkin-pet"
                      className="hub-combobox--clientes"
                      options={petOptions}
                      value={petId}
                      onChange={setPetId}
                      placeholder="Selecionar pet…"
                      triggerIcon={<Dog size={18} strokeWidth={2} aria-hidden />}
                      ariaLabel="Selecionar pet"
                      allowCreate={false}
                    />
                  ) : (
                    <div className="nam-field-shell nam-field-shell--empty" role="status">
                      <span className="nam-field-shell__icon" aria-hidden>
                        <Dog size={18} strokeWidth={2} />
                      </span>
                      <span className="nam-field-shell__text">Nenhum pet cadastrado para este tutor</span>
                    </div>
                  )
                ) : (
                  <div className="nam-field-shell nam-field-shell--blocked" role="status">
                    <span className="nam-field-shell__icon" aria-hidden>
                      <Dog size={18} strokeWidth={2} />
                    </span>
                    <span className="nam-field-shell__text">Selecione um tutor primeiro</span>
                  </div>
                )}
              </div>
            </div>

            {patientLocked ? null : (
            <button
              type="button"
              className="nam-quick-register-btn"
              onClick={guardianId ? openQuickRegisterPetsOnly : openQuickRegisterFull}
            >
              <Plus size={16} strokeWidth={2} aria-hidden />
              {guardianId ? 'Cadastrar outros pets' : 'Cadastrar tutor e pets'}
            </button>
            )}

            <hr className="clinic-walkin__divider" />

            <div className="clinic-walkin__block">
              <span className="clinic-walkin__block-label" id="clinic-walkin-entry-label">
                Tipo de entrada
              </span>
              <div
                className="clinic-walkin__seg"
                role="radiogroup"
                aria-labelledby="clinic-walkin-entry-label"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={entryKind === 'routine'}
                  className={`clinic-walkin__seg-btn${entryKind === 'routine' ? ' clinic-walkin__seg-btn--on' : ''}`}
                  onClick={() => {
                    setEntryKind('routine');
                    setRoutineAgendaMode('immediate');
                  }}
                >
                  <Calendar size={15} strokeWidth={2} aria-hidden />
                  Rotina
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={entryKind === 'emergency'}
                  className={`clinic-walkin__seg-btn${entryKind === 'emergency' ? ' clinic-walkin__seg-btn--on' : ''}`}
                  onClick={() => setEntryKind('emergency')}
                >
                  <Siren size={15} strokeWidth={2} aria-hidden />
                  Urgência
                </button>
              </div>
              {entryKind === 'emergency' ? (
                <p className="clinic-walkin__hint clinic-walkin__hint--emergency">
                  {mode === 'start_now'
                    ? 'O atendimento inicia agora. Tutor e pet já estão selecionados.'
                    : (
                      <>
                        Entra na fila como <strong>Aguardando</strong>. Tutor e pet são opcionais agora.
                      </>
                    )}
                </p>
              ) : (
                <p className="clinic-walkin__hint clinic-walkin__hint--info">
                  {clinicWalkInRoutineHint(mode)}
                </p>
              )}
            </div>

            {showScheduleStep ? (
              <div className="clinic-walkin__block">
                <span className="clinic-walkin__block-label" id="clinic-walkin-next-label">
                  Próximo passo
                </span>
                <div
                  className="clinic-walkin__seg"
                  role="radiogroup"
                  aria-labelledby="clinic-walkin-next-label"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={routineAgendaMode === 'immediate'}
                    className={`clinic-walkin__seg-btn${routineAgendaMode === 'immediate' ? ' clinic-walkin__seg-btn--on' : ''}`}
                    onClick={() => setRoutineAgendaMode('immediate')}
                  >
                    <Stethoscope size={15} strokeWidth={2} aria-hidden />
                    Atender agora
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={routineAgendaMode === 'schedule'}
                    className={`clinic-walkin__seg-btn${routineAgendaMode === 'schedule' ? ' clinic-walkin__seg-btn--on' : ''}`}
                    onClick={() => setRoutineAgendaMode('schedule')}
                  >
                    <Calendar size={15} strokeWidth={2} aria-hidden />
                    Agendar
                  </button>
                </div>
              </div>
            ) : null}

            <hr className="clinic-walkin__divider" />

            <div className="nam-field">
              <label className="nam-label" htmlFor="clinic-walkin-service">
                Serviço clínico
              </label>
              {clinicalServiceOptions.length === 0 ? (
                <p className="nam-muted">
                  Nenhum serviço clínico ativo. Configure em Serviços (grupo Clínica). Internação e
                  cirurgia usam os botões próprios.
                </p>
              ) : (
                <HubSearchableCombobox
                  id="clinic-walkin-service"
                  className="hub-combobox--clientes"
                  options={clinicalServiceOptions}
                  value={serviceTypeId}
                  onChange={setServiceTypeId}
                  placeholder="Selecionar serviço…"
                  triggerIcon={<Stethoscope size={18} strokeWidth={2} aria-hidden />}
                  ariaLabel="Selecionar serviço clínico"
                  allowCreate={false}
                />
              )}
            </div>

            <div className="nam-field">
              <label className="nam-label" htmlFor="clinic-walkin-staff">
                Profissional
              </label>
              <HubSearchableCombobox
                id="clinic-walkin-staff"
                className="hub-combobox--clientes"
                options={staffOptions}
                value={staffId}
                onChange={setStaffId}
                placeholder="Selecionar…"
                triggerIcon={<User size={18} strokeWidth={2} aria-hidden />}
                ariaLabel="Selecionar profissional"
                allowCreate={false}
              />
            </div>

            <div className="nam-field">
              <label className="nam-label" htmlFor="walk_complaint">
                Queixa principal
              </label>
              <textarea
                id="walk_complaint"
                className="nam-textarea"
                value={complaint}
                onChange={(e) => setComplaint(e.target.value)}
                rows={3}
                maxLength={1000}
                placeholder="Descreva o motivo do atendimento…"
              />
              <p className="nam-char-count">{complaint.length}/1000</p>
            </div>

            <CareLocationFields
              clinicId={clinicId}
              value={careLocation}
              onChange={setCareLocation}
              idPrefix="walkin-care"
            />
          </div>
        </div>
      </div>
    </HubSidePanel>
    {patientLocked ? null : (
    <ReceptionQuickRegisterPanel
      open={quickRegisterOpen}
      clinicId={clinicId}
      petsOnly={quickRegisterPetsOnly}
      existingGuardianId={guardianId || undefined}
      existingGuardianName={guardianName || undefined}
      onClose={() => {
        setQuickRegisterOpen(false);
        setQuickRegisterPetsOnly(false);
      }}
      onSaved={applyQuickRegisterResult}
    />
    )}
    </>
  );
};

export default ClinicWalkInPanel;
