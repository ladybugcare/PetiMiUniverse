import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { BedDouble } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { hubClinicalApi, type HubHospitalBed, type HubHospitalization } from '../../api/hubClinicalApi';
import { getSelectedUnitId, useSelectedUnitId } from '../../utils/useSelectedUnitId';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubCancelButton } from '../../components/HubCancelButton';
import { HubPetAvatar } from '../../components/HubPetAvatar';
import ClinicalCaseLinkFields, {
  type ClinicalCaseLinkValue,
  isCaseLinkResolved,
} from '../../components/clinical/ClinicalCaseLinkFields';
import { useMyStaffMember } from '../../hooks/useMyStaffMember';
import {
  BED_STATUS_LABEL,
  buildHospAdmitReason,
  formatHospDate,
  HOSP_STATUS_LABEL,
} from './hospital/hospDisplay';
import HospBedAssignPanel from './hospital/HospBedAssignPanel';
import HospDischargePanel from './hospital/HospDischargePanel';
import HospAdmitForm, { type HospAdmitDraft } from './hospital/HospAdmitForm';
import {
  filterHospitalizations,
  type CockpitOpsFilter,
} from './vet-cockpit/cockpitOpsBoard';

export type HubClinicHospitalPageProps = {
  /** Lista embutida no Consultório (sem toolbar primária de admissão). */
  embedded?: boolean;
  /** Controle externo do painel "Internar pet". */
  admitOpen?: boolean;
  onAdmitOpenChange?: (open: boolean) => void;
  /** Prefill ao abrir a partir do Consultório / links. */
  presetPetId?: string | null;
  presetCaseId?: string | null;
  presetGuardianId?: string | null;
  presetAppointmentId?: string | null;
  presetDailyServiceTypeId?: string | null;
  opsFilter?: CockpitOpsFilter;
  opsSearch?: string;
  onMutated?: () => void;
};

