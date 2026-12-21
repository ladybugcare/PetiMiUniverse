import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import QRCode from 'react-qr-code';
import {
  Check,
  Copy,
  CreditCard,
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
import {
  hubRecebeApi,
  type HubRecebeIntent,
  type HubRecebeTapHandoff,
  type HubRecebeTapTransaction,
} from '../../api/hubRecebeApi';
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
import {
  TAP_CANCEL_COPY,
  isHubMobileViewport,
  shouldShowTapCta,
  tapPanelPhase,
  tapStatusLabel,
  tokenFromTapQrUrl,
} from './recebeTapUi';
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
  /** Renderiza o conteúdo dentro do painel de cobrança, sem abrir outro side panel. */
  embedded?: boolean;
  /** Canal escolhido no seletor do painel de cobrança. */
  channel?: 'link' | 'tap';
  saleDate?: string | null;
  saleDateReason?: string | null;
  grouping?: 'all' | 'by_pet';
  tutorItemsGroupIndex?: number | null;
  onStateChange?: (state: RecebeEmbeddedState) => void;
};

export type RecebeEmbeddedState = {
  loading: boolean;
  busy: boolean;
  channel: 'link' | 'tap';
  primaryLabel: string | null;
  primaryDisabled: boolean;
  primaryVisible: boolean;
  hasOpenIntent: boolean;
  intentChannel: 'link' | 'tap' | null;
  needsRegularization: boolean;
  tapEnabled: boolean;
};

export type RecebePaymentHandle = {
  runPrimary: () => void;
};

export type RecebeChannel = 'manual' | 'link' | 'tap';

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

