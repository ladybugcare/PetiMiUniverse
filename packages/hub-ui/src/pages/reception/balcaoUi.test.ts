import { describe, expect, it } from 'vitest';
import type { ReceptionBoardItem } from '../../api/hubReceptionApi';
import { isAttentionBlocking, kindLabel, pillClass } from './balcaoUi';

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
