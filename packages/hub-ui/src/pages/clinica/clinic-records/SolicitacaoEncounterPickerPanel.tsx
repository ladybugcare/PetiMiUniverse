import React, { useEffect, useMemo, useState } from 'react';
import { FlaskConical, Folder, FolderPlus, Share2, Stethoscope } from 'lucide-react';
import { HubSidePanel } from '../../../components/HubSidePanel';
import { HubSearchableCombobox, type HubComboboxOption } from '../../../components/HubSearchableCombobox';
import { HubCancelButton } from '../../../components/HubCancelButton';
import {
  hubClinicalCasesApi,
  hubEncountersApi,
  type HubClinicalCase,
  type HubEncounter,
} from '../../../api/hubClinicalApi';
import type { HubPet } from '../../../api/hubPetsApi';
import { hubServiceTypesApi } from '../../../api/hubServiceTypesApi';
import { normalizeServiceGroupSlug } from '../../../utils/serviceTypeSlug';
import { getSelectedUnitId } from '../../../utils/useSelectedUnitId';
import { OpenClinicalPresenceDialogHost } from '../OpenClinicalPresenceDialogHost';
import { useOpenClinicalPresenceFlow } from '../useOpenClinicalPresenceFlow';
import { encounterStatusLabel, encounterTypeLabel, formatRecordDateTime } from './clinicRecordsUtils';
import type { ClinicRecordsSolicitacaoKind } from './clinicRecordsUtils';
import '../../agenda/new-appointment-modal.css';

type CaseCreateOpts = {
  hub_case_id?: string | null;
  create_new_case?: boolean;
  new_case_title?: string | null;
};

type Props = {
  open: boolean;
  clinicId: string;
  pet: HubPet;
  kind: ClinicRecordsSolicitacaoKind;
  openEncounters: HubEncounter[];
  onClose: () => void;
  /** Chamado com o atendimento escolhido ou recém-criado. */
  onResolved: (encounterId: string) => void;
};

const KIND_COPY: Record<
  ClinicRecordsSolicitacaoKind,
  { title: string; Icon: typeof FlaskConical; createLabel: string }
> = {
  exam: {
    title: 'Pedir exame',
    Icon: FlaskConical,
    createLabel: 'Criar atendimento e pedir exame',
  },
  referral: {
    title: 'Encaminhar',
    Icon: Share2,
    createLabel: 'Criar atendimento e encaminhar',
  },
};

/**
 * Resolve o atendimento antes da página dedicada de exame/encaminhamento:
 * escolher aberto ou criar novo com vínculo de caso.
 */
