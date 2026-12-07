import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  MessageCircle,
  RefreshCw,
  Ban,
} from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubLoading } from '../../components/HubLoading';
import { useAlert } from '../../components/AlertProvider';
import { hubRecebeApi, type HubRecebeIntent } from '../../api/hubRecebeApi';
import {
  buildWhatsAppMessageRecebeCheckout,
  formatBrlLabel,
  guardianFirstName,
  waMeUrlWithText,
} from './hubComandaShareUtils';
import {
  ensureRecebeBundleLink,
  ensureRecebeComandaLink,
  type RecebeLinkCustomer,
} from './recebeLinkActions';
import '../clientes/clientes.css';
import './hub-finance-page.css';

type Props = {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  sourceType: 'comanda' | 'charge_bundle';
  sourceId: string;
  receivableIds?: string[] | null;
  guardianId?: string | null;
  customer?: RecebeLinkCustomer;
  amountHint?: number | null;
  dueDateLabel?: string;
  /** Após gerar/cancelar — ex.: recarregar comanda. */
  onChanged?: () => void;
  /** Notifica quando há intent open com checkout (ex.: sync aba WhatsApp). */
  onIntentReady?: (intent: HubRecebeIntent) => void;
};

function brlFromCents(cents: number) {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function statusLabel(status: string): string {
  switch (status) {
    case 'open':
      return 'Link ativo';
    case 'cancelled_locally':
      return 'Cancelado';
    case 'superseded':
      return 'Substituído';
    case 'expired':
      return 'Expirado';
    case 'creating':
    case 'creation_unknown':
      return 'Gerando…';
    default:
      return status;
  }
}

/**
 * Side panel — gerar, copiar, WhatsApp e cancelar cobrança Petmi Recebe.
 */
export const RecebePaymentSidePanel: React.FC<Props> = ({
  open,
  onClose,
  clinicId,
  sourceType,
  sourceId,
  receivableIds,
  guardianId,
  customer,
  amountHint,
  dueDateLabel,
  onChanged,
  onIntentReady,
}) => {
  const { hasPermission } = usePermissions();
  const { showError, showSuccess } = useAlert();
  const canCreate = hasPermission('hub.recebe.create');

  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState<HubRecebeIntent | null>(null);
  const [message, setMessage] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedMsg, setCopiedMsg] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const firstName = useMemo(() => guardianFirstName(customer?.name), [customer?.name]);

  const amountLabel = useMemo(() => {
    if (intent?.amount_cents != null) return brlFromCents(Number(intent.amount_cents));
    if (amountHint != null) return formatBrlLabel(amountHint);
    return formatBrlLabel(0);
  }, [amountHint, intent?.amount_cents]);

  const syncMessage = useCallback(
    (checkoutUrl: string, amount: string) => {
      setMessage(
        buildWhatsAppMessageRecebeCheckout(firstName, checkoutUrl, amount, dueDateLabel),
      );
    },
    [dueDateLabel, firstName],
  );

  const applyIntent = useCallback(
    (next: HubRecebeIntent | null) => {
      setIntent(next);
      if (next?.checkout_url && next.status === 'open') {
        syncMessage(next.checkout_url, brlFromCents(Number(next.amount_cents || 0)));
        onIntentReady?.(next);
      } else if (!next?.checkout_url) {
        setMessage('');
      }
    },
    [onIntentReady, syncMessage],
  );

  const loadOpenIntent = useCallback(async () => {
    if (!clinicId || !sourceId) return;
    setLoading(true);
    try {
      const { intents } = await hubRecebeApi.listIntents(clinicId, sourceType, sourceId);
      const openIntent =
        intents.find((i) => i.status === 'open' && i.checkout_url) ||
        intents.find((i) => i.status === 'open') ||
        null;
      applyIntent(openIntent);
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar cobrança online');
      setIntent(null);
      setMessage('');
    } finally {
      setLoading(false);
    }
  }, [applyIntent, clinicId, showError, sourceId, sourceType]);

  useEffect(() => {
    if (!open) return;
    setConfirmCancel(false);
    void loadOpenIntent();
  }, [open, loadOpenIntent]);

  const onGenerate = async (forceNew = false) => {
    if (!canCreate) return;
    setBusy(true);
    try {
      const res =
        sourceType === 'charge_bundle'
          ? await ensureRecebeBundleLink({
              clinicId,
              bundleId: sourceId,
              receivableIds: (receivableIds ?? []).filter(Boolean),
              description: `Cobrança lote ${String(sourceId).slice(0, 8).toUpperCase()}`,
              guardianId,
              customer,
              forceNew,
            })
          : await ensureRecebeComandaLink({
              clinicId,
              comandaId: sourceId,
              receivableIds,
              description: `Cobrança comanda ${String(sourceId).slice(0, 8).toUpperCase()}`,
              guardianId,
              customer,
              forceNew,
            });
      applyIntent(res.intent);
      showSuccess(
        forceNew && !res.reused
          ? 'Link atualizado'
          : res.reused
            ? 'Link reutilizado'
            : 'Link de pagamento gerado',
      );
      onChanged?.();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível gerar o link');
    } finally {
      setBusy(false);
    }
  };

  const onCopyLink = async () => {
    if (!intent?.checkout_url) return;
    try {
      await navigator.clipboard.writeText(intent.checkout_url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1500);
      showSuccess('Link copiado');
    } catch {
      showError('Não foi possível copiar o link');
    }
  };

  const onCopyMessage = async () => {
    if (!message.trim()) return;
    try {
      await navigator.clipboard.writeText(message);
      setCopiedMsg(true);
      setTimeout(() => setCopiedMsg(false), 1500);
      showSuccess('Mensagem copiada');
    } catch {
      showError('Não foi possível copiar a mensagem');
    }
  };

  const onWhatsApp = () => {
    if (!message.trim()) {
      showError('Gere o link antes de enviar a mensagem');
      return;
    }
    const wa = waMeUrlWithText(customer?.phone_number, message);
    if (!wa) {
      showError('Cadastre um telefone válido no tutor para abrir o WhatsApp');
      return;
    }
    window.open(wa, '_blank', 'noopener,noreferrer');
  };

  const onCancel = async () => {
    if (!intent?.id || !canCreate) return;
    if (!confirmCancel) {
      setConfirmCancel(true);
      return;
    }
    setBusy(true);
    try {
      const res = await hubRecebeApi.cancelIntent(intent.id, clinicId);
      setIntent(res.intent);
      setMessage('');
      setConfirmCancel(false);
      showSuccess(res.already ? 'Cobrança já estava cancelada' : 'Cobrança online cancelada');
      onChanged?.();
    } catch (e: unknown) {
      const err = e as Error & { error?: string; body?: { error?: string } };
      showError(err.body?.error || err.error || err.message || 'Não foi possível cancelar');
    } finally {
      setBusy(false);
    }
  };

  const isActive = intent?.status === 'open' && Boolean(intent.checkout_url);
  const phoneOk = Boolean(waMeUrlWithText(customer?.phone_number, 'x'));

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title="Pagamento online"
      titleIcon={<Link2 size={18} strokeWidth={2} aria-hidden />}
      subtitle="Petmi Recebe · InfinitePay"
      size="default"
      contentKey={`${sourceType}:${sourceId}`}
      footer={
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="hub-clientes__btn hub-clientes__btn--ghost" onClick={onClose}>
            Fechar
          </button>
          {canCreate ? (
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary"
              disabled={busy || loading}
              onClick={() => void onGenerate(isActive)}
            >
              <RefreshCw size={16} aria-hidden />
              {busy ? 'Aguarde…' : isActive ? 'Atualizar link' : 'Gerar link'}
            </button>
          ) : null}
        </div>
      }
    >
      {loading ? (
        <HubLoading variant="block" label="Carregando cobrança online…" />
      ) : (
        <div className="hub-recebe-panel" style={{ display: 'grid', gap: 16 }}>
          <section
            style={{
              padding: 12,
              borderRadius: 10,
              border: '1px solid #f0ebe6',
              background: '#faf8f6',
            }}
          >
            <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#2d1e1c' }}>
              {intent ? statusLabel(String(intent.status)) : 'Sem link gerado'}
            </p>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
              {intent
                ? `${amountLabel} · válido até ${new Date(intent.valid_until).toLocaleString('pt-BR')}`
                : 'Gere o link para cobrar o tutor no checkout InfinitePay.'}
            </p>
          </section>

          {isActive ? (
            <section style={{ display: 'grid', gap: 8 }}>
              <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#2d1e1c' }}>Ações do link</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--secondary"
                  disabled={busy}
                  onClick={() => void onCopyLink()}
                >
                  {copiedLink ? <Check size={16} /> : <Copy size={16} />}
                  {copiedLink ? 'Copiado' : 'Copiar link'}
                </button>
                <a
                  className="hub-clientes__btn hub-clientes__btn--secondary"
                  href={intent!.checkout_url!}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink size={16} />
                  Abrir checkout
                </a>
              </div>
            </section>
          ) : null}

          <section style={{ display: 'grid', gap: 8 }}>
            <label style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#2d1e1c' }} htmlFor="recebe-wa-msg">
              Mensagem para o tutor
            </label>
            <textarea
              id="recebe-wa-msg"
              className="hub-clientes__input"
              rows={8}
              value={message}
              disabled={!isActive || busy}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={
                isActive
                  ? 'Mensagem com o link de pagamento…'
                  : 'Gere o link para montar a mensagem automaticamente.'
              }
              style={{ resize: 'vertical', lineHeight: 1.45 }}
            />
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--secondary"
                disabled={!isActive || busy || !message.trim()}
                onClick={() => void onCopyMessage()}
              >
                {copiedMsg ? <Check size={16} /> : <Copy size={16} />}
                {copiedMsg ? 'Mensagem copiada' : 'Copiar mensagem'}
              </button>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary"
                disabled={!isActive || busy || !message.trim() || !phoneOk}
                title={
                  !phoneOk
                    ? 'Cadastre o telefone do tutor para usar o WhatsApp'
                    : 'Abrir WhatsApp com a mensagem'
                }
                onClick={onWhatsApp}
              >
                <MessageCircle size={16} />
                Enviar no WhatsApp
              </button>
            </div>
            {!phoneOk ? (
              <p style={{ margin: 0, fontSize: 12, color: '#7a6060' }}>
                Sem telefone no tutor: use «Copiar mensagem» ou atualize o cadastro.
              </p>
            ) : null}
          </section>

          {canCreate && intent && intent.status === 'open' ? (
            <section
              style={{
                paddingTop: 8,
                borderTop: '1px solid #f0ebe6',
                display: 'grid',
                gap: 8,
              }}
            >
              {confirmCancel ? (
                <>
                  <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#2d1e1c' }}>
                    Confirmar cancelamento?
                  </p>
                  <p style={{ margin: 0, fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
                    O link deixa de valer no Hub. O checkout na InfinitePay pode ainda abrir, mas o
                    pagamento não será alocado automaticamente. Não estorna pagamento já confirmado.
                  </p>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--ghost"
                      disabled={busy}
                      onClick={() => setConfirmCancel(false)}
                    >
                      Voltar
                    </button>
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--secondary"
                      disabled={busy}
                      onClick={() => void onCancel()}
                      style={{ color: '#b91c1c', borderColor: '#fecaca' }}
                    >
                      <Ban size={16} />
                      {busy ? 'Cancelando…' : 'Sim, cancelar cobrança'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p style={{ margin: 0, fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
                    Cancelar invalida o link no Hub. Não estorna pagamento já confirmado.
                  </p>
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--ghost"
                    disabled={busy}
                    onClick={() => setConfirmCancel(true)}
                    style={{ color: '#b91c1c', justifySelf: 'start' }}
                  >
                    <Ban size={16} />
                    Cancelar cobrança online
                  </button>
                </>
              )}
            </section>
          ) : intent && intent.status === 'cancelled_locally' ? (
            <p style={{ margin: 0, fontSize: 12, color: '#7a6060' }}>
              Cobrança online cancelada neste Hub.
            </p>
          ) : null}
        </div>
      )}
    </HubSidePanel>
  );
};

export default RecebePaymentSidePanel;
