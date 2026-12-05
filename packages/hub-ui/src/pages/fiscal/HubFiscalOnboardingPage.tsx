import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Building2, CheckCircle2, ClipboardCheck, Link2, Loader2, Plus } from 'lucide-react';
import { getStoredClinicId } from '@petimi/web-core';
import {
  hubFiscalApi,
  isHubFiscalApiUnavailable,
  type HubFiscalEligibilityPreviewResponse,
  type HubFiscalEmitter,
} from '../../api/hubFiscalApi';

type EmitterForm = {
  cnpj: string;
  legal_name: string;
  im: string;
  c_mun: string;
  x_mun: string;
  logradouro: string;
  numero: string;
  complemento: string;
  bairro: string;
  cep: string;
  uf: string;
};

const EMPTY_EMITTER_FORM: EmitterForm = {
  cnpj: '',
  legal_name: '',
  im: '',
  c_mun: '',
  x_mun: '',
  logradouro: '',
  numero: '',
  complemento: '',
  bairro: '',
  cep: '',
  uf: 'SP',
};

const digits = (v: string) => v.replace(/\D/g, '');

function formatCnpj(raw: string): string {
  const d = digits(raw);
  if (d.length !== 14) return raw;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
}

const errMsg = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

type StaticStep = {
  code: string;
  title: string;
  desc: string;
  status: string;
  tone: 'pending' | 'blocked';
};

const STATIC_STEPS: readonly StaticStep[] = [
  {
    code: 'RL-O03',
    title: 'Certificado A1 e CSC de homologação isolados por ambiente',
    desc: 'Sem upload na UI e sem secret store. Prepare IE SP e lembrete de CSC como texto de checklist; A1 efêmero só via env do servidor. Custódia real aguarda GO ADR-F03/KMS.',
    status: 'Bloqueado até KMS / ADR-F03',
    tone: 'blocked',
  },
  {
    code: 'RL-O-SERIES',
    title: 'Séries e numeração de homologação',
    desc: 'Configure série/nDPS na emissão manual (Documentos). Configs versionadas de série NFC-e/NFS-e aguardam perfil contábil; produção nunca é liberada pelo onboarding.',
    status: 'Homologação via painel Documentos',
    tone: 'pending',
  },
  {
    code: 'RL-O04',
    title: 'Perfis fiscais versionados aprovados pelo contador',
    desc: 'Regras de serviços, produtos SP, consumo clínico, taxas e pacotes formalmente validadas.',
    status: 'Pendente parecer contábil',
    tone: 'pending',
  },
  {
    code: 'RL-O08 / RL-O09',
    title: 'Validação em homologação (tpAmb=2) e autorização explícita de produção',
    desc: 'Nenhum emitente entra em produção automaticamente; requer Gate 0 GO, Gate GP e dupla confirmação.',
    status: 'Produção bloqueada',
    tone: 'blocked',
  },
];

