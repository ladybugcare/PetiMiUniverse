import { hubComandaApi } from '../../api/hubComandaApi';
import { hubRecebeApi, type HubRecebeIntent } from '../../api/hubRecebeApi';

export type RecebeLinkCustomer = {
  name?: string;
  email?: string;
  phone_number?: string;
};

export type EnsureRecebeComandaLinkInput = {
  clinicId: string;
  comandaId: string;
  receivableIds?: string[] | null;
  description?: string;
  guardianId?: string | null;
  customer?: RecebeLinkCustomer;
  /** YYYY-MM-DD — default: hoje (America/Sao_Paulo via offset local). */
  dueDate?: string;
  /** Força novo checkout InfinitePay (ex.: atualizar descritivo/itens). */
  forceNew?: boolean;
};

export type EnsureRecebeComandaLinkResult = {
  intent: HubRecebeIntent;
  checkout_url: string;
  reused: boolean;
  receivable_ids: string[];
  handed_off: boolean;
};

export type EnsureRecebeBundleLinkInput = {
  clinicId: string;
  bundleId: string;
  receivableIds: string[];
  description?: string;
  guardianId?: string | null;
  customer?: RecebeLinkCustomer;
  forceNew?: boolean;
};

function ymdLocalToday(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Status do add-on pronto para gerar links InfinitePay. */
export async function isRecebeConfigured(clinicId: string): Promise<boolean> {
  const status = await hubRecebeApi.getStatus(clinicId);
  return status.addon.product_status === 'active_configured';
}

/**
 * Garante recebível (leave_pending se preciso) e cria/reutiliza intent Recebe para comanda.
 */
export async function ensureRecebeComandaLink(
  input: EnsureRecebeComandaLinkInput,
): Promise<EnsureRecebeComandaLinkResult> {
  const {
    clinicId,
    comandaId,
    description,
    guardianId,
    customer,
    dueDate = ymdLocalToday(),
  } = input;

  let receivableIds = (input.receivableIds ?? []).filter(Boolean);
  let handedOff = false;

  if (!receivableIds.length) {
    const checkout = await hubComandaApi.checkout(comandaId, {
      clinic_id: clinicId,
      grouping: 'all',
      action: 'leave_pending',
      due_date: dueDate,
    });
    receivableIds = (checkout.receivable_ids ?? []).filter(Boolean);
    handedOff = true;
  }

  if (!receivableIds.length) {
    throw new Error(
      'Não foi possível obter um recebível para gerar o link. Confira se a comanda tem itens cobráveis.',
    );
  }

  const res = await hubRecebeApi.createIntent({
    clinic_id: clinicId,
    source_type: 'comanda',
    source_id: comandaId,
    receivable_ids: receivableIds,
    description:
      description ?? `Cobrança comanda ${String(comandaId).slice(0, 8).toUpperCase()}`,
    guardian_id: guardianId,
    customer,
    force_new: input.forceNew === true,
  });

  const checkoutUrl = res.intent.checkout_url;
  if (!checkoutUrl) {
    throw new Error('Link gerado sem URL de checkout — tente novamente em instantes.');
  }

  return {
    intent: res.intent,
    checkout_url: checkoutUrl,
    reused: Boolean(res.reused),
    receivable_ids: receivableIds,
    handed_off: handedOff,
  };
}

/** Cria/reutiliza intent para lote (já exige receivable_ids). */
export async function ensureRecebeBundleLink(
  input: EnsureRecebeBundleLinkInput,
): Promise<Omit<EnsureRecebeComandaLinkResult, 'handed_off'> & { handed_off: false }> {
  const receivableIds = (input.receivableIds ?? []).filter(Boolean);
  if (!receivableIds.length) {
    throw new Error('Lote sem recebíveis — não é possível gerar o link.');
  }

  const res = await hubRecebeApi.createIntent({
    clinic_id: input.clinicId,
    source_type: 'charge_bundle',
    source_id: input.bundleId,
    receivable_ids: receivableIds,
    description: input.description ?? `Cobrança lote ${String(input.bundleId).slice(0, 8).toUpperCase()}`,
    guardian_id: input.guardianId,
    customer: input.customer,
    force_new: input.forceNew === true,
  });

  const checkoutUrl = res.intent.checkout_url;
  if (!checkoutUrl) {
    throw new Error('Link gerado sem URL de checkout — tente novamente em instantes.');
  }

  return {
    intent: res.intent,
    checkout_url: checkoutUrl,
    reused: Boolean(res.reused),
    receivable_ids: receivableIds,
    handed_off: false,
  };
}
