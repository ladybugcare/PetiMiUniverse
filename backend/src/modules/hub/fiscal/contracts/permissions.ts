/**
 * Catálogo canônico de permissões do namespace `hub.fiscal.*`.
 * Fonte única compartilhada entre backend e frontend.
 */

export const HUB_FISCAL_PERMISSIONS = {
  READ: 'hub.fiscal.read',
  CONFIG: 'hub.fiscal.config',
  ISSUE: 'hub.fiscal.issue',
  CANCEL: 'hub.fiscal.cancel',
  RECONCILE: 'hub.fiscal.reconcile',
  EXPORT: 'hub.fiscal.export',
  ACTIVATE_PROD: 'hub.fiscal.activate_prod',
} as const;

export type HubFiscalPermission =
  (typeof HUB_FISCAL_PERMISSIONS)[keyof typeof HUB_FISCAL_PERMISSIONS];

export const ALL_HUB_FISCAL_PERMISSIONS: readonly HubFiscalPermission[] = [
  HUB_FISCAL_PERMISSIONS.READ,
  HUB_FISCAL_PERMISSIONS.CONFIG,
  HUB_FISCAL_PERMISSIONS.ISSUE,
  HUB_FISCAL_PERMISSIONS.CANCEL,
  HUB_FISCAL_PERMISSIONS.RECONCILE,
  HUB_FISCAL_PERMISSIONS.EXPORT,
  HUB_FISCAL_PERMISSIONS.ACTIVATE_PROD,
] as const;

/**
 * Permissões sensíveis que JAMAIS podem ser concedidas por wildcard (incluindo CADMIN).
 * `hub.fiscal.activate_prod` exige aprovação formal pós-Gate GP + atribuição explícita.
 */
export const FISCAL_NON_WILDCARD_PERMISSIONS: readonly HubFiscalPermission[] = [
  HUB_FISCAL_PERMISSIONS.ACTIVATE_PROD,
] as const;

export function isNonWildcardFiscalPermission(permission: string): boolean {
  return (FISCAL_NON_WILDCARD_PERMISSIONS as readonly string[]).includes(permission);
}
