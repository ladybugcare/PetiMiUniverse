import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, CheckCircle2, ClipboardCheck, Link2, Loader2, Plus } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalCrt,
  type HubFiscalEligibilityPreviewResponse,
  type HubFiscalEmitter,
  type HubFiscalTaxRegime,
} from '../../api/hubFiscalApi';
import { HubSidePanel } from '../../components/HubSidePanel';
import { useAlert } from '../../components/AlertProvider';
import { HubFiscalEmitterConfigPanel } from './HubFiscalEmitterConfigPanel';
import {
  FISCAL_CRT_OPTIONS,
  FISCAL_TAX_REGIME_OPTIONS,
  digitsOnly,
  fiscalTaxIdKind,
  fiscalTaxRegimeLabel,
  formatFiscalCnpj,
  formatFiscalTaxIdInput,
  normalizeFiscalTaxId,
} from './fiscalUiLabels';

type EmitterForm = {
  cnpj: string;
  legal_name: string;
  im: string;
  ie: string;
  c_mun: string;
  x_mun: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cep: string;
  uf: string;
  tax_regime: HubFiscalTaxRegime;
  crt: string;
};

const EMPTY_EMITTER_FORM: EmitterForm = {
  cnpj: '',
  legal_name: '',
  im: '',
  ie: '',
  c_mun: '',
  x_mun: '',
  logradouro: '',
  numero: '',
  complemento: '',
  bairro: '',
  cep: '',
  uf: 'SP',
  tax_regime: 'unknown',
  crt: '',
};

const errMsg = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

type GuidedStep = {
  id: string;
  title: string;
  desc: string;
  done: boolean;
  label: string;
  blocked?: boolean;
  to?: string;
};

const HubFiscalOnboardingPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const { showSuccess, showError } = useAlert();

  const [loading, setLoading] = useState(true);
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [emittersUnavailable, setEmittersUnavailable] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<HubFiscalEligibilityPreviewResponse | null>(null);

  const [emitterPanelOpen, setEmitterPanelOpen] = useState(false);
  const [editingEmitterId, setEditingEmitterId] = useState<string | null>(null);
  const [linkPanelOpen, setLinkPanelOpen] = useState(false);
  const [form, setForm] = useState<EmitterForm>(EMPTY_EMITTER_FORM);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [linkUnitId, setLinkUnitId] = useState('');
  const [linkEmitterId, setLinkEmitterId] = useState('');
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [readyBusyId, setReadyBusyId] = useState<string | null>(null);
  const [configEmitter, setConfigEmitter] = useState<HubFiscalEmitter | null>(null);
  const [unlinkBusyId, setUnlinkBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!clinicId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    setEmittersUnavailable(false);
    const [emittersRes, previewRes] = await Promise.allSettled([
      hubFiscalApi.listEmitters(clinicId),
      hubFiscalApi.getEligibilityPreview(clinicId),
    ]);
    if (emittersRes.status === 'fulfilled') {
      setEmitters(emittersRes.value.emitters);
    } else if (isHubFiscalApiUnavailable(emittersRes.reason)) {
      setEmitters([]);
      setEmittersUnavailable(true);
    } else {
      setEmitters([]);
      setLoadError(errMsg(emittersRes.reason, 'Não foi possível carregar os emitentes.'));
    }
    setPreview(previewRes.status === 'fulfilled' ? previewRes.value : null);
    setLoading(false);
  }, [clinicId]);

  useEffect(() => {
    void load();
  }, [load]);

  const units = preview?.units ?? [];
  const readyCount = useMemo(() => emitters.filter((e) => e.homologation_ready).length, [emitters]);
  const linkedCount = useMemo(
    () => emitters.reduce((acc, e) => acc + (e.unit_links?.length ?? 0), 0),
    [emitters],
  );

  const steps: GuidedStep[] = [
    {
      id: 'emitter',
      title: 'Cadastrar emitente',
      desc: 'Informe CNPJ, razão social, inscrição municipal, município e endereço do estabelecimento fiscal.',
      done: emitters.length > 0,
      label: emittersUnavailable
        ? 'Cadastro indisponível neste ambiente'
        : emitters.length > 0
          ? `${emitters.length} cadastrado(s)`
          : 'Pendente',
    },
    {
      id: 'link',
      title: 'Vincular unidade ao emitente',
      desc: 'Cada unidade precisa de um vínculo explícito. O sistema não usa a unidade principal automaticamente.',
      done: linkedCount > 0,
      label: emittersUnavailable
        ? 'Indisponível'
        : linkedCount > 0
          ? `${linkedCount} vínculo(s)`
          : 'Pendente',
    },
    {
      id: 'ready',
      title: 'Liberar para homologação',
      desc: 'Marque o emitente como pronto para emitir em homologação. Isso não libera produção.',
      done: readyCount > 0,
      label: emittersUnavailable
        ? 'Indisponível'
        : readyCount > 0
          ? `${readyCount} pronto(s)`
          : 'Pendente',
    },
    {
      id: 'certificate',
      title: 'Certificado digital',
      desc: 'O armazenamento definitivo de certificados ainda não está disponível na clínica. Em homologação, a equipe PetMi configura o certificado no servidor.',
      done: false,
      blocked: true,
      label: 'Indisponível por enquanto',
    },
    {
      id: 'profiles',
      title: 'Perfis tributários',
      desc: 'Configure perfis, revise versões e vincule grupos/serviços em Perfis e vínculos. Homologação não substitui o parecer contábil de produção.',
      done: false,
      blocked: false,
      label: 'Configurar em Perfis e vínculos',
      to: '/hub/fiscal/perfis',
    },
    {
      id: 'production',
      title: 'Emissão em produção',
      desc: 'A produção permanece desabilitada até as liberações de segurança e homologação estarem concluídas.',
      done: false,
      blocked: true,
      label: 'Desabilitada',
    },
  ];

  const doneCount = steps.filter((s) => s.done).length;
  const progressPct = Math.round((doneCount / steps.length) * 100);

  const onChange =
    (key: keyof EmitterForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setForm((prev) => ({ ...prev, [key]: e.target.value }));
    };

  const openNewEmitter = () => {
    setEditingEmitterId(null);
    setForm(EMPTY_EMITTER_FORM);
    setCreateError(null);
    setEmitterPanelOpen(true);
  };

  const openEditEmitter = (em: HubFiscalEmitter) => {
    setEditingEmitterId(em.id);
    setForm({
      cnpj: em.cnpj ?? '',
      legal_name: em.legal_name ?? '',
      im: em.im ?? '',
      ie: em.ie ?? '',
      c_mun: em.c_mun ?? '',
      x_mun: em.x_mun ?? '',
      logradouro: em.address?.logradouro ?? '',
      numero: em.address?.numero ?? '',
      complemento: em.address?.complemento ?? '',
      bairro: em.address?.bairro ?? '',
      cep: em.address?.cep ?? '',
      uf: em.address?.uf ?? 'SP',
      tax_regime: em.tax_regime ?? 'unknown',
      crt: em.crt != null ? String(em.crt) : '',
    });
    setCreateError(null);
    setEmitterPanelOpen(true);
  };

  const closeEmitterPanel = () => {
    setEmitterPanelOpen(false);
    setEditingEmitterId(null);
    setForm(EMPTY_EMITTER_FORM);
    setCreateError(null);
  };

  const onSaveEmitter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId) {
      setCreateError('Selecione uma clínica para continuar.');
      return;
    }
    if (!editingEmitterId && fiscalTaxIdKind(form.cnpj) !== 'cnpj') {
      setCreateError('Informe um CNPJ válido (14 posições, numérico ou alfanumérico, com dígitos verificadores corretos).');
      return;
    }
    if (!form.im.trim()) {
      setCreateError('Informe a inscrição municipal (IM) — necessária para emitir NFS-e.');
      return;
    }
    if (!/^\d{7}$/.test(digitsOnly(form.c_mun))) {
      setCreateError('O código IBGE do município deve ter 7 dígitos.');
      return;
    }
    if (!form.legal_name.trim()) {
      setCreateError('Informe a razão social.');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      const address = {
        logradouro: form.logradouro.trim(),
        numero: form.numero.trim(),
        complemento: form.complemento.trim() || undefined,
        bairro: form.bairro.trim(),
        cep: digitsOnly(form.cep),
        uf: form.uf.trim().toUpperCase(),
      };
      if (editingEmitterId) {
        await hubFiscalApi.updateEmitter(clinicId, editingEmitterId, {
          legal_name: form.legal_name.trim(),
          im: form.im.trim(),
          ie: form.ie.trim() || null,
          c_mun: digitsOnly(form.c_mun),
          x_mun: form.x_mun.trim() || undefined,
          tax_regime: form.tax_regime,
          crt: form.crt ? (Number(form.crt) as HubFiscalCrt) : null,
          address,
        });
        showSuccess('Cadastro do emitente atualizado.');
      } else {
        await hubFiscalApi.createEmitter(clinicId, {
          cnpj: normalizeFiscalTaxId(form.cnpj),
          legal_name: form.legal_name.trim(),
          im: form.im.trim(),
          ie: form.ie.trim() || undefined,
          c_mun: digitsOnly(form.c_mun),
          x_mun: form.x_mun.trim() || undefined,
          tax_regime: form.tax_regime,
          crt: form.crt ? (Number(form.crt) as HubFiscalCrt) : null,
          address,
        });
        showSuccess('Emitente cadastrado. Vincule uma unidade e libere para homologação.');
      }
      closeEmitterPanel();
      await load();
    } catch (err) {
      setCreateError(
        isHubFiscalApiUnavailable(err)
          ? 'O cadastro de emitentes ainda não está disponível neste ambiente.'
          : errMsg(err, 'Não foi possível salvar o emitente.'),
      );
    } finally {
      setCreating(false);
    }
  };

  const onLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId || !linkUnitId || !linkEmitterId) return;
    setLinking(true);
    setLinkError(null);
    try {
      const res = await hubFiscalApi.setUnitEmitter(clinicId, {
        unit_id: linkUnitId,
        fiscal_emitter_id: linkEmitterId,
      });
      setLinkUnitId('');
      setLinkPanelOpen(false);
      showSuccess(
        !res.changed
          ? 'A unidade já estava vinculada a este emitente.'
          : res.closed_link_id
            ? 'Emitente da unidade trocado. O vínculo anterior foi encerrado e fica no histórico.'
            : 'Unidade vinculada ao emitente.',
      );
      await load();
    } catch (err) {
      setLinkError(
        isHubFiscalApiUnavailable(err)
          ? 'O vínculo unidade ↔ emitente ainda não está disponível neste ambiente.'
          : errMsg(err, 'Não foi possível vincular a unidade.'),
      );
    } finally {
      setLinking(false);
    }
  };

  const onMarkReady = async (emitterId: string) => {
    if (!clinicId) return;
    setReadyBusyId(emitterId);
    try {
      await hubFiscalApi.markEmitterHomologationReady(clinicId, emitterId);
      showSuccess('Emitente liberado para homologação. A produção continua desabilitada.');
      await load();
    } catch (err) {
      showError(
        isHubFiscalApiUnavailable(err)
          ? 'Esta ação ainda não está disponível neste ambiente.'
          : errMsg(err, 'Não foi possível liberar o emitente.'),
      );
    } finally {
      setReadyBusyId(null);
    }
  };

  const onUnlink = async (unitId: string, label: string) => {
    if (!clinicId) return;
    const confirmed = window.confirm(
      `Encerrar o vínculo da unidade “${label}”? As emissões dessa unidade ficam bloqueadas até um novo vínculo. Documentos já emitidos não mudam.`,
    );
    if (!confirmed) return;
    setUnlinkBusyId(unitId);
    try {
      await hubFiscalApi.setUnitEmitter(clinicId, { unit_id: unitId, fiscal_emitter_id: null });
      showSuccess('Vínculo encerrado. Ele continua no histórico.');
      await load();
    } catch (err) {
      showError(errMsg(err, 'Não foi possível encerrar o vínculo.'));
    } finally {
      setUnlinkBusyId(null);
    }
  };

  const unitName = (unitId: string) =>
    units.find((u) => u.unit_id === unitId)?.unit_name ?? unitId;

  if (!clinicId) {
    return (
      <div className="hub-fiscal__page">
        <div className="hub-fiscal__error-box" role="alert">
          Selecione uma clínica para configurar o Fiscal.
        </div>
      </div>
    );
  }

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <p className="hub-fiscal__subtitle hub-fiscal__subtitle--lead">
          Guia por estabelecimento: cadastre o emitente, vincule as unidades e libere a homologação
          quando estiver pronto.
        </p>
        <div className="hub-fiscal__header-actions">
          <button
            type="button"
            className="hub-fiscal__btn-secondary"
            onClick={() => setLinkPanelOpen(true)}
            disabled={emittersUnavailable || emitters.length === 0}
          >
            <Link2 size={16} aria-hidden />
            Vincular unidade
          </button>
          <button
            type="button"
            className="hub-fiscal__btn-primary"
            onClick={openNewEmitter}
            disabled={emittersUnavailable}
          >
            <Plus size={16} aria-hidden />
            Novo emitente
          </button>
        </div>
      </div>

      <section className="hub-fiscal__card">
        <div className="hub-fiscal__card-head">
          <h2 className="hub-fiscal__card-title">
            <ClipboardCheck size={18} strokeWidth={1.8} aria-hidden />
            Progresso da configuração
          </h2>
          <span className="hub-fiscal__badge hub-fiscal__badge--neutral">
            {doneCount}/{steps.length} etapas
          </span>
        </div>
        <div className="hub-fiscal__progress" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
          <div className="hub-fiscal__progress-bar" style={{ width: `${progressPct}%` }} />
        </div>
        <ul className="hub-fiscal__list">
          {steps.map((step) => (
            <li key={step.id} className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">{step.title}</p>
                <p className="hub-fiscal__list-item-sub">{step.desc}</p>
                {step.to ? (
                  <Link to={step.to} className="hub-fiscal__link">
                    Abrir tela
                  </Link>
                ) : null}
              </div>
              <span
                className={`hub-fiscal__badge hub-fiscal__badge--${
                  step.done ? 'ok' : step.blocked ? 'blocked' : 'pending'
                }`}
              >
                {loading ? '…' : step.label}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <Building2 size={18} strokeWidth={1.8} aria-hidden />
          Emitentes do estabelecimento
        </h2>

        {loading ? (
          <p className="hub-fiscal__card-desc">
            <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> Carregando…
          </p>
        ) : loadError ? (
          <div className="hub-fiscal__error-box" role="alert">
            {loadError}
          </div>
        ) : emittersUnavailable ? (
          <div className="hub-fiscal__empty">
            <div className="hub-fiscal__empty-icon">
              <Building2 size={28} strokeWidth={1.7} aria-hidden />
            </div>
            <h3 className="hub-fiscal__empty-title">Cadastro indisponível neste ambiente</h3>
            <p className="hub-fiscal__empty-text">
              O serviço de emitentes ainda não respondeu. Assim que estiver disponível, você poderá
              cadastrar e vincular unidades por aqui.
            </p>
          </div>
        ) : emitters.length === 0 ? (
          <div className="hub-fiscal__empty">
            <div className="hub-fiscal__empty-icon">
              <Building2 size={28} strokeWidth={1.7} aria-hidden />
            </div>
            <h3 className="hub-fiscal__empty-title">Nenhum emitente cadastrado</h3>
            <p className="hub-fiscal__empty-text">
              Comece pelo cadastro do CNPJ e da razão social do estabelecimento fiscal.
            </p>
            <button type="button" className="hub-fiscal__btn-primary" onClick={openNewEmitter}>
              <Plus size={16} aria-hidden />
              Cadastrar emitente
            </button>
          </div>
        ) : (
          <ul className="hub-fiscal__list">
            {emitters.map((em) => {
              const missingIm = !(em.im ?? '').trim();
              const missingIe = !digitsOnly(em.ie ?? '');
              const missingCmun = digitsOnly(em.c_mun ?? '').length !== 7;
              return (
              <li key={em.id} className="hub-fiscal__list-item" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <p className="hub-fiscal__list-item-title">{em.legal_name}</p>
                  <p className="hub-fiscal__list-item-sub">
                    CNPJ {formatFiscalCnpj(em.cnpj)}
                    {em.im ? ` · IM ${em.im}` : ' · IM pendente'}
                    {em.ie ? ` · IE ${em.ie}` : ' · IE pendente'}
                    {em.x_mun ? ` · ${em.x_mun}` : ''}
                  </p>
                  <p className="hub-fiscal__list-item-sub">
                    Regime: {fiscalTaxRegimeLabel(em.tax_regime)}
                    {em.crt ? ` · CRT ${em.crt}` : ''}
                  </p>
                  <div className="hub-fiscal__list-item-sub">
                    Unidades:{' '}
                    {em.unit_links && em.unit_links.length > 0
                      ? em.unit_links.map((l) => {
                          const label = l.unit_name || unitName(l.unit_id);
                          return (
                            <span key={l.unit_id} style={{ marginRight: 12 }}>
                              {label}{' '}
                              <button
                                type="button"
                                className="hub-fiscal__link"
                                disabled={unlinkBusyId === l.unit_id}
                                onClick={() => void onUnlink(l.unit_id, label)}
                              >
                                encerrar vínculo
                              </button>
                            </span>
                          );
                        })
                      : 'nenhuma vinculada'}
                  </div>
                  {missingIm || missingCmun || missingIe ? (
                    <p className="hub-fiscal__config-hint" style={{ marginTop: 8 }}>
                      Falta{' '}
                      {[
                        missingIm ? 'inscrição municipal (IM)' : null,
                        missingCmun ? 'código IBGE' : null,
                        missingIe ? 'inscrição estadual (IE, p/ NFC-e)' : null,
                      ]
                        .filter(Boolean)
                        .join(', ')}{' '}
                      — edite o cadastro pela interface.
                    </p>
                  ) : null}
                </div>
                <div className="hub-fiscal__row-actions hub-fiscal__row-actions--wrap">
                  <button
                    type="button"
                    className="hub-fiscal__btn-secondary"
                    onClick={() => openEditEmitter(em)}
                  >
                    Completar cadastro
                  </button>
                  <button
                    type="button"
                    className="hub-fiscal__btn-secondary"
                    onClick={() => setConfigEmitter(em)}
                  >
                    Configuração tributária
                  </button>
                  {em.homologation_ready && !missingIm && !missingCmun ? (
                    <span className="hub-fiscal__badge hub-fiscal__badge--ok">
                      <CheckCircle2 size={12} aria-hidden /> Pronto para homologação
                    </span>
                  ) : (
                    <>
                      {em.homologation_ready && (missingIm || missingCmun) ? (
                        <span className="hub-fiscal__badge hub-fiscal__badge--pending">
                          Liberado, mas incompleto
                        </span>
                      ) : (
                        <span className="hub-fiscal__badge hub-fiscal__badge--pending">Em configuração</span>
                      )}
                      {!em.homologation_ready ? (
                        <button
                          type="button"
                          className="hub-fiscal__btn-secondary"
                          disabled={readyBusyId === em.id || missingIm || missingCmun}
                          onClick={() => void onMarkReady(em.id)}
                          title={
                            missingIm || missingCmun
                              ? 'Complete IM e município antes de liberar.'
                              : 'Libera emissão em homologação. Não libera produção.'
                          }
                        >
                          {readyBusyId === em.id ? (
                            <Loader2 size={14} className="hub-fiscal__spin" aria-hidden />
                          ) : null}
                          Liberar para homologação
                        </button>
                      ) : null}
                    </>
                  )}
                </div>
              </li>
              );
            })}
          </ul>
        )}
      </section>

      <HubSidePanel
        open={emitterPanelOpen}
        onClose={closeEmitterPanel}
        title={editingEmitterId ? 'Completar cadastro do emitente' : 'Novo emitente'}
        subtitle="Somente dados cadastrais. O certificado digital não é enviado por esta tela."
        size="wide"
        footer={
          <div className="hub-fiscal__modal-footer">
            <button
              type="button"
              className="hub-fiscal__btn-secondary"
              onClick={closeEmitterPanel}
              disabled={creating}
            >
              Cancelar
            </button>
            <button
              type="submit"
              form="hub-fiscal-emitter-form"
              className="hub-fiscal__btn-primary"
              disabled={creating}
            >
              {creating ? (
                <>
                  <Loader2 size={16} className="hub-fiscal__spin" aria-hidden />
                  Salvando…
                </>
              ) : editingEmitterId ? (
                'Salvar alterações'
              ) : (
                'Salvar emitente'
              )}
            </button>
          </div>
        }
      >
        <form id="hub-fiscal-emitter-form" className="hub-fiscal__homolog-form" onSubmit={onSaveEmitter}>
          <div className="hub-fiscal__homolog-grid">
            <label>
              CNPJ
              <input
                value={editingEmitterId ? formatFiscalCnpj(form.cnpj) : form.cnpj}
                onChange={(e) => setForm((f) => ({ ...f, cnpj: formatFiscalTaxIdInput(e.target.value) }))}
                required={!editingEmitterId}
                disabled={Boolean(editingEmitterId)}
                autoComplete="off"
                placeholder="00.000.000/0000-00"
                aria-invalid={form.cnpj.length > 0 && !editingEmitterId && fiscalTaxIdKind(form.cnpj) !== 'cnpj'}
              />
            </label>
            <label htmlFor="hub-fiscal-emitter-regime">
              Regime tributário
              <select id="hub-fiscal-emitter-regime" value={form.tax_regime} onChange={onChange('tax_regime')}>
                {FISCAL_TAX_REGIME_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor="hub-fiscal-emitter-crt">
              CRT (para NFC-e)
              <select id="hub-fiscal-emitter-crt" value={form.crt} onChange={onChange('crt')}>
                <option value="">Não informado</option>
                {FISCAL_CRT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Inscrição municipal (obrigatória)
              <input
                value={form.im}
                onChange={onChange('im')}
                required
                autoComplete="off"
                placeholder="Informada pela prefeitura"
              />
            </label>
            <label>
              Inscrição estadual (IE)
              <input
                value={form.ie}
                onChange={onChange('ie')}
                autoComplete="off"
                placeholder="Obrigatória para NFC-e"
              />
            </label>
            <label className="hub-fiscal__homolog-span2">
              Razão social
              <input value={form.legal_name} onChange={onChange('legal_name')} required autoComplete="off" />
            </label>
            <label title="Código IBGE do município (7 dígitos)">
              Município (código IBGE)
              <input
                value={form.c_mun}
                onChange={onChange('c_mun')}
                required
                inputMode="numeric"
                autoComplete="off"
              />
            </label>
            <label>
              Nome do município
              <input value={form.x_mun} onChange={onChange('x_mun')} autoComplete="off" />
            </label>
            <label className="hub-fiscal__homolog-span2">
              Logradouro
              <input value={form.logradouro} onChange={onChange('logradouro')} required autoComplete="off" />
            </label>
            <label>
              Número
              <input value={form.numero} onChange={onChange('numero')} required autoComplete="off" />
            </label>
            <label>
              Complemento
              <input value={form.complemento} onChange={onChange('complemento')} autoComplete="off" />
            </label>
            <label>
              Bairro
              <input value={form.bairro} onChange={onChange('bairro')} required autoComplete="off" />
            </label>
            <label>
              CEP
              <input value={form.cep} onChange={onChange('cep')} required inputMode="numeric" autoComplete="off" />
            </label>
            <label>
              UF
              <input value={form.uf} onChange={onChange('uf')} required maxLength={2} autoComplete="off" />
            </label>
          </div>
          {createError ? (
            <p className="hub-fiscal__form-error" role="alert">
              {createError}
            </p>
          ) : null}
        </form>
      </HubSidePanel>

      <HubSidePanel
        open={linkPanelOpen}
        onClose={() => setLinkPanelOpen(false)}
        title="Vincular unidade"
        subtitle="Associe uma unidade da clínica ao emitente fiscal. Sem vínculo, a emissão fica bloqueada."
        footer={
          <div className="hub-fiscal__modal-footer">
            <button
              type="button"
              className="hub-fiscal__btn-secondary"
              onClick={() => setLinkPanelOpen(false)}
              disabled={linking}
            >
              Cancelar
            </button>
            <button
              type="submit"
              form="hub-fiscal-link-form"
              className="hub-fiscal__btn-primary"
              disabled={linking || !linkUnitId || !linkEmitterId}
            >
              {linking ? (
                <>
                  <Loader2 size={16} className="hub-fiscal__spin" aria-hidden />
                  Vinculando…
                </>
              ) : (
                'Vincular'
              )}
            </button>
          </div>
        }
      >
        <form id="hub-fiscal-link-form" className="hub-fiscal__homolog-form" onSubmit={onLink}>
          <div className="hub-fiscal__homolog-grid">
            <label className="hub-fiscal__homolog-span2">
              Unidade
              <select value={linkUnitId} onChange={(e) => setLinkUnitId(e.target.value)} required>
                <option value="">Selecione…</option>
                {units.map((u) => (
                  <option key={u.unit_id} value={u.unit_id}>
                    {u.unit_name}
                    {u.uf ? ` (${u.uf})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="hub-fiscal__homolog-span2">
              Emitente
              <select
                value={linkEmitterId}
                onChange={(e) => setLinkEmitterId(e.target.value)}
                required
              >
                <option value="">Selecione…</option>
                {emitters.map((em) => (
                  <option key={em.id} value={em.id}>
                    {em.legal_name} — {formatFiscalCnpj(em.cnpj)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {units.length === 0 ? (
            <p className="hub-fiscal__list-item-sub">
              Nenhuma unidade encontrada para esta clínica. Cadastre unidades em Configurações do Hub.
            </p>
          ) : null}
          {linkError ? (
            <p className="hub-fiscal__form-error" role="alert">
              {linkError}
            </p>
          ) : null}
        </form>
      </HubSidePanel>

      <HubFiscalEmitterConfigPanel
        open={configEmitter !== null}
        clinicId={clinicId}
        emitter={configEmitter}
        onClose={() => setConfigEmitter(null)}
        onChanged={() => void load()}
      />
    </div>
  );
};

export default HubFiscalOnboardingPage;
