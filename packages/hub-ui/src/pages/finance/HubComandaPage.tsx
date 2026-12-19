import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Lock, MessageSquare } from 'lucide-react';
import { usePermissions, getStoredClinicId } from '@petimi/web-core';
import {
  hubComandaApi,
  openHubComandaPdf,
  openHubComandaCupomPdf,
  type HubComandaAllowedGuardian,
  type HubComandaDetailResponse,
  type HubComandaEditContext,
  type HubComandaGuardianEmbed,
  type HubComandaPendingPriceApproval,
  type HubComandaPetEmbed,
  type HubComandaTimelinePayment,
} from '../../api/hubComandaApi';
import { hubClinicalApi } from '../../api/hubClinicalApi';
import { hubFinancialApi, type HubFinancePayment } from '../../api/hubFinancialApi';
import { hubInventoryApi, type HubInventoryItem, type HubInventoryLotRow } from '../../api/hubInventoryApi';
import { hubServiceTypesApi, type HubServiceType } from '../../api/hubServiceTypesApi';
import { resolveComandaTimelinePayments } from './hubComandaTimelinePayments';
import { useAlert } from '../../components/AlertProvider';
import { HubLoading, HubRefreshingBanner } from '../../components/HubLoading';
import { useKeepContentLoad } from '../../hooks/useKeepContentLoad';
import {
  resolveDiscountAmount,
  inferDiscountKindAndValue,
  type DiscountKind,
} from '../../components/billing/DiscountControl';
import { DiscountCard } from '../../components/billing/DiscountCard';
import { ComandaCheckoutDrawer } from './ComandaCheckoutDrawer';
import { HubComandaReceivableDrawer } from './HubComandaReceivableDrawer';
import { ComandaItemsSection } from './ComandaItemsSection';
import HubComandaDetailLayout from './HubComandaDetailLayout';
import { HubDateField } from '../../components/HubDateField';
import { MarkExecutionModal, type MarkExecutionTarget } from './MarkExecutionModal';
import { supportsMarkExecutionOrigin } from './caixaConferenceActions';
import { ymdSaoPaulo } from '../../utils/ymdSaoPaulo';
import {
  apiItemToDraft,
  computeLineTotal,
  NEW_ITEM_KEY_PREFIX,
  newProductDraft,
  newServiceDraft,
  parseMoney,
  round2,
  type ComandaItemDraft,
} from './comandaItemDraft';
import {
  buildWhatsAppMessageComandaLinkVariant,
  formatBrlLabel,
  guardianFirstName,
  waMeUrlWithText,
} from './hubComandaShareUtils';
import { isRecebeConfigured } from './recebeLinkActions';
import { RecebePaymentSidePanel } from './RecebePaymentSidePanel';
import {
  canSendToFinanceiroHandoff,
  resolveComandaCheckoutCTA,
  resolveComandaOperationalHref,
  resolveSendToFinanceiroConfirmMessage,
} from './hubComandaEditUtils';
import { useSelectedUnitId } from '../../utils/useSelectedUnitId';
import { matchInventoryByCode, pickLotWithStock } from '../../utils/inventoryCodeMatch';
import './hub-finance-page.css';
import '../orcamentos/orcamentos-page.css';

function isComandaSellableProduct(p: HubInventoryItem): boolean {
  if (p.deleted_at) return false;
  if (p.active === false) return false;
  if (p.item_kind !== 'product') return false;
  return true;
}

function extractGuardian(comanda: Record<string, unknown>): HubComandaGuardianEmbed | null {
  const g = comanda.guardian as HubComandaGuardianEmbed | null | undefined;
  if (!g?.id) return null;
  return g;
}

function extractPets(detail: HubComandaDetailResponse): HubComandaPetEmbed[] {
  if (detail.pets?.length) return detail.pets;
  const comanda = detail.comanda as Record<string, unknown> | undefined;
  const p = comanda?.pet as HubComandaPetEmbed | null | undefined;
  if (p?.id && p.name) return [p];
  return [];
}

export type HubComandaPageMode = 'caixa' | 'financeiro';

export type HubComandaPageProps = {
  mode?: HubComandaPageMode;
  refreshKey?: number;
};

