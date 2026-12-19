import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Syringe } from 'lucide-react';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';
import { useAlert } from '../../components/AlertProvider';
import { useMyStaffMember } from '../../hooks/useMyStaffMember';
import { getSelectedUnitId } from '../../utils/useSelectedUnitId';
import {
  hubClinicalApi,
  hubClinicalCasesApi,
  type HubClinicalCase,
} from '../../api/hubClinicalApi';
import { HubClinicalTermsQuickList } from '../../components/clinical/HubClinicalTermsQuickList';
import { termFlowQuickListProps } from '../../api/hubClinicalTermFlows';
import {
  emptyVaccinationFormDraft,
  HubVaccinationForm,
  type VaccinationFormDraft,
} from '../../components/clinical/HubVaccinationForm';
import {
  emptyDewormingFormDraft,
  HubDewormingForm,
  type DewormingFormDraft,
} from '../../components/clinical/HubDewormingForm';
import { todayYmd } from './clinicalDisplay';
import { OpenClinicalPresenceDialogHost } from './OpenClinicalPresenceDialogHost';
import { useOpenClinicalPresenceFlow } from './useOpenClinicalPresenceFlow';
import { isPetOpenClinicalPresenceError } from '../../utils/petOpenClinicalPresence';

export type PreventiveApplyKind = 'vaccine' | 'deworming';

type Props = {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  petId: string;
  petName: string;
  guardianId?: string | null;
  /** Prefill do tipo ao abrir. */
  initialKind?: PreventiveApplyKind;
  onCompleted?: (result: { encounterId: string; caseId: string | null; kind: PreventiveApplyKind }) => void;
};

type CaseChoice = 'new' | string;

function formatApiErrorMessage(err: unknown, fallback: string): string {
  if (err == null) return fallback;
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err instanceof Error) {
    const withBody = err as Error & { body?: unknown; code?: string };
    const fromBody = formatApiErrorMessage(withBody.body, '');
    if (fromBody) return fromBody;
    const m = err.message?.trim();
    if (m && m !== '[object Object]') return m;
  }
  if (typeof err === 'object') {
    const o = err as Record<string, unknown>;
    if (typeof o.error === 'string' && o.error.trim()) return o.error.trim();
    if (o.error && typeof o.error === 'object') {
      const flat = o.error as { formErrors?: unknown; fieldErrors?: Record<string, unknown> };
      const form = Array.isArray(flat.formErrors)
        ? flat.formErrors.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : [];
      if (form.length) return form.join(' ');
      if (flat.fieldErrors && typeof flat.fieldErrors === 'object') {
        const parts: string[] = [];
        for (const [key, val] of Object.entries(flat.fieldErrors)) {
          if (Array.isArray(val) && val.length) {
            parts.push(`${key}: ${val.filter((x) => typeof x === 'string').join(', ')}`);
          }
        }
        if (parts.length) return parts.join('; ');
      }
      try {
        return JSON.stringify(o.error);
      } catch {
        /* ignore */
      }
    }
    if (typeof o.message === 'string' && o.message.trim() && o.message !== '[object Object]') {
      return o.message.trim();
    }
  }
  return fallback;
}

