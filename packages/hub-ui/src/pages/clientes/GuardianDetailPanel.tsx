import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { usePermissions } from '@petimi/web-core';
import {
  User,
  Bird,
  Cat,
  Dog,
  ChevronRight,
  FileText,
  Stethoscope,
  Package,
  Phone,
  Mail,
  MapPin,
  Info,
  Pencil,
  FilePlus2,
  Coins,
  X,
  ExternalLink,
} from 'lucide-react';
import type { HubGuardian, HubGuardianPet } from '../../api/hubGuardiansApi';
import {
  hubClinicalCasesApi,
  hubEncountersApi,
  type HubClinicalCase,
  type HubEncounter,
  type HubEncounterStatus,
  type HubEncounterType,
} from '../../api/hubClinicalApi';
import { hubAgendaApi, type HubAppointment, type HubAppointmentStatus } from '../../api/hubAgendaApi';
import { hubQuotesApi, type HubQuote, type HubQuoteStatus } from '../../api/hubQuotesApi';
import { formatBrPhoneDisplay } from '../../utils/formatBrPhone';
import { formatBrTaxIdDisplay } from '../../utils/formatBrTaxId';
import { formatGuardianAddress } from './formatters';
import { GuardianDetailQuickActions } from './GuardianDetailQuickActions';
import { GuardianPetsTab } from './GuardianPetsTab';
import { HubTabs } from '../../components/HubTabs';
import { profileInitials } from '../../components/HubProfileAvatar';
import { HubLoading } from '../../components/HubLoading';
import { ProfileFinanceSummaryCard } from '../../components/ProfileFinanceSummaryCard';
import { hubComandaApi } from '../../api/hubComandaApi';
import { hubFinancialApi, type HubFinanceReceivable } from '../../api/hubFinancialApi';
import { ComandaCheckoutDrawer } from '../finance/ComandaCheckoutDrawer';
import { HubComandaReceivableDrawer } from '../finance/HubComandaReceivableDrawer';
import { SellPackageDrawer } from '../finance/SellPackageDrawer';
import type { PackageSaleScheduleContext } from '../finance/packageSaleScheduleUtils';
import {
  formatComandaListOpenedAt,
  formatComandaListPets,
  formatComandaListTitle,
  formatComandaOriginLabel,
  formatReceivableListTitle,
  isReceivablePayable,
  resolveComandaProfileChargeAction,
  resolveComandaProfileHref,
  resolveReceivableProfileHref,
} from '../finance/comandaListPreview';
import { ReceivableDueBadge } from '../finance/ReceivableDueBadge';
import { formatDueDateShort } from '../finance/dueDateTone';
import { buildProfileFinanceSummary } from '../finance/profileFinanceSummary';
import { buildBatchChargeItems } from '../finance/batchChargeItems';
import { BatchChargeDrawer } from '../finance/BatchChargeDrawer';
import { ChargeBundleHistorySection } from '../finance/ChargeBundleHistorySection';
import { SpecialPricesSection } from '../../components/SpecialPricesSection';
import '../../components/hub-profile.css';
import '../finance/hub-finance-page.css';
import '../pets/pets-page.css';
import './clientes.css';

type DetailTab = 'resumo' | 'pets' | 'historico' | 'financeiro';
type ProfileLayout = 'panel' | 'page';
type GuardianEncounter = HubEncounter & { petName: string };
type GuardianClinicalCase = HubClinicalCase & { petName: string };

const HISTORY_PREVIEW_LIMIT = 5;

function encounterStatusLabel(status: HubEncounterStatus | string): string {
  if (status === 'waiting') return 'Aguardando';
  if (status === 'in_progress') return 'Em atendimento';
  if (status === 'completed') return 'Finalizado';
  if (status === 'cancelled') return 'Cancelado';
  return status;
}

function encounterTypeLabel(type: HubEncounterType | string): string {
  if (type === 'consultation') return 'Consulta';
  if (type === 'return') return 'Retorno';
  if (type === 'emergency') return 'Emergência';
  if (type === 'procedure') return 'Procedimento';
  return type;
}

function caseStatusLabel(status: HubClinicalCase['status']): string {
  if (status === 'active') return 'Ativo';
  if (status === 'monitoring') return 'Monitoramento';
  if (status === 'resolved') return 'Resolvido';
  if (status === 'cancelled') return 'Cancelado';
  return status;
}

function appointmentStatusLabel(status: HubAppointmentStatus): string {
  if (status === 'pending_confirm') return 'Aguardando confirmação';
  if (status === 'confirmed') return 'Confirmado';
  if (status === 'checked_in') return 'Check-in realizado';
  if (status === 'in_progress') return 'Em andamento';
  if (status === 'done') return 'Concluído';
  if (status === 'cancelled') return 'Cancelado';
  if (status === 'paid') return 'Pago';
  return status;
}

