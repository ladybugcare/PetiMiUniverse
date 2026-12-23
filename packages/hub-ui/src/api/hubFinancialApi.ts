import { apiRequest, getApiBaseUrl, getSupabase } from '@petimi/web-core';

const base = '/api/hub/finance';

/** Disparado após abrir/fechar sessão de caixa — o shell atualiza badge/guard. */
export const HUB_CASH_SESSION_UPDATED_EVENT = 'petimi:hub-cash-session-updated';

export function notifyHubCashSessionUpdated(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(HUB_CASH_SESSION_UPDATED_EVENT));
}

export type HubFinanceUnbilledSourceType =
  | 'grooming_session'
  | 'encounter'
  | 'quote'
  | 'appointment'
  | 'boarding_reservation'
  | 'hospitalization';
export type HubFinanceReceivableSourceType =
  | Exclude<HubFinanceUnbilledSourceType, 'hospitalization'>
  | 'manual';

export type HubFinanceUnbilledItem = {
  source_type: HubFinanceUnbilledSourceType;
  source_id: string;
  origin_label: string;
  completed_at: string | null;
  unit_id: string | null;
  guardian: { id: string; full_name: string } | null;
  pet: { id: string; name: string } | null;
  staff: { id: string; full_name: string } | null;
  estimated_amount: number;
  operational_status: string;
  /** Presente em `hospitalization`: origem real da comanda. */
  billing_origin_type?: 'encounter' | 'appointment' | null;
  billing_origin_id?: string | null;
};

export type HubStockReturnStatus = 'pending' | 'partial' | 'returned' | 'unsellable' | 'mixed' | null;

/** Linha de serviço para marcar execução (gate de comissão). */
export type HubServiceExecutionLine = {
  id: string;
  appointment_id: string;
  hub_service_type_id: string | null;
  name: string;
  service_group: string | null;
  executed_at: string | null;
  executed_by_staff_id: string | null;
  commission_requires_executor: boolean;
  /** Responsável do agendamento — sugestão de executor. */
  suggested_staff_id?: string | null;
};

export type HubFinanceDayBoardBilling = {
  comanda_id: string | null;
  comanda_status: string | null;
  has_receivable: boolean;
  receivable_status: 'pending' | 'partially_paid' | 'paid' | 'cancelled' | 'refunded' | null;
  finance_handoff_at?: string | null;
  active_receivable_id?: string | null;
  due_date?: string | null;
  /** Saldo a receber do recebível ativo (final − pago líquido), não o bruto da venda. */
  receivable_amount?: number | null;
  /** Saldo a cobrar da comanda (itens abertos + residual de títulos). */
  comanda_balance_due?: number | null;
  /** Itens da comanda ainda não faturados. */
  unbilled_amount?: number | null;
  /** Soma dos saldos de todos os títulos da comanda. */
  receivables_outstanding?: number | null;
  stock_return_status?: HubStockReturnStatus;
};

export type HubFinanceDayBoardItem = {
  origin_type: string;
  origin_id: string;
  origin_label: string;
  service_group?: string | null;
  starts_at: string | null;
  guardian_id: string | null;
  guardian: { id: string; full_name: string } | null;
  pet_id: string | null;
  pet: { id: string; name: string } | null;
  operational_status: string;
  estimated_amount: number;
  services: Array<{ name: string; amount: number; kind?: 'service' | 'product' | 'fee' | null }>;
  billing: HubFinanceDayBoardBilling;
  has_package_balance?: boolean;
  coverage_kind?: 'none' | 'package' | 'series_invoice' | 'series_pending';
  series_invoice_comanda_id?: string | null;
  /** Presente em `hospitalization`: origem real da comanda. */
  billing_origin_type?: 'encounter' | 'appointment' | null;
  billing_origin_id?: string | null;
  /** Vínculos de agenda (appointments) para rótulo informativo de visita. */
  parent_appointment_id?: string | null;
  visit_group_id?: string | null;
  appointment_kind?: string | null;
};

export type HubFinanceReceivable = {
  id: string;
  clinic_id: string;
  unit_id: string | null;
  guardian_id: string | null;
  guardian?: { id: string; full_name: string } | null;
  comanda_id?: string | null;
  parent_receivable_id?: string | null;
  header_discount_applied?: number | null;
  source_type: string;
  source_id: string;
  original_amount: number;
  final_amount: number;
  /** Snapshot do líquido na finalização (quando preenchido). */
  net_amount_at_sale?: number | null;
  /** Acumulado comercial já devolvido. */
  returned_amount?: number;
  /** Soma de payments status=posted (quando a listagem enriquece). */
  posted_amount?: number;
  /** Reembolsos de linha já liquidados (payment_id null). */
  line_refunds_amount?: number;
  /** Pago líquido efetivo (= posted − line refunds). */
  paid_amount?: number;
  /** Saldo a receber (= final − pago líquido efetivo). */
  balance_amount?: number;
  currency: string;
  status: string;
  due_date?: string | null;
  notes?: string | null;
  created_at: string;
  lines?: Array<{
    id: string;
    line_kind: string;
    comanda_item_id?: string | null;
    source_line_id?: string | null;
    description: string;
    quantity: number;
    unit_sale_amount: number;
    line_total: number;
    hub_service_type_id?: string | null;
    hub_inventory_item_id?: string | null;
    hub_inventory_lot_id?: string | null;
    pet_id?: string | null;
    pet?: { name: string } | null;
    service_type?: { id: string; name: string; code?: string; service_group?: string } | null;
    inventory_item?: { id: string; name: string; store_sku?: string | null } | null;
    inventory_lot?: { id: string; lot_code?: string | null; expiry_date?: string | null } | null;
  }>;
};

export type HubCardMachineFeeTier = {
  min_installments: number;
  max_installments: number;
  rate_percent: number;
};

export type HubCardMachineFees = {
  debit_card: HubCardMachineFeeTier[];
  credit_card: HubCardMachineFeeTier[];
};

export type HubPaymentMethodSettings = {
  accepted_payment_methods: HubPaymentMethod[];
  card_machine_fees: HubCardMachineFees;
};

export type HubFinancePayment = {
  id: string;
  clinic_id: string;
  receivable_id: string;
  cash_session_id?: string | null;
  /** Presente quando o detalhe do recebível traz join da sessão. */
  cash_session_status?: 'open' | 'closed' | null;
  amount: number;
  payment_method: HubPaymentMethod;
  installments?: number;
  payment_date: string;
  notes?: string | null;
  created_by_user_id?: string | null;
  created_at?: string;
  status?: 'posted' | 'reversed';
  posting_kind?: 'operational' | 'historical_correction';
  reversal_mode?: 'payment_reversal' | 'refund' | null;
  reversal_reason?: string | null;
  correction_reason?: string | null;
  effective_payment_date?: string | null;
  card_fee_rate_percent?: number | null;
  card_fee_amount?: number | null;
  net_amount?: number | null;
  /** G-04: mesma transação real pode cobrir N alocações. */
  payment_transaction_id?: string | null;
};

export type HubFinancePaymentListItem = {
  id: string;
  amount: number;
  payment_method: string;
  installments: number;
  payment_date: string;
  notes: string | null;
  cash_session_status: 'open' | 'closed' | null;
  status?: 'posted' | 'reversed';
  /** payment = lançamento; line_refund = devolução parcial de produto. */
  list_kind?: 'payment' | 'line_refund';
  /** partial = devolução parcial sem estorno integral do lançamento. */
  settlement?: 'full' | 'partial';
  /** Soma de refunds de linha já liquidados no recebível. */
  line_refunds_amount?: number;
  /** G-04: mesma transação real (cartão/Recebe) pode cobrir N alocações. */
  payment_transaction_id?: string | null;
  settlement_id?: string | null;
  receivable: {
    id: string;
    status: string;
    final_amount: number;
    returned_amount?: number;
    source_type: string;
    comanda_id: string | null;
    guardian_name: string | null;
  } | null;
};

export type HubFinanceAdjustment = {
  id: string;
  adjustment_type: string;
  amount: number;
  reason?: string | null;
  created_by_user_id?: string | null;
  created_at: string;
};

export type HubProductReturnEvent = {
  id: string;
  receivable_line_id: string;
  item_id: string;
  lot_id?: string | null;
  qty: number;
  condition: 'sellable' | 'unsellable';
  reason?: string | null;
  created_by?: string | null;
  created_at?: string;
};

