/**
 * Controllers do módulo Fiscal (DEV-FISCAL-001).
 *
 * REGRAS:
 * - Zero mutação em tabelas financeiras, de caixa ou de estoque.
 * - Persistência fiscal habilitada após 195–198 em development.
 * - Homologação: sim + live efêmero (A1 via env, sem vault).
 * - tpAmb=1 / produção permanece bloqueado. Gate 0 fechado. Fatia 5 bloqueada.
 */

import type { Request, Response } from 'express';
import { FiscalBlockedError, isFiscalBlockedError } from './fiscalBlock';
import {
  simulateHomologationIssue,
  type SimulationItemInput,
  type SimulationPaymentInput,
} from './fiscalSimulation';
import { resolveFiscalTomador, type FiscalTomadorInput } from './fiscalTomador';
import { loadUnitEmissionContext } from './fiscalEmissionContext';
import { buildIssuePlan, lineGrossCents, validateIssueItems } from './fiscalIssueInput';
import { supabaseAdmin } from '../../../config/supabase';
import {
  ALL_HUB_FISCAL_PERMISSIONS,
  FISCAL_DOCUMENT_LEGAL_STATUSES,
  FISCAL_EVENT_STATUSES,
  FISCAL_OBLIGATION_STATUSES,
  FISCAL_TRANSMISSION_STATUSES,
  buildDisabledCommercialStatus,
  evaluateNfceEligibility,
  inspectNfcePaymentMethodRule,
  type HubPaymentMethod,
} from './contracts';
import { hasExplicitFiscalPermission } from './fiscalMiddleware';
import {
  approveFiscalTaxProfileVersion,
  batchUpsertCatalogTaxLinks,
  closeCatalogTaxLink,
  createFiscalEmitter,
  createFiscalTaxProfile,
  createFiscalTaxProfileVersion,
  createHomologConfigVersion,
  listEmitterConfigVersions,
  approveEmitterConfig,
  type EmitterConfigDraftInput,
  deleteFiscalTaxProfileIfNeverApproved,
  fiscalTomadorLookup,
  updateFiscalEmitter,
  getFiscalTaxCoverage,
  listArtifactsForDocuments,
  listCatalogTaxLinks,
  listEventsForDocuments,
  listFiscalEmitters,
  listFiscalTaxCatalogStatus,
  listFiscalTaxProfiles,
  listFiscalTaxProfileVersions,
  listUnitEmitterLinks,
  switchUnitEmitterLink,
  resolveCatalogTaxProfile,
  updateEmitterOnboardingStatus,
  updateFiscalTaxProfileDraftVersion,
  upsertCatalogTaxLink,
} from './fiscalRepository';
import { assertPlanConservation, planFiscalDocuments } from './fiscalDocumentPlan';
import { decodeInlineArtifactPath } from './fiscalOutboxRepository';
import { randomUUID } from 'node:crypto';
import { consultNfseHomologationLive, loadDocumentArtifactBytes } from './fiscalHomologationLive';
import { openEphemeralHomologNfseSession } from './fiscalEphemeralA1';
import {
  cancelHomologationDocument,
  issueHomologationRequest,
  recoverHomologationDocumentEvent,
  retryHomologationDocument,
  substituteHomologationDocument,
  type FiscalIssueDeps,
} from './fiscalIssueOrchestrator';
import { supabaseFiscalRpc, type FiscalRpc } from './fiscalRpc';
import {
  artifactSummaries,
  getScopedDocument,
  listAllScopedDocuments,
  listScopedDocuments,
  parseDocumentListQuery,
  type DocumentScope,
} from './fiscalDocumentQuery';
import { buildPendingItem, buildTimelineItem, displayStatusLabel } from './fiscalDocumentPresentation';

export function createGetHubFiscalStatus(rpc: FiscalRpc) {
  return async (req: Request, res: Response) => {
    const ctx = req.fiscalContext!;
    let counters: Record<string, number>;
    try {
      const raw = await rpc<Record<string, unknown>>('hub_fiscal_status_counters', {
        p_clinic_id: ctx.clinicId,
        p_unit_id: ctx.scopedUnitId,
      });
      counters = Object.fromEntries(Object.entries(raw ?? {}).map(([k, v]) => [k, Number(v)]));
    } catch (e) {
      console.error('[getHubFiscalStatus] contadores', e instanceof Error ? e.message : e);
      return res.status(503).json({ error: 'Contadores fiscais indisponíveis.', code: 'FISCAL_STATUS_COUNTERS_FAILED' });
    }

    return res.json({
      authorization: 'DEV-FISCAL-001',
      slice: 'fatia_3_persist_homolog',
      gate0_status: 'closed',
      environment: ctx.feature.fiscalEnvironment,
      deployment_env: ctx.feature.deploymentEnv,
      tp_amb: ctx.feature.tpAmb,
      production_emission_blocked: true,
      transmission_enabled: false,
      transmission_sim_enabled: true,
      transmission_live_ephemeral_enabled: true,
      real_certificate_vault_enabled: false,
      nfe55_commercial_enabled: false,
      v1_commercial_models: ['nfse', 'nfce'],
      clinic_id: ctx.clinicId,
      scoped_unit_id: ctx.scopedUnitId,
      commercial: buildDisabledCommercialStatus(ctx.clinicId),
      counters,
      governance_gates: {
        migrations_approved: true,
        certificate_vault_approved: false,
        financial_g03_fix_approved: false,
        operational_integration_approved: false,
        accountant_opinion_approved: false,
        poc2_nfce_live_passed: false,
        poc3_nfe55_live_passed: false,
        linux_mtls_smoke_passed: false,
      },
    });
  };
}

export const getHubFiscalStatus = createGetHubFiscalStatus(supabaseFiscalRpc);

export const getHubFiscalCapabilities = async (req: Request, res: Response) => {
  const ctx = req.fiscalContext!;

  const grantedPermissions = ALL_HUB_FISCAL_PERMISSIONS.filter((p) =>
    hasExplicitFiscalPermission(ctx.role, ctx.operationalAreas, p),
  );

  const paymentMethods: HubPaymentMethod[] = [
    'pix',
    'cash',
    'credit_card',
    'debit_card',
    'transfer',
    'payment_link',
    'customer_credit',
    'other',
  ];

  return res.json({
    clinic_id: ctx.clinicId,
    scoped_unit_id: ctx.scopedUnitId,
    role: ctx.role,
    granted_permissions: grantedPermissions,
    activate_prod_blocked: true,
    state_dimensions: {
      obligation_statuses: FISCAL_OBLIGATION_STATUSES,
      document_legal_statuses: FISCAL_DOCUMENT_LEGAL_STATUSES,
      transmission_statuses: FISCAL_TRANSMISSION_STATUSES,
      event_statuses: FISCAL_EVENT_STATUSES,
    },
    payment_method_rules: paymentMethods.map((method) => ({
      method,
      ...inspectNfcePaymentMethodRule(method),
    })),
    pending_accounting_decisions: [
      {
        code: 'Q9',
        topic: 'Consumo clínico (encounter_out) e taxas (fee)',
        status: 'pending_accountant_approval',
      },
      {
        code: 'Q11_QV1_04',
        topic: 'Temporalidade fiscal de pacotes, antecipados e leave_pending',
        status: 'pending_accountant_approval',
      },
      {
        code: 'QV1_03',
        topic: 'Mapeamento tPag de customer_credit, payment_link, other e troco em venda mista',
        status: 'pending_accountant_approval',
      },
      {
        code: 'PORTARIA_SRE_20_2026',
        topic: 'Enquadramento NCM/CEST/CFOP/CSOSN/PIS-COFINS e IBS/CBS 2027',
        status: 'pending_accountant_approval',
      },
    ],
  });
};

