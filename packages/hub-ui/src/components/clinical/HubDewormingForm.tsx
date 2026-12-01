import React, { useEffect, useMemo, useState } from 'react';
import { hubInventoryApi, type HubInventoryItem, type HubInventoryLotRow } from '../../api/hubInventoryApi';
import { HubDateField } from '../HubDateField';
import { HubSearchableCombobox } from '../HubSearchableCombobox';

export type DewormingFormDraft = {
  hub_inventory_item_id: string;
  hub_inventory_lot_id: string;
  product_name: string;
  batch_number: string;
  next_dose_at: string;
  notes: string;
};

export const emptyDewormingFormDraft = (): DewormingFormDraft => ({
  hub_inventory_item_id: '',
  hub_inventory_lot_id: '',
  product_name: '',
  batch_number: '',
  next_dose_at: '',
  notes: '',
});

function formatMoneyBrl(n: number): string {
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
}

function isLikelyDewormer(item: HubInventoryItem): boolean {
  const group = (item.product_group ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const name = (item.name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (group.includes('antiparasit') || group.includes('vermif')) return true;
  if (name.includes('vermif') || name.includes('antiparasit') || name.includes('drontal')) return true;
  // Sem grupo: ainda listamos medicamentos — a clínica escolhe o item certo.
  return !group;
}

type Props = {
  clinicId: string;
  draft: DewormingFormDraft;
  onChange: (next: DewormingFormDraft) => void;
  onSubmit: () => void;
  disabled?: boolean;
  submitting?: boolean;
  /** Quando false, oculta o botão (ex.: painel preventivo usa footer próprio). */
  showSubmitButton?: boolean;
  submitLabel?: string;
};

export function HubDewormingForm({
  clinicId,
  draft,
  onChange,
  onSubmit,
  disabled,
  submitting,
  showSubmitButton = true,
  submitLabel = 'Registrar vermifugação',
}: Props) {
  const [medItems, setMedItems] = useState<HubInventoryItem[]>([]);
  const [lots, setLots] = useState<HubInventoryLotRow[]>([]);
  const [loadingLots, setLoadingLots] = useState(false);

  const set = (patch: Partial<DewormingFormDraft>) => onChange({ ...draft, ...patch });

  useEffect(() => {
    void hubInventoryApi.items
      .list(clinicId, false, 'medication')
      .then((r) => {
        const all = r.items ?? [];
        const preferred = all.filter(isLikelyDewormer);
        setMedItems(preferred.length > 0 ? preferred : all);
      })
      .catch(() => setMedItems([]));
  }, [clinicId]);

  useEffect(() => {
    setLoadingLots(true);
    void hubInventoryApi.lots
      .list(clinicId, { forSale: true })
      .then((r) => setLots(r.lots ?? []))
      .catch(() => setLots([]))
      .finally(() => setLoadingLots(false));
  }, [clinicId]);

  const lotsForItem = useMemo(
    () =>
      draft.hub_inventory_item_id
        ? lots.filter((l) => l.item_id === draft.hub_inventory_item_id && l.qty_on_hand > 0)
        : [],
    [lots, draft.hub_inventory_item_id],
  );

  const selectedItem = medItems.find((v) => v.id === draft.hub_inventory_item_id) ?? null;
  const selectedLot = lotsForItem.find((l) => l.id === draft.hub_inventory_lot_id) ?? null;

  const productOptions = useMemo(
    () =>
      medItems.map((it) => ({
        value: it.id,
        label: `${it.name} — ${formatMoneyBrl(it.sale_amount)}`,
      })),
    [medItems],
  );

  const lotOptions = useMemo(
    () =>
      lotsForItem.map((lot) => ({
        value: lot.id,
        label: [
          lot.lot_code || 'Sem código',
          `saldo ${lot.qty_on_hand}`,
          lot.expiry_date ? `val. ${lot.expiry_date.slice(0, 10)}` : null,
        ]
          .filter(Boolean)
          .join(' — '),
      })),
    [lotsForItem],
  );

  const canSubmit =
    !disabled &&
    !submitting &&
    Boolean(
      draft.hub_inventory_item_id &&
        draft.hub_inventory_lot_id &&
        draft.product_name.trim(),
    );

  const onSelectProduct = (itemId: string) => {
    const item = medItems.find((v) => v.id === itemId);
    set({
      hub_inventory_item_id: itemId,
      hub_inventory_lot_id: '',
      product_name: item?.name ?? '',
      batch_number: '',
    });
  };

  const onSelectLot = (lotId: string) => {
    const lot = lotsForItem.find((l) => l.id === lotId);
    set({
      hub_inventory_lot_id: lotId,
      batch_number: lot?.lot_code?.trim() ?? '',
    });
  };

  return (
    <div className="hub-cws-exam-form">
      <div className="hub-clinic-field hub-cws-field-tight">
        <label htmlFor="dew-item">Vermífugo</label>
        <HubSearchableCombobox
          id="dew-item"
          options={productOptions}
          value={draft.hub_inventory_item_id}
          onChange={onSelectProduct}
          placeholder="Buscar no estoque…"
          searchPlaceholder="Drontal, antiparasitário…"
          disabled={disabled || medItems.length === 0}
          ariaLabel="Vermífugo"
        />
        {medItems.length === 0 ? (
          <p className="hub-cws-exam-form__hint">
            Nenhum medicamento no estoque. Cadastre o vermífugo em Estoque → Medicamentos e registre uma entrada com
            lote.
          </p>
        ) : null}
      </div>

      <div className="hub-cws-field-grid hub-cws-field-grid--2">
        <div className="hub-clinic-field hub-cws-field-tight">
          <label htmlFor="dew-lot">Lote</label>
          <HubSearchableCombobox
            id="dew-lot"
            options={lotOptions}
            value={draft.hub_inventory_lot_id}
            onChange={onSelectLot}
            placeholder={
              !draft.hub_inventory_item_id
                ? 'Selecione o vermífugo primeiro'
                : loadingLots
                  ? 'Carregando lotes…'
                  : 'Selecionar lote…'
            }
            searchPlaceholder="Código do lote…"
            disabled={disabled || !draft.hub_inventory_item_id || loadingLots || lotsForItem.length === 0}
            ariaLabel="Lote"
          />
          {draft.hub_inventory_item_id && !loadingLots && lotsForItem.length === 0 ? (
            <p className="hub-cws-exam-form__hint">
              Nenhum lote válido com saldo. Registre uma entrada em Estoque antes de aplicar.
            </p>
          ) : null}
        </div>
        <div className="hub-clinic-field hub-cws-field-tight">
          <HubDateField
            id="dew-next"
            label="Próxima dose"
            valueIso={draft.next_dose_at}
            onChangeIso={(next_dose_at) => set({ next_dose_at })}
            disabled={disabled}
            showTodayButton={false}
          />
        </div>
      </div>

      <div className="hub-clinic-field hub-cws-field-tight">
        <label htmlFor="dew-notes">Observações</label>
        <input
          id="dew-notes"
          value={draft.notes}
          disabled={disabled}
          onChange={(e) => set({ notes: e.target.value })}
          placeholder="Opcional — protocolo, reação, o que a equipe precisa saber"
        />
      </div>

      {selectedItem ? (
        <p className="hub-cws-exam-form__hint">
          Cobrança na comanda: {formatMoneyBrl(selectedItem.sale_amount)} (produto com aplicação).
        </p>
      ) : null}
      {selectedLot?.expiry_date ? (
        <p className="hub-cws-exam-form__hint">Validade do lote selecionado: {selectedLot.expiry_date.slice(0, 10)}</p>
      ) : null}

      {showSubmitButton ? (
        <button
          type="button"
          className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
          disabled={!canSubmit}
          onClick={onSubmit}
        >
          {submitting ? 'Registrando…' : submitLabel}
        </button>
      ) : null}
    </div>
  );
}
