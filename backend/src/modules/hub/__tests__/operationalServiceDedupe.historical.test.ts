/**
 * Fase 1A.3 — comandas históricas ambíguas.
 * O comportamento desejado: não empilhar espelho da agenda com linha clínica
 * sem vínculo quando o pareamento não é 1:1. Sem pareamento arbitrário.
 */
import {
  applyEncounterServiceLinesToComandaItems,
  applySurgeryServiceLinesToComandaItems,
} from '../hubComandasController';

const PET = 'pet-1';
const CURATIVO = 'svc-curativo';
const CONSULTA = 'svc-consulta';

function apptItem(opts: {
  originId: string;
  typeId: string;
  amount: number;
  petId?: string;
}) {
  return {
    pet_id: opts.petId ?? PET,
    item_kind: 'service' as const,
    hub_service_type_id: opts.typeId,
    hub_inventory_item_id: null,
    hub_inventory_lot_id: null,
    description: 'Serviço',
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

describe('1A.3 histórico ambíguo — merge da comanda', () => {
  it('1 agenda + 1 clínica sem vínculo continua 1:1 e não aumenta o total', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-consulta', typeId: CONSULTA, amount: 180 })],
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
  });

  it('2 agendas + 1 clínica sem vínculo não empilha terceira cobrança', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [
        apptItem({ originId: 'appt-cur-1', typeId: CURATIVO, amount: 50 }),
        apptItem({ originId: 'appt-cur-2', typeId: CURATIVO, amount: 50 }),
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
    expect(merged.subtotal).toBe(100);
    expect(merged.items).toHaveLength(2);
    expect(merged.items.every((it) => it.origin_type === 'appointment_service')).toBe(true);
  });

  it('2 agendas + 2 clínicas sem vínculo não geram quatro cobranças', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [
        apptItem({ originId: 'appt-cur-1', typeId: CURATIVO, amount: 50 }),
        apptItem({ originId: 'appt-cur-2', typeId: CURATIVO, amount: 50 }),
      ],
      encSvcList: [
        {
          id: 'enc-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'enc-2',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(merged.subtotal).toBe(100);
    expect(merged.items).toHaveLength(2);
  });

  it('pets diferentes não entram no mesmo grupo ambíguo', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-pet-2', typeId: CURATIVO, amount: 50, petId: 'pet-2' })],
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

  it('adoção explícita + extra manual continua duas cobranças', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-cur-1', typeId: CURATIVO, amount: 50 })],
      encSvcList: [
        {
          id: 'enc-adotado',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: 'appt-cur-1',
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'enc-extra',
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
    expect(merged.items.every((it) => it.origin_type === 'encounter_service')).toBe(true);
  });

  it('1 agenda + 2 clínicas sem vínculo não empilha terceira cobrança', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [apptItem({ originId: 'appt-cur-1', typeId: CURATIVO, amount: 50 })],
      encSvcList: [
        {
          id: 'enc-1',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
        {
          id: 'enc-2',
          hub_service_type_id: CURATIVO,
          hub_appointment_service_id: null,
          service_name: 'Curativo',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(merged.subtotal).toBe(50);
    expect(merged.items).toHaveLength(1);
    expect(merged.items[0]?.origin_type).toBe('appointment_service');
  });

  it('item manual permanece quando o grupo clínico é ambíguo', () => {
    const merged = applyEncounterServiceLinesToComandaItems({
      petId: PET,
      items: [
        apptItem({ originId: 'appt-cur-1', typeId: CURATIVO, amount: 50 }),
        apptItem({ originId: 'appt-cur-2', typeId: CURATIVO, amount: 50 }),
        {
          ...apptItem({ originId: 'manual-1', typeId: CURATIVO, amount: 20 }),
          origin_type: 'manual',
          origin_id: null,
          description: 'Item manual',
        },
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
    expect(merged.items.some((it) => it.origin_type === 'manual')).toBe(true);
    expect(merged.subtotal).toBe(120);
  });

  it('cirurgia histórica ambígua também não empilha espelho e ficha', () => {
    const merged = applySurgeryServiceLinesToComandaItems({
      petId: PET,
      items: [
        apptItem({ originId: 'appt-cir-1', typeId: 'svc-cir', amount: 50 }),
        apptItem({ originId: 'appt-cir-2', typeId: 'svc-cir', amount: 50 }),
      ],
      surgSvcList: [
        {
          id: 'surg-historico',
          surgery_id: 'surg-1',
          hub_service_type_id: 'svc-cir',
          hub_appointment_service_id: null,
          service_name: 'Curativo cirúrgico',
          quantity: 1,
          unit_amount: 50,
        },
      ],
    });
    expect(merged.subtotal).toBe(100);
    expect(merged.items).toHaveLength(2);
  });
});
