import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/hubComandaApi', () => ({
  hubComandaApi: {
    checkout: vi.fn(),
  },
}));

vi.mock('../../api/hubRecebeApi', () => ({
  hubRecebeApi: {
    createIntent: vi.fn(),
    getStatus: vi.fn(),
    prepareComandaReceivables: vi.fn(),
  },
}));

import { hubComandaApi } from '../../api/hubComandaApi';
import { hubRecebeApi } from '../../api/hubRecebeApi';
import {
  ensureRecebeComandaLink,
  ensureRecebeBundleLink,
  isRecebeConfigured,
} from './recebeLinkActions';

describe('recebeLinkActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('isRecebeConfigured true só com active_configured', async () => {
    vi.mocked(hubRecebeApi.getStatus).mockResolvedValue({
      addon: {
        slug: 'petmi_recebe',
        product_status: 'active_configured',
        grant_status: 'active',
        feature_enabled: true,
      },
      config: { status: 'ready' },
    });
    await expect(isRecebeConfigured('c1')).resolves.toBe(true);

    vi.mocked(hubRecebeApi.getStatus).mockResolvedValue({
      addon: {
        slug: 'petmi_recebe',
        product_status: 'active_awaiting_config',
        grant_status: 'active',
        feature_enabled: true,
      },
      config: null,
      checkout: { eligible_providers: ['mercadopago'], providers: [] },
    });
    await expect(isRecebeConfigured('c1')).resolves.toBe(true);

    vi.mocked(hubRecebeApi.getStatus).mockResolvedValue({
      addon: {
        slug: 'petmi_recebe',
        product_status: 'active_awaiting_config',
        grant_status: 'active',
        feature_enabled: true,
      },
      config: null,
    });
    await expect(isRecebeConfigured('c1')).resolves.toBe(false);

    vi.mocked(hubRecebeApi.getStatus).mockResolvedValue({
      addon: {
        slug: 'petmi_recebe',
        product_status: 'active_configured',
        grant_status: 'active',
        feature_enabled: true,
      },
      config: { status: 'ready' },
      checkout: { eligible_providers: [], providers: [] },
    });
    await expect(isRecebeConfigured('c1')).resolves.toBe(false);

    vi.mocked(hubRecebeApi.getStatus).mockResolvedValue({
      addon: {
        slug: 'petmi_recebe',
        product_status: 'active_configured',
        grant_status: 'active',
        feature_enabled: false,
      },
      config: { status: 'ready' },
      checkout: { eligible_providers: [], providers: [] },
    });
    await expect(isRecebeConfigured('c1')).resolves.toBe(false);
  });

  it('ensureRecebeComandaLink prepara os recebíveis da comanda e usa todos os retornados', async () => {
    vi.mocked(hubRecebeApi.prepareComandaReceivables).mockResolvedValue({
      receivable_ids: ['rec1', 'rec-novo'],
      billed: true,
      reused_open_intent: false,
      open_intent: null,
    });
    vi.mocked(hubRecebeApi.createIntent).mockResolvedValue({
      intent: {
        id: 'i1',
        status: 'open',
        provider: 'infinitepay',
        source_type: 'comanda',
        source_id: 'cmd1',
        amount_cents: 100,
        checkout_url: 'https://pay.example/1',
        valid_until: '2026-12-08T00:00:00Z',
        order_nsu: 'nsu1',
        created_at: '2026-12-07T00:00:00Z',
      },
      reused: false,
    });

    const res = await ensureRecebeComandaLink({
      clinicId: 'clinic',
      comandaId: 'cmd1',
      receivableIds: ['rec1'],
    });

    expect(hubComandaApi.checkout).not.toHaveBeenCalled();
    expect(hubRecebeApi.prepareComandaReceivables).toHaveBeenCalledWith(
      'cmd1',
      expect.objectContaining({ clinic_id: 'clinic' }),
    );
    expect(hubRecebeApi.createIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        clinic_id: 'clinic',
        source_type: 'comanda',
        source_id: 'cmd1',
        receivable_ids: ['rec1', 'rec-novo'],
      }),
    );
    expect(res.checkout_url).toBe('https://pay.example/1');
    expect(res.handed_off).toBe(true);
  });

  it('ensureRecebeComandaLink sem receivable prepara o faturamento e depois cria o link', async () => {
    vi.mocked(hubRecebeApi.prepareComandaReceivables).mockResolvedValue({
      receivable_ids: ['rec-new'],
      billed: true,
      reused_open_intent: false,
      open_intent: null,
    });
    vi.mocked(hubRecebeApi.createIntent).mockResolvedValue({
      intent: {
        id: 'i2',
        status: 'open',
        provider: 'infinitepay',
        source_type: 'comanda',
        source_id: 'cmd2',
        amount_cents: 200,
        checkout_url: 'https://pay.example/2',
        valid_until: '2026-12-08T00:00:00Z',
        order_nsu: 'nsu2',
        created_at: '2026-12-07T00:00:00Z',
      },
      reused: true,
    });

    const res = await ensureRecebeComandaLink({
      clinicId: 'clinic',
      comandaId: 'cmd2',
      receivableIds: [],
      dueDate: '2026-12-07',
    });

    expect(hubRecebeApi.prepareComandaReceivables).toHaveBeenCalledWith(
      'cmd2',
      expect.objectContaining({
        clinic_id: 'clinic',
        due_date: '2026-12-07',
      }),
    );
    expect(hubRecebeApi.createIntent).toHaveBeenCalledWith(
      expect.objectContaining({ receivable_ids: ['rec-new'] }),
    );
    expect(res.handed_off).toBe(true);
    expect(res.reused).toBe(true);
  });

  it('ensureRecebeBundleLink exige receivable_ids', async () => {
    await expect(
      ensureRecebeBundleLink({
        clinicId: 'clinic',
        bundleId: 'b1',
        receivableIds: [],
      }),
    ).rejects.toThrow(/sem recebíveis/i);
    expect(hubRecebeApi.createIntent).not.toHaveBeenCalled();
  });
});
