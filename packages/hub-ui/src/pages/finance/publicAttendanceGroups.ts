import type { HubComandaItem, HubPublicComandaPet } from '../../api/hubComandaApi';

export type PublicAttendanceItem = Pick<
  HubComandaItem,
  | 'id'
  | 'description'
  | 'quantity'
  | 'unit_amount'
  | 'discount_amount'
  | 'line_total'
  | 'pet_id'
  | 'pet_name'
  | 'item_kind'
  | 'sort_order'
>;

export type PublicAttendancePetGroup = {
  key: string;
  pet: HubPublicComandaPet | null;
  items: PublicAttendanceItem[];
};

/**
 * Agrupa itens por pet; itens sem pet ficam no final (produtos / avulsos).
 */
export function groupPublicAttendanceItems(
  items: PublicAttendanceItem[],
  pets: HubPublicComandaPet[],
): PublicAttendancePetGroup[] {
  const sorted = [...items].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const petsById = new Map(pets.map((p) => [p.id, p]));
  const groups = new Map<string, PublicAttendancePetGroup>();
  const order: string[] = [];

  for (const it of sorted) {
    const petId = it.pet_id?.trim() || '';
    const key = petId || '__no_pet__';
    if (!groups.has(key)) {
      const pet =
        petId && petsById.has(petId)
          ? petsById.get(petId)!
          : petId
            ? {
                id: petId,
                name: it.pet_name?.trim() || 'Pet',
                species: '',
                breed: null,
                size_tier: '',
                avatar_url: null,
              }
            : null;
      groups.set(key, { key, pet, items: [] });
      order.push(key);
    }
    groups.get(key)!.items.push(it);
  }

  // Pets conhecidos sem itens não entram (só o que foi cobrado).
  return order.map((k) => groups.get(k)!);
}

/** Iniciais para avatar tipográfico (máx. 2). */
export function petInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}
