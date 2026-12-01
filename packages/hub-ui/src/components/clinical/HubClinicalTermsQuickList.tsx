import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, FileText, Printer } from 'lucide-react';
import { usePermissions } from '@petimi/web-core';
import {
  clinicalTermDocumentPdfPath,
  clinicalTermTemplatePreviewPdfPath,
  HUB_TERM_CATEGORIES,
  HUB_TERM_CATEGORY_LABELS,
  hubClinicalTermTemplatesApi,
  hubTermCategoryLabel,
  isStandaloneTermCategory,
  termHasEmitableBody,
  type HubClinicalTermTemplate,
  type HubTermCategory,
} from '../../api/hubClinicalTermTemplatesApi';
import { openBlankPdfPreviewTab, openHubClinicalDocumentPdf } from '../../api/hubClinicalApi';
import { useAlert } from '../AlertProvider';
import {
  HubSearchableCombobox,
  type HubComboboxOption,
} from '../HubSearchableCombobox';
import { useMyStaffMember } from '../../hooks/useMyStaffMember';
import {
  HubClinicalTermIssueModal,
  type HubClinicalTermIssuePayload,
} from './HubClinicalTermIssueModal';
import {
  HubMissingStampConfirmModal,
  resolveMissingStampFlags,
} from './HubMissingStampConfirmModal';
import { HubMissingTermVarsConfirmModal } from './HubMissingTermVarsConfirmModal';
import './hub-clinical-terms-quick.css';

const CONFIG_TERMS_PATH = '/hub/configuracoes-sistema/termos-clinicos';

/** Filtro especial: categorias sugeridas pelo contexto (cirurgia, óbito, etc.). */
const FILTER_PREFERRED = '__preferred__';
/** Todas as categorias (sentinela — não pode ser '' por causa do HubSearchableCombobox). */
const FILTER_ALL = '__all__';

export type HubClinicalTermsQuickListProps = {
  clinicId: string;
  /**
   * Categorias sugeridas neste fluxo (filtro inicial).
   * Não esconde as demais — o operador pode trocar para «Todas» ou outra categoria.
   */
  categories?: HubTermCategory[];
  /**
   * Match livre para o filtro sugerido (ex.: óbito/atestado).
   * Combina com `categories` no modo «Neste fluxo».
   */
  categoryMatch?: (category: string) => boolean;
  /**
   * Só modelos sem fluxo próprio (`outro` / custom).
   * Usado no fluxo «avulso» legado.
   */
  standaloneOnly?: boolean;
  /** Rótulo do filtro preferido (default: Neste fluxo). */
  preferredFilterLabel?: string;
  /**
   * No filtro preferido/elegíveis, oculta estes modelos (já emitidos).
   * Continuam visíveis em «Todas» / por categoria.
   */
  excludeIssuedTemplateIds?: string[];
  title?: string;
  hint?: string;
  /** Quando false, oculta o bloco se não houver permissão de leitura. Default: true. */
  hideWithoutPermission?: boolean;
  /** Pet alvo da emissão. Sem pet, a lista não emite PDF. */
  petId?: string | null;
  /** Veterinário responsável (carimbo). Fallback: meu staff. */
  staffId?: string | null;
  /** Atendimento vinculado (opcional; pré-preenche e trava no modal se lockEncounter). */
  encounterId?: string | null;
  lockEncounter?: boolean;
  caseId?: string | null;
  surgeryId?: string | null;
  hospitalizationId?: string | null;
  /**
   * ISO da data/hora do óbito (registro de óbito).
   * Preenche `{data_obito}` / `{hora_obito}` na emissão.
   */
  deceasedAt?: string | null;
  /** Após emissão bem-sucedida (ex.: recarregar histórico do prontuário). */
  onIssued?: (documentId: string) => void;
};

function matchesPreferred(
  category: string,
  categories: HubTermCategory[] | undefined,
  categoryMatch: ((category: string) => boolean) | undefined,
): boolean {
  const byExact = categories?.length ? categories.includes(category) : false;
  const byMatch = categoryMatch ? categoryMatch(category) : false;
  return byExact || byMatch;
}

