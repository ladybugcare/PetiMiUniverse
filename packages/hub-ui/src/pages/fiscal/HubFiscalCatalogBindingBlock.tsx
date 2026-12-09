import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  hubFiscalApi,
  type HubFiscalCatalogTaxResolveResponse,
  type HubFiscalEmitter,
  type HubFiscalTaxProfile,
} from '../../api/hubFiscalApi';
import { HubSearchableCombobox, type HubComboboxOption } from '../../components/HubSearchableCombobox';

export type FiscalBindingKind = 'service' | 'product';

type Props = {
  clinicId: string;
  kind: FiscalBindingKind;
  targetId: string;
  /** Se omitido, o bloco carrega emitentes e deixa escolher. */
  emitterId?: string | null;
  compact?: boolean;
  onResolved?: (r: HubFiscalCatalogTaxResolveResponse | null) => void;
  onSaved?: () => void;
};

function originLabel(r: HubFiscalCatalogTaxResolveResponse | null): string {
  if (!r) return '—';
  if (r.resolution_origin === 'service_group_default') return 'Herda o padrão do grupo';
  if (r.resolution_origin === 'service_specific') return 'Perfil específico';
  if (r.resolution_origin === 'inventory_item') return 'Perfil do produto';
  if (r.outcome === 'deferred') return 'Configurar depois';
  if (r.outcome === 'ready') return 'Pronto';
  return 'Pendente';
}