export type HubFinanceReceivableDetail = HubFinanceReceivable & {
  guardian?: { id: string; full_name: string; phone?: string | null; email?: string | null } | null;
  unit?: { id: string; name?: string | null; nickname?: string | null } | null;
  source?: Record<string, unknown> | null;
  payments?: HubFinancePayment[];
  adjustments?: HubFinanceAdjustment[];
  product_returns?: HubProductReturnEvent[];
  stock_return_status?: HubStockReturnStatus;
  /** Pago líquido efetivo (posted − refunds de linha). */
  paid_amount?: number;
  /** Soma bruta dos payments posted. */
  posted_amount?: number;
  /** Refunds de linha já liquidados (payment_id null). */
  line_refunds_amount?: number;
  balance_amount?: number;
};

export type HubChargeBundleStatus = 'open' | 'partially_paid' | 'paid' | 'cancelled';

export type HubChargeBundleItem = {
  receivable_id: string;
  sort_order: number;
  title: string;
  balance_amount: number;
  final_amount: number;
  due_date: string | null;
  status: string;
  pet_names: string[];
  pet_ids?: string[];
};

export type HubChargeBundle = {
  id: string;
  clinic_id: string;
  guardian_id: string;
  unit_id: string | null;
  due_date: string | null;
  public_token: string;
  notes: string | null;
  status: HubChargeBundleStatus;
  total_amount: number;
  balance_due?: number;
  paid_amount?: number;
  created_at: string;
  sent_at?: string | null;
  cancelled_at?: string | null;
  guardian?: { id: string; full_name: string; phone?: string | null; email?: string | null } | null;
  unit?: { id: string; name?: string | null; nickname?: string | null } | null;
  items?: HubChargeBundleItem[];
};

export type HubPublicChargeBundleResponse = {
  bundle: {
    id: string;
    due_date: string | null;
    total_amount: number;
    balance_due: number;
    paid_amount?: number;
    notes?: string | null;
    clinic?: {
      name: string | null;
      photo_url?: string | null;
      phone?: string | null;
      address?: string | null;
      city?: string | null;
      state?: string | null;
    } | null;
    guardian?: { full_name?: string; phone?: string | null; email?: string | null } | null;
    items: HubChargeBundleItem[];
  };
  /** Checkout Petmi Recebe — não substitui o resumo público. */
  payment_checkout_url?: string | null;
  payment_provider?: 'infinitepay' | 'mercadopago' | null;
};

export type HubFinanceDashboardSummary = {
  period: { from: string; to: string };
  pending_billing_count: number;
  receivables_pending_count?: number;
  receivables_open_count: number;
  receivables_outstanding: number;
  payments_total_period: number;
  expenses_total_period: number;
  /** Soma de contas a pagar pendentes já confirmadas (custo interno ainda não liquidado). */
  payables_outstanding?: number;
  payables_pending_count?: number;
  payables_unconfirmed_count?: number;
  payables_estimated_total?: number;
  net_operational_period: number;
  /** Pets distintos com agendamento no período (início do slot dentro do intervalo; exclui cancelados). */
  pets_attended_distinct?: number;
};

export type HubFinanceCashFlowDay = {
  date: string;
  payments_in: number;
  expenses_out: number;
  withdrawals_out: number;
  deposits_in: number;
  net: number;
};

export type HubFinanceExpenseCategory =
  | 'supplies'
  | 'services'
  | 'utilities'
  | 'payroll'
  | 'rent'
  | 'marketing'
  | 'other';

export type HubPaymentMethod =
  | 'pix'
  | 'cash'
  | 'credit_card'
  | 'debit_card'
  | 'transfer'
  | 'payment_link'
  | 'customer_credit';

export type HubFinanceExpense = {
  id: string;
  clinic_id: string;
  unit_id: string;
  amount: number;
  category: HubFinanceExpenseCategory;
  description: string;
  expense_date: string;
  payment_method?: string | null;
  notes?: string | null;
  created_at: string;
};

export type HubFinancePayableCategory =
  | 'professional_fee'
  | HubFinanceExpenseCategory;

export type HubFinancePayableStatus = 'pending' | 'paid' | 'cancelled';

export type HubFinancePayable = {
  id: string;
  clinic_id: string;
  unit_id: string;
  amount: number;
  category: HubFinancePayableCategory;
  description: string;
  notes?: string | null;
  payee_staff_member_id?: string | null;
  payee_supplier_id?: string | null;
  payee_name: string;
  source_type: 'surgery' | 'manual' | 'recurrence';
  source_id?: string | null;
  source_role?: string | null;
  source_label?: string;
  recurrence_detached?: boolean;
  /** false = estimativa ainda sem fatura. Ausente = confirmado. */
  amount_confirmed?: boolean;
  status: HubFinancePayableStatus;
  due_date?: string | null;
  paid_at?: string | null;
  payment_method?: string | null;
  created_at: string;
};

export type HubPayableScheduleFrequency = 'weekly' | 'biweekly' | 'monthly';
export type HubPayableScheduleAmountMode = 'fixed' | 'estimated';
export type HubPayableScheduleStatus = 'active' | 'paused' | 'ended';

export type HubPayableSchedule = {
  id: string;
  clinic_id: string;
  unit_id: string;
  amount: number;
  amount_mode?: HubPayableScheduleAmountMode;
  category: HubFinancePayableCategory;
  description: string;
  notes?: string | null;
  payee_staff_member_id?: string | null;
  payee_supplier_id?: string | null;
  payee_name: string;
  frequency: HubPayableScheduleFrequency;
  anchor_date: string;
  until_date?: string | null;
  status: HubPayableScheduleStatus;
  next_due_date?: string | null;
  created_at: string;
};

export type HubCashSession = {
  id: string;
  clinic_id: string;
  unit_id: string;
  status: string;
  opening_balance?: number;
  opened_at?: string;
  closed_at?: string | null;
  expected_balance?: number | null;
  closing_balance?: number | null;
  difference_amount?: number | null;
  notes?: string | null;
  /** true quando fechado pelo job automático de meia-noite (sem contagem física). */
  auto_closed?: boolean | null;
  opened_by_staff_id?: string | null;
  opened_by_staff?: {
    id: string;
    full_name?: string | null;
    display_name?: string | null;
  } | null;
};

export type HubCashSessionPostCloseAdjustment = {
  id: string;
  cash_session_id: string;
  payment_id?: string | null;
  adjustment_id?: string | null;
  adjustment_type: 'reversal_impact' | 'refund_impact' | 'manual_correction';
  amount: number;
  reason: string;
  effective_date: string;
  created_by_user_id?: string | null;
  created_at: string;
};

/** Campos extras do summary de caixa para histórico (origem/composição). */
export type HubCashPaymentReceivableContext = Partial<HubFinanceReceivable> & {
  comanda_origin_type?: string | null;
  has_product?: boolean;
  has_service?: boolean;
};

export type HubCashSessionSummary = {
  cash_session: HubCashSession;
  payments: Array<HubFinancePayment & { receivable?: HubCashPaymentReceivableContext | null }>;
  /** Todos os pagamentos da sessão (todos os métodos), para histórico. */
  all_payments?: Array<HubFinancePayment & { receivable?: HubCashPaymentReceivableContext | null }>;
  movements: Array<{
    id: string;
    movement_type: 'withdrawal' | 'deposit' | 'opening_adjustment';
    amount: number;
    notes?: string | null;
    created_at: string;
  }>;
  post_close_adjustments?: HubCashSessionPostCloseAdjustment[];
  summary: {
    opening_balance: number;
    cash_payments_total: number;
    cash_payments_from_receivables?: number;
    credit_cash_in_total?: number;
    deposits_total: number;
    withdrawals_total: number;
    expected_balance: number;
    closing_balance?: number | null;
    difference_amount?: number | null;
    snapshot_frozen?: boolean;
    /** Totais por método de pagamento (pix, credit_card, etc.) — informativo, não entra no saldo da gaveta. */
    totals_by_method?: Record<string, number>;
    /** Totais internos de taxa da maquininha (ao vivo; não entram na gaveta). */
    card_gross_total?: number;
    card_fee_total?: number;
    card_net_total?: number;
    card_without_fee_gross_total?: number;
    /**
     * Recebido na unidade no período do turno (opened_at → closed_at|agora).
     * Inclui PIX/cartão (independentes da gaveta). Preferir estes campos no resumo de fechamento.
     */
    shift_window?: { from: string; to: string } | null;
    shift_received_total?: number | null;
    shift_totals_by_method?: Record<string, number> | null;
    shift_by_sector?: Array<{
      service_group: string;
      total: number;
      share_pct: number;
    }> | null;
  };
};

export type HubCommissionBasis = 'percent_of_sale' | 'fixed_per_sale' | 'fixed_per_unit';

