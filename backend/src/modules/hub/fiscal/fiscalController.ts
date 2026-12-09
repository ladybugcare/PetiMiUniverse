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
  createUnitEmitterLink,
  deleteFiscalTaxProfileIfNeverApproved,
  updateFiscalEmitter,
  getFiscalDocument,
  getFiscalTaxCoverage,
  listCatalogTaxLinks,
  listDocumentArtifacts,
  listFailedOutboxJobs,
  listFiscalDocumentTimeline,
  listFiscalDocuments,
  listFiscalEmitters,
  listFiscalTaxCatalogStatus,
  listFiscalTaxProfiles,
  listFiscalTaxProfileVersions,
  listHomologOperationalPendings,
  listUnitEmitterLinks,
  resolveCatalogTaxProfile,
  updateEmitterOnboardingStatus,
  updateFiscalTaxProfileDraftVersion,
  upsertCatalogTaxLink,
} from './fiscalRepository';
import { assertPlanConservation, planFiscalDocuments } from './fiscalDocumentPlan';
import { decodeInlineArtifactPath } from './fiscalOutboxRepository';
import {
  cancelNfseHomologationLive,
  consultNfseHomologationLive,
  issueNfseHomologationLiveEphemeral,
  loadDocumentArtifactBytes,
  recoverNfseHomologationUnknown,
  substituteNfseHomologationLive,
} from './fiscalHomologationLive';

export const getHubFiscalStatus = async (req: Request, res: Response) => {
  const ctx = req.fiscalContext!;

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
    counters: {
      emitters_configured: 0,
      documents_authorized: 0,
      documents_pending: 0,
      pending_actions_open: 0,
      external_documents_recorded: 0,
    },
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

type NfseHomologSimBody = {
  clinic_id?: string;
  unit_id?: string;
  cnpj?: string;
  im?: string;
  x_nome?: string;
  c_mun?: string;
  x_mun?: string;
  c_trib_nac?: string;
  x_desc_serv?: string;
  v_serv?: string;
  serie?: string;
  n_dps?: string;
  tomador_cpf?: string;
  tomador_cnpj?: string;
  tomador_nome?: string;
  op_simp_nac?: '1' | '2' | '3';
};

/**
 * POST /api/hub/fiscal/homologation/nfse/issue-sim
 *
 * Emite NFS-e contra `@sinete/sefaz-sim` (certs sintéticos). Resultado efêmero —
 * sem gravar em `fiscal_*`, financeiro, caixa ou estoque. Sem Fatia 5.
 */
export const postHubFiscalNfseHomologSim = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Emissão fiscal só é permitida em ambiente de homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }

    const body = (req.body ?? {}) as NfseHomologSimBody;
    const cnpj = String(body.cnpj ?? '').trim();
    const xNome = String(body.x_nome ?? '').trim();
    const cMun = String(body.c_mun ?? '').trim();
    const cTribNac = String(body.c_trib_nac ?? '').trim();
    const xDescServ = String(body.x_desc_serv ?? '').trim();
    const vServ = String(body.v_serv ?? '').trim();
    const tomadorNome = String(body.tomador_nome ?? '').trim();
    const tomadorCpf = body.tomador_cpf ? String(body.tomador_cpf).trim() : undefined;
    const tomadorCnpj = body.tomador_cnpj ? String(body.tomador_cnpj).trim() : undefined;

    if (!cnpj || !xNome || !cMun || !cTribNac || !xDescServ || !vServ || !tomadorNome) {
      return res.status(400).json({
        error:
          'Campos obrigatórios: cnpj, x_nome, c_mun, c_trib_nac, x_desc_serv, v_serv, tomador_nome (+ tomador_cpf ou tomador_cnpj).',
        code: 'FISCAL_HOMOLOG_VALIDATION',
      });
    }
    if (!tomadorCpf && !tomadorCnpj) {
      return res.status(400).json({
        error: 'Informe tomador_cpf ou tomador_cnpj.',
        code: 'FISCAL_HOMOLOG_VALIDATION',
      });
    }

    // Import dinâmico: pacote ESM do motor; evita acoplar o Jest CJS ao grafo sinete.
    const { issueNfseHomologationSim } = await import('@petimi/fiscal-engine/nfse');
    const result = await issueNfseHomologationSim({
      cnpj,
      im: body.im ? String(body.im).trim() : undefined,
      xNome,
      cMun,
      xMun: body.x_mun ? String(body.x_mun).trim() : undefined,
      cTribNac,
      xDescServ,
      vServ,
      serie: body.serie ? String(body.serie).trim() : undefined,
      nDPS: body.n_dps ? String(body.n_dps).trim() : undefined,
      tomador: {
        cpf: tomadorCpf,
        cnpj: tomadorCnpj,
        xNome: tomadorNome,
      },
      opSimpNac: body.op_simp_nac,
    });

    return res.status(201).json({
      clinic_id: ctx.clinicId,
      scoped_unit_id: ctx.scopedUnitId,
      issued_by_user_id: ctx.userId,
      authorization: 'DEV-FISCAL-001',
      fatia_5_operational_integration: false,
      finance_caixa_estoque_touched: false,
      real_certificate_used: false,
      ...result,
      // Evita payload enorme no cliente por padrão; UI pede include_xml se necessário.
      nfseXml: undefined,
      nfse_xml_preview_available: true,
      nfse_xml_included: false,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha na emissão simulada de NFS-e.';
    console.error('[postHubFiscalNfseHomologSim]', message);
    return res.status(422).json({
      error: message,
      code: 'FISCAL_HOMOLOG_SIM_ISSUE_FAILED',
    });
  }
};

