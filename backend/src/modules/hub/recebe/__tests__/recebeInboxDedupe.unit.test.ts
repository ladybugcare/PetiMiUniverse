import { buildInboxDedupeKey } from '../recebeInbox.js';

describe('buildInboxDedupeKey', () => {
  it('é estável para mesmos ids', () => {
    const a = buildInboxDedupeKey({
      provider: 'infinitepay',
      source: 'webhook',
      orderNsu: 'o1',
      transactionNsu: 't1',
      eventType: 'paid',
      slug: 's1',
    });
    const b = buildInboxDedupeKey({
      provider: 'infinitepay',
      source: 'webhook',
      orderNsu: 'o1',
      transactionNsu: 't1',
      eventType: 'paid',
      slug: 's1',
    });
    expect(a).toBe(b);
  });

  it('diferencia transaction', () => {
    const a = buildInboxDedupeKey({
      provider: 'infinitepay',
      source: 'webhook',
      orderNsu: 'o1',
      transactionNsu: 't1',
      eventType: 'paid',
      slug: 's1',
    });
    const b = buildInboxDedupeKey({
      provider: 'infinitepay',
      source: 'webhook',
      orderNsu: 'o1',
      transactionNsu: 't2',
      eventType: 'paid',
      slug: 's1',
    });
    expect(a).not.toBe(b);
  });
});