const HubFiscalCatalogBindingBlock: React.FC<Props> = ({
  clinicId,
  kind,
  targetId,
  emitterId: emitterIdProp,
  compact = false,
  onResolved,
  onSaved,
}) => {
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [emitterId, setEmitterId] = useState(emitterIdProp ?? '');
  const [profiles, setProfiles] = useState<HubFiscalTaxProfile[]>([]);
  const [resolve, setResolve] = useState<HubFiscalCatalogTaxResolveResponse | null>(null);
  const [mode, setMode] = useState<'inherit' | 'specific' | 'defer'>('inherit');
  const [profileId, setProfileId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  useEffect(() => {
    if (emitterIdProp) setEmitterId(emitterIdProp);
  }, [emitterIdProp]);

  useEffect(() => {
    let cancelled = false;
    hubFiscalApi
      .listEmitters(clinicId)
      .then((res) => {
        if (cancelled) return;
        const list = res.emitters ?? [];
        setEmitters(list);
        if (!emitterIdProp && list[0] && !emitterId) setEmitterId(list[0].id);
      })
      .catch(() => {
        if (!cancelled) setEmitters([]);
      });
    return () => {
      cancelled = true;
    };
  }, [clinicId, emitterIdProp, emitterId]);

  const refresh = React.useCallback(async () => {
    if (!clinicId || !emitterId || !targetId) {
      setResolve(null);
      onResolved?.(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const [r, p] = await Promise.all([
        hubFiscalApi.resolveCatalogTax(clinicId, {
          emitterId,
          hubServiceTypeId: kind === 'service' ? targetId : undefined,
          hubInventoryItemId: kind === 'product' ? targetId : undefined,
        }),
        hubFiscalApi.listTaxProfiles(clinicId, emitterId),
      ]);
      setResolve(r);
      onResolved?.(r);
      setProfiles((p.profiles ?? []).filter((x) => x.has_approved_version));
      if (r.binding_mode === 'defer' || r.outcome === 'deferred') setMode('defer');
      else if (r.binding_mode === 'specific' || r.resolution_origin === 'service_specific' || r.resolution_origin === 'inventory_item') {
        setMode('specific');
        if (r.profile?.id) setProfileId(r.profile.id);
      } else setMode(kind === 'service' ? 'inherit' : 'specific');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível carregar a tributação.');
      setResolve(null);
      onResolved?.(null);
    } finally {
      setBusy(false);
    }
  }, [clinicId, emitterId, targetId, kind, onResolved]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const emitterOptions = useMemo(
    (): HubComboboxOption[] =>
      emitters.map((e) => ({
        value: e.id,
        label: e.legal_name,
        searchText: e.cnpj,
      })),
    [emitters],
  );

  const profileOptions = useMemo((): HubComboboxOption[] => {
    const want = kind === 'service' ? 'nfse' : 'nfce';
    return profiles
      .filter((p) => p.target_model === want || p.profile_kind === kind)
      .map((p) => ({
        value: p.id,
        label: `${p.name} (${p.code})`,
        searchText: `${p.code} ${p.target_model}`,
      }));
  }, [profiles, kind]);

  const modeOptions = useMemo((): HubComboboxOption[] => {
    if (kind === 'product') {
      return [
        { value: 'specific', label: 'Usar este perfil' },
        { value: 'defer', label: 'Deixar para depois' },
      ];
    }
    return [
      { value: 'inherit', label: 'Usar o padrão do grupo' },
      { value: 'specific', label: 'Usar outro perfil' },
      { value: 'defer', label: 'Deixar para depois' },
    ];
  }, [kind]);

  const onSave = async () => {
    if (!emitterId) {
      setError('Selecione o emitente.');
      return;
    }
    if (mode === 'specific' && !profileId) {
      setError('Escolha um perfil aprovado.');
      return;
    }
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await hubFiscalApi.upsertCatalogTaxLink(clinicId, {
        emitter_id: emitterId,
        binding_mode: mode,
        fiscal_tax_profile_id: mode === 'specific' ? profileId : null,
        hub_service_type_id: kind === 'service' ? targetId : null,
        hub_inventory_item_id: kind === 'product' ? targetId : null,
      });
      setOk('Tributação atualizada.');
      await refresh();
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`hub-fiscal__binding${compact ? ' hub-fiscal__binding--compact' : ''}`}>
      {!emitterIdProp ? (
        <div className="hub-clientes__field">
          <label className="hub-clientes__label" htmlFor={`fiscal-binding-emitter-${targetId}`}>
            Emitente
          </label>
          <HubSearchableCombobox
            id={`fiscal-binding-emitter-${targetId}`}
            className="hub-combobox--clientes"
            value={emitterId}
            onChange={setEmitterId}
            options={emitterOptions}
            placeholder="Selecione o emitente"
          />
        </div>
      ) : null}

      <div className="hub-fiscal__snapshot-card" style={{ marginBottom: '0.75rem' }}>
        <p className="hub-fiscal__snapshot-card-title">Situação atual</p>
        {busy && !resolve ? (
          <p className="hub-fiscal__muted-note">Consultando…</p>
        ) : (
          <dl className="hub-fiscal__issue-readonly">
            <div>
              <dt>Modo</dt>
              <dd>{originLabel(resolve)}</dd>
            </div>
            {resolve?.profile ? (
              <div>
                <dt>Perfil</dt>
                <dd>
                  {resolve.profile.name} ({resolve.profile.code})
                </dd>
              </div>
            ) : null}
            {resolve && resolve.outcome !== 'ready' ? (
              <div>
                <dt>Pendência</dt>
                <dd>{resolve.guidance}</dd>
              </div>
            ) : null}
          </dl>
        )}
      </div>

      <div className="hub-clientes__field">
        <label className="hub-clientes__label" htmlFor={`fiscal-binding-mode-${targetId}`}>
          Como tributar
        </label>
        <HubSearchableCombobox
          id={`fiscal-binding-mode-${targetId}`}
          className="hub-combobox--clientes"
          value={mode}
          onChange={(v) => setMode(v as 'inherit' | 'specific' | 'defer')}
          options={modeOptions}
          placeholder="Escolha o modo"
        />
      </div>

      {mode === 'specific' ? (
        <div className="hub-clientes__field">
          <label className="hub-clientes__label">Perfil aprovado</label>
          {profileOptions.length === 0 ? (
            <p className="hub-fiscal__config-hint" role="status">
              Nenhum perfil aprovado para este emitente.{' '}
              <Link to="/hub/fiscal/perfis" className="hub-fiscal__link">
                Criar perfil
              </Link>
            </p>
          ) : (
            <HubSearchableCombobox
              id={`fiscal-binding-profile-${targetId}`}
              className="hub-combobox--clientes"
              value={profileId}
              onChange={setProfileId}
              options={profileOptions}
              placeholder="Selecione o perfil"
            />
          )}
        </div>
      ) : null}

      {error ? (
        <p className="hub-fiscal__config-hint" role="alert">
          {error}
        </p>
      ) : null}
      {ok ? (
        <p className="hub-fiscal__muted-note" role="status">
          {ok}
        </p>
      ) : null}

      <div className="hub-fiscal__row-actions" style={{ marginTop: '0.75rem' }}>
        <button type="button" className="hub-fiscal__btn-primary" disabled={busy} onClick={() => void onSave()}>
          {busy ? 'Salvando…' : 'Salvar'}
        </button>
      </div>
    </div>
  );
};

export default HubFiscalCatalogBindingBlock;
