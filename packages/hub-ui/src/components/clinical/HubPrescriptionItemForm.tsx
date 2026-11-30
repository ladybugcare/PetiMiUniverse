import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  hubClinicalApi,
  type HubPrescriptionAdministration,
  type HubPrescriptionLookupKind,
  type HubPrescriptionLookupOption,
  type HubPrescriptionMedicationKind,
} from '../../api/hubClinicalApi';
import { HubCheckbox } from '../HubCheckbox';
import { HubSearchableCombobox } from '../HubSearchableCombobox';
import type { HubComboboxOption } from '../HubSearchableCombobox';
import { useAlert } from '../AlertProvider';

export type PrescriptionItemDraft = {
  medication_name: string;
  presentation: string;
  concentration: string;
  /** Mantido para compatibilidade com API; não é mais coletado na UI. */
  quantity: string;
  posology: string;
  /** Mantido para compatibilidade com API; não é mais coletado na UI. */
  duration: string;
  instructions: string;
  administration: HubPrescriptionAdministration;
  use_route: string;
  medication_kind: HubPrescriptionMedicationKind;
};

export const emptyPrescriptionItemDraft = (): PrescriptionItemDraft => ({
  medication_name: '',
  presentation: '',
  concentration: '',
  quantity: '',
  posology: '',
  duration: '',
  instructions: '',
  administration: 'home_use',
  use_route: '',
  medication_kind: 'veterinary',
});

function normalizeMedicationKind(raw: string | null | undefined): HubPrescriptionMedicationKind {
  return raw === 'human' ? 'human' : 'veterinary';
}

export function prescriptionItemToDraft(it: {
  medication_name: string;
  presentation?: string | null;
  concentration?: string | null;
  dosage?: string | null;
  quantity?: string | null;
  posology?: string | null;
  frequency?: string | null;
  duration?: string | null;
  instructions?: string | null;
  administration?: string | null;
  use_route?: string | null;
  medication_kind?: string | null;
}): PrescriptionItemDraft {
  return {
    medication_name: it.medication_name ?? '',
    presentation: it.presentation ?? '',
    concentration: it.concentration ?? it.dosage ?? '',
    quantity: '',
    posology: it.posology ?? it.frequency ?? '',
    duration: '',
    instructions: it.instructions ?? '',
    administration: 'home_use',
    use_route: it.use_route ?? '',
    medication_kind: normalizeMedicationKind(it.medication_kind),
  };
}

type Props = {
  draft: PrescriptionItemDraft;
  onChange: (next: PrescriptionItemDraft) => void;
  onAdd: () => void;
  clinicId: string;
  disabled?: boolean;
  /** Permite criar opções no catálogo (requer hub.clinic.write). */
  canCreateLookups?: boolean;
  /** Layout mais denso (ex.: receita avulsa). */
  compact?: boolean;
  /** Rótulos acima dos campos (estilo orçamento). */
  labeled?: boolean;
  /** Modo edição de item já listado. */
  editing?: boolean;
  onCancelEdit?: () => void;
};

function toComboboxOptions(
  rows: HubPrescriptionLookupOption[],
  current: string,
): HubComboboxOption[] {
  const sorted = [...rows].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
  const opts: HubComboboxOption[] = sorted.map((r) => ({ value: r.label, label: r.label }));
  const cur = current.trim();
  if (cur && !opts.some((o) => o.value.toLowerCase() === cur.toLowerCase())) {
    opts.push({ value: current, label: `${cur} (valor atual)` });
  }
  return opts;
}