export const postHubFiscalNfceHomologSim = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Emissão fiscal só é permitida em ambiente de homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { issueNfceHomologationSim } = await import('@petimi/fiscal-engine/nfce');
    const result = issueNfceHomologationSim({
      emitCnpj: String(body.cnpj ?? body.emit_cnpj ?? ''),
      emitIe: String(body.ie ?? body.emit_ie ?? ''),
      cMun: String(body.c_mun ?? ''),
      serie: body.serie != null ? Number(body.serie) : undefined,
      nNF: body.n_nf != null ? Number(body.n_nf) : undefined,
      vItemCents: body.v_item_cents != null ? Number(body.v_item_cents) : undefined,
      xProd: body.x_prod != null ? String(body.x_prod) : undefined,
      cProd: body.c_prod != null ? String(body.c_prod) : undefined,
      ncm: body.ncm != null ? String(body.ncm) : undefined,
      cfop: body.cfop != null ? String(body.cfop) : undefined,
      csosn: body.csosn != null ? String(body.csosn) : undefined,
      allowAccountingPlaceholders: body.allow_accounting_placeholders === true,
      tPag: body.t_pag as '01' | '03' | '04' | '17' | '18' | '99' | undefined,
      includeContingencyDraft: body.include_contingency !== false,
    });
    return res.status(201).json({
      clinic_id: ctx.clinicId,
      authorization: 'DEV-FISCAL-001',
      fatia_5_operational_integration: false,
      finance_caixa_estoque_touched: false,
      real_certificate_used: false,
      ...result,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha na emissão simulada de NFC-e.';
    console.error('[postHubFiscalNfceHomologSim]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_HOMOLOG_NFCE_SIM_FAILED' });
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
    const version = await createFiscalTaxProfileVersion({
      clinicId: ctx.clinicId,
      profileId,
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
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha na associação em lote.',
      code: 'FISCAL_CATALOG_LINK_BATCH_FAILED',
    });
  }
};

