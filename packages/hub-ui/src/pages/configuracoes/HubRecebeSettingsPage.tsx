import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, Eye, EyeOff } from 'lucide-react';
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
import { HubRecebeProviderLogo } from './HubRecebeProviderLogo';
import {
  disconnectBlockedMessage,
  infinitePayConnectionMeta,
  mercadoPagoAccountLabel,
  mercadoPagoActions,
  mercadoPagoChargeMeta,
  mercadoPagoStatusMeta,
  providerCardsStartOpen,
  oauthReturnFeedback,
} from './hubRecebeMercadoPagoUi';
import type { HubRecebeMercadoPagoConnection } from '../../api/hubRecebeApi';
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
  'Cole a InfiniteTag e a chave neste card e salve.',
] as const;

const TAP_STEPS = [
  'Ative o InfiniteTap no App InfinitePay e ligue o NFC do celular da clínica.',
  'Ligue a aproximação neste card e salve.',
  'No caixa, abra Pagamento e escolha Aproximação para gerar o QR.',
  'Depois do pagamento, confira o NSU no app e confirme no caixa. O retorno do celular não baixa o recebível sozinho.',
] as const;

function pageGateMeta(opts: {
  productStatus: string;
  featureEnabled: boolean | null;
  loadError: string | null;
  loading: boolean;
}): StatusMeta | null {
  if (opts.loading) {
    return {
      label: 'Carregando…',
      hint: 'Consultando os provedores de recebimento.',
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
  if (opts.productStatus === 'suspended') {
    return {
      label: 'Recebimentos suspensos',
      hint: 'Novas cobranças ficam bloqueadas. Pagamentos já gerados ainda podem ser confirmados.',
      badge: 'Suspenso',
      tone: 'blocked',
    };
  }
  if (opts.productStatus === 'canceled') {
    return {
      label: 'Petmi Recebe cancelado',
      hint: 'Esta clínica não tem Petmi Recebe ativo. Fale com a Petmi para reativar.',
      badge: 'Cancelado',
      tone: 'blocked',
    };
  }
  if (['unavailable'].includes(opts.productStatus)) {
    return {
      label: 'Aguardando liberação',
      hint: 'O Petmi Recebe precisa ser concedido pela plataforma antes de configurar os provedores.',
      badge: 'Bloqueado',
      tone: 'blocked',
    };
  }
  return null;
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
  const [searchParams, setSearchParams] = useSearchParams();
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
  const [mpOauthEnabled, setMpOauthEnabled] = useState(false);
  const [mpChargeEnabled, setMpChargeEnabled] = useState(false);
  const [mpConnection, setMpConnection] = useState<HubRecebeMercadoPagoConnection | null>(null);
  const [mpBusy, setMpBusy] = useState(false);
  const [infinitePayOpen, setInfinitePayOpen] = useState(false);
  const [mercadoPagoOpen, setMercadoPagoOpen] = useState(false);
  const [infinitePayHelpOpen, setInfinitePayHelpOpen] = useState(false);
  const [providersReady, setProvidersReady] = useState(false);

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
      setMpOauthEnabled(Boolean(res.mercadopago?.oauth_feature_enabled));
      setMpChargeEnabled(Boolean(res.mercadopago?.feature_enabled));
      setMpConnection(res.mercadopago?.connection ?? null);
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

  useEffect(() => {
    const feedback = oauthReturnFeedback(searchParams.toString());
    if (!feedback) return;
    setMercadoPagoOpen(true);
    if (feedback.kind === 'ok') showSuccess(feedback.message);
    else showError(feedback.message);
    const next = new URLSearchParams(searchParams);
    next.delete('mp_oauth');
    next.delete('mp_status');
    next.delete('code');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, showError, showSuccess]);

  useEffect(() => {
    if (loading || loadError || providersReady) return;
    const mobile = window.matchMedia('(max-width: 720px)').matches;
    const startOpen = providerCardsStartOpen({
      mobile,
      infinitePayConfigured: configReady,
      mercadoPago: mpConnection,
    });
    setInfinitePayOpen(startOpen.infinitePay);
    setInfinitePayHelpOpen(!configReady);
    setMercadoPagoOpen(startOpen.mercadoPago);
    setProvidersReady(true);
  }, [loading, loadError, providersReady, configReady, mpConnection]);

  useEffect(() => {
    if (dirty) setInfinitePayOpen(true);
  }, [dirty]);

  const gate = useMemo(
    () => pageGateMeta({ productStatus, featureEnabled, loadError, loading }),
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
  const tapSwitchDisabled = fieldsDisabled || (!tapEnvEnabled && !tapEnabled);
  const infinitePayMeta = infinitePayConnectionMeta({ configured: configReady });
  const mpMeta = mercadoPagoStatusMeta({ oauthEnabled: mpOauthEnabled, connection: mpConnection });
  const mpChargeMeta = mercadoPagoChargeMeta({
    chargesAvailable: Boolean(mpChargeEnabled && mpConnection?.charges_available),
  });
  const mpAccount = mercadoPagoAccountLabel(mpConnection);
  const mpActions = mercadoPagoActions({
    canManage,
    oauthEnabled: mpOauthEnabled && canConfigure,
    chargesAvailable: Boolean(mpChargeEnabled && mpConnection?.charges_available),
    connection: mpConnection,
  });
  const mpDisconnectBlock = disconnectBlockedMessage(mpConnection);

  const startMercadoPagoConnect = async () => {
    if (!clinicId || mpBusy) return;
    setMpBusy(true);
    try {
      const started = await hubRecebeApi.startMercadoPagoOAuth({ clinic_id: clinicId });
      window.location.assign(started.authorization_url);
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível iniciar a conexão com o Mercado Pago');
      setMpBusy(false);
    }
  };

  const deactivateMercadoPago = async () => {
    if (!clinicId || mpBusy) return;
    if (!window.confirm('Desativar novas cobranças do Mercado Pago? A conta continua disponível para conciliar operações existentes.')) {
      return;
    }
    setMpBusy(true);
    try {
      await hubRecebeApi.deactivateMercadoPago(clinicId);
      showSuccess('Novas cobranças do Mercado Pago foram desativadas.');
      await load();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível desativar as cobranças');
    } finally {
      setMpBusy(false);
    }
  };

  const disconnectMercadoPago = async () => {
    if (!clinicId || mpBusy) return;
    if (mpDisconnectBlock) {
      showError(mpDisconnectBlock);
      return;
    }
    if (
      !window.confirm(
        'Desconectar a conta Mercado Pago? Os dados de conexão desta clínica serão removidos. O histórico financeiro permanece.',
      )
    ) {
      return;
    }
    setMpBusy(true);
    try {
      await hubRecebeApi.disconnectMercadoPago(clinicId);
      showSuccess('Mercado Pago desconectado.');
      await load();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível desconectar o Mercado Pago');
    } finally {
      setMpBusy(false);
    }
  };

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
        <p className="hub-pm__intro-text">Gerencie suas contas e formas de recebimento.</p>
      </header>

      {gate ? (
        <div className={`hub-recebe__status hub-recebe__status--${gate.tone}`} role="status">
          <span className="hub-recebe__status-dot" aria-hidden />
          <div className="hub-recebe__status-copy">
            <p className="hub-recebe__status-title">{gate.label}</p>
            <p className="hub-recebe__status-hint">
              {gate.hint}
              {loadError ? ` (${loadError})` : null}
            </p>
            {loadError ? (
              <button
                type="button"
                className="hub-clientes__btn hub-clientes__btn--outline hub-recebe__retry"
                onClick={() => void load()}
              >
                Tentar de novo
              </button>
            ) : null}
          </div>
          <span className={`hub-pm__badge${badgeClass(gate.tone)}`}>{gate.badge}</span>
        </div>
      ) : null}

      {canConfigure && !loading ? (
        <div className="hub-recebe__providers">
          <section
            className={`hub-pm__card hub-recebe__provider${dirty ? ' hub-pm__card--dirty' : ''}`}
            data-testid="recebe-provider-infinitepay"
          >
            <button
              type="button"
              className="hub-recebe__provider-toggle"
              aria-expanded={infinitePayOpen}
              aria-controls="recebe-provider-infinitepay-panel"
              onClick={() => setInfinitePayOpen((open) => !open)}
            >
              <span className="hub-recebe__provider-brand">
                <HubRecebeProviderLogo provider="infinitepay" />
                <span className="hub-pm__sr-only">InfinitePay</span>
                <span className="hub-recebe__provider-copy">
                  <span className="hub-recebe__provider-summary">
                    {savedHandle ? `$${savedHandle}` : infinitePayMeta.hint}
                  </span>
                </span>
              </span>
              <span className="hub-recebe__provider-badges">
                {dirty ? <span className="hub-pm__badge hub-pm__badge--warn">Não salvo</span> : null}
                <span className={`hub-pm__badge${badgeClass(infinitePayMeta.tone)}`}>{infinitePayMeta.badge}</span>
                <span className={`hub-pm__badge${linkReady ? ' hub-pm__badge--ok' : ' hub-pm__badge--blocked'}`}>
                  {linkReady ? 'Cobrança ativa' : 'Cobrança pendente'}
                </span>
              </span>
              <span className="hub-recebe__expand">
                <span className="hub-recebe__expand-label">{infinitePayOpen ? 'Fechar' : 'Abrir'}</span>
                <ChevronDown
                  size={18}
                  strokeWidth={1.75}
                  className={`hub-recebe__chevron${infinitePayOpen ? ' hub-recebe__chevron--open' : ''}`}
                  aria-hidden
                />
              </span>
            </button>

            <div
              className="hub-recebe__body"
              id="recebe-provider-infinitepay-panel"
              hidden={!infinitePayOpen}
            >
                <section className="hub-recebe__section">
                  <h3 className="hub-recebe__section-title">Conta e link ao tutor</h3>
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

                <section className="hub-recebe__section">
                  <h3 className="hub-recebe__section-title">Aproximação no caixa</h3>
                  <div className="hub-recebe__tap">
                  <div className="hub-recebe__tap-head">
                    <div>
                      <p className="hub-recebe__label">Cobrança por aproximação</p>
                      <p className="hub-recebe__hint">InfiniteTap no celular da clínica, usado presencialmente no caixa.</p>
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
                  </div>
                </section>

                <div className="hub-recebe__help">
                  <button
                    type="button"
                    className="hub-recebe__help-toggle"
                    aria-expanded={infinitePayHelpOpen}
                    aria-controls="recebe-infinitepay-help"
                    onClick={() => setInfinitePayHelpOpen((open) => !open)}
                  >
                    Como configurar a InfinitePay
                    <ChevronDown
                      size={16}
                      strokeWidth={1.75}
                      className={`hub-recebe__chevron${infinitePayHelpOpen ? ' hub-recebe__chevron--open' : ''}`}
                      aria-hidden
                    />
                  </button>
                  <div
                    className="hub-recebe__help-body"
                    id="recebe-infinitepay-help"
                    hidden={!infinitePayHelpOpen}
                  >
                    <div>
                      <p className="hub-recebe__help-title">Link de pagamento</p>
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
                    <div>
                      <p className="hub-recebe__help-title">Aproximação no caixa</p>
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
                    </div>
                    <ul className="hub-recebe__requirements">
                      <li>App InfinitePay instalado e conectado à conta da clínica.</li>
                      <li>Celular com NFC ligado. No Android, versão 11 ou superior.</li>
                      <li>A baixa no caixa acontece quando a equipe confere o NSU e confirma o pagamento.</li>
                    </ul>
                    <p className="hub-recebe__aside-note">
                      <strong>Pagamento real</strong>
                      <span>
                        A InfinitePay não tem ambiente de testes. Para experimentar o link ou a
                        aproximação, cobre um valor baixo, a partir de R$ 1,00, e estorne no app se
                        necessário.
                      </span>
                    </p>
                  </div>
                </div>

                {canManage && (dirty || !configReady) ? (
                  <div className={`hub-pm__footer hub-pm__footer--sticky hub-recebe__savebar${dirty ? ' hub-pm__footer--active' : ''}`}>
                    <p className="hub-pm__hint" aria-live="polite">
                      {footerHint}
                    </p>
                    <div className="hub-pm__actions">
                      {dirty ? (
                        <button
                          type="button"
                          className="hub-clientes__btn hub-clientes__btn--outline"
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
                ) : canManage ? (
                  <p className="hub-recebe__saved">Configuração salva.</p>
                ) : (
                  <p className="hub-clientes__muted">
                    Somente o administrador da clínica pode alterar estas configurações.
                  </p>
                )}
              </div>
          </section>

          <section className="hub-pm__card hub-recebe__provider" data-testid="recebe-provider-mercadopago">
            <button
              type="button"
              className="hub-recebe__provider-toggle"
              aria-expanded={mercadoPagoOpen}
              aria-controls="recebe-provider-mercadopago-panel"
              onClick={() => setMercadoPagoOpen((open) => !open)}
            >
              <span className="hub-recebe__provider-brand">
                <HubRecebeProviderLogo provider="mercadopago" />
                <span className="hub-recebe__provider-copy">
                  <span className="hub-pm__card-title">Mercado Pago</span>
                  <span className="hub-recebe__provider-summary">{mpAccount || mpMeta.hint}</span>
                </span>
              </span>
              <span className="hub-recebe__provider-badges">
                <span className={`hub-pm__badge${badgeClass(mpMeta.tone)}`}>{mpMeta.badge}</span>
                <span className={`hub-pm__badge${badgeClass(mpChargeMeta.tone)}`}>{mpChargeMeta.badge}</span>
              </span>
              <span className="hub-recebe__expand">
                <span className="hub-recebe__expand-label">{mercadoPagoOpen ? 'Fechar' : 'Abrir'}</span>
                <ChevronDown
                  size={18}
                  strokeWidth={1.75}
                  className={`hub-recebe__chevron${mercadoPagoOpen ? ' hub-recebe__chevron--open' : ''}`}
                  aria-hidden
                />
              </span>
            </button>

            <div
              className="hub-recebe__body"
              id="recebe-provider-mercadopago-panel"
              hidden={!mercadoPagoOpen}
            >
              {mpAccount ? (
                <div className="hub-recebe__account-card">
                  <p className="hub-recebe__account-kicker">Conta da clínica</p>
                  <p className="hub-recebe__account-name">{mpAccount}</p>
                </div>
              ) : (
                <p className="hub-recebe__hint">{mpMeta.hint}</p>
              )}
              {mpConnection?.manual_reconciliation_required ? (
                <p className="hub-recebe__callout" role="note">
                  Há operações que precisam de conferência manual depois da alteração desta conexão.
                </p>
              ) : null}
              {mpDisconnectBlock ? (
                <p className="hub-recebe__callout" role="note">
                  {mpDisconnectBlock}
                </p>
              ) : null}
              {mpConnection?.status === 'status_unavailable' ? (
                <button
                  type="button"
                  className="hub-clientes__btn hub-clientes__btn--outline"
                  onClick={() => void load()}
                >
                  Tentar de novo
                </button>
              ) : null}
              {canManage ? (
                <div className="hub-recebe__provider-actions">
                  {mpActions.connect ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--primary"
                      disabled={mpBusy}
                      onClick={() => void startMercadoPagoConnect()}
                    >
                      {mpBusy ? 'Redirecionando…' : 'Conectar Mercado Pago'}
                    </button>
                  ) : null}
                  {mpActions.reconnect ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--outline"
                      disabled={mpBusy}
                      onClick={() => void startMercadoPagoConnect()}
                    >
                      Reconectar conta
                    </button>
                  ) : null}
                  {mpActions.deactivate ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-clientes__btn--outline"
                      disabled={mpBusy}
                      onClick={() => void deactivateMercadoPago()}
                    >
                      Desativar novas cobranças
                    </button>
                  ) : null}
                  {mpActions.disconnect ? (
                    <button
                      type="button"
                      className="hub-clientes__btn hub-recebe__btn-danger"
                      disabled={mpBusy}
                      onClick={() => void disconnectMercadoPago()}
                    >
                      Desconectar conta
                    </button>
                  ) : null}
                </div>
              ) : (
                <p className="hub-clientes__muted">
                  Somente o administrador da clínica pode conectar ou alterar o Mercado Pago.
                </p>
              )}
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
};

export default HubRecebeSettingsPage;