export const getHubFiscalEligibilityPreview = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;

    const [{ data: clinic, error: clinicErr }, { data: units, error: unitsErr }] =
      await Promise.all([
        supabaseAdmin
          .from('clinics')
          .select('id, name, cnpj, state, city')
          .eq('id', ctx.clinicId)
          .maybeSingle(),
        supabaseAdmin
          .from('units')
          .select('id, name, cnpj, state, city, status')
          .eq('clinic_id', ctx.clinicId)
          .order('created_at', { ascending: true }),
      ]);

    if (clinicErr || unitsErr) {
      return res.status(500).json({
        error: 'Erro ao consultar dados cadastrais para diagnóstico fiscal.',
        code: 'FISCAL_ELIGIBILITY_READ_ERROR',
      });
    }

    const allUnits = (units ?? []) as Array<{
      id: string;
      name: string | null;
      cnpj: string | null;
      state: string | null;
      city: string | null;
      status: string | null;
    }>;

    const visibleUnits = ctx.scopedUnitId
      ? allUnits.filter((u) => u.id === ctx.scopedUnitId)
      : allUnits;

    const distinctCnpjs = [
      ...new Set(
        [
          ...(clinic?.cnpj ? [String(clinic.cnpj)] : []),
          ...allUnits.map((u) => (u.cnpj ? String(u.cnpj) : '')),
        ]
          .map((c) => c.replace(/\D+/g, ''))
          .filter((c) => c.length === 14),
      ),
    ];

    const unitDiagnostics = visibleUnits.map((unit) => {
      const uf = (unit.state || clinic?.state || null) as string | null;
      const evaluation = evaluateNfceEligibility({
        clinicUnitCount: allUnits.length,
        distinctEmitterCnpjsInClinic: distinctCnpjs,
        distinctEmitterIesInClinic: [],
        // Fatia 1 ainda não possui `fiscal_unit_emitters` nem migrations: zero fallback silencioso
        hasExplicitUnitEmitterLink: false,
        emitterUf: uf,
        emitterTaxRegime: 'unknown',
        hasActiveIe: false,
        hasValidCscForEnvironment: false,
        hasStructuredAddressAndIbge: false,
        operationLocationVerified: false,
        stockSegregationProven: false,
        singleLegalEstablishmentConfirmed: false,
        authorizedParametersReady: false,
      });

      return {
        unit_id: unit.id,
        unit_name: unit.name ?? 'Unidade sem nome',
        uf,
        has_unit_cnpj: Boolean(unit.cnpj && String(unit.cnpj).replace(/\D+/g, '').length === 14),
        nfce_eligibility: evaluation.outcome,
        reasons: evaluation.reasons,
        suggested_pending_action: evaluation.suggestedPendingAction,
        nfse_allowed_with_explicit_link: evaluation.nfseAllowedWithExplicitLink,
      };
    });

    return res.json({
      clinic_id: ctx.clinicId,
      clinic_unit_count: allUnits.length,
      distinct_cnpj_count_detected: distinctCnpjs.length,
      fallback_to_main_unit_forbidden: true,
      note:
        'Diagnóstico preliminar somente leitura. A elegibilidade definitiva exige cadastro de emitente fiscal, vínculo temporal unidade → emitente, comprovação de estabelecimento/localização e segregação de estoque (ADR-F02).',
      units: unitDiagnostics,
    });
  } catch (e) {
    console.error('[getHubFiscalEligibilityPreview]', e);
    return res.status(500).json({
      error: 'Erro interno ao gerar diagnóstico de elegibilidade fiscal.',
      code: 'FISCAL_ELIGIBILITY_ERROR',
    });
  }
};

function parseSimulationBody(body: Record<string, unknown>): {
  tomador: FiscalTomadorInput | null;
  items: SimulationItemInput[];
  payments: SimulationPaymentInput[] | undefined;
} {
  const t = (body.tomador ?? null) as Record<string, unknown> | null;
  const items = Array.isArray(body.items) ? (body.items as Array<Record<string, unknown>>) : [];
  const payments = Array.isArray(body.payments)
    ? (body.payments as Array<Record<string, unknown>>)
    : undefined;
  return {
    tomador: t
      ? {
          hub_guardian_id: t.hub_guardian_id ? String(t.hub_guardian_id) : null,
          tax_id: t.tax_id ? String(t.tax_id) : null,
          name: t.name ? String(t.name) : null,
        }
      : null,
    items: items.map((i) => ({
      kind: i.kind === 'product' ? 'product' : i.kind === 'service' ? 'service' : (String(i.kind) as 'service'),
      id: String(i.id ?? '').trim(),
      quantity: Number(i.quantity ?? 1),
      unit_price_cents: Number(i.unit_price_cents),
      discount_cents: i.discount_cents == null ? 0 : Number(i.discount_cents),
    })),
    payments: payments?.map((p) => ({
      t_pag: String(p.t_pag) as SimulationPaymentInput['t_pag'],
      amount_cents: Number(p.amount_cents),
    })),
  };
}

/**
 * POST /api/hub/fiscal/homologation/simulate (alias: nfse/issue-sim, nfce/issue-sim)
 *
 * Simula a emissão em homologação contra `@sinete/sefaz-sim` (certificados sintéticos).
 * Emitente, configuração aprovada, códigos e descrições vêm do banco; nada é persistido.
 */
export const postHubFiscalHomologSimulate = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Emissão fiscal só é permitida em ambiente de homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }
    if (!ctx.scopedUnitId) {
      return res.status(400).json({ error: 'Informe a unidade (unit_id).', code: 'FISCAL_UNIT_ID_REQUIRED' });
    }
    const parsed = parseSimulationBody((req.body ?? {}) as Record<string, unknown>);
    const result = await simulateHomologationIssue({
      clinicId: ctx.clinicId,
      unitId: ctx.scopedUnitId,
      ...parsed,
    });
    return res.status(201).json({
      ...result,
      issued_by_user_id: ctx.userId,
      authorization: 'DEV-FISCAL-001',
      fatia_5_operational_integration: false,
      finance_caixa_estoque_touched: false,
      real_certificate_used: false,
    });
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    const message = e instanceof Error ? e.message : 'Falha na simulação fiscal.';
    console.error('[postHubFiscalHomologSimulate]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_HOMOLOG_SIM_ISSUE_FAILED' });
  }
};

