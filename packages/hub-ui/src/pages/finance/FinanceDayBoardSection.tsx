import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Coins } from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import {
  hubFinancialApi,
  type HubFinanceDayBoardItem,
  type HubFinanceUnbilledSourceType,
} from '../../api/hubFinancialApi';
import { hubComandaApi } from '../../api/hubComandaApi';
import { HubViewDateToolbar, type HubViewMode } from '../../components/HubViewDateToolbar';
import { formatYmd, parseIsoYmd, todayYmd } from '../../utils/hubCalendar';
import { addDays, startOfWeekMonday } from '../agenda/agendaModel';
import { ComandaCheckoutDrawer } from './ComandaCheckoutDrawer';
import { HubComandaReceivableDrawer } from './HubComandaReceivableDrawer';
import { BatchChargeDrawer } from './BatchChargeDrawer';
import {
  assertSameGuardian,
  applyVisitKeysToBatchItems,
  dayBoardItemToBatchChargeItem,
  isDayBoardBatchSelectable,
  type BatchChargeItem,
} from './batchChargeItems';
import { FinanceDayBoardTable } from './FinanceDayBoardTable';
import { HubReceivableCancelPanel } from './HubReceivableCancelPanel';
import { HubLoading } from '../../components/HubLoading';
import { useAlert } from '../../components/AlertProvider';
import { MarkExecutionModal } from './MarkExecutionModal';
import { isRecebeConfigured } from './recebeLinkActions';
import { RecebePaymentSidePanel } from './RecebePaymentSidePanel';
import { ClientesPagination } from '../clientes/ClientesPagination';
import {
  FINANCEIRO_OPEN_BOARD_DAYS,
  financeiroOpenBoardFromYmd,
} from './financeiroOpenBoardWindow';

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function rangeForView(cursorIso: string, view: HubViewMode): { from: string; to: string } | null {
  if (view === 'all') return null;
  const dates = datesForView(cursorIso, view);
  return { from: dates[0], to: dates[dates.length - 1] };
}

function datesForView(cursorIso: string, view: Exclude<HubViewMode, 'all'>): string[] {
  const cursor = parseIsoYmd(cursorIso) ?? new Date();
  if (view === 'day') return [formatYmd(cursor)];
  if (view === 'week') {
    const start = startOfWeekMonday(cursor);
    return Array.from({ length: 7 }, (_, i) => formatYmd(addDays(start, i)));
  }
  const y = cursor.getFullYear();
  const m = cursor.getMonth();
  const lastDay = new Date(y, m + 1, 0).getDate();
  return Array.from({ length: lastDay }, (_, i) => formatYmd(new Date(y, m, i + 1)));
}

