import React, { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { Mail, Lock, ArrowRight, Eye, EyeOff } from 'lucide-react';
import { login, safeInternalReturnPath, useAuth } from '@petimi/web-core';
import { getHubPostLoginDestination } from '../authNavigation';
import { signupLinkState } from '../utils/signupReturn';
import { applyHubSessionContext, hubSessionApi } from '../services/hubSessionApi';
import { HubCheckbox } from '@petimi/hub-ui';

const vetBase = (import.meta.env.VITE_VET_WEB_URL || '').replace(/\/$/, '');
const REMEMBER_KEY = 'petimi_hub_login_remember';
const REMEMBER_EMAIL_KEY = 'petimi_hub_login_email';
const baseUrl = (import.meta.env.BASE_URL || '/').replace(/\/?$/, '/');
const logoSrc = `${baseUrl}petmi-hub.svg`;

const HubLoginPage: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passwordResetNotice, setPasswordResetNotice] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { setAuthFromLogin, user, loading: authLoading } = useAuth();

  const redirectAfterLogin = useMemo(
    () => safeInternalReturnPath(searchParams.get('redirect')),
    [searchParams],
  );
  const isInviteLogin = Boolean(redirectAfterLogin?.startsWith('/accept-invitation'));

  useEffect(() => {
    try {
      const remembered = localStorage.getItem(REMEMBER_KEY) === '1';
      const savedEmail = localStorage.getItem(REMEMBER_EMAIL_KEY);
      if (remembered && savedEmail) {
        setRememberMe(true);
        setEmail(savedEmail);
      }
    } catch {
      /* ignore */
    }
  }, []);

  // Se a rota protegida redirecionou cedo demais e a sessão hidratou depois, volta ao Hub.
  // Reidrata /session/context para não mandar de novo ao onboarding com localStorage stale.
  useEffect(() => {
    if (authLoading || !user || isInviteLogin) return;
    let cancelled = false;
    (async () => {
      if (redirectAfterLogin) {
        navigate(redirectAfterLogin, { replace: true });
        return;
      }
      try {
        try {
          const ctx = await hubSessionApi.getContext();
          if (cancelled) return;
          applyHubSessionContext(ctx);
          const dest = getHubPostLoginDestination(
            { user, clinicUser: ctx.clinicUser, onboarding: ctx.onboarding, session: null },
            vetBase || undefined,
          );
          if (dest.type === 'external') {
            window.location.replace(dest.url);
          } else {
            navigate(dest.path, { replace: true });
          }
          return;
        } catch {
          /* fallback: cache local */
        }
        if (cancelled) return;
        const raw = localStorage.getItem('clinic_user');
        const clinicUser = raw ? JSON.parse(raw) : null;
        const rawOnb = localStorage.getItem('clinicOnboarding');
        const onboarding = rawOnb ? JSON.parse(rawOnb) : null;
        const dest = getHubPostLoginDestination(
          { user, clinicUser, onboarding, session: null },
          vetBase || undefined,
        );
        if (dest.type === 'external') {
          window.location.replace(dest.url);
        } else {
          navigate(dest.path, { replace: true });
        }
      } catch {
        if (!cancelled) navigate('/hub/dashboard', { replace: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, user, isInviteLogin, redirectAfterLogin, navigate]);

  useEffect(() => {
    const st = (location.state as { passwordReset?: boolean } | null)?.passwordReset;
    if (st) {
      setPasswordResetNotice(true);
    }
  }, [location.state]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setPasswordResetNotice(false);
    try {
      const data = (await login({
        email: email.trim(),
        password,
      })) as Record<string, unknown>;
      await setAuthFromLogin(data);

      let destPayload: Record<string, unknown> = data;
      try {
        const ctx = await hubSessionApi.getContext();
        applyHubSessionContext(ctx);
        destPayload = {
          ...data,
          clinicUser: ctx.clinicUser ?? data.clinicUser,
          onboarding: ctx.onboarding ?? data.onboarding,
        };
      } catch {
        /* login payload já trouxe clinic_user quando disponível */
      }

      try {
        if (rememberMe) {
          localStorage.setItem(REMEMBER_KEY, '1');
          localStorage.setItem(REMEMBER_EMAIL_KEY, email.trim());
        } else {
          localStorage.removeItem(REMEMBER_KEY);
          localStorage.removeItem(REMEMBER_EMAIL_KEY);
        }
      } catch {
        /* ignore */
      }

      if (redirectAfterLogin) {
        navigate(redirectAfterLogin, { replace: true });
        return;
      }

      const dest = getHubPostLoginDestination(destPayload, vetBase || undefined);
      if (dest.type === 'external') {
        window.location.replace(dest.url);
      } else {
        navigate(dest.path, { replace: true });
      }
    } catch (err: unknown) {
      const msg =
        typeof (err as Error)?.message === 'string'
          ? (err as Error).message
          : 'Erro inesperado ao fazer login';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const vetLogin = vetBase ? `${vetBase}/login` : null;

  return (
    <div className="hub-login-page-root">
      <Link to="/" className="hub-login-page-back">
        ← Início
      </Link>

      <div className="hub-login-page-card">
        <div className="hub-login-page-logo-row hub-login-page-logo-row--wordmark">
          <img
            src={logoSrc}
            alt="PetMi Hub"
            className="hub-login-page-logo-img hub-login-page-logo-img--wordmark"
            width={206}
            height={48}
          />
        </div>

        <h1 className="hub-login-page-welcome">Bem-vindo de volta! 👋</h1>
        <p className="hub-login-page-subwelcome">
          {isInviteLogin
            ? 'Entre com a conta do e-mail convidado para aceitar o acesso à clínica.'
            : 'Faça login para acessar sua conta PetMi Hub'}
        </p>

        <form onSubmit={handleLogin}>
          <div className="hub-login-page-field-block">
            <label htmlFor="hub-email" className="hub-login-page-label">
              Email
            </label>
            <div className="hub-login-page-field-row">
              <span className="hub-login-page-field-icon" aria-hidden>
                <Mail size={20} color="#c86a4d" strokeWidth={2} />
              </span>
              <input
                id="hub-email"
                type="email"
                className="hub-login-page-text-input"
                placeholder="seu.email@exemplo.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
              />
            </div>
          </div>

          <div className="hub-login-page-field-block hub-login-page-field-block--tight">
            <label htmlFor="hub-password" className="hub-login-page-label">
              Senha
            </label>
            <div className="hub-login-page-field-row">
              <span className="hub-login-page-field-icon" aria-hidden>
                <Lock size={20} color="#c86a4d" strokeWidth={2} />
              </span>
              <div className="hub-login-page-password-wrap">
                <input
                  id="hub-password"
                  type={showPassword ? 'text' : 'password'}
                  className="hub-login-page-password-input"
                  placeholder="Digite sua senha"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className="hub-login-page-password-toggle"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                >
                  {showPassword ? <EyeOff size={20} /> : <Eye size={20} />}
                </button>
              </div>
            </div>
          </div>

          <div className="hub-login-page-options">
            <HubCheckbox className="hub-login-page-remember" checked={rememberMe} onChange={setRememberMe}>
              Lembrar de mim
            </HubCheckbox>
            <Link to="/forgot-password" className="hub-login-page-forgot">
              Esqueci minha senha
            </Link>
          </div>

          {passwordResetNotice && (
            <div className="hub-login-page-msg hub-login-page-msg--success">
              Senha atualizada. Faça login com a nova senha.
            </div>
          )}

          {error && <div className="hub-login-page-msg hub-login-page-msg--error">{error}</div>}

          <button type="submit" className="hub-login-page-submit" disabled={loading}>
            {loading ? 'Entrando...' : isInviteLogin ? 'Entrar e aceitar convite' : 'Entrar'}
            {!loading && <ArrowRight size={20} aria-hidden />}
          </button>
        </form>

        <p className="hub-login-page-footer">
          Ainda não tem uma conta? <Link to="/signup" state={signupLinkState(location)}>Criar conta da clínica →</Link>
        </p>

        {vetLogin && (
          <p className="hub-login-page-secondary">
            <a href={vetLogin}>Ir para o login PetMi Shift</a>
          </p>
        )}
      </div>
    </div>
  );
};

export default HubLoginPage;
