import React, { useCallback, useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  useAuth,
  getStoredClinicId,
  usePermissions,
  type AppRole,
} from '@petimi/web-core';
import { redirectAwayFromHub } from '../utils/redirectAwayFromHub';
import { useAlert } from '../components/AlertProvider';
import { HubCancelButton } from '../components/HubCancelButton';
import { HubLoading, HubRefreshingBanner } from '../components/HubLoading';
import { useKeepContentLoad } from '../hooks/useKeepContentLoad';
import { getSelectedUnitId } from '../utils/useSelectedUnitId';
import { hubGuardiansApi, type HubGuardian, type HubGuardianPet } from '../api/hubGuardiansApi';
import './clientes/clientes.css';
import { GuardianDetailPanel } from './clientes/GuardianDetailPanel';
import {
  GuardianCreateForm,
  guardianToFormValues,
  type GuardianFormValues,
} from './clientes/GuardianCreateForm';
import { formValuesToUpdatePayload } from './clientes/guardianFormPayload';
import { useGuardianCpfRequired } from '../hooks/useGuardianCpfRequired';
import { validateGuardianTaxIdInput } from '../utils/guardianTaxIdUi';
import '../components/hub-profile.css';

const HubGuardianDetailPage: React.FC = () => {
  const { guardianId } = useParams<{ guardianId: string }>();
  const [searchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') === 'pets' ? 'pets' : undefined;
  const navigate = useNavigate();
  const { showError, showSuccess, showConfirm } = useAlert();
  const { user, role: authRole } = useAuth();
  const { loading: permLoading, hasPermission } = usePermissions();
  const clinicId = getStoredClinicId();
  const unitId = getSelectedUnitId();
  const canWrite = hasPermission('hub.guardians.write');
  const guardianCpfRequired = useGuardianCpfRequired(clinicId);

  const { loading, refreshing, begin, succeed, finish } = useKeepContentLoad(guardianId);
  const [guardian, setGuardian] = useState<HubGuardian | null>(null);
  const [pets, setPets] = useState<HubGuardianPet[]>([]);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<GuardianFormValues | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const accessAllowed = hasPermission('hub.guardians.read');

  const load = useCallback(async () => {
    if (!clinicId || !guardianId || !accessAllowed) return;
    begin();
    try {
      const res = await hubGuardiansApi.getById(guardianId, clinicId);
      setGuardian(res.guardian);
      setPets(res.pets);
      setForm(guardianToFormValues(res.guardian));
      succeed();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao carregar cliente');
      setGuardian(null);
    } finally {
      finish();
    }
  }, [clinicId, guardianId, accessAllowed, showError, begin, succeed, finish]);

  useEffect(() => {
    if (permLoading) return;
    if (!accessAllowed) {
      redirectAwayFromHub(authRole as AppRole);
    }
  }, [permLoading, accessAllowed, authRole]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !guardianId || !form || !canWrite) return;
    const taxError = validateGuardianTaxIdInput({
      clientKind: form.client_kind,
      taxId: form.tax_id,
      guardianCpfRequired,
    });
    if (taxError) {
      showError(taxError);
      return;
    }
    setSubmitting(true);
    try {
      await hubGuardiansApi.update(guardianId, formValuesToUpdatePayload(form, clinicId));
      showSuccess('Cliente atualizado');
      setEditing(false);
      await load();
    } catch (err: unknown) {
      showError((err as Error)?.message || 'Erro ao salvar');
    } finally {
      setSubmitting(false);
    }
  };

  const handleArchiveGuardian = useCallback(() => {
    if (!clinicId || !guardianId || !guardian || !canWrite) return;
    showConfirm(`Arquivar o cliente "${guardian.full_name}"?`, () => {
      void (async () => {
        try {
          await hubGuardiansApi.update(guardianId, { clinic_id: clinicId, archived: true });
          showSuccess('Cliente arquivado');
          navigate('/hub/clientes');
        } catch (e: unknown) {
          showError((e as Error)?.message || 'Erro ao arquivar');
        }
      })();
    }, 'Arquivar');
  }, [clinicId, guardianId, guardian, canWrite, showConfirm, showSuccess, showError, navigate]);

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!permLoading && !clinicId) {
    return (
      <div className="hub-clientes" style={{ padding: 24 }}>
        <p className="hub-clientes__muted">Selecione uma clínica para ver este cliente.</p>
      </div>
    );
  }

  if (permLoading || !accessAllowed || (loading && !guardian)) {
    return (
      <div style={{ padding: 24 }}>
        <HubLoading label="Carregando cliente…" />
      </div>
    );
  }

  if (!guardian || !form) {
    return (
      <div className="hub-clientes" style={{ padding: 24 }}>
        <p className="hub-clientes__muted">Cliente não encontrado.</p>
        <Link to="/hub/clientes" className="hub-clientes__link-btn" style={{ display: 'inline-block', marginTop: 12 }}>
          Voltar à lista
        </Link>
      </div>
    );
  }

  return (
    <div className="hub-clientes__detail-page hub-loading-host">
      <HubRefreshingBanner show={refreshing} label="Atualizando cliente…" />
      <div className="hub-clientes__detail-page-back">
        <button type="button" className="hub-clientes__btn hub-clientes__btn--ghost" onClick={() => navigate('/hub/clientes')}>
          ← Voltar aos clientes
        </button>
      </div>

      {editing ? (
        <div className="hub-meu-perfil__panel" style={{ maxWidth: 1100, margin: '0 auto' }}>
          <header className="hub-meu-perfil__panel-head">
            <div>
              <h2 className="hub-meu-perfil__panel-title">Editar cliente</h2>
              <p className="hub-meu-perfil__panel-sub">Atualize os dados do tutor.</p>
            </div>
          </header>
          <GuardianCreateForm
            value={form}
            onChange={setForm}
            onSubmit={handleSubmit}
            submitting={submitting}
            canWrite={canWrite}
            title=""
            guardianCpfRequired={guardianCpfRequired}
          />
          <div style={{ marginTop: 12 }}>
            <HubCancelButton onClick={() => setEditing(false)} />
          </div>
        </div>
      ) : (
        <GuardianDetailPanel
          layout="page"
          guardian={guardian}
          pets={pets}
          onClose={() => navigate('/hub/clientes')}
          onStartEdit={() => setEditing(true)}
          onOpenInNewPage={() => {}}
          hideNewPageButton
          onArchive={canWrite ? handleArchiveGuardian : undefined}
          clinicId={clinicId}
          unitId={unitId}
          canCreateReceivable={hasPermission('hub.receivables.create')}
          canWritePets={hasPermission('hub.pets.write')}
          initialTab={initialTab}
        />
      )}
    </div>
  );
};

export default HubGuardianDetailPage;
