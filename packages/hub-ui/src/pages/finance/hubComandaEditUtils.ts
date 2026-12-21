import type { HubComandaDetailResponse, HubComandaEditScopes } from '../../api/hubComandaApi';
import type { HubFinanceDayBoardItem } from '../../api/hubFinancialApi';
import { ymdSaoPaulo } from '../../utils/ymdSaoPaulo';

const BALANCE_EPSILON = 0.009;

export type ComandaCheckoutCTA =
  | { kind: 'none' }
  | {
      kind: 'checkout_drawer';
      label: 'Cobrar' | 'Faturar itens' | 'Encerrar (cobertura)' | 'Receber saldo';
    }
  | { kind: 'receivable_drawer'; label: 'Registrar pagamento' | 'Ver cobrança' };

export type ComandaCheckoutCTAInput = Pick<
  HubComandaDetailResponse,
  'open_item_ids' | 'active_receivable_ids' | 'balance_due' | 'edit_scopes'
>;

export type ComandaFinanceHandoffInput = Pick<
  HubComandaDetailResponse,
  'open_item_ids' | 'active_receivable_ids' | 'balance_due'
> & { finance_handoff_at?: string | null };

/** Exibe "Enviar ao financeiro" quando há itens em aberto ou saldo pendente (incl. parcial). */
export function canSendToFinanceiroHandoff(comanda: ComandaFinanceHandoffInput): boolean {
  if (comanda.finance_handoff_at) return false;
  const openCount = comanda.open_item_ids?.length ?? 0;
  const balanceDue = Number(comanda.balance_due ?? 0);
  return openCount > 0 || balanceDue > BALANCE_EPSILON;
}

/** Mensagem de confirmação conforme o estado da comanda. */
export function resolveSendToFinanceiroConfirmMessage(comanda: ComandaFinanceHandoffInput): string {
  const openCount = comanda.open_item_ids?.length ?? 0;
  const hasActiveRec = (comanda.active_receivable_ids?.length ?? 0) > 0;
  const balanceDue = Number(comanda.balance_due ?? 0);

  if (openCount === 0 && hasActiveRec && balanceDue > BALANCE_EPSILON) {
    return 'Enviar saldo restante ao financeiro? O recebível parcial ficará pendente para cobrança.';
  }
  return 'Enviar comanda ao financeiro? Os itens ficarão como recebíveis pendentes.';
}

/** Define o CTA principal de cobrança na ficha da comanda (caixa vs financeiro). */
export function resolveComandaCheckoutCTA(
  mode: 'caixa' | 'financeiro',
  comanda: ComandaCheckoutCTAInput,
): ComandaCheckoutCTA {
  const balanceDue = Number(comanda.balance_due ?? 0);
  const openItemIds = comanda.open_item_ids ?? [];
  const activeReceivableIds = comanda.active_receivable_ids ?? [];
  const scopes = comanda.edit_scopes;

  if (mode === 'caixa') {
    const handedOffUnpaid =
      scopes?.locked_reason === 'finance_handoff' && balanceDue > BALANCE_EPSILON;
    if (scopes && !scopes.caixa && !handedOffUnpaid) return { kind: 'none' };
    // Pacote/desconto zera o saldo, mas ainda há itens abertos → encerrar cobertura no checkout.
    if (openItemIds.length > 0 && balanceDue <= BALANCE_EPSILON) {
      return { kind: 'checkout_drawer', label: 'Encerrar (cobertura)' };
    }
    if (balanceDue <= BALANCE_EPSILON) return { kind: 'none' };
    return { kind: 'checkout_drawer', label: 'Cobrar' };
  }

  // Itens ainda não faturados (ex.: adicional B&T após o banho já ter virado recebível)
  // ou saldo misto (abertos + títulos) → drawer de settle unificado («Receber saldo»).
  if (openItemIds.length > 0) {
    if (scopes && !scopes.financeiro && !scopes.extras) return { kind: 'none' };
    if (balanceDue <= BALANCE_EPSILON) {
      return { kind: 'checkout_drawer', label: 'Encerrar (cobertura)' };
    }
    if (activeReceivableIds.length > 0) {
      return { kind: 'checkout_drawer', label: 'Cobrar' };
    }
    return { kind: 'checkout_drawer', label: 'Cobrar' };
  }

  // Só residual de títulos: também usa o drawer de settle (não o painel de um título).
  if (activeReceivableIds.length > 0) {
    if (balanceDue > BALANCE_EPSILON && scopes?.financeiro !== false) {
      return { kind: 'checkout_drawer', label: 'Cobrar' };
    }
    // Sem saldo: abrir painel do recebível para consulta/estorno.
    return { kind: 'receivable_drawer', label: 'Ver cobrança' };
  }

  if (scopes && !scopes.financeiro) return { kind: 'none' };

  return { kind: 'none' };
}

