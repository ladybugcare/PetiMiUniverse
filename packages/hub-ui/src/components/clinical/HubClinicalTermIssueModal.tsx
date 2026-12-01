import React, { useEffect, useMemo, useState } from 'react';
import { HubModal } from '../HubModal';
import { HubCancelButton } from '../HubCancelButton';
import { HubSearchableCombobox, type HubComboboxOption } from '../HubSearchableCombobox';
import {
  hubEncountersApi,
  type HubEncounter,
  type HubEncounterStatus,
  type HubEncounterType,
} from '../../api/hubClinicalApi';
import type { HubClinicalTermTemplate } from '../../api/hubClinicalTermTemplatesApi';
import { hubTermCategoryLabel } from '../../api/hubClinicalTermTemplatesApi';

export type HubClinicalTermIssuePayload = {
  notes: string | null;
  hub_encounter_id: string | null;
  hub_case_id: string | null;
  hub_surgery_id: string | null;
  hub_hospitalization_id: string | null;
};

type Props = {
  open: boolean;
  template: HubClinicalTermTemplate | null;
  clinicId: string;
  petId: string;
  /** Atendimento pré-vinculado (fluxo contextual). */
  lockedEncounterId?: string | null;
  lockedCaseId?: string | null;
  lockedSurgeryId?: string | null;
  lockedHospitalizationId?: string | null;
  submitting?: boolean;
  onClose: () => void;
  onConfirm: (payload: HubClinicalTermIssuePayload) => void;
};

const ENCOUNTER_TYPE_LABEL: Record<HubEncounterType, string> = {
  consultation: 'Consulta',
  return: 'Retorno',
  emergency: 'Emergência',
  procedure: 'Procedimento',
};

const ENCOUNTER_STATUS_LABEL: Record<HubEncounterStatus, string> = {
  waiting: 'Aguardando',
  in_progress: 'Em andamento',
  completed: 'Concluído',
  cancelled: 'Cancelado',
};

function formatEncounterWhen(value?: string | null): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Nome legível do atendimento — nunca o UUID. */
function encounterDisplayName(enc: HubEncounter): string {
  const name =
    enc.service_type?.name?.trim() ||
    enc.chief_complaint?.trim() ||
    enc.case?.title?.trim() ||
    ENCOUNTER_TYPE_LABEL[enc.encounter_type] ||
    'Atendimento';
  const when = formatEncounterWhen(enc.started_at || enc.completed_at);
  const status = enc.status ? ENCOUNTER_STATUS_LABEL[enc.status] || enc.status : '';
  const parts = [name];
  if (when) parts.push(when);
  if (status) parts.push(status);
  return parts.join(' · ');
}