const HubFiscalOnboardingPage: React.FC = () => {
  const clinicId = getStoredClinicId();

  const [loading, setLoading] = useState(true);
  const [emitters, setEmitters] = useState<HubFiscalEmitter[]>([]);
  const [emittersUnavailable, setEmittersUnavailable] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<HubFiscalEligibilityPreviewResponse | null>(null);

  const [form, setForm] = useState<EmitterForm>(EMPTY_EMITTER_FORM);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [linkUnitId, setLinkUnitId] = useState('');
  const [linkEmitterId, setLinkEmitterId] = useState('');
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const [readyBusyId, setReadyBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
      setLoadError(errMsg(emittersRes.reason, 'Falha ao carregar emitentes.'));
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

  const onChange =
    (key: keyof EmitterForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
      setForm((prev) => ({ ...prev, [key]: e.target.value }));
    };

  const onCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicId) {
      setCreateError('Clínica não selecionada.');
      return;
    }
    if (digits(form.cnpj).length !== 14) {
      setCreateError('CNPJ deve ter 14 dígitos.');
      return;
    }
    if (!/^\d{7}$/.test(digits(form.c_mun))) {
      setCreateError('cMun (IBGE) deve ter 7 dígitos.');
      return;
    }
    setCreating(true);
    setCreateError(null);
    setNotice(null);
    try {
      await hubFiscalApi.createEmitter(clinicId, {
        cnpj: digits(form.cnpj),
        legal_name: form.legal_name.trim(),
        im: form.im.trim() || undefined,
        c_mun: digits(form.c_mun),
        x_mun: form.x_mun.trim() || undefined,
        address: {
          logradouro: form.logradouro.trim(),
          numero: form.numero.trim(),
          complemento: form.complemento.trim() || undefined,
          bairro: form.bairro.trim(),
          cep: digits(form.cep),
          uf: form.uf.trim().toUpperCase(),
        },
      });
      setForm(EMPTY_EMITTER_FORM);
      setNotice('Emitente cadastrado. Vincule uma unidade e marque como pronto para homologação.');
      await load();
    } catch (err) {
      setCreateError(
        isHubFiscalApiUnavailable(err)
          ? 'API de emitentes ainda não está disponível neste ambiente.'
          : errMsg(err, 'Falha ao cadastrar emitente.'),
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
    setNotice(null);
    try {
      await hubFiscalApi.createUnitLink(clinicId, { unit_id: linkUnitId, emitter_id: linkEmitterId });
      setLinkUnitId('');
      setNotice('Unidade vinculada ao emitente (sem fallback para a unidade principal).');
      await load();
    } catch (err) {
      setLinkError(
        isHubFiscalApiUnavailable(err)
          ? 'API de vínculo unidade → emitente ainda não está disponível neste ambiente.'
          : errMsg(err, 'Falha ao vincular unidade.'),
      );
    } finally {
      setLinking(false);
    }
  };

  const onMarkReady = async (emitterId: string) => {
    if (!clinicId) return;
    setReadyBusyId(emitterId);
    setActionError(null);
    setNotice(null);
    try {
      await hubFiscalApi.markEmitterHomologationReady(clinicId, emitterId);
      setNotice('Emitente marcado como pronto para homologação (tpAmb=2). Produção continua bloqueada.');
      await load();
    } catch (err) {
      setActionError(
        isHubFiscalApiUnavailable(err)
          ? 'API para marcar homologation_ready ainda não está disponível neste ambiente.'
          : errMsg(err, 'Falha ao marcar emitente como pronto.'),
      );
    } finally {
      setReadyBusyId(null);
    }
  };

  const unitName = (unitId: string) => units.find((u) => u.unit_id === unitId)?.unit_name ?? unitId;

  const dynamicSteps: Array<{
    code: string;
    title: string;
    desc: string;
    done: boolean;
    label: string;
  }> = [
    {
      code: 'RL-O01 / G-04',
      title: 'Estabelecimento fiscal, unidade e segregação de estoque',
      desc: 'Associação temporal unidade → emitente sem fallback e validação de elegibilidade NFC-e.',
      done: linkedCount > 0,
      label: emittersUnavailable ? 'API indisponível' : linkedCount > 0 ? `${linkedCount} vínculo(s)` : 'Sem vínculo',
    },
    {
      code: 'RL-O02',
      title: 'Cadastro fiscal completo e conferência IBGE / ADN',
      desc: 'Razão social, CNPJ, IM, endereço estruturado e cMun.',
      done: emitters.length > 0,
      label: emittersUnavailable ? 'API indisponível' : emitters.length > 0 ? `${emitters.length} emitente(s)` : 'Sem emitente',
    },
    {
      code: 'RL-O08 (homolog)',
      title: 'Emitente pronto para homologação (homologation_ready)',
      desc: 'Habilita emissão live em tpAmb=2. Não habilita produção.',
      done: readyCount > 0,
      label: emittersUnavailable ? 'API indisponível' : readyCount > 0 ? `${readyCount} pronto(s)` : 'Nenhum pronto',
    },
  ];

  if (!clinicId) {
    return (
      <div className="hub-fiscal__page">
        <div className="hub-fiscal__error-box" role="alert">
          Clínica não selecionada. Selecione uma clínica para configurar o onboarding fiscal.
        </div>
      </div>
    );
  }

  return (
    <div className="hub-fiscal__page">
      <div className="hub-fiscal__header">
        <div>
          <h1 className="hub-fiscal__title">Onboarding Fiscal por Emitente</h1>
          <p className="hub-fiscal__subtitle">
            Fluxo obrigatório antes de qualquer emissão em homologação. Nenhum estabelecimento é
            ativado automaticamente e não há caminho para produção nesta tela.
          </p>
        </div>
      </div>

      {notice ? (
        <div className="hub-fiscal__homolog-result" role="status">
          {notice}
        </div>
      ) : null}
      {actionError ? (
        <p className="hub-fiscal__form-error" role="alert">
          {actionError}
        </p>
      ) : null}

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <ClipboardCheck size={18} strokeWidth={1.8} aria-hidden />
          Etapas Obrigatórias (`RL-O01` a `RL-O10`)
        </h2>
        <ul className="hub-fiscal__list">
          {dynamicSteps.map((step) => (
            <li key={step.code} className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">
                  {step.code} — {step.title}
                </p>
                <p className="hub-fiscal__list-item-sub">{step.desc}</p>
              </div>
              <span
                className={`hub-fiscal__badge ${step.done ? 'hub-fiscal__badge--ok' : 'hub-fiscal__badge--pending'}`}
              >
                {loading ? 'Carregando…' : step.label}
              </span>
            </li>
          ))}
          {STATIC_STEPS.map((step) => (
            <li key={step.code} className="hub-fiscal__list-item">
              <div>
                <p className="hub-fiscal__list-item-title">
                  {step.code} — {step.title}
                </p>
                <p className="hub-fiscal__list-item-sub">{step.desc}</p>
              </div>
              <span className={`hub-fiscal__badge hub-fiscal__badge--${step.tone}`}>{step.status}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="hub-fiscal__card">
        <h2 className="hub-fiscal__card-title">
          <Building2 size={18} strokeWidth={1.8} aria-hidden />
          Emitentes cadastrados
        </h2>

        {loading ? (
          <p className="hub-fiscal__card-desc">
            <Loader2 size={14} className="hub-fiscal__spin" aria-hidden /> Carregando emitentes…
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
            <h3 className="hub-fiscal__empty-title">API de emitentes ainda não disponível</h3>
            <p className="hub-fiscal__empty-text">
              O backend ainda não publicou <code>/api/hub/fiscal/emitters</code> neste ambiente. O
              cadastro abaixo será habilitado assim que a rota responder.
            </p>
          </div>
        ) : emitters.length === 0 ? (
          <div className="hub-fiscal__empty">
            <div className="hub-fiscal__empty-icon">
              <Building2 size={28} strokeWidth={1.7} aria-hidden />
            </div>
            <h3 className="hub-fiscal__empty-title">Nenhum emitente cadastrado</h3>
            <p className="hub-fiscal__empty-text">
              Cadastre o primeiro emitente (CNPJ, razão social, IM, cMun e endereço) no formulário
              abaixo.
            </p>
          </div>
        ) : (
          <ul className="hub-fiscal__list">
            {emitters.map((em) => (
              <li key={em.id} className="hub-fiscal__list-item">
                <div>
                  <p className="hub-fiscal__list-item-title">{em.legal_name}</p>
                  <p className="hub-fiscal__list-item-sub">
                    CNPJ {formatCnpj(em.cnpj)} · IM {em.im || '—'} · cMun {em.c_mun}
                    {em.x_mun ? ` (${em.x_mun})` : ''}
                  </p>
                  <p className="hub-fiscal__list-item-sub">
                    Unidades vinculadas:{' '}
                    {em.unit_links && em.unit_links.length > 0
                      ? em.unit_links.map((l) => l.unit_name || unitName(l.unit_id)).join(', ')
                      : 'nenhuma'}
                  </p>
                </div>
                <div className="hub-fiscal__row-actions">
                  {em.homologation_ready ? (
                    <span className="hub-fiscal__badge hub-fiscal__badge--ok">
                      <CheckCircle2 size={12} aria-hidden /> Pronto p/ homologação
                    </span>
                  ) : (
                    <>
                      <span className="hub-fiscal__badge hub-fiscal__badge--pending">Não pronto</span>
                      <button
                        type="button"
                        className="hub-fiscal__btn-secondary"
                        disabled={readyBusyId === em.id}
                        onClick={() => void onMarkReady(em.id)}
                      >
                        {readyBusyId === em.id ? (
                          <Loader2 size={14} className="hub-fiscal__spin" aria-hidden />
                        ) : null}
                        Marcar homologation_ready
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="hub-fiscal__grid">
        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Plus size={18} strokeWidth={1.8} aria-hidden />
            Novo emitente
          </h2>
          <p className="hub-fiscal__card-desc">
            Somente dados cadastrais. Certificado A1 não é enviado por aqui.
          </p>
          <form className="hub-fiscal__homolog-form" onSubmit={onCreate}>
            <div className="hub-fiscal__homolog-grid">
              <label>
                CNPJ
                <input value={form.cnpj} onChange={onChange('cnpj')} required autoComplete="off" />
              </label>
              <label>
                Inscrição municipal (IM)
                <input value={form.im} onChange={onChange('im')} autoComplete="off" />
              </label>
              <label className="hub-fiscal__homolog-span2">
                Razão social
                <input value={form.legal_name} onChange={onChange('legal_name')} required autoComplete="off" />
              </label>
              <label>
                cMun (IBGE, 7 dígitos)
                <input value={form.c_mun} onChange={onChange('c_mun')} required inputMode="numeric" autoComplete="off" />
              </label>
              <label>
                Município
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

            <div className="hub-fiscal__homolog-actions">
              <button
                type="submit"
                className="hub-fiscal__btn-primary"
                disabled={creating || emittersUnavailable}
              >
                {creating ? (
                  <>
                    <Loader2 size={16} className="hub-fiscal__spin" aria-hidden />
                    Salvando…
                  </>
                ) : (
                  'Cadastrar emitente'
                )}
              </button>
            </div>
          </form>
        </section>

        <section className="hub-fiscal__card">
          <h2 className="hub-fiscal__card-title">
            <Link2 size={18} strokeWidth={1.8} aria-hidden />
            Vincular unidade → emitente
          </h2>
          <p className="hub-fiscal__card-desc">
            Vínculo explícito e temporal. Não existe fallback para a unidade principal.
          </p>
          {units.length === 0 ? (
            <p className="hub-fiscal__list-item-sub">
              Nenhuma unidade retornada pelo preview de elegibilidade (rota indisponível ou clínica
              sem unidades).
            </p>
          ) : null}
          <form className="hub-fiscal__homolog-form" onSubmit={onLink}>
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
                <select value={linkEmitterId} onChange={(e) => setLinkEmitterId(e.target.value)} required>
                  <option value="">Selecione…</option>
                  {emitters.map((em) => (
                    <option key={em.id} value={em.id}>
                      {em.legal_name} — {formatCnpj(em.cnpj)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {linkError ? (
              <p className="hub-fiscal__form-error" role="alert">
                {linkError}
              </p>
            ) : null}

            <div className="hub-fiscal__homolog-actions">
              <button
                type="submit"
                className="hub-fiscal__btn-primary"
                disabled={linking || !linkUnitId || !linkEmitterId || emittersUnavailable}
              >
                {linking ? (
                  <>
                    <Loader2 size={16} className="hub-fiscal__spin" aria-hidden />
                    Vinculando…
                  </>
                ) : (
                  'Vincular unidade'
                )}
              </button>
            </div>
          </form>
        </section>
      </div>
    </div>
  );
};

export default HubFiscalOnboardingPage;