/** Label do botão de checkout no day board (por linha). */
export function resolveDayBoardCheckoutLabel(
  mode: 'caixa' | 'financeiro',
  item: HubFinanceDayBoardItem,
): string | null {
  const canCheckout =
    mode === 'caixa' ? canCaixaCheckoutDayBoardItem(item) : canFinanceiroCheckoutDayBoardItem(item);
  if (!canCheckout) return null;

  if (mode === 'caixa') return 'Receber';

  const { billing } = item;
  // Saldo da comanda (abertos + residual) com recebível já existente — inclusive recebível `paid`
  // com itens adicionais ainda não faturados — usa o settle unificado.
  if (
    billing.comanda_id &&
    billing.has_receivable &&
    Number(billing.comanda_balance_due ?? 0) > 0.009
  ) {
    return 'Receber saldo';
  }
  // Com comanda + recebível pendente/parcial: cobrar saldo (settle = recebe + fatura itens abertos juntos).
  if (
    billing.comanda_id &&
    billing.has_receivable &&
    (billing.receivable_status === 'pending' || billing.receivable_status === 'partially_paid')
  ) {
    return 'Receber saldo';
  }
  // Recebível direto (sem comanda) continua sendo "Registrar pagamento".
  if (
    !billing.comanda_id &&
    billing.has_receivable &&
    (billing.receivable_status === 'pending' || billing.receivable_status === 'partially_paid')
  ) {
    return 'Registrar pagamento';
  }
  // Sem comanda não há o que faturar pela UI de comanda — só pagamento de recebível direto.
  if (!billing.comanda_id) return null;
  if (!billing.has_receivable) return 'Faturar itens';
  return null;
}

/** Espelha `isOperationalCompleteForComanda` no backend. */
export function isOriginOperationallyComplete(originType: string, operationalStatus: string): boolean {
  switch (originType) {
    case 'appointment':
      // `paid` é financeiro — operação só conclui em `done`.
      return operationalStatus === 'done';
    case 'grooming_session':
      return operationalStatus === 'closed';
    case 'encounter':
      return operationalStatus === 'completed';
    case 'boarding_reservation':
      return operationalStatus === 'checked_out';
    case 'hospitalization':
      return (
        operationalStatus === 'discharged' ||
        operationalStatus === 'death' ||
        operationalStatus === 'transferred'
      );
    case 'quote':
    case 'manual':
      return true;
    default:
      return true;
  }
}

/** Comanda quitada e serviço concluído — espelha `paid_and_complete` no day board (recebível pago + origem concluída). */
export function isDayBoardPaidAndComplete(item: HubFinanceDayBoardItem): boolean {
  const { billing } = item;
  if (billing.receivable_status !== 'paid') return false;
  return isOriginOperationallyComplete(item.origin_type, item.operational_status);
}

export function canCaixaEditDayBoardItem(item: HubFinanceDayBoardItem): boolean {
  const { billing } = item;
  if (!billing.comanda_id || billing.comanda_status !== 'aberta') return false;
  if (billing.finance_handoff_at) return false;
  if (isDayBoardPaidAndComplete(item)) return false;
  return true;
}

export function canCaixaCheckoutDayBoardItem(item: HubFinanceDayBoardItem): boolean {
  if (!canCaixaEditDayBoardItem(item)) return false;
  const { billing } = item;
  if (billing.has_receivable && billing.receivable_status === 'paid') return false;
  return true;
}

