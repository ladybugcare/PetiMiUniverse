import { describe, expect, it } from 'vitest';
import {
  HUB_SETTINGS_ITEMS,
  canAccessSettingsArea,
  getVisibleSettingsItems,
  settingItemAllowed,
} from './hubSystemSettingsConfig';

function perms(...list: string[]) {
  const set = new Set(list);
  return (p: string) => set.has(p);
}

/** Perfil típico CVET_INTERNAL / CSTAFF + clínica. */
const vetPerms = perms(
  'hub.clinic.read',
  'hub.clinic.write',
  'hub.appointments.read',
  'hub.inventory.read',
  'hub.staff.read',
  'hub.service_types.read',
  'hub.commissions.read_own',
);

describe('catálogo de configurações — RBAC', () => {
  it('vet acessa a área sem financeiro', () => {
    expect(canAccessSettingsArea(vetPerms)).toBe(true);
  });

  it('vet não vê Formas de pagamento', () => {
    const visible = getVisibleSettingsItems(vetPerms).map((i) => i.id);
    expect(visible).not.toContain('formas-pagamento');
    const payment = HUB_SETTINGS_ITEMS.find((i) => i.id === 'formas-pagamento')!;
    expect(settingItemAllowed(vetPerms, payment)).toBe(false);
  });

  it('vet vê clínica e parte operacional', () => {
    const visible = getVisibleSettingsItems(vetPerms).map((i) => i.id).sort();
    expect(visible).toEqual(
      [
        'checklists',
        'clinicas-parceiras',
        'impressao',
        'recursos',
        'servicos-funcoes',
        'templates-mensagem',
        'termos-clinicos',
      ].sort(),
    );
  });

  it('esconde categoria Financeiro quando não há itens', () => {
    const items = getVisibleSettingsItems(vetPerms);
    expect(items.some((i) => i.category === 'financeiro')).toBe(false);
  });

  it('financeiro só com hub.financial.read', () => {
    const fin = perms('hub.financial.read');
    expect(canAccessSettingsArea(fin)).toBe(true);
    const visible = getVisibleSettingsItems(fin).map((i) => i.id);
    expect(visible).toEqual(['formas-pagamento', 'petmi-recebe']);
  });

  it('Petmi Recebe aparece com hub.recebe.read', () => {
    const recebe = perms('hub.recebe.read');
    expect(canAccessSettingsArea(recebe)).toBe(true);
    expect(getVisibleSettingsItems(recebe).map((i) => i.id)).toEqual(['petmi-recebe']);
  });

  it('sem permissões relevantes não acessa a área', () => {
    const none = perms('unit.view');
    expect(canAccessSettingsArea(none)).toBe(false);
    expect(getVisibleSettingsItems(none)).toEqual([]);
  });

  it('módulos exigem permissões específicas', () => {
    const pickup = perms('pickup.routes.read');
    const boarding = perms('boarding.reservations.manage');
    expect(getVisibleSettingsItems(pickup).map((i) => i.id)).toEqual(['leva-e-traz']);
    expect(getVisibleSettingsItems(boarding).map((i) => i.id)).toEqual(['hotel-creche']);
  });

  it('cadastro de clientes aparece com hub.guardians.read', () => {
    const guardians = perms('hub.guardians.read');
    expect(canAccessSettingsArea(guardians)).toBe(true);
    expect(getVisibleSettingsItems(guardians).map((i) => i.id)).toEqual(['cadastro-clientes']);
  });
});
