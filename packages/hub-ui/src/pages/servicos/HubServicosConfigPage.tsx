import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth, getStoredClinicId, usePermissions } from '@petimi/web-core';
import { hubServiceGroupsApi, type HubServiceGroupRow } from '../../api/hubServiceGroupsApi';
import { hubClinicSettingsApi } from '../../api/hubClinicSettingsApi';
import { useAlert } from '../../components/AlertProvider';
import { HubLoading, HubRefreshingBanner } from '../../components/HubLoading';
import { useKeepContentLoad } from '../../hooks/useKeepContentLoad';
import { ServiceGroupIcon } from '../../components/ServiceGroupIcon';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Baby,
  Check,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { HUB_SETTINGS_BASE } from '../configuracoes/hubSystemSettingsConfig';
import { hexToSoftFill, resolveServiceAccentColor, slugifyServiceNameToCode } from '../../utils/serviceTypeSlug';
import { HUB_JOB_FUNCTION_OPTIONS } from '../../constants/hubJobFunctions';
import '../clientes/clientes.css';
import '../configuracoes/hub-servicos-config.css';
import ServiceGroupAddonsEditor, {
  type ServiceGroupAddonsEditorHandle,
} from './ServiceGroupAddonsEditor';
import { HubCheckbox } from '../../components/HubCheckbox';
import { HubCancelButton } from '../../components/HubCancelButton';

const AGENDA_SWATCHES = ['#f0642f', '#7b1fa2', '#00897b', '#1565c0', '#f9a825', '#c62828', '#78909c'] as const;

type StatusFilter = 'active' | 'archived' | 'all';

type GroupDraft = {
  name: string;
  slug: string;
  color: string;
  description: string;
  job_functions: string[];
};

const emptyDraft = (): GroupDraft => ({
  name: '',
  slug: '',
  color: '#f0642f',
  description: '',
  job_functions: [],
});

