const PREFIX = 'hub_tap_device:';

async function storageKey(token: string): Promise<string> {
  const bytes = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${PREFIX}${hex}`;
}

function randomKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Chave local do aparelho, usada para recuperar o mesmo handoff depois de recarregar. */
export async function getOrCreateTapDeviceKey(token: string): Promise<string> {
  const key = await storageKey(token);
  try {
    const existing = localStorage.getItem(key);
    if (existing && existing.length >= 32) return existing;
    const created = randomKey();
    localStorage.setItem(key, created);
    return created;
  } catch {
    return randomKey();
  }
}

export async function readTapDeviceKey(token: string): Promise<string | null> {
  try {
    return localStorage.getItem(await storageKey(token));
  } catch {
    return null;
  }
}

export function useNoReferrer() {
  if (typeof document === 'undefined') return;
  let meta = document.querySelector('meta[name="referrer"]') as HTMLMetaElement | null;
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'referrer';
    document.head.appendChild(meta);
  }
  meta.content = 'no-referrer';
}