function comandaOpenItemCount(comanda: Record<string, unknown>): number {
  return Array.isArray(comanda.open_item_ids) ? comanda.open_item_ids.length : 0;
}

function comandaChargeableBalance(comanda: Record<string, unknown>): number | null {
  if (comanda.balance_due != null && comanda.balance_due !== '') {
    const balance = Number(comanda.balance_due);
    return Number.isFinite(balance) ? balance : 0;
  }
  const total = Number(comanda.total_amount ?? 0);
  const paid = Number(comanda.paid_total ?? 0);
  if (!Number.isFinite(total) || !Number.isFinite(paid)) return null;
  return total - paid;
}

export function canCaixaEditOpenComanda(comanda: Record<string, unknown>): boolean {
  const scopes = comanda.edit_scopes as HubComandaEditScopes | undefined;
  if (scopes) {
    if (!scopes.caixa) return false;
  } else {
    if (String(comanda.status ?? '') !== 'aberta') return false;
    if (comanda.finance_handoff_at) return false;
  }
  // Saldo zerado: só permanece editável para encerrar cobertura (itens ainda abertos).
  const balance = comandaChargeableBalance(comanda);
  if (balance != null && balance <= BALANCE_EPSILON) {
    return comandaOpenItemCount(comanda) > 0;
  }
  if (!scopes) {
    const total = Number(comanda.total_amount ?? 0);
    const paid = Number(comanda.paid_total ?? 0);
    if (total > 0 && paid >= total - 0.02) return false;
  }
  return true;
}

/** Pendência cobrável do caixa: editável e com saldo a receber. */
export function isCaixaChargeablePendingComanda(comanda: Record<string, unknown>): boolean {
  if (String(comanda.status ?? 'aberta') !== 'aberta') return false;
  if (comanda.finance_handoff_at) return false;
  if (!canCaixaEditOpenComanda(comanda)) return false;
  const balance = comandaChargeableBalance(comanda);
  return balance != null && balance > BALANCE_EPSILON;
}

/** Item do day board que ainda é ação do caixa — após handoff vai para o Financeiro. */
export function isCaixaOwnedDayBoardItem(item: HubFinanceDayBoardItem): boolean {
  return !item.billing.finance_handoff_at;
}

function openedYmdSaoPaulo(openedAt: unknown): string | null {
  if (openedAt == null || openedAt === '') return null;
  const raw = String(openedAt);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return ymdSaoPaulo(parsed);
}

/** Comanda cobrável do caixa fora do painel do dia (carryover ou origem de outro recorte). */
export function isCaixaCarryoverPendingComanda(
  comanda: Record<string, unknown>,
  todayYmd: string,
  opts?: { dayBoardComandaIds?: ReadonlySet<string> },
): boolean {
  if (!isCaixaChargeablePendingComanda(comanda)) return false;
  const comandaId = comanda.id != null ? String(comanda.id) : '';
  if (opts?.dayBoardComandaIds) {
    return Boolean(comandaId) && !opts.dayBoardComandaIds.has(comandaId);
  }
  const openedYmd = openedYmdSaoPaulo(comanda.opened_at);
  return Boolean(openedYmd && openedYmd < todayYmd);
}

/** Classificação da conferência de carryover (duas filas + executor). */
export type CaixaCarryoverConferenceKind =
  | 'origin_cancelled'
  | 'operational_incomplete'
  | 'needs_executor'
  | 'ready';

export function resolveCaixaCarryoverConferenceKind(
  comanda: Record<string, unknown>,
): CaixaCarryoverConferenceKind {
  if (comanda.handoff_block_code === 'ORIGIN_CANCELLED') return 'origin_cancelled';
  if (comanda.operational_complete === false) return 'operational_incomplete';
  if (comanda.handoff_block_code === 'COMMISSION_EXECUTOR_REQUIRED') return 'needs_executor';
  return 'ready';
}

