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
  provider?: 'infinitepay' | 'mercadopago';
  saleDate?: string | null;
  saleDateReason?: string | null;
  grouping?: 'all' | 'by_pet';
  tutorItemsGroupIndex?: number | null;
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
  provider?: 'infinitepay' | 'mercadopago';
};

function ymdLocalToday(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function eligibleCheckoutProviders(
  status: Awaited<ReturnType<typeof hubRecebeApi.getStatus>>,
): Array<'infinitepay' | 'mercadopago'> {
  if (Array.isArray(status.checkout?.eligible_providers)) {
    return status.checkout.eligible_providers;
  }
  // Campo ausente: fallback legado só para InfinitePay já configurada.
  return status.addon.product_status === 'active_configured' && status.config?.status === 'ready'
    ? ['infinitepay']
    : [];
}

/** Status do add-on pronto para gerar links de checkout. */
export async function isRecebeConfigured(clinicId: string): Promise<boolean> {
  const status = await hubRecebeApi.getStatus(clinicId);
  return eligibleCheckoutProviders(status).length > 0;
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

  const prepared = await hubRecebeApi.prepareComandaReceivables(comandaId, {
    clinic_id: clinicId,
    sale_date: input.saleDate ?? null,
    sale_date_reason: input.saleDateReason ?? null,
    due_date: dueDate,
    grouping: input.grouping ?? 'all',
    tutor_items_group_index: input.tutorItemsGroupIndex ?? null,
    force_new: input.forceNew === true,
  });
  const receivableIds = (prepared.receivable_ids ?? []).filter(Boolean);
  const handedOff = prepared.billed;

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
    provider: input.provider,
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
    provider: input.provider,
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