function mergeDayBoardItems(itemsArrays: HubFinanceDayBoardItem[][]): HubFinanceDayBoardItem[] {
  const seen = new Set<string>();
  const out: HubFinanceDayBoardItem[] = [];
  for (const items of itemsArrays) {
    for (const item of items) {
      const key = `${item.origin_type}:${item.origin_id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out.sort((a, b) => {
    const ta = a.starts_at ? new Date(a.starts_at).getTime() : 0;
    const tb = b.starts_at ? new Date(b.starts_at).getTime() : 0;
    return ta - tb;
  });
}

function shiftCursorDate(cursorIso: string, view: Exclude<HubViewMode, 'all'>, delta: number): string {
  const d = parseIsoYmd(cursorIso) ?? new Date();
  if (view === 'day') return formatYmd(addDays(d, delta));
  if (view === 'week') return formatYmd(addDays(d, delta * 7));
  const next = new Date(d);
  next.setMonth(next.getMonth() + delta);
  return formatYmd(next);
}

type StatusFilter = 'all' | 'pendente' | 'parcial' | 'enviado_caixa' | 'pago';
type OriginFilter =
  | 'all'
  | 'appointment'
  | 'grooming_session'
  | 'boarding_reservation'
  | 'encounter'
  | 'hospitalization'
  | 'quote'
  | 'other';

const STATUS_FILTERS: { id: StatusFilter; label: string }[] = [
  { id: 'pendente', label: 'Cobrança pendente' },
  { id: 'parcial', label: 'Parcialmente pago' },
  { id: 'enviado_caixa', label: 'Enviado pelo caixa' },
  { id: 'all', label: 'Todas as cobranças' },
];

/** Gestão de cobrança (CADMIN): cobranças já recebidas, sempre por período. */
const PAID_STATUS_FILTER: { id: StatusFilter; label: string } = { id: 'pago', label: 'Pagas' };

const ORIGIN_FILTERS: { id: OriginFilter; label: string }[] = [
  { id: 'all', label: 'Todas as origens' },
  { id: 'appointment', label: 'Agenda' },
  { id: 'grooming_session', label: 'Banho e tosa' },
  { id: 'boarding_reservation', label: 'Hotel & Creche' },
  { id: 'encounter', label: 'Atendimento clínico' },
  { id: 'hospitalization', label: 'Internação' },
  { id: 'quote', label: 'Orçamento' },
  { id: 'other', label: 'Outras' },
];

const KNOWN_ORIGINS = new Set([
  'appointment',
  'grooming_session',
  'boarding_reservation',
  'encounter',
  'hospitalization',
  'quote',
]);

export type FinanceDayBoardSectionProps = {
  clinicId: string;
  unitId: string;
  canCreateReceivable: boolean;
  canFinancialWrite: boolean;
  onLoaded?: () => void;
};

type ReceivableDrawerState = {
  comandaId: string;
  receivableIds: string[];
  selectedReceivableId: string;
};

export function FinanceDayBoardSection({
  clinicId,
  unitId,
  canCreateReceivable,
  canFinancialWrite,
  onLoaded,
}: FinanceDayBoardSectionProps) {
  const navigate = useNavigate();
  const { showError, showSuccess } = useAlert();
  const { hasPermission } = usePermissions();
  const canManageReceivables = hasPermission('hub.receivables.manage');
  const canRecebeCreate = hasPermission('hub.recebe.create');
  const [recebeConfigured, setRecebeConfigured] = useState(false);
  const [recebeBusyKey, setRecebeBusyKey] = useState<string | null>(null);
  const [recebePanel, setRecebePanel] = useState<{
    comandaId: string;
    receivableIds: string[];
    guardianId: string | null;
    customer: { name?: string; phone_number?: string; email?: string };
    amountHint?: number | null;
    dueDateLabel?: string;
  } | null>(null);
  const [dayBoardItems, setDayBoardItems] = useState<HubFinanceDayBoardItem[]>([]);
  const [dayBoardDate, setDayBoardDate] = useState(() => todayYmd());
  const [view, setView] = useState<HubViewMode>('all');
  const [dayBoardBusy, setDayBoardBusy] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pendente');
  const [originFilter, setOriginFilter] = useState<OriginFilter>('all');
  const [dayBoardSearch, setDayBoardSearch] = useState('');
  const [openAllHistory, setOpenAllHistory] = useState(false);
  const [dayBoardPage, setDayBoardPage] = useState(1);
  const [dayBoardPageSize, setDayBoardPageSize] = useState(25);
  const [checkoutComandaId, setCheckoutComandaId] = useState<string | null>(null);
  const [receivableDrawer, setReceivableDrawer] = useState<ReceivableDrawerState | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [showBatchCharge, setShowBatchCharge] = useState(false);
  const [batchItems, setBatchItems] = useState<BatchChargeItem[]>([]);
  const [cancelReceivableId, setCancelReceivableId] = useState<string | null>(null);
  const [markExecutionItem, setMarkExecutionItem] = useState<HubFinanceDayBoardItem | null>(null);
  // Evita loop: pai costuma passar `onLoaded={() => void loadSummary()}` (nova ref a cada render).
  // Se `onLoaded` entrar nas deps de `loadDayBoard`, cada resumo dispara reload → busy eterno.
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;

  const itemKey = (item: HubFinanceDayBoardItem) => `${item.origin_type}:${item.origin_id}`;
  const includePaid = canManageReceivables && statusFilter === 'pago';

  const loadDayBoard = useCallback(
    async (dateOverride?: string, viewOverride?: HubViewMode) => {
      const date = dateOverride ?? dayBoardDate;
      const activeView = viewOverride ?? view;
      setDayBoardBusy(true);
      try {
        if (activeView === 'all' && !includePaid) {
          const items = await hubFinancialApi.getDayBoard(clinicId, unitId, null, {
            billing_scope: 'financeiro',
            open: true,
            from: openAllHistory ? undefined : financeiroOpenBoardFromYmd(),
          });
          setDayBoardItems(mergeDayBoardItems([items]));
        } else {
          // Pagas só existem por período (não há "em aberto"): visão "Tudo" cai para o mês.
          const range = rangeForView(date, activeView === 'all' ? 'month' : activeView);
          const items = await hubFinancialApi.getDayBoard(clinicId, unitId, date, {
            billing_scope: 'financeiro',
            from: range?.from,
            to: range?.to,
            include_paid: includePaid || undefined,
          });
          setDayBoardItems(mergeDayBoardItems([items]));
        }
        onLoadedRef.current?.();
      } catch (e) {
        setDayBoardItems([]);
        showError((e as Error)?.message || 'Erro ao carregar contas a receber');
      } finally {
        setDayBoardBusy(false);
      }
    },
    [clinicId, unitId, dayBoardDate, view, includePaid, openAllHistory, showError],
  );

  useEffect(() => {
    void loadDayBoard();
  }, [loadDayBoard]);

  useEffect(() => {
    setSelectedKeys(new Set());
    setDayBoardPage(1);
  }, [dayBoardDate, view, statusFilter, originFilter, dayBoardSearch, openAllHistory]);

  const dayBoardFiltered = useMemo(() => {
    const searchTerm = normalizeText(dayBoardSearch.trim());
    let result = searchTerm
      ? dayBoardItems.filter((item) => {
          const guardian = normalizeText(item.guardian?.full_name ?? '');
          const pet = normalizeText(item.pet?.name ?? '');
          const svcNames = normalizeText((item.services ?? []).map((s) => s.name).join(' '));
          const label = normalizeText(item.origin_label ?? '');
          return guardian.includes(searchTerm) || pet.includes(searchTerm) || svcNames.includes(searchTerm) || label.includes(searchTerm);
        })
      : dayBoardItems;

    if (statusFilter !== 'all') {
      result = result.filter((it) => {
        if (statusFilter === 'pago') return it.billing.receivable_status === 'paid';
        if (statusFilter === 'enviado_caixa') return !!it.billing.finance_handoff_at;
        if (statusFilter === 'pendente') return it.billing.receivable_status === 'pending';
        if (statusFilter === 'parcial') return it.billing.receivable_status === 'partially_paid';
        return true;
      });
    }

    if (originFilter !== 'all') {
      result = result.filter((it) => {
        if (originFilter === 'other') return !KNOWN_ORIGINS.has(it.origin_type);
        return it.origin_type === originFilter;
      });
    }

    return result;
  }, [dayBoardItems, dayBoardSearch, statusFilter, originFilter]);

  const dayBoardPageCount = Math.max(1, Math.ceil(dayBoardFiltered.length / dayBoardPageSize) || 1);
  const dayBoardSafePage = Math.min(dayBoardPage, dayBoardPageCount);
  const dayBoardPageItems = useMemo(() => {
    const start = (dayBoardSafePage - 1) * dayBoardPageSize;
    return dayBoardFiltered.slice(start, start + dayBoardPageSize);
  }, [dayBoardFiltered, dayBoardSafePage, dayBoardPageSize]);

  const onEditComanda = (item: HubFinanceDayBoardItem) => {
    if (!item.billing.comanda_id) return;
    navigate(`/hub/financeiro/comanda/${item.billing.comanda_id}`);
  };

  const onViewComanda = (item: HubFinanceDayBoardItem) => {
    if (!item.billing.comanda_id) return;
    navigate(`/hub/financeiro/comanda/${item.billing.comanda_id}`);
  };

  const onCheckout = (item: HubFinanceDayBoardItem) => {
    const { billing } = item;
    const rid = billing.active_receivable_id;
    const payable =
      Boolean(rid) &&
      (billing.receivable_status === 'pending' || billing.receivable_status === 'partially_paid');

    // Recebível direto (comanda_id null) — BatchCharge já registra pagamento sem comanda.
    if (payable && !billing.comanda_id) {
      const batch = dayBoardItemToBatchChargeItem(item);
      if (!batch) {
        showError('Não foi possível abrir a cobrança deste recebível.');
        return;
      }
      setBatchItems([batch]);
      setShowBatchCharge(true);
      return;
    }

    const comandaId = billing.comanda_id;
    if (!comandaId) return;
    // G-04 (settle v1): intenção de cobrar o saldo da comanda — abre o drawer de checkout/settle
    // (não o painel do recebível), que agora lida com saldo misto (recebível pendente + itens abertos).
    // O painel do recebível continua disponível via "gerenciar cobrança" (onManageReceivable).
    setCheckoutComandaId(comandaId);
  };

  /** CADMIN: abre a cobrança (inclusive paga) para incluir serviço/produto, estornar ou corrigir. */
  const onManageReceivable = (item: HubFinanceDayBoardItem) => {
    const comandaId = item.billing.comanda_id;
    const rid = item.billing.active_receivable_id;
    if (!comandaId || !rid) return;
    setReceivableDrawer({ comandaId, receivableIds: [rid], selectedReceivableId: rid });
  };

  const onShareComanda = (item: HubFinanceDayBoardItem) => {
    if (item.billing.comanda_id) {
      navigate(`/hub/financeiro/comanda/${item.billing.comanda_id}/pronto-para-envio`);
    }
  };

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
  }, [canRecebeCreate, clinicId]);

  const onGenerateRecebeLink = async (item: HubFinanceDayBoardItem) => {
    if (!clinicId || !canRecebeCreate || !recebeConfigured) {
      showError('Petmi Recebe não está pronto nesta clínica.');
      return;
    }
    const comandaId = item.billing.comanda_id;
    if (!comandaId) return;
    const key = itemKey(item);
    setRecebeBusyKey(key);
    try {
      let phone: string | undefined;
      let email: string | undefined;
      let name = item.guardian?.full_name;
      try {
        const detail = await hubComandaApi.getComandaDetail(comandaId, clinicId);
        const g = (detail.comanda as Record<string, unknown> | undefined)?.guardian as
          | { full_name?: string; phone?: string | null; email?: string | null }
          | null
          | undefined;
        phone = g?.phone?.trim() || undefined;
        email = g?.email?.trim() || undefined;
        if (g?.full_name) name = g.full_name;
      } catch {
        /* painel abre mesmo sem telefone */
      }
      setRecebePanel({
        comandaId,
        receivableIds: item.billing.active_receivable_id
          ? [item.billing.active_receivable_id]
          : [],
        guardianId: item.guardian_id ?? item.guardian?.id ?? null,
        customer: {
          name,
          phone_number: phone,
          email,
        },
        amountHint: item.billing.receivable_amount ?? item.estimated_amount,
        dueDateLabel: item.billing.due_date ?? undefined,
      });
    } finally {
      setRecebeBusyKey(null);
    }
  };

  const onCancelReceivableFromBoard = (item: HubFinanceDayBoardItem) => {
    if (!canFinancialWrite) {
      showError('Sem permissão para cancelar recebíveis.');
      return;
    }
    const receivableId = item.billing.active_receivable_id;
    if (!receivableId) return;
    setCancelReceivableId(receivableId);
  };

  const onWaiveFromBoard = async (item: HubFinanceDayBoardItem) => {
    if (!canFinancialWrite) {
      showError('Sem permissão para marcar sem cobrança.');
      return;
    }
    const reason = window.prompt('Motivo para não cobrar este atendimento (mín. 3 caracteres):');
    if (!reason || reason.trim().length < 3) return;
    setDayBoardBusy(true);
    try {
      await hubFinancialApi.waiveBilling({
        clinic_id: clinicId,
        source_type: item.origin_type as HubFinanceUnbilledSourceType,
        source_id: item.origin_id,
        reason: reason.trim(),
      });
      showSuccess('Registrado como sem cobrança.');
      await loadDayBoard();
    } catch (e) {
      showError((e as Error)?.message || 'Erro ao registrar');
    } finally {
      setDayBoardBusy(false);
    }
  };

  const onMarkExecutionFromBoard = (item: HubFinanceDayBoardItem) => {
    setMarkExecutionItem(item);
  };

  const handleDateChange = (iso: string) => {
    setDayBoardDate(iso);
    const nextView: HubViewMode = view === 'all' || iso === todayYmd() ? 'day' : view;
    if (nextView !== view) setView(nextView);
  };

  const handleStatusFilterChange = (next: StatusFilter) => {
    if (next === 'pago' && view === 'all') setView('month');
    setStatusFilter(next);
  };

  const handleViewChange = (next: HubViewMode) => {
    setView(next);
  };

  const emptyMessage = includePaid
    ? 'Nenhuma cobrança paga neste período nesta unidade.'
    : view === 'all'
      ? openAllHistory
        ? 'Nenhuma conta a receber em aberto nesta unidade.'
        : `Nenhuma conta a receber em aberto nos últimos ${FINANCEIRO_OPEN_BOARD_DAYS} dias nesta unidade.`
      : view === 'day'
        ? 'Nenhuma conta a receber relevante para esta data nesta unidade.'
        : view === 'week'
          ? 'Nenhuma conta a receber nesta semana nesta unidade.'
          : 'Nenhuma conta a receber neste mês nesta unidade.';

  const selectedItems = useMemo(
    () => dayBoardFiltered.filter((it) => selectedKeys.has(itemKey(it))),
    [dayBoardFiltered, selectedKeys],
  );

  const toggleSelect = (item: HubFinanceDayBoardItem) => {
    const key = itemKey(item);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAllSelectable = () => {
    const selectable = dayBoardFiltered.filter(isDayBoardBatchSelectable);
    const allOn = selectable.length > 0 && selectable.every((it) => selectedKeys.has(itemKey(it)));
    if (allOn) {
      setSelectedKeys(new Set());
      return;
    }
    setSelectedKeys(new Set(selectable.map(itemKey)));
  };

  const openBatchFromSelection = () => {
    if (!canCreateReceivable) {
      showError('Sem permissão para cobrar.');
      return;
    }
    const mapped = selectedItems
      .map(dayBoardItemToBatchChargeItem)
      .filter((x): x is BatchChargeItem => Boolean(x));
    const items = applyVisitKeysToBatchItems(mapped, selectedItems);
    if (items.length === 0) {
      showError('Selecione ao menos uma cobrança elegível.');
      return;
    }
    try {
      assertSameGuardian(items);
    } catch (e) {
      showError((e as Error).message);
      return;
    }
    if (items.length === 1) {
      const only = items[0];
      if (only.kind === 'receivable' && only.comandaId && only.receivableId) {
        setReceivableDrawer({
          comandaId: only.comandaId,
          receivableIds: [only.receivableId],
          selectedReceivableId: only.receivableId,
        });
        return;
      }
      if (only.kind === 'receivable' && only.receivableId && !only.comandaId) {
        setBatchItems(items);
        setShowBatchCharge(true);
        return;
      }
      if (only.comandaId) {
        setCheckoutComandaId(only.comandaId);
        return;
      }
    }
    setBatchItems(items);
    setShowBatchCharge(true);
  };

  return (
    <>
      <HubViewDateToolbar
        view={view}
        onViewChange={handleViewChange}
        dateIso={dayBoardDate}
        onDateChange={handleDateChange}
        onNavigatePrev={() => {
          if (view === 'all') return;
          setDayBoardDate(shiftCursorDate(dayBoardDate, view, -1));
        }}
        onNavigateNext={() => {
          if (view === 'all') return;
          setDayBoardDate(shiftCursorDate(dayBoardDate, view, 1));
        }}
        dateFieldId="finance-dayboard-date"
        disabled={dayBoardBusy}
        searchValue={dayBoardSearch}
        onSearchChange={setDayBoardSearch}
        searchPlaceholder="Buscar pet, tutor ou serviço…"
        allowAllView={!includePaid}
        allHint={
          openAllHistory
            ? 'Todas as cobranças em aberto desta unidade'
            : `Cobranças em aberto dos últimos ${FINANCEIRO_OPEN_BOARD_DAYS} dias`
        }
      />

      {view === 'all' && !includePaid ? (
        <div className="hub-dayboard__filters-row">
          <p className="hub-clientes__muted">
            {openAllHistory
              ? 'Mostrando todas as cobranças em aberto desta unidade.'
              : `Mostrando cobranças em aberto dos últimos ${FINANCEIRO_OPEN_BOARD_DAYS} dias.`}
          </p>
          <button
            type="button"
            className={`hub-dayboard__toggle-btn${openAllHistory ? ' hub-dayboard__toggle-btn--active' : ''}`}
            onClick={() => setOpenAllHistory((prev) => !prev)}
            disabled={dayBoardBusy}
          >
            {openAllHistory ? `Só últimos ${FINANCEIRO_OPEN_BOARD_DAYS} dias` : 'Tudo em aberto'}
          </button>
        </div>
      ) : null}

      <div className="hub-dayboard__filters-row">
        <div className="hub-dayboard__status-filters" role="group" aria-label="Filtrar por situação da cobrança">
          {(canManageReceivables
            ? [...STATUS_FILTERS.slice(0, -1), PAID_STATUS_FILTER, STATUS_FILTERS[STATUS_FILTERS.length - 1]]
            : STATUS_FILTERS
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`hub-dayboard__toggle-btn${statusFilter === f.id ? ' hub-dayboard__toggle-btn--active' : ''}`}
              onClick={() => handleStatusFilterChange(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="hub-dayboard__status-filters" role="group" aria-label="Filtrar por origem">
          {ORIGIN_FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`hub-dayboard__toggle-btn${originFilter === f.id ? ' hub-dayboard__toggle-btn--active' : ''}`}
              onClick={() => setOriginFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {selectedKeys.size > 0 && canCreateReceivable ? (
        <div className="hub-batch-charge__toolbar">
          <span className="hub-clientes__muted">{selectedKeys.size} selecionada(s)</span>
          <div className="hub-batch-charge__footer-actions">
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
              onClick={() => setSelectedKeys(new Set())}
            >
              Limpar
            </button>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
              onClick={openBatchFromSelection}
            >
              <Coins size={14} strokeWidth={2} aria-hidden />
              Cobrar {selectedKeys.size}
            </button>
          </div>
        </div>
      ) : null}

      {dayBoardBusy ? (
        <HubLoading variant="block" label="Carregando contas a receber…" />
      ) : dayBoardFiltered.length === 0 ? (
        <div className="hub-dayboard__empty">{emptyMessage}</div>
      ) : (
        <FinanceDayBoardTable
          mode="financeiro"
          items={dayBoardPageItems}
          canCreateReceivable={canCreateReceivable}
          canFinancialWrite={canFinancialWrite}
          onEditComanda={onEditComanda}
          onViewComanda={onViewComanda}
          onCheckout={onCheckout}
          onShareComanda={onShareComanda}
          onWaive={onWaiveFromBoard}
          onMarkExecution={onMarkExecutionFromBoard}
          onCancelReceivable={onCancelReceivableFromBoard}
          onManageReceivable={canManageReceivables ? onManageReceivable : undefined}
          canGenerateRecebeLink={canRecebeCreate && recebeConfigured}
          onGenerateRecebeLink={(item) => void onGenerateRecebeLink(item)}
          recebeBusyKey={recebeBusyKey}
          onRowClick={onViewComanda}
          busy={dayBoardBusy}
          selectionEnabled={canCreateReceivable}
          selectedKeys={selectedKeys}
          onToggleSelect={toggleSelect}
          onToggleSelectAllSelectable={toggleSelectAllSelectable}
        />
      )}

      {!dayBoardBusy && dayBoardFiltered.length > 0 ? (
        <ClientesPagination
          page={dayBoardSafePage}
          pageSize={dayBoardPageSize}
          total={dayBoardFiltered.length}
          entityLabel="cobranças"
          onPageChange={setDayBoardPage}
          onPageSizeChange={(n) => {
            setDayBoardPageSize(n);
            setDayBoardPage(1);
          }}
        />
      ) : null}

      {receivableDrawer ? (
        <HubComandaReceivableDrawer
          open
          onClose={() => setReceivableDrawer(null)}
          comandaId={receivableDrawer.comandaId}
          receivableIds={receivableDrawer.receivableIds}
          selectedReceivableId={receivableDrawer.selectedReceivableId}
          onSelectReceivable={(id) =>
            setReceivableDrawer((prev) => (prev ? { ...prev, selectedReceivableId: id } : null))
          }
          onRefreshComanda={() => void loadDayBoard()}
          highlightPayment
        />
      ) : null}

      {checkoutComandaId && (
        <ComandaCheckoutDrawer
          mode="financeiro"
          open={!!checkoutComandaId}
          onClose={() => setCheckoutComandaId(null)}
          clinicId={clinicId}
          unitId={unitId}
          comandaId={checkoutComandaId}
          onSuccess={({ comandaId, receivableIds }) => {
            setCheckoutComandaId(null);
            void loadDayBoard();
            const rid = receivableIds[0];
            navigate(
              rid
                ? `/hub/financeiro/comanda/${comandaId}?receivable_id=${rid}`
                : `/hub/financeiro/comanda/${comandaId}`,
            );
          }}
        />
      )}

      <BatchChargeDrawer
        open={showBatchCharge}
        items={batchItems}
        guardianName={
          selectedItems.find((it) => it.guardian?.full_name)?.guardian?.full_name ?? undefined
        }
        onClose={() => setShowBatchCharge(false)}
        onDone={() => {
          setSelectedKeys(new Set());
          void loadDayBoard();
        }}
        onBundleCreated={(id) => navigate(`/hub/financeiro/cobranca-lote/${id}/pronto-para-envio`)}
      />

      <HubReceivableCancelPanel
        open={Boolean(cancelReceivableId)}
        clinicId={clinicId}
        receivableId={cancelReceivableId}
        onClose={() => setCancelReceivableId(null)}
        onSuccess={() => {
          setReceivableDrawer((prev) =>
            prev && cancelReceivableId && prev.selectedReceivableId === cancelReceivableId ? null : prev,
          );
          void loadDayBoard();
        }}
      />

      <MarkExecutionModal
        open={!!markExecutionItem}
        item={markExecutionItem}
        onClose={() => setMarkExecutionItem(null)}
        onDone={() => {
          void loadDayBoard();
        }}
        showError={showError}
        showSuccess={showSuccess}
      />

      {recebePanel ? (
        <RecebePaymentSidePanel
          open
          onClose={() => setRecebePanel(null)}
          clinicId={clinicId}
          sourceType="comanda"
          sourceId={recebePanel.comandaId}
          receivableIds={recebePanel.receivableIds}
          guardianId={recebePanel.guardianId}
          customer={recebePanel.customer}
          amountHint={recebePanel.amountHint}
          dueDateLabel={recebePanel.dueDateLabel}
          onChanged={() => {
            void loadDayBoard();
          }}
        />
      ) : null}
    </>
  );
}
