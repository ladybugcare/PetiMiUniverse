/**
 * Catálogo de Configurações do Sistema — categorias + visibilidade por permissão de domínio.
 * Espelha o padrão de Relatórios: item só aparece se o perfil tiver a(s) permissão(ões).
 */

export type HubSettingsCategoryId = 'operacional' | 'clinica' | 'financeiro' | 'modulos';

export type HubSettingsItemId =
  | 'servicos-funcoes'
  | 'recursos'
  | 'checklists'
  | 'templates-mensagem'
  | 'cadastro-clientes'
  | 'impressao'
  | 'termos-clinicos'
  | 'clinicas-parceiras'
  | 'formas-pagamento'
  | 'petmi-recebe'
  | 'leva-e-traz'
  | 'hotel-creche';

export type SettingsPermissionChecker = (permission: string) => boolean;

export type HubSettingsItemDefinition = {
  id: HubSettingsItemId;
  category: HubSettingsCategoryId;
  title: string;
  description: string;
  /** Path relativo sob `/hub/configuracoes-sistema/`. */
  slug: string;
  /** Qualquer uma libera o card (OR). */
  permissionsAny: readonly string[];
};

export const HUB_SETTINGS_BASE = '/hub/configuracoes-sistema';

export const HUB_SETTINGS_CATEGORIES: Record<HubSettingsCategoryId, string> = {
  operacional: 'Operacional',
  clinica: 'Clínica',
  financeiro: 'Financeiro',
  modulos: 'Módulos',
};

export const HUB_SETTINGS_CATEGORY_ORDER: HubSettingsCategoryId[] = [
  'operacional',
  'clinica',
  'financeiro',
  'modulos',
];

export const HUB_SETTINGS_ITEMS: readonly HubSettingsItemDefinition[] = [
  {
    id: 'servicos-funcoes',
    category: 'operacional',
    title: 'Serviços e Funções',
    description: 'Catálogo de serviços, grupos, funções e preferências da agenda.',
    slug: 'servicos-funcoes',
    permissionsAny: ['hub.service_types.read'],
  },
  {
    id: 'recursos',
    category: 'operacional',
    title: 'Recursos',
    description: 'Salas, equipamentos e capacidade por grupo de serviço.',
    slug: 'recursos',
    permissionsAny: ['hub.service_types.read'],
  },
  {
    id: 'checklists',
    category: 'operacional',
    title: 'Checklists',
    description: 'Listas de verificação por grupo de serviço.',
    slug: 'checklists',
    permissionsAny: ['hub.service_types.read'],
  },
  {
    id: 'templates-mensagem',
    category: 'operacional',
    title: 'Templates de Mensagem',
    description: 'Textos padrão para comunicação com tutores.',
    slug: 'templates-mensagem',
    permissionsAny: ['hub.appointments.read'],
  },
  {
    id: 'cadastro-clientes',
    category: 'operacional',
    title: 'Cadastro de clientes',
    description: 'Exigir ou tornar opcional o CPF no cadastro de tutor.',
    slug: 'cadastro-clientes',
    permissionsAny: ['hub.guardians.read'],
  },
  {
    id: 'impressao',
    category: 'operacional',
    title: 'Impressão',
    description: 'Largura do cupom e opções de impressão do Hub.',
    slug: 'impressao',
    permissionsAny: ['hub.appointments.read'],
  },
  {
    id: 'termos-clinicos',
    category: 'clinica',
    title: 'Termos clínicos',
    description: 'Modelos de termos de consentimento e documentos clínicos.',
    slug: 'termos-clinicos',
    permissionsAny: ['hub.clinic.read'],
  },
  {
    id: 'clinicas-parceiras',
    category: 'clinica',
    title: 'Clínicas parceiras',
    description: 'Parceiros para encaminhamentos e exames externos.',
    slug: 'clinicas-parceiras',
    permissionsAny: ['hub.clinic.read'],
  },
  {
    id: 'formas-pagamento',
    category: 'financeiro',
    title: 'Formas de pagamento',
    description: 'Métodos aceitos, taxas de maquininha e preferências financeiras.',
    slug: 'formas-pagamento',
    permissionsAny: ['hub.financial.read'],
  },
  {
    id: 'petmi-recebe',
    category: 'financeiro',
    title: 'Petmi Recebe',
    description: 'Provedores de recebimento da clínica. A InfinitePay permanece disponível para cobrança.',
    slug: 'petmi-recebe',
    permissionsAny: ['hub.recebe.read', 'hub.recebe.manage', 'hub.financial.read'],
  },
  {
    id: 'leva-e-traz',
    category: 'modulos',
    title: 'Leva e Traz',
    description: 'Veículos, frota e cobrança multipet do leva e traz.',
    slug: 'leva-e-traz',
    permissionsAny: ['pickup.routes.read'],
  },
  {
    id: 'hotel-creche',
    category: 'modulos',
    title: 'Hotel & Creche',
    description: 'Unidades, vagas e regras do hotel e da creche.',
    slug: 'hotel-creche',
    permissionsAny: ['boarding.reservations.manage'],
  },
];

/** Permissões que liberam o item do menu lateral (OR). */
export const HUB_SETTINGS_AREA_PERMISSIONS: readonly string[] = [
  'hub.service_types.read',
  'hub.appointments.read',
  'hub.guardians.read',
  'hub.clinic.read',
  'hub.financial.read',
  'hub.recebe.read',
  'hub.recebe.manage',
  'pickup.routes.read',
  'boarding.reservations.manage',
];

export function canAccessSettingsArea(hasPermission: SettingsPermissionChecker): boolean {
  return HUB_SETTINGS_AREA_PERMISSIONS.some((p) => hasPermission(p));
}

export function settingItemAllowed(
  hasPermission: SettingsPermissionChecker,
  item: Pick<HubSettingsItemDefinition, 'permissionsAny'>,
): boolean {
  return item.permissionsAny.some((p) => hasPermission(p));
}

export function getVisibleSettingsItems(
  hasPermission: SettingsPermissionChecker,
): HubSettingsItemDefinition[] {
  return HUB_SETTINGS_ITEMS.filter((item) => settingItemAllowed(hasPermission, item));
}

export function getSettingsItemBySlug(slug: string): HubSettingsItemDefinition | undefined {
  return HUB_SETTINGS_ITEMS.find((item) => item.slug === slug);
}

export function settingsItemPath(item: Pick<HubSettingsItemDefinition, 'slug'>): string {
  return `${HUB_SETTINGS_BASE}/${item.slug}`;
}
