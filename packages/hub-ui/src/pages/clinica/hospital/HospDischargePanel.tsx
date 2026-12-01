import React, { useEffect, useMemo, useState } from 'react';
import { LogOut } from 'lucide-react';
import { HubSidePanel } from '../../../components/HubSidePanel';
import { HubCancelButton } from '../../../components/HubCancelButton';
import { HubSearchableCombobox } from '../../../components/HubSearchableCombobox';
import type { HubComboboxOption } from '../../../components/HubSearchableCombobox';
import { hubClinicalApi, type HubHospitalization } from '../../../api/hubClinicalApi';
import { useAlert } from '../../../components/AlertProvider';
import { formatHospDateTime, HOSP_STATUS_LABEL, petInitials } from './hospDisplay';
import { RegisterPetDeathModal } from '../../pets/RegisterPetDeathModal';
import { PetDeathReviewPanel } from '../../pets/PetDeathReviewPanel';
import type { PetDeathType } from '../../pets/petDeath';
import {
  shouldOpenPetDeathReview,
  type HubPetDeathPending,
} from '../../../api/hubPetsApi';
import { HubClinicalTermsQuickList } from '../../../components/clinical/HubClinicalTermsQuickList';
import { termFlowQuickListProps } from '../../../api/hubClinicalTermFlows';

export type HospDischargeStatus = 'discharged' | 'death' | 'transferred';

type Props = {
  open: boolean;
  clinicId: string;
  hospitalization: HubHospitalization | null;
  onClose: () => void;
  onDischarged: () => Promise<void> | void;
};

const OUTCOME_OPTIONS: HubComboboxOption[] = [
  { value: 'discharged', label: 'Alta' },
  { value: 'death', label: 'Óbito' },
  { value: 'transferred', label: 'Transferido' },
];

