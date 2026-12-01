import React, { useEffect, useMemo, useState } from 'react';
import { hubClinicalApi, type HubDeworming, type HubEncounter } from '../../api/hubClinicalApi';
import { useAlert } from '../AlertProvider';
import { HubCwsStatusPills } from '../../pages/clinica/HubCwsStatusPills';
import {
  emptyDewormingFormDraft,
  HubDewormingForm,
  type DewormingFormDraft,
} from './HubDewormingForm';
import { todayYmd } from '../../pages/clinica/clinicalDisplay';

function formatMoneyBrl(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
}

export function HubWorkspaceDewormings({
  encounter,
  clinicId,
  readOnly,
  onClinicalRefresh,
}: {
  encounter: HubEncounter;
  clinicId: string;
  readOnly: boolean;
  onClinicalRefresh?: () => void;
}) {
  const { showError, showSuccess } = useAlert();
  const [items, setItems] = useState<HubDeworming[]>([]);
  const [draft, setDraft] = useState<DewormingFormDraft>(emptyDewormingFormDraft);
  const [submitting, setSubmitting] = useState(false);

  const reload = () =>
    hubClinicalApi
      .listDewormings(clinicId, {
        petId: encounter.pet_id ?? undefined,
        encounterId: encounter.id,
      })
      .then((r) => {
        setItems(r.dewormings ?? []);
      });

  useEffect(() => {
    void reload();
  }, [clinicId, encounter.pet_id, encounter.id]);

  const add = async () => {
    if (readOnly || submitting) return;
    if (!draft.hub_inventory_item_id) {
      showError('Selecione o vermífugo do estoque.');
      return;
    }
    if (!draft.hub_inventory_lot_id) {
      showError('Selecione o lote do vermífugo no estoque.');
      return;
    }
    if (!draft.product_name.trim()) {
      showError('Informe o nome do vermífugo.');
      return;
    }
    setSubmitting(true);
    try {
      await hubClinicalApi.createDeworming({
        clinic_id: clinicId,
        pet_id: encounter.pet_id ?? '',
        hub_encounter_id: encounter.id,
        hub_case_id: encounter.hub_case_id ?? undefined,
        hub_staff_member_id: encounter.hub_staff_member_id ?? undefined,
        product_name: draft.product_name.trim(),
        batch_number: draft.batch_number.trim() || undefined,
        administered_at: todayYmd(),
        next_dose_at: draft.next_dose_at.trim() || undefined,
        notes: draft.notes.trim() || undefined,
        hub_inventory_item_id: draft.hub_inventory_item_id,
        hub_inventory_lot_id: draft.hub_inventory_lot_id,
      });
      setDraft(emptyDewormingFormDraft());
      await reload();
      showSuccess('Vermifugação registrada e estoque atualizado.');
      onClinicalRefresh?.();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao registrar vermifugação');
    } finally {
      setSubmitting(false);
    }
  };

  const stats = useMemo(() => {
    const comProxima = items.filter((v) => Boolean(v.next_dose_at)).length;
    return { total: items.length, aplicadas: items.length, comProxima };
  }, [items]);

  const blockReason = !encounter.pet_id ? 'Vincule um pet ao atendimento para registrar vermifugação.' : null;

  return (
    <>
      <HubCwsStatusPills
        items={[
          { label: 'Total', value: stats.total },
          { label: 'Aplicadas', value: stats.aplicadas, tone: 'amber' },
          { label: 'Próxima dose', value: stats.comProxima, tone: 'green' },
        ]}
      />

      <p className="hub-cws-an-block__hint">
        Registre a vermifugação aplicada agora nesta consulta e baixe o estoque. O valor de venda do item (com aplicação)
        entra na comanda.
      </p>

      {blockReason ? (
        <p className="hub-rx-warnings hub-rx-warnings--inline" role="status">
          {blockReason}
        </p>
      ) : null}

      {!readOnly && encounter.pet_id ? (
        <HubDewormingForm
          clinicId={clinicId}
          draft={draft}
          onChange={setDraft}
          onSubmit={() => void add()}
          disabled={readOnly}
          submitting={submitting}
        />
      ) : null}

      {items.length > 0 ? (
        <div className="hub-clinic-records__panel hub-rx-panel" style={{ marginBottom: 16 }}>
          <div className="hub-rx-panel__head">
            <strong>Vermifugações neste atendimento</strong>
          </div>
          <div className="hub-cws-exam-table-wrap">
            <table className="hub-cws-exam-table">
              <thead>
                <tr>
                  <th>Vermífugo</th>
                  <th>Lote</th>
                  <th>Preço</th>
                  <th>Próxima dose</th>
                  <th>Data</th>
                </tr>
              </thead>
              <tbody>
                {items.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <strong>{d.product_name}</strong>
                    </td>
                    <td className="hub-clientes__muted">{d.batch_number ?? '—'}</td>
                    <td>{formatMoneyBrl(d.price)}</td>
                    <td className="hub-clientes__muted">{d.next_dose_at ? d.next_dose_at.slice(0, 10) : '—'}</td>
                    <td className="hub-clientes__muted">
                      {d.administered_at ? d.administered_at.slice(0, 10) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p className="hub-cws-exam-empty">Nenhuma vermifugação neste atendimento ainda.</p>
      )}
    </>
  );
}