function ymdLocalToday(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Side panel — gerar, copiar, WhatsApp e cancelar cobrança Petmi Recebe.
 */
export const RecebePaymentSidePanel = forwardRef<RecebePaymentHandle, Props>(function RecebePaymentSidePanel({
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
  embedded = false,
  channel,
  saleDate,
  saleDateReason,
  grouping,
  tutorItemsGroupIndex,
  onStateChange,
}, ref) {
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
  const [tapEnabled, setTapEnabled] = useState(false);
  const [mode, setMode] = useState<'link' | 'tap'>('link');
  const [tapMethod, setTapMethod] = useState<'credit' | 'debit'>('credit');
  const [tapInstallments, setTapInstallments] = useState(1);
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<HubRecebeTapHandoff | null>(null);
  const [transaction, setTransaction] = useState<HubRecebeTapTransaction | null>(null);
  const [confirmNsu, setConfirmNsu] = useState('');
  const [confirmAut, setConfirmAut] = useState('');
  const nsuEdited = useRef(false);
  const autEdited = useRef(false);
  const [receiptAmount, setReceiptAmount] = useState('');
  const [receiptMethod, setReceiptMethod] = useState<'' | 'credit' | 'debit'>('');
  const [receiptInstallments, setReceiptInstallments] = useState('');
  const receiptEdited = useRef(false);

  const firstName = useMemo(() => guardianFirstName(customer?.name), [customer?.name]);
  const showTap = shouldShowTapCta({ sourceType, tapEnabled, canCreate });
  const isTapIntent = intent?.channel === 'infinite_tap';
  const mobile = isHubMobileViewport();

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

  const pollTap = useCallback(
    async (intentId: string) => {
      const status = await hubRecebeApi.getTapIntent(intentId, clinicId);
      applyIntent(status.intent);
      setHandoff(status.handoff);
      setTransaction(status.transaction);
      const payload = status.handoff?.return_payload || {};
      if (payload.nsu && !nsuEdited.current) setConfirmNsu(String(payload.nsu));
      else if (status.transaction?.transaction_nsu && !nsuEdited.current) {
        setConfirmNsu(String(status.transaction.transaction_nsu));
      }
      if (payload.aut && !autEdited.current) setConfirmAut(String(payload.aut));
      if (!receiptEdited.current) {
        if (payload.amount && Number.isFinite(Number(payload.amount))) {
          setReceiptAmount((Number(payload.amount) / 100).toFixed(2).replace('.', ','));
        }
        const returnedMethod = String(payload.payment_method || '').toLowerCase();
        if (returnedMethod === 'debit' || returnedMethod === 'debit_card') setReceiptMethod('debit');
        if (returnedMethod === 'credit' || returnedMethod === 'credit_card') setReceiptMethod('credit');
        if (payload.installments) setReceiptInstallments(String(payload.installments));
      }
      return status;
    },
    [applyIntent, clinicId],
  );

  const loadOpenIntent = useCallback(async () => {
    if (!clinicId || !sourceId) return;
    setLoading(true);
    try {
      const status = await hubRecebeApi.getStatus(clinicId);
      setTapEnabled(Boolean(status.tap_enabled));
      const { intents } = await hubRecebeApi.listIntents(clinicId, sourceType, sourceId);
      const openTap = intents.find((i) => i.status === 'open' && i.channel === 'infinite_tap') || null;
      const latestTap =
        openTap ||
        intents.find(
          (i) =>
            i.channel === 'infinite_tap' &&
            ['cancelled_locally', 'expired', 'superseded', 'completed'].includes(String(i.status)),
        ) ||
        null;
      const hasOpen = intents.some((i) => i.status === 'open');
      let recoverableTap = openTap;
      if (!recoverableTap && !hasOpen && sourceType === 'comanda' && latestTap) {
        const previous = await hubRecebeApi.getTapIntent(latestTap.id, clinicId);
        const txn = previous.transaction;
        const unresolved =
          txn &&
          (['unallocated', 'partially_allocated', 'needs_review'].includes(String(txn.accounting_status)) ||
            txn.provider_status === 'refund_reported');
        const lateCandidate =
          !txn &&
          ['cancelled_locally', 'expired', 'superseded'].includes(String(latestTap.status)) &&
          ['claimed', 'returned', 'cancelled', 'expired'].includes(String(previous.handoff?.status || '')) &&
          Boolean(previous.handoff?.claimed_at || previous.handoff?.status === 'returned');
        if (unresolved || lateCandidate) recoverableTap = latestTap;
      }
      const openIntent =
        recoverableTap ||
        intents.find((i) => i.status === 'open' && i.checkout_url) ||
        intents.find((i) => i.status === 'open') ||
        null;
      applyIntent(openIntent);
      if (recoverableTap) {
        setMode('tap');
        const tapStatus = await pollTap(recoverableTap.id);
        const payload = (recoverableTap.request_payload || tapStatus.intent.request_payload || {}) as Record<
          string,
          unknown
        >;
        if (payload.payment_method === 'debit') setTapMethod('debit');
        if (payload.installments) setTapInstallments(Number(payload.installments) || 1);
        setQrUrl(null);
      } else {
        const activeLink = Boolean(openIntent && openIntent.status === 'open' && openIntent.checkout_url);
        setMode(embedded && channel === 'tap' && !activeLink ? 'tap' : 'link');
        setQrUrl(null);
        setHandoff(null);
        setTransaction(null);
      }
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar cobrança online');
      setIntent(null);
      setMessage('');
    } finally {
      setLoading(false);
    }
  }, [applyIntent, channel, clinicId, embedded, pollTap, showError, sourceId, sourceType]);

  useEffect(() => {
    if (!open) return;
    setConfirmCancel(false);
    void loadOpenIntent();
  }, [open, loadOpenIntent]);

  const draftKey = intent?.id ? `hub_tap_confirm_draft:${clinicId}:${intent.id}` : null;

  useEffect(() => {
    nsuEdited.current = false;
    autEdited.current = false;
    receiptEdited.current = false;
    setConfirmNsu('');
    setConfirmAut('');
    setReceiptAmount('');
    setReceiptMethod('');
    setReceiptInstallments('');
    if (!draftKey) return;
    try {
      const raw = window.sessionStorage.getItem(draftKey);
      if (!raw) return;
      const draft = JSON.parse(raw) as Record<string, unknown>;
      if (draft.nsuEdited === true && typeof draft.nsu === 'string') {
        nsuEdited.current = true;
        setConfirmNsu(draft.nsu);
      }
      if (draft.autEdited === true && typeof draft.aut === 'string') {
        autEdited.current = true;
        setConfirmAut(draft.aut);
      }
      if (draft.receiptEdited === true) {
        receiptEdited.current = true;
        if (typeof draft.amount === 'string') setReceiptAmount(draft.amount);
        if (draft.method === 'credit' || draft.method === 'debit' || draft.method === '') {
          setReceiptMethod(draft.method);
        }
        if (typeof draft.installments === 'string') setReceiptInstallments(draft.installments);
      }
    } catch {
      /* rascunho local indisponível: o formulário segue com o retorno salvo no servidor */
    }
  }, [draftKey]);

  useEffect(() => {
    if (!draftKey) return;
    if (!nsuEdited.current && !autEdited.current && !receiptEdited.current) return;
    try {
      window.sessionStorage.setItem(
        draftKey,
        JSON.stringify({
          nsuEdited: nsuEdited.current,
          nsu: confirmNsu,
          autEdited: autEdited.current,
          aut: confirmAut,
          receiptEdited: receiptEdited.current,
          amount: receiptAmount,
          method: receiptMethod,
          installments: receiptInstallments,
        }),
      );
    } catch {
      /* armazenamento local indisponível */
    }
  }, [confirmAut, confirmNsu, draftKey, receiptAmount, receiptInstallments, receiptMethod]);

  useEffect(() => {
    if (!open || !isTapIntent || !intent?.id || transaction) return;
    const timer = window.setInterval(() => {
      void pollTap(intent.id).catch(() => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [intent?.id, isTapIntent, open, pollTap, transaction]);

  const resolveReceivableIds = async (): Promise<string[]> => {
    if (sourceType !== 'comanda') return (receivableIds ?? []).filter(Boolean);
    const prepared = await hubRecebeApi.prepareComandaReceivables(sourceId, {
      clinic_id: clinicId,
      sale_date: saleDate ?? null,
      sale_date_reason: saleDateReason ?? null,
      due_date: ymdLocalToday(),
      grouping: grouping ?? 'all',
      tutor_items_group_index: tutorItemsGroupIndex ?? null,
    });
    return (prepared.receivable_ids ?? []).filter(Boolean);
  };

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
              saleDate,
              saleDateReason,
              grouping,
              tutorItemsGroupIndex,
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

  const onGenerateTap = async () => {
    if (!canCreate || sourceType !== 'comanda') return;
    setBusy(true);
    try {
      const ids = await resolveReceivableIds();
      if (!ids.length) throw new Error('Não há recebível em aberto para cobrar');
      const created = await hubRecebeApi.createTapIntent({
        clinic_id: clinicId,
        source_type: 'comanda',
        source_id: sourceId,
        receivable_ids: ids,
        payment_method: tapMethod,
        installments: tapMethod === 'debit' ? 1 : tapInstallments,
        guardian_id: guardianId,
      });
      applyIntent(created.intent);
      setQrUrl(created.qr_url);
      setMode('tap');
      setHandoff({
        id: created.handoff_id,
        status: 'pending',
        expires_at: created.handoff_expires_at,
      });
      showSuccess('Cobrança por aproximação gerada');
      onChanged?.();
      const token = tokenFromTapQrUrl(created.qr_url);
      if (mobile && token) {
        window.location.assign(`/hub/recebe/tap/${encodeURIComponent(token)}`);
      }
    } catch (e: unknown) {
      const err = e as Error & { body?: { error?: string } };
      showError(err.body?.error || err.message || 'Não foi possível iniciar a aproximação');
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
      const res = isTapIntent
        ? await hubRecebeApi.cancelTapIntent(intent.id, clinicId)
        : await hubRecebeApi.cancelIntent(intent.id, clinicId);
      setIntent(res.intent);
      setMessage('');
      setQrUrl(null);
      setConfirmCancel(false);
      showSuccess(res.already ? 'Cobrança já estava cancelada' : 'Cobrança cancelada');
      onChanged?.();
    } catch (e: unknown) {
      const err = e as Error & { error?: string; body?: { error?: string } };
      showError(err.body?.error || err.error || err.message || 'Não foi possível cancelar');
    } finally {
      setBusy(false);
    }
  };

  const onConfirmTap = async () => {
    if (!intent?.id || !confirmNsu.trim()) {
      showError('Informe o NSU da transação InfiniteTap');
      return;
    }
    setBusy(true);
    try {
      const payload = handoff?.return_payload || {};
      const amountText = receiptAmount.trim();
      const amountNumber = Number(
        amountText.includes(',') ? amountText.replace(/\./g, '').replace(',', '.') : amountText,
      );
      const installments = receiptMethod === 'debit' ? 1 : Number(receiptInstallments);
      if (!transaction && (!Number.isFinite(amountNumber) || amountNumber <= 0 || !receiptMethod || !Number.isInteger(installments) || installments < 1)) {
        showError('Informe o valor, o meio e as parcelas que constam no comprovante');
        return;
      }
      const out = await hubRecebeApi.confirmTapIntent(intent.id, {
        clinic_id: clinicId,
        nsu: confirmNsu.trim(),
        aut: confirmAut.trim() || null,
        ...(transaction
          ? {}
          : {
              amount_cents: Math.round(amountNumber * 100),
              capture_method: receiptMethod === 'debit' ? 'debit_card' : 'credit_card',
              installments,
            }),
        handle: payload.handle || null,
        merchant_document: payload.merchant_document || null,
      });
      if (out.allocated) {
        showSuccess('Pagamento confirmado e lançado no caixa');
        if (draftKey) {
          try {
            window.sessionStorage.removeItem(draftKey);
          } catch {
            /* armazenamento local indisponível */
          }
        }
        onChanged?.();
      } else {
        const reasonMessages: Record<string, string> = {
          allocation_failed: 'O pagamento foi registrado, mas o lançamento falhou. Use “Tentar lançar novamente”.',
          allocation_incomplete: 'O pagamento foi registrado, mas o lançamento ficou incompleto. Use “Tentar lançar novamente”.',
          needs_review: 'Pagamento registrado para revisão em Financeiro → Pendências — pagamento online.',
          external_refund: 'Esta transação tem estorno externo. Regularize em Financeiro → Pendências — pagamento online.',
        };
        showError(
          (out.reason && reasonMessages[out.reason]) ||
            'Pagamento registrado para revisão, sem baixa automática',
        );
      }
      await pollTap(intent.id);
    } catch (e: unknown) {
      const err = e as Error & { body?: { error?: string } };
      showError(err.body?.error || err.message || 'Não foi possível confirmar');
    } finally {
      setBusy(false);
    }
  };

  const isActive = intent?.status === 'open' && Boolean(intent.checkout_url);
  const phoneOk = Boolean(waMeUrlWithText(customer?.phone_number, 'x'));
  const tapPhase = tapPanelPhase({
    intentStatus: intent?.status,
    handoffStatus: handoff?.status,
    allocated: transaction?.accounting_status === 'allocated',
    hasReturnNsu: Boolean(handoff?.return_payload?.nsu),
  });
  const tapToken = tokenFromTapQrUrl(qrUrl);

  useEffect(() => {
    if (!embedded || !channel) return;
    if (isTapIntent) {
      setMode('tap');
      return;
    }
    if (isActive && intent?.channel !== 'infinite_tap') {
      setMode('link');
      return;
    }
    setMode(channel);
  }, [channel, embedded, intent?.channel, isActive, isTapIntent]);

  const needsRegularization = Boolean(
    isTapIntent &&
      ((transaction &&
        (['unallocated', 'partially_allocated', 'needs_review'].includes(String(transaction.accounting_status)) ||
          transaction.provider_status === 'refund_reported')) ||
        (!transaction &&
          intent &&
          intent.status !== 'open' &&
          (handoff?.claimed_at || ['claimed', 'returned'].includes(String(handoff?.status || ''))))),
  );

  const embeddedPrimaryLabel =
    mode === 'link' && !isTapIntent
      ? isActive
        ? 'Atualizar link'
        : 'Gerar link'
      : mode === 'tap' && !isTapIntent
        ? mobile
          ? 'Abrir InfinitePay'
          : 'Gerar QR Code'
        : null;

  useImperativeHandle(
    ref,
    () => ({
      runPrimary: () => {
        if (mode === 'link' && !isTapIntent) void onGenerate(isActive);
        else if (mode === 'tap' && !isTapIntent) void onGenerateTap();
      },
    }),
  );

  useEffect(() => {
    if (!onStateChange) return;
    onStateChange({
      loading,
      busy,
      channel: mode,
      primaryLabel: embeddedPrimaryLabel,
      primaryDisabled: busy || loading || !canCreate,
      primaryVisible: Boolean(embeddedPrimaryLabel) && canCreate && !(mode === 'tap' && sourceType !== 'comanda'),
      hasOpenIntent: Boolean(intent && ['open', 'creating', 'creation_unknown'].includes(String(intent.status))),
      intentChannel: intent ? (intent.channel === 'infinite_tap' ? 'tap' : 'link') : null,
      needsRegularization,
      tapEnabled: showTap,
    });
  }, [
    busy,
    canCreate,
    embeddedPrimaryLabel,
    intent,
    isTapIntent,
    loading,
    mode,
    needsRegularization,
    onStateChange,
    showTap,
    sourceType,
  ]);

  const panelBody = (
    <>
      {loading ? (
        <HubLoading variant="block" label="Carregando cobrança online…" />
      ) : (
        <div
          className={`hub-recebe-panel${embedded ? ' hub-recebe-panel--embedded' : ''}`}
          style={{ display: 'grid', gap: 16 }}
        >
          {!embedded && showTap && !isActive ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className={`hub-clientes__btn ${mode === 'link' ? 'hub-clientes__btn--primary' : 'hub-clientes__btn--secondary'}`}
                onClick={() => setMode('link')}
              >
                Link ao tutor
              </button>
              <button
                type="button"
                className={`hub-clientes__btn ${mode === 'tap' ? 'hub-clientes__btn--primary' : 'hub-clientes__btn--secondary'}`}
                onClick={() => setMode('tap')}
              >
                Aproximação
              </button>
            </div>
          ) : null}

          {mode === 'tap' || isTapIntent ? (
            <>
              <section
                style={{
                  padding: 12,
                  borderRadius: 10,
                  border: '1px solid #f0ebe6',
                  background: '#faf8f6',
                }}
              >
                <p style={{ margin: 0, fontSize: 13, fontWeight: 600, color: '#2d1e1c' }}>
                  {tapStatusLabel(tapPhase)}
                </p>
                <p style={{ margin: '4px 0 0', fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
                  {intent
                    ? `${amountLabel} · válido até ${new Date(intent.valid_until).toLocaleString('pt-BR')}`
                    : 'Cobre no celular da clínica. A baixa só ocorre depois da confirmação no caixa.'}
                </p>
              </section>

              {!isTapIntent ? (
                <section style={{ display: 'grid', gap: 8 }}>
                  <label style={{ fontSize: 13, fontWeight: 600 }} htmlFor="tap-method">
                    Meio
                  </label>
                  <select
                    id="tap-method"
                    className="hub-clientes__input"
                    value={tapMethod}
                    onChange={(e) => {
                      const next = e.target.value === 'debit' ? 'debit' : 'credit';
                      setTapMethod(next);
                      if (next === 'debit') setTapInstallments(1);
                    }}
                  >
                    <option value="credit">Crédito</option>
                    <option value="debit">Débito</option>
                  </select>
                  {tapMethod === 'credit' ? (
                    <>
                      <label style={{ fontSize: 13, fontWeight: 600 }} htmlFor="tap-installments">
                        Parcelas
                      </label>
                      <input
                        id="tap-installments"
                        className="hub-clientes__input"
                        type="number"
                        min={1}
                        max={12}
                        value={tapInstallments}
                        onChange={(e) => setTapInstallments(Math.max(1, Number(e.target.value) || 1))}
                      />
                    </>
                  ) : null}
                  {!embedded ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--primary"
                      disabled={busy}
                      onClick={() => void onGenerateTap()}
                    >
                      {busy ? 'Aguarde…' : mobile ? 'Abrir InfinitePay' : 'Gerar QR de aproximação'}
                    </button>
                  ) : null}
                </section>
              ) : null}

              {isTapIntent && qrUrl && !mobile ? (
                <section style={{ display: 'grid', gap: 8, justifyItems: 'center' }}>
                  <QRCode value={qrUrl} size={196} />
                  <p style={{ margin: 0, fontSize: 12, color: '#7a6060', textAlign: 'center' }}>
                    Leia com o celular da clínica. O QR não contém chave nem o aplicativo InfinitePay.
                  </p>
                </section>
              ) : null}

              {isTapIntent &&
              intent?.status === 'open' &&
              !qrUrl &&
              !transaction &&
              ['pending', 'expired'].includes(String(handoff?.status || '')) ? (
                <section style={{ display: 'grid', gap: 8 }}>
                  <p style={{ margin: 0, fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
                    {handoff?.status === 'expired'
                      ? 'O QR expirou antes de ser usado. Gere um novo QR para esta cobrança.'
                      : 'O QR já gerado continua válido até o vencimento. Reabrir o painel não troca esse QR. Se precisar exibi-lo de novo, gere outro QR; o anterior deixa de valer.'}
                  </p>
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--secondary"
                    disabled={busy}
                    onClick={() => {
                      if (
                        handoff?.status === 'pending' &&
                        !window.confirm('Gerar um novo QR invalida o QR anterior. Deseja continuar?')
                      ) {
                        return;
                      }
                      if (!intent?.id) return;
                      setBusy(true);
                      void hubRecebeApi
                        .reissueTapHandoff(intent.id, clinicId, handoff?.id)
                        .then((reissued) => {
                          setQrUrl(reissued.qr_url);
                          setHandoff({
                            id: reissued.handoff_id,
                            status: 'pending',
                            expires_at: reissued.handoff_expires_at,
                          });
                        })
                        .catch((e: unknown) => {
                          const err = e as Error & { body?: { error?: string } };
                          showError(err.body?.error || err.message || 'Não foi possível gerar outro QR');
                        })
                        .finally(() => setBusy(false));
                    }}
                  >
                    Gerar novo QR
                  </button>
                </section>
              ) : null}

              {isTapIntent &&
              !transaction &&
              !handoff?.return_payload?.nsu &&
              ['claimed', 'returned', 'cancelled', 'expired'].includes(String(handoff?.status || '')) ? (
                <p style={{ margin: 0, fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
                  Se o pagamento foi aprovado e o retorno não chegou ao Hub, confira o comprovante no
                  InfinitePay e informe o NSU manualmente abaixo.
                </p>
              ) : null}

              {isTapIntent && mobile && tapToken ? (
                <a
                  className="hub-clientes__btn hub-clientes__btn--primary"
                  href={`/hub/recebe/tap/${encodeURIComponent(tapToken)}`}
                >
                  Abrir InfinitePay
                </a>
              ) : null}

              {isTapIntent &&
              ((!transaction &&
                ['open', 'cancelled_locally', 'expired', 'superseded'].includes(String(intent?.status))) ||
                (transaction &&
                  ['unallocated', 'partially_allocated'].includes(String(transaction.accounting_status)) &&
                  transaction.provider_status !== 'refund_reported')) ? (
                <section style={{ display: 'grid', gap: 8 }}>
                  <p style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>
                    {transaction ? 'Concluir lançamento do pagamento' : 'Confirmar pagamento'}
                  </p>
                  <p style={{ margin: 0, fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
                    Confira NSU e comprovante no app InfinitePay. O retorno do celular não liquida
                    sozinho.
                  </p>
                  {intent && intent.status !== 'open' ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#92400e' }}>
                      Esta cobrança está {intent.status === 'cancelled_locally' ? 'cancelada' : 'encerrada'}.
                      Se o pagamento ocorreu mesmo assim, a confirmação será encaminhada para revisão.
                    </p>
                  ) : null}
                  {intent ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#7a6060' }}>
                      Cobrança esperada: {brlFromCents(Number(intent.amount_cents))} ·{' '}
                      {(intent.request_payload || {}).payment_method === 'debit' ? 'Débito' : 'Crédito'} ·{' '}
                      {Number((intent.request_payload || {}).installments || 1)}x
                    </p>
                  ) : null}
                  {handoff?.return_payload?.warning ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#92400e' }}>
                      O retorno do InfinitePay trouxe um aviso: {String(handoff.return_payload.warning)}
                    </p>
                  ) : null}
                  {handoff?.return_payload?.has_return_conflict ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#92400e' }}>
                      O celular enviou retornos com dados diferentes. Confira o comprovante.
                    </p>
                  ) : null}
                  <input
                    className="hub-clientes__input"
                    placeholder="NSU"
                    value={confirmNsu}
                    onChange={(e) => {
                      nsuEdited.current = true;
                      setConfirmNsu(e.target.value);
                    }}
                  />
                  <input
                    className="hub-clientes__input"
                    placeholder="AUT (opcional)"
                    value={confirmAut}
                    onChange={(e) => {
                      autEdited.current = true;
                      setConfirmAut(e.target.value);
                    }}
                  />
                  {!transaction ? (
                    <>
                      <input
                        className="hub-clientes__input"
                        placeholder="Valor do comprovante (R$)"
                        inputMode="decimal"
                        value={receiptAmount}
                        onChange={(e) => {
                          receiptEdited.current = true;
                          setReceiptAmount(e.target.value);
                        }}
                      />
                      <select
                        className="hub-clientes__input"
                        aria-label="Meio de pagamento do comprovante"
                        value={receiptMethod}
                        onChange={(e) => {
                          receiptEdited.current = true;
                          const next = e.target.value === 'debit' ? 'debit' : e.target.value === 'credit' ? 'credit' : '';
                          setReceiptMethod(next);
                          if (next === 'debit') setReceiptInstallments('1');
                        }}
                      >
                        <option value="">Meio do comprovante</option>
                        <option value="credit">Crédito</option>
                        <option value="debit">Débito</option>
                      </select>
                      <input
                        className="hub-clientes__input"
                        placeholder="Parcelas do comprovante"
                        type="number"
                        min={1}
                        max={12}
                        value={receiptInstallments}
                        disabled={receiptMethod === 'debit'}
                        onChange={(e) => {
                          receiptEdited.current = true;
                          setReceiptInstallments(e.target.value);
                        }}
                      />
                    </>
                  ) : null}
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--primary"
                    disabled={busy || !confirmNsu.trim()}
                    onClick={() => void onConfirmTap()}
                  >
                    {transaction ? 'Tentar lançar novamente' : 'Confirmar e lançar'}
                  </button>
                </section>
              ) : null}

              {isTapIntent && transaction?.accounting_status === 'needs_review' ? (
                <p style={{ margin: 0, fontSize: 12, color: '#92400e' }}>
                  Pagamento registrado para revisão em Financeiro → Pendências — pagamento online. Não houve
                  baixa automática.
                </p>
              ) : null}

              {isTapIntent &&
              transaction &&
              transaction.accounting_status === 'allocated' &&
              transaction.provider_status !== 'refund_reported' ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                  disabled={busy}
                  onClick={() => {
                    const notes = window.prompt(
                      'Descreva a evidência do estorno realizado no aplicativo InfinitePay:',
                    );
                    if (!notes || notes.trim().length < 5 || !intent?.id) return;
                    setBusy(true);
                    void hubRecebeApi
                      .reportTapExternalRefund(intent.id, clinicId, notes.trim())
                      .then(async () => {
                        showSuccess('Estorno externo registrado para regularização no Financeiro');
                        await pollTap(intent.id);
                      })
                      .catch((e: unknown) => {
                        const err = e as Error & { body?: { error?: string } };
                        showError(err.body?.error || err.message || 'Não foi possível registrar o estorno');
                      })
                      .finally(() => setBusy(false));
                  }}
                >
                  Registrar estorno feito na InfinitePay
                </button>
              ) : null}

              {isTapIntent &&
              !transaction &&
              canCreate &&
              (handoff?.claimed_at || ['claimed', 'returned'].includes(String(handoff?.status || ''))) ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost"
                  disabled={busy}
                  onClick={() => {
                    const notes = window.prompt(
                      'Confirme que conferiu o aplicativo InfinitePay e não houve pagamento. Descreva a conferência:',
                    );
                    if (!notes || notes.trim().length < 5 || !intent?.id) return;
                    setBusy(true);
                    void hubRecebeApi
                      .confirmTapNoPayment(intent.id, clinicId, notes.trim())
                      .then(async () => {
                        showSuccess('Conferência registrada: não houve pagamento nesta cobrança');
                        await loadOpenIntent();
                        onChanged?.();
                      })
                      .catch((e: unknown) => {
                        const err = e as Error & { body?: { error?: string } };
                        showError(err.body?.error || err.message || 'Não foi possível registrar a conferência');
                      })
                      .finally(() => setBusy(false));
                  }}
                >
                  Registrar que não houve pagamento
                </button>
              ) : null}

              {isTapIntent && transaction?.provider_status === 'refund_reported' ? (
                <p style={{ margin: 0, fontSize: 12, color: '#92400e' }}>
                  Estorno externo registrado. Regularize em Financeiro → Pendências — pagamento online.
                </p>
              ) : null}
            </>
          ) : (
            <>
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
                {embedded ? (
                  <p style={{ margin: '4px 0 0', fontSize: 12, color: '#7a6060' }}>
                    Provedor: InfinitePay · Petmi Recebe
                  </p>
                ) : null}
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
            </>
          )}

          {canCreate && intent && intent.status === 'open' && !transaction ? (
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
                    {isTapIntent
                      ? TAP_CANCEL_COPY
                      : 'O link deixa de valer no Hub. O checkout na InfinitePay pode ainda abrir, mas o pagamento não será alocado automaticamente. Não estorna pagamento já confirmado.'}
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
                    {isTapIntent
                      ? TAP_CANCEL_COPY
                      : 'Cancelar invalida o link no Hub. Não estorna pagamento já confirmado.'}
                  </p>
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--ghost"
                    disabled={busy}
                    onClick={() => setConfirmCancel(true)}
                    style={{ color: '#b91c1c', justifySelf: 'start' }}
                  >
                    <Ban size={16} />
                    {isTapIntent ? 'Cancelar aproximação' : 'Cancelar cobrança online'}
                  </button>
                </>
              )}
            </section>
          ) : intent && intent.status === 'cancelled_locally' ? (
            <p style={{ margin: 0, fontSize: 12, color: '#7a6060' }}>
              Cobrança cancelada neste Hub.
            </p>
          ) : null}
        </div>
      )}
    </>
  );

  if (embedded) {
    return (
      <div className="hub-checkout-drawer__recebe" data-testid="checkout-recebe-embedded">
        {panelBody}
      </div>
    );
  }

  return (
    <HubSidePanel
      open={open}
      onClose={onClose}
      title={isTapIntent || mode === 'tap' ? 'Pagamento' : 'Pagamento online'}
      titleIcon={
        isTapIntent || mode === 'tap' ? (
          <CreditCard size={18} strokeWidth={2} aria-hidden />
        ) : (
          <Link2 size={18} strokeWidth={2} aria-hidden />
        )
      }
      subtitle="Petmi Recebe · InfinitePay"
      size="default"
      contentKey={`${sourceType}:${sourceId}`}
      footer={
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="hub-clientes__btn hub-clientes__btn--ghost" onClick={onClose}>
            Fechar
          </button>
          {canCreate && mode === 'link' && !isTapIntent ? (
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
      {panelBody}
    </HubSidePanel>
  );
});

export default RecebePaymentSidePanel;
