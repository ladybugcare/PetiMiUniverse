import { apiRequest, getApiBaseUrl, getSupabase } from '@petimi/web-core';

export type HubFiscalCommercialStatus = {
  model: 'addon_ready';
  enforcement: 'disabled' | 'soft' | 'hard';
  grant: {
    clinicId: string;
    source: 'addon' | 'plan_included' | 'internal_dev';
    clinicEnabled: boolean;
    monthlyDocumentAllowance: number | null;
    emitters: readonly unknown[];
  } | null;
  usage: null;
  productionUnlockedByAddon: false;
};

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
  commercial?: HubFiscalCommercialStatus;
  counters: {
    emitters_configured: number;
    documents_authorized: number;
    documents_pending: number;
    documents_rejected?: number;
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

function buildDocumentQuery(
  clinicId: string,
  filters: HubFiscalDocumentFilters = {},
  page?: { limit?: number; offset?: number },
): string {
  const qs = new URLSearchParams({ clinic_id: clinicId });
  for (const [key, value] of Object.entries(filters)) {
    if (value == null || value === '' || (key === 'status' && value === 'all')) continue;
    qs.set(key, String(value));
  }
  if (page?.limit != null) qs.set('limit', String(page.limit));
  if (page?.offset != null) qs.set('offset', String(page.offset));
  return qs.toString();
}

/** Item do catálogo da clínica. Descrição, códigos e tributação vêm do servidor. */
export type HubFiscalIssueItem = {
  kind: 'service' | 'product';
  id: string;
  quantity: number;
  unit_price_cents: number;
  discount_cents?: number;
};

/** Tomador: cliente cadastrado (preferência) ou CPF/CNPJ informado com nome. */
export type HubFiscalTomadorInput = {
  hub_guardian_id?: string;
  tax_id?: string;
  name?: string;
};

export type HubFiscalPaymentMethod = '01' | '03' | '04' | '17' | '18' | '99';

export type HubFiscalPaymentInput = { t_pag: HubFiscalPaymentMethod; amount_cents: number };

export type HubFiscalSimulateRequest = {
  unit_id: string;
  tomador: HubFiscalTomadorInput;
  items: HubFiscalIssueItem[];
  payments?: HubFiscalPaymentInput[];
};

export type HubFiscalSimulatedDocument = {
  model: 'nfse' | 'nfce';
  plan_key: string;
  item_keys: string[];
  preview_number: string;
  total_net_cents: number;
  accessKey?: string;
  nNfse?: string | null;
  draft?: { totals?: { vProd: string; vDesc: string; vNF: string } };
};

export type HubFiscalSimulateResponse = {
  clinic_id: string;
  unit_id: string;
  fiscal_emitter_id: string;
  numbering: 'preview_not_reserved';
  persistence: 'ephemeral_no_fiscal_tables';
  tomador: { kind: 'cpf' | 'cnpj'; name: string; source: string };
  plan: HubFiscalDocumentPlanResponse['totals'];
  documents: HubFiscalSimulatedDocument[];
};

/* ---------------------------------------------------------------------------
 * Emitentes, vínculo unidade → emitente (onboarding)
 * Rotas esperadas (backend ainda pode não expor — a UI trata 404/501 como "indisponível"):
 *   GET  /api/hub/fiscal/emitters?clinic_id=
 *   POST /api/hub/fiscal/emitters
 *   POST /api/hub/fiscal/emitters/:emitterId/homologation-ready
 *   POST /api/hub/fiscal/unit-links
 * ------------------------------------------------------------------------- */

export type HubFiscalEmitterAddress = {
  logradouro: string;
  numero: string;
  complemento?: string;
  bairro: string;
  cep: string;
  uf: string;
};

export type HubFiscalEmitterUnitLink = {
  id?: string;
  unit_id: string;
  unit_name?: string | null;
  valid_from?: string | null;
  valid_to?: string | null;
};

export type HubFiscalEmitter = {
  id: string;
  clinic_id?: string;
  cnpj: string;
  legal_name: string;
  im?: string | null;
  ie?: string | null;
  c_mun: string;
  x_mun?: string | null;
  address?: Partial<HubFiscalEmitterAddress> | null;
  homologation_ready: boolean;
  environment?: 'homologation' | string;
  tax_regime?: HubFiscalTaxRegime;
  crt?: HubFiscalCrt | null;
  unit_links?: HubFiscalEmitterUnitLink[];
  created_at?: string;
};

export type HubFiscalTaxRegime = 'simples_me_epp' | 'simples_mei' | 'normal' | 'unknown';
export type HubFiscalCrt = 1 | 2 | 3 | 4;
export type HubFiscalTotTribMode = 'p_tot_trib_sn' | 'p_tot_trib' | 'ind_tot_trib_zero';

/** Versão da configuração tributária do emitente (homologação). Aprovada = imutável. */
export type HubFiscalEmitterConfig = {
  id: string;
  fiscal_emitter_id: string;
  version_no: number;
  environment: 'homologation' | string;
  approval_status: 'draft' | 'approved' | 'superseded' | string;
  nfse_serie: string | null;
  nfse_next_number: number | null;
  nfce_serie: string | null;
  nfce_next_number: number | null;
  nfse_op_simp_nac: number | null;
  nfse_reg_ap_trib_sn: number | null;
  nfse_reg_esp_trib: number | null;
  nfse_tot_trib_mode: HubFiscalTotTribMode | null;
  nfse_p_tot_trib_sn: number | string | null;
  nfse_p_tot_trib_fed: number | string | null;
  nfse_p_tot_trib_est: number | string | null;
  nfse_p_tot_trib_mun: number | string | null;
  effective_from: string | null;
  effective_until: string | null;
  approved_at: string | null;
  created_at?: string;
};

export type HubFiscalEmitterConfigDraftRequest = {
  fiscal_emitter_id: string;
  nfse_serie: string;
  nfse_next_number?: number | null;
  nfce_serie?: string | null;
  nfce_next_number?: number | null;
  nfse_op_simp_nac: number;
  nfse_reg_ap_trib_sn?: number | null;
  nfse_reg_esp_trib: number;
  nfse_tot_trib_mode: HubFiscalTotTribMode;
  nfse_p_tot_trib_sn?: number | null;
  nfse_p_tot_trib_fed?: number | null;
  nfse_p_tot_trib_est?: number | null;
  nfse_p_tot_trib_mun?: number | null;
};

export type HubFiscalCatalogTaxResolveResponse = {
  clinic_id: string;
  emitter_id: string;
  outcome:
    | 'ready'
    | 'missing_link'
    | 'missing_profile'
    | 'unapproved'
    | 'invalid_codes'
    | 'deferred'
    | 'tables_unavailable';
  guidance: string;
  fatia_5_operational_integration: false;
  resolution_origin?:
    | 'service_specific'
    | 'service_group_default'
    | 'inventory_item'
    | 'fee_kind'
    | 'manual_avulso'
    | null;
  hub_service_group_id?: string | null;
  binding_mode?: 'inherit' | 'specific' | 'defer' | null;
  profile: {
    id: string;
    code: string;
    name: string;
    profile_kind: string;
    target_model: string;
  } | null;
  version: {
    id: string;
    version_no: number;
    approval_status: string;
    has_valid_tax_codes: boolean;
    c_trib_nac: string | null;
    c_trib_mun: string | null;
    nbs: string | null;
    ncm: string | null;
    cest: string | null;
    cfop: string | null;
    csosn: string | null;
  } | null;
};

export type HubFiscalTaxCoverageResponse = {
  clinic_id: string;
  emitter_id: string;
  services: {
    total: number;
    ready_specific: number;
    ready_inherited: number;
    deferred: number;
    pending: number;
    invalid: number;
  };
  products: {
    total: number;
    ready: number;
    deferred: number;
    pending: number;
    invalid: number;
  };
  fatia_5_operational_integration: false;
};

export type HubFiscalDocumentPlanResponse = {
  clinic_id: string;
  unit_id: string;
  emitter_id: string;
  as_of: string;
  conservation_ok: boolean;
  tomador: { kind: 'cpf' | 'cnpj'; name: string };
  documents: Array<{
    key: string;
    model: 'nfse' | 'nfce';
    compatibility_key: string;
    item_keys: string[];
    total_net_cents: number;
  }>;
  blocked_items: Array<{ key: string; reason: string }>;
  totals: {
    document_count: number;
    nfse_count: number;
    nfce_count: number;
    blocked_count: number;
    total_net_cents: number;
  };
  /** Na mesma ordem dos itens enviados: item-1, item-2, … */
  item_resolutions: Array<{
    key: string;
    kind: 'service' | 'product';
    catalog_id: string;
    description: string;
    quantity: number;
    gross_cents: number;
    discount_cents: number;
    net_cents: number;
    outcome: string;
    resolution_origin: string | null;
    binding_mode: string | null;
    guidance: string;
    profile_id: string | null;
    version_id: string | null;
  }>;
};

export type HubFiscalTaxProfile = {
  id: string;
  code: string;
  name: string;
  profile_kind: string;
  target_model: 'nfse' | 'nfce' | 'external_nfe55' | string;
  fiscal_emitter_id: string;
  has_approved_version: boolean;
  scheduled_version?: { id: string; version_no: number; effective_from: string } | null;
  versions_count?: number;
  /** Rascunho pendente (pode coexistir com a versão aprovada em vigor). */
  draft_version?: HubFiscalTaxProfile['current_version'];
  current_version: {
    id: string;
    version_no: number;
    approval_status: string;
    has_valid_tax_codes: boolean;
    c_trib_nac?: string | null;
    c_trib_mun?: string | null;
    nbs?: string | null;
    ncm?: string | null;
    cfop?: string | null;
    csosn?: string | null;
    accountant_reference?: string | null;
  } | null;
};

export type HubFiscalTaxProfileVersion = {
  id: string;
  version_no: number;
  approval_status: string;
  effective_from?: string;
  effective_until?: string | null;
  approved_at?: string | null;
  scheduled?: boolean;
  has_valid_tax_codes: boolean;
  c_trib_nac?: string | null;
  c_trib_mun?: string | null;
  nbs?: string | null;
  ncm?: string | null;
  cest?: string | null;
  cfop?: string | null;
  csosn?: string | null;
  accountant_reference?: string | null;
  codes_ready_for_approval?: boolean;
  target_model?: string;
};

export type HubFiscalTaxCatalogStatusItem = {
  id: string;
  kind: 'service' | 'product';
  name: string;
  code: string | null;
  service_group: string | null;
  outcome: HubFiscalCatalogTaxResolveResponse['outcome'];
  resolution_origin: HubFiscalCatalogTaxResolveResponse['resolution_origin'];
  binding_mode: HubFiscalCatalogTaxResolveResponse['binding_mode'];
  guidance: string;
  profile_id: string | null;
  profile_name: string | null;
  version_id: string | null;
};

export type HubFiscalListEmittersResponse = {
  clinic_id?: string;
  emitters: HubFiscalEmitter[];
};

export type HubFiscalCreateEmitterRequest = {
  cnpj: string;
  legal_name: string;
  im?: string;
  ie?: string;
  c_mun: string;
  x_mun?: string;
  tax_regime?: HubFiscalTaxRegime;
  crt?: HubFiscalCrt | null;
  address: HubFiscalEmitterAddress;
};

/** Vincula, troca (encerra o atual na mesma transação) ou encerra (null) o emitente da unidade. */
export type HubFiscalCreateUnitLinkRequest = {
  unit_id: string;
  fiscal_emitter_id: string | null;
};

export type HubFiscalUnitLinkResponse = {
  changed: boolean;
  closed_link_id?: string | null;
  link: HubFiscalEmitterUnitLink | null;
};

/* ---------------------------------------------------------------------------
 * Documentos fiscais persistidos
 *   GET  /api/hub/fiscal/documents?clinic_id=
 *   GET  /api/hub/fiscal/documents/:documentId?clinic_id=
 *   GET  /api/hub/fiscal/documents/:documentId/artifacts/:kind?clinic_id=   (kind = xml | danfse)
 *   POST /api/hub/fiscal/homologation/nfse/issue                             (live homologação)
 *   POST /api/hub/fiscal/homologation/nfse/:documentId/consult
 *   POST /api/hub/fiscal/homologation/nfse/:documentId/cancel                (somente homologação)
 * ------------------------------------------------------------------------- */

export type HubFiscalDocumentStatus =
  | 'draft'
  | 'pending'
  | 'processing'
  | 'authorized'
  | 'rejected'
  | 'cancelled'
  | 'error'
  | (string & {});

export type HubFiscalDocument = {
  id: string;
  clinic_id?: string;
  emitter_id?: string | null;
  fiscal_emitter_id?: string | null;
  unit_id?: string | null;
  model?: 'nfse' | 'nfce' | string;
  mode?: 'sim' | 'live' | string;
  environment?: 'homologation' | string;
  tp_amb?: 1 | 2 | null;
  status: HubFiscalDocumentStatus;
  legal_status?: HubFiscalDocumentStatus;
  transmission_status?: string | null;
  access_key?: string | null;
  serie?: string | null;
  document_number?: string | null;
  n_nfse?: string | null;
  id_dps?: string | null;
  protocol?: string | null;
  rejection_code?: string | null;
  rejection_message?: string | null;
  tomador_nome?: string | null;
  v_serv?: string | number | null;
  issued_at?: string | null;
  cancelled_at?: string | null;
  last_consulted_at?: string | null;
  created_at?: string;
  updated_at?: string;
  artifacts?: { xml?: boolean; danfse?: boolean };
  /** Situação de exibição calculada no servidor (não altera o status legal persistido). */
  display_status?: string;
  display_label?: string;
  status_group?: Exclude<HubFiscalStatusFilter, 'all'>;
  needs_attention?: boolean;
  total_net_cents?: number | null;
  total_gross_cents?: number | null;
  total_discount_cents?: number | null;
  tomador_name?: string | null;
  tomador_tax_id?: string | null;
  emitter_legal_name?: string | null;
  emitter_cnpj?: string | null;
  has_event_xml?: boolean;
  has_authorized_xml?: boolean;
  supersedes_document_id?: string | null;
  superseded_by_document_id?: string | null;
  last_cstat?: string | null;
  last_xmotivo?: string | null;
  job_status?: string | null;
  job_last_error?: string | null;
};

export type HubFiscalStatusFilter = 'all' | 'authorized' | 'pending' | 'cancelled' | 'rejected' | 'other';

/** Filtros aplicados no servidor (lista, eventos, pendências e exportação usam os mesmos). */
export type HubFiscalDocumentFilters = {
  status?: HubFiscalStatusFilter;
  model?: 'nfse' | 'nfce';
  emitter_id?: string;
  /** AAAA-MM-DD no fuso de São Paulo. */
  from?: string;
  to?: string;
  q?: string;
};

export type HubFiscalListDocumentsResponse = {
  clinic_id?: string;
  unit_id?: string | null;
  documents: HubFiscalDocument[];
  total?: number;
  total_net_cents?: number;
  limit?: number;
  offset?: number;
  counters?: Record<HubFiscalStatusFilter, number>;
};

export type HubFiscalArtifactSummary = {
  id?: string | null;
  artifact_kind?: string | null;
  event_type?: string | null;
  sha256_hex?: string | null;
  storage?: 'inline_homolog' | 'storage' | 'missing';
  size_bytes?: number | null;
  created_at?: string | null;
};

export type HubFiscalGetDocumentResponse = {
  document: HubFiscalDocument;
  artifacts?: HubFiscalArtifactSummary[];
  timeline?: HubFiscalTimelineItem;
};

/** Emissão NFS-e em homologação orquestrada no servidor; request_key garante idempotência. */
export type HubFiscalNfseHomologIssueRequest = {
  unit_id: string;
  request_key: string;
  tomador: HubFiscalTomadorInput;
  items: HubFiscalIssueItem[];
};

export type HubFiscalDocumentOutcome = {
  document_id: string;
  request_doc_index: number | null;
  result: 'authorized' | 'rejected' | 'unknown' | 'in_progress' | 'already_final' | 'lease_lost' | 'blocked' | string;
  legal_status: string;
  transmission_status: string;
  access_key: string | null;
  n_nfse: string | null;
  c_stat: string | null;
  x_motivo: string | null;
  message: string;
  actions: string[];
  original_event?: 'registered' | 'pending';
};

export type HubFiscalNfseHomologIssueResponse = {
  clinic_id?: string;
  request: { id: string; status: string; request_key: string; documents_expected: number };
  replayed: boolean;
  documents: HubFiscalDocumentOutcome[];
};

export type HubFiscalNfseHomologActionResponse = {
  document: HubFiscalDocumentOutcome | HubFiscalDocument;
  message?: string;
};

/** Motivos do evento de cancelamento (e101101). */
export type HubFiscalCancelReasonCode = '1' | '2' | '9';
/** Motivos de substituição (e105102). */
export type HubFiscalSubstitutionReasonCode = '01' | '02' | '03' | '04' | '05' | '99';

export type HubFiscalTimelineItem = {
  document_id: string;
  model?: string;
  legal_status?: string;
  transmission_status?: string | null;
  event_status?: string;
  access_key?: string | null;
  serie?: string | null;
  document_number?: string | null;
  updated_at?: string | null;
  created_at?: string;
  display_status?: string;
  display_label?: string;
  total_net_cents?: number | null;
  supersedes_document_id?: string | null;
  superseded_by_document_id?: string | null;
  events?: Array<{ code: string; label: string; at?: string | null; detail?: string | null }>;
};

export type HubFiscalEventsResponse = {
  clinic_id: string;
  total?: number;
  items: HubFiscalTimelineItem[];
};

export type HubFiscalPendingAction =
  | 'consult_sefin'
  | 'retry'
  | 'recover_event'
  | 'reconcile'
  | 'review_rejection'
  | 'wait';

export type HubFiscalPendingItem = {
  document_id: string;
  model?: string;
  serie?: string | null;
  document_number?: string | null;
  display_status: string;
  display_label: string;
  legal_status?: string;
  transmission_status?: string;
  event_status?: string;
  job_status?: string | null;
  detail?: string | null;
  reason: string;
  action: HubFiscalPendingAction;
  total_net_cents?: number | null;
  updated_at?: string;
};

export type HubFiscalOperationalPendingsResponse = {
  clinic_id: string;
  total?: number;
  documents: HubFiscalPendingItem[];
};

export type HubFiscalArtifactKind = 'xml' | 'danfse' | 'event';

export type HubFiscalArtifactFile = {
  blob: Blob;
  filename: string;
};

/** 404/501 = rota ainda não publicada no backend → UI mostra estado vazio gracioso. */
export function isHubFiscalApiUnavailable(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status;
  return status === 404 || status === 501;
}

const ARTIFACT_META: Record<HubFiscalArtifactKind, { ext: string; mime: string; label: string }> = {
  xml: { ext: 'xml', mime: 'application/xml', label: 'XML' },
  danfse: { ext: 'pdf', mime: 'application/pdf', label: 'DANFSe' },
  event: { ext: 'xml', mime: 'application/xml', label: 'XML do evento' },
};

function base64ToBlob(b64: string, mime: string): Blob {
  const clean = b64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

async function fetchDocumentArtifactFile(
  clinicId: string,
  documentId: string,
  kind: HubFiscalArtifactKind,
): Promise<HubFiscalArtifactFile> {
  const meta = ARTIFACT_META[kind];
  const token = (await getSupabase().auth.getSession()).data.session?.access_token;
  if (!token) throw new Error('Sessão expirada. Faça login novamente.');
  const url = `${getApiBaseUrl()}/api/hub/fiscal/documents/${encodeURIComponent(documentId)}/artifacts/${kind}?${buildQuery(clinicId)}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    const e = new Error(err.error || err.message || `Falha ao baixar ${meta.label} (HTTP ${res.status}).`) as Error & {
      status?: number;
    };
    e.status = res.status;
    throw e;
  }

  const fallbackName = `nfse-${documentId.slice(0, 8)}.${meta.ext}`;
  const contentType = res.headers.get('content-type') ?? '';

  // Backend pode devolver JSON com base64 (ou XML em texto) em vez de binário.
  if (contentType.includes('application/json')) {
    const json = (await res.json()) as Record<string, unknown>;
    const filename = typeof json.filename === 'string' && json.filename ? json.filename : fallbackName;
    const b64 = [json.base64, json.content_base64, json.pdf_base64, json.xml_base64].find(
      (v): v is string => typeof v === 'string' && v.length > 0,
    );
    if (b64) return { blob: base64ToBlob(b64, meta.mime), filename };
    const text = [json.xml, json.content].find((v): v is string => typeof v === 'string' && v.length > 0);
    if (text) return { blob: new Blob([text], { type: meta.mime }), filename };
    throw new Error(`Resposta do ${meta.label} sem conteúdo.`);
  }

  const blob = await res.blob();
  const filename = filenameFromDisposition(res.headers.get('content-disposition')) ?? fallbackName;
  return { blob, filename };
}

export const hubFiscalApi = {
  listEmitters(clinicId: string): Promise<HubFiscalListEmittersResponse> {
    return apiRequest(`/api/hub/fiscal/emitters?${buildQuery(clinicId)}`).then((raw) => {
      const r = raw as Partial<HubFiscalListEmittersResponse> | HubFiscalEmitter[];
      return Array.isArray(r) ? { emitters: r } : { ...r, emitters: r.emitters ?? [] };
    });
  },

  createEmitter(clinicId: string, body: HubFiscalCreateEmitterRequest): Promise<{ emitter: HubFiscalEmitter }> {
    return apiRequest(`/api/hub/fiscal/emitters`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<{ emitter: HubFiscalEmitter }>;
  },

  updateEmitter(
    clinicId: string,
    emitterId: string,
    body: {
      legal_name?: string;
      im?: string | null;
      ie?: string | null;
      c_mun?: string;
      x_mun?: string;
      tax_regime?: HubFiscalTaxRegime;
      crt?: HubFiscalCrt | null;
      address?: Partial<HubFiscalEmitterAddress>;
    },
  ): Promise<{ emitter: HubFiscalEmitter }> {
    return apiRequest(`/api/hub/fiscal/emitters/${encodeURIComponent(emitterId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<{ emitter: HubFiscalEmitter }>;
  },

  listEmitterConfigs(clinicId: string, emitterId: string): Promise<{ configs: HubFiscalEmitterConfig[] }> {
    return apiRequest(
      `/api/hub/fiscal/emitter-configs?${new URLSearchParams({ clinic_id: clinicId, emitter_id: emitterId })}`,
    ) as Promise<{ configs: HubFiscalEmitterConfig[] }>;
  },

  createEmitterConfigDraft(
    clinicId: string,
    body: HubFiscalEmitterConfigDraftRequest,
  ): Promise<{ config: HubFiscalEmitterConfig }> {
    return apiRequest(`/api/hub/fiscal/emitter-configs/homologation`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<{ config: HubFiscalEmitterConfig }>;
  },

  approveEmitterConfig(
    clinicId: string,
    configId: string,
  ): Promise<{ config: HubFiscalEmitterConfig; closed_config_ids: string[] }> {
    return apiRequest(`/api/hub/fiscal/emitter-configs/${encodeURIComponent(configId)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId }),
    }) as Promise<{ config: HubFiscalEmitterConfig; closed_config_ids: string[] }>;
  },

  markEmitterHomologationReady(clinicId: string, emitterId: string): Promise<{ emitter: HubFiscalEmitter }> {
    return apiRequest(`/api/hub/fiscal/emitters/${encodeURIComponent(emitterId)}/homologation-ready`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, homologation_ready: true }),
    }) as Promise<{ emitter: HubFiscalEmitter }>;
  },

  setUnitEmitter(clinicId: string, body: HubFiscalCreateUnitLinkRequest): Promise<HubFiscalUnitLinkResponse> {
    return apiRequest(`/api/hub/fiscal/unit-emitter-links`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<HubFiscalUnitLinkResponse>;
  },

  listDocuments(
    clinicId: string,
    filters: HubFiscalDocumentFilters = {},
    page?: { limit?: number; offset?: number },
  ): Promise<HubFiscalListDocumentsResponse> {
    return apiRequest(`/api/hub/fiscal/documents?${buildDocumentQuery(clinicId, filters, page)}`).then((raw) => {
      const r = raw as Partial<HubFiscalListDocumentsResponse>;
      return { ...r, documents: r.documents ?? [] };
    });
  },

  getDocument(clinicId: string, documentId: string): Promise<HubFiscalGetDocumentResponse> {
    return apiRequest(
      `/api/hub/fiscal/documents/${encodeURIComponent(documentId)}?${buildQuery(clinicId)}`,
    ) as Promise<HubFiscalGetDocumentResponse>;
  },

  /** Emissão live em homologação (tpAmb=2). Certificado A1 efêmero no servidor (env) — nada vem do browser. */
  issueNfseHomolog(
    clinicId: string,
    body: HubFiscalNfseHomologIssueRequest,
  ): Promise<HubFiscalNfseHomologIssueResponse> {
    return apiRequest(`/api/hub/fiscal/homologation/nfse/issue`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
      timeoutMs: 120_000,
    }) as Promise<HubFiscalNfseHomologIssueResponse>;
  },

  consultNfseHomolog(clinicId: string, unitId: string, documentId: string): Promise<HubFiscalNfseHomologActionResponse> {
    return apiRequest(`/api/hub/fiscal/homologation/nfse/${encodeURIComponent(documentId)}/consult`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, unit_id: unitId }),
      timeoutMs: 60_000,
    }) as Promise<HubFiscalNfseHomologActionResponse>;
  },

  /** Retomada (resultado não confirmado / falha intermediária): consulta antes de reenviar, mesma identidade. */
  recoverNfseHomolog(clinicId: string, unitId: string, documentId: string): Promise<HubFiscalNfseHomologActionResponse> {
    return apiRequest(`/api/hub/fiscal/homologation/nfse/${encodeURIComponent(documentId)}/recover`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, unit_id: unitId }),
      timeoutMs: 90_000,
    }) as Promise<HubFiscalNfseHomologActionResponse>;
  },

  cancelNfseHomolog(
    clinicId: string,
    unitId: string,
    documentId: string,
    body: { reason_code: HubFiscalCancelReasonCode; reason: string },
  ): Promise<HubFiscalNfseHomologActionResponse> {
    return apiRequest(`/api/hub/fiscal/homologation/nfse/${encodeURIComponent(documentId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, unit_id: unitId, ...body }),
      timeoutMs: 60_000,
    }) as Promise<HubFiscalNfseHomologActionResponse>;
  },

  /** Substituição (e105102): nova NFS-e com os dados congelados da original. */
  substituteNfseHomolog(
    clinicId: string,
    unitId: string,
    documentId: string,
    body: { request_key: string; reason_code: HubFiscalSubstitutionReasonCode; reason?: string | null },
  ): Promise<HubFiscalNfseHomologIssueResponse & { supersedes: string }> {
    return apiRequest(`/api/hub/fiscal/homologation/nfse/${encodeURIComponent(documentId)}/substitute`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, unit_id: unitId, ...body }),
      timeoutMs: 120_000,
    }) as Promise<HubFiscalNfseHomologIssueResponse & { supersedes: string }>;
  },

  /** Anexa o XML original do evento já registrado na SEFIN (cancelamento/substituição). */
  recoverNfseEvent(clinicId: string, unitId: string, documentId: string): Promise<HubFiscalNfseHomologActionResponse> {
    return apiRequest(`/api/hub/fiscal/homologation/nfse/${encodeURIComponent(documentId)}/recover-event`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, unit_id: unitId }),
      timeoutMs: 60_000,
    }) as Promise<HubFiscalNfseHomologActionResponse>;
  },

  /** Baixa XML ou DANFSe (PDF). Aceita resposta binária ou JSON com base64. */
  async downloadDocumentArtifact(
    clinicId: string,
    documentId: string,
    kind: HubFiscalArtifactKind,
  ): Promise<void> {
    const { blob, filename } = await fetchDocumentArtifactFile(clinicId, documentId, kind);
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
  },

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

  /** Simulação (sefaz-sim, nada persistido): NFS-e e NFC-e conforme o plano dos itens. */
  simulateIssue(clinicId: string, body: HubFiscalSimulateRequest): Promise<HubFiscalSimulateResponse> {
    return apiRequest(`/api/hub/fiscal/homologation/simulate`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
      timeoutMs: 90_000,
    }) as Promise<HubFiscalSimulateResponse>;
  },

  resolveCatalogTax(
    clinicId: string,
    opts: {
      emitterId: string;
      hubServiceTypeId?: string;
      hubInventoryItemId?: string;
    },
  ): Promise<HubFiscalCatalogTaxResolveResponse> {
    const qs = new URLSearchParams({
      clinic_id: clinicId,
      emitter_id: opts.emitterId,
    });
    if (opts.hubServiceTypeId) qs.set('hub_service_type_id', opts.hubServiceTypeId);
    if (opts.hubInventoryItemId) qs.set('hub_inventory_item_id', opts.hubInventoryItemId);
    return apiRequest(`/api/hub/fiscal/catalog-tax-resolve?${qs}`) as Promise<HubFiscalCatalogTaxResolveResponse>;
  },

  getTaxCoverage(clinicId: string, emitterId: string): Promise<HubFiscalTaxCoverageResponse> {
    const qs = new URLSearchParams({ clinic_id: clinicId, emitter_id: emitterId });
    return apiRequest(`/api/hub/fiscal/tax-coverage?${qs}`) as Promise<HubFiscalTaxCoverageResponse>;
  },

  upsertCatalogTaxLink(
    clinicId: string,
    body: {
      emitter_id: string;
      binding_mode: 'specific' | 'defer' | 'inherit';
      fiscal_tax_profile_id?: string | null;
      hub_service_type_id?: string | null;
      hub_inventory_item_id?: string | null;
      hub_service_group_id?: string | null;
    },
  ): Promise<{ link?: Record<string, unknown>; closed?: boolean; binding_mode?: string }> {
    return apiRequest(`/api/hub/fiscal/catalog-tax-links`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<{ link?: Record<string, unknown>; closed?: boolean; binding_mode?: string }>;
  },

  listTaxProfiles(clinicId: string, emitterId: string): Promise<{ profiles: HubFiscalTaxProfile[] }> {
    const qs = new URLSearchParams({ clinic_id: clinicId, emitter_id: emitterId });
    return apiRequest(`/api/hub/fiscal/tax-profiles?${qs}`) as Promise<{
      profiles: HubFiscalTaxProfile[];
    }>;
  },

  createTaxProfile(
    clinicId: string,
    body: {
      emitter_id: string;
      code: string;
      name: string;
      profile_kind: 'service' | 'product' | 'clinical_consumption' | 'fee';
      target_model: 'nfse' | 'nfce' | 'external_nfe55';
    },
  ): Promise<{ profile: HubFiscalTaxProfile }> {
    return apiRequest(`/api/hub/fiscal/tax-profiles`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<{ profile: HubFiscalTaxProfile }>;
  },

  listTaxProfileVersions(
    clinicId: string,
    profileId: string,
  ): Promise<{ versions: HubFiscalTaxProfileVersion[] }> {
    return apiRequest(
      `/api/hub/fiscal/tax-profiles/${encodeURIComponent(profileId)}/versions?${new URLSearchParams({ clinic_id: clinicId })}`,
    ) as Promise<{ versions: HubFiscalTaxProfileVersion[] }>;
  },

  createTaxProfileVersion(
    clinicId: string,
    profileId: string,
    body: {
      c_trib_nac?: string;
      c_trib_mun?: string;
      nbs?: string;
      ncm?: string;
      cest?: string;
      cfop?: string;
      csosn?: string;
      accountant_reference?: string;
      /** AAAA-MM-DD; vazio = vigência a partir da liberação. */
      effective_from?: string;
    },
  ): Promise<{ version: HubFiscalTaxProfileVersion }> {
    return apiRequest(`/api/hub/fiscal/tax-profiles/${encodeURIComponent(profileId)}/versions`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<{ version: HubFiscalTaxProfileVersion }>;
  },

  approveTaxProfileVersion(
    clinicId: string,
    profileId: string,
    versionId: string,
    body?: { accountant_reference?: string },
  ): Promise<{ version: HubFiscalTaxProfileVersion }> {
    return apiRequest(
      `/api/hub/fiscal/tax-profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify({ clinic_id: clinicId, ...(body ?? {}) }),
      },
    ) as Promise<{ version: HubFiscalTaxProfileVersion }>;
  },

  updateTaxProfileDraftVersion(
    clinicId: string,
    profileId: string,
    versionId: string,
    body: {
      c_trib_nac?: string | null;
      c_trib_mun?: string | null;
      nbs?: string | null;
      ncm?: string | null;
      cest?: string | null;
      cfop?: string | null;
      csosn?: string | null;
      accountant_reference?: string | null;
    },
  ): Promise<{ version: HubFiscalTaxProfileVersion }> {
    return apiRequest(
      `/api/hub/fiscal/tax-profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ clinic_id: clinicId, ...body }),
      },
    ) as Promise<{ version: HubFiscalTaxProfileVersion }>;
  },

  deleteTaxProfile(clinicId: string, profileId: string): Promise<{ deleted: true; profile_id: string }> {
    const qs = new URLSearchParams({ clinic_id: clinicId });
    return apiRequest(`/api/hub/fiscal/tax-profiles/${encodeURIComponent(profileId)}?${qs}`, {
      method: 'DELETE',
    }) as Promise<{ deleted: true; profile_id: string }>;
  },

  listTaxCatalogStatus(
    clinicId: string,
    opts: {
      emitterId: string;
      kind?: 'service' | 'product' | 'all';
      groupSlug?: string;
      outcome?: string;
      q?: string;
    },
  ): Promise<{ items: HubFiscalTaxCatalogStatusItem[] }> {
    const qs = new URLSearchParams({
      clinic_id: clinicId,
      emitter_id: opts.emitterId,
    });
    if (opts.kind) qs.set('kind', opts.kind);
    if (opts.groupSlug) qs.set('group_slug', opts.groupSlug);
    if (opts.outcome) qs.set('outcome', opts.outcome);
    if (opts.q) qs.set('q', opts.q);
    return apiRequest(`/api/hub/fiscal/tax-catalog-status?${qs}`) as Promise<{
      items: HubFiscalTaxCatalogStatusItem[];
    }>;
  },

  listCatalogTaxLinks(
    clinicId: string,
    emitterId: string,
    hubServiceGroupId?: string,
  ): Promise<{ links: Record<string, unknown>[] }> {
    const qs = new URLSearchParams({ clinic_id: clinicId, emitter_id: emitterId });
    if (hubServiceGroupId) qs.set('hub_service_group_id', hubServiceGroupId);
    return apiRequest(`/api/hub/fiscal/catalog-tax-links?${qs}`) as Promise<{
      links: Record<string, unknown>[];
    }>;
  },

  batchCatalogTaxLinks(
    clinicId: string,
    body: {
      emitter_id: string;
      fiscal_tax_profile_id: string;
      hub_service_type_ids?: string[];
      hub_inventory_item_ids?: string[];
    },
  ): Promise<{ links: Record<string, unknown>[]; count: number }> {
    return apiRequest(`/api/hub/fiscal/catalog-tax-links/batch`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<{ links: Record<string, unknown>[]; count: number }>;
  },

  /** Prévia do plano (quantos documentos, de qual modelo, e o que bloqueia cada item). */
  planDocuments(
    clinicId: string,
    body: { unit_id: string; tomador: HubFiscalTomadorInput; items: HubFiscalIssueItem[] },
  ): Promise<HubFiscalDocumentPlanResponse> {
    return apiRequest(`/api/hub/fiscal/document-plan`, {
      method: 'POST',
      body: JSON.stringify({ clinic_id: clinicId, ...body }),
    }) as Promise<HubFiscalDocumentPlanResponse>;
  },

  listEvents(clinicId: string, filters: HubFiscalDocumentFilters = {}): Promise<HubFiscalEventsResponse> {
    return apiRequest(
      `/api/hub/fiscal/events?${buildDocumentQuery(clinicId, filters)}`,
    ) as Promise<HubFiscalEventsResponse>;
  },

  listOperationalPendings(clinicId: string): Promise<HubFiscalOperationalPendingsResponse> {
    return apiRequest(
      `/api/hub/fiscal/pendings/operational?${buildQuery(clinicId)}`,
    ) as Promise<HubFiscalOperationalPendingsResponse>;
  },

  /** Baixa o ZIP com os mesmos filtros da tela (o servidor aplica escopo e filtros). */
  async downloadHomologExportZip(clinicId: string, filters: HubFiscalDocumentFilters = {}): Promise<void> {
    const token = (await getSupabase().auth.getSession()).data.session?.access_token;
    if (!token) throw new Error('Sessão expirada. Faça login novamente.');
    const url = `${getApiBaseUrl()}/api/hub/fiscal/export/homolog-zip?${buildDocumentQuery(clinicId, filters)}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || `Falha no ZIP (HTTP ${res.status}).`);
    }
    const blob = await res.blob();
    const filename =
      filenameFromDisposition(res.headers.get('content-disposition')) ??
      `hub-fiscal-homolog-${clinicId.slice(0, 8)}.zip`;
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 120_000);
  },
};