export function HubPrescriptionItemForm({
  draft,
  onChange,
  onAdd,
  clinicId,
  disabled,
  canCreateLookups = false,
  compact,
  labeled = false,
  editing = false,
  onCancelEdit,
}: Props) {
  const { showError, showSuccess } = useAlert();
  const [medicationLookups, setMedicationLookups] = useState<HubPrescriptionLookupOption[]>([]);
  const [presentationLookups, setPresentationLookups] = useState<HubPrescriptionLookupOption[]>([]);
  const [useRouteLookups, setUseRouteLookups] = useState<HubPrescriptionLookupOption[]>([]);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const set = (patch: Partial<PrescriptionItemDraft>) => onChange({ ...draft, ...patch });

  const loadKind = useCallback(
    async (kind: HubPrescriptionLookupKind) => {
      if (!clinicId) return;
      try {
        const res = await hubClinicalApi.listPrescriptionLookups(clinicId, kind);
        const rows = res.lookups ?? [];
        if (kind === 'medication') setMedicationLookups(rows);
        if (kind === 'presentation') setPresentationLookups(rows);
        if (kind === 'use_route') setUseRouteLookups(rows);
      } catch {
        if (kind === 'medication') setMedicationLookups([]);
        if (kind === 'presentation') setPresentationLookups([]);
        if (kind === 'use_route') setUseRouteLookups([]);
      }
    },
    [clinicId],
  );

  useEffect(() => {
    void loadKind('medication');
    void loadKind('presentation');
    void loadKind('use_route');
  }, [loadKind]);

  const medicationOptions = useMemo(
    () => toComboboxOptions(medicationLookups, draft.medication_name),
    [medicationLookups, draft.medication_name],
  );
  const presentationOptions = useMemo(
    () => toComboboxOptions(presentationLookups, draft.presentation),
    [presentationLookups, draft.presentation],
  );
  const useRouteOptions = useMemo(
    () => toComboboxOptions(useRouteLookups, draft.use_route),
    [useRouteLookups, draft.use_route],
  );

  const handleLookupChange = useCallback(
    async (kind: HubPrescriptionLookupKind, field: 'medication_name' | 'presentation' | 'use_route', raw: string) => {
      const t = raw.trim();
      if (!t) {
        onChange({ ...draft, [field]: '' });
        return;
      }

      const existing =
        kind === 'medication'
          ? medicationLookups
          : kind === 'presentation'
            ? presentationLookups
            : useRouteLookups;
      const match = existing.find((o) => o.label.trim().toLowerCase() === t.toLowerCase());
      if (match) {
        onChange({ ...draft, [field]: match.label });
        // Persiste seed na primeira seleção para entrar no catálogo da clínica.
        if (!match.from_catalog && canCreateLookups && !disabled) {
          void hubClinicalApi
            .createPrescriptionLookup({ clinic_id: clinicId, kind, label: match.label })
            .then(() => loadKind(kind))
            .catch(() => undefined);
        }
        return;
      }

      if (!canCreateLookups || disabled) {
        onChange({ ...draft, [field]: t });
        return;
      }

      // Otimista: grava no formulário na hora para o trigger não voltar ao placeholder
      // enquanto o catálogo persiste (e para Enter/criar não parecer “falha”).
      onChange({ ...draftRef.current, [field]: t });

      try {
        const res = await hubClinicalApi.createPrescriptionLookup({
          clinic_id: clinicId,
          kind,
          label: t,
        });
        const label = res.lookup.label;
        await loadKind(kind);
        if (label !== t) {
          onChange({ ...draftRef.current, [field]: label });
        }
        if (res.created) {
          const noun =
            kind === 'medication' ? 'Medicamento' : kind === 'presentation' ? 'Apresentação' : 'Uso';
          showSuccess(`${noun} adicionado ao catálogo`);
        }
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao adicionar ao catálogo');
        // Mantém o texto digitado no formulário mesmo se o catálogo falhar.
      }
    },
    [
      canCreateLookups,
      clinicId,
      disabled,
      draft,
      loadKind,
      medicationLookups,
      onChange,
      presentationLookups,
      showError,
      showSuccess,
      useRouteLookups,
    ],
  );

  const field = (label: string, htmlFor: string | undefined, node: React.ReactNode, wide?: boolean) => {
    if (!labeled) return node;
    return (
      <div className={`hub-rx-item-form__field${wide ? ' hub-rx-item-form__field--wide' : ''}`}>
        <label className="hub-rx-item-form__label" htmlFor={htmlFor}>
          {label}
        </label>
        {node}
      </div>
    );
  };

  return (
    <div
      className={`hub-cws-rx-form hub-rx-item-form${compact ? ' hub-rx-item-form--compact' : ''}${labeled ? ' hub-rx-item-form--labeled' : ''}`}
    >
      {field(
        'Medicamento *',
        'hub-rx-medication',
        <div className="hub-rx-item-form__combo">
          <HubSearchableCombobox
            id="hub-rx-medication"
            options={medicationOptions}
            value={draft.medication_name}
            onChange={(v) => void handleLookupChange('medication', 'medication_name', v)}
            placeholder={labeled ? 'Buscar no catálogo, ou criar outro…' : 'Medicamento *'}
            searchPlaceholder="Buscar medicamento…"
            disabled={disabled}
            allowCreate={canCreateLookups && !disabled}
            createEntityLabel="medicamento"
            createEntityGender="m"
            ariaLabel="Medicamento"
            clearable
          />
        </div>,
        labeled,
      )}
      {field(
        'Apresentação',
        'hub-rx-presentation',
        <div className="hub-rx-item-form__combo">
          <HubSearchableCombobox
            id="hub-rx-presentation"
            options={presentationOptions}
            value={draft.presentation}
            onChange={(v) => void handleLookupChange('presentation', 'presentation', v)}
            placeholder={labeled ? 'Selecionar…' : 'Apresentação'}
            searchPlaceholder="Buscar apresentação…"
            disabled={disabled}
            allowCreate={canCreateLookups && !disabled}
            createEntityLabel="apresentação"
            ariaLabel="Apresentação"
            clearable
          />
        </div>,
      )}
      {field(
        'Uso',
        'hub-rx-use-route',
        <div className="hub-rx-item-form__combo">
          <HubSearchableCombobox
            id="hub-rx-use-route"
            options={useRouteOptions}
            value={draft.use_route}
            onChange={(v) => void handleLookupChange('use_route', 'use_route', v)}
            placeholder={labeled ? 'Selecionar…' : 'Uso'}
            searchPlaceholder="Buscar via de uso…"
            disabled={disabled}
            allowCreate={canCreateLookups && !disabled}
            createEntityLabel="via de uso"
            ariaLabel="Uso"
            clearable
          />
        </div>,
      )}
      {field(
        'Concentração',
        'hub-rx-concentration',
        <input
          id="hub-rx-concentration"
          className="hub-clientes__input"
          placeholder={labeled ? 'Ex.: 500mg' : 'Concentração'}
          value={draft.concentration}
          disabled={disabled}
          onChange={(e) => set({ concentration: e.target.value })}
        />,
      )}
      {field(
        'Posologia',
        'hub-rx-posology',
        <textarea
          id="hub-rx-posology"
          className="hub-clientes__input"
          rows={compact ? 2 : 3}
          placeholder={
            labeled
              ? 'Ex.: 1 comprimido a cada 12h, por 7 dias'
              : 'Posologia (dose, frequência e duração)'
          }
          value={draft.posology}
          disabled={disabled}
          onChange={(e) => set({ posology: e.target.value })}
        />,
        true,
      )}
      {field(
        'Observações do item',
        'hub-rx-instructions',
        <textarea
          id="hub-rx-instructions"
          className="hub-clientes__input"
          rows={compact ? 1 : 2}
          placeholder={labeled ? 'Opcional' : 'Observações do item'}
          value={draft.instructions}
          disabled={disabled}
          onChange={(e) => set({ instructions: e.target.value })}
        />,
        true,
      )}
      {field(
        'Tipo do medicamento',
        undefined,
        <div className="hub-rx-item-form__kind" role="group" aria-label="Tipo do medicamento">
          <HubCheckbox
            id="hub-rx-kind-veterinary"
            checked={draft.medication_kind === 'veterinary'}
            disabled={disabled}
            onChange={(checked) => {
              if (checked) set({ medication_kind: 'veterinary' });
            }}
          >
            Veterinário
          </HubCheckbox>
          <HubCheckbox
            id="hub-rx-kind-human"
            checked={draft.medication_kind === 'human'}
            disabled={disabled}
            onChange={(checked) => {
              if (checked) set({ medication_kind: 'human' });
            }}
          >
            Humano
          </HubCheckbox>
        </div>,
        true,
      )}
      <div className="hub-rx-item-form__actions">
        {editing && onCancelEdit ? (
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
            disabled={disabled}
            onClick={onCancelEdit}
          >
            Cancelar
          </button>
        ) : null}
        <button
          type="button"
          className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
          disabled={disabled || !draft.medication_name.trim()}
          onClick={onAdd}
        >
          {editing ? 'Salvar alterações' : 'Adicionar à receita'}
        </button>
      </div>
    </div>
  );
}
