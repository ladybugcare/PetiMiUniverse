import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, Link2, MessageCircle, RefreshCw } from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { hubRecebeApi, type HubRecebeIntent } from '../../api/hubRecebeApi';
import {
  buildWhatsAppMessageRecebeCheckout,
  formatBrlLabel,
  guardianFirstName,
  waMeUrlWithText,
} from './hubComandaShareUtils';
import {
  eligibleCheckoutProviders,
  ensureRecebeBundleLink,
  ensureRecebeComandaLink,
} from './recebeLinkActions';

type Props = {
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
  receivableIds: string[];
  description: string;
  guardianId?: string | null;
  customer?: { name?: string; email?: string; phone_number?: string };
  /** Rótulo de vencimento para mensagem WhatsApp (opcional). */
  dueDateLabel?: string;
  /** Notifica o pai quando leave_pending criou recebíveis (ex.: reload da comanda). */
  onReceivablesEnsured?: (receivableIds: string[]) => void;
  /** Após gerar/reutilizar intent com checkout_url. */
  onIntentReady?: (intent: HubRecebeIntent) => void;
};

function brlFromCents(cents: number) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Painel Petmi Recebe nas telas pronto-para-envio.
 * Não substitui o link público PetiMi — só adiciona checkout InfinitePay quando o add-on está ready.
 */