export function HubPreventiveApplyPanel({
  open,
  onClose,
  clinicId,
  petId,
  petName,
  guardianId,
  initialKind = 'vaccine',
  onCompleted,
}: Props) {
  const { showError, showSuccess } = useAlert();
  const { myStaffMember, staffList, loading: myStaffLoading } = useMyStaffMember();
  const presenceFlow = useOpenClinicalPresenceFlow({
    clinicId,
    petId,
    retryLabel: 'registrar o preventivo',
    returnTo: typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '/hub/clinica',
  });

  const [kind, setKind] = useState<PreventiveApplyKind>(initialKind);
  const [staffId, setStaffId] = useState('');
  const [vaxDraft, setVaxDraft] = useState<VaccinationFormDraft>(emptyVaccinationFormDraft);
  const [dewDraft, setDewDraft] = useState<DewormingFormDraft>(emptyDewormingFormDraft);
  const [weightKg, setWeightKg] = useState('');
  const [behaviorNotes, setBehaviorNotes] = useState('');
  const [clinicalNotes, setClinicalNotes] = useState('');
  const [activeCases, setActiveCases] = useState<HubClinicalCase[]>([]);
  const [caseChoice, setCaseChoice] = useState<CaseChoice>('new');
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState<{
    encounterId: string;
    caseId: string | null;
    kind: PreventiveApplyKind;
  } | null>(null);

  const chiefComplaint = kind === 'vaccine' ? 'Vacinação' : 'Vermifugação';
  const caseTitle =
    kind === 'vaccine' ? 'Preventivo — vacinação' : 'Preventivo — vermifugação';

  useEffect(() => {
    if (!open) return;
    setKind(initialKind);
    setVaxDraft(emptyVaccinationFormDraft());
    setDewDraft(emptyDewormingFormDraft());
    setWeightKg('');
    setBehaviorNotes('');
    setClinicalNotes('');
    setCaseChoice('new');
    setDone(null);
    setSubmitting(false);
  }, [open, initialKind, petId]);

  useEffect(() => {
    if (!open || !clinicId || !petId) return;
    void hubClinicalCasesApi
      .list(clinicId, { petId })
      .then((r) => {
        const openCases = (r.cases ?? []).filter(
          (c) => c.status === 'active' || c.status === 'monitoring',
        );
        setActiveCases(openCases);
      })
      .catch(() => setActiveCases([]));
  }, [open, clinicId, petId]);

  useEffect(() => {
    if (!open || myStaffLoading) return;
    if (staffId) return;
    if (
      myStaffMember &&
      (myStaffMember.professional_kind === 'vet' || Boolean(myStaffMember.crmv?.trim()))
    ) {
      setStaffId(myStaffMember.id);
    }
  }, [open, myStaffLoading, myStaffMember, staffId]);

  const vetOptions = useMemo(() => {
    const withCrmvOrVet = staffList.filter(
      (s) => s.professional_kind === 'vet' || Boolean(s.crmv?.trim()),
    );
    const list = withCrmvOrVet.length > 0 ? withCrmvOrVet : staffList;
    return list.map((s) => ({
      value: s.id,
      label: s.crmv
        ? `${s.full_name} · CRMV ${s.crmv}${s.crmv_uf ? `/${s.crmv_uf}` : ''}`
        : s.full_name,
    }));
  }, [staffList]);

  const canSubmit =
    !submitting &&
    Boolean(staffId) &&
    (kind === 'vaccine'
      ? Boolean(
          vaxDraft.hub_inventory_item_id &&
            vaxDraft.hub_inventory_lot_id &&
            vaxDraft.vaccine_name.trim(),
        )
      : Boolean(
          dewDraft.hub_inventory_item_id &&
            dewDraft.hub_inventory_lot_id &&
            dewDraft.product_name.trim(),
        ));

  const resetAndClose = () => {
    setDone(null);
    onClose();
  };

  const ymdOrUndef = (raw: string) => {
    const t = raw.trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : undefined;
  };

  const submit = async () => {
    if (!canSubmit) return;
    const unitId = getSelectedUnitId();
    if (!unitId) {
      showError('Selecione uma unidade no cabeçalho para registrar o preventivo.');
      return;
    }

    setSubmitting(true);
    try {
      const weightNum = weightKg.trim() ? Number(weightKg.replace(',', '.')) : null;
      const draft = kind === 'vaccine' ? vaxDraft : dewDraft;
      const applied = await hubClinicalApi.applyPreventive({
        clinic_id: clinicId,
        pet_id: petId,
        unit_id: unitId,
        guardian_id: guardianId ?? null,
        hub_staff_member_id: staffId,
        kind,
        create_new_case: caseChoice === 'new',
        hub_case_id: caseChoice === 'new' ? null : caseChoice,
        new_case_title: caseTitle,
        clinical_notes: clinicalNotes.trim() || null,
        behavior_notes: behaviorNotes.trim() || null,
        weight_kg:
          weightNum != null && Number.isFinite(weightNum) && weightNum > 0 ? weightNum : null,
        hub_inventory_item_id: draft.hub_inventory_item_id,
        hub_inventory_lot_id: draft.hub_inventory_lot_id,
        product_name:
          kind === 'vaccine' ? vaxDraft.vaccine_name.trim() : dewDraft.product_name.trim(),
        batch_number: draft.batch_number.trim() || null,
        next_dose_at: ymdOrUndef(draft.next_dose_at) ?? null,
        notes: draft.notes.trim() || null,
        administered_at: todayYmd(),
      });

      const result = {
        encounterId: applied.encounter.id,
        caseId: applied.case_id,
        kind,
      };
      setDone(result);
      showSuccess(
        kind === 'vaccine'
          ? 'Vacinação registrada. Atendimento concluído.'
          : 'Vermifugação registrada. Atendimento concluído.',
      );
      onCompleted?.(result);
    } catch (e: unknown) {
      if (isPetOpenClinicalPresenceError(e) && presenceFlow.handleError(e, () => submit(), { petId })) {
        return;
      }
      showError(formatApiErrorMessage(e, 'Erro ao registrar preventivo'));
    } finally {
      setSubmitting(false);
    }
  };

  const termProps = termFlowQuickListProps('preventivo');

  return (
    <>
    <HubSidePanel
      open={open}
      onClose={resetAndClose}
      title={done ? 'Preventivo concluído' : 'Vacinar / vermifugar'}
      titleIcon={<Syringe size={18} strokeWidth={1.75} aria-hidden />}
      subtitle={`${petName} · atendimento rápido preventivo`}
      size="wide"
      contentKey={done ? `done-${done.encounterId}` : `form-${kind}`}
      footer={
        done ? (
          <div className="hub-side-panel__footer-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Link
              to={`/hub/clinica/prontuarios?petId=${encodeURIComponent(petId)}&tab=vacinas`}
              className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
              onClick={resetAndClose}
            >
              Ver no prontuário
            </Link>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
              onClick={resetAndClose}
            >
              Fechar
            </button>
          </div>
        ) : (
          <div className="hub-side-panel__footer-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
              onClick={resetAndClose}
              disabled={submitting}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
              onClick={() => void submit()}
              disabled={!canSubmit}
            >
              {submitting ? 'Registrando…' : 'Registrar e concluir'}
            </button>
          </div>
        )
      }
    >
      {done ? (
        <div className="hub-clinic-field" style={{ display: 'grid', gap: 16 }}>
          <p className="hub-clientes__muted">
            O atendimento preventivo foi finalizado e o caso marcado como resolvido. Você pode emitir termos agora ou
            depois no prontuário.
          </p>
          <HubClinicalTermsQuickList
            clinicId={clinicId}
            petId={petId}
            staffId={staffId}
            encounterId={done.encounterId}
            lockEncounter
            caseId={done.caseId}
            {...termProps}
            title="Termos disponíveis"
          />
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="hub-clinic-field hub-cws-field-tight">
            <span className="hub-clientes__muted" style={{ display: 'block', marginBottom: 6 }}>
              Tipo
            </span>
            <div role="group" aria-label="Tipo de preventivo" style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className={`hub-clientes__btn hub-clientes__btn--sm ${
                  kind === 'vaccine' ? 'hub-clientes__btn--primary' : 'hub-clientes__btn--outline'
                }`}
                onClick={() => setKind('vaccine')}
                disabled={submitting}
              >
                Vacina
              </button>
              <button
                type="button"
                className={`hub-clientes__btn hub-clientes__btn--sm ${
                  kind === 'deworming' ? 'hub-clientes__btn--primary' : 'hub-clientes__btn--outline'
                }`}
                onClick={() => setKind('deworming')}
                disabled={submitting}
              >
                Vermifugação
              </button>
            </div>
          </div>

          <div className="hub-clinic-field hub-cws-field-tight">
            <label htmlFor="prev-vet">Veterinário responsável</label>
            <HubSearchableCombobox
              id="prev-vet"
              options={vetOptions}
              value={staffId}
              onChange={setStaffId}
              placeholder={myStaffLoading ? 'Carregando…' : 'Selecionar veterinário…'}
              searchPlaceholder="Nome ou CRMV…"
              disabled={submitting || myStaffLoading}
              ariaLabel="Veterinário responsável"
            />
          </div>

          {activeCases.length > 0 ? (
            <div className="hub-clinic-field hub-cws-field-tight">
              <label htmlFor="prev-case">Caso clínico</label>
              <HubSearchableCombobox
                id="prev-case"
                options={[
                  { value: 'new', label: `Criar novo: ${caseTitle}` },
                  ...activeCases.map((c) => ({
                    value: c.id,
                    label: `${c.title}${c.status === 'monitoring' ? ' (monitoramento)' : ''}`,
                  })),
                ]}
                value={caseChoice}
                onChange={(v) => setCaseChoice(v as CaseChoice)}
                placeholder="Caso…"
                disabled={submitting}
                ariaLabel="Caso clínico"
              />
              <p className="hub-cws-exam-form__hint">
                Escolher um caso existente vincula a vacina/vermífugo a esse fio — não abre caso novo. Se já houver
                atendimento preventivo aberto no pet, o Hub reutiliza em vez de criar outro.
              </p>
            </div>
          ) : (
            <p className="hub-cws-exam-form__hint">
              Será criado o caso «{caseTitle}» e finalizado como resolvido após registrar. Outros casos do pet
              permanecem como estão.
            </p>
          )}

          {kind === 'vaccine' ? (
            <HubVaccinationForm
              clinicId={clinicId}
              draft={vaxDraft}
              onChange={setVaxDraft}
              onSubmit={() => undefined}
              disabled={submitting}
              submitting={submitting}
              showSubmitButton={false}
            />
          ) : (
            <HubDewormingForm
              clinicId={clinicId}
              draft={dewDraft}
              onChange={setDewDraft}
              onSubmit={() => undefined}
              disabled={submitting}
              submitting={submitting}
              showSubmitButton={false}
            />
          )}

          <div className="hub-clinic-records__panel hub-rx-panel">
            <div className="hub-rx-panel__head">
              <strong>Anamnese mínima</strong>
            </div>
            <div className="hub-cws-exam-form" style={{ paddingTop: 8 }}>
              <div className="hub-clinic-field hub-cws-field-tight">
                <label htmlFor="prev-complaint">Queixa / motivo</label>
                <input id="prev-complaint" value={chiefComplaint} readOnly disabled />
              </div>
              <div className="hub-cws-field-grid hub-cws-field-grid--2">
                <div className="hub-clinic-field hub-cws-field-tight">
                  <label htmlFor="prev-weight">Peso (kg)</label>
                  <input
                    id="prev-weight"
                    inputMode="decimal"
                    value={weightKg}
                    disabled={submitting}
                    onChange={(e) => setWeightKg(e.target.value)}
                    placeholder="Opcional"
                  />
                </div>
                <div className="hub-clinic-field hub-cws-field-tight">
                  <label htmlFor="prev-behavior">Comportamento / observação</label>
                  <input
                    id="prev-behavior"
                    value={behaviorNotes}
                    disabled={submitting}
                    onChange={(e) => setBehaviorNotes(e.target.value)}
                    placeholder="Opcional"
                  />
                </div>
              </div>
              <div className="hub-clinic-field hub-cws-field-tight">
                <label htmlFor="prev-notes">Notas clínicas</label>
                <input
                  id="prev-notes"
                  value={clinicalNotes}
                  disabled={submitting}
                  onChange={(e) => setClinicalNotes(e.target.value)}
                  placeholder="Opcional — entram no histórico do atendimento"
                />
              </div>
            </div>
          </div>

          <p className="hub-cws-exam-form__hint">
            Ao concluir, o Hub cria o atendimento (procedimento), aplica no estoque, sincroniza a comanda, finaliza o
            atendimento e resolve o caso. Termos ficam disponíveis em seguida.
          </p>
        </div>
      )}
    </HubSidePanel>
    <OpenClinicalPresenceDialogHost flow={presenceFlow} retryLabel="registrar o preventivo" />
  </>
  );
}