export function caixaCarryoverConferenceLabel(kind: CaixaCarryoverConferenceKind): string {
  switch (kind) {
    case 'origin_cancelled':
      return 'Atendimento cancelado';
    case 'operational_incomplete':
      return 'Operação incompleta';
    case 'needs_executor':
      return 'Falta executor';
    default:
      return 'Pronta para cobrança';
  }
}

/** Deep link para o módulo operacional da origem (conferência). */
export function resolveComandaOperationalHref(
  comanda: Record<string, unknown>,
  opts?: { markExecution?: boolean },
): string | null {
  const originType = String(comanda.origin_type ?? '');
  const originId = comanda.origin_id ? String(comanda.origin_id) : '';
  if (!originId) {
    if (originType === 'grooming_session') return '/hub/banho-tosa';
    if (originType === 'appointment') return '/hub/appointments';
    if (originType === 'boarding_reservation') return '/hub/hotel-creche';
    if (originType === 'encounter') return '/hub/clinica';
    return null;
  }
  switch (originType) {
    case 'encounter':
      return `/hub/clinica/atendimentos/${originId}`;
    case 'grooming_session':
      return `/hub/banho-tosa?session=${encodeURIComponent(originId)}`;
    case 'appointment': {
      // Agenda escuta appointment_id (+ date) e abre o painel do agendamento.
      const q = new URLSearchParams({ appointment_id: originId });
      const opened = openedYmdSaoPaulo(comanda.opened_at) ?? '';
      const startsRaw = comanda.starts_at ? String(comanda.starts_at) : '';
      const starts = /^\d{4}-\d{2}-\d{2}$/.test(startsRaw)
        ? startsRaw
        : openedYmdSaoPaulo(comanda.starts_at) ?? '';
      const dateYmd = /^\d{4}-\d{2}-\d{2}$/.test(starts)
        ? starts
        : /^\d{4}-\d{2}-\d{2}$/.test(opened)
          ? opened
          : '';
      if (dateYmd) q.set('date', dateYmd);
      if (opts?.markExecution) q.set('mark_execution', '1');
      return `/hub/appointments?${q.toString()}`;
    }
    case 'boarding_reservation':
      return `/hub/hotel-creche?reservation=${encodeURIComponent(originId)}`;
    case 'hospitalization':
      return `/hub/clinica/internacoes/${originId}`;
    default:
      return null;
  }
}

/** Rótulo do botão de deep link operacional (evita setinha sem contexto). */
export function resolveComandaOperationalActionLabel(comanda: Record<string, unknown>): string {
  const originType = String(comanda.origin_type ?? '');
  switch (originType) {
    case 'appointment':
      return 'Abrir na agenda';
    case 'grooming_session':
      return 'Abrir Banho & Tosa';
    case 'boarding_reservation':
      return 'Abrir Hotel & Creche';
    case 'encounter':
    case 'hospitalization':
      return 'Abrir na clínica';
    default:
      return 'Abrir operação';
  }
}

/** Carryover elegível a handoff em lote (pronta + saldo). */
export function canHandoffCarryoverComanda(comanda: Record<string, unknown>): boolean {
  if (!isCaixaChargeablePendingComanda(comanda)) return false;
  if (resolveCaixaCarryoverConferenceKind(comanda) !== 'ready') return false;
  return true;
}

/** Conferência obrigatória: cancelamento ou operação incompleta. */
export function caixaCarryoverNeedsConference(kind: CaixaCarryoverConferenceKind): boolean {
  return kind === 'origin_cancelled' || kind === 'operational_incomplete';
}

export type CaixaCarryoverSummary = {
  total: number;
  ready: number;
  operationalIncomplete: number;
  originCancelled: number;
  needsExecutor: number;
};

export function summarizeCaixaCarryover(
  comandas: Array<Record<string, unknown>>,
): CaixaCarryoverSummary {
  const summary: CaixaCarryoverSummary = {
    total: comandas.length,
    ready: 0,
    operationalIncomplete: 0,
    originCancelled: 0,
    needsExecutor: 0,
  };
  for (const comanda of comandas) {
    const kind = resolveCaixaCarryoverConferenceKind(comanda);
    if (kind === 'ready') summary.ready += 1;
    else if (kind === 'operational_incomplete') summary.operationalIncomplete += 1;
    else if (kind === 'origin_cancelled') summary.originCancelled += 1;
    else if (kind === 'needs_executor') summary.needsExecutor += 1;
  }
  return summary;
}

function carryoverCountLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Resumo compacto do leftover — executor só entra quando a comissão exige. */
export function formatCaixaCarryoverSummary(summary: CaixaCarryoverSummary): string {
  const parts = [carryoverCountLabel(summary.total, 'fora do painel', 'fora do painel')];
  if (summary.ready > 0) {
    parts.push(carryoverCountLabel(summary.ready, 'para cobrar', 'para cobrar'));
  }
  if (summary.operationalIncomplete > 0) {
    parts.push(
      carryoverCountLabel(summary.operationalIncomplete, 'operação incompleta', 'operações incompletas'),
    );
  }
  if (summary.originCancelled > 0) {
    parts.push(carryoverCountLabel(summary.originCancelled, 'cancelado', 'cancelados'));
  }
  if (summary.needsExecutor > 0) {
    parts.push(carryoverCountLabel(summary.needsExecutor, 'falta executor', 'sem executor'));
  }
  return parts.join(' · ');
}

export function formatCaixaCarryoverHint(summary: CaixaCarryoverSummary): string {
  const parts: string[] = [];
  if (summary.ready + summary.needsExecutor > 0) {
    parts.push('Pode cobrar agora.');
  }
  if (summary.operationalIncomplete + summary.originCancelled > 0) {
    parts.push('Operação incompleta e cancelamento pedem conferência.');
  }
  if (summary.needsExecutor > 0) {
    parts.push('Enviar ao financeiro espera quem executou o serviço.');
  } else if (summary.ready > 0) {
    parts.push('As prontas podem ir ao financeiro.');
  }
  return parts.join(' ') || 'Confira estas comandas.';
}

export function caixaCarryoverSortRank(comanda: Record<string, unknown>): number {
  const kind = resolveCaixaCarryoverConferenceKind(comanda);
  if (kind === 'origin_cancelled') return 0;
  if (kind === 'operational_incomplete') return 1;
  if (kind === 'ready') return 2;
  return 3;
}

export function sortCaixaCarryoverComandas(
  comandas: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return [...comandas].sort((a, b) => caixaCarryoverSortRank(a) - caixaCarryoverSortRank(b));
}

export function isDayBoardViewOnly(item: HubFinanceDayBoardItem): boolean {
  return isDayBoardPaidAndComplete(item);
}

export function canFinanceiroEditDayBoardItem(item: HubFinanceDayBoardItem): boolean {
  const { billing } = item;
  if (!billing.comanda_id || billing.comanda_status !== 'aberta') return false;
  if (isDayBoardPaidAndComplete(item)) return false;
  return true;
}

export function canFinanceiroCheckoutDayBoardItem(item: HubFinanceDayBoardItem): boolean {
  const { billing } = item;
  if (billing.receivable_status === 'paid' && Number(billing.unbilled_amount ?? 0) <= 0.009) {
    return false;
  }
  // Saldo da comanda (abertos + residual) habilita «Receber saldo».
  if (billing.comanda_id && Number(billing.comanda_balance_due ?? 0) > 0.009) {
    return true;
  }
  // Recebível direto (ex.: grooming_session com comanda_id null) — cobrança sem editar comanda.
  if (
    billing.active_receivable_id &&
    (billing.receivable_status === 'pending' || billing.receivable_status === 'partially_paid')
  ) {
    return true;
  }
  if (!canFinanceiroEditDayBoardItem(item)) return false;
  return true;
}

export function canFinanceiroEditOpenComanda(comanda: Record<string, unknown>): boolean {
  const scopes = comanda.edit_scopes as HubComandaEditScopes | undefined;
  if (scopes) return scopes.financeiro;
  if (String(comanda.status ?? '') !== 'aberta') return false;
  const total = Number(comanda.total_amount ?? 0);
  const paid = Number(comanda.paid_total ?? 0);
  if (total > 0 && paid >= total - 0.02) return false;
  return true;
}
