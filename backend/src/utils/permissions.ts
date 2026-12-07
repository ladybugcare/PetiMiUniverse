// Permission system for role-based access control (RBAC)

import {
  permissionsFromOperationalAreas,
  sanitizeOperationalAreas,
} from './operationalAreas';

export type Role =
  | 'CADMIN'
  | 'CMANAGER'
  | 'CASSISTANT'
  | 'CVET_INTERNAL'
  | 'CGROOMER'
  | 'CFINANCE'
  | 'CSTAFF';

export const PERMISSIONS: Record<Role, string[]> = {
  CADMIN: [
    'unit.create',
    'unit.edit',
    'unit.delete',
    'unit.view.all',
    'user.invite',
    'user.edit',
    'user.delete',
    'user.view.all',
    'demand.create',
    'demand.edit',
    'demand.delete',
    'demand.view.all',
    'application.approve',
    'application.reject',
    'application.view.all',
    'marketplace.create',
    'marketplace.edit',
    'marketplace.delete',
    'audit.view',
    'hub.guardians.read',
    'hub.guardians.write',
    'hub.pets.read',
    'hub.pets.write',
    'hub.pets.death.invalidate',
    'hub.service_types.read',
    'hub.service_types.write',
    'hub.inventory.read',
    'hub.inventory.write',
    'hub.staff.read',
    'hub.staff.write',
    'hub.staff.invite',
    'hub.staff.roles.assign',
    'hub.appointments.read',
    'hub.appointments.write',
    'hub.prospects.read',
    'hub.prospects.write',
    'hub.quotes.read',
    'hub.quotes.write',
    'hub.clinic.read',
    'hub.clinic.write',
    'hub.clinic.med_orders.manage',
    'hub.clinic.med_admin.write',
    'grooming.queue.read',
    'grooming.queue.manage',
    'boarding.reservations.read',
    'boarding.reservations.manage',
    'boarding.daily_report.write',
    'pickup.routes.read',
    'pickup.routes.manage',
    'pickup.stops.update',
    'hub.financial.read',
    'hub.financial.write',
    'hub.reports.read',
    'hub.receivables.create',
    'hub.cash.session',
    'hub.cash.receive',
    'hub.payments.reverse',
    'hub.financial.adjust',
    /** Emitir cobrança complementar vinculada a recebível já pago/parcial (delegável). */
    'hub.receivables.complement',
    /** Gestão de cobranças já recebidas (filtro Pagas + ações gerenciais) — somente CADMIN. */
    'hub.receivables.manage',
    'reception.ops.read',
    'reception.ops.manage',
    /** Módulo Fiscal (Fatia 1 DEV-FISCAL-001 — protegido adicionalmente por feature flag fail-closed). */
    'hub.fiscal.read',
    'hub.fiscal.config',
    'hub.fiscal.issue',
    'hub.fiscal.cancel',
    'hub.fiscal.reconcile',
    'hub.fiscal.export',
    /** Petmi Recebe (add-on cobrança online). */
    'hub.recebe.read',
    'hub.recebe.manage',
    'hub.recebe.create',
    'hub.recebe.resolve',
  ],
  CMANAGER: [
    'unit.edit',
    'unit.view',
    'user.invite',
    'user.view',
    'demand.create',
    'demand.edit',
    'demand.delete',
    'demand.view',
    'application.approve',
    'application.reject',
    'application.view',
    'marketplace.create',
    'marketplace.edit',
    'hub.guardians.read',
    'hub.guardians.write',
    'hub.pets.read',
    'hub.pets.write',
    'hub.pets.death.invalidate',
    'hub.service_types.read',
    'hub.service_types.write',
    'hub.inventory.read',
    'hub.inventory.write',
    'hub.staff.read',
    'hub.staff.write',
    'hub.staff.invite',
    'hub.appointments.read',
    'hub.appointments.write',
    'hub.prospects.read',
    'hub.prospects.write',
    'hub.quotes.read',
    'hub.quotes.write',
    'hub.clinic.read',
    'hub.clinic.write',
    'hub.clinic.med_orders.manage',
    'hub.clinic.med_admin.write',
    'grooming.queue.read',
    'grooming.queue.manage',
    'boarding.reservations.read',
    'boarding.reservations.manage',
    'boarding.daily_report.write',
    'pickup.routes.read',
    'pickup.routes.manage',
    'pickup.stops.update',
    'hub.financial.read',
    'hub.financial.write',
    'hub.reports.read',
    'hub.receivables.create',
    'hub.cash.session',
    'hub.cash.receive',
    'hub.payments.reverse',
    'hub.financial.adjust',
    'hub.receivables.complement',
    'reception.ops.read',
    'reception.ops.manage',
    'hub.fiscal.read',
    'hub.fiscal.reconcile',
    'hub.fiscal.export',
    'hub.recebe.read',
    'hub.recebe.create',
    'hub.recebe.resolve',
  ],
  CASSISTANT: [
    'unit.view',
    'user.view',
    'demand.create',
    'demand.view',
    'application.view',
    'marketplace.view',
    'hub.guardians.read',
    'hub.pets.read',
    'hub.service_types.read',
    'hub.inventory.read',
    'hub.staff.read',
    'hub.appointments.read',
    'hub.appointments.write',
    'hub.prospects.read',
    'hub.quotes.read',
    'grooming.queue.read',
    'boarding.reservations.read',
    'boarding.reservations.manage',
    'boarding.daily_report.write',
    'pickup.routes.read',
    'pickup.routes.manage',
    'pickup.stops.update',
    'hub.financial.read',
    'hub.reports.read',
    'hub.cash.session',
    'hub.cash.receive',
    'hub.receivables.create',
    'hub.receivables.complement',
    'reception.ops.read',
    'reception.ops.manage',
    'hub.recebe.read',
    'hub.recebe.create',
  ],
  CVET_INTERNAL: [
    'unit.view',
    'demand.view',
    'application.create.internal',
    'application.view.own',
    'hub.inventory.read',
    'hub.staff.read',
    'hub.appointments.read',
    'hub.clinic.read',
    'hub.clinic.write',
    'hub.clinic.med_orders.manage',
    'hub.clinic.med_admin.write',
    'hub.service_types.read',
    'hub.commissions.read_own',
  ],
  CGROOMER: [
    'unit.view',
    'hub.guardians.read',
    'hub.pets.read',
    'hub.service_types.read',
    'hub.appointments.read',
    'grooming.queue.read',
    'grooming.queue.manage',
    'boarding.reservations.read',
    'boarding.reservations.manage',
    'boarding.daily_report.write',
  ],
  CFINANCE: [
    'unit.view',
    'hub.guardians.read',
    'hub.pets.read',
    'hub.service_types.read',
    'hub.inventory.read',
    'hub.inventory.write',
    'hub.appointments.read',
    'grooming.queue.read',
    'boarding.reservations.read',
    'pickup.routes.read',
    'hub.financial.read',
    'hub.financial.write',
    'hub.reports.read',
    'hub.receivables.create',
    'hub.recebe.read',
    'hub.recebe.create',
    'hub.recebe.resolve',
    'hub.cash.receive',
    'hub.payments.reverse',
    'hub.financial.adjust',
    'hub.receivables.complement',
    'hub.fiscal.read',
    'hub.fiscal.reconcile',
    'hub.fiscal.export',
  ],
  /** Base mínima — módulos vêm das áreas operacionais. */
  CSTAFF: ['unit.view'],
};