export const listHubFiscalEmitters = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const [emitters, links, unitsRes] = await Promise.all([
      listFiscalEmitters(ctx.clinicId),
      listUnitEmitterLinks(ctx.clinicId),
      supabaseAdmin.from('units').select('id, name').eq('clinic_id', ctx.clinicId),
    ]);
    if (unitsRes.error) {
      return res.status(500).json({
        error: unitsRes.error.message,
        code: 'FISCAL_EMITTERS_LIST_FAILED',
      });
    }
    const unitNameById = new Map(
      ((unitsRes.data ?? []) as Array<{ id: string; name: string | null }>).map((u) => [
        u.id,
        u.name?.trim() || null,
      ]),
    );
    return res.json({
      clinic_id: ctx.clinicId,
      emitters: emitters.map((e) => ({
        ...e,
        homologation_ready: e.onboarding_status === 'homologation_ready',
        c_mun: e.address_cmun,
        x_mun: e.address_city,
        ie: e.ie,
        im: e.im,
        legal_name: e.legal_name,
        address: {
          logradouro: e.address_street ?? '',
          numero: e.address_number ?? '',
          bairro: e.address_district ?? '',
          cep: e.address_cep ?? '',
          uf: e.address_uf ?? '',
        },
        unit_links: links
          .filter((l) => String((l as { fiscal_emitter_id?: string }).fiscal_emitter_id) === e.id)
          .map((l) => {
            const unitId = String((l as { unit_id?: string }).unit_id ?? '');
            return {
              id: (l as { id?: string }).id,
              unit_id: unitId,
              unit_name: unitNameById.get(unitId) ?? null,
              valid_from: (l as { effective_from?: string }).effective_from ?? null,
              valid_to: (l as { effective_until?: string | null }).effective_until ?? null,
            };
          }),
      })),
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar emitentes.',
      code: 'FISCAL_EMITTERS_LIST_FAILED',
    });
  }
};

/** Resolve somente leitura do perfil tributário do catálogo (sem Fatia 5 / sem fallback). */
export const getHubFiscalCatalogTaxResolve = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.query.emitter_id ?? req.query.fiscal_emitter_id ?? '').trim();
    const serviceTypeId = String(req.query.hub_service_type_id ?? '').trim();
    const inventoryItemId = String(req.query.hub_inventory_item_id ?? '').trim();

    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id para resolver o perfil tributário.',
        code: 'FISCAL_CATALOG_TAX_EMITTER_REQUIRED',
      });
    }
    if (Boolean(serviceTypeId) === Boolean(inventoryItemId)) {
      return res.status(400).json({
        error: 'Informe exatamente um alvo: hub_service_type_id ou hub_inventory_item_id.',
        code: 'FISCAL_CATALOG_TAX_TARGET_REQUIRED',
      });
    }

    const result = await resolveCatalogTaxProfile({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
      target: serviceTypeId
        ? { kind: 'service', hubServiceTypeId: serviceTypeId }
        : { kind: 'product', hubInventoryItemId: inventoryItemId },
    });

    return res.json({
      clinic_id: ctx.clinicId,
      emitter_id: emitterId,
      ...result,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao resolver perfil tributário do catálogo.',
      code: 'FISCAL_CATALOG_TAX_RESOLVE_FAILED',
    });
  }
};

export const getHubFiscalTaxCoverage = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.query.emitter_id ?? req.query.fiscal_emitter_id ?? '').trim();
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id para a cobertura tributária.',
        code: 'FISCAL_TAX_COVERAGE_EMITTER_REQUIRED',
      });
    }
    const coverage = await getFiscalTaxCoverage({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
    });
    return res.json({ clinic_id: ctx.clinicId, ...coverage });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao calcular cobertura tributária.',
      code: 'FISCAL_TAX_COVERAGE_FAILED',
    });
  }
};

export const postHubFiscalCatalogTaxLink = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const body = req.body ?? {};
    const emitterId = String(body.emitter_id ?? body.fiscal_emitter_id ?? '').trim();
    const bindingModeRaw = String(body.binding_mode ?? 'specific').trim();
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id.',
        code: 'FISCAL_CATALOG_LINK_EMITTER_REQUIRED',
      });
    }
    if (
      bindingModeRaw !== 'specific' &&
      bindingModeRaw !== 'defer' &&
      bindingModeRaw !== 'inherit'
    ) {
      return res.status(400).json({
        error: 'binding_mode deve ser specific, defer ou inherit.',
        code: 'FISCAL_CATALOG_LINK_MODE_INVALID',
      });
    }

    const hubServiceTypeId = body.hub_service_type_id ? String(body.hub_service_type_id) : null;
    const hubInventoryItemId = body.hub_inventory_item_id
      ? String(body.hub_inventory_item_id)
      : null;
    const hubServiceGroupId = body.hub_service_group_id ? String(body.hub_service_group_id) : null;

    if (bindingModeRaw === 'inherit') {
      const result = await closeCatalogTaxLink({
        clinicId: ctx.clinicId,
        fiscalEmitterId: emitterId,
        hubServiceTypeId,
        hubInventoryItemId,
        hubServiceGroupId,
      });
      return res.status(200).json({
        clinic_id: ctx.clinicId,
        fatia_5_operational_integration: false,
        binding_mode: 'inherit',
        ...result,
      });
    }

    const link = await upsertCatalogTaxLink({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
      fiscalTaxProfileId: body.fiscal_tax_profile_id
        ? String(body.fiscal_tax_profile_id)
        : null,
      bindingMode: bindingModeRaw,
      hubServiceTypeId,
      hubInventoryItemId,
      hubServiceGroupId,
      createdByUserId: ctx.userId ?? null,
    });
    return res.status(201).json({
      clinic_id: ctx.clinicId,
      fatia_5_operational_integration: false,
      link,
    });
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao gravar vínculo tributário.',
      code: 'FISCAL_CATALOG_LINK_UPSERT_FAILED',
    });
  }
};

export const listHubFiscalTaxProfiles = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.query.emitter_id ?? req.query.fiscal_emitter_id ?? '').trim();
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id.',
        code: 'FISCAL_TAX_PROFILES_EMITTER_REQUIRED',
      });
    }
    const profiles = await listFiscalTaxProfiles({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
    });
    return res.json({
      clinic_id: ctx.clinicId,
      emitter_id: emitterId,
      profiles,
      fatia_5_operational_integration: false,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar perfis.',
      code: 'FISCAL_TAX_PROFILES_LIST_FAILED',
    });
  }
};

export const postHubFiscalTaxProfile = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const body = req.body ?? {};
    const emitterId = String(body.emitter_id ?? body.fiscal_emitter_id ?? '').trim();
    const profileKind = String(body.profile_kind ?? '').trim();
    const targetModel = String(body.target_model ?? '').trim();
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id.',
        code: 'FISCAL_TAX_PROFILE_EMITTER_REQUIRED',
      });
    }
    if (!['service', 'product', 'clinical_consumption', 'fee'].includes(profileKind)) {
      return res.status(400).json({
        error: 'profile_kind inválido.',
        code: 'FISCAL_TAX_PROFILE_KIND_INVALID',
      });
    }
    if (!['nfse', 'nfce', 'external_nfe55'].includes(targetModel)) {
      return res.status(400).json({
        error: 'target_model inválido.',
        code: 'FISCAL_TAX_PROFILE_MODEL_INVALID',
      });
    }
    const profile = await createFiscalTaxProfile({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
      code: String(body.code ?? ''),
      name: String(body.name ?? ''),
      profileKind: profileKind as 'service' | 'product' | 'clinical_consumption' | 'fee',
      targetModel: targetModel as 'nfse' | 'nfce' | 'external_nfe55',
    });
    return res.status(201).json({
      clinic_id: ctx.clinicId,
      fatia_5_operational_integration: false,
      profile,
    });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao criar perfil.',
      code: 'FISCAL_TAX_PROFILE_CREATE_FAILED',
    });
  }
};

