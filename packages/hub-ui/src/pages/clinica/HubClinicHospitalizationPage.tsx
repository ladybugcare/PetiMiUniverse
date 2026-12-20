import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { HubLoading } from '../../components/HubLoading';
import {
  hubClinicalApi,
  type HubHospitalBed,
  type HubHospitalization,
  type HubHospitalizationEvent,
  type HubHospitalizationEventKind,
} from '../../api/hubClinicalApi';
import HospEventForm from './hospital/HospEventForm';
import HospEventList from './hospital/HospEventList';
import HospBedAssignPanel from './hospital/HospBedAssignPanel';
import HospDischargePanel from './hospital/HospDischargePanel';
import HospMedPlanPanel from './hospital/HospMedPlanPanel';
import { formatHospDate, HOSP_STATUS_LABEL } from './hospital/hospDisplay';
import { HubClinicalTermsQuickList } from '../../components/clinical/HubClinicalTermsQuickList';
import { termFlowQuickListProps } from '../../api/hubClinicalTermFlows';

const HubClinicHospitalizationPage: React.FC = () => {
  const { hospitalizationId } = useParams<{ hospitalizationId: string }>();
  const clinicId = getStoredClinicId();
  const navigate = useNavigate();
  const { showError, showSuccess } = useAlert();
  const { hasPermission } = usePermissions();
  const canRead = hasPermission('hub.clinic.read');
  const canWrite = hasPermission('hub.clinic.write');

  const [hosp, setHosp] = useState<HubHospitalization | null>(null);
  const [events, setEvents] = useState<HubHospitalizationEvent[]>([]);
  const [beds, setBeds] = useState<HubHospitalBed[]>([]);
  const [loading, setLoading] = useState(true);
  const [eventSubmitting, setEventSubmitting] = useState(false);
  const [assignBedOpen, setAssignBedOpen] = useState(false);
  const [dischargeOpen, setDischargeOpen] = useState(false);
  const [syncHint, setSyncHint] = useState('');
  const [planRefresh, setPlanRefresh] = useState(0);
  const eventsFingerprintRef = React.useRef('');
  const dosesFingerprintRef = React.useRef('');
  const syncReadyRef = React.useRef(false);

  const doseFingerprint = (doses: Array<{ id: string; status: string }>) =>
    doses.map((item) => `${item.id}:${item.status}`).join('|');

  const reload = async () => {
    if (!clinicId || !hospitalizationId) return;
    const [h, bedRes] = await Promise.all([
      hubClinicalApi.getHospitalization(hospitalizationId, clinicId),
      hubClinicalApi.listBeds(clinicId).catch(() => ({ beds: [] as HubHospitalBed[] })),
    ]);
    setHosp(h.hospitalization);
    setBeds(bedRes.beds ?? []);
    try {
      const ev = await hubClinicalApi.listHospEvents(hospitalizationId, undefined, clinicId);
      const nextEvents = ev.events ?? [];
      setEvents(nextEvents);
      eventsFingerprintRef.current = nextEvents.map((item) => item.id).join('|');
    } catch {
      setEvents([]);
    }
    try {
      const doses = await hubClinicalApi.listHospMedDoses(hospitalizationId, clinicId);
      dosesFingerprintRef.current = doseFingerprint(doses.doses ?? []);
    } catch {
      dosesFingerprintRef.current = '';
    }
    syncReadyRef.current = true;
  };

  useEffect(() => {
    if (!canRead || !clinicId || !hospitalizationId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    syncReadyRef.current = false;
    void reload()
      .catch((e: unknown) => {
        showError((e as Error)?.message || 'Erro ao carregar internação');
        setHosp(null);
      })
      .finally(() => setLoading(false));
  }, [clinicId, hospitalizationId, canRead]);

  useEffect(() => {
    if (!canRead || !clinicId || !hospitalizationId) return;
    let cancelled = false;
    const syncRemote = async () => {
      if (cancelled || document.hidden || eventSubmitting || !syncReadyRef.current) return;
      try {
        const [ev, doses] = await Promise.all([
          hubClinicalApi.listHospEvents(hospitalizationId, undefined, clinicId),
          hubClinicalApi.listHospMedDoses(hospitalizationId, clinicId).catch(() => ({ doses: [] })),
        ]);
        if (cancelled) return;
        const nextEvents = ev.events ?? [];
        const nextDoses = doses.doses ?? [];
        const eventFingerprint = nextEvents.map((item) => item.id).join('|');
        const nextDoseFingerprint = doseFingerprint(nextDoses);
        if (
          eventFingerprint === eventsFingerprintRef.current &&
          nextDoseFingerprint === dosesFingerprintRef.current
        ) {
          return;
        }
        const previous = new Set(eventsFingerprintRef.current.split('|').filter(Boolean));
        const added = nextEvents.filter((item) => !previous.has(item.id));
        eventsFingerprintRef.current = eventFingerprint;
        dosesFingerprintRef.current = nextDoseFingerprint;
        setEvents(nextEvents);
        setPlanRefresh((n) => n + 1);
        setSyncHint(
          added.some((item) => item.payload?.source === 'chatgpt')
            ? 'Atualizado pelo assistente'
            : 'Ficha atualizada',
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
  }, [canRead, clinicId, eventSubmitting, hospitalizationId]);

  const addEvent = async (
    kind: HubHospitalizationEventKind,
    payload: Record<string, unknown>,
    billing?: {
      billing_mode: 'charge' | 'included';
      servicePick: { hub_service_type_id: string; unit_amount: string };
    },
  ) => {
    if (!hospitalizationId || !clinicId) return;
    setEventSubmitting(true);
    try {
      await hubClinicalApi.createHospEvent(hospitalizationId, { kind, payload }, clinicId);
      if (kind === 'medication' && billing) {
        const medName = String(payload.medication_name ?? 'Medicação');
        await hubClinicalApi.createHospitalizationCharge(hospitalizationId, {
          clinic_id: clinicId,
          charge_kind: 'medication',
          hub_service_type_id: billing.servicePick.hub_service_type_id || null,
          service_name: medName,
          unit_amount: billing.servicePick.unit_amount
            ? Number(billing.servicePick.unit_amount.replace(',', '.'))
            : billing.billing_mode === 'included'
              ? 0
              : null,
          billing_mode: billing.billing_mode,
          notes: String(payload.dosage ?? '') || null,
        });
      }
      const r = await hubClinicalApi.listHospEvents(hospitalizationId, undefined, clinicId);
      const nextEvents = r.events ?? [];
      setEvents(nextEvents);
      eventsFingerprintRef.current = nextEvents.map((item) => item.id).join('|');
      if (kind === 'medication') setPlanRefresh((n) => n + 1);
      showSuccess('Evento registrado');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao registrar evento');
    } finally {
      setEventSubmitting(false);
    }
  };

  if (!canRead) {
    return <p className="hub-clientes__muted hub-clinic-page__pad">Sem permissão.</p>;
  }

  if (loading) {
    return <HubLoading variant="block" label="Carregando internação…" />;
  }

  if (!hosp) {
    return (
      <div className="hub-hosp-detail">
        <Link to="/hub/clinica" className="hub-clientes__link hub-hosp-detail__back">
          <ArrowLeft size={16} aria-hidden /> Voltar ao consultório
        </Link>
        <p className="hub-clientes__muted">Internação não encontrada.</p>
      </div>
    );
  }

  const isActive = hosp.status === 'active';
  const petName = hosp.hub_pets?.name || 'Pet';
  const bedLabel = hosp.hub_hospital_beds?.label || hosp.hub_hospital_beds?.code;
  const reason = hosp.reason?.trim() || '';
  const notes = hosp.admission_notes?.trim() || '';

  return (
    <div className="hub-hosp-detail">
      <button type="button" className="hub-clientes__link-btn hub-hosp-detail__back" onClick={() => navigate(-1)}>
        <ArrowLeft size={16} aria-hidden /> Voltar
      </button>
      {syncHint ? <p className="hub-hosp-detail__sync">{syncHint}</p> : null}

      <header className="hub-hosp-detail__hero">
        <div className="hub-hosp-detail__hero-top">
          <div>
            <p className="hub-hosp-detail__eyebrow">Internação</p>
            <h1 className="hub-hosp-detail__title">{petName}</h1>
            <p className="hub-hosp-detail__meta">
              {bedLabel ? `Leito ${bedLabel}` : 'Sem leito'}
              {' · '}
              Entrada {formatHospDate(hosp.admitted_at)}
              {hosp.discharged_at ? ` · Encerrada ${formatHospDate(hosp.discharged_at)}` : ''}
              {hosp.hub_guardians?.full_name ? ` · Tutor ${hosp.hub_guardians.full_name}` : ''}
            </p>
          </div>
          <span className={`hub-hosp-status hub-hosp-status--${hosp.status}`}>
            {HOSP_STATUS_LABEL[hosp.status] ?? hosp.status}
          </span>
        </div>

        <div className="hub-hosp-detail__actions">
          {hosp.hub_case_id ? (
            <Link to={`/hub/clinica/casos/${hosp.hub_case_id}`} className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm">
              Ver caso clínico
            </Link>
          ) : (
            <span className="hub-clientes__muted">Sem caso vinculado</span>
          )}
          {canWrite && isActive ? (
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
              onClick={() => setAssignBedOpen(true)}
            >
              {bedLabel ? 'Trocar leito' : 'Atribuir leito'}
            </button>
          ) : null}
          {canWrite && isActive ? (
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
              onClick={() => setDischargeOpen(true)}
            >
              Alta / encerrar
            </button>
          ) : null}
        </div>

        {reason ? <p className="hub-hosp-detail__notes hub-hosp-detail__notes--reason">Motivo: {reason}</p> : null}
        {notes ? <p className="hub-hosp-detail__notes">{notes}</p> : null}
        {hosp.discharge_notes ? (
          <p className="hub-hosp-detail__notes hub-hosp-detail__notes--out">Alta: {hosp.discharge_notes}</p>
        ) : null}
      </header>

      {clinicId && hospitalizationId ? (
        <HospMedPlanPanel
          clinicId={clinicId}
          hospitalizationId={hospitalizationId}
          isActive={isActive}
          defaultIncludesMedication={Boolean(hosp.daily_includes_medication)}
          canCreateLookups={canWrite}
          refreshToken={planRefresh}
        />
      ) : null}

      {clinicId && isActive ? (
        <section className="hub-hosp-detail__block">
          <h2 className="hub-hosp-detail__block-title">Termos de internação</h2>
          <HubClinicalTermsQuickList
            clinicId={clinicId}
            {...termFlowQuickListProps('internacao')}
            petId={hosp.pet_id}
            encounterId={hosp.hub_encounter_id}
            lockEncounter={Boolean(hosp.hub_encounter_id)}
            caseId={hosp.hub_case_id}
            hospitalizationId={hosp.id}
            title="Termos de internação"
          />
        </section>
      ) : null}

      {clinicId && !isActive && hosp.status === 'discharged' ? (
        <section className="hub-hosp-detail__block">
          <h2 className="hub-hosp-detail__block-title">Termos de alta</h2>
          <HubClinicalTermsQuickList
            clinicId={clinicId}
            {...termFlowQuickListProps('alta')}
            petId={hosp.pet_id}
            encounterId={hosp.hub_encounter_id}
            lockEncounter={Boolean(hosp.hub_encounter_id)}
            caseId={hosp.hub_case_id}
            hospitalizationId={hosp.id}
            title="Termos de alta"
          />
        </section>
      ) : null}

      {canWrite && isActive ? (
        <section className="hub-hosp-detail__block">
          <h2 className="hub-hosp-detail__block-title">Registrar evento</h2>
          <p className="hub-hosp-detail__block-lead">
            Anote vitais, medicação avulsa, alimentação ou evolução. Medicações do plano ficam na
            administração de hoje.
          </p>
          <HospEventForm
            clinicId={clinicId ?? ''}
            species={hosp.hub_pets?.species}
            canCreateLookups={canWrite}
            submitting={eventSubmitting}
            defaultIncludesMedication={Boolean(hosp.daily_includes_medication)}
            onSubmit={addEvent}
          />
        </section>
      ) : null}

      <section className="hub-hosp-detail__block">
        <h2 className="hub-hosp-detail__block-title">Histórico</h2>
        <HospEventList events={events} />
      </section>

      {clinicId ? (
        <HospBedAssignPanel
          open={assignBedOpen}
          clinicId={clinicId}
          hospitalization={hosp}
          beds={beds}
          onClose={() => setAssignBedOpen(false)}
          onAssigned={() => reload()}
        />
      ) : null}

      {clinicId ? (
        <HospDischargePanel
          open={dischargeOpen}
          clinicId={clinicId}
          hospitalization={hosp}
          onClose={() => setDischargeOpen(false)}
          onDischarged={() => reload()}
        />
      ) : null}
    </div>
  );
};

export default HubClinicHospitalizationPage;
