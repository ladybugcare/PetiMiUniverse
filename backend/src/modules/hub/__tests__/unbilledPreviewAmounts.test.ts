import { describe, expect, it } from 'vitest';
import {
  appointmentServicesSubtotal,
  coalesceUnbilledList,
  groomingExtrasSubtotal,
  hospitalizationOriginSubtotal,
  hospitalizationsForAppointment,
  hospitalizationsForEncounter,
  quotePreviewFinalAmount,
  resetUnbilledListInflightForTests,
  unbilledListCacheKey,
} from '../unbilledPreviewAmounts';

describe('unbilledPreviewAmounts', () => {
  it('soma serviços aplicados e extras do banho', () => {
    expect(
      appointmentServicesSubtotal([
        { sale_amount_applied: 80, hub_service_types: { sale_amount: 70 } },
        { sale_amount_applied: null, hub_service_types: { sale_amount: 50 } },
      ]),
    ).toBe(130);
    expect(groomingExtrasSubtotal([{ sale_amount_snapshot: 25 }, { sale_amount_snapshot: 10 }])).toBe(35);
  });

  it('usa total do orçamento sem linhas e aplica desconto quando há linhas', () => {
    expect(quotePreviewFinalAmount({ id: 'q1', total_amount: 90 }, [])).toBe(90);
    expect(
      quotePreviewFinalAmount(
        { id: 'q2', total_amount: 200, discount_kind: 'percent', discount_value: 10 },
        [{ line_total: 100 }, { line_total: 50 }],
      ),
    ).toBe(135);
  });

  it('liga internação ao encounter pelo encounter ou pelo appointment espelhado', () => {
    const hosps = [
      { id: 'h1', hub_encounter_id: 'e1', hub_appointment_id: null },
      { id: 'h2', hub_encounter_id: null, hub_appointment_id: 'a1' },
      { id: 'h3', hub_encounter_id: 'e2', hub_appointment_id: 'a2' },
    ];
    expect(hospitalizationsForEncounter(hosps, 'e1', 'a1').map((h) => h.id).sort()).toEqual(['h1', 'h2']);
    expect(hospitalizationsForAppointment(hosps, 'a2').map((h) => h.id)).toEqual(['h3']);
  });

  it('soma diária e cobranças confirmadas da internação', () => {
    const now = new Date('2026-12-20T12:00:00.000Z');
    const subtotal = hospitalizationOriginSubtotal(
      [
        {
          id: 'h1',
          pet_id: 'p1',
          status: 'discharged',
          admitted_at: '2026-12-18T12:00:00.000Z',
          discharged_at: '2026-12-20T12:00:00.000Z',
          daily_hub_service_type_id: 'svc-daily',
          daily_unit_amount: 100,
        },
      ],
      [
        {
          id: 'c1',
          hospitalization_id: 'h1',
          quantity: 1,
          unit_amount: 40,
          service_name: 'Medicação',
        },
      ],
      now,
    );
    expect(subtotal).toBeGreaterThan(40);
  });

  it('compartilha a lista em voo', async () => {
    resetUnbilledListInflightForTests();
    let calls = 0;
    let release: (n: number) => void = () => undefined;
    const factory = () => {
      calls += 1;
      return new Promise<number>((resolve) => {
        release = resolve;
      });
    };
    const key = unbilledListCacheKey('clinic', 'unit');
    const a = coalesceUnbilledList(key, factory);
    const b = coalesceUnbilledList(key, factory);
    expect(calls).toBe(1);
    release(31);
    await expect(Promise.all([a, b])).resolves.toEqual([31, 31]);
  });
});
