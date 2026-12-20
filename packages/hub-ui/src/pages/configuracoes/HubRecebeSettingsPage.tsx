import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { Link2 } from 'lucide-react';
import { getStoredClinicId, usePermissions } from '@petimi/web-core';
import { useAlert } from '../../components/AlertProvider';
import { hubRecebeApi } from '../../api/hubRecebeApi';
import { HUB_SETTINGS_BASE } from './hubSystemSettingsConfig';
import '../clientes/clientes.css';
import './hub-payment-methods.css';
import './hub-recebe-settings.css';

type StatusMeta = {
  label: string;
  hint: string;
  badge: string;
  tone: 'ok' | 'warn' | 'blocked' | 'error';
};

const SETUP_STEPS = [
  'No App InfinitePay, ative o Checkout Integrado.',
  'Crie uma API Key (começa com inchk_) e copie na hora — ela só aparece uma vez.',
  'Desligue descontos gerais na dashboard InfinitePay (o Hub controla o valor).',
  'Cole InfiniteTag e a chave ao lado e salve.',
  'Para aproximação: ative InfiniteTap no App InfinitePay, NFC no celular da clínica e o toggle abaixo.',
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
      hint: 'Verifique se a API local está no ar e se o Petmi Recebe está habilitado neste ambiente.',
      badge: 'Erro',
      tone: 'error',
    };
  }
  if (opts.featureEnabled === false) {
    return {
      label: 'Desligado neste ambiente',
      hint: 'O kill switch do servidor está off. Peça para ligar HUB_RECEBE_ENABLED no backend.',
      badge: 'Indisponível',
      tone: 'blocked',
    };
  }
  switch (opts.productStatus) {
    case 'active_configured':
      return {
        label: 'Pronto para gerar links',
        hint: 'A InfinitePay está configurada. Use o painel no pronto-para-envio da comanda ou do lote.',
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
        hint: 'Revise handle e API Key e salve de novo. Se persistir, gere outra chave no App InfinitePay.',
        badge: 'Atenção',
        tone: 'warn',
      };
    case 'suspended':
      return {
        label: 'Add-on suspenso',
        hint: 'Novos links ficam bloqueados. Pagamentos já gerados ainda podem ser confirmados.',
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
  const [handle, setHandle] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [masked, setMasked] = useState<string | null>(null);
  const [validHours, setValidHours] = useState(72);
  const [tapEnabled, setTapEnabled] = useState(false);
  const [docNumber, setDocNumber] = useState('');
  const [tapEnvEnabled, setTapEnvEnabled] = useState(false);
  const [savedHandle, setSavedHandle] = useState('');
  const [savedValidHours, setSavedValidHours] = useState(72);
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
      const nextHours = res.config?.default_valid_hours || 72;
      setProductStatus(res.addon.product_status);
      setFeatureEnabled(Boolean(res.addon.feature_enabled));
      setHandle(nextHandle);
      setSavedHandle(nextHandle);
      setMasked(res.config?.api_key_masked || null);
      setValidHours(nextHours);
      setSavedValidHours(nextHours);
      const nextTap = Boolean(res.config?.infinite_tap_enabled);
      const nextDoc = String(res.config?.doc_number || '');
      setTapEnabled(nextTap);
      setSavedTapEnabled(nextTap);
      setDocNumber(nextDoc);
      setSavedDocNumber(nextDoc);
      setTapEnvEnabled(Boolean(res.tap_env_enabled));
      setApiKey('');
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
    docNumber.replace(/\D/g, '') !== savedDocNumber.replace(/\D/g, '') ||
    apiKey.trim().length > 0;

  const canSave =
    canManage &&
    canConfigure &&
    handle.trim().length > 0 &&
    (apiKey.trim().length > 0 || hasKeySaved) &&
    dirty;

  const onSave = async () => {
    if (!clinicId || !canSave) return;
    setSaving(true);
    try {
      await hubRecebeApi.putInfinitePayConfig({
        clinic_id: clinicId,
        handle: handle.trim().replace(/^\$/, ''),
        api_key: apiKey.trim() || undefined,
        default_valid_hours: validHours,
        infinite_tap_enabled: tapEnabled,
        doc_number: docNumber.replace(/\D/g, '') || null,
      });
      showSuccess('Configuração salva');
      await load();
    } catch (e: unknown) {
      showError((e as Error)?.message || 'Não foi possível salvar');
    } finally {
      setSaving(false);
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
        <p className="hub-pm__intro-text">
          Cobrança online ao tutor pelo checkout InfinitePay. Não substitui Pix ou cartão no caixa —
          o link aparece no pronto-para-envio, separado do resumo PetiMi.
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
        </div>
        <span className={`hub-pm__badge${badgeClass(meta.tone)}`}>{meta.badge}</span>
      </div>

      {canConfigure ? (
        <div className="hub-recebe__layout">
          <section className={`hub-pm__card${dirty ? ' hub-pm__card--dirty' : ''}`}>
            <div className="hub-pm__card-header">
              <div className="hub-pm__card-icon" aria-hidden>
                <Link2 size={18} strokeWidth={1.75} />
              </div>
              <div className="hub-pm__card-heading">
                <div className="hub-pm__card-title-row">
                  <h3 className="hub-pm__card-title">Credenciais InfinitePay</h3>
                </div>
                <p className="hub-pm__card-sub">
                  Conta da clínica (não a da Petmi). A API Key só aparece uma vez no App.
                </p>
              </div>
            </div>

            <div className="hub-recebe__body">
              <div className="hub-recebe__form">
                <div className="hub-recebe__field">
                  <label className="hub-recebe__label" htmlFor="hub-recebe-handle">
                    InfiniteTag
                  </label>
                  <p className="hub-recebe__hint">Nome de usuário na InfinitePay.</p>
                  <div className="hub-recebe__input-row hub-recebe__input-row--prefix">
                    <span className="hub-recebe__affix hub-recebe__affix--prefix" aria-hidden>
                      $
                    </span>
                    <input
                      id="hub-recebe-handle"
                      className="hub-clientes__input"
                      value={handle}
                      disabled={!canManage || loading || saving}
                      onChange={(e) => setHandle(e.target.value.replace(/^\$/, ''))}
                      placeholder="clinica-exemplo"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                </div>

                <div className="hub-recebe__field">
                  <label className="hub-recebe__label" htmlFor="hub-recebe-key">
                    API Key
                  </label>
                  <p className="hub-recebe__hint">
                    Cole a chave completa. Depois de salvar, o Hub guarda só a máscara.
                  </p>
                  {hasKeySaved && !apiKey ? (
                    <p className="hub-recebe__key-note">{masked}</p>
                  ) : null}
                  <input
                    id="hub-recebe-key"
                    className="hub-clientes__input"
                    type="password"
                    autoComplete="new-password"
                    value={apiKey}
                    disabled={!canManage || loading || saving}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={hasKeySaved ? 'Cole uma nova chave para trocar' : 'inchk_…'}
                  />
                </div>

                <div className="hub-recebe__field">
                  <label className="hub-recebe__label" htmlFor="hub-recebe-hours">
                    Validade do link
                  </label>
                  <p className="hub-recebe__hint">Por quanto tempo o link de pagamento fica aberto.</p>
                  <div className="hub-recebe__input-row hub-recebe__input-row--suffix">
                    <input
                      id="hub-recebe-hours"
                      className="hub-clientes__input"
                      type="number"
                      min={1}
                      max={720}
                      value={validHours}
                      disabled={!canManage || loading || saving}
                      onChange={(e) => setValidHours(Number(e.target.value) || 72)}
                    />
                    <span className="hub-recebe__affix hub-recebe__affix--suffix" aria-hidden>
                      horas
                    </span>
                  </div>
                </div>

                <div className="hub-recebe__field">
                  <label className="hub-recebe__label" htmlFor="hub-recebe-tap">
                    Cobrança por aproximação (InfiniteTap)
                  </label>
                  <p className="hub-recebe__hint">
                    Canal presencial no caixa. O link ao tutor continua independente. Sem sandbox:
                    o teste é com pagamento real.
                  </p>
                  {!tapEnvEnabled ? (
                    <p className="hub-recebe__hint">
                      O kill switch do ambiente está desligado (`HUB_RECEBE_TAP_ENABLED`).
                    </p>
                  ) : null}
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
                    <input
                      id="hub-recebe-tap"
                      type="checkbox"
                      checked={tapEnabled}
                      disabled={!canManage || loading || saving || !tapEnvEnabled}
                      onChange={(e) => setTapEnabled(e.target.checked)}
                    />
                    Ativar aproximação nesta clínica
                  </label>
                </div>

                <div className="hub-recebe__field">
                  <label className="hub-recebe__label" htmlFor="hub-recebe-doc">
                    CPF/CNPJ da conta InfinitePay (opcional)
                  </label>
                  <p className="hub-recebe__hint">
                    Enviado no deeplink para o app conferir a conta. Não substitui a confirmação no
                    caixa.
                  </p>
                  <input
                    id="hub-recebe-doc"
                    className="hub-clientes__input"
                    value={docNumber}
                    disabled={!canManage || loading || saving}
                    onChange={(e) => setDocNumber(e.target.value)}
                    placeholder="Somente números"
                    inputMode="numeric"
                    autoComplete="off"
                  />
                </div>

                <p className="hub-recebe__callout">
                  A API Key continua obrigatória na primeira configuração. Depois disso, toggle de
                  aproximação e documento podem ser salvos sem colar a chave de novo.
                </p>
              </div>
            </div>

            {canManage ? (
              <div
                className={`hub-pm__footer${canSave ? ' hub-pm__footer--active' : ''}`}
              >
                <div className="hub-pm__actions">
                  <button
                    type="button"
                    className="hub-clientes__btn hub-clientes__btn--primary"
                    disabled={saving || !canSave}
                    onClick={() => void onSave()}
                  >
                    {saving ? 'Salvando…' : 'Salvar configuração'}
                  </button>
                </div>
                <p className="hub-pm__hint">
                  {dirty && !hasKeySaved && !apiKey.trim()
                    ? 'Cole a API Key para salvar a primeira configuração.'
                    : dirty
                      ? 'Há alterações prontas para salvar.'
                      : 'Preencha InfiniteTag e API Key para ativar os links.'}
                </p>
              </div>
            ) : (
              <p className="hub-clientes__muted" style={{ padding: '0 16px 16px' }}>
                Somente o administrador da clínica pode alterar estas credenciais.
              </p>
            )}
          </section>

          <aside className="hub-pm__card">
            <div className="hub-pm__card-header">
              <div className="hub-pm__card-heading">
                <div className="hub-pm__card-title-row">
                  <h3 className="hub-pm__card-title">Como configurar</h3>
                </div>
                <p className="hub-pm__card-sub">Checklist no App InfinitePay antes de colar aqui.</p>
              </div>
            </div>
            <div className="hub-recebe__body">
              <ol className="hub-recebe__steps">
                {SETUP_STEPS.map((text, index) => (
                  <li key={text} className="hub-recebe__step">
                    <span className="hub-recebe__step-num" aria-hidden>
                      {index + 1}
                    </span>
                    <p className="hub-recebe__step-text">{text}</p>
                  </li>
                ))}
              </ol>
              <p className="hub-recebe__aside-note">
                <strong>Onde o link aparece</strong>
                <span>
                  No pronto-para-envio da comanda ou do lote, separado do resumo PetiMi — Pix e
                  cartão no caixa continuam iguais.
                </span>
              </p>
            </div>
          </aside>
        </div>
      ) : null}
    </div>
  );
};

export default HubRecebeSettingsPage;
