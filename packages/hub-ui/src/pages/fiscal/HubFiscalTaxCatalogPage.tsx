import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Layers, Plus, Search } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  type HubFiscalEmitter,
  type HubFiscalTaxCatalogStatusItem,
  type HubFiscalTaxCoverageResponse,
  type HubFiscalTaxProfile,
  type HubFiscalTaxProfileVersion,
} from '../../api/hubFiscalApi';
import { hubServiceGroupsApi, type HubServiceGroupRow } from '../../api/hubServiceGroupsApi';
import { HubSearchableCombobox, type HubComboboxOption } from '../../components/HubSearchableCombobox';
import { HubCheckbox } from '../../components/HubCheckbox';
import { HubSidePanel } from '../../components/HubSidePanel';
import { HubCancelButton } from '../../components/HubCancelButton';
import { HubLoading } from '../../components/HubLoading';
import HubFiscalCatalogBindingBlock from './HubFiscalCatalogBindingBlock';
import { formatFiscalCnpj, formatFiscalDate, formatFiscalDateOnly } from './fiscalUiLabels';

type CatalogKind = 'service' | 'product';
type AttentionFilter = 'attention' | 'ready' | 'deferred' | 'all';

function situationLabel(item: HubFiscalTaxCatalogStatusItem): string {
  if (item.outcome === 'ready') {
    return item.resolution_origin === 'service_group_default' ? 'Usa o padrão do grupo' : 'Pronto';
  }
  if (item.outcome === 'deferred') return 'Deixado para depois';
  if (item.outcome === 'unapproved' || item.outcome === 'invalid_codes') return 'Perfil incompleto';
  return 'Sem tributação';
}

function situationTone(item: HubFiscalTaxCatalogStatusItem): 'ok' | 'pending' | 'blocked' {
  if (item.outcome === 'ready') return 'ok';
  if (item.outcome === 'deferred') return 'pending';
  return 'blocked';
}

function draftNeedsCodes(
  profile: HubFiscalTaxProfile,
  draft: NonNullable<HubFiscalTaxProfile['current_version']>,
): boolean {
  if (profile.target_model === 'nfse') {
    return !(draft.c_trib_nac ?? '').trim();
  }
  if (profile.target_model === 'nfce') {
    return !(draft.ncm ?? '').trim() || !(draft.cfop ?? '').trim() || !(draft.csosn ?? '').trim();
  }
  return true;
}

const emptyDraftCodes = {
  c_trib_nac: '',
  ncm: '',
  cfop: '',
  csosn: '',
  accountant_reference: '',
};

function coverageFromItems(
  clinicId: string,
  emitterId: string,
  items: HubFiscalTaxCatalogStatusItem[],
): HubFiscalTaxCoverageResponse {
  const services = items.filter((i) => i.kind === 'service');
  const products = items.filter((i) => i.kind === 'product');
  const isInvalid = (o: string) =>
    o === 'unapproved' || o === 'invalid_codes' || o === 'missing_profile';
  const isPending = (o: string) => !isInvalid(o) && o !== 'ready' && o !== 'deferred';
  return {
    clinic_id: clinicId,
    emitter_id: emitterId,
    services: {
      total: services.length,
      ready_specific: services.filter(
        (s) => s.outcome === 'ready' && s.resolution_origin === 'service_specific',
      ).length,
      ready_inherited: services.filter(
        (s) => s.outcome === 'ready' && s.resolution_origin === 'service_group_default',
      ).length,
      deferred: services.filter((s) => s.outcome === 'deferred').length,
      pending: services.filter((s) => isPending(s.outcome)).length,
      invalid: services.filter((s) => isInvalid(s.outcome)).length,
    },
    products: {
      total: products.length,
      ready: products.filter((p) => p.outcome === 'ready').length,
      deferred: products.filter((p) => p.outcome === 'deferred').length,
      pending: products.filter((p) => isPending(p.outcome)).length,
      invalid: products.filter((p) => isInvalid(p.outcome)).length,
    },
    fatia_5_operational_integration: false,
  };
}

const VERSION_STATUS_LABEL: Record<string, string> = {
  draft: 'Rascunho',
  approved: 'Liberada',
  superseded: 'Substituída',
};

/** Rascunho pendente; pode coexistir com a versão aprovada em vigor. */
function pendingDraft(p: HubFiscalTaxProfile) {
  if (p.draft_version) return p.draft_version;
  return p.current_version?.approval_status === 'draft' ? p.current_version : null;
}

const HubFiscalTaxCatalogPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [emitterId, setEmitterId] = useState('');
  const [coverage, setCoverage] = useState<HubFiscalTaxCoverageResponse | null>(null);
  const [profiles, setProfiles] = useState<HubFiscalTaxProfile[]>([]);
  const [groups, setGroups] = useState<HubServiceGroupRow[]>([]);
  const [groupLinks, setGroupLinks] = useState<Record<string, string>>({});
  const [items, setItems] = useState<HubFiscalTaxCatalogStatusItem[]>([]);

  const [kind, setKind] = useState<CatalogKind>('service');
  const [attention, setAttention] = useState<AttentionFilter>('attention');
  const [groupFilter, setGroupFilter] = useState('');
  const [search, setSearch] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [batchProfileId, setBatchProfileId] = useState('');

  const [configureItem, setConfigureItem] = useState<HubFiscalTaxCatalogStatusItem | null>(null);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(false);

  // Novo perfil — fluxo curto (sem perguntar modelo técnico)
  const [newName, setNewName] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newKind, setNewKind] = useState<'service' | 'product'>('service');
  const [draftCodes, setDraftCodes] = useState(emptyDraftCodes);
  const [creatingProfile, setCreatingProfile] = useState(false);
  const [completingProfileId, setCompletingProfileId] = useState<string | null>(null);
  const [completeCodes, setCompleteCodes] = useState(emptyDraftCodes);
  const [versioningProfileId, setVersioningProfileId] = useState<string | null>(null);
  const [versionCodes, setVersionCodes] = useState(emptyDraftCodes);
  const [versionEffectiveFrom, setVersionEffectiveFrom] = useState('');
  const [historyProfileId, setHistoryProfileId] = useState<string | null>(null);
  const [historyVersions, setHistoryVersions] = useState<HubFiscalTaxProfileVersion[] | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<boolean> => {
    if (!clinicId || !emitterId) return false;
    setBusy(true);
    setError(null);
    try {
      // Status já resolve cada item; derivamos a cobertura no cliente para evitar N+1 duplicado.
      const [prof, grp, links, status] = await Promise.all([
        hubFiscalApi.listTaxProfiles(clinicId, emitterId),
        hubServiceGroupsApi.list(clinicId, true),
        hubFiscalApi.listCatalogTaxLinks(clinicId, emitterId),
        hubFiscalApi.listTaxCatalogStatus(clinicId, {
          emitterId,
          kind: 'all',
        }),
      ]);
      const nextItems = status.items ?? [];
      setProfiles(prof.profiles ?? []);
      setGroups((grp.service_groups ?? []).filter((g) => !g.archived_at));
      const map: Record<string, string> = {};
      for (const l of links.links ?? []) {
        const gid = l.hub_service_group_id as string | null;
        const pid = l.fiscal_tax_profile_id as string | null;
        if (gid && pid) map[gid] = pid;
      }
      setGroupLinks(map);
      setItems(nextItems);
      setCoverage(coverageFromItems(clinicId, emitterId, nextItems));
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível carregar a tributação.');
      return false;
    } finally {
      setBusy(false);
      setLoading(false);
    }
  }, [clinicId, emitterId]);

  useEffect(() => {
    if (!clinicId) {
      setLoading(false);
      return;
    }
    hubFiscalApi
      .listEmitters(clinicId)
      .then((r) => {
        const list = r.emitters ?? [];
        setEmitters(list);
        if (list[0]) setEmitterId((prev) => prev || list[0]!.id);
        if (list.length === 0) setLoading(false);
      })
      .catch(() => {
        setEmitters([]);
        setLoading(false);
      });
  }, [clinicId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const emitterOptions = useMemo(
    (): HubComboboxOption[] =>
      emitters.map((e) => ({
        value: e.id,
        label: `${e.legal_name} · ${formatFiscalCnpj(e.cnpj)}`,
        searchText: e.cnpj,
      })),
    [emitters],
  );

  const groupOptions = useMemo(
    (): HubComboboxOption[] => [
      { value: '', label: 'Todos os grupos' },
      ...groups.map((g) => ({ value: g.slug, label: g.name, searchText: g.slug })),
    ],
    [groups],
  );

  const approvedForKind = useMemo(() => {
    const model = kind === 'service' ? 'nfse' : 'nfce';
    return profiles.filter((p) => p.has_approved_version && p.target_model === model);
  }, [profiles, kind]);

  const approvedNfse = useMemo(
    () => profiles.filter((p) => p.has_approved_version && p.target_model === 'nfse'),
    [profiles],
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (item.kind !== kind) return false;
      if (kind === 'service' && groupFilter && item.service_group !== groupFilter) return false;
      if (q) {
        const hay = `${item.name} ${item.code ?? ''} ${item.service_group ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (attention === 'attention') {
        return item.outcome !== 'ready' && item.outcome !== 'deferred';
      }
      if (attention === 'ready') return item.outcome === 'ready';
      if (attention === 'deferred') return item.outcome === 'deferred';
      return true;
    });
  }, [items, kind, groupFilter, search, attention]);

  const pendingCount = useMemo(() => {
    const list = items.filter((i) => i.kind === kind);
    return list.filter((i) => i.outcome !== 'ready' && i.outcome !== 'deferred').length;
  }, [items, kind]);

  const onBatch = async () => {
    if (!clinicId || !emitterId || !batchProfileId || selectedIds.length === 0) return;
    const appliedIds = [...selectedIds];
    const profile = profiles.find((p) => p.id === batchProfileId) ?? null;
    setBusy(true);
    setError(null);
    try {
      await hubFiscalApi.batchCatalogTaxLinks(clinicId, {
        emitter_id: emitterId,
        fiscal_tax_profile_id: batchProfileId,
        hub_service_type_ids: kind === 'service' ? selectedIds : undefined,
        hub_inventory_item_ids: kind === 'product' ? selectedIds : undefined,
      });
      // Patch otimista: o filtro "Pendentes" esconderia itens que viraram ready.
      const optimisticItems = items.map((item) =>
        appliedIds.includes(item.id)
          ? {
              ...item,
              outcome: 'ready' as const,
              binding_mode: 'specific' as const,
              resolution_origin:
                kind === 'service'
                  ? ('service_specific' as const)
                  : ('inventory_item' as const),
              profile_id: batchProfileId,
              profile_name: profile?.name ?? item.profile_name,
              version_id: profile?.current_version?.id ?? item.version_id,
              guidance: 'Perfil tributário vinculado.',
            }
          : item,
      );
      setItems(optimisticItems);
      setCoverage(coverageFromItems(clinicId, emitterId, optimisticItems));
      setAttention('ready');
      setOk(`${appliedIds.length} itens atualizados. Mostrando os prontos.`);
      setSelectedIds([]);
      setBatchMode(false);
      setBatchProfileId('');
      const refreshed = await reload();
      if (!refreshed) {
        setOk(null);
        setError(
          'Os vínculos foram salvos, mas a lista não recarregou. Abra a aba Prontos ou atualize a página.',
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível associar em lote.');
    } finally {
      setBusy(false);
    }
  };

  const onSaveGroupDefault = async (groupId: string, profileId: string) => {
    if (!clinicId || !emitterId) return;
    setBusy(true);
    setError(null);
    try {
      if (!profileId) {
        await hubFiscalApi.upsertCatalogTaxLink(clinicId, {
          emitter_id: emitterId,
          binding_mode: 'inherit',
          hub_service_group_id: groupId,
        });
      } else {
        await hubFiscalApi.upsertCatalogTaxLink(clinicId, {
          emitter_id: emitterId,
          binding_mode: 'specific',
          fiscal_tax_profile_id: profileId,
          hub_service_group_id: groupId,
        });
      }
      setOk('Padrão do grupo atualizado.');
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível salvar o padrão.');
    } finally {
      setBusy(false);
    }
  };

  const onCreateAndReviewProfile = async () => {
    if (!clinicId || !emitterId) return;
    const name = newName.trim();
    if (!name) {
      setError('Informe um nome para o perfil.');
      return;
    }
    if (newKind === 'service' && !draftCodes.c_trib_nac.trim()) {
      setError('Informe o código tributário nacional (cTribNac) antes de criar e liberar.');
      return;
    }
    if (
      newKind === 'product' &&
      (!draftCodes.ncm.trim() || !draftCodes.cfop.trim() || !draftCodes.csosn.trim())
    ) {
      setError('Informe NCM, CFOP e CSOSN antes de criar e liberar.');
      return;
    }
    setCreatingProfile(true);
    setError(null);
    try {
      const created = await hubFiscalApi.createTaxProfile(clinicId, {
        emitter_id: emitterId,
        code: newCode.trim() || name,
        name,
        profile_kind: newKind,
        target_model: newKind === 'service' ? 'nfse' : 'nfce',
      });
      const versionRes = await hubFiscalApi.createTaxProfileVersion(clinicId, created.profile.id, {
        c_trib_nac: draftCodes.c_trib_nac || undefined,
        ncm: draftCodes.ncm || undefined,
        cfop: draftCodes.cfop || undefined,
        csosn: draftCodes.csosn || undefined,
        accountant_reference: draftCodes.accountant_reference || undefined,
      });
      await hubFiscalApi.approveTaxProfileVersion(clinicId, created.profile.id, versionRes.version.id, {
        accountant_reference: draftCodes.accountant_reference || undefined,
      });
      setOk(`Perfil “${name}” criado e liberado para homologação.`);
      setNewName('');
      setNewCode('');
      setDraftCodes(emptyDraftCodes);
      await reload();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'Não foi possível criar o perfil. Confira se os códigos mínimos estão preenchidos.',
      );
      await reload();
    } finally {
      setCreatingProfile(false);
    }
  };

  const openCompleteDraft = (profile: HubFiscalTaxProfile) => {
    const draft = pendingDraft(profile);
    setCompletingProfileId(profile.id);
    setCompleteCodes({
      c_trib_nac: draft?.c_trib_nac ?? '',
      ncm: draft?.ncm ?? '',
      cfop: draft?.cfop ?? '',
      csosn: draft?.csosn ?? '',
      accountant_reference: draft?.accountant_reference ?? '',
    });
    setError(null);
  };

  const onCompleteAndApproveDraft = async (profile: HubFiscalTaxProfile) => {
    const pending = pendingDraft(profile);
    if (!clinicId || !pending) return;
    if (profile.target_model === 'nfse' && !completeCodes.c_trib_nac.trim()) {
      setError('Informe o código tributário nacional (cTribNac) para liberar.');
      return;
    }
    if (
      profile.target_model === 'nfce' &&
      (!completeCodes.ncm.trim() || !completeCodes.cfop.trim() || !completeCodes.csosn.trim())
    ) {
      setError('Informe NCM, CFOP e CSOSN para liberar.');
      return;
    }
    const confirmed = window.confirm(
      'Salvar os códigos e liberar esta versão para homologação? Isso não substitui o parecer contábil de produção.',
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      const versionId = pending.id;
      await hubFiscalApi.updateTaxProfileDraftVersion(clinicId, profile.id, versionId, {
        c_trib_nac: completeCodes.c_trib_nac || null,
        ncm: completeCodes.ncm || null,
        cfop: completeCodes.cfop || null,
        csosn: completeCodes.csosn || null,
        accountant_reference: completeCodes.accountant_reference || null,
      });
      await hubFiscalApi.approveTaxProfileVersion(clinicId, profile.id, versionId, {
        accountant_reference: completeCodes.accountant_reference || undefined,
      });
      setCompletingProfileId(null);
      setCompleteCodes(emptyDraftCodes);
      setOk('Códigos salvos e versão liberada para homologação.');
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível completar e liberar o perfil.');
    } finally {
      setBusy(false);
    }
  };

  const onApproveExistingDraft = async (profileId: string, versionId: string) => {
    if (!clinicId) return;
    const confirmed = window.confirm(
      'Liberar esta versão para uso na homologação? Isso não substitui o parecer contábil de produção.',
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      await hubFiscalApi.approveTaxProfileVersion(clinicId, profileId, versionId);
      setOk('Versão liberada para homologação.');
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível liberar a versão.');
    } finally {
      setBusy(false);
    }
  };

  const openNewVersion = (profile: HubFiscalTaxProfile) => {
    const current = profile.current_version;
    setVersioningProfileId(profile.id);
    setCompletingProfileId(null);
    setVersionCodes({
      c_trib_nac: current?.c_trib_nac ?? '',
      ncm: current?.ncm ?? '',
      cfop: current?.cfop ?? '',
      csosn: current?.csosn ?? '',
      accountant_reference: current?.accountant_reference ?? '',
    });
    setVersionEffectiveFrom('');
    setError(null);
  };

  const toggleHistory = async (profile: HubFiscalTaxProfile) => {
    if (!clinicId) return;
    if (historyProfileId === profile.id) {
      setHistoryProfileId(null);
      return;
    }
    setHistoryProfileId(profile.id);
    setHistoryVersions(null);
    setHistoryError(null);
    try {
      const res = await hubFiscalApi.listTaxProfileVersions(clinicId, profile.id);
      setHistoryVersions([...res.versions].sort((a, b) => b.version_no - a.version_no));
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : 'Não foi possível carregar o histórico.');
    }
  };

  const onCreateAndApproveNewVersion = async (profile: HubFiscalTaxProfile) => {
    if (!clinicId) return;
    if (profile.target_model === 'nfse' && !versionCodes.c_trib_nac.trim()) {
      setError('Informe o código tributário nacional (cTribNac) na nova versão.');
      return;
    }
    if (
      profile.target_model === 'nfce' &&
      (!versionCodes.ncm.trim() || !versionCodes.cfop.trim() || !versionCodes.csosn.trim())
    ) {
      setError('Informe NCM, CFOP e CSOSN na nova versão.');
      return;
    }
    const confirmed = window.confirm(
      versionEffectiveFrom
        ? `Criar e liberar uma nova versão válida a partir de ${formatFiscalDateOnly(versionEffectiveFrom)}? Até lá, a versão atual continua valendo.`
        : 'Criar e liberar uma nova versão deste perfil? A versão anterior deixa de valer a partir de agora.',
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      const versionRes = await hubFiscalApi.createTaxProfileVersion(clinicId, profile.id, {
        c_trib_nac: versionCodes.c_trib_nac || undefined,
        ncm: versionCodes.ncm || undefined,
        cfop: versionCodes.cfop || undefined,
        csosn: versionCodes.csosn || undefined,
        accountant_reference: versionCodes.accountant_reference || undefined,
        effective_from: versionEffectiveFrom || undefined,
      });
      const approved = await hubFiscalApi.approveTaxProfileVersion(clinicId, profile.id, versionRes.version.id, {
        accountant_reference: versionCodes.accountant_reference || undefined,
      });
      setVersioningProfileId(null);
      setVersionCodes(emptyDraftCodes);
      setVersionEffectiveFrom('');
      setOk(
        approved.version.scheduled
          ? `Nova versão do perfil “${profile.name}” (v${versionRes.version.version_no}) agendada para ${formatFiscalDate(approved.version.effective_from)}.`
          : `Nova versão do perfil “${profile.name}” liberada (v${versionRes.version.version_no}).`,
      );
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível criar a nova versão.');
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const onDeleteDraftProfile = async (profile: HubFiscalTaxProfile) => {
    if (!clinicId) return;
    const confirmed = window.confirm(
      `Remover o perfil “${profile.name}”? Só é permitido enquanto ele não tiver sido liberado.`,
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      await hubFiscalApi.deleteTaxProfile(clinicId, profile.id);
      if (completingProfileId === profile.id) {
        setCompletingProfileId(null);
        setCompleteCodes(emptyDraftCodes);
      }
      if (versioningProfileId === profile.id) {
        setVersioningProfileId(null);
        setVersionCodes(emptyDraftCodes);
      }
      setOk(`Perfil “${profile.name}” removido.`);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível remover o perfil.');
    } finally {
      setBusy(false);
    }
  };

  if (!clinicId) {
    return (
      <div className="hub-fiscal__page">
        <p className="hub-fiscal__muted-note">Selecione uma clínica.</p>
      </div>
    );
  }

  if (loading) {
    return <HubLoading label="Carregando perfis e vínculos…" />;
  }

  return (
    <div className="hub-fiscal__page hub-fiscal__catalog">
      <div className="hub-fiscal__header">
        <div>
          <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
            Defina como serviços e produtos são tributados neste emitente. Comece pelos itens
            pendentes — o padrão do grupo cobre o restante.
          </p>
        </div>
        <div className="hub-fiscal__header-actions">
          <button type="button" className="hub-fiscal__btn-secondary" onClick={() => setGroupsOpen(true)}>
            Padrões dos grupos
          </button>
          <button type="button" className="hub-fiscal__btn-primary" onClick={() => setProfilesOpen(true)}>
            <Plus size={16} strokeWidth={2} aria-hidden />
            Novo perfil
          </button>
        </div>
      </div>

      {emitters.length > 1 ? (
        <div className="hub-fiscal__filters">
          <div className="hub-fiscal__filter-field hub-fiscal__filter-field--emitter">
            <span className="hub-date-field__label">Emitente</span>
            <HubSearchableCombobox
              id="fiscal-catalog-emitter"
              className="hub-combobox--clientes"
              value={emitterId}
              onChange={(v) => {
                setEmitterId(v);
                setSelectedIds([]);
                setConfigureItem(null);
              }}
              options={emitterOptions}
              placeholder="Selecione"
            />
          </div>
        </div>
      ) : emitters[0] ? (
        <p className="hub-fiscal__muted-note">
          Emitente: <strong>{emitters[0].legal_name}</strong>
        </p>
      ) : (
        <div className="hub-fiscal__empty">
          <h3 className="hub-fiscal__empty-title">Nenhum emitente</h3>
          <p className="hub-fiscal__empty-text">Cadastre um emitente no onboarding fiscal primeiro.</p>
          <Link to="/hub/fiscal/onboarding" className="hub-fiscal__btn-primary">
            Ir ao onboarding
          </Link>
        </div>
      )}

      {error ? (
        <div className="hub-fiscal__error-box" role="alert">
          {error}
        </div>
      ) : null}
      {ok ? (
        <p className="hub-fiscal__muted-note" role="status">
          {ok}
        </p>
      ) : null}

      {coverage ? (
        <div className="hub-fiscal__catalog-coverage" role="group" aria-label="Resumo da cobertura">
          <button
            type="button"
            className={`hub-fiscal__catalog-stat${attention === 'attention' && kind === 'service' ? ' hub-fiscal__catalog-stat--active' : ''}`}
            onClick={() => {
              setKind('service');
              setAttention('attention');
            }}
          >
            <span className="hub-fiscal__catalog-stat-value">
              {(coverage.services.pending ?? 0) + (coverage.services.invalid ?? 0)}
            </span>
            <span className="hub-fiscal__catalog-stat-label">Serviços pendentes</span>
          </button>
          <button
            type="button"
            className={`hub-fiscal__catalog-stat${attention === 'ready' && kind === 'service' ? ' hub-fiscal__catalog-stat--active' : ''}`}
            onClick={() => {
              setKind('service');
              setAttention('ready');
            }}
          >
            <span className="hub-fiscal__catalog-stat-value">
              {coverage.services.ready_specific + coverage.services.ready_inherited}
            </span>
            <span className="hub-fiscal__catalog-stat-label">Serviços prontos</span>
          </button>
          <button
            type="button"
            className={`hub-fiscal__catalog-stat${attention === 'attention' && kind === 'product' ? ' hub-fiscal__catalog-stat--active' : ''}`}
            onClick={() => {
              setKind('product');
              setAttention('attention');
            }}
          >
            <span className="hub-fiscal__catalog-stat-value">
              {(coverage.products.pending ?? 0) + (coverage.products.invalid ?? 0)}
            </span>
            <span className="hub-fiscal__catalog-stat-label">Produtos pendentes</span>
          </button>
          <button
            type="button"
            className={`hub-fiscal__catalog-stat${attention === 'ready' && kind === 'product' ? ' hub-fiscal__catalog-stat--active' : ''}`}
            onClick={() => {
              setKind('product');
              setAttention('ready');
            }}
          >
            <span className="hub-fiscal__catalog-stat-value">{coverage.products.ready}</span>
            <span className="hub-fiscal__catalog-stat-label">Produtos prontos</span>
          </button>
        </div>
      ) : null}

      <section className="hub-fiscal__card">
        <div className="hub-fiscal__card-head">
          <h2 className="hub-fiscal__card-title">
            <Layers size={18} strokeWidth={1.8} aria-hidden />
            {kind === 'service' ? 'Serviços' : 'Produtos'}
          </h2>
          <div className="hub-fiscal__row-actions">
            {!batchMode ? (
              <button
                type="button"
                className="hub-fiscal__btn-secondary"
                onClick={() => setBatchMode(true)}
                disabled={approvedForKind.length === 0}
              >
                Associar vários
              </button>
            ) : (
              <button
                type="button"
                className="hub-fiscal__btn-secondary"
                onClick={() => {
                  setBatchMode(false);
                  setSelectedIds([]);
                }}
              >
                Cancelar seleção
              </button>
            )}
          </div>
        </div>

        <div className="hub-fiscal__toolbar">
          <div className="hub-fiscal__toolbar-chips">
            <div className="hub-fiscal__filters" role="tablist" aria-label="Tipo">
              <button
                type="button"
                className={`hub-fiscal__filter-chip${kind === 'service' ? ' hub-fiscal__filter-chip--active' : ''}`}
                onClick={() => {
                  setKind('service');
                  setSelectedIds([]);
                }}
              >
                Serviços
              </button>
              <button
                type="button"
                className={`hub-fiscal__filter-chip${kind === 'product' ? ' hub-fiscal__filter-chip--active' : ''}`}
                onClick={() => {
                  setKind('product');
                  setSelectedIds([]);
                }}
              >
                Produtos
              </button>
            </div>
            <div className="hub-fiscal__filters" role="tablist" aria-label="Situação">
              {(
                [
                  ['attention', `Pendentes${pendingCount ? ` (${pendingCount})` : ''}`],
                  ['ready', 'Prontos'],
                  ['deferred', 'Para depois'],
                  ['all', 'Todos'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`hub-fiscal__filter-chip${attention === id ? ' hub-fiscal__filter-chip--active' : ''}`}
                  onClick={() => setAttention(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="hub-fiscal__toolbar-fields">
            {kind === 'service' ? (
              <div className="hub-fiscal__filter-field">
                <span className="hub-date-field__label">Grupo</span>
                <HubSearchableCombobox
                  id="fiscal-catalog-group-filter"
                  className="hub-combobox--clientes"
                  value={groupFilter}
                  onChange={setGroupFilter}
                  options={groupOptions}
                />
              </div>
            ) : null}
            <div className="hub-fiscal__filter-field hub-fiscal__filter-field--grow">
              <span className="hub-date-field__label">Buscar</span>
              <div className="hub-fiscal__search">
                <span className="hub-fiscal__search-icon" aria-hidden>
                  <Search size={18} strokeWidth={2} />
                </span>
                <input
                  type="search"
                  className="hub-fiscal__search-input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Nome ou código"
                  aria-label="Buscar serviços ou produtos"
                />
              </div>
            </div>
          </div>
        </div>

        {batchMode && selectedIds.length > 0 ? (
          <div className="hub-fiscal__catalog-batch">
            <span>{selectedIds.length} selecionado(s)</span>
            <div className="hub-fiscal__filter-field hub-fiscal__filter-field--grow">
              <HubSearchableCombobox
                id="fiscal-catalog-batch-profile"
                className="hub-combobox--clientes"
                value={batchProfileId}
                onChange={setBatchProfileId}
                options={approvedForKind.map((p) => ({
                  value: p.id,
                  label: p.name,
                  searchText: p.code,
                }))}
                placeholder="Escolha o perfil"
              />
            </div>
            <button
              type="button"
              className="hub-fiscal__btn-primary"
              disabled={busy || !batchProfileId}
              onClick={() => void onBatch()}
            >
              {busy ? 'Aplicando…' : 'Aplicar perfil'}
            </button>
          </div>
        ) : null}

        {approvedForKind.length === 0 ? (
          <div className="hub-fiscal__config-hint hub-fiscal__config-hint--actions" role="status">
            <span>
              Ainda não há perfil liberado para {kind === 'service' ? 'serviços' : 'produtos'}.
            </span>
            <button
              type="button"
              className="hub-fiscal__btn-secondary"
              onClick={() => setProfilesOpen(true)}
            >
              Criar o primeiro perfil
            </button>
          </div>
        ) : null}

        {filteredItems.length === 0 ? (
          <div className="hub-fiscal__empty" style={{ padding: '24px 0' }}>
            <h3 className="hub-fiscal__empty-title">
              {attention === 'attention' ? 'Nada pendente por aqui' : 'Nenhum item neste filtro'}
            </h3>
            <p className="hub-fiscal__empty-text">
              {attention === 'attention'
                ? 'Quando surgir um serviço ou produto sem tributação, ele aparece nesta lista.'
                : 'Tente outro filtro ou limpe a busca.'}
            </p>
          </div>
        ) : (
          <ul className="hub-fiscal__list">
            {filteredItems.map((item) => (
              <li key={item.id} className="hub-fiscal__list-item">
                {batchMode ? (
                  <HubCheckbox
                    checked={selectedIds.includes(item.id)}
                    onChange={(checked) => {
                      setSelectedIds((prev) =>
                        checked ? [...prev, item.id] : prev.filter((x) => x !== item.id),
                      );
                    }}
                    ariaLabel={`Selecionar ${item.name}`}
                  />
                ) : null}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p className="hub-fiscal__list-item-title">{item.name}</p>
                  <p className="hub-fiscal__list-item-sub">
                    {[item.service_group, item.profile_name].filter(Boolean).join(' · ') || '—'}
                  </p>
                </div>
                <span className={`hub-fiscal__badge hub-fiscal__badge--${situationTone(item)}`}>
                  {situationLabel(item)}
                </span>
                {!batchMode ? (
                  <button
                    type="button"
                    className="hub-fiscal__btn-secondary"
                    onClick={() => setConfigureItem(item)}
                  >
                    Configurar
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {busy ? (
          <p className="hub-fiscal__muted-note" role="status" aria-live="polite">
            Atualizando lista…
          </p>
        ) : null}
      </section>

      <p className="hub-fiscal__muted-note">
        Homologação não substitui o parecer contábil exigido para produção.{' '}
        <Link to="/hub/fiscal/configuracoes" className="hub-fiscal__link">
          Configurações
        </Link>
      </p>

      {/* Configurar item */}
      <HubSidePanel
        open={Boolean(configureItem)}
        onClose={() => setConfigureItem(null)}
        title={configureItem?.name ?? 'Tributação'}
        subtitle="Escolha como este item será tributado neste emitente."
        size="wide"
        contentKey={configureItem?.id}
      >
        {clinicId && configureItem ? (
          <HubFiscalCatalogBindingBlock
            clinicId={clinicId}
            kind={configureItem.kind}
            targetId={configureItem.id}
            emitterId={emitterId}
            compact
            onSaved={() => {
              setConfigureItem(null);
              setOk('Tributação atualizada.');
              void reload();
            }}
          />
        ) : null}
      </HubSidePanel>

      {/* Perfis */}
      <HubSidePanel
        open={profilesOpen}
        onClose={() => setProfilesOpen(false)}
        title="Perfis tributários"
        subtitle="Crie um perfil, informe os códigos e libere para homologação em um único passo."
        size="wide"
        footer={
          <div className="hub-fiscal__row-actions">
            <HubCancelButton onClick={() => setProfilesOpen(false)} />
            <button
              type="button"
              className="hub-fiscal__btn-primary"
              disabled={creatingProfile || !newName.trim()}
              onClick={() => void onCreateAndReviewProfile()}
            >
              {creatingProfile ? 'Salvando…' : 'Criar e liberar'}
            </button>
          </div>
        }
      >
        <div className="hub-clientes__field">
          <label className="hub-clientes__label" htmlFor="fiscal-profile-new-kind">
            Para
          </label>
          <HubSearchableCombobox
            id="fiscal-profile-new-kind"
            className="hub-combobox--clientes"
            value={newKind}
            onChange={(v) => setNewKind(v as 'service' | 'product')}
            options={[
              { value: 'service', label: 'Serviços (nota de serviço)' },
              { value: 'product', label: 'Produtos (nota de produto)' },
            ]}
          />
        </div>
        <div className="hub-clientes__field">
          <label className="hub-clientes__label">Nome</label>
          <input
            className="hub-clientes__input"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Ex.: Banho e tosa — padrão"
          />
        </div>
        <div className="hub-clientes__field">
          <label className="hub-clientes__label">Código interno (opcional)</label>
          <input
            className="hub-clientes__input"
            value={newCode}
            onChange={(e) => setNewCode(e.target.value)}
            placeholder="Gerado automaticamente se vazio"
          />
        </div>

        {newKind === 'service' ? (
          <div className="hub-clientes__field">
            <label className="hub-clientes__label">Código tributário nacional (obrigatório)</label>
            <input
              className="hub-clientes__input"
              value={draftCodes.c_trib_nac}
              onChange={(e) => setDraftCodes((s) => ({ ...s, c_trib_nac: e.target.value }))}
              placeholder="Informado pelo contador (ex.: 050801)"
              required
            />
          </div>
        ) : (
          <>
            <div className="hub-clientes__field">
              <label className="hub-clientes__label">NCM</label>
              <input
                className="hub-clientes__input"
                value={draftCodes.ncm}
                onChange={(e) => setDraftCodes((s) => ({ ...s, ncm: e.target.value }))}
              />
            </div>
            <div className="hub-clientes__field">
              <label className="hub-clientes__label">CFOP</label>
              <input
                className="hub-clientes__input"
                value={draftCodes.cfop}
                onChange={(e) => setDraftCodes((s) => ({ ...s, cfop: e.target.value }))}
              />
            </div>
            <div className="hub-clientes__field">
              <label className="hub-clientes__label">CSOSN</label>
              <input
                className="hub-clientes__input"
                value={draftCodes.csosn}
                onChange={(e) => setDraftCodes((s) => ({ ...s, csosn: e.target.value }))}
              />
            </div>
          </>
        )}

        <div className="hub-clientes__field">
          <label className="hub-clientes__label">Referência do contador (opcional)</label>
          <input
            className="hub-clientes__input"
            value={draftCodes.accountant_reference}
            onChange={(e) =>
              setDraftCodes((s) => ({ ...s, accountant_reference: e.target.value }))
            }
            placeholder="Ex.: parecer 12/2026"
          />
        </div>

        <p className="hub-fiscal__muted-note">
          Ao liberar, o perfil fica disponível só para homologação. Produção continua bloqueada.
        </p>

        {profiles.length > 0 ? (
          <>
            <h3 className="hub-fiscal__card-title" style={{ marginTop: 24, fontSize: 15 }}>
              Já cadastrados
            </h3>
            <ul className="hub-fiscal__list">
              {profiles.map((p) => {
                const draft = pendingDraft(p);
                const incomplete = Boolean(draft && draftNeedsCodes(p, draft));
                const completing = completingProfileId === p.id;
                return (
                  <li
                    key={p.id}
                    className="hub-fiscal__list-item hub-fiscal__list-item--stack"
                    style={{ alignItems: 'stretch', flexDirection: 'column', gap: 12 }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 12,
                        alignItems: 'flex-start',
                      }}
                    >
                      <div>
                        <p className="hub-fiscal__list-item-title">{p.name}</p>
                        <p className="hub-fiscal__list-item-sub">
                          {p.target_model === 'nfse' ? 'Serviços' : 'Produtos'} ·{' '}
                          {p.has_approved_version
                            ? 'Liberado'
                            : incomplete
                              ? 'Falta código tributário'
                              : 'Aguardando liberação'}
                          {p.has_approved_version && draft
                            ? ` · rascunho v${draft.version_no} ${incomplete ? 'incompleto' : 'aguardando liberação'}`
                            : ''}
                        </p>
                        {p.scheduled_version ? (
                          <p className="hub-fiscal__list-item-sub">
                            Versão v{p.scheduled_version.version_no} passa a valer em{' '}
                            {formatFiscalDate(p.scheduled_version.effective_from)}.
                          </p>
                        ) : null}
                      </div>
                      <div className="hub-fiscal__row-actions hub-fiscal__row-actions--wrap">
                        {draft && incomplete && !completing ? (
                          <button
                            type="button"
                            className="hub-fiscal__btn-secondary"
                            disabled={busy}
                            onClick={() => openCompleteDraft(p)}
                          >
                            Completar
                          </button>
                        ) : null}
                        {draft && !incomplete ? (
                          <button
                            type="button"
                            className="hub-fiscal__btn-secondary"
                            disabled={busy}
                            onClick={() => void onApproveExistingDraft(p.id, draft.id)}
                          >
                            Liberar
                          </button>
                        ) : null}
                        {(p.versions_count ?? 0) > 0 ? (
                          <button
                            type="button"
                            className="hub-fiscal__btn-secondary"
                            onClick={() => void toggleHistory(p)}
                            aria-expanded={historyProfileId === p.id}
                          >
                            {historyProfileId === p.id ? 'Ocultar histórico' : 'Histórico'}
                          </button>
                        ) : null}
                        {p.has_approved_version && !draft && !p.scheduled_version && versioningProfileId !== p.id ? (
                          <button
                            type="button"
                            className="hub-fiscal__btn-secondary"
                            disabled={busy}
                            onClick={() => openNewVersion(p)}
                          >
                            Nova versão
                          </button>
                        ) : null}
                        {!p.has_approved_version ? (
                          <button
                            type="button"
                            className="hub-fiscal__btn-danger"
                            disabled={busy}
                            onClick={() => void onDeleteDraftProfile(p)}
                          >
                            Remover
                          </button>
                        ) : (
                          <span className="hub-fiscal__badge hub-fiscal__badge--ok">
                            {p.current_version
                              ? `Em uso · v${p.current_version.version_no}`
                              : 'Em uso'}
                          </span>
                        )}
                      </div>
                    </div>

                    {historyProfileId === p.id ? (
                      historyError ? (
                        <p className="hub-fiscal__form-error" role="alert">
                          {historyError}
                        </p>
                      ) : historyVersions === null ? (
                        <p className="hub-fiscal__muted-note">Carregando histórico…</p>
                      ) : (
                        <ul className="hub-fiscal__list">
                          {historyVersions.map((v) => (
                            <li key={v.id} className="hub-fiscal__list-item">
                              <div>
                                <p className="hub-fiscal__list-item-title">Versão {v.version_no}</p>
                                <p className="hub-fiscal__list-item-sub">
                                  {p.target_model === 'nfse'
                                    ? `Código tributário ${v.c_trib_nac ?? '—'}`
                                    : `NCM ${v.ncm ?? '—'} · CFOP ${v.cfop ?? '—'} · CSOSN ${v.csosn ?? '—'}`}
                                  {v.accountant_reference ? ` · Ref. contador: ${v.accountant_reference}` : ''}
                                </p>
                                <p className="hub-fiscal__list-item-sub">
                                  {v.approval_status === 'draft'
                                    ? 'Rascunho, ainda não liberado'
                                    : `Vigência: ${formatFiscalDate(v.effective_from)}${
                                        v.effective_until ? ` até ${formatFiscalDate(v.effective_until)}` : ' em diante'
                                      }`}
                                  {v.approved_at ? ` · liberada em ${formatFiscalDate(v.approved_at)}` : ''}
                                </p>
                              </div>
                              <span
                                className={`hub-fiscal__badge hub-fiscal__badge--${
                                  v.approval_status === 'approved' ? 'ok' : v.approval_status === 'draft' ? 'pending' : 'neutral'
                                }`}
                              >
                                {VERSION_STATUS_LABEL[v.approval_status] ?? v.approval_status}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )
                    ) : null}

                    {versioningProfileId === p.id ? (
                      <div style={{ display: 'grid', gap: 12 }}>
                        <p className="hub-fiscal__muted-note">
                          A nova versão substitui a vigente na homologação depois da liberação. Escolha uma data
                          futura para agendar a troca sem lacuna. Produção permanece bloqueada.
                        </p>
                        <div className="hub-clientes__field">
                          <label className="hub-clientes__label" htmlFor={`hub-fiscal-version-from-${p.id}`}>
                            Vale a partir de (opcional)
                          </label>
                          <input
                            id={`hub-fiscal-version-from-${p.id}`}
                            type="date"
                            className="hub-clientes__input"
                            value={versionEffectiveFrom}
                            onChange={(e) => setVersionEffectiveFrom(e.target.value)}
                          />
                        </div>
                        {p.target_model === 'nfse' ? (
                          <div className="hub-clientes__field">
                            <label className="hub-clientes__label">Código tributário nacional</label>
                            <input
                              className="hub-clientes__input"
                              value={versionCodes.c_trib_nac}
                              onChange={(e) =>
                                setVersionCodes((s) => ({ ...s, c_trib_nac: e.target.value }))
                              }
                              placeholder="Ex.: 050801"
                            />
                          </div>
                        ) : (
                          <>
                            <div className="hub-clientes__field">
                              <label className="hub-clientes__label">NCM</label>
                              <input
                                className="hub-clientes__input"
                                value={versionCodes.ncm}
                                onChange={(e) =>
                                  setVersionCodes((s) => ({ ...s, ncm: e.target.value }))
                                }
                              />
                            </div>
                            <div className="hub-clientes__field">
                              <label className="hub-clientes__label">CFOP</label>
                              <input
                                className="hub-clientes__input"
                                value={versionCodes.cfop}
                                onChange={(e) =>
                                  setVersionCodes((s) => ({ ...s, cfop: e.target.value }))
                                }
                              />
                            </div>
                            <div className="hub-clientes__field">
                              <label className="hub-clientes__label">CSOSN</label>
                              <input
                                className="hub-clientes__input"
                                value={versionCodes.csosn}
                                onChange={(e) =>
                                  setVersionCodes((s) => ({ ...s, csosn: e.target.value }))
                                }
                              />
                            </div>
                          </>
                        )}
                        <div className="hub-clientes__field">
                          <label className="hub-clientes__label">
                            Referência do contador (opcional)
                          </label>
                          <input
                            className="hub-clientes__input"
                            value={versionCodes.accountant_reference}
                            onChange={(e) =>
                              setVersionCodes((s) => ({
                                ...s,
                                accountant_reference: e.target.value,
                              }))
                            }
                          />
                        </div>
                        <div className="hub-fiscal__row-actions">
                          <HubCancelButton
                            onClick={() => {
                              setVersioningProfileId(null);
                              setVersionCodes(emptyDraftCodes);
                            }}
                          />
                          <button
                            type="button"
                            className="hub-fiscal__btn-primary"
                            disabled={busy}
                            onClick={() => void onCreateAndApproveNewVersion(p)}
                          >
                            Criar e liberar versão
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {draft && completing ? (
                      <div style={{ display: 'grid', gap: 12 }}>
                        {p.target_model === 'nfse' ? (
                          <div className="hub-clientes__field">
                            <label className="hub-clientes__label">Código tributário nacional</label>
                            <input
                              className="hub-clientes__input"
                              value={completeCodes.c_trib_nac}
                              onChange={(e) =>
                                setCompleteCodes((s) => ({ ...s, c_trib_nac: e.target.value }))
                              }
                              placeholder="Ex.: 050801 (banho e tosa — confirme com o contador)"
                            />
                          </div>
                        ) : (
                          <>
                            <div className="hub-clientes__field">
                              <label className="hub-clientes__label">NCM</label>
                              <input
                                className="hub-clientes__input"
                                value={completeCodes.ncm}
                                onChange={(e) =>
                                  setCompleteCodes((s) => ({ ...s, ncm: e.target.value }))
                                }
                              />
                            </div>
                            <div className="hub-clientes__field">
                              <label className="hub-clientes__label">CFOP</label>
                              <input
                                className="hub-clientes__input"
                                value={completeCodes.cfop}
                                onChange={(e) =>
                                  setCompleteCodes((s) => ({ ...s, cfop: e.target.value }))
                                }
                              />
                            </div>
                            <div className="hub-clientes__field">
                              <label className="hub-clientes__label">CSOSN</label>
                              <input
                                className="hub-clientes__input"
                                value={completeCodes.csosn}
                                onChange={(e) =>
                                  setCompleteCodes((s) => ({ ...s, csosn: e.target.value }))
                                }
                              />
                            </div>
                          </>
                        )}
                        <div className="hub-clientes__field">
                          <label className="hub-clientes__label">
                            Referência do contador (opcional)
                          </label>
                          <input
                            className="hub-clientes__input"
                            value={completeCodes.accountant_reference}
                            onChange={(e) =>
                              setCompleteCodes((s) => ({
                                ...s,
                                accountant_reference: e.target.value,
                              }))
                            }
                          />
                        </div>
                        <div className="hub-fiscal__row-actions">
                          <HubCancelButton
                            onClick={() => {
                              setCompletingProfileId(null);
                              setCompleteCodes(emptyDraftCodes);
                            }}
                          />
                          <button
                            type="button"
                            className="hub-fiscal__btn-primary"
                            disabled={busy}
                            onClick={() => void onCompleteAndApproveDraft(p)}
                          >
                            Salvar e liberar
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
      </HubSidePanel>

      {/* Padrões de grupo */}
      <HubSidePanel
        open={groupsOpen}
        onClose={() => setGroupsOpen(false)}
        title="Padrões dos grupos"
        subtitle="Serviços sem regra própria herdam o perfil do grupo."
        size="wide"
        footer={<HubCancelButton onClick={() => setGroupsOpen(false)}>Fechar</HubCancelButton>}
      >
        {approvedNfse.length === 0 ? (
          <p className="hub-fiscal__config-hint">
            Crie e libere um perfil de serviço antes de definir padrões.{' '}
            <button
              type="button"
              className="hub-fiscal__btn-secondary"
              onClick={() => {
                setGroupsOpen(false);
                setProfilesOpen(true);
                setNewKind('service');
              }}
            >
              Criar perfil
            </button>
          </p>
        ) : (
          <ul className="hub-fiscal__list">
            {groups.map((g) => (
              <li key={g.id} className="hub-fiscal__list-item" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1 }}>
                  <p className="hub-fiscal__list-item-title">{g.name}</p>
                  <div className="hub-clientes__field" style={{ marginTop: 8 }}>
                    <HubSearchableCombobox
                      id={`fiscal-group-profile-${g.id}`}
                      className="hub-combobox--clientes"
                      value={groupLinks[g.id] ?? ''}
                      onChange={(v) => void onSaveGroupDefault(g.id, v)}
                      options={[
                        { value: '', label: 'Sem padrão' },
                        ...approvedNfse.map((p) => ({
                          value: p.id,
                          label: p.name,
                          searchText: p.code,
                        })),
                      ]}
                      placeholder="Perfil do grupo"
                    />
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </HubSidePanel>
    </div>
  );
};

export default HubFiscalTaxCatalogPage;