export type HubCommissionRule = {
  id: string;
  clinic_id: string;
  hub_service_type_id: string | null;
  hub_inventory_item_id?: string | null;
  /** Alvo por grupo (slug); XOR com tipo/produto. */
  service_group?: string | null;
  basis: HubCommissionBasis;
  rate: number;
  active: boolean;
  notes?: string | null;
  created_at?: string;
  updated_at?: string;
  hub_service_types?:
    | { id: string; name: string; code: string; service_group: string; active: boolean }
    | { id: string; name: string; code: string; service_group: string; active: boolean }[]
    | null;
  hub_inventory_items?:
    | { id: string; name: string; store_sku: string | null; active: boolean }
    | { id: string; name: string; store_sku: string | null; active: boolean }[]
    | null;
};

export type HubCommissionPreviewLine = {
  line_id: string;
  description: string;
  line_total: number;
  hub_service_type_id: string | null;
  hub_inventory_item_id?: string | null;
  basis: string | null;
  rate: number | null;
  commission_amount: number;
};

export type HubCommissionPreviewResponse = {
  receivable_id: string;
  receivable_final_amount: number;
  lines: HubCommissionPreviewLine[];
  total_commission: number;
};

export type HubFinanceRevenueReport = {
  period: { from: string; to: string };
  date_basis?: 'payment_date' | 'created_at' | string;
  kind?: string;
  domain?: string;
  timezone?: string;
  competence?: string;
  total: number;
  /** Taxa estimada da maquininha (informativo; não reduz o total). */
  card_fee_total?: number;
  /** Recebido líquido após taxa estimada (informativo). */
  net_after_fees_total?: number;
  by_method: Record<string, number>;
  notes?: string;
};

export type HubFinanceTicketAverageReport = {
  period: { from: string; to: string };
  kind?: string;
  domain?: string;
  timezone?: string;
  receivables_count: number;
  total: number;
  ticket_average: number | null;
  reliable_snapshot_count?: number;
  legacy_incomplete_count?: number;
  competence?: string;
  formula?: string;
  notes?: string;
};

export type HubFinanceTopServicesReport = {
  period: { from: string; to: string };
  kind?: string;
  domain?: string;
  timezone?: string;
  competence?: string;
  notes?: string;
  items: Array<{ service_id: string; name: string; quantity: number; total: number }>;
};

export type HubFinanceMovementBySectorReport = {
  period: { from: string; to: string };
  competence?: { sales: string; returns: string };
  summary: {
    receivables_count: number;
    lines_count: number;
    total: number;
    groups_count: number;
    returns_commercial?: number;
    unallocated_financial_refunds?: number;
  };
  by_group: Array<{
    service_group: string;
    lines_count: number;
    quantity: number;
    total: number;
    share_pct: number;
  }>;
  by_service: Array<{
    service_group: string;
    service_id: string | null;
    name: string;
    lines_count: number;
    quantity: number;
    total: number;
  }>;
  notes?: string;
};

export type HubFinanceSalesDetailReport = {
  period: { from: string; to: string };
  competence?: { sales: string };
  summary: {
    receivables_count: number;
    lines_count: number;
    quantity: number;
    total: number;
    truncated?: boolean;
  };
  items: Array<{
    line_id: string;
    receivable_id: string;
    sale_date: string | null;
    sold_at: string;
    guardian_id: string | null;
    guardian_name: string | null;
    pet_id: string | null;
    pet_name: string | null;
    description: string;
    line_kind: string | null;
    quantity: number;
    line_total: number;
    status: string;
  }>;
  notes?: string;
};

export type HubFinanceProductSalesReport = {
  period: { from: string; to: string };
  competence?: { sales: string; returns: string };
  mix: { services: number; products: number; other: number; total: number };
  summary: {
    items_count: number;
    quantity: number;
    quantity_sold?: number;
    quantity_returned?: number;
    revenue: number;
    revenue_gross?: number;
    returns_commercial?: number;
    cogs: number;
    margin: number | null;
    margin_pct: number | null;
    margin_complete?: boolean;
    cost_unregistered_revenue?: number;
    unallocated_financial_refunds?: number;
    legacy_snapshot_incomplete_count?: number;
    unassigned_unit_excluded?: boolean;
  };
  items: Array<{
    item_id: string | null;
    name: string;
    item_kind: string | null;
    quantity: number;
    quantity_sold?: number;
    quantity_returned?: number;
    revenue: number;
    revenue_gross?: number;
    returns_commercial?: number;
    cogs: number;
    cogs_recorded?: number;
    cogs_recovered?: number;
    margin: number | null;
    margin_pct: number | null;
    margin_complete?: boolean;
    cost_unregistered_revenue?: number;
  }>;
  notes?: string;
};

export type HubFinanceRevenueSeriesPoint = { key: string; label: string; amount: number };

export type HubFinanceRevenueSeriesReport = {
  period: { from: string; to: string };
  bucket: 'day' | 'week' | 'month';
  points: HubFinanceRevenueSeriesPoint[];
};

export type HubFinanceAgingReport = {
  as_of: string;
  kind?: string;
  domain?: string;
  timezone?: string;
  buckets: Record<string, { count: number; total: number }>;
  notes?: string;
};

export type HubFinanceSalesAdjustmentsReport = {
  period: { from: string; to: string };
  sales: {
    receivables_count: number;
    total_at_sale?: number;
    total: number;
    by_status: Record<
      string,
      { count: number; total_at_sale?: number; final_total?: number; total?: number }
    >;
    cancelled_without_commercial_return?: number;
  };
  adjustments: {
    count: number;
    total: number;
    by_type: Record<string, { count: number; total: number }>;
    items: Array<{
      id: string;
      receivable_id: string;
      adjustment_type: string;
      amount: number;
      reason: string | null;
      created_at: string;
      guardian_name: string | null;
    }>;
    note?: string;
  };
  notes?: string;
};

export type HubAbsentClientsReport = {
  as_of: string;
  days: number;
  cutoff: string;
  unit_id: string | null;
  summary: {
    absent_count: number;
    never_attended_count: number;
    active_guardians_scanned: number;
  };
  items: Array<{
    guardian_id: string;
    full_name: string;
    phone: string | null;
    email: string | null;
    last_activity_at: string | null;
    last_activity_source: 'appointment' | 'receivable' | null;
    days_absent: number | null;
    never_attended: boolean;
  }>;
};

export type HubFinanceCommissionsReport = {
  period: { from: string; to: string };
  estimation?: boolean;
  notes?: string;
  summary: {
    receivables_count: number;
    lines_with_commission: number;
    total_commission: number;
    total_sales: number;
  };
  by_service: Array<{
    service_id: string;
    name: string;
    lines_count: number;
    sales_total: number;
    commission_total: number;
  }>;
  by_product: Array<{
    product_id: string;
    name: string;
    lines_count: number;
    sales_total: number;
    commission_total: number;
  }>;
  by_staff: Array<{
    staff_id: string;
    name: string;
    lines_count: number;
    sales_total: number;
    commission_total: number;
  }>;
  items: Array<{
    receivable_id: string;
    line_id: string;
    description: string;
    service_name: string | null;
    product_name?: string | null;
    staff_name: string | null;
    staff_id?: string | null;
    line_total: number;
    commission_amount: number;
    commission_original_amount?: number;
    commission_adjustment?: number;
    basis: string | null;
    rate: number | null;
  }>;
};

/** Comissões do profissional logado (self-scoped). */
export type HubFinanceMyCommissionsReport = HubFinanceCommissionsReport & {
  staff_id: string;
};

export type HubMyAttendancesReport = {
  period: { from: string; to: string };
  unit_id: string | null;
  staff_id: string;
  summary: {
    appointments_count: number;
    encounters_count: number;
    total_count: number;
  };
  by_appointment_status: Array<{ status: string; count: number }>;
  by_encounter_status: Array<{ status: string; count: number }>;
  by_service: Array<{ service_id: string; name: string; count: number }>;
  items: Array<{
    id: string;
    kind: 'appointment' | 'encounter';
    when_at: string;
    status: string;
    title: string;
    service_name: string | null;
    pet_name: string | null;
    guardian_name: string | null;
  }>;
};

export type HubMyNoShowsReport = {
  period: { from: string; to: string };
  unit_id: string | null;
  staff_id: string;
  summary: {
    total_no_shows: number;
    appointment_no_shows?: number;
    appointment_implied_no_shows: number;
    attended_count: number;
    rate_pct: number;
  };
  items: Array<{
    id: string;
    source: 'appointment';
    kind_label: string;
    when_at: string;
    guardian_name: string | null;
    phone: string | null;
    pet_name: string | null;
    status: string;
  }>;
};

