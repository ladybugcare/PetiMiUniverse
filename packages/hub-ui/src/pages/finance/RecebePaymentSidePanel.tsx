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
  Ban,
} from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';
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
  eligibleCheckoutProviders,
  ensureRecebeBundleLink,
  ensureRecebeComandaLink,
  type RecebeLinkCustomer,
} from './recebeLinkActions';
import { CheckoutProviderSelector, type CheckoutLinkProvider } from './CheckoutProviderSelector';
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

const TAP_METHOD_OPTIONS = [
  { value: 'credit', label: 'Crédito' },
  { value: 'debit', label: 'Débito' },
];

const TAP_INSTALLMENT_OPTIONS = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1),
  label: `${index + 1}x`,
}));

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
  /** A ação principal da confirmação fica no rodapé fixo do painel de cobrança. */
  primaryInFooter?: boolean;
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
  statusLabel: string | null;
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
  primaryInFooter = false,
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
  const [eligibleProviders, setEligibleProviders] = useState<CheckoutLinkProvider[]>([]);
  const [selectedProvider, setSelectedProvider] = useState<CheckoutLinkProvider | null>(null);
  const [providerUnavailableMessage, setProviderUnavailableMessage] = useState<string | null>(null);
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
  const [manualRecoveryOpen, setManualRecoveryOpen] = useState(false);
  const [linkRefreshNotice, setLinkRefreshNotice] = useState<string | null>(null);
  const linkSectionRef = useRef<HTMLElement>(null);
  const qrSectionRef = useRef<HTMLElement>(null);
  const confirmSectionRef = useRef<HTMLElement>(null);

  const focusGeneratedSection = (section: 'link' | 'qr') => {
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        const target = section === 'qr' ? qrSectionRef.current : linkSectionRef.current;
        if (!target) return;
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
        target.focus({ preventScroll: true });
      }, 80);
    });
  };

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
      const eligible = eligibleCheckoutProviders(status);
      setEligibleProviders(eligible);
      setProviderUnavailableMessage(
        status.checkout?.providers.find((provider) => provider.id === 'mercadopago')?.message ||
          (eligible.length === 0
            ? 'Nenhum provedor de link está disponível. A cobrança manual continua disponível.'
            : null),
      );
      setSelectedProvider((current) => {
        if (current && eligible.includes(current)) return current;
        return eligible.length === 1 ? eligible[0]! : null;
      });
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
      if (openIntent?.provider === 'infinitepay' || openIntent?.provider === 'mercadopago') {
        setSelectedProvider(openIntent.provider);
      }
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
    setManualRecoveryOpen(false);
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
    if (eligibleProviders.length === 0) {
      showError(providerUnavailableMessage || 'Nenhum provedor de link está disponível. A cobrança manual continua disponível.');
      return;
    }
    if (eligibleProviders.length > 1 && !selectedProvider) {
      showError('Escolha o provedor para gerar o link ao tutor');
      return;
    }
    if (forceNew && intent?.provider === 'mercadopago') {
      showError(
        'A cobrança Mercado Pago continua pagável no provedor. Não é possível substituir este link sem um mecanismo comprovado de invalidação.',
      );
      return;
    }
    const provider = selectedProvider ?? eligibleProviders[0];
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
              provider,
            })
          : await ensureRecebeComandaLink({
              clinicId,
              comandaId: sourceId,
              receivableIds,
              description: `Cobrança comanda ${String(sourceId).slice(0, 8).toUpperCase()}`,
              guardianId,
              customer,
              forceNew,
              provider,
              saleDate,
              saleDateReason,
              grouping,
              tutorItemsGroupIndex,
            });
      applyIntent(res.intent);
      if (!embedded) {
        showSuccess(
          forceNew && !res.reused
            ? 'Link atualizado'
            : res.reused
              ? 'Link reutilizado'
              : 'Link de pagamento gerado',
        );
      }
      focusGeneratedSection('link');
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
      if (!embedded) showSuccess('Cobrança por aproximação gerada');
      focusGeneratedSection('qr');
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

  const checkLinkStatus = async () => {
    setBusy(true);
    setLinkRefreshNotice(null);
    try {
      // Ignora o cache de GET do cliente para consultar a situação atual gravada pela API.
      const { intents } = await hubRecebeApi.listIntents(clinicId, sourceType, sourceId, { fresh: true });
      const current = intent ? intents.find((item) => item.id === intent.id) : null;
      const next = current || intents.find((item) => item.status === 'open') || null;
      if (next) applyIntent(next);
      const status = String(next?.status || '');
      const paymentState = next?.payment_state;
      if (paymentState === 'refund_reported') {
        setLinkRefreshNotice('Há estorno registrado para o pagamento deste link.');
      } else if (paymentState === 'needs_review') {
        setLinkRefreshNotice('O pagamento deste link foi recebido e está em revisão.');
      } else if (paymentState === 'received_unallocated') {
        setLinkRefreshNotice('O pagamento deste link foi recebido e ainda não foi lançado.');
      } else if (paymentState === 'paid' || status === 'completed' || status === 'paid') {
        setLinkRefreshNotice('O pagamento deste link foi registrado.');
      } else if (status === 'open') {
        setLinkRefreshNotice('O link continua ativo e ainda não há pagamento registrado.');
      } else if (status) {
        setLinkRefreshNotice(`Situação do link: ${statusLabel(status)}.`);
      } else {
        setLinkRefreshNotice('Não foi encontrado link para esta cobrança.');
      }
      onChanged?.();
    } catch (e: unknown) {
      setLinkRefreshNotice(null);
      showError((e as Error)?.message || 'Não foi possível verificar o pagamento');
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
    if (intent.provider === 'mercadopago') {
      showError(
        'A cobrança Mercado Pago continua pagável no provedor. O Hub não cancela nem substitui este link sem um mecanismo comprovado de invalidação.',
      );
      return;
    }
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

  const handoffStarted = Boolean(
    handoff?.claimed_at || ['claimed', 'returned'].includes(String(handoff?.status || '')),
  );
  const returnReceived = Boolean(
    handoff?.status === 'returned' || handoff?.return_payload?.nsu || handoff?.return_payload?.aut,
  );
  const manualRecoveryAvailable =
    !transaction &&
    !returnReceived &&
    handoffStarted &&
    ['claimed', 'returned', 'cancelled', 'expired'].includes(String(handoff?.status || ''));

  const confirmationVisible = Boolean(
    isTapIntent &&
      ((!transaction &&
        (returnReceived || manualRecoveryOpen || (intent && intent.status !== 'open' && handoffStarted)) &&
        ['open', 'cancelled_locally', 'expired', 'superseded'].includes(String(intent?.status))) ||
        (transaction &&
          ['unallocated', 'partially_allocated'].includes(String(transaction.accounting_status)) &&
          transaction.provider_status !== 'refund_reported')),
  );

  const returnPayload = handoff?.return_payload || {};
  const returnedMethod = String(returnPayload.payment_method || '').toLowerCase();
  const receivedFromInfinitePay: string[] = [];
  if (returnPayload.nsu) receivedFromInfinitePay.push(`NSU ${returnPayload.nsu}`);
  if (returnPayload.aut) receivedFromInfinitePay.push(`AUT ${returnPayload.aut}`);
  if (returnPayload.amount && Number.isFinite(Number(returnPayload.amount))) {
    receivedFromInfinitePay.push(`valor ${brlFromCents(Number(returnPayload.amount))}`);
  }
  if (returnedMethod === 'debit' || returnedMethod === 'debit_card') receivedFromInfinitePay.push('Débito');
  if (returnedMethod === 'credit' || returnedMethod === 'credit_card') receivedFromInfinitePay.push('Crédito');
  if (returnPayload.installments) receivedFromInfinitePay.push(`${returnPayload.installments}x`);

  const fieldOrigin = (field: 'nsu' | 'aut' | 'amount' | 'method' | 'installments', edited: boolean) => {
    if (field === 'nsu' && !returnPayload.nsu && transaction?.transaction_nsu && !edited) {
      return 'Registrado na confirmação do pagamento — não veio no retorno da InfinitePay';
    }
    const received =
      field === 'nsu'
        ? Boolean(returnPayload.nsu)
        : field === 'aut'
          ? Boolean(returnPayload.aut)
          : field === 'amount'
            ? Boolean(returnPayload.amount)
            : field === 'method'
              ? ['debit', 'debit_card', 'credit', 'credit_card'].includes(returnedMethod)
              : Boolean(returnPayload.installments);
    if (edited) return received ? 'Alterado manualmente a partir do dado recebido da InfinitePay' : 'Informado manualmente';
    if (received) return 'Recebido da InfinitePay';
    return 'Não recebido da InfinitePay — confira o comprovante';
  };

  const embeddedStatusLabel =
    mode === 'tap' || isTapIntent
      ? tapStatusLabel(tapPhase)
      : intent
        ? statusLabel(String(intent.status))
        : 'Sem link gerado';

  const embeddedPrimaryLabel =
    mode === 'link' && !isTapIntent
      ? isActive
        ? 'Verificar pagamento'
        : 'Gerar link'
      : mode === 'tap' && !isTapIntent
        ? mobile
          ? 'Abrir InfinitePay'
          : 'Gerar QR Code'
        : primaryInFooter && confirmationVisible
          ? transaction
            ? 'Tentar lançar novamente'
            : 'Confirmar e lançar'
          : null;

  useImperativeHandle(
    ref,
    () => ({
      runPrimary: () => {
        if (mode === 'link' && !isTapIntent) {
          if (isActive) void checkLinkStatus();
          else void onGenerate(false);
        }
        else if (mode === 'tap' && !isTapIntent) void onGenerateTap();
        else if (primaryInFooter && confirmationVisible) void onConfirmTap();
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
      primaryDisabled:
        busy ||
        loading ||
        (!(primaryInFooter && confirmationVisible) && !canCreate) ||
        (primaryInFooter && confirmationVisible && isTapIntent && !confirmNsu.trim()),
      primaryVisible:
        Boolean(embeddedPrimaryLabel) &&
        (canCreate || (primaryInFooter && confirmationVisible)) &&
        !(mode === 'tap' && sourceType !== 'comanda'),
      hasOpenIntent: Boolean(intent && ['open', 'creating', 'creation_unknown'].includes(String(intent.status))),
      intentChannel: intent ? (intent.channel === 'infinite_tap' ? 'tap' : 'link') : null,
      needsRegularization,
      tapEnabled: showTap,
      statusLabel: embeddedStatusLabel,
    });
  }, [
    confirmNsu,
    confirmationVisible,
    embeddedStatusLabel,
    primaryInFooter,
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
                    ? `${amountLabel} · validade da cobrança: ${new Date(intent.valid_until).toLocaleString('pt-BR')}${
                        handoff?.expires_at
                          ? ` · validade do QR: ${new Date(handoff.expires_at).toLocaleString('pt-BR')}`
                          : ''
                      }`
                    : 'Cobre no celular da clínica. A baixa só ocorre depois da confirmação no caixa.'}
                </p>
              </section>

              {!isTapIntent ? (
                <section style={{ display: 'grid', gap: 12 }}>
                  <div className="hub-clientes__field">
                    <label className="hub-clientes__label" htmlFor="tap-method">
                      Meio
                    </label>
                    <HubSearchableCombobox
                      id="tap-method"
                      className="hub-combobox--clientes"
                      options={TAP_METHOD_OPTIONS}
                      value={tapMethod}
                      disabled={busy}
                      clearable={false}
                      allowCreate={false}
                      placeholder="Selecionar meio"
                      searchPlaceholder="Buscar…"
                      ariaLabel="Meio"
                      onChange={(value) => {
                        if (!value) return;
                        const next = value === 'debit' ? 'debit' : 'credit';
                        setTapMethod(next);
                        if (next === 'debit') setTapInstallments(1);
                      }}
                    />
                  </div>
                  {tapMethod === 'credit' ? (
                    <div className="hub-clientes__field">
                      <label className="hub-clientes__label" htmlFor="tap-installments">
                        Parcelas
                      </label>
                      <HubSearchableCombobox
                        id="tap-installments"
                        className="hub-combobox--clientes"
                        options={TAP_INSTALLMENT_OPTIONS}
                        value={String(tapInstallments)}
                        disabled={busy}
                        clearable={false}
                        allowCreate={false}
                        placeholder="Parcelas"
                        searchPlaceholder="Buscar…"
                        ariaLabel="Parcelas"
                        onChange={(value) => {
                          const next = Number(value);
                          if (!Number.isInteger(next) || next < 1 || next > 12) return;
                          setTapInstallments(next);
                        }}
                      />
                    </div>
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
                <section
                  ref={qrSectionRef}
                  className="hub-recebe-qr"
                  tabIndex={-1}
                  data-testid="recebe-tap-qr"
                  aria-label="QR Code de aproximação"
                >
                  <QRCode value={qrUrl} size={176} />
                  <dl className="hub-recebe-qr__details">
                    <div>
                      <dt>Valor</dt>
                      <dd>{amountLabel}</dd>
                    </div>
                    <div>
                      <dt>Meio de pagamento</dt>
                      <dd>
                        {(intent?.request_payload || {}).payment_method === 'debit'
                          ? 'Débito'
                          : (intent?.request_payload || {}).payment_method === 'credit'
                            ? 'Crédito'
                            : tapMethod === 'debit'
                              ? 'Débito'
                              : 'Crédito'}
                      </dd>
                    </div>
                    <div>
                      <dt>Parcelas</dt>
                      <dd>
                        {Number(
                          (intent?.request_payload || {}).installments ||
                            (tapMethod === 'debit' ? 1 : tapInstallments),
                        )}
                        x
                      </dd>
                    </div>
                    <div>
                      <dt>Validade do QR</dt>
                      <dd>
                        {handoff?.expires_at
                          ? new Date(handoff.expires_at).toLocaleString('pt-BR')
                          : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt>Validade da cobrança</dt>
                      <dd>
                        {intent?.valid_until
                          ? new Date(intent.valid_until).toLocaleString('pt-BR')
                          : '—'}
                      </dd>
                    </div>
                  </dl>
                  <p style={{ margin: 0, fontSize: 12, color: '#7a6060', textAlign: 'center' }}>
                    Leia o QR com o celular da clínica e conclua o pagamento por aproximação no
                    InfinitePay. O QR não contém chave nem o aplicativo InfinitePay.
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
                      : 'O QR original não pode ser exibido novamente depois que o painel é reaberto ou a página é atualizada. A cobrança continua a mesma e o QR anterior permanece válido até o vencimento. Se precisar mostrar um QR, use «Gerar novo QR»: o QR anterior deixa de valer. Faça isso somente antes de o celular ler o QR.'}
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
                          focusGeneratedSection('qr');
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

              {isTapIntent && manualRecoveryAvailable && !manualRecoveryOpen ? (
                <section style={{ display: 'grid', gap: 8 }} data-testid="recebe-manual-recovery">
                  <p style={{ margin: 0, fontSize: 12, color: '#7a6060', lineHeight: 1.45 }}>
                    O pagamento foi iniciado no celular e o retorno ainda não chegou ao Hub. Se o pagamento
                    foi aprovado, confira o comprovante no InfinitePay e informe o NSU manualmente.
                  </p>
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--secondary"
                    style={{ justifySelf: 'start' }}
                    onClick={() => setManualRecoveryOpen(true)}
                  >
                    Informar NSU manualmente
                  </button>
                </section>
              ) : null}

              {isTapIntent && mobile && tapToken && !embedded ? (
                <a
                  className="hub-clientes__btn hub-clientes__btn--primary"
                  href={`/hub/recebe/tap/${encodeURIComponent(tapToken)}`}
                >
                  Abrir InfinitePay
                </a>
              ) : null}

              {confirmationVisible ? (
                <section
                  ref={confirmSectionRef}
                  className="hub-recebe-confirm"
                  tabIndex={-1}
                  data-testid="recebe-tap-confirm"
                >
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
                    <p className="hub-recebe-confirm__expected">
                      <strong>Dados esperados da cobrança:</strong> {brlFromCents(Number(intent.amount_cents))} ·{' '}
                      {(intent.request_payload || {}).payment_method === 'debit' ? 'Débito' : 'Crédito'} ·{' '}
                      {Number((intent.request_payload || {}).installments || 1)}x
                    </p>
                  ) : null}
                  <p className="hub-recebe-confirm__received" data-testid="recebe-received-from-infinitepay">
                    {receivedFromInfinitePay.length > 0 ? (
                      <>
                        <strong>Dados recebidos da InfinitePay:</strong> {receivedFromInfinitePay.join(' · ')}
                      </>
                    ) : (
                      <>
                        <strong>Dados recebidos da InfinitePay:</strong> nenhum dado do comprovante foi
                        recebido. Preencha os campos com o que consta no comprovante do InfinitePay.
                      </>
                    )}
                  </p>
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
                  <div className="hub-recebe-confirm__grid">
                    <div className="hub-recebe-confirm__field">
                      <label htmlFor="tap-confirm-nsu">NSU</label>
                      <input
                        id="tap-confirm-nsu"
                        className="hub-clientes__input"
                        placeholder="NSU"
                        value={confirmNsu}
                        onChange={(e) => {
                          nsuEdited.current = true;
                          setConfirmNsu(e.target.value);
                        }}
                      />
                      <p className="hub-recebe-confirm__origin">{fieldOrigin('nsu', nsuEdited.current)}</p>
                    </div>
                    <div className="hub-recebe-confirm__field">
                      <label htmlFor="tap-confirm-aut">AUT (opcional)</label>
                      <input
                        id="tap-confirm-aut"
                        className="hub-clientes__input"
                        placeholder="AUT"
                        value={confirmAut}
                        onChange={(e) => {
                          autEdited.current = true;
                          setConfirmAut(e.target.value);
                        }}
                      />
                      <p className="hub-recebe-confirm__origin">{fieldOrigin('aut', autEdited.current)}</p>
                    </div>
                    {!transaction ? (
                      <>
                        <div className="hub-recebe-confirm__field">
                          <label htmlFor="tap-confirm-amount">Valor do comprovante (R$)</label>
                          <input
                            id="tap-confirm-amount"
                            className="hub-clientes__input"
                            placeholder="0,00"
                            inputMode="decimal"
                            value={receiptAmount}
                            onChange={(e) => {
                              receiptEdited.current = true;
                              setReceiptAmount(e.target.value);
                            }}
                          />
                          <p className="hub-recebe-confirm__origin">
                            {fieldOrigin('amount', receiptEdited.current)}
                          </p>
                        </div>
                        <div className="hub-recebe-confirm__field">
                          <label htmlFor="tap-confirm-method">Meio de pagamento do comprovante</label>
                          <select
                            id="tap-confirm-method"
                            className="hub-clientes__input"
                            aria-label="Meio de pagamento do comprovante"
                            value={receiptMethod}
                            onChange={(e) => {
                              receiptEdited.current = true;
                              const next =
                                e.target.value === 'debit' ? 'debit' : e.target.value === 'credit' ? 'credit' : '';
                              setReceiptMethod(next);
                              if (next === 'debit') setReceiptInstallments('1');
                            }}
                          >
                            <option value="">Selecione</option>
                            <option value="credit">Crédito</option>
                            <option value="debit">Débito</option>
                          </select>
                          <p className="hub-recebe-confirm__origin">
                            {fieldOrigin('method', receiptEdited.current)}
                          </p>
                        </div>
                        <div className="hub-recebe-confirm__field">
                          <label htmlFor="tap-confirm-installments">Parcelas do comprovante</label>
                          <input
                            id="tap-confirm-installments"
                            className="hub-clientes__input"
                            placeholder="1"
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
                          <p className="hub-recebe-confirm__origin">
                            {fieldOrigin('installments', receiptEdited.current)}
                          </p>
                        </div>
                      </>
                    ) : null}
                  </div>
                  {!primaryInFooter ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--primary"
                      disabled={busy || !confirmNsu.trim()}
                      onClick={() => void onConfirmTap()}
                    >
                      {transaction ? 'Tentar lançar novamente' : 'Confirmar e lançar'}
                    </button>
                  ) : null}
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
                    const returned = handoff?.return_payload || {};
                    if (returned.nsu || returned.aut) {
                      const received = [
                        returned.nsu ? `NSU ${returned.nsu}` : '',
                        returned.aut ? `AUT ${returned.aut}` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ');
                      if (
                        !window.confirm(
                          `O retorno da InfinitePay trouxe ${received}. Registrar que não houve pagamento diverge desse retorno. A divergência será encaminhada para revisão e a cobrança continuará bloqueada para uma nova cobrança. Deseja continuar?`,
                        )
                      ) {
                        return;
                      }
                    }
                    setBusy(true);
                    void hubRecebeApi
                      .confirmTapNoPayment(intent.id, clinicId, notes.trim())
                      .then(async (result) => {
                        const review = Boolean(
                          result && typeof result === 'object' && (result as { review?: boolean }).review,
                        );
                        if (review) {
                          showError(
                            'A conferência diverge do retorno recebido da InfinitePay. A divergência foi encaminhada para revisão em Financeiro → Pendências — pagamento online, e uma nova cobrança continua bloqueada.',
                          );
                        } else {
                          showSuccess('Conferência registrada: não houve pagamento nesta cobrança');
                        }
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
                    : 'Gere o link para cobrar o tutor no checkout do provedor escolhido.'}
                </p>
                {embedded ? (
                  <p style={{ margin: '4px 0 0', fontSize: 12, color: '#7a6060' }}>
                    Provedor:{' '}
                    {intent?.provider === 'mercadopago'
                      ? 'Mercado Pago'
                      : selectedProvider === 'mercadopago'
                        ? 'Mercado Pago'
                        : 'InfinitePay'}{' '}
                    · Petmi Recebe
                  </p>
                ) : null}
                {mode === 'link' && !isActive ? (
                  <div style={{ marginTop: 8 }}>
                    <CheckoutProviderSelector
                      eligible={eligibleProviders.map((id) => ({
                        id,
                        name: id === 'mercadopago' ? 'Mercado Pago' : 'InfinitePay',
                      }))}
                      value={selectedProvider}
                      onChange={setSelectedProvider}
                      disabled={busy || Boolean(intent && ['open', 'creating', 'creation_unknown'].includes(String(intent.status)))}
                      unavailableMessage={providerUnavailableMessage}
                    />
                  </div>
                ) : null}
                {!isActive && linkRefreshNotice ? (
                  <p style={{ margin: '8px 0 0', fontSize: 12, color: '#5c4540' }} role="status">
                    {linkRefreshNotice}
                  </p>
                ) : null}
              </section>

              {isActive ? (
                <section
                  ref={linkSectionRef}
                  className="hub-recebe-link-section"
                  tabIndex={-1}
                  data-testid="recebe-link-section"
                  aria-label="Link de pagamento gerado"
                  style={{ display: 'grid', gap: 8 }}
                >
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
                    {canCreate && intent?.provider !== 'mercadopago' ? (
                      <button
                        type="button"
                        className="hub-clientes__btn hub-clientes__btn--secondary"
                        disabled={busy}
                        onClick={() => {
                          if (
                            !window.confirm(
                              'Gerar um novo link substitui o link atual, que deixa de ser usado para esta cobrança. Deseja continuar?',
                            )
                          ) {
                            return;
                          }
                          void onGenerate(true);
                        }}
                      >
                        Gerar novo link
                      </button>
                    ) : null}
                    {intent?.provider === 'mercadopago' ? (
                      <p style={{ margin: 0, fontSize: 12, color: '#92400e' }} role="status">
                        Esta cobrança Mercado Pago permanece ativa. O Hub ainda não confirma pagamento pelo retorno do
                        checkout e não substitui o link enquanto a cobrança anterior puder ser paga.
                      </p>
                    ) : null}
                  </div>
                  {linkRefreshNotice ? (
                    <p style={{ margin: 0, fontSize: 12, color: '#5c4540' }} role="status">
                      {linkRefreshNotice}
                    </p>
                  ) : null}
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
                    className={`hub-clientes__btn ${embedded ? 'hub-clientes__btn--secondary' : 'hub-clientes__btn--primary'}`}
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
              onClick={() => {
                if (isActive) void checkLinkStatus();
                else void onGenerate(false);
              }}
            >
              {busy ? 'Aguarde…' : isActive ? 'Verificar pagamento' : 'Gerar link'}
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
