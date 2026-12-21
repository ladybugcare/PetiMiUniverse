import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { hubRecebeApi } from '../../api/hubRecebeApi';
import { useNoReferrer } from './tapDeviceKey';

const RETURN_FIELDS = [
  'order_id',
  'nsu',
  'aut',
  'card_brand',
  'handle',
  'merchant_document',
  'warning',
  'amount',
  'payment_method',
  'installments',
] as const;

/**
 * Retorno visual do InfiniteTap, sem login.
 * O sucesso só aparece depois que a API confirma a gravação.
 * O retorno não liquida o recebível.
 */
const HubRecebeTapReturnPage: React.FC = () => {
  const [params] = useSearchParams();
  const [msg, setMsg] = useState('Registrando retorno do InfinitePay…');
  const [state, setState] = useState<'pending' | 'saved' | 'failed'>('pending');
  const [busy, setBusy] = useState(false);

  const handoffId = params.get('handoff');
  const credential = params.get('rt') || undefined;

  const send = useCallback(async () => {
    if (!handoffId) {
      setState('failed');
      setMsg(
        'Não foi possível identificar a cobrança deste retorno. Se o pagamento foi aprovado, informe o NSU no caixa.',
      );
      return;
    }
    setBusy(true);
    setState('pending');
    setMsg('Registrando retorno do InfinitePay…');
    const payload: Record<string, string> = {};
    for (const key of RETURN_FIELDS) {
      const value = params.get(key);
      if (value) payload[key] = value;
    }
    try {
      const out = await hubRecebeApi.returnPublicTapHandoff({
        handoff_id: handoffId,
        return_credential: credential,
        ...payload,
      });
      if (!out.persisted) throw new Error('Retorno não confirmado');
      setState('saved');
      if (out.conflict) {
        setMsg('Retorno registrado com dados diferentes do retorno anterior. O caixa deve conferir o comprovante.');
      } else if (params.get('warning')) {
        setMsg('Retorno registrado. O InfinitePay devolveu um aviso. Confira o app e o caixa antes de confirmar.');
      } else {
        setMsg('Retorno registrado. A clínica ainda precisa confirmar o pagamento no caixa.');
      }
    } catch {
      setState('failed');
      setMsg(
        'Não foi possível registrar o retorno. Tente enviar novamente. Se o pagamento foi aprovado, o caixa também pode informar o NSU manualmente.',
      );
    } finally {
      setBusy(false);
    }
  }, [credential, handoffId, params]);

  useEffect(() => {
    useNoReferrer();
    void send();
  }, [send]);

  return (
    <div style={{ maxWidth: 480, margin: '48px auto', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 22, marginBottom: 12 }}>Petmi Recebe · retorno</h1>
      <p role="status">{msg}</p>
      {params.get('nsu') ? <p>NSU: {params.get('nsu')}</p> : null}
      {params.get('aut') ? <p>AUT: {params.get('aut')}</p> : null}
      {state === 'failed' && handoffId ? (
        <button type="button" disabled={busy} onClick={() => void send()} style={{ padding: '10px 16px' }}>
          {busy ? 'Enviando…' : 'Tentar enviar novamente'}
        </button>
      ) : null}
      <p style={{ marginTop: 24, color: '#555', lineHeight: 1.45 }}>
        Este retorno não lança o pagamento. A confirmação é feita por um usuário autenticado no caixa.
      </p>
    </div>
  );
};

export default HubRecebeTapReturnPage;