function quoteStatusLabel(status: HubQuoteStatus): string {
  if (status === 'draft') return 'Rascunho';
  if (status === 'sent') return 'Enviado';
  if (status === 'awaiting_return') return 'Aguardando retorno';
  if (status === 'accepted') return 'Aceito';
  if (status === 'expired') return 'Expirado';
  if (status === 'cancelled') return 'Cancelado';
  return status;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function historyTimestamp(value: string | null | undefined): number {
  if (!value) return 0;
  const timestamp = new Date(value).getTime();
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function speciesKind(species: string): 'dog' | 'cat' | 'other' {
  const s = species.trim().toLowerCase();
  if (/gato|cat|felin/.test(s)) return 'cat';
  if (/c[aã]o|dog|canin/.test(s)) return 'dog';
  return 'other';
}

function PetSpeciesIcon({ species }: { species: string }) {
  const kind = speciesKind(species);
  const props = { size: 15, strokeWidth: 2, 'aria-hidden': true as const };
  if (kind === 'cat') return <Cat {...props} />;
  if (kind === 'dog') return <Dog {...props} />;
  return <Bird {...props} />;
}

interface GuardianDetailPanelProps {
  guardian: HubGuardian;
  pets: HubGuardianPet[];
  onClose: () => void;
  onStartEdit: () => void;
  onOpenInNewPage: () => void;
  onArchive?: () => void;
  hideNewPageButton?: boolean;
  hideHeader?: boolean;
  hideFooter?: boolean;
  layout?: ProfileLayout;
  clinicId?: string | null;
  unitId?: string | null;
  canCreateReceivable?: boolean;
  canWritePets?: boolean;
  initialTab?: DetailTab;
}

function formatBrl(n: number): string {
  return Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export const GuardianDetailPanel: React.FC<GuardianDetailPanelProps> = ({
  guardian,
  pets,
  onClose,
  onStartEdit,
  onOpenInNewPage,
  onArchive,
  hideNewPageButton = false,
  hideHeader = false,
  hideFooter = false,
  layout = 'panel',
  clinicId,
  unitId,
  canCreateReceivable = false,
  canWritePets = false,
  initialTab = 'resumo',
}) => {
  const navigate = useNavigate();
  const { hasPermission } = usePermissions();
  const canFinancialRead = hasPermission('hub.financial.read');
  const canClinicRead = hasPermission('hub.clinic.read');
  const canAppointmentsRead = hasPermission('hub.appointments.read');
  const canQuotesRead = hasPermission('hub.quotes.read');
  const isPage = layout === 'page';
  const [tab, setTab] = useState<DetailTab>(initialTab);
  const [comandas, setComandas] = useState<Array<Record<string, unknown>>>([]);
  const [receivables, setReceivables] = useState<HubFinanceReceivable[]>([]);
  const [finLoading, setFinLoading] = useState(false);
  const [checkoutComandaId, setCheckoutComandaId] = useState<string | null>(null);
  const [receivableDrawer, setReceivableDrawer] = useState<{
    comandaId: string;
    receivableIds: string[];
    selectedReceivableId: string;
  } | null>(null);
  const [openingComanda, setOpeningComanda] = useState(false);
  /** Pet de contexto opcional — comanda manual não exige pet (itens podem ser só do tutor). */
  const [comandaPetId, setComandaPetId] = useState('');
  const [showBatchCharge, setShowBatchCharge] = useState(false);
  const [showSellPackage, setShowSellPackage] = useState(false);
  const [checkoutScheduleContext, setCheckoutScheduleContext] = useState<PackageSaleScheduleContext | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyEncounters, setHistoryEncounters] = useState<GuardianEncounter[]>([]);
  const [historyCases, setHistoryCases] = useState<GuardianClinicalCase[]>([]);
  const [historyAppointments, setHistoryAppointments] = useState<HubAppointment[]>([]);
  const [historyQuotes, setHistoryQuotes] = useState<HubQuote[]>([]);

  const addr = formatGuardianAddress(guardian);
  const since = guardian.created_at
    ? new Date(guardian.created_at).toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '—';
  const isCompany = guardian.client_kind === 'company';
  const hasSecondaryOnlyPet = pets.some((p) => p.role === 'secondary');
  const label = isCompany ? 'Cliente empresa' : 'Tutor principal';
  const taxLabel = isCompany ? 'CNPJ' : 'CPF';
  const active = guardian.client_status !== 'inactive' && !guardian.deleted_at;
  const taxDisplay = formatBrTaxIdDisplay(guardian.tax_id);
  const phoneDisplay = formatBrPhoneDisplay(guardian.phone);
  const identityMeta = [
    isCompany && guardian.legal_name?.trim() && guardian.legal_name.trim() !== guardian.full_name.trim()
      ? guardian.legal_name.trim()
      : null,
    taxDisplay && taxDisplay !== '—' ? `${taxLabel} ${taxDisplay}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const identityChips = [
    { key: 'kind', label },
    hasSecondaryOnlyPet && !isCompany ? { key: 'co', label: 'Co-tutor em alguns pets' } : null,
    { key: 'pets', label: `${pets.length} pet${pets.length === 1 ? '' : 's'}` },
    guardian.lead_source?.trim() ? { key: 'origem', label: guardian.lead_source.trim() } : null,
  ].filter((c): c is { key: string; label: string } => Boolean(c));

  const contactFacts: Array<{ label: string; value: string }> = [
    { label: 'Telefone', value: phoneDisplay },
    { label: 'E-mail', value: guardian.email?.trim() || '—' },
    { label: 'Endereço', value: addr || '—' },
    { label: taxLabel, value: taxDisplay },
    { label: 'Origem', value: guardian.lead_source?.trim() || '—' },
    { label: 'Cliente desde', value: since },
    ...(isCompany && guardian.legal_name?.trim()
      ? [{ label: 'Razão social', value: guardian.legal_name.trim() }]
      : []),
  ];

  const loadFinanceiro = useCallback(async () => {
    if (!clinicId) return;
    setFinLoading(true);
    try {
      const [cmd, rec] = await Promise.all([
        hubComandaApi
          .listComandas({ clinic_id: clinicId, enrich: true })
          .then((r) => r.comandas.filter((c) => (c.guardian_id as string) === guardian.id))
          .catch(() => [] as Array<Record<string, unknown>>),
        hubFinancialApi
          .listReceivables(clinicId, { status: undefined })
          .then((r) => r.filter((rv) => rv.guardian_id === guardian.id))
          .catch(() => [] as HubFinanceReceivable[]),
      ]);
      setComandas(cmd);
      setReceivables(rec);
    } finally {
      setFinLoading(false);
    }
  }, [clinicId, guardian.id]);

  useEffect(() => {
    if (tab === 'financeiro' || tab === 'resumo' || tab === 'historico') void loadFinanceiro();
  }, [tab, loadFinanceiro]);

  useEffect(() => {
    if ((tab !== 'resumo' && tab !== 'historico') || !clinicId) return;

    let cancelled = false;
    setHistoryLoading(true);

    const clinicalPromise = canClinicRead
      ? Promise.all(
          pets.map(async (pet) => {
            const [encountersResult, casesResult] = await Promise.allSettled([
              hubEncountersApi.listByPet(clinicId, pet.id),
              hubClinicalCasesApi.list(clinicId, { petId: pet.id }),
            ]);
            return {
              encounters:
                encountersResult.status === 'fulfilled'
                  ? (encountersResult.value.encounters ?? []).map((encounter) => ({
                      ...encounter,
                      petName: encounter.pet?.name || pet.name,
                    }))
                  : [],
              cases:
                casesResult.status === 'fulfilled'
                  ? (casesResult.value.cases ?? []).map((clinicalCase) => ({
                      ...clinicalCase,
                      petName: clinicalCase.pet?.name || pet.name,
                    }))
                  : [],
            };
          }),
        )
      : Promise.resolve([]);

    const now = new Date();
    const oneYearAgo = new Date(now);
    oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);

    const appointmentsPromise = canAppointmentsRead
      ? hubAgendaApi
          .list({ clinic_id: clinicId, from: oneYearAgo.toISOString(), to: now.toISOString() })
          .then((response) => response.appointments.filter((appointment) => appointment.guardian_id === guardian.id))
          .catch(() => [] as HubAppointment[])
      : Promise.resolve([] as HubAppointment[]);

    const quotesPromise = canQuotesRead
      ? hubQuotesApi
          .list(clinicId)
          .then((response) => response.quotes.filter((quote) => quote.guardian_id === guardian.id))
          .catch(() => [] as HubQuote[])
      : Promise.resolve([] as HubQuote[]);

    void Promise.all([clinicalPromise, appointmentsPromise, quotesPromise])
      .then(([clinicalByPet, appointments, quotes]) => {
        if (cancelled) return;
        setHistoryEncounters(
          clinicalByPet
            .flatMap((result) => result.encounters)
            .sort(
              (a, b) =>
                historyTimestamp(b.completed_at || b.started_at) -
                historyTimestamp(a.completed_at || a.started_at),
            ),
        );
        setHistoryCases(
          clinicalByPet
            .flatMap((result) => result.cases)
            .sort((a, b) => historyTimestamp(b.opened_at) - historyTimestamp(a.opened_at)),
        );
        setHistoryAppointments(
          [...appointments].sort((a, b) => historyTimestamp(b.starts_at) - historyTimestamp(a.starts_at)),
        );
        setHistoryQuotes(
          [...quotes].sort((a, b) => historyTimestamp(b.updated_at) - historyTimestamp(a.updated_at)),
        );
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    canAppointmentsRead,
    canClinicRead,
    canQuotesRead,
    clinicId,
    guardian.id,
    pets,
    tab,
  ]);

  const financeSummary = useMemo(
    () => buildProfileFinanceSummary(receivables, comandas),
    [receivables, comandas],
  );

  const batchChargeItems = useMemo(
    () => buildBatchChargeItems(receivables, comandas),
    [receivables, comandas],
  );

  const goToFinanceiroTab = () => setTab('financeiro');

  const openSingleChargeItem = (item: (typeof batchChargeItems)[number]) => {
    if (item.kind === 'receivable' && item.comandaId && item.receivableId) {
      setReceivableDrawer({
        comandaId: item.comandaId,
        receivableIds: [item.receivableId],
        selectedReceivableId: item.receivableId,
      });
      return;
    }
    if (item.kind === 'comanda' && item.comandaId) {
      setCheckoutComandaId(item.comandaId);
    }
  };

  const handleSummaryCharge = () => {
    if (!canCreateReceivable) {
      goToFinanceiroTab();
      return;
    }
    if (batchChargeItems.length === 0) {
      goToFinanceiroTab();
      return;
    }
    if (batchChargeItems.length === 1) {
      openSingleChargeItem(batchChargeItems[0]);
      return;
    }
    setShowBatchCharge(true);
  };

  const renderFinanceSummaryBlock = (asPageSection: boolean) => {
    const card = (
      <ProfileFinanceSummaryCard
        summary={financeSummary}
        loading={finLoading}
        emptyLabel="Ainda não há movimentos financeiros associados a este cliente no Hub. Quando existir faturamento ou pagamentos por atendimento, o resumo aparecerá aqui."
        onOpenFinanceiro={goToFinanceiroTab}
        onCharge={financeSummary.outstandingTotal > 0 && canCreateReceivable ? handleSummaryCharge : null}
      />
    );
    if (asPageSection) {
      return (
        <section className="hub-meu-perfil__panel">
          <header className="hub-meu-perfil__panel-head">
            <div>
              <h2 className="hub-meu-perfil__panel-title">Resumo financeiro</h2>
              <p className="hub-meu-perfil__panel-sub">Saldo em aberto de todos os pets deste cliente.</p>
            </div>
          </header>
          {card}
        </section>
      );
    }
    return (
      <div className="hub-clientes__section">
        <h3 className="hub-clientes__section-title" style={{ marginBottom: 8 }}>
          Resumo financeiro
        </h3>
        {card}
      </div>
    );
  };

  const singlePetId = pets.length === 1 ? pets[0].id : null;

  useEffect(() => {
    // 1 pet → pré-seleciona; vários ou nenhum → sem pet (cobrança do tutor), selecionável se houver lista.
    setComandaPetId(singlePetId ?? '');
  }, [guardian.id, singlePetId]);

  const handleOpenComandaManual = async () => {
    if (!clinicId) return;
    setOpeningComanda(true);
    try {
      const resolvedPetId = comandaPetId.trim() || singlePetId || '';
      const detail = await hubComandaApi.openComanda({
        clinic_id: clinicId,
        origin_type: 'manual',
        guardian_id: guardian.id,
        unit_id: unitId ?? undefined,
        ...(resolvedPetId ? { pet_id: resolvedPetId } : {}),
        manual_lines: [],
        scope: 'checkout',
      });
      const comandaId = (detail.comanda as Record<string, unknown>).id as string;
      navigate(`/hub/caixa/comanda/${comandaId}`);
    } catch (e: unknown) {
      alert((e as Error)?.message || 'Erro ao abrir comanda');
    } finally {
      setOpeningComanda(false);
    }
  };

  const openSellPackage = () => {
    if (!canCreateReceivable) return;
    if (!unitId) {
      alert('Selecione uma unidade para vender pacote.');
      return;
    }
    setShowSellPackage(true);
  };

  const renderRecentEncounters = () => {
    if (historyLoading) {
      return <HubLoading variant="inline" label="Carregando atendimentos…" size="sm" />;
    }
    if (!canClinicRead) {
      return (
        <div className="hub-clientes__empty-state">
          Os atendimentos ficam disponíveis para perfis com acesso ao módulo clínico.
        </div>
      );
    }
    if (historyEncounters.length === 0) {
      return (
        <div className="hub-clientes__empty-state">
          <Stethoscope size={18} strokeWidth={1.75} aria-hidden />
          Nenhum atendimento registrado para os pets deste cliente.
        </div>
      );
    }
    return (
      <>
        <ul className="hub-pets-detail__history-list">
          {historyEncounters.slice(0, 3).map((encounter) => (
            <li key={encounter.id} className="hub-pets-detail__history-row">
              <Link
                to={`/hub/clinica/atendimentos/${encounter.id}`}
                className="hub-pets-detail__history-row-title"
              >
                {encounterTypeLabel(encounter.encounter_type)} · {encounterStatusLabel(encounter.status)}
              </Link>
              <p className="hub-pets-detail__history-row-meta">
                {encounter.petName} · {encounter.chief_complaint || encounter.summary_notes || 'Sem descrição'} ·{' '}
                {formatDateTime(encounter.completed_at || encounter.started_at)}
              </p>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="hub-clientes__link-btn"
          style={{ marginTop: 10 }}
          onClick={() => setTab('historico')}
        >
          Ver histórico completo
        </button>
      </>
    );
  };

  const renderResumoPage = () => (
    <>
      <section className="hub-meu-perfil__panel hub-client-profile__general">
        <header className="hub-meu-perfil__panel-head">
          <div>
            <h2 className="hub-meu-perfil__panel-title">Informações de contato</h2>
            <p className="hub-meu-perfil__panel-sub">
              {isCompany ? 'Dados da empresa e localização.' : 'Dados do tutor e localização.'}
            </p>
          </div>
          <button type="button" className="hub-meu-perfil__btn-outline" onClick={onStartEdit}>
            <Pencil size={16} strokeWidth={2} aria-hidden />
            Editar informações
          </button>
        </header>
        <dl className="hub-client-profile__facts">
          {contactFacts.map((fact) => (
            <div key={fact.label} className="hub-client-profile__fact">
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {renderFinanceSummaryBlock(true)}

      <section className="hub-meu-perfil__panel">
        <header className="hub-meu-perfil__panel-head">
          <div>
            <h2 className="hub-meu-perfil__panel-title">Últimos atendimentos</h2>
            <p className="hub-meu-perfil__panel-sub">Histórico recente de serviços.</p>
          </div>
        </header>
        {renderRecentEncounters()}
      </section>
    </>
  );

  const renderResumoPanel = () => (
    <>
      <div className="hub-clientes__section">
        <div className="hub-clientes__contact-card">
          <div className="hub-clientes__contact-card-head">
            <h3 className="hub-clientes__contact-card-title">Informações de contato</h3>
            <button type="button" className="hub-clientes__link-btn hub-clientes__link-btn--with-icon" onClick={onStartEdit}>
              <Pencil size={15} strokeWidth={2} aria-hidden />
              Editar
            </button>
          </div>
          <ul className="hub-clientes__contact-list">
            <li className="hub-clientes__contact-row">
              <span className="hub-clientes__contact-row-icon" aria-hidden>
                <Phone size={18} strokeWidth={1.75} />
              </span>
              <div className="hub-clientes__contact-row-text">
                <strong>Telefone:</strong> {formatBrPhoneDisplay(guardian.phone)}
              </div>
            </li>
            <li className="hub-clientes__contact-row">
              <span className="hub-clientes__contact-row-icon" aria-hidden>
                <Mail size={18} strokeWidth={1.75} />
              </span>
              <div className="hub-clientes__contact-row-text">
                <strong>E-mail:</strong> {guardian.email || '—'}
              </div>
            </li>
            <li className="hub-clientes__contact-row">
              <span className="hub-clientes__contact-row-icon" aria-hidden>
                <MapPin size={18} strokeWidth={1.75} />
              </span>
              <div className="hub-clientes__contact-row-text">
                <strong>Endereço:</strong> {addr}
              </div>
            </li>
            <li className="hub-clientes__contact-row">
              <span className="hub-clientes__contact-row-icon" aria-hidden>
                <Info size={18} strokeWidth={1.75} />
              </span>
              <div className="hub-clientes__contact-row-text">
                <strong>Origem:</strong> {guardian.lead_source || '—'}
              </div>
            </li>
          </ul>
        </div>
      </div>

      {renderFinanceSummaryBlock(false)}

      <div className="hub-clientes__section">
        <h3 className="hub-clientes__section-title" style={{ marginBottom: 8 }}>
          Últimos atendimentos
        </h3>
        {renderRecentEncounters()}
      </div>
    </>
  );

  const renderPetsTab = () => (
    <GuardianPetsTab pets={pets} guardianId={guardian.id} canWritePets={canWritePets} isPage={isPage} />
  );

  const renderHistoricoTab = () => {
    const recentComandas = [...comandas]
      .sort(
        (a, b) =>
          historyTimestamp(String(b.updated_at ?? b.opened_at ?? b.created_at ?? '')) -
          historyTimestamp(String(a.updated_at ?? a.opened_at ?? a.created_at ?? '')),
      )
      .slice(0, HISTORY_PREVIEW_LIMIT);
    const previewEncounters = historyEncounters.slice(0, HISTORY_PREVIEW_LIMIT);
    const previewCases = historyCases.slice(0, HISTORY_PREVIEW_LIMIT);
    const previewAppointments = historyAppointments.slice(0, HISTORY_PREVIEW_LIMIT);
    const previewQuotes = historyQuotes.slice(0, HISTORY_PREVIEW_LIMIT);
    const hasModuleHistory =
      historyEncounters.length > 0 ||
      historyCases.length > 0 ||
      historyAppointments.length > 0 ||
      historyQuotes.length > 0 ||
      recentComandas.length > 0;

    const inner = historyLoading || finLoading ? (
      <HubLoading variant="inline" label="Carregando histórico do cliente…" size="sm" />
    ) : (
      <>
        {!hasModuleHistory ? (
          <div className="hub-pets-detail__historico-empty hub-pets-detail__historico-empty--compact">
            <div className="hub-pets-detail__historico-empty-icon" aria-hidden>
              <FileText size={28} strokeWidth={1.5} />
            </div>
            <div>
              <h3 className="hub-pets-detail__historico-empty-title">Nenhuma atividade registrada</h3>
              <p className="hub-pets-detail__historico-empty-text">
                Atendimentos, agendamentos, orçamentos e movimentações financeiras aparecerão aqui.
              </p>
            </div>
          </div>
        ) : null}

        {historyAppointments.length > 0 ? (
          <section className="hub-pets-detail__history-section">
            <div className="hub-pets-detail__history-section-head">
              <h4 className="hub-clientes__label">Agendamentos</h4>
              <Link to="/hub/appointments" className="hub-pets-detail__ver-mais">
                Ver agenda
              </Link>
            </div>
            <ul className="hub-pets-detail__history-list">
              {previewAppointments.map((appointment) => {
                const date = appointment.starts_at.slice(0, 10);
                const title =
                  appointment.title ||
                  appointment.service_type?.name ||
                  appointment.services[0]?.service_type?.name ||
                  'Agendamento';
                return (
                  <li key={appointment.id} className="hub-pets-detail__history-row">
                    <Link
                      to={`/hub/appointments?appointment_id=${encodeURIComponent(appointment.id)}&date=${encodeURIComponent(date)}`}
                      className="hub-pets-detail__history-row-title"
                    >
                      {title} · {appointmentStatusLabel(appointment.status)}
                    </Link>
                    <p className="hub-pets-detail__history-row-meta">
                      {appointment.pet?.name || 'Tutor'} · {formatDateTime(appointment.starts_at)}
                      {appointment.staff_member?.full_name ? ` · ${appointment.staff_member.full_name}` : ''}
                    </p>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {historyEncounters.length > 0 ? (
          <section className="hub-pets-detail__history-section">
            <div className="hub-pets-detail__history-section-head">
              <h4 className="hub-clientes__label">Atendimentos</h4>
            </div>
            <ul className="hub-pets-detail__history-list">
              {previewEncounters.map((encounter) => (
                <li key={encounter.id} className="hub-pets-detail__history-row">
                  <Link
                    to={`/hub/clinica/atendimentos/${encounter.id}`}
                    className="hub-pets-detail__history-row-title"
                  >
                    {encounterTypeLabel(encounter.encounter_type)} · {encounterStatusLabel(encounter.status)}
                  </Link>
                  <p className="hub-pets-detail__history-row-meta">
                    {encounter.petName} · {encounter.chief_complaint || encounter.summary_notes || 'Sem descrição'} ·{' '}
                    {formatDateTime(encounter.completed_at || encounter.started_at)}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {historyCases.length > 0 ? (
          <section className="hub-pets-detail__history-section">
            <div className="hub-pets-detail__history-section-head">
              <h4 className="hub-clientes__label">Casos clínicos</h4>
            </div>
            <ul className="hub-pets-detail__history-list">
              {previewCases.map((clinicalCase) => (
                <li key={clinicalCase.id} className="hub-pets-detail__history-row">
                  <Link
                    to={`/hub/clinica/casos/${clinicalCase.id}`}
                    className="hub-pets-detail__history-row-title"
                  >
                    {clinicalCase.title} · {caseStatusLabel(clinicalCase.status)}
                  </Link>
                  <p className="hub-pets-detail__history-row-meta">
                    {clinicalCase.petName} · Aberto em {formatDateTime(clinicalCase.opened_at)}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {historyQuotes.length > 0 ? (
          <section className="hub-pets-detail__history-section">
            <div className="hub-pets-detail__history-section-head">
              <h4 className="hub-clientes__label">Orçamentos</h4>
              <Link to="/hub/orcamentos" className="hub-pets-detail__ver-mais">
                Ver orçamentos
              </Link>
            </div>
            <ul className="hub-pets-detail__history-list">
              {previewQuotes.map((quote) => (
                <li key={quote.id} className="hub-pets-detail__history-row">
                  <Link to={`/hub/orcamentos/${quote.id}`} className="hub-pets-detail__history-row-title">
                    Orçamento · {quoteStatusLabel(quote.status)}
                  </Link>
                  <p className="hub-pets-detail__history-row-meta">
                    {formatBrl(quote.total_amount)} · Atualizado em {formatDateTime(quote.updated_at)}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {recentComandas.length > 0 ? (
          <section className="hub-pets-detail__history-section">
            <div className="hub-pets-detail__history-section-head">
              <h4 className="hub-clientes__label">Movimentações financeiras</h4>
              <button type="button" className="hub-clientes__link-btn" onClick={goToFinanceiroTab}>
                Ver financeiro
              </button>
            </div>
            <ul className="hub-pets-detail__history-list">
              {recentComandas.map((comanda) => {
                const href = resolveComandaProfileHref(comanda, { canFinancialRead });
                const openedAt = formatComandaListOpenedAt(comanda);
                return (
                  <li key={String(comanda.id)} className="hub-pets-detail__history-row">
                    <button
                      type="button"
                      className="hub-clientes__link-btn hub-pets-detail__history-row-title"
                      onClick={() => navigate(href)}
                    >
                      {formatComandaListTitle(comanda)} · {formatBrl(Number(comanda.total_amount ?? 0))}
                    </button>
                    <p className="hub-pets-detail__history-row-meta">
                      {formatComandaListPets(comanda, pets)}
                      {openedAt ? ` · ${openedAt}` : ''}
                    </p>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        <section className="hub-pets-detail__history-section" style={{ marginBottom: 0 }}>
          <div className="hub-pets-detail__history-section-head">
            <h4 className="hub-clientes__label">Cadastro</h4>
          </div>
          <ul className="hub-pets-detail__history-list">
            <li className="hub-pets-detail__history-row">
              <p className="hub-pets-detail__history-row-title hub-pets-detail__history-row-title--static">
                Cliente cadastrado
              </p>
              <p className="hub-pets-detail__history-row-meta">
                {formatDateTime(guardian.created_at)} · {pets.length} {pets.length === 1 ? 'pet vinculado' : 'pets vinculados'}
              </p>
            </li>
          </ul>
        </section>
      </>
    );

    if (isPage) {
      return (
        <section className="hub-meu-perfil__panel">
          <header className="hub-meu-perfil__panel-head">
            <div>
              <h2 className="hub-meu-perfil__panel-title">Histórico</h2>
              <p className="hub-meu-perfil__panel-sub">
                Atendimentos, agenda, orçamentos e movimentações do cliente.
              </p>
            </div>
          </header>
          {inner}
        </section>
      );
    }

    return <div className="hub-clientes__section">{inner}</div>;
  };

  const renderFinanceiroTab = () => {
    const openComandas = comandas.filter((c) => c.status === 'aberta');
    const selectedPet = pets.find((p) => p.id === comandaPetId) ?? null;
    const composeHint = selectedPet
      ? `Itens novos entram vinculados a ${selectedPet.name}.`
      : pets.length > 0
        ? 'Sem pet: itens entram como cobrança do tutor (taxa, produto avulso, etc.).'
        : 'Comanda vinculada a este tutor.';

    const inner = (
      <>
        {clinicId ? (
          <div style={{ marginBottom: 20 }}>
            <SpecialPricesSection
              clinicId={clinicId}
              guardianId={guardian.id}
              guardianPets={pets.map((p) => ({ id: p.id, name: p.name }))}
              canWrite={canWritePets || canCreateReceivable || canFinancialRead}
            />
          </div>
        ) : null}
        {canCreateReceivable && (
          <div className="hub-clientes__fin-compose">
            <div className="hub-clientes__fin-compose-head">
              <div>
                <h3 className="hub-clientes__fin-compose-title">Nova comanda</h3>
                <p className="hub-clientes__fin-compose-sub">{composeHint}</p>
              </div>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--primary hub-clientes__btn--sm"
                disabled={openingComanda}
                onClick={() => void handleOpenComandaManual()}
              >
                <FilePlus2 size={14} strokeWidth={2} aria-hidden />
                {openingComanda ? 'Abrindo…' : 'Abrir comanda'}
              </button>
            </div>

            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--outline hub-clientes__btn--sm"
                disabled={!unitId}
                onClick={openSellPackage}
                title={!unitId ? 'Selecione uma unidade' : 'Vender pacote'}
              >
                <Package size={14} strokeWidth={2} aria-hidden />
                Vender pacote
              </button>
              {batchChargeItems.length >= 2 ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm"
                  onClick={() => setShowBatchCharge(true)}
                >
                  <Coins size={14} strokeWidth={2} aria-hidden />
                  Cobrar em conjunto ({batchChargeItems.length})
                </button>
              ) : null}
            </div>

            {pets.length > 0 ? (
              <div
                className="hub-clientes__fin-pet-picker"
                role="radiogroup"
                aria-label="Pet da comanda (opcional)"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={!comandaPetId}
                  className={`hub-clientes__fin-pet-chip${!comandaPetId ? ' hub-clientes__fin-pet-chip--active' : ''}`}
                  disabled={openingComanda}
                  onClick={() => setComandaPetId('')}
                >
                  <User size={15} strokeWidth={2} aria-hidden />
                  Só tutor
                </button>
                {pets.map((p) => {
                  const active = comandaPetId === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`hub-clientes__fin-pet-chip${active ? ' hub-clientes__fin-pet-chip--active' : ''}`}
                      disabled={openingComanda}
                      onClick={() => setComandaPetId(p.id)}
                      title={p.species || p.name}
                    >
                      <PetSpeciesIcon species={p.species} />
                      <span className="hub-clientes__fin-pet-chip-name">{p.name}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        )}

        {finLoading ? (
          <HubLoading variant="inline" label="Carregando financeiro…" size="sm" />
        ) : (
          <>
            {openComandas.length > 0 && (
              <section className="hub-clientes__fin-section">
                <h4 className="hub-clientes__fin-section-title">
                  Comandas abertas
                  <span className="hub-clientes__fin-section-count">{openComandas.length}</span>
                </h4>
                <ul className="hub-clientes__fin-list">
                  {openComandas.map((c) => {
                    const title = formatComandaListTitle(c);
                    const petsLabel = formatComandaListPets(c, pets);
                    const opened = formatComandaListOpenedAt(c);
                    const originLabel = formatComandaOriginLabel(c.origin_type);
                    const href = resolveComandaProfileHref(c, { canFinancialRead });
                    const charge = resolveComandaProfileChargeAction(c, receivables, {
                      canCreateReceivable,
                      canFinancialRead,
                    });
                    return (
                      <li key={String(c.id)} className="hub-clientes__fin-row">
                        <button
                          type="button"
                          className="hub-clientes__fin-row-main"
                          onClick={() => navigate(href)}
                          title={href.includes('/financeiro/') ? 'Abrir no financeiro' : 'Abrir no caixa'}
                        >
                          <span className="hub-clientes__fin-row-title">{title}</span>
                          <span className="hub-clientes__fin-row-meta">
                            <span className="hub-clientes__fin-row-origin">{originLabel}</span>
                            <span aria-hidden> · </span>
                            <span>{petsLabel}</span>
                            {opened ? (
                              <>
                                <span aria-hidden> · </span>
                                <span>{opened}</span>
                              </>
                            ) : null}
                          </span>
                        </button>
                        <span className="hub-clientes__fin-row-amount">
                          {formatBrl(Number(c.balance_due ?? c.total_amount ?? 0))}
                        </span>
                        {charge.kind !== 'none' && (
                          <button
                            type="button"
                            className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm hub-clientes__fin-row-action"
                            onClick={() => {
                              if (charge.kind === 'checkout_drawer') {
                                setCheckoutComandaId(charge.comandaId);
                              } else if (charge.kind === 'receivable_drawer') {
                                setReceivableDrawer({
                                  comandaId: charge.comandaId,
                                  receivableIds: [charge.receivableId],
                                  selectedReceivableId: charge.receivableId,
                                });
                              } else if (charge.kind === 'navigate') {
                                navigate(charge.href);
                              }
                            }}
                            title={
                              charge.kind === 'receivable_drawer' || charge.kind === 'navigate'
                                ? 'Registrar pagamento'
                                : 'Receber'
                            }
                            aria-label={
                              charge.kind === 'receivable_drawer' || charge.kind === 'navigate'
                                ? 'Registrar pagamento'
                                : 'Receber'
                            }
                          >
                            <Coins size={14} strokeWidth={2} />
                          </button>
                        )}
                        <ChevronRight
                          className="hub-clientes__fin-row-chevron"
                          size={16}
                          strokeWidth={2}
                          aria-hidden
                        />
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {receivables.length > 0 ? (
              <section className="hub-clientes__fin-section">
                <h4 className="hub-clientes__fin-section-title">
                  Recebíveis
                  <span className="hub-clientes__fin-section-count">{Math.min(receivables.length, 20)}</span>
                </h4>
                <ul className="hub-clientes__fin-list">
                  {receivables.slice(0, 20).map((rv) => {
                    const href = resolveReceivableProfileHref(rv, { canFinancialRead });
                    const payable = isReceivablePayable(rv.status);
                    const canPay =
                      payable &&
                      canCreateReceivable &&
                      Boolean(rv.comanda_id) &&
                      Boolean(unitId);
                    const linkedComanda = rv.comanda_id
                      ? comandas.find((c) => String(c.id) === rv.comanda_id) ?? null
                      : null;
                    const title = formatReceivableListTitle(rv, linkedComanda);
                    const originLabel = formatComandaOriginLabel(rv.source_type);
                    const petsLabel = linkedComanda
                      ? formatComandaListPets(linkedComanda, pets)
                      : 'Tutor';
                    const rowMain = (
                      <>
                        <span className="hub-clientes__fin-row-title">{title}</span>
                        <span className="hub-clientes__fin-row-meta">
                          <span className="hub-clientes__fin-row-origin">{originLabel}</span>
                          <span aria-hidden> · </span>
                          <span>{petsLabel}</span>
                          <span aria-hidden> · </span>
                          <span>{formatDueDateShort(rv.due_date)}</span>
                        </span>
                      </>
                    );
                    return (
                      <li key={rv.id} className="hub-clientes__fin-row">
                        {href ? (
                          <button
                            type="button"
                            className="hub-clientes__fin-row-main"
                            onClick={() => navigate(href)}
                            title="Abrir no financeiro"
                          >
                            {rowMain}
                          </button>
                        ) : (
                          <div className="hub-clientes__fin-row-main">{rowMain}</div>
                        )}
                        <ReceivableDueBadge dueDate={rv.due_date} status={rv.status} showDate={false} />
                        <span className="hub-clientes__fin-row-amount">{formatBrl(rv.final_amount)}</span>
                        {canPay && rv.comanda_id ? (
                          <button
                            type="button"
                            className="hub-clientes__btn hub-clientes__btn--ghost hub-clientes__btn--sm hub-clientes__fin-row-action"
                            onClick={() =>
                              setReceivableDrawer({
                                comandaId: rv.comanda_id!,
                                receivableIds: [rv.id],
                                selectedReceivableId: rv.id,
                              })
                            }
                            title="Registrar pagamento"
                            aria-label="Registrar pagamento"
                          >
                            <Coins size={14} strokeWidth={2} />
                          </button>
                        ) : null}
                        {href ? (
                          <ChevronRight
                            className="hub-clientes__fin-row-chevron"
                            size={16}
                            strokeWidth={2}
                            aria-hidden
                          />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : openComandas.length === 0 && comandas.length === 0 ? (
              <p className="hub-clientes__muted hub-clientes__fin-empty">
                Nenhum lançamento financeiro encontrado para este tutor.
              </p>
            ) : null}

            <ChargeBundleHistorySection
              guardianId={guardian.id}
              guardianName={guardian.full_name}
              onChanged={() => void loadFinanceiro()}
            />
          </>
        )}
      </>
    );

    if (isPage) {
      return (
        <section className="hub-meu-perfil__panel">
          <header className="hub-meu-perfil__panel-head">
            <div>
              <h2 className="hub-meu-perfil__panel-title">Financeiro</h2>
              <p className="hub-meu-perfil__panel-sub">Comandas abertas e recebíveis do cliente.</p>
            </div>
          </header>
          {inner}
        </section>
      );
    }

    return <div style={{ padding: '0 4px' }}>{inner}</div>;
  };

  const tabs = (
    <HubTabs
      variant="detail"
      ariaLabel="Detalhe do cliente"
      activeId={tab}
      onTabChange={(id) => setTab(id as DetailTab)}
      items={[
        { id: 'resumo', label: 'Resumo' },
        { id: 'pets', label: `Pets (${pets.length})` },
        { id: 'historico', label: 'Histórico' },
        { id: 'financeiro', label: 'Financeiro' },
      ]}
    />
  );

  const tabContent = (
    <>
      {tab === 'resumo' && (isPage ? renderResumoPage() : renderResumoPanel())}
      {tab === 'pets' && renderPetsTab()}
      {tab === 'historico' && renderHistoricoTab()}
      {tab === 'financeiro' && renderFinanceiroTab()}
    </>
  );

  const financeDrawer =
    clinicId && unitId && checkoutComandaId ? (
      <ComandaCheckoutDrawer
        key={checkoutComandaId}
        open={!!checkoutComandaId}
        onClose={() => {
          setCheckoutComandaId(null);
          setCheckoutScheduleContext(null);
        }}
        clinicId={clinicId}
        unitId={unitId}
        comandaId={checkoutComandaId}
        packageSaleSchedule={checkoutScheduleContext}
        onSuccess={() => {
          setCheckoutComandaId(null);
          setCheckoutScheduleContext(null);
          void loadFinanceiro();
        }}
      />
    ) : null;

  const receivablePanel =
    receivableDrawer && clinicId ? (
      <HubComandaReceivableDrawer
        key={`${receivableDrawer.comandaId}-${receivableDrawer.selectedReceivableId}`}
        open
        onClose={() => setReceivableDrawer(null)}
        comandaId={receivableDrawer.comandaId}
        receivableIds={receivableDrawer.receivableIds}
        selectedReceivableId={receivableDrawer.selectedReceivableId}
        onSelectReceivable={(id) =>
          setReceivableDrawer((prev) => (prev ? { ...prev, selectedReceivableId: id } : prev))
        }
        onRefreshComanda={() => {
          void loadFinanceiro();
        }}
        highlightPayment
      />
    ) : null;

  const batchChargePanel = (
    <BatchChargeDrawer
      open={showBatchCharge}
      items={batchChargeItems}
      guardianName={guardian.full_name}
      onClose={() => setShowBatchCharge(false)}
      onDone={() => {
        void loadFinanceiro();
      }}
      onBundleCreated={(id) => navigate(`/hub/financeiro/cobranca-lote/${id}/pronto-para-envio`)}
    />
  );

  const sellPackagePanel = unitId ? (
    <SellPackageDrawer
      open={showSellPackage}
      unitId={unitId}
      initialGuardianId={guardian.id}
      initialPetId={singlePetId}
      lockGuardian
      onClose={() => setShowSellPackage(false)}
      onCheckout={(comandaId, intent, scheduleContext) => {
        setCheckoutComandaId(comandaId);
        setCheckoutScheduleContext(intent === 'checkout_and_schedule' ? scheduleContext : null);
        void loadFinanceiro();
      }}
    />
  ) : null;

  const quickActions = (
    <GuardianDetailQuickActions
      guardianId={guardian.id}
      phone={guardian.phone}
      email={guardian.email}
      onArchive={onArchive}
      canSellPackage={canCreateReceivable && Boolean(unitId)}
      onSellPackage={openSellPackage}
    />
  );

  const identityInner = (
    <>
      <div className="hub-client-profile__identity-top">
        <div className="hub-client-profile__avatar" aria-hidden>
          {profileInitials(guardian.full_name)}
        </div>
        <div className="hub-client-profile__identity-body">
          <div className="hub-client-profile__title-row">
            <h2 className="hub-client-profile__name">{guardian.full_name}</h2>
            <span
              className={`hub-clientes__pill ${
                !active
                  ? 'hub-clientes__pill--inactive'
                  : isCompany
                    ? 'hub-clientes__pill--company'
                    : 'hub-clientes__pill--active'
              }`}
            >
              {!active ? 'Inativo' : isCompany ? 'Empresa' : 'Ativo'}
            </span>
          </div>
          {identityMeta ? <p className="hub-client-profile__meta">{identityMeta}</p> : null}
          {guardian.phone ? (
            <a className="hub-client-profile__contact-line" href={`tel:${guardian.phone}`}>
              <Phone size={14} strokeWidth={2} aria-hidden />
              <span>{phoneDisplay}</span>
            </a>
          ) : null}
          {guardian.email ? (
            <a className="hub-client-profile__contact-line" href={`mailto:${guardian.email}`}>
              <Mail size={14} strokeWidth={2} aria-hidden />
              <span>{guardian.email}</span>
            </a>
          ) : null}
          {!guardian.phone && !guardian.email ? (
            <p className="hub-client-profile__contact-line hub-client-profile__contact-line--muted">
              Sem telefone ou e-mail cadastrado
            </p>
          ) : null}
        </div>
      </div>

      {identityChips.length > 0 ? (
        <ul className="hub-client-profile__chips">
          {identityChips.map((chip) => (
            <li key={chip.key} className="hub-client-profile__chip">
              {chip.label}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="hub-client-profile__actions">{quickActions}</div>

      <div className="hub-client-profile__foot">
        <div className="hub-client-profile__foot-row">
          <span className="hub-client-profile__foot-label">Cliente desde</span>
          <span className="hub-client-profile__foot-value">{since}</span>
        </div>
      </div>
    </>
  );

  if (isPage) {
    return (
      <>
        <div className="hub-meu-perfil hub-meu-perfil--client">
          <aside className="hub-meu-perfil__sidebar">
            <div className="hub-meu-perfil__card hub-client-profile__summary">{identityInner}</div>
          </aside>

          <div className="hub-meu-perfil__main">
            {tabs}
            {tabContent}
          </div>
        </div>
        {financeDrawer}
        {receivablePanel}
        {batchChargePanel}
        {sellPackagePanel}
      </>
    );
  }

  return (
    <div className="hub-client-detail">
      {!hideHeader ? (
        <div className="hub-clientes__panel-header">
          <div style={{ flex: 1 }} />
          <button type="button" className="hub-clientes__panel-close" aria-label="Fechar painel" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
      ) : null}

      <section className="hub-client-profile__identity" aria-label={`Identidade de ${guardian.full_name}`}>
        {identityInner}
      </section>

      {tabs}
      {tabContent}
      {financeDrawer}
      {receivablePanel}
      {batchChargePanel}
      {sellPackagePanel}

      {!hideFooter ? (
        <div className="hub-clientes__footer-btns">
          <div className="hub-clientes__btn-row">
            <button type="button" className="hub-clientes__btn hub-clientes__btn--outline" onClick={onStartEdit}>
              {isCompany ? 'Editar empresa' : 'Editar tutor'}
            </button>
            {!hideNewPageButton && (
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--ghost"
                onClick={onOpenInNewPage}
                title="Abrir o perfil completo"
              >
                <ExternalLink size={16} style={{ marginRight: 6, verticalAlign: 'middle' }} />
                Ver perfil completo
              </button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};
