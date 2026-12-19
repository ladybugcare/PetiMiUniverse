const DEFAULT_PREFIXES = [
  'https://chatgpt.com/',
  'https://chat.openai.com/',
  'https://chatgpt.com',
  'http://localhost:',
  'http://127.0.0.1:',
];

export function oauthRedirectAllowlist(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.PETMI_OAUTH_REDIRECT_ALLOWLIST;
  if (!raw?.trim()) return DEFAULT_PREFIXES;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isAllowedOAuthRedirectUri(uri: string, env: NodeJS.ProcessEnv = process.env): boolean {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
    return false;
  }
  return oauthRedirectAllowlist(env).some((prefix) => uri === prefix || uri.startsWith(prefix));
}
