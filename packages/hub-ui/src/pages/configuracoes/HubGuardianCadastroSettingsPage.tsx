import React, { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { CreditCard } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { hubClinicSettingsApi } from '../../api/hubClinicSettingsApi';
import { useAlert } from '../../components/AlertProvider';
import { HUB_SETTINGS_BASE } from './hubSystemSettingsConfig';
import '../clientes/clientes.css';
import './hub-payment-methods.css';
import './hub-print-settings.css';

const OPTIONS: Array<{ value: boolean; label: string; hint: string }> = [
  {
    value: true,
    label: 'Exigir CPF',
    hint: 'Padrão atual: o cadastro de tutor pessoa física só salva com CPF válido.',
  },
  {
    value: false,
    label: 'CPF opcional',
    hint: 'Permite cadastrar tutor sem CPF. Se o documento for informado, continua precisando ser válido.',
  },
];

const HubGuardianCadastroSettingsPage: React.FC = () => {
  const { hasPermission, loading: permLoading } = usePermissions();
  const clinicId = getStoredClinicId();
  const { showSuccess, showError } = useAlert();

  const canRead = hasPermission('hub.guardians.read');
  const canWrite = hasPermission('hub.guardians.write');

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [required, setRequired] = useState(true);
  const [savedRequired, setSavedRequired] = useState(true);

  const load = useCallback(
    async (signal?: { cancelled: boolean }) => {
      if (!clinicId || !canRead) return;
      setLoading(true);
      try {
        const res = await hubClinicSettingsApi.get(clinicId);
        if (signal?.cancelled) return;
        const next = res.settings.guardian_cpf_required !== false;
        setRequired(next);
        setSavedRequired(next);
      } catch (e: unknown) {
        if (signal?.cancelled) return;
        showError((e as Error)?.message || 'Erro ao carregar configuração de cadastro');
      } finally {
        if (!signal?.cancelled) setLoading(false);
      }
    },
    [clinicId, canRead, showError],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    void load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  const handleSave = async () => {
    if (!clinicId || !canWrite) return;
    setSaving(true);
    try {
      const res = await hubClinicSettingsApi.patch(clinicId, { guardian_cpf_required: required });
      const next = res.settings.guardian_cpf_required !== false;
      setRequired(next);
      setSavedRequired(next);
      showSuccess('Configuração de cadastro salva.');
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Erro ao salvar configuração de cadastro');
    } finally {
      setSaving(false);
    }
  };

  const hasChanges = required !== savedRequired;

  if (permLoading) {
    return <p className="hub-clientes__muted">Carregando permissões…</p>;
  }

  if (!canRead) {
    return <Navigate to={HUB_SETTINGS_BASE} replace />;
  }

  if (loading) {
    return (
      <div className="hub-pm__state">
        <p className="hub-clientes__muted">Carregando configuração de cadastro…</p>
      </div>
    );
  }

  return (
    <div className="hub-pm">
      <header className="hub-pm__intro">
        <h2 className="hub-pm__intro-title">Cadastro de clientes</h2>
        <p className="hub-pm__intro-text">
          Define se o CPF é obrigatório ao cadastrar tutor pessoa física. CNPJ de empresa e CPF/CNPJ
          de orçamento continuam obrigatórios. A emissão de nota fiscal segue pedindo documento
          válido na hora de emitir.
        </p>
      </header>

      <section className={`hub-pm__card${hasChanges ? ' hub-pm__card--dirty' : ''}`}>
        <div className="hub-pm__card-header">
          <div className="hub-pm__card-icon" aria-hidden>
            <CreditCard size={18} strokeWidth={1.75} />
          </div>
          <div className="hub-pm__card-heading">
            <div className="hub-pm__card-title-row">
              <h3 className="hub-pm__card-title">CPF no cadastro de tutor</h3>
            </div>
            <p className="hub-pm__card-sub">
              Vale para Clientes, cadastro rápido da agenda e venda avulsa. Não aceita CPF com
              dígito verificador inválido.
            </p>
          </div>
        </div>

        <div className="hub-print__options" role="radiogroup" aria-label="Exigir CPF no cadastro de tutor">
          {OPTIONS.map((opt) => {
            const selected = required === opt.value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`hub-print__option${selected ? ' hub-print__option--selected' : ''}`}
                disabled={!canWrite || saving}
                onClick={() => setRequired(opt.value)}
              >
                <span className="hub-print__option-label">{opt.label}</span>
                <span className="hub-print__option-hint">{opt.hint}</span>
              </button>
            );
          })}
        </div>
      </section>

      {canWrite ? (
        <div className="hub-pm__footer">
          <button
            type="button"
            className="hub-clientes__btn hub-clientes__btn--primary"
            disabled={saving || !hasChanges}
            onClick={() => void handleSave()}
          >
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      ) : null}
    </div>
  );
};

export default HubGuardianCadastroSettingsPage;