export type HubFinanceTopClientsReport = {
  period: { from: string; to: string };
  kind?: string;
  domain?: string;
  timezone?: string;
  competence?: string;
  notes?: string;
  summary: {
    clients_with_payments: number;
    total_revenue: number;
  };
  items: Array<{
    rank: number;
    guardian_id: string;
    full_name: string;
    phone: string | null;
    payments_count: number;
    total: number;
    share_pct: number;
  }>;
};

export type HubClientCohortsReport = {
  period: { from: string; to: string };
  unit_id: string | null;
  summary: {
    new_clients_count: number;
    recurring_count: number;
    first_purchase_count: number;
  };
  new_clients: Array<{
    guardian_id: string;
    full_name: string;
    phone: string | null;
    email: string | null;
    created_at: string;
    client_status: string | null;
  }>;
  recurring: Array<{
    guardian_id: string;
    full_name: string;
    phone: string | null;
    receivables_count: number;
    total: number;
  }>;
  first_purchase: Array<{
    guardian_id: string;
    full_name: string;
    phone: string | null;
    receivables_count: number;
    total: number;
  }>;
};

export type HubBirthdaysReport = {
  as_of: string;
  days: number;
  until: string;
  summary: { total: number; guardians: number; pets: number };
  items: Array<{
    kind: 'guardian' | 'pet';
    id: string;
    name: string;
    birth_date: string;
    next_birthday: string;
    days_until: number;
    phone: string | null;
    guardian_id: string | null;
    guardian_name: string | null;
    species: string | null;
  }>;
};

export type HubGroomingProductivityReport = {
  period: { from: string; to: string };
  unit_id: string | null;
  summary: {
    closed_sessions: number;
    staff_count: number;
    avg_duration_min: number | null;
  };
  by_staff: Array<{
    staff_id: string | null;
    staff_name: string;
    closed_count: number;
    avg_duration_min: number | null;
  }>;
  by_day: Array<{
    date: string;
    staff_id: string | null;
    staff_name: string;
    closed_count: number;
  }>;
};

export type HubVaccinesDueReport = {
  as_of: string;
  days: number;
  until: string;
  summary: { total: number; overdue: number; upcoming: number };
  items: Array<{
    id: string;
    pet_id: string;
    pet_name: string;
    species: string | null;
    vaccine_name: string;
    administered_at: string;
    next_dose_at: string;
    days_until: number;
    overdue: boolean;
    source: string | null;
    batch_number: string | null;
    guardian_id: string | null;
    guardian_name: string | null;
    phone: string | null;
  }>;
};

export type HubFinancePackagesReport = {
  period: { from: string; to: string };
  expiring_until: string;
  summary: {
    purchased_lines: number;
    sessions_sold: number;
    sessions_redeemed: number;
    active_with_balance: number;
    expiring_soon: number;
  };
  purchased: Array<{
    id: string;
    package_name: string | null;
    service_name: string | null;
    guardian_id: string;
    guardian_name: string | null;
    pet_name: string | null;
    sessions_total: number;
    sessions_remaining: number;
    purchased_at: string | null;
    expires_at: string | null;
  }>;
  active: Array<{
    id: string;
    package_name: string | null;
    service_name: string | null;
    guardian_id: string;
    guardian_name: string | null;
    pet_name: string | null;
    sessions_total: number;
    sessions_remaining: number;
    purchased_at: string | null;
    expires_at: string | null;
  }>;
  expiring: Array<{
    id: string;
    package_name: string | null;
    service_name: string | null;
    guardian_id: string;
    guardian_name: string | null;
    pet_name: string | null;
    sessions_total: number;
    sessions_remaining: number;
    purchased_at: string | null;
    expires_at: string | null;
  }>;
};

export type HubNoShowsReport = {
  period: { from: string; to: string };
  unit_id: string | null;
  summary: {
    total_no_shows: number;
    boarding_no_shows: number;
    /** Faltas explícitas (`status = no_show`) na agenda. */
    appointment_no_shows?: number;
    appointment_implied_no_shows: number;
    attended_count: number;
    rate_pct: number;
  };
  items: Array<{
    id: string;
    source: 'boarding' | 'appointment';
    kind_label: string;
    when_at: string;
    guardian_name: string | null;
    phone: string | null;
    pet_name: string | null;
    status: string;
  }>;
};

export type HubBoardingOccupancySeriesReport = {
  period: { from: string; to: string };
  unit_id: string | null;
  capacity: { hotel_max: number | null; daycare_max: number | null };
  summary: {
    peak_hotel: number;
    peak_daycare: number;
    avg_hotel_pct: number | null;
    avg_daycare_pct: number | null;
    days_count: number;
  };
  days: Array<{
    date: string;
    hotel_current: number;
    hotel_max: number | null;
    hotel_pct: number | null;
    daycare_current: number;
    daycare_max: number | null;
    daycare_pct: number | null;
  }>;
};