export const HubClinicalTermsQuickList: React.FC<HubClinicalTermsQuickListProps> = ({
  clinicId,
  categories,
  categoryMatch,
  standaloneOnly = false,
  preferredFilterLabel,
  excludeIssuedTemplateIds,
  title = 'Termos clínicos',
  hint,
  hideWithoutPermission = true,
  petId = null,
  staffId = null,
  encounterId = null,
  lockEncounter = Boolean(encounterId),
  caseId = null,
  surgeryId = null,
  hospitalizationId = null,
  deceasedAt = null,
  onIssued,
}) => {
  const { hasPermission } = usePermissions();
  const canRead = hasPermission('hub.clinic.read');
  const canWrite = hasPermission('hub.clinic.write');
  const { showError, showSuccess } = useAlert();
  const { myStaffMember, staffList } = useMyStaffMember();

  const hasPreferred = Boolean(categories?.length || categoryMatch);

  const [rows, setRows] = useState<HubClinicalTermTemplate[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [schemaHint, setSchemaHint] = useState<string | null>(null);
  const [issuingId, setIssuingId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [issueTemplate, setIssueTemplate] = useState<HubClinicalTermTemplate | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [stampConfirmOpen, setStampConfirmOpen] = useState(false);
  const [stampMissing, setStampMissing] = useState({ missingSignature: true, missingStamp: true });
  const [varsConfirmOpen, setVarsConfirmOpen] = useState(false);
  const [missingVarKeys, setMissingVarKeys] = useState<string[]>([]);
  const [checkingVars, setCheckingVars] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<string>(
    hasPreferred ? FILTER_PREFERRED : FILTER_ALL,
  );
  const pendingIssuePayloadRef = useRef<HubClinicalTermIssuePayload | null>(null);
  /** Invalida checkMissingVars / emissão em voo quando o usuário cancela. */
  const issueSessionRef = useRef(0);

  const resolvedStaffId = staffId || myStaffMember?.id || null;
  const resolvedStaff =
    staffList.find((s) => s.id === resolvedStaffId) ??
    (myStaffMember?.id === resolvedStaffId ? myStaffMember : null);

  const preferredKey = useMemo(() => {
    const cats = categories?.length ? [...categories].sort().join(',') : '';
    const issued = (excludeIssuedTemplateIds ?? []).slice().sort().join(',');
    return `${cats}|${categoryMatch ? 'match' : ''}|${standaloneOnly ? 'solo' : ''}|${preferredFilterLabel || ''}|${issued}`;
  }, [categories, categoryMatch, standaloneOnly, preferredFilterLabel, excludeIssuedTemplateIds]);

  useEffect(() => {
    setCategoryFilter(hasPreferred ? FILTER_PREFERRED : FILTER_ALL);
  }, [preferredKey, hasPreferred]);

  const load = useCallback(
    async (signal?: { cancelled: boolean }) => {
      if (!clinicId || !canRead) return;
      setLoading(true);
      setError(null);
      try {
        const res = await hubClinicalTermTemplatesApi.list(clinicId);
        if (signal?.cancelled) return;
        setRows(res.term_templates ?? []);
        setSchemaHint(res.schema_ready === false ? res.migration_hint ?? null : null);
      } catch (e: unknown) {
        if (signal?.cancelled) return;
        setRows([]);
        setError((e as Error)?.message || 'Erro ao carregar termos');
      } finally {
        if (!signal?.cancelled) setLoading(false);
      }
    },
    [clinicId, canRead],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  const activeRows = useMemo(() => {
    const active = rows.filter((r) => r.is_active);
    if (!standaloneOnly) return active;
    return active.filter((r) => isStandaloneTermCategory(r.category));
  }, [rows, standaloneOnly]);

  const issuedIdSet = useMemo(
    () => new Set((excludeIssuedTemplateIds ?? []).filter(Boolean)),
    [excludeIssuedTemplateIds],
  );

  const preferredLabel = useMemo(() => {
    if (preferredFilterLabel?.trim()) return preferredFilterLabel.trim();
    if (categories?.length === 1 && !categoryMatch) {
      return hubTermCategoryLabel(categories[0]!);
    }
    if (categories?.length && !categoryMatch) {
      return categories.map((c) => hubTermCategoryLabel(c)).join(', ');
    }
    return 'Neste fluxo';
  }, [preferredFilterLabel, categories, categoryMatch]);

  const filterOptions = useMemo((): HubComboboxOption[] => {
    const seen = new Set<string>();
    const opts: HubComboboxOption[] = [];
    if (hasPreferred) {
      opts.push({
        value: FILTER_PREFERRED,
        label: preferredFilterLabel?.trim()
          ? preferredLabel
          : `Neste fluxo (${preferredLabel})`,
      });
      seen.add(FILTER_PREFERRED);
    }
    opts.push({ value: FILTER_ALL, label: standaloneOnly ? 'Todos os avulsos' : 'Todas' });
    seen.add(FILTER_ALL);

    const extras: HubComboboxOption[] = [];
    for (const c of HUB_TERM_CATEGORIES) {
      if (standaloneOnly && !isStandaloneTermCategory(c)) continue;
      seen.add(c);
      extras.push({ value: c, label: HUB_TERM_CATEGORY_LABELS[c] });
    }
    for (const row of activeRows) {
      const cat = row.category?.trim();
      if (!cat || seen.has(cat)) continue;
      seen.add(cat);
      extras.push({ value: cat, label: hubTermCategoryLabel(cat) });
    }
    extras.sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
    return [...opts, ...extras];
  }, [activeRows, hasPreferred, preferredLabel, preferredFilterLabel, standaloneOnly]);

  const filtered = useMemo(() => {
    if (categoryFilter === FILTER_ALL) return activeRows;
    if (categoryFilter === FILTER_PREFERRED) {
      if (!hasPreferred) return activeRows;
      return activeRows.filter((r) => {
        if (!matchesPreferred(r.category, categories, categoryMatch)) return false;
        if (issuedIdSet.size > 0 && issuedIdSet.has(r.id)) return false;
        return true;
      });
    }
    return activeRows.filter((r) => r.category === categoryFilter);
  }, [activeRows, categoryFilter, hasPreferred, categories, categoryMatch, issuedIdSet]);

  const runIssue = async (row: HubClinicalTermTemplate, payload: HubClinicalTermIssuePayload) => {
    if (!petId) {
      showError('Selecione o pet para emitir o termo.');
      return;
    }
    if (!resolvedStaffId) {
      showError('Informe o veterinário responsável para emitir o termo.');
      return;
    }
    if (!termHasEmitableBody(row)) {
      showError('Este modelo ainda não tem texto. Edite em Configurações → Termos clínicos.');
      return;
    }
    if (!canWrite) {
      showError('Sem permissão para emitir termos.');
      return;
    }

    const pdfPreviewWindow = openBlankPdfPreviewTab();
    setIssuingId(row.id);
    try {
      const res = await hubClinicalTermTemplatesApi.issueDocument(row.id, {
        clinic_id: clinicId,
        pet_id: petId,
        issued_by: resolvedStaffId,
        hub_encounter_id: payload.hub_encounter_id,
        deceased_at: deceasedAt || null,
        notes: payload.notes,
        hub_case_id: payload.hub_case_id,
        hub_surgery_id: payload.hub_surgery_id,
        hub_hospitalization_id: payload.hub_hospitalization_id,
      });
      const mode = await openHubClinicalDocumentPdf(
        clinicalTermDocumentPdfPath(res.document.id, clinicId),
        `termo-${row.title.slice(0, 24)}.pdf`,
        pdfPreviewWindow,
      );
      showSuccess(
        mode === 'download'
          ? 'Termo emitido — PDF baixado (verifique Downloads)'
          : 'Termo emitido — PDF aberto',
      );
      setIssueOpen(false);
      setIssueTemplate(null);
      onIssued?.(res.document.id);
    } catch (e: unknown) {
      pdfPreviewWindow?.close();
      showError((e as Error)?.message || 'Erro ao emitir termo');
    } finally {
      setIssuingId(null);
      pendingIssuePayloadRef.current = null;
    }
  };

  const openPreview = async (row: HubClinicalTermTemplate) => {
    if (!petId) {
      showError('Selecione o pet para visualizar o termo.');
      return;
    }
    if (!resolvedStaffId) {
      showError('Informe o veterinário responsável para visualizar o termo.');
      return;
    }
    if (!termHasEmitableBody(row)) {
      showError('Este modelo ainda não tem texto. Edite em Configurações → Termos clínicos.');
      return;
    }

    const pdfPreviewWindow = openBlankPdfPreviewTab();
    setPreviewingId(row.id);
    try {
      const mode = await openHubClinicalDocumentPdf(
        clinicalTermTemplatePreviewPdfPath(row.id, {
          clinicId,
          petId,
          issuedBy: resolvedStaffId,
          hubEncounterId: encounterId,
          deceasedAt,
          hubSurgeryId: surgeryId,
          hubHospitalizationId: hospitalizationId,
        }),
        `preview-${row.title.slice(0, 24)}.pdf`,
        pdfPreviewWindow,
      );
      if (mode === 'download') {
        showSuccess('Pré-visualização baixada (não emitido — verifique Downloads)');
      }
    } catch (e: unknown) {
      pdfPreviewWindow?.close();
      showError((e as Error)?.message || 'Erro ao pré-visualizar termo');
    } finally {
      setPreviewingId(null);
    }
  };

  const abortIssueFlow = useCallback(() => {
    issueSessionRef.current += 1;
    pendingIssuePayloadRef.current = null;
    setIssuingId(null);
    setCheckingVars(false);
    setVarsConfirmOpen(false);
    setMissingVarKeys([]);
    setStampConfirmOpen(false);
    setIssueOpen(false);
    setIssueTemplate(null);
  }, []);

  const openIssueModal = (row: HubClinicalTermTemplate) => {
    if (issuingId) return;
    if (!petId) {
      showError('Selecione o pet para emitir o termo.');
      return;
    }
    if (!resolvedStaffId) {
      showError('Informe o veterinário responsável para emitir o termo.');
      return;
    }
    if (!termHasEmitableBody(row)) {
      showError('Este modelo ainda não tem texto. Edite em Configurações → Termos clínicos.');
      return;
    }
    if (!canWrite) {
      showError('Sem permissão para emitir termos.');
      return;
    }
    // Garante sessão limpa se ficou resto de confirmação/cancelamento anterior.
    abortIssueFlow();
    setIssueTemplate(row);
    setIssueOpen(true);
  };

  const continueIssueAfterGuards = (payload: HubClinicalTermIssuePayload, session: number) => {
    if (session !== issueSessionRef.current) return;
    if (!issueTemplate) return;
    const flags = resolveMissingStampFlags(resolvedStaff);
    if (flags.missingAny) {
      setStampMissing(flags);
      pendingIssuePayloadRef.current = payload;
      setStampConfirmOpen(true);
      return;
    }
    void runIssue(issueTemplate, payload);
  };

  const confirmIssueFromModal = (payload: HubClinicalTermIssuePayload) => {
    if (!issueTemplate || !petId || !resolvedStaffId) return;
    const session = ++issueSessionRef.current;
    pendingIssuePayloadRef.current = payload;
    setCheckingVars(true);
    void hubClinicalTermTemplatesApi
      .checkMissingVars(issueTemplate.id, {
        clinic_id: clinicId,
        pet_id: petId,
        issued_by: resolvedStaffId,
        hub_encounter_id: payload.hub_encounter_id,
        deceased_at: deceasedAt || null,
        hub_surgery_id: payload.hub_surgery_id,
        hub_hospitalization_id: payload.hub_hospitalization_id,
      })
      .then((res) => {
        if (session !== issueSessionRef.current) return;
        if (res.has_missing && res.missing.length > 0) {
          setMissingVarKeys(res.missing);
          setVarsConfirmOpen(true);
          return;
        }
        continueIssueAfterGuards(payload, session);
      })
      .catch((e: unknown) => {
        if (session !== issueSessionRef.current) return;
        showError((e as Error)?.message || 'Erro ao validar variáveis do termo');
        pendingIssuePayloadRef.current = null;
      })
      .finally(() => {
        if (session === issueSessionRef.current) setCheckingVars(false);
      });
  };

  if (!canRead) {
    if (hideWithoutPermission) return null;
    return (
      <div className="hub-ct-quick" role="region" aria-label={title}>
        <p className="hub-ct-quick__status">Sem permissão para ver termos clínicos.</p>
      </div>
    );
  }

  const defaultHint =
    hint ??
    'Olho: pré-visualizar sem emitir. Impressora: emitir PDF com pet/tutor e carimbo. Observação e vínculo ficam no Hub; o assinado sobe no prontuário.';

  const emptyMessage =
    categoryFilter === FILTER_PREFERRED && hasPreferred
      ? `Nenhum termo em «${preferredLabel}». Troque o filtro para ver outras categorias ou cadastre em `
      : categoryFilter !== FILTER_ALL && categoryFilter !== FILTER_PREFERRED
        ? `Nenhum termo ativo de ${hubTermCategoryLabel(categoryFilter)}. Cadastre em `
        : standaloneOnly
          ? 'Nenhum termo avulso ativo. Cadastre em '
          : 'Nenhum termo clínico ativo. Cadastre em ';

  return (
    <div className="hub-ct-quick" role="region" aria-label={title}>
      <div className="hub-ct-quick__head">
        <div className="hub-ct-quick__head-row">
          <h3 className="hub-ct-quick__title">{title}</h3>
          {!standaloneOnly || activeRows.length > 3 ? (
            <div className="hub-ct-quick__filter">
              <span className="hub-ct-quick__filter-label">Categoria</span>
              <HubSearchableCombobox
                id="hub-ct-quick-category"
                className="hub-ct-quick__filter-combo hub-combobox--clientes"
                options={filterOptions}
                value={categoryFilter}
                onChange={(v) => setCategoryFilter(v || FILTER_ALL)}
                allowCreate={false}
                clearable={false}
                placeholder="Categoria"
                searchPlaceholder="Buscar categoria…"
                ariaLabel="Filtrar termos por categoria"
              />
            </div>
          ) : null}
        </div>
        <p className="hub-ct-quick__hint">{defaultHint}</p>
      </div>

      {schemaHint ? (
        <p className="hub-ct-quick__status" role="status">
          {schemaHint}
        </p>
      ) : loading && activeRows.length === 0 ? (
        <p className="hub-ct-quick__status">Carregando termos…</p>
      ) : error ? (
        <p className="hub-ct-quick__status" role="alert">
          {error}
        </p>
      ) : filtered.length === 0 ? (
        <p className="hub-ct-quick__empty">
          {emptyMessage}
          <Link to={CONFIG_TERMS_PATH}>Configurações → Termos clínicos</Link>.
        </p>
      ) : (
        <ul className="hub-ct-quick__list">
          {filtered.map((row) => {
            const canEmit = termHasEmitableBody(row);
            const busy = issuingId === row.id || previewingId === row.id;
            const canPreview = canEmit && Boolean(petId) && Boolean(resolvedStaffId) && canRead;
            return (
              <li key={row.id} className="hub-ct-quick__item">
                <div className="hub-ct-quick__item-main">
                  <FileText size={16} strokeWidth={2} className="hub-ct-quick__item-icon" aria-hidden />
                  <div className="hub-ct-quick__item-text">
                    <span className="hub-ct-quick__item-title">{row.title}</span>
                    <span className="hub-ct-quick__item-meta">
                      {hubTermCategoryLabel(row.category)}
                      {!canEmit
                        ? ' · sem texto (edite em Configurações)'
                        : !petId
                          ? ' · selecione o pet para emitir'
                          : !resolvedStaffId
                            ? ' · informe o veterinário'
                            : ''}
                    </span>
                  </div>
                </div>
                <div className="hub-ct-quick__actions">
                  <button
                    type="button"
                    className="hub-ct-quick__icon-btn"
                    title={
                      canPreview
                        ? 'Visualizar sem emitir'
                        : !canEmit
                          ? 'Texto do termo ausente'
                          : !petId
                            ? 'Selecione o pet para visualizar'
                            : 'Informe o veterinário para visualizar'
                    }
                    aria-label={`Visualizar ${row.title}`}
                    disabled={!canPreview || busy}
                    onClick={() => void openPreview(row)}
                  >
                    <Eye size={16} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    className="hub-ct-quick__icon-btn"
                    title={canEmit ? 'Emitir PDF' : 'Texto do termo ausente'}
                    aria-label={`Emitir ${row.title}`}
                    disabled={!canEmit || !petId || !resolvedStaffId || !canWrite || busy}
                    onClick={() => openIssueModal(row)}
                  >
                    <Printer size={16} strokeWidth={2} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <HubClinicalTermIssueModal
        open={issueOpen && !varsConfirmOpen && !stampConfirmOpen}
        template={issueTemplate}
        clinicId={clinicId}
        petId={petId || ''}
        lockedEncounterId={lockEncounter ? encounterId : null}
        lockedCaseId={caseId}
        lockedSurgeryId={surgeryId}
        lockedHospitalizationId={hospitalizationId}
        submitting={Boolean(issuingId) || checkingVars}
        onClose={() => {
          if (issuingId) return;
          abortIssueFlow();
        }}
        onConfirm={confirmIssueFromModal}
      />

      <HubMissingTermVarsConfirmModal
        open={varsConfirmOpen}
        missingKeys={missingVarKeys}
        onCancel={abortIssueFlow}
        onConfirm={() => {
          const session = issueSessionRef.current;
          setVarsConfirmOpen(false);
          setMissingVarKeys([]);
          const payload = pendingIssuePayloadRef.current;
          if (payload) continueIssueAfterGuards(payload, session);
        }}
      />

      <HubMissingStampConfirmModal
        open={stampConfirmOpen}
        missingSignature={stampMissing.missingSignature}
        missingStamp={stampMissing.missingStamp}
        veterinarianName={resolvedStaff?.full_name}
        onCancel={abortIssueFlow}
        onConfirm={() => {
          setStampConfirmOpen(false);
          const payload = pendingIssuePayloadRef.current;
          pendingIssuePayloadRef.current = null;
          if (issueTemplate && payload) void runIssue(issueTemplate, payload);
        }}
      />
    </div>
  );
};

export default HubClinicalTermsQuickList;
