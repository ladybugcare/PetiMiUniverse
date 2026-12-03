import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Navigate } from 'react-router-dom';
import { FileText, Library, MoreVertical, Plus } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { HUB_SETTINGS_BASE } from './hubSystemSettingsConfig';
import {
  HUB_TERM_CATEGORIES,
  HUB_TERM_CATEGORY_LABELS,
  hubClinicalTermTemplatesApi,
  hubTermCategoryLabel,
  resolveHubTermCategoryValue,
  termHasEmitableBody,
  type HubClinicalTermTemplate,
  type HubTermCategory,
} from '../../api/hubClinicalTermTemplatesApi';
import { useAlert } from '../../components/AlertProvider';
import { HubCheckbox } from '../../components/HubCheckbox';
import { HubRefreshingBanner } from '../../components/HubLoading';
import {
  HubSearchableCombobox,
  type HubComboboxOption,
} from '../../components/HubSearchableCombobox';
import { useKeepContentLoad } from '../../hooks/useKeepContentLoad';
import { HubSidePanel } from '../../components/HubSidePanel';
import {
  CLINICAL_TERM_CORE_GROUP_IDS,
  CLINICAL_TERM_PREVIEW_VARS,
  CLINICAL_TERM_VAR_FILTER_ALL,
  CLINICAL_TERM_VAR_FILTER_CORE,
  CLINICAL_TERM_VAR_GROUPS,
  insertAtCursor,
  renderClinicalTermBody,
  suggestedClinicalTermVarFilter,
} from '../../utils/hubClinicalTermTemplates';
import HubClinicalTermLibraryPanel from './HubClinicalTermLibraryPanel';
import '../clientes/clientes.css';
import '../servicos/servicos-page.css';
import './hub-clinical-terms.css';
import './hub-message-templates.css';

type FormState = {
  title: string;
  category: HubTermCategory;
  description: string;
  body_text: string;
  is_active: boolean;
};

const PRESET_CATEGORY_OPTIONS: HubComboboxOption[] = HUB_TERM_CATEGORIES.map((c) => ({
  value: c,
  label: HUB_TERM_CATEGORY_LABELS[c],
}));

const emptyForm = (): FormState => ({
  title: '',
  category: 'outro',
  description: '',
  body_text: '',
  is_active: true,
});

function formFromRow(row: HubClinicalTermTemplate): FormState {
  return {
    title: row.title,
    category: row.category,
    description: row.description ?? '',
    body_text: row.body_text ?? '',
    is_active: row.is_active,
  };
}

const FORM_ID = 'hub-clinical-term-form';

/** Dados fictícios só para preview — não vão para o PDF real. */
const PREVIEW_FAKE = {
  clinicName: 'Clínica Exemplo Vet',
  clinicPhone: '(11) 4000-0000',
  clinicEmail: 'contato@clinicaexemplo.vet',
  clinicAddress: 'Av. Exemplo, 100 — Centro',
  clinicCityState: 'São Paulo/SP',
  vetName: 'Dra. Ana Exemplo',
  vetCrmv: 'CRMV 12345-SP',
  petName: 'Mel',
  petSpecies: 'Canina',
  petBreed: 'SRD',
  petAge: '4 anos',
  guardianName: 'João da Silva',
  guardianAddress: 'Rua das Flores, 50 — Jardim',
  guardianPhone: '(11) 98888-0000',
  guardianCpf: '123.456.789-00',
  guardianRg: '12.345.678-9',
} as const;

function formatPreviewDate(d = new Date()): string {
  return d.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  });
}

