import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  ArrowRight,
  Building2,
  ClipboardList,
  CreditCard,
  Hotel,
  Layers,
  Link2,
  MessageSquare,
  PackageOpen,
  Printer,
  Search,
  Settings2,
  Stethoscope,
  Truck,
  Users,
  WalletCards,
} from 'lucide-react';
import {
  HUB_SETTINGS_CATEGORIES,
  HUB_SETTINGS_CATEGORY_ORDER,
  getVisibleSettingsItems,
  settingItemAllowed,
  settingsItemPath,
  type HubSettingsCategoryId,
  type HubSettingsItemId,
  type SettingsPermissionChecker,
} from './hubSystemSettingsConfig';
import { HubSystemSettingsEmpty } from './HubSystemSettingsEmpty';

const ITEM_ICONS: Record<HubSettingsItemId, React.ElementType> = {
  'servicos-funcoes': Settings2,
  recursos: Layers,
  checklists: ClipboardList,
  'templates-mensagem': MessageSquare,
  'cadastro-clientes': Users,
  impressao: Printer,
  'termos-clinicos': Stethoscope,
  'clinicas-parceiras': Building2,
  'formas-pagamento': CreditCard,
  'petmi-recebe': Link2,
  'leva-e-traz': Truck,
  'hotel-creche': Hotel,
};

const CATEGORY_ICONS: Record<HubSettingsCategoryId, React.ElementType> = {
  operacional: Activity,
  clinica: Stethoscope,
  financeiro: WalletCards,
  modulos: PackageOpen,
};

function normalizeSearch(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

type HubSystemSettingsCatalogProps = {
  hasPermission: SettingsPermissionChecker;
};

export const HubSystemSettingsCatalog: React.FC<HubSystemSettingsCatalogProps> = ({
  hasPermission,
}) => {
  const [query, setQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<HubSettingsCategoryId | 'all'>('all');

  const items = useMemo(() => getVisibleSettingsItems(hasPermission), [hasPermission]);

  const categoryCounts = useMemo(() => {
    const counts = {} as Record<HubSettingsCategoryId, number>;
    for (const cat of HUB_SETTINGS_CATEGORY_ORDER) counts[cat] = 0;
    for (const item of items) counts[item.category] += 1;
    return counts;
  }, [items]);

  const filtered = useMemo(() => {
    const q = normalizeSearch(query);
    return items.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (!q) return true;
      return normalizeSearch(`${item.title} ${item.description}`).includes(q);
    });
  }, [items, query, categoryFilter]);

  const byCategory = useMemo(() => {
    const map = new Map<HubSettingsCategoryId, typeof items>();
    for (const cat of HUB_SETTINGS_CATEGORY_ORDER) {
      map.set(
        cat,
        filtered.filter((item) => item.category === cat),
      );
    }
    return map;
  }, [filtered]);

  if (items.length === 0) {
    return (
      <HubSystemSettingsEmpty
        title="Nenhuma configuração disponível"
        description="Seu perfil de acesso não inclui configurações do sistema nesta clínica. Peça permissão a um administrador se precisar."
      />
    );
  }

  return (
    <div className="hub-config-catalog">
      <div className="hub-config-catalog__toolbar">
        <div className="hub-clientes__search hub-config-catalog__search">
          <Search size={16} className="hub-clientes__search-icon" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar configuração…"
            aria-label="Buscar configuração"
            autoComplete="off"
          />
        </div>
        <div className="hub-config-catalog__chips" role="tablist" aria-label="Categorias">
          <button
            type="button"
            role="tab"
            aria-selected={categoryFilter === 'all'}
            className={
              categoryFilter === 'all'
                ? 'hub-config-catalog__chip hub-config-catalog__chip--active'
                : 'hub-config-catalog__chip'
            }
            onClick={() => setCategoryFilter('all')}
          >
            Todos
            <span className="hub-config-catalog__chip-count">{items.length}</span>
          </button>
          {HUB_SETTINGS_CATEGORY_ORDER.map((categoryId) => {
            const count = categoryCounts[categoryId];
            if (!count) return null;
            const Icon = CATEGORY_ICONS[categoryId];
            return (
              <button
                key={categoryId}
                type="button"
                role="tab"
                aria-selected={categoryFilter === categoryId}
                className={
                  categoryFilter === categoryId
                    ? `hub-config-catalog__chip hub-config-catalog__chip--active hub-config-catalog__chip--${categoryId}`
                    : `hub-config-catalog__chip hub-config-catalog__chip--${categoryId}`
                }
                onClick={() => setCategoryFilter(categoryId)}
              >
                <Icon size={14} aria-hidden />
                {HUB_SETTINGS_CATEGORIES[categoryId]}
                <span className="hub-config-catalog__chip-count">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {filtered.length === 0 ? (
        <HubSystemSettingsEmpty
          title="Nenhuma configuração encontrada"
          description="Tente outro termo ou limpe o filtro de categoria."
        />
      ) : (
        HUB_SETTINGS_CATEGORY_ORDER.map((categoryId) => {
          const group = byCategory.get(categoryId) ?? [];
          if (group.length === 0) return null;
          const CategoryIcon = CATEGORY_ICONS[categoryId];
          return (
            <section
              key={categoryId}
              className={`hub-config-catalog__category hub-config-catalog__category--${categoryId}`}
              aria-labelledby={`config-cat-${categoryId}`}
            >
              <div className="hub-config-catalog__category-head">
                <span className="hub-config-catalog__category-icon" aria-hidden>
                  <CategoryIcon size={16} strokeWidth={2} />
                </span>
                <h2 id={`config-cat-${categoryId}`} className="hub-config-catalog__category-title">
                  {HUB_SETTINGS_CATEGORIES[categoryId]}
                </h2>
                <span className="hub-config-catalog__category-count">
                  {group.length} {group.length === 1 ? 'item' : 'itens'}
                </span>
              </div>
              <div className="hub-config-catalog__grid">
                {group.map((item) => {
                  if (!settingItemAllowed(hasPermission, item)) return null;
                  const Icon = ITEM_ICONS[item.id] ?? Settings2;
                  return (
                    <Link
                      key={item.id}
                      to={settingsItemPath(item)}
                      className="hub-config-catalog__card"
                      aria-label={`${item.title}. ${item.description}`}
                    >
                      <span className="hub-config-catalog__card-icon" aria-hidden>
                        <Icon size={22} strokeWidth={2} />
                      </span>
                      <span className="hub-config-catalog__card-body">
                        <span className="hub-config-catalog__card-title">{item.title}</span>
                        <span className="hub-config-catalog__card-desc">{item.description}</span>
                      </span>
                      <ArrowRight size={18} className="hub-config-catalog__card-arrow" aria-hidden />
                    </Link>
                  );
                })}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
};

export default HubSystemSettingsCatalog;