export default function HubComandaPage({ mode = 'caixa', refreshKey = 0 }: HubComandaPageProps) {
  const { id: comandaId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const editContext: HubComandaEditContext = mode;
  const { hasPermission } = usePermissions();
  const { showError, showSuccess, showConfirm } = useAlert();
  const clinicId = getStoredClinicId();
  const unitId = useSelectedUnitId();

  const canWrite = hasPermission('hub.receivables.create');
  const canApprovePrices = hasPermission('hub.financial.write');
  const canRecebeCreate = hasPermission('hub.recebe.create');
  const canCorrectSaleDate = hasPermission('hub.financial.adjust');
  const [saleDateDraft, setSaleDateDraft] = useState(() => ymdSaoPaulo());
  const [saleDateReasonDraft, setSaleDateReasonDraft] = useState('');
  const [saleDateSaving, setSaleDateSaving] = useState(false);

  const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(comandaId);
  const [saving, setSaving] = useState(false);
  const [recebeConfigured, setRecebeConfigured] = useState(false);
  const [recebePanelOpen, setRecebePanelOpen] = useState(false);
  const [payload, setPayload] = useState<HubComandaDetailResponse | null>(null);
  const [serviceTypes, setServiceTypes] = useState<HubServiceType[]>([]);
  const [inventoryItems, setInventoryItems] = useState<HubInventoryItem[]>([]);
  const [inventoryLots, setInventoryLots] = useState<HubInventoryLotRow[]>([]);
  const [items, setItems] = useState<ComandaItemDraft[]>([]);
  const [notes, setNotes] = useState('');
  const [financeNotes, setFinanceNotes] = useState('');
  const [clientNotes, setClientNotes] = useState('');
  const [discountKind, setDiscountKind] = useState<DiscountKind>('');
  const [discountValueStr, setDiscountValueStr] = useState('0');
  const addItemsIdemRef = useRef<{ sig: string; key: string } | null>(null);
  const [showCheckout, setShowCheckout] = useState(false);
  const [showReceivableDrawer, setShowReceivableDrawer] = useState(false);
  const [catalogSearch, setCatalogSearch] = useState('');
  const [approvingPriceId, setApprovingPriceId] = useState<string | null>(null);
  const [timelinePayments, setTimelinePayments] = useState<HubComandaTimelinePayment[]>([]);
  const [markExecutionTarget, setMarkExecutionTarget] = useState<MarkExecutionTarget | null>(null);

  const newItemCounterRef = useRef(0);
  const inventoryItemsRef = useRef(inventoryItems);
  const inventoryLotsRef = useRef(inventoryLots);
  inventoryItemsRef.current = inventoryItems;
  inventoryLotsRef.current = inventoryLots;

  const comandaRow = payload?.comanda as Record<string, unknown> | undefined;
  const status = String(comandaRow?.status ?? '');
  const guardian = comandaRow ? extractGuardian(comandaRow) : null;
  const pets = payload ? extractPets(payload) : [];
  const allowedGuardians = (payload?.allowed_guardians ?? []) as HubComandaAllowedGuardian[];
  const defaultPetId =
    (comandaRow?.pet_id as string | null | undefined) ??
    (pets.length === 1 ? pets[0].id : null) ??
    null;
  const receivableIds = mode === 'financeiro' ? (payload?.active_receivable_ids ?? []) : [];
  const selectedReceivableId = mode === 'financeiro' ? (searchParams.get('receivable_id') ?? '') : '';

  const onSelectReceivable = useCallback(
    (id: string) => {
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        next.set('receivable_id', id);
        return next;
      });
    },
    [setSearchParams],
  );

  const load = useCallback(async () => {
    if (!comandaId || !clinicId) return;
    begin();
    try {
      const detail = await hubComandaApi.getComandaDetail(comandaId, clinicId);
      setPayload(detail);
      const loadedSale = String((detail.comanda as { sale_date?: string | null }).sale_date ?? '').slice(0, 10);
      setSaleDateDraft(/^\d{4}-\d{2}-\d{2}$/.test(loadedSale) ? loadedSale : ymdSaoPaulo());
      setSaleDateReasonDraft(String((detail.comanda as { sale_date_reason?: string | null }).sale_date_reason ?? ''));

      const invoicedSet = new Set(detail.invoiced_item_ids ?? []);
      const returnedSet = new Set(detail.returned_item_ids ?? []);
      const drafts = (detail.items ?? [])
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
        .map((it) => apiItemToDraft(it, invoicedSet.has(it.id), returnedSet.has(it.id)));
      setItems(drafts);

      const info = detail.comanda as Record<string, unknown>;
      setNotes(String(info.notes ?? ''));
      setFinanceNotes(String(info.finance_notes ?? ''));
      setClientNotes(String(info.client_notes ?? ''));
      const discAmt = Number(info.discount_amount ?? 0);
      const subtotalEst = (detail.items ?? []).reduce((s, it) => s + Number(it.line_total ?? 0), 0);
      const { kind, valueStr } = inferDiscountKindAndValue(discAmt, subtotalEst);
      setDiscountKind(kind);
      setDiscountValueStr(valueStr);
      succeed();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar comanda');
    } finally {
      finish();
    }
  }, [comandaId, clinicId, showError, begin, succeed, finish]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!clinicId) return;
    let cancelled = false;
    void Promise.all([
      hubServiceTypesApi.list(clinicId),
      // A listagem padrão exclui adicionais (is_addon); a comanda precisa deles para lançar hidratação etc.
      hubServiceTypesApi
        .list(clinicId, false, false, true)
        .catch(() => ({ service_types: [] as HubServiceType[] })),
      hubInventoryApi.items.list(clinicId).catch(() => ({ items: [] as HubInventoryItem[] })),
      hubInventoryApi.lots.list(clinicId, { forSale: true }).catch(() => ({ lots: [] as HubInventoryLotRow[] })),
    ]).then(([stRes, addonsRes, invRes, lotsRes]) => {
      if (cancelled) return;
      setServiceTypes([...stRes.service_types, ...(addonsRes.service_types ?? [])]);
      setInventoryItems(invRes.items ?? []);
      setInventoryLots(lotsRes.lots ?? []);
    }).catch(() => {
      /* catálogo é auxiliar para lançar itens; a ficha já abriu com o detalhe */
    });
    return () => {
      cancelled = true;
    };
  }, [clinicId]);

  useEffect(() => {
    if (!clinicId || !canRecebeCreate) {
      setRecebeConfigured(false);
      return;
    }
    let cancelled = false;
    void isRecebeConfigured(clinicId)
      .then((ok) => {
        if (!cancelled) setRecebeConfigured(ok);
      })
      .catch(() => {
        if (!cancelled) setRecebeConfigured(false);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, canRecebeCreate]);

  useEffect(() => {
    if (mode !== 'financeiro' || !payload) return;
    const ids = payload.active_receivable_ids ?? [];
    if (ids.length && !searchParams.get('receivable_id')) {
      onSelectReceivable(ids[0]!);
    }
  }, [mode, payload, searchParams, onSelectReceivable]);

  useEffect(() => {
    if (!payload || !clinicId) {
      setTimelinePayments([]);
      return;
    }
    if (payload.payments && payload.payments.length > 0) {
      setTimelinePayments(payload.payments);
      return;
    }
    const ids = payload.active_receivable_ids ?? [];
    if (!ids.length) {
      setTimelinePayments([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const details = await Promise.all(
        ids.map((id) =>
          hubFinancialApi.getReceivableDetail(id, clinicId).catch(() => null),
        ),
      );
      if (cancelled) return;
      const fromReceivables: HubFinancePayment[] = [];
      for (const d of details) {
        if (d?.payments?.length) fromReceivables.push(...d.payments);
      }
      setTimelinePayments(resolveComandaTimelinePayments(payload, fromReceivables));
    })();
    return () => {
      cancelled = true;
    };
  }, [payload, clinicId]);

  const summary = useMemo(() => {
    const subtotal = items.reduce((s, it) => s + computeLineTotal(it), 0);
    const discountAmount = resolveDiscountAmount(discountKind, discountValueStr, subtotal);
    const total = round2(Math.max(0, subtotal - discountAmount));
    return { subtotal, discountAmount, total };
  }, [items, discountKind, discountValueStr]);

  const handleTogglePackage = useCallback(
    async (itemId: string, balanceId: string | null) => {
      if (!comandaId || !clinicId) return;
      setSaving(true);
      try {
        const detail = await hubComandaApi.applyPackage(comandaId, {
          clinic_id: clinicId,
          item_id: itemId,
          package_balance_id: balanceId,
          edit_context: editContext,
        });
        setPayload(detail);
        const invoicedSet = new Set(detail.invoiced_item_ids ?? []);
      const returnedSet = new Set(detail.returned_item_ids ?? []);
        setItems(
          (detail.items ?? [])
            .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
            .map((it) => apiItemToDraft(it, invoicedSet.has(it.id), returnedSet.has(it.id)))
        );
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao aplicar pacote');
      } finally {
        setSaving(false);
      }
    },
    [comandaId, clinicId, editContext, showError]
  );

  const handleApprovePendingPrice = useCallback(
    async (item: HubComandaPendingPriceApproval) => {
      if (!clinicId || !canApprovePrices) return;
      setApprovingPriceId(item.id);
      try {
        if (item.kind === 'surgery_service') {
          await hubClinicalApi.approveSurgeryServicePrice(item.parent_id, item.id, clinicId);
        } else if (item.kind === 'encounter_service') {
          await hubClinicalApi.approveEncounterServicePrice(item.parent_id, item.id, clinicId);
        } else {
          await hubClinicalApi.approveHospitalizationChargePrice(item.parent_id, item.id, clinicId);
        }
        showSuccess('Preço aprovado. A comanda será atualizada.');
        await load();
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao aprovar preço');
      } finally {
        setApprovingPriceId(null);
      }
    },
    [clinicId, canApprovePrices, load, showError, showSuccess],
  );

  const packageBalancesByItemId = (payload?.package_balances_by_item_id ?? {}) as Record<
    string,
    Array<{ id: string; sessions_remaining: number; hub_packages?: { name?: string } | { name?: string }[] | null }>
  >;

  const updateItem = (idx: number, patch: Partial<ComandaItemDraft>) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) return it;
        const next = { ...it, ...patch };
        next.line_total = computeLineTotal(next);
        return next;
      }),
    );
  };

  const addNewService = () => {
    const key = `${NEW_ITEM_KEY_PREFIX}svc-${newItemCounterRef.current++}`;
    setItems((prev) => [...prev, { ...newServiceDraft(), id: key }]);
  };

  const addNewProduct = () => {
    const key = `${NEW_ITEM_KEY_PREFIX}prd-${newItemCounterRef.current++}`;
    setItems((prev) => [...prev, { ...newProductDraft(), id: key }]);
  };

  const addOrIncrementProduct = useCallback((inv: HubInventoryItem, lots: HubInventoryLotRow[]) => {
    const lot = pickLotWithStock(lots, inv.id);
    const onHand = Number(lot?.qty_on_hand ?? inv.qty_on_hand ?? 0);

    let outcome: 'added' | 'capped' | 'no_stock' = 'added';
    setItems((prev) => {
      const existingIdx = prev.findIndex(
        (it) =>
          it.item_kind === 'product' &&
          !it.invoiced &&
          !it.returned &&
          it.hub_inventory_item_id === inv.id &&
          (it.hub_inventory_lot_id === lot?.id || !it.hub_inventory_lot_id || !lot),
      );
      if (existingIdx >= 0) {
        const current = parseMoney(prev[existingIdx].quantity);
        if (lot && onHand > 0 && current >= onHand) {
          outcome = 'capped';
          return prev;
        }
        return prev.map((it, i) => {
          if (i !== existingIdx) return it;
          const next = {
            ...it,
            quantity: String(current + 1),
            hub_inventory_lot_id: it.hub_inventory_lot_id || lot?.id || null,
            description: it.description || inv.name,
            unit_amount: it.unit_amount === '0' ? String(inv.sale_amount ?? 0) : it.unit_amount,
          };
          next.line_total = computeLineTotal(next);
          return next;
        });
      }

      if (lot && onHand <= 0) {
        outcome = 'no_stock';
        return prev;
      }

      const key = `${NEW_ITEM_KEY_PREFIX}prd-${newItemCounterRef.current++}`;
      const draft: ComandaItemDraft = {
        ...newProductDraft(),
        id: key,
        isNew: false,
        hub_inventory_item_id: inv.id,
        hub_inventory_lot_id: lot?.id ?? null,
        description: inv.name,
        unit_amount: String(inv.sale_amount ?? 0),
        quantity: '1',
      };
      draft.line_total = computeLineTotal(draft);
      return [...prev, draft];
    });

    if (outcome === 'capped') {
      return { ok: false, message: `${inv.name}: máximo ${onHand} no lote` };
    }
    if (outcome === 'no_stock') {
      return { ok: false, message: `${inv.name}: sem estoque disponível` };
    }
    return { ok: true, message: `${inv.name} adicionado` };
  }, []);

  const handleAddProductById = useCallback(
    (inventoryItemId: string) => {
      const inv =
        inventoryItemsRef.current.find((i) => i.id === inventoryItemId) ??
        inventoryItems.find((i) => i.id === inventoryItemId);
      if (!inv) return { ok: false, message: 'Produto não encontrado' };
      return addOrIncrementProduct(inv, inventoryLotsRef.current);
    },
    [addOrIncrementProduct, inventoryItems],
  );

  const handleScanProductCode = useCallback(
    async (code: string) => {
      if (!clinicId) return { ok: false, message: 'Clínica não selecionada' };
      const sellable = inventoryItemsRef.current.filter(isComandaSellableProduct);
      let hit = matchInventoryByCode(sellable, code);
      if (!hit) {
        const res = await hubInventoryApi.items.list(clinicId, true, 'product', code);
        const found = (res.items ?? []).filter(isComandaSellableProduct);
        hit = matchInventoryByCode(found, code) ?? found[0] ?? null;
        if (hit && !inventoryItemsRef.current.some((i) => i.id === hit!.id)) {
          setInventoryItems((prev) => [...prev, hit!]);
        }
      }
      if (!hit) return { ok: false, message: 'Código não encontrado' };
      return addOrIncrementProduct(hit, inventoryLotsRef.current);
    },
    [addOrIncrementProduct, clinicId],
  );

  const removeItem = async (idx: number) => {
    const item = items[idx];
    if (!item || !clinicId || !comandaId) return;

    if (item.invoiced) {
      showError('Este item já foi faturado e não pode ser removido.');
      return;
    }

    if (item.isNew || (item.id && item.id.startsWith(NEW_ITEM_KEY_PREFIX))) {
      setItems((prev) => prev.filter((_, i) => i !== idx));
      return;
    }

    showConfirm('Remover item da comanda?', async () => {
      try {
        const detail = await hubComandaApi.deleteItem(comandaId, item.id!, clinicId, editContext);
        setPayload(detail);
        const invoicedSet = new Set(detail.invoiced_item_ids ?? []);
      const returnedSet = new Set(detail.returned_item_ids ?? []);
        setItems(
          (detail.items ?? [])
            .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
            .map((it) => apiItemToDraft(it, invoicedSet.has(it.id), returnedSet.has(it.id))),
        );
        showSuccess('Item removido.');
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao remover item');
      }
    });
  };

  const persistComanda = async () => {
    if (!clinicId || !comandaId || !canWrite) return;

    const newItems = items.filter((it) => it.isNew || (it.id && it.id.startsWith(NEW_ITEM_KEY_PREFIX)));
    let addedDetail: HubComandaDetailResponse | null = null;
    if (newItems.length > 0) {
      const mappedNewItems = newItems.map((it) => {
        const isProduct = it.item_kind === 'product';
        const serviceName = it.hub_service_type_id
          ? serviceTypes.find((s) => s.id === it.hub_service_type_id)?.name
          : null;
        return {
          description: isProduct
            ? it.description || inventoryItems.find((p) => p.id === it.hub_inventory_item_id)?.name || 'Produto'
            : serviceName || it.description || 'Serviço',
          quantity: parseMoney(it.quantity) || 1,
          unit_amount: parseMoney(it.unit_amount),
          discount_amount: parseMoney(it.discount_amount),
          hub_service_type_id: isProduct ? undefined : it.hub_service_type_id ?? undefined,
          hub_inventory_item_id: isProduct ? it.hub_inventory_item_id ?? undefined : undefined,
          hub_inventory_lot_id: isProduct ? it.hub_inventory_lot_id ?? undefined : undefined,
          item_kind: isProduct ? ('product' as const) : ('service' as const),
          ...(defaultPetId ? { pet_id: defaultPetId } : {}),
        };
      });
      const idemSig = JSON.stringify({ comandaId, editContext, items: mappedNewItems });
      if (!addItemsIdemRef.current || addItemsIdemRef.current.sig !== idemSig) {
        const key =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
                const r = (Math.random() * 16) | 0;
                return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
              });
        addItemsIdemRef.current = { sig: idemSig, key };
      }
      addedDetail = await hubComandaApi.addItems(comandaId, {
        clinic_id: clinicId,
        edit_context: editContext,
        idempotency_key: addItemsIdemRef.current.key,
        items: mappedNewItems,
      });
      addItemsIdemRef.current = null;
    }

    // Adicional em comanda quitada/fechada: só adiciona itens (não edita existentes nem desconto/notas).
    if (canAddExtras) {
      if (!addedDetail) throw new Error('Adicione ao menos um item para lançar o adicional.');
      return addedDetail;
    }

    const existingEdited = items.filter(
      (it) => it.id && !it.id.startsWith(NEW_ITEM_KEY_PREFIX) && !it.isNew && !it.invoiced,
    );
    for (const it of existingEdited) {
      const canPatchLot =
        it.item_kind === 'product' &&
        Boolean(it.hub_inventory_item_id) &&
        (it.origin_type === 'manual' || it.origin_type === 'vaccination');
      await hubComandaApi.patchItem(comandaId, it.id!, {
        clinic_id: clinicId,
        edit_context: editContext,
        quantity: parseMoney(it.quantity) || 1,
        unit_amount: parseMoney(it.unit_amount),
        discount_amount: parseMoney(it.discount_amount),
        ...(it.origin_type === 'manual' ? { description: it.description } : {}),
        ...(canPatchLot ? { hub_inventory_lot_id: it.hub_inventory_lot_id ?? null } : {}),
      });
    }

    const comandaMeta = (payload?.comanda ?? {}) as Record<string, unknown>;
    const hasBilledForDiscount =
      (payload?.invoiced_item_ids?.length ?? 0) > 0 || (payload?.active_receivable_ids?.length ?? 0) > 0;
    const isSeriesInv = String(comandaMeta.origin_type ?? '') === 'series_invoice';
    const allowDiscountUpdate =
      !hasBilledForDiscount || (isSeriesInv && Number(payload?.paid_total ?? 0) <= 0.009);
    const discountAmount = resolveDiscountAmount(discountKind, discountValueStr, summary.subtotal);
    return hubComandaApi.updateComanda(comandaId, {
      clinic_id: clinicId,
      edit_context: editContext,
      ...(allowDiscountUpdate ? { discount_amount: discountAmount } : {}),
      ...(editContext === 'caixa' ? { notes: notes.trim() || null } : {}),
      ...(editContext === 'financeiro' ? { finance_notes: financeNotes.trim() || null } : {}),
      client_notes: clientNotes.trim() || null,
    });
  };

  const handleSave = async () => {
    if (!clinicId || !comandaId || !canWrite) return;
    setSaving(true);
    try {
      const detail = await persistComanda();
      if (detail) {
        setPayload(detail);
        const invoicedSet = new Set(detail.invoiced_item_ids ?? []);
      const returnedSet = new Set(detail.returned_item_ids ?? []);
        setItems(
          (detail.items ?? [])
            .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
            .map((it) => apiItemToDraft(it, invoicedSet.has(it.id), returnedSet.has(it.id))),
        );
      }
      showSuccess('Comanda salva.');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao salvar');
    } finally {
      setSaving(false);
    }
  };

  const handleSendToFinancial = () => {
    if (!clinicId || !comandaId || !canWrite || !payload) return;
    const confirmMessage = resolveSendToFinanceiroConfirmMessage({
      ...payload,
      finance_handoff_at: financeHandoffAt,
    });
    showConfirm(confirmMessage, async () => {
      setSaving(true);
      try {
        await persistComanda();
        const dueDate = ymdSaoPaulo();
        await hubComandaApi.checkout(comandaId, {
          clinic_id: clinicId,
          grouping: 'all',
          action: 'leave_pending',
          due_date: dueDate,
        });
        showSuccess('Comanda enviada ao financeiro.');
        navigate(`/hub/financeiro/comanda/${comandaId}`);
      } catch (e: unknown) {
        const msg = (e as Error)?.message || 'Erro ao enviar ao financeiro';
        const code = (e as { code?: string })?.code;
        if (code === 'COMMISSION_EXECUTOR_REQUIRED' || /executor|execução|comiss/i.test(msg)) {
          showError(`${msg} Use «Marcar execução» no painel do caixa para definir quem executou o serviço.`);
        } else {
          showError(msg);
        }
      } finally {
        setSaving(false);
      }
    });
  };

  const openRecebePanel = async () => {
    if (!clinicId || !comandaId || !canRecebeCreate || !recebeConfigured) {
      showError('Petmi Recebe não está pronto nesta clínica.');
      return;
    }
    if (canWrite && status === 'aberta') {
      try {
        setSaving(true);
        await persistComanda();
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Salve a comanda antes de gerar o link');
        return;
      } finally {
        setSaving(false);
      }
    }
    setRecebePanelOpen(true);
  };

  const handleGuardianChange = async (guardianId: string) => {
    if (!clinicId || !comandaId || !canWrite) return;
    setSaving(true);
    try {
      const detail = await hubComandaApi.updateComanda(comandaId, {
        clinic_id: clinicId,
        edit_context: editContext,
        guardian_id: guardianId,
      });
      setPayload(detail);
      showSuccess('Tutor de cobrança atualizado.');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao trocar tutor');
    } finally {
      setSaving(false);
    }
  };

  const ensurePublicUrl = async (): Promise<string> => {
    if (!clinicId || !comandaId) throw new Error('Comanda inválida');
    const { public_token } = await hubComandaApi.ensurePublicToken(comandaId, clinicId);
    return hubComandaApi.publicLink(public_token);
  };

  const copyPublicLink = async () => {
    try {
      const url = await ensurePublicUrl();
      await navigator.clipboard.writeText(url);
      showSuccess('Link público copiado');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao gerar link');
    }
  };

  const openPublicComanda = async () => {
    try {
      const url = await ensurePublicUrl();
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao abrir link público');
    }
  };

  const shareWhatsAppWithMessage = async () => {
    if (!guardian) return;
    try {
      const publicUrl = await ensurePublicUrl();
      const firstName = guardianFirstName(guardian.full_name);
      const msg = buildWhatsAppMessageComandaLinkVariant(firstName, publicUrl, formatBrlLabel(summary.total));
      const waUrl = waMeUrlWithText(guardian.phone, msg);
      if (!waUrl) {
        showError('Cadastre um telefone válido no tutor.');
        return;
      }
      window.open(waUrl, '_blank', 'noopener,noreferrer');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao preparar WhatsApp');
    }
  };

  const openPdf = async () => {
    if (!clinicId || !comandaId) return;
    try {
      await openHubComandaPdf(comandaId, clinicId);
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao abrir PDF');
    }
  };

  const openCupom = async () => {
    if (!clinicId || !comandaId) return;
    try {
      await openHubComandaCupomPdf(comandaId, clinicId);
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao abrir cupom');
    }
  };

  const applyServiceToItem = useCallback(
    async (idx: number, serviceTypeId: string) => {
      if (!serviceTypeId || !clinicId) {
        updateItem(idx, { hub_service_type_id: null, description: '' });
        return;
      }
      try {
        const res = await hubComandaApi.suggestItemPrice({
          clinic_id: clinicId,
          hub_service_type_id: serviceTypeId,
          pet: { size_tier: 'medio', birth_date: null, coat_type: null },
        });
        updateItem(idx, {
          hub_service_type_id: serviceTypeId,
          description: '',
          unit_amount: String(res.unit_price ?? 0),
        });
      } catch {
        updateItem(idx, { hub_service_type_id: serviceTypeId, description: '' });
      }
    },
    [clinicId],
  );

  const applyProductToItem = useCallback(
    (idx: number, inventoryItemId: string) => {
      if (!inventoryItemId) {
        updateItem(idx, {
          hub_inventory_item_id: null,
          hub_inventory_lot_id: null,
          description: '',
          unit_amount: '0',
        });
        return;
      }
      const product = inventoryItems.find((p) => p.id === inventoryItemId);
      updateItem(idx, {
        hub_inventory_item_id: inventoryItemId,
        hub_inventory_lot_id: null,
        description: product?.name ?? '',
        unit_amount: String(product?.sale_amount ?? 0),
      });
    },
    [inventoryItems],
  );

  const isAberta = status === 'aberta';
  const canEdit = Boolean(payload?.edit_scopes?.[editContext] ?? (isAberta && canWrite));
  const lockedReason = payload?.edit_scopes?.locked_reason ?? null;
  const financeHandoffAt = comandaRow?.finance_handoff_at as string | null | undefined;
  /** Comanda quitada/fechada: lançar adicional (somente adicionar itens). */
  const canAddExtras =
    !canEdit &&
    canWrite &&
    Boolean(payload?.edit_scopes?.extras) &&
    !(editContext === 'caixa' && financeHandoffAt);
  const canEditCaixaNotes = canEdit && mode === 'caixa' && !financeHandoffAt;
  const canEditFinanceNotes = canEdit && mode === 'financeiro' && Boolean(financeHandoffAt);
  const showFinanceNotesSection = Boolean(financeHandoffAt) || financeNotes.trim().length > 0;

  const checkoutCta = useMemo(
    () => (payload ? resolveComandaCheckoutCTA(mode, payload) : { kind: 'none' as const }),
    [mode, payload],
  );

  const showSendToFinanceiro = useMemo(
    () =>
      mode === 'caixa' &&
      canEdit &&
      Boolean(payload && canSendToFinanceiroHandoff({ ...payload, finance_handoff_at: financeHandoffAt })),
    [mode, canEdit, payload, financeHandoffAt],
  );

  const checkoutLabel =
    checkoutCta.kind === 'checkout_drawer' || checkoutCta.kind === 'receivable_drawer'
      ? checkoutCta.label
      : undefined;

  const handleCheckout = useCallback(() => {
    if (checkoutCta.kind === 'checkout_drawer') {
      setShowCheckout(true);
      return;
    }
    if (checkoutCta.kind === 'receivable_drawer') {
      setShowReceivableDrawer(true);
    }
  }, [checkoutCta.kind]);

  const showReceivableSecondary =
    mode === 'financeiro' &&
    checkoutCta.kind === 'checkout_drawer' &&
    (payload?.active_receivable_ids?.length ?? 0) > 0;

  const highlightReceivablePayment =
    showReceivableDrawer &&
    (checkoutCta.kind === 'receivable_drawer' || showReceivableSecondary) &&
    (checkoutCta.kind === 'receivable_drawer'
      ? checkoutCta.label === 'Registrar pagamento'
      : true);

  const readOnlyBanner = useMemo(() => {
    if (canEdit || !lockedReason) return null;
    if (lockedReason === 'finance_handoff' && mode === 'caixa') {
      return (
        <>
          Esta comanda foi enviada ao financeiro. Edite e cobre em{' '}
          <Link to={`/hub/financeiro/comanda/${comandaId}`}>Financeiro</Link>.
        </>
      );
    }
    if (canAddExtras) {
      return (
        <>
          Comanda quitada. Você pode <strong>lançar adicionais</strong> (ex.: hidratação) — os itens já cobrados
          ficam bloqueados. Depois use <strong>Receber saldo</strong> (ou «Faturar itens», conforme a situação)
          para incluir o adicional e liquidar a comanda de uma vez (não abra só «Registrar pagamento», que mostra
          apenas o título antigo). Ajustes nos valores já cobrados via estorno no{' '}
          <Link to={`/hub/financeiro/comanda/${comandaId}`}>Financeiro</Link>.
        </>
      );
    }
    if (lockedReason === 'paid_and_complete') {
      return (
        <>
          Comanda quitada e serviço concluído. Alterações de valor via estorno no{' '}
          <Link to={`/hub/financeiro/comanda/${comandaId}`}>Financeiro</Link>.
        </>
      );
    }
    return null;
  }, [canEdit, canAddExtras, lockedReason, mode, comandaId]);

  if (!clinicId || !unitId) {
    return (
      <div className="hub-quote-detail" style={{ padding: 24 }}>
        <p className="hub-clientes__muted">Selecione a unidade para continuar.</p>
      </div>
    );
  }

  if (!payload || !comandaRow || !comandaId) {
    if (loading) {
      return (
        <div className="hub-quote-detail" style={{ padding: 24 }}>
          <HubLoading variant="block" label="Carregando comanda…" />
        </div>
      );
    }
    return (
      <div className="hub-quote-detail" style={{ padding: 24 }}>
        <p className="hub-clientes__muted">Comanda não encontrada.</p>
      </div>
    );
  }

  const itemsSection = (
    <ComandaItemsSection
      items={items}
      canEdit={canEdit || canAddExtras}
      lockExistingItems={canAddExtras}
      showPetColumn={pets.length > 1}
      catalogSearch={catalogSearch}
      onCatalogSearchChange={setCatalogSearch}
      serviceTypes={serviceTypes}
      inventoryItems={inventoryItems}
      inventoryLots={inventoryLots}
      computeLineTotal={computeLineTotal}
      onAddService={addNewService}
      onAddProduct={addNewProduct}
      onScanProductCode={handleScanProductCode}
      onAddProductById={handleAddProductById}
      onUpdateItem={updateItem}
      onRemoveItem={removeItem}
      onApplyService={applyServiceToItem}
      onApplyProduct={applyProductToItem}
      packageBalancesByItemId={packageBalancesByItemId}
      onTogglePackage={String(comandaRow?.origin_type) !== 'package' ? handleTogglePackage : undefined}
      pendingPriceApprovals={payload.pending_price_approvals ?? []}
      canApprovePrices={canApprovePrices}
      approvingPriceId={approvingPriceId}
      onApprovePrice={(item) => void handleApprovePendingPrice(item)}
    />
  );

  const notesSection = (
    <>
      <section className="hub-quote-detail__card">
        <div className="hub-quote-detail__card-head hub-quote-detail__card-head--with-sub">
          <MessageSquare size={20} strokeWidth={1.75} className="hub-quote-detail__card-ic" aria-hidden />
          <div>
            <h2 className="hub-quote-detail__card-title">Observação para o cliente</h2>
            <p className="hub-orcamento-novo__card-subtitle" style={{ marginTop: 4, marginBottom: 0 }}>
              Visível no PDF e no link público da comanda.
            </p>
          </div>
        </div>
        <textarea
          className="hub-orcamento-novo__textarea hub-orcamento-novo__textarea--client"
          rows={4}
          maxLength={200}
          value={clientNotes}
          onChange={(e) => setClientNotes(e.target.value)}
          placeholder="Ex.: intercorrência no banho, orientação de retirada, item substituído…"
          disabled={!canEdit}
        />
        <p className="hub-orcamento-novo__char-count">{clientNotes.length}/200</p>
      </section>

      <section className="hub-quote-detail__card">
        <div className="hub-quote-detail__card-head hub-quote-detail__card-head--with-sub">
          <Lock size={20} strokeWidth={1.75} className="hub-quote-detail__card-ic" aria-hidden />
          <div>
            <h2 className="hub-quote-detail__card-title">Observação interna do caixa</h2>
            <p className="hub-orcamento-novo__card-subtitle" style={{ marginTop: 4, marginBottom: 0 }}>
              {financeHandoffAt
                ? 'Histórico — não pode mais ser alterada após o envio ao financeiro.'
                : 'Apenas a equipe vê. Fica registrada ao enviar ao financeiro.'}
            </p>
          </div>
        </div>
        <textarea
          className="hub-orcamento-novo__textarea"
          rows={3}
          maxLength={2000}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Ex.: combinar desconto na retirada, orientações para a recepção…"
          disabled={!canEditCaixaNotes}
          readOnly={!canEditCaixaNotes}
        />
        <p className="hub-orcamento-novo__char-count">{notes.length}/2000</p>
      </section>

      {showFinanceNotesSection ? (
        <section className="hub-quote-detail__card">
          <div className="hub-quote-detail__card-head hub-quote-detail__card-head--with-sub">
            <Lock size={20} strokeWidth={1.75} className="hub-quote-detail__card-ic" aria-hidden />
            <div>
              <h2 className="hub-quote-detail__card-title">Observação interna do financeiro</h2>
              <p className="hub-orcamento-novo__card-subtitle" style={{ marginTop: 4, marginBottom: 0 }}>
                {mode === 'financeiro'
                  ? 'Anotações da cobrança e do acompanhamento financeiro.'
                  : 'Registrada pelo financeiro após o recebimento da comanda.'}
              </p>
            </div>
          </div>
          <textarea
            className="hub-orcamento-novo__textarea"
            rows={3}
            maxLength={2000}
            value={financeNotes}
            onChange={(e) => setFinanceNotes(e.target.value)}
            placeholder="Ex.: acordo de parcelamento, follow-up de cobrança…"
            disabled={!canEditFinanceNotes}
            readOnly={!canEditFinanceNotes}
          />
          <p className="hub-orcamento-novo__char-count">{financeNotes.length}/2000</p>
        </section>
      ) : null}
    </>
  );

  const hasBilledForDiscount =
    (payload?.invoiced_item_ids?.length ?? 0) > 0 || (payload?.active_receivable_ids?.length ?? 0) > 0;
  const isSeriesInvoiceComanda = String(comandaRow.origin_type ?? '') === 'series_invoice';
  const canEditHeaderDiscount =
    canEdit && (!hasBilledForDiscount || (isSeriesInvoiceComanda && Number(payload?.paid_total ?? 0) <= 0.009));

  const sidebarActions =
    canEdit ? (
      <DiscountCard
        idPrefix="comanda"
        kind={discountKind}
        valueStr={discountValueStr}
        onKindChange={setDiscountKind}
        onValueStrChange={setDiscountValueStr}
        disabled={saving || !canEditHeaderDiscount}
      />
    ) : null;

  const sidebarBeforeTimeline =
    canCorrectSaleDate && clinicId ? (
      <section className="hub-quote-detail__card hub-comanda-sale-date">
        <h2 className="hub-quote-detail__card-title">Corrigir data da venda</h2>
        <p className="hub-quote-detail__card-sub">
          A correção altera a competência comercial. Pagamentos já lançados e a sessão de caixa não mudam.
        </p>
        {(payload?.sale_date_events ?? []).length > 0 ? (
          <ul className="hub-finance-page__item-list">
            {(payload?.sale_date_events ?? []).map((ev) => (
              <li key={ev.id} className="hub-finance-page__item-list-row">
                <span>
                  {ev.previous_sale_date
                    ? `${String(ev.previous_sale_date).slice(0, 10).split('-').reverse().join('/')} → `
                    : ''}
                  {ev.sale_date ? String(ev.sale_date).slice(0, 10).split('-').reverse().join('/') : 'hoje'}
                </span>
                <span>{ev.reason}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <HubDateField
          id="comanda-sale-date-correction"
          label="Data da venda"
          valueIso={saleDateDraft}
          onChangeIso={setSaleDateDraft}
        />
        <div className="hub-checkout-drawer__field hub-checkout-drawer__sale-date-reason">
          <label className="hub-checkout-drawer__field-label" htmlFor="comanda-sale-date-reason">
            Motivo
          </label>
          <input
            id="comanda-sale-date-reason"
            className="hub-checkout-drawer__field-control"
            value={saleDateReasonDraft}
            onChange={(e) => setSaleDateReasonDraft(e.target.value)}
          />
        </div>
        <button
          type="button"
          className="hub-quote-detail__btn hub-quote-detail__btn--outline hub-quote-detail__btn--block"
          disabled={saleDateSaving}
          onClick={() => {
            void (async () => {
              if (!comandaId || !clinicId) return;
              setSaleDateSaving(true);
              try {
                const detail = await hubComandaApi.correctSaleDate(comandaId, {
                  clinic_id: clinicId,
                  sale_date: saleDateDraft,
                  reason: saleDateReasonDraft.trim(),
                });
                setPayload(detail);
                showSuccess('Data da venda corrigida.');
              } catch (e: unknown) {
                showError((e as Error)?.message || 'Não foi possível corrigir a data da venda.');
              } finally {
                setSaleDateSaving(false);
              }
            })();
          }}
        >
          {saleDateSaving ? 'Salvando…' : 'Salvar data da venda'}
        </button>
      </section>
    ) : null;

  return (
    <>
      <HubRefreshingBanner show={refreshing} label="Atualizando comanda…" />
      <HubComandaDetailLayout
        comandaId={comandaId}
        status={status}
        openedAt={comandaRow.opened_at as string | null}
        closedAt={comandaRow.closed_at as string | null}
        saleDate={(comandaRow.sale_date as string | null) ?? null}
        saleDateReason={(comandaRow.sale_date_reason as string | null) ?? null}
        guardian={guardian}
        pets={pets}
        allowedGuardians={allowedGuardians}
        subtotal={summary.subtotal}
        discountAmount={summary.discountAmount}
        total={summary.total}
        netTotal={payload.net_total}
        returnedAmount={payload.returned_amount}
        paidTotal={payload.paid_total}
        balanceDue={payload.balance_due}
        cardFeeTotal={payload.card_fee_total}
        cardNetTotal={payload.card_net_total}
        cardWithoutFeeGrossTotal={payload.card_without_fee_gross_total}
        events={payload.events ?? []}
        payments={timelinePayments}
        canWrite={canWrite}
        canEdit={canEdit || canAddExtras}
        saving={saving}
        isAberta={isAberta}
        operationalComplete={payload.operational_complete !== false}
        operationalHref={
          payload.operational_complete === false
            ? resolveComandaOperationalHref(comandaRow as Record<string, unknown>)
            : null
        }
        handoffBlockCode={payload.handoff_block_code ?? null}
        onMarkExecution={
          supportsMarkExecutionOrigin(String(comandaRow.origin_type ?? '')) &&
          (canWrite || canApprovePrices) &&
          comandaRow.origin_id
            ? () =>
                setMarkExecutionTarget({
                  origin_type: String(comandaRow.origin_type),
                  origin_id: String(comandaRow.origin_id),
                  pet: pets[0] ?? null,
                  guardian,
                })
            : undefined
        }
        mode={mode}
        readOnlyBanner={readOnlyBanner}
        selectedGuardianId={guardian?.id ?? null}
        onGuardianChange={canEdit && allowedGuardians.length > 1 ? (id) => void handleGuardianChange(id) : undefined}
        onSave={() => void handleSave()}
        onCheckout={
          checkoutCta.kind === 'receivable_drawer'
            ? handleCheckout
            : (canEdit || canAddExtras) && checkoutCta.kind === 'checkout_drawer'
              ? handleCheckout
              : undefined
        }
        checkoutLabel={checkoutLabel}
        onOpenReceivable={
          showReceivableSecondary ? () => setShowReceivableDrawer(true) : undefined
        }
        openReceivableLabel="Ver cobrança"
        onSendToFinancial={showSendToFinanceiro ? handleSendToFinancial : undefined}
        onGenerateRecebeLink={
          canRecebeCreate && recebeConfigured ? () => void openRecebePanel() : undefined
        }
        onOpenPdf={() => void openPdf()}
        onOpenCupom={() => void openCupom()}
        onCopyPublic={() => void copyPublicLink()}
        onShareOpenPublic={() => void openPublicComanda()}
        onShareWhatsAppWithMessage={() => void shareWhatsAppWithMessage()}
        itemsSection={itemsSection}
        notesSection={notesSection}
        sidebarActions={sidebarActions}
        sidebarBeforeTimeline={sidebarBeforeTimeline}
      />

      {showReceivableDrawer && mode === 'financeiro' && comandaId && (
        <HubComandaReceivableDrawer
          open={showReceivableDrawer}
          onClose={() => setShowReceivableDrawer(false)}
          comandaId={comandaId}
          receivableIds={receivableIds}
          selectedReceivableId={selectedReceivableId}
          onSelectReceivable={onSelectReceivable}
          onRefreshComanda={() => void load()}
          highlightPayment={highlightReceivablePayment}
        />
      )}

      {showCheckout && clinicId && unitId && (
        <ComandaCheckoutDrawer
          mode={mode}
          open={showCheckout}
          onClose={() => setShowCheckout(false)}
          clinicId={clinicId}
          unitId={unitId}
          comandaId={comandaId}
          onSuccess={({ comandaId, kind, receivableIds }) => {
            setShowCheckout(false);
            void load();
            if (mode === 'financeiro') {
              const rid = receivableIds[0];
              navigate(
                rid
                  ? `/hub/financeiro/comanda/${comandaId}?receivable_id=${rid}`
                  : `/hub/financeiro/comanda/${comandaId}`,
              );
              return;
            }
            if (kind === 'leave_pending') {
              const rid = receivableIds[0];
              navigate(
                rid
                  ? `/hub/financeiro/comanda/${comandaId}?receivable_id=${rid}`
                  : `/hub/financeiro/comanda/${comandaId}`,
              );
              return;
            }
            navigate('/hub/caixa');
          }}
        />
      )}

      <MarkExecutionModal
        open={!!markExecutionTarget}
        item={markExecutionTarget}
        onClose={() => setMarkExecutionTarget(null)}
        onDone={() => {
          void load();
        }}
        showError={showError}
        showSuccess={showSuccess}
      />

      {clinicId && comandaId ? (
        <RecebePaymentSidePanel
          open={recebePanelOpen}
          onClose={() => setRecebePanelOpen(false)}
          clinicId={clinicId}
          sourceType="comanda"
          sourceId={comandaId}
          receivableIds={payload?.active_receivable_ids ?? []}
          guardianId={guardian?.id ?? null}
          customer={{
            name: guardian?.full_name,
            phone_number: guardian?.phone ?? undefined,
            email: guardian?.email ?? undefined,
          }}
          amountHint={payload?.balance_due ?? summary.total}
          onChanged={() => {
            void load();
          }}
        />
      ) : null}
    </>
  );
}