function ClinicalTermLivePreview({
  title,
  bodyText,
}: {
  title: string;
  bodyText: string;
}) {
  const displayTitle = title.trim() || 'Título do termo';
  const resolvedBody = bodyText.trim()
    ? renderClinicalTermBody(bodyText, CLINICAL_TERM_PREVIEW_VARS)
    : '';
  const bodyLines = resolvedBody ? resolvedBody.split('\n') : [];

  return (
    <div className="hub-ct-preview">
      <p className="hub-ct-preview__badge">Pré-visualização · dados de exemplo</p>
      <div className="hub-ct-preview__sheet" aria-label="Pré-visualização do termo">
        <header className="hub-ct-preview__clinic">
          <strong>{PREVIEW_FAKE.clinicName}</strong>
          <span>{PREVIEW_FAKE.clinicAddress}</span>
          <span>
            {PREVIEW_FAKE.clinicCityState} · {PREVIEW_FAKE.clinicPhone}
          </span>
          <span>{PREVIEW_FAKE.clinicEmail}</span>
          <span className="hub-ct-preview__vet-inline">{PREVIEW_FAKE.vetName}</span>
        </header>

        <h3 className="hub-ct-preview__doc-title">{displayTitle}</h3>
        <hr className="hub-ct-preview__rule" />

        <div className="hub-ct-preview__parties-head">
          <span>Identificação</span>
          <span>Emitida: {new Date().toLocaleDateString('pt-BR')}</span>
        </div>
        <div className="hub-ct-preview__parties hub-ct-preview__parties--compact">
          <p className="hub-ct-preview__line">
            <span className="hub-ct-preview__line-label">Pet</span>
            <strong>{PREVIEW_FAKE.petName}</strong>
            <span className="hub-ct-preview__sep">·</span>
            <span>
              {PREVIEW_FAKE.petSpecies}, {PREVIEW_FAKE.petBreed}, {PREVIEW_FAKE.petAge}
            </span>
          </p>
          <p className="hub-ct-preview__line">
            <span className="hub-ct-preview__line-label">Responsável</span>
            <strong>{PREVIEW_FAKE.guardianName}</strong>
            <span className="hub-ct-preview__sep">·</span>
            <span>
              CPF {PREVIEW_FAKE.guardianCpf} · RG {PREVIEW_FAKE.guardianRg}
            </span>
          </p>
          <p className="hub-ct-preview__line">
            <span className="hub-ct-preview__line-label">Endereço</span>
            <span>{PREVIEW_FAKE.guardianAddress}</span>
          </p>
          <p className="hub-ct-preview__line">
            <span className="hub-ct-preview__line-label">Telefone</span>
            <span>{PREVIEW_FAKE.guardianPhone}</span>
          </p>
        </div>

        <div className="hub-ct-preview__body-label">Termo</div>
        {bodyLines.length > 0 ? (
          <div className="hub-ct-preview__body">
            {bodyLines.map((line, i) =>
              line.trim() === '' ? (
                <div key={i} className="hub-ct-preview__blank" aria-hidden />
              ) : (
                <p key={i}>{line}</p>
              ),
            )}
          </div>
        ) : (
          <p className="hub-ct-preview__body-empty">
            O texto do termo aparece aqui enquanto você digita. Use variáveis como {'{pet}'} e{' '}
            {'{tutor}'}.
          </p>
        )}

        <p className="hub-ct-preview__place">
          {PREVIEW_FAKE.clinicCityState}, {formatPreviewDate()}.
        </p>

        <div className="hub-ct-preview__stamp">
          <div className="hub-ct-preview__stamp-line" />
          <strong>{PREVIEW_FAKE.vetName}</strong>
          <span>{PREVIEW_FAKE.vetCrmv}</span>
          <span className="hub-ct-preview__stamp-hint">Assinatura / carimbo (exemplo)</span>
        </div>

        <div className="hub-ct-preview__guardian-sign">
          <div className="hub-ct-preview__stamp-line" />
          <span>Assinatura do(a) responsável</span>
        </div>
      </div>
    </div>
  );
}

type TermRowActionsProps = {
  row: HubClinicalTermTemplate;
  canWrite: boolean;
  onEdit: () => void;
  onToggleActive: () => void;
  onRemove: () => void;
};

