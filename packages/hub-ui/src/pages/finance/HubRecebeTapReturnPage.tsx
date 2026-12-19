import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { getStoredClinicId } from '@petimi/web-core';
import { hubRecebeApi } from '../../api/hubRecebeApi';

/**
 * Retorno visual do InfiniteTap. Persiste sinal fraco e não liquida.
 */
const HubRecebeTapReturnPage: React.FC = () => {
  const [params] = useSearchParams();
  const clinicId = getStoredClinicId();
  const [msg, setMsg] = useState('Registrando retorno do InfinitePay…');

  useEffect(() => {
    const handoffId =
      params.get('handoff') ||
      (() => {
        try {
          return sessionStorage.getItem('hub_tap_handoff_id');
        } catch {
          return null;
        }
      })();
    if (!clinicId || !handoffId) {
      setMsg('Retorno recebido. Volte ao caixa e confirme o NSU se o pagamento foi aprovado.');
      return;
    }
    void hubRecebeApi
      .returnTapHandoff({
        clinic_id: clinicId,
        handoff_id: handoffId,
        order_id: params.get('order_id') || undefined,
        nsu: params.get('nsu') || undefined,
        aut: params.get('aut') || undefined,
        card_brand: params.get('card_brand') || undefined,
        handle: params.get('handle') || undefined,
        merchant_document: params.get('merchant_document') || undefined,
        warning: params.get('warning') || undefined,
      })
      .then(() => {
        setMsg(
          params.get('warning')
            ? 'O InfinitePay devolveu um aviso. Confira o app e o caixa antes de confirmar.'
            : 'Retorno registrado. A clínica ainda precisa confirmar o pagamento no caixa.',
        );
      })
      .catch(() => {
        setMsg(
          'Não foi possível registrar o retorno automaticamente. Se o pagamento foi aprovado, informe o NSU no caixa.',
        );
      });
  }, [clinicId, params]);

  return (
    <div style={{ maxWidth: 480, margin: '48px auto', padding: 24, fontFamily: 'system-ui, sans-serif' }}>
      <h1 style={{ fontSize: 22, marginBottom: 12 }}>Petmi Recebe · retorno</h1>
      <p>{msg}</p>
      {params.get('nsu') ? <p>NSU: {params.get('nsu')}</p> : null}
      <p style={{ marginTop: 24 }}>
        <Link to="/hub/caixa">Voltar ao Hub</Link>
      </p>
    </div>
  );
};

export default HubRecebeTapReturnPage;
