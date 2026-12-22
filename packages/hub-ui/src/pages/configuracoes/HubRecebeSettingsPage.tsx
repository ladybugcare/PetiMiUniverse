import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Eye, EyeOff, Link2, Smartphone } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { hubRecebeApi } from '../../api/hubRecebeApi';
import { HUB_SETTINGS_BASE } from './hubSystemSettingsConfig';
import {
  apiKeyInputError,
  documentInputError,
  formatDocumentInput,
  linkHoursError,
  linkHoursHint,
  onlyDigits,
  RECEBE_LINK_HOURS_MAX,
  RECEBE_LINK_HOURS_MIN,
} from './hubRecebeSettingsForm';
import '../clientes/clientes.css';
import './hub-payment-methods.css';
import './hub-recebe-settings.css';

type StatusMeta = {
  label: string;
  hint: string;
  badge: string;
  tone: 'ok' | 'warn' | 'blocked' | 'error';
};

const LINK_STEPS = [
  'No App InfinitePay, ative o Checkout Integrado.',
  'Crie uma API Key (começa com inchk_) e copie na hora. Ela só aparece uma vez.',
  'Desligue os descontos gerais na dashboard InfinitePay, porque o Hub controla o valor.',
  'Cole a InfiniteTag e a chave em Conta InfinitePay e salve.',
] as const;

const TAP_STEPS = [
  'Ative o InfiniteTap no App InfinitePay e ligue o NFC do celular da clínica.',
  'Ligue a aproximação nesta página e salve.',
  'No caixa, abra Pagamento e escolha Aproximação para gerar o QR.',
  'Depois do pagamento, confira o NSU no app e confirme no caixa. O retorno do celular não baixa o recebível sozinho.',
] as const;

function statusMeta(opts: {
  productStatus: string;
  featureEnabled: boolean | null;
  loadError: string | null;
  loading: boolean;
}): StatusMeta {
  if (opts.loading) {
    return {
      label: 'Carregando…',
      hint: 'Consultando o status do add-on.',
      badge: 'Aguarde',
      tone: 'blocked',
    };
  }
  if (opts.loadError) {
    return {
      label: 'Não foi possível carregar',
      hint: 'Não conseguimos consultar o Petmi Recebe. Tente de novo em instantes.',
      badge: 'Erro',
      tone: 'error',
    };
  }
  if (opts.featureEnabled === false) {
    return {
      label: 'Indisponível neste ambiente',
      hint: 'O Petmi Recebe está desligado neste ambiente. Fale com a Petmi se precisar usá-lo.',
      badge: 'Indisponível',
      tone: 'blocked',
    };
  }
  switch (opts.productStatus) {
    case 'active_configured':
      return {
        label: 'InfinitePay conectada',
        hint: 'A conta da clínica está configurada. Abaixo você define o link ao tutor e a cobrança por aproximação.',
        badge: 'Ativo',
        tone: 'ok',
      };
    case 'active_awaiting_config':
      return {
        label: 'Falta configurar a InfinitePay',
        hint: 'O add-on já está liberado para esta clínica. Informe a InfiniteTag e a API Key.',
        badge: 'Quase lá',
        tone: 'warn',
      };
    case 'active_config_error':
      return {
        label: 'Configuração com problema',
        hint: 'Revise a InfiniteTag e a API Key e salve de novo. Se persistir, gere outra chave no App InfinitePay.',
        badge: 'Atenção',
        tone: 'warn',
      };
    case 'suspended':
      return {
        label: 'Add-on suspenso',
        hint: 'Novas cobranças ficam bloqueadas. Pagamentos já gerados ainda podem ser confirmados.',
        badge: 'Suspenso',
        tone: 'blocked',
      };
    case 'canceled':
      return {
        label: 'Add-on cancelado',
        hint: 'Esta clínica não tem Petmi Recebe ativo. Fale com a Petmi para reativar.',
        badge: 'Cancelado',
        tone: 'blocked',
      };
    default:
      return {
        label: 'Aguardando liberação',
        hint: 'O Petmi Recebe precisa ser concedido pela plataforma antes de configurar o provedor.',
        badge: 'Bloqueado',
        tone: 'blocked',
      };
  }
}