/** Permissões sensíveis que NUNCA são concedidas pelo wildcard de CADMIN. */
const NON_WILDCARD_PERMISSIONS = new Set<string>(['hub.fiscal.activate_prod']);

/** CADMIN tem acesso irrestrito às permissões padrão do Hub e da clínica (exceto NON_WILDCARD_PERMISSIONS). */
export const isClinicAdminRole = (role: string | null | undefined): boolean =>
  String(role || '').toUpperCase() === 'CADMIN';

export const hasPermission = (role: Role, permission: string): boolean => {
  if (NON_WILDCARD_PERMISSIONS.has(permission)) {
    const rolePermissions = PERMISSIONS[role];
    return rolePermissions ? rolePermissions.includes(permission) : false;
  }
  if (isClinicAdminRole(role)) return true;
  const rolePermissions = PERMISSIONS[role];
  return rolePermissions ? rolePermissions.includes(permission) : false;
};

/** União das permissões do papel de governança com as das áreas operacionais marcadas. */
export function mergePermissionsForRoleAndAreas(
  role: Role,
  operationalAreas?: readonly string[] | null,
): string[] {
  const base = PERMISSIONS[role] ?? [];
  const fromAreas = permissionsFromOperationalAreas(sanitizeOperationalAreas(operationalAreas ?? []));
  return [...new Set([...base, ...fromAreas])];
}

/** Verifica permissão considerando papel + áreas operacionais do usuário. */
export function hasEffectivePermission(
  role: Role | string | null | undefined,
  permission: string,
  operationalAreas?: readonly string[] | null,
): boolean {
  const r = role ? (String(role).toUpperCase() as Role) : ('' as Role);
  const fromRole = PERMISSIONS[r] ?? [];

  // Permissões não-wildcard exigem atribuição explícita mesmo para CADMIN.
  if (NON_WILDCARD_PERMISSIONS.has(permission)) {
    return fromRole.includes(permission);
  }

  // CADMIN tem acesso irrestrito às demais permissões.
  if (role && isClinicAdminRole(String(role).toUpperCase())) return true;

  // Verifica pelo role + áreas operacionais juntos.
  // Não fazer early-return para role null/unknown: as áreas operacionais
  // podem conceder a permissão mesmo sem um papel base definido.
  const fromAreas = permissionsFromOperationalAreas(sanitizeOperationalAreas(operationalAreas ?? []));
  return fromRole.includes(permission) || fromAreas.includes(permission);
};

export const getRoleDisplayName = (role: Role): string => {
  const names: Record<Role, string> = {
    CADMIN: 'Administrador da Clínica',
    CMANAGER: 'Gerente',
    CASSISTANT: 'Recepção',
    CVET_INTERNAL: 'Veterinário Interno (legado)',
    CGROOMER: 'Banho e Tosa (legado)',
    CFINANCE: 'Financeiro',
    CSTAFF: 'Funcionário',
  };
  return names[role] || role;
};