export const listHubFiscalTaxProfileVersions = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const profileId = String(req.params.profileId ?? '').trim();
    if (!profileId) {
      return res.status(400).json({
        error: 'Informe o perfil.',
        code: 'FISCAL_TAX_PROFILE_ID_REQUIRED',
      });
    }
    const versions = await listFiscalTaxProfileVersions({
      clinicId: ctx.clinicId,
      profileId,
    });
    return res.json({
      clinic_id: ctx.clinicId,
      profile_id: profileId,
      versions,
      fatia_5_operational_integration: false,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar versões.',
      code: 'FISCAL_TAX_PROFILE_VERSIONS_LIST_FAILED',
    });
  }
};

/** Data (AAAA-MM-DD) de início de vigência no fuso de São Paulo; aceita até 366 dias à frente. */
export function parseEffectiveFrom(raw: string, now: Date = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const at = new Date(`${raw}T00:00:00-03:00`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== raw) return null;
  if (at.getTime() - now.getTime() > 366 * 24 * 3600 * 1000) return null;
  return at.toISOString();
}

export const postHubFiscalTaxProfileVersion = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const profileId = String(req.params.profileId ?? '').trim();
    const body = req.body ?? {};
    if (!profileId) {
      return res.status(400).json({
        error: 'Informe o perfil.',
        code: 'FISCAL_TAX_PROFILE_ID_REQUIRED',
      });
    }
    let effectiveFrom: string | null = null;
    if (body.effective_from != null && String(body.effective_from).trim() !== '') {
      effectiveFrom = parseEffectiveFrom(String(body.effective_from).trim());
      if (!effectiveFrom) {
        return res.status(400).json({
          error: 'Início de vigência inválido: use AAAA-MM-DD (até 1 ano à frente).',
          code: 'FISCAL_TAX_PROFILE_EFFECTIVE_FROM_INVALID',
        });
      }
    }
    const version = await createFiscalTaxProfileVersion({
      clinicId: ctx.clinicId,
      profileId,
      effectiveFrom,
      accountantReference: body.accountant_reference
        ? String(body.accountant_reference)
        : null,
      codes: {
        c_trib_nac: body.c_trib_nac,
        c_trib_mun: body.c_trib_mun,
        nbs: body.nbs,
        ncm: body.ncm,
        cest: body.cest,
        cfop: body.cfop,
        csosn: body.csosn,
        pis_cst: body.pis_cst,
        cofins_cst: body.cofins_cst,
        iss_trib_issqn: body.iss_trib_issqn,
        iss_tp_ret_issqn: body.iss_tp_ret_issqn,
        iss_p_aliq: body.iss_p_aliq,
      },
    });
    return res.status(201).json({
      clinic_id: ctx.clinicId,
      fatia_5_operational_integration: false,
      version,
    });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao criar versão.',
      code: 'FISCAL_TAX_PROFILE_VERSION_CREATE_FAILED',
    });
  }
};

export const postHubFiscalTaxProfileVersionApprove = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const profileId = String(req.params.profileId ?? '').trim();
    const versionId = String(req.params.versionId ?? '').trim();
    const body = req.body ?? {};
    if (!profileId || !versionId) {
      return res.status(400).json({
        error: 'Informe perfil e versão.',
        code: 'FISCAL_TAX_PROFILE_VERSION_REQUIRED',
      });
    }
    const version = await approveFiscalTaxProfileVersion({
      clinicId: ctx.clinicId,
      profileId,
      versionId,
      approvedByUserId: ctx.userId,
      accountantReference: body.accountant_reference
        ? String(body.accountant_reference)
        : null,
    });
    return res.json({
      clinic_id: ctx.clinicId,
      fatia_5_operational_integration: false,
      production_ready: false,
      note:
        'Aprovação em homologação não substitui o parecer contábil exigido para produção.',
      version,
    });
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao aprovar versão.',
      code: 'FISCAL_TAX_PROFILE_VERSION_APPROVE_FAILED',
    });
  }
};

export const patchHubFiscalTaxProfileDraftVersion = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const profileId = String(req.params.profileId ?? '').trim();
    const versionId = String(req.params.versionId ?? '').trim();
    const body = req.body ?? {};
    if (!profileId || !versionId) {
      return res.status(400).json({
        error: 'Informe perfil e versão.',
        code: 'FISCAL_TAX_PROFILE_VERSION_REQUIRED',
      });
    }
    const codeKeys = [
      'c_trib_nac',
      'c_trib_mun',
      'nbs',
      'ncm',
      'cest',
      'cfop',
      'csosn',
      'pis_cst',
      'cofins_cst',
      'iss_trib_issqn',
      'iss_tp_ret_issqn',
      'iss_p_aliq',
    ] as const;
    const codes: Record<string, string | null | undefined> = {};
    for (const key of codeKeys) {
      if (body[key] !== undefined) {
        codes[key] = body[key] == null ? null : String(body[key]);
      }
    }
    const version = await updateFiscalTaxProfileDraftVersion({
      clinicId: ctx.clinicId,
      profileId,
      versionId,
      accountantReference:
        body.accountant_reference !== undefined
          ? body.accountant_reference
            ? String(body.accountant_reference)
            : null
          : undefined,
      codes,
    });
    return res.json({
      clinic_id: ctx.clinicId,
      fatia_5_operational_integration: false,
      version,
    });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao atualizar rascunho.',
      code: 'FISCAL_TAX_PROFILE_VERSION_UPDATE_FAILED',
    });
  }
};

export const deleteHubFiscalTaxProfile = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const profileId = String(req.params.profileId ?? '').trim();
    if (!profileId) {
      return res.status(400).json({
        error: 'Informe o perfil.',
        code: 'FISCAL_TAX_PROFILE_ID_REQUIRED',
      });
    }
    const result = await deleteFiscalTaxProfileIfNeverApproved({
      clinicId: ctx.clinicId,
      profileId,
    });
    return res.json({
      clinic_id: ctx.clinicId,
      fatia_5_operational_integration: false,
      ...result,
    });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao remover perfil.',
      code: 'FISCAL_TAX_PROFILE_DELETE_FAILED',
    });
  }
};

export const getHubFiscalTaxCatalogStatus = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.query.emitter_id ?? req.query.fiscal_emitter_id ?? '').trim();
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id.',
        code: 'FISCAL_TAX_CATALOG_STATUS_EMITTER_REQUIRED',
      });
    }
    const kindRaw = String(req.query.kind ?? 'all').trim();
    const kind =
      kindRaw === 'service' || kindRaw === 'product' || kindRaw === 'all' ? kindRaw : 'all';
    const result = await listFiscalTaxCatalogStatus({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
      kind,
      groupSlug: req.query.group_slug ? String(req.query.group_slug) : null,
      outcome: req.query.outcome ? String(req.query.outcome) : null,
      q: req.query.q ? String(req.query.q) : null,
    });
    return res.json({
      clinic_id: ctx.clinicId,
      emitter_id: emitterId,
      ...result,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar status tributário.',
      code: 'FISCAL_TAX_CATALOG_STATUS_FAILED',
    });
  }
};

export const listHubFiscalCatalogTaxLinks = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.query.emitter_id ?? req.query.fiscal_emitter_id ?? '').trim();
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id.',
        code: 'FISCAL_CATALOG_LINKS_EMITTER_REQUIRED',
      });
    }
    const links = await listCatalogTaxLinks({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
      hubServiceGroupId: req.query.hub_service_group_id
        ? String(req.query.hub_service_group_id)
        : null,
    });
    return res.json({
      clinic_id: ctx.clinicId,
      emitter_id: emitterId,
      links,
      fatia_5_operational_integration: false,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar vínculos.',
      code: 'FISCAL_CATALOG_LINKS_LIST_FAILED',
    });
  }
};

