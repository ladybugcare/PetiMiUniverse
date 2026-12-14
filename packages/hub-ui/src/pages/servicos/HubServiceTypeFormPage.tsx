import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, CheckCircle2, Layers, ListChecks, Puzzle, Receipt } from 'lucide-react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { getStoredClinicId, useAuth, usePermissions, type AppRole } from '@petimi/web-core';
import { hubServiceGroupsApi, type HubServiceGroupRow } from '../../api/hubServiceGroupsApi';
import { hubServiceTypesApi, type HubServiceType } from '../../api/hubServiceTypesApi';
import { hubResourcesApi } from '../../api/hubResourcesApi';
import { ServiceResourceKindsSection } from './ServiceResourceKindsSection';
import { HubSearchableCombobox } from '../../components/HubSearchableCombobox';
import { ServicePricingMatrixEditor } from '../../components/ServicePricingMatrixEditor';
import { useAlert } from '../../components/AlertProvider';
import { HubLoading } from '../../components/HubLoading';
import { HubCheckbox } from '../../components/HubCheckbox';
import { HubCancelButton } from '../../components/HubCancelButton';
import { redirectAwayFromHub } from '../../utils/redirectAwayFromHub';
import {
  computeReferenceFromMatrix,
  serviceTypeUsesPricingMatrix,
  supportsPricingMatrixGroup,
  validatePricingMatrixClient,
} from '../../utils/hubServiceTypesPricingMatrix';
import {
  hexToSoftFill,
  normalizeServiceGroupInput,
  resolveServiceAccentColor,
  serviceGroupLabel,
  slugifyServiceNameToCode,
} from '../../utils/serviceTypeSlug';
import {
  CUSTOM_GROUP_HINT,
  DESC_MAX,
  SERVICE_NAME_MAX,
  SERVICE_GROUP_HINTS,
  applySvcGroupChange,
  changeDurationUnit,
  emptyForm,
  formatMoneyCurrencyBrl,
  formatMoneyNumberBrl,
  fromRow,
  groupComboOptionsFromGroups,
  marginOverSalePct,
  parseDurationInputToMinutes,
  parseMoneyInput,
  pricingCategoryOptionsForAddon,
  pricingCategoryOptionsForGroup,
  setPricingCategory,
  suggestedDuplicateServiceName,
  type FormState,
  type PricingCategoryKind,
} from './serviceTypeFormUtils';
import '../clientes/clientes.css';
import '../pets/pets-page.css';
import ServiceAddonAvailabilityPanel, {
  buildAddonAvailabilitySnapshot,
  type AddonAvailabilitySnapshot,
} from './ServiceAddonAvailabilityPanel';
import { hubServiceAddonsApi, type AddonAvailabilityItem } from '../../api/hubServiceAddonsApi';
import AddonGroupDeploymentsPanel from './AddonGroupDeploymentsPanel';
import type { HubServiceCatalog } from '../HubServiceTypesPage';
import HubFiscalCatalogBindingBlock from '../fiscal/HubFiscalCatalogBindingBlock';
import './servicos-page.css';

const SERVICE_STEPS = ['Informações gerais', 'Precificação', 'Fiscal', 'Adicionais', 'Revisão'] as const;
const ADDON_STEPS = ['Informações gerais', 'Precificação', 'Revisão'] as const;

function looksLikeUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

type HubServiceTypeFormPageProps = {
  catalog?: HubServiceCatalog;
};

