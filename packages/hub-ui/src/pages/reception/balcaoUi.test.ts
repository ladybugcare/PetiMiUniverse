import { describe, expect, it } from 'vitest';
import type { ReceptionBoardItem } from '../../api/hubReceptionApi';
import {
  chargeServiceLabel,
  custodyTimeLabel,
  isAttentionBlocking,
  kindLabel,
  petInitials,
  pillClass,
  waitLabel,
} from './balcaoUi';

function item(
  partial: Partial<ReceptionBoardItem> & Pick<ReceptionBoardItem, 'kind'>,
): ReceptionBoardItem {
  return {
    id: '1',
    source_type: 'grooming_event',
    source_id: 'ev1',
    status: 'open',
    context: {},
    opened_at: '2026-11-28T12:00:00.000Z',
    resolved_at: null,
    resolution: null,
    pet: { id: 'p1', name: 'Thor' },
    guardian: { id: 'g1', full_name: 'Ana', phone: null },
    charge_pending: null,
    ...partial,
  };
}

describe('balcaoUi — autorizar_extra urgente', () => {
  it('marca autorizar_extra como bloqueante', () => {
    expect(isAttentionBlocking(item({ kind: 'autorizar_extra' }))).toBe(true);
    expect(isAttentionBlocking(item({ kind: 'lt_falha' }))).toBe(true);
    expect(isAttentionBlocking(item({ kind: 'encaminhar' }))).toBe(false);
  });

  it('rótulo e pill de urgência', () => {
    expect(kindLabel(item({ kind: 'autorizar_extra' }))).toBe('Autorizar extra');
    expect(pillClass(item({ kind: 'autorizar_extra' }))).toContain('hub-reception__pill--failure');
  });
});

describe('balcaoUi — leitura rápida no card', () => {
  it('mostra iniciais sem prefixo de demo', () => {
    expect(petInitials('[Demo Clínica] Amora')).toBe('AM');
    expect(petInitials('Spike')).toBe('SP');
    expect(petInitials('Ana Clara')).toBe('AC');
  });

  it('tira o nome do pet do rótulo da cobrança', () => {
    expect(chargeServiceLabel('Banho & Tosa — Banho — [Demo Clínica] Amora', '[Demo Clínica] Amora')).toBe(
      'Banho & Tosa — Banho',
    );
    expect(chargeServiceLabel('Clínica — aaaaaaa', 'Bidu')).toBe('Clínica — aaaaaaa');
  });

  it('prioriza horário da agenda na chegada', () => {
    expect(
      custodyTimeLabel(
        item({
          kind: 'chegada',
          context: { starts_at: '2026-12-19T12:00:00.000Z' },
        }),
      ),
    ).toMatch(/^\d{2}:\d{2}$/);
  });

  it('resume esperas longas em dias', () => {
    const iso = new Date(Date.now() - 50 * 60 * 60 * 1000).toISOString();
    expect(waitLabel(iso)).toBe('há 2 dias');
  });
});