export function SolicitacaoEncounterPickerPanel({
  open,
  clinicId,
  pet,
  kind,
  openEncounters,
  onClose,
  onResolved,
}: Props) {
  const copy = KIND_COPY[kind];
  const Icon = copy.Icon;

  const [mode, setMode] = useState<'pick' | 'create'>(() =>
    openEncounters.length > 0 ? 'pick' : 'create',
  );
  const [activeCases, setActiveCases] = useState<HubClinicalCase[]>([]);
  const [loadingCases, setLoadingCases] = useState(false);
  const [caseMode, setCaseMode] = useState<'existing' | 'new'>('new');
  const [selectedCaseId, setSelectedCaseId] = useState('');
  const [newCaseTitle, setNewCaseTitle] = useState('');
  const [serviceTypeId, setServiceTypeId] = useState('');
  const [serviceOptions, setServiceOptions] = useState<HubComboboxOption[]>([]);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const presenceFlow = useOpenClinicalPresenceFlow({
    clinicId,
    petId: pet.id,
    retryLabel: 'iniciar este',
    returnTo: typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/hub/clinica/prontuarios',
  });

  useEffect(() => {
    if (!open) return;
    setMode(openEncounters.length > 0 ? 'pick' : 'create');
    setError(null);
    setSubmitting(false);
    setSelectedCaseId('');
    setServiceTypeId('');
    setNewCaseTitle(kind === 'exam' ? 'Pedido de exames' : 'Encaminhamento');
  }, [open, openEncounters.length, kind]);

  useEffect(() => {
    if (!open || !clinicId || !pet.id) {
      setActiveCases([]);
      return;
    }
    setLoadingCases(true);
    void hubClinicalCasesApi
      .list(clinicId, { petId: pet.id })
      .then((r) => {
        const rows = (r.cases ?? []).filter((c) => c.status === 'active' || c.status === 'monitoring');
        setActiveCases(rows);
        setCaseMode(rows.length > 0 ? 'existing' : 'new');
        setSelectedCaseId('');
      })
      .catch(() => setActiveCases([]))
      .finally(() => setLoadingCases(false));
  }, [open, clinicId, pet.id]);

  useEffect(() => {
    if (!open || !clinicId) {
      setServiceOptions([]);
      return;
    }
    setServicesLoading(true);
    void hubServiceTypesApi
      .list(clinicId, false, false)
      .then((r) => {
        const rows = (r.service_types ?? []).filter((st) => {
          if (st.active === false) return false;
          if (st.deleted_at) return false;
          return normalizeServiceGroupSlug(st.service_group) === 'clinica';
        });
        setServiceOptions(rows.map((st) => ({ value: st.id, label: st.name })));
      })
      .catch(() => setServiceOptions([]))
      .finally(() => setServicesLoading(false));
  }, [open, clinicId]);

  const caseOptions: HubComboboxOption[] = useMemo(
    () => activeCases.map((c) => ({ value: c.id, label: c.title })),
    [activeCases],
  );

  const canCreate =
    !submitting &&
    Boolean(serviceTypeId) &&
    !(caseMode === 'existing' && !selectedCaseId && activeCases.length > 0);

  const buildCreateOpts = (): CaseCreateOpts => {
    if (caseMode === 'existing') {
      return { hub_case_id: selectedCaseId || null };
    }
    return {
      create_new_case: true,
      new_case_title: newCaseTitle.trim() || (kind === 'exam' ? 'Pedido de exames' : 'Encaminhamento'),
    };
  };

  const createAndResolve = async () => {
    if (!canCreate) return;
    const unitId = getSelectedUnitId();
    if (!unitId) {
      setError('Selecione uma unidade no cabeçalho para abrir o atendimento.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const opts = buildCreateOpts();
      const { encounter } = await hubEncountersApi.create({
        clinic_id: clinicId,
        pet_id: pet.id,
        unit_id: unitId,
        guardian_id: pet.primary_guardian?.guardian_id ?? null,
        hub_service_type_id: serviceTypeId,
        hub_case_id: opts.hub_case_id ?? null,
        create_new_case: opts.create_new_case,
        new_case_title: opts.new_case_title ?? null,
      });
      onResolved(encounter.id);
    } catch (e: unknown) {
      if (presenceFlow.handleError(e, () => createAndResolve(), { petId: pet.id })) {
        setError(null);
        return;
      }
      setError((e as Error)?.message || 'Erro ao iniciar atendimento');
    } finally {
      setSubmitting(false);
    }
  };

  const footer =
    mode === 'create' ? (
      <>
        {openEncounters.length > 0 ? (
          <button
            type="button"
            className="hub-btn hub-btn--ghost"
            disabled={submitting}
            onClick={() => setMode('pick')}
          >
            Voltar à lista
          </button>
        ) : (
          <HubCancelButton onClick={onClose} disabled={submitting} />
        )}
        <button
          type="button"
          className="hub-btn hub-btn--primary nam-intake-footer-primary"
          disabled={!canCreate}
          onClick={() => void createAndResolve()}
        >
          {submitting ? (
            'Abrindo…'
          ) : (
            <>
              <Icon size={18} strokeWidth={2} aria-hidden />
              {copy.createLabel}
            </>
          )}
        </button>
      </>
    ) : (
      <>
        <HubCancelButton onClick={onClose} />
        <button type="button" className="hub-btn hub-btn--primary" onClick={() => setMode('create')}>
          <FolderPlus size={18} strokeWidth={2} aria-hidden />
          Novo atendimento
        </button>
      </>
    );

  return (
    <>
    <HubSidePanel
      open={open}
      onClose={onClose}
      title={copy.title}
      titleIcon={<Icon size={22} strokeWidth={2} aria-hidden />}
      footer={footer}
    >
      <div className="nam-form">
        <p className="nam-muted" style={{ marginTop: 0 }}>
          O pedido fica vinculado a um atendimento (com caso). Escolha um aberto ou crie outro.
        </p>

        {error ? (
          <p className="hub-rx-warnings hub-rx-warnings--inline" role="alert">
            {error}
          </p>
        ) : null}

        {mode === 'pick' ? (
          <div className="nam-section nam-section--quick">
            <ul className="hub-clinic-records__list" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {openEncounters.map((enc) => (
                <li key={enc.id} style={{ marginBottom: 8 }}>
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--outline"
                    style={{ width: '100%', justifyContent: 'flex-start', textAlign: 'left', gap: 10 }}
                    onClick={() => onResolved(enc.id)}
                  >
                    <Stethoscope size={16} aria-hidden />
                    <span>
                      <strong>
                        {encounterTypeLabel(enc.encounter_type)} · {encounterStatusLabel(enc.status)}
                      </strong>
                      <span className="hub-clientes__muted" style={{ display: 'block', fontSize: 12 }}>
                        {formatRecordDateTime(enc.started_at)}
                        {enc.staff_member?.full_name ? ` · ${enc.staff_member.full_name}` : ''}
                        {enc.case?.title ? ` · ${enc.case.title}` : ''}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="nam-section nam-section--quick">
            <div className="nam-field" style={{ marginBottom: 16 }}>
              <label className="nam-label" htmlFor="solic-enc-service">
                Serviço clínico
              </label>
              {serviceOptions.length === 0 && !servicesLoading ? (
                <p className="nam-muted">
                  Nenhum serviço clínico ativo. Configure em Serviços (grupo Clínica).
                </p>
              ) : (
                <HubSearchableCombobox
                  id="solic-enc-service"
                  className="hub-combobox--clientes"
                  options={serviceOptions}
                  value={serviceTypeId}
                  onChange={setServiceTypeId}
                  placeholder={servicesLoading ? 'Carregando…' : 'Selecionar serviço…'}
                  allowCreate={false}
                  disabled={servicesLoading}
                />
              )}
            </div>
            <div className="nam-intake-case-box">
              <p className="nam-label nam-intake-case-box__heading">Caso clínico</p>
              {loadingCases ? (
                <p className="nam-muted">Verificando casos ativos…</p>
              ) : (
                <>
                  <div className="nam-intake-choice-grid">
                    <button
                      type="button"
                      className={`nam-intake-choice-card${caseMode === 'existing' ? ' nam-intake-choice-card--selected' : ''}`}
                      onClick={() => setCaseMode('existing')}
                      disabled={activeCases.length === 0}
                    >
                      <span className="nam-intake-choice-card__radio" aria-hidden />
                      <Folder size={22} strokeWidth={2} className="nam-intake-choice-card__glyph" aria-hidden />
                      <span className="nam-intake-choice-card__text">
                        <span className="nam-intake-choice-card__title">Caso existente</span>
                        <span className="nam-intake-choice-card__desc">Vincular a um caso ativo.</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`nam-intake-choice-card${caseMode === 'new' ? ' nam-intake-choice-card--selected' : ''}`}
                      onClick={() => setCaseMode('new')}
                    >
                      <span className="nam-intake-choice-card__radio" aria-hidden />
                      <FolderPlus size={22} strokeWidth={2} className="nam-intake-choice-card__glyph" aria-hidden />
                      <span className="nam-intake-choice-card__text">
                        <span className="nam-intake-choice-card__title">Novo caso</span>
                        <span className="nam-intake-choice-card__desc">Iniciar novo episódio.</span>
                      </span>
                    </button>
                  </div>

                  {caseMode === 'existing' && activeCases.length > 0 ? (
                    <div className="nam-field" style={{ marginTop: 12 }}>
                      <label className="nam-label" htmlFor="solic-enc-case">
                        Selecione o caso
                      </label>
                      <HubSearchableCombobox
                        id="solic-enc-case"
                        className="hub-combobox--clientes"
                        options={caseOptions}
                        value={selectedCaseId}
                        onChange={setSelectedCaseId}
                        placeholder="Selecionar caso…"
                        allowCreate={false}
                      />
                    </div>
                  ) : null}
                  {caseMode === 'new' ? (
                    <div className="nam-field" style={{ marginTop: 12 }}>
                      <label className="nam-label" htmlFor="solic-enc-new-case-title">
                        Título do caso
                      </label>
                      <input
                        id="solic-enc-new-case-title"
                        className="nam-input"
                        value={newCaseTitle}
                        onChange={(e) => setNewCaseTitle(e.target.value)}
                        placeholder="Ex.: check-up, dermatite…"
                      />
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </HubSidePanel>
    <OpenClinicalPresenceDialogHost flow={presenceFlow} retryLabel="iniciar este" />
    </>
  );
}

export default SolicitacaoEncounterPickerPanel;