function badgeClass(tone: StatusMeta['tone']): string {
  if (tone === 'ok') return ' hub-pm__badge--ok';
  if (tone === 'warn') return ' hub-pm__badge--warn';
  if (tone === 'error') return ' hub-pm__badge--error';
  return ' hub-pm__badge--blocked';
}

/**
 * Página dedicada — Configurações do sistema → Petmi Recebe.
 */
const HubRecebeSettingsPage: React.FC = () => {
  const clinicId = getStoredClinicId();
  const { hasPermission, loading: permLoading } = usePermissions();
  const { showError, showSuccess } = useAlert();

  const canManage = hasPermission('hub.recebe.manage');
  const canRead =
    hasPermission('hub.recebe.read') ||
    hasPermission('hub.recebe.manage') ||
    hasPermission('hub.financial.read');

  const [productStatus, setProductStatus] = useState('unavailable');
  const [featureEnabled, setFeatureEnabled] = useState<boolean | null>(null);
  const [configReady, setConfigReady] = useState(false);
  const [handle, setHandle] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [masked, setMasked] = useState<string | null>(null);
  const [validHours, setValidHours] = useState('72');
  const [tapEnabled, setTapEnabled] = useState(false);
  const [docNumber, setDocNumber] = useState('');
  const [tapEnvEnabled, setTapEnvEnabled] = useState(false);
  const [savedHandle, setSavedHandle] = useState('');
  const [savedValidHours, setSavedValidHours] = useState('72');
  const [savedTapEnabled, setSavedTapEnabled] = useState(false);
  const [savedDocNumber, setSavedDocNumber] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!clinicId || !canRead) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await hubRecebeApi.getStatus(clinicId);
      const nextHandle = res.config?.handle || '';
      const nextHours = String(res.config?.default_valid_hours || 72);
      setProductStatus(res.addon.product_status);
      setFeatureEnabled(Boolean(res.addon.feature_enabled));
      setConfigReady(res.config?.status === 'ready');
      setHandle(nextHandle);
      setSavedHandle(nextHandle);
      setMasked(res.config?.api_key_masked || null);
      setValidHours(nextHours);
      setSavedValidHours(nextHours);
      const nextTap = Boolean(res.config?.infinite_tap_enabled);
      const nextDoc = formatDocumentInput(String(res.config?.doc_number || ''));
      setTapEnabled(nextTap);
      setSavedTapEnabled(nextTap);
      setDocNumber(nextDoc);
      setSavedDocNumber(nextDoc);
      setTapEnvEnabled(Boolean(res.tap_env_enabled));
      setApiKey('');
      setShowApiKey(false);
    } catch (e: unknown) {
      setLoadError((e as Error)?.message || 'Erro ao carregar Petmi Recebe');
      setProductStatus('unavailable');
      setFeatureEnabled(null);
    } finally {
      setLoading(false);
    }
  }, [clinicId, canRead]);

  useEffect(() => {
    void load();
  }, [load]);

  const meta = useMemo(
    () => statusMeta({ productStatus, featureEnabled, loadError, loading }),
    [productStatus, featureEnabled, loadError, loading],
  );

  const canConfigure =
    !loadError &&
    featureEnabled !== false &&
    !['unavailable', 'canceled', 'suspended'].includes(productStatus);

  const hasKeySaved = Boolean(masked);
  const dirty =
    handle.trim() !== savedHandle.trim() ||
    validHours !== savedValidHours ||
    tapEnabled !== savedTapEnabled ||
    onlyDigits(docNumber) !== onlyDigits(savedDocNumber) ||
    apiKey.trim().length > 0;

  const hoursError = linkHoursError(validHours);
  const docError = documentInputError(docNumber);
  const keyError = apiKeyInputError(apiKey);
  const missingKey = !hasKeySaved && !apiKey.trim();
  const hasValidationError = Boolean(hoursError || docError || keyError);

  const canSave =
    canManage &&
    canConfigure &&
    handle.trim().length > 0 &&
    !missingKey &&
    !hasValidationError &&
    dirty;

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const discardChanges = () => {
    setHandle(savedHandle);
    setValidHours(savedValidHours);
    setTapEnabled(savedTapEnabled);
    setDocNumber(savedDocNumber);
    setApiKey('');
    setShowApiKey(false);
  };

  const onSave = async () => {
    if (!clinicId || !canSave) return;
    setSaving(true);
    try {
      await hubRecebeApi.putInfinitePayConfig({
        clinic_id: clinicId,
        handle: handle.trim().replace(/^\$/, ''),
        api_key: apiKey.trim() || undefined,
        default_valid_hours: Number(validHours),
        infinite_tap_enabled: tapEnabled,
        doc_number: onlyDigits(docNumber) || null,
      });
      showSuccess('Configuração do Petmi Recebe salva');
      await load();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível salvar');
    } finally {
      setSaving(false);
    }
  };

  const footerHint = (() => {
    if (!handle.trim()) return 'Informe a InfiniteTag para salvar.';
    if (missingKey) return 'Cole a API Key para salvar a primeira configuração.';
    if (keyError) return keyError;
    if (hoursError) return hoursError;
    if (docError) return docError;
    if (dirty) return 'Há alterações que ainda não foram salvas.';
    if (hasKeySaved) return 'Tudo salvo. Altere algum campo para habilitar o salvamento.';
    return 'Preencha a InfiniteTag e a API Key para conectar a InfinitePay.';
  })();

  const fieldsDisabled = !canManage || loading || saving;
  const linkReady = configReady && productStatus === 'active_configured';
  const tapActive = linkReady && tapEnvEnabled && savedTapEnabled;
  const tapSwitchDisabled = fieldsDisabled || (!tapEnvEnabled && !tapEnabled);

  if (permLoading) {
    return <p className="hub-clientes__muted">Carregando permissões…</p>;
  }

  if (!canRead) {
    return <Navigate to={HUB_SETTINGS_BASE} replace />;
  }

  return (
    <div className="hub-pm hub-recebe">
      <header className="hub-pm__intro">
        <h2 className="hub-pm__intro-title">Petmi Recebe</h2>
        <p className="hub-pm__intro-text">
          Cobranças pela conta InfinitePay da clínica. O link de pagamento é enviado ao tutor, e a
          aproximação cobra no celular da clínica, no caixa. Pix e cartão registrados manualmente no
          caixa continuam disponíveis.
        </p>
      </header>

      <div className={`hub-recebe__status hub-recebe__status--${meta.tone}`} role="status">
        <span className="hub-recebe__status-dot" aria-hidden />
        <div className="hub-recebe__status-copy">
          <p className="hub-recebe__status-title">{meta.label}</p>
          <p className="hub-recebe__status-hint">
            {meta.hint}
            {loadError ? ` (${loadError})` : null}
          </p>
          {loadError ? (
            <button
              type="button"
              className="hub-clientes__btn hub-clientes__btn--secondary hub-recebe__retry"
              onClick={() => void load()}
            >
              Tentar de novo
            </button>
          ) : null}
        </div>
        <span className={`hub-pm__badge${badgeClass(meta.tone)}`}>{meta.badge}</span>
      </div>

      {canConfigure && !loading ? (
        <div className="hub-recebe__channels" aria-label="Canais do Petmi Recebe">
          <div className="hub-recebe__channel">
            <span className="hub-recebe__channel-icon" aria-hidden>
              <Link2 size={16} strokeWidth={1.75} />
            </span>
            <div>
              <p className="hub-recebe__channel-name">Link ao tutor</p>
              <p className="hub-recebe__channel-state">
                {linkReady ? 'Disponível para enviar pelo pronto-para-envio' : 'Aguardando a conexão com a InfinitePay'}
              </p>
            </div>
            <span className={`hub-pm__badge${linkReady ? ' hub-pm__badge--ok' : ' hub-pm__badge--blocked'}`}>
              {linkReady ? 'Ativo' : 'Pendente'}
            </span>
          </div>
          <div className="hub-recebe__channel">
            <span className="hub-recebe__channel-icon" aria-hidden>
              <Smartphone size={16} strokeWidth={1.75} />
            </span>
            <div>
              <p className="hub-recebe__channel-name">Aproximação no caixa</p>
              <p className="hub-recebe__channel-state">
                {!tapEnvEnabled
                  ? 'Indisponível neste ambiente'
                  : tapActive
                    ? 'Disponível no pagamento da comanda'
                    : savedTapEnabled
                      ? 'Ligada, aguardando a conexão com a InfinitePay'
                      : 'Desligada nesta clínica'}
                {dirty && tapEnabled !== savedTapEnabled ? ' · alteração não salva' : ''}
              </p>
            </div>
            <span className={`hub-pm__badge${tapActive ? ' hub-pm__badge--ok' : ' hub-pm__badge--blocked'}`}>
              {tapActive ? 'Ativa' : !tapEnvEnabled ? 'Indisponível' : 'Desligada'}
            </span>
          </div>
        </div>
      ) : null}

      {canConfigure ? (
        <div className="hub-recebe__layout">
          <div className="hub-recebe__stack">
            <section className={`hub-pm__card${dirty ? ' hub-pm__card--dirty' : ''}`}>
              <div className="hub-pm__card-header">
                <div className="hub-pm__card-icon" aria-hidden>
                  <Link2 size={18} strokeWidth={1.75} />
                </div>
                <div className="hub-pm__card-heading">
                  <div className="hub-pm__card-title-row">
                    <h3 className="hub-pm__card-title">Conta InfinitePay</h3>
                  </div>
                  <p className="hub-pm__card-sub">
                    Conta da clínica. Vale para o link ao tutor e para a aproximação.
                  </p>
                </div>
              </div>

              <div className="hub-recebe__body">
                <div className="hub-recebe__form">
                  <div className="hub-recebe__field">
                    <label className="hub-recebe__label" htmlFor="hub-recebe-handle">
                      InfiniteTag
                    </label>
                    <p className="hub-recebe__hint" id="hub-recebe-handle-hint">
                      Nome de usuário da clínica na InfinitePay.
                    </p>
                    <div className="hub-recebe__input-row hub-recebe__input-row--prefix">
                      <span className="hub-recebe__affix hub-recebe__affix--prefix" aria-hidden>
                        $
                      </span>
                      <input
                        id="hub-recebe-handle"
                        className="hub-clientes__input"
                        value={handle}
                        disabled={fieldsDisabled}
                        onChange={(e) => setHandle(e.target.value.replace(/^\$/, ''))}
                        placeholder="clinica-exemplo"
                        autoComplete="off"
                        spellCheck={false}
                        aria-describedby="hub-recebe-handle-hint"
                      />
                    </div>
                  </div>

                  <div className="hub-recebe__field">
                    <label className="hub-recebe__label" htmlFor="hub-recebe-key">
                      API Key
                    </label>
                    <p className="hub-recebe__hint" id="hub-recebe-key-hint">
                      {hasKeySaved
                        ? 'A chave salva fica protegida. Preencha este campo somente se quiser trocá-la.'
                        : 'Cole a chave completa gerada no App InfinitePay. Ela começa com inchk_.'}
                    </p>
                    {hasKeySaved && !apiKey ? (
                      <p className="hub-recebe__key-note">Chave salva {masked}</p>
                    ) : null}
                    <div className="hub-recebe__input-row hub-recebe__input-row--action">
                      <input
                        id="hub-recebe-key"
                        className="hub-clientes__input"
                        type={showApiKey ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={apiKey}
                        disabled={fieldsDisabled}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={hasKeySaved ? 'Cole uma nova chave para trocar' : 'inchk_…'}
                        aria-describedby="hub-recebe-key-hint"
                        aria-invalid={Boolean(keyError)}
                      />
                      <button
                        type="button"
                        className="hub-recebe__affix hub-recebe__affix--suffix hub-recebe__icon-btn"
                        onClick={() => setShowApiKey((v) => !v)}
                        disabled={!apiKey}
                        aria-label={showApiKey ? 'Ocultar API Key' : 'Mostrar API Key'}
                        aria-pressed={showApiKey}
                      >
                        {showApiKey ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                      </button>
                    </div>
                    {keyError ? (
                      <p className="hub-recebe__error" role="alert">
                        {keyError}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            </section>

            <section className="hub-pm__card">
              <div className="hub-pm__card-header">
                <div className="hub-pm__card-icon" aria-hidden>
                  <Link2 size={18} strokeWidth={1.75} />
                </div>
                <div className="hub-pm__card-heading">
                  <div className="hub-pm__card-title-row">
                    <h3 className="hub-pm__card-title">Link de pagamento ao tutor</h3>
                  </div>
                  <p className="hub-pm__card-sub">
                    O tutor paga pelo checkout InfinitePay, por Pix ou cartão.
                  </p>
                </div>
              </div>
              <div className="hub-recebe__body">
                <div className="hub-recebe__field hub-recebe__field--narrow">
                  <label className="hub-recebe__label" htmlFor="hub-recebe-hours">
                    Validade do link
                  </label>
                  <p className="hub-recebe__hint" id="hub-recebe-hours-hint">
                    {linkHoursHint(validHours)}
                  </p>
                  <div className="hub-recebe__input-row hub-recebe__input-row--suffix">
                    <input
                      id="hub-recebe-hours"
                      className="hub-clientes__input"
                      type="number"
                      inputMode="numeric"
                      min={RECEBE_LINK_HOURS_MIN}
                      max={RECEBE_LINK_HOURS_MAX}
                      step={1}
                      value={validHours}
                      disabled={fieldsDisabled}
                      onChange={(e) => setValidHours(e.target.value)}
                      aria-describedby="hub-recebe-hours-hint"
                      aria-invalid={Boolean(hoursError)}
                    />
                    <span className="hub-recebe__affix hub-recebe__affix--suffix" aria-hidden>
                      horas
                    </span>
                  </div>
                  {hoursError ? (
                    <p className="hub-recebe__error" role="alert">
                      {hoursError}
                    </p>
                  ) : null}
                </div>
              </div>
            </section>

            <section className="hub-pm__card">
              <div className="hub-pm__card-header">
                <div className="hub-pm__card-icon" aria-hidden>
                  <Smartphone size={18} strokeWidth={1.75} />
                </div>
                <div className="hub-pm__card-heading">
                  <div className="hub-pm__card-title-row">
                    <h3 className="hub-pm__card-title">Cobrança por aproximação</h3>
                  </div>
                  <p className="hub-pm__card-sub">
                    InfiniteTap no celular da clínica, usado presencialmente no caixa.
                  </p>
                </div>
                <button
                  id="hub-recebe-tap"
                  type="button"
                  role="switch"
                  aria-checked={tapEnabled}
                  aria-label="Ativar aproximação nesta clínica"
                  className={`hub-recebe__switch${tapEnabled ? ' hub-recebe__switch--on' : ''}`}
                  disabled={tapSwitchDisabled}
                  onClick={() => setTapEnabled((v) => !v)}
                />
              </div>
              <div className="hub-recebe__body">
                <p className="hub-recebe__hint">
                  {tapEnabled
                    ? 'A opção Aproximação aparece no pagamento da comanda para quem pode cobrar pelo Petmi Recebe.'
                    : 'Com a aproximação desligada, o caixa mostra apenas o link de pagamento ao tutor.'}
                </p>
                {!tapEnvEnabled ? (
                  <p className="hub-recebe__callout" role="note">
                    A aproximação está indisponível neste ambiente. O link de pagamento ao tutor continua
                    funcionando normalmente.
                    {tapEnabled
                      ? ' Você pode desligar a aproximação desta clínica enquanto ela estiver indisponível.'
                      : ''}
                  </p>
                ) : null}

                <div className="hub-recebe__field">
                  <label className="hub-recebe__label" htmlFor="hub-recebe-doc">
                    CPF ou CNPJ da conta InfinitePay <span className="hub-recebe__optional">(opcional)</span>
                  </label>
                  <p className="hub-recebe__hint" id="hub-recebe-doc-hint">
                    Ajuda o app InfinitePay a conferir se o celular está na conta da clínica.
                  </p>
                  <input
                    id="hub-recebe-doc"
                    className="hub-clientes__input"
                    value={docNumber}
                    disabled={fieldsDisabled}
                    onChange={(e) => setDocNumber(formatDocumentInput(e.target.value))}
                    placeholder="000.000.000-00 ou 00.000.000/0000-00"
                    inputMode="numeric"
                    autoComplete="off"
                    aria-describedby="hub-recebe-doc-hint"
                    aria-invalid={Boolean(docError)}
                  />
                  {docError ? (
                    <p className="hub-recebe__error" role="alert">
                      {docError}
                    </p>
                  ) : null}
                </div>

                <ul className="hub-recebe__requirements">
                  <li>App InfinitePay instalado e conectado à conta da clínica.</li>
                  <li>Celular com NFC ligado. No Android, versão 11 ou superior.</li>
                  <li>A baixa no caixa acontece quando a equipe confere o NSU e confirma o pagamento.</li>
                </ul>
              </div>
            </section>

            {canManage ? (
              <div className={`hub-pm__footer hub-pm__footer--sticky hub-recebe__savebar${dirty ? ' hub-pm__footer--active' : ''}`}>
                <p className="hub-pm__hint" aria-live="polite">
                  {footerHint}
                </p>
                <div className="hub-pm__actions">
                  {dirty ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--secondary"
                      disabled={saving}
                      onClick={discardChanges}
                    >
                      Descartar alterações
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--primary"
                    disabled={saving || !canSave}
                    onClick={() => void onSave()}
                  >
                    {saving ? 'Salvando…' : 'Salvar configuração'}
                  </button>
                </div>
              </div>
            ) : (
              <p className="hub-clientes__muted">
                Somente o administrador da clínica pode alterar estas configurações.
              </p>
            )}
          </div>

          <aside className="hub-recebe__stack">
            <section className="hub-pm__card">
              <div className="hub-pm__card-header">
                <div className="hub-pm__card-heading">
                  <div className="hub-pm__card-title-row">
                    <h3 className="hub-pm__card-title">Como conectar a conta</h3>
                  </div>
                  <p className="hub-pm__card-sub">Checklist no App InfinitePay.</p>
                </div>
              </div>
              <div className="hub-recebe__body">
                <ol className="hub-recebe__steps">
                  {LINK_STEPS.map((text, index) => (
                    <li key={text} className="hub-recebe__step">
                      <span className="hub-recebe__step-num" aria-hidden>
                        {index + 1}
                      </span>
                      <p className="hub-recebe__step-text">{text}</p>
                    </li>
                  ))}
                </ol>
              </div>
            </section>

            <section className="hub-pm__card">
              <div className="hub-pm__card-header">
                <div className="hub-pm__card-heading">
                  <div className="hub-pm__card-title-row">
                    <h3 className="hub-pm__card-title">Como usar a aproximação</h3>
                  </div>
                  <p className="hub-pm__card-sub">Cobrança presencial no caixa da comanda.</p>
                </div>
              </div>
              <div className="hub-recebe__body">
                <ol className="hub-recebe__steps">
                  {TAP_STEPS.map((text, index) => (
                    <li key={text} className="hub-recebe__step">
                      <span className="hub-recebe__step-num" aria-hidden>
                        {index + 1}
                      </span>
                      <p className="hub-recebe__step-text">{text}</p>
                    </li>
                  ))}
                </ol>
                <p className="hub-recebe__aside-note">
                  <strong>Pagamento real</strong>
                  <span>
                    A InfinitePay não tem ambiente de testes. Para experimentar o link ou a
                    aproximação, cobre um valor baixo, a partir de R$ 1,00, e estorne no app se
                    necessário.
                  </span>
                </p>
              </div>
            </section>
          </aside>
        </div>
      ) : null}
    </div>
  );
};

export default HubRecebeSettingsPage;