export const HubClinicalTermIssueModal: React.FC<Props> = ({
  open,
  template,
  clinicId,
  petId,
  lockedEncounterId = null,
  lockedCaseId = null,
  lockedSurgeryId = null,
  lockedHospitalizationId = null,
  submitting = false,
  onClose,
  onConfirm,
}) => {
  const [notes, setNotes] = useState('');
  const [encounterId, setEncounterId] = useState('');
  const [encounters, setEncounters] = useState<HubEncounter[]>([]);
  const [lockedEncounter, setLockedEncounter] = useState<HubEncounter | null>(null);
  const [loadingEnc, setLoadingEnc] = useState(false);

  const lockEncounter = Boolean(lockedEncounterId);

  useEffect(() => {
    if (!open) return;
    setNotes('');
    setEncounterId(lockedEncounterId || '');
  }, [open, template?.id, lockedEncounterId]);

  useEffect(() => {
    if (!open || !clinicId || !petId || lockEncounter) {
      setEncounters([]);
      return;
    }
    let cancelled = false;
    setLoadingEnc(true);
    void hubEncountersApi
      .listByPet(clinicId, petId)
      .then((r) => {
        if (cancelled) return;
        const rows = [...(r.encounters ?? [])].sort((a, b) => {
          const ta = new Date(a.started_at || a.completed_at || 0).getTime();
          const tb = new Date(b.started_at || b.completed_at || 0).getTime();
          return tb - ta;
        });
        setEncounters(rows.slice(0, 40));
      })
      .catch(() => {
        if (!cancelled) setEncounters([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingEnc(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, petId, lockEncounter]);

  useEffect(() => {
    if (!open || !lockEncounter || !lockedEncounterId || !clinicId) {
      setLockedEncounter(null);
      return;
    }
    let cancelled = false;
    setLoadingEnc(true);
    void hubEncountersApi
      .get(lockedEncounterId, clinicId)
      .then((r) => {
        if (!cancelled) setLockedEncounter(r.encounter ?? null);
      })
      .catch(() => {
        if (!cancelled) setLockedEncounter(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingEnc(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, lockEncounter, lockedEncounterId, clinicId]);

  const encounterOptions = useMemo((): HubComboboxOption[] => {
    return encounters.map((e) => ({
      value: e.id,
      label: encounterDisplayName(e),
    }));
  }, [encounters]);

  const selectedEncounter = encounters.find((e) => e.id === encounterId) ?? null;
  const resolvedCaseId =
    lockedCaseId || lockedEncounter?.hub_case_id || selectedEncounter?.hub_case_id || null;
  const lockedEncounterLabel = lockedEncounter
    ? encounterDisplayName(lockedEncounter)
    : loadingEnc
      ? 'Carregando atendimento…'
      : 'Atendimento deste fluxo';

  if (!template) return null;

  return (
    <HubModal
      open={open}
      onClose={submitting ? () => undefined : onClose}
      title="Emitir termo"
      subtitle={template.title}
      size="md"
      footer={
        <div className="hub-modal__footer-actions">
          <HubCancelButton onClick={onClose} disabled={submitting} />
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--primary"
            disabled={submitting}
            onClick={() =>
              onConfirm({
                notes: notes.trim() || null,
                hub_encounter_id: (lockEncounter ? lockedEncounterId : encounterId) || null,
                hub_case_id: resolvedCaseId,
                hub_surgery_id: lockedSurgeryId || null,
                hub_hospitalization_id: lockedHospitalizationId || null,
              })
            }
          >
            {submitting ? 'Emitindo…' : 'Emitir PDF'}
          </button>
        </div>
      }
    >
      <div className="hub-clientes__field">
        <p className="hub-clientes__muted" style={{ margin: '0 0 12px' }}>
          Categoria: {hubTermCategoryLabel(template.category)}. A observação e o vínculo ficam no Hub
          (não entram no PDF). O comprovante assinado sobe depois no prontuário.
        </p>
      </div>

      <div className="hub-clientes__field">
        <label className="hub-clientes__label" htmlFor="term-issue-notes">
          Observação <span className="hub-clientes__muted">(opcional)</span>
        </label>
        <textarea
          id="term-issue-notes"
          className="hub-clientes__textarea"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="Contexto interno da emissão (auditoria no Hub)"
          disabled={submitting}
        />
      </div>

      <div className="hub-clientes__field">
        <label className="hub-clientes__label" htmlFor="term-issue-encounter">
          Atendimento vinculado <span className="hub-clientes__muted">(opcional)</span>
        </label>
        {lockEncounter ? (
          <p className="hub-clientes__muted" style={{ margin: 0 }}>
            Vinculado a <strong style={{ color: 'var(--hc-text, #4a3b3a)', fontWeight: 600 }}>{lockedEncounterLabel}</strong>.
          </p>
        ) : (
          <HubSearchableCombobox
            id="term-issue-encounter"
            className="hub-combobox--clientes"
            options={encounterOptions}
            value={encounterId}
            onChange={setEncounterId}
            allowCreate={false}
            clearable
            disabled={submitting || loadingEnc}
            placeholder={loadingEnc ? 'Carregando atendimentos…' : 'Sem vínculo'}
            searchPlaceholder="Buscar atendimento…"
            ariaLabel="Vincular a atendimento"
            emptyResultsLabel="Nenhum atendimento recente deste pet"
          />
        )}
      </div>
    </HubModal>
  );
};

export default HubClinicalTermIssueModal;
