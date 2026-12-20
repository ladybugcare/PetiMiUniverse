import type { Request, Response } from 'express';
import { publicApiBase } from './oauthCrypto';

export function oauthConfirmUiJsHandler(_req: Request, res: Response): void {
  const js = `(() => {
  const API = document.body.getAttribute('data-api') || '';
  const confirmationId = new URLSearchParams(window.location.search).get('confirmation_id') || '';
  let token = null;
  const errEl = document.getElementById('err');
  function showErr(m) { errEl.textContent = m || ''; }
  async function api(path, opts) {
    opts = opts || {};
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    if (token) headers.Authorization = 'Bearer ' + token;
    const res = await fetch(API + path, Object.assign({}, opts, { headers }));
    const data = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(data.error || data.message || ('HTTP ' + res.status));
    return data;
  }
  document.getElementById('btnLogin').addEventListener('click', async function () {
    showErr('');
    try {
      if (!confirmationId) throw new Error('Confirmação ausente na URL.');
      const email = document.getElementById('email').value.trim();
      const password = document.getElementById('password').value;
      const login = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email, password: password }),
      });
      token = login.session && login.session.access_token;
      if (!token) throw new Error('Login sem access_token');
      const preview = await api('/oauth/confirmations/' + confirmationId);
      document.getElementById('login').hidden = true;
      document.getElementById('review').hidden = false;
      document.getElementById('summary').textContent = preview.summary || '';
      document.getElementById('diff').textContent = preview.diff_text || '';
    } catch (e) {
      showErr(e.message || String(e));
    }
  });
  document.getElementById('btnApprove').addEventListener('click', async function () {
    showErr('');
    try {
      await api('/oauth/confirmations/' + confirmationId + '/approve', { method: 'POST', body: '{}' });
      document.getElementById('review').hidden = true;
      document.getElementById('done').hidden = false;
    } catch (e) {
      showErr(e.message || String(e));
    }
  });
})();`;
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).send(js);
}

export function oauthConfirmUiHandler(_req: Request, res: Response): void {
  const api = publicApiBase();
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Confirmar ação no PetMi</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 520px; margin: 40px auto; padding: 0 16px; color: #111; }
    h1 { font-size: 1.35rem; }
    label { display: block; margin-top: 12px; font-size: 0.9rem; }
    input, button { width: 100%; margin-top: 4px; padding: 10px; font-size: 1rem; box-sizing: border-box; }
    button { margin-top: 16px; cursor: pointer; background: #0b5; color: #fff; border: 0; border-radius: 8px; }
    .err { color: #b00020; margin-top: 12px; white-space: pre-wrap; }
    .muted { color: #555; font-size: 0.9rem; }
    pre { white-space: pre-wrap; background: #f6f6f6; padding: 12px; border-radius: 8px; }
  </style>
</head>
<body data-api="${api.replace(/"/g, '&quot;')}">
  <h1>Confirmar no PetMi</h1>
  <p class="muted">Fallback autenticado. Entre com a conta do Hub e revise o que será gravado no atendimento aberto.</p>
  <div id="err" class="err"></div>
  <section id="login">
    <label>E-mail<input id="email" type="email" autocomplete="username" /></label>
    <label>Senha<input id="password" type="password" autocomplete="current-password" /></label>
    <button type="button" id="btnLogin">Entrar</button>
  </section>
  <section id="review" hidden>
    <p id="summary"></p>
    <pre id="diff"></pre>
    <button type="button" id="btnApprove">Aprovar e autorizar a gravação</button>
  </section>
  <section id="done" hidden>
    <p>Aprovado. Volte ao ChatGPT e peça para concluir. O atendimento só muda depois dessa aprovação.</p>
  </section>
  <script src="/oauth/confirm-ui.js"></script>
</body>
</html>`;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.status(200).send(html);
}

export function confirmationApprovalUrl(confirmationId: string): string {
  return `${publicApiBase()}/oauth/confirm-ui?confirmation_id=${encodeURIComponent(confirmationId)}`;
}