export const postHubFiscalCatalogTaxLinksBatch = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const body = req.body ?? {};
    const emitterId = String(body.emitter_id ?? body.fiscal_emitter_id ?? '').trim();
    const profileId = String(body.fiscal_tax_profile_id ?? '').trim();
    if (!emitterId || !profileId) {
      return res.status(400).json({
        error: 'Informe emitter_id e fiscal_tax_profile_id.',
        code: 'FISCAL_CATALOG_LINK_BATCH_REQUIRED',
      });
    }
    const serviceIds = Array.isArray(body.hub_service_type_ids)
      ? body.hub_service_type_ids.map((id: unknown) => String(id))
      : [];
    const productIds = Array.isArray(body.hub_inventory_item_ids)
      ? body.hub_inventory_item_ids.map((id: unknown) => String(id))
      : [];
    const result = await batchUpsertCatalogTaxLinks({
      clinicId: ctx.clinicId,
      fiscalEmitterId: emitterId,
      fiscalTaxProfileId: profileId,
      hubServiceTypeIds: serviceIds,
      hubInventoryItemIds: productIds,
      createdByUserId: ctx.userId ?? null,
    });
    return res.status(201).json({
      clinic_id: ctx.clinicId,
      fatia_5_operational_integration: false,
      ...result,
    });
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha na associação em lote.',
      code: 'FISCAL_CATALOG_LINK_BATCH_FAILED',
    });
  }
};

/**
 * Prévia multi-item (sem emitir, sem Fatia 5). Mesma entrada da emissão: unidade validada pelo
 * middleware, emitente/config da unidade, tomador cadastrado e itens do catálogo; perfis em lote.
 */
export const postHubFiscalDocumentPlan = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (!ctx.scopedUnitId) {
      return res.status(400).json({ error: 'Informe a unidade (unit_id).', code: 'FISCAL_UNIT_ID_REQUIRED' });
    }
    const parsed = parseSimulationBody((req.body ?? {}) as Record<string, unknown>);
    validateIssueItems(parsed.items, 'FISCAL_PLAN_ITEM_INVALID');
    const emission = await loadUnitEmissionContext(ctx.clinicId, ctx.scopedUnitId);
    const tomador = await resolveFiscalTomador(ctx.clinicId, parsed.tomador, fiscalTomadorLookup);
    const asOf = new Date();
    const { plan, planItems, byKey, emitterId } = await buildIssuePlan({
      clinicId: ctx.clinicId,
      ctx: emission,
      tomador,
      items: parsed.items,
    });
    const conservation_ok = assertPlanConservation(planItems, plan);
    return res.json({
      clinic_id: ctx.clinicId,
      unit_id: ctx.scopedUnitId,
      emitter_id: emitterId,
      as_of: asOf.toISOString(),
      conservation_ok,
      tomador: { kind: tomador.kind, name: tomador.name },
      item_resolutions: planItems.map((i) => {
        const input = byKey.get(i.key)!.input;
        return {
          key: i.key,
          kind: i.kind,
          catalog_id: input.id,
          description: i.description,
          quantity: input.quantity,
          gross_cents: lineGrossCents(input),
          discount_cents: input.discount_cents ?? 0,
          net_cents: i.netCents,
          outcome: i.resolve.outcome,
          resolution_origin: i.resolve.resolution_origin,
          binding_mode: i.resolve.binding_mode,
          guidance: i.resolve.guidance,
          profile_id: i.resolve.profile?.id ?? null,
          version_id: i.resolve.version?.id ?? null,
        };
      }),
      ...plan,
    });
  } catch (e) {
    return sendReadError(res, e, 'FISCAL_DOCUMENT_PLAN_FAILED', 'postHubFiscalDocumentPlan');
  }
};

export const postHubFiscalEmitter = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const body = req.body ?? {};
    const address = (body.address ?? {}) as Record<string, string | undefined>;
    const emitter = await createFiscalEmitter({
      clinicId: ctx.clinicId,
      legalName: String(body.legal_name ?? ''),
      tradeName: body.trade_name,
      cnpj: String(body.cnpj ?? ''),
      ie: body.ie,
      im: body.im,
      taxRegime: body.tax_regime,
      crt: body.crt == null || body.crt === '' ? null : Number(body.crt),
      addressCmun: body.address_cmun ?? body.c_mun,
      addressCity: body.address_city ?? body.x_mun ?? address.cidade,
      addressUf: body.address_uf ?? address.uf,
      addressCep: body.address_cep ?? address.cep,
      addressStreet: body.address_street ?? address.logradouro,
      addressNumber: body.address_number ?? address.numero,
      addressDistrict: body.address_district ?? address.bairro,
    });
    return res.status(201).json({
      emitter: {
        ...emitter,
        homologation_ready: emitter.onboarding_status === 'homologation_ready',
        c_mun: emitter.address_cmun,
      },
    });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao criar emitente.',
      code: 'FISCAL_EMITTER_CREATE_FAILED',
    });
  }
};

export const patchHubFiscalEmitter = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.params.emitterId ?? '').trim();
    const body = req.body ?? {};
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe o emitente.',
        code: 'FISCAL_EMITTER_ID_REQUIRED',
      });
    }
    const address = (body.address ?? {}) as Record<string, string | undefined>;
    const emitter = await updateFiscalEmitter({
      clinicId: ctx.clinicId,
      emitterId,
      legalName: body.legal_name !== undefined ? String(body.legal_name) : undefined,
      tradeName: body.trade_name !== undefined ? body.trade_name : undefined,
      ie: body.ie !== undefined ? body.ie : undefined,
      im: body.im !== undefined ? body.im : undefined,
      taxRegime: body.tax_regime !== undefined ? String(body.tax_regime) : undefined,
      crt: body.crt !== undefined ? (body.crt === null || body.crt === '' ? null : Number(body.crt)) : undefined,
      addressCmun:
        body.address_cmun !== undefined || body.c_mun !== undefined
          ? (body.address_cmun ?? body.c_mun)
          : undefined,
      addressCity:
        body.address_city !== undefined || body.x_mun !== undefined || address.cidade !== undefined
          ? (body.address_city ?? body.x_mun ?? address.cidade)
          : undefined,
      addressUf:
        body.address_uf !== undefined || address.uf !== undefined
          ? (body.address_uf ?? address.uf)
          : undefined,
      addressCep:
        body.address_cep !== undefined || address.cep !== undefined
          ? (body.address_cep ?? address.cep)
          : undefined,
      addressStreet:
        body.address_street !== undefined || address.logradouro !== undefined
          ? (body.address_street ?? address.logradouro)
          : undefined,
      addressNumber:
        body.address_number !== undefined || address.numero !== undefined
          ? (body.address_number ?? address.numero)
          : undefined,
      addressDistrict:
        body.address_district !== undefined || address.bairro !== undefined
          ? (body.address_district ?? address.bairro)
          : undefined,
    });
    return res.json({
      emitter: {
        ...emitter,
        homologation_ready: emitter.onboarding_status === 'homologation_ready',
        c_mun: emitter.address_cmun,
        x_mun: emitter.address_city,
      },
    });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao atualizar emitente.',
      code: 'FISCAL_EMITTER_UPDATE_FAILED',
    });
  }
};

