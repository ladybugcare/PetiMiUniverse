import React, { useEffect, useMemo, useState } from 'react';
import {
  hubClinicalApi,
  type HubDeworming,
  type HubEncounter,
  type HubMedicationAdministration,
  type HubVaccination,
} from '../../api/hubClinicalApi';
import { useAlert } from '../../components/AlertProvider';
import { HubCwsGroupedRegistry, type HubCwsRegistryRow } from './HubCwsGroupedRegistry';
import { useCwsSectionContentReport } from './HubCwsCollapsibleCard';

function formatMoneyBrl(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n);
}

function formatWhen(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

export function HubWorkspaceAplicadoRegistry({
  encounter,
  clinicId,
  refreshKey = 0,
  readOnly = false,
  onReversed,
}: {
  encounter: HubEncounter;
  clinicId: string;
  refreshKey?: number;
  /** Atendimento concluído/cancelado ou sem permissão de escrita: oculta o estorno. */
  readOnly?: boolean;
  /** Chamado após estornar uma aplicação (recarregar painel clínico). */
  onReversed?: () => void;
}) {
  const { showConfirm, showError, showSuccess } = useAlert();
  const [localKey, setLocalKey] = useState(0);
  const [meds, setMeds] = useState<HubMedicationAdministration[]>([]);
  const [vax, setVax] = useState<HubVaccination[]>([]);
  const [dewormings, setDewormings] = useState<HubDeworming[]>([]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      hubClinicalApi.listMedicationAdministrations(clinicId, {
        petId: encounter.pet_id ?? undefined,
        encounterId: encounter.id,
      }),
      hubClinicalApi.listVaccinations(clinicId, encounter.pet_id ?? undefined),
      hubClinicalApi.listDewormings(clinicId, {
        petId: encounter.pet_id ?? undefined,
        encounterId: encounter.id,
      }),
    ])
      .then(([medRes, vaxRes, dewRes]) => {
        if (cancelled) return;
        setMeds(medRes.administrations ?? []);
        setVax(vaxRes.vaccinations ?? []);
        setDewormings(dewRes.dewormings ?? []);
      })
      .catch(() => {
        if (cancelled) return;
        setMeds([]);
        setVax([]);
        setDewormings([]);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, encounter.id, encounter.pet_id, refreshKey, localKey]);

  const reverse = (kind: 'vaccination' | 'deworming', id: string, label: string) => {
    showConfirm(
      `Estornar «${label}»? Por segurança sanitária, o medicamento NÃO retorna automaticamente ao estoque vendável (estorno registrado como aplicado/consumido). Se a cobrança já foi faturada, estorne antes no Financeiro.`,
      () => {
        const call =
          kind === 'vaccination'
            ? hubClinicalApi.reverseVaccination(clinicId, id, { stock_disposition: 'applied' })
            : hubClinicalApi.reverseDeworming(clinicId, id, { stock_disposition: 'applied' });
        void call
          .then((res) => {
            showSuccess(
              res.stock_restored
                ? 'Aplicação estornada; estoque reposto (erro de lançamento).'
                : 'Aplicação estornada (sem retorno ao estoque vendável).',
            );
            setLocalKey((k) => k + 1);
            onReversed?.();
          })
          .catch((e: unknown) => {
            showError((e as Error)?.message || 'Erro ao estornar aplicação');
          });
      },
      'Estornar aplicação',
    );
  };

  const rows = useMemo(() => {
    const out: HubCwsRegistryRow[] = [];

    for (const it of meds) {
      const meta = [
        it.medication_name || null,
        [it.dose, it.use_route].filter(Boolean).join(' · ') || null,
        it.batch_number ? `lote ${it.batch_number}` : null,
        it.hub_inventory_item_id && it.quantity != null && it.quantity !== 1
          ? `qtd. ${it.quantity}`
          : null,
        formatMoneyBrl(it.service_price) || null,
      ]
        .filter(Boolean)
        .join(' · ');
      out.push({
        id: `med-${it.id}`,
        category: 'Medicação',
        title: it.service_name || it.medication_name || 'Medicação na consulta',
        meta: meta || undefined,
        when: formatWhen(it.administered_at),
      });
    }

    const vacRows = vax.filter((v) => v.source !== 'external' && v.hub_encounter_id === encounter.id);
    for (const v of vacRows) {
      const meta = [
        v.batch_number ? `lote ${v.batch_number}` : null,
        formatMoneyBrl(v.price) || null,
        v.next_dose_at ? `próxima ${v.next_dose_at.slice(0, 10)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      out.push({
        id: `vax-${v.id}`,
        category: 'Vacina',
        title: v.vaccine_name,
        meta: meta || undefined,
        when: v.administered_at ? v.administered_at.slice(0, 10) : undefined,
        action: readOnly
          ? undefined
          : {
              label: 'Estornar',
              title: 'Estorna a aplicação e devolve o item ao estoque',
              onClick: () => reverse('vaccination', v.id, v.vaccine_name),
            },
      });
    }

    for (const d of dewormings.filter((x) => x.source !== 'external')) {
      const meta = [
        d.batch_number ? `lote ${d.batch_number}` : null,
        formatMoneyBrl(d.price) || null,
        d.next_dose_at ? `próxima ${d.next_dose_at.slice(0, 10)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      out.push({
        id: `dew-${d.id}`,
        category: 'Vermifugação',
        title: d.product_name,
        meta: meta || undefined,
        when: d.administered_at ? d.administered_at.slice(0, 10) : undefined,
        action: readOnly
          ? undefined
          : {
              label: 'Estornar',
              title: 'Estorna a aplicação e devolve o item ao estoque',
              onClick: () => reverse('deworming', d.id, d.product_name),
            },
      });
    }

    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meds, vax, dewormings, encounter.id, readOnly]);

  useCwsSectionContentReport('sec-aplicado', rows.length > 0);

  return (
    <HubCwsGroupedRegistry
      title="Registrado neste atendimento"
      emptyLabel="Nada aplicado neste atendimento ainda."
      rows={rows}
    />
  );
}
