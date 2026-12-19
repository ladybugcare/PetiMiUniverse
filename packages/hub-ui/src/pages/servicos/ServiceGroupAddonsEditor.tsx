import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { hubServiceAddonsApi } from '../../api/hubServiceAddonsApi';
import { hubServiceTypesApi, type HubServiceType } from '../../api/hubServiceTypesApi';
import { useAlert } from '../../components/AlertProvider';
import { HubLoading, HubRefreshingBanner } from '../../components/HubLoading';
import { useKeepContentLoad } from '../../hooks/useKeepContentLoad';
import { HubCheckbox } from '../../components/HubCheckbox';

type Props = {
  groupId: string;
  clinicId: string;
  canWrite: boolean;
  hideSave?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
};

export type ServiceGroupAddonsEditorHandle = {
  isDirty: () => boolean;
  save: () => Promise<void>;
};

function idsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

const ServiceGroupAddonsEditor = forwardRef<ServiceGroupAddonsEditorHandle, Props>(
  ({ groupId, clinicId, canWrite, hideSave = false, onDirtyChange }, ref) => {
    const { showError, showSuccess } = useAlert();
    const [catalog, setCatalog] = useState<HubServiceType[]>([]);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [saved, setSaved] = useState<Set<string>>(new Set());
    const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(groupId);
    const [saving, setSaving] = useState(false);

    const dirty = useMemo(() => !idsEqual(selected, saved), [selected, saved]);

    const load = useCallback(async () => {
      begin();
      try {
        const [addonsRes, groupRes] = await Promise.all([
          hubServiceTypesApi.list(clinicId, true, false, true),
          hubServiceAddonsApi.listGroupAddons(groupId, clinicId),
        ]);
        setCatalog(addonsRes.service_types ?? []);
        const next = new Set(groupRes.addon_service_type_ids ?? []);
        setSelected(next);
        setSaved(new Set(next));
        succeed();
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao carregar adicionais do grupo');
      } finally {
        finish();
      }
    }, [clinicId, groupId, showError, begin, succeed, finish]);

    useEffect(() => {
      void load();
    }, [load]);

    useEffect(() => {
      onDirtyChange?.(dirty);
    }, [dirty, onDirtyChange]);

    const toggle = (id: string) => {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    };

    const save = useCallback(async () => {
      if (!canWrite || loading) return;
      setSaving(true);
      try {
        const ordered = catalog.filter((a) => selected.has(a.id)).map((a) => a.id);
        await hubServiceAddonsApi.putGroupAddons(groupId, {
          clinic_id: clinicId,
          addon_service_type_ids: ordered,
        });
        if (!hideSave) showSuccess('Adicionais do grupo atualizados');
        setSaved(new Set(selected));
        await load();
      } catch (e: unknown) {
        showError((e as Error)?.message || 'Erro ao salvar adicionais');
        throw e;
      } finally {
        setSaving(false);
      }
    }, [canWrite, loading, catalog, selected, groupId, clinicId, hideSave, showSuccess, load, showError]);

    useImperativeHandle(
      ref,
      () => ({
        isDirty: () => dirty,
        save,
      }),
      [dirty, save],
    );

    if (loading && catalog.length === 0) {
      return (
        <HubLoading variant="block" label="Carregando catálogo de adicionais…" className="hub-sg__section-help" />
      );
    }

    return (
      <div className="hub-sg__addons hub-loading-host">
        <HubRefreshingBanner show={refreshing} label="Atualizando adicionais…" />
        <h3 className="hub-sg__section-title">Adicionais deste grupo</h3>
        <p className="hub-sg__section-help">
          Os adicionais marcados ficam disponíveis nos serviços principais deste grupo. Dá para
          desligar um adicional em cada serviço, se precisar.
        </p>
        {catalog.length === 0 ? (
          <p className="hub-sg__empty">
            Ainda não há adicionais no catálogo. Crie em{' '}
            <Link to="/hub/servicos/adicionais">Serviços → Adicionais</Link>.
          </p>
        ) : (
          <ul className="hub-sg__addon-list">
            {catalog.map((a) => {
              const on = selected.has(a.id);
              return (
                <li key={a.id} className={`hub-sg__addon-item${on ? ' hub-sg__addon-item--on' : ''}`}>
                  <HubCheckbox checked={on} disabled={!canWrite} onChange={() => toggle(a.id)}>
                    {a.name}
                    {a.default_duration_minutes != null ? ` · ${a.default_duration_minutes} min` : ''}
                  </HubCheckbox>
                </li>
              );
            })}
          </ul>
        )}
        {canWrite && catalog.length > 0 && !hideSave ? (
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--primary"
            style={{ marginTop: 12 }}
            disabled={saving || !dirty}
            onClick={() => void save()}
          >
            {saving ? 'Salvando…' : 'Salvar adicionais do grupo'}
          </button>
        ) : null}
      </div>
    );
  },
);

ServiceGroupAddonsEditor.displayName = 'ServiceGroupAddonsEditor';

export default ServiceGroupAddonsEditor;