function stayLabel(admittedAt?: string | null): string {
  if (!admittedAt) return '—';
  const start = new Date(admittedAt).getTime();
  if (Number.isNaN(start)) return '—';
  const hours = Math.max(0, Math.floor((Date.now() - start) / 3_600_000));
  if (hours < 24) return hours <= 1 ? 'há menos de 1 h' : `há ${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? 'há 1 dia' : `há ${days} dias`;
}

function outcomeHint(status: HospDischargeStatus): string {
  if (status === 'death') {
    return 'No próximo passo você registra o óbito e emite os termos. Arquivar o cadastro é opcional.';
  }
  if (status === 'transferred') {
    return 'Informe para onde o pet foi transferido e qualquer orientação de continuidade.';
  }
  return 'Confirme a alta clínica. O leito será liberado e a internação sai da lista ativa.';
}

function notesPlaceholder(status: HospDischargeStatus): string {
  if (status === 'transferred') {
    return 'Destino, contato e orientações de continuidade…';
  }
  return 'Orientações ao tutor, medicações de casa, retorno…';
}

function confirmLabel(status: HospDischargeStatus): string {
  if (status === 'death') return 'Continuar para óbito';
  if (status === 'transferred') return 'Confirmar transferência';
  return 'Confirmar alta';
}

const HospDischargePanel: React.FC<Props> = ({
  open,
  clinicId,
  hospitalization,
  onClose,
  onDischarged,
}) => {
  const { showError, showSuccess } = useAlert();
  const [status, setStatus] = useState<HospDischargeStatus>('discharged');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deathModalOpen, setDeathModalOpen] = useState(false);
  const [deathReview, setDeathReview] = useState<{
    petName: string;
    pending: HubPetDeathPending;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setStatus('discharged');
    setNotes('');
    setDeathModalOpen(false);
  }, [open, hospitalization?.id]);

  const petName = hospitalization?.hub_pets?.name?.trim() || 'Pet';
  const tutorName = hospitalization?.hub_guardians?.full_name?.trim() || null;
  const bedLabel =
    hospitalization?.hub_hospital_beds?.label ||
    hospitalization?.hub_hospital_beds?.code ||
    null;
  const caseTitle = hospitalization?.hub_clinical_cases?.title?.trim() || null;
  const species = hospitalization?.hub_pets?.species?.trim() || null;

  const facts = useMemo(() => {
    if (!hospitalization) return [] as Array<{ label: string; value: string }>;
    const rows: Array<{ label: string; value: string }> = [];
    if (tutorName) rows.push({ label: 'Tutor', value: tutorName });
    rows.push({ label: 'Leito', value: bedLabel || 'Sem leito' });
    rows.push({
      label: 'Internado desde',
      value: `${formatHospDateTime(hospitalization.admitted_at)} · ${stayLabel(hospitalization.admitted_at)}`,
    });
    if (hospitalization.reason?.trim()) rows.push({ label: 'Motivo', value: hospitalization.reason.trim() });
    if (caseTitle) rows.push({ label: 'Caso clínico', value: caseTitle });
    if (hospitalization.daily_hub_service_type_id || hospitalization.daily_unit_amount != null) {
      const amount =
        hospitalization.daily_unit_amount != null
          ? Number(hospitalization.daily_unit_amount).toLocaleString('pt-BR', {
              style: 'currency',
              currency: 'BRL',
            })
          : null;
      rows.push({
        label: 'Diária',
        value: amount
          ? `${amount}${hospitalization.daily_includes_medication ? ' · com medicação' : ''}`
          : hospitalization.daily_includes_medication
            ? 'Com medicação inclusa'
            : 'Configurada',
      });
    }
    return rows;
  }, [hospitalization, tutorName, bedLabel, caseTitle]);

  const saveNonDeath = async () => {
    if (!hospitalization) return;
    setSubmitting(true);
    try {
      await hubClinicalApi.patchHospitalization(hospitalization.id, {
        clinic_id: clinicId,
        status,
        discharge_notes: notes.trim() || null,
      });
      showSuccess(status === 'transferred' ? 'Transferência registrada' : 'Alta registrada');
      onClose();
      await onDischarged();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao encerrar internação');
    } finally {
      setSubmitting(false);
    }
  };

  const save = async () => {
    if (!hospitalization) return;
    if (status === 'death') {
      setDeathModalOpen(true);
      return;
    }
    await saveNonDeath();
  };

  return (
    <>
      <HubSidePanel
        open={open && Boolean(hospitalization) && !deathModalOpen}
        onClose={onClose}
        title="Encerrar internação"
        titleIcon={<LogOut size={18} strokeWidth={2} aria-hidden />}
        subtitle={petName}
        size="wide"
        contentKey={`${hospitalization?.id || ''}:${status}`}
        footer={
          <div className="hub-clientes__panel-footer">
            <HubCancelButton onClick={onClose} />
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary"
              disabled={submitting}
              onClick={() => void save()}
            >
              {submitting ? 'Salvando…' : confirmLabel(status)}
            </button>
          </div>
        }
      >
        <div className="hub-hosp-discharge">
          <section className="hub-hosp-discharge__card" aria-label="Resumo da internação">
            <div className="hub-hosp-discharge__pet-head">
              <div className="hub-hosp-discharge__avatar" aria-hidden>
                {petInitials(petName)}
              </div>
              <div className="hub-hosp-discharge__pet-identity">
                <p className="hub-hosp-discharge__pet-name">{petName}</p>
                <p className="hub-hosp-discharge__pet-meta">
                  {[species, HOSP_STATUS_LABEL[hospitalization?.status || 'active']]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
            </div>

            {facts.length ? (
              <dl className="hub-hosp-discharge__facts">
                {facts.map((f) => (
                  <div key={f.label} className="hub-hosp-discharge__fact">
                    <dt>{f.label}</dt>
                    <dd>{f.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </section>

          <div className="hub-clientes__field">
            <label className="hub-clientes__label" htmlFor="hosp-discharge-outcome">
              Desfecho
            </label>
            <HubSearchableCombobox
              id="hosp-discharge-outcome"
              className="hub-combobox--clientes"
              options={OUTCOME_OPTIONS}
              value={status}
              onChange={(v) => setStatus((v || 'discharged') as HospDischargeStatus)}
              allowCreate={false}
              clearable={false}
              ariaLabel="Desfecho da internação"
            />
            <p className="hub-clientes__muted hub-hosp-discharge__hint">{outcomeHint(status)}</p>
          </div>

          {status === 'death' ? (
            <div className="hub-hosp-discharge__next-step" role="status">
              <strong>Próximo passo:</strong> registro de óbito, termos e atestado ficam no modal
              seguinte.
            </div>
          ) : null}

          {status !== 'death' ? (
            <div className="hub-clientes__field">
              <label className="hub-clientes__label" htmlFor="hosp-discharge-notes">
                {status === 'transferred' ? 'Notas da transferência' : 'Notas de alta'}{' '}
                <span className="hub-clientes__muted">(opcional)</span>
              </label>
              <textarea
                id="hosp-discharge-notes"
                className="hub-clientes__textarea"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={4}
                maxLength={4000}
                placeholder={notesPlaceholder(status)}
              />
            </div>
          ) : null}

          {status === 'discharged' && hospitalization ? (
            <HubClinicalTermsQuickList
              clinicId={clinicId}
              {...termFlowQuickListProps('alta')}
              petId={hospitalization.pet_id}
              encounterId={hospitalization.hub_encounter_id}
              lockEncounter={Boolean(hospitalization.hub_encounter_id)}
              caseId={hospitalization.hub_case_id}
              hospitalizationId={hospitalization.id}
              title="Termos de alta"
              hideWithoutPermission={false}
            />
          ) : null}
        </div>
      </HubSidePanel>

      <RegisterPetDeathModal
        open={deathModalOpen && Boolean(hospitalization)}
        onClose={() => setDeathModalOpen(false)}
        clinicId={clinicId}
        pet={
          hospitalization
            ? {
                id: hospitalization.pet_id,
                name: petName,
                species: species || '',
              }
            : null
        }
        deathSource="hospitalization"
        deathRefId={hospitalization?.id}
        hubCaseId={hospitalization?.hub_case_id}
        hubEncounterId={hospitalization?.hub_encounter_id}
        hubHospitalizationId={hospitalization?.id}
        onClinicalSubmit={async (payload) => {
          if (!hospitalization) return;
          const res = await hubClinicalApi.patchHospitalization(hospitalization.id, {
            clinic_id: clinicId,
            status: 'death',
            discharge_notes: payload.death_notes,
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
          onClose();
          await onDischarged();
          if (shouldOpenPetDeathReview(pending) && pending) {
            setDeathReview({ petName, pending });
          }
        }}
      />

      <PetDeathReviewPanel
        open={Boolean(deathReview)}
        onClose={() => setDeathReview(null)}
        petName={deathReview?.petName || 'Pet'}
        pending={deathReview?.pending ?? null}
        clinicId={clinicId}
      />
    </>
  );
};

export default HospDischargePanel;