function groupAccent(g: Pick<HubServiceGroupRow, 'color' | 'slug'>): string {
  if (g.color && /^#[0-9A-Fa-f]{6}$/.test(g.color.trim())) return g.color.trim();
  return resolveServiceAccentColor(null, g.slug || 'outros');
}

function draftFromGroup(g: HubServiceGroupRow): GroupDraft {
  return {
    name: g.name,
    slug: g.slug,
    color: g.color,
    description: g.description?.trim() ?? '',
    job_functions: [...(g.job_functions ?? [])],
  };
}

function sameJobFunctions(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((title) => set.has(title));
}

function draftMatchesGroup(draft: GroupDraft, g: HubServiceGroupRow): boolean {
  return (
    draft.name.trim() === g.name &&
    draft.color.trim().toLowerCase() === (g.color || '').trim().toLowerCase() &&
    (draft.description.trim() || '') === (g.description?.trim() ?? '') &&
    sameJobFunctions(draft.job_functions, g.job_functions ?? [])
  );
}

function jobFunctionLabel(value: string): string {
  return HUB_JOB_FUNCTION_OPTIONS.find((opt) => opt.value === value)?.label ?? value;
}

function sortGroups(rows: HubServiceGroupRow[]): HubServiceGroupRow[] {
  return [...rows].sort((a, b) => {
    const order = (a.display_order ?? 0) - (b.display_order ?? 0);
    if (order !== 0) return order;
    return a.name.localeCompare(b.name, 'pt-BR');
  });
}

function serviceCountLabel(n: number): string {
  if (n === 1) return '1 serviço';
  return `${n.toLocaleString('pt-BR')} serviços`;
}

const HubServicosConfigPage: React.FC = () => {
  const { showError, showSuccess, showConfirm } = useAlert();
  const { user } = useAuth();
  const { loading: permLoading, hasPermission } = usePermissions();
  const clinicId = getStoredClinicId();
  const canWrite = hasPermission('hub.service_types.write');
  const canAgendaPrefsRead = hasPermission('hub.appointments.read');
  const canAgendaPrefsWrite = hasPermission('hub.appointments.write');

  const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(clinicId);
  const [groups, setGroups] = useState<HubServiceGroupRow[]>([]);
  const [puppyMaxMonths, setPuppyMaxMonths] = useState(8);
  const [savedPuppyMaxMonths, setSavedPuppyMaxMonths] = useState(8);
  const [puppyLoading, setPuppyLoading] = useState(false);
  const [puppySaving, setPuppySaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<GroupDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [moving, setMoving] = useState(false);
  const [addonsDirty, setAddonsDirty] = useState(false);
  const addonsRef = useRef<ServiceGroupAddonsEditorHandle>(null);

  const accessAllowed = hasPermission('hub.service_types.read');

  const load = useCallback(async () => {
    if (!clinicId) return;
    begin();
    try {
      const res = await hubServiceGroupsApi.list(clinicId, true);
      setGroups(res.service_groups || []);
      succeed();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar grupos');
    } finally {
      finish();
    }
  }, [clinicId, showError, begin, succeed, finish]);

  useEffect(() => {
    if (!clinicId || !accessAllowed) return;
    void load();
  }, [clinicId, accessAllowed, load]);

  useEffect(() => {
    if (!clinicId || !accessAllowed || !canAgendaPrefsRead) return;
    setPuppyLoading(true);
    hubClinicSettingsApi
      .get(clinicId)
      .then((r) => {
        setPuppyMaxMonths(r.settings.pet_puppy_max_months);
        setSavedPuppyMaxMonths(r.settings.pet_puppy_max_months);
      })
      .catch(() => {})
      .finally(() => setPuppyLoading(false));
  }, [clinicId, accessAllowed, canAgendaPrefsRead]);

  const orderedGroups = useMemo(() => sortGroups(groups), [groups]);

  const archivedCount = useMemo(
    () => groups.filter((g) => Boolean(g.archived_at)).length,
    [groups],
  );

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orderedGroups.filter((g) => {
      const archived = Boolean(g.archived_at);
      if (statusFilter === 'active' && archived) return false;
      if (statusFilter === 'archived' && !archived) return false;
      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        (g.job_functions ?? []).some((fn) => jobFunctionLabel(fn).toLowerCase().includes(q))
      );
    });
  }, [orderedGroups, searchQuery, statusFilter]);

  const selectedGroup = useMemo(
    () => groups.find((g) => g.id === selectedId) ?? null,
    [groups, selectedId],
  );

  const slugPreview = useMemo(() => {
    const manual = draft.slug.trim();
    if (manual) return slugifyServiceNameToCode(manual);
    if (!draft.name.trim()) return '';
    return slugifyServiceNameToCode(draft.name);
  }, [draft.name, draft.slug]);

  const groupDirty = creating
    ? Boolean(draft.name.trim() || draft.description.trim() || draft.job_functions.length > 0)
    : Boolean(selectedGroup && !draftMatchesGroup(draft, selectedGroup));
  const isDirty = groupDirty || addonsDirty;
  const puppyDirty = puppyMaxMonths !== savedPuppyMaxMonths;

  useEffect(() => {
    if (creating) return;
    if (selectedId && filteredGroups.some((g) => g.id === selectedId)) return;
    if (isDirty) return;
    const next = filteredGroups[0] ?? null;
    if (!next) {
      setSelectedId(null);
      setDraft(emptyDraft());
      return;
    }
    setSelectedId(next.id);
    setDraft(draftFromGroup(next));
    setAddonsDirty(false);
  }, [creating, selectedId, filteredGroups, isDirty]);

  const applySelect = (g: HubServiceGroupRow) => {
    setCreating(false);
    setSelectedId(g.id);
    setDraft(draftFromGroup(g));
    setAddonsDirty(false);
  };

  const requestSelect = (g: HubServiceGroupRow) => {
    if (!creating && selectedId === g.id) return;
    if (isDirty) {
      showConfirm('Há alterações não salvas. Descartar e trocar de grupo?', () => applySelect(g), 'Descartar');
      return;
    }
    applySelect(g);
  };

  const openCreate = () => {
    const start = () => {
      setCreating(true);
      setSelectedId(null);
      setDraft(emptyDraft());
      setAddonsDirty(false);
    };
    if (isDirty) {
      showConfirm('Há alterações não salvas. Descartar e criar um novo grupo?', start, 'Descartar');
      return;
    }
    start();
  };

  const cancelEdit = () => {
    if (creating) {
      setCreating(false);
      const fallback = filteredGroups[0] ?? orderedGroups[0] ?? null;
      if (fallback) applySelect(fallback);
      else {
        setSelectedId(null);
        setDraft(emptyDraft());
      }
      return;
    }
    if (selectedGroup) setDraft(draftFromGroup(selectedGroup));
    setAddonsDirty(false);
  };

  const toggleDraftJobFunction = (title: string) => {
    setDraft((d) => {
      const has = d.job_functions.includes(title);
      return {
        ...d,
        job_functions: has ? d.job_functions.filter((t) => t !== title) : [...d.job_functions, title],
      };
    });
  };

  const nextDisplayOrder = (): number => {
    if (groups.length === 0) return 10;
    return Math.max(...groups.map((g) => g.display_order ?? 0)) + 10;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !canWrite) return;
    const name = draft.name.trim();
    if (!name) {
      showError('Informe o nome do grupo.');
      return;
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(draft.color.trim())) {
      showError('Escolha uma cor válida para a agenda.');
      return;
    }
    setSaving(true);
    try {
      if (creating) {
        const created = await hubServiceGroupsApi.create({
          clinic_id: clinicId,
          name,
          slug: draft.slug.trim() ? slugifyServiceNameToCode(draft.slug) : undefined,
          color: draft.color.trim(),
          display_order: nextDisplayOrder(),
          description: draft.description.trim() || null,
        });
        if (draft.job_functions.length > 0) {
          await hubServiceGroupsApi.patchJobFunctions(created.service_group.id, {
            clinic_id: clinicId,
            job_titles: draft.job_functions,
          });
        }
        showSuccess('Grupo criado');
        await load();
        setCreating(false);
        setSelectedId(created.service_group.id);
        setDraft({
          ...draft,
          name,
          slug: created.service_group.slug,
        });
      } else if (selectedGroup) {
        if (groupDirty) {
          await hubServiceGroupsApi.patch(selectedGroup.id, {
            clinic_id: clinicId,
            name,
            color: draft.color.trim(),
            description: draft.description.trim() || null,
          });
          await hubServiceGroupsApi.patchJobFunctions(selectedGroup.id, {
            clinic_id: clinicId,
            job_titles: draft.job_functions,
          });
        }
        if (addonsRef.current?.isDirty()) {
          await addonsRef.current.save();
        }
        showSuccess('Grupo atualizado');
        await load();
        setDraft((d) => ({ ...d, name, description: d.description.trim() }));
        setAddonsDirty(false);
      }
    } catch (err: unknown) {
      showError((err as Error)?.message || 'Erro ao salvar');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (g: HubServiceGroupRow) => {
    if (!clinicId || !canWrite) return;
    const n = g.service_count ?? 0;
    if (n > 0) {
      showError(
        `Este grupo está em uso por ${serviceCountLabel(n)}. Arquive o grupo para ocultá-lo em novos serviços, ou mude o grupo desses serviços antes de excluir.`,
      );
      return;
    }
    showConfirm(`Excluir o grupo "${g.name}"? Esta ação não pode ser desfeita.`, () => {
      void (async () => {
        try {
          await hubServiceGroupsApi.remove(g.id, clinicId);
          showSuccess('Grupo excluído');
          if (selectedId === g.id) {
            setSelectedId(null);
            setCreating(false);
          }
          await load();
        } catch (e: unknown) {
          showError((e as Error)?.message || 'Erro ao excluir');
        }
      })();
    }, 'Excluir');
  };

  const handleSetArchived = (g: HubServiceGroupRow, archived: boolean) => {
    if (!clinicId || !canWrite) return;
    const title = archived ? `Arquivar o grupo "${g.name}"?` : `Restaurar o grupo "${g.name}"?`;
    const detail = archived
      ? 'Ele deixa de aparecer ao escolher o grupo em novos serviços. Os serviços que já usam este grupo continuam iguais.'
      : 'O grupo volta a aparecer na criação de novos serviços.';
    showConfirm(`${title} ${detail}`, () => {
      void (async () => {
        try {
          await hubServiceGroupsApi.patch(g.id, { clinic_id: clinicId, archived });
          showSuccess(archived ? 'Grupo arquivado' : 'Grupo restaurado');
          await load();
        } catch (e: unknown) {
          showError((e as Error)?.message || 'Erro ao atualizar');
        }
      })();
    }, archived ? 'Arquivar' : 'Restaurar');
  };

  const moveSelected = async (dir: -1 | 1) => {
    if (!clinicId || !canWrite || !selectedGroup || creating || isDirty) return;
    const i = orderedGroups.findIndex((g) => g.id === selectedGroup.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= orderedGroups.length) return;
    const a = orderedGroups[i];
    const b = orderedGroups[j];
    const orderA = a.display_order ?? 0;
    const orderB = b.display_order ?? 0;
    setMoving(true);
    try {
      if (orderA === orderB) {
        await hubServiceGroupsApi.patch(a.id, { clinic_id: clinicId, display_order: (j + 1) * 10 });
        await hubServiceGroupsApi.patch(b.id, { clinic_id: clinicId, display_order: (i + 1) * 10 });
      } else {
        await hubServiceGroupsApi.patch(a.id, { clinic_id: clinicId, display_order: orderB });
        await hubServiceGroupsApi.patch(b.id, { clinic_id: clinicId, display_order: orderA });
      }
      await load();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao reordenar');
    } finally {
      setMoving(false);
    }
  };

  const savePuppySetting = useCallback(async () => {
    if (!clinicId || !canAgendaPrefsWrite) return;
    const n = Math.min(24, Math.max(1, Math.round(Number(puppyMaxMonths)) || 8));
    setPuppySaving(true);
    try {
      const res = await hubClinicSettingsApi.patch(clinicId, { pet_puppy_max_months: n });
      setPuppyMaxMonths(res.settings.pet_puppy_max_months);
      setSavedPuppyMaxMonths(res.settings.pet_puppy_max_months);
      showSuccess('Preferência de filhotes atualizada.');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao salvar');
    } finally {
      setPuppySaving(false);
    }
  }, [clinicId, canAgendaPrefsWrite, puppyMaxMonths, showError, showSuccess]);

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!permLoading && !clinicId) {
    return <p className="hub-clientes__muted">Selecione uma clínica.</p>;
  }

  if (permLoading) {
    return <p className="hub-clientes__muted">Carregando permissões…</p>;
  }

  if (!accessAllowed) {
    return <Navigate to={HUB_SETTINGS_BASE} replace />;
  }

  const editorAccent = creating
    ? draft.color
    : selectedGroup
      ? groupAccent({ color: draft.color || selectedGroup.color, slug: selectedGroup.slug })
      : '#c86a4d';
  const selectedIndex = selectedGroup
    ? orderedGroups.findIndex((g) => g.id === selectedGroup.id)
    : -1;
  const showEditor = creating || Boolean(selectedGroup);

  return (
    <div className="hub-sg">
      <header className="hub-sg__intro">
        <h2 className="hub-sg__intro-title">Serviços e funções</h2>
        <p className="hub-sg__intro-text">
          Organize os grupos da clínica, a cor na agenda e as funções da equipe que atendem cada
          grupo. O catálogo de serviços continua em{' '}
          <Link to="/hub/servicos/servicos">Serviços</Link>.
        </p>
      </header>

      <div className="hub-sg__toolbar">
        <label className="hub-sg__search">
          <span className="hub-sg__search-icon" aria-hidden>
            <Search size={16} strokeWidth={2} />
          </span>
          <input
            type="search"
            placeholder="Buscar grupo ou função…"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Buscar grupo ou função"
          />
        </label>
        <div className="hub-sg__chips" role="group" aria-label="Filtrar grupos">
          {(
            [
              ['active', 'Ativos'],
              ['archived', `Arquivados${archivedCount ? ` (${archivedCount})` : ''}`],
              ['all', 'Todos'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`hub-sg__chip${statusFilter === id ? ' hub-sg__chip--on' : ''}`}
              aria-pressed={statusFilter === id}
              onClick={() => setStatusFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {canWrite ? (
          <button type="button" className="hub-sg__new-btn" onClick={openCreate}>
            <Plus size={16} strokeWidth={2.25} aria-hidden />
            Novo grupo
          </button>
        ) : null}
      </div>

      <HubRefreshingBanner show={refreshing} label="Atualizando grupos…" />
      {loading && groups.length === 0 ? (
        <HubLoading variant="block" label="Carregando grupos…" />
      ) : (
        <div className="hub-sg__layout">
          <div className="hub-sg__list" role="listbox" aria-label="Grupos de serviço">
            {filteredGroups.length === 0 ? (
              <p className="hub-sg__list-empty">
                {groups.length === 0
                  ? 'Ainda não há grupos. Aguarde a sincronização ou crie um grupo.'
                  : searchQuery.trim()
                    ? 'Nenhum grupo corresponde à busca.'
                    : statusFilter === 'archived'
                      ? 'Nenhum grupo arquivado.'
                      : 'Nenhum grupo neste filtro.'}
              </p>
            ) : (
              filteredGroups.map((g) => {
                const accent = groupAccent(g);
                const on = !creating && selectedId === g.id;
                const archived = Boolean(g.archived_at);
                const fns = (g.job_functions ?? []).map(jobFunctionLabel);
                return (
                  <button
                    key={g.id}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={`hub-sg__item${on ? ' hub-sg__item--on' : ''}${
                      archived ? ' hub-sg__item--archived' : ''
                    }`}
                    style={{ ['--hub-sg-accent' as string]: accent } as React.CSSProperties}
                    onClick={() => requestSelect(g)}
                  >
                    <span
                      className="hub-sg__item-icon"
                      style={{ background: hexToSoftFill(accent, 0.22), color: accent }}
                    >
                      <ServiceGroupIcon group={g.slug || 'outros'} color={accent} size={18} />
                    </span>
                    <span className="hub-sg__item-body">
                      <span className="hub-sg__item-name">{g.name}</span>
                      <span className="hub-sg__item-meta">
                        {archived ? 'Arquivado · ' : ''}
                        {serviceCountLabel(g.service_count ?? 0)}
                        {fns.length > 0 ? ` · ${fns.slice(0, 2).join(', ')}` : ' · Sem função'}
                        {fns.length > 2 ? ` +${fns.length - 2}` : ''}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {showEditor ? (
            <form
              className={`hub-sg__editor${isDirty ? ' hub-sg__editor--dirty' : ''}`}
              style={{ ['--hub-sg-accent' as string]: editorAccent } as React.CSSProperties}
              onSubmit={(e) => void handleSave(e)}
            >
              <div className="hub-sg__editor-header">
                <span
                  className="hub-sg__editor-icon"
                  style={{ background: hexToSoftFill(editorAccent, 0.22), color: editorAccent }}
                >
                  <ServiceGroupIcon
                    group={creating ? slugPreview || 'outros' : selectedGroup?.slug || 'outros'}
                    color={editorAccent}
                    size={18}
                  />
                </span>
                <div className="hub-sg__editor-heading">
                  <div className="hub-sg__editor-title-row">
                    <h3 className="hub-sg__editor-title">
                      {creating ? 'Novo grupo' : selectedGroup?.name}
                    </h3>
                    {selectedGroup?.archived_at ? (
                      <span className="hub-sg__badge hub-sg__badge--archived">Arquivado</span>
                    ) : null}
                    {isDirty ? <span className="hub-sg__badge hub-sg__badge--dirty">Não salvo</span> : null}
                  </div>
                  <p className="hub-sg__editor-sub">
                    {creating
                      ? 'Defina o nome, a cor e quem pode realizar os serviços deste grupo.'
                      : `${serviceCountLabel(selectedGroup?.service_count ?? 0)} neste grupo`}
                  </p>
                </div>
                {!creating && selectedGroup && canWrite ? (
                  <div className="hub-sg__order">
                    <button
                      type="button"
                      className="hub-sg__icon-btn"
                      aria-label="Mover grupo para cima"
                      disabled={moving || isDirty || selectedIndex <= 0}
                      onClick={() => void moveSelected(-1)}
                    >
                      <ArrowUp size={16} />
                    </button>
                    <button
                      type="button"
                      className="hub-sg__icon-btn"
                      aria-label="Mover grupo para baixo"
                      disabled={moving || isDirty || selectedIndex < 0 || selectedIndex >= orderedGroups.length - 1}
                      onClick={() => void moveSelected(1)}
                    >
                      <ArrowDown size={16} />
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="hub-sg__editor-body">
                <section>
                  <h4 className="hub-sg__section-title">Identificação</h4>
                  <div className="hub-sg__fields">
                    <div className="hub-sg__field">
                      <label className="hub-sg__label" htmlFor="grp-name">
                        Nome
                      </label>
                      <input
                        id="grp-name"
                        className="hub-sg__input"
                        value={draft.name}
                        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                        placeholder="Ex.: Banho & Tosa"
                        disabled={!canWrite}
                      />
                    </div>
                    {creating ? (
                      <div className="hub-sg__field">
                        <label className="hub-sg__label" htmlFor="grp-slug">
                          Código interno (opcional)
                        </label>
                        <input
                          id="grp-slug"
                          className="hub-sg__input"
                          value={draft.slug}
                          onChange={(e) => setDraft((d) => ({ ...d, slug: e.target.value }))}
                          placeholder="Gerado a partir do nome"
                          disabled={!canWrite}
                        />
                        <p className="hub-sg__hint">Pré-visualização: {slugPreview || '…'}</p>
                      </div>
                    ) : (
                      <div className="hub-sg__field">
                        <span className="hub-sg__label">Código interno</span>
                        <p className="hub-sg__code">{selectedGroup?.slug}</p>
                        <p className="hub-sg__hint">Não muda depois da criação.</p>
                      </div>
                    )}
                    <div className="hub-sg__field hub-sg__field--full">
                      <label className="hub-sg__label" htmlFor="grp-desc">
                        Descrição (opcional)
                      </label>
                      <textarea
                        id="grp-desc"
                        className="hub-sg__textarea"
                        rows={2}
                        value={draft.description}
                        onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                        placeholder="Ex.: serviços de estética e banho"
                        disabled={!canWrite}
                      />
                    </div>
                  </div>
                </section>

                <section>
                  <h4 className="hub-sg__section-title">Cor na agenda</h4>
                  <p className="hub-sg__section-help">
                    Essa cor aparece nos horários e nas listagens deste grupo.
                  </p>
                  <div className="hub-sg__swatches" role="list">
                    {AGENDA_SWATCHES.map((hex) => {
                      const selected = draft.color.trim().toLowerCase() === hex.toLowerCase();
                      return (
                        <button
                          key={hex}
                          type="button"
                          className={`hub-sg__swatch${selected ? ' hub-sg__swatch--on' : ''}`}
                          style={{ backgroundColor: hex }}
                          title={hex}
                          disabled={!canWrite}
                          onClick={() => setDraft((d) => ({ ...d, color: hex }))}
                          aria-label={`Cor ${hex}`}
                          aria-pressed={selected}
                        >
                          {selected ? (
                            <span className="hub-sg__swatch-check">
                              <Check size={16} strokeWidth={3} />
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  <div className="hub-sg__color-row">
                    <input
                      type="color"
                      value={/^#[0-9A-Fa-f]{6}$/.test(draft.color.trim()) ? draft.color.trim() : '#f0642f'}
                      onChange={(e) => setDraft((d) => ({ ...d, color: e.target.value }))}
                      aria-label="Escolher cor personalizada"
                      disabled={!canWrite}
                    />
                    <span className="hub-sg__hint">Cor personalizada</span>
                  </div>
                </section>

                <section>
                  <h4 className="hub-sg__section-title">Funções da equipe</h4>
                  <p className="hub-sg__section-help">
                    A agenda usa essas funções para sugerir profissionais ao marcar um serviço deste
                    grupo.
                  </p>
                  <div className="hub-sg__fn-grid">
                    {HUB_JOB_FUNCTION_OPTIONS.map((opt) => {
                      const on = draft.job_functions.includes(opt.value);
                      return (
                        <div key={opt.value} className={`hub-sg__fn${on ? ' hub-sg__fn--on' : ''}`}>
                          <HubCheckbox
                            checked={on}
                            disabled={!canWrite}
                            onChange={() => toggleDraftJobFunction(opt.value)}
                          >
                            <span className="hub-sg__fn-text">
                              <span className="hub-sg__fn-label">{opt.label}</span>
                              <span className="hub-sg__fn-desc">{opt.description}</span>
                            </span>
                          </HubCheckbox>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {!creating && selectedGroup && clinicId ? (
                  <ServiceGroupAddonsEditor
                    key={selectedGroup.id}
                    ref={addonsRef}
                    groupId={selectedGroup.id}
                    clinicId={clinicId}
                    canWrite={canWrite}
                    hideSave
                    onDirtyChange={setAddonsDirty}
                  />
                ) : null}

                {canWrite ? (
                  <div className="hub-sg__actions">
                    <button
                      type="submit"
                      className="hub-clientes__btn hub-clientes__btn--primary"
                      disabled={saving || (!creating && !isDirty) || (creating && !draft.name.trim())}
                    >
                      {saving ? 'Salvando…' : creating ? 'Criar grupo' : 'Salvar'}
                    </button>
                    {creating || isDirty ? <HubCancelButton onClick={cancelEdit} /> : null}
                    {!creating && selectedGroup ? (
                      <div className="hub-sg__danger">
                        {selectedGroup.archived_at ? (
                          <button
                            type="button"
                            className="hub-sg__text-btn"
                            onClick={() => handleSetArchived(selectedGroup, false)}
                          >
                            <ArchiveRestore size={14} />
                            Restaurar
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="hub-sg__text-btn"
                            onClick={() => handleSetArchived(selectedGroup, true)}
                          >
                            <Archive size={14} />
                            Arquivar
                          </button>
                        )}
                        <button
                          type="button"
                          className="hub-sg__text-btn hub-sg__text-btn--danger"
                          disabled={(selectedGroup.service_count ?? 0) > 0}
                          title={
                            (selectedGroup.service_count ?? 0) > 0
                              ? 'Não é possível excluir um grupo com serviços. Arquive para ocultá-lo.'
                              : 'Excluir grupo'
                          }
                          onClick={() => handleDelete(selectedGroup)}
                        >
                          <Trash2 size={14} />
                          Excluir
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </form>
          ) : (
            <div className="hub-sg__state">Selecione um grupo para ver os detalhes.</div>
          )}
        </div>
      )}

      <section className={`hub-sg__pref${puppyDirty ? ' hub-sg__pref--dirty' : ''}`}>
        <div className="hub-sg__pref-header">
          <div className="hub-sg__pref-icon" aria-hidden>
            <Baby size={18} strokeWidth={1.75} />
          </div>
          <div>
            <div className="hub-sg__editor-title-row">
              <h3 className="hub-sg__editor-title">Idade de filhote</h3>
              {puppyDirty ? <span className="hub-sg__badge hub-sg__badge--dirty">Não salvo</span> : null}
            </div>
            <p className="hub-sg__editor-sub">
              Pets com menos meses do que este limite, na data do agendamento, usam o preço de
              filhote quando a tabela do serviço tiver essa faixa. O padrão é 8 meses.
            </p>
          </div>
        </div>
        <div className="hub-sg__pref-body">
          {canAgendaPrefsRead ? (
            <>
              <div className="hub-sg__pref-field">
                <label className="hub-sg__label" htmlFor="hub-puppy-max-months">
                  Meses máximos como filhote (1–24)
                </label>
                <input
                  id="hub-puppy-max-months"
                  type="number"
                  min={1}
                  max={24}
                  step={1}
                  className="hub-sg__input"
                  value={puppyMaxMonths}
                  onChange={(e) => setPuppyMaxMonths(Number(e.target.value))}
                  disabled={puppyLoading || !canAgendaPrefsWrite}
                />
              </div>
              {canAgendaPrefsWrite ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--primary"
                  onClick={() => void savePuppySetting()}
                  disabled={puppySaving || puppyLoading || !puppyDirty}
                >
                  {puppySaving ? 'Salvando…' : 'Salvar'}
                </button>
              ) : null}
            </>
          ) : (
            <p className="hub-clientes__muted">Você não tem permissão para ver ou alterar esta preferência.</p>
          )}
        </div>
      </section>
    </div>
  );
};

export default HubServicosConfigPage;