export const patchHubFiscalEmitterOnboarding = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.params.emitterId ?? '');
    const status = String(req.body?.status ?? '') as
      | 'draft'
      | 'homologation_ready'
      | 'homologation_validated'
      | 'suspended';
    const emitter = await updateEmitterOnboardingStatus({
      clinicId: ctx.clinicId,
      emitterId,
      status,
    });
    return res.json({
      emitter: {
        ...emitter,
        homologation_ready: emitter.onboarding_status === 'homologation_ready',
        c_mun: emitter.address_cmun,
        x_mun: emitter.address_city,
      },
    });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao atualizar onboarding.',
      code: 'FISCAL_ONBOARDING_PATCH_FAILED',
    });
  }
};

/**
 * POST /unit-emitter-links (alias /unit-links) — vincula, troca ou encerra o emitente da unidade.
 * Corpo: fiscal_emitter_id (null encerra). A unidade é a validada pelo middleware.
 */
export const postHubFiscalUnitEmitterLink = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (!ctx.scopedUnitId) {
      return res.status(400).json({ error: 'Informe a unidade (unit_id).', code: 'FISCAL_UNIT_ID_REQUIRED' });
    }
    const raw = req.body?.fiscal_emitter_id;
    if (raw !== null && (typeof raw !== 'string' || !/^[0-9a-f-]{36}$/i.test(raw))) {
      return res.status(400).json({
        error: 'Informe o emitente (fiscal_emitter_id) ou null para encerrar o vínculo.',
        code: 'FISCAL_UNIT_LINK_EMITTER_INVALID',
      });
    }
    const result = await switchUnitEmitterLink({
      clinicId: ctx.clinicId,
      unitId: ctx.scopedUnitId,
      fiscalEmitterId: raw,
      createdByUserId: ctx.userId,
    });
    return res.status(result.changed ? 201 : 200).json(result);
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao vincular unidade.',
      code: 'FISCAL_UNIT_LINK_FAILED',
    });
  }
};

export const listHubFiscalUnitEmitterLinks = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const links = await listUnitEmitterLinks(ctx.clinicId, ctx.scopedUnitId);
    return res.json({ clinic_id: ctx.clinicId, links });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar vínculos.',
      code: 'FISCAL_UNIT_LINKS_LIST_FAILED',
    });
  }
};

function optionalNumber(v: unknown, field: string): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n)) throw new Error(`Campo ${field} inválido.`);
  return n;
}

/**
 * POST /emitter-configs/homologation — rascunho da configuração tributária do emitente
 * (séries, numeração inicial, regime da DPS e totTrib). Nada é aprovado aqui.
 */
export const postHubFiscalHomologConfig = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const mode = b.nfse_tot_trib_mode;
    if (mode != null && !['p_tot_trib_sn', 'p_tot_trib', 'ind_tot_trib_zero'].includes(String(mode))) {
      return res.status(400).json({ error: 'Modo de totTrib inválido.', code: 'FISCAL_CONFIG_FIELD_INVALID' });
    }
    const config = await createHomologConfigVersion({
      clinicId: ctx.clinicId,
      fiscalEmitterId: String(b.fiscal_emitter_id ?? b.emitter_id ?? ''),
      createdByUserId: ctx.userId,
      nfseSerie: b.nfse_serie == null || b.nfse_serie === '' ? null : String(b.nfse_serie),
      nfseNextNumber: optionalNumber(b.nfse_next_number, 'nfse_next_number'),
      nfceSerie: b.nfce_serie == null || b.nfce_serie === '' ? null : String(b.nfce_serie),
      nfceNextNumber: optionalNumber(b.nfce_next_number, 'nfce_next_number'),
      nfseOpSimpNac: optionalNumber(b.nfse_op_simp_nac, 'nfse_op_simp_nac'),
      nfseRegApTribSn: optionalNumber(b.nfse_reg_ap_trib_sn, 'nfse_reg_ap_trib_sn'),
      nfseRegEspTrib: optionalNumber(b.nfse_reg_esp_trib, 'nfse_reg_esp_trib'),
      nfseTotTribMode: (mode ?? null) as EmitterConfigDraftInput['nfseTotTribMode'],
      nfsePTotTribSn: optionalNumber(b.nfse_p_tot_trib_sn, 'nfse_p_tot_trib_sn'),
      nfsePTotTribFed: optionalNumber(b.nfse_p_tot_trib_fed, 'nfse_p_tot_trib_fed'),
      nfsePTotTribEst: optionalNumber(b.nfse_p_tot_trib_est, 'nfse_p_tot_trib_est'),
      nfsePTotTribMun: optionalNumber(b.nfse_p_tot_trib_mun, 'nfse_p_tot_trib_mun'),
    });
    return res.status(201).json({ config });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao criar configuração de homologação.',
      code: 'FISCAL_CONFIG_CREATE_FAILED',
    });
  }
};

/** GET /emitter-configs?emitter_id= — histórico de versões da configuração (homologação). */
export const listHubFiscalEmitterConfigs = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const emitterId = String(req.query.emitter_id ?? '').trim();
    if (!emitterId) {
      return res.status(400).json({ error: 'Informe emitter_id.', code: 'FISCAL_EMITTER_ID_REQUIRED' });
    }
    return res.json({ configs: await listEmitterConfigVersions(ctx.clinicId, emitterId) });
  } catch (e) {
    return sendReadError(res, e, 'FISCAL_CONFIG_LIST_FAILED', 'listHubFiscalEmitterConfigs');
  }
};

/** POST /emitter-configs/:configId/approve — aprovação atômica (o banco valida coerência com o regime). */
export const postHubFiscalEmitterConfigApprove = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const result = await approveEmitterConfig({
      clinicId: ctx.clinicId,
      configId: String(req.params.configId ?? ''),
      actorUserId: ctx.userId,
    });
    return res.json(result);
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao aprovar a configuração.',
      code: 'FISCAL_CONFIG_APPROVE_FAILED',
    });
  }
};

function documentScope(req: Request): DocumentScope {
  const ctx = req.fiscalContext!;
  return { clinicId: ctx.clinicId, unitId: ctx.scopedUnitId };
}

function sendReadError(res: Response, e: unknown, code: string, tag: string) {
  if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
  const message = e instanceof Error ? e.message : 'Falha na leitura fiscal.';
  console.error(`[${tag}]`, message);
  return res.status(500).json({ error: 'Erro ao consultar documentos fiscais.', code });
}

/** GET /documents — filtros, paginação e contadores no servidor, no escopo de unidade validado. */
export const listHubFiscalDocuments = async (req: Request, res: Response) => {
  try {
    const scope = documentScope(req);
    const { filters, limit, offset } = parseDocumentListQuery(req.query as Record<string, unknown>);
    const listing = await listScopedDocuments(supabaseFiscalRpc, scope, filters, { limit, offset });
    return res.json({
      clinic_id: scope.clinicId,
      unit_id: scope.unitId,
      filters,
      ...listing,
      documents: listing.documents.map((d) => ({ ...d, display_label: displayStatusLabel(d.display_status) })),
    });
  } catch (e) {
    return sendReadError(res, e, 'FISCAL_DOCUMENTS_LIST_FAILED', 'listHubFiscalDocuments');
  }
};