/** Prévia multi-item: resolve + planeja documentos (sem emitir, sem Fatia 5). */
export const postHubFiscalDocumentPlan = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const body = req.body ?? {};
    const emitterId = String(body.emitter_id ?? body.fiscal_emitter_id ?? '').trim();
    const emitterCmun = String(body.emitter_cmun ?? body.c_mun ?? '').trim();
    const tomadorTaxId = String(body.tomador_tax_id ?? body.tomador_cpf ?? body.tomador_cnpj ?? '')
      .replace(/\D/g, '');
    const tomadorNome = String(body.tomador_nome ?? '').trim();
    const itemsIn = Array.isArray(body.items) ? body.items : [];
    if (!emitterId) {
      return res.status(400).json({
        error: 'Informe emitter_id.',
        code: 'FISCAL_PLAN_EMITTER_REQUIRED',
      });
    }
    if (itemsIn.length === 0) {
      return res.status(400).json({
        error: 'Informe ao menos um item para o planejamento.',
        code: 'FISCAL_PLAN_ITEMS_REQUIRED',
      });
    }

    const asOf = new Date();
    const plannedItems = [];
    for (const raw of itemsIn) {
      const key = String(raw.key ?? raw.id ?? '').trim();
      const kind = String(raw.kind ?? '').trim() as 'service' | 'product';
      const netCents = Number(raw.net_cents ?? raw.netCents);
      const description = String(raw.description ?? raw.x_desc ?? '').trim() || key;
      if (!key || (kind !== 'service' && kind !== 'product')) {
        return res.status(400).json({
          error: 'Cada item precisa de key e kind (service|product).',
          code: 'FISCAL_PLAN_ITEM_INVALID',
        });
      }
      const resolve = await resolveCatalogTaxProfile({
        clinicId: ctx.clinicId,
        fiscalEmitterId: emitterId,
        asOf,
        target:
          kind === 'service'
            ? { kind: 'service', hubServiceTypeId: String(raw.hub_service_type_id ?? key) }
            : { kind: 'product', hubInventoryItemId: String(raw.hub_inventory_item_id ?? key) },
      });
      plannedItems.push({
        key,
        kind,
        description,
        netCents: Number.isFinite(netCents) ? Math.trunc(netCents) : NaN,
        tomadorTaxIdDigits: tomadorTaxId,
        tomadorNome,
        emitterCmun,
        resolve,
      });
    }

    const plan = planFiscalDocuments(plannedItems);
    const conservation_ok = assertPlanConservation(plannedItems, plan);
    return res.json({
      clinic_id: ctx.clinicId,
      emitter_id: emitterId,
      as_of: asOf.toISOString(),
      conservation_ok,
      item_resolutions: plannedItems.map((i) => ({
        key: i.key,
        kind: i.kind,
        outcome: i.resolve.outcome,
        resolution_origin: i.resolve.resolution_origin,
        binding_mode: i.resolve.binding_mode,
        guidance: i.resolve.guidance,
        profile_id: i.resolve.profile?.id ?? null,
        version_id: i.resolve.version?.id ?? null,
      })),
      ...plan,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro no planejamento fiscal.',
      code: 'FISCAL_DOCUMENT_PLAN_FAILED',
    });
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

export const postHubFiscalUnitEmitterLink = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const link = await createUnitEmitterLink({
      clinicId: ctx.clinicId,
      unitId: String(req.body?.unit_id ?? ctx.scopedUnitId ?? ''),
      fiscalEmitterId: String(req.body?.fiscal_emitter_id ?? ''),
      createdByUserId: ctx.userId,
    });
    return res.status(201).json({ link });
  } catch (e) {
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

export const postHubFiscalHomologConfig = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const config = await createHomologConfigVersion({
      clinicId: ctx.clinicId,
      fiscalEmitterId: String(req.body?.fiscal_emitter_id ?? ''),
      nfseSerie: req.body?.nfse_serie,
      nfseNextNumber: req.body?.nfse_next_number,
    });
    return res.status(201).json({ config });
  } catch (e) {
    return res.status(422).json({
      error: e instanceof Error ? e.message : 'Falha ao criar config homologação.',
      code: 'FISCAL_CONFIG_CREATE_FAILED',
    });
  }
};

export const listHubFiscalDocuments = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const documents = await listFiscalDocuments(ctx.clinicId);
    return res.json({ clinic_id: ctx.clinicId, documents });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar documentos.',
      code: 'FISCAL_DOCUMENTS_LIST_FAILED',
    });
  }
};

export const getHubFiscalDocument = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const documentId = String(req.params.documentId ?? '');
    const document = await getFiscalDocument(ctx.clinicId, documentId);
    if (!document) {
      return res.status(404).json({ error: 'Documento não encontrado.', code: 'FISCAL_DOCUMENT_NOT_FOUND' });
    }
    const artifacts = await listDocumentArtifacts(ctx.clinicId, documentId);
    return res.json({ document, artifacts });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao obter documento.',
      code: 'FISCAL_DOCUMENT_GET_FAILED',
    });
  }
};

