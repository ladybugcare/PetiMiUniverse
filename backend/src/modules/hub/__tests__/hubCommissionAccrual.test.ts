import {
  computeCommissionAmount,
  CommissionGroupMapRequiredError,
  matchRuleForLine,
  type CommissionRuleRow,
} from '../hubCommissionCalc';
import {
  allocateLiquidLineAmounts,
  commissionAdjustmentForReturn,
} from '../hubReceivableFinancialBalance';

const rules: CommissionRuleRow[] = [
  {
    id: 'r-svc',
    hub_service_type_id: 'svc-1',
    hub_inventory_item_id: null,
    service_group: null,
    basis: 'percent_of_sale',
    rate: 10,
  },
  {
    id: 'r-prod',
    hub_service_type_id: null,
    hub_inventory_item_id: 'prod-1',
    service_group: null,
    basis: 'fixed_per_sale',
    rate: 15,
  },
  {
    id: 'r-zero',
    hub_service_type_id: 'svc-zero',
    hub_inventory_item_id: null,
    service_group: null,
    basis: 'percent_of_sale',
    rate: 0,
  },
  {
    id: 'r-group-bt',
    hub_service_type_id: null,
    hub_inventory_item_id: null,
    service_group: 'banho_tosa',
    basis: 'percent_of_sale',
    rate: 20,
  },
];

const groupMap = new Map<string, string>([
  ['svc-1', 'banho_tosa'],
  ['svc-zero', 'banho_tosa'],
  ['svc-extra', 'banho_tosa'],
  ['svc-lt', 'leva_traz'],
]);

describe('hubCommissionAccrual — cálculo puro', () => {
  it('linha de serviço não cai em regra de produto', () => {
    expect(
      matchRuleForLine(
        rules,
        {
          hub_service_type_id: 'svc-1',
          hub_inventory_item_id: 'prod-1',
          item_kind: 'service',
        },
        groupMap,
      )?.id,
    ).toBe('r-svc');
    expect(
      matchRuleForLine(rules, {
        hub_service_type_id: null,
        hub_inventory_item_id: 'prod-1',
        item_kind: 'product',
      })?.id,
    ).toBe('r-prod');
  });

  it('tipo específico (inclui 0%) vence grupo; grupo casa demais tipos', () => {
    expect(
      matchRuleForLine(
        rules,
        { hub_service_type_id: 'svc-zero', hub_inventory_item_id: null, item_kind: 'service' },
        groupMap,
      )?.id,
    ).toBe('r-zero');
    expect(
      computeCommissionAmount(
        matchRuleForLine(
          rules,
          { hub_service_type_id: 'svc-zero', hub_inventory_item_id: null },
          groupMap,
        ),
        100,
      ),
    ).toBe(0);
    expect(
      matchRuleForLine(
        rules,
        { hub_service_type_id: 'svc-extra', hub_inventory_item_id: null, item_kind: 'service' },
        groupMap,
      )?.id,
    ).toBe('r-group-bt');
    expect(
      computeCommissionAmount(
        matchRuleForLine(
          rules,
          { hub_service_type_id: 'svc-extra', hub_inventory_item_id: null },
          groupMap,
        ),
        200,
      ),
    ).toBe(40);
  });

  it('variante só muda a base: mesma regra, comissões proporcionais', () => {
    const rule = matchRuleForLine(
      rules,
      { hub_service_type_id: 'svc-1', hub_inventory_item_id: null },
      groupMap,
    );
    expect(rule?.id).toBe('r-svc');
    expect(computeCommissionAmount(rule, 100)).toBe(10);
    expect(computeCommissionAmount(rule, 200)).toBe(20);
  });

  it('mapa de grupo obrigatório quando há regras de grupo', () => {
    expect(() =>
      matchRuleForLine(rules, {
        hub_service_type_id: 'svc-extra',
        hub_inventory_item_id: null,
      }),
    ).toThrow(CommissionGroupMapRequiredError);
  });

  it('não acumula tipo + grupo', () => {
    const rule = matchRuleForLine(
      rules,
      { hub_service_type_id: 'svc-1', hub_inventory_item_id: null },
      groupMap,
    );
    expect(rule?.id).toBe('r-svc');
    expect(rule?.rate).toBe(10);
  });

  it('computeCommissionAmount percent e fixo com teto', () => {
    expect(computeCommissionAmount({ basis: 'percent_of_sale', rate: 10 }, 80)).toBe(8);
    expect(computeCommissionAmount({ basis: 'fixed_per_sale', rate: 15 }, 80)).toBe(15);
    expect(computeCommissionAmount({ basis: 'fixed_per_sale', rate: 15 }, 10)).toBe(10);
    expect(computeCommissionAmount({ basis: 'percent_of_sale', rate: 0 }, 100)).toBe(0);
    expect(computeCommissionAmount(null, 100)).toBe(0);
    expect(computeCommissionAmount({ basis: 'percent_of_sale', rate: 10 }, 0)).toBe(0);
  });

  it('fixed_per_unit multiplica pela quantidade e respeita teto da linha', () => {
    expect(computeCommissionAmount({ basis: 'fixed_per_unit', rate: 5 }, 500, 5)).toBe(25);
    expect(computeCommissionAmount({ basis: 'fixed_per_unit', rate: 5 }, 500, 1)).toBe(5);
    expect(computeCommissionAmount({ basis: 'fixed_per_sale', rate: 5 }, 500, 5)).toBe(5);
    expect(computeCommissionAmount({ basis: 'fixed_per_unit', rate: 5 }, 12, 5)).toBe(12);
    expect(computeCommissionAmount({ basis: 'fixed_per_unit', rate: 5 }, 100, 0)).toBe(5);
  });

  it('apuração com desconto de cabeçalho: base líquida + percent', () => {
    const liquids = allocateLiquidLineAmounts({
      lineTotals: [100, 100],
      originalAmount: 200,
      netAmountAtSale: 160,
    });
    expect(liquids).toEqual([80, 80]);
    const rule = matchRuleForLine(
      rules,
      { hub_service_type_id: 'svc-1', hub_inventory_item_id: null },
      groupMap,
    );
    expect(computeCommissionAmount(rule, liquids[0]!)).toBe(8);
  });

  it('devolução parcial ajusta proporcionalmente (fixo e percent)', () => {
    const original = computeCommissionAmount({ basis: 'fixed_per_sale', rate: 15 }, 80);
    expect(original).toBe(15);
    expect(
      commissionAdjustmentForReturn({
        commissionOriginalAmount: original,
        commissionBasisAmount: 80,
        returnedCommercial: 40,
      }),
    ).toBe(7.5);
  });

  it('regra com rate zero produz comissão zero', () => {
    const rule = matchRuleForLine(
      rules,
      { hub_service_type_id: 'svc-zero', hub_inventory_item_id: null },
      groupMap,
    );
    expect(rule?.rate).toBe(0);
    expect(computeCommissionAmount(rule, 100)).toBe(0);
  });
});
