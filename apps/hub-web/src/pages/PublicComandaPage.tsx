import React, { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { getApiBaseUrl } from '@petimi/web-core';
import { HubComandaPublicView, type HubPublicComandaResponse } from '@petimi/hub-ui';
import '../../../../packages/hub-ui/src/pages/orcamentos/orcamentos-page.css';

/** Mock só em DEV (`?preview=1`) para validar UI sem API/CORS. */
const DEV_PREVIEW_PAYLOAD: HubPublicComandaResponse = {
  comanda: {
    id: '8161775a-0908-4cdc-aaf3-e53f3717dbb5',
    status: 'aberta',
    opened_at: '2026-12-08T12:41:55.000Z',
    subtotal_amount: 200,
    discount_amount: 30,
    total_amount: 170,
    client_notes: null,
    clinic: {
      name: 'Clínica Ladybug',
      photo_url: '/just-logo.png',
      phone: '11999990000',
      address: 'Rua das Palmeiras, 120',
      city: 'São Paulo',
      state: 'SP',
    },
    guardian: {
      full_name: 'Maria Silva',
    },
  },
  items: [
    {
      id: 'item-1',
      description: 'Banho Premium',
      pet_id: 'pet-1',
      pet_name: 'Nina',
      quantity: 1,
      unit_amount: 120,
      discount_amount: 0,
      line_total: 120,
      sort_order: 0,
      item_kind: 'service',
    } as HubPublicComandaResponse['items'][number],
    {
      id: 'item-2',
      description: 'Hidratação',
      pet_id: 'pet-1',
      pet_name: 'Nina',
      quantity: 1,
      unit_amount: 30,
      discount_amount: 0,
      line_total: 30,
      sort_order: 1,
      item_kind: 'service',
    } as HubPublicComandaResponse['items'][number],
    {
      id: 'item-3',
      description: 'Corte de unhas',
      pet_id: 'pet-2',
      pet_name: 'Thor',
      quantity: 1,
      unit_amount: 20,
      discount_amount: 0,
      line_total: 20,
      sort_order: 2,
      item_kind: 'service',
    } as HubPublicComandaResponse['items'][number],
  ],
  pets: [
    {
      id: 'pet-1',
      name: 'Nina',
      species: 'Cão',
      breed: 'Golden Retriever',
      size_tier: 'grande',
      avatar_url: null,
    },
    {
      id: 'pet-2',
      name: 'Thor',
      species: 'Cão',
      breed: 'SRD',
      size_tier: 'medio',
      avatar_url: null,
    },
  ],
  paid_total: 0,
  balance_due: 170,
  payment_checkout_url: 'https://checkout.infinitepay.io/preview',
};

const PublicComandaPage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const [searchParams] = useSearchParams();
  const [payload, setPayload] = useState<HubPublicComandaResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const t = token?.trim();
    if (!t) {
      setErr('Link inválido');
      setLoading(false);
      return;
    }

    if (import.meta.env.DEV && searchParams.get('preview') === '1') {
      setPayload(DEV_PREVIEW_PAYLOAD);
      setErr(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    void fetch(`${getApiBaseUrl()}/api/public/comandas/${encodeURIComponent(t)}`)
      .then(async (r) => {
        const data = (await r.json().catch(() => ({}))) as HubPublicComandaResponse & { error?: string };
        if (!r.ok) throw new Error(data.error || 'Não foi possível carregar a comanda');
        return data;
      })
      .then((data) => {
        if (!cancelled) {
          setPayload(data);
          setErr(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setErr((e as Error)?.message || 'Erro');
          setPayload(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, searchParams]);

  if (loading) {
    return (
      <div className="hub-public-quote">
        <div className="hub-public-quote__state" role="status">
          <p className="hub-public-quote__state-title">Carregando…</p>
          <p className="hub-public-quote__state-text">Um momento enquanto obtemos a comanda.</p>
        </div>
      </div>
    );
  }

  if (err || !payload) {
    return (
      <div className="hub-public-quote">
        <div className="hub-public-quote__state" role="alert">
          <p className="hub-public-quote__state-title">Não foi possível mostrar a comanda</p>
          <p className="hub-public-quote__state-text">{err || 'Comanda não encontrada ou link inválido.'}</p>
        </div>
      </div>
    );
  }

  return <HubComandaPublicView payload={payload} />;
};

export default PublicComandaPage;