export const getHubFiscalDocument = async (req: Request, res: Response) => {
  try {
    const scope = documentScope(req);
    const document = await getScopedDocument(supabaseFiscalRpc, scope, String(req.params.documentId ?? ''));
    const [artifacts, events] = await Promise.all([
      listArtifactsForDocuments(scope.clinicId, [document.id]),
      listEventsForDocuments(scope.clinicId, [document.id]),
    ]);
    return res.json({
      document: { ...document, display_label: displayStatusLabel(document.display_status) },
      artifacts: artifactSummaries(artifacts),
      timeline: buildTimelineItem(document, events),
    });
  } catch (e) {
    return sendReadError(res, e, 'FISCAL_DOCUMENT_GET_FAILED', 'getHubFiscalDocument');
  }
};

const WORKER_ID = `api-${process.pid}-${randomUUID().slice(0, 8)}`;

async function liveIssueDeps(): Promise<FiscalIssueDeps> {
  const engine = await import('@petimi/fiscal-engine/nfse');
  return {
    rpc: supabaseFiscalRpc,
    engine,
    openSession: openEphemeralHomologNfseSession,
    workerId: WORKER_ID,
  };
}

/** Rotas live: homologação (tpAmb=2) e unidade validada pelo middleware. */
function liveScope(req: Request, res: Response): { clinicId: string; unitId: string; userId: string } | null {
  const ctx = req.fiscalContext!;
  if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
    res.status(403).json({ error: 'Operação live só em homologação (tpAmb=2).', code: 'FISCAL_HOMOLOG_ONLY' });
    return null;
  }
  if (!ctx.scopedUnitId) {
    res.status(400).json({ error: 'Informe a unidade (unit_id).', code: 'FISCAL_UNIT_ID_REQUIRED' });
    return null;
  }
  return { clinicId: ctx.clinicId, unitId: ctx.scopedUnitId, userId: ctx.userId };
}

function sendLiveError(res: Response, e: unknown, code: string, tag: string) {
  if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
  const message = e instanceof Error ? e.message : 'Falha na operação fiscal.';
  console.error(`[${tag}]`, message);
  return res.status(500).json({ error: message, code });
}

const LIVE_FLAGS = {
  authorization: 'DEV-FISCAL-001',
  environment: 'homologation',
  tp_amb: 2,
  fatia_5_operational_integration: false,
  finance_caixa_estoque_touched: false,
  vault_used: false,
  gate0_status: 'closed',
} as const;

/**
 * POST /homologation/nfse/issue — emissão NFS-e (homologação) orquestrada no backend.
 * Corpo: request_key (idempotência), tomador, items do catálogo. Emitente, regime, ISS,
 * códigos e numeração vêm do banco.
 */
export const postHubFiscalNfseHomologLive = async (req: Request, res: Response) => {
  const scope = liveScope(req, res);
  if (!scope) return;
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const parsed = parseSimulationBody(body);
    const result = await issueHomologationRequest(await liveIssueDeps(), {
      clinicId: scope.clinicId,
      unitId: scope.unitId,
      actorUserId: scope.userId,
      requestKey: String(body.request_key ?? ''),
      tomador: parsed.tomador,
      items: parsed.items,
    });
    return res.status(result.replayed ? 200 : 201).json({ ...LIVE_FLAGS, clinic_id: scope.clinicId, ...result });
  } catch (e) {
    return sendLiveError(res, e, 'FISCAL_HOMOLOG_LIVE_ISSUE_FAILED', 'postHubFiscalNfseHomologLive');
  }
};

export const postHubFiscalNfseHomologConsult = async (req: Request, res: Response) => {
  const scope = liveScope(req, res);
  if (!scope) return;
  try {
    const documentId = String(req.params.documentId ?? '');
    await assertDocumentInUnit(scope.clinicId, scope.unitId, documentId);
    const result = await consultNfseHomologationLive({ clinicId: scope.clinicId, documentId });
    return res.json(result);
  } catch (e) {
    return sendLiveError(res, e, 'FISCAL_HOMOLOG_CONSULT_FAILED', 'postHubFiscalNfseHomologConsult');
  }
};

/** POST /homologation/nfse/:documentId/recover — retomada individual (consulta antes de reenviar). */
export const postHubFiscalNfseHomologRecover = async (req: Request, res: Response) => {
  const scope = liveScope(req, res);
  if (!scope) return;
  try {
    const result = await retryHomologationDocument(await liveIssueDeps(), {
      clinicId: scope.clinicId,
      unitId: scope.unitId,
      documentId: String(req.params.documentId ?? ''),
      actorUserId: scope.userId,
    });
    return res.json({ ...LIVE_FLAGS, new_identity_created: false, document: result });
  } catch (e) {
    return sendLiveError(res, e, 'FISCAL_HOMOLOG_RECOVER_FAILED', 'postHubFiscalNfseHomologRecover');
  }
};

/** POST /homologation/nfse/:documentId/cancel — corpo: reason_code (1|2|9), reason. */
export const postHubFiscalNfseHomologCancel = async (req: Request, res: Response) => {
  const scope = liveScope(req, res);
  if (!scope) return;
  try {
    const result = await cancelHomologationDocument(await liveIssueDeps(), {
      clinicId: scope.clinicId,
      unitId: scope.unitId,
      documentId: String(req.params.documentId ?? ''),
      actorUserId: scope.userId,
      reasonCode: String(req.body?.reason_code ?? ''),
      reasonText: String(req.body?.reason ?? ''),
    });
    return res.json({ ...LIVE_FLAGS, document: result });
  } catch (e) {
    return sendLiveError(res, e, 'FISCAL_HOMOLOG_CANCEL_FAILED', 'postHubFiscalNfseHomologCancel');
  }
};

/** POST /homologation/nfse/:documentId/substitute — corpo: request_key, reason_code (01-05|99), reason. */
export const postHubFiscalNfseHomologSubstitute = async (req: Request, res: Response) => {
  const scope = liveScope(req, res);
  if (!scope) return;
  try {
    const reason = req.body?.reason == null ? null : String(req.body.reason);
    const result = await substituteHomologationDocument(await liveIssueDeps(), {
      clinicId: scope.clinicId,
      unitId: scope.unitId,
      actorUserId: scope.userId,
      requestKey: String(req.body?.request_key ?? ''),
      documentId: String(req.params.documentId ?? ''),
      reasonCode: String(req.body?.reason_code ?? ''),
      reasonText: reason,
    });
    return res
      .status(result.replayed ? 200 : 201)
      .json({ ...LIVE_FLAGS, clinic_id: scope.clinicId, supersedes: String(req.params.documentId ?? ''), ...result });
  } catch (e) {
    return sendLiveError(res, e, 'FISCAL_HOMOLOG_SUBSTITUTE_FAILED', 'postHubFiscalNfseHomologSubstitute');
  }
};

/** POST /homologation/nfse/:documentId/recover-event — anexa o XML original do evento (SEFIN). */
export const postHubFiscalNfseHomologRecoverEvent = async (req: Request, res: Response) => {
  const scope = liveScope(req, res);
  if (!scope) return;
  try {
    const result = await recoverHomologationDocumentEvent(await liveIssueDeps(), {
      clinicId: scope.clinicId,
      unitId: scope.unitId,
      documentId: String(req.params.documentId ?? ''),
      actorUserId: scope.userId,
    });
    return res.json({ ...LIVE_FLAGS, document: result });
  } catch (e) {
    return sendLiveError(res, e, 'FISCAL_HOMOLOG_EVENT_RECOVER_FAILED', 'postHubFiscalNfseHomologRecoverEvent');
  }
};