export const postHubFiscalNfseHomologLive = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Emissão live só em homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }
    const unitId = String(req.body?.unit_id ?? ctx.scopedUnitId ?? '');
    if (!unitId) {
      return res.status(400).json({
        error: 'unit_id explícito é obrigatório para emissão live.',
        code: 'FISCAL_UNIT_ID_REQUIRED',
      });
    }
    const fiscalEmitterId = String(req.body?.fiscal_emitter_id ?? req.body?.emitter_id ?? '');
    const hubServiceTypeId = String(req.body?.hub_service_type_id ?? '').trim();
    let cTribNac = String(req.body?.c_trib_nac ?? '');
    let taxSnapshot: Record<string, unknown> | null = null;

    // Revalidação G-02 no backend (não confia só no client)
    if (hubServiceTypeId && fiscalEmitterId) {
      const tax = await resolveCatalogTaxProfile({
        clinicId: ctx.clinicId,
        fiscalEmitterId,
        asOf: new Date(),
        target: { kind: 'service', hubServiceTypeId },
      });
      if (tax.outcome !== 'ready' || !tax.version?.c_trib_nac) {
        return res.status(422).json({
          error: tax.guidance || 'Perfil tributário indisponível na revalidação da emissão.',
          code: 'FISCAL_CATALOG_TAX_REVALIDATION_FAILED',
          outcome: tax.outcome,
          resolution_origin: tax.resolution_origin,
          binding_mode: tax.binding_mode,
        });
      }
      cTribNac = tax.version.c_trib_nac;
      taxSnapshot = {
        resolution_origin: tax.resolution_origin,
        binding_mode: tax.binding_mode,
        hub_service_group_id: tax.hub_service_group_id,
        fiscal_tax_profile_id: tax.profile?.id ?? null,
        fiscal_tax_profile_version_id: tax.version.id,
        c_trib_nac: tax.version.c_trib_nac,
        c_trib_mun: tax.version.c_trib_mun,
        nbs: tax.version.nbs,
      };
    }

    const result = await issueNfseHomologationLiveEphemeral({
      clinicId: ctx.clinicId,
      unitId,
      fiscalEmitterId,
      cnpj: String(req.body?.cnpj ?? ''),
      im: req.body?.im,
      xNome: String(req.body?.x_nome ?? ''),
      cMun: String(req.body?.c_mun ?? ''),
      cTribNac,
      xDescServ: String(req.body?.x_desc_serv ?? ''),
      vServ: String(req.body?.v_serv ?? ''),
      tomador: {
        cpf: req.body?.tomador_cpf,
        cnpj: req.body?.tomador_cnpj,
        xNome: String(req.body?.tomador_nome ?? ''),
      },
      serie: req.body?.serie,
      nDPS: req.body?.n_dps,
    });
    return res.status(201).json({
      clinic_id: ctx.clinicId,
      authorization: 'DEV-FISCAL-001',
      fatia_5_operational_integration: false,
      finance_caixa_estoque_touched: false,
      tax_revalidation: taxSnapshot,
      ...result,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha na emissão live de NFS-e.';
    console.error('[postHubFiscalNfseHomologLive]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_HOMOLOG_LIVE_ISSUE_FAILED' });
  }
};

export const postHubFiscalNfseHomologConsult = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Consulta live só em homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }
    const documentId = String(req.params.documentId ?? '');
    const result = await consultNfseHomologationLive({
      clinicId: ctx.clinicId,
      documentId,
    });
    return res.json(result);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha na consulta live.';
    console.error('[postHubFiscalNfseHomologConsult]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_HOMOLOG_CONSULT_FAILED' });
  }
};

export const postHubFiscalNfseHomologRecover = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Recuperação live só em homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }
    const documentId = String(req.params.documentId ?? '');
    const result = await recoverNfseHomologationUnknown({
      clinicId: ctx.clinicId,
      documentId,
    });
    return res.json({
      ...result,
      newIdentityCreated: false,
      fatia_5_operational_integration: false,
      finance_caixa_estoque_touched: false,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha na recuperação UNKNOWN.';
    console.error('[postHubFiscalNfseHomologRecover]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_HOMOLOG_RECOVER_FAILED' });
  }
};

export const postHubFiscalNfseHomologCancel = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Cancelamento live só em homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }
    const documentId = String(req.params.documentId ?? '');
    const reason = String(req.body?.reason ?? '').trim();
    if (!reason) {
      return res.status(400).json({
        error: 'Informe reason para cancelamento.',
        code: 'FISCAL_CANCEL_REASON_REQUIRED',
      });
    }
    const result = await cancelNfseHomologationLive({
      clinicId: ctx.clinicId,
      documentId,
      reason,
      cnpjAutor: req.body?.cnpj_autor,
    });
    return res.json(result);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha no cancelamento live.';
    console.error('[postHubFiscalNfseHomologCancel]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_HOMOLOG_CANCEL_FAILED' });
  }
};

export const postHubFiscalNfseHomologSubstitute = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    if (ctx.feature.fiscalEnvironment !== 'homologation' || ctx.feature.tpAmb !== 2) {
      return res.status(403).json({
        error: 'Substituição live só em homologação (tpAmb=2).',
        code: 'FISCAL_HOMOLOG_ONLY',
      });
    }
    const documentId = String(req.params.documentId ?? '');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 15) {
      return res.status(400).json({
        error: 'Motivo da substituição deve ter ao menos 15 caracteres.',
        code: 'FISCAL_SUBSTITUTE_REASON_REQUIRED',
      });
    }
    const result = await substituteNfseHomologationLive({
      clinicId: ctx.clinicId,
      documentId,
      reason,
      serie: req.body?.serie,
      nDPS: req.body?.n_dps,
      vServ: req.body?.v_serv,
      xDescServ: req.body?.x_desc_serv,
    });
    return res.status(201).json({
      clinic_id: ctx.clinicId,
      authorization: 'DEV-FISCAL-001',
      fatia_5_operational_integration: false,
      finance_caixa_estoque_touched: false,
      ...result,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha na substituição live.';
    console.error('[postHubFiscalNfseHomologSubstitute]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_HOMOLOG_SUBSTITUTE_FAILED' });
  }
};