export const RecebePaymentLinkPanel: React.FC<Props> = ({
  clinicId,
  sourceType,
  sourceId,
  receivableIds,
  description,
  guardianId,
  customer,
  dueDateLabel,
  onReceivablesEnsured,
  onIntentReady,
}) => {
  const { hasPermission } = usePermissions();
  const { showError, showSuccess } = useAlert();
  const canCreate = hasPermission('hub.recebe.create');
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState<HubRecebeIntent | null>(null);
  const [copied, setCopied] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [txnNsu, setTxnNsu] = useState('');
  const [slug, setSlug] = useState('');

  const refresh = useCallback(async () => {
    if (!clinicId || !sourceId) return;
    setLoading(true);
    try {
      const status = await hubRecebeApi.getStatus(clinicId);
      const isReady = eligibleCheckoutProviders(status).length > 0;
      setReady(isReady);
      if (!isReady) {
        setIntent(null);
        return;
      }
      const { intents } = await hubRecebeApi.listIntents(clinicId, sourceType, sourceId);
      const open = intents.find((i) => i.status === 'open' && i.checkout_url) || intents[0] || null;
      setIntent(open);
    } catch {
      setReady(false);
      setIntent(null);
    } finally {
      setLoading(false);
    }
  }, [clinicId, sourceId, sourceType]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const amountLabel = useMemo(() => {
    if (intent?.amount_cents != null) return brlFromCents(Number(intent.amount_cents || 0));
    return formatBrlLabel(0);
  }, [intent]);

  const firstName = useMemo(() => guardianFirstName(customer?.name), [customer?.name]);

  const whatsAppHref = useMemo(() => {
    if (!intent?.checkout_url) return null;
    const msg = buildWhatsAppMessageRecebeCheckout(
      firstName,
      intent.checkout_url,
      amountLabel,
      dueDateLabel,
    );
    return waMeUrlWithText(customer?.phone_number, msg);
  }, [amountLabel, customer?.phone_number, dueDateLabel, firstName, intent?.checkout_url]);

  if (loading || !ready) return null;

  const onGenerate = async () => {
    if (!canCreate) return;
    setBusy(true);
    try {
      const res =
        sourceType === 'comanda'
          ? await ensureRecebeComandaLink({
              clinicId,
              comandaId: sourceId,
              receivableIds,
              description,
              guardianId,
              customer,
            })
          : await ensureRecebeBundleLink({
              clinicId,
              bundleId: sourceId,
              receivableIds,
              description,
              guardianId,
              customer,
            });
      setIntent(res.intent);
      if (res.handed_off) {
        onReceivablesEnsured?.(res.receivable_ids);
      }
      onIntentReady?.(res.intent);
      showSuccess(res.reused ? 'Link de pagamento reutilizado' : 'Link de pagamento gerado');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível gerar o link');
    } finally {
      setBusy(false);
    }
  };

  const onCopy = async () => {
    if (!intent?.checkout_url) return;
    try {
      await navigator.clipboard.writeText(intent.checkout_url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      showError('Não foi possível copiar');
    }
  };

  const onWhatsApp = () => {
    if (!whatsAppHref) {
      showError('Cadastre um telefone válido no tutor para abrir o WhatsApp.');
      return;
    }
    window.open(whatsAppHref, '_blank', 'noopener,noreferrer');
  };

  const onVerify = async () => {
    if (!intent || !txnNsu.trim() || !slug.trim()) {
      showError('Informe transaction_nsu e slug do provedor');
      return;
    }
    setBusy(true);
    try {
      await hubRecebeApi.verifyManual({
        clinic_id: clinicId,
        order_nsu: intent.order_nsu,
        transaction_nsu: txnNsu.trim(),
        slug: slug.trim(),
      });
      showSuccess('Verificação enfileirada — confira o recebível em instantes');
      setVerifyOpen(false);
      await refresh();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Falha na verificação manual');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="hub-quote-ready__card" style={{ marginTop: 16 }}>
      <div className="hub-quote-ready__card-head">
        <Link2 size={18} strokeWidth={2} aria-hidden />
        <h3 className="hub-clientes__form-title" style={{ margin: 0 }}>
          Pagamento online (Petmi Recebe)
        </h3>
      </div>
      <p className="hub-servicos__margin-info" style={{ marginTop: 8 }}>
        Link InfinitePay separado do resumo da cobrança. O tutor paga no checkout do provedor.
      </p>

      {intent?.checkout_url ? (
        <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
          <div className="hub-servicos__margin-info">
            Status: <strong>{intent.status}</strong>
            {' · '}
            {brlFromCents(Number(intent.amount_cents || 0))}
            {' · válido até '}
            {new Date(intent.valid_until).toLocaleString('pt-BR')}
            {' · '}
            {intent.provider}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <button type="button" className="hub-btn hub-btn--secondary" onClick={() => void onCopy()}>
              {copied ? <Check size={16} /> : <Copy size={16} />}
              {copied ? 'Copiado' : 'Copiar link InfinitePay'}
            </button>
            <a
              className="hub-btn hub-btn--secondary"
              href={intent.checkout_url}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink size={16} />
              Abrir checkout
            </a>
            <button
              type="button"
              className="hub-btn hub-btn--secondary"
              disabled={!whatsAppHref}
              title={
                !whatsAppHref
                  ? 'Cadastre o telefone do tutor para usar o WhatsApp'
                  : 'Abrir WhatsApp com o link de pagamento'
              }
              onClick={onWhatsApp}
            >
              <MessageCircle size={16} />
              Enviar no WhatsApp
            </button>
            {canCreate && (
              <button
                type="button"
                className="hub-btn hub-btn--ghost"
                disabled={busy}
                onClick={() => void onGenerate()}
              >
                <RefreshCw size={16} />
                Atualizar / reutilizar
              </button>
            )}
            {canCreate && (
              <button
                type="button"
                className="hub-btn hub-btn--ghost"
                disabled={busy}
                onClick={() => setVerifyOpen((v) => !v)}
              >
                Verificar pagamento
              </button>
            )}
          </div>
          {verifyOpen ? (
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              <label className="hub-servicos__margin-info">
                transaction_nsu
                <input
                  className="hub-input"
                  value={txnNsu}
                  onChange={(e) => setTxnNsu(e.target.value)}
                  placeholder="NSU da transação InfinitePay"
                />
              </label>
              <label className="hub-servicos__margin-info">
                slug
                <input
                  className="hub-input"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="slug / invoice_slug"
                />
              </label>
              <button
                type="button"
                className="hub-btn hub-btn--secondary"
                disabled={busy}
                onClick={() => void onVerify()}
              >
                Confirmar via payment_check
              </button>
            </div>
          ) : null}
        </div>
      ) : (
        canCreate && (
          <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
            {sourceType === 'comanda' && !receivableIds.length ? (
              <p className="hub-servicos__margin-info" style={{ margin: 0 }}>
                Sem recebível ainda — ao gerar o link, a comanda será enviada ao financeiro
                automaticamente e o checkout InfinitePay será criado.
              </p>
            ) : null}
            <button
              type="button"
              className="hub-btn hub-btn--primary"
              disabled={busy || (sourceType === 'charge_bundle' && !receivableIds.length)}
              onClick={() => void onGenerate()}
            >
              {busy ? 'Gerando…' : 'Gerar link de pagamento'}
            </button>
          </div>
        )
      )}
    </section>
  );
};

export default RecebePaymentLinkPanel;
