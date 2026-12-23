/**
 * Caracterização da Fase 1A — identidade da execução operacional.
 *
 * Estes testes descrevem o comportamento desejado (D03). Antes da correção,
 * os casos de repetição legítima devem falhar; as proteções contra cobrança
 * duplicada devem passar. Não alterar as asserções para mascarar o bug.
 */
import {
  applyEncounterServiceLinesToComandaItems,
  applySurgeryServiceLinesToComandaItems,
} from '../hubComandasController';
import { computeCommissionAmount, matchRuleForLine } from '../hubCommissionCalc';

const PET = 'pet-1';
const CURATIVO = 'svc-curativo';
const CONSULTA = 'svc-consulta';
const CIRURGIA = 'svc-cirurgia';

function apptItem(opts: {
  originId: string;
  typeId: string;
  description: string;
  amount: number;
  petId?: string;
}) {
  return {
    pet_id: opts.petId ?? PET,
    item_kind: 'service' as const,
    hub_service_type_id: opts.typeId,
    hub_inventory_item_id: null,
    hub_inventory_lot_id: null,
    description: opts.description,
    quantity: 1,
    unit_amount: opts.amount,
    discount_amount: 0,
    line_total: opts.amount,
    service_date: null,
    origin_type: 'appointment_service' as const,
    origin_id: opts.originId,
    sort_order: 0,
  };
}