export const hubFinancialApi = {
  async getPendingBillingCount(clinicId: string, unitId?: string | null): Promise<number> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (unitId) q.set('unit_id', unitId);
    const res = (await apiRequest(`${base}/pending-billing-count?${q.toString()}`)) as {
      pending_billing_count?: number;
    };
    return Number(res?.pending_billing_count ?? 0);
  },

  async listUnbilledCompleted(clinicId: string, unitId?: string | null): Promise<HubFinanceUnbilledItem[]> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (unitId) q.set('unit_id', unitId);
    const res = (await apiRequest(`${base}/unbilled-completed?${q.toString()}`)) as {
      items?: HubFinanceUnbilledItem[];
    };
    return res.items ?? [];
  },

  async getDayBoard(
    clinicId: string,
    unitId?: string | null,
    date?: string | null,
    opts?: {
      billing_scope?: 'financeiro';
      from?: string | null;
      to?: string | null;
      open?: boolean;
      /** Gestão de cobrança (CADMIN): só recebíveis já pagos; exige período. */
      include_paid?: boolean;
    },
  ): Promise<HubFinanceDayBoardItem[]> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (unitId) q.set('unit_id', unitId);
    if (opts?.open) {
      q.set('open', '1');
      if (opts.from) q.set('from', opts.from);
      if (opts.to) q.set('to', opts.to);
    } else if (opts?.from && opts?.to) {
      q.set('from', opts.from);
      q.set('to', opts.to);
    } else if (date) {
      q.set('date', date);
    }
    if (opts?.billing_scope) q.set('billing_scope', opts.billing_scope);
    if (opts?.include_paid) q.set('include_paid', '1');
    const res = (await apiRequest(`${base}/day-board?${q.toString()}`)) as {
      items?: HubFinanceDayBoardItem[];
    };
    return res.items ?? [];
  },

  async issueSeriesInvoice(body: {
    clinic_id: string;
    series_id: string;
    ref_ymd?: string;
    force?: boolean;
    /** Override absoluto (R$) do desconto de cabeçalho neste mês. */
    discount_amount?: number | null;
  }): Promise<{
    series_invoice_id: string;
    comanda_id: string;
    receivable_id: string | null;
    total_amount: number;
    occurrence_count: number;
    already_issued?: boolean;
  }> {
    return apiRequest(`${base}/series-invoices/issue`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{
      series_invoice_id: string;
      comanda_id: string;
      receivable_id: string | null;
      total_amount: number;
      occurrence_count: number;
      already_issued?: boolean;
    }>;
  },

  async runSeriesInvoiceJob(body?: { clinic_id?: string; ref_ymd?: string }): Promise<{
    issued: number;
    skipped: number;
    errors: string[];
  }> {
    return apiRequest(`${base}/series-invoices/run-job`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }) as Promise<{ issued: number; skipped: number; errors: string[] }>;
  },

  async listReceivables(
    clinicId: string,
    opts?: { unit_id?: string | null; status?: string }
  ): Promise<HubFinanceReceivable[]> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    if (opts?.status) q.set('status', opts.status);
    const res = (await apiRequest(`${base}/receivables?${q.toString()}`)) as { receivables?: HubFinanceReceivable[] };
    return res.receivables ?? [];
  },

  async createReceivable(body: {
    clinic_id: string;
    source_type: HubFinanceReceivableSourceType;
    source_id?: string;
    unit_id?: string | null;
    guardian_id?: string | null;
    due_date?: string | null;
    notes?: string | null;
    lines?: Array<{ description: string; quantity?: number; unit_sale_amount: number }>;
  }): Promise<{ receivable: HubFinanceReceivable }> {
    return apiRequest(`${base}/receivables`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{
      receivable: HubFinanceReceivable;
    }>;
  },

  async getReceivableDetail(receivableId: string, clinicId: string): Promise<HubFinanceReceivableDetail> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    const res = (await apiRequest(`${base}/receivables/${encodeURIComponent(receivableId)}?${q}`)) as {
      receivable?: HubFinanceReceivableDetail;
    };
    if (!res.receivable) throw new Error('Recebível não encontrado');
    return res.receivable;
  },

  async addReceivableProductLine(
    receivableId: string,
    body: {
      clinic_id: string;
      item_id: string;
      lot_id: string;
      quantity: number;
      unit_sale_amount: number;
      description?: string | null;
      notes?: string | null;
      reason?: string | null;
      idempotency_key: string;
    }
  ): Promise<{
    receivable: HubFinanceReceivable;
    complementary?: boolean;
    parent_receivable_id?: string | null;
    replayed?: boolean;
  }> {
    return apiRequest(`${base}/receivables/${encodeURIComponent(receivableId)}/product-lines`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{
      receivable: HubFinanceReceivable;
      complementary?: boolean;
      parent_receivable_id?: string | null;
      replayed?: boolean;
    }>;
  },

  async removeReceivableProductLine(
    receivableId: string,
    lineId: string,
    clinicId: string,
    idempotencyKey: string,
  ): Promise<{ receivable: HubFinanceReceivable; replayed?: boolean }> {
    const q = new URLSearchParams({ clinic_id: clinicId, idempotency_key: idempotencyKey });
    return apiRequest(`${base}/receivables/${encodeURIComponent(receivableId)}/product-lines/${encodeURIComponent(lineId)}?${q}`, {
      method: 'DELETE',
    }) as Promise<{ receivable: HubFinanceReceivable; replayed?: boolean }>;
  },

  /** Complementação/gestão de cobrança: inclui serviço avulso (pending puro soma no título; após pagamento gera cobrança complementar). */
  async addReceivableServiceLine(
    receivableId: string,
    body: {
      clinic_id: string;
      hub_service_type_id: string;
      pet_id?: string | null;
      quantity: number;
      unit_sale_amount: number;
      description?: string | null;
      reason: string;
      idempotency_key: string;
    },
  ): Promise<{
    receivable: HubFinanceReceivable;
    complementary?: boolean;
    parent_receivable_id?: string | null;
    replayed?: boolean;
  }> {
    return apiRequest(`${base}/receivables/${encodeURIComponent(receivableId)}/service-lines`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{
      receivable: HubFinanceReceivable;
      complementary?: boolean;
      parent_receivable_id?: string | null;
      replayed?: boolean;
    }>;
  },

  async removeReceivableServiceLine(
    receivableId: string,
    lineId: string,
    body: { clinic_id: string; reason: string; idempotency_key: string },
  ): Promise<{ receivable: HubFinanceReceivable; replayed?: boolean }> {
    return apiRequest(
      `${base}/receivables/${encodeURIComponent(receivableId)}/service-lines/${encodeURIComponent(lineId)}`,
      { method: 'DELETE', body: JSON.stringify(body) },
    ) as Promise<{ receivable: HubFinanceReceivable; replayed?: boolean }>;
  },

  async cancelReceivable(
    receivableId: string,
    body: {
      clinic_id: string;
      reason: string;
      /** void_sale (padrão): anula venda. reissue_billing: reabre itens para nova cobrança. */
      intent?: 'void_sale' | 'reissue_billing';
      confirm_stock_return?: boolean;
      stock_return_condition?: 'sellable' | 'unsellable' | null;
      stock_return_lines?: Array<{ line_id: string; qty?: number }> | null;
      idempotency_key: string;
    },
  ): Promise<{
    receivable: HubFinanceReceivable;
    comanda_status?: string | null;
    stock_restored?: number;
    stock_unsellable?: number;
    warning?: string | null;
    replayed?: boolean;
  }> {
    return apiRequest(`${base}/receivables/${encodeURIComponent(receivableId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{
      receivable: HubFinanceReceivable;
      comanda_status?: string | null;
      stock_restored?: number;
      stock_unsellable?: number;
      warning?: string | null;
      replayed?: boolean;
    }>;
  },

  async confirmReceivableProductReturn(
    receivableId: string,
    body: {
      clinic_id: string;
      reason: string;
      stock_return_condition: 'sellable' | 'unsellable';
      stock_return_lines: Array<{ line_id: string; qty?: number }>;
      refund_method?: HubPaymentMethod | null;
      refund_effective_date?: string | null;
      /** UUID por abertura do formulário; reutilizar em retry. */
      idempotency_key: string;
    },
  ): Promise<{
    ok: boolean;
    receivable: HubFinanceReceivableDetail;
    receivable_status?: string;
    refund_amount?: number;
    commercial_returned?: number | null;
    balance_due?: number | null;
    stock_restored?: number;
    stock_unsellable?: number;
    stock_return_status?: HubStockReturnStatus;
    warning?: string | null;
    replayed?: boolean;
  }> {
    return apiRequest(`${base}/receivables/${encodeURIComponent(receivableId)}/product-returns`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{
      ok: boolean;
      receivable: HubFinanceReceivableDetail;
      receivable_status?: string;
      refund_amount?: number;
      commercial_returned?: number | null;
      balance_due?: number | null;
      stock_restored?: number;
      stock_unsellable?: number;
      stock_return_status?: HubStockReturnStatus;
      warning?: string | null;
      replayed?: boolean;
    }>;
  },

  async createReceivablePayment(
    receivableId: string,
    body: {
      clinic_id: string;
      amount: number;
      payment_method: HubPaymentMethod;
      installments?: number;
      notes?: string | null;
      cash_session_id?: string | null;
      payment_date?: string;
      idempotency_key?: string | null;
      tendered_amount?: number | null;
    }
  ): Promise<{ payment: Record<string, unknown>; receivable_status: string; replayed?: boolean }> {
    return apiRequest(`${base}/receivables/${encodeURIComponent(receivableId)}/payments`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ payment: Record<string, unknown>; receivable_status: string }>;
  },

  async createHistoricalCashPayment(
    receivableId: string,
    body: {
      clinic_id: string;
      amount: number;
      effective_payment_date: string;
      reason: string;
      notes?: string | null;
      idempotency_key?: string | null;
    },
  ): Promise<{ payment: Record<string, unknown>; receivable_status: string }> {
    return apiRequest(
      `${base}/receivables/${encodeURIComponent(receivableId)}/payments/historical-cash`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ) as Promise<{ payment: Record<string, unknown>; receivable_status: string }>;
  },

  async listPayments(
    clinicId: string,
    unitId: string,
    opts?: { from?: string; to?: string; status?: 'posted' | 'reversed' },
  ): Promise<HubFinancePaymentListItem[]> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.status) q.set('status', opts.status);
    const res = (await apiRequest(`${base}/payments?${q.toString()}`)) as {
      payments?: HubFinancePaymentListItem[];
    };
    return res.payments ?? [];
  },

  async getPayment(paymentId: string, clinicId: string): Promise<HubFinancePaymentListItem> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    const res = (await apiRequest(
      `${base}/payments/${encodeURIComponent(paymentId)}?${q.toString()}`,
    )) as { payment?: HubFinancePaymentListItem };
    if (!res.payment) throw new Error('Pagamento não encontrado');
    return res.payment;
  },

  /** Estorno atômico de todas as alocações de uma transação real (G-04). */
  async reversePaymentTransaction(
    paymentTransactionId: string,
    body: { clinic_id: string; reason: string; idempotency_key?: string | null },
  ): Promise<{ ok: boolean; [key: string]: unknown }> {
    return apiRequest(
      `${base}/payment-transactions/${encodeURIComponent(paymentTransactionId)}/reverse`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ) as Promise<{ ok: boolean; [key: string]: unknown }>;
  },

  async reversePayment(
    paymentId: string,
    body: {
      clinic_id: string;
      reason: string;
      mode?: 'payment_reversal' | 'refund';
      refund_method?: HubPaymentMethod | null;
      refund_effective_date?: string | null;
      confirm_stock_return?: boolean;
      stock_return_condition?: 'sellable' | 'unsellable' | null;
      stock_return_lines?: Array<{ line_id: string; qty?: number }> | null;
    },
  ): Promise<{
    ok: boolean;
    receivable_status: string;
    reversal_mode?: string;
    adjustment_id?: string;
    warning?: string | null;
    stock_restored?: number;
    stock_unsellable?: number;
  }> {
    return apiRequest(`${base}/payments/${encodeURIComponent(paymentId)}/reverse`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{
      ok: boolean;
      receivable_status: string;
      reversal_mode?: string;
      adjustment_id?: string;
      warning?: string | null;
      stock_restored?: number;
      stock_unsellable?: number;
    }>;
  },

  async getCashSessionSummary(sessionId: string, clinicId: string): Promise<HubCashSessionSummary> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    return apiRequest(`${base}/cash-sessions/${encodeURIComponent(sessionId)}/summary?${q}`) as Promise<HubCashSessionSummary>;
  },

  async waiveBilling(body: {
    clinic_id: string;
    source_type: HubFinanceUnbilledSourceType;
    source_id: string;
    reason: string;
  }): Promise<void> {
    await apiRequest(`${base}/waive-billing`, { method: 'POST', body: JSON.stringify(body) });
  },

  async getServiceExecutionLines(
    clinicId: string,
    sourceType: HubFinanceUnbilledSourceType | string,
    sourceId: string,
  ): Promise<{ lines: HubServiceExecutionLine[]; appointment_ids: string[] }> {
    const q = new URLSearchParams({
      clinic_id: clinicId,
      source_type: sourceType,
      source_id: sourceId,
    });
    return apiRequest(`${base}/service-execution-lines?${q.toString()}`) as Promise<{
      lines: HubServiceExecutionLine[];
      appointment_ids: string[];
    }>;
  },

  async patchAppointmentServiceLine(
    lineId: string,
    payload: { clinic_id: string; executed: boolean; executed_by_staff_id?: string | null },
  ): Promise<{ line: { id: string; executed_at: string | null; executed_by_staff_id: string | null } }> {
    return apiRequest(`${base}/appointment-service-lines/${encodeURIComponent(lineId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }) as Promise<{ line: { id: string; executed_at: string | null; executed_by_staff_id: string | null } }>;
  },

  async markAppointmentServiceLines(payload: {
    clinic_id: string;
    line_ids: string[];
    executed_by_staff_id: string;
  }): Promise<{ lines: Array<{ id: string; executed_at: string | null; executed_by_staff_id: string | null }> }> {
    return apiRequest(`${base}/appointment-service-lines/mark`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }) as Promise<{
      lines: Array<{ id: string; executed_at: string | null; executed_by_staff_id: string | null }>;
    }>;
  },

  async getCashSessionOpen(clinicId: string, unitId: string): Promise<{ cash_session: HubCashSession | null }> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    return apiRequest(`${base}/cash-sessions/open?${q.toString()}`) as Promise<{ cash_session: HubCashSession | null }>;
  },

  async getCashSessionStatus(
    clinicId: string,
    unitId: string,
  ): Promise<{
    cash_session: HubCashSession | null;
    pending_billing_count: number;
    open_comandas_count: number;
    open_comandas_total: number;
  }> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    return apiRequest(`${base}/cash-sessions/status?${q.toString()}`) as Promise<{
      cash_session: HubCashSession | null;
      pending_billing_count: number;
      open_comandas_count: number;
      open_comandas_total: number;
    }>;
  },

  async openCashSession(body: {
    clinic_id: string;
    unit_id: string;
    opening_balance: number;
    opened_by_staff_id?: string | null;
  }): Promise<{ cash_session: HubCashSession }> {
    const result = (await apiRequest(`${base}/cash-sessions/open`, {
      method: 'POST',
      body: JSON.stringify(body),
    })) as { cash_session: HubCashSession };
    notifyHubCashSessionUpdated();
    return result;
  },

  async closeCashSession(
    sessionId: string,
    body: { clinic_id: string; closing_balance: number; notes?: string | null },
    opts?: { /** Comandas abertas estimadas — o close faz handoff no servidor. */ openComandaCount?: number },
  ): Promise<{
    cash_session: HubCashSession;
    auto_handoff_count?: number;
    auto_handoff_errors?: string[];
  }> {
    // Handoff + fechamento em série; 30s padrão aborta o cliente enquanto o servidor ainda fecha.
    const n = Math.max(1, opts?.openComandaCount ?? 1);
    const timeoutMs = Math.min(180_000, 45_000 + n * 8_000);
    const result = (await apiRequest(`${base}/cash-sessions/${encodeURIComponent(sessionId)}/close`, {
      method: 'POST',
      body: JSON.stringify(body),
      timeoutMs,
    })) as {
      cash_session: HubCashSession;
      auto_handoff_count?: number;
      auto_handoff_errors?: string[];
    };
    notifyHubCashSessionUpdated();
    return result;
  },

  /**
   * Handoff leave_pending em lote no servidor (todas as comandas abertas da unidade).
   * Preferir ao checkout-bulk fragmentado no Encerrar turno / exit guard.
   */
  async handoffPending(body: {
    clinic_id: string;
    unit_id: string;
    due_date?: string | null;
  }): Promise<{
    handoff_count: number;
    skipped_count: number;
    results: Array<{ comanda_id: string; receivable_ids: string[]; skipped?: boolean; error?: string }>;
    errors: string[];
    partial_errors: boolean;
  }> {
    return apiRequest(`${base}/handoff-pending`, {
      method: 'POST',
      body: JSON.stringify(body),
      // Lote unitário no servidor — evita abort em 30s com muitas comandas.
      timeoutMs: 180_000,
    }) as Promise<{
      handoff_count: number;
      skipped_count: number;
      results: Array<{ comanda_id: string; receivable_ids: string[]; skipped?: boolean; error?: string }>;
      errors: string[];
      partial_errors: boolean;
    }>;
  },

  async escalateConference(body: {
    clinic_id: string;
    unit_id: string;
    pending_count?: number;
    note?: string | null;
    cash_session_id?: string | null;
  }): Promise<{ notified: number }> {
    return apiRequest(`${base}/escalate-conference`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ notified: number }>;
  },

  async getDashboardSummary(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceDashboardSummary> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/dashboard-summary?${q}`) as Promise<HubFinanceDashboardSummary>;
  },

  async getCashFlow(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string; date_basis?: 'payment_date' | 'created_at' }
  ): Promise<{
    period: { from: string; to: string };
    date_basis?: string;
    days: HubFinanceCashFlowDay[];
  }> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.date_basis) q.set('date_basis', opts.date_basis);
    return apiRequest(`${base}/cash-flow?${q}`) as Promise<{
      period: { from: string; to: string };
      date_basis?: string;
      days: HubFinanceCashFlowDay[];
    }>;
  },

  async getRevenueReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string; date_basis?: 'payment_date' | 'created_at' }
  ): Promise<HubFinanceRevenueReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.date_basis) q.set('date_basis', opts.date_basis);
    return apiRequest(`${base}/reports/revenue?${q}`) as Promise<HubFinanceRevenueReport>;
  },

  async getRevenueSeries(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string; bucket?: 'day' | 'week' | 'month' }
  ): Promise<HubFinanceRevenueSeriesReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.bucket) q.set('bucket', opts.bucket);
    return apiRequest(`${base}/reports/revenue-series?${q}`) as Promise<HubFinanceRevenueSeriesReport>;
  },

  async getTicketAverageReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceTicketAverageReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/reports/ticket-average?${q}`) as Promise<HubFinanceTicketAverageReport>;
  },

  async getTopServicesReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceTopServicesReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/reports/top-services?${q}`) as Promise<HubFinanceTopServicesReport>;
  },

  async getProductSalesReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceProductSalesReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/reports/product-sales?${q}`) as Promise<HubFinanceProductSalesReport>;
  },

  async getMovementBySectorReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceMovementBySectorReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(
      `${base}/reports/movement-by-sector?${q}`,
    ) as Promise<HubFinanceMovementBySectorReport>;
  },

  async getSalesDetailReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceSalesDetailReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/reports/sales-detail?${q}`) as Promise<HubFinanceSalesDetailReport>;
  },

  async getAgingReport(clinicId: string, unitId: string, opts?: { as_of?: string }): Promise<HubFinanceAgingReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.as_of) q.set('as_of', opts.as_of);
    return apiRequest(`${base}/reports/aging?${q}`) as Promise<HubFinanceAgingReport>;
  },

  async getSalesAdjustmentsReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceSalesAdjustmentsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/reports/sales-adjustments?${q}`) as Promise<HubFinanceSalesAdjustmentsReport>;
  },

  async getAbsentClientsReport(
    clinicId: string,
    opts?: { days?: number; unit_id?: string | null }
  ): Promise<HubAbsentClientsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    return apiRequest(`/api/hub/reports/absent-clients?${q}`) as Promise<HubAbsentClientsReport>;
  },

  async getCommissionsReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceCommissionsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/reports/commissions?${q}`) as Promise<HubFinanceCommissionsReport>;
  },

  async getMyCommissionsReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string }
  ): Promise<HubFinanceMyCommissionsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    return apiRequest(`${base}/reports/my-commissions?${q}`) as Promise<HubFinanceMyCommissionsReport>;
  },

  async getMyAttendancesReport(
    clinicId: string,
    opts?: { days?: number; from?: string; to?: string; unit_id?: string | null }
  ): Promise<HubMyAttendancesReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    return apiRequest(`/api/hub/reports/my-attendances?${q}`) as Promise<HubMyAttendancesReport>;
  },

  async getMyNoShowsReport(
    clinicId: string,
    opts?: { days?: number; from?: string; to?: string; unit_id?: string | null }
  ): Promise<HubMyNoShowsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    return apiRequest(`/api/hub/reports/my-no-shows?${q}`) as Promise<HubMyNoShowsReport>;
  },

  async getTopClientsReport(
    clinicId: string,
    unitId: string,
    opts?: { days?: number; from?: string; to?: string; limit?: number }
  ): Promise<HubFinanceTopClientsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.limit != null) q.set('limit', String(opts.limit));
    return apiRequest(`${base}/reports/top-clients?${q}`) as Promise<HubFinanceTopClientsReport>;
  },

  async getPackagesReport(
    clinicId: string,
    opts?: { days?: number; from?: string; to?: string; expiring_days?: number }
  ): Promise<HubFinancePackagesReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.expiring_days != null) q.set('expiring_days', String(opts.expiring_days));
    return apiRequest(`${base}/reports/packages?${q}`) as Promise<HubFinancePackagesReport>;
  },

  async getClientCohortsReport(
    clinicId: string,
    opts?: { days?: number; from?: string; to?: string; unit_id?: string | null }
  ): Promise<HubClientCohortsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    return apiRequest(`/api/hub/reports/client-cohorts?${q}`) as Promise<HubClientCohortsReport>;
  },

  async getBirthdaysReport(clinicId: string, opts?: { days?: number }): Promise<HubBirthdaysReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    return apiRequest(`/api/hub/reports/birthdays?${q}`) as Promise<HubBirthdaysReport>;
  },

  async getGroomingProductivityReport(
    clinicId: string,
    opts?: { days?: number; from?: string; to?: string; unit_id?: string | null }
  ): Promise<HubGroomingProductivityReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    return apiRequest(`/api/hub/reports/grooming-productivity?${q}`) as Promise<HubGroomingProductivityReport>;
  },

  async getVaccinesDueReport(clinicId: string, opts?: { days?: number }): Promise<HubVaccinesDueReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    return apiRequest(`/api/hub/reports/vaccines-due?${q}`) as Promise<HubVaccinesDueReport>;
  },

  async getNoShowsReport(
    clinicId: string,
    opts?: { days?: number; from?: string; to?: string; unit_id?: string | null }
  ): Promise<HubNoShowsReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    return apiRequest(`/api/hub/reports/no-shows?${q}`) as Promise<HubNoShowsReport>;
  },

  async getBoardingOccupancySeriesReport(
    clinicId: string,
    opts?: { days?: number; from?: string; to?: string; unit_id?: string | null }
  ): Promise<HubBoardingOccupancySeriesReport> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.days != null) q.set('days', String(opts.days));
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.unit_id) q.set('unit_id', opts.unit_id);
    return apiRequest(`/api/hub/reports/boarding-occupancy?${q}`) as Promise<HubBoardingOccupancySeriesReport>;
  },

  async listExpenses(
    clinicId: string,
    unitId: string,
    opts?: { from?: string; to?: string }
  ): Promise<HubFinanceExpense[]> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    const res = (await apiRequest(`${base}/expenses?${q}`)) as { expenses?: HubFinanceExpense[] };
    return res.expenses ?? [];
  },

  async createExpense(body: {
    clinic_id: string;
    unit_id: string;
    amount: number;
    category: HubFinanceExpenseCategory;
    description: string;
    expense_date?: string;
    payment_method?: string | null;
    notes?: string | null;
  }): Promise<{ expense: HubFinanceExpense }> {
    return apiRequest(`${base}/expenses`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{
      expense: HubFinanceExpense;
    }>;
  },

  async updateExpense(
    expenseId: string,
    body: {
      clinic_id: string;
      unit_id: string;
      amount: number;
      category: HubFinanceExpenseCategory;
      description: string;
      expense_date?: string;
      payment_method?: string | null;
      notes?: string | null;
    }
  ): Promise<{ expense: HubFinanceExpense }> {
    return apiRequest(`${base}/expenses/${encodeURIComponent(expenseId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }) as Promise<{ expense: HubFinanceExpense }>;
  },

  async deleteExpense(expenseId: string, clinicId: string, unitId: string): Promise<void> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    await apiRequest(`${base}/expenses/${encodeURIComponent(expenseId)}?${q}`, { method: 'DELETE' });
  },

  async listPayables(
    clinicId: string,
    unitId: string,
    opts?: {
      from?: string;
      to?: string;
      status?: HubFinancePayableStatus;
      source_type?: 'surgery' | 'manual' | 'recurrence';
    }
  ): Promise<HubFinancePayable[]> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    if (opts?.status) q.set('status', opts.status);
    if (opts?.source_type) q.set('source_type', opts.source_type);
    const res = (await apiRequest(`${base}/payables?${q}`)) as { payables?: HubFinancePayable[] };
    return res.payables ?? [];
  },

  async createPayable(body: {
    clinic_id: string;
    unit_id: string;
    amount: number;
    category?: HubFinancePayableCategory;
    description: string;
    notes?: string | null;
    payee_staff_member_id?: string | null;
    payee_supplier_id?: string | null;
    payee_name?: string;
    status?: 'pending' | 'paid';
    due_date?: string | null;
    payment_method?: string | null;
    paid_at?: string | null;
  }): Promise<{ payable: HubFinancePayable }> {
    return apiRequest(`${base}/payables`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{
      payable: HubFinancePayable;
    }>;
  },

  async patchPayable(
    id: string,
    body: {
      clinic_id: string;
      amount?: number;
      category?: HubFinancePayableCategory;
      description?: string;
      notes?: string | null;
      payee_staff_member_id?: string | null;
      payee_supplier_id?: string | null;
      payee_name?: string;
      due_date?: string | null;
    }
  ): Promise<{ payable: HubFinancePayable }> {
    return apiRequest(`${base}/payables/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }) as Promise<{ payable: HubFinancePayable }>;
  },

  async payPayable(
    id: string,
    body: { clinic_id: string; payment_method: string; paid_at?: string | null; amount?: number }
  ): Promise<{ payable: HubFinancePayable }> {
    return apiRequest(`${base}/payables/${encodeURIComponent(id)}/pay`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ payable: HubFinancePayable }>;
  },

  async cancelPayable(id: string, body: { clinic_id: string }): Promise<{ payable: HubFinancePayable }> {
    return apiRequest(`${base}/payables/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ payable: HubFinancePayable }>;
  },

  async listPayableSchedules(clinicId: string, unitId: string): Promise<HubPayableSchedule[]> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId });
    const res = (await apiRequest(`${base}/payable-schedules?${q}`)) as { schedules?: HubPayableSchedule[] };
    return res.schedules ?? [];
  },

  async createPayableSchedule(body: {
    clinic_id: string;
    unit_id: string;
    amount: number;
    category?: HubFinancePayableCategory;
    description: string;
    notes?: string | null;
    payee_staff_member_id?: string | null;
    payee_supplier_id?: string | null;
    payee_name?: string;
    amount_mode?: HubPayableScheduleAmountMode;
    frequency: HubPayableScheduleFrequency;
    anchor_date: string;
    until_date?: string | null;
  }): Promise<{ schedule: HubPayableSchedule }> {
    return apiRequest(`${base}/payable-schedules`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{
      schedule: HubPayableSchedule;
    }>;
  },

  async patchPayableSchedule(
    id: string,
    body: {
      clinic_id: string;
      amount?: number;
      category?: HubFinancePayableCategory;
      description?: string;
      notes?: string | null;
      payee_staff_member_id?: string | null;
      payee_supplier_id?: string | null;
      payee_name?: string;
      amount_mode?: HubPayableScheduleAmountMode;
      until_date?: string | null;
      status?: 'active' | 'paused';
    }
  ): Promise<{ schedule: HubPayableSchedule }> {
    return apiRequest(`${base}/payable-schedules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }) as Promise<{ schedule: HubPayableSchedule }>;
  },

  async endPayableSchedule(id: string, body: { clinic_id: string }): Promise<{ schedule: HubPayableSchedule }> {
    return apiRequest(`${base}/payable-schedules/${encodeURIComponent(id)}/end`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ schedule: HubPayableSchedule }>;
  },

  async createCashMovement(
    sessionId: string,
    body: {
      clinic_id: string;
      movement_type: 'withdrawal' | 'deposit';
      amount: number;
      notes?: string | null;
    }
  ): Promise<{ movement: Record<string, unknown> }> {
    return apiRequest(`${base}/cash-sessions/${encodeURIComponent(sessionId)}/movements`, {
      method: 'POST',
      body: JSON.stringify(body),
    }) as Promise<{ movement: Record<string, unknown> }>;
  },

  async listCommissionRules(clinicId: string, opts?: { includeInactive?: boolean }): Promise<HubCommissionRule[]> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.includeInactive) q.set('include_inactive', 'true');
    const res = (await apiRequest(`${base}/commission-rules?${q}`)) as { rules?: HubCommissionRule[] };
    return res.rules ?? [];
  },

  async upsertCommissionRule(body: {
    clinic_id: string;
    hub_service_type_id?: string | null;
    hub_inventory_item_id?: string | null;
    service_group?: string | null;
    basis: HubCommissionBasis;
    rate: number;
    notes?: string | null;
    active?: boolean;
  }): Promise<{ rule: HubCommissionRule }> {
    return apiRequest(`${base}/commission-rules`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{
      rule: HubCommissionRule;
    }>;
  },

  async patchCommissionRule(
    ruleId: string,
    body: {
      clinic_id: string;
      basis?: HubCommissionBasis;
      rate?: number;
      notes?: string | null;
      active?: boolean;
    }
  ): Promise<{ rule: HubCommissionRule }> {
    return apiRequest(`${base}/commission-rules/${encodeURIComponent(ruleId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }) as Promise<{ rule: HubCommissionRule }>;
  },

  async deleteCommissionRule(ruleId: string, clinicId: string): Promise<void> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    await apiRequest(`${base}/commission-rules/${encodeURIComponent(ruleId)}?${q}`, { method: 'DELETE' });
  },

  async getCommissionPreview(clinicId: string, receivableId: string): Promise<HubCommissionPreviewResponse> {
    const q = new URLSearchParams({ clinic_id: clinicId, receivable_id: receivableId });
    return apiRequest(`${base}/commission-preview?${q}`) as Promise<HubCommissionPreviewResponse>;
  },

  async listClosedCashSessions(
    clinicId: string,
    unitId: string,
    limit = 20
  ): Promise<{ sessions: HubCashSession[] }> {
    const q = new URLSearchParams({ clinic_id: clinicId, unit_id: unitId, limit: String(limit) });
    return apiRequest(`${base}/cash-sessions/closed?${q}`) as Promise<{ sessions: HubCashSession[] }>;
  },

  async postCreditMovement(body: {
    clinic_id: string;
    guardian_id: string;
    direction: 'in' | 'out';
    amount: number;
    reason: string;
    comanda_id?: string | null;
    receivable_id?: string | null;
    payment_method?: 'pix' | 'cash' | 'credit_card' | 'debit_card' | 'transfer' | 'payment_link' | 'other';
    cash_session_id?: string | null;
    notes?: string | null;
  }): Promise<{ movement: Record<string, unknown> }> {
    return apiRequest(`${base}/credit-movements`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{
      movement: Record<string, unknown>;
    }>;
  },

  async getCreditBalance(clinicId: string, guardianId: string): Promise<{ balance: number; movements_count: number }> {
    const q = new URLSearchParams({ clinic_id: clinicId, guardian_id: guardianId });
    return apiRequest(`${base}/credit-balance?${q}`) as Promise<{ balance: number; movements_count: number }>;
  },

  async getPaymentMethodSettings(clinicId: string): Promise<HubPaymentMethodSettings> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    return apiRequest(`${base}/payment-method-settings?${q}`) as Promise<HubPaymentMethodSettings>;
  },

  async patchPaymentMethodSettings(
    clinicId: string,
    body: {
      accepted_payment_methods?: HubPaymentMethod[];
      card_machine_fees?: HubCardMachineFees;
    },
  ): Promise<HubPaymentMethodSettings> {
    return apiRequest(`${base}/payment-method-settings`, {
      method: 'PATCH',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<HubPaymentMethodSettings>;
  },

  async listPackages(clinicId: string): Promise<{ packages: Array<Record<string, unknown>> }> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    return apiRequest(`${base}/packages?${q}`) as Promise<{ packages: Array<Record<string, unknown>> }>;
  },

  async createPackage(body: {
    clinic_id: string;
    name: string;
    hub_service_type_id?: string | null;
    sessions_total: number;
    price: number;
    validity_days?: number | null;
    notes?: string | null;
  }): Promise<{ package: Record<string, unknown> }> {
    return apiRequest(`${base}/packages`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{ package: Record<string, unknown> }>;
  },

  async createChargeBundle(body: {
    clinic_id: string;
    guardian_id: string;
    unit_id?: string | null;
    receivable_ids: string[];
    due_date?: string | null;
    notes?: string | null;
  }): Promise<{ bundle: HubChargeBundle }> {
    return apiRequest(`${base}/charge-bundles`, { method: 'POST', body: JSON.stringify(body) }) as Promise<{
      bundle: HubChargeBundle;
    }>;
  },

  async listChargeBundles(
    clinicId: string,
    opts?: { guardian_id?: string; status?: HubChargeBundleStatus; limit?: number },
  ): Promise<{ bundles: HubChargeBundle[] }> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    if (opts?.guardian_id) q.set('guardian_id', opts.guardian_id);
    if (opts?.status) q.set('status', opts.status);
    if (opts?.limit) q.set('limit', String(opts.limit));
    return apiRequest(`${base}/charge-bundles?${q}`) as Promise<{ bundles: HubChargeBundle[] }>;
  },

  async getChargeBundle(bundleId: string, clinicId: string): Promise<{ bundle: HubChargeBundle }> {
    const q = new URLSearchParams({ clinic_id: clinicId });
    return apiRequest(`${base}/charge-bundles/${encodeURIComponent(bundleId)}?${q}`) as Promise<{
      bundle: HubChargeBundle;
    }>;
  },

  async markChargeBundleSent(bundleId: string, clinicId: string): Promise<{ bundle: { id: string; sent_at: string } }> {
    return apiRequest(`${base}/charge-bundles/${encodeURIComponent(bundleId)}/mark-sent`, {
      method: 'PATCH',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{ bundle: { id: string; sent_at: string } }>;
  },

  chargeBundlePublicLink(token: string): string {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    return `${origin}/cobranca/${token}`;
  },

  async fetchPublicChargeBundle(token: string): Promise<HubPublicChargeBundleResponse> {
    const res = await fetch(`${getApiBaseUrl()}/api/public/charge-bundles/${encodeURIComponent(token)}`);
    const data = (await res.json().catch(() => ({}))) as HubPublicChargeBundleResponse & { error?: string };
    if (!res.ok) throw new Error(data.error || 'Não foi possível carregar a cobrança');
    return data;
  },
};

async function fetchHubPaymentReceiptPdfBlob(paymentId: string, clinicId: string): Promise<Blob> {
  const token = (await getSupabase().auth.getSession()).data.session?.access_token;
  if (!token) throw new Error('Sessão expirada. Faça login novamente.');
  const url = `${getApiBaseUrl()}${base}/payments/${encodeURIComponent(paymentId)}/receipt?${new URLSearchParams({ clinic_id: clinicId })}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string })?.error || 'Falha ao gerar comprovante');
  }
  return res.blob();
}

export async function openHubPaymentReceiptPdf(paymentId: string, clinicId: string): Promise<void> {
  const blob = await fetchHubPaymentReceiptPdfBlob(paymentId, clinicId);
  const objectUrl = URL.createObjectURL(blob);
  window.open(objectUrl, '_blank', 'noopener,noreferrer');
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
}

async function fetchHubChargeBundlePdfBlob(bundleId: string, clinicId: string): Promise<Blob> {
  const token = (await getSupabase().auth.getSession()).data.session?.access_token;
  if (!token) throw new Error('Sessão expirada. Faça login novamente.');
  const url = `${getApiBaseUrl()}${base}/charge-bundles/${encodeURIComponent(bundleId)}/pdf?${new URLSearchParams({ clinic_id: clinicId })}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error((err as { error?: string })?.error || 'Falha ao gerar PDF');
  }
  return res.blob();
}

export async function downloadHubChargeBundlePdf(bundleId: string, clinicId: string): Promise<void> {
  const blob = await fetchHubChargeBundlePdfBlob(bundleId, clinicId);
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = `cobranca-lote-${bundleId.slice(0, 8)}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
}
