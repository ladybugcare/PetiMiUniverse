import { getRoleDisplayName, hasPermission, hasEffectivePermission, isClinicAdminRole, type Role } from '../permissions';

describe('permissions', () => {
  describe('hasPermission', () => {
    it('CADMIN tem qualquer permissão Hub', () => {
      expect(hasPermission('CADMIN', 'hub.financial.write')).toBe(true);
    });

    it('CASSISTANT não tem hub.financial.write', () => {
      expect(hasPermission('CASSISTANT', 'hub.financial.write')).toBe(false);
    });

    it('CASSISTANT tem permissões de caixa (recepção + caixa)', () => {
      expect(hasPermission('CASSISTANT', 'hub.financial.read')).toBe(true);
      expect(hasPermission('CASSISTANT', 'hub.cash.session')).toBe(true);
      expect(hasPermission('CASSISTANT', 'hub.cash.receive')).toBe(true);
      expect(hasPermission('CASSISTANT', 'hub.receivables.create')).toBe(true);
    });

    it('CFINANCE estorna/ajusta e recebe; não opera gaveta', () => {
      expect(hasPermission('CFINANCE', 'hub.cash.receive')).toBe(true);
      expect(hasPermission('CFINANCE', 'hub.payments.reverse')).toBe(true);
      expect(hasPermission('CFINANCE', 'hub.financial.adjust')).toBe(true);
      expect(hasPermission('CFINANCE', 'hub.cash.session')).toBe(false);
    });

    it('CVET_INTERNAL não vê caixa nem financeiro', () => {
      expect(hasPermission('CVET_INTERNAL', 'hub.clinic.write')).toBe(true);
      expect(hasPermission('CVET_INTERNAL', 'hub.financial.read')).toBe(false);
      expect(hasPermission('CVET_INTERNAL', 'hub.receivables.create')).toBe(false);
      expect(hasPermission('CVET_INTERNAL', 'hub.cash.session')).toBe(false);
      expect(hasPermission('CVET_INTERNAL', 'hub.commissions.read_own')).toBe(true);
      expect(hasPermission('CVET_INTERNAL', 'hub.reports.read')).toBe(false);
    });

    it('CGROOMER não tem hub.financial.write', () => {
      expect(hasPermission('CGROOMER', 'hub.financial.write')).toBe(false);
    });

    it('só CADMIN tem hub.staff.roles.assign', () => {
      expect(hasPermission('CADMIN', 'hub.staff.roles.assign')).toBe(true);
      expect(hasPermission('CMANAGER', 'hub.staff.roles.assign')).toBe(false);
      expect(hasPermission('CASSISTANT', 'hub.staff.roles.assign')).toBe(false);
      expect(hasEffectivePermission('CSTAFF', 'hub.staff.roles.assign', ['equipe'])).toBe(false);
    });

    it('só CADMIN tem hub.receivables.manage (gestão de cobrança paga)', () => {
      expect(hasPermission('CADMIN', 'hub.receivables.manage')).toBe(true);
      expect(hasPermission('CMANAGER', 'hub.receivables.manage')).toBe(false);
      expect(hasPermission('CFINANCE', 'hub.receivables.manage')).toBe(false);
      expect(hasPermission('CASSISTANT', 'hub.receivables.manage')).toBe(false);
      expect(hasEffectivePermission('CSTAFF', 'hub.receivables.manage', ['caixa', 'financeiro'])).toBe(false);
    });

    it('role inválido retorna false', () => {
      expect(hasPermission('INVALID' as Role, 'hub.pets.read')).toBe(false);
    });

    it('namespace hub.fiscal.* respeita RBAC explícito e bloqueia wildcard de CADMIN em hub.fiscal.activate_prod', () => {
      expect(hasPermission('CADMIN', 'hub.fiscal.read')).toBe(true);
      expect(hasPermission('CADMIN', 'hub.fiscal.config')).toBe(true);
      expect(hasPermission('CADMIN', 'hub.fiscal.issue')).toBe(true);
      expect(hasPermission('CADMIN', 'hub.fiscal.cancel')).toBe(true);
      expect(hasPermission('CADMIN', 'hub.fiscal.reconcile')).toBe(true);
      expect(hasPermission('CADMIN', 'hub.fiscal.export')).toBe(true);
      expect(hasPermission('CADMIN', 'hub.fiscal.activate_prod')).toBe(false);
      expect(hasEffectivePermission('CADMIN', 'hub.fiscal.activate_prod', ['financeiro'])).toBe(false);

      expect(hasPermission('CMANAGER', 'hub.fiscal.read')).toBe(true);
      expect(hasPermission('CMANAGER', 'hub.fiscal.reconcile')).toBe(true);
      expect(hasPermission('CMANAGER', 'hub.fiscal.export')).toBe(true);
      expect(hasPermission('CMANAGER', 'hub.fiscal.issue')).toBe(false);
      expect(hasPermission('CMANAGER', 'hub.fiscal.config')).toBe(false);

      expect(hasPermission('CFINANCE', 'hub.fiscal.read')).toBe(true);
      expect(hasPermission('CFINANCE', 'hub.fiscal.reconcile')).toBe(true);
      expect(hasPermission('CFINANCE', 'hub.fiscal.export')).toBe(true);
      expect(hasPermission('CFINANCE', 'hub.fiscal.issue')).toBe(false);

      expect(hasPermission('CASSISTANT', 'hub.fiscal.read')).toBe(false);
      expect(hasPermission('CVET_INTERNAL', 'hub.fiscal.read')).toBe(false);
      expect(hasPermission('CGROOMER', 'hub.fiscal.read')).toBe(false);
    });
  });

  describe('hasEffectivePermission', () => {
    it('une permissões do papel com as das áreas operacionais', () => {
      expect(hasEffectivePermission('CGROOMER', 'hub.clinic.read', ['clinica'])).toBe(true);
      expect(hasEffectivePermission('CGROOMER', 'hub.clinic.read', [])).toBe(false);
    });

    it('área leva_traz concede execução (sem manage) para CSTAFF', () => {
      expect(hasEffectivePermission('CSTAFF', 'pickup.routes.read', ['leva_traz'])).toBe(true);
      expect(hasEffectivePermission('CSTAFF', 'pickup.stops.update', ['leva_traz'])).toBe(true);
      expect(hasEffectivePermission('CSTAFF', 'pickup.routes.manage', ['leva_traz'])).toBe(false);
    });

    it('área banho_tosa concede fila de grooming para CSTAFF', () => {
      expect(hasEffectivePermission('CSTAFF', 'grooming.queue.manage', ['banho_tosa'])).toBe(true);
      expect(hasEffectivePermission('CSTAFF', 'hub.pets.read', ['banho_tosa'])).toBe(true);
      expect(hasEffectivePermission('CSTAFF', 'hub.clinic.write', ['banho_tosa'])).toBe(false);
    });

    it('CSTAFF sozinho não tem módulos operacionais', () => {
      expect(hasPermission('CSTAFF', 'pickup.routes.read')).toBe(false);
      expect(hasPermission('CSTAFF', 'unit.view')).toBe(true);
    });

    it('área clinica concede hub.commissions.read_own para CSTAFF', () => {
      expect(hasEffectivePermission('CSTAFF', 'hub.commissions.read_own', ['clinica'])).toBe(true);
      expect(hasEffectivePermission('CSTAFF', 'hub.financial.read', ['clinica'])).toBe(false);
    });

    it('hub.receivables.complement é delegável (CADMIN, CMANAGER, CASSISTANT, CFINANCE e áreas caixa/financeiro) sem exigir CADMIN', () => {
      expect(hasPermission('CADMIN', 'hub.receivables.complement')).toBe(true);
      expect(hasPermission('CMANAGER', 'hub.receivables.complement')).toBe(true);
      expect(hasPermission('CASSISTANT', 'hub.receivables.complement')).toBe(true);
      expect(hasPermission('CFINANCE', 'hub.receivables.complement')).toBe(true);
      expect(hasPermission('CVET_INTERNAL', 'hub.receivables.complement')).toBe(false);
      expect(hasPermission('CGROOMER', 'hub.receivables.complement')).toBe(false);
      expect(hasEffectivePermission('CSTAFF', 'hub.receivables.complement', ['caixa'])).toBe(true);
      expect(hasEffectivePermission('CSTAFF', 'hub.receivables.complement', ['financeiro'])).toBe(true);
      expect(hasEffectivePermission('CSTAFF', 'hub.receivables.complement', ['clinica'])).toBe(false);
      // hub.receivables.manage segue restrito a CADMIN
      expect(hasPermission('CASSISTANT', 'hub.receivables.manage')).toBe(false);
      expect(hasPermission('CFINANCE', 'hub.receivables.manage')).toBe(false);
    });
  });

  describe('isClinicAdminRole', () => {
    it('reconhece CADMIN case-insensitive', () => {
      expect(isClinicAdminRole('cadmin')).toBe(true);
    });

    it('retorna false para roles não admin', () => {
      expect(isClinicAdminRole('CASSISTANT')).toBe(false);
      expect(isClinicAdminRole(undefined)).toBe(false);
    });
  });

  describe('getRoleDisplayName', () => {
    it('retorna label pt-BR para CADMIN', () => {
      expect(getRoleDisplayName('CADMIN')).toBe('Administrador da Clínica');
    });

    it('retorna o próprio role quando desconhecido', () => {
      expect(getRoleDisplayName('UNKNOWN' as Role)).toBe('UNKNOWN');
    });
  });
});
