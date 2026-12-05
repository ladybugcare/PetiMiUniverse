import { useSyncExternalStore } from 'react';
import type { HubFiscalFeatureSession, HubSessionFeatures } from '../services/hubSessionApi';

const STORAGE_KEY = 'hub_features';
const EVENT = 'petimi:clinic-storage-updated';

const DEFAULT_DISABLED_FISCAL: HubFiscalFeatureSession = {
  enabled: false,
  environment: 'disabled',
  gate0_status: 'closed',
  production_emission_blocked: true,
  transmission_enabled: false,
  nfe55_commercial_enabled: false,
};

function readFiscalFeature(): HubFiscalFeatureSession {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DISABLED_FISCAL;
    const parsed = JSON.parse(raw) as HubSessionFeatures | null;
    if (parsed?.fiscal?.enabled === true) {
      return {
        enabled: true,
        environment: 'homologation',
        gate0_status: 'closed',
        production_emission_blocked: true,
        transmission_enabled: false,
        nfe55_commercial_enabled: false,
      };
    }
    return DEFAULT_DISABLED_FISCAL;
  } catch {
    return DEFAULT_DISABLED_FISCAL;
  }
}

function subscribe(onChange: () => void) {
  const handler = () => onChange();
  window.addEventListener(EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

let cachedRaw: string | null = null;
let cachedParsed: HubFiscalFeatureSession = DEFAULT_DISABLED_FISCAL;

function getSnapshot(): HubFiscalFeatureSession {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === cachedRaw) return cachedParsed;
  cachedRaw = raw;
  cachedParsed = readFiscalFeature();
  return cachedParsed;
}

function getServerSnapshot(): HubFiscalFeatureSession {
  return DEFAULT_DISABLED_FISCAL;
}

/**
 * Feature flag fail-closed do módulo Fiscal no Hub.
 *
 * Regras de segurança (DEV-FISCAL-001):
 * - Default estritamente `enabled: false`.
 * - Totalmente independente de `useHubEntitlements` (`is_beta` NUNCA libera o Fiscal).
 * - Sempre depende também da validação server-side em `/api/hub/fiscal/*`.
 */
export function useHubFiscalFeature(): HubFiscalFeatureSession {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