export const listHubFiscalEvents = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const timeline = await listFiscalDocumentTimeline(ctx.clinicId);
    return res.json({
      clinic_id: ctx.clinicId,
      read_only: true,
      fatia_5_operational_integration: false,
      items: timeline,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar eventos.',
      code: 'FISCAL_EVENTS_LIST_FAILED',
    });
  }
};

export const listHubFiscalOperationalPendings = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const [documents, outbox] = await Promise.all([
      listHomologOperationalPendings(ctx.clinicId),
      listFailedOutboxJobs(ctx.clinicId),
    ]);
    return res.json({
      clinic_id: ctx.clinicId,
      read_only: true,
      fatia_5_operational_integration: false,
      documents,
      outbox_jobs: outbox,
    });
  } catch (e) {
    return res.status(500).json({
      error: e instanceof Error ? e.message : 'Erro ao listar pendências.',
      code: 'FISCAL_PENDINGS_LIST_FAILED',
    });
  }
};

export const getHubFiscalHomologExportZip = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const docs = await listFiscalDocuments(ctx.clinicId, 100);
    const { buildStoreZip } = await import('./fiscalHomologZip');
    const entries: Array<{ name: string; data: Buffer }> = [];
    const meta: unknown[] = [];

    for (const doc of docs) {
      const d = doc as Record<string, unknown>;
      const id = String(d.id);
      const short = id.slice(0, 8);
      const arts = await listDocumentArtifacts(ctx.clinicId, id);
      const docMeta = {
        id,
        model: d.model,
        legal_status: d.legal_status,
        transmission_status: d.transmission_status,
        event_status: d.event_status,
        access_key: d.access_key,
        serie: d.serie,
        document_number: d.document_number,
      };
      entries.push({
        name: `docs/${short}/meta.json`,
        data: Buffer.from(JSON.stringify(docMeta, null, 2), 'utf8'),
      });
      for (const art of arts) {
        const a = art as Record<string, unknown>;
        const kind = String(a.artifact_kind ?? 'artifact');
        const pathStr = String(a.storage_path ?? '');
        const buf = decodeInlineArtifactPath(pathStr);
        if (buf) {
          const ext = kind.includes('pdf') || kind === 'aux_pdf' ? 'pdf' : 'xml';
          entries.push({ name: `docs/${short}/${kind}.${ext}`, data: buf });
        }
      }
      meta.push({ id, legal_status: d.legal_status, model: d.model });
    }

    entries.push({
      name: 'manifest.json',
      data: Buffer.from(
        JSON.stringify(
          {
            clinic_id: ctx.clinicId,
            environment: 'homologation',
            generated_at: new Date().toISOString(),
            retention: 'homolog_ephemeral',
            gate0_status: 'closed',
            document_count: docs.length,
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
      `attachment; filename="hub-fiscal-homolog-export-${ctx.clinicId.slice(0, 8)}.zip"`,
    );
    return res.send(bytes);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha na exportação.';
    console.error('[getHubFiscalHomologExportZip]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_EXPORT_FAILED' });
  }
};

export const getHubFiscalDocumentArtifact = async (req: Request, res: Response) => {
  try {
    const ctx = req.fiscalContext!;
    const documentId = String(req.params.documentId ?? '');
    const kindRaw = String(req.params.kind ?? '').toLowerCase();
    if (kindRaw !== 'xml' && kindRaw !== 'danfse') {
      return res.status(400).json({
        error: 'kind deve ser xml ou danfse.',
        code: 'FISCAL_ARTIFACT_KIND_INVALID',
      });
    }
    const file = await loadDocumentArtifactBytes({
      clinicId: ctx.clinicId,
      documentId,
      kind: kindRaw,
    });
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.send(file.bytes);
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Falha ao baixar artefato.';
    console.error('[getHubFiscalDocumentArtifact]', message);
    return res.status(422).json({ error: message, code: 'FISCAL_ARTIFACT_DOWNLOAD_FAILED' });
  }
};
