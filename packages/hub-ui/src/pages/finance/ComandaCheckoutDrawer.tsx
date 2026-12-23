import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Calendar, Download, MessageCircle, Printer, Receipt } from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubLoading } from '../../components/HubLoading';
import { HubDateField } from '../../components/HubDateField';
import {
  hubComandaApi,
  downloadHubComandaPdf,
  openHubComandaCupomPdf,
  type HubComandaDetailResponse,
  type HubComandaOriginType,
  type SettlementPreview,
  type SettleComandaBody,
  type SettleComandaPaymentInput,
} from '../../api/hubComandaApi';
import {
  hubFinancialApi,
  type HubFinanceReceivableDetail,
  type HubPaymentMethod,
} from '../../api/hubFinancialApi';
import {
  buildWhatsAppMessagePaymentReceipt,
  formatBrlLabel,
  guardianFirstName,
  waMeUrlWithText,
} from './hubComandaShareUtils';
import {
  emptyCardMachineFees,
  normalizeCardMachineFees,
  type CardMachineFees,
} from '../../utils/hubCardMachineFees';
import {
  defaultPaymentMethod,
  filterEnabledPaymentMethods,
  paymentMethodLabel,
} from '../../utils/hubPaymentMethods';
import { ymdSaoPaulo, ymdSaoPauloFromIso } from '../../utils/ymdSaoPaulo';
import {
  CheckoutDrawerActionTabs,
  CheckoutDrawerAdvancedOptions,
  CheckoutDrawerBillingShell,
  CheckoutDrawerCancelReasonField,
  CheckoutDrawerPrepaidField,
  CheckoutDrawerHero,
  CheckoutDrawerSummaryCell,
  CheckoutDrawerSummaryGrid,
  type CheckoutDrawerBillingAction,
} from './checkoutDrawerParts';
import {
  CheckoutPaymentLinesEditor,
  createDefaultPaymentLine,
  formatBrl,
  newPaymentLineId,
  parseAmount,
  sumPaymentLines,
  totalChangeDue,
  type CheckoutPaymentLine,
} from './CheckoutPaymentLinesEditor';
import '../clientes/clientes.css';
import './hub-finance-page.css';
import {
  navigateToAgendaFromPackageSale,
  schedulePetLabel,
  type PackageSaleScheduleContext,
} from './packageSaleScheduleUtils';
import { MarkExecutionForm, type MarkExecutionSavedResult } from './MarkExecutionForm';
import { supportsMarkExecutionOrigin } from './caixaConferenceActions';
import { hubRecebeApi } from '../../api/hubRecebeApi';
import {
  RecebePaymentSidePanel,
  type RecebeEmbeddedState,
  type RecebePaymentHandle,
} from './RecebePaymentSidePanel';
import {
  CheckoutPaymentChannelSelector,
  type CheckoutPaymentChannel,
} from './CheckoutPaymentChannelSelector';
import { RecebePendingRecovery } from './RecebePendingRecovery';

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function newIdempotencyKey(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : newPaymentLineId();
}

const ORIGIN_LABELS: Record<string, string> = {
  appointment: 'Agenda',
  grooming_session: 'Banho e Tosa',
  encounter: 'Clínica',
  quote: 'Orçamento',
  boarding_reservation: 'Hotel/Creche',
  manual: 'Manual',
};

export type ComandaCheckoutDrawerProps = {
  open: boolean;
  onClose: () => void;
  clinicId: string;
  unitId: string;
  mode?: 'caixa' | 'financeiro';
  onDataChanged?: () => void;
  onSuccess?: (payload: {
    receivableIds: string[];
    comandaId: string;
    kind: 'leave_pending' | 'receive_now' | 'cancel';
  }) => void;
  /** Quando a venda veio de «Cobrar e agendar», exibe atalho para a agenda após o pagamento. */
  packageSaleSchedule?: PackageSaleScheduleContext | null;
  /** Sessão e meios já carregados na tela — evita refetch ao abrir a gaveta. */
  cashSessionId?: string | null;
  acceptedPaymentMethods?: HubPaymentMethod[];
  cardMachineFees?: CardMachineFees;
  /** Canal inicial pedido pelo ponto de entrada, por exemplo o ícone de link da listagem. */
  initialPaymentChannel?: CheckoutPaymentChannel;
} & (
  | { comandaId: string; originType?: never; originId?: never }
  | { comandaId?: never; originType: HubComandaOriginType; originId: string }
);