/** Ações compactas no padrão Clientes: menu «…». */
const TermRowActions: React.FC<TermRowActionsProps> = ({
  row,
  canWrite,
  onEdit,
  onToggleActive,
  onRemove,
}) => {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuFixedStyle, setMenuFixedStyle] = useState<React.CSSProperties | null>(null);

  const updateMenuPosition = useCallback(() => {
    const el = anchorRef.current;
    if (!el || typeof window === 'undefined') return;
    const r = el.getBoundingClientRect();
    setMenuFixedStyle({
      position: 'fixed',
      top: r.bottom + 4,
      right: window.innerWidth - r.right,
      left: 'auto',
      zIndex: 10_000,
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setMenuFixedStyle(null);
      return;
    }
    updateMenuPosition();
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const onScrollOrResize = () => updateMenuPosition();
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (anchorRef.current?.contains(t)) return;
      if (menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!canWrite) return null;

  return (
    <div className="hub-ct__row-actions" onClick={(e) => e.stopPropagation()}>
      <div className="hub-clientes__dropdown-wrap" ref={anchorRef}>
        <button
          type="button"
          className="hub-clientes__btn hub-clientes__btn--ghost"
          style={{ padding: 6, minWidth: 0 }}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label="Mais opções"
          onClick={() => setOpen((o) => !o)}
        >
          <MoreVertical size={18} />
        </button>
        {open &&
          menuFixedStyle &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={menuRef}
              className="hub-clientes__dropdown-menu hub-clientes__dropdown-menu--portal"
              style={menuFixedStyle}
              role="menu"
            >
              <button
                type="button"
                className="hub-clientes__dropdown-item"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onEdit();
                }}
              >
                Editar
              </button>
              <button
                type="button"
                className="hub-clientes__dropdown-item"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onToggleActive();
                }}
              >
                {row.is_active ? 'Desativar' : 'Ativar'}
              </button>
              <button
                type="button"
                className="hub-clientes__dropdown-item hub-clientes__dropdown-item--danger"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  onRemove();
                }}
              >
                Remover
              </button>
            </div>,
            document.body,
          )}
      </div>
    </div>
  );
};