const HubClinicHospitalPage: React.FC<HubClinicHospitalPageProps> = ({
  embedded = false,
  admitOpen: admitOpenProp,
  onAdmitOpenChange,
  presetPetId,
  presetCaseId,
  presetGuardianId,
  presetAppointmentId,
  presetDailyServiceTypeId,
  opsFilter = 'tudo',
  opsSearch = '',
  onMutated,
}) => {
  const clinicId = getStoredClinicId();
  const unitId = useSelectedUnitId();
  const navigate = useNavigate();
  const { showError, showSuccess } = useAlert();
  const { hasPermission } = usePermissions();
  const { myStaffMember, staffList } = useMyStaffMember();
  const [searchParams] = useSearchParams();
  const canRead = hasPermission('hub.clinic.read');
  const canWrite = hasPermission('hub.clinic.write');

  const [beds, setBeds] = useState<HubHospitalBed[]>([]);
  const [hosp, setHosp] = useState<HubHospitalization[]>([]);
  const [bedCode, setBedCode] = useState('');
  const [bedSubmitting, setBedSubmitting] = useState(false);
  const [admitOpenInternal, setAdmitOpenInternal] = useState(false);
  const admitControlled = admitOpenProp !== undefined;
  const admitOpen = admitControlled ? Boolean(admitOpenProp) : admitOpenInternal;
  const setAdmitOpen = (open: boolean) => {
    onAdmitOpenChange?.(open);
    if (!admitControlled) setAdmitOpenInternal(open);
  };
  const emptyAdmitDraft = (): HospAdmitDraft => ({
    guardianId: '',
    petId: '',
    bedId: '',
    reasonKey: '',
    reasonDetail: '',
    notes: '',
    staffId: myStaffMember?.id ?? '',
    caseLink: {},
    dailyServicePick: { hub_service_type_id: '', unit_amount: '' },
    dailyIncludesMedication: false,
  });
  const [admitDraft, setAdmitDraft] = useState<HospAdmitDraft>(emptyAdmitDraft);
  const [hasActiveCases, setHasActiveCases] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [dischargeHosp, setDischargeHosp] = useState<HubHospitalization | null>(null);

  const [assignBedHosp, setAssignBedHosp] = useState<HubHospitalization | null>(null);
  const [linkCaseHosp, setLinkCaseHosp] = useState<HubHospitalization | null>(null);
  const [linkCaseValue, setLinkCaseValue] = useState<ClinicalCaseLinkValue>({});
  const [linkCaseHasActive, setLinkCaseHasActive] = useState(false);
  const [linkCaseSubmitting, setLinkCaseSubmitting] = useState(false);

  const reload = async () => {
    if (!clinicId) return;
    const [b, h] = await Promise.all([
      hubClinicalApi.listBeds(clinicId),
      hubClinicalApi.listHospitalizations(clinicId, 'active'),
    ]);
    setBeds(b.beds ?? []);
    setHosp(h.hospitalizations ?? []);
    onMutated?.();
  };

  useEffect(() => {
    if (!canRead) return;
    void reload().catch(() => {});
  }, [clinicId, unitId, canRead]);

  useEffect(() => {
    if (!admitOpen) return;
    setAdmitDraft((prev) => ({
      ...prev,
      petId: presetPetId || prev.petId,
      guardianId: presetGuardianId || prev.guardianId,
      caseLink: presetCaseId ? { hub_case_id: presetCaseId } : prev.caseLink,
      staffId: prev.staffId || myStaffMember?.id || '',
      dailyServicePick:
        presetDailyServiceTypeId && !prev.dailyServicePick.hub_service_type_id
          ? { hub_service_type_id: presetDailyServiceTypeId, unit_amount: prev.dailyServicePick.unit_amount }
          : prev.dailyServicePick,
    }));
  }, [
    presetPetId,
    presetCaseId,
    presetGuardianId,
    presetDailyServiceTypeId,
    admitOpen,
    myStaffMember?.id,
  ]);

  useEffect(() => {
    if (embedded) return;
    const qPet = searchParams.get('pet_id');
    const qCase = searchParams.get('hub_case_id');
    if (!qPet && !qCase) return;
    setAdmitOpen(true);
    setAdmitDraft((prev) => ({
      ...prev,
      petId: qPet || prev.petId,
      caseLink: qCase ? { hub_case_id: qCase } : prev.caseLink,
    }));
  }, []);

  const addBed = async () => {
    const code = bedCode.trim();
    if (!clinicId) {
      showError('Selecione uma clínica antes de cadastrar o leito.');
      return;
    }
    if (!code) {
      showError('Informe o código do leito.');
      return;
    }
    setBedSubmitting(true);
    try {
      await hubClinicalApi.createBed({
        clinic_id: clinicId,
        code,
        label: code,
        unit_id: getSelectedUnitId(),
      });
      setBedCode('');
      await reload();
      showSuccess('Leito criado');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao criar leito');
    } finally {
      setBedSubmitting(false);
    }
  };

  const resetAdmitForm = () => {
    setAdmitDraft(emptyAdmitDraft());
    setHasActiveCases(false);
  };

  const admitReason = buildHospAdmitReason(admitDraft.reasonKey, admitDraft.reasonDetail);

  const admit = async () => {
    if (!clinicId || !admitDraft.guardianId || !admitDraft.petId || !admitReason) return;
    if (!isCaseLinkResolved(admitDraft.caseLink, hasActiveCases)) {
      showError('Selecione um caso clínico ou escolha criar um novo antes de continuar.');
      return;
    }
    const caseLink = admitDraft.caseLink.create_new_case
      ? {
          ...admitDraft.caseLink,
          new_case_title: admitDraft.caseLink.new_case_title?.trim() || admitReason,
        }
      : admitDraft.caseLink;
    setSubmitting(true);
    try {
      const { hospitalization } = await hubClinicalApi.createHospitalization({
        clinic_id: clinicId,
        pet_id: admitDraft.petId,
        hub_hospital_bed_id: admitDraft.bedId || null,
        reason: admitReason,
        admission_notes: admitDraft.notes.trim() || null,
        hub_staff_member_id: admitDraft.staffId || null,
        guardian_id: admitDraft.guardianId || null,
        unit_id: getSelectedUnitId(),
        daily_hub_service_type_id: admitDraft.dailyServicePick.hub_service_type_id || null,
        daily_unit_amount: admitDraft.dailyServicePick.unit_amount
          ? Number(admitDraft.dailyServicePick.unit_amount.replace(',', '.'))
          : null,
        daily_includes_medication: admitDraft.dailyIncludesMedication,
        hub_appointment_id: presetAppointmentId || null,
        ...caseLink,
      });
      setAdmitOpen(false);
      resetAdmitForm();
      await reload();
      showSuccess('Internação registrada');
      if (hospitalization?.id) {
        navigate(`/hub/clinica/internacoes/${hospitalization.id}`);
      }
    } catch (e: unknown) {
      const err = e as Error & {
        code?: string;
        body?: { code?: string; hospitalization_id?: string; error?: string };
      };
      const body = err.body;
      const code = err.code || body?.code;
      const existingId = body?.hospitalization_id;
      if (code === 'HOSPITALIZATION_PET_ACTIVE' && existingId) {
        setAdmitOpen(false);
        navigate(`/hub/clinica/internacoes/${existingId}`);
        showError('Este pet já possui uma internação ativa — abrindo a ficha.');
        return;
      }
      showError(err?.message || 'Erro ao internar');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmLinkCase = async () => {
    if (!clinicId || !linkCaseHosp) return;
    if (!isCaseLinkResolved(linkCaseValue, linkCaseHasActive)) {
      showError('Selecione um caso clínico ou escolha criar um novo.');
      return;
    }
    setLinkCaseSubmitting(true);
    try {
      await hubClinicalApi.patchHospitalization(linkCaseHosp.id, {
        clinic_id: clinicId,
        ...linkCaseValue,
      });
      setLinkCaseHosp(null);
      setLinkCaseValue({});
      await reload();
      showSuccess('Internação vinculada ao caso');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao vincular caso');
    } finally {
      setLinkCaseSubmitting(false);
    }
  };

  const openHospitalization = (id: string) => {
    navigate(`/hub/clinica/internacoes/${id}`);
  };

  const canSubmitAdmit =
    !!admitDraft.guardianId &&
    !!admitDraft.petId &&
    !!admitReason &&
    !submitting &&
    isCaseLinkResolved(admitDraft.caseLink, hasActiveCases);

  const visibleHosp = useMemo(() => {
    if (!embedded) return hosp;
    return filterHospitalizations(hosp, opsFilter, opsSearch);
  }, [hosp, embedded, opsFilter, opsSearch]);
  const boardVisible = !embedded || (opsFilter !== 'cirurgias' && opsFilter !== 'em_cirurgia');
  const searchActive = Boolean(opsSearch.trim());

  if (!canRead) {
    return <p className="hub-clientes__muted hub-clinic-page__pad">Sem permissão.</p>;
  }

  const bedComposer = canWrite ? (
    <div className={`hub-hosp-beds-toolbar${embedded ? ' hub-clinic-hospital__embedded-beds' : ''}`}>
      <input
        className="hub-clientes__input hub-clinic-hospital__bed-input"
        placeholder="Código do leito (ex.: L01)"
        value={bedCode}
        onChange={(e) => setBedCode(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void addBed();
          }
        }}
        aria-label="Código do leito"
      />
      <button
        type="button"
        className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
        disabled={bedSubmitting || !bedCode.trim()}
        onClick={() => void addBed()}
      >
        {bedSubmitting ? 'Salvando…' : 'Adicionar leito'}
      </button>
    </div>
  ) : null;

  const emptyHospCopy = hosp.length === 0
    ? 'Nenhuma internação ativa.'
    : searchActive
      ? 'Nenhuma internação corresponde à busca.'
      : opsFilter === 'sem_leito'
        ? 'Nenhum internado sem leito.'
        : 'Nenhuma internação neste filtro.';

  return (
    <div className={`hub-clinic-hospital${embedded ? ' hub-clinic-hospital--embedded' : ''}`}>
      {boardVisible ? (
        <>
          {!embedded ? (
            <div className="hub-hosp-beds-toolbar">
              {canWrite ? (
                <button type="button" className="hub-clientes__btn hub-clientes__btn--primary" onClick={() => setAdmitOpen(true)}>
                  Internar pet
                </button>
              ) : null}
            </div>
          ) : null}

          <div className={embedded ? 'hub-clinic-hospital__beds-bar' : undefined}>
            <div className={embedded ? 'hub-clinic-hospital__beds-map' : undefined}>
              <h3 className="hub-clinic-section-title">Mapa de leitos</h3>
              <div className="hub-clinic-beds-grid">
                {beds.map((b) => {
                  const st = String(b.status || 'available');
                  return (
                    <div key={b.id} className={`hub-clinic-bed hub-clinic-bed--${st}`}>
                      <span className="hub-clinic-bed__dot" aria-hidden />
                      <span className="hub-clinic-bed__code">{b.label || b.code}</span>
                      <span className="hub-clinic-bed__status">{BED_STATUS_LABEL[st] ?? st}</span>
                    </div>
                  );
                })}
                {beds.length === 0 ? (
                  <p className="hub-clientes__muted hub-hosp-beds-empty">
                    Nenhum leito configurado. Cadastre o código abaixo para montar o mapa.
                  </p>
                ) : null}
              </div>
            </div>
            {bedComposer}
          </div>

          {!embedded ? <h3 className="hub-clinic-section-title">Internações ativas</h3> : null}
          {visibleHosp.length === 0 ? (
            <div className="hub-dayboard__empty">{emptyHospCopy}</div>
          ) : (
            <div className="hub-clientes__table-wrap hub-clinic-ops-table-wrap">
              <table className="hub-clientes__table hub-dayboard__table hub-clinic-ops-table">
                <thead>
                  <tr>
                    <th>Pet</th>
                    <th>Leito</th>
                    <th>Tutor</th>
                    <th>Entrada</th>
                    <th>Status</th>
                    <th>Caso</th>
                    <th className="hub-clientes__th-actions">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleHosp.map((h) => {
                    const petName = h.hub_pets?.name || 'Pet';
                    const bed = h.hub_hospital_beds?.label || h.hub_hospital_beds?.code;
                    const tutor = h.hub_guardians?.full_name;
                    return (
                      <tr
                        key={h.id}
                        className={`hub-dayboard__row-click${!bed ? ' hub-clinic-ops-table__row--alert' : ''}`}
                        onClick={() => openHospitalization(h.id)}
                      >
                        <td className="hub-clinic-ops-table__col-pet">
                          <div className="hub-clientes__tutor-cell">
                            <HubPetAvatar name={petName} className="hub-clinic-ops-table__avatar" />
                            <span>
                              <span className="hub-clientes__tutor-name hub-dayboard__pet-name">{petName}</span>
                              {h.reason ? <small className="hub-hosp-admit__row-reason">{h.reason}</small> : null}
                            </span>
                          </div>
                        </td>
                        <td className="hub-clinic-ops-table__col-bed">
                          {bed ? (
                            bed
                          ) : (
                            <span className="hub-clinic-ops-table__bed-missing">Sem leito</span>
                          )}
                        </td>
                        <td className="hub-clinic-ops-table__col-tutor">{tutor || <span className="hub-clientes__muted">—</span>}</td>
                        <td className="hub-dayboard__time-cell hub-clinic-ops-table__col-when">{formatHospDate(h.admitted_at)}</td>
                        <td className="hub-clinic-ops-table__col-status">
                          <span className={`hub-dayboard__op-badge hub-dayboard__op-badge--${h.status === 'active' ? 'in_progress' : h.status}`}>
                            {HOSP_STATUS_LABEL[h.status] || h.status}
                          </span>
                        </td>
                        <td className="hub-clinic-ops-table__col-case" onClick={(e) => e.stopPropagation()}>
                          {h.hub_case_id ? (
                            <button
                              type="button"
                              className="hub-clientes__pill hub-dayboard__pill--open hub-dayboard__pill--link"
                              title="Abrir caso clínico"
                              onClick={() => navigate(`/hub/clinica/casos/${h.hub_case_id}`)}
                            >
                              {h.hub_clinical_cases?.title?.trim() || 'Vinculado'}
                            </button>
                          ) : (
                            <span className="hub-clientes__pill hub-dayboard__pill--none">Sem caso</span>
                          )}
                        </td>
                        <td className="hub-clientes__td-actions hub-clinic-ops-table__col-actions" onClick={(e) => e.stopPropagation()}>
                          <div className="hub-clientes__td-actions-inner hub-dayboard__actions">
                            <button
                              type="button"
                              className="hub-clinic-ops-table__btn hub-clinic-ops-table__btn--primary"
                              onClick={() => openHospitalization(h.id)}
                            >
                              Ficha
                            </button>
                            {canWrite ? (
                              <button
                                type="button"
                                className="hub-clinic-ops-table__btn"
                                onClick={() => setAssignBedHosp(h)}
                              >
                                {h.hub_hospital_bed_id || bed ? 'Trocar leito' : 'Atribuir leito'}
                              </button>
                            ) : null}
                            {h.hub_case_id ? (
                              <button
                                type="button"
                                className="hub-clinic-ops-table__btn"
                                onClick={() => navigate(`/hub/clinica/casos/${h.hub_case_id}`)}
                              >
                                Caso
                              </button>
                            ) : canWrite ? (
                              <button
                                type="button"
                                className="hub-clinic-ops-table__btn"
                                onClick={() => {
                                  setLinkCaseHosp(h);
                                  setLinkCaseValue({});
                                  setLinkCaseHasActive(false);
                                }}
                              >
                                Vincular
                              </button>
                            ) : null}
                            {canWrite ? (
                              <button
                                type="button"
                                className="hub-clinic-ops-table__btn"
                                onClick={() => setDischargeHosp(h)}
                              >
                                Alta
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}

      {clinicId ? (
        <HospBedAssignPanel
          open={!!assignBedHosp}
          clinicId={clinicId}
          hospitalization={assignBedHosp}
          beds={beds}
          onClose={() => setAssignBedHosp(null)}
          onAssigned={() => reload()}
        />
      ) : null}

      <HubSidePanel
        open={admitOpen}
        onClose={() => {
          setAdmitOpen(false);
          resetAdmitForm();
        }}
        title="Internar pet"
        titleIcon={<BedDouble size={22} strokeWidth={2} aria-hidden />}
        size="wide"
        footer={
          <div className="hub-clientes__panel-footer">
            <HubCancelButton
              onClick={() => {
                setAdmitOpen(false);
                resetAdmitForm();
              }}
            />
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary"
              disabled={!canSubmitAdmit}
              onClick={() => void admit()}
            >
              {submitting ? 'Salvando…' : 'Confirmar internação'}
            </button>
          </div>
        }
      >
        {clinicId ? (
          <HospAdmitForm
            clinicId={clinicId}
            open={admitOpen}
            beds={beds}
            staff={staffList}
            draft={admitDraft}
            onChange={setAdmitDraft}
            onHasActiveCases={setHasActiveCases}
            submitting={submitting}
          />
        ) : (
          <p className="hub-clientes__muted">Selecione uma clínica para internar.</p>
        )}
      </HubSidePanel>

      <HubSidePanel
        open={!!linkCaseHosp}
        onClose={() => {
          setLinkCaseHosp(null);
          setLinkCaseValue({});
        }}
        title={`Vincular caso — ${linkCaseHosp?.hub_pets?.name || 'Internação'}`}
        footer={
          <div className="hub-clientes__panel-footer">
            <HubCancelButton
              onClick={() => {
                setLinkCaseHosp(null);
                setLinkCaseValue({});
              }}
            />
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary"
              disabled={linkCaseSubmitting || !isCaseLinkResolved(linkCaseValue, linkCaseHasActive)}
              onClick={() => void confirmLinkCase()}
            >
              {linkCaseSubmitting ? 'Salvando…' : 'Vincular'}
            </button>
          </div>
        }
      >
        <div className="hub-clientes__form-stack">
          {clinicId && linkCaseHosp ? (
            <ClinicalCaseLinkFields
              clinicId={clinicId}
              petId={linkCaseHosp.pet_id}
              value={linkCaseValue}
              onChange={(v) => {
                setLinkCaseValue(v);
                setLinkCaseHasActive(true);
              }}
              disabled={linkCaseSubmitting}
            />
          ) : null}
        </div>
      </HubSidePanel>

      {clinicId ? (
        <HospDischargePanel
          open={!!dischargeHosp}
          clinicId={clinicId}
          hospitalization={dischargeHosp}
          onClose={() => setDischargeHosp(null)}
          onDischarged={() => reload()}
        />
      ) : null}
    </div>
  );
};

export default HubClinicHospitalPage;
