import React, { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { getApiBaseUrl } from '@petimi/web-core';

/**
 * Redirect complementar pós-pagamento InfinitePay (P0).
 * Enfileira confirmação no backend; não confia só nos query params.
 */
const InfinitePayReturnPage: React.FC = () => {
  const [params] = useSearchParams();
  const [msg, setMsg] = useState('Confirmando pagamento…');

  useEffect(() => {
    const payload = {
      order_nsu: params.get('order_nsu'),
      transaction_nsu: params.get('transaction_nsu'),
      slug: params.get('slug'),
      receipt_url: params.get('receipt_url'),
      capture_method: params.get('capture_method'),
      event: 'paid',
    };
    const base = getApiBaseUrl().replace(/\/$/, '');
    void fetch(`${base}/api/public/recebe/infinitepay/redirect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error('fail');
        setMsg('Pagamento recebido. A clínica confirmará a baixa em instantes.');
      })
      .catch(() => {
        setMsg(
          'Não foi possível registrar o retorno automaticamente. Se você pagou, guarde o comprovante e avise a clínica.',
        );
      });
  }, [params]);

  return (
    <div style={{ maxWidth: 480, margin: '48px auto', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 22, marginBottom: 12 }}>Petmi Recebe</h1>
      <p>{msg}</p>
      {params.get('receipt_url') ? (
        <p>
          <a href={params.get('receipt_url')!} target="_blank" rel="noreferrer">
            Ver comprovante
          </a>
        </p>
      ) : null}
      <p style={{ marginTop: 24 }}>
        <Link to="/">Voltar</Link>
      </p>
    </div>
  );
};

export default InfinitePayReturnPage;