describe('1A caracterização — merge da comanda', () => {
  it('A: agenda + adoção da consulta gera uma única cobrança de R$ 180', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-consulta', typeId: CONSULTA, description: 'Consulta', amount: 180 })],
      encSvcList: [
        {
          id: 'enc-consulta',
          hub_service_type_id: CONSULTA,
          hub_appointment_service_id: 'appt-consulta',
          service_name: 'Consulta',
          quantity: 1,
          unit_amount: 180,
        },
      ],
    });
    expect(merged.items).toHaveLength(1);
    expect(merged.subtotal).toBe(180);
    expect(merged.items[0]?.origin_type).toBe('encounter_service');
    expect(merged.items[0]?.origin_id).toBe('enc-consulta');
  });

  it('B: dois curativos distintos do mesmo tipo geram duas linhas e R$ 100', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [],
      encSvcList: [
        {
          id: 'enc-curativo-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'enc-curativo-2',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(merged.items).toHaveLength(2);
    expect(merged.items.map((it) => it.origin_id).sort()).toEqual(['enc-curativo-1', 'enc-curativo-2']);
    expect(merged.subtotal).toBe(100);
  });

  it('C: reaplicar o merge do cenário B permanece em R$ 100', () => {
    const first = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [],
      encSvcList: [
        {
          id: 'enc-curativo-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'enc-curativo-2',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    const second = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: first.items,
      encSvcList: [
        {
          id: 'enc-curativo-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'enc-curativo-2',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(second.items).toHaveLength(2);
    expect(second.subtotal).toBe(100);
  });

  it('D: adoção do curativo da agenda + segundo curativo manual = R$ 100', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-curativo', typeId: CURATIVO, description: 'Curativo', amount: 50 })],
      encSvcList: [
        {
          id: 'enc-curativo-agenda',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: 'appt-curativo',
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'enc-curativo-extra',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(merged.items).toHaveLength(2);
    expect(merged.subtotal).toBe(100);
    expect(merged.items.some((it) => it.origin_id === 'appt-curativo')).toBe(false);
  });

  it('E/merge: duas linhas cirúrgicas do mesmo tipo permanecem na comanda', () => {
    const result = applySurgeryServiceLinesToComandaItems({
      petId: PET,
      items: [
        apptItem({ originId: 'appt-cir-1', typeId: CIRURGIA, description: 'Curativo cirúrgico', amount: 50 }),
        apptItem({ originId: 'appt-cir-2', typeId: CIRURGIA, description: 'Curativo cirúrgico', amount: 50 }),
      ],
      surgSvcList: [
        {
          id: 'surg-svc-1',
          surgery_id: 'surg-1',
          hub_service_type_id: CIRURGIA,
          hub_appointment_service_id: 'appt-cir-1',
          service_name: 'Curativo cirúrgico',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'surg-svc-2',
          surgery_id: 'surg-1',
          hub_service_type_id: CIRURGIA,
          hub_appointment_service_id: 'appt-cir-2',
          service_name: 'Curativo cirúrgico',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(result.items).toHaveLength(2);
    expect(result.subtotal).toBe(100);
    expect(result.items.every((it) => it.origin_type === 'surgery_service')).toBe(true);
  });

  it('F: alteração de preço da execução atualiza a linha correspondente, sem criar outra', () => {
    const first = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [],
      encSvcList: [
        {
          id: 'enc-curativo-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    const updated = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: first.items,
      encSvcList: [
        {
          id: 'enc-curativo-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 2,
          unit_amount: 50,
        },
      ],
    });
    expect(updated.items).toHaveLength(1);
    expect(updated.items[0]?.origin_id).toBe('enc-curativo-1');
    expect(updated.items[0]?.quantity).toBe(2);
    expect(updated.subtotal).toBe(100);
  });

  it('G: remover um dos dois curativos preserva o restante', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [],
      encSvcList: [
        {
          id: 'enc-curativo-2',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]?.origin_id).toBe('enc-curativo-2');
    expect(merged.subtotal).toBe(50);
  });

  it('H: linha clínica histórica sem vínculo não colapsa duas execuções ambíguas da agenda', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [
        apptItem({ originId: 'appt-curativo-1', typeId: CURATIVO, description: 'Curativo', amount: 50 }),
        apptItem({ originId: 'appt-curativo-2', typeId: CURATIVO, description: 'Curativo', amount: 50 }),
      ],
      encSvcList: [
        {
          id: 'enc-historico',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    const appointmentLines = merged.items.filter((it) => it.origin_type === 'appointment_service');
    expect(appointmentLines).toHaveLength(2);
    expect(merged.items.some((it) => it.origin_id === 'enc-historico')).toBe(false);
    expect(merged.subtotal).toBe(100);
  });

  it('H2: um único par histórico 1:1 sem vínculo não duplica a cobrança', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-consulta', typeId: CONSULTA, description: 'Consulta', amount: 180 })],
      encSvcList: [
        {
          id: 'enc-historico',
          hub_service_type_id: CONSULTA,
          hub_appointment_service_id: null,
          service_name: 'Consulta',
          quantity: 1,
          unit_amount: 180,
        },
      ],
    });
    expect(merged.items).toHaveLength(1);
    expect(merged.subtotal).toBe(180);
    expect(merged.items[0]?.origin_type).toBe('encounter_service');
  });

  it('J: dois pets com o mesmo tipo preservam as duas execuções', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [
        apptItem({
          originId: 'appt-pet-2',
          typeId: CURATIVO,
          description: 'Curativo',
          amount: 50,
          petId: 'pet-2',
        }),
      ],
      encSvcList: [
        {
          id: 'enc-pet-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(merged.items).toHaveLength(2);
    expect(merged.subtotal).toBe(100);
  });

  it('proteção: consulta da agenda e hemograma extra permanecem duas cobranças distintas', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-consulta', typeId: CONSULTA, description: 'Consulta', amount: 180 })],
      encSvcList: [
        {
          id: 'enc-hemo',
          hub_service_type_id: 'svc-hemo',
          hub_appointment_service_id: null,
          service_name: 'Hemograma',
          quantity: 1,
          unit_amount: 90,
        },
      ],
    });
    expect(merged.items).toHaveLength(2);
    expect(merged.subtotal).toBe(270);
  });
});

describe('1A caracterização — comissão por linha, não por tipo', () => {
  it('K: duas linhas do mesmo tipo geram duas comissões independentes', () => {
    const rule = matchRuleForLine(
      [
        {
          id: 'r-curativo',
          hub_service_type_id: CURATIVO,
          hub_inventory_item_id: null,
          service_group: null,
          basis: 'percent_of_sale',
          rate: 10,
        },
      ],
      { hub_service_type_id: CURATIVO, hub_inventory_item_id: null, item_kind: 'service' },
      null,
    );
    const first = computeCommissionAmount(rule, 50, 1);
    const second = computeCommissionAmount(rule, 50, 1);
    expect(first).toBe(5);
    expect(second).toBe(5);
    expect(first + second).toBe(10);
  });
});