async function assertDocumentInUnit(clinicId: string, unitId: string, documentId: string): Promise<void> {
  await getScopedDocument(supabaseFiscalRpc, { clinicId, unitId }, documentId);
}

/** GET /events — linha do tempo dos documentos filtrados (situação + eventos com XML registrado). */
export const listHubFiscalEvents = async (req: Request, res: Response) => {
  try {
    const scope = documentScope(req);
    const { filters, limit, offset } = parseDocumentListQuery(req.query as Record<string, unknown>, { limit: 80 });
    const listing = await listScopedDocuments(supabaseFiscalRpc, scope, filters, { limit, offset });
    const events = await listEventsForDocuments(
      scope.clinicId,
      listing.documents.map((d) => d.id),
    );
    return res.json({
      clinic_id: scope.clinicId,
      unit_id: scope.unitId,
      read_only: true,
      fatia_5_operational_integration: false,
      total: listing.total,
      items: listing.documents.map((d) =>
        buildTimelineItem(
          d,
          events.filter((ev) => ev.document_id === d.id),
        ),
      ),
    });
  } catch (e) {
    return sendReadError(res, e, 'FISCAL_EVENTS_LIST_FAILED', 'listHubFiscalEvents');
  }
};

/** GET /pendings/operational — documentos que exigem ação, no escopo da unidade. */
export const listHubFiscalOperationalPendings = async (req: Request, res: Response) => {
  try {
    const scope = documentScope(req);
    const { filters, limit, offset } = parseDocumentListQuery(req.query as Record<string, unknown>);
    const listing = await listScopedDocuments(
      supabaseFiscalRpc,
      scope,
      { ...filters, status: 'pending' },
      { limit, offset },
    );
    return res.json({
      clinic_id: scope.clinicId,
      unit_id: scope.unitId,
      read_only: true,
      fatia_5_operational_integration: false,
      total: listing.total,
      documents: listing.documents.map(buildPendingItem),
    });
  } catch (e) {
    return sendReadError(res, e, 'FISCAL_PENDINGS_LIST_FAILED', 'listHubFiscalOperationalPendings');
  }
};

const EXPORT_MAX_DOCUMENTS = 500;

/** GET /export/homolog-zip — mesmos filtros e escopo da listagem; XML, eventos e DANFSe por documento. */
export const getHubFiscalHomologExportZip = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const scope = documentScope(req);
    const { filters } = parseDocumentListQuery(req.query as Record<string, unknown>);
    const listing = await listAllScopedDocuments(supabaseFiscalRpc, scope, filters, EXPORT_MAX_DOCUMENTS);
    const artifacts = await listArtifactsForDocuments(
      scope.clinicId,
      listing.documents.map((d) => d.id),
    );
    const { buildStoreZip } = await import('./fiscalHomologZip');
    const entries: Array<{ name: string; data: Buffer }> = [];
    const meta: unknown[] = [];

    for (const doc of listing.documents) {
      const folder = `docs/${doc.model}-${doc.serie ?? 's'}-${doc.document_number ?? doc.id}`;
      const files: string[] = [];
      for (const a of artifacts.filter((x) => x.document_id === doc.id)) {
        const kind = String(a.artifact_kind ?? 'artifact');
        const buf = decodeInlineArtifactPath(String(a.storage_path ?? ''));
        if (!buf) continue;
        const suffix = kind === 'event_xml' ? `event-${a.event_type ?? 'desconhecido'}-${a.event_sequence_no ?? 1}` : kind;
        const name = `${folder}/${suffix}.${kind === 'aux_pdf' ? 'pdf' : 'xml'}`;
        entries.push({ name, data: buf });
        files.push(name);
      }
      let danfse: { status: 'included' | 'unavailable'; code?: string; message?: string } = {
        status: 'unavailable',
        code: 'FISCAL_DANFSE_NOT_APPLICABLE',
      };
      if (doc.model === 'nfse' && doc.has_authorized_xml === true) {
        try {
          const pdf = await loadDocumentArtifactBytes({ clinicId: scope.clinicId, documentId: doc.id, kind: 'danfse' });
          const name = `${folder}/danfse.pdf`;
          entries.push({ name, data: pdf.bytes });
          files.push(name);
          danfse = { status: 'included' };
        } catch (e) {
          danfse = {
            status: 'unavailable',
            code: isFiscalBlockedError(e) ? e.code : 'FISCAL_DANFSE_FAILED',
            message: e instanceof Error ? e.message : undefined,
          };
        }
      }
      meta.push({
        id: doc.id,
        unit_id: doc.unit_id,
        fiscal_emitter_id: doc.fiscal_emitter_id,
        model: doc.model,
        serie: doc.serie ?? null,
        document_number: doc.document_number ?? null,
        access_key: doc.access_key ?? null,
        display_status: doc.display_status,
        display_label: displayStatusLabel(doc.display_status),
        legal_status: doc.legal_status,
        transmission_status: doc.transmission_status,
        event_status: doc.event_status,
        total_net_cents: doc.total_net_cents,
        created_at: doc.created_at,
        files,
        danfse,
      });
    }

    entries.push({
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify(
          {
            clinic_id: scope.clinicId,
            unit_id: scope.unitId,
            environment: ctx.feature.fiscalEnvironment,
            tp_amb: ctx.feature.tpAmb,
            generated_at: new Date().toISOString(),
            retention: 'homolog_ephemeral',
            gate0_status: 'closed',
            filters,
            document_count: listing.documents.length,
            total_net_cents: listing.total_net_cents,
            documents: meta,
          },
          null,
          2,
        ),
        'utf8',
      ),
    });

    const bytes = buildStoreZip(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="hub-fiscal-homolog-export-${scope.clinicId.slice(0, 8)}.zip"`,
    );
    res.setHeader('X-Fiscal-Export-Count', String(listing.documents.length));
    return res.send(bytes);
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    const message = e instanceof Error ? e.message : 'Falha na exportação.';
    console.error('[getHubFiscalHomologExportZip]', message);
    return res.status(500).json({ error: 'Falha na exportação.', code: 'FISCAL_EXPORT_FAILED' });
  }
};

export const getHubFiscalDocumentArtifact = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const documentId = String(req.params.documentId ?? '');
    const kindRaw = String(req.params.kind ?? '').toLowerCase();
    if (kindRaw !== 'xml' && kindRaw !== 'danfse' && kindRaw !== 'event') {
      return res.status(400).json({
        error: 'kind deve ser xml, danfse ou event.',
        code: 'FISCAL_ARTIFACT_KIND_INVALID',
      });
    }
    await getScopedDocument(supabaseFiscalRpc, { clinicId: ctx.clinicId, unitId: ctx.scopedUnitId }, documentId);
    const file = await loadDocumentArtifactBytes({
      clinicId: ctx.clinicId,
      documentId,
      kind: kindRaw,
    });
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.send(file.bytes);
  } catch (e) {
    if (isFiscalBlockedError(e)) return res.status(e.httpStatus).json(e.toJSON());
    const message = e instanceof Error ? e.message : 'Falha ao baixar artefato.';
    console.error('[getHubFiscalDocumentArtifact]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_ARTIFACT_DOWNLOAD_FAILED' });
  }
};
