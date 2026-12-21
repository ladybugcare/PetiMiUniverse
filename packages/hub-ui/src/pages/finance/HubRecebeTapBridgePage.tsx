import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { hubRecebeApi } from '../../api/hubRecebeApi';
import { getOrCreateTapDeviceKey, readTapDeviceKey, useNoReferrer } from './tapDeviceKey';

function brlFromCents(cents: number) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function errorMessage(e: unknown, fallback: string) {
  const err = e as Error & { body?: { error?: string } };
  return err.body?.error || err.message || fallback;
}

/**
 * Bridge pública do QR InfiniteTap.
 * Abrir a página apenas consulta a cobrança. O claim ocorre no botão Abrir InfinitePay.
 * Não exige login e não liquida o recebível.
 */
const HubRecebeTapBridgePage: React.FC = () => {
  const { token } = useParams<{ token: string }>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [deeplink, setDeeplink] = useState<string | null>(null);
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [method, setMethod] = useState<string | null>(null);
  const [installments, setInstallments] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [sameDevice, setSameDevice] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    useNoReferrer();
    let cancelled = false;
    async function run() {
      if (!token) {
        setError('QR inválido.');
        setLoading(false);
        return;
      }
      try {
        const preview = await hubRecebeApi.previewPublicTapHandoff(token);
        if (cancelled) return;
        setAmountCents(preview.amount_cents);
        setMethod(preview.payment_method);
        setInstallments(preview.installments);
        setStatus(preview.status);
        const device = await readTapDeviceKey(token);
        setSameDevice(Boolean(device) && (preview.status === 'claimed' || preview.status === 'returned'));
        if (preview.status === 'pending' && (preview.expired || !preview.intent_open)) {
          setUnavailable(true);
          setError(preview.expired ? 'QR InfiniteTap expirado. Peça um novo QR no caixa.' : 'Esta cobrança não está aberta.');
        } else if (['expired', 'cancelled'].includes(preview.status)) {
          setUnavailable(true);
          setError('Este QR InfiniteTap não está mais disponível. Volte ao caixa.');
        }
      } catch (e: unknown) {
        if (!cancelled) setError(errorMessage(e, 'Não foi possível consultar esta cobrança'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const openInfinitePay = async () => {
    if (!token || busy) return;
    setBusy(true);
    setError(null);
    try {
      const deviceKey = await getOrCreateTapDeviceKey(token);
      const claimed = await hubRecebeApi.claimPublicTapHandoff(token, deviceKey);
      setDeeplink(claimed.deeplink);
      setAmountCents(claimed.amount_cents);
      setStatus(claimed.status);
      setSameDevice(true);
      window.location.href = claimed.deeplink;
    } catch (e: unknown) {
      setError(errorMessage(e, 'Não foi possível abrir o InfinitePay'));
    } finally {
      setBusy(false);
    }
  };

  const canOpen = !loading && !unavailable && Boolean(token) && (status === 'pending' || sameDevice);

  return (
    <div style={{ maxWidth: 480, margin: '48px auto', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 22, marginBottom: 12 }}>Petmi Recebe · aproximação</h1>
      {loading ? <p>Consultando a cobrança…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {amountCents != null ? (
        <p>
          Valor: <strong>{brlFromCents(amountCents)}</strong>
        </p>
      ) : null}
      {method ? (
        <p>
          Meio: <strong>{method === 'debit' ? 'Débito' : 'Crédito'}</strong>
          {method !== 'debit' && installments ? ` · ${installments}x` : ''}
        </p>
      ) : null}
      {canOpen ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void openInfinitePay()}
          style={{ marginTop: 12, padding: '12px 18px', fontSize: 16, cursor: busy ? 'wait' : 'pointer' }}
        >
          {busy ? 'Abrindo…' : sameDevice ? 'Abrir InfinitePay novamente' : 'Abrir InfinitePay'}
        </button>
      ) : null}
      {!canOpen && !loading && status === 'claimed' && !sameDevice ? (
        <p>Este QR já foi usado em outro aparelho. Volte ao caixa para conferir a cobrança.</p>
      ) : null}
      {deeplink ? (
        <p>
          <a href={deeplink} rel="noreferrer">
            Se o aplicativo não abrir, toque aqui
          </a>
        </p>
      ) : null}
      <p style={{ marginTop: 16, color: '#555', lineHeight: 1.45 }}>
        O retorno do aplicativo só atualiza o status. A clínica confirma o pagamento no caixa.
      </p>
    </div>
  );
};

export default HubRecebeTapBridgePage;
