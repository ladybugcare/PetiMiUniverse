import type { Request, Response } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { supabaseAdmin } from '../../config/supabase';
import {
  resolveAppliedSaleAmount,
  resolveServiceLinePricing,
  type PetPricingFields,
} from './hubPricingResolve';
import { quoteDiscountAmount } from './hubQuoteDiscount';
import { createAuditLog, extractRequestMetadata } from '../../utils/auditLog';
import { streamComandaPdf } from './hubComandaPdf';
import { streamComandaCupomPdf } from './hubComandaCupomPdf';
import { getOrCreateHubClinicSettings } from './hubClinicSettingsController';
import {
  assertPaymentMethodInList,
  hubPaymentMethodSchema,
  PaymentMethodNotAcceptedError,
} from './hubPaymentMethods';
import { aggregateCardFeeTotals, type CardFeeTotals } from './hubCardMachineFees';
import {
  comandaItemEventTitle,
  comandaItemUpdateBody,
  listComandaEvents,
  recordComandaItemAddedEvent,
  recordComandaItemRemovedEvent,
  recordComandaEvent,
  itemSnapshotFromRow,
} from './comandaEvents';
import {
  canHandoffExistingReceivables,
  collectReceivableNetSnapshotFlags,
  computeBalanceDueFromParts,
  computeConsumedHeaderDiscountForReceivables,
  floorConsumedHeaderDiscountForLegacyBackfill,
  formatHandoffResultForNotes,
  isAmbiguousLegacyHeaderDiscount,
  isSkippableLeavePendingHandoffCode,
  isSkippableLeavePendingHandoffError,
  openLinesHeaderDiscount,
  type HistoricalIntegrityFlag,
  type LeavePendingHandoffCode,
  type ReceivableHeaderDiscountSource,
} from './comandaFinanceHandoff';
import { recoverCheckoutAfterPartialFailure } from './hubCheckoutRollback.js';
import { assertFinancialWritesEnabled } from './hubFinancialWritePause.js';
import { resolvePublicCheckoutUrl } from './recebe/resolvePublicCheckoutUrl.js';
import { resolveClinicPublicBranding } from './resolveClinicPublicLogo.js';
import { buildPublicComandaResponse } from './publicComandaResponse.js';
export {
  isSkippableLeavePendingHandoffError,
  isSkippableLeavePendingHandoffCode,
  formatHandoffResultForNotes,
} from './comandaFinanceHandoff';
import { notifyHubCancellationPending } from './hubNotifyEvents';
import { isMissingPostgrestRelation } from '../../utils/supabaseSchemaErrors.js';
import {
  assertCaseInClinic,
  assertEncounterInClinic,
  assertGuardianInClinic,
  assertGuardianLinkedToPet,
  assertPetInClinic,
  assertUnitInClinic,
} from './hubTenantAsserts';
import { parseComandaDetailScope } from './comandaCheckoutDetailScope';
import {
  buildComandaItemsFromPackagePurchase,
  fulfillPackagePurchasesOnComandaCheckout,
  findEligiblePackageBalance,
  loadPackageWithItems,
  newPurchaseGroupId,
  redeemPackageBalancesOnCheckout,
  reversePackageRedemptionsForComanda,
  autoApplyEligiblePackagesToItems,
  pricingVariantsEqual,
  listActivePackageBalances,
} from './hubPackagesService';
import {
  findOpenComandaIdForOriginAliases,
  originAlreadyHasCharge,
} from './hubComandaOpenGuards';
import {
  createEncounterStockOut,
  validateLotStockForOut,
} from './hubInventoryStockUtils';
import { validateProductSalePricing } from './productSalePriceRules';
import {
  markHubAppointmentPaidFromReceivable,
  syncHubAppointmentPaidFromComanda,
  syncHubAppointmentPaidFromReceivable,
} from './appointmentPaidFromBilling';
import {
  CustomerCreditError,
  restoreCustomerCreditIfNeeded,
} from './hubCustomerCredit';
import {
  FinanceLedgerError,
  resolveComandaCancellationAtomic,
  updateSeriesInvoiceDiscountAtomic,
} from './hubFinanceLedger';
import {
  computeCanonicalPayloadHash,
  resolveIdempotencyKey,
} from './hubReceivableServiceLine';
import type { HubQuotePricingVariantInput } from './hubPricingResolve';
import {
  assertServiceLinesHaveExecutor,
  buildCommissionInsertFieldsForItems,
  snapshotToInsertFields,
} from './hubCommissionAccrual';
import { resolveStaffIdForUser } from './hubStaffResolve';
import { isAppointmentPendingPeriodicSeriesInvoice } from './hubSeriesBillingService';
import {
  CHARGEABLE_RECEIVABLE_STATUSES,
  isFinancialCancelWithoutReturn,
  receivableBillsComandaItem,
  isReissueCancel,
  receivableKeepsComandaChargeable,
  receivableListableOnComanda,
  receivableResidualCountsTowardBalance,
} from './hubReceivableCancelCoverage';
import {
  formatLeftoverChargeableHandoffNote,
  isOpenComandaPendingCaixaCount,
  resolveOrphanHandoffAction,
  shouldHealStaleEmptyZeroComanda,
} from './caixaPendingRules';
import {
  billComandaCheckoutAtomic,
  buildCheckoutStockOuts,
  type CheckoutBillGroup,
  type CheckoutBillLine,
} from './hubCheckoutBill';
import {
  applyCompetenceDateToReceivables,
  cashDispositionForPayments,
  persistComandaSaleDate,
  resolveSaleDateForActor,
  saleDateErrorPayload,
} from './hubSaleDateApply';
import { resolveSalePaymentPosting } from './hubSaleDatePolicy';

const uuidStr = z.string().uuid();

/** Mapa item_id → cost_amount do catálogo (para snapshot unit_cost_amount nas linhas de produto). */
async function loadInventoryCostByItemId(
  clinicId: string,
  items: Array<Record<string, unknown>>,
): Promise<Map<string, number>> {
  const ids = [
    ...new Set(
      items
        .filter((it) => String(it.item_kind ?? '') === 'product' && it.hub_inventory_item_id)
        .map((it) => it.hub_inventory_item_id as string),
    ),
  ];
  const map = new Map<string, number>();
  if (ids.length === 0) return map;
  const { data } = await supabaseAdmin
    .from('hub_inventory_items')
    .select('id, cost_amount')
    .eq('clinic_id', clinicId)
    .in('id', ids);
  for (const row of data ?? []) {
    if (row.cost_amount != null && Number.isFinite(Number(row.cost_amount))) {
      map.set(row.id as string, Number(row.cost_amount));
    }
  }
  return map;
}

function productUnitCostSnapshot(
  costByItem: Map<string, number>,
  item: Record<string, unknown>,
): number | null {
  if (String(item.item_kind ?? '') !== 'product') return null;
  const invId = item.hub_inventory_item_id as string | null;
  if (!invId) return null;
  const cost = costByItem.get(invId);
  return cost != null ? round2(cost) : null;
}

async function resolveComandaItemPricingVariant(item: Record<string, unknown>): Promise<HubQuotePricingVariantInput | null> {
  const originType = String(item.origin_type ?? '');
  const originId = item.origin_id as string | null;
  if (originType === 'appointment_service' && originId) {
    const { data: svc } = await supabaseAdmin
      .from('hub_appointment_services')
      .select('pricing_variant')
      .eq('id', originId)
      .maybeSingle();
    const raw = svc?.pricing_variant;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as HubQuotePricingVariantInput;
    }
  }
  return null;
}

import {
  canAddExtrasInContext,
  computeComandaEditScopes,
  editScopeErrorMessage,
  type ComandaEditContext,
  type ComandaEditScopes,
} from './comandaEditScopes';

export type { ComandaEditScopes } from './comandaEditScopes';

const comandaEditContextSchema = z.enum(['caixa', 'financeiro']).optional().default('caixa');

async function assertComandaEditAllowed(
  comandaId: string,
  clinicId: string,
  context: ComandaEditContext,
  opts?: { allowExtras?: boolean }
): Promise<{ extrasOnly: boolean }> {
  const { data: comandaRow, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!comandaRow) throw new Error('NOT_FOUND');

  const { balance_due } = await computeComandaBalancePayload(comandaId, clinicId);
  const operational_complete = await isOperationalCompleteForComanda(comandaRow as Record<string, unknown>);
  const scopes = computeComandaEditScopes(comandaRow as Record<string, unknown>, operational_complete, balance_due);
  if (!scopes[context]) {
    if (
      opts?.allowExtras &&
      canAddExtrasInContext(scopes, context, comandaRow.finance_handoff_at as string | null | undefined)
    ) {
      return { extrasOnly: true };
    }
    throw new Error(editScopeErrorMessage(scopes, context));
  }
  return { extrasOnly: false };
}

/**
 * Valida FKs efetivas da comanda antes de qualquer INSERT.
 * Em `manual`/`package` (IDs vindos do body), também valida tutor/pets/vínculo.
 * Em origens operacionais, valida unit/encounter/case persistidos (body ou resolução).
 */
async function assertComandaPersistedTenantFks(opts: {
  clinicId: string;
  originType: string;
  unitId: string | null | undefined;
  guardianId: string | null | undefined;
  petIds: Array<string | null | undefined>;
  encounterId: string | null | undefined;
  caseId: string | null | undefined;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const [unitOk, encounterOk, caseOk] = await Promise.all([
    assertUnitInClinic(opts.clinicId, opts.unitId),
    assertEncounterInClinic(opts.clinicId, opts.encounterId),
    assertCaseInClinic(opts.clinicId, opts.caseId),
  ]);
  if (!unitOk) return { ok: false, error: 'Unidade inválida' };
  if (!encounterOk) return { ok: false, error: 'Atendimento inválido' };
  if (!caseOk) return { ok: false, error: 'Caso clínico inválido' };

  const clientSuppliedIds = opts.originType === 'manual' || opts.originType === 'package';
  if (!clientSuppliedIds) {
    return { ok: true };
  }

  if (!(await assertGuardianInClinic(opts.clinicId, opts.guardianId))) {
    return { ok: false, error: 'Tutor inválido' };
  }

  const uniquePets = [
    ...new Set(opts.petIds.filter((id): id is string => typeof id === 'string' && id.length > 0)),
  ];
  for (const petId of uniquePets) {
    if (!(await assertPetInClinic(opts.clinicId, petId))) {
      return { ok: false, error: 'Pet inválido' };
    }
  }

  const guardianId = opts.guardianId ?? null;
  if (guardianId) {
    for (const petId of uniquePets) {
      if (!(await assertGuardianLinkedToPet(petId, guardianId))) {
        return { ok: false, error: 'Tutor inválido' };
      }
    }
  }

  return { ok: true };
}

function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

import {
  buildBoardingComandaLine,
  buildBoardingExtraLines,
  buildBoardingQuantityAdjustmentLine,
  isAppointmentLineReplacedByBoarding,
  type BoardingExtraInput,
} from './boardingBilling';
import { isBoardingStatusReadyForComanda } from './boardingOperational';
import { isGroomingServiceOperationallyDone } from './groomingStages';
import { classifyComandaOperationalComplete, isComandaOriginCancelled } from './comandaOperationalStatus';
import {
  dropAppointmentLinesReplacedByHospitalization,
  loadHospitalizationComandaItems,
  mergeHospitalizationItemsIntoSnapshot,
} from './hubHospitalizationBilling';
import {
  ambiguousUnlinkedClinicalIds,
  appointmentOriginIdsBlockedByInvoicedUnlinkedClinical,
  findAmbiguousUnlinkedGroups,
  resolveAdoptedAppointmentServiceIds,
} from './hubOperationalServiceIdentity';

async function loadServiceGroupByIds(
  serviceTypeIds: string[],
): Promise<Map<string, string | null | undefined>> {
  const ids = [...new Set(serviceTypeIds.filter(Boolean))];
  const map = new Map<string, string | null | undefined>();
  if (ids.length === 0) return map;
  const { data } = await supabaseAdmin
    .from('hub_service_types')
    .select('id, service_group')
    .in('id', ids);
  for (const row of data ?? []) {
    map.set(row.id as string, (row as { service_group?: string | null }).service_group);
  }
  return map;
}
import { comandaOriginSchema } from './hubComandaSchemas';

async function resolveClinicDefaultUnitId(clinicId: string): Promise<string | null> {
  const { data: main } = await supabaseAdmin
    .from('units')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('is_main', true)
    .limit(1)
    .maybeSingle();
  if (main?.id) return main.id as string;
  const { data: first } = await supabaseAdmin
    .from('units')
    .select('id')
    .eq('clinic_id', clinicId)
    .order('name', { ascending: true })
    .limit(1)
    .maybeSingle();
  return (first?.id as string) ?? null;
}

async function fetchActiveReceivableKeys(clinicId: string): Promise<Set<string>> {
  const { data, error } = await supabaseAdmin
    .from('hub_receivables')
    .select('source_type, source_id')
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .in('status', [...CHARGEABLE_RECEIVABLE_STATUSES]);
  if (error) throw new Error(error.message);
  const set = new Set<string>();
  for (const row of data ?? []) {
    set.add(`${row.source_type as string}:${row.source_id as string}`);
  }
  return set;
}

async function fetchOpenComandaOriginKeys(clinicId: string): Promise<Set<string>> {
  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('origin_type, origin_id')
    .eq('clinic_id', clinicId)
    .eq('status', 'aberta')
    .is('deleted_at', null)
    .not('origin_id', 'is', null);
  if (error) throw new Error(error.message);
  const set = new Set<string>();
  for (const row of data ?? []) {
    const oid = row.origin_id as string | null;
    if (oid) set.add(`${row.origin_type as string}:${oid}`);
  }
  const { expandAppointmentAliasKeys } = await import('./hubOriginAliasKeys');
  return expandAppointmentAliasKeys(clinicId, set);
}

/** Origens de comandas não canceladas que já têm recebível (source_type do recebível pode ser manual). */
async function fetchBilledComandaOriginKeys(clinicId: string): Promise<Set<string>> {
  const keys = new Set<string>();
  const { data: comandas, error: cErr } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, origin_type, origin_id, status')
    .eq('clinic_id', clinicId)
    .neq('status', 'cancelada')
    .is('deleted_at', null)
    .not('origin_id', 'is', null);
  if (cErr) throw new Error(cErr.message);
  if (!comandas?.length) return keys;

  const comandaIds = comandas.map((c) => c.id as string);
  const { data: receivables, error: rErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('comanda_id')
    .eq('clinic_id', clinicId)
    .in('comanda_id', comandaIds)
    .is('deleted_at', null)
    .in('status', [...CHARGEABLE_RECEIVABLE_STATUSES]);
  if (rErr) throw new Error(rErr.message);
  const billedComandaIds = new Set((receivables ?? []).map((r) => r.comanda_id as string).filter(Boolean));
  for (const c of comandas) {
    if (billedComandaIds.has(c.id as string) || String(c.status) === 'fechada') {
      keys.add(`${c.origin_type as string}:${c.origin_id as string}`);
    }
  }
  const { expandAppointmentAliasKeys } = await import('./hubOriginAliasKeys');
  return expandAppointmentAliasKeys(clinicId, keys);
}

/**
 * Entre as origens candidatas, quais já foram faturadas em outra comanda.
 * Evita varrer comandas/recebíveis da clínica inteira no open/sync/preview.
 */
async function fetchInvoicedComandaItemOriginKeys(
  clinicId: string,
  candidateKeys: Iterable<string>,
): Promise<Set<string>> {
  const wanted = new Set<string>();
  const originIds = new Set<string>();
  for (const key of candidateKeys) {
    const idx = key.indexOf(':');
    if (idx <= 0) continue;
    const originId = key.slice(idx + 1);
    if (!originId) continue;
    wanted.add(key);
    originIds.add(originId);
  }
  const keys = new Set<string>();
  if (!wanted.size || !originIds.size) return keys;

  const { data: items, error: itemsErr } = await supabaseAdmin
    .from('hub_comanda_items')
    .select('id, comanda_id, origin_type, origin_id')
    .eq('clinic_id', clinicId)
    .in('origin_id', [...originIds]);
  if (itemsErr) throw new Error(itemsErr.message);

  const matching = (items ?? []).filter((it) =>
    wanted.has(`${it.origin_type as string}:${it.origin_id as string}`),
  );
  if (!matching.length) return keys;

  const comandaIds = [...new Set(matching.map((it) => it.comanda_id as string).filter(Boolean))];
  const itemIds = matching.map((it) => it.id as string).filter(Boolean);

  const [{ data: comandas, error: cErr }, { data: lines, error: lineErr }] = await Promise.all([
    comandaIds.length
      ? supabaseAdmin
          .from('hub_comandas')
          .select('id, status')
          .eq('clinic_id', clinicId)
          .in('id', comandaIds)
          .is('deleted_at', null)
      : Promise.resolve({ data: [] as Array<{ id: string; status: string }>, error: null }),
    itemIds.length
      ? supabaseAdmin
          .from('hub_receivable_lines')
          .select('comanda_item_id, receivable_id')
          .in('comanda_item_id', itemIds)
          .not('comanda_item_id', 'is', null)
      : Promise.resolve({ data: [] as Array<{ comanda_item_id: string; receivable_id: string }>, error: null }),
  ]);
  if (cErr) throw new Error(cErr.message);
  if (lineErr) throw new Error(lineErr.message);

  const closedComandaIds = new Set(
    (comandas ?? [])
      .filter((c) => String(c.status) === 'fechada')
      .map((c) => c.id as string),
  );
  for (const it of matching) {
    if (closedComandaIds.has(it.comanda_id as string)) {
      keys.add(`${it.origin_type as string}:${it.origin_id as string}`);
    }
  }

  const recIds = [...new Set((lines ?? []).map((l) => l.receivable_id as string).filter(Boolean))];
  if (!recIds.length) return keys;

  const { data: receivables, error: rErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id')
    .eq('clinic_id', clinicId)
    .in('id', recIds)
    .is('deleted_at', null)
    .neq('status', 'cancelled');
  if (rErr) throw new Error(rErr.message);
  const activeRecIds = new Set((receivables ?? []).map((r) => r.id as string));
  const invoicedItemIds = new Set(
    (lines ?? [])
      .filter((l) => activeRecIds.has(l.receivable_id as string))
      .map((l) => l.comanda_item_id as string),
  );
  for (const it of matching) {
    if (invoicedItemIds.has(it.id as string)) {
      keys.add(`${it.origin_type as string}:${it.origin_id as string}`);
    }
  }
  return keys;
}

async function findOpenComandaIdByOrigin(
  clinicId: string,
  originType: string,
  originId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('origin_type', originType)
    .eq('origin_id', originId)
    .eq('status', 'aberta')
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.id as string) ?? null;
}

async function findOpenComandaIdByOriginIds(
  clinicId: string,
  originType: string,
  originIds: string[],
): Promise<string | null> {
  if (!originIds.length) return null;
  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, origin_id')
    .eq('clinic_id', clinicId)
    .eq('origin_type', originType)
    .eq('status', 'aberta')
    .is('deleted_at', null)
    .in('origin_id', originIds);
  if (error) throw new Error(error.message);
  const byOrigin = new Map((data ?? []).map((row) => [row.origin_id as string, row.id as string]));
  for (const originId of originIds) {
    const id = byOrigin.get(originId);
    if (id) return id;
  }
  return null;
}

async function findOpenEncounterComandaIdForAppointment(
  clinicId: string,
  appointmentId: string
): Promise<string | null> {
  const { data: encs } = await supabaseAdmin
    .from('hub_encounters')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('hub_appointment_id', appointmentId)
    .is('deleted_at', null)
    .neq('status', 'cancelled')
    .order('created_at', { ascending: false });
  return findOpenComandaIdByOriginIds(
    clinicId,
    'encounter',
    (encs ?? []).map((enc) => enc.id as string).filter(Boolean),
  );
}

async function findOpenGroomingComandaIdForAppointment(
  clinicId: string,
  appointmentId: string
): Promise<string | null> {
  const { data: sessions } = await supabaseAdmin
    .from('hub_grooming_sessions')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('hub_appointment_id', appointmentId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false });
  return findOpenComandaIdByOriginIds(
    clinicId,
    'grooming_session',
    (sessions ?? []).map((sess) => sess.id as string).filter(Boolean),
  );
}

/** Reutiliza comanda aberta do agendamento ao abrir checkout pela sessão B&T ou pelo encounter. */
async function resolveExistingOpenComandaIdForOpen(
  clinicId: string,
  originType: string,
  originId: string
): Promise<string | null> {
  if (originType === 'grooming_session') {
    const bySess = await findOpenComandaIdByOrigin(clinicId, 'grooming_session', originId);
    if (bySess) return bySess;
    const { data: session } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('hub_appointment_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    const apptId = (session?.hub_appointment_id as string | null) ?? null;
    if (apptId) {
      const byAppt = await findOpenComandaIdByOrigin(clinicId, 'appointment', apptId);
      if (byAppt) return byAppt;
    }
  }
  if (originType === 'encounter') {
    const { data: enc } = await supabaseAdmin
      .from('hub_encounters')
      .select('hub_appointment_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    const apptId = (enc?.hub_appointment_id as string | null) ?? null;
    if (apptId) {
      const byAppt = await findOpenComandaIdByOrigin(clinicId, 'appointment', apptId);
      if (byAppt) return byAppt;
    }
    const byEnc = await findOpenComandaIdByOrigin(clinicId, 'encounter', originId);
    if (byEnc) return byEnc;
  }
  if (originType === 'appointment') {
    const [byAppt, byGroom, boardingId, byEnc] = await Promise.all([
      findOpenComandaIdByOrigin(clinicId, 'appointment', originId),
      findOpenGroomingComandaIdForAppointment(clinicId, originId),
      findAnyBoardingReservationForAppointment(clinicId, originId),
      findOpenEncounterComandaIdForAppointment(clinicId, originId),
    ]);
    if (byAppt) return byAppt;
    if (byGroom) return byGroom;
    if (boardingId) {
      const byBoard = await findOpenComandaIdByOrigin(clinicId, 'boarding_reservation', boardingId);
      if (byBoard) return byBoard;
    }
    return byEnc;
  }
  if (originType === 'boarding_reservation') {
    const byBoard = await findOpenComandaIdByOrigin(clinicId, 'boarding_reservation', originId);
    if (byBoard) return byBoard;
    const { data: rsv } = await supabaseAdmin
      .from('hub_boarding_reservations')
      .select('hub_appointment_id')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    const apptId = (rsv?.hub_appointment_id as string | null) ?? null;
    if (apptId) {
      const byAppt = await findOpenComandaIdByOrigin(clinicId, 'appointment', apptId);
      if (byAppt) return byAppt;
    }
    return null;
  }
  return findOpenComandaIdByOrigin(clinicId, originType, originId);
}

async function findLatestClosedGroomingSessionIdForAppointment(
  clinicId: string,
  appointmentId: string
): Promise<string | null> {
  // Pronto/entregue já são faturáveis; closed permanece no fim da fila de preferência.
  const { data, error } = await supabaseAdmin
    .from('hub_grooming_sessions')
    .select('id, grooming_stage, ready_at, delivered_at, closed_at')
    .eq('clinic_id', clinicId)
    .eq('hub_appointment_id', appointmentId)
    .in('grooming_stage', ['ready', 'delivered', 'closed'])
    .is('deleted_at', null)
    .order('closed_at', { ascending: false, nullsFirst: false })
    .limit(10);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Array<{
    id: string;
    grooming_stage?: string | null;
    ready_at?: string | null;
    delivered_at?: string | null;
    closed_at?: string | null;
  }>;
  const scored = rows
    .filter((r) => isGroomingServiceOperationallyDone(String(r.grooming_stage ?? '')))
    .map((r) => ({
      id: r.id,
      at: r.closed_at ?? r.delivered_at ?? r.ready_at ?? '',
    }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return scored[0]?.id ?? null;
}

async function findLatestCompletedEncounterIdForAppointment(
  clinicId: string,
  appointmentId: string
): Promise<string | null> {
  return findLatestEncounterIdForAppointment(clinicId, appointmentId, { completedOnly: true });
}

async function findPreferredEncounterForAppointment(
  clinicId: string,
  appointmentId: string,
): Promise<{ id: string; completed: boolean; hub_case_id: string | null } | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_encounters')
    .select('id, status, completed_at, created_at, hub_case_id')
    .eq('clinic_id', clinicId)
    .eq('hub_appointment_id', appointmentId)
    .is('deleted_at', null)
    .neq('status', 'cancelled');
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const completed = rows
    .filter((row) => String(row.status) === 'completed')
    .sort((a, b) => String(b.completed_at ?? '').localeCompare(String(a.completed_at ?? '')));
  if (completed[0]?.id) {
    return {
      id: completed[0].id as string,
      completed: true,
      hub_case_id: (completed[0].hub_case_id as string | null) ?? null,
    };
  }
  const open = rows
    .filter((row) => String(row.status) !== 'completed')
    .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
  if (open[0]?.id) {
    return {
      id: open[0].id as string,
      completed: false,
      hub_case_id: (open[0].hub_case_id as string | null) ?? null,
    };
  }
  return null;
}

async function findLatestEncounterIdForAppointment(
  clinicId: string,
  appointmentId: string,
  opts?: { completedOnly?: boolean; anyOpen?: boolean },
): Promise<string | null> {
  let q = supabaseAdmin
    .from('hub_encounters')
    .select('id, status, completed_at, created_at')
    .eq('clinic_id', clinicId)
    .eq('hub_appointment_id', appointmentId)
    .is('deleted_at', null)
    .neq('status', 'cancelled');
  if (opts?.completedOnly) {
    q = q.eq('status', 'completed').order('completed_at', { ascending: false, nullsFirst: false });
  } else if (opts?.anyOpen) {
    q = q.neq('status', 'completed').order('created_at', { ascending: false });
  } else {
    q = q.order('created_at', { ascending: false });
  }
  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.id as string) ?? null;
}

/** Reserva de hotel/creche cobrável ligada ao agendamento (ativa ou já com check-out). */
async function findBillableBoardingReservationForAppointment(
  clinicId: string,
  appointmentId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_boarding_reservations')
    .select('id, status, checked_out_at, created_at')
    .eq('clinic_id', clinicId)
    .eq('hub_appointment_id', appointmentId)
    .is('deleted_at', null)
    .not('status', 'in', '("cancelled","no_show")')
    .order('checked_out_at', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data?.id) return null;
  const st = String(data.status ?? '');
  if (!isBoardingStatusReadyForComanda(st, { allowIncomplete: true })) return null;
  return data.id as string;
}

async function findAnyBoardingReservationForAppointment(
  clinicId: string,
  appointmentId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_boarding_reservations')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('hub_appointment_id', appointmentId)
    .is('deleted_at', null)
    .not('status', 'in', '("cancelled")')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.id as string) ?? null;
}

async function appendGroomingExtrasToAppointmentSnapshot(
  clinicId: string,
  appointmentId: string,
  base: {
    items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
    subtotal: number;
    unit_id: string | null;
    guardian_id: string;
    pet_id: string | null;
  }
) {
  const closedSess = await findLatestClosedGroomingSessionIdForAppointment(clinicId, appointmentId);
  if (!closedSess) return base;
  const extras = await sumGroomingExtrasForComanda(closedSess, clinicId, base.pet_id);
  return {
    ...base,
    items: [...base.items, ...extras.items],
    subtotal: round2(base.subtotal + extras.subtotal),
  };
}

async function isOperationalCompleteForComanda(comanda: Record<string, unknown>): Promise<boolean> {
  const originType = String(comanda.origin_type ?? '');
  const originId = comanda.origin_id as string | null;
  const clinicId = comanda.clinic_id as string;
  if (!originId) return true;
  if (originType === 'quote' || originType === 'manual' || originType === 'package') return true;
  if (originType === 'appointment') {
    // Encounter clínico aberto → serviço em andamento (mesmo se a agenda já estiver "paid" por cobrança antecipada).
    const [openEncId, apptRes] = await Promise.all([
      findLatestEncounterIdForAppointment(clinicId, originId, { anyOpen: true }),
      supabaseAdmin
        .from('hub_appointments')
        .select('status')
        .eq('id', originId)
        .eq('clinic_id', clinicId)
        .maybeSingle(),
    ]);
    return classifyComandaOperationalComplete({
      originType,
      originId,
      appointmentStatus: (apptRes.data?.status as string | null) ?? null,
      hasOpenEncounter: Boolean(openEncId),
    });
  }
  if (originType === 'grooming_session') {
    const { data: s } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('grooming_stage')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    return classifyComandaOperationalComplete({
      originType,
      originId,
      groomingStage: (s?.grooming_stage as string | null) ?? null,
    });
  }
  if (originType === 'encounter') {
    const { data: e } = await supabaseAdmin
      .from('hub_encounters')
      .select('status')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    return classifyComandaOperationalComplete({
      originType,
      originId,
      encounterStatus: (e?.status as string | null) ?? null,
    });
  }
  if (originType === 'boarding_reservation') {
    const { data: r } = await supabaseAdmin
      .from('hub_boarding_reservations')
      .select('status')
      .eq('id', originId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    return classifyComandaOperationalComplete({
      originType,
      originId,
      boardingStatus: (r?.status as string | null) ?? null,
    });
  }
  return true;
}

async function listReceivableIdsForComandaPayments(
  comandaId: string,
  clinicId: string,
): Promise<string[]> {
  const { data: recs, error: rErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id')
    .eq('comanda_id', comandaId)
    .eq('clinic_id', clinicId)
    .neq('status', 'cancelled');
  if (rErr) throw new Error(rErr.message);
  return (recs ?? []).map((r) => r.id as string);
}

async function listPostedPaymentsForComandaReceivables(
  comandaId: string,
  clinicId: string,
  selectCols: string,
): Promise<Record<string, unknown>[]> {
  const ids = await listReceivableIdsForComandaPayments(comandaId, clinicId);
  if (ids.length === 0) return [];
  const { data: pays, error: pErr } = await supabaseAdmin
    .from('hub_payments')
    .select(selectCols)
    .in('receivable_id', ids)
    .eq('status', 'posted');
  if (pErr) throw new Error(pErr.message);
  return (pays ?? []) as unknown as Record<string, unknown>[];
}

/** Pagamentos da timeline da comanda (um evento por lançamento; posted + reversed). */
async function listTimelinePaymentsForComanda(
  comandaId: string,
  clinicId: string,
): Promise<
  Array<{
    id: string;
    amount: number;
    payment_method: string;
    status: string;
    payment_date: string;
  }>
> {
  const ids = await listReceivableIdsForComandaPayments(comandaId, clinicId);
  if (ids.length === 0) return [];
  const { data: pays, error: pErr } = await supabaseAdmin
    .from('hub_payments')
    .select('id, amount, payment_method, status, payment_date, effective_payment_date, created_at')
    .in('receivable_id', ids)
    .in('status', ['posted', 'reversed'])
    .order('created_at', { ascending: true });
  if (pErr) throw new Error(pErr.message);
  return (pays ?? []).map((row) => {
    const at =
      String(row.effective_payment_date ?? '') ||
      String(row.payment_date ?? '') ||
      String(row.created_at ?? '');
    return {
      id: String(row.id),
      amount: round2(Number(row.amount ?? 0)),
      payment_method: String(row.payment_method ?? ''),
      status: String(row.status ?? ''),
      payment_date: at,
    };
  });
}

async function sumPaymentsForComandaReceivables(comandaId: string, clinicId: string): Promise<number> {
  const pays = await listPostedPaymentsForComandaReceivables(comandaId, clinicId, 'amount');
  return round2(pays.reduce((s, row) => s + Number(row.amount ?? 0), 0));
}

const EMPTY_CARD_FEE_TOTALS: CardFeeTotals = {
  card_gross_total: 0,
  card_fee_total: 0,
  card_net_total: 0,
  card_without_fee_gross_total: 0,
};

/** Totais de taxa da maquininha na comanda (somente pagamentos posted). */
async function computeComandaCardFeeTotals(
  comandaId: string,
  clinicId: string,
): Promise<CardFeeTotals> {
  const pays = await listPostedPaymentsForComandaReceivables(
    comandaId,
    clinicId,
    'amount, payment_method, card_fee_amount, net_amount',
  );
  return aggregateCardFeeTotals(
    pays.map((row) => ({
      payment_method: String(row.payment_method ?? ''),
      amount: Number(row.amount ?? 0),
      card_fee_amount:
        row.card_fee_amount == null || !Number.isFinite(Number(row.card_fee_amount))
          ? null
          : Number(row.card_fee_amount),
      net_amount:
        row.net_amount == null || !Number.isFinite(Number(row.net_amount))
          ? null
          : Number(row.net_amount),
    })),
  );
}

/** Saldo em linhas ainda não faturadas (líquidas do desconto de cabeçalho) + resíduo dos recebíveis. */
async function loadConsumedHeaderDiscountForComanda(
  comandaId: string,
  clinicId: string,
  prefetchedRecs?: Array<Record<string, unknown>> | null,
  opts?: { headerDiscount?: number; invoicedLinesTotal?: number },
): Promise<number> {
  let recs = prefetchedRecs ?? null;
  if (!recs) {
    const primary = await supabaseAdmin
      .from('hub_receivables')
      .select(
        'id, original_amount, final_amount, net_amount_at_sale, status, returned_amount, cancel_rebill, parent_receivable_id, header_discount_applied',
      )
      .eq('comanda_id', comandaId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null);
    if (primary.error) {
      const legacy = await supabaseAdmin
        .from('hub_receivables')
        .select('id, original_amount, final_amount, net_amount_at_sale, status, returned_amount')
        .eq('comanda_id', comandaId)
        .eq('clinic_id', clinicId);
      if (legacy.error) return 0;
      recs = (legacy.data ?? []) as Array<Record<string, unknown>>;
    } else {
      recs = (primary.data ?? []) as Array<Record<string, unknown>>;
    }
  }
  const activeIds = recs
    .filter((r) => !(String(r.status ?? '') === 'cancelled' && Number(r.returned_amount ?? 0) <= 0.009))
    .map((r) => String(r.id))
    .filter(Boolean);

  const manualAdjMap = new Map<string, number>();
  if (activeIds.length > 0) {
    const { data: adjs } = await supabaseAdmin
      .from('hub_financial_adjustments')
      .select('receivable_id, adjustment_type, amount')
      .in('receivable_id', activeIds)
      .in('adjustment_type', ['discount', 'credit', 'manual_adjustment']);
    for (const a of adjs ?? []) {
      const rid = String(a.receivable_id ?? '');
      if (!rid) continue;
      manualAdjMap.set(rid, round2((manualAdjMap.get(rid) ?? 0) + Number(a.amount ?? 0)));
    }
  }

  const derived = computeConsumedHeaderDiscountForReceivables(
    recs as ReceivableHeaderDiscountSource[],
    manualAdjMap,
  );
  return floorConsumedHeaderDiscountForLegacyBackfill({
    consumedFromReceivables: derived,
    headerDiscount: Number(opts?.headerDiscount ?? 0),
    receivables: recs as ReceivableHeaderDiscountSource[],
    invoicedLinesTotal: Number(opts?.invoicedLinesTotal ?? 0),
  });
}

type ComandaBalancePreload = {
  total_amount?: unknown;
  discount_amount?: unknown;
  items?: Array<{ id?: unknown; line_total?: unknown }>;
  lineRows?: Array<{ comanda_item_id?: unknown; receivable_id?: unknown }> | null;
};

async function computeComandaBalancePayload(
  comandaId: string,
  clinicId: string,
  preloaded?: ComandaBalancePreload,
): Promise<{
  paid_total: number;
  balance_due: number;
  total_amount: number;
  /** Soma dos líquidos vigentes dos recebíveis ativos (após devoluções). */
  net_total: number;
  returned_amount: number;
  posted_total: number;
  line_refunds_total: number;
}> {
  const [comandaRes, itemsRes, linesRes] = await Promise.all([
    preloaded && ('total_amount' in preloaded || 'discount_amount' in preloaded)
      ? Promise.resolve({
          data: {
            total_amount: preloaded.total_amount,
            discount_amount: preloaded.discount_amount,
          },
          error: null,
        })
      : supabaseAdmin
          .from('hub_comandas')
          .select('total_amount, discount_amount')
          .eq('id', comandaId)
          .eq('clinic_id', clinicId)
          .maybeSingle(),
    preloaded?.items
      ? Promise.resolve({ data: preloaded.items, error: null })
      : supabaseAdmin
          .from('hub_comanda_items')
          .select('id, line_total')
          .eq('comanda_id', comandaId)
          .order('sort_order', { ascending: true }),
    preloaded && 'lineRows' in preloaded
      ? Promise.resolve({ data: preloaded.lineRows ?? [], error: null })
      : supabaseAdmin
          .from('hub_receivable_lines')
          .select('comanda_item_id, receivable_id')
          .eq('comanda_id', comandaId)
          .not('comanda_item_id', 'is', null),
  ]);
  if (comandaRes.error) throw new Error(comandaRes.error.message);
  if (itemsRes.error) throw new Error(itemsRes.error.message);
  const comandaRow = comandaRes.data;
  const items = itemsRes.data;
  const lineRows = linesRes.data;
  const totalAmount = Number(comandaRow?.total_amount ?? 0);
  const headerDiscount = Number(comandaRow?.discount_amount ?? 0);

  const recIds = [...new Set((lineRows ?? []).map((r) => r.receivable_id as string).filter(Boolean))];
  /** Recebível “conta” para faturamento de itens (não reabre linha na comanda). */
  let billsItemByRecId = new Map<string, boolean>();
  /** Recebível listável na ficha financeira (exclui cancelamento puro sem devolução). */
  let listableRecById = new Map<string, boolean>();

  const loadCoverageRows = async () => {
    if (!recIds.length) return [] as Array<Record<string, unknown>>;
    const { data: recs, error: covErr } = await supabaseAdmin
      .from('hub_receivables')
      .select('id, status, returned_amount, cancel_rebill')
      .in('id', recIds);
    const coverageRows =
      covErr && String(covErr.message || '').includes('cancel_rebill')
        ? (
            await supabaseAdmin
              .from('hub_receivables')
              .select('id, status, returned_amount')
              .in('id', recIds)
          ).data
        : recs;
    return (coverageRows ?? []) as Array<Record<string, unknown>>;
  };

  const loadComandaReceivables = async (): Promise<Array<Record<string, unknown>>> => {
    const primary = await supabaseAdmin
      .from('hub_receivables')
      .select(
        'id, original_amount, final_amount, net_amount_at_sale, status, returned_amount, cancel_rebill, parent_receivable_id, header_discount_applied',
      )
      .eq('comanda_id', comandaId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null);
    if (
      primary.error &&
      (String(primary.error.message || '').includes('cancel_rebill') ||
        String(primary.error.message || '').includes('header_discount_applied') ||
        String(primary.error.message || '').includes('parent_receivable_id'))
    ) {
      const legacy = await supabaseAdmin
        .from('hub_receivables')
        .select('id, original_amount, final_amount, net_amount_at_sale, status, returned_amount')
        .eq('comanda_id', comandaId)
        .eq('clinic_id', clinicId);
      if (legacy.error) throw new Error(legacy.error.message);
      return (legacy.data ?? []) as Array<Record<string, unknown>>;
    }
    if (primary.error) throw new Error(primary.error.message);
    return (primary.data ?? []) as Array<Record<string, unknown>>;
  };

  const [coverageRows, recs] = await Promise.all([loadCoverageRows(), loadComandaReceivables()]);
  for (const r of coverageRows) {
    const id = r.id as string;
    // reissue (legado/cancel_rebill≠false) reabre itens; void_sale mantém cobertos.
    billsItemByRecId.set(id, receivableBillsComandaItem(r));
    listableRecById.set(id, receivableListableOnComanda(r));
  }

  const invoicedItemIds = new Set<string>();
  for (const row of lineRows ?? []) {
    const cid = row.comanda_item_id as string;
    const rid = row.receivable_id as string;
    if (cid && billsItemByRecId.get(rid)) invoicedItemIds.add(cid);
  }

  const allItems = (items ?? []) as Array<{ id: string; line_total?: unknown }>;
  const openItemIds = allItems.map((it) => it.id).filter((id) => !invoicedItemIds.has(id));
  const openSet = new Set(openItemIds);
  const openLinesTotal = round2(
    allItems.filter((it) => openSet.has(it.id)).reduce((s, it) => s + Number(it.line_total ?? 0), 0)
  );
  const allLinesTotal = round2(allItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0));

  let receivableResidual = 0;
  let netTotal = 0;
  let returnedTotal = 0;
  let lineRefundsTotal = 0;
  let paidNetTotal = 0;
  const manualNonReturnAdjByRec = new Map<string, number>();

  const recIdsForBalance = (recs ?? []).map((r) => String(r.id ?? '')).filter(Boolean);
  const paysByRec = new Map<string, Array<{ amount?: unknown }>>();
  const adjsByRec = new Map<string, Array<Record<string, unknown>>>();
  if (recIdsForBalance.length) {
    const [{ data: pays }, { data: allAdjs }] = await Promise.all([
      supabaseAdmin
        .from('hub_payments')
        .select('receivable_id, amount')
        .in('receivable_id', recIdsForBalance)
        .eq('status', 'posted'),
      supabaseAdmin
        .from('hub_financial_adjustments')
        .select('receivable_id, amount, payment_id, adjustment_type')
        .in('receivable_id', recIdsForBalance),
    ]);
    for (const row of pays ?? []) {
      const rid = String(row.receivable_id ?? '');
      if (!rid) continue;
      const list = paysByRec.get(rid) ?? [];
      list.push(row);
      paysByRec.set(rid, list);
    }
    for (const row of (allAdjs ?? []) as Array<Record<string, unknown>>) {
      const rid = String(row.receivable_id ?? '');
      if (!rid) continue;
      const list = adjsByRec.get(rid) ?? [];
      list.push(row);
      adjsByRec.set(rid, list);
    }
  }

  for (const r of recs ?? []) {
    const rid = r.id as string;
    const returnedAmt = Number(r.returned_amount ?? 0);
    // Cancelamento sem devolução (void ou reissue) não entra no líquido vigente.
    if (isFinancialCancelWithoutReturn(r)) continue;

    const fa = Number(r.final_amount ?? 0);
    netTotal = round2(netTotal + fa);
    returnedTotal = round2(returnedTotal + returnedAmt);

    const pays = paysByRec.get(rid) ?? [];
    const allAdjs = adjsByRec.get(rid) ?? [];
    const postedRec = round2(pays.reduce((a, row) => a + Number(row.amount ?? 0), 0));
    const lineRefundsRec = round2(
      allAdjs
        .filter((row) => String(row.adjustment_type ?? '') === 'refund' && row.payment_id == null)
        .reduce((a, row) => a + Number(row.amount ?? 0), 0),
    );
    const manualNonReturnRec = round2(
      allAdjs
        .filter((row) =>
          ['discount', 'credit', 'manual_adjustment'].includes(String(row.adjustment_type ?? '')),
        )
        .reduce((a, row) => a + Number(row.amount ?? 0), 0),
    );
    if (manualNonReturnRec > 0) manualNonReturnAdjByRec.set(rid, manualNonReturnRec);

    lineRefundsTotal = round2(lineRefundsTotal + lineRefundsRec);
    const netPaidRec = round2(Math.max(0, postedRec - lineRefundsRec));
    paidNetTotal = round2(paidNetTotal + netPaidRec);
    // refunded: episódio financeiro encerrado — sem residual a cobrar.
    if (receivableResidualCountsTowardBalance(r)) {
      receivableResidual += round2(Math.max(0, fa - netPaidRec));
    }
  }

  const consumedHeaderDiscount = floorConsumedHeaderDiscountForLegacyBackfill({
    consumedFromReceivables: computeConsumedHeaderDiscountForReceivables(
      (recs ?? []) as ReceivableHeaderDiscountSource[],
      manualNonReturnAdjByRec,
    ),
    headerDiscount,
    receivables: (recs ?? []) as ReceivableHeaderDiscountSource[],
    invoicedLinesTotal: round2(Math.max(0, allLinesTotal - openLinesTotal)),
  });

  // Itens ainda não faturados entram no líquido vigente da comanda (usando apenas
  // o desconto de cabeçalho ainda não consumido — sem desconto fantasma após reabertura).
  const openHeaderDisc = openLinesHeaderDiscount({
    openLinesTotal,
    allLinesTotal,
    headerDiscount,
    openItemsCount: openItemIds.length,
    allItemsCount: allItems.length,
    consumedHeaderDiscount,
  });
  netTotal = round2(netTotal + Math.max(0, openLinesTotal - openHeaderDisc));

  const balance_due = computeBalanceDueFromParts({
    openLinesTotal,
    allLinesTotal,
    headerDiscount,
    openItemsCount: openItemIds.length,
    allItemsCount: allItems.length,
    receivableResidual,
    consumedHeaderDiscount,
  });
  let postedGross = 0;
  for (const pays of paysByRec.values()) {
    postedGross = round2(postedGross + pays.reduce((s, row) => s + Number(row.amount ?? 0), 0));
  }
  return {
    /** Pago líquido efetivo (posted − refunds de linha). */
    paid_total: paidNetTotal,
    balance_due,
    /** Bruto original da comanda (linhas históricas preservadas). */
    total_amount: totalAmount,
    net_total: netTotal,
    returned_amount: returnedTotal,
    posted_total: postedGross,
    line_refunds_total: lineRefundsTotal,
  };
}

/** Preenche finance_handoff_at sem criar recebíveis (ex.: saldo restante após pagamento parcial). */
async function applyFinanceHandoffOnly(
  comandaId: string,
  clinicId: string,
  detail: Pick<ComandaHandoffSnapshot, 'comanda' | 'active_receivable_ids' | 'open_item_ids' | 'balance_due'>,
  dueDate?: string | null
): Promise<string[]> {
  const comanda = detail.comanda as Record<string, unknown>;
  const activeRecIds = detail.active_receivable_ids as string[];

  if (comanda.finance_handoff_at) {
    return activeRecIds;
  }

  if (!canHandoffExistingReceivables(detail)) {
    throw new Error('HANDOFF_NOT_APPLICABLE');
  }

  const { error: updErr } = await supabaseAdmin
    .from('hub_comandas')
    .update({ finance_handoff_at: new Date().toISOString() })
    .eq('id', comandaId)
    .eq('clinic_id', clinicId);
  if (updErr) throw new Error(updErr.message);

  if (dueDate) {
    await supabaseAdmin
      .from('hub_receivables')
      .update({ due_date: dueDate })
      .in('id', activeRecIds)
      .eq('clinic_id', clinicId)
      .in('status', ['pending', 'partially_paid']);
  }

  return activeRecIds;
}

/** Atualiza financial_status pelo saldo real — inclusive comanda fechada (não reabre). */
export async function refreshComandaFinancialStatus(
  comandaId: string,
  clinicId: string,
  comandaRow: Record<string, unknown>
): Promise<void> {
  const total = Number(comandaRow.total_amount ?? 0);
  const { balance_due } = await computeComandaBalancePayload(comandaId, clinicId);
  const opDone = await isOperationalCompleteForComanda(comandaRow);
  let financial: 'open' | 'awaiting_balance' | 'balanced' = 'open';
  if (balance_due > 0.02) financial = 'awaiting_balance';
  else if (balance_due <= 0.02 && total > 0) financial = opDone ? 'balanced' : 'awaiting_balance';
  else financial = opDone ? 'balanced' : 'open';
  await supabaseAdmin.from('hub_comandas').update({ financial_status: financial }).eq('id', comandaId).eq('clinic_id', clinicId);
}

/**
 * Após reembolso/void total: se não restar recebível cobrável, anula a comanda
 * (evita fantasma em “Pendentes de dias anteriores” no caixa).
 * Não usa `receivableListableOnComanda` — `refunded` é listável na ficha, mas não mantém cobrança.
 */
export async function tryVoidComandaAfterSaleFinanciallyEnded(opts: {
  clinicId: string;
  comandaId: string | null | undefined;
  reason: string;
}): Promise<{ comanda_status: string | null }> {
  const comandaId = opts.comandaId;
  if (!comandaId) return { comanda_status: null };

  const { data: comandaRow } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', comandaId)
    .eq('clinic_id', opts.clinicId)
    .maybeSingle();
  if (!comandaRow) return { comanda_status: null };

  const currentStatus = String(comandaRow.status ?? '');
  if (currentStatus === 'cancelada') {
    await refreshComandaFinancialStatus(comandaId, opts.clinicId, comandaRow as Record<string, unknown>);
    return { comanda_status: 'cancelada' };
  }

  let siblings: Array<Record<string, unknown>> = [];
  {
    const primary = await supabaseAdmin
      .from('hub_receivables')
      .select('id, status, returned_amount, cancel_rebill')
      .eq('comanda_id', comandaId)
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null);
    if (primary.error && String(primary.error.message || '').includes('cancel_rebill')) {
      const legacy = await supabaseAdmin
        .from('hub_receivables')
        .select('id, status, returned_amount')
        .eq('comanda_id', comandaId)
        .eq('clinic_id', opts.clinicId)
        .is('deleted_at', null);
      siblings = (legacy.data ?? []) as Array<Record<string, unknown>>;
    } else {
      siblings = (primary.data ?? []) as Array<Record<string, unknown>>;
    }
  }

  // Sem recebíveis: comanda ainda não faturada (ex. venda rápida aberta) — não anular.
  const stillChargeable = siblings.some((r) => receivableKeepsComandaChargeable(r));
  if (siblings.length === 0 || stillChargeable) {
    await refreshComandaFinancialStatus(comandaId, opts.clinicId, comandaRow as Record<string, unknown>);
    return { comanda_status: currentStatus || null };
  }

  const now = new Date().toISOString();
  const originType = String(comandaRow.origin_type ?? '');
  const originId = comandaRow.origin_id as string | null;
  const waiveReason = `Anulação financeira: ${opts.reason}`.slice(0, 2000);
  if (originId) {
    if (originType === 'grooming_session') {
      await supabaseAdmin
        .from('hub_grooming_sessions')
        .update({ billing_waived_at: now, billing_waive_reason: waiveReason })
        .eq('id', originId)
        .eq('clinic_id', opts.clinicId);
    } else if (originType === 'encounter') {
      await supabaseAdmin
        .from('hub_encounters')
        .update({ billing_waived_at: now, billing_waive_reason: waiveReason })
        .eq('id', originId)
        .eq('clinic_id', opts.clinicId);
    } else if (originType === 'appointment') {
      await supabaseAdmin
        .from('hub_appointments')
        .update({ billing_waived_at: now, billing_waive_reason: waiveReason })
        .eq('id', originId)
        .eq('clinic_id', opts.clinicId);
    } else if (originType === 'quote') {
      await supabaseAdmin
        .from('hub_quotes')
        .update({ billing_waived_at: now, billing_waive_reason: waiveReason })
        .eq('id', originId)
        .eq('clinic_id', opts.clinicId);
    } else if (originType === 'boarding_reservation') {
      await supabaseAdmin
        .from('hub_boarding_reservations')
        .update({ billing_waived_at: now, billing_waive_reason: waiveReason })
        .eq('id', originId)
        .eq('clinic_id', opts.clinicId);
    }
  }

  await supabaseAdmin
    .from('hub_comandas')
    .update({ status: 'cancelada', closed_at: now, financial_status: 'balanced' })
    .eq('id', comandaId)
    .eq('clinic_id', opts.clinicId);
  return { comanda_status: 'cancelada' };
}

/**
 * Contagem usada pelo Financeiro / visão geral — alinhada ao caixa (edit_scopes.caixa + saldo).
 * Enrich em lote (sem heal N+1) para o status do caixa não estourar o tempo.
 */
export async function countOpenComandasPendingCaixa(
  clinicId: string,
  unitId: string,
): Promise<{ count: number; total: number; ids: string[] }> {
  const { data: rows, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, total_amount, status, finance_handoff_at, origin_type, origin_id, opened_at')
    .eq('clinic_id', clinicId)
    .or(`unit_id.eq.${unitId},unit_id.is.null`)
    .eq('status', 'aberta')
    .is('finance_handoff_at', null)
    .is('deleted_at', null);
  if (error) throw new Error(error.message);

  const list = (rows ?? []) as Record<string, unknown>[];
  if (!list.length) return { count: 0, total: 0, ids: [] };

  const comandaIds = list.map((r) => r.id as string);
  const { data: itemRows, error: itemsErr } = await supabaseAdmin
    .from('hub_comanda_items')
    .select('id, comanda_id, pet_id, description, sort_order, origin_type, origin_id, item_kind, line_total')
    .in('comanda_id', comandaIds);
  if (itemsErr) throw new Error(itemsErr.message);

  const lightMap = await batchLightComandaConference(
    clinicId,
    list,
    (itemRows ?? []) as Array<Record<string, unknown>>,
  );

  let count = 0;
  let total = 0;
  const ids: string[] = [];
  for (const row of list) {
    const comandaId = row.id as string;
    const conf = lightMap.get(comandaId);
    const balance_due = Number(conf?.balance_due ?? row.total_amount ?? 0);
    if (
      !isOpenComandaPendingCaixaCount({
        status: row.status,
        finance_handoff_at: row.finance_handoff_at,
        balance_due,
        scopesCaixa: conf?.edit_scopes?.caixa ?? true,
      })
    ) {
      continue;
    }
    count += 1;
    total = round2(total + balance_due);
    ids.push(comandaId);
  }
  return { count, total: round2(total), ids };
}

/** Cura best-effort: fantasma vazia antiga e handoff órfão. Fora do caminho crítico do status. */
export async function healOpenComandaVisibilityBestEffort(
  clinicId: string,
  rows: Array<Record<string, unknown>>,
): Promise<void> {
  for (const row of rows) {
    const comandaId = row.id ? String(row.id) : '';
    if (!comandaId) continue;
    try {
      if (row.finance_handoff_at) {
        await tryReleaseOrphanFinanceHandoff(comandaId, clinicId);
        continue;
      }
      if (String(row.status ?? '') === 'aberta') {
        await tryHealStaleEmptyZeroComanda(comandaId, clinicId);
      }
    } catch (e) {
      console.warn('[hub_comandas] healOpenComandaVisibilityBestEffort', comandaId, e);
    }
  }
}

export async function tryHealStaleEmptyZeroComanda(comandaId: string, clinicId: string): Promise<boolean> {
  const { data: comandaRow } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, status, origin_type, total_amount, opened_at, finance_handoff_at')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (!comandaRow) return false;

  const [{ data: items }, { data: receivables }] = await Promise.all([
    supabaseAdmin
      .from('hub_comanda_items')
      .select('id, line_total')
      .eq('comanda_id', comandaId)
      .eq('clinic_id', clinicId),
    supabaseAdmin
      .from('hub_receivables')
      .select('id, status')
      .eq('comanda_id', comandaId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null),
  ]);
  const itemRows = items ?? [];
  const chargeableItemCount = itemRows.filter((it) => Number(it.line_total ?? 0) > 0.02).length;
  const activeReceivableCount = (receivables ?? []).filter((r) =>
    receivableKeepsComandaChargeable(r as { status?: string }),
  ).length;
  if (
    !shouldHealStaleEmptyZeroComanda({
      status: comandaRow.status,
      origin_type: comandaRow.origin_type,
      total_amount: comandaRow.total_amount,
      itemCount: itemRows.length,
      chargeableItemCount,
      activeReceivableCount,
      opened_at: comandaRow.opened_at,
    })
  ) {
    return false;
  }

  const now = new Date().toISOString();
  const { error } = await supabaseAdmin
    .from('hub_comandas')
    .update({ status: 'cancelada', closed_at: now, financial_status: 'balanced' })
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .eq('status', 'aberta');
  if (error) throw new Error(error.message);
  return true;
}

export async function tryReleaseOrphanFinanceHandoff(
  comandaId: string,
  clinicId: string,
): Promise<'none' | 'release_to_caixa' | 'void_sale'> {
  const { data: comandaRow } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (!comandaRow) return 'none';

  let siblings: Array<Record<string, unknown>> = [];
  {
    const primary = await supabaseAdmin
      .from('hub_receivables')
      .select('id, status, returned_amount, cancel_rebill')
      .eq('comanda_id', comandaId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null);
    if (primary.error && String(primary.error.message || '').includes('cancel_rebill')) {
      const legacy = await supabaseAdmin
        .from('hub_receivables')
        .select('id, status, returned_amount')
        .eq('comanda_id', comandaId)
        .eq('clinic_id', clinicId)
        .is('deleted_at', null);
      siblings = (legacy.data ?? []) as Array<Record<string, unknown>>;
    } else {
      siblings = (primary.data ?? []) as Array<Record<string, unknown>>;
    }
  }

  const action = resolveOrphanHandoffAction({
    status: comandaRow.status,
    finance_handoff_at: comandaRow.finance_handoff_at,
    chargeableReceivableCount: siblings.filter((r) => receivableKeepsComandaChargeable(r)).length,
    receivableCount: siblings.length,
    hasReissueCancel: siblings.some((r) => isReissueCancel(r)),
  });
  if (action === 'none') return 'none';

  if (action === 'void_sale') {
    const voided = await tryVoidComandaAfterSaleFinanciallyEnded({
      clinicId,
      comandaId,
      reason: 'Handoff órfão: venda encerrada sem recebível ativo',
    });
    if (voided.comanda_status === 'cancelada') return 'void_sale';
  }

  const { error } = await supabaseAdmin
    .from('hub_comandas')
    .update({ finance_handoff_at: null })
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .eq('status', 'aberta');
  if (error) throw new Error(error.message);
  return 'release_to_caixa';
}

/** Fecha comanda aberta quando saldo quitado e sem itens em aberto. */
export async function tryAutoCloseComanda(comandaId: string, clinicId: string): Promise<boolean> {
  const { data: comandaRow, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (error || !comandaRow) return false;
  if (String(comandaRow.status) !== 'aberta') return false;

  // Pagamento antecipado com serviço em andamento: mantém aberta para novos itens (ex. medicação no AT).
  const opDone = await isOperationalCompleteForComanda(comandaRow as Record<string, unknown>);
  if (!opDone) {
    await refreshComandaFinancialStatus(comandaId, clinicId, comandaRow as Record<string, unknown>);
    return false;
  }

  const detail = await getHubComandaDetailPayload(comandaId, clinicId);
  const stillOpenItems = (detail.open_item_ids as string[]).length > 0;
  const balAfter = Number(detail.balance_due ?? 0);
  const total = Number(comandaRow.total_amount ?? 0);
  const itemCount = Array.isArray(detail.items) ? detail.items.length : 0;
  const hasPackageCoverage = Array.isArray(detail.items)
    ? (detail.items as Array<Record<string, unknown>>).some((it) => Boolean(it.package_balance_id))
    : false;
  // Não fecha comanda vazia (ex.: manual aberta sem itens ainda).
  // Cobertura total por pacote: itens podem permanecer em open_item_ids (sem recebível).
  // Só fecha após resgate confirmado — aplicar pacote sozinho não encerra.
  if (balAfter > 0.02) return false;
  if (itemCount === 0 || total <= 0.02) {
    const healed = await tryHealStaleEmptyZeroComanda(comandaId, clinicId);
    if (healed) return true;
    if (itemCount === 0) return false;
  }
  if (stillOpenItems) {
    if (!(hasPackageCoverage && total <= 0.02)) return false;
    const packageItemIds = (detail.items as Array<Record<string, unknown>>)
      .filter((it) => Boolean(it.package_balance_id))
      .map((it) => it.id as string);
    if (!packageItemIds.length) return false;
    const { data: redemptions } = await supabaseAdmin
      .from('hub_package_redemptions')
      .select('id')
      .in('comanda_item_id', packageItemIds)
      .is('reversed_at', null)
      .limit(1);
    if (!redemptions?.length) return false;
  } else if (total <= 0.02 && !hasPackageCoverage) {
    return false;
  }

  const now = new Date().toISOString();
  // Transição controlada via RPC (G-04): lock + CAS from_status='aberta'. Fallback direto se RPC ausente.
  const rpcClose = await supabaseAdmin.rpc('hub_set_comanda_status', {
    p_clinic_id: clinicId,
    p_comanda_id: comandaId,
    p_from_status: 'aberta',
    p_to_status: 'fechada',
    p_reason: 'auto_close_after_settlement',
    p_actor_user_id: null,
  });
  if (rpcClose.error) {
    const msg = String(rpcClose.error.message || '');
    const rpcMissing =
      /does not exist|schema cache|42883|PGRST202/i.test(msg) ||
      /could not find/i.test(msg);
    const casMismatch = /COMANDA_STATUS_CONFLICT/.test(msg);
    if (casMismatch) {
      // Outro caller mudou o status; re-verifica estado real (não força update aqui).
      return false;
    }
    if (!rpcMissing) throw new Error(rpcClose.error.message);
    const { error: closeErr } = await supabaseAdmin
      .from('hub_comandas')
      .update({ status: 'fechada', closed_at: now })
      .eq('id', comandaId)
      .eq('clinic_id', clinicId)
      .eq('status', 'aberta');
    if (closeErr) throw new Error(closeErr.message);
  }

  const { data: comandaFresh } = await supabaseAdmin.from('hub_comandas').select('*').eq('id', comandaId).single();
  if (comandaFresh) {
    await refreshComandaFinancialStatus(comandaId, clinicId, comandaFresh as Record<string, unknown>);
  }
  return true;
}

async function syncAndTryAutoCloseComanda(clinicId: string, comandaId: string): Promise<void> {
  try {
    await applySyncComandaFromOrigin(clinicId, comandaId);
  } catch (e) {
    console.error('syncAndTryAutoCloseComanda sync', comandaId, e);
  }
  try {
    await tryAutoCloseComanda(comandaId, clinicId);
  } catch (e) {
    console.error('syncAndTryAutoCloseComanda close', comandaId, e);
  }
}

type ComandaItemInsert = {
  clinic_id: string;
  comanda_id: string;
  pet_id: string | null;
  item_kind: 'service' | 'product' | 'fee';
  hub_service_type_id: string | null;
  hub_inventory_item_id: string | null;
  hub_inventory_lot_id: string | null;
  description: string;
  quantity: number;
  unit_amount: number;
  discount_amount: number;
  line_total: number;
  service_date: string | null;
  origin_type: string | null;
  origin_id: string | null;
  sort_order: number;
  package_balance_id?: string | null;
};

/** Omite `package_balance_id` quando null — evita erro no PostgREST se a migration 078 ainda não rodou. */
function comandaItemInsertRow(
  clinicId: string,
  comandaId: string,
  it: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>,
): Record<string, unknown> {
  const row: Record<string, unknown> = {
    clinic_id: clinicId,
    comanda_id: comandaId,
    pet_id: it.pet_id,
    item_kind: it.item_kind,
    hub_service_type_id: it.hub_service_type_id,
    hub_inventory_item_id: it.hub_inventory_item_id,
    hub_inventory_lot_id: it.hub_inventory_lot_id,
    description: it.description,
    quantity: it.quantity,
    unit_amount: it.unit_amount,
    discount_amount: it.discount_amount,
    line_total: it.line_total,
    service_date: it.service_date,
    origin_type: it.origin_type,
    origin_id: it.origin_id,
    sort_order: it.sort_order,
  };
  if (it.package_balance_id != null) row.package_balance_id = it.package_balance_id;
  return row;
}

async function sumAppointmentServicesSaleForComanda(
  appointmentId: string,
  defaultPetId: string | null
): Promise<{
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  variantById: Map<string, HubQuotePricingVariantInput | null>;
}> {
  const { data: svcRows, error } = await supabaseAdmin
    .from('hub_appointment_services')
    .select(
      'id, hub_service_type_id, order_index, sale_amount_applied, pricing_variant, hub_service_types(name, sale_amount)'
    )
    .eq('appointment_id', appointmentId)
    .order('order_index', { ascending: true });
  if (error) throw new Error(error.message);
  const items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[] = [];
  const variantById = new Map<string, HubQuotePricingVariantInput | null>();
  let subtotal = 0;
  let idx = 0;
  for (const row of svcRows ?? []) {
    const st = row.hub_service_types as
      | { name?: string; sale_amount?: number | null }
      | { name?: string; sale_amount?: number | null }[]
      | null;
    const stRow = Array.isArray(st) ? st[0] : st;
    const sale = resolveAppliedSaleAmount(row.sale_amount_applied, stRow?.sale_amount);
    const desc = (stRow?.name as string) || 'Serviço';
    subtotal += sale;
    const rawVariant = row.pricing_variant;
    variantById.set(
      row.id as string,
      rawVariant && typeof rawVariant === 'object' && !Array.isArray(rawVariant)
        ? (rawVariant as HubQuotePricingVariantInput)
        : null,
    );
    items.push({
      pet_id: defaultPetId,
      item_kind: 'service',
      hub_service_type_id: (row.hub_service_type_id as string) ?? null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: desc,
      quantity: 1,
      unit_amount: sale,
      discount_amount: 0,
      line_total: sale,
      service_date: null,
      origin_type: 'appointment_service',
      origin_id: row.id as string,
      sort_order: idx++,
    });
  }
  return { items, subtotal: round2(subtotal), variantById };
}

async function sumGroomingExtrasForComanda(
  sessionId: string,
  clinicId: string,
  defaultPetId: string | null
): Promise<{ items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[]; subtotal: number }> {
  const { data: rows, error } = await supabaseAdmin
    .from('hub_grooming_session_extras')
    .select('id, hub_service_type_id, name_snapshot, sale_amount_snapshot')
    .eq('hub_grooming_session_id', sessionId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null);
  if (error) throw new Error(error.message);
  const items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[] = [];
  let subtotal = 0;
  let idx = 1000;
  for (const row of rows ?? []) {
    const sale = Number(row.sale_amount_snapshot ?? 0);
    subtotal += sale;
    items.push({
      pet_id: defaultPetId,
      item_kind: 'service',
      hub_service_type_id: (row.hub_service_type_id as string) ?? null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: String(row.name_snapshot || 'Adicional'),
      quantity: 1,
      unit_amount: sale,
      discount_amount: 0,
      line_total: sale,
      service_date: null,
      origin_type: 'grooming_extra',
      origin_id: row.id as string,
      sort_order: idx++,
    });
  }
  return { items, subtotal: round2(subtotal) };
}

const APPOINTMENT_STATUSES_OPEN_FOR_COMANDA = new Set([
  'pending_confirm',
  'confirmed',
  'checked_in',
  'in_progress',
  'done',
  'paid',
]);

/** Agendamentos com comanda ativa (não cancelada) na origem `appointment`. */
async function appointmentIdsWithActiveComanda(
  clinicId: string,
  appointmentIds: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (!appointmentIds.length) return out;
  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('origin_id')
    .eq('clinic_id', clinicId)
    .eq('origin_type', 'appointment')
    .neq('status', 'cancelada')
    .is('deleted_at', null)
    .in('origin_id', appointmentIds);
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    const oid = row.origin_id as string | null;
    if (oid) out.add(oid);
  }
  return out;
}

type ComandaSnapshotCore = {
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  unit_id: string | null;
  guardian_id: string;
  pet_id: string | null;
};

/**
 * Inclui serviços das pernas `pickup_route` filhas na comanda do ancestral (pai ou bloco).
 * Não inclui perna que já tenha comanda própria (anti-duplicata).
 */
async function appendAttachedPickupLegsToComandaSnapshot(
  clinicId: string,
  parentAppointmentId: string,
  snapshot: ComandaSnapshotCore,
  prefetchedLegs?: Array<{ id: string; status?: string | null }> | null,
  variantById?: Map<string, HubQuotePricingVariantInput | null>,
): Promise<ComandaSnapshotCore> {
  let legs = prefetchedLegs ?? null;
  if (!legs) {
    const { data, error } = await supabaseAdmin
      .from('hub_appointments')
      .select('id, status')
      .eq('clinic_id', clinicId)
      .eq('parent_appointment_id', parentAppointmentId)
      .eq('appointment_kind', 'pickup_route')
      .is('deleted_at', null);
    if (error) throw new Error(error.message);
    legs = (data ?? []) as Array<{ id: string; status?: string | null }>;
  }

  const candidateIds: string[] = [];
  for (const leg of legs ?? []) {
    const st = String((leg as { status?: string }).status ?? '');
    if (st === 'cancelled' || st === 'no_show') continue;
    candidateIds.push((leg as { id: string }).id);
  }
  if (candidateIds.length === 0) return snapshot;

  const withOwnComanda = await appointmentIdsWithActiveComanda(clinicId, candidateIds);
  const items = [...snapshot.items];
  let subtotal = snapshot.subtotal;
  let sortBase = items.length;

  const legsToBill = candidateIds.filter((legId) => !withOwnComanda.has(legId));
  const legBuilts = await Promise.all(
    legsToBill.map((legId) => sumAppointmentServicesSaleForComanda(legId, snapshot.pet_id)),
  );
  for (const legBuilt of legBuilts) {
    for (const it of legBuilt.items) {
      items.push({ ...it, sort_order: sortBase++ });
    }
    subtotal = round2(subtotal + legBuilt.subtotal);
    if (variantById) {
      for (const [id, variant] of legBuilt.variantById) {
        variantById.set(id, variant);
      }
    }
  }

  return { ...snapshot, items, subtotal };
}

async function buildComandaItemsFromAppointment(
  clinicId: string,
  appointmentId: string,
  opts?: { allowIncompleteStatus?: boolean }
): Promise<{
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  unit_id: string | null;
  guardian_id: string;
  pet_id: string | null;
}> {
  const [{ data: appt, error }, builtRaw, legsRes] = await Promise.all([
    supabaseAdmin
      .from('hub_appointments')
      .select('id, clinic_id, unit_id, guardian_id, pet_id, status, title')
      .eq('id', appointmentId)
      .maybeSingle(),
    sumAppointmentServicesSaleForComanda(appointmentId, null),
    supabaseAdmin
      .from('hub_appointments')
      .select('id, status')
      .eq('clinic_id', clinicId)
      .eq('parent_appointment_id', appointmentId)
      .eq('appointment_kind', 'pickup_route')
      .is('deleted_at', null),
  ]);
  if (error) throw new Error(error.message);
  if (!appt || appt.clinic_id !== clinicId) throw new Error('NOT_FOUND');
  const st = String(appt.status);
  if (st === 'cancelled') throw new Error('NOT_READY');
  if (opts?.allowIncompleteStatus) {
    if (!APPOINTMENT_STATUSES_OPEN_FOR_COMANDA.has(st)) throw new Error('NOT_READY');
  } else if (!['done', 'paid'].includes(st)) {
    throw new Error('NOT_READY');
  }
  const guardianId = appt.guardian_id as string | null;
  if (!guardianId) throw new Error('NO_GUARDIAN');
  const petId = (appt.pet_id as string | null) ?? null;
  if (legsRes.error) throw new Error(legsRes.error.message);
  const built = {
    ...builtRaw,
    items: builtRaw.items.map((it) => ({ ...it, pet_id: petId })),
  };
  let snapshot: ComandaSnapshotCore = {
    items: built.items,
    subtotal: built.subtotal,
    unit_id: (appt.unit_id as string) ?? null,
    guardian_id: guardianId,
    pet_id: petId,
  };
  const variantByServiceId = new Map(built.variantById);
  snapshot = await appendAttachedPickupLegsToComandaSnapshot(
    clinicId,
    appointmentId,
    snapshot,
    (legsRes.data ?? []) as Array<{ id: string; status?: string | null }>,
    variantByServiceId,
  );

  if (snapshot.items.length === 0) {
    snapshot.items.push({
      pet_id: petId,
      item_kind: 'fee',
      hub_service_type_id: null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: String(appt.title || 'Agendamento'),
      quantity: 1,
      unit_amount: 0,
      discount_amount: 0,
      line_total: 0,
      service_date: null,
      origin_type: 'appointment_service',
      origin_id: null,
      sort_order: 0,
    });
  }

  const appointmentServiceIds = [
    ...new Set(
      snapshot.items
        .filter((it) => it.origin_type === 'appointment_service' && it.origin_id)
        .map((it) => String(it.origin_id)),
    ),
  ];
  const coveredServiceIds = new Set<string>();
  const [packageBalances, coveredRes] = await Promise.all([
    listActivePackageBalances({ clinicId, guardianId }),
    appointmentServiceIds.length
      ? supabaseAdmin
          .from('hub_series_invoice_items')
          .select('appointment_service_id, invoice:hub_series_invoices(status)')
          .in('appointment_service_id', appointmentServiceIds)
      : Promise.resolve({ data: [] as Array<Record<string, unknown>>, error: null }),
  ]);
  if (!coveredRes.error) {
    for (const row of coveredRes.data ?? []) {
      const inv = row.invoice as { status?: string } | { status?: string }[] | null;
      const status = Array.isArray(inv) ? inv[0]?.status : inv?.status;
      if (status && status !== 'cancelled') {
        coveredServiceIds.add(String(row.appointment_service_id ?? ''));
      }
    }
  }

  const applied = await autoApplyEligiblePackagesToItems({
    clinicId,
    guardianId,
    items: snapshot.items,
    balances: packageBalances,
    resolvePricingVariant: async (item) => {
      if (item.origin_type === 'appointment_service' && item.origin_id) {
        return variantByServiceId.get(String(item.origin_id)) ?? null;
      }
      return null;
    },
    skipIfAlreadyCovered: async (item) => {
      if (item.origin_type !== 'appointment_service' || !item.origin_id) return false;
      return coveredServiceIds.has(String(item.origin_id));
    },
  });

  return {
    items: snapshot.items,
    subtotal: applied.appliedCount > 0 ? applied.subtotal : snapshot.subtotal,
    unit_id: snapshot.unit_id,
    guardian_id: snapshot.guardian_id,
    pet_id: snapshot.pet_id,
  };
}

async function buildComandaItemsFromGroomingSession(
  clinicId: string,
  sessionId: string
): Promise<{
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  unit_id: string | null;
  guardian_id: string;
  pet_id: string | null;
}> {
  const { data: session, error } = await supabaseAdmin
    .from('hub_grooming_sessions')
    .select(
      `
      id, clinic_id, unit_id, guardian_id, hub_appointment_id, grooming_stage, billing_waived_at
    `
    )
    .eq('id', sessionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!session || session.clinic_id !== clinicId) throw new Error('NOT_FOUND');
  // Pronto / entregue / encerrado — serviço do salão concluído (custódia pode continuar em ready).
  if (!isGroomingServiceOperationallyDone(String(session.grooming_stage ?? ''))) {
    throw new Error('NOT_READY');
  }
  if (session.billing_waived_at) throw new Error('WAIVED');
  const guardianId = session.guardian_id as string | null;
  if (!guardianId) throw new Error('NO_GUARDIAN');

  const apptId = session.hub_appointment_id as string | null;
  const [apptRes, extrasEarly, packageBalances, svcRaw] = await Promise.all([
    apptId
      ? supabaseAdmin.from('hub_appointments').select('pet_id').eq('id', apptId).maybeSingle()
      : Promise.resolve({ data: null as { pet_id?: string | null } | null }),
    sumGroomingExtrasForComanda(sessionId, clinicId, null),
    listActivePackageBalances({ clinicId, guardianId }),
    apptId
      ? sumAppointmentServicesSaleForComanda(apptId, null)
      : Promise.resolve({
          items: [] as Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[],
          subtotal: 0,
          variantById: new Map<string, HubQuotePricingVariantInput | null>(),
        }),
  ]);
  const petId = (apptRes.data?.pet_id as string | null | undefined) ?? null;
  const extras = {
    items: petId ? extrasEarly.items.map((it) => ({ ...it, pet_id: petId })) : extrasEarly.items,
    subtotal: extrasEarly.subtotal,
  };
  const svc = {
    ...svcRaw,
    items: svcRaw.items.map((it) => ({ ...it, pet_id: petId })),
  };
  const allItems = [...svc.items, ...extras.items];
  if (allItems.length === 0) {
    allItems.push({
      pet_id: petId,
      item_kind: 'fee',
      hub_service_type_id: null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: 'Banho e Tosa',
      quantity: 1,
      unit_amount: 0,
      discount_amount: 0,
      line_total: 0,
      service_date: null,
      origin_type: null,
      origin_id: null,
      sort_order: 0,
    });
  }

  const variantByServiceId = svc.variantById;

  const applied = await autoApplyEligiblePackagesToItems({
    clinicId,
    guardianId,
    items: allItems,
    balances: packageBalances,
    resolvePricingVariant: async (item) => {
      if (item.origin_type === 'appointment_service' && item.origin_id) {
        return variantByServiceId.get(String(item.origin_id)) ?? null;
      }
      return null;
    },
  });

  return {
    items: allItems,
    subtotal: applied.appliedCount > 0 ? applied.subtotal : round2(svc.subtotal + extras.subtotal),
    unit_id: (session.unit_id as string) ?? null,
    guardian_id: guardianId,
    pet_id: petId,
  };
}

/** Limite alinhado ao PATCH da comanda (`notes` / `client_notes`). */
const COMANDA_NOTE_MAX = 2000;

function trimComandaNote(value: string | null | undefined, max = COMANDA_NOTE_MAX): string | null {
  const t = (value ?? '').trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max) : t;
}

async function fetchAppointmentFinancialNotesForComanda(
  clinicId: string,
  appointmentId: string
): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('hub_appointments')
    .select('financial_notes')
    .eq('id', appointmentId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (error || !data) return null;
  return trimComandaNote(data.financial_notes as string | null);
}

async function buildComandaItemsFromQuote(
  clinicId: string,
  quoteId: string
): Promise<{
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  unit_id: string | null;
  guardian_id: string;
  notes: string | null;
  client_notes: string | null;
  discount_amount: number;
}> {
  const { data: quote, error: qErr } = await supabaseAdmin
    .from('hub_quotes')
    .select(
      'id, clinic_id, unit_id, guardian_id, status, billing_state, billing_waived_at, notes, client_notes, discount_kind, discount_value'
    )
    .eq('id', quoteId)
    .maybeSingle();
  if (qErr) throw new Error(qErr.message);
  if (!quote || quote.clinic_id !== clinicId) throw new Error('NOT_FOUND');
  if (quote.status !== 'accepted') throw new Error('NOT_READY');
  if (quote.billing_state === 'receivable_created') throw new Error('ALREADY_BILLED');
  if (quote.billing_waived_at) throw new Error('WAIVED');
  const guardianId = quote.guardian_id as string | null;
  if (!guardianId) throw new Error('NO_GUARDIAN');

  const { data: qLines, error: lErr } = await supabaseAdmin
    .from('hub_quote_lines')
    .select(
      `
      id, hub_service_type_id, description, quantity, unit_price, discount_amount, line_total, sort_order,
      line_pets:hub_quote_line_pets(id, quote_pet_id, unit_price, sort_order, quote_pet:hub_quote_pets(id, hub_pet_id))
    `
    )
    .eq('quote_id', quoteId)
    .order('sort_order', { ascending: true });
  if (lErr) throw new Error(lErr.message);

  const items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[] = [];
  let subtotal = 0;
  let sort = 0;

  for (const row of qLines ?? []) {
    const linePets = (row as { line_pets?: unknown[] }).line_pets ?? [];
    const lineTotal = Number(row.line_total ?? 0);
    const qty = Number(row.quantity ?? 1);
    const serviceTypeId = (row.hub_service_type_id as string | null) ?? null;
    const baseDesc = String(row.description || '').trim() || 'Serviço';

    if (Array.isArray(linePets) && linePets.length > 0) {
      for (const lp of linePets) {
        const lpRow = lp as {
          unit_price?: number;
          quote_pet?: { hub_pet_id?: string | null } | { hub_pet_id?: string | null }[];
        };
        const qp = lpRow.quote_pet;
        const hubPetId = Array.isArray(qp) ? qp[0]?.hub_pet_id : qp?.hub_pet_id;
        const up = Number(lpRow.unit_price ?? 0);
        subtotal += up;
        items.push({
          pet_id: hubPetId ?? null,
          item_kind: 'service',
          hub_service_type_id: serviceTypeId,
          hub_inventory_item_id: null,
          hub_inventory_lot_id: null,
          description: baseDesc,
          quantity: 1,
          unit_amount: up,
          discount_amount: 0,
          line_total: up,
          service_date: null,
          origin_type: 'quote_line',
          origin_id: row.id as string,
          sort_order: sort++,
        });
      }
    } else {
      subtotal += lineTotal;
      const unit = qty > 0 ? round2(lineTotal / qty) : lineTotal;
      const { data: firstPet } = await supabaseAdmin
        .from('hub_quote_pets')
        .select('hub_pet_id')
        .eq('quote_id', quoteId)
        .order('sort_order', { ascending: true })
        .limit(1)
        .maybeSingle();
      items.push({
        pet_id: (firstPet?.hub_pet_id as string) ?? null,
        item_kind: 'service',
        hub_service_type_id: serviceTypeId,
        hub_inventory_item_id: null,
        hub_inventory_lot_id: null,
        description: baseDesc,
        quantity: qty,
        unit_amount: unit,
        discount_amount: Number(row.discount_amount ?? 0),
        line_total: lineTotal,
        service_date: null,
        origin_type: 'quote_line',
        origin_id: row.id as string,
        sort_order: sort++,
      });
    }
  }

  if (items.length === 0) {
    const { data: qFull } = await supabaseAdmin.from('hub_quotes').select('total_amount').eq('id', quoteId).single();
    const total = Number(qFull?.total_amount ?? 0);
    const { data: firstPet } = await supabaseAdmin
      .from('hub_quote_pets')
      .select('hub_pet_id')
      .eq('quote_id', quoteId)
      .order('sort_order', { ascending: true })
      .limit(1)
      .maybeSingle();
    items.push({
      pet_id: (firstPet?.hub_pet_id as string) ?? null,
      item_kind: 'fee',
      hub_service_type_id: null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: 'Orçamento',
      quantity: 1,
      unit_amount: total,
      discount_amount: 0,
      line_total: total,
      service_date: null,
      origin_type: 'quote_line',
      origin_id: null,
      sort_order: 0,
    });
    subtotal = total;
  }

  let unitId: string | null = (quote.unit_id as string | null) ?? null;
  if (!unitId) unitId = await resolveClinicDefaultUnitId(clinicId);

  const subtotalRounded = round2(subtotal);
  const headerDiscount =
    items.length === 0
      ? 0
      : quoteDiscountAmount(
          subtotalRounded,
          (quote.discount_kind as 'percent' | 'fixed' | null) ?? null,
          quote.discount_value as number | null
        );

  return {
    items,
    subtotal: subtotalRounded,
    unit_id: unitId,
    guardian_id: guardianId,
    notes: trimComandaNote(quote.notes as string | null),
    client_notes: trimComandaNote(quote.client_notes as string | null),
    discount_amount: headerDiscount,
  };
}

async function fetchPrimaryGuardianForPet(petId: string): Promise<string | null> {
  const { data } = await supabaseAdmin
    .from('hub_pet_guardians')
    .select('guardian_id')
    .eq('pet_id', petId)
    .eq('role', 'primary')
    .limit(1)
    .maybeSingle();
  return (data as { guardian_id: string } | null)?.guardian_id ?? null;
}

type SurgeryComandaServiceRow = {
  id: string;
  surgery_id: string;
  hub_service_type_id: string | null;
  hub_appointment_service_id: string | null;
  service_name: string | null;
  quantity: number | null;
  unit_amount: number | null;
};

/**
 * Carrega serviços cirúrgicos confirmados e os mescla na comanda:
 * - substitui o espelho `appointment_service` quando a linha cirúrgica adotou aquela execução;
 * - não trata duas linhas como duplicadas só porque compartilham o tipo de serviço;
 * - preços pendentes ficam de fora (só `confirmed` + `charge`).
 */
async function loadConfirmedSurgeryServiceRows(opts: {
  clinicId: string;
  encounterId?: string | null;
  appointmentId?: string | null;
}): Promise<SurgeryComandaServiceRow[]> {
  const surgeryIds = new Set<string>();
  if (opts.encounterId) {
    const { data, error } = await supabaseAdmin
      .from('hub_surgeries')
      .select('id')
      .eq('hub_encounter_id', opts.encounterId)
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null);
    if (!error || !isMissingPostgrestRelation(error)) {
      for (const row of data ?? []) surgeryIds.add((row as { id: string }).id);
    }
  }
  if (opts.appointmentId) {
    const { data, error } = await supabaseAdmin
      .from('hub_surgeries')
      .select('id')
      .eq('hub_appointment_id', opts.appointmentId)
      .eq('clinic_id', opts.clinicId)
      .is('deleted_at', null);
    if (!error || !isMissingPostgrestRelation(error)) {
      for (const row of data ?? []) surgeryIds.add((row as { id: string }).id);
    }
  }
  if (surgeryIds.size === 0) return [];

  const { data: surgSvcRows, error: surgSvcErr } = await supabaseAdmin
    .from('hub_surgery_services')
    .select(
      'id, surgery_id, hub_service_type_id, hub_appointment_service_id, service_name, quantity, unit_amount, billing_mode, price_status',
    )
    .in('surgery_id', [...surgeryIds])
    .eq('billing_mode', 'charge')
    .eq('price_status', 'confirmed')
    .is('deleted_at', null);
  if (surgSvcErr && isMissingPostgrestRelation(surgSvcErr)) return [];
  if (surgSvcErr) throw new Error(surgSvcErr.message);
  return (surgSvcRows ?? []) as SurgeryComandaServiceRow[];
}

/** @internal exportado para testes de regressão da comanda cirúrgica */
/**
 * Mescla linhas cirúrgicas confirmadas no snapshot da comanda.
 * Sem cirurgia, devolve **cópia** dos itens — o builder faz `allItems.length = 0; push(...merged)`,
 * e devolver a mesma referência apagaria consulta/vacina (mesmo padrão de
 * `dropAppointmentLinesReplacedByHospitalization`).
 */
export function resolveSurgeryMergeIntoComandaItems(opts: {
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  petId: string | null;
  surgSvcList: SurgeryComandaServiceRow[];
}): { items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[]; subtotal: number } {
  if (opts.surgSvcList.length === 0) {
    return {
      items: opts.items.map((it, i) => ({ ...it, sort_order: i })),
      subtotal: round2(opts.subtotal),
    };
  }
  return applySurgeryServiceLinesToComandaItems({
    items: opts.items,
    surgSvcList: opts.surgSvcList,
    petId: opts.petId,
  });
}

export function applySurgeryServiceLinesToComandaItems(opts: {
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  surgSvcList: SurgeryComandaServiceRow[];
  petId: string | null;
}): { items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[]; subtotal: number } {
  const { items, surgSvcList, petId } = opts;
  if (surgSvcList.length === 0) {
    return resolveSurgeryMergeIntoComandaItems({
      items,
      subtotal: items.reduce((s, it) => s + Number(it.line_total ?? 0), 0),
      petId,
      surgSvcList: [],
    });
  }

  const replaceApptIds = resolveAdoptedAppointmentServiceIds({
    items,
    clinicalLines: surgSvcList,
    clinicalPetId: petId,
  });
  const skipAmbiguousClinical = ambiguousUnlinkedClinicalIds(
    findAmbiguousUnlinkedGroups({
      items,
      clinicalLines: surgSvcList,
      clinicalPetId: petId,
    }),
  );

  let subtotal = 0;
  const kept: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[] = [];
  for (const it of items) {
    if (it.origin_type === 'appointment_service') {
      const oid = it.origin_id;
      if (oid && replaceApptIds.has(oid)) {
        continue;
      }
    }
    if (it.origin_type === 'surgery_service') {
      // Será reinserido abaixo a partir da fonte canônica.
      continue;
    }
    kept.push({ ...it, sort_order: kept.length });
    subtotal = round2(subtotal + Number(it.line_total ?? 0));
  }

  const seenSurgerySvc = new Set<string>();

  for (const row of surgSvcList) {
    if (seenSurgerySvc.has(row.id)) continue;
    seenSurgerySvc.add(row.id);
    if (skipAmbiguousClinical.has(row.id)) continue;
    const typeId = row.hub_service_type_id;
    const qty = Number(row.quantity ?? 1) || 1;
    const unit = Number(row.unit_amount ?? 0);
    const lineTotal = round2(qty * unit);
    kept.push({
      pet_id: petId,
      item_kind: 'service',
      hub_service_type_id: typeId,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: `Cirurgia: ${String(row.service_name || 'Procedimento')}`,
      quantity: qty,
      unit_amount: unit,
      discount_amount: 0,
      line_total: lineTotal,
      service_date: null,
      origin_type: 'surgery_service',
      origin_id: row.id,
      sort_order: kept.length,
    });
    subtotal = round2(subtotal + lineTotal);
  }

  return { items: kept, subtotal };
}

async function mergeSurgeryServicesIntoComandaItems(opts: {
  clinicId: string;
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  petId: string | null;
  encounterId?: string | null;
  appointmentId?: string | null;
}): Promise<{ items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[]; subtotal: number }> {
  const surgSvcList = await loadConfirmedSurgeryServiceRows({
    clinicId: opts.clinicId,
    encounterId: opts.encounterId,
    appointmentId: opts.appointmentId,
  });
  return resolveSurgeryMergeIntoComandaItems({
    items: opts.items,
    subtotal: opts.subtotal,
    petId: opts.petId,
    surgSvcList,
  });
}

type EncounterComandaServiceRow = {
  id: string;
  hub_service_type_id: string | null;
  hub_appointment_service_id: string | null;
  service_name: string | null;
  quantity: number | null;
  unit_amount: number | null;
};

async function loadConfirmedEncounterServiceRows(
  clinicId: string,
  encounterId: string,
): Promise<EncounterComandaServiceRow[]> {
  const { data, error } = await supabaseAdmin
    .from('hub_encounter_services')
    .select(
      'id, hub_service_type_id, hub_appointment_service_id, service_name, quantity, unit_amount, billing_mode, price_status',
    )
    .eq('hub_encounter_id', encounterId)
    .eq('clinic_id', clinicId)
    .eq('billing_mode', 'charge')
    .eq('price_status', 'confirmed')
    .is('deleted_at', null)
    .order('sort_order', { ascending: true });
  if (error && isMissingPostgrestRelation(error)) return [];
  if (error) throw new Error(error.message);
  return (data ?? []) as EncounterComandaServiceRow[];
}

/** @internal exportado para testes — merge de serviços da consulta na comanda. */
export function applyEncounterServiceLinesToComandaItems(opts: {
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  encSvcList: EncounterComandaServiceRow[];
  petId: string | null;
}): { items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[]; subtotal: number } {
  const { items, encSvcList, petId } = opts;
  if (encSvcList.length === 0) {
    return {
      items: items.map((it, i) => ({ ...it, sort_order: i })),
      subtotal: round2(items.reduce((s, it) => s + Number(it.line_total ?? 0), 0)),
    };
  }

  const replaceApptIds = resolveAdoptedAppointmentServiceIds({
    items,
    clinicalLines: encSvcList,
    clinicalPetId: petId,
  });
  const skipAmbiguousClinical = ambiguousUnlinkedClinicalIds(
    findAmbiguousUnlinkedGroups({
      items,
      clinicalLines: encSvcList,
      clinicalPetId: petId,
    }),
  );

  let subtotal = 0;
  const kept: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[] = [];
  for (const it of items) {
    if (it.origin_type === 'appointment_service') {
      const oid = it.origin_id;
      if (oid && replaceApptIds.has(oid)) {
        continue;
      }
    }
    if (it.origin_type === 'encounter_service') continue;
    kept.push({ ...it, sort_order: kept.length });
    subtotal = round2(subtotal + Number(it.line_total ?? 0));
  }

  const seenEncSvc = new Set<string>();

  for (const row of encSvcList) {
    if (seenEncSvc.has(row.id)) continue;
    seenEncSvc.add(row.id);
    if (skipAmbiguousClinical.has(row.id)) continue;
    const typeId = row.hub_service_type_id;
    const qty = Number(row.quantity ?? 1) || 1;
    const unit = Number(row.unit_amount ?? 0);
    const lineTotal = round2(qty * unit);
    kept.push({
      pet_id: petId,
      item_kind: 'service',
      hub_service_type_id: typeId,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: String(row.service_name || 'Serviço clínico'),
      quantity: qty,
      unit_amount: unit,
      discount_amount: 0,
      line_total: lineTotal,
      service_date: null,
      origin_type: 'encounter_service',
      origin_id: row.id,
      sort_order: kept.length,
    });
    subtotal = round2(subtotal + lineTotal);
  }

  return { items: kept, subtotal };
}

async function mergeEncounterServicesIntoComandaItems(opts: {
  clinicId: string;
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  petId: string | null;
  encounterId: string;
}): Promise<{ items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[]; subtotal: number }> {
  const encSvcList = await loadConfirmedEncounterServiceRows(opts.clinicId, opts.encounterId);
  if (encSvcList.length === 0) {
    return {
      items: opts.items.map((it, i) => ({ ...it, sort_order: i })),
      subtotal: round2(opts.subtotal),
    };
  }
  return applyEncounterServiceLinesToComandaItems({
    items: opts.items,
    encSvcList,
    petId: opts.petId,
  });
}

async function buildComandaItemsFromEncounter(
  clinicId: string,
  encounterId: string,
  opts?: { allowIncomplete?: boolean; appointmentId?: string | null }
): Promise<{
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  unit_id: string | null;
  guardian_id: string;
  pet_id: string | null;
}> {
  const hintedApptId = opts?.appointmentId ?? null;
  const [encRes, hintedApPrefetch, vaxPrefetch, dewormPrefetch, rxPrefetch, medAdminPrefetch] = await Promise.all([
    supabaseAdmin
      .from('hub_encounters')
      .select('id, clinic_id, unit_id, guardian_id, pet_id, status, billing_waived_at, hub_appointment_id, hub_case_id')
      .eq('id', encounterId)
      .maybeSingle(),
    hintedApptId
      ? sumAppointmentServicesSaleForComanda(hintedApptId, null)
      : Promise.resolve(null),
    supabaseAdmin
      .from('hub_vaccination_records')
      .select('id, vaccine_name, hub_inventory_item_id, hub_inventory_lot_id, price')
      .eq('hub_encounter_id', encounterId)
      .eq('source', 'in_clinic')
      .is('deleted_at', null),
    supabaseAdmin
      .from('hub_deworming_records')
      .select('id, product_name, hub_inventory_item_id, hub_inventory_lot_id, price')
      .eq('hub_encounter_id', encounterId)
      .not('hub_inventory_item_id', 'is', null)
      .is('deleted_at', null),
    supabaseAdmin
      .from('hub_prescriptions')
      .select('id, hub_prescription_items(id, product_name, quantity, unit, hub_inventory_item_id, administration, price)')
      .eq('hub_encounter_id', encounterId)
      .is('deleted_at', null),
    supabaseAdmin
      .from('hub_encounter_medication_administrations')
      .select('id, service_name, service_price, hub_service_type_id')
      .eq('hub_encounter_id', encounterId)
      .is('deleted_at', null),
  ]);
  const { data: enc, error } = encRes;
  if (error) throw new Error(error.message);
  if (!enc || enc.clinic_id !== clinicId) throw new Error('NOT_FOUND');
  if (enc.billing_waived_at) throw new Error('WAIVED');

  const encStatus = String(enc.status ?? '');
  const isCompleted = encStatus === 'completed';
  if (!isCompleted && !opts?.allowIncomplete) throw new Error('NOT_READY');

  let guardianId = enc.guardian_id as string | null;
  let petId = (enc.pet_id as string | null) ?? null;

  // Tenta resolver identidade via caso clínico quando encounter não tem tutor/pet.
  if (!guardianId || !petId) {
    const caseId = enc.hub_case_id as string | null;
    if (caseId) {
      const { data: caseRow } = await supabaseAdmin
        .from('hub_clinical_cases')
        .select('pet_id, guardian_id_snapshot')
        .eq('id', caseId)
        .eq('clinic_id', clinicId)
        .is('deleted_at', null)
        .maybeSingle();
      if (caseRow) {
        const cr = caseRow as { pet_id: string | null; guardian_id_snapshot: string | null };
        if (!petId && cr.pet_id) petId = cr.pet_id;
        if (!guardianId && cr.guardian_id_snapshot) guardianId = cr.guardian_id_snapshot;
        if (!guardianId && petId) guardianId = await fetchPrimaryGuardianForPet(petId);
      }
    }
  }

  if (!guardianId) throw new Error('NO_GUARDIAN');
  if (!petId && isCompleted) throw new Error('NO_PET');
  const apptId = (enc.hub_appointment_id as string | null) ?? hintedApptId;

  const allItems: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[] = [];
  let subtotal = 0;

  const apPrefetch =
    hintedApPrefetch && apptId === hintedApptId
      ? {
          ...hintedApPrefetch,
          items: hintedApPrefetch.items.map((it) => ({ ...it, pet_id: petId })),
        }
      : apptId && petId
        ? await sumAppointmentServicesSaleForComanda(apptId, petId)
        : { items: [] as Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[], subtotal: 0 };

  // 1. Appointment service items (existing behaviour)
  if (apptId && petId) {
    allItems.push(...apPrefetch.items);
    subtotal += apPrefetch.subtotal;
  }

  // 2. Vaccinations applied in-clinic during this encounter
  const { data: vaxRows } = vaxPrefetch;
  const vaxItemIds = [
    ...new Set(
      (vaxRows ?? [])
        .map((v) => (v as Record<string, unknown>).hub_inventory_item_id as string | null)
        .filter(Boolean) as string[],
    ),
  ];
  const vaxPriceByItemId = new Map<string, number>();
  const dewormPriceByItemId = new Map<string, number>();
  const { data: dewormRowsEarly, error: dewormErrEarly } = dewormPrefetch;
  const dewormListEarly = dewormErrEarly && isMissingPostgrestRelation(dewormErrEarly) ? [] : dewormRowsEarly ?? [];
  const dewormItemIdsEarly = [
    ...new Set(
      dewormListEarly
        .map((v) => (v as Record<string, unknown>).hub_inventory_item_id as string | null)
        .filter(Boolean) as string[],
    ),
  ];
  if (vaxItemIds.length > 0 || dewormItemIdsEarly.length > 0) {
    const invIds = [...new Set([...vaxItemIds, ...dewormItemIdsEarly])];
    const { data: invItems } = await supabaseAdmin
      .from('hub_inventory_items')
      .select('id, sale_amount')
      .in('id', invIds);
    for (const row of invItems ?? []) {
      const r = row as { id: string; sale_amount: number };
      vaxPriceByItemId.set(r.id, Number(r.sale_amount));
      dewormPriceByItemId.set(r.id, Number(r.sale_amount));
    }
  }
  for (const vax of vaxRows ?? []) {
    const vaxRow = vax as Record<string, unknown>;
    const itemId = vaxRow.hub_inventory_item_id as string | null;
    let amount = typeof vaxRow.price === 'number' ? vaxRow.price : 0;
    if ((!amount || amount <= 0) && itemId) {
      amount = vaxPriceByItemId.get(itemId) ?? 0;
    }
    allItems.push({
      pet_id: petId,
      item_kind: 'product',
      hub_service_type_id: null,
      hub_inventory_item_id: itemId,
      hub_inventory_lot_id: (vaxRow.hub_inventory_lot_id as string | null) ?? null,
      description: `Vacina: ${String(vaxRow.vaccine_name || 'Vacina')}`,
      quantity: 1,
      unit_amount: amount,
      discount_amount: 0,
      line_total: amount,
      service_date: null,
      origin_type: 'vaccination',
      origin_id: vaxRow.id as string,
      sort_order: allItems.length,
    });
    subtotal += amount;
  }

  // 2b. Vermifugação clínica neste encounter (cobrança pelo sale_amount do medicamento)
  const dewormList = dewormListEarly;
  for (const raw of dewormList) {
    const row = raw as Record<string, unknown>;
    const itemId = row.hub_inventory_item_id as string | null;
    let amount = typeof row.price === 'number' ? row.price : 0;
    if ((!amount || amount <= 0) && itemId) {
      amount = dewormPriceByItemId.get(itemId) ?? 0;
    }
    allItems.push({
      pet_id: petId,
      item_kind: 'product',
      hub_service_type_id: null,
      hub_inventory_item_id: itemId,
      hub_inventory_lot_id: (row.hub_inventory_lot_id as string | null) ?? null,
      description: `Vermífugo: ${String(row.product_name || 'Vermifugação')}`,
      quantity: 1,
      unit_amount: amount,
      discount_amount: 0,
      line_total: amount,
      service_date: null,
      origin_type: 'deworming',
      origin_id: row.id as string,
      sort_order: allItems.length,
    });
    subtotal += amount;
  }

  // 3. Prescription items administered in clinic (NOT home_use)
  // These are items where the patient received medication at the clinic.
  const { data: rxRows } = rxPrefetch;
  for (const rx of rxRows ?? []) {
    const rxRow = rx as Record<string, unknown>;
    const rxItems = (rxRow.hub_prescription_items as Record<string, unknown>[] | null) ?? [];
    for (const item of rxItems) {
      // Only include items that are NOT for home use (clinic_administration or undefined administration)
      const administration = item.administration as string | null;
      if (administration === 'home_use') continue;
      const amount = typeof item.price === 'number' ? item.price : 0;
      const qty = typeof item.quantity === 'number' ? item.quantity : 1;
      allItems.push({
        pet_id: petId,
        item_kind: 'product',
        hub_service_type_id: null,
        hub_inventory_item_id: item.hub_inventory_item_id as string | null,
        hub_inventory_lot_id: null,
        description: `Medicamento (clinic): ${String(item.product_name || 'Medicamento')} ${qty} ${String(item.unit || 'un')}`,
        quantity: qty,
        unit_amount: amount,
        discount_amount: 0,
        line_total: round2(amount * qty),
        service_date: null,
        origin_type: 'prescription_item',
        origin_id: item.id as string,
        sort_order: allItems.length,
      });
      subtotal += round2(amount * qty);
    }
  }

  // 3b. Medicação aplicada na consulta — só o serviço cobrável (estoque é custo da clínica)
  const { data: medAdminRows, error: medAdminErr } = medAdminPrefetch;
  const medAdminList = medAdminErr && isMissingPostgrestRelation(medAdminErr) ? [] : medAdminRows ?? [];
  for (const raw of medAdminList) {
    const row = raw as Record<string, unknown>;
    const serviceAmount = Number(row.service_price ?? 0);
    allItems.push({
      pet_id: petId,
      item_kind: 'service',
      hub_service_type_id: (row.hub_service_type_id as string | null) ?? null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: `Aplicação: ${String(row.service_name || 'Medicação na consulta')}`,
      quantity: 1,
      unit_amount: serviceAmount,
      discount_amount: 0,
      line_total: serviceAmount,
      service_date: null,
      origin_type: 'medication_service',
      origin_id: row.id as string,
      sort_order: allItems.length,
    });
    subtotal += serviceAmount;
  }

  // 4. Serviços do grupo clinica lançados no atendimento (pedido de exame PDF não cobra).
  {
    const encSvcMerged = await mergeEncounterServicesIntoComandaItems({
      clinicId,
      items: allItems,
      subtotal,
      petId,
      encounterId,
    });
    allItems.length = 0;
    allItems.push(...encSvcMerged.items);
    subtotal = encSvcMerged.subtotal;
  }

  // 5. Serviços de cirurgia vinculados a este atendimento
  // Preferir a linha cirúrgica confirmada sobre o espelho da agenda (evita "Consulta R$0" + total errado).
  {
    const surgMerged = await mergeSurgeryServicesIntoComandaItems({
      clinicId,
      items: allItems,
      subtotal,
      petId,
      encounterId,
      appointmentId: apptId,
    });
    allItems.length = 0;
    allItems.push(...surgMerged.items);
    subtotal = surgMerged.subtotal;
  }

  // 6. Diárias e lançamentos de internação (encounter e/ou appointment espelhado)
  const hospBuilt = await loadHospitalizationComandaItems({
    clinicId,
    encounterId,
    appointmentId: apptId,
    defaultPetId: petId,
  });
  // Remove espelho de agenda (appointment_service de internação) quando há diária.
  const apptSvcIds = allItems
    .filter((it) => it.origin_type === 'appointment_service' && it.hub_service_type_id)
    .map((it) => it.hub_service_type_id as string);
  const groupById = await loadServiceGroupByIds(apptSvcIds);
  const dropped = dropAppointmentLinesReplacedByHospitalization(
    allItems,
    groupById,
    hospBuilt.items,
  );
  allItems.length = 0;
  allItems.push(...dropped.items);
  subtotal = round2(subtotal - dropped.removedTotal);

  for (const line of hospBuilt.items) {
    allItems.push({ ...line, sort_order: allItems.length });
  }
  subtotal = round2(subtotal + hospBuilt.subtotal);

  // Não re-lançar origens já faturadas noutra comanda (ex.: consulta paga na agenda).
  const hadItemsBeforeInvoicedDedupe = allItems.length > 0;
  const invoicedOrigins = await fetchInvoicedComandaItemOriginKeys(
    clinicId,
    allItems
      .map((it) => (it.origin_type && it.origin_id ? `${it.origin_type}:${it.origin_id}` : null))
      .filter((key): key is string => Boolean(key)),
  );
  if (invoicedOrigins.size > 0) {
    const kept: typeof allItems = [];
    let keptSubtotal = 0;
    for (const it of allItems) {
      const ot = it.origin_type;
      const oid = it.origin_id;
      if (ot && oid && invoicedOrigins.has(`${ot}:${oid}`)) continue;
      kept.push({ ...it, sort_order: kept.length });
      keptSubtotal = round2(keptSubtotal + Number(it.line_total ?? 0));
    }
    allItems.length = 0;
    allItems.push(...kept);
    subtotal = keptSubtotal;
  }

  // Fallback genérico só se o encounter nunca teve item cobrável.
  // Se os itens existiam e já foram faturados noutra comanda, devolve vazio (sem reabrir cobrança).
  if (allItems.length === 0 && !hadItemsBeforeInvoicedDedupe) {
    allItems.push({
      pet_id: petId,
      item_kind: 'fee',
      hub_service_type_id: null,
      hub_inventory_item_id: null,
      hub_inventory_lot_id: null,
      description: isCompleted
        ? 'Consulta / atendimento clínico'
        : 'Consulta / atendimento clínico (parcial)',
      quantity: 1,
      unit_amount: 0,
      discount_amount: 0,
      line_total: 0,
      service_date: null,
      origin_type: null,
      origin_id: null,
      sort_order: 0,
    });
    subtotal = 0;
  }

  return {
    items: allItems,
    subtotal: round2(subtotal),
    unit_id: (enc.unit_id as string) ?? null,
    guardian_id: guardianId,
    pet_id: petId,
  };
}

async function buildComandaItemsFromBoardingReservation(
  clinicId: string,
  reservationId: string,
  opts?: { allowIncomplete?: boolean },
): Promise<{
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  unit_id: string | null;
  guardian_id: string;
  pet_id: string | null;
}> {
  const { data: res, error } = await supabaseAdmin
    .from('hub_boarding_reservations')
    .select('*')
    .eq('id', reservationId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!res) throw new Error('NOT_FOUND');

  const guardianId = res.guardian_id as string | null;
  if (!guardianId) throw new Error('NO_GUARDIAN');
  if (res.billing_waived_at) throw new Error('WAIVED');
  if (!isBoardingStatusReadyForComanda(String(res.status ?? ''), opts)) {
    throw new Error('NOT_READY');
  }

  const unitId = (res.unit_id as string | null) ?? null;
  let cutoffTime: string | null = null;
  if (unitId) {
    const { data: settings } = await supabaseAdmin
      .from('hub_unit_boarding_settings')
      .select('checkout_cutoff_time')
      .eq('unit_id', unitId)
      .maybeSingle();
    cutoffTime = (settings?.checkout_cutoff_time as string | null | undefined) ?? null;
  }

  const { line, subtotal } = buildBoardingComandaLine(
    {
      id: reservationId,
      mode: res.mode as string,
      pet_id: res.pet_id as string | null,
      hub_service_type_id: (res.hub_service_type_id as string | null | undefined) ?? null,
      daycare_period: (res.daycare_period as string | null | undefined) ?? null,
      expected_check_in: res.expected_check_in as string | null,
      expected_check_out: res.expected_check_out as string | null,
      checked_in_at: res.checked_in_at as string | null,
      checked_out_at: res.checked_out_at as string | null,
      daily_rate_cents: res.daily_rate_cents as number | null,
    },
    { cutoffTime },
  );

  const { data: extraRows, error: extraErr } = await supabaseAdmin
    .from('hub_boarding_extras')
    .select('id, hub_service_type_id, description, quantity, unit_amount_cents, service_date, deleted_at')
    .eq('clinic_id', clinicId)
    .eq('hub_boarding_reservation_id', reservationId)
    .is('deleted_at', null)
    .order('created_at', { ascending: true });
  if (extraErr && !isMissingPostgrestRelation(extraErr)) throw new Error(extraErr.message);
  const extras = buildBoardingExtraLines(
    (extraErr ? [] : extraRows ?? []) as BoardingExtraInput[],
    (res.pet_id as string | null) ?? null,
  );

  return {
    items: [line, ...extras.lines],
    subtotal: round2(subtotal + extras.subtotal),
    unit_id: unitId,
    guardian_id: guardianId,
    pet_id: res.pet_id as string | null,
  };
}

/** Remove do snapshot do agendamento as linhas de hospedagem substituídas pelas diárias. */
async function dropAppointmentLinesReplacedByBoarding(
  clinicId: string,
  reservationId: string,
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[],
): Promise<{ items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[]; removedTotal: number }> {
  const serviceIds = [
    ...new Set(
      items
        .filter((it) => it.origin_type === 'appointment_service' && it.hub_service_type_id)
        .map((it) => it.hub_service_type_id as string),
    ),
  ];
  if (serviceIds.length === 0) return { items, removedTotal: 0 };

  const [{ data: types }, { data: res }] = await Promise.all([
    supabaseAdmin.from('hub_service_types').select('id, service_group').in('id', serviceIds),
    supabaseAdmin
      .from('hub_boarding_reservations')
      .select('*')
      .eq('id', reservationId)
      .eq('clinic_id', clinicId)
      .maybeSingle(),
  ]);
  const groupById = new Map(
    (types ?? []).map((t: { id: string; service_group: string | null }) => [t.id, t.service_group]),
  );
  const reservationServiceId = (res?.hub_service_type_id as string | null | undefined) ?? null;

  let removedTotal = 0;
  const kept = items.filter((it) => {
    if (it.origin_type !== 'appointment_service') return true;
    const sid = it.hub_service_type_id ?? null;
    const replaced = isAppointmentLineReplacedByBoarding(sid, sid ? groupById.get(sid) : null, reservationServiceId);
    if (replaced) removedTotal = round2(removedTotal + Number(it.line_total ?? 0));
    return !replaced;
  });
  return { items: kept.map((it, i) => ({ ...it, sort_order: i })), removedTotal };
}

function mapItemToReceivableLineKind(originType: string | null): 'appointment_service' | 'grooming_extra' | 'quote_line' | 'manual' {
  if (originType === 'appointment_service') return 'appointment_service';
  if (originType === 'grooming_extra') return 'grooming_extra';
  if (originType === 'quote_line') return 'quote_line';
  return 'manual';
}

/** Itens desejados na comanda conforme origem atual (para sync / antecipado). */
async function buildDesiredComandaSnapshot(
  clinicId: string,
  comanda: Record<string, unknown>,
  opts?: { preferredEncounter?: { id: string; completed: boolean; hub_case_id?: string | null } | null },
): Promise<{
  items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
  subtotal: number;
  unit_id: string | null;
  guardian_id: string;
  pet_id: string | null;
}> {
  const ot = String(comanda.origin_type ?? '');
  const oid = comanda.origin_id as string;
  if (ot === 'appointment') {
    // Preferir encounter (concluído ou em andamento) para sync ao vivo de medicação/vacina/etc.
    const preferredEnc =
      opts && 'preferredEncounter' in opts
        ? opts.preferredEncounter ?? null
        : await findPreferredEncounterForAppointment(clinicId, oid);
    const encId = preferredEnc?.id ?? null;
    if (encId) {
      const [encBuiltRaw, extrasBase, pickupLegsRes] = await Promise.all([
        buildComandaItemsFromEncounter(clinicId, encId, {
          allowIncomplete: !preferredEnc?.completed,
          appointmentId: oid,
        }),
        appendGroomingExtrasToAppointmentSnapshot(clinicId, oid, {
          items: [],
          subtotal: 0,
          unit_id: null,
          guardian_id: '',
          pet_id: null,
        }),
        supabaseAdmin
          .from('hub_appointments')
          .select('id, status')
          .eq('clinic_id', clinicId)
          .eq('parent_appointment_id', oid)
          .eq('appointment_kind', 'pickup_route')
          .is('deleted_at', null),
      ]);
      if (pickupLegsRes.error) throw new Error(pickupLegsRes.error.message);
      let encBuilt = encBuiltRaw;
      if (extrasBase.items.length) {
        encBuilt = {
          ...encBuilt,
          items: [...encBuilt.items, ...extrasBase.items.map((it, i) => ({
            ...it,
            pet_id: it.pet_id ?? encBuilt.pet_id,
            sort_order: encBuilt.items.length + i,
          }))],
          subtotal: round2(encBuilt.subtotal + extrasBase.subtotal),
        };
      }
      // Encounter não carrega L&T; pernas anexadas entram na comanda do appointment pai/bloco.
      return appendAttachedPickupLegsToComandaSnapshot(
        clinicId,
        oid,
        encBuilt,
        (pickupLegsRes.data ?? []) as Array<{ id: string; status?: string | null }>,
      );
    }

    let snapshot = await buildComandaItemsFromAppointment(clinicId, oid, { allowIncompleteStatus: true });
    const [snapshotWithGrooming, surgSvcList, hospForAppt, boardingId] = await Promise.all([
      appendGroomingExtrasToAppointmentSnapshot(clinicId, oid, snapshot),
      loadConfirmedSurgeryServiceRows({
        clinicId,
        encounterId: null,
        appointmentId: oid,
      }),
      loadHospitalizationComandaItems({
        clinicId,
        appointmentId: oid,
        defaultPetId: snapshot.pet_id,
      }),
      findBillableBoardingReservationForAppointment(clinicId, oid),
    ]);
    snapshot = snapshotWithGrooming;

    // Cirurgia ligada ao appointment: preferir hub_surgery_services confirmados.
    {
      const surgMerged = resolveSurgeryMergeIntoComandaItems({
        items: snapshot.items,
        subtotal: snapshot.subtotal,
        petId: snapshot.pet_id,
        surgSvcList,
      });
      snapshot = { ...snapshot, items: surgMerged.items, subtotal: surgMerged.subtotal };
    }

    // Internação ligada ao appointment (sem encounter): anexa diárias/charges.
    // Com encounter aberto/concluído o snapshot já veio de buildComandaItemsFromEncounter acima.
    {
      const svcIds = snapshot.items
        .filter((it) => it.origin_type === 'appointment_service' && it.hub_service_type_id)
        .map((it) => it.hub_service_type_id as string);
      const groupById = await loadServiceGroupByIds(svcIds);
      snapshot = mergeHospitalizationItemsIntoSnapshot(snapshot, hospForAppt.items, groupById);
    }

    if (boardingId) {
      const boardingBuilt = await buildComandaItemsFromBoardingReservation(clinicId, boardingId, {
        allowIncomplete: true,
      });
      const { items: apptItems, removedTotal } = await dropAppointmentLinesReplacedByBoarding(
        clinicId,
        boardingId,
        snapshot.items,
      );
      const base = apptItems.length;
      return {
        ...snapshot,
        items: [...apptItems, ...boardingBuilt.items.map((it, i) => ({ ...it, sort_order: base + i }))],
        subtotal: round2(snapshot.subtotal - removedTotal + boardingBuilt.subtotal),
      };
    }
    return snapshot;
  }
  if (ot === 'grooming_session') {
    const { data: session, error } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('grooming_stage, hub_appointment_id')
      .eq('id', oid)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!session) throw new Error('NOT_FOUND');
    if (isGroomingServiceOperationallyDone(String(session.grooming_stage ?? ''))) {
      return await buildComandaItemsFromGroomingSession(clinicId, oid);
    }
    const apptId = (session.hub_appointment_id as string | null) ?? null;
    if (apptId) {
      return await buildComandaItemsFromAppointment(clinicId, apptId, { allowIncompleteStatus: true });
    }
    throw new Error('NOT_READY');
  }
  if (ot === 'encounter') {
    const { data: enc } = await supabaseAdmin
      .from('hub_encounters')
      .select('status')
      .eq('id', oid)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    if (!enc) throw new Error('NOT_FOUND');
    if (String(enc.status) === 'completed') {
      return await buildComandaItemsFromEncounter(clinicId, oid);
    }
    return await buildComandaItemsFromEncounter(clinicId, oid, { allowIncomplete: true });
  }
  if (ot === 'quote') {
    const q = await buildComandaItemsFromQuote(clinicId, oid);
    return { ...q, pet_id: null };
  }
  if (ot === 'boarding_reservation') {
    return await buildComandaItemsFromBoardingReservation(clinicId, oid, { allowIncomplete: true });
  }
  throw new Error('NOT_FOUND');
}

const openComandaBodySchema = z
  .object({
    clinic_id: uuidStr,
    origin_type: z.enum([
      'appointment',
      'grooming_session',
      'quote',
      'encounter',
      'manual',
      'boarding_reservation',
      'package',
    ]),
    origin_id: uuidStr.optional(),
    package_id: uuidStr.optional(),
    pet_id: uuidStr.optional().nullable(),
    pet_ids: z.array(uuidStr).min(1).max(20).optional(),
    package_lines: z
      .array(
        z
          .object({
            package_id: uuidStr,
            pet_id: uuidStr,
          })
          .strict()
      )
      .min(1)
      .max(20)
      .optional(),
    guardian_id: uuidStr.optional().nullable(),
    unit_id: uuidStr.optional().nullable(),
    manual_lines: z
      .array(
        z
          .object({
            description: z.string().trim().min(1).max(300),
            quantity: z.number().positive().optional(),
            unit_amount: z.number().min(0),
            pet_id: uuidStr.optional().nullable(),
          })
          .strict()
      )
      .optional(),
    hub_case_id: uuidStr.optional().nullable(),
    hub_encounter_id: uuidStr.optional().nullable(),
    /** Recorte da gaveta de checkout — omite timeline, eventos e saldos de pacote. Default: checkout. */
    scope: z.enum(['checkout', 'full']).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    // origin_type manual: guardian_id e origin_id opcionais (venda avulsa de balcão)
    if (data.origin_type === 'manual') {
      return;
    }
    if (data.origin_type === 'package') {
      if (!data.guardian_id) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'guardian_id obrigatório para venda de pacote' });
      }
      const hasPackageLines = Boolean(data.package_lines?.length);
      const hasLegacyPackage = Boolean(data.package_id);
      if (!hasPackageLines && !hasLegacyPackage) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'package_lines ou package_id obrigatório para venda de pacote',
        });
      }
      if (hasPackageLines && hasLegacyPackage) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Use package_lines ou package_id + pet_ids, não ambos',
        });
      }
      if (hasPackageLines) {
        const seen = new Set<string>();
        for (const ln of data.package_lines ?? []) {
          const key = `${ln.package_id}:${ln.pet_id}`;
          if (seen.has(key)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: 'Não é possível repetir o mesmo pacote para o mesmo pet na venda',
            });
            break;
          }
          seen.add(key);
        }
      }
    } else if (!data.origin_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'origin_id obrigatório para esta origem' });
    }
  });

export const postHubComandaOpen = async (req: Request, res: Response) => {
  try {
    const parsed = openComandaBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.error.flatten() });
    }
    const b = parsed.data;
    const { clinic_id, hub_case_id, hub_encounter_id } = b;
    // Abrir comanda devolve o recorte de checkout: a ficha completa é GET /comandas/:id.
    const detailScope = b.scope === 'full' ? 'full' : 'checkout';
    const loadOpenDetail = (id: string) =>
      getHubComandaDetailPayload(id, clinic_id, { scope: detailScope });
    let origin_type = b.origin_type;
    let effectiveOriginId =
      origin_type === 'manual'
        ? (b.origin_id ?? randomUUID())
        : origin_type === 'package'
          ? (b.origin_id ?? newPurchaseGroupId())
          : (b.origin_id as string);

    // Hotel/Creche: com reserva cobrável (ativa ou checked_out), preferir boarding_reservation
    // e reutilizar comanda appointment já aberta quando existir.
    // Banho: com sessão ligada, preferir grooming_session (origem canônica) para colidir no unique index.
    /** Agendamento original para trava de fatura em série (antes de remap boarding/grooming). */
    let seriesGuardAppointmentId: string | null =
      origin_type === 'appointment' ? effectiveOriginId : null;
    let checkedOpenAtStart = false;

    let preferredEncounterForSnapshot:
      | { id: string; completed: boolean; hub_case_id: string | null }
      | null
      | undefined;
    let guardsDoneAtStart = false;

    if (origin_type === 'appointment') {
      checkedOpenAtStart = true;
      const appointmentOriginId = effectiveOriginId;
      const { findLinkedGroomingSessionIdForAppointment } = await import('./groomingOriginKeys');
      const [
        existingApptOrLinked,
        billableBoarding,
        linkedSession,
        seriesGuardAtStart,
        alreadyBilledAtStart,
        preferredEncAtStart,
      ] = await Promise.all([
        resolveExistingOpenComandaIdForOpen(clinic_id, 'appointment', appointmentOriginId),
        findBillableBoardingReservationForAppointment(clinic_id, appointmentOriginId),
        findLinkedGroomingSessionIdForAppointment(clinic_id, appointmentOriginId),
        isAppointmentPendingPeriodicSeriesInvoice(appointmentOriginId),
        originAlreadyHasCharge(clinic_id, 'appointment', appointmentOriginId),
        findPreferredEncounterForAppointment(clinic_id, appointmentOriginId),
      ]);
      if (existingApptOrLinked) {
        const detail = await loadOpenDetail(existingApptOrLinked);
        return res.status(200).json(detail);
      }
      if (seriesGuardAtStart.seriesInvoiceComandaId) {
        const detail = await loadOpenDetail(seriesGuardAtStart.seriesInvoiceComandaId);
        return res.status(200).json(detail);
      }
      if (seriesGuardAtStart.pending) {
        return res.status(409).json({
          code: 'SERIES_PERIODIC_PENDING',
          error:
            'Esta ocorrência faz parte de uma série com fatura mensal. A cobrança será lançada na fatura da série, não no caixa do dia.',
        });
      }
      if (alreadyBilledAtStart) {
        return res.status(409).json({ error: 'Já existe cobrança para esta origem' });
      }
      if (billableBoarding) {
        origin_type = 'boarding_reservation';
        effectiveOriginId = billableBoarding;
      } else if (linkedSession) {
        origin_type = 'grooming_session';
        effectiveOriginId = linkedSession;
      } else {
        preferredEncounterForSnapshot = preferredEncAtStart;
      }
      guardsDoneAtStart = true;
    } else if (origin_type === 'grooming_session') {
      const { data: sess } = await supabaseAdmin
        .from('hub_grooming_sessions')
        .select('hub_appointment_id')
        .eq('id', effectiveOriginId)
        .eq('clinic_id', clinic_id)
        .maybeSingle();
      seriesGuardAppointmentId =
        ((sess as { hub_appointment_id?: string | null } | null)?.hub_appointment_id as string | null) ??
        null;
    }

    if (!guardsDoneAtStart) {
      const seriesGuardPromise = seriesGuardAppointmentId
        ? isAppointmentPendingPeriodicSeriesInvoice(seriesGuardAppointmentId)
        : Promise.resolve({ pending: false, seriesInvoiceComandaId: null as string | null });
      const billedPromise =
        origin_type !== 'manual'
          ? originAlreadyHasCharge(clinic_id, origin_type, effectiveOriginId)
          : Promise.resolve(false);
      const [seriesGuard, alreadyBilled] = await Promise.all([seriesGuardPromise, billedPromise]);
      if (seriesGuard.seriesInvoiceComandaId) {
        const detail = await loadOpenDetail(seriesGuard.seriesInvoiceComandaId);
        return res.status(200).json(detail);
      }
      if (seriesGuard.pending) {
        return res.status(409).json({
          code: 'SERIES_PERIODIC_PENDING',
          error:
            'Esta ocorrência faz parte de uma série com fatura mensal. A cobrança será lançada na fatura da série, não no caixa do dia.',
        });
      }
      if (alreadyBilled) {
        return res.status(409).json({ error: 'Já existe cobrança para esta origem' });
      }
    }

    if (
      !checkedOpenAtStart &&
      (origin_type === 'appointment' ||
        origin_type === 'grooming_session' ||
        origin_type === 'encounter' ||
        origin_type === 'boarding_reservation' ||
        origin_type === 'quote')
    ) {
      const existingId = await resolveExistingOpenComandaIdForOpen(clinic_id, origin_type, effectiveOriginId);
      if (existingId) {
        const detail = await loadOpenDetail(existingId);
        return res.status(200).json(detail);
      }
    }

    if (!checkedOpenAtStart) {
      const existingOpenId = await findOpenComandaIdForOriginAliases(
        clinic_id,
        origin_type,
        effectiveOriginId,
      );
      if (existingOpenId) {
        // Idempotente: reabrir a mesma comanda ativa (evita 409/500 no 2º «Gerar venda»).
        const detail = await loadOpenDetail(existingOpenId);
        return res.status(200).json(detail);
      }
    }

    const notesAppointmentId =
      seriesGuardAppointmentId ?? (origin_type === 'appointment' ? effectiveOriginId : null);
    const notesPromise = notesAppointmentId
      ? fetchAppointmentFinancialNotesForComanda(clinic_id, notesAppointmentId)
      : Promise.resolve(null);
    const completedEncounterPromise =
      !hub_encounter_id && origin_type === 'appointment'
        ? preferredEncounterForSnapshot !== undefined
          ? Promise.resolve(
              preferredEncounterForSnapshot?.completed ? preferredEncounterForSnapshot.id : null,
            )
          : findLatestCompletedEncounterIdForAppointment(clinic_id, effectiveOriginId)
        : Promise.resolve(null as string | null);
    // Evita unhandled rejection se o snapshot falhar antes do await.
    void notesPromise.then(
      () => undefined,
      () => undefined,
    );
    void completedEncounterPromise.then(
      () => undefined,
      () => undefined,
    );

    let built: {
      items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[];
      subtotal: number;
      unit_id: string | null;
      guardian_id: string | null;
      pet_id?: string | null;
    };

    if (origin_type === 'manual') {
      const lines = b.manual_lines ?? [];
      const contextPetId = b.pet_id ?? null;
      const items: Omit<ComandaItemInsert, 'clinic_id' | 'comanda_id'>[] = [];
      let subtotal = 0;
      let sort = 0;
      for (const ln of lines) {
        const qty = Number(ln.quantity ?? 1);
        const unit = round2(ln.unit_amount);
        const lineTotal = round2(qty * unit);
        subtotal += lineTotal;
        items.push({
          pet_id: ln.pet_id ?? contextPetId,
          item_kind: 'service',
          hub_service_type_id: null,
          hub_inventory_item_id: null,
          hub_inventory_lot_id: null,
          description: ln.description,
          quantity: qty,
          unit_amount: unit,
          discount_amount: 0,
          line_total: lineTotal,
          service_date: null,
          origin_type: 'manual_line',
          origin_id: null,
          sort_order: sort++,
        });
      }
      let unitId = b.unit_id ?? null;
      if (!unitId) unitId = await resolveClinicDefaultUnitId(clinic_id);
      built = {
        items,
        subtotal: round2(subtotal),
        unit_id: unitId,
        guardian_id: b.guardian_id ?? null,
        pet_id: contextPetId,
      };
    } else if (origin_type === 'appointment') {
      built = await buildDesiredComandaSnapshot(
        clinic_id,
        {
          origin_type: 'appointment',
          origin_id: effectiveOriginId,
        },
        preferredEncounterForSnapshot !== undefined
          ? { preferredEncounter: preferredEncounterForSnapshot }
          : undefined,
      );
    } else if (origin_type === 'grooming_session') {
      const { data: sess, error: sessErr } = await supabaseAdmin
        .from('hub_grooming_sessions')
        .select('grooming_stage, hub_appointment_id, unit_id, guardian_id')
        .eq('id', effectiveOriginId)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (sessErr) throw new Error(sessErr.message);
      if (!sess) throw new Error('NOT_FOUND');
      if (isGroomingServiceOperationallyDone(String(sess.grooming_stage ?? ''))) {
        built = await buildComandaItemsFromGroomingSession(clinic_id, effectiveOriginId);
      } else {
        const apptId = sess.hub_appointment_id as string | null;
        if (apptId) {
          // Pagamento antecipado com agendamento — usar itens do agendamento como rascunho
          const apptBuilt = await buildComandaItemsFromAppointment(clinic_id, apptId, { allowIncompleteStatus: true });
          built = {
            ...apptBuilt,
            unit_id: (sess.unit_id as string | null) ?? apptBuilt.unit_id,
          };
        } else {
          // Walk-in antecipado — sem agendamento, criar item de placeholder com o tutor da sessão
          const guardianId = sess.guardian_id as string | null;
          if (!guardianId) throw new Error('NO_GUARDIAN');
          built = {
            items: [
              {
                pet_id: null,
                item_kind: 'fee' as const,
                hub_service_type_id: null,
                hub_inventory_item_id: null,
                hub_inventory_lot_id: null,
                description: 'Banho e Tosa (avulso — antecipado)',
                quantity: 1,
                unit_amount: 0,
                discount_amount: 0,
                line_total: 0,
                service_date: null,
                origin_type: null,
                origin_id: null,
                sort_order: 0,
              },
            ],
            subtotal: 0,
            unit_id: (sess.unit_id as string | null) ?? null,
            guardian_id: guardianId,
            pet_id: null,
          };
        }
      }
    } else if (origin_type === 'quote') {
      built = await buildComandaItemsFromQuote(clinic_id, effectiveOriginId);
    } else if (origin_type === 'boarding_reservation') {
      // Hotel/Creche: permite comanda antecipada (antes do check-out operacional)
      built = await buildComandaItemsFromBoardingReservation(clinic_id, effectiveOriginId, {
        allowIncomplete: true,
      });
    } else if (origin_type === 'package') {
      const pkgBuilt = await buildComandaItemsFromPackagePurchase({
        clinicId: clinic_id,
        packageId: b.package_id as string,
        purchaseGroupId: effectiveOriginId,
        petId: b.pet_id ?? null,
        petIds: b.pet_ids,
        packageLines: b.package_lines?.map((ln) => ({ packageId: ln.package_id, petId: ln.pet_id })),
        guardianId: b.guardian_id as string,
        unitId: b.unit_id ?? null,
      });
      built = {
        items: pkgBuilt.items,
        subtotal: pkgBuilt.subtotal,
        unit_id: pkgBuilt.unit_id,
        guardian_id: pkgBuilt.guardian_id,
        pet_id: pkgBuilt.pet_id,
      };
    } else {
      // Encounter: permite comanda antecipada (allowIncomplete) para recebimento antes de concluir
      built = await buildComandaItemsFromEncounter(clinic_id, effectiveOriginId, { allowIncomplete: true });
    }

    const discount =
      origin_type === 'quote' && 'discount_amount' in built
        ? round2(Number((built as { discount_amount?: number }).discount_amount ?? 0))
        : 0;
    const total = round2(Math.max(0, built.subtotal - discount));

    let resolvedEncounterId =
      hub_encounter_id ?? (origin_type === 'encounter' ? effectiveOriginId : null);
    if (!resolvedEncounterId && origin_type === 'appointment') {
      resolvedEncounterId = await completedEncounterPromise;
    }
    let resolvedCaseId = hub_case_id ?? null;
    if (
      !resolvedCaseId &&
      resolvedEncounterId &&
      preferredEncounterForSnapshot?.id === resolvedEncounterId
    ) {
      resolvedCaseId = preferredEncounterForSnapshot.hub_case_id;
    }
    if (!resolvedCaseId && resolvedEncounterId) {
      const { data: encCase } = await supabaseAdmin
        .from('hub_encounters')
        .select('hub_case_id')
        .eq('id', resolvedEncounterId)
        .maybeSingle();
      resolvedCaseId = (encCase?.hub_case_id as string | null) ?? null;
    }

    const resolvedPetId =
      built.pet_id ??
      (built.items.map((it) => it.pet_id).find((pid): pid is string => Boolean(pid)) ?? null);

    // Isolamento multi-tenant: valida FKs efetivas (o que será persistido) antes de qualquer escrita.
    const [tenantCheck, inheritedAppointmentNotes] = await Promise.all([
      assertComandaPersistedTenantFks({
        clinicId: clinic_id,
        originType: origin_type,
        unitId: built.unit_id,
        guardianId: built.guardian_id,
        petIds: [resolvedPetId, ...built.items.map((it) => it.pet_id)],
        encounterId: resolvedEncounterId,
        caseId: resolvedCaseId,
      }),
      notesPromise,
    ]);
    if (!tenantCheck.ok) {
      return res.status(400).json({ error: tenantCheck.error });
    }

    // Herança pontual na criação (não no sync): orçamento.notes / agenda.financial_notes → caixa.
    let inheritedNotes: string | null =
      origin_type === 'quote' && 'notes' in built
        ? trimComandaNote((built as { notes?: string | null }).notes)
        : null;
    const inheritedClientNotes =
      origin_type === 'quote' && 'client_notes' in built
        ? trimComandaNote((built as { client_notes?: string | null }).client_notes)
        : null;
    if (!inheritedNotes && inheritedAppointmentNotes) {
      inheritedNotes = inheritedAppointmentNotes;
    }

    const { data: comanda, error: cErr } = await supabaseAdmin
      .from('hub_comandas')
      .insert({
        clinic_id,
        unit_id: built.unit_id,
        guardian_id: built.guardian_id,
        pet_id: resolvedPetId,
        origin_type,
        origin_id: effectiveOriginId,
        hub_case_id: resolvedCaseId,
        hub_encounter_id: resolvedEncounterId,
        status: 'aberta',
        financial_status: 'open',
        subtotal_amount: built.subtotal,
        discount_amount: discount,
        total_amount: total,
        notes: inheritedNotes,
        client_notes: inheritedClientNotes,
      })
      .select('id')
      .single();
    if (cErr || !comanda) {
      const errMsg = String(cErr?.message ?? '');
      const isActiveOriginRace =
        /uniq_hub_comandas_active_origin/i.test(errMsg) ||
        (/duplicate key/i.test(errMsg) && /active_origin|origin/i.test(errMsg));
      if (isActiveOriginRace && origin_type !== 'manual') {
        const racedId = await resolveExistingOpenComandaIdForOpen(clinic_id, origin_type, effectiveOriginId);
        if (racedId) {
          const detail = await loadOpenDetail(racedId);
          return res.status(200).json(detail);
        }
      }
      console.error('postHubComandaOpen', cErr);
      return res.status(500).json({ error: cErr?.message || 'Erro ao criar comanda' });
    }
    const comandaId = comanda.id as string;

    const rows = built.items.map((it) => comandaItemInsertRow(clinic_id, comandaId, it));

    if (rows.length > 0) {
      const { error: iErr } = await supabaseAdmin.from('hub_comanda_items').insert(rows);
      if (iErr) {
        await supabaseAdmin.from('hub_comandas').delete().eq('id', comandaId);
        return res.status(500).json({ error: iErr.message });
      }
    }

    const userId = req.user?.id ?? null;
    for (const row of rows) {
      void recordComandaItemAddedEvent({
        clinic_id,
        comanda_id: comandaId,
        item: {
          description: String(row.description),
          item_kind: String(row.item_kind),
          quantity: Number(row.quantity),
          unit_amount: Number(row.unit_amount),
          line_total: Number(row.line_total),
        },
        actor_user_id: userId,
        source: origin_type === 'manual' ? 'manual_open' : 'origin_open',
      });
    }

    const detail = await loadOpenDetail(comandaId);
    return res.status(201).json(detail);
  } catch (e: unknown) {
    const msg = (e as Error)?.message;
    if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Origem não encontrada' });
    if (msg === 'NOT_READY') return res.status(409).json({ error: 'Origem não está pronta para comanda' });
    if (msg === 'WAIVED') return res.status(409).json({ error: 'Marcado sem cobrança' });
    if (msg === 'NO_GUARDIAN') {
      return res.status(409).json({
        error:
          'Não é possível abrir a comanda sem tutor responsável. Associe tutor e pet ao atendimento ou vincule um caso clínico com pet/tutor cadastrado.',
      });
    }
    if (msg === 'NO_PET') {
      return res.status(409).json({
        error:
          'Não é possível abrir a comanda sem pet identificado. Vincule um pet ao atendimento ou ao caso clínico antes de abrir a comanda.',
      });
    }
    if (msg === 'ALREADY_BILLED') return res.status(409).json({ error: 'Orçamento já faturado' });
    if (msg === 'PACKAGE_INACTIVE') return res.status(409).json({ error: 'Pacote inativo' });
    if (msg === 'PET_NOT_FOUND') return res.status(404).json({ error: 'Pet não encontrado' });
    if (msg === 'DUPLICATE_PACKAGE_PET_LINE') {
      return res.status(400).json({ error: 'Não é possível repetir o mesmo pacote para o mesmo pet na venda' });
    }
    if (msg === 'PACKAGE_LINES_REQUIRED') {
      return res.status(400).json({ error: 'Informe ao menos uma linha de pacote' });
    }
    console.error('postHubComandaOpen', e);
    return res.status(500).json({ error: msg || 'Erro interno' });
  }
};

type AllowedGuardianRow = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  role: string;
};

async function listAllowedGuardiansForPetIds(petIds: string[]): Promise<AllowedGuardianRow[]> {
  if (!petIds.length) return [];
  const { data: links, error } = await supabaseAdmin
    .from('hub_pet_guardians')
    .select('guardian_id, role, hub_guardians(id, full_name, phone, email, deleted_at)')
    .in('pet_id', petIds);
  if (error) throw new Error(error.message);

  const byId = new Map<string, AllowedGuardianRow>();
  for (const row of links ?? []) {
    const gRaw = (row as Record<string, unknown>).hub_guardians;
    const g = (Array.isArray(gRaw) ? gRaw[0] : gRaw) as Record<string, unknown> | null;
    if (!g || g.deleted_at) continue;
    const gid = g.id as string;
    const role = String((row as Record<string, unknown>).role ?? '');
    const existing = byId.get(gid);
    if (existing) {
      if (role === 'primary' && existing.role !== 'primary') existing.role = 'primary';
      continue;
    }
    byId.set(gid, {
      id: gid,
      full_name: String(g.full_name ?? ''),
      phone: (g.phone as string | null) ?? null,
      email: (g.email as string | null) ?? null,
      role,
    });
  }
  return [...byId.values()].sort((a, b) => {
    if (a.role === 'primary' && b.role !== 'primary') return -1;
    if (b.role === 'primary' && a.role !== 'primary') return 1;
    return a.full_name.localeCompare(b.full_name, 'pt-BR');
  });
}

/** Subconjunto do detalhe usado pelo checkout / leave_pending (sem enriquecimento de UI). */
type ComandaHandoffSnapshot = {
  comanda: Record<string, unknown>;
  items: Record<string, unknown>[];
  open_item_ids: string[];
  active_receivable_ids: string[];
  balance_due: number;
  operational_complete: boolean;
};

/**
 * Versão enxuta de getHubComandaDetailPayload para checkout/handoff: pula eventos, timeline,
 * tutor/pet, saldos de pacote por item, taxas de cartão e aprovações pendentes.
 */
async function getHubComandaHandoffSnapshot(
  comandaId: string,
  clinicId: string,
): Promise<ComandaHandoffSnapshot> {
  const [comandaRes, itemsRes, linesRes] = await Promise.all([
    supabaseAdmin.from('hub_comandas').select('*').eq('id', comandaId).eq('clinic_id', clinicId).maybeSingle(),
    supabaseAdmin
      .from('hub_comanda_items')
      .select('*')
      .eq('comanda_id', comandaId)
      .order('sort_order', { ascending: true }),
    supabaseAdmin
      .from('hub_receivable_lines')
      .select('comanda_item_id, receivable_id')
      .eq('comanda_id', comandaId)
      .not('comanda_item_id', 'is', null),
  ]);
  const comanda = comandaRes.data as Record<string, unknown> | null;
  if (comandaRes.error || !comanda) throw new Error('NOT_FOUND');
  if (itemsRes.error) throw new Error(itemsRes.error.message);
  const items = (itemsRes.data ?? []) as Record<string, unknown>[];
  const lineRows = linesRes.data ?? [];

  const recIds = [...new Set(lineRows.map((r) => r.receivable_id as string))];
  const billsItemByRecId = new Map<string, boolean>();
  const listableRecById = new Map<string, boolean>();
  if (recIds.length) {
    const { data: recs, error: covErr } = await supabaseAdmin
      .from('hub_receivables')
      .select('id, status, returned_amount, cancel_rebill')
      .in('id', recIds);
    const coverageRows =
      covErr && String(covErr.message || '').includes('cancel_rebill')
        ? (
            await supabaseAdmin
              .from('hub_receivables')
              .select('id, status, returned_amount')
              .in('id', recIds)
          ).data
        : recs;
    for (const r of coverageRows ?? []) {
      const id = r.id as string;
      billsItemByRecId.set(id, receivableBillsComandaItem(r));
      listableRecById.set(id, receivableListableOnComanda(r));
    }
  }

  const invoicedItemIds = new Set<string>();
  for (const row of lineRows) {
    const cid = row.comanda_item_id as string;
    if (cid && billsItemByRecId.get(row.receivable_id as string)) invoicedItemIds.add(cid);
  }

  const [balancePayload, operational_complete] = await Promise.all([
    computeComandaBalancePayload(comandaId, clinicId),
    isOperationalCompleteForComanda(comanda),
  ]);

  return {
    comanda,
    items,
    open_item_ids: items.map((it) => it.id as string).filter((id) => !invoicedItemIds.has(id)),
    active_receivable_ids: recIds.filter((id) => listableRecById.get(id)),
    balance_due: balancePayload.balance_due,
    operational_complete,
  };
}

async function loadPackageBalancesByOpenServiceItems(opts: {
  clinicId: string;
  guardianId: string;
  items: Array<Record<string, unknown>>;
  openItemIds: string[];
}): Promise<Record<string, unknown[]>> {
  const openSet = new Set(opts.openItemIds);
  const candidates = opts.items.filter(
    (it) =>
      openSet.has(String(it.id)) &&
      String(it.item_kind) === 'service' &&
      Boolean(it.hub_service_type_id),
  );
  if (!candidates.length) return {};

  const appointmentServiceIds = [
    ...new Set(
      candidates
        .filter((it) => String(it.origin_type) === 'appointment_service' && it.origin_id)
        .map((it) => String(it.origin_id)),
    ),
  ];

  const coveredOriginIds = new Set<string>();
  const variantByServiceId = new Map<string, HubQuotePricingVariantInput | null>();
  if (appointmentServiceIds.length) {
    const [coveredRes, variantRes] = await Promise.all([
      supabaseAdmin
        .from('hub_series_invoice_items')
        .select('appointment_service_id, invoice:hub_series_invoices(status)')
        .in('appointment_service_id', appointmentServiceIds),
      supabaseAdmin
        .from('hub_appointment_services')
        .select('id, pricing_variant')
        .in('id', appointmentServiceIds),
    ]);
    for (const row of coveredRes.data ?? []) {
      const inv = row.invoice as { status?: string } | { status?: string }[] | null;
      const status = Array.isArray(inv) ? inv[0]?.status : inv?.status;
      if (status && status !== 'cancelled') {
        coveredOriginIds.add(String(row.appointment_service_id ?? ''));
      }
    }
    for (const row of variantRes.data ?? []) {
      const raw = row.pricing_variant;
      variantByServiceId.set(
        String(row.id),
        raw && typeof raw === 'object' && !Array.isArray(raw)
          ? (raw as HubQuotePricingVariantInput)
          : null,
      );
    }
  }

  const balances = await listActivePackageBalances({
    clinicId: opts.clinicId,
    guardianId: opts.guardianId,
  });
  const out: Record<string, unknown[]> = {};
  for (const it of candidates) {
    if (
      String(it.origin_type) === 'appointment_service' &&
      it.origin_id &&
      coveredOriginIds.has(String(it.origin_id))
    ) {
      continue;
    }
    const petId = (it.pet_id as string | null) ?? null;
    const serviceTypeId = String(it.hub_service_type_id);
    const lineVariant =
      String(it.origin_type) === 'appointment_service' && it.origin_id
        ? (variantByServiceId.get(String(it.origin_id)) ?? null)
        : null;
    const eligible = balances.filter((b) => {
      if (String(b.hub_service_type_id ?? '') !== serviceTypeId) return false;
      const balPet = b.pet_id as string | null;
      if (balPet && petId && balPet !== petId) return false;
      if (balPet && !petId) return false;
      const balVariant = (b.pricing_variant as HubQuotePricingVariantInput | null) ?? null;
      if (balVariant && !pricingVariantsEqual(balVariant, lineVariant)) return false;
      return true;
    });
    if (eligible.length) out[String(it.id)] = eligible;
  }
  return out;
}

async function loadReturnedComandaItemIds(
  clinicId: string,
  comandaId: string,
  recIds: string[],
): Promise<Set<string>> {
  const returnedComandaItemIds = new Set<string>();
  if (!recIds.length) return returnedComandaItemIds;
  const { data: returnEvents, error: retErr } = await supabaseAdmin
    .from('hub_product_return_events')
    .select('receivable_line_id')
    .eq('clinic_id', clinicId)
    .in('receivable_id', recIds);
  if (retErr && !/does not exist|schema cache|42P01/i.test(String(retErr.message))) {
    throw new Error(retErr.message);
  }
  const returnedLineIds = [
    ...new Set((returnEvents ?? []).map((r) => String(r.receivable_line_id ?? '')).filter(Boolean)),
  ];
  if (!returnedLineIds.length) return returnedComandaItemIds;
  const { data: returnedLines } = await supabaseAdmin
    .from('hub_receivable_lines')
    .select('id, comanda_item_id')
    .eq('comanda_id', comandaId)
    .in('id', returnedLineIds);
  for (const row of returnedLines ?? []) {
    const cid = row.comanda_item_id == null ? null : String(row.comanda_item_id);
    if (cid) returnedComandaItemIds.add(cid);
  }
  return returnedComandaItemIds;
}

export async function getHubComandaDetailPayload(
  comandaId: string,
  clinicId: string,
  opts?: { scope?: 'full' | 'checkout' },
) {
  const checkoutScope = opts?.scope === 'checkout';
  const [
    { data: comanda, error: cErr },
    { data: items, error: iErr },
    { data: lineRows },
  ] = await Promise.all([
    supabaseAdmin
      .from('hub_comandas')
      .select('*')
      .eq('id', comandaId)
      .eq('clinic_id', clinicId)
      .maybeSingle(),
    supabaseAdmin
      .from('hub_comanda_items')
      .select('*')
      .eq('comanda_id', comandaId)
      .order('sort_order', { ascending: true }),
    supabaseAdmin
      .from('hub_receivable_lines')
      .select('comanda_item_id, receivable_id')
      .eq('comanda_id', comandaId)
      .not('comanda_item_id', 'is', null),
  ]);
  if (cErr || !comanda) throw new Error('NOT_FOUND');
  if (iErr) throw new Error(iErr.message);

  const recIds = [...new Set((lineRows ?? []).map((r) => r.receivable_id as string))];
  /** Itens permanecem faturados salvo reissue (cancelamento puro que reabre cobrança). */
  const billsItemByRecId = new Map<string, boolean>();
  /** Listáveis na ficha: paid/pending/refunded + cancelled-com-devolução. */
  const listableRecById = new Map<string, boolean>();
  const comandaRow = comanda as Record<string, unknown>;
  const guardianId = comandaRow.guardian_id as string | null;
  const petId = comandaRow.pet_id as string | null;
  const petIds = [
    ...new Set(
      [
        ...(items ?? []).map((it) => it.pet_id as string | null),
        petId,
      ].filter((id): id is string => Boolean(id)),
    ),
  ];

  const loadReceivableCoverage = async (): Promise<ReceivableHeaderDiscountSource[]> => {
    if (!recIds.length) return [];
    const { data: recs, error: covErr } = await supabaseAdmin
      .from('hub_receivables')
      .select(
        'id, status, returned_amount, cancel_rebill, original_amount, final_amount, net_amount_at_sale, header_discount_applied, parent_receivable_id',
      )
      .in('id', recIds);
    const coverageRows =
      covErr &&
      (String(covErr.message || '').includes('cancel_rebill') ||
        String(covErr.message || '').includes('header_discount_applied'))
        ? (
            await supabaseAdmin
              .from('hub_receivables')
              .select('id, status, returned_amount, original_amount, final_amount, net_amount_at_sale')
              .in('id', recIds)
          ).data
        : recs;
    return (coverageRows ?? []) as ReceivableHeaderDiscountSource[];
  };

  const [
    integrityReceivables,
    balancePayload,
    cardFeeTotals,
    operational_complete,
    executorCheck,
    allowedGuardians,
    guRes,
    petRes,
    itemPetsRes,
    originStartsAt,
  ] = await Promise.all([
    loadReceivableCoverage(),
    computeComandaBalancePayload(comandaId, clinicId, {
      total_amount: comandaRow.total_amount,
      discount_amount: comandaRow.discount_amount,
      items: (items ?? []) as Array<{ id?: unknown; line_total?: unknown }>,
      lineRows: lineRows ?? [],
    }),
    checkoutScope
      ? Promise.resolve(EMPTY_CARD_FEE_TOTALS)
      : computeComandaCardFeeTotals(comandaId, clinicId).catch((e) => {
          // Colunas de taxa ausentes (migration 154) → zera sem quebrar o detail.
          console.warn('[hub_comandas] card fee totals skipped', e);
          return EMPTY_CARD_FEE_TOTALS;
        }),
    isOperationalCompleteForComanda(comandaRow),
    assertServiceLinesHaveExecutor(
      clinicId,
      (items ?? []).map((it) => ({
        origin_type: (it.origin_type as string | null) ?? null,
        origin_id: (it.origin_id as string | null) ?? null,
        line_kind: (it.item_kind as string | null) ?? null,
        description: (it.description as string | null) ?? null,
      })),
    ),
    checkoutScope ? Promise.resolve([]) : listAllowedGuardiansForPetIds(petIds),
    guardianId
      ? supabaseAdmin.from('hub_guardians').select('id, full_name, phone, email, tax_id').eq('id', guardianId).maybeSingle()
      : Promise.resolve({ data: null }),
    petId
      ? supabaseAdmin
          .from('hub_pets')
          .select('id, name, species, breed, size_tier, sex, avatar_url')
          .eq('id', petId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    petIds.length
      ? supabaseAdmin
          .from('hub_pets')
          .select('id, name, species, breed, size_tier, sex, avatar_url')
          .in('id', petIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    loadComandaOriginStartsAt(clinicId, comandaRow),
  ]);

  for (const r of integrityReceivables) {
    const id = (r as { id?: string }).id;
    if (!id) continue;
    billsItemByRecId.set(id, receivableBillsComandaItem(r));
    listableRecById.set(id, receivableListableOnComanda(r));
  }

  const invoicedItemIds = new Set<string>();
  for (const row of lineRows ?? []) {
    const cid = row.comanda_item_id as string;
    const rid = row.receivable_id as string;
    if (cid && billsItemByRecId.get(rid)) invoicedItemIds.add(cid);
  }

  const openItemIds = (items ?? []).map((it) => it.id as string).filter((id) => !invoicedItemIds.has(id));
  const activeReceivableIds = recIds.filter((id) => listableRecById.get(id));
  const {
    paid_total,
    balance_due,
    net_total,
    returned_amount,
    posted_total,
    line_refunds_total,
  } = balancePayload;
  const edit_scopes = computeComandaEditScopes(comandaRow, operational_complete, balance_due);
  let handoff_block_code: string | null = null;
  const executor_pending = !executorCheck.ok;
  if (operational_complete && executor_pending) handoff_block_code = 'COMMISSION_EXECUTOR_REQUIRED';
  const guardian = guRes.data
    ? {
        id: (guRes.data as Record<string, unknown>).id,
        full_name: (guRes.data as Record<string, unknown>).full_name,
        phone: (guRes.data as Record<string, unknown>).phone ?? null,
        email: (guRes.data as Record<string, unknown>).email ?? null,
        tax_id: (guRes.data as Record<string, unknown>).tax_id ?? null,
      }
    : null;
  const pet = petRes.data
    ? {
        id: (petRes.data as Record<string, unknown>).id,
        name: (petRes.data as Record<string, unknown>).name,
        species: (petRes.data as Record<string, unknown>).species,
        breed: (petRes.data as Record<string, unknown>).breed ?? null,
        size_tier: (petRes.data as Record<string, unknown>).size_tier,
        sex: (petRes.data as Record<string, unknown>).sex ?? null,
        avatar_url: (petRes.data as Record<string, unknown>).avatar_url ?? null,
      }
    : null;
  const petNameMap = new Map((itemPetsRes.data ?? []).map((p) => [p.id as string, p.name as string]));
  const petsById = new Map<string, Record<string, unknown>>();
  for (const p of itemPetsRes.data ?? []) {
    petsById.set(p.id as string, p);
  }
  if (petRes.data) {
    petsById.set(petRes.data.id as string, petRes.data as Record<string, unknown>);
  }
  const pets = [...petsById.values()]
    .map((p) => ({
      id: p.id as string,
      name: String(p.name ?? ''),
      species: String(p.species ?? ''),
      breed: (p.breed as string | null) ?? null,
      size_tier: String(p.size_tier ?? ''),
      sex: (p.sex as string | null) ?? null,
      avatar_url: (p.avatar_url as string | null) ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  const enrichedItems = (items ?? []).map((it) => ({
    ...it,
    pet_name: it.pet_id ? (petNameMap.get(it.pet_id as string) ?? null) : null,
  }));

  const encounterIdForPending =
    (comandaRow.hub_encounter_id as string | null) ||
    (String(comandaRow.origin_type) === 'encounter' ? (comandaRow.origin_id as string | null) : null);

  const shouldLoadPackageBalances =
    !checkoutScope &&
    Boolean(guardianId) &&
    String(comandaRow.origin_type) !== 'package' &&
    String(comandaRow.origin_type) !== 'series_invoice';

  const [
    packageBalancesByItemId,
    events,
    timelinePayments,
    returnedComandaItemIds,
    pending_price_approvals,
    saleDateEvents,
  ] = await Promise.all([
    shouldLoadPackageBalances
      ? loadPackageBalancesByOpenServiceItems({
          clinicId,
          guardianId: guardianId as string,
          items: enrichedItems as Array<Record<string, unknown>>,
          openItemIds,
        })
      : Promise.resolve({} as Record<string, unknown[]>),
    checkoutScope ? Promise.resolve([]) : listComandaEvents(comandaId, clinicId),
    checkoutScope
      ? Promise.resolve([])
      : listTimelinePaymentsForComanda(comandaId, clinicId).catch((e) => {
          console.warn('[hub_comandas] timeline payments skipped', e);
          return [] as Awaited<ReturnType<typeof listTimelinePaymentsForComanda>>;
        }),
    checkoutScope
      ? Promise.resolve(new Set<string>())
      : loadReturnedComandaItemIds(clinicId, comandaId, recIds),
    checkoutScope
      ? Promise.resolve([])
      : listPendingClinicalPriceApprovals(clinicId, encounterIdForPending),
    checkoutScope ? Promise.resolve([]) : loadComandaSaleDateEvents(clinicId, comandaId),
  ]);

  const historical_integrity_flags: HistoricalIntegrityFlag[] = checkoutScope
    ? []
    : [...collectReceivableNetSnapshotFlags(integrityReceivables)];
  if (!checkoutScope) {
    const headerDiscount = Number(comandaRow.discount_amount ?? 0);
    const openLinesGross = round2(
      (items ?? [])
        .filter((it) => openItemIds.includes(it.id as string))
        .reduce((s, it) => s + Number(it.line_total ?? 0), 0),
    );
    const allLinesGross = round2((items ?? []).reduce((s, it) => s + Number(it.line_total ?? 0), 0));
    const invoicedLinesTotal = round2(Math.max(0, allLinesGross - openLinesGross));
    const derived = computeConsumedHeaderDiscountForReceivables(integrityReceivables);
    if (
      isAmbiguousLegacyHeaderDiscount({
        consumedFromReceivables: derived,
        headerDiscount,
        receivables: integrityReceivables,
        invoicedLinesTotal,
      })
    ) {
      historical_integrity_flags.push({
        code: 'D7_AMBIGUOUS_HEADER_DISCOUNT',
        comanda_id: comandaId,
        detail:
          'header_discount_applied ausente/zero com derivado ambíguo; piso anti–fantasma consumiu o desconto de cabeçalho — revisar antes de reabrir adicionais.',
      });
    }
  }

  return {
    comanda: { ...comanda, guardian, pet },
    items: enrichedItems,
    pets,
    open_item_ids: openItemIds,
    invoiced_item_ids: [...invoicedItemIds],
    returned_item_ids: [...returnedComandaItemIds],
    active_receivable_ids: activeReceivableIds,
    paid_total,
    balance_due,
    /** Líquido vigente (recebíveis após devoluções + itens abertos). */
    net_total,
    returned_amount,
    posted_total,
    line_refunds_total,
    card_gross_total: cardFeeTotals.card_gross_total,
    card_fee_total: cardFeeTotals.card_fee_total,
    card_net_total: cardFeeTotals.card_net_total,
    card_without_fee_gross_total: cardFeeTotals.card_without_fee_gross_total,
    operational_complete,
    handoff_block_code,
    executor_pending,
    edit_scopes,
    allowed_guardians: allowedGuardians,
    package_balances_by_item_id: packageBalancesByItemId,
    events,
    /** Um lançamento por pagamento (não agregar métodos na timeline). */
    payments: timelinePayments,
    pending_price_approvals,
    /** Sinalização D1/D7 — sem auto-correção de histórico. */
    historical_integrity_flags,
    origin_starts_at: originStartsAt,
    sale_date_events: saleDateEvents,
  };
}

async function loadComandaOriginStartsAt(
  clinicId: string,
  comanda: Record<string, unknown>,
): Promise<string | null> {
  if (String(comanda.origin_type ?? '') !== 'appointment' || !comanda.origin_id) return null;
  const { data } = await supabaseAdmin
    .from('hub_appointments')
    .select('starts_at')
    .eq('clinic_id', clinicId)
    .eq('id', comanda.origin_id as string)
    .maybeSingle();
  return (data?.starts_at as string | null) ?? null;
}

async function loadComandaSaleDateEvents(clinicId: string, comandaId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_comanda_sale_date_events')
    .select('id, previous_sale_date, sale_date, reason, actor_user_id, created_at')
    .eq('clinic_id', clinicId)
    .eq('comanda_id', comandaId)
    .order('created_at', { ascending: true })
    .limit(50);
  if (error) {
    if (/does not exist|schema cache|hub_comanda_sale_date_events/i.test(error.message)) return [];
    throw new Error(error.message);
  }
  return data ?? [];
}

/** Preços clínicos ainda pendentes de aprovação financeira (não entram na comanda até confirmar). */
async function listPendingClinicalPriceApprovals(
  clinicId: string,
  encounterId: string | null,
): Promise<
  Array<{
    kind: 'surgery_service' | 'hospitalization_charge' | 'encounter_service';
    id: string;
    parent_id: string;
    service_name: string;
    unit_amount: number;
    quantity: number;
  }>
> {
  if (!encounterId) return [];
  const out: Array<{
    kind: 'surgery_service' | 'hospitalization_charge' | 'encounter_service';
    id: string;
    parent_id: string;
    service_name: string;
    unit_amount: number;
    quantity: number;
  }> = [];

  const { data: encSvcRows, error: encSvcErr } = await supabaseAdmin
    .from('hub_encounter_services')
    .select('id, hub_encounter_id, service_name, unit_amount, quantity')
    .eq('hub_encounter_id', encounterId)
    .eq('clinic_id', clinicId)
    .eq('billing_mode', 'charge')
    .eq('price_status', 'pending_approval')
    .is('deleted_at', null);
  if (!encSvcErr || !isMissingPostgrestRelation(encSvcErr)) {
    for (const raw of encSvcRows ?? []) {
      const row = raw as Record<string, unknown>;
      out.push({
        kind: 'encounter_service',
        id: row.id as string,
        parent_id: row.hub_encounter_id as string,
        service_name: String(row.service_name || 'Serviço clínico'),
        unit_amount: Number(row.unit_amount ?? 0),
        quantity: Number(row.quantity ?? 1) || 1,
      });
    }
  }

  const { data: surgeries, error: surgErr } = await supabaseAdmin
    .from('hub_surgeries')
    .select('id')
    .eq('hub_encounter_id', encounterId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null);
  if (!surgErr || !isMissingPostgrestRelation(surgErr)) {
    const surgeryIds = (surgeries ?? []).map((s) => (s as { id: string }).id);
    if (surgeryIds.length > 0) {
      const { data: rows, error } = await supabaseAdmin
        .from('hub_surgery_services')
        .select('id, surgery_id, service_name, unit_amount, quantity')
        .in('surgery_id', surgeryIds)
        .eq('clinic_id', clinicId)
        .eq('billing_mode', 'charge')
        .eq('price_status', 'pending_approval')
        .is('deleted_at', null);
      if (!error || !isMissingPostgrestRelation(error)) {
        for (const raw of rows ?? []) {
          const row = raw as Record<string, unknown>;
          out.push({
            kind: 'surgery_service',
            id: row.id as string,
            parent_id: row.surgery_id as string,
            service_name: String(row.service_name || 'Serviço de cirurgia'),
            unit_amount: Number(row.unit_amount ?? 0),
            quantity: Number(row.quantity ?? 1) || 1,
          });
        }
      }
    }
  }

  const { data: hosps, error: hospErr } = await supabaseAdmin
    .from('hub_hospitalizations')
    .select('id')
    .eq('hub_encounter_id', encounterId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null);
  if (!hospErr || !isMissingPostgrestRelation(hospErr)) {
    const hospIds = (hosps ?? []).map((h) => (h as { id: string }).id);
    if (hospIds.length > 0) {
      const { data: rows, error } = await supabaseAdmin
        .from('hub_hospitalization_charges')
        .select('id, hospitalization_id, service_name, unit_amount, quantity')
        .in('hospitalization_id', hospIds)
        .eq('clinic_id', clinicId)
        .eq('billing_mode', 'charge')
        .eq('price_status', 'pending_approval')
        .is('deleted_at', null);
      if (!error || !isMissingPostgrestRelation(error)) {
        for (const raw of rows ?? []) {
          const row = raw as Record<string, unknown>;
          out.push({
            kind: 'hospitalization_charge',
            id: row.id as string,
            parent_id: row.hospitalization_id as string,
            service_name: String(row.service_name || 'Lançamento de internação'),
            unit_amount: Number(row.unit_amount ?? 0),
            quantity: Number(row.quantity ?? 1) || 1,
          });
        }
      }
    }
  }

  return out;
}

async function loadComandaPdfPayload(comandaId: string, clinicId: string) {
  const detail = await getHubComandaDetailPayload(comandaId, clinicId);
  const comanda = detail.comanda as Record<string, unknown>;
  const { data: clinicRow } = await supabaseAdmin
    .from('clinics')
    .select('name, photo_url')
    .eq('id', clinicId)
    .maybeSingle();
  const guardianRaw = comanda.guardian as Record<string, unknown> | null;
  const pets = (detail.pets ?? []) as Array<Record<string, unknown>>;
  return {
    id: comanda.id as string,
    status: String(comanda.status ?? ''),
    subtotal_amount: Number(comanda.subtotal_amount ?? 0),
    discount_amount: Number(comanda.discount_amount ?? 0),
    total_amount: Number(comanda.total_amount ?? 0),
    opened_at: String(comanda.opened_at ?? comanda.created_at ?? new Date().toISOString()),
    closed_at: (comanda.closed_at as string | null) ?? null,
    guardian: guardianRaw
      ? {
          full_name: String(guardianRaw.full_name ?? ''),
          phone: (guardianRaw.phone as string | null) ?? null,
          email: (guardianRaw.email as string | null) ?? null,
          tax_id: (guardianRaw.tax_id as string | null) ?? null,
        }
      : null,
    clinic: clinicRow
      ? {
          name: (clinicRow as { name: string | null }).name,
          photo_url: (clinicRow as { photo_url: string | null }).photo_url ?? null,
        }
      : null,
    pets: pets.map((p) => ({
      id: String(p.id ?? ''),
      name: String(p.name ?? ''),
      species: String(p.species ?? '—'),
      breed: (p.breed as string | null) ?? null,
      size_tier: String(p.size_tier ?? ''),
    })),
    items: detail.items.map((it) => ({
      id: it.id as string,
      description: String(it.description ?? ''),
      quantity: Number(it.quantity ?? 1),
      unit_amount: Number(it.unit_amount ?? 0),
      discount_amount: Number(it.discount_amount ?? 0),
      line_total: Number(it.line_total ?? 0),
      sort_order: Number(it.sort_order ?? 0),
      pet_name: (it as Record<string, unknown>).pet_name as string | null | undefined,
    })),
    paid_total: detail.paid_total,
    balance_due: detail.balance_due,
    client_notes: (comanda.client_notes as string | null)?.trim() || null,
  };
}

export const ensureComandaPublicToken = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'id e clinic_id (UUID) obrigatórios' });
    }

    const { data: existing, error: fetchErr } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, clinic_id, public_token, deleted_at')
      .eq('id', idParsed.data)
      .eq('clinic_id', clinicParsed.data)
      .maybeSingle();
    if (fetchErr) return res.status(500).json({ error: fetchErr.message });
    if (!existing || existing.deleted_at) return res.status(404).json({ error: 'Comanda não encontrada' });

    let token = (existing as { public_token: string | null }).public_token;
    if (!token) {
      token = randomBytes(24).toString('base64url');
      const { error } = await supabaseAdmin
        .from('hub_comandas')
        .update({ public_token: token })
        .eq('id', idParsed.data);
      if (error) {
        console.error('ensureComandaPublicToken', error);
        return res.status(500).json({ error: 'Erro ao gerar token público' });
      }
    }
    return res.json({ public_token: token });
  } catch (e: unknown) {
    console.error('ensureComandaPublicToken', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const getPublicComanda = async (req: Request, res: Response) => {
  try {
    const token = String(req.params.token || '').trim();
    if (!token) return res.status(400).json({ error: 'Token inválido' });

    const { data: comanda, error } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, clinic_id, status, subtotal_amount, discount_amount, total_amount, opened_at, closed_at, guardian_id, public_token, deleted_at')
      .eq('public_token', token)
      .maybeSingle();
    if (error) {
      console.error('getPublicComanda', error);
      return res.status(500).json({ error: 'Erro ao carregar comanda' });
    }
    if (!comanda || comanda.deleted_at) return res.status(404).json({ error: 'Comanda não encontrada' });

    const clinicId = comanda.clinic_id as string;
    const detail = await getHubComandaDetailPayload(comanda.id as string, clinicId);
    const clinicBranding = await resolveClinicPublicBranding(clinicId);

    let payment_checkout_url: string | null = null;
    let payment_provider: 'infinitepay' | 'mercadopago' | null = null;
    try {
      const { data: intent } = await supabaseAdmin
        .from('hub_payment_intents')
        .select('checkout_url, status, valid_until, channel, provider')
        .eq('clinic_id', clinicId)
        .eq('source_type', 'comanda')
        .eq('source_id', comanda.id)
        .eq('status', 'open')
        .eq('channel', 'checkout_link')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      payment_checkout_url = resolvePublicCheckoutUrl(intent);
      payment_provider = payment_checkout_url
        ? intent?.provider === 'mercadopago'
          ? 'mercadopago'
          : 'infinitepay'
        : null;
    } catch {
      /* tabela pode não existir ainda */
    }

    return res.json(
      buildPublicComandaResponse({
        comanda: detail.comanda as Record<string, unknown>,
        items: (detail.items ?? []) as Record<string, unknown>[],
        pets: (detail.pets ?? []) as Record<string, unknown>[],
        paid_total: detail.paid_total,
        balance_due: detail.balance_due,
        clinicBranding,
        payment_checkout_url,
        payment_provider,
      }),
    );
  } catch (e: unknown) {
    console.error('getPublicComanda', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const getHubComandaPdf = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'id e clinic_id (UUID) obrigatórios' });
    }
    const payload = await loadComandaPdfPayload(idParsed.data, clinicParsed.data);
    await streamComandaPdf(res, payload);
    return;
  } catch (e: unknown) {
    if ((e as Error)?.message === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
    console.error('getHubComandaPdf', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** Cupom térmico (58/80mm) — largura vem de hub_clinic_settings.cupom_width_mm. */
export const getHubComandaCupomPdf = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'id e clinic_id (UUID) obrigatórios' });
    }
    const clinicId = clinicParsed.data;
    const [payload, settings] = await Promise.all([
      loadComandaPdfPayload(idParsed.data, clinicId),
      getOrCreateHubClinicSettings(clinicId),
    ]);
    streamComandaCupomPdf(res, payload, settings.cupom_width_mm);
    return;
  } catch (e: unknown) {
    if ((e as Error)?.message === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
    console.error('getHubComandaCupomPdf', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const getHubComandaDetail = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id);
    if (!idParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'id e clinic_id (UUID) obrigatórios' });
    }
    const detail = await getHubComandaDetailPayload(idParsed.data, clinicParsed.data, {
      scope: parseComandaDetailScope(req.query.scope),
    });
    return res.json(detail);
  } catch (e: unknown) {
    if ((e as Error)?.message === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
    console.error('getHubComandaDetail', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const applyPackageBodySchema = z
  .object({
    clinic_id: uuidStr,
    item_id: uuidStr,
    package_balance_id: uuidStr.nullable(),
    edit_context: comandaEditContextSchema,
  })
  .strict();

export const postHubComandaApplyPackage = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = applyPackageBodySchema.safeParse(req.body);
    if (!idParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.success ? undefined : parsed.error.flatten() });
    }
    const comandaId = idParsed.data;
    const { clinic_id, item_id, package_balance_id, edit_context } = parsed.data;
    await assertComandaEditAllowed(comandaId, clinic_id, edit_context);

    const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
    const item = (detail.items as Record<string, unknown>[]).find((it) => it.id === item_id);
    if (!item) return res.status(404).json({ error: 'Item não encontrado' });
    if ((detail.invoiced_item_ids as string[]).includes(item_id)) {
      return res.status(409).json({ error: 'Item já faturado' });
    }

    const comanda = detail.comanda as Record<string, unknown>;
    const guardianId = comanda.guardian_id as string;
    const petId = (item.pet_id as string | null) ?? null;
    const serviceTypeId = item.hub_service_type_id as string | null;

    let unitAmount = Number(item.unit_amount ?? 0);
    let lineTotal = Number(item.line_total ?? 0);
    let description = String(item.description ?? '');
    let balanceId: string | null = null;

    if (package_balance_id) {
      if (!serviceTypeId) return res.status(400).json({ error: 'Somente linhas de serviço podem usar pacote' });
      if (String(item.origin_type) === 'appointment_service' && item.origin_id) {
        const { data: covered } = await supabaseAdmin
          .from('hub_series_invoice_items')
          .select('id, invoice:hub_series_invoices(status)')
          .eq('appointment_service_id', item.origin_id as string)
          .limit(5);
        const active = (covered ?? []).some((row) => {
          const inv = row.invoice as { status?: string } | { status?: string }[] | null;
          const status = Array.isArray(inv) ? inv[0]?.status : inv?.status;
          return Boolean(status && status !== 'cancelled');
        });
        if (active) {
          return res.status(409).json({
            error: 'Este serviço já está coberto por fatura em série e não pode usar pacote',
          });
        }
      }
      const lineVariant = await resolveComandaItemPricingVariant(item as Record<string, unknown>);
      const balance = await findEligiblePackageBalance({
        clinicId: clinic_id,
        guardianId,
        petId,
        hubServiceTypeId: serviceTypeId,
        pricingVariant: lineVariant,
      });
      if (!balance || balance.id !== package_balance_id) {
        return res.status(409).json({ error: 'Saldo de pacote indisponível para este serviço' });
      }
      const balVariant = (balance.pricing_variant as HubQuotePricingVariantInput | null) ?? null;
      if (balVariant && !pricingVariantsEqual(balVariant, lineVariant)) {
        return res.status(409).json({ error: 'A opção de preço desta linha não corresponde ao pacote' });
      }
      const pkgEmbed = balance.hub_packages as { name?: string } | { name?: string }[] | null;
      const pkgName = Array.isArray(pkgEmbed) ? pkgEmbed[0]?.name : pkgEmbed?.name;
      const remaining = Number(balance.sessions_remaining ?? 0);
      const baseDesc = description.split(' — Pacote')[0].trim();
      description = `${baseDesc} — Pacote ${pkgName ?? ''} (${remaining} restantes)`.trim();
      unitAmount = 0;
      lineTotal = 0;
      balanceId = package_balance_id;
    } else if (String(item.origin_type) === 'appointment_service' && item.origin_id) {
      const { data: svc } = await supabaseAdmin
        .from('hub_appointment_services')
        .select('sale_amount_applied, hub_service_types(name, sale_amount)')
        .eq('id', item.origin_id as string)
        .maybeSingle();
      if (svc) {
        const st = svc.hub_service_types as
          | { name?: string; sale_amount?: number | null }
          | { name?: string; sale_amount?: number | null }[]
          | null;
        const stRow = Array.isArray(st) ? st[0] : st;
        unitAmount = resolveAppliedSaleAmount(svc.sale_amount_applied, stRow?.sale_amount);
        lineTotal = unitAmount;
        description = (stRow?.name as string) || description.split(' — Pacote')[0].trim();
      }
    } else if (String(item.origin_type) === 'grooming_extra' && item.origin_id) {
      const { data: extra } = await supabaseAdmin
        .from('hub_grooming_session_extras')
        .select('sale_amount_snapshot, name_snapshot')
        .eq('id', item.origin_id as string)
        .maybeSingle();
      if (extra) {
        unitAmount = round2(Number(extra.sale_amount_snapshot ?? 0));
        lineTotal = unitAmount;
        description = String(extra.name_snapshot ?? description.split(' — Pacote')[0].trim());
      }
    }

    const { error: uErr } = await supabaseAdmin
      .from('hub_comanda_items')
      .update({
        unit_amount: unitAmount,
        line_total: lineTotal,
        description,
        package_balance_id: balanceId,
      })
      .eq('id', item_id)
      .eq('comanda_id', comandaId);
    if (uErr) return res.status(500).json({ error: uErr.message });

    const openItems = (detail.items as Record<string, unknown>[])
      .filter((it) => !(detail.invoiced_item_ids as string[]).includes(it.id as string))
      .map((it) => (it.id === item_id ? { ...it, line_total: lineTotal } : it));
    const subtotal = round2(openItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
    const discount = Number(comanda.discount_amount ?? 0);
    const total = round2(Math.max(0, subtotal - discount));
    await supabaseAdmin
      .from('hub_comandas')
      .update({ subtotal_amount: subtotal, total_amount: total })
      .eq('id', comandaId)
      .eq('clinic_id', clinic_id);

    return res.json({ detail: await getHubComandaDetailPayload(comandaId, clinic_id) });
  } catch (e: unknown) {
    const msg = (e as Error)?.message;
    if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
    console.error('postHubComandaApplyPackage', e);
    return res.status(500).json({ error: msg || 'Erro interno' });
  }
};

/**
 * Monta CheckoutBillGroup[] + stockOuts a partir do detalhe da comanda e do plano de agrupamento.
 * Usado pelo settle (hub_settle_comanda) e por consumidores que precisem gerar grupos
 * no mesmo formato do /checkout. Não aplica side effects.
 */
export async function buildSettlementBillGroups(opts: {
  clinicId: string;
  comandaId: string;
  detail: Awaited<ReturnType<typeof getHubComandaDetailPayload>>;
  grouping: 'all' | 'by_pet' | 'manual';
  manualGroups?: Array<{ item_ids: string[] }> | null;
  tutorItemsGroupIndex?: number | null;
  dueDate?: string | null;
  userId: string | null;
}): Promise<
  | { ok: true; groups: CheckoutBillGroup[]; stockOuts: ReturnType<typeof buildCheckoutStockOuts>['stockOuts']; nonEmptyGroupIndices: number[] }
  | { ok: false; status: number; error: string; code?: string }
> {
  const { clinicId, comandaId, detail, grouping, manualGroups, tutorItemsGroupIndex, dueDate, userId } = opts;
  const comanda = detail.comanda as Record<string, unknown>;
  const openItemIds = detail.open_item_ids as string[];
  const allComandaItems = detail.items as Record<string, unknown>[];
  const items = allComandaItems.filter((it) => openItemIds.includes(it.id as string));
  if (!items.length) {
    return { ok: true, groups: [], stockOuts: [], nonEmptyGroupIndices: [] };
  }

  const itemById = new Map(items.map((it) => [it.id as string, it]));
  let groups: string[][] = [];
  if (grouping === 'all') {
    groups = [items.map((it) => it.id as string)];
  } else if (grouping === 'by_pet') {
    const byPet = new Map<string | null, string[]>();
    for (const it of items) {
      const pid = (it.pet_id as string | null) ?? null;
      if (!byPet.has(pid)) byPet.set(pid, []);
      byPet.get(pid)!.push(it.id as string);
    }
    const nullItems = byPet.get(null) ?? [];
    byPet.delete(null);
    for (const [, ids] of byPet) groups.push(ids);
    if (nullItems.length > 0) {
      const ti = tutorItemsGroupIndex ?? 0;
      if (groups.length === 0) groups.push([]);
      while (groups.length <= ti) groups.push([]);
      groups[ti] = [...(groups[ti] ?? []), ...nullItems];
    }
  } else {
    if (!manualGroups?.length) {
      return { ok: false, status: 400, error: 'manual_groups obrigatório para agrupamento manual' };
    }
    groups = manualGroups.map((g) => g.item_ids);
  }

  const allGrouped = new Set<string>();
  for (const g of groups) {
    for (const id of g) {
      if (allGrouped.has(id)) return { ok: false, status: 400, error: 'Item repetido entre grupos' };
      allGrouped.add(id);
      if (!itemById.has(id)) return { ok: false, status: 400, error: `Item inválido: ${id}` };
    }
  }
  for (const it of items) {
    if (!allGrouped.has(it.id as string)) {
      return { ok: false, status: 400, error: 'Todos os itens em aberto devem estar em algum grupo' };
    }
  }

  let unitId = (comanda.unit_id as string | null) ?? null;
  if (!unitId) unitId = await resolveClinicDefaultUnitId(clinicId);
  const guardianId = (comanda.guardian_id as string | null) ?? null;

  const openLinesGross = round2(items.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
  const allLinesGross = round2(allComandaItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
  const headerDiscount = Number(comanda.discount_amount ?? 0);
  const consumedHeaderDiscount = await loadConsumedHeaderDiscountForComanda(comandaId, clinicId, null, {
    headerDiscount,
    invoicedLinesTotal: round2(Math.max(0, allLinesGross - openLinesGross)),
  });
  const checkoutDiscountPool = openLinesHeaderDiscount({
    openLinesTotal: openLinesGross,
    allLinesTotal: allLinesGross,
    headerDiscount,
    openItemsCount: items.length,
    allItemsCount: allComandaItems.length,
    consumedHeaderDiscount,
  });
  let discountRemaining = checkoutDiscountPool;

  const billableGroupSubtotals = groups.map((gids) =>
    round2(gids.map((id) => itemById.get(id)!).reduce((s, it) => s + Number(it.line_total ?? 0), 0))
  );
  const billableGross = round2(billableGroupSubtotals.reduce((s, v) => s + Math.max(0, v), 0));

  const checkoutBillGroups: CheckoutBillGroup[] = [];
  const nonEmptyGroupIndices: number[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    const gids = groups[gi];
    const groupItems = gids.map((id) => itemById.get(id)!);
    const subtotal = billableGroupSubtotals[gi] ?? 0;
    if (subtotal <= 0.009) continue;

    let groupDiscount = 0;
    if (discountRemaining > 0 && billableGross > 0) {
      const isLastBillable =
        groups.slice(gi + 1).every((ids, idx) => (billableGroupSubtotals[gi + 1 + idx] ?? 0) <= 0.009);
      groupDiscount = isLastBillable
        ? discountRemaining
        : round2(Math.min(discountRemaining, (checkoutDiscountPool * subtotal) / billableGross));
      discountRemaining = round2(Math.max(0, discountRemaining - groupDiscount));
    }
    const finalAmount = round2(Math.max(0, subtotal - groupDiscount));

    const costByItem = await loadInventoryCostByItemId(clinicId, groupItems as Record<string, unknown>[]);
    const commissionByItem = await buildCommissionInsertFieldsForItems({
      clinicId,
      items: groupItems as Record<string, unknown>[],
      originalAmount: subtotal,
      netAmountAtSale: finalAmount,
      actingUserId: userId,
      allowActingUserAsSaleAuthor: false,
    });
    const lines: CheckoutBillLine[] = groupItems.map((it, sort) => {
      const lineKind =
        String(it.item_kind ?? '') === 'product'
          ? 'product'
          : mapItemToReceivableLineKind((it.origin_type as string | null) ?? null);
      const snap = commissionByItem.get(String(it.id));
      return {
        comanda_item_id: it.id as string,
        pet_id: (it.pet_id as string | null) ?? null,
        line_kind: lineKind,
        source_line_id: (it.origin_id as string | null) ?? null,
        hub_service_type_id: (it.hub_service_type_id as string | null) ?? null,
        hub_inventory_item_id: (it.hub_inventory_item_id as string | null) ?? null,
        hub_inventory_lot_id: (it.hub_inventory_lot_id as string | null) ?? null,
        description: String(it.description),
        quantity: Number(it.quantity ?? 1),
        unit_sale_amount: Number(it.unit_amount ?? 0),
        unit_cost_amount: productUnitCostSnapshot(costByItem, it as Record<string, unknown>),
        line_total: Number(it.line_total ?? 0),
        sort_order: sort,
        ...snapshotToInsertFields(snap),
      };
    });

    checkoutBillGroups.push({
      source_id: randomUUID(),
      unit_id: unitId,
      guardian_id: guardianId,
      original_amount: subtotal,
      final_amount: finalAmount,
      header_discount_applied: groupDiscount,
      due_date: dueDate ?? null,
      lines,
    });
    nonEmptyGroupIndices.push(gi);
  }

  const checkoutCostByItem = await loadInventoryCostByItemId(clinicId, items as Record<string, unknown>[]);
  const stockPlan = buildCheckoutStockOuts({
    comandaId,
    items: items as Record<string, unknown>[],
    costByItem: checkoutCostByItem,
    createdByUserId: userId,
  });
  if (stockPlan.error) return { ok: false, status: 400, error: stockPlan.error };

  return {
    ok: true,
    groups: checkoutBillGroups,
    stockOuts: stockPlan.stockOuts,
    nonEmptyGroupIndices,
  };
}

const checkoutBodySchema = z
  .object({
    clinic_id: uuidStr,
    grouping: z.enum(['all', 'by_pet', 'manual']),
    manual_groups: z.array(z.object({ item_ids: z.array(uuidStr) })).optional(),
    /** Índice do grupo (0-based) que recebe itens sem pet em modo by_pet */
    tutor_items_group_index: z.number().int().min(0).optional().nullable(),
    action: z.enum(['receive_now', 'leave_pending', 'cancel']),
    due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    /** advance: antecipado (comanda pode permanecer aberta até a operação concluir). */
    payment_timing: z.enum(['on_checkout', 'advance']).optional().default('on_checkout'),
    payments: z
      .array(
        z
          .object({
            group_index: z.number().int().min(0),
            amount: z.number().positive(),
            payment_method: hubPaymentMethodSchema,
            cash_session_id: uuidStr.optional().nullable(),
            installments: z.number().int().min(1).max(99).optional(),
            /** UUID por intenção de pagamento — retry/duplo clique não duplica hub_payments. */
            idempotency_key: uuidStr.optional().nullable(),
            /** Valor entregue em dinheiro (UI); não grava coluna — só validação/notes. */
            tendered_amount: z.number().positive().optional().nullable(),
          })
          .strict()
      )
      .optional(),
    waive_reason: z.string().trim().min(3).max(2000).optional(),
    sale_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    sale_date_reason: z.string().trim().max(2000).optional().nullable(),
    cash_disposition: z.enum(['drawer_today', 'already_closed']).optional().nullable(),
  })
  .strict();

export const postHubComandaCheckout = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = checkoutBodySchema.safeParse(req.body);
    if (!idParsed.success) {
      return res.status(400).json({ error: 'id inválido', details: idParsed.error.flatten() });
    }
    if (!parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.error.flatten() });
    }
    const comandaId = idParsed.data;
    const {
      clinic_id,
      grouping,
      manual_groups,
      tutor_items_group_index,
      action,
      due_date,
      payments,
      waive_reason,
      payment_timing,
      sale_date,
      sale_date_reason,
      cash_disposition,
    } = parsed.data;

    let detail = await getHubComandaHandoffSnapshot(comandaId, clinic_id);
    let comanda = detail.comanda;
    if (String(comanda.status) !== 'aberta') {
      return res.status(409).json({ error: 'Comanda não está aberta' });
    }

    let resolvedSale: Awaited<ReturnType<typeof resolveSaleDateForActor>> | null = null;
    let checkoutCashDisposition: 'drawer_today' | 'already_closed' | null = null;
    if (action !== 'cancel') {
      try {
        resolvedSale = await resolveSaleDateForActor({
          userId: req.user?.id ?? null,
          clinicId: clinic_id,
          saleDate: sale_date,
          reason: sale_date_reason,
        });
        checkoutCashDisposition = cashDispositionForPayments({
          payments: payments ?? [],
          saleIsPast: resolvedSale.isPast,
          disposition: cash_disposition,
        });
        if (resolvedSale.isPast) {
          await persistComandaSaleDate({
            clinicId: clinic_id,
            comandaId,
            resolved: resolvedSale,
            userId: req.user?.id ?? null,
          });
        }
      } catch (e) {
        const mapped = saleDateErrorPayload(e);
        if (mapped) return res.status(mapped.status).json(mapped.body);
        throw e;
      }
    }

    // G-04 (settle v1): se há recebíveis ativos com saldo (residual puro ou misto),
    // o /checkout não consegue combinar pagamento de recebível existente com novos recebíveis.
    // Nesse caso, redireciona a UI ao endpoint /settle, que roda tudo em UMA transação.
    if (action === 'receive_now') {
      const activeIds = (detail.active_receivable_ids as string[]) ?? [];
      const curBal = Number((detail as { balance_due?: number }).balance_due ?? 0);
      if (activeIds.length > 0 && curBal > 0.02) {
        try {
          const { isComandaSettleV1Enabled } = await import('./comandaSettlementTypes.js');
          if (isComandaSettleV1Enabled()) {
            return res.status(409).json({
              error: 'Use o endpoint /settle para receber o saldo da comanda.',
              code: 'MIXED_BALANCE_REQUIRES_SETTLE',
            });
          }
        } catch {
          // flag indisponível: segue fluxo legado
        }
        return res.status(409).json({
          error:
            'Recebimento unificado temporariamente indisponível para saldo misto. Fature os itens (deixar pendente) ou cobre o título individualmente.',
          code: 'MIXED_BALANCE_REQUIRES_SETTLE',
        });
      }
    }

    if (action === 'leave_pending') {
      const syncOutcome = await maybeSyncEmptyComandaForHandoff(
        comandaId,
        clinic_id,
        detail,
        req.user?.id ?? null,
      );
      detail = syncOutcome.detail;
      comanda = detail.comanda as Record<string, unknown>;
    }

    const items = (detail.items as Record<string, unknown>[]).filter((it) =>
      (detail.open_item_ids as string[]).includes(it.id as string)
    );

    if (items.length === 0 && action !== 'cancel') {
      const bal = Number((detail as { balance_due?: number }).balance_due ?? 0);
      const op = Boolean((detail as { operational_complete?: boolean }).operational_complete);
      if (action === 'receive_now' && bal <= 0.02 && op) {
        await tryAutoCloseComanda(comandaId, clinic_id);
        const { data: comandaFinal } = await supabaseAdmin.from('hub_comandas').select('*').eq('id', comandaId).single();
        return res.status(201).json({
          comanda: comandaFinal,
          receivable_ids: [],
          detail: await getHubComandaDetailPayload(comandaId, clinic_id),
        });
      }
      if (action === 'receive_now' && bal <= 0.02 && !op) {
        return res.status(409).json({
          error: 'Sem itens em aberto. Aguarde a conclusão do serviço para encerrar a comanda ou sincronize os itens.',
        });
      }
      if (action === 'leave_pending') {
        if (!due_date) {
          return res.status(400).json({ error: 'due_date obrigatório para deixar pendente' });
        }
        if (canHandoffExistingReceivables(detail)) {
          try {
            const receivableIds = await applyFinanceHandoffOnly(comandaId, clinic_id, detail, due_date);
            const { data: comandaFinal } = await supabaseAdmin
              .from('hub_comandas')
              .select('*')
              .eq('id', comandaId)
              .single();
            return res.status(201).json({
              comanda: comandaFinal,
              receivable_ids: receivableIds,
              detail: await getHubComandaDetailPayload(comandaId, clinic_id),
            });
          } catch (e: unknown) {
            if ((e as Error).message === 'HANDOFF_NOT_APPLICABLE') {
              return res.status(409).json({ error: 'Não há itens em aberto para faturar' });
            }
            throw e;
          }
        }
      }
      return res.status(409).json({ error: 'Não há itens em aberto para faturar' });
    }

    const userId = req.user?.id ?? null;

    if (action === 'cancel') {
      if (!waive_reason) {
        return res.status(400).json({ error: 'Informe waive_reason (motivo) para cancelar' });
      }
      const originType = String(comanda.origin_type);
      const originId = (comanda.origin_id as string | null) ?? null;
      if (originType !== 'manual' && originId) {
        const keys = await fetchActiveReceivableKeys(clinic_id);
        if (keys.has(`${originType}:${originId}`)) {
          return res.status(409).json({ error: 'Já existe cobrança; não é possível cancelar comanda desta forma' });
        }
      }
      const { waiveOriginAndCancelOpenComanda } = await import('./hubComandaOperationalCancel.js');
      await waiveOriginAndCancelOpenComanda({
        clinicId: clinic_id,
        comandaId,
        originType,
        originId,
        waiveReason: waive_reason,
      });
      return res.json({ ok: true, comanda: { ...comanda, status: 'cancelada' } });
    }

    if (action === 'leave_pending' && !due_date) {
      return res.status(400).json({ error: 'due_date obrigatório para deixar pendente' });
    }

    // Receber agora não depende do executor: a comissão fica congelada sem profissional
    // e é atribuída quando a execução for marcada (backfillServiceExecutorCommissionStaff).
    if (action === 'leave_pending') {
      const executorCheck = await assertServiceLinesHaveExecutor(clinic_id, items);
      if (!executorCheck.ok) {
        return res.status(409).json({
          error: executorCheck.message,
          code: 'COMMISSION_EXECUTOR_REQUIRED',
          missing: executorCheck.missing,
        });
      }
    }

    const itemById = new Map(items.map((it) => [it.id as string, it]));

    let groups: string[][] = [];
    if (grouping === 'all') {
      groups = [items.map((it) => it.id as string)];
    } else if (grouping === 'by_pet') {
      const byPet = new Map<string | null, string[]>();
      for (const it of items) {
        const pid = (it.pet_id as string | null) ?? null;
        if (!byPet.has(pid)) byPet.set(pid, []);
        byPet.get(pid)!.push(it.id as string);
      }
      const nullItems = byPet.get(null) ?? [];
      byPet.delete(null);
      for (const [, ids] of byPet) {
        groups.push(ids);
      }
      if (nullItems.length > 0) {
        const ti = tutor_items_group_index ?? 0;
        if (groups.length === 0) groups.push([]);
        while (groups.length <= ti) groups.push([]);
        groups[ti] = [...(groups[ti] ?? []), ...nullItems];
      }
    } else {
      if (!manual_groups?.length) {
        return res.status(400).json({ error: 'manual_groups obrigatório para agrupamento manual' });
      }
      groups = manual_groups.map((g) => g.item_ids);
    }

    const allGrouped = new Set<string>();
    for (const g of groups) {
      for (const id of g) {
        if (allGrouped.has(id)) return res.status(400).json({ error: 'Item repetido entre grupos' });
        allGrouped.add(id);
        if (!itemById.has(id)) return res.status(400).json({ error: `Item inválido: ${id}` });
      }
    }
    for (const it of items) {
      if (!allGrouped.has(it.id as string)) {
        return res.status(400).json({ error: 'Todos os itens em aberto devem estar em algum grupo' });
      }
    }

    const receivableIds: string[] = [];
    const postedPaymentIds: string[] = [];
    const nonEmptyGroupIndices: number[] = [];
    const stockMovementIds: string[] = [];
    let unitId = (comanda.unit_id as string | null) ?? null;
    if (!unitId) unitId = await resolveClinicDefaultUnitId(clinic_id);
    const guardianId = (comanda.guardian_id as string | null) ?? null;

    const allComandaItems = detail.items as Record<string, unknown>[];
    const openLinesGross = round2(items.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
    const allLinesGross = round2(allComandaItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
    const headerDiscount = Number(comanda.discount_amount ?? 0);
    const consumedHeaderDiscount = await loadConsumedHeaderDiscountForComanda(comandaId, clinic_id, null, {
      headerDiscount,
      invoicedLinesTotal: round2(Math.max(0, allLinesGross - openLinesGross)),
    });
    const checkoutDiscountPool = openLinesHeaderDiscount({
      openLinesTotal: openLinesGross,
      allLinesTotal: allLinesGross,
      headerDiscount,
      openItemsCount: items.length,
      allItemsCount: allComandaItems.length,
      consumedHeaderDiscount,
    });
    let discountRemaining = checkoutDiscountPool;

    const rollbackReceivables = async () => {
      // Pós-194: recuperação segura (estorno + cancel atômico). Sem hard-delete /
      // restoreHubCustomerCredit manual (evita FK/trigger e crédito 2x/órfão).
      const recovery = await recoverCheckoutAfterPartialFailure({
        clinicId: clinic_id,
        userId,
        receivableIds: [...receivableIds],
        postedPaymentIds: [...postedPaymentIds],
        reason: 'Rollback de checkout — falha intermediária',
      });
      if (recovery.errors.length) {
        console.error('rollbackReceivables recovery errors', recovery.errors);
      }
      receivableIds.length = 0;
      postedPaymentIds.length = 0;
      stockMovementIds.length = 0;
      if (String(comanda.origin_type) === 'quote' && comanda.origin_id) {
        await supabaseAdmin
          .from('hub_quotes')
          .update({ billing_state: 'awaiting_billing' })
          .eq('id', comanda.origin_id as string);
      }
    };

    const billableGroupSubtotals = groups.map((gids) =>
      round2(gids.map((id) => itemById.get(id)!).reduce((s, it) => s + Number(it.line_total ?? 0), 0))
    );
    const billableGross = round2(billableGroupSubtotals.reduce((s, v) => s + Math.max(0, v), 0));

    const checkoutBillGroups: CheckoutBillGroup[] = [];
    for (let gi = 0; gi < groups.length; gi++) {
      const gids = groups[gi];
      const groupItems = gids.map((id) => itemById.get(id)!);
      const subtotal = billableGroupSubtotals[gi] ?? 0;
      if (subtotal <= 0.009) continue;

      let groupDiscount = 0;
      if (discountRemaining > 0 && billableGross > 0) {
        const isLastBillable =
          groups.slice(gi + 1).every((ids, idx) => (billableGroupSubtotals[gi + 1 + idx] ?? 0) <= 0.009);
        groupDiscount = isLastBillable
          ? discountRemaining
          : round2(Math.min(discountRemaining, (checkoutDiscountPool * subtotal) / billableGross));
        discountRemaining = round2(Math.max(0, discountRemaining - groupDiscount));
      }
      const finalAmount = round2(Math.max(0, subtotal - groupDiscount));

      const costByItem = await loadInventoryCostByItemId(clinic_id, groupItems as Record<string, unknown>[]);
      const commissionByItem = await buildCommissionInsertFieldsForItems({
        clinicId: clinic_id,
        items: groupItems as Record<string, unknown>[],
        originalAmount: subtotal,
        netAmountAtSale: finalAmount,
        actingUserId: userId,
        // Checkout: só usa sold_by já gravado; não promove o caixa a vendedor.
        allowActingUserAsSaleAuthor: false,
      });
      const lines: CheckoutBillLine[] = groupItems.map((it, sort) => {
        const lineKind =
          String(it.item_kind ?? '') === 'product'
            ? 'product'
            : mapItemToReceivableLineKind((it.origin_type as string | null) ?? null);
        const snap = commissionByItem.get(String(it.id));
        return {
          comanda_item_id: it.id as string,
          pet_id: (it.pet_id as string | null) ?? null,
          line_kind: lineKind,
          source_line_id: (it.origin_id as string | null) ?? null,
          hub_service_type_id: (it.hub_service_type_id as string | null) ?? null,
          hub_inventory_item_id: (it.hub_inventory_item_id as string | null) ?? null,
          hub_inventory_lot_id: (it.hub_inventory_lot_id as string | null) ?? null,
          description: String(it.description),
          quantity: Number(it.quantity ?? 1),
          unit_sale_amount: Number(it.unit_amount ?? 0),
          unit_cost_amount: productUnitCostSnapshot(costByItem, it as Record<string, unknown>),
          line_total: Number(it.line_total ?? 0),
          sort_order: sort,
          ...snapshotToInsertFields(snap),
        };
      });

      checkoutBillGroups.push({
        source_id: randomUUID(),
        unit_id: unitId,
        guardian_id: guardianId,
        original_amount: subtotal,
        final_amount: finalAmount,
        header_discount_applied: groupDiscount,
        due_date: action === 'leave_pending' ? (due_date ?? null) : null,
        lines,
      });
      nonEmptyGroupIndices.push(gi);
    }

    const checkoutCostByItem = await loadInventoryCostByItemId(clinic_id, items as Record<string, unknown>[]);
    const stockPlan = buildCheckoutStockOuts({
      comandaId,
      items: items as Record<string, unknown>[],
      costByItem: checkoutCostByItem,
      createdByUserId: userId,
    });
    if (stockPlan.error) {
      return res.status(400).json({ error: stockPlan.error });
    }

    if (checkoutBillGroups.length > 0) {
      try {
        await assertFinancialWritesEnabled();
      } catch (e) {
        const err = e as Error & { status?: number; code?: string };
        return res.status(err.status ?? 503).json({
          error:
            err.message === 'FINANCIAL_WRITES_PAUSED'
              ? 'Escritas financeiras pausadas para manutenção/cutover. Tente novamente em instantes.'
              : err.message,
          code: err.code ?? 'FINANCIAL_WRITES_PAUSED',
        });
      }
      const billed = await billComandaCheckoutAtomic({
        clinicId: clinic_id,
        comandaId,
        createdByUserId: userId,
        groups: checkoutBillGroups,
        stockOuts: stockPlan.stockOuts,
      });
      if (!billed.ok) {
        return res.status(billed.status).json({
          error: billed.error,
          ...(billed.code ? { code: billed.code } : {}),
        });
      }
      receivableIds.push(...billed.receivableIds);
      stockMovementIds.push(...billed.movementIds);
      if (resolvedSale?.saleDate) {
        await applyCompetenceDateToReceivables({
          clinicId: clinic_id,
          receivableIds: billed.receivableIds,
          saleDate: resolvedSale.saleDate,
        });
      }
    }

    if (receivableIds.length === 0) {
      const hasPackageCoverage = items.some((it) => it.package_balance_id);
      if (hasPackageCoverage && (action === 'receive_now' || action === 'leave_pending')) {
        await redeemPackageBalancesOnCheckout({
          clinicId: clinic_id,
          comandaId,
          staffUserId: userId,
        });
        if (action === 'leave_pending') {
          await supabaseAdmin
            .from('hub_comandas')
            .update({ finance_handoff_at: new Date().toISOString() })
            .eq('id', comandaId)
            .eq('clinic_id', clinic_id);
        }
        await tryAutoCloseComanda(comandaId, clinic_id);
        const { data: comandaFinal } = await supabaseAdmin.from('hub_comandas').select('*').eq('id', comandaId).single();
        return res.status(201).json({
          comanda: comandaFinal,
          receivable_ids: [],
          detail: await getHubComandaDetailPayload(comandaId, clinic_id),
        });
      }
      return res.status(400).json({ error: 'Nenhum recebível gerado (valores zerados)' });
    }

    if (action === 'leave_pending') {
      await supabaseAdmin
        .from('hub_comandas')
        .update({ finance_handoff_at: new Date().toISOString() })
        .eq('id', comandaId)
        .eq('clinic_id', clinic_id);
    }

    const receivableIdForGroupIndex = (groupIndex: number): string | undefined => {
      const pos = nonEmptyGroupIndices.indexOf(groupIndex);
      return pos >= 0 ? receivableIds[pos] : undefined;
    };

    if (String(comanda.origin_type) === 'quote' && comanda.origin_id) {
      await supabaseAdmin
        .from('hub_quotes')
        .update({ billing_state: 'receivable_created' })
        .eq('id', comanda.origin_id as string)
        .eq('clinic_id', clinic_id);
    }

    if (String(comanda.origin_type) === 'package' && comanda.origin_id) {
      if (!guardianId) {
        await rollbackReceivables();
        return res.status(409).json({ error: 'Venda de pacote exige tutor na comanda.' });
      }
      const packagePurchaseLines = items
        .filter((it) => String(it.origin_type) === 'package_purchase' && it.origin_id)
        .map((it) => ({
          packageId: String(it.origin_id),
          petId: (it.pet_id as string | null) ?? null,
        }));
      if (packagePurchaseLines.length) {
        await fulfillPackagePurchasesOnComandaCheckout({
          clinicId: clinic_id,
          comandaId,
          purchaseGroupId: comanda.origin_id as string,
          guardianId,
          packagePurchaseLines,
          purchasedReceivableId: receivableIds[0] ?? null,
        });
      }
    }

    const hasServicePackageCoverage = items.some((it) => it.package_balance_id);
    if (hasServicePackageCoverage && String(comanda.origin_type) !== 'package') {
      await redeemPackageBalancesOnCheckout({
        clinicId: clinic_id,
        comandaId,
        staffUserId: userId,
      });
    }

    if (action === 'receive_now') {
      if (!payments?.length) {
        await rollbackReceivables();
        return res.status(400).json({ error: 'payments obrigatório para receber agora' });
      }

      if (payments.some((p) => p.payment_method === 'customer_credit') && !guardianId) {
        await rollbackReceivables();
        return res.status(409).json({ error: 'Comanda sem tutor — não é possível pagar com crédito.' });
      }

      const clinicSettings = await getOrCreateHubClinicSettings(clinic_id);
      for (const pay of payments) {
        try {
          assertPaymentMethodInList(pay.payment_method, clinicSettings.accepted_payment_methods);
        } catch (e) {
          await rollbackReceivables();
          if (e instanceof PaymentMethodNotAcceptedError) {
            return res.status(400).json({ error: e.message });
          }
          throw e;
        }
      }

      const expectedByGroup = new Map<number, number>();
      {
        let payDiscountRemaining = checkoutDiscountPool;
        for (let gi = 0; gi < groups.length; gi++) {
          const sub = billableGroupSubtotals[gi] ?? 0;
          if (sub <= 0.009) continue;
          let groupDiscount = 0;
          if (payDiscountRemaining > 0 && billableGross > 0) {
            const isLastBillable = groups
              .slice(gi + 1)
              .every((_ids, idx) => (billableGroupSubtotals[gi + 1 + idx] ?? 0) <= 0.009);
            groupDiscount = isLastBillable
              ? payDiscountRemaining
              : round2(Math.min(payDiscountRemaining, (checkoutDiscountPool * sub) / billableGross));
            payDiscountRemaining = round2(Math.max(0, payDiscountRemaining - groupDiscount));
          }
          expectedByGroup.set(gi, round2(Math.max(0, sub - groupDiscount)));
        }
      }
      const paidByGroup = new Map<number, number>();
      for (const pay of payments) {
        if (!receivableIdForGroupIndex(pay.group_index)) {
          await rollbackReceivables();
          return res.status(400).json({ error: `group_index inválido: ${pay.group_index}` });
        }
        paidByGroup.set(pay.group_index, round2((paidByGroup.get(pay.group_index) ?? 0) + pay.amount));
      }
      for (const [gi, expected] of expectedByGroup) {
        const got = paidByGroup.get(gi) ?? 0;
        if (got <= 0.009 || got > expected + 0.02) {
          await rollbackReceivables();
          return res.status(400).json({
            error: `Valor pago do grupo ${gi} deve ser entre 0,01 e ${expected.toFixed(2)} (recebido ${got.toFixed(2)})`,
          });
        }
      }

      for (const pay of payments) {
        const rid = receivableIdForGroupIndex(pay.group_index)!;

        const { data: recRow } = await supabaseAdmin.from('hub_receivables').select('final_amount, unit_id').eq('id', rid).single();

        const recUnit = recRow?.unit_id as string | null;
        const { insertPostedPaymentWithIdempotency, validatePaymentCashSession } = await import(
          './hubFinanceLedger.js'
        );
        const posting = resolveSalePaymentPosting({
          paymentMethod: pay.payment_method,
          saleDate: resolvedSale?.saleDate ?? null,
          reason: resolvedSale?.reason ?? null,
          cashDisposition: checkoutCashDisposition,
          cashSessionId: pay.cash_session_id ?? null,
        });
        let validatedCashSessionId = posting.cashSessionId;
        if (!posting.skipCashSession) {
          const cashCheck = await validatePaymentCashSession({
            clinicId: clinic_id,
            paymentMethod: pay.payment_method,
            cashSessionId: pay.cash_session_id ?? null,
            receivableUnitId: recUnit,
          });
          if (!cashCheck.ok) {
            await rollbackReceivables();
            return res.status(cashCheck.status).json({ error: cashCheck.error });
          }
          validatedCashSessionId = cashCheck.cash_session_id;
        }

        if (pay.payment_method === 'cash' && pay.tendered_amount != null) {
          const tendered = round2(Number(pay.tendered_amount));
          const recorded = round2(pay.amount);
          if (recorded > tendered + 0.009) {
            await rollbackReceivables();
            return res.status(400).json({
              error: 'Valor do pagamento em dinheiro não pode exceder o valor recebido (tendered).',
            });
          }
        }

        const idempotencyKey = pay.idempotency_key ?? null;

        if (pay.payment_method === 'customer_credit' && !guardianId) {
          await rollbackReceivables();
          return res.status(409).json({ error: 'Comanda sem tutor — não é possível pagar com crédito.' });
        }

        let tenderedAmount: number | null = null;
        let changeAmount: number | null = null;
        let paymentNotes: string | null = null;
        if (pay.payment_method === 'cash' && pay.tendered_amount != null) {
          tenderedAmount = round2(Number(pay.tendered_amount));
          const recorded = round2(pay.amount);
          changeAmount = round2(Math.max(0, tenderedAmount - recorded));
          if (changeAmount > 0.009) {
            paymentNotes = `Troco R$ ${changeAmount.toFixed(2)} (recebido R$ ${tenderedAmount.toFixed(2)})`;
          }
        }

        const inserted = await insertPostedPaymentWithIdempotency({
          clinicId: clinic_id,
          receivableId: rid,
          cashSessionId: validatedCashSessionId,
          amount: round2(pay.amount),
          paymentMethod: pay.payment_method,
          installments: pay.installments ?? 1,
          paymentDate: posting.paymentDate,
          effectivePaymentDate: posting.effectivePaymentDate,
          notes: paymentNotes,
          createdByUserId: userId,
          paymentTiming: payment_timing,
          postingKind: posting.postingKind,
          correctionReason: posting.correctionReason,
          correctedByUserId: posting.postingKind === 'historical_correction' ? userId : null,
          idempotencyKey,
          tenderedAmount,
          changeAmount,
        });
        if (!inserted.ok) {
          await rollbackReceivables();
          return res.status(inserted.status ?? 500).json({
            error: inserted.error,
            ...(inserted.existing ? { existing_payment: inserted.existing } : {}),
          });
        }
        // Crédito do tutor já é debitado na RPC hub_post_payment (com payment_id).
        // Não registrar restore manual — o rollback usa reversePaymentSoft.
        const payId = inserted.payment?.id ? String(inserted.payment.id) : '';
        if (payId && !inserted.replayed) {
          postedPaymentIds.push(payId);
        }

        const { recalculateReceivableFromPosted } = await import('./hubFinanceLedger.js');
        const nextStatus = await recalculateReceivableFromPosted(rid);
        if (nextStatus === 'paid') {
          void markHubAppointmentPaidFromReceivable({ clinicId: clinic_id, receivableId: rid });
        }
      }
    }

    await tryAutoCloseComanda(comandaId, clinic_id);

    const { data: comandaFresh } = await supabaseAdmin.from('hub_comandas').select('*').eq('id', comandaId).single();
    if (comandaFresh && String(comandaFresh.status) === 'aberta') {
      await refreshComandaFinancialStatus(comandaId, clinic_id, comandaFresh as Record<string, unknown>);
    }

    const { data: comandaFinal } = await supabaseAdmin.from('hub_comandas').select('*').eq('id', comandaId).single();

    return res.status(201).json({
      comanda: comandaFinal,
      receivable_ids: receivableIds,
      detail: await getHubComandaDetailPayload(comandaId, clinic_id),
    });
  } catch (e: unknown) {
    console.error('postHubComandaCheckout', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

type SyncEmptyHandoffOutcome = {
  detail: ComandaHandoffSnapshot;
  syncCode?: LeavePendingHandoffCode;
  syncError?: string;
};

/** Sincroniza a origem quando o handoff não encontra itens em aberto (comanda aberta cedo). */
async function maybeSyncEmptyComandaForHandoff(
  comandaId: string,
  clinicId: string,
  detail: ComandaHandoffSnapshot,
  actorUserId: string | null,
): Promise<SyncEmptyHandoffOutcome> {
  const originType = String((detail.comanda as Record<string, unknown>).origin_type ?? '');
  if (!originType || originType === 'manual') return { detail };
  if ((detail.open_item_ids as string[]).length > 0) return { detail };
  if (canHandoffExistingReceivables(detail)) return { detail };
  try {
    const synced = await applySyncComandaFromOrigin(clinicId, comandaId, {
      actor_user_id: actorUserId,
      edit_context: 'caixa',
    });
    return { detail: synced };
  } catch (e: unknown) {
    const msg = String((e as Error)?.message ?? e ?? '');
    if (msg === 'NOT_READY' || msg.includes('NOT_READY')) {
      const opDone = Boolean((detail as { operational_complete?: boolean }).operational_complete);
      if (!opDone) {
        return {
          detail,
          syncCode: 'OPERATIONAL_NOT_READY',
          syncError: 'Operação ainda não concluída — sincronize após finalizar o serviço',
        };
      }
      return {
        detail,
        syncCode: 'SYNC_NOT_READY',
        syncError: 'Origem ainda não está pronta para sincronizar itens',
      };
    }
    return {
      detail,
      syncCode: 'SYNC_NOT_READY',
      syncError: msg || 'Falha ao sincronizar itens da origem',
    };
  }
}

export type LeavePendingHandoffResult = {
  comanda_id: string;
  receivable_ids: string[];
  /** Comanda sem valor a faturar / já enviada — não é falha dura. */
  skipped?: boolean;
  error?: string;
  /** Código estável para a UI / auto-close (ex.: COMMISSION_EXECUTOR_REQUIRED). */
  code?: LeavePendingHandoffCode | string;
};

/**
 * Handoff leave_pending de uma comanda: recebível + linhas + finance_handoff_at.
 * Nunca cria recebível sem linhas (exceto handoff só de saldo já faturado).
 */
export async function leavePendingHandoffComanda(
  comandaId: string,
  clinicId: string,
  opts: { dueDate: string; userId?: string | null },
): Promise<LeavePendingHandoffResult> {
  const userId = opts.userId ?? null;
  const dueDate = opts.dueDate;
  const receivableIds: string[] = [];
  const stockMovementIds: string[] = [];

  const rollback = async () => {
    for (const mid of stockMovementIds) {
      await supabaseAdmin.from('hub_stock_movements').delete().eq('id', mid);
    }
    stockMovementIds.length = 0;
    for (const rid of receivableIds.splice(0)) {
      await supabaseAdmin.from('hub_receivable_lines').delete().eq('receivable_id', rid);
      await supabaseAdmin.from('hub_receivables').delete().eq('id', rid);
    }
  };

  try {
    let detail = await getHubComandaHandoffSnapshot(comandaId, clinicId);
    let comanda = detail.comanda;
    if (String(comanda.status) !== 'aberta') {
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        error: 'Comanda não está aberta',
        code: 'COMANDA_NOT_OPEN',
      };
    }
    if (comanda.finance_handoff_at) {
      return {
        comanda_id: comandaId,
        receivable_ids: (detail.active_receivable_ids as string[]) ?? [],
        skipped: true,
        code: 'ALREADY_HANDED_OFF',
      };
    }

    const syncOutcome = await maybeSyncEmptyComandaForHandoff(comandaId, clinicId, detail, userId);
    detail = syncOutcome.detail;
    comanda = detail.comanda as Record<string, unknown>;

    const items = (detail.items as Record<string, unknown>[]).filter((it) =>
      (detail.open_item_ids as string[]).includes(it.id as string),
    );

    if (items.length === 0) {
      if (canHandoffExistingReceivables(detail)) {
        const ids = await applyFinanceHandoffOnly(comandaId, clinicId, detail, dueDate);
        return { comanda_id: comandaId, receivable_ids: ids };
      }
      if (syncOutcome.syncCode) {
        return {
          comanda_id: comandaId,
          receivable_ids: [],
          skipped: true,
          error: syncOutcome.syncError ?? 'Origem ainda não está pronta para sincronizar itens',
          code: syncOutcome.syncCode,
        };
      }
      const opDone = Boolean((detail as { operational_complete?: boolean }).operational_complete);
      if (!opDone) {
        return {
          comanda_id: comandaId,
          receivable_ids: [],
          skipped: true,
          error: 'Operação ainda não concluída — sem itens em aberto para enviar ao financeiro',
          code: 'OPERATIONAL_NOT_READY',
        };
      }
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        skipped: true,
        error: 'Não há itens em aberto para enviar ao financeiro',
        code: 'NO_OPEN_ITEMS',
      };
    }

    const executorCheck = await assertServiceLinesHaveExecutor(clinicId, items);
    if (!executorCheck.ok) {
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        error: executorCheck.message,
        code: 'COMMISSION_EXECUTOR_REQUIRED',
      };
    }

    let unitId = (comanda.unit_id as string | null) ?? null;
    if (!unitId) unitId = await resolveClinicDefaultUnitId(clinicId);
    const guardianId = (comanda.guardian_id as string | null) ?? null;
    const subtotal = round2(items.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
    const allComandaItems = detail.items as Record<string, unknown>[];
    const allLinesGross = round2(allComandaItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
    const headerDiscount = Number(comanda.discount_amount ?? 0);
    const consumedHeaderDiscount = await loadConsumedHeaderDiscountForComanda(comandaId, clinicId, null, {
      headerDiscount,
      invoicedLinesTotal: round2(Math.max(0, allLinesGross - subtotal)),
    });
    const handoffDiscount = openLinesHeaderDiscount({
      openLinesTotal: subtotal,
      allLinesTotal: allLinesGross,
      headerDiscount,
      openItemsCount: items.length,
      allItemsCount: allComandaItems.length,
      consumedHeaderDiscount,
    });
    const finalAmount = round2(Math.max(0, subtotal - handoffDiscount));

    if (subtotal <= 0.009) {
      const hasPackageCoverage = items.some((it) => it.package_balance_id);
      if (hasPackageCoverage) {
        await redeemPackageBalancesOnCheckout({
          clinicId,
          comandaId,
          staffUserId: userId,
        });
        await supabaseAdmin
          .from('hub_comandas')
          .update({ finance_handoff_at: new Date().toISOString() })
          .eq('id', comandaId)
          .eq('clinic_id', clinicId);
        await tryAutoCloseComanda(comandaId, clinicId);
        return { comanda_id: comandaId, receivable_ids: [] };
      }
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        skipped: true,
        error: 'Nenhum recebível gerado (valores zerados)',
        code: 'ZERO_AMOUNT',
      };
    }

    const handoffCostByItem = await loadInventoryCostByItemId(clinicId, items as Record<string, unknown>[]);
    const commissionByItem = await buildCommissionInsertFieldsForItems({
      clinicId,
      items: items as Record<string, unknown>[],
      originalAmount: subtotal,
      netAmountAtSale: finalAmount,
      actingUserId: userId,
      // leave_pending / auto-close: nunca inventar vendedor pelo ator do handoff.
      allowActingUserAsSaleAuthor: false,
    });
    const lines: CheckoutBillLine[] = items.map((it, sort) => {
      const lineKind =
        String(it.item_kind ?? '') === 'product'
          ? 'product'
          : mapItemToReceivableLineKind((it.origin_type as string | null) ?? null);
      const snap = commissionByItem.get(String(it.id));
      return {
        comanda_item_id: it.id as string,
        pet_id: (it.pet_id as string | null) ?? null,
        line_kind: lineKind,
        source_line_id: (it.origin_id as string | null) ?? null,
        hub_service_type_id: (it.hub_service_type_id as string | null) ?? null,
        hub_inventory_item_id: (it.hub_inventory_item_id as string | null) ?? null,
        hub_inventory_lot_id: (it.hub_inventory_lot_id as string | null) ?? null,
        description: String(it.description),
        quantity: Number(it.quantity ?? 1),
        unit_sale_amount: Number(it.unit_amount ?? 0),
        unit_cost_amount: productUnitCostSnapshot(handoffCostByItem, it as Record<string, unknown>),
        line_total: Number(it.line_total ?? 0),
        sort_order: sort,
        ...snapshotToInsertFields(snap),
      };
    });

    const stockPlan = buildCheckoutStockOuts({
      comandaId,
      items: items as Record<string, unknown>[],
      costByItem: handoffCostByItem,
      createdByUserId: userId,
    });
    if (stockPlan.error) {
      return { comanda_id: comandaId, receivable_ids: [], error: stockPlan.error };
    }

    const billed = await billComandaCheckoutAtomic({
      clinicId,
      comandaId,
      createdByUserId: userId,
      groups: [
        {
          source_id: randomUUID(),
          unit_id: unitId,
          guardian_id: guardianId,
          original_amount: subtotal,
          final_amount: finalAmount,
          header_discount_applied: handoffDiscount,
          due_date: dueDate,
          lines,
        },
      ],
      stockOuts: stockPlan.stockOuts,
    });
    if (!billed.ok) {
      return {
        comanda_id: comandaId,
        receivable_ids: [],
        error: billed.error,
        ...(billed.code ? { code: billed.code } : {}),
      };
    }
    receivableIds.push(...billed.receivableIds);
    stockMovementIds.push(...billed.movementIds);

    await supabaseAdmin
      .from('hub_comandas')
      .update({ finance_handoff_at: new Date().toISOString() })
      .eq('id', comandaId)
      .eq('clinic_id', clinicId);

    if (String(comanda.origin_type) === 'quote' && comanda.origin_id) {
      await supabaseAdmin
        .from('hub_quotes')
        .update({ billing_state: 'receivable_created' })
        .eq('id', comanda.origin_id as string)
        .eq('clinic_id', clinicId);
    }

    if (String(comanda.origin_type) === 'package' && comanda.origin_id) {
      if (!guardianId) {
        return {
          comanda_id: comandaId,
          receivable_ids: receivableIds,
          error: 'Venda de pacote exige tutor na comanda.',
        };
      }
      const packagePurchaseLines = items
        .filter((it) => String(it.origin_type) === 'package_purchase' && it.origin_id)
        .map((it) => ({
          packageId: String(it.origin_id),
          petId: (it.pet_id as string | null) ?? null,
        }));
      if (packagePurchaseLines.length) {
        await fulfillPackagePurchasesOnComandaCheckout({
          clinicId,
          comandaId,
          purchaseGroupId: comanda.origin_id as string,
          guardianId,
          packagePurchaseLines,
          purchasedReceivableId: receivableIds[0] ?? null,
        });
      }
    }

    const hasServicePackageCoverage = items.some((it) => it.package_balance_id);
    if (hasServicePackageCoverage && String(comanda.origin_type) !== 'package') {
      await redeemPackageBalancesOnCheckout({
        clinicId,
        comandaId,
        staffUserId: userId,
      });
    }

    return { comanda_id: comandaId, receivable_ids: receivableIds };
  } catch (e: unknown) {
    await rollback().catch(() => undefined);
    return {
      comanda_id: comandaId,
      receivable_ids: [],
      error: (e as Error)?.message ?? 'Erro ao processar comanda',
      code: 'HANDOFF_ERROR',
    };
  }
}

/** Handoff leave_pending de todas as comandas abertas da unidade (sem finance_handoff_at). */
export async function leavePendingHandoffOpenComandasForUnit(
  clinicId: string,
  unitId: string,
  opts: { dueDate: string; userId?: string | null },
): Promise<{
  handoff_count: number;
  skipped_count: number;
  results: LeavePendingHandoffResult[];
  errors: string[];
}> {
  const { data: openComandas, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id')
    .eq('clinic_id', clinicId)
    .eq('unit_id', unitId)
    .eq('status', 'aberta')
    .is('finance_handoff_at', null)
    .is('deleted_at', null);
  if (error) {
    throw new Error(error.message);
  }

  const results: LeavePendingHandoffResult[] = [];
  const errors: string[] = [];
  let handoffCount = 0;
  let skippedCount = 0;

  for (const row of openComandas ?? []) {
    const comandaId = row.id as string;
    const result = await leavePendingHandoffComanda(comandaId, clinicId, opts);
    results.push(result);
    if (result.skipped) {
      skippedCount++;
      // Skips com código (ex.: OPERATIONAL_NOT_READY) entram nas notes do auto-close.
      if (result.code && result.code !== 'ALREADY_HANDED_OFF' && result.code !== 'NO_OPEN_ITEMS' && result.code !== 'ZERO_AMOUNT') {
        errors.push(
          formatHandoffResultForNotes({
            comandaId,
            code: result.code,
            error: result.error,
          }),
        );
      }
      continue;
    }
    if (result.error) {
      if (isSkippableLeavePendingHandoffCode(result.code) || isSkippableLeavePendingHandoffError(result.error)) {
        skippedCount++;
        if (result.code && result.code !== 'NO_OPEN_ITEMS' && result.code !== 'ZERO_AMOUNT') {
          errors.push(
            formatHandoffResultForNotes({
              comandaId,
              code: result.code,
              error: result.error,
            }),
          );
        }
        continue;
      }
      errors.push(
        formatHandoffResultForNotes({
          comandaId,
          code: result.code ?? 'HANDOFF_ERROR',
          error: result.error,
        }),
      );
      continue;
    }
    handoffCount++;
  }

  try {
    const leftover = await countOpenComandasPendingCaixa(clinicId, unitId);
    const leftoverNote = formatLeftoverChargeableHandoffNote({
      count: leftover.count,
      total: leftover.total,
      ids: leftover.ids,
    });
    if (leftoverNote) errors.push(leftoverNote);
  } catch (e) {
    console.warn('[hub_comandas] leftover chargeable after handoff', e);
  }

  return { handoff_count: handoffCount, skipped_count: skippedCount, results, errors };
}

/**
 * Linhas desejadas da origem (snapshot) para o sinal de divergência do settle preview.
 * Best-effort e somente leitura: retorna null se a comanda não estiver aberta, for manual
 * ou se a origem não estiver pronta (nunca bloqueia o preview).
 */
export async function loadComandaDesiredOriginLines(
  comandaId: string,
  clinicId: string,
): Promise<Array<{
  origin_type: string | null;
  origin_id: string | null;
  quantity: number;
  unit_amount: number;
}> | null> {
  try {
    const { data: comanda } = await supabaseAdmin
      .from('hub_comandas')
      .select('*')
      .eq('id', comandaId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    if (!comanda) return null;
    const row = comanda as Record<string, unknown>;
    if (String(row.status) !== 'aberta') return null;
    if (!row.origin_type || String(row.origin_type) === 'manual') return null;
    const built = await buildDesiredComandaSnapshot(clinicId, row);
    return built.items.map((it) => ({
      origin_type: (it.origin_type as string | null) ?? null,
      origin_id: (it.origin_id as string | null) ?? null,
      quantity: Number(it.quantity ?? 0),
      unit_amount: Number(it.unit_amount ?? 0),
    }));
  } catch {
    return null;
  }
}

const SYNC_COMANDA_MAX_ATTEMPTS = 5;

async function readComandaSettlementStateHash(clinicId: string, comandaId: string): Promise<string | null> {
  try {
    const hashRpc = await supabaseAdmin.rpc('hub_comanda_settlement_state_hash', {
      p_clinic_id: clinicId,
      p_comanda_id: comandaId,
    });
    if (!hashRpc.error && typeof hashRpc.data === 'string' && hashRpc.data.length > 0) {
      return hashRpc.data;
    }
  } catch {
    // RPC ausente no mock/legado: segue sem hash otimista.
  }
  return null;
}

async function loadClinicalAdoptionLookups(
  clinicId: string,
  originIds: string[],
): Promise<Array<{ id: string; hub_service_type_id: string | null; hub_appointment_service_id: string | null }>> {
  if (originIds.length === 0) return [];
  const out: Array<{ id: string; hub_service_type_id: string | null; hub_appointment_service_id: string | null }> = [];
  const { data: encRows, error: encErr } = await supabaseAdmin
    .from('hub_encounter_services')
    .select('id, hub_service_type_id, hub_appointment_service_id')
    .eq('clinic_id', clinicId)
    .in('id', originIds);
  if (encErr && !isMissingPostgrestRelation(encErr)) throw new Error(encErr.message);
  for (const row of encRows ?? []) {
    out.push(row as { id: string; hub_service_type_id: string | null; hub_appointment_service_id: string | null });
  }
  const { data: surgRows, error: surgErr } = await supabaseAdmin
    .from('hub_surgery_services')
    .select('id, hub_service_type_id, hub_appointment_service_id')
    .eq('clinic_id', clinicId)
    .in('id', originIds);
  if (surgErr && !isMissingPostgrestRelation(surgErr)) throw new Error(surgErr.message);
  for (const row of surgRows ?? []) {
    out.push(row as { id: string; hub_service_type_id: string | null; hub_appointment_service_id: string | null });
  }
  return out;
}

async function applySyncComandaFromOrigin(
  clinicId: string,
  comandaId: string,
  opts?: { actor_user_id?: string | null; edit_context?: 'caixa' | 'financeiro' | null },
) {
  let lastError: unknown;
  for (let attempt = 0; attempt < SYNC_COMANDA_MAX_ATTEMPTS; attempt++) {
    try {
      return await applySyncComandaFromOriginOnce(clinicId, comandaId, opts);
    } catch (e: unknown) {
      lastError = e;
      const msg = String((e as Error)?.message ?? '');
      if (!/BALANCE_CHANGED/.test(msg) || attempt === SYNC_COMANDA_MAX_ATTEMPTS - 1) throw e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('BALANCE_CHANGED');
}

async function applySyncComandaFromOriginOnce(
  clinicId: string,
  comandaId: string,
  opts?: { actor_user_id?: string | null; edit_context?: 'caixa' | 'financeiro' | null },
) {
  const expectedStateHash = await readComandaSettlementStateHash(clinicId, comandaId);
  const detail = await getHubComandaDetailPayload(comandaId, clinicId);
  const comanda = detail.comanda as Record<string, unknown>;
  if (String(comanda.status) !== 'aberta') {
    throw new Error('COMANDA_NOT_OPEN');
  }
  if (String(comanda.origin_type) === 'manual') {
    throw new Error('SYNC_NOT_APPLICABLE');
  }

  let built: Awaited<ReturnType<typeof buildDesiredComandaSnapshot>>;
  try {
    built = await buildDesiredComandaSnapshot(clinicId, comanda);
  } catch (e: unknown) {
    throw e;
  }

  const invoiced = new Set(detail.invoiced_item_ids as string[]);
  const invoicedOriginKeys = new Set<string>();
  for (const it of detail.items as Record<string, unknown>[]) {
    if (!invoiced.has(it.id as string)) continue;
    const ot = it.origin_type as string | null;
    const oid = it.origin_id as string | null;
    if (ot && oid) invoicedOriginKeys.add(`${ot}:${oid}`);
  }

  const desiredFiltered = built.items.filter((row) => {
    const ot = row.origin_type;
    const oid = row.origin_id;
    if (!ot || !oid) return true;
    return !invoicedOriginKeys.has(`${ot}:${oid}`);
  });

  const invoicedClinicalOriginIds = (detail.items as Record<string, unknown>[])
    .filter((it) => invoiced.has(it.id as string))
    .filter((it) => it.origin_type === 'encounter_service' || it.origin_type === 'surgery_service')
    .map((it) => String(it.origin_id ?? ''))
    .filter(Boolean);
  if (invoicedClinicalOriginIds.length > 0) {
    const clinicalLookups = await loadClinicalAdoptionLookups(clinicId, invoicedClinicalOriginIds);
    const blockedAppt = appointmentOriginIdsBlockedByInvoicedUnlinkedClinical({
      desiredAppointmentLines: desiredFiltered,
      invoicedItems: (detail.items as Record<string, unknown>[])
        .filter((it) => invoiced.has(it.id as string))
        .map((it) => ({
          origin_type: (it.origin_type as string | null) ?? null,
          origin_id: (it.origin_id as string | null) ?? null,
          hub_service_type_id: (it.hub_service_type_id as string | null) ?? null,
          pet_id: (it.pet_id as string | null) ?? null,
        })),
      clinicalLines: clinicalLookups,
      clinicalPetId: (comanda.pet_id as string | null) ?? null,
    });
    if (blockedAppt.size > 0) {
      for (let i = desiredFiltered.length - 1; i >= 0; i--) {
        const row = desiredFiltered[i]!;
        if (row.origin_type === 'appointment_service' && row.origin_id && blockedAppt.has(row.origin_id)) {
          desiredFiltered.splice(i, 1);
        }
      }
    }
  }

  // Diárias já faturadas + quantity maior (late checkout etc.): linha aberta de ajuste (não estorna se cair).
  const allItems = detail.items as Record<string, unknown>[];
  const boardingDesiredById = new Map<string, (typeof built.items)[number]>();
  for (const row of built.items) {
    if (row.origin_type === 'boarding_reservation' && row.origin_id) {
      boardingDesiredById.set(String(row.origin_id), row);
    }
  }
  for (const [reservationId, desiredLine] of boardingDesiredById) {
    const mainKey = `boarding_reservation:${reservationId}`;
    if (!invoicedOriginKeys.has(mainKey)) continue;
    let invoicedQty = 0;
    let invoicedUnit = Number(desiredLine.unit_amount);
    for (const it of allItems) {
      if (!invoiced.has(it.id as string)) continue;
      const ot = String(it.origin_type ?? '');
      const oid = String(it.origin_id ?? '');
      if (oid !== reservationId) continue;
      if (ot !== 'boarding_reservation' && ot !== 'boarding_reservation_adjustment') continue;
      invoicedQty = round2(invoicedQty + Number(it.quantity ?? 0));
      if (ot === 'boarding_reservation') invoicedUnit = Number(it.unit_amount ?? invoicedUnit);
    }
    const delta = round2(Number(desiredLine.quantity) - invoicedQty);
    if (delta <= 0) continue;
    const desc = String(desiredLine.description ?? '');
    const mode = desc.startsWith('Creche') ? 'daycare' : 'hotel';
    const adj = buildBoardingQuantityAdjustmentLine({
      reservationId,
      mode,
      petId: (desiredLine.pet_id as string | null) ?? null,
      hubServiceTypeId: (desiredLine.hub_service_type_id as string | null) ?? null,
      deltaQuantity: delta,
      unitAmount: invoicedUnit,
      serviceDate: (desiredLine.service_date as string | null) ?? null,
      sortOrder: desiredFiltered.length,
    });
    if (adj) desiredFiltered.push(adj);
  }

  // Hospitalização: diárias já faturadas + quantity maior (alta atrasada) geram linha aberta de ajuste.
  const hospDesiredById = new Map<string, (typeof built.items)[number]>();
  for (const row of built.items) {
    if (row.origin_type === 'hospitalization_daily' && row.origin_id) {
      hospDesiredById.set(String(row.origin_id), row);
    }
  }
  for (const [hospId, desiredLine] of hospDesiredById) {
    const mainKey = `hospitalization_daily:${hospId}`;
    if (!invoicedOriginKeys.has(mainKey)) continue;
    let invoicedQty = 0;
    let invoicedUnit = Number(desiredLine.unit_amount);
    for (const it of allItems) {
      if (!invoiced.has(it.id as string)) continue;
      const ot = String(it.origin_type ?? '');
      const oid = String(it.origin_id ?? '');
      if (oid !== hospId) continue;
      if (ot !== 'hospitalization_daily' && ot !== 'hospitalization_daily_adjustment') continue;
      invoicedQty = round2(invoicedQty + Number(it.quantity ?? 0));
      if (ot === 'hospitalization_daily') invoicedUnit = Number(it.unit_amount ?? invoicedUnit);
    }
    const delta = round2(Number(desiredLine.quantity) - invoicedQty);
    if (delta <= 0) continue;
    const { buildHospitalizationQuantityAdjustmentLine } = await import('./hubHospitalizationBilling.js');
    const adj = buildHospitalizationQuantityAdjustmentLine({
      hospitalizationId: hospId,
      petId: (desiredLine.pet_id as string | null) ?? null,
      hubServiceTypeId: (desiredLine.hub_service_type_id as string | null) ?? null,
      deltaQuantity: delta,
      unitAmount: invoicedUnit,
      serviceDate: (desiredLine.service_date as string | null) ?? null,
      sortOrder: desiredFiltered.length,
    });
    if (adj) desiredFiltered.push(adj);
  }

  // Preserva itens adicionados manualmente pelo Caixa — só deleta os que vieram da origem operacional
  const openIdsSet = new Set(detail.open_item_ids as string[]);
  const manualOpenIds = new Set(
    allItems
      .filter((it) => openIdsSet.has(it.id as string) && (it.origin_type as string | null) === 'manual')
      .map((it) => it.id as string)
  );
  const openIds = [...openIdsSet].filter((id) => !manualOpenIds.has(id));
  const removedItems = allItems.filter((it) => openIds.includes(it.id as string));

  const originLineFingerprint = (row: {
    origin_type?: string | null;
    origin_id?: string | null;
    description?: string | null;
    hub_service_type_id?: string | null;
    quantity?: number | null;
    unit_amount?: number | null;
    line_total?: number | null;
  }) =>
    [
      String(row.origin_type ?? ''),
      String(row.origin_id ?? ''),
      String(row.hub_service_type_id ?? ''),
      String(row.description ?? ''),
      round2(Number(row.quantity ?? 0)),
      round2(Number(row.unit_amount ?? 0)),
      round2(Number(row.line_total ?? 0)),
    ].join('|');

  const currentFp = removedItems
    .map((it) =>
      originLineFingerprint({
        origin_type: (it.origin_type as string | null) ?? null,
        origin_id: (it.origin_id as string | null) ?? null,
        description: (it.description as string | null) ?? null,
        hub_service_type_id: (it.hub_service_type_id as string | null) ?? null,
        quantity: Number(it.quantity ?? 0),
        unit_amount: Number(it.unit_amount ?? 0),
        line_total: Number(it.line_total ?? 0),
      }),
    )
    .sort()
    .join('\n');
  const desiredFp = desiredFiltered
    .map((it) =>
      originLineFingerprint({
        origin_type: it.origin_type,
        origin_id: it.origin_id,
        description: it.description,
        hub_service_type_id: it.hub_service_type_id,
        quantity: it.quantity,
        unit_amount: it.unit_amount,
        line_total: it.line_total,
      }),
    )
    .sort()
    .join('\n');

  // Mid-AT / complete podem sync várias vezes com o mesmo snapshot — evita churn no DB e no histórico.
  if (currentFp === desiredFp) {
    return detail;
  }

  const { data: maxSortRow } = await supabaseAdmin
    .from('hub_comanda_items')
    .select('sort_order')
    .eq('comanda_id', comandaId)
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle();
  let sortBase = Number(maxSortRow?.sort_order ?? -1) + 1;

  const discount =
    'discount_amount' in built
      ? round2(Number((built as { discount_amount?: number }).discount_amount ?? 0))
      : Number(comanda.discount_amount ?? 0);
  const insertRows = desiredFiltered.map((it) => comandaItemInsertRow(clinicId, comandaId, {
    ...it,
    sort_order: sortBase++,
  }));

  // Atualiza cabeçalho (discount/unit) ANTES do RPC para que o recálculo do total use o discount vigente.
  const nextUnitId = built.unit_id ?? (comanda.unit_id as string | null);
  const headerUpdate: Record<string, unknown> = {};
  if (round2(Number(comanda.discount_amount ?? 0)) !== discount) headerUpdate.discount_amount = discount;
  if ((comanda.unit_id as string | null) !== nextUnitId) headerUpdate.unit_id = nextUnitId;
  if (Object.keys(headerUpdate).length > 0) {
    await supabaseAdmin
      .from('hub_comandas')
      .update(headerUpdate)
      .eq('id', comandaId)
      .eq('clinic_id', clinicId);
    // O hash inclui desconto/totais do cabeçalho. Recarrega o plano no retry.
    throw new Error('BALANCE_CHANGED');
  }

  // RPC atômica (G-04): delete + upsert + recálculo de totais sob lock. Fallback direto se RPC ausente.
  let usedRpc = false;
  const needsWrite = openIds.length > 0 || insertRows.length > 0;
  if (needsWrite) {
    const upsertPayload = insertRows.map((row) => {
      const r = row as Record<string, unknown>;
      // Remove chaves controladas pelo RPC/args; mantém colunas da tabela.
      const { clinic_id: _c, comanda_id: _co, ...rest } = r as {
        clinic_id?: unknown;
        comanda_id?: unknown;
        [k: string]: unknown;
      };
      void _c;
      void _co;
      return rest;
    });
    const syncIdemKey = randomUUID();
    const syncPayloadHash = computeCanonicalPayloadHash({
      op: 'sync_comanda_from_origin',
      comanda_id: comandaId,
      delete_ids: [...openIds].sort(),
      upserts: upsertPayload,
    });
    const rpcSync = await supabaseAdmin.rpc('hub_apply_comanda_items_change', {
      p_clinic_id: clinicId,
      p_comanda_id: comandaId,
      p_idempotency_key: syncIdemKey,
      p_payload_hash: syncPayloadHash,
      p_delete_ids: openIds,
      p_upserts: upsertPayload,
      p_expected_state_hash: expectedStateHash,
      p_actor_user_id: opts?.actor_user_id ?? null,
    });
    if (rpcSync.error) {
      const msg = String(rpcSync.error.message || '');
      const rpcMissing =
        /does not exist|schema cache|42883|PGRST202/i.test(msg) ||
        /could not find/i.test(msg);
      if (/COMANDA_ITEM_INVOICED/.test(msg)) throw new Error('COMANDA_ITEM_INVOICED');
      if (/COMANDA_NOT_OPEN/.test(msg)) throw new Error('COMANDA_NOT_OPEN');
      if (/BALANCE_CHANGED/.test(msg)) throw new Error('BALANCE_CHANGED');
      if (!rpcMissing) throw new Error(msg);
      // Fallback legado: delete+insert direto + recompute totals.
      if (openIds.length) {
        const { error: delErr } = await supabaseAdmin.from('hub_comanda_items').delete().in('id', openIds);
        if (delErr) throw new Error(delErr.message);
      }
      if (insertRows.length) {
        const { error: insErr } = await supabaseAdmin.from('hub_comanda_items').insert(insertRows);
        if (insErr) throw new Error(insErr.message);
      }
      const { data: remaining } = await supabaseAdmin.from('hub_comanda_items').select('line_total').eq('comanda_id', comandaId);
      const sumAll = round2((remaining ?? []).reduce((s, r) => s + Number(r.line_total ?? 0), 0));
      const total = round2(Math.max(0, sumAll - discount));
      await supabaseAdmin
        .from('hub_comandas')
        .update({ subtotal_amount: sumAll, total_amount: total })
        .eq('id', comandaId)
        .eq('clinic_id', clinicId);
    } else {
      usedRpc = true;
    }
  }
  void usedRpc;

  // Sync rebuilda linhas de origem: um único evento de resumo (sem N× removido/adicionado).
  if (removedItems.length > 0 || insertRows.length > 0) {
    void recordComandaEvent({
      clinic_id: clinicId,
      comanda_id: comandaId,
      event_type: 'items_synced',
      title: 'Comanda atualizada a partir do atendimento',
      body: `${insertRows.length} item(ns) na comanda aberta`,
      actor_user_id: opts?.actor_user_id ?? null,
      edit_context: opts?.edit_context ?? null,
      metadata: {
        removed_count: removedItems.length,
        added_count: insertRows.length,
        source: 'sync_origin',
      },
    });
  }

  const { data: updatedComanda } = await supabaseAdmin.from('hub_comandas').select('*').eq('id', comandaId).single();
  if (updatedComanda) {
    await refreshComandaFinancialStatus(comandaId, clinicId, updatedComanda as Record<string, unknown>);
  }

  return getHubComandaDetailPayload(comandaId, clinicId);
}

export const postHubComandaSyncFromOrigin = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const bodyParsed = z
      .object({ clinic_id: uuidStr, edit_context: comandaEditContextSchema })
      .strict()
      .safeParse(req.body);
    const clinicFromQuery = uuidStr.safeParse(req.query.clinic_id);
    const clinicId = bodyParsed.success ? bodyParsed.data.clinic_id : clinicFromQuery.success ? clinicFromQuery.data : null;
    const editContext = bodyParsed.success ? bodyParsed.data.edit_context : 'caixa';
    if (!idParsed.success || !clinicId) {
      return res.status(400).json({ error: 'id e clinic_id (UUID) obrigatórios' });
    }
    try {
      await assertComandaEditAllowed(idParsed.data, clinicId, editContext);
    } catch (e: unknown) {
      const msg = (e as Error).message;
      if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
      return res.status(409).json({ error: msg });
    }
    try {
      const detail = await applySyncComandaFromOrigin(clinicId, idParsed.data, {
        actor_user_id: req.user?.id ?? null,
        edit_context: editContext,
      });
      return res.json(detail);
    } catch (e: unknown) {
      const msg = (e as Error).message;
      if (msg === 'NOT_READY') return res.status(409).json({ error: 'Origem ainda não está pronta para sincronizar itens' });
      if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Origem não encontrada' });
      if (msg === 'COMANDA_NOT_OPEN') return res.status(409).json({ error: 'Comanda não está aberta' });
      if (msg === 'SYNC_NOT_APPLICABLE') return res.status(400).json({ error: 'Sincronização não aplicável a comanda manual' });
      if (msg === 'NO_GUARDIAN' || msg === 'NO_PET') return res.status(409).json({ error: 'Identificação incompleta para sincronizar' });
      if (msg === 'WAIVED') return res.status(409).json({ error: 'Marcado sem cobrança' });
      if (msg === 'ALREADY_BILLED') return res.status(409).json({ error: 'Orçamento já faturado' });
      throw e;
    }
  } catch (e: unknown) {
    console.error('postHubComandaSyncFromOrigin', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export async function syncOpenComandasAfterGroomingClosed(clinicId: string, sessionId: string): Promise<void> {
  const { data: sess } = await supabaseAdmin
    .from('hub_grooming_sessions')
    .select('hub_appointment_id')
    .eq('id', sessionId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  const apptId = (sess?.hub_appointment_id as string | null) ?? null;
  const ids = new Set<string>();
  const idG = await findOpenComandaIdByOrigin(clinicId, 'grooming_session', sessionId);
  if (idG) ids.add(idG);
  if (apptId) {
    const idA = await findOpenComandaIdByOrigin(clinicId, 'appointment', apptId);
    if (idA) ids.add(idA);
  }
  for (const id of ids) {
    await syncAndTryAutoCloseComanda(clinicId, id);
  }
}

async function listOpenComandaIdsForEncounter(
  clinicId: string,
  encounterId: string,
): Promise<{ ids: string[]; appointmentId: string | null; caseId: string | null }> {
  const { data: enc } = await supabaseAdmin
    .from('hub_encounters')
    .select('hub_appointment_id, hub_case_id')
    .eq('id', encounterId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  const appointmentId = (enc?.hub_appointment_id as string | null) ?? null;
  const caseId = (enc?.hub_case_id as string | null) ?? null;
  const ids = new Set<string>();
  const idE = await findOpenComandaIdByOrigin(clinicId, 'encounter', encounterId);
  if (idE) ids.add(idE);
  if (appointmentId) {
    const idA = await findOpenComandaIdByOrigin(clinicId, 'appointment', appointmentId);
    if (idA) ids.add(idA);
  }
  return { ids: [...ids], appointmentId, caseId };
}

/** Comanda `fechada` do atendimento (origem encounter ou appointment), a mais recente. */
async function findClosedComandaIdForEncounter(
  clinicId: string,
  encounterId: string,
  appointmentId: string | null,
): Promise<string | null> {
  const origins: Array<[string, string]> = [['encounter', encounterId]];
  if (appointmentId) origins.push(['appointment', appointmentId]);
  let best: { id: string; closed_at: string | null } | null = null;
  for (const [originType, originId] of origins) {
    const { data, error } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, closed_at')
      .eq('clinic_id', clinicId)
      .eq('origin_type', originType)
      .eq('origin_id', originId)
      .eq('status', 'fechada')
      .is('deleted_at', null)
      .order('closed_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) continue;
    const row = data as { id: string; closed_at: string | null };
    if (!best || String(row.closed_at ?? '') > String(best.closed_at ?? '')) best = row;
  }
  return best?.id ?? null;
}

/**
 * Reabre comanda fechada somente se o snapshot do atendimento tem item cobrável
 * (origem ainda não presente na comanda). Sem novidade, mantém fechada.
 */
async function reopenClosedComandaIfNewChargeable(clinicId: string, comandaId: string): Promise<boolean> {
  const { data: comanda, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .eq('status', 'fechada')
    .is('deleted_at', null)
    .maybeSingle();
  if (error || !comanda) return false;
  if (String(comanda.status) === 'cancelada') return false;
  if (String(comanda.origin_type) === 'manual') return false;

  // Janela de 7 dias só para operação já encerrada (adicional tardio).
  // Se a origem ainda está ativa (internação, hotel antes do checkout, etc.),
  // aceita novos itens independentemente da duração — a comanda não deveria
  // ter fechado, mas se fechou por engano, reabre sem o limite.
  const { LATE_ADDITIONAL_REOPEN_WINDOW_DAYS } = await import('./comandaSettlementTypes.js');
  const originStillActive = !(await isOperationalCompleteForComanda(comanda as Record<string, unknown>));
  if (!originStillActive) {
    const closedAtRaw = (comanda as { closed_at?: string | null }).closed_at;
    if (closedAtRaw) {
      const closedTs = Date.parse(closedAtRaw);
      if (Number.isFinite(closedTs)) {
        const ageMs = Date.now() - closedTs;
        if (ageMs > LATE_ADDITIONAL_REOPEN_WINDOW_DAYS * 86400 * 1000) return false;
      }
    }
  }

  let built: Awaited<ReturnType<typeof buildDesiredComandaSnapshot>>;
  try {
    built = await buildDesiredComandaSnapshot(clinicId, comanda as Record<string, unknown>);
  } catch {
    return false;
  }
  const { data: existing } = await supabaseAdmin
    .from('hub_comanda_items')
    .select('origin_type, origin_id')
    .eq('comanda_id', comandaId);
  const existingKeys = new Set(
    (existing ?? [])
      .filter((r) => r.origin_type && r.origin_id)
      .map((r) => `${r.origin_type}:${r.origin_id}`),
  );
  const hasNew = built.items.some(
    (it) =>
      Number(it.line_total ?? 0) > 0 &&
      it.origin_type &&
      it.origin_id &&
      !existingKeys.has(`${it.origin_type}:${it.origin_id}`),
  );
  if (!hasNew) return false;

  const { error: reopenErr } = await supabaseAdmin
    .from('hub_comandas')
    .update({ status: 'aberta', closed_at: null })
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .eq('status', 'fechada');
  if (reopenErr) throw new Error(reopenErr.message);
  void syncHubAppointmentPaidFromComanda({ clinicId, comandaId });
  void recordComandaEvent({
    clinic_id: clinicId,
    comanda_id: comandaId,
    event_type: 'reopened_late_additional',
    title: 'Comanda reaberta para adicional tardio',
    body: 'Novo item cobrável da origem exigiu reabertura da comanda já fechada.',
    actor_user_id: null,
    edit_context: null,
    metadata: { source: 'reopen_late_additional' },
  });
  return true;
}

/**
 * Sincroniza comanda já aberta quando o vet registra item cobrável (medicação, vacina, exame).
 * Com `reopenClosed`, atendimento já concluído sem comanda aberta: reabre a fechada (se houver
 * item novo cobrável) ou cria uma comanda; re-fecha sozinha se não sobrar saldo.
 */
export async function syncOpenComandasAfterEncounterChargeableChange(
  clinicId: string,
  encounterId: string,
  opts?: { reopenClosed?: boolean },
): Promise<void> {
  try {
    const { ids, appointmentId, caseId } = await listOpenComandaIdsForEncounter(clinicId, encounterId);
    if (ids.length > 0) {
      for (const id of ids) {
        await syncAndTryAutoCloseComanda(clinicId, id);
      }
      return;
    }
    if (!opts?.reopenClosed) return;

    const { data: enc } = await supabaseAdmin
      .from('hub_encounters')
      .select('status')
      .eq('id', encounterId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    if (String((enc as { status?: string } | null)?.status ?? '') !== 'completed') return;
    if (await isAppointmentTerminalCancelled(clinicId, appointmentId)) return;

    const closedId = await findClosedComandaIdForEncounter(clinicId, encounterId, appointmentId);
    if (closedId) {
      if (await reopenClosedComandaIfNewChargeable(clinicId, closedId)) {
        await syncAndTryAutoCloseComanda(clinicId, closedId);
      }
      return;
    }
    await ensureOpenComandaForCompletedEncounter(clinicId, encounterId, appointmentId, caseId);
  } catch (e) {
    console.error('syncOpenComandasAfterEncounterChargeableChange', e);
  }
}

/** Agenda cancelled/no_show — não completar encounter nem abrir comanda. */
export async function isAppointmentTerminalCancelled(
  clinicId: string,
  appointmentId: string | null | undefined,
): Promise<boolean> {
  if (!appointmentId) return false;
  const { data, error } = await supabaseAdmin
    .from('hub_appointments')
    .select('status')
    .eq('id', appointmentId)
    .eq('clinic_id', clinicId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) {
    console.error('isAppointmentTerminalCancelled', error.message);
    return false;
  }
  const st = String((data as { status?: string } | null)?.status ?? '');
  return st === 'cancelled' || st === 'no_show';
}

async function ensureOpenComandaForCompletedEncounter(
  clinicId: string,
  encounterId: string,
  appointmentId: string | null,
  caseId: string | null,
): Promise<void> {
  try {
    if (await isAppointmentTerminalCancelled(clinicId, appointmentId)) return;

    const keys = await fetchActiveReceivableKeys(clinicId);
    if (keys.has(`encounter:${encounterId}`)) return;
    if (appointmentId && keys.has(`appointment:${appointmentId}`)) return;

    // Mesmo critério de postHubComandaOpen: recebível pode nascer como manual.
    const billedViaComanda = await fetchBilledComandaOriginKeys(clinicId);
    if (billedViaComanda.has(`encounter:${encounterId}`)) return;

    const built = await buildComandaItemsFromEncounter(clinicId, encounterId);
    // Snapshot já omite appointment_service (e demais origens) faturados na agenda.
    // Sem saldo clínico novo → não abrir segunda comanda vazia/duplicada.
    const billableItems = built.items.filter((it) => Number(it.line_total ?? 0) > 0);
    if (billableItems.length === 0) return;

    const discount = 0;
    const subtotal = round2(
      billableItems.reduce((s, it) => s + Number(it.line_total ?? 0), 0),
    );
    const total = round2(Math.max(0, subtotal - discount));
    const resolvedPetId =
      built.pet_id ??
      (billableItems.map((it) => it.pet_id).find((pid): pid is string => Boolean(pid)) ?? null);

    const inheritedNotes = appointmentId
      ? await fetchAppointmentFinancialNotesForComanda(clinicId, appointmentId)
      : null;

    const { data: comanda, error: cErr } = await supabaseAdmin
      .from('hub_comandas')
      .insert({
        clinic_id: clinicId,
        unit_id: built.unit_id,
        guardian_id: built.guardian_id,
        pet_id: resolvedPetId,
        origin_type: 'encounter',
        origin_id: encounterId,
        hub_case_id: caseId,
        hub_encounter_id: encounterId,
        status: 'aberta',
        financial_status: 'open',
        subtotal_amount: subtotal,
        discount_amount: discount,
        total_amount: total,
        notes: inheritedNotes,
      })
      .select('id')
      .single();
    if (cErr || !comanda) {
      console.error('ensureOpenComandaForCompletedEncounter', cErr);
      return;
    }
    const comandaId = comanda.id as string;
    const rows = billableItems.map((it, idx) =>
      comandaItemInsertRow(clinicId, comandaId, { ...it, sort_order: idx }),
    );
    if (rows.length > 0) {
      const { error: iErr } = await supabaseAdmin.from('hub_comanda_items').insert(rows);
      if (iErr) {
        await supabaseAdmin.from('hub_comandas').delete().eq('id', comandaId);
        console.error('ensureOpenComandaForCompletedEncounter items', iErr);
        return;
      }
    }
    for (const row of rows) {
      void recordComandaItemAddedEvent({
        clinic_id: clinicId,
        comanda_id: comandaId,
        item: {
          description: String(row.description),
          item_kind: String(row.item_kind),
          quantity: Number(row.quantity),
          unit_amount: Number(row.unit_amount),
          line_total: Number(row.line_total),
        },
        actor_user_id: null,
        source: 'origin_open',
      });
    }
  } catch (e: unknown) {
    const msg = (e as Error)?.message;
    if (msg === 'WAIVED' || msg === 'NO_GUARDIAN' || msg === 'NO_PET' || msg === 'NOT_FOUND' || msg === 'NOT_READY') {
      return;
    }
    console.error('ensureOpenComandaForCompletedEncounter', e);
  }
}

export async function syncOpenComandasAfterEncounterCompleted(clinicId: string, encounterId: string): Promise<void> {
  const { ids, appointmentId, caseId } = await listOpenComandaIdsForEncounter(clinicId, encounterId);
  // Agenda cancelada/falta: não sincronizar nem abrir comanda (visita operacionalmente encerrada).
  if (await isAppointmentTerminalCancelled(clinicId, appointmentId)) return;
  if (ids.length > 0) {
    for (const id of ids) {
      await syncAndTryAutoCloseComanda(clinicId, id);
    }
    return;
  }
  await ensureOpenComandaForCompletedEncounter(clinicId, encounterId, appointmentId, caseId);
}

export async function syncOpenComandasAfterBoardingCheckedOut(
  clinicId: string,
  reservationId: string
): Promise<void> {
  const { data: res } = await supabaseAdmin
    .from('hub_boarding_reservations')
    .select('hub_appointment_id')
    .eq('id', reservationId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  const apptId = (res?.hub_appointment_id as string | null) ?? null;
  const ids = new Set<string>();
  const idB = await findOpenComandaIdByOrigin(clinicId, 'boarding_reservation', reservationId);
  if (idB) ids.add(idB);
  if (apptId) {
    const idA = await findOpenComandaIdByOrigin(clinicId, 'appointment', apptId);
    if (idA) ids.add(idA);
  }
  for (const id of ids) {
    await syncAndTryAutoCloseComanda(clinicId, id);
  }
}

/** Sincroniza e tenta fechar comanda aberta vinculada ao agendamento quando o serviço conclui. */
export async function syncOpenComandasAfterAppointmentOperationalComplete(
  clinicId: string,
  appointmentId: string
): Promise<void> {
  const seriesGuard = await isAppointmentPendingPeriodicSeriesInvoice(appointmentId);
  // Série com fatura mensal pendente: não criar/sincronizar cobrança da ocorrência no dia.
  if (seriesGuard.pending) return;
  const id = await findOpenComandaIdByOrigin(clinicId, 'appointment', appointmentId);
  if (!id) return;
  await syncAndTryAutoCloseComanda(clinicId, id);
}

const listComandasQuerySchema = z
  .object({
    clinic_id: uuidStr,
    unit_id: uuidStr.optional(),
    status: z.enum(['aberta', 'fechada', 'cancelada']).optional(),
    hub_case_id: uuidStr.optional(),
    cancellation_pending: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => v === 'true'),
    /** true = enrich completo; light = sem cura/operacional DB (caixa listagem). */
    enrich: z.enum(['true', 'false', 'light']).optional(),
  })
  .strict();

const resolveCancellationBodySchema = z
  .object({
    clinic_id: uuidStr,
    resolution: z.enum(['refund', 'customer_credit', 'keep_billing']),
    reason: z.string().trim().min(3).max(2000),
    cash_session_id: uuidStr.optional().nullable(),
    idempotency_key: uuidStr.optional(),
  })
  .strict();

export type FinancialAdjustmentFlag = {
  financial_adjustment_pending: boolean;
  comanda_id: string | null;
};

type CancellationOperationalType = 'appointment' | 'grooming_session' | 'encounter' | 'quote';

async function recalculateReceivableStatusLocal(receivableId: string): Promise<string> {
  const { recalculateReceivableFromPosted } = await import('./hubFinanceLedger.js');
  return recalculateReceivableFromPosted(receivableId);
}

async function resolveOpenComandaIdForCancellation(
  clinicId: string,
  operationalType: CancellationOperationalType,
  operationalId: string
): Promise<string | null> {
  if (operationalType === 'appointment') {
    return findOpenComandaIdByOrigin(clinicId, 'appointment', operationalId);
  }
  if (operationalType === 'grooming_session') {
    return resolveExistingOpenComandaIdForOpen(clinicId, 'grooming_session', operationalId);
  }
  if (operationalType === 'encounter') {
    return resolveExistingOpenComandaIdForOpen(clinicId, 'encounter', operationalId);
  }
  if (operationalType === 'quote') {
    return findOpenComandaIdByOrigin(clinicId, 'quote', operationalId);
  }
  return null;
}

/** Marca pendência financeira na comanda após cancelamento operacional (não bloqueia o caller). */
export async function maybeFlagComandaCancellationPending(
  clinicId: string,
  operationalType: CancellationOperationalType,
  operationalId: string
): Promise<void> {
  try {
    const comandaId = await resolveOpenComandaIdForCancellation(clinicId, operationalType, operationalId);
    if (!comandaId) return;

    const { paid_total } = await computeComandaBalancePayload(comandaId, clinicId);
    if (paid_total <= 0.009) return;

    const now = new Date().toISOString();
    const { data: existing, error: exErr } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, cancellation_pending_at, cancellation_resolved_at, unit_id, guardian_id')
      .eq('id', comandaId)
      .eq('clinic_id', clinicId)
      .is('deleted_at', null)
      .maybeSingle();
    if (exErr || !existing || existing.cancellation_resolved_at) return;

    const patch: Record<string, unknown> = {
      cancellation_operational_at: now,
      cancellation_operational_type: operationalType,
      cancellation_operational_id: operationalId,
      financial_status: 'awaiting_balance',
    };
    const isNewPending = !existing.cancellation_pending_at;
    if (isNewPending) {
      patch.cancellation_pending_at = now;
    }
    await supabaseAdmin.from('hub_comandas').update(patch).eq('id', comandaId).eq('clinic_id', clinicId);

    // Só avisa quando a pendência nasce, para não repetir o aviso a cada sincronização.
    if (isNewPending) {
      void notifyHubCancellationPending({
        clinicId,
        unitId: (existing.unit_id as string | null) ?? null,
        comandaId,
        guardianId: (existing.guardian_id as string | null) ?? null,
        paidAmount: paid_total,
      });
    }
  } catch (e: unknown) {
    console.error('maybeFlagComandaCancellationPending', e);
  }
}

async function loadPendingCancellationComandas(clinicId: string) {
  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, origin_type, origin_id')
    .eq('clinic_id', clinicId)
    .not('cancellation_pending_at', 'is', null)
    .is('cancellation_resolved_at', null)
    .is('deleted_at', null);
  if (error) throw new Error(error.message);
  return (data ?? []) as Array<{ id: string; origin_type: string | null; origin_id: string | null }>;
}

/** Comandas abertas ligadas diretamente a agendamentos (origin_type = appointment). */
export async function openComandaIdsForAppointments(
  clinicId: string,
  appointmentIds: string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!appointmentIds.length) return out;
  const { data, error } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, origin_id')
    .eq('clinic_id', clinicId)
    .eq('origin_type', 'appointment')
    .eq('status', 'aberta')
    .is('deleted_at', null)
    .in('origin_id', appointmentIds);
  if (error) throw new Error(error.message);
  for (const row of data ?? []) {
    const oid = row.origin_id as string | null;
    if (oid) out.set(oid, row.id as string);
  }
  return out;
}

/** Badge operacional: pendência de ajuste financeiro por agendamento. */
export async function financialAdjustmentFlagsForAppointments(
  clinicId: string,
  appointmentIds: string[]
): Promise<Map<string, FinancialAdjustmentFlag>> {
  const out = new Map<string, FinancialAdjustmentFlag>();
  for (const id of appointmentIds) {
    out.set(id, { financial_adjustment_pending: false, comanda_id: null });
  }
  if (!appointmentIds.length) return out;

  const pending = await loadPendingCancellationComandas(clinicId);
  if (!pending.length) return out;

  const apptSet = new Set(appointmentIds);
  const encounterOriginIds: string[] = [];
  const groomingOriginIds: string[] = [];

  for (const c of pending) {
    const ot = c.origin_type;
    const oid = c.origin_id;
    if (!ot || !oid) continue;
    if (ot === 'appointment' && apptSet.has(oid)) {
      out.set(oid, { financial_adjustment_pending: true, comanda_id: c.id });
    } else if (ot === 'encounter') {
      encounterOriginIds.push(oid);
    } else if (ot === 'grooming_session') {
      groomingOriginIds.push(oid);
    }
  }

  if (encounterOriginIds.length) {
    const { data: encs } = await supabaseAdmin
      .from('hub_encounters')
      .select('id, hub_appointment_id')
      .in('id', encounterOriginIds)
      .eq('clinic_id', clinicId);
    for (const enc of encs ?? []) {
      const apptId = enc.hub_appointment_id as string | null;
      if (!apptId || !apptSet.has(apptId)) continue;
      const comanda = pending.find((c) => c.origin_type === 'encounter' && c.origin_id === enc.id);
      if (comanda) out.set(apptId, { financial_adjustment_pending: true, comanda_id: comanda.id });
    }
  }

  if (groomingOriginIds.length) {
    const { data: sessions } = await supabaseAdmin
      .from('hub_grooming_sessions')
      .select('id, hub_appointment_id')
      .in('id', groomingOriginIds)
      .eq('clinic_id', clinicId);
    for (const sess of sessions ?? []) {
      const apptId = sess.hub_appointment_id as string | null;
      if (!apptId || !apptSet.has(apptId)) continue;
      const comanda = pending.find((c) => c.origin_type === 'grooming_session' && c.origin_id === sess.id);
      if (comanda) out.set(apptId, { financial_adjustment_pending: true, comanda_id: comanda.id });
    }
  }

  return out;
}

/** Badge operacional: pendência de ajuste financeiro por atendimento (encounter). */
export async function financialAdjustmentFlagsForEncounters(
  clinicId: string,
  encounterIds: string[]
): Promise<Map<string, FinancialAdjustmentFlag>> {
  const out = new Map<string, FinancialAdjustmentFlag>();
  for (const id of encounterIds) {
    out.set(id, { financial_adjustment_pending: false, comanda_id: null });
  }
  if (!encounterIds.length) return out;

  const pending = await loadPendingCancellationComandas(clinicId);
  const encSet = new Set(encounterIds);
  for (const c of pending) {
    if (c.origin_type === 'encounter' && c.origin_id && encSet.has(c.origin_id)) {
      out.set(c.origin_id, { financial_adjustment_pending: true, comanda_id: c.id });
    }
  }
  return out;
}

async function reverseAllComandaPayments(
  clinicId: string,
  comandaId: string,
  reason: string,
  userId: string | null
): Promise<{ totalReversed: number; restoredCustomerCredit: number }> {
  const { reversePaymentSoft, FinanceLedgerError } = await import('./hubFinanceLedger.js');
  const { data: recs, error: rErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, final_amount, status')
    .eq('comanda_id', comandaId)
    .eq('clinic_id', clinicId)
    .neq('status', 'cancelled');
  if (rErr) throw new Error(rErr.message);
  const recRows = recs ?? [];
  if (!recRows.length) return { totalReversed: 0, restoredCustomerCredit: 0 };

  const recIds = recRows.map((r) => r.id as string);
  const { data: payments, error: pErr } = await supabaseAdmin
    .from('hub_payments')
    .select('id, clinic_id, receivable_id, amount, payment_method, cash_session_id, status')
    .in('receivable_id', recIds)
    .eq('status', 'posted');
  if (pErr) throw new Error(pErr.message);

  let totalReversed = 0;
  let restoredCustomerCredit = 0;
  for (const payment of payments ?? []) {
    if (payment.clinic_id !== clinicId) continue;
    try {
      await reversePaymentSoft({
        paymentId: payment.id as string,
        clinicId,
        userId,
        reason,
        mode: 'payment_reversal',
      });
    } catch (e) {
      if (e instanceof FinanceLedgerError && e.status === 409) continue;
      throw e;
    }
    if (payment.payment_method === 'customer_credit') {
      restoredCustomerCredit = round2(restoredCustomerCredit + Number(payment.amount ?? 0));
    }
    totalReversed = round2(totalReversed + Number(payment.amount ?? 0));
  }

  for (const rec of recRows) {
    const rid = rec.id as string;
    const { data: paysLeft } = await supabaseAdmin
      .from('hub_payments')
      .select('id')
      .eq('receivable_id', rid)
      .eq('status', 'posted')
      .limit(1);
    if ((paysLeft ?? []).length > 0) continue;
    if (String(rec.status) === 'cancelled') continue;
    const finalAmt = Number(rec.final_amount ?? 0);
    if (finalAmt > 0.009) {
      await supabaseAdmin.from('hub_financial_adjustments').insert({
        clinic_id: clinicId,
        receivable_id: rid,
        adjustment_type: 'write_off',
        amount: finalAmt,
        reason: `Cancelamento operacional — comanda ${comandaId}: ${reason}`,
        created_by_user_id: userId,
      });
    }
    {
      const upd = await supabaseAdmin
        .from('hub_receivables')
        .update({ status: 'cancelled', cancel_rebill: false })
        .eq('id', rid);
      if (upd.error && String(upd.error.message || '').includes('cancel_rebill')) {
        await supabaseAdmin.from('hub_receivables').update({ status: 'cancelled' }).eq('id', rid);
      }
    }
    await syncHubAppointmentPaidFromReceivable({ clinicId, receivableId: rid });
  }

  const { data: comandaRow } = await supabaseAdmin
    .from('hub_comandas')
    .select('*')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (comandaRow) {
    await refreshComandaFinancialStatus(comandaId, clinicId, comandaRow as Record<string, unknown>);
  }

  return { totalReversed, restoredCustomerCredit };
}

/**
 * Enrich leve do caixa: operacional + saldo aproximado + bloqueio de executor em lote
 * (sem cura N+1). Usado por listComandas?enrich=light.
 */
type LightOriginContext = {
  starts_at: string | null;
  ends_at: string | null;
  staff_id: string | null;
  staff_name: string | null;
};

async function batchLightComandaConference(
  clinicId: string,
  rows: Record<string, unknown>[],
  itemRows: Array<Record<string, unknown>>,
): Promise<
  Map<
    string,
    {
      paid_total: number;
      balance_due: number;
      operational_complete: boolean;
      handoff_block_code: string | null;
      edit_scopes: ReturnType<typeof computeComandaEditScopes> | null;
      /** Status/estágio da origem (appointment.status, grooming stage, etc.). */
      origin_status: string | null;
      origin_context: LightOriginContext | null;
    }
  >
> {
  const out = new Map<
    string,
    {
      paid_total: number;
      balance_due: number;
      operational_complete: boolean;
      handoff_block_code: string | null;
      edit_scopes: ReturnType<typeof computeComandaEditScopes> | null;
      origin_status: string | null;
      origin_context: LightOriginContext | null;
    }
  >();
  if (!rows.length) return out;

  const comandaIds = rows.map((r) => r.id as string);
  const apptIds: string[] = [];
  const groomIds: string[] = [];
  const encIds: string[] = [];
  const boardIds: string[] = [];
  for (const r of rows) {
    const ot = String(r.origin_type ?? '');
    const oid = (r.origin_id as string | null) ?? null;
    if (!oid) continue;
    if (ot === 'appointment') apptIds.push(oid);
    else if (ot === 'grooming_session') groomIds.push(oid);
    else if (ot === 'encounter') encIds.push(oid);
    else if (ot === 'boarding_reservation') boardIds.push(oid);
  }

  const unique = (ids: string[]) => [...new Set(ids)];
  const [apptRes, groomRes, encRes, boardRes, openEncRes, recvRes] = await Promise.all([
    unique(apptIds).length
      ? supabaseAdmin
          .from('hub_appointments')
          .select('id, status, starts_at, ends_at, hub_staff_member_id, staff:hub_staff_members(id, full_name)')
          .eq('clinic_id', clinicId)
          .in('id', unique(apptIds))
      : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    unique(groomIds).length
      ? supabaseAdmin
          .from('hub_grooming_sessions')
          .select('id, grooming_stage')
          .eq('clinic_id', clinicId)
          .in('id', unique(groomIds))
          .is('deleted_at', null)
      : Promise.resolve({ data: [] as Array<{ id: string; grooming_stage: string }> }),
    unique(encIds).length
      ? supabaseAdmin
          .from('hub_encounters')
          .select('id, status')
          .eq('clinic_id', clinicId)
          .in('id', unique(encIds))
          .is('deleted_at', null)
      : Promise.resolve({ data: [] as Array<{ id: string; status: string }> }),
    unique(boardIds).length
      ? supabaseAdmin
          .from('hub_boarding_reservations')
          .select('id, status')
          .eq('clinic_id', clinicId)
          .in('id', unique(boardIds))
          .is('deleted_at', null)
      : Promise.resolve({ data: [] as Array<{ id: string; status: string }> }),
    unique(apptIds).length
      ? supabaseAdmin
          .from('hub_encounters')
          .select('id, hub_appointment_id, status')
          .eq('clinic_id', clinicId)
          .in('hub_appointment_id', unique(apptIds))
          .is('deleted_at', null)
          .neq('status', 'cancelled')
          .neq('status', 'completed')
      : Promise.resolve({
          data: [] as Array<{ id: string; hub_appointment_id: string; status: string }>,
        }),
    comandaIds.length
      ? supabaseAdmin
          .from('hub_receivables')
          .select('id, comanda_id, status, final_amount')
          .eq('clinic_id', clinicId)
          .in('comanda_id', comandaIds)
          .neq('status', 'cancelled')
          .is('deleted_at', null)
      : Promise.resolve({
          data: [] as Array<{ id: string; comanda_id: string; status: string; final_amount: number }>,
        }),
  ]);

  const apptRows = (apptRes.data ?? []) as Array<Record<string, unknown>>;
  const apptStatus = new Map(apptRows.map((r) => [String(r.id), String(r.status ?? '')]));
  const apptContext = new Map(
    apptRows.map((r) => {
      const staffRaw = r.staff as { id?: string; full_name?: string } | Array<{ id?: string; full_name?: string }> | null;
      const staff = Array.isArray(staffRaw) ? staffRaw[0] ?? null : staffRaw;
      return [
        String(r.id),
        {
          starts_at: (r.starts_at as string | null) ?? null,
          ends_at: (r.ends_at as string | null) ?? null,
          staff_id: (r.hub_staff_member_id as string | null) ?? staff?.id ?? null,
          staff_name: staff?.full_name ?? null,
        },
      ];
    }),
  );
  const groomStage = new Map(
    (groomRes.data ?? []).map((r) => [String(r.id), String(r.grooming_stage ?? '')]),
  );
  const encStatus = new Map((encRes.data ?? []).map((r) => [String(r.id), String(r.status ?? '')]));
  const boardStatus = new Map((boardRes.data ?? []).map((r) => [String(r.id), String(r.status ?? '')]));
  const openEncByAppt = new Set(
    (openEncRes.data ?? [])
      .map((r) => (r.hub_appointment_id ? String(r.hub_appointment_id) : ''))
      .filter(Boolean),
  );

  const recIds = (recvRes.data ?? []).map((r) => r.id as string);
  const paidByComanda = new Map<string, number>();
  // Saldo canônico por comanda: open_items_total (não faturados) + residual dos recebíveis ativos.
  const receivableResidualByComanda = new Map<string, number>();
  const invoicedItemIds = new Set<string>();
  if (recIds.length > 0) {
    const [{ data: pays }, { data: adjs }, { data: linesCov }] = await Promise.all([
      supabaseAdmin
        .from('hub_payments')
        .select('receivable_id, amount')
        .in('receivable_id', recIds)
        .eq('status', 'posted'),
      supabaseAdmin
        .from('hub_financial_adjustments')
        .select('receivable_id, amount, payment_id')
        .in('receivable_id', recIds)
        .eq('adjustment_type', 'refund')
        .is('payment_id', null),
      supabaseAdmin
        .from('hub_receivable_lines')
        .select('receivable_id, comanda_item_id, covers_comanda_item')
        .in('receivable_id', recIds)
        .not('comanda_item_id', 'is', null),
    ]);
    const paidByRec = new Map<string, number>();
    for (const p of pays ?? []) {
      const rid = String(p.receivable_id);
      paidByRec.set(rid, round2((paidByRec.get(rid) ?? 0) + Number(p.amount ?? 0)));
    }
    const lineRefundByRec = new Map<string, number>();
    for (const a of adjs ?? []) {
      const rid = String(a.receivable_id);
      lineRefundByRec.set(rid, round2((lineRefundByRec.get(rid) ?? 0) + Number(a.amount ?? 0)));
    }
    for (const r of recvRes.data ?? []) {
      const rid = String(r.id);
      const cid = String(r.comanda_id);
      const posted = paidByRec.get(rid) ?? 0;
      const refunds = lineRefundByRec.get(rid) ?? 0;
      const netPaid = Math.max(0, round2(posted - refunds));
      const finalAmt = Number((r as { final_amount?: number }).final_amount ?? 0);
      const residual = Math.max(0, round2(finalAmt - netPaid));
      receivableResidualByComanda.set(
        cid,
        round2((receivableResidualByComanda.get(cid) ?? 0) + residual),
      );
      // Pago bruto por comanda (mantido para paid_total exibido).
      paidByComanda.set(cid, round2((paidByComanda.get(cid) ?? 0) + posted));
    }
    for (const row of linesCov ?? []) {
      const cid = (row as { comanda_item_id: string | null }).comanda_item_id;
      const covers = (row as { covers_comanda_item?: boolean | null }).covers_comanda_item;
      if (cid && covers !== false) invoicedItemIds.add(String(cid));
    }
  }

  // Sum itens em aberto (não faturados) por comanda.
  const openItemsTotalByComanda = new Map<string, number>();
  for (const it of itemRows) {
    const cid = String(it.comanda_id ?? '');
    if (!cid) continue;
    const itemId = String((it as { id?: string }).id ?? '');
    if (itemId && invoicedItemIds.has(itemId)) continue;
    const lineTotal = Number((it as { line_total?: number | string }).line_total ?? 0);
    if (!Number.isFinite(lineTotal) || lineTotal <= 0) continue;
    openItemsTotalByComanda.set(
      cid,
      round2((openItemsTotalByComanda.get(cid) ?? 0) + lineTotal),
    );
  }

  // Executor em lote (mesma regra do assertServiceLinesHaveExecutor).
  const executorBlocked = new Set<string>();
  {
    const checkItems = itemRows.map((it) => ({
      comanda_id: String(it.comanda_id ?? ''),
      origin_type: (it.origin_type as string | null) ?? null,
      origin_id: (it.origin_id as string | null) ?? null,
      line_kind: (it.item_kind as string | null) ?? (it.line_kind as string | null) ?? null,
      description: (it.description as string | null) ?? null,
    }));
    const flat = checkItems.map(({ origin_type, origin_id, line_kind, description }) => ({
      origin_type,
      origin_id,
      line_kind,
      description,
    }));
    const result = await assertServiceLinesHaveExecutor(clinicId, flat);
    if (!result.ok) {
      const missingIds = new Set(result.missing.map((m) => m.origin_id));
      for (const it of checkItems) {
        const oid = it.origin_id ? String(it.origin_id) : '';
        const isApptSvc =
          String(it.origin_type ?? '') === 'appointment_service' ||
          String(it.line_kind ?? '') === 'appointment_service';
        if (it.comanda_id && isApptSvc && oid && missingIds.has(oid)) {
          executorBlocked.add(it.comanda_id);
        }
      }
    }
  }

  for (const r of rows) {
    const cid = r.id as string;
    const ot = String(r.origin_type ?? '');
    const oid = (r.origin_id as string | null) ?? null;
    const originSnapshot = {
      originType: ot,
      originId: oid,
      appointmentStatus: oid ? apptStatus.get(oid) ?? null : null,
      hasOpenEncounter: Boolean(oid && openEncByAppt.has(oid)),
      groomingStage: oid ? groomStage.get(oid) ?? null : null,
      encounterStatus: oid ? encStatus.get(oid) ?? null : null,
      boardingStatus: oid ? boardStatus.get(oid) ?? null : null,
    };
    const operational_complete = classifyComandaOperationalComplete(originSnapshot);
    const origin_cancelled = isComandaOriginCancelled(originSnapshot);
    const paid_total = paidByComanda.get(cid) ?? 0;
    const total_amount = Number(r.total_amount ?? 0);
    // Saldo canônico (aproximado, batch): itens abertos + residual dos recebíveis ativos
    // (líquido = posted − refunds de linha). Alinha com computeComandaBalancePayload sem N+1.
    const openItemsTotal = openItemsTotalByComanda.get(cid) ?? 0;
    const receivableResidual = receivableResidualByComanda.get(cid) ?? 0;
    const hasReceivable = receivableResidualByComanda.has(cid);
    // Fallback conservador quando a comanda ainda não tem recebível ativo:
    // mantém total_amount − pago bruto para não quebrar valores de listagem.
    const balance_due = hasReceivable
      ? round2(Math.max(0, openItemsTotal + receivableResidual))
      : round2(Math.max(0, total_amount - paid_total));
    const handoff_block_code = origin_cancelled
      ? 'ORIGIN_CANCELLED'
      : operational_complete && executorBlocked.has(cid)
        ? 'COMMISSION_EXECUTOR_REQUIRED'
        : null;
    const edit_scopes = computeComandaEditScopes(r, operational_complete, balance_due);
    let origin_status: string | null = null;
    const origin_context = ot === 'appointment' && oid ? apptContext.get(oid) ?? null : null;
    if (oid) {
      if (ot === 'appointment') origin_status = apptStatus.get(oid) ?? null;
      else if (ot === 'grooming_session') origin_status = groomStage.get(oid) ?? null;
      else if (ot === 'encounter') origin_status = encStatus.get(oid) ?? null;
      else if (ot === 'boarding_reservation') origin_status = boardStatus.get(oid) ?? null;
    }
    out.set(cid, {
      paid_total,
      balance_due,
      operational_complete,
      handoff_block_code,
      edit_scopes,
      origin_status,
      origin_context,
    });
  }
  return out;
}

async function enrichCancellationQueueRows(
  clinicId: string,
  rows: Record<string, unknown>[],
  opts?: { skipHeal?: boolean; lightConference?: boolean },
): Promise<Record<string, unknown>[]> {
  if (!rows.length) return rows;
  const skipHeal = Boolean(opts?.skipHeal);
  const lightConference = Boolean(opts?.lightConference);
  const guIds = [...new Set(rows.map((r) => r.guardian_id).filter(Boolean))] as string[];
  const headerPetIds = [...new Set(rows.map((r) => r.pet_id).filter(Boolean))] as string[];
  const comandaIds = rows.map((r) => r.id as string);

  const [guRes, itemsRes] = await Promise.all([
    guIds.length
      ? supabaseAdmin.from('hub_guardians').select('id, full_name').in('id', guIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    comandaIds.length
      ? supabaseAdmin
          .from('hub_comanda_items')
          .select('id, comanda_id, pet_id, description, sort_order, origin_type, origin_id, item_kind, line_total')
          .in('comanda_id', comandaIds)
          .order('sort_order', { ascending: true })
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
  ]);

  type ComandaEnrichment = {
    paid_total: number;
    balance_due: number;
    operational_complete: boolean;
    handoff_block_code: string | null;
    edit_scopes: ReturnType<typeof computeComandaEditScopes> | null;
    origin_status?: string | null;
    origin_context?: LightOriginContext | null;
  };

  let enrichedByComanda: Array<[string, ComandaEnrichment]>;
  if (lightConference) {
    const lightMap = await batchLightComandaConference(
      clinicId,
      rows,
      (itemsRes.data ?? []) as Array<Record<string, unknown>>,
    );
    enrichedByComanda = [...lightMap.entries()];
  } else {
    enrichedByComanda = await Promise.all(
      comandaIds.map(async (cid) => {
        const row = rows.find((r) => r.id === cid);
        if (!row) {
          const { paid_total, balance_due } = await computeComandaBalancePayload(cid, clinicId);
          return [
            cid,
            {
              paid_total,
              balance_due,
              operational_complete: true,
              handoff_block_code: null,
              edit_scopes: null,
            },
          ] as [string, ComandaEnrichment];
        }
        let { paid_total, balance_due } = await computeComandaBalancePayload(cid, clinicId);
        // Cura: quitada sem auto-close, ou reembolsada/estornada sem anular a comanda —
        // evitava fantasma em “Pendentes de dias anteriores” no caixa.
        // skipHeal=true no enrich leve do caixa (listagem) — cura fica no detalhe/handoff.
        if (!skipHeal && String(row.status) === 'aberta' && balance_due <= 0.02) {
          try {
            const voided = await tryVoidComandaAfterSaleFinanciallyEnded({
              clinicId,
              comandaId: cid,
              reason: 'Cura automática: sem saldo cobrável na comanda',
            });
            if (voided.comanda_status === 'cancelada') {
              row.status = 'cancelada';
              ({ paid_total, balance_due } = await computeComandaBalancePayload(cid, clinicId));
            } else {
              const closed = await tryAutoCloseComanda(cid, clinicId);
              if (closed) {
                row.status = 'fechada';
                ({ paid_total, balance_due } = await computeComandaBalancePayload(cid, clinicId));
              }
            }
          } catch (e) {
            console.error('enrichComandaRows tryVoid/tryAutoCloseComanda', cid, e);
          }
        }
        const operational_complete = await isOperationalCompleteForComanda(row);
        let handoff_block_code: string | null = null;
        if (operational_complete) {
          const itemsForExec = ((itemsRes.data ?? []) as Array<Record<string, unknown>>).filter(
            (it) => String(it.comanda_id) === cid,
          );
          const executorCheck = await assertServiceLinesHaveExecutor(
            clinicId,
            itemsForExec.map((it) => ({
              origin_type: (it.origin_type as string | null) ?? null,
              origin_id: (it.origin_id as string | null) ?? null,
              line_kind: (it.item_kind as string | null) ?? null,
              description: (it.description as string | null) ?? null,
            })),
          );
          if (!executorCheck.ok) handoff_block_code = 'COMMISSION_EXECUTOR_REQUIRED';
        }
        const edit_scopes = computeComandaEditScopes(row, operational_complete, balance_due);
        return [
          cid,
          {
            paid_total,
            balance_due,
            operational_complete,
            handoff_block_code,
            edit_scopes,
            origin_status: null,
            origin_context: null,
          },
        ] as [string, ComandaEnrichment];
      }),
    );
  }

  const itemsByComanda = new Map<string, Array<{ pet_id: string | null; description: string }>>();
  const itemPetIds = new Set<string>();
  for (const it of itemsRes.data ?? []) {
    const cid = it.comanda_id as string;
    const petId = (it.pet_id as string | null) ?? null;
    if (petId) itemPetIds.add(petId);
    const list = itemsByComanda.get(cid) ?? [];
    list.push({
      pet_id: petId,
      description: String(it.description ?? '').trim(),
    });
    itemsByComanda.set(cid, list);
  }

  const allPetIds = [...new Set([...headerPetIds, ...itemPetIds])];
  const petRes = allPetIds.length
    ? await supabaseAdmin.from('hub_pets').select('id, name').in('id', allPetIds)
    : { data: [] as Record<string, unknown>[] };

  const guMap = new Map((guRes.data ?? []).map((g) => [g.id as string, g]));
  const petMap = new Map((petRes.data ?? []).map((p) => [p.id as string, p]));
  const enrichedMap = new Map<string, ComandaEnrichment>(enrichedByComanda);

  return rows.map((r) => {
    const cid = r.id as string;
    const gu = r.guardian_id ? guMap.get(r.guardian_id as string) : null;
    const headerPetId = r.pet_id as string | null;
    const headerPet = headerPetId ? petMap.get(headerPetId) : null;
    const items = itemsByComanda.get(cid) ?? [];

    const itemLabels: string[] = [];
    const seenLabel = new Set<string>();
    for (const it of items) {
      const desc = it.description;
      if (!desc || seenLabel.has(desc)) continue;
      seenLabel.add(desc);
      itemLabels.push(desc);
    }

    const petsById = new Map<string, { id: string; name: string }>();
    if (headerPet) {
      petsById.set(headerPet.id as string, { id: headerPet.id as string, name: String(headerPet.name ?? '') });
    }
    for (const it of items) {
      if (!it.pet_id) continue;
      const p = petMap.get(it.pet_id);
      if (!p || petsById.has(it.pet_id)) continue;
      petsById.set(it.pet_id, { id: it.pet_id, name: String(p.name ?? '') });
    }
    const pets = [...petsById.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

    const extra = enrichedMap.get(cid);
    return {
      ...r,
      guardian: gu ? { id: gu.id, full_name: gu.full_name } : null,
      pet: headerPet ? { id: headerPet.id, name: headerPet.name } : pets[0] ?? null,
      pets,
      item_labels: itemLabels,
      items_count: items.length,
      paid_total: extra?.paid_total ?? 0,
      balance_due: extra?.balance_due ?? 0,
      operational_complete: extra?.operational_complete ?? true,
      handoff_block_code: extra?.handoff_block_code ?? null,
      edit_scopes: extra?.edit_scopes ?? null,
      origin_status: extra?.origin_status ?? null,
      origin_context: extra?.origin_context ?? null,
    };
  });
}

export const getHubComandaByOrigin = async (req: Request, res: Response) => {
  try {
    const q = z
      .object({
        clinic_id: uuidStr,
        origin_type: comandaOriginSchema,
        origin_id: uuidStr,
        scope: z.enum(['checkout']).optional(),
      })
      .strict()
      .safeParse(req.query);
    if (!q.success) {
      return res.status(400).json({ error: 'clinic_id, origin_type e origin_id obrigatórios' });
    }
    const { clinic_id, origin_type, origin_id } = q.data;
    let rowId: string | null = null;
    const { data: row, error } = await supabaseAdmin
      .from('hub_comandas')
      .select('id')
      .eq('clinic_id', clinic_id)
      .eq('origin_type', origin_type)
      .eq('origin_id', origin_id)
      .eq('status', 'aberta')
      .is('deleted_at', null)
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    rowId = (row?.id as string) ?? null;

    if (!rowId && origin_type === 'grooming_session') {
      const { data: sess } = await supabaseAdmin
        .from('hub_grooming_sessions')
        .select('hub_appointment_id')
        .eq('id', origin_id)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      const apptId = (sess?.hub_appointment_id as string | null) ?? null;
      if (apptId) {
        const { data: rowAppt } = await supabaseAdmin
          .from('hub_comandas')
          .select('id')
          .eq('clinic_id', clinic_id)
          .eq('origin_type', 'appointment')
          .eq('origin_id', apptId)
          .eq('status', 'aberta')
          .is('deleted_at', null)
          .maybeSingle();
        rowId = (rowAppt?.id as string) ?? null;
      }
    }

    if (!rowId && origin_type === 'encounter') {
      const { data: enc } = await supabaseAdmin
        .from('hub_encounters')
        .select('hub_appointment_id')
        .eq('id', origin_id)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      const apptId = (enc?.hub_appointment_id as string | null) ?? null;
      if (apptId) {
        const { data: rowAppt } = await supabaseAdmin
          .from('hub_comandas')
          .select('id')
          .eq('clinic_id', clinic_id)
          .eq('origin_type', 'appointment')
          .eq('origin_id', apptId)
          .eq('status', 'aberta')
          .is('deleted_at', null)
          .maybeSingle();
        rowId = (rowAppt?.id as string) ?? null;
      }
    }

    if (!rowId && origin_type === 'appointment') {
      rowId = await findOpenGroomingComandaIdForAppointment(clinic_id, origin_id);
      if (!rowId) {
        rowId = await findOpenEncounterComandaIdForAppointment(clinic_id, origin_id);
      }
    }

    if (!rowId) return res.status(404).json({ error: 'Comanda aberta não encontrada' });
    const detail = await getHubComandaDetailPayload(rowId, clinic_id, {
      scope: parseComandaDetailScope(q.data.scope),
    });
    return res.json(detail);
  } catch (e: unknown) {
    console.error('getHubComandaByOrigin', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const listHubComandas = async (req: Request, res: Response) => {
  try {
    const parsed = listComandasQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'clinic_id obrigatório', details: parsed.error.flatten() });
    }
    const { clinic_id, unit_id, status, hub_case_id, cancellation_pending, enrich } = parsed.data;
    let q = supabaseAdmin
      .from('hub_comandas')
      .select('*')
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .order('opened_at', { ascending: false })
      .limit(100);
    if (unit_id) q = q.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    if (status) q = q.eq('status', status);
    if (hub_case_id) q = q.eq('hub_case_id', hub_case_id);
    if (cancellation_pending) {
      q = q.not('cancellation_pending_at', 'is', null).is('cancellation_resolved_at', null);
    }
    const { data, error } = await q;
    if (error) {
      if (String(error.message || '').includes('cancellation_pending')) {
        return res.status(503).json({
          error: 'Colunas de cancelamento na comanda não encontradas. Execute 050_alter_hub_comandas_cancellation_resolution.sql.',
        });
      }
      return res.status(500).json({ error: error.message });
    }
    const rows = (data ?? []) as Record<string, unknown>[];
    if (status === 'aberta' && rows.length > 0) {
      void healOpenComandaVisibilityBestEffort(clinic_id, rows).catch((healErr) => {
        console.warn('listHubComandas healOpenComandaVisibilityBestEffort', healErr);
      });
    }
    const enrichMode = cancellation_pending ? 'true' : enrich ?? 'false';
    const shouldEnrich = enrichMode === 'true' || enrichMode === 'light';
    const comandas = shouldEnrich
      ? await enrichCancellationQueueRows(clinic_id, rows, {
          skipHeal: enrichMode === 'light',
          lightConference: enrichMode === 'light',
        })
      : rows;
    return res.json({ comandas });
  } catch (e: unknown) {
    console.error('listHubComandas', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** Exportado para uso em hubFinancialController (fila sem cobrança). */
export async function fetchOpenComandaOriginKeysExported(clinicId: string): Promise<Set<string>> {
  return fetchOpenComandaOriginKeys(clinicId);
}

export const getHubComandaCancellationPendingCount = async (req: Request, res: Response) => {
  try {
    const parsed = z
      .object({ clinic_id: uuidStr, unit_id: uuidStr.optional() })
      .strict()
      .safeParse(req.query);
    if (!parsed.success) return res.status(400).json({ error: 'clinic_id obrigatório' });
    const { clinic_id, unit_id } = parsed.data;
    let q = supabaseAdmin
      .from('hub_comandas')
      .select('id', { count: 'exact', head: true })
      .eq('clinic_id', clinic_id)
      .not('cancellation_pending_at', 'is', null)
      .is('cancellation_resolved_at', null)
      .is('deleted_at', null);
    if (unit_id) q = q.or(`unit_id.eq.${unit_id},unit_id.is.null`);
    const { count, error } = await q;
    if (error) {
      if (String(error.message || '').includes('cancellation_pending')) {
        return res.json({ count: 0 });
      }
      return res.status(500).json({ error: error.message });
    }
    return res.json({ count: count ?? 0 });
  } catch (e: unknown) {
    console.error('getHubComandaCancellationPendingCount', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const resolveCancellationTestIdem = new Map<string, { payloadHash: string; body: Record<string, unknown> }>();

export function clearResolveCancellationTestIdempotencyStore(): void {
  resolveCancellationTestIdem.clear();
}

export const postHubComandaResolveCancellation = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = resolveCancellationBodySchema.safeParse(req.body);
    if (!idParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.success ? undefined : parsed.error.flatten() });
    }
    const comandaId = idParsed.data;
    const { clinic_id, resolution, reason, cash_session_id } = parsed.data;
    const idempotencyKey = resolveIdempotencyKey({
      bodyKey: parsed.data.idempotency_key,
      headerKey: req.headers['idempotency-key'] ?? req.headers['x-idempotency-key'],
    });
    if (!idempotencyKey) {
      return res.status(400).json({
        error: 'idempotency_key (UUID) obrigatório para resolver cancelamento de comanda.',
      });
    }
    const userId = req.user?.id ?? null;
    const payloadHash = computeCanonicalPayloadHash({
      comanda_id: comandaId,
      resolution,
      reason,
      cash_session_id: cash_session_id ?? null,
    });

    // Caminho principal: RPC 100% atômica e idempotente no PostgreSQL
    let useTestFallback = false;
    try {
      const rpcRes = await resolveComandaCancellationAtomic({
        clinicId: clinic_id,
        comandaId,
        idempotencyKey,
        payloadHash,
        resolution,
        reason,
        cashSessionId: cash_session_id ?? null,
        userId,
      });
      void syncHubAppointmentPaidFromComanda({ clinicId: clinic_id, comandaId });
      const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
      return res.json({
        comanda: detail.comanda,
        detail,
        replayed: rpcRes.replayed,
        credit_granted: rpcRes.credit_granted,
        total_reversed: rpcRes.total_reversed,
      });
    } catch (e: unknown) {
      if (e instanceof FinanceLedgerError) {
        if (e.status === 501 && e.message === 'RPC_FALLBACK_TEST') {
          useTestFallback = true;
        } else {
          return res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
        }
      } else {
        throw e;
      }
    }

    if (!useTestFallback) {
      return res.status(503).json({ error: 'Serviço de resolução de cancelamento indisponível.' });
    }

    // Fallback exclusivo de testes (Jest/mock sem RPC PostgreSQL)
    const idemStoreKey = `${clinic_id}:resolve_comanda_cancellation:${idempotencyKey}`;
    const prevIdem = resolveCancellationTestIdem.get(idemStoreKey);
    if (prevIdem) {
      if (prevIdem.payloadHash !== payloadHash) {
        return res.status(409).json({
          error: 'Esta idempotency_key já foi usada com outro payload. Gere uma nova chave.',
          code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
        });
      }
      return res.json({ ...prevIdem.body, replayed: true });
    }

    const { data: comanda, error: cErr } = await supabaseAdmin
      .from('hub_comandas')
      .select('*')
      .eq('id', comandaId)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (cErr) return res.status(500).json({ error: cErr.message });
    if (!comanda) return res.status(404).json({ error: 'Comanda não encontrada' });
    const row = comanda as Record<string, unknown>;
    if (!row.cancellation_pending_at || row.cancellation_resolved_at) {
      return res.status(409).json({ error: 'Esta comanda não possui pendência de cancelamento para resolver.' });
    }

    const guardianId = row.guardian_id as string | null;
    const { paid_total, total_amount } = await computeComandaBalancePayload(comandaId, clinic_id);

    if (resolution === 'refund') {
      if (paid_total <= 0.009) {
        return res.status(409).json({ error: 'Não há pagamentos na comanda para reembolsar.' });
      }
    } else if (resolution === 'customer_credit') {
      if (!guardianId) {
        return res.status(409).json({ error: 'Comanda sem tutor — não é possível creditar saldo.' });
      }
      if (paid_total <= 0.009) {
        return res.status(409).json({ error: 'Não há pagamentos na comanda para converter em crédito.' });
      }
      if (cash_session_id) {
        const { data: sess } = await supabaseAdmin
          .from('hub_cash_sessions')
          .select('id, clinic_id, status')
          .eq('id', cash_session_id)
          .maybeSingle();
        if (!sess || sess.clinic_id !== clinic_id || sess.status !== 'open') {
          return res.status(409).json({ error: 'Sessão de caixa inválida' });
        }
      }
    } else {
      if (paid_total + 0.02 < total_amount && total_amount > 0.009) {
        return res.status(409).json({
          error: 'Pagamento antecipado não cobre o total da comanda. Use reembolso ou crédito, ou ajuste a comanda antes de manter cobrança.',
        });
      }
    }

    // Guarda otimista no fallback: reivindica a pendência antes de creditar/estornar
    const now = new Date().toISOString();
    const { data: claimed, error: claimErr } = await supabaseAdmin
      .from('hub_comandas')
      .update({
        cancellation_resolution: resolution,
        cancellation_resolution_reason: reason,
        cancellation_resolved_at: now,
        cancellation_resolved_by_user_id: userId,
        cancellation_pending_at: null,
        status: 'fechada',
        closed_at: now,
        financial_status: 'balanced',
      })
      .eq('id', comandaId)
      .eq('clinic_id', clinic_id)
      .is('cancellation_resolved_at', null)
      .not('cancellation_pending_at', 'is', null)
      .select('id');
    if (claimErr) return res.status(500).json({ error: claimErr.message });
    if (!claimed || claimed.length === 0) {
      return res.status(409).json({ error: 'Esta comanda não possui pendência de cancelamento para resolver.' });
    }

    let totalReversed = 0;
    let creditGranted = 0;
    if (resolution === 'refund') {
      const r = await reverseAllComandaPayments(clinic_id, comandaId, reason, userId);
      totalReversed = r.totalReversed;
    } else if (resolution === 'customer_credit') {
      const { totalReversed: tr, restoredCustomerCredit } = await reverseAllComandaPayments(
        clinic_id,
        comandaId,
        reason,
        userId,
      );
      totalReversed = tr;
      const creditToGrant = round2(Math.max(0, Math.min(paid_total, totalReversed) - restoredCustomerCredit));
      if (creditToGrant > 0.009 && guardianId) {
        const { error: crErr } = await supabaseAdmin.from('hub_customer_credit_movements').insert({
          clinic_id,
          guardian_id: guardianId,
          direction: 'in',
          amount: creditToGrant,
          reason,
          comanda_id: comandaId,
          receivable_id: null,
          payment_method: null,
          cash_session_id: cash_session_id ?? null,
          notes: 'Crédito por cancelamento operacional (comanda)',
          created_by_user_id: userId,
        });
        if (crErr) return res.status(500).json({ error: crErr.message });
        creditGranted = creditToGrant;
      }
    } else {
      const { balance_due } = await computeComandaBalancePayload(comandaId, clinic_id);
      const financialStatus: 'balanced' | 'awaiting_balance' =
        balance_due <= 0.02 ? 'balanced' : 'awaiting_balance';
      if (financialStatus !== 'balanced') {
        await supabaseAdmin
          .from('hub_comandas')
          .update({ financial_status: financialStatus })
          .eq('id', comandaId)
          .eq('clinic_id', clinic_id);
      }
    }

    void syncHubAppointmentPaidFromComanda({ clinicId: clinic_id, comandaId });
    const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
    const body = {
      comanda: detail.comanda,
      detail,
      replayed: false,
      credit_granted: creditGranted,
      total_reversed: totalReversed,
    };
    resolveCancellationTestIdem.set(idemStoreKey, { payloadHash, body });
    return res.json(body);
  } catch (e: unknown) {
    console.error('postHubComandaResolveCancellation', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

// ─── ITENS DE COMANDA (adicionar/editar/remover manualmente) ────────────────

/** Recalcula subtotal e total da comanda a partir de todos os itens presentes. */
async function recomputeComandaTotals(comandaId: string, clinicId: string): Promise<void> {
  const { data: comanda } = await supabaseAdmin
    .from('hub_comandas')
    .select('discount_amount')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .single();
  const discount = round2(Number(comanda?.discount_amount ?? 0));

  const { data: items } = await supabaseAdmin
    .from('hub_comanda_items')
    .select('line_total')
    .eq('comanda_id', comandaId);

  const sumAll = round2((items ?? []).reduce((s, r) => s + Number(r.line_total ?? 0), 0));
  const total = round2(Math.max(0, sumAll - discount));
  await supabaseAdmin
    .from('hub_comandas')
    .update({ subtotal_amount: sumAll, total_amount: total })
    .eq('id', comandaId)
    .eq('clinic_id', clinicId);
}

/**
 * Após editar desconto de comanda `series_invoice`, alinha recebível pending e total da fatura.
 * Rejeita se o novo total ficar abaixo do já pago.
 */
async function syncSeriesInvoiceTotalsAfterDiscount(
  comandaId: string,
  clinicId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const { data: comanda } = await supabaseAdmin
    .from('hub_comandas')
    .select('id, origin_type, origin_id, total_amount, discount_amount')
    .eq('id', comandaId)
    .eq('clinic_id', clinicId)
    .maybeSingle();
  if (!comanda || String(comanda.origin_type) !== 'series_invoice') {
    return { ok: true };
  }

  const newTotal = round2(Number(comanda.total_amount ?? 0));
  const { paid_total } = await computeComandaBalancePayload(comandaId, clinicId);
  if (newTotal + 0.009 < paid_total) {
    return {
      ok: false,
      error: `Desconto deixa o total (R$ ${newTotal.toFixed(2)}) abaixo do já pago (R$ ${paid_total.toFixed(2)}).`,
    };
  }

  const { data: receivables } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, status, original_amount, final_amount')
    .eq('comanda_id', comandaId)
    .eq('clinic_id', clinicId)
    .eq('status', 'pending');

  for (const rec of receivables ?? []) {
    // Preserva original_amount intacto; atualiza apenas final_amount, net_amount_at_sale e header_discount_applied.
    const patch: Record<string, unknown> = {
      final_amount: newTotal,
      net_amount_at_sale: newTotal,
      header_discount_applied: round2(Number(comanda.discount_amount ?? 0)),
    };
    const { error } = await supabaseAdmin
      .from('hub_receivables')
      .update(patch)
      .eq('id', rec.id as string)
      .eq('clinic_id', clinicId);
    if (error) {
      return { ok: false, error: error.message };
    }
  }

  const invoiceId = comanda.origin_id as string | null;
  if (invoiceId) {
    await supabaseAdmin
      .from('hub_series_invoices')
      .update({ total_amount: newTotal })
      .eq('id', invoiceId)
      .eq('clinic_id', clinicId);
  }

  return { ok: true };
}

type ComandaItemsRpcOutcome =
  | { status: 'ok'; replayed: boolean }
  | { status: 'fallback' }
  | { status: 'error'; code: 'COMANDA_ITEM_INVOICED' | 'COMANDA_NOT_OPEN' | 'OTHER'; message: string };

/**
 * Chama hub_apply_comanda_items_change (G-04: delete/upsert + recálculo de totais sob lock).
 * `fallback` = RPC ausente no banco (migration 205 não aplicada) → caller usa caminho legado.
 */
async function callApplyComandaItemsChange(args: {
  clinicId: string;
  comandaId: string;
  idempotencyKey: string;
  payloadHash: string;
  deleteIds: string[];
  upserts: Array<Record<string, unknown>>;
  actorUserId: string | null;
}): Promise<ComandaItemsRpcOutcome> {
  const rpc = await supabaseAdmin.rpc('hub_apply_comanda_items_change', {
    p_clinic_id: args.clinicId,
    p_comanda_id: args.comandaId,
    p_idempotency_key: args.idempotencyKey,
    p_payload_hash: args.payloadHash,
    p_delete_ids: args.deleteIds,
    p_upserts: args.upserts,
    p_expected_state_hash: null,
    p_actor_user_id: args.actorUserId,
  });
  if (!rpc.error) {
    const replayed = Boolean((rpc.data as { replayed?: boolean } | null)?.replayed);
    return { status: 'ok', replayed };
  }
  const msg = String(rpc.error.message || '');
  if (/COMANDA_ITEM_INVOICED/.test(msg)) return { status: 'error', code: 'COMANDA_ITEM_INVOICED', message: msg };
  if (/COMANDA_NOT_OPEN/.test(msg)) return { status: 'error', code: 'COMANDA_NOT_OPEN', message: msg };
  const rpcMissing =
    /does not exist|schema cache|42883|PGRST202/i.test(msg) || /could not find/i.test(msg);
  if (rpcMissing) return { status: 'fallback' };
  return { status: 'error', code: 'OTHER', message: msg };
}

const addComandaItemsBodySchema = z
  .object({
    clinic_id: uuidStr,
    edit_context: comandaEditContextSchema,
    idempotency_key: uuidStr.optional(),
    items: z
      .array(
        z.object({
          pet_id: uuidStr.optional().nullable(),
          hub_service_type_id: uuidStr.optional().nullable(),
          hub_inventory_item_id: uuidStr.optional().nullable(),
          hub_inventory_lot_id: uuidStr.optional().nullable(),
          description: z.string().min(1).max(500),
          quantity: z.number().positive().default(1),
          unit_amount: z.number().min(0),
          discount_amount: z.number().min(0).default(0),
          item_kind: z.enum(['service', 'product', 'fee']).default('service'),
        })
      )
      .min(1),
  })
  .strict();

const addComandaExtrasIdemStore = new Map<string, { payloadHash: string; detail: Record<string, unknown> }>();

export function clearAddComandaExtrasTestIdempotencyStore(): void {
  addComandaExtrasIdemStore.clear();
}

export const postHubComandaAddItems = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = addComandaItemsBodySchema.safeParse(req.body);
    if (!idParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.success ? undefined : parsed.error.flatten() });
    }
    const comandaId = idParsed.data;
    const { clinic_id, items, edit_context } = parsed.data;
    const idempotencyKey = resolveIdempotencyKey({
      bodyKey: parsed.data.idempotency_key,
      headerKey: req.headers['idempotency-key'] ?? req.headers['x-idempotency-key'],
    });
    const userId = req.user?.id ?? null;

    let extrasOnly = false;
    try {
      ({ extrasOnly } = await assertComandaEditAllowed(comandaId, clinic_id, edit_context, { allowExtras: true }));
    } catch (e: unknown) {
      const msg = (e as Error).message;
      if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
      return res.status(409).json({ error: msg });
    }

    const extrasPayloadHash = idempotencyKey
      ? computeCanonicalPayloadHash({ comanda_id: comandaId, edit_context, items })
      : null;

    if (extrasOnly && !idempotencyKey) {
      return res.status(400).json({
        error: 'idempotency_key (UUID) obrigatório ao lançar adicionais em comanda já faturada/fechada.',
      });
    }

    if (idempotencyKey && extrasPayloadHash) {
      // Checa tabela persistente (quando existir no Postgres) e fallback em memória
      const { data: existingIdemRow, error: idemQueryErr } = await supabaseAdmin
        .from('hub_financial_idempotency_requests')
        .select('payload_hash, response')
        .eq('clinic_id', clinic_id)
        .eq('operation', 'add_comanda_extras')
        .eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      if (!idemQueryErr && existingIdemRow) {
        if (String(existingIdemRow.payload_hash) !== extrasPayloadHash) {
          return res.status(409).json({
            error: 'Esta idempotency_key já foi usada com outro payload. Gere uma nova chave.',
            code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
          });
        }
        const replayDetail = await getHubComandaDetailPayload(comandaId, clinic_id);
        return res.status(200).json({ ...replayDetail, replayed: true });
      }
      const memKey = `${clinic_id}:add_comanda_extras:${idempotencyKey}`;
      const memHit = addComandaExtrasIdemStore.get(memKey);
      if (memHit) {
        if (memHit.payloadHash !== extrasPayloadHash) {
          return res.status(409).json({
            error: 'Esta idempotency_key já foi usada com outro payload. Gere uma nova chave.',
            code: 'IDEMPOTENCY_KEY_PAYLOAD_MISMATCH',
          });
        }
        return res.status(200).json({ ...memHit.detail, replayed: true });
      }
    }

    const { data: comanda, error: cErr } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, status, clinic_id, unit_id, pet_id, guardian_id')
      .eq('id', comandaId)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (cErr) return res.status(500).json({ error: cErr.message });
    if (!comanda) return res.status(404).json({ error: 'Comanda não encontrada' });

    const defaultPetId = (comanda.pet_id as string | null) ?? null;
    const comandaGuardianId = (comanda.guardian_id as string | null) ?? null;
    const effectivePetIds = items.map((it) => it.pet_id ?? defaultPetId);

    // Isolamento: valida todos os pets efetivos (após default) antes de qualquer escrita.
    for (const petId of effectivePetIds) {
      if (!(await assertPetInClinic(clinic_id, petId))) {
        return res.status(400).json({ error: 'Pet inválido' });
      }
    }
    if (comandaGuardianId) {
      for (const petId of effectivePetIds) {
        if (!petId) continue;
        if (!(await assertGuardianLinkedToPet(petId, comandaGuardianId))) {
          return res.status(400).json({ error: 'Tutor inválido' });
        }
      }
    }

    const { data: maxSortRow } = await supabaseAdmin
      .from('hub_comanda_items')
      .select('sort_order')
      .eq('comanda_id', comandaId)
      .order('sort_order', { ascending: false })
      .limit(1)
      .maybeSingle();
    let sortBase = Number(maxSortRow?.sort_order ?? -1) + 1;

    const productItemIds = [
      ...new Set(
        items
          .filter((it) => it.item_kind === 'product' && it.hub_inventory_item_id)
          .map((it) => it.hub_inventory_item_id as string),
      ),
    ];
    if (productItemIds.length > 0) {
      const { data: invRows, error: invErr } = await supabaseAdmin
        .from('hub_inventory_items')
        .select('id, name, sale_amount, max_sale_discount_pct, allow_price_override_on_sale')
        .eq('clinic_id', clinic_id)
        .in('id', productItemIds)
        .is('deleted_at', null);
      if (invErr) return res.status(500).json({ error: invErr.message });
      const invById = new Map((invRows ?? []).map((r) => [r.id as string, r]));
      for (const it of items) {
        if (it.item_kind !== 'product') continue;
        if (!it.hub_inventory_item_id) {
          return res.status(400).json({ error: 'Produto exige hub_inventory_item_id' });
        }
        if (!it.hub_inventory_lot_id) {
          return res.status(400).json({ error: `Produto "${it.description}" exige lote` });
        }
        const inv = invById.get(it.hub_inventory_item_id);
        if (!inv) {
          return res.status(400).json({ error: `Produto não encontrado: ${it.description}` });
        }
        const priced = validateProductSalePricing({
          item: inv as {
            id: string;
            name?: string | null;
            sale_amount: number | null;
            max_sale_discount_pct: number | null;
            allow_price_override_on_sale: boolean | null;
          },
          quantity: it.quantity,
          unit_amount: it.unit_amount,
          discount_amount: it.discount_amount,
        });
        if (!priced.ok) return res.status(400).json({ error: priced.error });
        const stockErr = await validateLotStockForOut(
          clinic_id,
          it.hub_inventory_item_id,
          it.hub_inventory_lot_id,
          it.quantity,
        );
        if (stockErr) {
          return res.status(400).json({
            error: `${stockErr} (produto: ${it.description})`,
          });
        }
      }
    }

    const sellerStaffId =
      items.some((it) => it.item_kind === 'product') && userId
        ? await resolveStaffIdForUser(clinic_id, userId)
        : null;

    const insertRows = items.map((it) => ({
      // id gerado aqui para o RPC (upsert por id) e para o pós-update de sold_by_staff_id.
      id: randomUUID(),
      clinic_id,
      comanda_id: comandaId,
      pet_id: it.pet_id ?? defaultPetId,
      hub_service_type_id: it.hub_service_type_id ?? null,
      hub_inventory_item_id: it.hub_inventory_item_id ?? null,
      hub_inventory_lot_id: it.hub_inventory_lot_id ?? null,
      description: it.description,
      quantity: it.quantity,
      unit_amount: it.unit_amount,
      discount_amount: it.discount_amount,
      line_total: round2(it.quantity * it.unit_amount - it.discount_amount),
      item_kind: it.item_kind,
      origin_type: 'manual',
      origin_id: null,
      sort_order: sortBase++,
      ...(it.item_kind === 'product' && sellerStaffId ? { sold_by_staff_id: sellerStaffId } : {}),
    }));

    // RPC atômica (G-04): insert + recálculo de totais sob lock da comanda (exige status 'aberta').
    // Comanda fechada (adicional pós-quitação) e RPC ausente seguem o caminho legado.
    let usedRpc = false;
    if (String(comanda.status) === 'aberta') {
      const upserts = insertRows.map((row) => {
        const { clinic_id: _c, comanda_id: _co, sold_by_staff_id: _s, ...rest } = row as typeof row & {
          sold_by_staff_id?: string;
        };
        void _c;
        void _co;
        void _s;
        return rest as Record<string, unknown>;
      });
      const outcome = await callApplyComandaItemsChange({
        clinicId: clinic_id,
        comandaId,
        idempotencyKey: idempotencyKey ?? randomUUID(),
        payloadHash: computeCanonicalPayloadHash({
          op: 'add_comanda_items',
          comanda_id: comandaId,
          edit_context,
          items,
        }),
        deleteIds: [],
        upserts,
        actorUserId: userId,
      });
      if (outcome.status === 'error') {
        if (outcome.code === 'COMANDA_NOT_OPEN') return res.status(409).json({ error: 'Comanda não está aberta' });
        if (outcome.code === 'COMANDA_ITEM_INVOICED') {
          return res.status(409).json({ error: 'Item já faturado e não pode ser alterado' });
        }
        return res.status(500).json({ error: outcome.message });
      }
      if (outcome.status === 'ok') {
        usedRpc = true;
        if (outcome.replayed) {
          // Mesma idempotency_key já aplicada: sem novos itens/eventos.
          const replayDetail = await getHubComandaDetailPayload(comandaId, clinic_id);
          return res.status(200).json({ ...replayDetail, replayed: true });
        }
        // O RPC não grava sold_by_staff_id (comissão do vendedor): complementa por id.
        const soldByRows = insertRows.filter(
          (r) => (r as { sold_by_staff_id?: string }).sold_by_staff_id,
        );
        for (const r of soldByRows) {
          const { error: soldErr } = await supabaseAdmin
            .from('hub_comanda_items')
            .update({ sold_by_staff_id: (r as { sold_by_staff_id?: string }).sold_by_staff_id })
            .eq('id', r.id)
            .eq('comanda_id', comandaId);
          if (soldErr) return res.status(500).json({ error: soldErr.message });
        }
      }
    }
    if (!usedRpc) {
      const { error: insErr } = await supabaseAdmin.from('hub_comanda_items').insert(insertRows);
      if (insErr) return res.status(500).json({ error: insErr.message });

      await recomputeComandaTotals(comandaId, clinic_id);
    }

    // Adicional em comanda quitada/fechada: reabre para cobrar só o saldo do adicional.
    if (extrasOnly && String(comanda.status) === 'fechada') {
      const { error: reopenErr } = await supabaseAdmin
        .from('hub_comandas')
        .update({ status: 'aberta', closed_at: null })
        .eq('id', comandaId)
        .eq('clinic_id', clinic_id)
        .eq('status', 'fechada');
      if (reopenErr) return res.status(500).json({ error: reopenErr.message });
    }
    if (extrasOnly) {
      const { data: fresh } = await supabaseAdmin
        .from('hub_comandas')
        .select('*')
        .eq('id', comandaId)
        .eq('clinic_id', clinic_id)
        .maybeSingle();
      if (fresh) {
        await refreshComandaFinancialStatus(comandaId, clinic_id, fresh as Record<string, unknown>);
      }
      void syncHubAppointmentPaidFromComanda({ clinicId: clinic_id, comandaId });
    }

    for (const row of insertRows) {
      void recordComandaItemAddedEvent({
        clinic_id,
        comanda_id: comandaId,
        item: {
          description: String(row.description),
          item_kind: String(row.item_kind),
          quantity: Number(row.quantity),
          unit_amount: Number(row.unit_amount),
          line_total: Number(row.line_total),
        },
        actor_user_id: userId,
        edit_context,
        source: 'manual',
      });
    }

    const meta = extractRequestMetadata(req);
    void createAuditLog({
      user_id: userId ?? '',
      clinic_id,
      unit_id: (comanda.unit_id as string | null) ?? undefined,
      action: 'comanda_add_items',
      entity_type: 'hub_comandas',
      entity_id: comandaId,
      new_values: { count: items.length, ...(extrasOnly ? { extras_after_paid: true } : {}) },
      ...meta,
    }).catch((err) => {
      console.error('AUDIT_LOG_WRITE_FAILED', {
        action: 'comanda_add_items',
        clinic_id,
        message: (err as Error)?.message,
      });
    });

    const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
    if (idempotencyKey && extrasPayloadHash) {
      addComandaExtrasIdemStore.set(`${clinic_id}:add_comanda_extras:${idempotencyKey}`, {
        payloadHash: extrasPayloadHash,
        detail: detail as unknown as Record<string, unknown>,
      });
      await supabaseAdmin
        .from('hub_financial_idempotency_requests')
        .insert({
          clinic_id,
          operation: 'add_comanda_extras',
          idempotency_key: idempotencyKey,
          payload_hash: extrasPayloadHash,
          response: { ok: true, comanda_id: comandaId, count: items.length },
          created_by_user_id: userId,
        })
        .then(() => undefined, () => undefined);
    }
    return res.status(201).json(detail);
  } catch (e: unknown) {
    console.error('postHubComandaAddItems', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const patchComandaItemBodySchema = z
  .object({
    clinic_id: uuidStr,
    edit_context: comandaEditContextSchema,
    description: z.string().min(1).max(500).optional(),
    quantity: z.number().positive().optional(),
    unit_amount: z.number().min(0).optional(),
    discount_amount: z.number().min(0).optional(),
    hub_inventory_lot_id: uuidStr.optional().nullable(),
  })
  .strict();

/** Item ainda coberto por recebível (reissue reabre; void_sale/devolução mantêm faturado). */
async function comandaItemIsInvoiced(itemId: string): Promise<boolean> {
  const { data: lines, error: lineErr } = await supabaseAdmin
    .from('hub_receivable_lines')
    .select('receivable_id')
    .eq('comanda_item_id', itemId);
  if (lineErr) throw new Error(lineErr.message);
  const recIds = [...new Set((lines ?? []).map((l) => l.receivable_id as string).filter(Boolean))];
  if (recIds.length === 0) return false;
  const { data: recs, error: recErr } = await supabaseAdmin
    .from('hub_receivables')
    .select('id, status, returned_amount, cancel_rebill')
    .in('id', recIds);
  if (recErr) throw new Error(recErr.message);
  return (recs ?? []).some((r) => receivableBillsComandaItem(r));
}

export const patchHubComandaItem = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const itemIdParsed = uuidStr.safeParse(req.params.itemId);
    const parsed = patchComandaItemBodySchema.safeParse(req.body);
    if (!idParsed.success || !itemIdParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos' });
    }
    const comandaId = idParsed.data;
    const itemId = itemIdParsed.data;
    const { clinic_id, edit_context, ...updates } = parsed.data;

    try {
      await assertComandaEditAllowed(comandaId, clinic_id, edit_context);
    } catch (e: unknown) {
      const msg = (e as Error).message;
      if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
      return res.status(409).json({ error: msg });
    }

    const { data: item, error: iErr } = await supabaseAdmin
      .from('hub_comanda_items')
      .select(
        'id, comanda_id, origin_type, origin_id, description, item_kind, quantity, unit_amount, discount_amount, line_total, hub_inventory_item_id, hub_inventory_lot_id',
      )
      .eq('id', itemId)
      .eq('comanda_id', comandaId)
      .maybeSingle();
    if (iErr) return res.status(500).json({ error: iErr.message });
    if (!item) return res.status(404).json({ error: 'Item não encontrado' });

    const originType = String(item.origin_type ?? '');
    const lotEditableOrigin =
      originType === 'manual' || originType === 'vaccination' || originType === 'deworming';

    // Vacina/vermífugo = 1 aplicação = 1 dose baixada no estoque: quantidade fixa em 1.
    if (
      (originType === 'vaccination' || originType === 'deworming') &&
      updates.quantity !== undefined &&
      Number(updates.quantity) !== 1
    ) {
      return res.status(409).json({
        error: 'Vacina e vermífugo são cobrados por aplicação (quantidade 1). Registre outra aplicação se necessário.',
      });
    }

    // Registro clínico já baixado do estoque: trocar o lote aqui não moveria a baixa (estoque divergente).
    if (
      (originType === 'vaccination' || originType === 'deworming') &&
      updates.hub_inventory_lot_id !== undefined &&
      updates.hub_inventory_lot_id !== ((item.hub_inventory_lot_id as string | null) ?? null) &&
      (item.origin_id as string | null)
    ) {
      const { data: preventiveRec } = await supabaseAdmin
        .from(originType === 'vaccination' ? 'hub_vaccination_records' : 'hub_deworming_records')
        .select('stock_movement_id')
        .eq('id', item.origin_id as string)
        .eq('clinic_id', clinic_id)
        .maybeSingle();
      if (preventiveRec && (preventiveRec as { stock_movement_id?: string | null }).stock_movement_id) {
        return res.status(409).json({
          error:
            'Esta aplicação já baixou o estoque do lote atual. Estorne a aplicação no atendimento e registre novamente com o lote correto.',
        });
      }
    }

    // Permitir edição de qualquer item não faturado (manual ou operacional).
    // 'description' só pode ser alterada em itens manuais.
    if (originType !== 'manual' && updates.description !== undefined) {
      return res.status(409).json({ error: 'Descrição só pode ser editada em itens adicionados manualmente' });
    }
    if (updates.hub_inventory_lot_id !== undefined) {
      if (!lotEditableOrigin) {
        return res.status(409).json({
          error: 'Lote só pode ser alterado em itens manuais, de vacina ou vermífugo',
        });
      }
      if (String(item.item_kind) !== 'product' || !item.hub_inventory_item_id) {
        return res.status(400).json({ error: 'Lote só se aplica a produtos de estoque' });
      }
      if (!updates.hub_inventory_lot_id) {
        return res.status(400).json({ error: 'Produto exige lote' });
      }
    }

    if (await comandaItemIsInvoiced(itemId)) {
      return res.status(409).json({ error: 'Item já faturado e não pode ser editado' });
    }

    const qty = updates.quantity ?? Number(item.quantity ?? 1);
    const unit = updates.unit_amount ?? Number(item.unit_amount ?? 0);
    const disc = updates.discount_amount ?? Number(item.discount_amount ?? 0);
    const nextLotId =
      updates.hub_inventory_lot_id !== undefined
        ? updates.hub_inventory_lot_id
        : ((item.hub_inventory_lot_id as string | null) ?? null);

    if (String(item.item_kind) === 'product' && item.hub_inventory_item_id) {
      const { data: inv, error: invErr } = await supabaseAdmin
        .from('hub_inventory_items')
        .select('id, name, sale_amount, max_sale_discount_pct, allow_price_override_on_sale')
        .eq('id', item.hub_inventory_item_id as string)
        .eq('clinic_id', clinic_id)
        .is('deleted_at', null)
        .maybeSingle();
      if (invErr) return res.status(500).json({ error: invErr.message });
      if (!inv) return res.status(400).json({ error: 'Produto de estoque não encontrado' });
      const priced = validateProductSalePricing({
        item: inv as {
          id: string;
          name?: string | null;
          sale_amount: number | null;
          max_sale_discount_pct: number | null;
          allow_price_override_on_sale: boolean | null;
        },
        quantity: qty,
        unit_amount: unit,
        discount_amount: disc,
      });
      if (!priced.ok) return res.status(400).json({ error: priced.error });
      if (!nextLotId) {
        return res.status(400).json({ error: 'Produto exige lote' });
      }
      const stockErr = await validateLotStockForOut(
        clinic_id,
        item.hub_inventory_item_id as string,
        nextLotId,
        qty,
      );
      if (stockErr) return res.status(400).json({ error: stockErr });
    }

    const line_total = round2(qty * unit - disc);

    // RPC atômica (G-04): o upsert por id faz UPDATE parcial (COALESCE) + recálculo de totais sob lock.
    // Fallback direto se RPC ausente.
    const patchUpsert: Record<string, unknown> = { id: itemId, ...updates, line_total };
    const patchOutcome = await callApplyComandaItemsChange({
      clinicId: clinic_id,
      comandaId,
      idempotencyKey: randomUUID(),
      payloadHash: computeCanonicalPayloadHash({
        op: 'patch_comanda_item',
        comanda_id: comandaId,
        item_id: itemId,
        upsert: patchUpsert,
      }),
      deleteIds: [],
      upserts: [patchUpsert],
      actorUserId: req.user?.id ?? null,
    });
    let patchUsedRpc = false;
    if (patchOutcome.status === 'error') {
      if (patchOutcome.code === 'COMANDA_NOT_OPEN') return res.status(409).json({ error: 'Comanda não está aberta' });
      if (patchOutcome.code === 'COMANDA_ITEM_INVOICED') {
        return res.status(409).json({ error: 'Item já faturado e não pode ser editado' });
      }
      return res.status(500).json({ error: patchOutcome.message });
    }
    if (patchOutcome.status === 'ok') {
      patchUsedRpc = true;
    } else {
      const { error: upErr } = await supabaseAdmin
        .from('hub_comanda_items')
        .update({ ...updates, line_total })
        .eq('id', itemId);
      if (upErr) return res.status(500).json({ error: upErr.message });
    }

    // Legado: vacina/vermífugo na comanda sem lote — ao atribuir lote, baixa estoque no registro clínico se ainda faltar.
    if (
      (originType === 'vaccination' || originType === 'deworming') &&
      updates.hub_inventory_lot_id &&
      item.hub_inventory_item_id &&
      (item.origin_id as string | null)
    ) {
      const originId = item.origin_id as string;
      if (originType === 'vaccination') {
        const { data: vax } = await supabaseAdmin
          .from('hub_vaccination_records')
          .select('id, stock_movement_id, vaccine_name')
          .eq('id', originId)
          .eq('clinic_id', clinic_id)
          .maybeSingle();
        if (vax && !(vax.stock_movement_id as string | null)) {
          const movement = await createEncounterStockOut({
            clinicId: clinic_id,
            itemId: item.hub_inventory_item_id as string,
            lotId: updates.hub_inventory_lot_id,
            qty: 1,
            notes: `Vacina aplicada: ${String(vax.vaccine_name ?? 'Vacina')}`,
            referenceType: 'vaccination',
            referenceId: originId,
            createdBy: req.user?.id ?? null,
          });
          if ('error' in movement) {
            return res.status(400).json({ error: movement.error });
          }
          await supabaseAdmin
            .from('hub_vaccination_records')
            .update({
              hub_inventory_lot_id: updates.hub_inventory_lot_id,
              stock_movement_id: movement.id,
            })
            .eq('id', originId)
            .eq('clinic_id', clinic_id);
        } else if (vax) {
          await supabaseAdmin
            .from('hub_vaccination_records')
            .update({ hub_inventory_lot_id: updates.hub_inventory_lot_id })
            .eq('id', originId)
            .eq('clinic_id', clinic_id);
        }
      } else {
        const { data: dew } = await supabaseAdmin
          .from('hub_deworming_records')
          .select('id, stock_movement_id, product_name')
          .eq('id', originId)
          .eq('clinic_id', clinic_id)
          .maybeSingle();
        if (dew && !(dew.stock_movement_id as string | null)) {
          const movement = await createEncounterStockOut({
            clinicId: clinic_id,
            itemId: item.hub_inventory_item_id as string,
            lotId: updates.hub_inventory_lot_id,
            qty: 1,
            notes: `Vermífugo aplicado: ${String(dew.product_name ?? 'Vermífugo')}`,
            referenceType: 'deworming',
            referenceId: originId,
            createdBy: req.user?.id ?? null,
          });
          if ('error' in movement) {
            return res.status(400).json({ error: movement.error });
          }
          await supabaseAdmin
            .from('hub_deworming_records')
            .update({
              hub_inventory_lot_id: updates.hub_inventory_lot_id,
              stock_movement_id: movement.id,
            })
            .eq('id', originId)
            .eq('clinic_id', clinic_id);
        } else if (dew) {
          await supabaseAdmin
            .from('hub_deworming_records')
            .update({ hub_inventory_lot_id: updates.hub_inventory_lot_id })
            .eq('id', originId)
            .eq('clinic_id', clinic_id);
        }
      }
    }

    const changes: string[] = [];
    if (updates.description !== undefined && updates.description !== String(item.description ?? '')) {
      changes.push(`descrição alterada`);
    }
    if (updates.quantity !== undefined && updates.quantity !== Number(item.quantity ?? 1)) {
      changes.push(`quantidade ${Number(item.quantity ?? 1)} → ${updates.quantity}`);
    }
    if (updates.unit_amount !== undefined && updates.unit_amount !== Number(item.unit_amount ?? 0)) {
      const before = Number(item.unit_amount ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      const after = updates.unit_amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      changes.push(`valor unitário ${before} → ${after}`);
    }
    if (updates.discount_amount !== undefined && updates.discount_amount !== Number(item.discount_amount ?? 0)) {
      const before = Number(item.discount_amount ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      const after = updates.discount_amount.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      changes.push(`desconto ${before} → ${after}`);
    }
    if (
      updates.hub_inventory_lot_id !== undefined &&
      updates.hub_inventory_lot_id !== ((item.hub_inventory_lot_id as string | null) ?? null)
    ) {
      changes.push('lote alterado');
    }
    if (changes.length > 0) {
      void recordComandaEvent({
        clinic_id,
        comanda_id: comandaId,
        event_type: 'item_updated',
        title: comandaItemEventTitle('updated', String(item.item_kind ?? 'service')),
        body: comandaItemUpdateBody(String(item.description ?? 'Item'), changes),
        metadata: {
          item_id: itemId,
          changes,
          line_total_before: Number(item.line_total ?? 0),
          line_total_after: line_total,
        },
        actor_user_id: req.user?.id ?? null,
        edit_context,
      });
    }

    if (!patchUsedRpc) await recomputeComandaTotals(comandaId, clinic_id);
    const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
    return res.json(detail);
  } catch (e: unknown) {
    console.error('patchHubComandaItem', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

export const deleteHubComandaItem = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const itemIdParsed = uuidStr.safeParse(req.params.itemId);
    const clinicParsed = uuidStr.safeParse(req.query.clinic_id ?? req.body?.clinic_id);
    if (!idParsed.success || !itemIdParsed.success || !clinicParsed.success) {
      return res.status(400).json({ error: 'Parâmetros inválidos' });
    }
    const comandaId = idParsed.data;
    const itemId = itemIdParsed.data;
    const clinic_id = clinicParsed.data;
    const userId = req.user?.id ?? null;
    const editContextParsed = comandaEditContextSchema.safeParse(req.query.edit_context ?? req.body?.edit_context);
    const edit_context = editContextParsed.success ? editContextParsed.data : 'caixa';

    try {
      await assertComandaEditAllowed(comandaId, clinic_id, edit_context);
    } catch (e: unknown) {
      const msg = (e as Error).message;
      if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
      return res.status(409).json({ error: msg });
    }

    const { data: item } = await supabaseAdmin
      .from('hub_comanda_items')
      .select('id, comanda_id, origin_type, description, item_kind, quantity, unit_amount, line_total')
      .eq('id', itemId)
      .eq('comanda_id', comandaId)
      .maybeSingle();
    if (!item) return res.status(404).json({ error: 'Item não encontrado' });
    if ((item.origin_type as string) !== 'manual') {
      return res.status(409).json({ error: 'Apenas itens adicionados manualmente podem ser removidos' });
    }

    if (await comandaItemIsInvoiced(itemId)) {
      return res.status(409).json({ error: 'Item já faturado e não pode ser removido' });
    }

    const itemSnap = itemSnapshotFromRow(item as Record<string, unknown>);

    // RPC atômica (G-04): delete+recalculo de totais sob lock da comanda. Fallback direto se RPC ausente.
    const delIdemKey = randomUUID();
    const delPayloadHash = computeCanonicalPayloadHash({
      op: 'delete_comanda_item',
      comanda_id: comandaId,
      item_id: itemId,
    });
    const rpcDel = await supabaseAdmin.rpc('hub_apply_comanda_items_change', {
      p_clinic_id: clinic_id,
      p_comanda_id: comandaId,
      p_idempotency_key: delIdemKey,
      p_payload_hash: delPayloadHash,
      p_delete_ids: [itemId],
      p_upserts: [],
      p_expected_state_hash: null,
      p_actor_user_id: userId,
    });
    if (rpcDel.error) {
      const msg = String(rpcDel.error.message || '');
      const rpcMissing =
        /does not exist|schema cache|42883|PGRST202/i.test(msg) ||
        /could not find/i.test(msg);
      if (/COMANDA_ITEM_INVOICED/.test(msg)) {
        return res.status(409).json({ error: 'Item já faturado e não pode ser removido' });
      }
      if (/COMANDA_NOT_OPEN/.test(msg)) {
        return res.status(409).json({ error: 'Comanda não está aberta' });
      }
      if (!rpcMissing) return res.status(500).json({ error: msg });
      const { error: delErr } = await supabaseAdmin.from('hub_comanda_items').delete().eq('id', itemId);
      if (delErr) return res.status(500).json({ error: delErr.message });
      await recomputeComandaTotals(comandaId, clinic_id);
    }

    void recordComandaItemRemovedEvent({
      clinic_id,
      comanda_id: comandaId,
      item: itemSnap,
      actor_user_id: userId,
      edit_context,
      source: 'manual',
    });

    const { data: comandaUnitRow } = await supabaseAdmin
      .from('hub_comandas')
      .select('unit_id')
      .eq('id', comandaId)
      .eq('clinic_id', clinic_id)
      .maybeSingle();
    const meta = extractRequestMetadata(req);
    void createAuditLog({
      user_id: userId ?? '',
      clinic_id,
      unit_id: ((comandaUnitRow as { unit_id?: string | null } | null)?.unit_id as string | null) ?? undefined,
      action: 'comanda_remove_item',
      entity_type: 'hub_comandas',
      entity_id: comandaId,
      new_values: { item_id: itemId },
      ...meta,
    }).catch((err) => {
      console.error('AUDIT_LOG_WRITE_FAILED', {
        action: 'comanda_remove_item',
        clinic_id,
        message: (err as Error)?.message,
      });
    });

    const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
    return res.json(detail);
  } catch (e: unknown) {
    console.error('deleteHubComandaItem', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

/** Sugestão de preço para item de comanda (mesmo motor do orçamento). */
const suggestComandaItemPriceBodySchema = z
  .object({
    clinic_id: uuidStr,
    hub_service_type_id: uuidStr,
    pet: z.object({
      size_tier: z.string().default('medio'),
      birth_date: z.string().optional().nullable(),
      coat_type: z.string().optional().nullable(),
    }),
  })
  .strict();

export const postHubComandaSuggestItemPrice = async (req: Request, res: Response) => {
  try {
    const parsed = suggestComandaItemPriceBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Dados inválidos', details: parsed.error.flatten() });
    const { clinic_id, hub_service_type_id, pet } = parsed.data;

    const { data: st } = await supabaseAdmin
      .from('hub_service_types')
      .select('id, service_group, pricing_matrix, cost_amount, sale_amount')
      .eq('id', hub_service_type_id)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (!st) return res.status(404).json({ error: 'Tipo de serviço não encontrado' });

    const { data: cs } = await supabaseAdmin
      .from('hub_clinic_settings')
      .select('pet_puppy_max_months')
      .eq('clinic_id', clinic_id)
      .maybeSingle();
    const puppyMaxMonths = Number(cs?.pet_puppy_max_months ?? 8);

    const petFields: PetPricingFields = {
      size_tier: pet.size_tier,
      birth_date: pet.birth_date ?? null,
      coat_type: pet.coat_type ?? null,
    };

    try {
      const resolved = resolveServiceLinePricing({
        serviceType: {
          id: st.id as string,
          service_group: st.service_group as string,
          pricing_matrix: st.pricing_matrix,
          cost_amount: Number(st.cost_amount ?? 0),
          sale_amount: Number(st.sale_amount ?? 0),
        },
        pet: petFields,
        appointmentDateYmd: new Date().toISOString().slice(0, 10),
        puppyMaxMonths,
        overrideTier: null,
        overrideCoatType: null,
      });
      return res.json({
        unit_price: resolved.sale,
        applied_porte: resolved.porteTierApplied,
        applied_coat_type: resolved.coatTypeApplied,
      });
    } catch {
      return res.json({ unit_price: Number(st.sale_amount ?? 0), applied_porte: null, applied_coat_type: null });
    }
  } catch (e: unknown) {
    console.error('postHubComandaSuggestItemPrice', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

// ─── CHECKOUT EM CONJUNTO (várias comandas do mesmo tutor) ───────────────────

const checkoutBulkBodySchema = z
  .object({
    clinic_id: uuidStr,
    unit_id: uuidStr.optional().nullable(),
    comanda_ids: z.array(uuidStr).min(1).max(20),
    grouping: z.enum(['all', 'by_pet']).default('all'),
    action: z.enum(['receive_now', 'leave_pending', 'cancel']),
    due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    payment_timing: z.enum(['on_checkout', 'advance']).default('on_checkout'),
    /** Para receive_now: método e valor (aplicado a cada comanda proporcionalmente, ou por grupo). */
    payment_method: z.string().optional().nullable(),
    cash_session_id: uuidStr.optional().nullable(),
    /** Mapa opcional comanda_id|receivable_id → idempotency_key (uuid) por pagamento. */
    idempotency_keys: z.record(z.string().uuid(), uuidStr).optional(),
  })
  .strict();

export const postHubComandaCheckoutBulk = async (req: Request, res: Response) => {
  try {
    const parsed = checkoutBulkBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.error.flatten() });
    }
    const {
      clinic_id,
      comanda_ids,
      action,
      due_date,
      payment_timing,
      payment_method,
      cash_session_id,
      idempotency_keys: bulkIdempotencyKeys,
    } = parsed.data;
    const userId = req.user?.id ?? null;

    if (action === 'leave_pending' && !due_date) {
      return res.status(400).json({ error: 'due_date obrigatório para deixar pendente' });
    }

    if (action === 'receive_now' && payment_method) {
      const clinicSettings = await getOrCreateHubClinicSettings(clinic_id);
      try {
        assertPaymentMethodInList(payment_method, clinicSettings.accepted_payment_methods);
      } catch (e) {
        if (e instanceof PaymentMethodNotAcceptedError) {
          return res.status(400).json({ error: e.message });
        }
        throw e;
      }
    }

    // Valida que todas as comandas existem, pertencem à clínica e estão abertas
    const { data: comandas, error: cErr } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, status, guardian_id, unit_id, total_amount')
      .eq('clinic_id', clinic_id)
      .in('id', comanda_ids)
      .is('deleted_at', null);
    if (cErr) return res.status(500).json({ error: cErr.message });
    if ((comandas ?? []).length !== comanda_ids.length) {
      return res.status(404).json({ error: 'Uma ou mais comandas não foram encontradas' });
    }
    const notOpen = (comandas ?? []).filter((c) => String(c.status) !== 'aberta');
    if (notOpen.length > 0) {
      const detail = notOpen
        .map((c) => {
          const st = String(c.status ?? 'desconhecido');
          const label =
            st === 'fechada'
              ? 'fechada (já quitada ou encerrada)'
              : st === 'cancelada'
                ? 'cancelada'
                : st;
          return `${c.id} (${label})`;
        })
        .join(', ');
      return res.status(409).json({
        error: `Comanda(s) não elegíveis para este lote — remova-as e tente de novo: ${detail}`,
      });
    }

    // leave_pending: caminho único (recebível + linhas + finance_handoff_at)
    if (action === 'leave_pending') {
      const results: { comanda_id: string; receivable_ids: string[]; error?: string; code?: string }[] = [];
      for (const comanda of comandas ?? []) {
        const row = await leavePendingHandoffComanda(comanda.id as string, clinic_id, {
          dueDate: due_date as string,
          userId,
        });
        if (row.skipped && (!row.error || isSkippableLeavePendingHandoffError(row.error))) {
          results.push({
            comanda_id: row.comanda_id,
            receivable_ids: row.receivable_ids,
            error: row.error,
            ...(row.code ? { code: row.code } : {}),
          });
          continue;
        }
        results.push({
          comanda_id: row.comanda_id,
          receivable_ids: row.receivable_ids,
          error: row.error,
          ...(row.code ? { code: row.code } : {}),
        });
      }
      const meta = extractRequestMetadata(req);
      const bulkUnitIds = [...new Set((comandas ?? []).map((row) => (row as { unit_id?: string | null }).unit_id).filter(Boolean))];
      void createAuditLog({
        user_id: userId ?? '',
        clinic_id,
        unit_id: bulkUnitIds.length === 1 ? String(bulkUnitIds[0]) : undefined,
        action: 'comanda_checkout_bulk',
        entity_type: 'hub_comandas',
        new_values: { comanda_ids, action, results },
        ...meta,
      }).catch((err) => {
        console.error('AUDIT_LOG_WRITE_FAILED', {
          action: 'comanda_checkout_bulk',
          clinic_id,
          message: (err as Error)?.message,
        });
      });
      const hasErrors = results.some(
        (r) => r.error && !isSkippableLeavePendingHandoffError(r.error),
      );
      return res.status(hasErrors ? 207 : 201).json({ results, partial_errors: hasErrors });
    }

    // receive_now: cada comanda via settle atômico (uma transação / comanda).
    // Sem bill+pay com compensação — alinhado ao plano G-04.
    {
      const { isComandaSettleV1Enabled } = await import('./comandaSettlementTypes.js');
      if (action === 'receive_now' && isComandaSettleV1Enabled()) {
        const { settleOneComandaForBulk } = await import('./comandaSettlementBulk.js');
        const results: {
          comanda_id: string;
          receivable_ids: string[];
          settlement_id?: string;
          error?: string;
          code?: string;
        }[] = [];
        for (const comanda of comandas ?? []) {
          const comandaId = comanda.id as string;
          const row = await settleOneComandaForBulk({
            clinicId: clinic_id,
            comandaId,
            mode: 'receive',
            paymentMethod: payment_method ?? null,
            cashSessionId: cash_session_id ?? null,
            dueDate: due_date ?? null,
            userId,
            idempotencyKey: bulkIdempotencyKeys?.[comandaId] ?? null,
          });
          results.push(row);
        }
        const meta = extractRequestMetadata(req);
        const bulkUnitIds = [...new Set((comandas ?? []).map((row) => (row as { unit_id?: string | null }).unit_id).filter(Boolean))];
        void createAuditLog({
          user_id: userId ?? '',
          clinic_id,
          unit_id: bulkUnitIds.length === 1 ? String(bulkUnitIds[0]) : undefined,
          action: 'comanda_checkout_bulk',
          entity_type: 'hub_comandas',
          new_values: { comanda_ids, action: 'receive_now', settle: true, results },
          ...meta,
        }).catch((err) => {
          console.error('AUDIT_LOG_WRITE_FAILED', {
            action: 'comanda_checkout_bulk',
            clinic_id,
            message: (err as Error)?.message,
          });
        });
        const hasErrors = results.some((r) => r.error);
        return res.status(hasErrors ? 207 : 201).json({ results, partial_errors: hasErrors });
      }
      if (action === 'receive_now' && !isComandaSettleV1Enabled()) {
        return res.status(503).json({
          error:
            'Recebimento em lote exige settle v1. Ative HUB_COMANDA_SETTLE_V1 ou cobre as comandas individualmente.',
          code: 'SETTLE_DISABLED',
        });
      }
    }

    // Processa cada comanda individualmente reaproveitando o checkout existente
    // (caminhos legados: cancel / fallback sem settle — receive_now já retornou acima).
    const results: { comanda_id: string; receivable_ids: string[]; error?: string }[] = [];
    const rolledBack: string[] = [];

    for (const comanda of comandas ?? []) {
      const comandaId = comanda.id as string;
      try {
        // Simulamos o body do checkout individual
        const checkoutBody: Record<string, unknown> = {
          clinic_id,
          grouping: 'all',
          action,
          payment_timing,
        };
        if (due_date) checkoutBody.due_date = due_date;
        if (action === 'receive_now' && payment_method) {
          checkoutBody.payments = [
            {
              group_index: 0,
              amount: round2(Number(comanda.total_amount ?? 0)),
              payment_method,
              cash_session_id: cash_session_id ?? null,
              installments: 1,
            },
          ];
        }

        // receive_now / cancel — leave_pending já foi tratado acima
        const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
        const items = (detail.items as Record<string, unknown>[]).filter(
          (it) => (detail.open_item_ids as string[]).includes(it.id as string)
        );
        const unitId = (detail.comanda as Record<string, unknown>).unit_id as string | null;

        if (items.length === 0) {
          if (action === 'receive_now') {
            const bal = Number((detail as { balance_due?: number }).balance_due ?? 0);
            const activeRecIds = (detail.active_receivable_ids as string[] | undefined) ?? [];
            if (bal <= 0.02) {
              await tryAutoCloseComanda(comandaId, clinic_id);
              results.push({ comanda_id: comandaId, receivable_ids: activeRecIds });
            } else if (activeRecIds.length > 0 && payment_method) {
              // Já faturada: liquidar recebíveis em aberto (sem recriar linhas).
              const paidIds: string[] = [];
              let payError: string | null = null;
              for (const rid of activeRecIds) {
                const { data: rec } = await supabaseAdmin
                  .from('hub_receivables')
                  .select('id, status, final_amount, unit_id, guardian_id, comanda_id')
                  .eq('id', rid)
                  .maybeSingle();
                if (!rec || rec.status === 'cancelled' || rec.status === 'paid') continue;
                const { data: pays } = await supabaseAdmin
                  .from('hub_payments')
                  .select('amount')
                  .eq('receivable_id', rid)
                  .eq('status', 'posted');
                const paidSoFar = round2((pays ?? []).reduce((a, row) => a + Number(row.amount ?? 0), 0));
                const due = round2(Math.max(0, Number(rec.final_amount ?? 0) - paidSoFar));
                if (due <= 0.009) continue;

                const { insertPostedPaymentWithIdempotency, validatePaymentCashSession, recalculateReceivableFromPosted } =
                  await import('./hubFinanceLedger.js');
                const cashCheck = await validatePaymentCashSession({
                  clinicId: clinic_id,
                  paymentMethod: payment_method,
                  cashSessionId: cash_session_id ?? null,
                  receivableUnitId: (rec.unit_id as string | null) ?? null,
                });
                if (!cashCheck.ok) {
                  payError = cashCheck.error;
                  break;
                }
                const validatedCashSessionId = cashCheck.cash_session_id;

                const creditGuardianId =
                  (rec.guardian_id as string | null) ??
                  ((detail.comanda as Record<string, unknown>).guardian_id as string | null);
                if (payment_method === 'customer_credit' && !creditGuardianId) {
                  payError = 'Comanda sem tutor — não é possível pagar com crédito.';
                  break;
                }

                const lineKey = bulkIdempotencyKeys?.[rid] ?? bulkIdempotencyKeys?.[comandaId] ?? null;
                const inserted = await insertPostedPaymentWithIdempotency({
                  clinicId: clinic_id,
                  receivableId: rid,
                  cashSessionId: validatedCashSessionId,
                  amount: due,
                  paymentMethod: payment_method,
                  installments: 1,
                  paymentDate: new Date().toISOString(),
                  notes: null,
                  createdByUserId: userId,
                  paymentTiming: payment_timing,
                  idempotencyKey: lineKey,
                });
                if (!inserted.ok) {
                  payError = inserted.error;
                  break;
                }
                const nextStatus = await recalculateReceivableFromPosted(rid);
                paidIds.push(rid);
                if (nextStatus === 'paid') {
                  void markHubAppointmentPaidFromReceivable({ clinicId: clinic_id, receivableId: rid });
                }
              }
              if (payError) {
                results.push({ comanda_id: comandaId, receivable_ids: paidIds, error: payError });
              } else if (paidIds.length === 0) {
                results.push({
                  comanda_id: comandaId,
                  receivable_ids: [],
                  error: 'Não há saldo em aberto para receber nesta comanda',
                });
              } else {
                await tryAutoCloseComanda(comandaId, clinic_id);
                results.push({ comanda_id: comandaId, receivable_ids: paidIds });
              }
            } else {
              results.push({
                comanda_id: comandaId,
                receivable_ids: [],
                error: 'Não há itens em aberto para faturar',
              });
            }
          } else {
            results.push({
              comanda_id: comandaId,
              receivable_ids: [],
            });
          }
          continue;
        }

        const guardianId = (detail.comanda as Record<string, unknown>).guardian_id as string;
        const subtotal = round2(items.reduce((s, it) => s + Number(it.line_total ?? 0), 0));
        if (action !== 'receive_now') {
          const bulkExecutorCheck = await assertServiceLinesHaveExecutor(clinic_id, items);
          if (!bulkExecutorCheck.ok) {
            results.push({
              comanda_id: comandaId,
              receivable_ids: [],
              error: bulkExecutorCheck.message,
            });
            continue;
          }
        }
        const batchCostByItem = await loadInventoryCostByItemId(clinic_id, items as Record<string, unknown>[]);
        const commissionByItem = await buildCommissionInsertFieldsForItems({
          clinicId: clinic_id,
          items: items as Record<string, unknown>[],
          originalAmount: subtotal,
          netAmountAtSale: subtotal,
          actingUserId: userId,
          allowActingUserAsSaleAuthor: false,
        });
        const bulkLines: CheckoutBillLine[] = items.map((it, sort) => {
          const lineKind =
            String(it.item_kind ?? '') === 'product'
              ? 'product'
              : mapItemToReceivableLineKind((it.origin_type as string | null) ?? null);
          const snap = commissionByItem.get(String(it.id));
          return {
            comanda_item_id: it.id as string,
            pet_id: (it.pet_id as string | null) ?? null,
            line_kind: lineKind,
            source_line_id: (it.origin_id as string | null) ?? null,
            hub_service_type_id: (it.hub_service_type_id as string | null) ?? null,
            hub_inventory_item_id: (it.hub_inventory_item_id as string | null) ?? null,
            hub_inventory_lot_id: (it.hub_inventory_lot_id as string | null) ?? null,
            description: String(it.description),
            quantity: Number(it.quantity ?? 1),
            unit_sale_amount: Number(it.unit_amount ?? 0),
            unit_cost_amount: productUnitCostSnapshot(batchCostByItem, it as Record<string, unknown>),
            line_total: Number(it.line_total ?? 0),
            sort_order: sort,
            ...snapshotToInsertFields(snap),
          };
        });

        const stockPlan = buildCheckoutStockOuts({
          comandaId,
          items: items as Record<string, unknown>[],
          costByItem: batchCostByItem,
          createdByUserId: userId,
        });
        if (stockPlan.error) {
          results.push({ comanda_id: comandaId, receivable_ids: [], error: stockPlan.error });
          continue;
        }

        const billed = await billComandaCheckoutAtomic({
          clinicId: clinic_id,
          comandaId,
          createdByUserId: userId,
          groups: [
            {
              source_id: randomUUID(),
              unit_id: unitId,
              guardian_id: guardianId,
              original_amount: subtotal,
              final_amount: subtotal,
              due_date: null,
              lines: bulkLines,
            },
          ],
          stockOuts: stockPlan.stockOuts,
        });
        if (!billed.ok) {
          results.push({
            comanda_id: comandaId,
            receivable_ids: [],
            error: billed.error,
            ...(billed.code ? { code: billed.code as 'COMANDA_ITEM_ALREADY_BILLED' } : {}),
          });
          continue;
        }
        const receivableId = billed.receivableIds[0]!;
        const bulkMovementIds = billed.movementIds;

        // Pós-194/205: nunca hard-delete linhas/recebível (trigger anti-hard-delete).
        // Compensa com estorno + cancel atômico.
        const rollbackBulkBill = async () => {
          const { recoverCheckoutAfterPartialFailure } = await import('./hubCheckoutRollback.js');
          const recovery = await recoverCheckoutAfterPartialFailure({
            clinicId: clinic_id,
            userId,
            receivableIds: [receivableId],
            postedPaymentIds: [],
            reason: 'Rollback de checkout em lote — falha intermediária',
          });
          if (recovery.errors.length) {
            console.error('rollbackBulkBill recovery errors', recovery.errors);
          }
        };

        if (action === 'receive_now' && payment_method) {
          const { insertPostedPaymentWithIdempotency, validatePaymentCashSession, recalculateReceivableFromPosted } =
            await import('./hubFinanceLedger.js');
          const cashCheck = await validatePaymentCashSession({
            clinicId: clinic_id,
            paymentMethod: payment_method,
            cashSessionId: cash_session_id ?? null,
            receivableUnitId: unitId,
          });
          if (!cashCheck.ok) {
            await rollbackBulkBill();
            results.push({ comanda_id: comandaId, receivable_ids: [], error: cashCheck.error });
            continue;
          }
          const validatedCashSessionId = cashCheck.cash_session_id;

          if (payment_method === 'customer_credit' && !guardianId) {
            await rollbackBulkBill();
            results.push({
              comanda_id: comandaId,
              receivable_ids: [],
              error: 'Comanda sem tutor — não é possível pagar com crédito.',
            });
            continue;
          }

          const lineKey = bulkIdempotencyKeys?.[comandaId] ?? null;
          const inserted = await insertPostedPaymentWithIdempotency({
            clinicId: clinic_id,
            receivableId,
            cashSessionId: validatedCashSessionId,
            amount: round2(subtotal),
            paymentMethod: payment_method,
            installments: 1,
            paymentDate: new Date().toISOString(),
            notes: null,
            createdByUserId: userId,
            paymentTiming: payment_timing,
            idempotencyKey: lineKey,
          });
          if (!inserted.ok) {
            await rollbackBulkBill();
            results.push({ comanda_id: comandaId, receivable_ids: [], error: inserted.error });
            continue;
          }
          const nextStatus = await recalculateReceivableFromPosted(receivableId);
          if (nextStatus === 'paid') {
            void markHubAppointmentPaidFromReceivable({ clinicId: clinic_id, receivableId });
          }
        }

        await tryAutoCloseComanda(comandaId, clinic_id);

        results.push({ comanda_id: comandaId, receivable_ids: [receivableId] });
      } catch (itemErr: unknown) {
        results.push({ comanda_id: comandaId, receivable_ids: [], error: (itemErr as Error)?.message ?? 'Erro ao processar comanda' });
        rolledBack.push(comandaId);
      }
    }

    const meta = extractRequestMetadata(req);
    const bulkUnitIds = [...new Set((comandas ?? []).map((row) => (row as { unit_id?: string | null }).unit_id).filter(Boolean))];
    void createAuditLog({
      user_id: userId ?? '',
      clinic_id,
      unit_id: bulkUnitIds.length === 1 ? String(bulkUnitIds[0]) : undefined,
      action: 'comanda_checkout_bulk',
      entity_type: 'hub_comandas',
      new_values: { comanda_ids, results },
      ...meta,
    }).catch((err) => {
      console.error('AUDIT_LOG_WRITE_FAILED', {
        action: 'comanda_checkout_bulk',
        clinic_id,
        message: (err as Error)?.message,
      });
    });

    const hasErrors = results.some((r) => r.error);
    return res.status(hasErrors ? 207 : 201).json({ results, partial_errors: hasErrors });
  } catch (e: unknown) {
    console.error('postHubComandaCheckoutBulk', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

// ── PATCH /api/hub/comandas/:id ──────────────────────────────────────────────

const patchComandaBodySchema = z
  .object({
    clinic_id: uuidStr,
    edit_context: comandaEditContextSchema,
    discount_amount: z.number().min(0).optional(),
    notes: z.string().max(2000).optional().nullable(),
    finance_notes: z.string().trim().max(2000).optional().nullable(),
    client_notes: z.string().trim().max(2000).optional().nullable(),
    guardian_id: uuidStr.optional(),
  })
  .strict();

export const patchHubComanda = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = patchComandaBodySchema.safeParse(req.body);
    if (!idParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos', details: parsed.success ? undefined : parsed.error.flatten() });
    }
    const comandaId = idParsed.data;
    const { clinic_id, discount_amount, notes, finance_notes, client_notes, guardian_id, edit_context } = parsed.data;

    try {
      await assertComandaEditAllowed(comandaId, clinic_id, edit_context);
    } catch (e: unknown) {
      const msg = (e as Error).message;
      if (msg === 'NOT_FOUND') return res.status(404).json({ error: 'Comanda não encontrada' });
      return res.status(409).json({ error: msg });
    }

    const { data: comanda, error: cErr } = await supabaseAdmin
      .from('hub_comandas')
      .select('id, status, clinic_id, finance_handoff_at, origin_type, origin_id, discount_amount, subtotal_amount')
      .eq('id', comandaId)
      .eq('clinic_id', clinic_id)
      .is('deleted_at', null)
      .maybeSingle();
    if (cErr) return res.status(500).json({ error: cErr.message });
    if (!comanda) return res.status(404).json({ error: 'Comanda não encontrada' });

    if (notes !== undefined && edit_context === 'financeiro') {
      return res.status(409).json({ error: 'Observação do caixa não pode ser alterada pelo financeiro.' });
    }
    if (finance_notes !== undefined && edit_context === 'caixa') {
      return res.status(409).json({ error: 'Observação do financeiro só pode ser editada no módulo Financeiro.' });
    }
    if (finance_notes !== undefined && edit_context === 'financeiro' && !(comanda as { finance_handoff_at: string | null }).finance_handoff_at) {
      return res.status(409).json({ error: 'Observação do financeiro só pode ser registrada após o envio da comanda ao financeiro.' });
    }
    if (notes !== undefined && edit_context === 'caixa' && (comanda as { finance_handoff_at: string | null }).finance_handoff_at) {
      return res.status(409).json({ error: 'Comanda já enviada ao financeiro. A observação do caixa não pode mais ser alterada.' });
    }

    if (guardian_id !== undefined) {
      const currentDetail = await getHubComandaDetailPayload(comandaId, clinic_id);
      if ((currentDetail.invoiced_item_ids ?? []).length > 0) {
        return res.status(409).json({ error: 'Não é possível trocar o tutor após faturar itens' });
      }
      const petIds = [
        ...new Set(
          (currentDetail.items ?? [])
            .map((it) => it.pet_id as string | null)
            .filter(Boolean),
        ),
      ] as string[];
      if (petIds.length === 0) {
        return res.status(400).json({ error: 'Comanda sem pets — tutor não pode ser alterado' });
      }
      const allowed = await listAllowedGuardiansForPetIds(petIds);
      if (!allowed.some((g) => g.id === guardian_id)) {
        return res.status(400).json({ error: 'Tutor não permitido para os pets desta comanda' });
      }
    }

    const previousDiscount = round2(Number((comanda as { discount_amount?: number }).discount_amount ?? 0));
    const discountChanged =
      discount_amount !== undefined && Math.abs(round2(discount_amount) - previousDiscount) > 0.009;
    const isSeriesInvoice = String((comanda as { origin_type?: string }).origin_type ?? '') === 'series_invoice';
    let handledSeriesDiscountAtomically = false;

    if (discountChanged && discount_amount !== undefined) {
      const { data: cItems } = await supabaseAdmin
        .from('hub_comanda_items')
        .select('line_total')
        .eq('comanda_id', comandaId);
      const currentSubtotal = round2(
        (cItems ?? []).length > 0
          ? (cItems ?? []).reduce((s, r) => s + Number(r.line_total ?? 0), 0)
          : Number((comanda as { subtotal_amount?: number }).subtotal_amount ?? 0),
      );
      if (round2(discount_amount) > currentSubtotal + 0.009) {
        return res.status(400).json({
          error: `Desconto (R$ ${round2(discount_amount).toFixed(2)}) não pode exceder o subtotal da comanda (R$ ${currentSubtotal.toFixed(2)}).`,
        });
      }

      const [{ data: activeRecs }, currentDetailForDisc] = await Promise.all([
        supabaseAdmin
          .from('hub_receivables')
          .select('id, status')
          .eq('comanda_id', comandaId)
          .eq('clinic_id', clinic_id)
          .is('deleted_at', null)
          .neq('status', 'cancelled'),
        getHubComandaDetailPayload(comandaId, clinic_id),
      ]);
      const hasBilled =
        (activeRecs ?? []).length > 0 || (currentDetailForDisc.invoiced_item_ids ?? []).length > 0;

      if (hasBilled && !isSeriesInvoice) {
        return res.status(409).json({
          error:
            'Não é possível alterar o desconto do cabeçalho após faturamento. Use ajuste/desconto financeiro diretamente no recebível.',
        });
      }

      if (hasBilled && isSeriesInvoice) {
        try {
          await updateSeriesInvoiceDiscountAtomic({
            clinicId: clinic_id,
            comandaId,
            discountAmount: round2(discount_amount),
          });
          handledSeriesDiscountAtomically = true;
        } catch (e: unknown) {
          if (e instanceof FinanceLedgerError) {
            if (e.status === 501 && e.message === 'RPC_FALLBACK_TEST') {
              // Fallback TS apenas em testes: só permite se todos os recebíveis ativos forem pending puro
              // e preserva original_amount sem sobrescrever!
              const { isPurePendingReceivable } = await import('./hubFinanceLedger.js');
              for (const rec of activeRecs ?? []) {
                const pure = await isPurePendingReceivable(clinic_id, String(rec.id));
                if (!pure) {
                  return res.status(409).json({
                    error:
                      'Não é possível alterar desconto da fatura recorrente com recebível fora de pendente puro (já pago, parcial, ajustado ou devolvido).',
                  });
                }
              }
            } else {
              return res.status(e.status).json({ error: e.message, ...(e.code ? { code: e.code } : {}) });
            }
          } else {
            throw e;
          }
        }
      }
    }

    const patch: Record<string, unknown> = {};
    if (discount_amount !== undefined && !handledSeriesDiscountAtomically) {
      patch.discount_amount = round2(discount_amount);
    }
    if (notes !== undefined) patch.notes = notes;
    if (finance_notes !== undefined) patch.finance_notes = finance_notes?.trim() || null;
    if (client_notes !== undefined) patch.client_notes = client_notes?.trim() || null;
    if (guardian_id !== undefined) patch.guardian_id = guardian_id;

    if (Object.keys(patch).length > 0) {
      const { error: upErr } = await supabaseAdmin
        .from('hub_comandas')
        .update(patch)
        .eq('id', comandaId)
        .eq('clinic_id', clinic_id);
      if (upErr) return res.status(500).json({ error: upErr.message });
    }

    if (discount_amount !== undefined && !handledSeriesDiscountAtomically) {
      await recomputeComandaTotals(comandaId, clinic_id);
      const sync = await syncSeriesInvoiceTotalsAfterDiscount(comandaId, clinic_id);
      if (!sync.ok) {
        await supabaseAdmin
          .from('hub_comandas')
          .update({ discount_amount: previousDiscount })
          .eq('id', comandaId)
          .eq('clinic_id', clinic_id);
        await recomputeComandaTotals(comandaId, clinic_id);
        return res.status(409).json({ error: sync.error });
      }
    }

    const detail = await getHubComandaDetailPayload(comandaId, clinic_id);
    return res.json(detail);
  } catch (e: unknown) {
    console.error('patchHubComanda', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};

const saleDateCorrectionSchema = z
  .object({
    clinic_id: uuidStr,
    sale_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reason: z.string().trim().min(3).max(2000),
  })
  .strict();

/** PATCH /hub/comandas/:id/sale-date — correção da competência, só financeiro/gestor/admin. */
export const patchHubComandaSaleDate = async (req: Request, res: Response) => {
  try {
    const idParsed = uuidStr.safeParse(req.params.id);
    const parsed = saleDateCorrectionSchema.safeParse(req.body);
    if (!idParsed.success || !parsed.success) {
      return res.status(400).json({ error: 'Dados inválidos' });
    }
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: 'Usuário não autenticado' });
    const { correctComandaSaleDate } = await import('./hubSaleDateApply.js');
    try {
      await correctComandaSaleDate({
        clinicId: parsed.data.clinic_id,
        comandaId: idParsed.data,
        saleDate: parsed.data.sale_date,
        reason: parsed.data.reason,
        userId,
      });
    } catch (e) {
      const mapped = saleDateErrorPayload(e);
      if (mapped) return res.status(mapped.status).json(mapped.body);
      throw e;
    }
    const detail = await getHubComandaDetailPayload(idParsed.data, parsed.data.clinic_id);
    return res.json(detail);
  } catch (e: unknown) {
    console.error('patchHubComandaSaleDate', e);
    return res.status(500).json({ error: (e as Error)?.message || 'Erro interno' });
  }
};
