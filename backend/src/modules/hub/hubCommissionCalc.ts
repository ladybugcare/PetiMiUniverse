/**
 * Cálculo puro de comissão (sem I/O) — usado na apuração e nos testes.
 *
 * Bases:
 * - percent_of_sale: % da base líquida da linha (já escala com qty via line_total)
 * - fixed_per_sale: valor fixo uma vez por linha
 * - fixed_per_unit: valor fixo × quantidade da linha (teto = base líquida)
 *
 * Matching (não cumulativo):
 * - linha produto → só regra de produto
 * - linha serviço → tipo específico (inclui rate 0) > grupo do tipo
 * - nunca aplica produto a serviço; nunca soma regras
 */
import { round2Money } from './hubReceivableFinancialBalance';

export type CommissionRuleBasis = 'percent_of_sale' | 'fixed_per_sale' | 'fixed_per_unit';

/** Slugs de grupo aceitos em hub_commission_rules.service_group (espelho UI). */
export const HUB_COMMISSION_SERVICE_GROUPS = [
  'banho_tosa',
  'hotel',
  'creche',
  'clinica',
  'cirurgia',
  'leva_traz',
  'internacao',
  'outros',
] as const;

export type HubCommissionServiceGroup = (typeof HUB_COMMISSION_SERVICE_GROUPS)[number];

const GROUP_SET = new Set<string>(HUB_COMMISSION_SERVICE_GROUPS);

export function isHubCommissionServiceGroup(value: string): value is HubCommissionServiceGroup {
  return GROUP_SET.has(value);
}

export type CommissionRuleRow = {
  id: string;
  hub_service_type_id: string | null;
  hub_inventory_item_id: string | null;
  service_group: string | null;
  basis: CommissionRuleBasis;
  rate: number;
};

export type CommissionMatchLine = {
  hub_service_type_id: string | null;
  hub_inventory_item_id: string | null;
  /** product | service | … — se ausente, inferido por IDs. */
  item_kind?: string | null;
};

export function isCommissionProductLine(line: CommissionMatchLine): boolean {
  if (String(line.item_kind ?? '') === 'product') return true;
  return Boolean(line.hub_inventory_item_id && !line.hub_service_type_id);
}

export class CommissionGroupMapRequiredError extends Error {
  constructor() {
    super('Mapa de service_group obrigatório quando há regras de comissão por grupo');
    this.name = 'CommissionGroupMapRequiredError';
  }
}

function normalizeQty(quantity: number | null | undefined): number {
  const q = Number(quantity ?? 1);
  if (!Number.isFinite(q) || q <= 0) return 1;
  return q;
}

export function computeCommissionAmount(
  rule: { basis: string; rate: number } | null | undefined,
  liquidBase: number,
  quantity: number = 1,
): number {
  if (!rule || liquidBase <= 0.009) return 0;
  const rate = Number(rule.rate ?? 0);
  if (rule.basis === 'percent_of_sale') {
    return round2Money(liquidBase * (rate / 100));
  }
  if (rule.basis === 'fixed_per_unit') {
    return round2Money(Math.min(rate * normalizeQty(quantity), liquidBase));
  }
  // fixed_per_sale
  return round2Money(Math.min(rate, liquidBase));
}

export function rulesHaveServiceGroup(rules: CommissionRuleRow[]): boolean {
  return rules.some((r) => Boolean(r.service_group));
}

/**
 * Casa exatamente uma regra (ou nenhuma).
 * @param groupByTypeId mapa tipo→service_group; obrigatório (não-null) se existir regra de grupo.
 */
export function matchRuleForLine(
  rules: CommissionRuleRow[],
  line: CommissionMatchLine,
  groupByTypeId: Map<string, string> | null = null,
): CommissionRuleRow | null {
  if (isCommissionProductLine(line)) {
    if (!line.hub_inventory_item_id) return null;
    return rules.find((r) => r.hub_inventory_item_id === line.hub_inventory_item_id) ?? null;
  }

  // Serviço: tipo específico (inclui rate 0) > grupo
  if (line.hub_service_type_id) {
    const bySvc = rules.find((r) => r.hub_service_type_id === line.hub_service_type_id);
    if (bySvc) return bySvc;
  }

  if (rulesHaveServiceGroup(rules)) {
    if (!groupByTypeId) throw new CommissionGroupMapRequiredError();
    const typeId = line.hub_service_type_id;
    if (!typeId) return null;
    const group = groupByTypeId.get(typeId);
    if (!group) return null;
    return rules.find((r) => r.service_group === group) ?? null;
  }

  return null;
}
