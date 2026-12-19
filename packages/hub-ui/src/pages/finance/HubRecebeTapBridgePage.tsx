import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { getStoredClinicId } from '@petimi/web-core';
import { hubRecebeApi } from '../../api/hubRecebeApi';

function brlFromCents(cents: number) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Bridge autenticada do QR InfiniteTap.
 * Login é exigido pela rota. Claim único. Não liquida o recebível.
 */
const HubRecebeTapBridgePage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const clinicId = getStoredClinicId();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [deeplink, setDeeplink] = useState<string | null>(null);
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [handoffId, setHandoffId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      if (!clinicId || !token) {
        setError('Sessão ou QR inválido. Entre no Hub desta clínica e leia o QR de novo.');
        setBusy(false);
        return;
      }
      try {
        const claimed = await hubRecebeApi.claimTapHandoff(clinicId, token);
        if (cancelled) return;
        setDeeplink(claimed.deeplink);
        setAmountCents(claimed.amount_cents);
        setHandoffId(claimed.handoff_id);
        try {
          sessionStorage.setItem('hub_tap_handoff_id', claimed.handoff_id);
        } catch {
          /* ignore */
        }
        window.location.href = claimed.deeplink;
      } catch (e: unknown) {
        if (cancelled) return;
        const err = e as Error & { body?: { error?: string } };
        setError(err.body?.error || err.message || 'Não foi possível abrir o InfinitePay');
      } finally {
        if (!cancelled) setBusy(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [clinicId, token]);

  return (
    <div style={{ maxWidth: 480, margin: '48px auto', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 22, marginBottom: 12 }}>Petmi Recebe · aproximação</h1>
      {busy ? <p>Preparando a cobrança no InfinitePay…</p> : null}
      {error ? <p>{error}</p> : null}
      {amountCents != null ? (
        <p>
          Valor: <strong>{brlFromCents(amountCents)}</strong>
        </p>
      ) : null}
      {deeplink ? (
        <p>
          <a href={deeplink}>Abrir InfinitePay</a>
        </p>
      ) : null}
      <p style={{ marginTop: 16, color: '#555', lineHeight: 1.45 }}>
        O retorno do aplicativo só atualiza o status. A clínica confirma o pagamento no caixa.
      </p>
      <p style={{ marginTop: 24 }}>
        <Link to={handoffId ? `/hub/recebe/tap/retorno?handoff=${encodeURIComponent(handoffId)}` : '/hub/caixa'}>
          Voltar ao Hub
        </Link>
      </p>
    </div>
  );
};

export default HubRecebeTapBridgePage;
