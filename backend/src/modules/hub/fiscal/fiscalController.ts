/**
 * Controllers do módulo Fiscal (DEV-FISCAL-001).
 *
 * REGRAS:
 * - Zero mutação em tabelas financeiras, de caixa ou de estoque.
 * - Zero persistência em tabelas fiscais até aprovação/aplicação de `195–198`.
 * - Emissão Homologação NFS-e nesta fatia: somente modo `sim` (sefaz-sim + certs sintéticos).
 * - tpAmb=1 / produção permanece bloqueado. Gate 0 fechado.
 * - Regras tributárias dependentes de parecer contábil: `pending_accountant_approval`.
 */

import type { Request, Response } from 'express';
import { supabaseAdmin } from '../../../config/supabase';
import {
  ALL_HUB_FISCAL_PERMISSIONS,
  FISCAL_DOCUMENT_LEGAL_STATUSES,
  FISCAL_EVENT_STATUSES,
  FISCAL_OBLIGATION_STATUSES,
  FISCAL_TRANSMISSION_STATUSES,
  evaluateNfceEligibility,
  inspectNfcePaymentMethodRule,
  type HubPaymentMethod,
} from './contracts';
import { hasExplicitFiscalPermission } from './fiscalMiddleware';

export const getHubFiscalStatus = async (req: Request, res: Response) => {
  const ctx = req.fiscalContext!;

  return res.json({
    authorization: 'DEV-FISCAL-001',
    slice: 'fatia_2_engine_homolog_sim',
    gate0_status: 'closed',
    environment: ctx.feature.fiscalEnvironment,
    deployment_env: ctx.feature.deploymentEnv,
    tp_amb: ctx.feature.tpAmb,
    production_emission_blocked: true,
    transmission_enabled: false,
    transmission_sim_enabled: true,
    nfe55_commercial_enabled: false,
    v1_commercial_models: ['nfse', 'nfce'],
    clinic_id: ctx.clinicId,
    scoped_unit_id: ctx.scopedUnitId,
    counters: {
      emitters_configured: 0,
      documents_authorized: 0,
      documents_pending: 0,
      pending_actions_open: 0,
      external_documents_recorded: 0,
    },
    governance_gates: {
      migrations_approved: false,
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