export function ComandaCheckoutDrawer({
  open,
  onClose,
  clinicId,
  unitId,
  mode = 'caixa',
  onDataChanged,
  onSuccess,
  packageSaleSchedule = null,
  cashSessionId: cashSessionIdProp,
  acceptedPaymentMethods: acceptedPaymentMethodsProp,
  cardMachineFees: cardMachineFeesProp,
  initialPaymentChannel,
  ...rest
}: ComandaCheckoutDrawerProps) {
  const navigate = useNavigate();
  const { showSuccess } = useAlert();
  const { hasPermission } = usePermissions();
  const canMarkExecution = hasPermission('hub.financial.write') || hasPermission('hub.receivables.create');
  const [executionSaved, setExecutionSaved] = useState<MarkExecutionSavedResult | null>(null);
  const comandaIdProp = 'comandaId' in rest ? rest.comandaId : undefined;
  const originType = 'originType' in rest ? rest.originType : undefined;
  const originId = 'originId' in rest ? rest.originId : undefined;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<HubComandaDetailResponse | null>(null);
  const [grouping, setGrouping] = useState<'all' | 'by_pet'>('all');
  const [tutorGroupIdx, setTutorGroupIdx] = useState(0);
  const [action, setAction] = useState<CheckoutDrawerBillingAction>('receive_now');
  const [dueDate, setDueDate] = useState(() => ymdSaoPaulo());
  const [saleDate, setSaleDate] = useState(() => ymdSaoPaulo());
  const [saleDateReason, setSaleDateReason] = useState('');
  const [cashDisposition, setCashDisposition] = useState<'drawer_today' | 'already_closed' | ''>('');
  const [paymentLines, setPaymentLines] = useState<CheckoutPaymentLine[]>([]);
  const [acceptedPaymentMethods, setAcceptedPaymentMethods] = useState<HubPaymentMethod[]>([]);
  const [cardMachineFees, setCardMachineFees] = useState<CardMachineFees>(emptyCardMachineFees);
  const [cashSessionId, setCashSessionId] = useState<string | null>(null);
  const [paymentTiming, setPaymentTiming] = useState<'on_checkout' | 'advance'>('on_checkout');
  const [waiveReason, setWaiveReason] = useState('');
  const [receivableDetail, setReceivableDetail] = useState<HubFinanceReceivableDetail | null>(null);
  const [successState, setSuccessState] = useState<{
    kind: 'receive_now';
    comandaId: string;
    amount: number;
    paymentMethod?: HubPaymentMethod;
    changeAmount?: number;
    receivableIds: string[];
  } | null>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [successActionError, setSuccessActionError] = useState<string | null>(null);
  /** Uma chave por linha de pagamento nesta abertura do drawer (retry ≠ nova intenção). */
  const paymentIdempotencyKeysRef = useRef<Record<string, string>>({});

  // ── Settle v1 (G-04) ────────────────────────────────────────────────
  const [preview, setPreview] = useState<SettlementPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [ackPaymentLink, setAckPaymentLink] = useState(false);
  const [settleRetrying, setSettleRetrying] = useState(false);
  /** Chave de idempotência do POST /settle + fingerprint do payload (muda → descarta). */
  const settleIdemRef = useRef<{ key: string; fingerprint: string } | null>(null);

  const canRecebeCreate = hasPermission('hub.recebe.create');
  const canRecebeRead = hasPermission('hub.recebe.read') || canRecebeCreate;
  const [paymentChannel, setPaymentChannel] = useState<CheckoutPaymentChannel>('manual');
  const [linkAvailable, setLinkAvailable] = useState(false);
  const [tapAvailable, setTapAvailable] = useState(false);
  const [recebeState, setRecebeState] = useState<RecebeEmbeddedState | null>(null);
  const recebeRef = useRef<RecebePaymentHandle>(null);
  const channelChosenByUser = useRef(false);

  const loadComanda = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (comandaIdProp) {
        const d = await hubComandaApi.getComandaDetail(comandaIdProp, clinicId, { scope: 'checkout' });
        setDetail(d);
      } else if (originType && originId) {
        try {
          const d = await hubComandaApi.openComanda({
            clinic_id: clinicId,
            origin_type: originType,
            origin_id: originId,
            unit_id: unitId,
            scope: 'checkout',
          });
          setDetail(d);
        } catch (openErr: unknown) {
          const msg = (openErr as Error)?.message ?? '';
          if (
            /Já existe comanda aberta/i.test(msg) ||
            /uniq_hub_comandas_active_origin/i.test(msg) ||
            (/duplicate key/i.test(msg) && /origin/i.test(msg))
          ) {
            const d = await hubComandaApi.getComandaByOrigin({
              clinic_id: clinicId,
              origin_type: originType,
              origin_id: originId,
              scope: 'checkout',
            });
            setDetail(d);
          } else {
            throw openErr;
          }
        }
      } else {
        throw new Error('Informe originType+originId ou comandaId para abrir o checkout.');
      }
    } catch (e: unknown) {
      setError((e as Error)?.message || 'Erro ao abrir comanda');
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [clinicId, comandaIdProp, originType, originId, unitId]);

  const syncFromOrigin = useCallback(async () => {
    const cid = detail?.comanda?.id as string | undefined;
    if (!cid) return;
    setLoading(true);
    setError(null);
    try {
      const d = await hubComandaApi.syncComandaFromOrigin(cid, clinicId, mode);
      setDetail(d);
    } catch (e: unknown) {
      setError((e as Error)?.message || 'Erro ao sincronizar');
    } finally {
      setLoading(false);
    }
  }, [clinicId, detail?.comanda?.id, mode]);

  const refreshDetailAfterExecution = useCallback(async () => {
    const cid = detail?.comanda?.id as string | undefined;
    if (!cid) return;
    try {
      setDetail(await hubComandaApi.getComandaDetail(cid, clinicId, { scope: 'checkout' }));
    } catch {
      // Execução já foi salva; o detalhe atualiza na próxima abertura.
    }
  }, [clinicId, detail?.comanda?.id]);

  useEffect(() => {
    if (!open) {
      setDetail(null);
      setError(null);
      setExecutionSaved(null);
      setSuccessState(null);
      setSuccessActionError(null);
      setReceivableDetail(null);
      setPaymentLines([]);
      setSaleDate(ymdSaoPaulo());
      setSaleDateReason('');
      setCashDisposition('');
      setGrouping('all');
      setTutorGroupIdx(0);
      setPaymentTiming('on_checkout');
      setAction('receive_now');
      setWaiveReason('');
      paymentIdempotencyKeysRef.current = {};
      setPreview(null);
      setPreviewLoading(false);
      setAckPaymentLink(false);
      setSettleRetrying(false);
      // settleIdemRef é intencionalmente preservado ao fechar; só limpamos em sucesso
      // ou em erro irrecuperável. Reabrindo o drawer com storage pendente, reusamos a chave.
      return;
    }
    void loadComanda();
  }, [open, loadComanda]);

  useEffect(() => {
    if (!open) return;
    if (cashSessionIdProp !== undefined) {
      setCashSessionId(cashSessionIdProp);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const { cash_session } = await hubFinancialApi.getCashSessionOpen(clinicId, unitId);
        if (!cancelled) setCashSessionId(cash_session?.id ?? null);
      } catch {
        if (!cancelled) setCashSessionId(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, unitId, cashSessionIdProp]);

  useEffect(() => {
    if (!open || !clinicId) return;
    if (acceptedPaymentMethodsProp && cardMachineFeesProp) {
      setAcceptedPaymentMethods(filterEnabledPaymentMethods(acceptedPaymentMethodsProp));
      setCardMachineFees(normalizeCardMachineFees(cardMachineFeesProp));
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await hubFinancialApi.getPaymentMethodSettings(clinicId);
        const methods = filterEnabledPaymentMethods(res.accepted_payment_methods ?? []);
        if (!cancelled) {
          setAcceptedPaymentMethods(methods);
          setCardMachineFees(normalizeCardMachineFees(res.card_machine_fees));
        }
      } catch {
        if (!cancelled) {
          setAcceptedPaymentMethods(filterEnabledPaymentMethods([]));
          setCardMachineFees(emptyCardMachineFees());
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, acceptedPaymentMethodsProp, cardMachineFeesProp]);

  // Preview de settle (G-04). 404/503 → cai para o fluxo legado (checkout).
  // Com comandaId já conhecido, o preview corre em paralelo com o detalhe.
  const comandaIdForPreview = comandaIdProp ?? (detail?.comanda?.id as string | undefined);
  useEffect(() => {
    if (!open || !comandaIdForPreview) {
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    void (async () => {
      try {
        const p = await hubComandaApi.getSettlementPreview(comandaIdForPreview, clinicId, {
          originCheck: false,
        });
        if (!cancelled) setPreview(p);
        if (!cancelled) setPreviewLoading(false);
        try {
          const withOrigin = await hubComandaApi.getSettlementPreview(comandaIdForPreview, clinicId);
          if (!cancelled) setPreview(withOrigin);
        } catch {
          // Aviso de divergência com a origem é opcional; o preview rápido já libera o caixa.
        }
      } catch (e: unknown) {
        const status = (e as { status?: number }).status ?? 0;
        const code = (e as { code?: string }).code;
        if (!cancelled) {
          if (status === 404 || status === 503 || code === 'SETTLE_DISABLED') {
            setPreview(null);
          } else {
            setPreview(null);
          }
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, comandaIdForPreview]);

  const settleAvailable = Boolean(preview?.settle_available);
  const checkoutComandaId = (detail?.comanda?.id as string | undefined) ?? comandaIdProp;

  useEffect(() => {
    if (!open) {
      setPaymentChannel('manual');
      setRecebeState(null);
      channelChosenByUser.current = false;
      setLinkAvailable(false);
      setTapAvailable(false);
      return;
    }
    if (!clinicId || !canRecebeRead) return;
    let cancelled = false;
    void (async () => {
      try {
        const status = await hubRecebeApi.getStatus(clinicId);
        if (cancelled) return;
        const eligibleProviders = Array.isArray(status.checkout?.eligible_providers)
          ? status.checkout.eligible_providers
          : status.addon.product_status === 'active_configured' && status.config?.status === 'ready'
            ? (['infinitepay'] as const)
            : [];
        const configured =
          canRecebeCreate && status.addon.feature_enabled !== false && eligibleProviders.length > 0;
        setLinkAvailable(configured);
        setTapAvailable(
          canRecebeCreate &&
            status.addon.feature_enabled !== false &&
            status.config?.status === 'ready' &&
            Boolean(status.tap_enabled),
        );
      } catch {
        if (!cancelled) {
          setLinkAvailable(false);
          setTapAvailable(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, canRecebeRead, canRecebeCreate]);

  useEffect(() => {
    if (!open || !clinicId || !checkoutComandaId || !canRecebeRead || !linkAvailable) return;
    let cancelled = false;
    void (async () => {
      try {
        const { intents } = await hubRecebeApi.listIntents(clinicId, 'comanda', checkoutComandaId);
        if (cancelled || channelChosenByUser.current) return;
        const openTap = intents.find((intent) => intent.status === 'open' && intent.channel === 'infinite_tap');
        const openLink = intents.find(
          (intent) => intent.status === 'open' && intent.channel !== 'infinite_tap' && intent.checkout_url,
        );
        const latestTap = intents.find((intent) => intent.channel === 'infinite_tap');
        let recoverTap = Boolean(openTap);
        if (!recoverTap && !openLink && latestTap) {
          const previous = await hubRecebeApi.getTapIntent(latestTap.id, clinicId);
          const txn = previous.transaction;
          const unresolved =
            txn &&
            (['unallocated', 'partially_allocated', 'needs_review'].includes(String(txn.accounting_status)) ||
              txn.provider_status === 'refund_reported');
          const lateCandidate =
            !txn &&
            ['cancelled_locally', 'expired', 'superseded'].includes(String(latestTap.status)) &&
            Boolean(previous.handoff?.claimed_at || previous.handoff?.status === 'returned');
          recoverTap = Boolean(unresolved || lateCandidate);
        }
        if (cancelled || channelChosenByUser.current) return;
        if (recoverTap) setPaymentChannel('tap');
        else if (openLink) setPaymentChannel('link');
        else if (initialPaymentChannel === 'link' && linkAvailable) setPaymentChannel('link');
        else if (initialPaymentChannel === 'tap' && tapAvailable) setPaymentChannel('tap');
      } catch {
        /* sem leitura da cobrança integrada, o painel permanece em Manual */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, clinicId, checkoutComandaId, canRecebeRead, linkAvailable, tapAvailable, initialPaymentChannel]);

  const handleRecebeState = useCallback((state: RecebeEmbeddedState) => {
    setRecebeState((prev) => {
      if (
        prev &&
        prev.loading === state.loading &&
        prev.busy === state.busy &&
        prev.channel === state.channel &&
        prev.primaryLabel === state.primaryLabel &&
        prev.primaryDisabled === state.primaryDisabled &&
        prev.primaryVisible === state.primaryVisible &&
        prev.hasOpenIntent === state.hasOpenIntent &&
        prev.intentChannel === state.intentChannel &&
        prev.needsRegularization === state.needsRegularization &&
        prev.tapEnabled === state.tapEnabled &&
        prev.statusLabel === state.statusLabel
      ) {
        return prev;
      }
      return state;
    });
    if (state.intentChannel === 'tap' && (state.hasOpenIntent || state.needsRegularization)) {
      setPaymentChannel('tap');
    }
  }, []);

  const integratedChannel =
    action === 'receive_now' && (paymentChannel === 'link' || paymentChannel === 'tap');
  const showChannelSelector = linkAvailable || tapAvailable || paymentChannel !== 'manual';
  const settleBalanceDue = Number(preview?.balance_due ?? 0);

  const openItems = useMemo(() => {
    if (!detail) return [];
    const set = new Set(detail.open_item_ids);
    return detail.items.filter((it) => set.has(it.id));
  }, [detail]);

  const openItemsTotal = useMemo(
    () => round2(openItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0)),
    [openItems],
  );
  const showCheckoutPetColumn = openItems.some((it) => Boolean(String(it.pet_name ?? '').trim()));

  const balanceDue = Number(detail?.balance_due ?? 0);
  const paidTotal = Number(detail?.paid_total ?? 0);
  const comandaTotal = Number((detail?.comanda as { total_amount?: number })?.total_amount ?? openItemsTotal + paidTotal);

  const activeReceivableId = detail?.active_receivable_ids?.[0] ?? '';

  const isReceivableOnlyMode =
    openItems.length === 0 &&
    balanceDue > 0.02 &&
    (detail?.active_receivable_ids?.length ?? 0) > 0;

  const financeReceivableOnlyBlocked = false;
  const canAdjustOlderSaleDate = hasPermission('hub.financial.adjust');
  const todayYmd = ymdSaoPaulo();
  const saleDateIsPast = saleDate < todayYmd;
  const showSaleDateFields =
    !isReceivableOnlyMode && (action === 'receive_now' || action === 'leave_pending');
  const hasCashPayment = paymentLines.some((line) => line.method === 'cash');

  useEffect(() => {
    if (!detail?.comanda) return;
    const existing = String(detail.comanda.sale_date ?? '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(existing)) {
      setSaleDate(existing);
      setSaleDateReason(String(detail.comanda.sale_date_reason ?? ''));
      return;
    }
    const appointmentYmd = ymdSaoPauloFromIso(detail.origin_starts_at);
    if (appointmentYmd && appointmentYmd < ymdSaoPaulo()) {
      setSaleDate(appointmentYmd);
      return;
    }
    setSaleDate(ymdSaoPaulo());
  }, [detail]);

  useEffect(() => {
    if (!open || !isReceivableOnlyMode || !activeReceivableId) {
      setReceivableDetail(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const d = await hubFinancialApi.getReceivableDetail(activeReceivableId, clinicId);
        if (!cancelled) setReceivableDetail(d);
      } catch {
        if (!cancelled) setReceivableDetail(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, isReceivableOnlyMode, activeReceivableId, clinicId]);

  const receivableBalance = useMemo(() => {
    if (receivableDetail) {
      return Number(
        receivableDetail.balance_amount ??
          Math.max(0, Number(receivableDetail.final_amount ?? 0) - Number(receivableDetail.paid_amount ?? 0)),
      );
    }
    return round2(Math.max(0, balanceDue - openItemsTotal));
  }, [receivableDetail, balanceDue, openItemsTotal]);

  const scopeLocked = Boolean(detail?.edit_scopes && !detail.edit_scopes[mode]);
  const financeHandoffFollowUp =
    scopeLocked &&
    mode === 'caixa' &&
    detail?.edit_scopes?.locked_reason === 'finance_handoff' &&
    String(detail?.comanda?.status ?? '') === 'aberta' &&
    Number(detail?.balance_due ?? 0) > 0.02;
  /** Enviada ao financeiro: o Caixa acompanha e regulariza a cobrança integrada, sem alterar a comanda. */
  const checkoutLocked = scopeLocked && !financeHandoffFollowUp;

  const comandaOriginType = String(detail?.comanda?.origin_type ?? '');
  const comandaOriginId = String(detail?.comanda?.origin_id ?? '');
  const executionTarget = useMemo(
    () =>
      comandaOriginType && comandaOriginId
        ? { origin_type: comandaOriginType, origin_id: comandaOriginId }
        : null,
    [comandaOriginType, comandaOriginId],
  );
  const showExecutionPrompt =
    Boolean(detail?.executor_pending) &&
    canMarkExecution &&
    supportsMarkExecutionOrigin(comandaOriginType) &&
    Boolean(executionTarget);

  const checkoutLockedMessage = useMemo(() => {
    const reason = detail?.edit_scopes?.locked_reason;
    const moduleLabel = mode === 'financeiro' ? 'Financeiro' : 'Caixa';
    if (!reason) return `Esta comanda não pode ser cobrada no ${moduleLabel.toLowerCase()}.`;
    if (reason === 'paid_and_complete') {
      return 'Comanda quitada e serviço concluído. Alterações de valor via estorno no Financeiro.';
    }
    if (reason === 'finance_handoff' && mode === 'caixa') {
      return 'Comanda enviada ao financeiro. Cobrança pelo módulo Financeiro.';
    }
    if (reason === 'closed') {
      return 'Comanda não está aberta.';
    }
    return `Esta comanda não pode ser cobrada no ${moduleLabel.toLowerCase()}.`;
  }, [detail?.edit_scopes?.locked_reason, mode]);

  const groupTotals = useMemo(() => {
    if (!openItems.length) return [];
    if (grouping === 'all') {
      const t = openItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0);
      return [{ groupIndex: 0, label: 'Tudo junto', total: t }];
    }
    const byPet = new Map<string | null, typeof openItems>();
    for (const it of openItems) {
      const pid = it.pet_id ?? null;
      if (!byPet.has(pid)) byPet.set(pid, []);
      byPet.get(pid)!.push(it);
    }
    const nullItems = byPet.get(null) ?? [];
    byPet.delete(null);
    const rows: { groupIndex: number; label: string; total: number }[] = [];
    let gi = 0;
    const sortedPetIds = [...byPet.keys()].filter((k): k is string => k != null).sort();
    for (const pid of sortedPetIds) {
      const arr = byPet.get(pid)!;
      const t = arr.reduce((s, it) => s + Number(it.line_total ?? 0), 0);
      const petLabel = arr[0]?.pet_name ?? `Pet (${pid.slice(0, 8)}…)`;
      rows.push({ groupIndex: gi++, label: petLabel, total: t });
    }
    if (nullItems.length) {
      const t = nullItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0);
      if (rows.length === 0) {
        rows.push({ groupIndex: 0, label: 'Tutor (itens sem pet)', total: t });
      } else {
        const attach = Math.min(Math.max(0, tutorGroupIdx), rows.length - 1);
        rows[attach] = {
          ...rows[attach],
          total: round2(rows[attach].total + t),
          label: `${rows[attach].label} + tutor`,
        };
      }
    }
    return rows;
  }, [openItems, grouping, tutorGroupIdx]);

  const chargeableTotal = useMemo(() => {
    // Settle v1: o cobrável é o saldo total da comanda (itens abertos líquidos + residual dos recebíveis),
    // não só os itens em aberto. Isso garante que a soma mostrada ao caixa = balance_due.
    if (settleAvailable) return round2(Math.max(0, settleBalanceDue));
    if (isReceivableOnlyMode) return receivableBalance;
    const openGross = round2(groupTotals.reduce((s, g) => s + g.total, 0));
    if (grouping !== 'all' || !detail) return openGross;
    // Com agrupamento único, o valor cobrável deve refletir o saldo líquido (desconto de cabeçalho).
    const headerDisc = Number((detail.comanda as { discount_amount?: number } | undefined)?.discount_amount ?? 0);
    const allOpen = openItems.length > 0 && openItems.length === detail.items.length;
    if (allOpen && headerDisc > 0) {
      return round2(Math.max(0, openGross - headerDisc));
    }
    return openGross;
  }, [settleAvailable, settleBalanceDue, isReceivableOnlyMode, receivableBalance, groupTotals, grouping, detail, openItems.length]);

  const canPartialPay =
    settleAvailable || isReceivableOnlyMode || (grouping === 'all' && groupTotals.length <= 1);
  const allowMixedPayments = canPartialPay;
  const allowByPet = !settleAvailable || preview?.allow_by_pet !== false;
  const petGroupOptions = useMemo(() => {
    const byPet = new Map<string, string>();
    for (const it of openItems) {
      if (it.pet_id && !byPet.has(it.pet_id)) {
        byPet.set(it.pet_id, it.pet_name?.trim() || `Pet (${it.pet_id.slice(0, 8)}…)`);
      }
    }
    return [...byPet.keys()].sort().map((id, index) => ({
      index,
      label: byPet.get(id) ?? 'Pet',
    }));
  }, [openItems]);
  const hasTutorOnlyItems = openItems.some((it) => !it.pet_id);
  const canGroupByPet = allowByPet && petGroupOptions.length >= 2;
  const showAdvancedOptions =
    !isReceivableOnlyMode &&
    canGroupByPet &&
    (action === 'receive_now' || action === 'leave_pending');

  // Força agrupamento «tudo junto» quando não há 2+ pets ou allow_by_pet=false.
  useEffect(() => {
    if (!canGroupByPet && grouping === 'by_pet') {
      setGrouping('all');
    }
  }, [canGroupByPet, grouping]);
  const legacyMixedBalanceBlocked =
    !settleAvailable &&
    !previewLoading &&
    openItems.length > 0 &&
    Number(detail?.balance_due ?? 0) - round2(openItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0)) > 0.02;

  useEffect(() => {
    if (!open || action !== 'receive_now' || chargeableTotal <= 0) return;
    const method = defaultPaymentMethod(acceptedPaymentMethods);
    const line = createDefaultPaymentLine(method, chargeableTotal);
    setPaymentLines([line]);
    paymentIdempotencyKeysRef.current = { [line.id]: newIdempotencyKey() };
  }, [open, action, chargeableTotal, grouping, acceptedPaymentMethods, isReceivableOnlyMode]);

  const petChips = useMemo(() => {
    const names = new Set<string>();
    const comandaPet = (detail?.comanda?.pet as { name?: string } | null)?.name;
    if (comandaPet) names.add(comandaPet);
    for (const it of openItems) {
      if (it.pet_name) names.add(it.pet_name);
    }
    return [...names];
  }, [detail, openItems]);

  const openItemsNet = useMemo(() => {
    const headerDisc = Number((detail?.comanda as { discount_amount?: number } | undefined)?.discount_amount ?? 0);
    const allOpen = Boolean(detail && openItems.length > 0 && openItems.length === detail.items.length);
    if (allOpen && headerDisc > 0) return round2(Math.max(0, openItemsTotal - headerDisc));
    return openItemsTotal;
  }, [detail, openItems.length, openItemsTotal]);

  const priorBalance = round2(Math.max(0, balanceDue - openItemsNet));

  const notifyDataChanged = () => {
    onDataChanged?.();
  };

  const finishLeavePending = (comandaId: string, receivableIds: string[]) => {
    showSuccess('Cobrança pendente criada.');
    onSuccess?.({ receivableIds, comandaId, kind: 'leave_pending' });
    onClose();
  };

  // Valida linhas de pagamento (reaproveitado por /settle e /checkout legado).
  const buildValidatedLines = ():
    | {
        ok: true;
        lines: Array<{
          method: HubPaymentMethod;
          amount: number;
          tendered: number | null;
          installments: number;
          lineId: string;
        }>;
      }
    | { ok: false; error: string } => {
    if (!paymentLines.length) {
      return { ok: false, error: 'Informe ao menos uma forma de pagamento.' };
    }
    const out: Array<{
      method: HubPaymentMethod;
      amount: number;
      tendered: number | null;
      installments: number;
      lineId: string;
    }> = [];
    for (const line of paymentLines) {
      const amount = parseAmount(line.amountStr);
      if (Number.isNaN(amount) || amount <= 0) {
        return { ok: false, error: 'Informe valores de pagamento válidos em todas as linhas.' };
      }
      if (line.method === 'cash' && !cashSessionId) {
        return { ok: false, error: 'Abra o caixa nesta unidade para receber em dinheiro.' };
      }
      let tendered: number | null = null;
      if (line.method === 'cash' && line.tenderedStr.trim()) {
        tendered = parseAmount(line.tenderedStr);
        if (Number.isNaN(tendered) || tendered <= 0) {
          return { ok: false, error: 'Valor recebido em dinheiro inválido.' };
        }
        if (amount > tendered + 0.02) {
          return {
            ok: false,
            error: 'O valor do pagamento não pode ser maior que o valor recebido (troco).',
          };
        }
      }
      const installments =
        line.method === 'credit_card'
          ? Math.max(1, Math.min(99, Math.floor(Number(line.installments) || 1)))
          : 1;
      out.push({
        method: line.method,
        amount: round2(amount),
        tendered,
        installments,
        lineId: line.id,
      });
    }
    const totalPay = round2(out.reduce((s, l) => s + l.amount, 0));
    if (totalPay > chargeableTotal + 0.02) {
      return { ok: false, error: `Valor não pode ser maior que ${formatBrl(chargeableTotal)}.` };
    }
    if (!allowMixedPayments && Math.abs(totalPay - chargeableTotal) > 0.02) {
      return { ok: false, error: 'Com agrupamento por pet, receba o valor total de cada grupo.' };
    }
    if (!allowMixedPayments && out.length > 1) {
      return { ok: false, error: 'Pagamento misto disponível apenas no agrupamento «tudo junto».' };
    }
    return { ok: true, lines: out };
  };

  // Settle v1: executa POST /settle com idempotência, retry e tratamento de 409.
  const executeSettle = useCallback(
    async (
      comandaId: string,
      body: SettleComandaBody,
      opts: { changeAmount: number; paymentMethodHint?: HubPaymentMethod; amount: number; kind: 'receive_now' | 'leave_pending' },
    ) => {
      // Persiste chave+body: se o usuário fechar incerto, reabre e retentamos antes de qualquer coisa.
      try {
        sessionStorage.setItem(
          `settle:pending:${comandaId}`,
          JSON.stringify({ key: body.idempotency_key, body }),
        );
      } catch {
        /* storage pode falhar em modo privado — segue sem persistência */
      }

      let attempts = 0;
      while (true) {
        attempts += 1;
        try {
          const result = await hubComandaApi.settleComanda(comandaId, body);
          settleIdemRef.current = null;
          try {
            sessionStorage.removeItem(`settle:pending:${comandaId}`);
          } catch {
            /* ignore */
          }
          setSettleRetrying(false);
          notifyDataChanged();
          if (opts.kind === 'leave_pending') {
            finishLeavePending(comandaId, result.receivable_ids ?? []);
            return;
          }
          setSuccessState({
            kind: 'receive_now',
            comandaId,
            amount: opts.amount,
            paymentMethod: opts.paymentMethodHint,
            changeAmount: opts.changeAmount > 0.009 ? opts.changeAmount : undefined,
            receivableIds: result.receivable_ids ?? [],
          });
          return;
        } catch (e: unknown) {
          const err = e as { status?: number; code?: string; message?: string };
          const status = err.status ?? 0;
          const code = err.code ?? '';
          if (code === 'BALANCE_CHANGED' || code === 'ORIGIN_OUT_OF_SYNC' || code === 'PREVIEW_TOKEN_MISMATCH') {
            settleIdemRef.current = null;
            try {
              sessionStorage.removeItem(`settle:pending:${comandaId}`);
            } catch {
              /* ignore */
            }
            setSettleRetrying(false);
            setError('O saldo da comanda mudou. Atualizamos os dados — confira e confirme novamente.');
            await loadComanda();
            return;
          }
          if (code === 'ACTIVE_PAYMENT_LINK') {
            setSettleRetrying(false);
            setError('Há um link de pagamento ativo. Marque a confirmação para prosseguir.');
            return;
          }
          if (code === 'IDEMPOTENCY_PAYLOAD_MISMATCH') {
            settleIdemRef.current = null;
            try {
              sessionStorage.removeItem(`settle:pending:${comandaId}`);
            } catch {
              /* ignore */
            }
            setSettleRetrying(false);
            setError('Divergência na tentativa anterior. Confirme novamente para refazer com nova chave.');
            return;
          }
          const retryable = code === 'RETRY' || status === 0 || status >= 500;
          if (retryable && attempts < 3) {
            setSettleRetrying(true);
            await new Promise((r) => setTimeout(r, 700 * attempts));
            continue;
          }
          setSettleRetrying(false);
          setError(err.message || 'Erro ao finalizar comanda');
          return;
        }
      }
    },
    [finishLeavePending, loadComanda],
  );

  // Ao reabrir com uma operação pendente, tenta concluir primeiro usando a mesma chave/body.
  useEffect(() => {
    if (!open || !preview || !settleAvailable) return;
    const cid = detail?.comanda?.id as string | undefined;
    if (!cid) return;
    let stored: { key: string; body: SettleComandaBody } | null = null;
    try {
      const raw = sessionStorage.getItem(`settle:pending:${cid}`);
      if (raw) stored = JSON.parse(raw) as { key: string; body: SettleComandaBody };
    } catch {
      stored = null;
    }
    if (!stored || !stored.body?.idempotency_key) return;
    setLoading(true);
    setSettleRetrying(true);
    setError(null);
    void executeSettle(cid, stored.body, {
      changeAmount: 0,
      amount: Number(stored.body.expected_balance_due ?? 0),
      kind: stored.body.mode === 'receive' ? 'receive_now' : 'leave_pending',
    }).finally(() => setLoading(false));
    // Executa só uma vez por abertura/preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settleAvailable, preview?.comanda_id]);

  const saleDateFields = ():
    | { ok: true; sale_date?: string; sale_date_reason?: string; cash_disposition?: 'drawer_today' | 'already_closed' }
    | { ok: false; error: string } => {
    if (!showSaleDateFields) return { ok: true };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate)) return { ok: false, error: 'Informe a data da venda.' };
    if (saleDate > todayYmd) return { ok: false, error: 'A data da venda não pode ser futura.' };
    if (!saleDateIsPast) return { ok: true, sale_date: saleDate };
    const yesterday = (() => {
      const [y, m, d] = todayYmd.split('-').map(Number);
      return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
    })();
    if (saleDate < yesterday && !canAdjustOlderSaleDate) {
      return { ok: false, error: 'Só o financeiro, o gestor ou o admin pode lançar venda anterior a ontem.' };
    }
    if (saleDateReason.trim().length < 3) {
      return { ok: false, error: 'Informe o motivo da venda com data anterior (mín. 3 caracteres).' };
    }
    const needsCashChoice = action === 'receive_now' && hasCashPayment;
    if (needsCashChoice && cashDisposition !== 'drawer_today' && cashDisposition !== 'already_closed') {
      return { ok: false, error: 'Informe se o dinheiro ainda está na gaveta de hoje.' };
    }
    return {
      ok: true,
      sale_date: saleDate,
      sale_date_reason: saleDateReason.trim(),
      cash_disposition:
        needsCashChoice && (cashDisposition === 'drawer_today' || cashDisposition === 'already_closed')
          ? cashDisposition
          : undefined,
    };
  };

  const submit = async () => {
    if (!detail?.comanda?.id) return;
    if (financeHandoffFollowUp) {
      setError('Comanda enviada ao financeiro. O recebimento manual continua no módulo Financeiro.');
      return;
    }
    const comandaId = detail.comanda.id as string;
    const salePayload = saleDateFields();
    if (!salePayload.ok) {
      setError(salePayload.error);
      return;
    }

    // Fluxo legado bloqueado quando há saldo misto e settle v1 indisponível.
    if (!settleAvailable && legacyMixedBalanceBlocked && action === 'receive_now') {
      setError(
        'Recebimento unificado temporariamente indisponível. Deixe pendente ou cobre o título pela cobrança do recebível.',
      );
      return;
    }

    setLoading(true);
    setError(null);
    try {
      // ── Caminho settle v1 ────────────────────────────────────────────
      if (settleAvailable && preview && action !== 'cancel') {
        const mode: 'receive' | 'bill_only' = action === 'receive_now' ? 'receive' : 'bill_only';
        let payments: SettleComandaPaymentInput[] | undefined;
        let amountPaid = 0;
        let changeAmount = 0;
        let paymentMethodHint: HubPaymentMethod | undefined;
        if (mode === 'receive' && chargeableTotal > 0.02) {
          const validated = buildValidatedLines();
          if (!validated.ok) {
            setError(validated.error);
            setLoading(false);
            return;
          }
          const total = round2(validated.lines.reduce((s, l) => s + l.amount, 0));
          if (total > chargeableTotal + 0.02) {
            setError(`Valor não pode ser maior que ${formatBrl(chargeableTotal)}.`);
            setLoading(false);
            return;
          }
          if (Math.abs(total - chargeableTotal) > 0.02) {
            setError(
              `Soma dos pagamentos (${formatBrl(total)}) deve ser igual ao saldo a receber (${formatBrl(chargeableTotal)}).`,
            );
            setLoading(false);
            return;
          }
          payments = validated.lines.map((l) => ({
            amount: l.amount,
            payment_method: l.method,
            cash_session_id: l.method === 'cash' ? cashSessionId : null,
            installments: l.installments,
            tendered_amount: l.tendered,
          }));
          amountPaid = total;
          changeAmount = totalChangeDue(paymentLines);
          if (validated.lines.length === 1) paymentMethodHint = validated.lines[0].method;
        }

        const effectiveGrouping: 'all' | 'by_pet' | 'manual' | undefined =
          openItems.length > 0 ? grouping : undefined;
        const bodyBase: Omit<SettleComandaBody, 'idempotency_key'> = {
          clinic_id: clinicId,
          mode,
          preview_token: preview.preview_token,
          expected_balance_due: Number(preview.balance_due ?? 0),
          acknowledge_active_payment_link: preview.active_payment_link ? ackPaymentLink : undefined,
          grouping: effectiveGrouping,
          tutor_items_group_index:
            openItems.length > 0 && grouping === 'by_pet' ? tutorGroupIdx : undefined,
          due_date: mode === 'bill_only' ? dueDate : undefined,
          payments,
          sale_date: salePayload.sale_date,
          sale_date_reason: salePayload.sale_date_reason,
          cash_disposition: salePayload.cash_disposition,
        };
        const fingerprint = JSON.stringify(bodyBase);
        if (!settleIdemRef.current || settleIdemRef.current.fingerprint !== fingerprint) {
          settleIdemRef.current = { key: newIdempotencyKey(), fingerprint };
        }
        const body: SettleComandaBody = {
          ...bodyBase,
          idempotency_key: settleIdemRef.current.key,
        };
        await executeSettle(comandaId, body, {
          amount: mode === 'receive' ? amountPaid : Number(preview.open_net ?? 0),
          changeAmount,
          paymentMethodHint,
          kind: mode === 'receive' ? 'receive_now' : 'leave_pending',
        });
        setLoading(false);
        return;
      }

      // ── Caminho legado ───────────────────────────────────────────────
      if (action === 'cancel') {
        if (waiveReason.trim().length < 3) {
          setError('Informe o motivo do cancelamento (mín. 3 caracteres).');
          setLoading(false);
          return;
        }
        await hubComandaApi.checkout(comandaId, {
          clinic_id: clinicId,
          grouping: 'all',
          action: 'cancel',
          waive_reason: waiveReason.trim(),
          payment_timing: 'on_checkout',
        });
        notifyDataChanged();
        onSuccess?.({ receivableIds: [], comandaId, kind: 'cancel' });
        onClose();
        return;
      }

      if (action === 'leave_pending') {
        const res = await hubComandaApi.checkout(comandaId, {
          clinic_id: clinicId,
          grouping,
          tutor_items_group_index: grouping === 'by_pet' ? tutorGroupIdx : undefined,
          action: 'leave_pending',
          due_date: dueDate,
          payment_timing: paymentTiming,
          sale_date: salePayload.sale_date,
          sale_date_reason: salePayload.sale_date_reason,
        });
        notifyDataChanged();
        finishLeavePending(comandaId, res.receivable_ids ?? []);
        return;
      }

      const ensureIdemKey = (lineId: string) => {
        if (!paymentIdempotencyKeysRef.current[lineId]) {
          paymentIdempotencyKeysRef.current[lineId] = newIdempotencyKey();
        }
        return paymentIdempotencyKeysRef.current[lineId];
      };

      // Cobertura total (pacote/desconto): encerra sem linhas de pagamento.
      if (
        !isReceivableOnlyMode &&
        chargeableTotal <= 0.02 &&
        openItems.length > 0 &&
        action === 'receive_now'
      ) {
        const res = await hubComandaApi.checkout(comandaId, {
          clinic_id: clinicId,
          grouping,
          tutor_items_group_index: grouping === 'by_pet' ? tutorGroupIdx : undefined,
          action: 'receive_now',
          payment_timing: paymentTiming,
          sale_date: salePayload.sale_date,
          sale_date_reason: salePayload.sale_date_reason,
        });
        notifyDataChanged();
        setSuccessState({
          kind: 'receive_now',
          comandaId,
          amount: 0,
          receivableIds: res.receivable_ids ?? [],
        });
        return;
      }

      const validated = buildValidatedLines();
      if (!validated.ok) {
        setError(validated.error);
        setLoading(false);
        return;
      }
      const payLines = validated.lines;
      const amount = round2(payLines.reduce((s, l) => s + l.amount, 0));
      const changeAmount = totalChangeDue(paymentLines);

      if (isReceivableOnlyMode) {
        if (!activeReceivableId) {
          setError('Nenhum recebível ativo encontrado para pagamento.');
          setLoading(false);
          return;
        }
        for (const line of payLines) {
          await hubFinancialApi.createReceivablePayment(activeReceivableId, {
            clinic_id: clinicId,
            amount: line.amount,
            payment_method: line.method,
            installments: line.installments,
            cash_session_id: line.method === 'cash' ? cashSessionId : null,
            idempotency_key: ensureIdemKey(line.lineId),
            tendered_amount: line.tendered,
          });
        }
        paymentIdempotencyKeysRef.current = {};
        notifyDataChanged();
        setSuccessState({
          kind: 'receive_now',
          comandaId,
          amount,
          paymentMethod: payLines.length === 1 ? payLines[0].method : undefined,
          changeAmount: changeAmount > 0.009 ? changeAmount : undefined,
          receivableIds: [activeReceivableId],
        });
        return;
      }

      const payments =
        allowMixedPayments && groupTotals.length <= 1
          ? payLines.map((line) => ({
              group_index: groupTotals[0]?.groupIndex ?? 0,
              amount: line.amount,
              payment_method: line.method,
              installments: line.installments,
              cash_session_id: line.method === 'cash' ? cashSessionId : null,
              idempotency_key: ensureIdemKey(line.lineId),
              tendered_amount: line.tendered,
            }))
          : groupTotals
              .filter((g) => g.total > 0.009)
              .map((g, idx) => {
                const line = payLines[0];
                const lineId = `${line.lineId}-g${idx}`;
                return {
                  group_index: g.groupIndex,
                  amount: g.total,
                  payment_method: line.method,
                  installments: line.installments,
                  cash_session_id: line.method === 'cash' ? cashSessionId : null,
                  idempotency_key: ensureIdemKey(lineId),
                  tendered_amount: line.tendered,
                };
              });

      if (openItems.length > 0 && payments.length === 0) {
        setError('Não há valor por grupo para receber. Verifique os itens em aberto.');
        setLoading(false);
        return;
      }

      const res = await hubComandaApi.checkout(comandaId, {
        clinic_id: clinicId,
        grouping,
        tutor_items_group_index: grouping === 'by_pet' ? tutorGroupIdx : undefined,
        action: 'receive_now',
        payments: payments.length ? payments : undefined,
        payment_timing: paymentTiming,
        sale_date: salePayload.sale_date,
        sale_date_reason: salePayload.sale_date_reason,
        cash_disposition: salePayload.cash_disposition,
      });
      // Sucesso: limpa keys para que uma nova operação legítima (mesmo payload)
      // gere UUIDs novas. Em erro (catch), as keys permanecem para retry.
      paymentIdempotencyKeysRef.current = {};
      notifyDataChanged();
      setSuccessState({
        kind: 'receive_now',
        comandaId,
        amount,
        paymentMethod: payLines.length === 1 ? payLines[0].method : undefined,
        changeAmount: changeAmount > 0.009 ? changeAmount : undefined,
        receivableIds: res.receivable_ids,
      });
    } catch (e: unknown) {
      const err = e as { status?: number; code?: string; message?: string };
      if (err.code === 'MIXED_BALANCE_REQUIRES_SETTLE') {
        setError('Saldo misto — recarregando para usar liquidação atômica. Confirme novamente.');
        // Recarrega detail + preview para habilitar o caminho /settle.
        await loadComanda();
      } else {
        setError(err.message || 'Erro no checkout');
      }
    } finally {
      setLoading(false);
    }
  };

  const guardianPhone = useMemo(() => {
    const g = detail?.comanda?.guardian as { phone?: string | null; full_name?: string } | null | undefined;
    return g?.phone?.trim() ?? '';
  }, [detail]);

  const guardianName = useMemo(() => {
    const g = detail?.comanda?.guardian as { full_name?: string } | null | undefined;
    return g?.full_name ?? '';
  }, [detail]);

  const originLabel = ORIGIN_LABELS[String(detail?.comanda?.origin_type ?? originType ?? '')] ??
    String(detail?.comanda?.origin_type ?? originType ?? '—');

  const openSuccessWhatsApp = async () => {
    if (!successState || !guardianPhone) return;
    setShareBusy(true);
    try {
      const { public_token } = await hubComandaApi.ensurePublicToken(successState.comandaId, clinicId);
      const publicUrl = hubComandaApi.publicLink(public_token);
      const firstName = guardianFirstName(guardianName);
      const msg = buildWhatsAppMessagePaymentReceipt(
        firstName,
        formatBrlLabel(successState.amount),
        paymentMethodLabel(
          successState.paymentMethod ??
            (paymentLines.length === 1 ? paymentLines[0].method : 'pix'),
        ),
      );
      const wa = waMeUrlWithText(guardianPhone, msg);
      if (wa) window.open(wa, '_blank', 'noopener,noreferrer');
    } finally {
      setShareBusy(false);
    }
  };

  const downloadSuccessPdf = async () => {
    if (!successState) return;
    setShareBusy(true);
    try {
      await downloadHubComandaPdf(successState.comandaId, clinicId);
    } finally {
      setShareBusy(false);
    }
  };

  const openSuccessCupom = async () => {
    if (!successState) return;
    setShareBusy(true);
    setSuccessActionError(null);
    try {
      await openHubComandaCupomPdf(successState.comandaId, clinicId);
    } catch (e: unknown) {
      setSuccessActionError((e as Error)?.message || 'Erro ao abrir cupom');
    } finally {
      setShareBusy(false);
    }
  };

  const finishSuccess = () => {
    if (successState) {
      onSuccess?.({
        receivableIds: successState.receivableIds,
        comandaId: successState.comandaId,
        kind: successState.kind,
      });
    }
    setSuccessState(null);
    onClose();
  };

  const handleScheduleFromPackageSale = () => {
    if (!packageSaleSchedule) return;
    navigateToAgendaFromPackageSale(navigate, packageSaleSchedule);
    finishSuccess();
  };

  const distributedPay = sumPaymentLines(paymentLines);
  const remainingAfterPay =
    allowMixedPayments && distributedPay > 0 && distributedPay < chargeableTotal - 0.009
      ? round2(chargeableTotal - distributedPay)
      : null;

  return (
    <HubSidePanel
      open={open}
      title={successState ? 'Cobrança registrada' : 'Cobrar — Comanda'}
      titleIcon={<Receipt size={20} strokeWidth={1.75} aria-hidden />}
      subtitle={
        successState
          ? 'Envie a confirmação ao cliente antes de fechar.'
          : 'Confirme os itens e registre o pagamento ou envie ao financeiro.'
      }
      size="wide"
      onClose={successState ? finishSuccess : onClose}
      footer={
        successState ? (
          <div className="hub-finance-page__drawer-footer">
            {packageSaleSchedule ? (
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary"
                onClick={handleScheduleFromPackageSale}
              >
                <Calendar size={16} aria-hidden />
                Agendar para {schedulePetLabel(packageSaleSchedule)}
              </button>
            ) : null}
            <button
              type="button"
              className={
                packageSaleSchedule
                  ? 'hub-clientes__btn hub-clientes__btn--ghost'
                  : 'hub-clientes__btn hub-clientes__btn--primary'
              }
              onClick={finishSuccess}
            >
              Concluir
            </button>
          </div>
        ) : (
          <div className="hub-finance-page__drawer-footer hub-checkout-drawer__footer">
            {detail && !checkoutLocked ? (
              <div className="hub-checkout-drawer__balance-bar" data-testid="checkout-balance-bar">
                <span>
                  Saldo a cobrar: <strong>{formatBrl(balanceDue)}</strong>
                </span>
                <span className="hub-checkout-drawer__balance-status">
                  {integratedChannel && recebeState?.statusLabel
                    ? recebeState.statusLabel
                    : action === 'leave_pending'
                      ? 'Deixar pendente'
                      : action === 'cancel'
                        ? 'Cancelar comanda'
                        : paidTotal > 0.02 && balanceDue > 0.02
                          ? 'Pagamento parcial'
                          : 'Aguardando recebimento'}
                </span>
              </div>
            ) : null}
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--secondary hub-checkout-drawer__close"
              onClick={onClose}
              disabled={loading}
            >
              Fechar
            </button>
            {integratedChannel ? (
              recebeState?.primaryVisible && recebeState.primaryLabel ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--primary"
                  disabled={
                    recebeState.primaryDisabled ||
                    checkoutLocked ||
                    !detail
                  }
                  onClick={() => recebeRef.current?.runPrimary()}
                >
                  {recebeState.busy ? 'Aguarde…' : recebeState.primaryLabel}
                </button>
              ) : null
            ) : (
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary"
                onClick={() => void submit()}
                disabled={
                  loading ||
                  !detail ||
                  checkoutLocked ||
                  financeHandoffFollowUp ||
                  financeReceivableOnlyBlocked ||
                  (settleAvailable &&
                    !!preview?.active_payment_link &&
                    (preview.active_payment_link.provider === 'mercadopago' || !ackPaymentLink)) ||
                  (!settleAvailable && legacyMixedBalanceBlocked && action === 'receive_now')
                }
              >
                {loading
                  ? settleRetrying
                    ? 'Verificando recebimento…'
                    : 'Processando…'
                  : action === 'receive_now' && chargeableTotal <= 0.02 && openItems.length > 0
                    ? 'Encerrar (cobertura)'
                    : action === 'receive_now'
                      ? 'Confirmar recebimento'
                      : 'Confirmar'}
              </button>
            )}
          </div>
        )
      }
    >
      <div className="hub-finance-page__card-panel hub-finance-page__card-panel--stack">
        {successState ? (
          <section className="hub-checkout-drawer__success">
            <p className="hub-checkout-drawer__success-text">
              {successState.amount <= 0.02
                ? 'Comanda encerrada com cobertura total (sem recebível avulso).'
                : 'Pagamento registrado. Envie a confirmação ao tutor se desejar.'}
            </p>
            {successState.changeAmount != null && successState.changeAmount > 0.009 ? (
              <p className="hub-clientes__muted">
                Troco a devolver: <strong>{formatBrl(successState.changeAmount)}</strong>
              </p>
            ) : null}
            <div className="hub-checkout-drawer__success-actions">
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary"
                disabled={shareBusy || !guardianPhone}
                title={!guardianPhone ? 'Cadastre o telefone do tutor' : undefined}
                onClick={() => void openSuccessWhatsApp()}
              >
                <MessageCircle size={18} aria-hidden />
                Abrir WhatsApp
              </button>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--ghost"
                disabled={shareBusy}
                onClick={() => void openSuccessCupom()}
              >
                <Printer size={18} aria-hidden />
                Imprimir cupom
              </button>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--ghost"
                disabled={shareBusy}
                onClick={() => void downloadSuccessPdf()}
              >
                <Download size={18} aria-hidden />
                Baixar PDF da comanda
              </button>
            </div>
            {!guardianPhone ? (
              <p className="hub-checkout-drawer__success-hint">
                Sem telefone no tutor — use o PDF ou copie a mensagem na ficha da comanda.
              </p>
            ) : null}
            {successActionError ? (
              <p className="hub-clientes__error" role="alert">
                {successActionError}
              </p>
            ) : null}
          </section>
        ) : (
          <>
            {error && (
              <p className="hub-clientes__error" role="alert">
                {error}
              </p>
            )}

            {settleRetrying && (
              <p className="hub-clientes__muted" role="status">
                Verificando recebimento… tentando novamente com a mesma chave.
              </p>
            )}

            {loading && !detail ? (
              <HubLoading variant="block" label="Carregando comanda…" />
            ) : null}

            {detail && checkoutLocked ? (
              <>
                <p className="hub-clientes__muted" role="status">
                  {checkoutLockedMessage}
                </p>
                {checkoutComandaId ? (
                  <RecebePendingRecovery comandaId={checkoutComandaId} onChanged={notifyDataChanged} />
                ) : null}
              </>
            ) : detail && financeReceivableOnlyBlocked ? (
              <section className="hub-checkout-drawer__section">
                <p className="hub-clientes__muted" role="status">
                  Itens já faturados. Registre o pagamento no painel à direita.
                </p>
              </section>
            ) : detail ? (
              <>
                <CheckoutDrawerHero
                  guardianName={guardianName}
                  guardianPhone={guardianPhone}
                  petNames={petChips}
                  badges={
                    <>
                      <span className="hub-checkout-drawer__origin-badge">{originLabel}</span>
                      {detail.operational_complete === false && (
                        <span className="hub-clientes__pill hub-finance-page__pill--warning">Serviço em andamento</span>
                      )}
                      {paidTotal > 0.02 && balanceDue > 0.02 && (
                        <span className="hub-clientes__pill hub-finance-page__pill--warning">Pagamento parcial</span>
                      )}
                    </>
                  }
                />

                <CheckoutDrawerSummaryGrid>
                  <CheckoutDrawerSummaryCell label="Total da comanda" value={formatBrl(comandaTotal)} />
                  <CheckoutDrawerSummaryCell label="Já pago" value={formatBrl(paidTotal)} />
                  <CheckoutDrawerSummaryCell label="Saldo a cobrar" value={formatBrl(balanceDue)} highlight />
                </CheckoutDrawerSummaryGrid>

                {financeHandoffFollowUp ? (
                  <p className="hub-clientes__muted hub-checkout-drawer__hint" role="status">
                    Comanda enviada ao financeiro. Aqui você acompanha e regulariza a cobrança integrada.
                    O recebimento manual e as alterações da comanda continuam no módulo Financeiro.
                  </p>
                ) : null}

                {detail.operational_complete === false && (
                  <p className="hub-clientes__muted hub-checkout-drawer__hint">
                    Atendimento ainda não finalizado — a comanda permanece aberta após o pagamento. Itens
                    novos do vet (ex.: medicação) entram aqui e geram novo saldo.
                  </p>
                )}

                {showExecutionPrompt ? (
                  <section className="hub-checkout-drawer__section">
                    <h3 className="hub-checkout-drawer__section-title">Quem executou?</h3>
                    <p className="hub-clientes__muted hub-checkout-drawer__hint">
                      Opcional para receber agora. Sem executor, a comissão fica como «Sem profissional» até
                      alguém marcar a execução. Para enviar ao financeiro, o executor é obrigatório.
                    </p>
                    <MarkExecutionForm
                      open={showExecutionPrompt}
                      item={executionTarget}
                      variant="compact"
                      keepOpenAfterSave={false}
                      idPrefix={`checkout-exec-${String(detail.comanda.id ?? '').slice(0, 8)}`}
                      onDone={(result) => {
                        if (result) setExecutionSaved(result);
                        void refreshDetailAfterExecution();
                      }}
                      showError={(msg) => setError(msg)}
                      showSuccess={() => undefined}
                    />
                  </section>
                ) : executionSaved ? (
                  <p className="hub-clientes__muted hub-checkout-drawer__hint" role="status">
                    Execução marcada · {executionSaved.staffLabel}
                  </p>
                ) : null}

                {(originType || detail.comanda.origin_type) &&
                  String(detail.comanda.origin_type ?? originType) !== 'manual' && (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                      disabled={loading}
                      onClick={() => void syncFromOrigin()}
                    >
                      Sincronizar itens com o serviço
                    </button>
                  )}

                {settleAvailable && preview?.origin_divergence && preview.origin_divergence.length > 0 && (
                  <p
                    className="hub-clientes__muted hub-checkout-drawer__origin-divergence"
                    role="status"
                    data-testid="checkout-origin-divergence"
                  >
                    ⚠ Atenção: {preview.origin_divergence.length === 1
                      ? preview.origin_divergence[0].message
                      : `${preview.origin_divergence.length} itens já faturados diferem do serviço de origem.`}{' '}
                    Isso não bloqueia o recebimento; revise antes de confirmar.
                  </p>
                )}

                {settleAvailable && preview && preview.active_payment_link && (
                  <section
                    className="hub-checkout-drawer__section hub-checkout-drawer__prior-balance"
                    role="alert"
                  >
                    <h3 className="hub-checkout-drawer__section-title">
                      {preview.active_payment_link.channel === 'infinite_tap'
                        ? 'Cobrança por aproximação em andamento'
                        : 'Link de pagamento ativo'}
                    </h3>
                    <p className="hub-clientes__muted">
                      {preview.active_payment_link.channel === 'infinite_tap' ? (
                        <>
                          Há uma cobrança InfiniteTap em andamento ({preview.active_payment_link.status})
                          no valor de{' '}
                          <strong>
                            {formatBrl((preview.active_payment_link.amount_cents ?? 0) / 100)}
                          </strong>
                          . Confirme no painel de aproximação se o pagamento já ocorreu antes de
                          registrar aqui, para não duplicar a cobrança.
                        </>
                      ) : preview.active_payment_link.provider === 'mercadopago' ? (
                        <>
                          Há uma cobrança Mercado Pago ainda pagável (
                          {preview.active_payment_link.status}) no valor de{' '}
                          <strong>
                            {formatBrl((preview.active_payment_link.amount_cents ?? 0) / 100)}
                          </strong>
                          {preview.active_payment_link.checkout_url ? (
                            <>
                              {' '}
                              —{' '}
                              <a
                                href={preview.active_payment_link.checkout_url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                abrir checkout
                              </a>
                            </>
                          ) : null}
                          . O Hub não invalida essa Order. O recebimento manual fica bloqueado até a
                          cobrança ser resolvida.
                        </>
                      ) : (
                        <>
                          Há um link de pagamento ativo ({preview.active_payment_link.status}) no valor
                          de{' '}
                          <strong>
                            {formatBrl((preview.active_payment_link.amount_cents ?? 0) / 100)}
                          </strong>
                          {preview.active_payment_link.checkout_url ? (
                            <>
                              {' '}
                              —{' '}
                              <a
                                href={preview.active_payment_link.checkout_url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                abrir checkout
                              </a>
                            </>
                          ) : null}
                          . Confirme que o tutor não está pagando pelo link antes de registrar aqui,
                          para não duplicar a cobrança.
                        </>
                      )}
                    </p>
                    {preview.active_payment_link.provider === 'mercadopago' ? null : (
                    <label className="hub-checkout-drawer__choice">
                      <input
                        type="checkbox"
                        checked={ackPaymentLink}
                        onChange={(e) => setAckPaymentLink(e.target.checked)}
                      />
                      <span className="hub-checkout-drawer__choice-label">
                        {preview.active_payment_link.channel === 'infinite_tap'
                          ? 'Reconheço a cobrança por aproximação e quero prosseguir com a liquidação.'
                          : 'Reconheço o link ativo e quero prosseguir com a liquidação.'}
                      </span>
                    </label>
                    )}
                  </section>
                )}

                {settleAvailable && preview && preview.receivables.length > 0 && (
                  <section className="hub-checkout-drawer__section">
                    <h3 className="hub-checkout-drawer__section-title">
                      Já faturado ({preview.receivables.length})
                    </h3>
                    <ul className="hub-finance-page__item-list">
                      {preview.receivables.map((r) => (
                        <li
                          key={r.receivable_id}
                          className="hub-finance-page__item-list-row"
                          style={{ flexDirection: 'column', alignItems: 'stretch' }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              gap: 8,
                              flexWrap: 'wrap',
                            }}
                          >
                            <span className="hub-clientes__muted">
                              Vencimento: {r.due_date ?? '—'} · Original {formatBrl(Number(r.final_amount ?? r.original_amount ?? 0))}
                              {' · '}Pago {formatBrl(Number(r.paid_amount ?? 0))}
                            </span>
                            <strong>Saldo {formatBrl(Number(r.balance_amount ?? 0))}</strong>
                          </div>
                          {r.lines.length > 0 && (
                            <ul className="hub-clientes__muted" style={{ margin: '4px 0 0 16px' }}>
                              {r.lines.map((l) => (
                                <li key={l.id}>
                                  {l.description}
                                  {l.quantity && l.quantity !== 1 ? ` · ${l.quantity}×` : ''}
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {openItems.length > 0 && (
                  <section className="hub-checkout-drawer__section">
                    <h3 className="hub-checkout-drawer__section-title">
                      {settleAvailable ? `A faturar agora (${openItems.length})` : `Itens em aberto (${openItems.length})`}
                    </h3>
                    {settleAvailable && preview && preview.header_discount_on_open > 0 ? (
                      <p className="hub-clientes__muted">
                        Líquido em aberto: <strong>{formatBrl(Number(preview.open_net ?? 0))}</strong> — já
                        considerando desconto de cabeçalho de{' '}
                        {formatBrl(Number(preview.header_discount_on_open ?? 0))}.
                      </p>
                    ) : null}
                    <div className="hub-checkout-drawer__items-table-wrap">
                      <table className="hub-checkout-drawer__items-table">
                        <thead>
                          <tr>
                            <th>Descrição</th>
                            {showCheckoutPetColumn ? <th>Pet</th> : null}
                            <th>Qtd</th>
                            <th>Unit.</th>
                            <th>Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {openItems.map((it) => (
                            <tr key={it.id}>
                              <td>{it.description}</td>
                              {showCheckoutPetColumn ? (
                                <td className="hub-checkout-drawer__cell-muted">{it.pet_name ?? '—'}</td>
                              ) : null}
                              <td className="hub-checkout-drawer__cell-muted">{Number(it.quantity ?? 1)}</td>
                              <td className="hub-checkout-drawer__cell-muted">
                                {formatBrl(Number(it.unit_amount ?? 0))}
                              </td>
                              <td>
                                <strong>{formatBrl(Number(it.line_total ?? 0))}</strong>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {!settleAvailable && legacyMixedBalanceBlocked && (
                  <section
                    className="hub-checkout-drawer__section hub-checkout-drawer__prior-balance"
                    role="alert"
                  >
                    <h3 className="hub-checkout-drawer__section-title">Saldo misto</h3>
                    <p className="hub-clientes__muted">
                      Recebimento unificado temporariamente indisponível. Você pode{' '}
                      <strong>deixar pendente</strong> (gera cobrança só dos itens em aberto) ou abrir o
                      recebível existente em{' '}
                      {activeReceivableId ? (
                        <Link
                          to={`/hub/financeiro/receivables/${activeReceivableId}`}
                        >
                          Pagamento do título — não quita a comanda
                        </Link>
                      ) : (
                        <span>Financeiro → cobranças</span>
                      )}
                      .
                    </p>
                  </section>
                )}

                {!settleAvailable && priorBalance > 0.02 && openItems.length > 0 && !legacyMixedBalanceBlocked && (
                  <section className="hub-checkout-drawer__section hub-checkout-drawer__prior-balance">
                    <h3 className="hub-checkout-drawer__section-title">Saldo de cobranças anteriores</h3>
                    <p className="hub-clientes__muted">
                      Há <strong>{formatBrl(priorBalance)}</strong> pendente de recebíveis já faturados.
                    </p>
                  </section>
                )}

                {isReceivableOnlyMode && (
                  <section className="hub-checkout-drawer__section">
                    <h3 className="hub-checkout-drawer__section-title">Saldo pendente</h3>
                    <p className="hub-clientes__muted">
                      Todos os itens já foram faturados. Informe o valor a receber sobre o saldo de{' '}
                      <strong>{formatBrl(receivableBalance)}</strong>.
                    </p>
                    {receivableDetail?.payments && receivableDetail.payments.length > 0 && (
                      <ul className="hub-finance-page__item-list">
                        {receivableDetail.payments.map((p) => (
                          <li key={p.id} className="hub-finance-page__item-list-row">
                            <span>
                              {paymentMethodLabel(p.payment_method as HubPaymentMethod)}
                            </span>
                            <span>{formatBrl(Number(p.amount ?? 0))}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}

                {showSaleDateFields ? (
                  <section className="hub-checkout-drawer__section hub-checkout-drawer__sale-date">
                    <HubDateField
                      id="checkout-sale-date"
                      label="Data da venda"
                      valueIso={saleDate}
                      onChangeIso={setSaleDate}
                      showTodayButton={saleDateIsPast}
                      hint={
                        saleDateIsPast
                          ? 'Data anterior pede o motivo e não altera estoque nem nota fiscal.'
                          : undefined
                      }
                    />
                    {saleDateIsPast ? (
                      <>
                        <div className="hub-checkout-drawer__field hub-checkout-drawer__sale-date-reason">
                          <label className="hub-checkout-drawer__field-label" htmlFor="checkout-sale-date-reason">
                            Motivo da data anterior
                          </label>
                          <input
                            id="checkout-sale-date-reason"
                            className="hub-checkout-drawer__field-control"
                            value={saleDateReason}
                            onChange={(e) => setSaleDateReason(e.target.value)}
                            maxLength={2000}
                          />
                        </div>
                        {action === 'receive_now' && hasCashPayment ? (
                          <fieldset className="hub-checkout-drawer__choice-group">
                            <legend className="hub-clientes__label">O dinheiro ainda está na gaveta de hoje?</legend>
                            <label className="hub-checkout-drawer__choice">
                              <input
                                type="radio"
                                name="checkout-cash-disposition"
                                checked={cashDisposition === 'drawer_today'}
                                onChange={() => setCashDisposition('drawer_today')}
                              />
                              <span>Sim, ainda está na gaveta de hoje</span>
                            </label>
                            <label className="hub-checkout-drawer__choice">
                              <input
                                type="radio"
                                name="checkout-cash-disposition"
                                checked={cashDisposition === 'already_closed'}
                                onChange={() => setCashDisposition('already_closed')}
                              />
                              <span>Não, já saiu ou já foi conferido no caixa daquele dia</span>
                            </label>
                          </fieldset>
                        ) : null}
                      </>
                    ) : null}
                  </section>
                ) : null}

                <CheckoutDrawerBillingShell>
                  <CheckoutDrawerActionTabs
                    action={action}
                    onActionChange={setAction}
                    tabs={[
                      { value: 'receive_now', label: 'Receber agora' },
                      ...(openItems.length > 0 ? [{ value: 'leave_pending' as const, label: 'Deixar pendente' }] : []),
                      { value: 'cancel', label: 'Cancelar' },
                    ]}
                  />

                {action === 'receive_now' && chargeableTotal <= 0.02 && openItems.length > 0 ? (
                  <section className="hub-checkout-drawer__payment-block">
                    <p className="hub-clientes__muted">
                      Valor a pagar é zero (cobertura por pacote ou desconto). Confirme para encerrar a
                      comanda sem gerar recebível avulso.
                    </p>
                  </section>
                ) : null}

                {action === 'receive_now' &&
                !(chargeableTotal <= 0.02 && openItems.length > 0) &&
                showChannelSelector ? (
                  <CheckoutPaymentChannelSelector
                    value={paymentChannel}
                    showLink={linkAvailable || paymentChannel === 'link'}
                    showTap={tapAvailable || paymentChannel === 'tap'}
                    disabled={
                      recebeState?.intentChannel === 'tap' &&
                      Boolean(recebeState?.hasOpenIntent || recebeState?.needsRegularization)
                    }
                    onChange={(next) => {
                      channelChosenByUser.current = true;
                      setPaymentChannel(next);
                    }}
                  />
                ) : null}

                {action === 'receive_now' &&
                !(chargeableTotal <= 0.02 && openItems.length > 0) &&
                integratedChannel &&
                checkoutComandaId ? (
                  <RecebePaymentSidePanel
                    ref={recebeRef}
                    embedded
                    open={open}
                    onClose={onClose}
                    clinicId={clinicId}
                    sourceType="comanda"
                    sourceId={checkoutComandaId}
                    channel={paymentChannel === 'tap' ? 'tap' : 'link'}
                    receivableIds={detail?.active_receivable_ids ?? []}
                    guardianId={
                      ((detail?.comanda?.guardian as { id?: string } | null | undefined)?.id ??
                        (detail?.comanda?.guardian_id as string | null | undefined)) ??
                      null
                    }
                    customer={{
                      name: guardianName,
                      phone_number: guardianPhone || undefined,
                      email:
                        ((detail?.comanda?.guardian as { email?: string | null } | null | undefined)?.email ??
                          undefined) ||
                        undefined,
                    }}
                    amountHint={chargeableTotal}
                    saleDate={showSaleDateFields ? saleDate : null}
                    saleDateReason={showSaleDateFields ? saleDateReason : null}
                    grouping={grouping}
                    tutorItemsGroupIndex={grouping === 'by_pet' ? tutorGroupIdx : null}
                    onChanged={() => {
                      notifyDataChanged();
                      void loadComanda();
                    }}
                    onStateChange={handleRecebeState}
                    primaryInFooter
                  />
                ) : null}

                {action === 'receive_now' && !(chargeableTotal <= 0.02 && openItems.length > 0) && !integratedChannel && (
                  <section className="hub-checkout-drawer__payment-block">
                    {!allowMixedPayments && groupTotals.length > 1 ? (
                      <p className="hub-clientes__muted">
                        Com agrupamento por pet, o valor total de cada grupo será cobrado
                        integralmente com a mesma forma de pagamento.
                      </p>
                    ) : null}
                    <CheckoutPaymentLinesEditor
                      due={chargeableTotal}
                      lines={paymentLines}
                      onChange={(next) => {
                        setPaymentLines(next);
                        for (const line of next) {
                          if (!paymentIdempotencyKeysRef.current[line.id]) {
                            paymentIdempotencyKeysRef.current[line.id] = newIdempotencyKey();
                          }
                        }
                      }}
                      acceptedMethods={acceptedPaymentMethods}
                      cardMachineFees={cardMachineFees}
                      cashSessionOpen={Boolean(cashSessionId)}
                      allowMultiple={allowMixedPayments}
                      disabled={loading}
                    />
                    {remainingAfterPay != null ? (
                      <p className="hub-clientes__muted">
                        Saldo restante após este pagamento:{' '}
                        <strong>{formatBrl(remainingAfterPay)}</strong>
                      </p>
                    ) : null}
                    {cashSessionId ? (
                      <p className="hub-checkout-drawer__session-hint">
                        Sessão de caixa aberta — recebimentos em dinheiro entram no histórico do dia.
                      </p>
                    ) : null}
                    <CheckoutDrawerPrepaidField
                      checked={paymentTiming === 'advance'}
                      onChange={(checked) => setPaymentTiming(checked ? 'advance' : 'on_checkout')}
                      serviceInProgress={detail?.operational_complete === false}
                    />
                  </section>
                )}

                {action === 'leave_pending' && (
                  <>
                    <div className="hub-clientes__field">
                      <HubDateField
                        id="checkout-due-date"
                        label="Vencimento"
                        valueIso={dueDate}
                        onChangeIso={setDueDate}
                      />
                    </div>
                    {settleAvailable && preview && preview.receivables.length > 0 ? (
                      <p className="hub-clientes__muted hub-checkout-drawer__hint">
                        «Deixar pendente» só gera cobrança dos itens em aberto — não liquida os recebíveis já
                        faturados acima. Para quitar o saldo total, use «Receber agora».
                      </p>
                    ) : null}
                  </>
                )}

                {action === 'cancel' && (
                  <CheckoutDrawerCancelReasonField
                    id="checkout-waive-reason"
                    value={waiveReason}
                    onChange={setWaiveReason}
                  />
                )}

                {showAdvancedOptions && (action === 'receive_now' || action === 'leave_pending') ? (
                  <CheckoutDrawerAdvancedOptions
                    grouping={grouping}
                    onGroupingChange={setGrouping}
                    tutorGroupIdx={tutorGroupIdx}
                    onTutorGroupIdxChange={setTutorGroupIdx}
                    petGroupOptions={petGroupOptions}
                    hasTutorOnlyItems={hasTutorOnlyItems}
                    groupTotals={groupTotals}
                    formatMoney={formatBrl}
                  />
                ) : null}
                </CheckoutDrawerBillingShell>
              </>
            ) : null}
          </>
        )}
      </div>
    </HubSidePanel>
  );
}