const HubClinicalTermsPage: React.FC = () => {
  const { hasPermission, loading: permLoading } = usePermissions();
  const clinicId = getStoredClinicId();
  const { showSuccess, showError } = useAlert();

  const canRead = hasPermission('hub.clinic.read');
  const canWrite = hasPermission('hub.clinic.write');

  const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(clinicId);
  const [rows, setRows] = useState<HubClinicalTermTemplate[]>([]);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<HubTermCategory | ''>('');
  const [schemaHint, setSchemaHint] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [editing, setEditing] = useState<HubClinicalTermTemplate | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [varGroupFilter, setVarGroupFilter] = useState<string>(CLINICAL_TERM_VAR_FILTER_CORE);
  const [varSearch, setVarSearch] = useState('');
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null);

  const varFilterOptions = useMemo(
    () => [
      { id: CLINICAL_TERM_VAR_FILTER_CORE, label: 'Essenciais' },
      ...CLINICAL_TERM_VAR_GROUPS.map((g) => ({ id: g.id, label: g.label })),
      { id: CLINICAL_TERM_VAR_FILTER_ALL, label: 'Todas' },
    ],
    [],
  );

  const filteredVarGroups = useMemo(() => {
    const q = varSearch.trim().toLowerCase();
    const core = new Set<string>(CLINICAL_TERM_CORE_GROUP_IDS);

    return CLINICAL_TERM_VAR_GROUPS.map((group) => {
      if (!q) {
        if (varGroupFilter === CLINICAL_TERM_VAR_FILTER_ALL) return group;
        if (varGroupFilter === CLINICAL_TERM_VAR_FILTER_CORE) {
          if (!core.has(group.id)) return { ...group, vars: [] as typeof group.vars };
          return group;
        }
        if (group.id !== varGroupFilter) return { ...group, vars: [] as typeof group.vars };
        return group;
      }
      const vars = group.vars.filter(
        (v) =>
          v.key.toLowerCase().includes(q) ||
          v.label.toLowerCase().includes(q) ||
          group.label.toLowerCase().includes(q),
      );
      return { ...group, vars };
    }).filter((g) => g.vars.length > 0);
  }, [varGroupFilter, varSearch]);

  const insertVar = (varName: string) => {
    if (!canWrite) return;
    const el = bodyTextareaRef.current;
    const current = form.body_text;
    const token = `{${varName}}`;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const { next, caret } = insertAtCursor(current, token, start, end);
    setForm((f) => ({ ...f, body_text: next }));
    requestAnimationFrame(() => {
      const ta = bodyTextareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(caret, caret);
    });
  };

  const load = useCallback(
    async (signal?: { cancelled: boolean }) => {
      if (!clinicId || !canRead) return;
      begin();
      try {
        const res = await hubClinicalTermTemplatesApi.list(clinicId, { includeInactive });
        if (signal?.cancelled) return;
        setRows(res.term_templates ?? []);
        setSchemaHint(
          res.schema_ready === false
            ? res.migration_hint ?? null
            : res.migration_hint ?? null,
        );
        succeed();
      } catch (e: unknown) {
        if (signal?.cancelled) return;
        showError((e as Error)?.message || 'Erro ao carregar termos clínicos');
      } finally {
        if (!signal?.cancelled) finish();
      }
    },
    [clinicId, canRead, includeInactive, showError, begin, succeed, finish],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  const filteredRows = useMemo(() => {
    if (!categoryFilter) return rows;
    return rows.filter((r) => r.category === categoryFilter);
  }, [rows, categoryFilter]);

  const categoryOptions = useMemo(() => {
    const seen = new Set(PRESET_CATEGORY_OPTIONS.map((o) => o.value));
    const extras: HubComboboxOption[] = [];
    for (const row of rows) {
      const cat = row.category?.trim();
      if (!cat || seen.has(cat)) continue;
      seen.add(cat);
      extras.push({ value: cat, label: hubTermCategoryLabel(cat) });
    }
    extras.sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
    return [...PRESET_CATEGORY_OPTIONS, ...extras];
  }, [rows]);

  /** Inclui a categoria atual do form (ex.: acabou de criar na hora). */
  const formCategoryOptions = useMemo(() => {
    const cat = form.category?.trim();
    if (!cat || categoryOptions.some((o) => o.value === cat)) return categoryOptions;
    return [...categoryOptions, { value: cat, label: hubTermCategoryLabel(cat) }];
  }, [categoryOptions, form.category]);

  const openCreate = () => {
    setEditing(null);
    setForm(emptyForm());
    setVarSearch('');
    setVarGroupFilter(suggestedClinicalTermVarFilter(emptyForm().category));
    setPanelOpen(true);
  };

  const openEdit = (row: HubClinicalTermTemplate) => {
    setEditing(row);
    setForm(formFromRow(row));
    setVarSearch('');
    setVarGroupFilter(suggestedClinicalTermVarFilter(row.category));
    setPanelOpen(true);
  };

  const closePanel = () => {
    if (saving) return;
    setPanelOpen(false);
    setEditing(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !canWrite) return;
    const title = form.title.trim();
    const bodyText = form.body_text.trim();
    if (!title) {
      showError('Informe o título do termo');
      return;
    }
    if (!bodyText) {
      showError('Informe o texto do termo');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await hubClinicalTermTemplatesApi.patch(editing.id, {
          clinic_id: clinicId,
          title,
          category: form.category,
          description: form.description.trim() || null,
          body_text: bodyText,
          is_active: form.is_active,
        });
        showSuccess('Termo atualizado');
      } else {
        await hubClinicalTermTemplatesApi.create({
          clinic_id: clinicId,
          title,
          category: form.category,
          description: form.description.trim() || null,
          body_text: bodyText,
          is_active: form.is_active,
        });
        showSuccess('Termo cadastrado');
      }
      setPanelOpen(false);
      setEditing(null);
      await load();
    } catch (err: unknown) {
      showError((err as Error)?.message || 'Erro ao salvar');
    } finally {
      setSaving(false);
    }
  };

  const toggleActive = async (row: HubClinicalTermTemplate) => {
    if (!clinicId || !canWrite) return;
    try {
      await hubClinicalTermTemplatesApi.patch(row.id, {
        clinic_id: clinicId,
        is_active: !row.is_active,
      });
      showSuccess(row.is_active ? 'Termo desativado' : 'Termo ativado');
      await load();
    } catch (err: unknown) {
      showError((err as Error)?.message || 'Erro ao atualizar status');
    }
  };

  const removeRow = async (row: HubClinicalTermTemplate) => {
    if (!clinicId || !canWrite) return;
    if (!window.confirm(`Remover o termo “${row.title}”?`)) return;
    try {
      await hubClinicalTermTemplatesApi.remove(row.id, clinicId);
      showSuccess('Termo removido');
      await load();
    } catch (err: unknown) {
      showError((err as Error)?.message || 'Erro ao remover');
    }
  };

  if (permLoading) {
    return <p className="hub-clientes__muted">Carregando permissões…</p>;
  }

  if (!canRead) {
    return <Navigate to={HUB_SETTINGS_BASE} replace />;
  }

  return (
    <div className="hub-ct">
      <div className="hub-ct__intro">
        <h2 className="hub-ct__intro-title">Termos clínicos</h2>
        <p className="hub-ct__intro-text">
          Crie o texto do termo aqui. Na cirurgia, internação ou óbito, o Hub gera o PDF com dados do
          pet, do tutor e carimbo/assinatura do veterinário. A assinatura do responsável continua em
          papel; se precisar, o PDF assinado pode ir em Anexos.
        </p>
      </div>

      {schemaHint ? (
        <p className="hub-clientes__muted" role="status">
          {schemaHint}
        </p>
      ) : null}

      <div className="hub-ct__toolbar">
        <div className="hub-ct__toolbar-filters">
          <HubSearchableCombobox
            id="ct-filter-category"
            className="hub-combobox--clientes hub-ct__filter-category"
            options={[{ value: '', label: 'Todas as categorias' }, ...categoryOptions]}
            value={categoryFilter}
            onChange={(v) => setCategoryFilter(v.trim() ? resolveHubTermCategoryValue(v) : '')}
            placeholder="Categoria"
            searchPlaceholder="Filtrar categoria…"
            clearable
            ariaLabel="Filtrar por categoria"
          />
          <HubCheckbox checked={includeInactive} onChange={setIncludeInactive}>
            Mostrar inativos
          </HubCheckbox>
        </div>
        {canWrite ? (
          <div className="hub-ct__toolbar-actions" style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--ghost"
              onClick={() => setLibraryOpen(true)}
            >
              <Library size={16} strokeWidth={2} />
              Modelos padrão
            </button>
            <button type="button" className="hub-clientes__btn hub-clientes__btn--primary" onClick={openCreate}>
              <Plus size={16} strokeWidth={2} />
              Novo termo
            </button>
          </div>
        ) : null}
      </div>

      <HubRefreshingBanner show={refreshing} label="Atualizando termos…" />
      {loading && rows.length === 0 ? (
        <p className="hub-clientes__muted">Carregando…</p>
      ) : rows.length === 0 ? (
        <div className="hub-ct__empty">
          <FileText size={28} strokeWidth={1.5} />
          <p>Nenhum termo clínico cadastrado.</p>
          {canWrite ? (
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--primary"
              onClick={() => setLibraryOpen(true)}
            >
              <Library size={16} strokeWidth={2} />
              Começar com modelos padrão
            </button>
          ) : null}
        </div>
      ) : filteredRows.length === 0 ? (
        <div className="hub-ct__empty">
          <FileText size={28} strokeWidth={1.5} />
          <p>Nenhum termo nesta categoria.</p>
        </div>
      ) : (
        <div className="hub-clientes__table-wrap hub-clientes__table-wrap--desktop">
          <table className="hub-clientes__table">
            <thead>
              <tr>
                <th>Título</th>
                <th>Categoria</th>
                <th>Conteúdo</th>
                <th className="hub-clientes__th-status">Status</th>
                <th className="hub-clientes__th-actions">Ações</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => {
                const ready = termHasEmitableBody(row);
                const legacyOnly = !ready && Boolean(row.storage_path);
                return (
                  <tr
                    key={row.id}
                    className={!row.is_active ? 'hub-ct__row--inactive' : undefined}
                    onClick={() => {
                      if (canWrite) openEdit(row);
                    }}
                  >
                    <td>
                      <div className="hub-clientes__tutor-cell">
                        <span className="hub-clientes__avatar" aria-hidden>
                          <FileText size={16} strokeWidth={2} />
                        </span>
                        <div>
                          <button
                            type="button"
                            className="hub-clientes__tutor-name"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (canWrite) openEdit(row);
                            }}
                          >
                            {row.title}
                          </button>
                          {row.description ? (
                            <span className="hub-ct__desc">{row.description}</span>
                          ) : null}
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="hub-clientes__tag hub-clientes__tag--primary">
                        {hubTermCategoryLabel(row.category)}
                      </span>
                    </td>
                    <td>
                      {ready ? (
                        <span className="hub-clientes__muted">
                          Texto · {row.body_text!.trim().length.toLocaleString('pt-BR')} caracteres
                        </span>
                      ) : legacyOnly ? (
                        <span className="hub-clientes__muted">
                          PDF legado — edite e adicione o texto para emitir
                        </span>
                      ) : (
                        <span className="hub-clientes__muted">Sem texto</span>
                      )}
                    </td>
                    <td className="hub-clientes__td-status">
                      <span
                        className={`hub-clientes__pill ${
                          row.is_active ? 'hub-clientes__pill--active' : 'hub-clientes__pill--inactive'
                        }`}
                      >
                        {row.is_active ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="hub-clientes__td-actions">
                      <div className="hub-clientes__td-actions-inner">
                        <TermRowActions
                          row={row}
                          canWrite={canWrite}
                          onEdit={() => openEdit(row)}
                          onToggleActive={() => void toggleActive(row)}
                          onRemove={() => void removeRow(row)}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {clinicId ? (
        <HubClinicalTermLibraryPanel
          open={libraryOpen}
          onClose={() => setLibraryOpen(false)}
          clinicId={clinicId}
          existingTitles={rows.map((r) => r.title)}
          onImported={() => load()}
        />
      ) : null}

      <HubSidePanel
        open={panelOpen}
        onClose={closePanel}
        size="xl"
        title={editing ? 'Editar termo clínico' : 'Novo termo clínico'}
        subtitle="O preview à direita usa dados fictícios — o PDF real preenche pet, tutor e carimbo na emissão."
        aside={<ClinicalTermLivePreview title={form.title} bodyText={form.body_text} />}
        footer={
          canWrite ? (
            <button type="submit" form={FORM_ID} className="hub-clientes__btn hub-clientes__btn--primary" disabled={saving}>
              {saving ? 'Salvando…' : 'Salvar'}
            </button>
          ) : null
        }
      >
        <form id={FORM_ID} className="hub-ct__form" onSubmit={(e) => void submit(e)}>
          <div className="hub-clientes__field">
            <label className="hub-clientes__label" htmlFor="ct-title">
              Título *
            </label>
            <input
              id="ct-title"
              className="hub-clientes__input"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              required
              maxLength={200}
              placeholder="Ex.: Atestado de óbito"
            />
          </div>

          <div className="hub-clientes__field">
            <label className="hub-clientes__label" htmlFor="ct-category">
              Categoria *
            </label>
            <HubSearchableCombobox
              id="ct-category"
              className="hub-combobox--clientes"
              options={formCategoryOptions}
              value={form.category}
              onChange={(v) => {
                const next = resolveHubTermCategoryValue(v || 'outro');
                setForm((f) => ({ ...f, category: next }));
                if (!varSearch.trim()) setVarGroupFilter(suggestedClinicalTermVarFilter(next));
              }}
              allowCreate={canWrite}
              createEntityLabel="categoria"
              createEntityGender="f"
              placeholder="Selecionar ou criar categoria"
              searchPlaceholder="Buscar categoria…"
              clearable={false}
              ariaLabel="Categoria do termo"
            />
          </div>

          <div className="hub-clientes__field">
            <label className="hub-clientes__label" htmlFor="ct-description">
              Descrição
            </label>
            <textarea
              id="ct-description"
              className="hub-clientes__textarea"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              rows={2}
              maxLength={2000}
              placeholder="Observações internas (opcional)"
            />
          </div>

          <div className="hub-clientes__field">
            <label className="hub-clientes__label" htmlFor="ct-body">
              Texto do termo *
            </label>
            <div className="hub-ct__vars" aria-label="Variáveis para inserir no texto">
              <div className="hub-ct__vars-toolbar">
                <label className="hub-ct__sr-only" htmlFor="ct-var-search">
                  Buscar variável
                </label>
                <input
                  id="ct-var-search"
                  type="search"
                  className="hub-clientes__input hub-ct__vars-search"
                  value={varSearch}
                  onChange={(e) => setVarSearch(e.target.value)}
                  placeholder="Buscar variável (ex.: pet, vacina, óbito)…"
                  autoComplete="off"
                />
                <div className="hub-ct__vars-filters" role="tablist" aria-label="Filtrar por grupo">
                  {varFilterOptions.map((opt) => {
                    const active = !varSearch.trim() && varGroupFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`hub-ct__vars-filter${active ? ' hub-ct__vars-filter--active' : ''}`}
                        onClick={() => {
                          setVarSearch('');
                          setVarGroupFilter(opt.id);
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {filteredVarGroups.length === 0 ? (
                <p className="hub-ct__vars-empty">Nenhuma variável com esse filtro.</p>
              ) : (
                filteredVarGroups.map((group) => (
                  <div key={group.id} className="hub-ct__vars-group">
                    <span className="hub-ct__vars-group-label">{group.label}</span>
                    <div className="hub-mt__vars hub-ct__vars-chips">
                      {group.vars.map((v) => (
                        <button
                          key={v.key}
                          type="button"
                          className="hub-mt__chip hub-ct__var-chip"
                          title={`Inserir {${v.key}} — ${group.label}: ${v.label}`}
                          disabled={!canWrite}
                          onClick={() => insertVar(v.key)}
                        >
                          <span className="hub-ct__var-chip-label">{v.label}</span>
                          <span className="hub-ct__var-chip-key">{`{${v.key}}`}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
            <textarea
              id="ct-body"
              ref={bodyTextareaRef}
              className="hub-clientes__textarea"
              value={form.body_text}
              onChange={(e) => setForm((f) => ({ ...f, body_text: e.target.value }))}
              rows={12}
              maxLength={20_000}
              required
              placeholder={
                'Ex.: Atesto que o {pet}, espécie {especie}, responsável {tutor}, veio a óbito em {cidade} no dia {data_obito} às {hora_obito}. Documento emitido em {data}.'
              }
            />
            <p className="hub-ct__hint">
              Use os filtros ou a busca e clique para inserir. {'{data}'}/{'{hora}'} = emissão do PDF;{' '}
              {'{data_obito}'}/{'{hora_obito}'} = data/hora do óbito (quando informadas no registro).
              Cabeçalho e carimbo também entram no PDF. Máximo 20.000 caracteres.
            </p>
            {editing?.storage_path && !form.body_text.trim() ? (
              <p className="hub-ct__hint">
                Este termo ainda é um PDF legado. Adicione o texto acima para poder emitir o PDF
                gerado pelo Hub.
              </p>
            ) : null}
          </div>

          <div className="hub-ct__active-row">
            <HubCheckbox
              id="ct-active"
              checked={form.is_active}
              onChange={(checked) => setForm((f) => ({ ...f, is_active: checked }))}
            >
              Termo ativo
            </HubCheckbox>
            <p className="hub-ct__hint hub-ct__hint--inline">
              Inativos ficam ocultos na lista padrão.
            </p>
          </div>
        </form>
      </HubSidePanel>
    </div>
  );
};

export default HubClinicalTermsPage;