const HubServiceTypeFormPage: React.FC<HubServiceTypeFormPageProps> = ({ catalog = 'services' }) => {
  const isAddon = catalog === 'addons';
  const basePath = isAddon ? '/hub/servicos/adicionais' : '/hub/servicos/servicos';
  const entityLabel = isAddon ? 'adicional' : 'serviço';
  const navigate = useNavigate();
  const { id } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const duplicateSourceId = useMemo(() => {
    const raw = searchParams.get('duplicar')?.trim();
    if (!raw || !looksLikeUuid(raw)) return null;
    return raw;
  }, [searchParams]);
  const isEdit = Boolean(id);
  const isDuplicateFlow = !isEdit && duplicateSourceId != null;
  const { showError, showSuccess } = useAlert();
  const { user, role: authRole } = useAuth();
  const { loading: permLoading, hasPermission } = usePermissions();
  const clinicId = getStoredClinicId();
  const canWrite = hasPermission('hub.service_types.write');

  const [activeStep, setActiveStep] = useState(0);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [serviceGroups, setServiceGroups] = useState<HubServiceGroupRow[]>([]);
  const [editingRow, setEditingRow] = useState<HubServiceType | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [addonSnapshot, setAddonSnapshot] = useState<AddonAvailabilitySnapshot | null>(null);
  const [draftAddonItems, setDraftAddonItems] = useState<AddonAvailabilityItem[]>([]);
  const [resourceKindMode, setResourceKindMode] = useState<'inherit' | 'custom'>('inherit');
  const [resourceKindIds, setResourceKindIds] = useState<string[]>([]);

  const steps = isAddon ? ADDON_STEPS : SERVICE_STEPS;
  const reviewStepIndex = steps.length - 1;
  const pricingStepIndex = 1;
  const fiscalStepIndex = isAddon ? -1 : 2;
  const addonsStepIndex = isAddon ? -1 : 3;

  const accessAllowed = hasPermission('hub.service_types.write');

  const load = useCallback(async () => {
    if (!clinicId) return;
    setLoading(true);
    try {
      const needServiceList = isEdit || isDuplicateFlow;
      const [groupsRes, typesRes] = await Promise.all([
        hubServiceGroupsApi.list(clinicId, true).catch(() => ({ service_groups: [] as HubServiceGroupRow[] })),
        needServiceList
          ? hubServiceTypesApi.list(clinicId, true, true, isAddon)
          : Promise.resolve({ service_types: [] as HubServiceType[] }),
      ]);
      setServiceGroups(groupsRes.service_groups || []);
      if (isEdit && id) {
        const row = (typesRes.service_types || []).find((x) => x.id === id) ?? null;
        if (!row) {
          showError(`${isAddon ? 'Adicional' : 'Serviço'} não encontrado.`);
          navigate(basePath, { replace: true });
          return;
        }
        setEditingRow(row);
        setForm(fromRow(row));
      } else if (isDuplicateFlow && duplicateSourceId) {
        const row = (typesRes.service_types || []).find((x) => x.id === duplicateSourceId) ?? null;
        setEditingRow(null);
        if (!row) {
          showError('Serviço a duplicar não foi encontrado.');
          setForm(emptyForm());
        } else {
          const base = fromRow(row);
          setForm({
            ...base,
            name: suggestedDuplicateServiceName(row.name),
            code_locked: false,
          });
        }
      } else {
        setEditingRow(null);
        setForm(emptyForm());
      }
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar serviço');
    } finally {
      setLoading(false);
    }
  }, [clinicId, id, isEdit, isDuplicateFlow, duplicateSourceId, navigate, showError, isAddon, basePath]);

  useEffect(() => {
    if (permLoading) return;
    if (!accessAllowed) redirectAwayFromHub(authRole as AppRole);
  }, [permLoading, accessAllowed, authRole]);

  useEffect(() => {
    if (!clinicId || !accessAllowed) return;
    void load();
  }, [clinicId, accessAllowed, load]);

  useEffect(() => {
    if (!clinicId || !isEdit || !id || isAddon) return;
    let cancelled = false;
    void hubResourcesApi
      .getServiceTypeKinds(id, clinicId)
      .then((res) => {
        if (cancelled) return;
        setResourceKindMode(res.inherit ? 'inherit' : 'custom');
        setResourceKindIds(res.resource_kind_ids ?? []);
      })
      .catch(() => {
        if (!cancelled) {
          setResourceKindMode('inherit');
          setResourceKindIds([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, isEdit, id, isAddon]);

  useEffect(() => {
    if (isAddon || !isEdit || !id || !clinicId || activeStep !== reviewStepIndex) return;
    if (addonSnapshot !== null) return;
    let cancelled = false;
    hubServiceAddonsApi
      .getAddonAvailability(id, clinicId)
      .then((res) => {
        if (cancelled) return;
        const list = res.addons ?? [];
        const items = res.items ?? [];
        setAddonSnapshot(list.length === 0 ? null : buildAddonAvailabilitySnapshot(list, items));
      })
      .catch(() => {
        if (!cancelled) setAddonSnapshot(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeStep, reviewStepIndex, isAddon, isEdit, id, clinicId, addonSnapshot]);

  const groupComboOptions = useMemo(() => groupComboOptionsFromGroups(serviceGroups), [serviceGroups]);
  const groupColorBySlug = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of serviceGroups) if (g.slug && g.color) m.set(g.slug, g.color);
    return m;
  }, [serviceGroups]);
  const accent = useMemo(() => {
    const slug = (form.service_group || 'outros').trim();
    const fromGroup = groupColorBySlug.get(slug);
    return fromGroup && /^#[0-9A-Fa-f]{6}$/.test(fromGroup) ? fromGroup : resolveServiceAccentColor(null, slug);
  }, [form.service_group, groupColorBySlug]);
  const codePreview = slugifyServiceNameToCode(form.name);

  const serviceGroupId = useMemo(() => {
    const slug = form.service_group?.trim();
    if (!slug) return null;
    return serviceGroups.find((g) => g.slug === slug)?.id ?? null;
  }, [form.service_group, serviceGroups]);

  const pricingOptions = useMemo(
    () => (isAddon ? pricingCategoryOptionsForAddon() : pricingCategoryOptionsForGroup(form.service_group)),
    [form.service_group, isAddon]
  );
  const activePricingKind: PricingCategoryKind = form.pricing_mode === 'simple' ? 'simple' : (form.pricing_matrix?.kind as PricingCategoryKind) || 'simple';

  const parseDurationForPayload = (): number | null =>
    parseDurationInputToMinutes(form.default_duration_minutes, form.duration_input_unit);

  const durationSummaryLabel = useMemo(() => {
    if (!form.default_duration_minutes.trim()) return '—';
    const m = parseDurationInputToMinutes(form.default_duration_minutes, form.duration_input_unit);
    if (m == null) return 'Inválida';
    return `${m} min`;
  }, [form.default_duration_minutes, form.duration_input_unit]);

  const pricingKindLabel = useMemo(() => {
    const opt = pricingOptions.find((o) => o.kind === activePricingKind);
    return opt?.label ?? (form.pricing_mode === 'matrix' ? 'Por categorias' : 'Preço único');
  }, [pricingOptions, activePricingKind, form.pricing_mode]);

  const StepIcon = useMemo(() => {
    if (activeStep === 0) return Layers;
    if (activeStep === pricingStepIndex) return Receipt;
    if (!isAddon && activeStep === fiscalStepIndex) return Receipt;
    if (!isAddon && activeStep === addonsStepIndex) return Puzzle;
    return ListChecks;
  }, [activeStep, isAddon, addonsStepIndex, pricingStepIndex, fiscalStepIndex]);

  const pricingPreview = useMemo(() => {
    if (form.pricing_mode === 'matrix' && form.pricing_matrix) {
      const err = validatePricingMatrixClient(form.service_group, form.pricing_matrix);
      if (err) return null;
      const ref = computeReferenceFromMatrix(form.pricing_matrix);
      const m = marginOverSalePct(ref.cost, ref.sale);
      const marginStr =
        m != null ? `${m.toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 0 })} %` : '—';
      return `Referência: lucro ${formatMoneyCurrencyBrl(ref.sale - ref.cost)} · margem ${marginStr}`;
    }
    const cost = parseMoneyInput(form.cost_amount);
    const sale = parseMoneyInput(form.sale_amount);
    if (cost == null || sale == null) return null;
    const m = marginOverSalePct(cost, sale);
    const marginStr =
      m != null ? `${m.toLocaleString('pt-BR', { maximumFractionDigits: 1, minimumFractionDigits: 0 })} %` : '—';
    return `Lucro: ${formatMoneyCurrencyBrl(sale - cost)} · margem ${marginStr}`;
  }, [form]);

  const validateStep = (step: number): string | null => {
    if (step === 0) {
      if (!form.service_group) return 'Selecione o grupo.';
      if (!form.name.trim()) return `Indique o nome do ${entityLabel}.`;
      if (isAddon) {
        const dur = parseDurationForPayload();
        if (dur == null || dur < 1) return 'Adicionais exigem duração padrão (≥ 1 minuto).';
      } else if (form.default_duration_minutes.trim() && parseDurationForPayload() == null) {
        return 'Duração inválida: em minutos use um inteiro ≥ 1; em horas use um valor > 0 (ex.: 1,5). Ou deixe vazio.';
      }
      if (
        !isAddon &&
        form.service_group === 'clinica' &&
        !form.list_in_encounter_services &&
        !form.is_encounter_application
      ) {
        return 'Marque pelo menos um destino: Serviços realizados e/ou taxa de Medicação.';
      }
    }
    if (step === pricingStepIndex) {
      if (form.pricing_mode === 'matrix' && form.pricing_matrix) {
        return validatePricingMatrixClient(form.service_group, form.pricing_matrix);
      }
      if (parseMoneyInput(form.cost_amount) == null) return 'Indique o valor de custo.';
      if (parseMoneyInput(form.sale_amount) == null) return 'Indique o valor de venda.';
      if (form.price_mode === 'variable') {
        const min = form.price_min.trim() ? parseMoneyInput(form.price_min) : null;
        const max = form.price_max.trim() ? parseMoneyInput(form.price_max) : null;
        if (form.price_min.trim() && min == null) return 'Faixa mínima inválida.';
        if (form.price_max.trim() && max == null) return 'Faixa máxima inválida.';
        if (min != null && max != null && min > max) {
          return 'A faixa mínima não pode ser maior que a máxima.';
        }
      }
    }
    return null;
  };

  const goNext = () => {
    const err = validateStep(activeStep);
    if (err) {
      showError(err);
      return;
    }
    setActiveStep((s) => Math.min(s + 1, steps.length - 1));
  };

  const buildPayload = () => {
    const dur = parseDurationForPayload();
    let costVal = parseMoneyInput(form.cost_amount);
    let saleVal = parseMoneyInput(form.sale_amount);
    let pricingMatrixPayload = null as FormState['pricing_matrix'];
    const useMatrix =
      form.pricing_mode === 'matrix' &&
      form.pricing_matrix != null &&
      serviceTypeUsesPricingMatrix(form.service_group, form.pricing_matrix);
    if (useMatrix && form.pricing_matrix) {
      const ref = computeReferenceFromMatrix(form.pricing_matrix);
      costVal = ref.cost;
      saleVal = ref.sale;
      pricingMatrixPayload = form.pricing_matrix;
    }
    if (costVal == null || saleVal == null) throw new Error('Valores de custo e venda são obrigatórios.');
    return {
      clinic_id: clinicId!,
      name: form.name.trim(),
      service_group: form.service_group,
      cost_amount: costVal,
      sale_amount: saleVal,
      pricing_matrix: pricingMatrixPayload,
      pickup_price_scope:
        form.service_group === 'leva_traz' ? form.pickup_price_scope : 'round_trip',
      default_duration_minutes: dur,
      description: form.description.trim() || null,
      allow_scheduling: isAddon
        ? false
        : form.is_encounter_application && !form.list_in_encounter_services
          ? false
          : form.allow_scheduling,
      internal_notes: form.internal_notes.trim() || null,
      is_addon: isAddon,
      is_encounter_application: isAddon || form.service_group !== 'clinica' ? false : form.is_encounter_application,
      list_in_encounter_services:
        isAddon || form.service_group !== 'clinica' ? true : form.list_in_encounter_services,
      price_mode: form.price_mode,
      price_min:
        form.price_mode === 'variable' ? parseMoneyInput(form.price_min) : null,
      price_max:
        form.price_mode === 'variable' ? parseMoneyInput(form.price_max) : null,
      checklist_items:
        !isAddon && form.service_group === 'banho_tosa'
          ? form.checklist_mode === 'custom'
            ? form.checklist_items
                .map((item) => ({
                  // Omitir key vazia — Zod exige slug ou ausência; backend slugifica o label.
                  key: item.key.trim() || undefined,
                  label: item.label.trim(),
                  default_checked: Boolean(item.default_checked),
                }))
                .filter((item) => item.label)
            : null
          : undefined,
    };
  };

  const handleSave = async () => {
    const err = validateStep(0) || validateStep(pricingStepIndex);
    if (err) {
      showError(err);
      return;
    }
    if (!clinicId || !canWrite) return;
    const persistResourceKinds = async (serviceId: string) => {
      if (isAddon || form.service_group === 'leva_traz') return;
      await hubResourcesApi.putServiceTypeKinds(serviceId, {
        clinic_id: clinicId,
        resource_kind_ids: resourceKindMode === 'custom' ? resourceKindIds : [],
      });
    };
    setSaving(true);
    try {
      const payload = buildPayload();
      if (isEdit && id) {
        await persistResourceKinds(id);
        const updated = await hubServiceTypesApi.update(id, { ...payload, code_locked: form.code_locked });
        const sync = updated.special_prices_sync;
        if (sync && (sync.reviewed > 0 || sync.auto_adjusted > 0)) {
          const parts: string[] = [];
          if (sync.auto_adjusted > 0) {
            parts.push(`${sync.auto_adjusted} preço(s) especial(is) reajustado(s) automaticamente`);
          }
          if (sync.reviewed > 0) {
            parts.push(
              `${sync.reviewed} preço(s) especial(is) marcados para revisão (catálogo mudou — não sobem sozinhos)`
            );
          }
          showSuccess(parts.join('. ') + '.');
        } else {
          showSuccess(isAddon ? 'Adicional atualizado' : 'Serviço atualizado');
        }
      } else {
        const created = await hubServiceTypesApi.create(payload);
        const newId = created.service_type?.id;
        if (newId) await persistResourceKinds(newId);
        if (!isAddon && newId && draftAddonItems.length > 0) {
          await hubServiceAddonsApi.putAddonAvailability(newId, {
            clinic_id: clinicId,
            items: draftAddonItems,
          });
        }
        showSuccess(isAddon ? 'Adicional criado' : 'Serviço criado');
      }
      navigate(basePath);
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao salvar');
    } finally {
      setSaving(false);
    }
  };

  if (!user) return <Navigate to="/login" replace />;
  if (!permLoading && !clinicId) return <Navigate to={basePath} replace />;
  if (permLoading || !accessAllowed || loading) {
    return (
      <div className="hub-clientes hub-servicos-page hub-pets-page" style={{ padding: 24 }}>
        <HubLoading variant="block" label="Carregando serviço…" />
      </div>
    );
  }
  if (!canWrite) return <Navigate to={basePath} replace />;

  return (
    <div className="hub-clientes hub-servicos-page hub-pets-page pet-wizard hub-service-type-form-page">
      <div className="pet-wizard__stepper">
        {steps.map((label, idx) => (
          <button
            key={label}
            type="button"
            className={`pet-wizard__step ${activeStep === idx ? 'pet-wizard__step--active' : ''}`}
            onClick={() => setActiveStep(idx)}
          >
            <span className="pet-wizard__step-index">{idx + 1}</span>
            <span className="pet-wizard__step-label">{label}</span>
          </button>
        ))}
      </div>

      <div className="pet-wizard__middle">
        <div className="pet-wizard__grid">
          <main className="pet-wizard__main">
            <section className="pet-wizard__step-card">
              <div className="pet-wizard__block-head">
                <span className="pet-wizard__block-head-icon pet-wizard__block-head-icon--brand" aria-hidden>
                  <StepIcon size={22} />
                </span>
                <div>
                  <h2 className="pet-wizard__block-title">
                    {isEdit
                      ? `Editar ${entityLabel}`
                      : isDuplicateFlow
                        ? `Duplicar ${entityLabel}`
                        : `Novo ${entityLabel}`}
                  </h2>
                  <p className="pet-wizard__block-sub">
                    {isDuplicateFlow && activeStep === 0
                      ? 'Valores copiados do serviço original — altere o nome e o que precisar antes de salvar.'
                      : steps[activeStep]}
                  </p>
                </div>
              </div>

              {activeStep === 0 ? (
                <div className="pet-wizard__fields">
                  <div>
                    <label className="pet-wizard__label">Grupo *</label>
                    <HubSearchableCombobox
                      id="service-type-group"
                      className="pet-wizard__combobox"
                      options={groupComboOptions}
                      value={form.service_group}
                      onChange={(raw) => setForm((f) => applySvcGroupChange(f, normalizeServiceGroupInput(raw)))}
                      placeholder="Selecionar grupo"
                      searchPlaceholder="Buscar grupo…"
                      clearable={false}
                      allowCreate
                      createEntityLabel="grupo"
                    />
                    <p className="hub-servicos__margin-info">{SERVICE_GROUP_HINTS[form.service_group] ?? CUSTOM_GROUP_HINT}</p>
                  </div>
                  <div>
                    <label className="pet-wizard__label">Nome do {entityLabel} *</label>
                    <input
                      className="pet-wizard__input"
                      maxLength={SERVICE_NAME_MAX}
                      value={form.name}
                      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label className="pet-wizard__label">Código</label>
                    <div className="hub-servicos__code-box">{isEdit && editingRow ? editingRow.code : codePreview || '…'}</div>
                  </div>
                  <div className="pet-wizard__field--full hub-service-type-form-page__duration-block">
                    <div className="hub-service-type-form-page__duration-head">
                      <label className="pet-wizard__label" htmlFor="svc-duration-value" style={{ marginBottom: 0 }}>
                        Duração padrão{isAddon ? ' *' : ' (opcional)'}
                      </label>
                      <div className="hub-servicos__seg" role="group" aria-label="Unidade da duração">
                        <button
                          type="button"
                          className={form.duration_input_unit === 'min' ? 'hub-servicos__seg--active' : ''}
                          onClick={() => setForm((f) => changeDurationUnit(f, 'min'))}
                        >
                          Minutos
                        </button>
                        <button
                          type="button"
                          className={form.duration_input_unit === 'h' ? 'hub-servicos__seg--active' : ''}
                          onClick={() => setForm((f) => changeDurationUnit(f, 'h'))}
                        >
                          Horas
                        </button>
                      </div>
                    </div>
                    <input
                      id="svc-duration-value"
                      className="pet-wizard__input"
                      type={form.duration_input_unit === 'h' ? 'text' : 'number'}
                      min={form.duration_input_unit === 'min' ? 1 : undefined}
                      step={form.duration_input_unit === 'min' ? 1 : undefined}
                      inputMode={form.duration_input_unit === 'h' ? 'decimal' : 'numeric'}
                      value={form.default_duration_minutes}
                      onChange={(e) => setForm((f) => ({ ...f, default_duration_minutes: e.target.value }))}
                      placeholder={form.duration_input_unit === 'h' ? 'Ex.: 1 ou 1,5' : 'Ex.: 60'}
                    />
                    <p className="hub-servicos__margin-info" style={{ marginTop: 6 }}>
                      Na agenda o valor é guardado sempre em <strong>minutos inteiros</strong> (as horas são convertidas ao gravar).
                    </p>
                  </div>
                  {!isAddon ? (
                    <div className="pet-wizard__field--full">
                      <span className="pet-wizard__label">Permite agendamento?</span>
                      <div className="hub-servicos__seg" role="group">
                        <button type="button" className={form.allow_scheduling ? 'hub-servicos__seg--active' : ''} onClick={() => setForm((f) => ({ ...f, allow_scheduling: true }))}>Sim</button>
                        <button type="button" className={!form.allow_scheduling ? 'hub-servicos__seg--active' : ''} onClick={() => setForm((f) => ({ ...f, allow_scheduling: false }))}>Não</button>
                      </div>
                    </div>
                  ) : (
                    <p className="hub-servicos__margin-info pet-wizard__field--full">
                      Adicionais não são agendáveis sozinhos; entram na marcação como opções do serviço principal.
                    </p>
                  )}
                  {!isAddon && form.service_group === 'clinica' ? (
                    <div className="pet-wizard__field--full">
                      <span className="pet-wizard__label">Onde este serviço aparece</span>
                      <HubCheckbox
                        className="hub-servicos__check-row"
                        checked={form.list_in_encounter_services}
                        onChange={(list_in_encounter_services) =>
                          setForm((f) => ({
                            ...f,
                            list_in_encounter_services,
                          }))
                        }
                      >
                        Serviços realizados (consulta / comanda)
                      </HubCheckbox>
                      <HubCheckbox
                        className="hub-servicos__check-row"
                        checked={form.is_encounter_application}
                        onChange={(is_encounter_application) =>
                          setForm((f) => {
                            const next = { ...f, is_encounter_application };
                            if (is_encounter_application && !f.list_in_encounter_services) {
                              next.allow_scheduling = false;
                            }
                            return next;
                          })
                        }
                      >
                        Taxa de Medicação (IM / IV / SC)
                      </HubCheckbox>
                      <p className="hub-servicos__margin-info" style={{ marginTop: 6 }}>
                        Pode marcar os dois. Vacina cobrável costuma ir só em Serviços realizados; taxa de aplicação de
                        medicamento só em Medicação — ou ambos, se fizer sentido na clínica.
                      </p>
                      {!form.list_in_encounter_services && !form.is_encounter_application ? (
                        <p className="hub-servicos__margin-info" style={{ marginTop: 6, color: 'var(--hub-danger, #b91c1c)' }}>
                          Marque pelo menos um destino.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {!isAddon && form.service_group === 'banho_tosa' ? (
                    <div className="pet-wizard__field--full">
                      <span className="pet-wizard__label">Checklist operacional</span>
                      <p className="hub-servicos__margin-info" style={{ marginTop: 0, marginBottom: 8 }}>
                        Por padrão usa o checklist do grupo (Configurações → Checklists). Personalize só
                        neste serviço se Banho e Tosa precisarem de itens diferentes.
                      </p>
                      <div className="hub-servicos__seg" role="group" aria-label="Modo do checklist">
                        <button
                          type="button"
                          className={form.checklist_mode === 'inherit' ? 'hub-servicos__seg--active' : ''}
                          onClick={() => setForm((f) => ({ ...f, checklist_mode: 'inherit' }))}
                        >
                          Usar padrão do grupo
                        </button>
                        <button
                          type="button"
                          className={form.checklist_mode === 'custom' ? 'hub-servicos__seg--active' : ''}
                          onClick={() =>
                            setForm((f) => ({
                              ...f,
                              checklist_mode: 'custom',
                              checklist_items:
                                f.checklist_items.length > 0
                                  ? f.checklist_items
                                  : [{ draftKey: `new_${Date.now()}`, key: '', label: '', default_checked: false }],
                            }))
                          }
                        >
                          Personalizar neste serviço
                        </button>
                      </div>
                      {form.checklist_mode === 'custom' ? (
                        <div style={{ marginTop: 12, display: 'grid', gap: 8 }}>
                          {form.checklist_items.map((item, index) => (
                            <div
                              key={item.draftKey}
                              style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}
                            >
                              <input
                                className="pet-wizard__input"
                                style={{ flex: '1 1 220px' }}
                                value={item.label}
                                placeholder="Ex.: Unhas cortadas"
                                onChange={(e) =>
                                  setForm((f) => ({
                                    ...f,
                                    checklist_items: f.checklist_items.map((row, i) =>
                                      i === index ? { ...row, label: e.target.value } : row,
                                    ),
                                  }))
                                }
                              />
                              <button
                                type="button"
                                className="hub-cancel-btn"
                                onClick={() =>
                                  setForm((f) => ({
                                    ...f,
                                    checklist_items: f.checklist_items.filter((_, i) => i !== index),
                                  }))
                                }
                              >
                                Remover
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            className="hub-servicos__seg--active"
                            style={{ justifySelf: 'start', padding: '6px 12px', borderRadius: 8, border: 'none' }}
                            onClick={() =>
                              setForm((f) => ({
                                ...f,
                                checklist_items: [
                                  ...f.checklist_items,
                                  {
                                    draftKey: `new_${Date.now()}`,
                                    key: '',
                                    label: '',
                                    default_checked: false,
                                  },
                                ],
                              }))
                            }
                          >
                            + Item
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {!isAddon && clinicId ? (
                    <ServiceResourceKindsSection
                      clinicId={clinicId}
                      serviceGroup={form.service_group}
                      mode={resourceKindMode}
                      selectedIds={resourceKindIds}
                      onModeChange={setResourceKindMode}
                      onSelectedChange={setResourceKindIds}
                    />
                  ) : null}
                  <div className="pet-wizard__field--full">
                    <label className="pet-wizard__label">Descrição</label>
                    <textarea
                      className="pet-wizard__textarea"
                      value={form.description}
                      maxLength={DESC_MAX}
                      onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                      rows={4}
                    />
                    <div className="hub-servicos__char-count">{form.description.length}/{DESC_MAX}</div>
                  </div>
                </div>
              ) : null}

              {activeStep === pricingStepIndex ? (
                <div className="pet-wizard__fields">
                  <div className="pet-wizard__field--full">
                    <span className="pet-wizard__label">Modelo de preço</span>
                    <div className="hub-servicos__seg hub-servicos__seg--wrap" role="group">
                      {pricingOptions.map((opt) => (
                        <button
                          key={opt.kind}
                          type="button"
                          className={activePricingKind === opt.kind ? 'hub-servicos__seg--active' : ''}
                          onClick={() => setForm((f) => setPricingCategory(f, opt.kind))}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {form.pricing_mode === 'matrix' && form.pricing_matrix ? (
                    <div className="pet-wizard__field--full">
                      <ServicePricingMatrixEditor
                        serviceGroup={form.service_group}
                        matrix={form.pricing_matrix}
                        formatMoneyNumber={formatMoneyNumberBrl}
                        parseMoney={parseMoneyInput}
                        onChange={(next) =>
                          setForm((f) => {
                            const ref = computeReferenceFromMatrix(next);
                            return { ...f, pricing_matrix: next, cost_amount: formatMoneyNumberBrl(ref.cost), sale_amount: formatMoneyNumberBrl(ref.sale) };
                          })
                        }
                      />
                    </div>
                  ) : (
                    <>
                      <div>
                        <label className="pet-wizard__label">Valor de custo *</label>
                        <input className="pet-wizard__input" value={form.cost_amount} onChange={(e) => setForm((f) => ({ ...f, cost_amount: e.target.value }))} placeholder="0,00" />
                      </div>
                      <div>
                        <label className="pet-wizard__label">Valor de venda *</label>
                        <input className="pet-wizard__input" value={form.sale_amount} onChange={(e) => setForm((f) => ({ ...f, sale_amount: e.target.value }))} placeholder="0,00" />
                      </div>
                    </>
                  )}
                  <div className="pet-wizard__field--full">
                    <span className="pet-wizard__label">Permite alterar o preço durante a venda?</span>
                    <div className="hub-servicos__seg" role="group" aria-label="Modo de preço">
                      <button
                        type="button"
                        className={form.price_mode === 'fixed' ? 'hub-servicos__seg--active' : ''}
                        onClick={() =>
                          setForm((f) => ({ ...f, price_mode: 'fixed', price_min: '', price_max: '' }))
                        }
                      >
                        Não — valor fixo
                      </button>
                      <button
                        type="button"
                        className={form.price_mode === 'variable' ? 'hub-servicos__seg--active' : ''}
                        onClick={() => setForm((f) => ({ ...f, price_mode: 'variable' }))}
                      >
                        Sim — variável na hora
                      </button>
                    </div>
                    <p className="hub-servicos__margin-info" style={{ marginTop: 8 }}>
                      Útil em cirurgias e procedimentos cujo valor muda com complexidade, peso ou materiais.
                      Valores fora da faixa exigem aprovação do financeiro.
                    </p>
                  </div>
                  {form.price_mode === 'variable' ? (
                    <>
                      <div>
                        <label className="pet-wizard__label">Faixa mínima (R$)</label>
                        <input
                          className="pet-wizard__input"
                          value={form.price_min}
                          onChange={(e) => setForm((f) => ({ ...f, price_min: e.target.value }))}
                          placeholder="Opcional"
                        />
                      </div>
                      <div>
                        <label className="pet-wizard__label">Faixa máxima (R$)</label>
                        <input
                          className="pet-wizard__input"
                          value={form.price_max}
                          onChange={(e) => setForm((f) => ({ ...f, price_max: e.target.value }))}
                          placeholder="Opcional"
                        />
                      </div>
                    </>
                  ) : null}
                  {form.service_group === 'leva_traz' ? (
                    <div className="pet-wizard__field--full">
                      <span className="pet-wizard__label">O valor cadastrado representa</span>
                      <div className="hub-servicos__seg" role="group" aria-label="Escopo do preço Leva e Traz">
                        <button
                          type="button"
                          className={form.pickup_price_scope === 'round_trip' ? 'hub-servicos__seg--active' : ''}
                          onClick={() => setForm((f) => ({ ...f, pickup_price_scope: 'round_trip' }))}
                        >
                          Valor ida e volta
                        </button>
                        <button
                          type="button"
                          className={form.pickup_price_scope === 'per_leg' ? 'hub-servicos__seg--active' : ''}
                          onClick={() => setForm((f) => ({ ...f, pickup_price_scope: 'per_leg' }))}
                        >
                          Valor por perna
                        </button>
                      </div>
                      <p className="hub-servicos__margin-info" style={{ marginTop: 8 }}>
                        {form.pickup_price_scope === 'per_leg'
                          ? 'Cada busca ou retorno cobra este valor. Ida e volta = 2×.'
                          : 'Este valor é da ida e volta completa. Só busca ou só retorno cobra metade.'}
                      </p>
                    </div>
                  ) : null}
                  <div className="pet-wizard__field--full">
                    <p className="hub-servicos__margin-info">{pricingPreview ?? 'Preencha os valores para ver lucro e margem.'}</p>
                  </div>
                  <div className="pet-wizard__field--full">
                    <label className="pet-wizard__label">Notas internas</label>
                    <textarea className="pet-wizard__textarea" value={form.internal_notes} onChange={(e) => setForm((f) => ({ ...f, internal_notes: e.target.value }))} rows={3} />
                  </div>
                  {isEdit ? (
                    <HubCheckbox
                      className="pet-wizard__field--full hub-servicos__check-row"
                      checked={form.code_locked}
                      onChange={(code_locked) => setForm((f) => ({ ...f, code_locked }))}
                    >
                      Fixar código interno
                    </HubCheckbox>
                  ) : null}
                  {isEdit && isAddon && id && clinicId ? (
                    <AddonGroupDeploymentsPanel addonId={id} clinicId={clinicId} canWrite={canWrite} />
                  ) : null}
                </div>
              ) : null}

              {!isAddon && activeStep === fiscalStepIndex ? (
                <div className="pet-wizard__fields">
                  <div className="pet-wizard__field--full">
                    <p className="hub-servicos__margin-info">
                      Defina se este serviço herda o padrão do grupo, usa um perfil próprio ou fica
                      para configurar depois. Só disponível após salvar o serviço.
                    </p>
                    {isEdit && id && clinicId ? (
                      <HubFiscalCatalogBindingBlock
                        clinicId={clinicId}
                        kind="service"
                        targetId={id}
                      />
                    ) : (
                      <p className="hub-fiscal__config-hint" role="status">
                        Salve o serviço primeiro para configurar a tributação.
                      </p>
                    )}
                  </div>
                </div>
              ) : null}

              {!isAddon && activeStep === addonsStepIndex ? (
                <ServiceAddonAvailabilityPanel
                  variant="wizard"
                  serviceTypeId={isEdit && id ? id : null}
                  serviceGroupId={serviceGroupId}
                  clinicId={clinicId!}
                  serviceGroup={form.service_group}
                  canWrite={canWrite}
                  onSnapshotChange={setAddonSnapshot}
                  onDraftItemsChange={setDraftAddonItems}
                />
              ) : null}

              {activeStep === reviewStepIndex ? (
                <div className="hub-servicos__review-card">
                  <CheckCircle2 size={28} color={accent} />
                  <h3>{form.name.trim() || `${isAddon ? 'Adicional' : 'Serviço'} sem nome`}</h3>
                  <div className="hub-service-type-form-page__review-sections">
                    <section className="hub-service-type-form-page__review-section" style={{ borderTop: 0, paddingTop: 0 }}>
                      <h4>Informações gerais</h4>
                      <dl className="hub-service-type-form-page__review-dl">
                        <div>
                          <dt>Grupo</dt>
                          <dd>{serviceGroupLabel(form.service_group)}</dd>
                        </div>
                        <div>
                          <dt>Código</dt>
                          <dd>{isEdit && editingRow ? editingRow.code : codePreview || '—'}</dd>
                        </div>
                        <div>
                          <dt>Duração</dt>
                          <dd>{durationSummaryLabel}</dd>
                        </div>
                        {!isAddon ? (
                          <div>
                            <dt>Agendamento</dt>
                            <dd>{form.allow_scheduling ? 'Permite' : 'Não permite'}</dd>
                          </div>
                        ) : null}
                        {!isAddon && form.service_group === 'clinica' ? (
                          <div>
                            <dt>Onde aparece</dt>
                            <dd>
                              {[
                                form.list_in_encounter_services ? 'Serviços realizados' : null,
                                form.is_encounter_application ? 'Taxa de Medicação' : null,
                              ]
                                .filter(Boolean)
                                .join(' · ') || '—'}
                            </dd>
                          </div>
                        ) : null}
                        {form.description.trim() ? (
                          <div>
                            <dt>Descrição</dt>
                            <dd>{form.description.trim()}</dd>
                          </div>
                        ) : null}
                      </dl>
                    </section>
                    <section className="hub-service-type-form-page__review-section">
                      <h4>Precificação</h4>
                      <dl className="hub-service-type-form-page__review-dl">
                        <div>
                          <dt>Modelo</dt>
                          <dd>{pricingKindLabel}</dd>
                        </div>
                        {form.service_group === 'leva_traz' ? (
                          <div>
                            <dt>Escopo do valor</dt>
                            <dd>
                              {form.pickup_price_scope === 'per_leg' ? 'Por perna' : 'Ida e volta'}
                            </dd>
                          </div>
                        ) : null}
                        <div>
                          <dt>Resumo</dt>
                          <dd>{pricingPreview ?? '—'}</dd>
                        </div>
                        {form.internal_notes.trim() ? (
                          <div>
                            <dt>Notas internas</dt>
                            <dd>{form.internal_notes.trim()}</dd>
                          </div>
                        ) : null}
                      </dl>
                    </section>
                    {!isAddon ? (
                      <section className="hub-service-type-form-page__review-section">
                        <h4>Adicionais na agenda</h4>
                        {!isEdit && addonSnapshot && addonSnapshot.total > 0 ? (
                          <>
                            <p className="hub-servicos__margin-info" style={{ margin: '0 0 8px' }}>
                              {addonSnapshot.availableCount} de {addonSnapshot.total} adicionais do grupo na agenda
                              deste serviço.
                            </p>
                            {addonSnapshot.availableNames.length > 0 ? (
                              <ul className="hub-service-type-form-page__review-addon-list">
                                {addonSnapshot.availableNames.map((name, i) => (
                                  <li key={`${name}-${i}`}>{name}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="hub-servicos__margin-info" style={{ margin: 0 }}>
                                Nenhum adicional marcado para a agenda.
                              </p>
                            )}
                          </>
                        ) : !isEdit ? (
                          <p className="hub-servicos__margin-info" style={{ margin: 0 }}>
                            {serviceGroupId
                              ? 'Todos os adicionais do grupo entrarão na agenda por padrão. Ajuste no passo Adicionais, se quiser.'
                              : 'Defina o grupo no passo Informações gerais para ver os adicionais disponíveis.'}
                          </p>
                        ) : addonSnapshot && addonSnapshot.total > 0 ? (
                          <>
                            <p className="hub-servicos__margin-info" style={{ margin: '0 0 8px' }}>
                              {addonSnapshot.availableCount} de {addonSnapshot.total} adicionais do grupo na agenda
                              deste serviço.
                            </p>
                            {addonSnapshot.availableNames.length > 0 ? (
                              <ul className="hub-service-type-form-page__review-addon-list">
                                {addonSnapshot.availableNames.map((name, i) => (
                                  <li key={`${name}-${i}`}>{name}</li>
                                ))}
                              </ul>
                            ) : (
                              <p className="hub-servicos__margin-info" style={{ margin: 0 }}>
                                Nenhum adicional marcado para a agenda.
                              </p>
                            )}
                          </>
                        ) : (
                          <p className="hub-servicos__margin-info" style={{ margin: 0 }}>
                            Nenhum adicional associado ao grupo deste serviço.
                          </p>
                        )}
                      </section>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </section>
          </main>

          <aside className="pet-wizard__aside">
            <div className="pet-wizard__summary">
              <div className="hub-servicos__group-color-preview" style={{ marginTop: 0 }}>
                <span className="hub-servicos__group-color-preview-dot" style={{ backgroundColor: accent, boxShadow: `0 0 0 2px ${hexToSoftFill(accent, 0.4)}` }} />
                <p className="hub-servicos__margin-info hub-servicos__group-color-preview-text">
                  Cor do grupo: {serviceGroupLabel(form.service_group)}
                </p>
              </div>
              <h3 className="pet-wizard__summary-title">Resumo</h3>
              <ul className="pet-wizard__summary-list hub-service-type-form-page__summary-list">
                <li>
                  <span className="pet-wizard__summary-k">Grupo</span>
                  <span className="pet-wizard__summary-v">{serviceGroupLabel(form.service_group)}</span>
                </li>
                <li>
                  <span className="pet-wizard__summary-k">Nome</span>
                  <span className="pet-wizard__summary-v">{form.name.trim() || '—'}</span>
                </li>
                <li>
                  <span className="pet-wizard__summary-k">Duração</span>
                  <span className="pet-wizard__summary-v">{durationSummaryLabel}</span>
                </li>
                {!isAddon ? (
                  <li>
                    <span className="pet-wizard__summary-k">Agendamento</span>
                    <span className="pet-wizard__summary-v">
                      {form.allow_scheduling ? (
                        <span className="hub-service-type-form-page__summary-pill hub-service-type-form-page__summary-pill--yes">Sim</span>
                      ) : (
                        <span className="hub-service-type-form-page__summary-pill hub-service-type-form-page__summary-pill--no">Não</span>
                      )}
                    </span>
                  </li>
                ) : null}
                <li>
                  <span className="pet-wizard__summary-k">Preço</span>
                  <span className="pet-wizard__summary-v">{pricingKindLabel}</span>
                </li>
                {!isAddon && addonSnapshot && addonSnapshot.total > 0 ? (
                  <li>
                    <span className="pet-wizard__summary-k">Adicionais</span>
                    <span className="pet-wizard__summary-v">
                      {addonSnapshot.availableCount}/{addonSnapshot.total} na agenda
                    </span>
                  </li>
                ) : null}
              </ul>
            </div>
          </aside>
        </div>
      </div>

      <footer className="pet-wizard__footer">
        <HubCancelButton onClick={() => navigate(basePath)} />
        <div className="pet-wizard__footer-right">
          {activeStep > 0 ? (
            <button type="button" className="pet-wizard__btn pet-wizard__btn--outline" onClick={() => setActiveStep((s) => Math.max(0, s - 1))}>
              <ChevronLeft size={18} /> Anterior
            </button>
          ) : null}
          {activeStep < steps.length - 1 ? (
            <button type="button" className="pet-wizard__btn pet-wizard__btn--primary" onClick={goNext}>
              Próximo <ChevronRight size={18} />
            </button>
          ) : (
            <button type="button" className="pet-wizard__btn pet-wizard__btn--primary" disabled={saving} onClick={() => void handleSave()}>
              {saving ? 'Salvando…' : `Salvar ${entityLabel}`}
            </button>
          )}
        </div>
      </footer>
    </div>
  );
};

export default HubServiceTypeFormPage;
