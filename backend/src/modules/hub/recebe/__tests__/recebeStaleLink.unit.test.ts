import { buildInboxDedupeKey } from '../recebeInbox.js';

describe('recebe stale / inbox helpers', () => {
  it('dedupe diferencia webhook vs redirect vs manual_verify', () => {
    const base = {
      provider: 'infinitepay',
      orderNsu: 'o1',
      transactionNsu: 't1',
      eventType: 'paid',
      slug: 's1',
    };
    const a = buildInboxDedupeKey({ ...base, source: 'webhook' });
    const b = buildInboxDedupeKey({ ...base, source: 'redirect' });
    const c = buildInboxDedupeKey({ ...base, source: 'manual_verify' });
    expect(a).not.toBe(b);
    expect(b).not.toBe(c);
    expect(a).toHaveLength(64);
  });
});
