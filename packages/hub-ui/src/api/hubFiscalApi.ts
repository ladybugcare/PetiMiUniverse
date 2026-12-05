import { apiRequest } from '@petimi/web-core';

export type HubFiscalStatusResponse = {
  authorization: string;
  slice: string;
  gate0_status: 'closed';
  environment: 'homologation' | 'disabled';
  deployment_env: string | null;
  tp_amb: 2 | null;
  production_emission_blocked: true;
  transmission_enabled: false;
  transmission_sim_enabled?: boolean;
  nfe55_commercial_enabled: false;
  v1_commercial_models: readonly ('nfse' | 'nfce')[];
  clinic_id: string;
  scoped_unit_id: string | null;
  counters: {
    emitters_configured: number;
    documents_authorized: number;
    documents_pending: number;
    pending_actions_open: number;
    external_documents_recorded: number;
  };
  governance_gates: {
    migrations_approved: boolean;
    certificate_vault_approved: boolean;
    financial_g03_fix_approved: boolean;
    operational_integration_approved: boolean;
    accountant_opinion_approved: boolean;
    poc2_nfce_live_passed: boolean;
    poc3_nfe55_live_passed: boolean;
    linux_mtls_smoke_passed: boolean;
  };
};

export type HubFiscalCapabilitiesResponse = {
  clinic_id: string;
  scoped_unit_id: string | null;
  role: string;
  granted_permissions: string[];
  activate_prod_blocked: boolean;
  payment_method_rules: Array<{
    method: string;
    tPagCodeCandidate: string | null;
    ruleStatus: 'standard_sefaz' | 'pending_accountant_approval';
  }>;
  pending_accounting_decisions: Array<{
    code: string;
    topic: string;
    status: 'pending_accountant_approval';
  }>;
};

export type HubFiscalEligibilityPreviewResponse = {
  clinic_id: string;
  clinic_unit_count: number;
  distinct_cnpj_count_detected: number;
  fallback_to_main_unit_forbidden: boolean;
  note: string;
  units: Array<{
    unit_id: string;
    unit_name: string;
    uf: string | null;
    has_unit_cnpj: boolean;
    nfce_eligibility: 'eligible' | 'requires_review' | 'blocked';
    reasons: string[];
    suggested_pending_action: string | null;
    nfse_allowed_with_explicit_link: boolean;
  }>;
};

function buildQuery(clinicId: string, unitId?: string | null): string {
  const qs = new URLSearchParams({ clinic_id: clinicId });
  if (unitId) qs.set('unit_id', unitId);
  return qs.toString();
}

export type HubFiscalNfseHomologSimRequest = {
  cnpj: string;
  im?: string;
  x_nome: string;
  c_mun: string;
  x_mun?: string;
  c_trib_nac: string;
  x_desc_serv: string;
  v_serv: string;
  serie?: string;
  n_dps?: string;
  tomador_cpf?: string;
  tomador_cnpj?: string;
  tomador_nome: string;
  op_simp_nac?: '1' | '2' | '3';
  unit_id?: string | null;
};

export type HubFiscalNfseHomologSimResponse = {
  clinic_id: string;
  scoped_unit_id: string | null;
  issued_by_user_id: string;
  authorization: string;
  mode: 'sim';
  environment: 'homologation';
  tpAmb: 2;
  persistence: 'ephemeral_no_fiscal_tables';
  idDps45: string;
  idConsulta42: string;
  accessKey: string;
  nNfse: string | null;
  dpsXmlByteLength: number;
  nfseXmlByteLength: number;
  schemaValidated20261124: true;
  accountingPlaceholders: true;
  gate0Status: 'closed';
  fatia_5_operational_integration: false;
  finance_caixa_estoque_touched: false;
  real_certificate_used: false;
};

export const hubFiscalApi = {
  getStatus(clinicId: string, unitId?: string | null): Promise<HubFiscalStatusResponse> {
    return apiRequest(`/api/hub/fiscal/status?${buildQuery(clinicId, unitId)}`) as Promise<HubFiscalStatusResponse>;
  },

  getCapabilities(clinicId: string, unitId?: string | null): Promise<HubFiscalCapabilitiesResponse> {
    return apiRequest(
      `/api/hub/fiscal/capabilities?${buildQuery(clinicId, unitId)}`,
    ) as Promise<HubFiscalCapabilitiesResponse>;
  },

  getEligibilityPreview(
    clinicId: string,
    unitId?: string | null,
  ): Promise<HubFiscalEligibilityPreviewResponse> {
    return apiRequest(
      `/api/hub/fiscal/eligibility-preview?${buildQuery(clinicId, unitId)}`,
    ) as Promise<HubFiscalEligibilityPreviewResponse>;
  },

  issueNfseHomologSim(
    clinicId: string,
    body: HubFiscalNfseHomologSimRequest,
  ): Promise<HubFiscalNfseHomologSimResponse> {
    return apiRequest(`/api/hub/fiscal/homologation/nfse/issue-sim`, {
      method: 'POST',
      body: JSON.stringify({
        clinic_id: clinicId,
        ...body,
      }),
    }) as Promise<HubFiscalNfseHomologSimResponse>;
  },
};
