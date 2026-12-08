import { describe, expect, it } from 'vitest';
import { groupPublicAttendanceItems, petInitials } from './publicAttendanceGroups';

describe('groupPublicAttendanceItems', () => {
  const pets = [
    { id: 'p1', name: 'Nina', species: 'Cão', breed: 'Golden', size_tier: 'grande', avatar_url: null },
    { id: 'p2', name: 'Thor', species: 'Cão', breed: 'SRD', size_tier: 'medio', avatar_url: null },
  ];

  it('agrupa por pet e coloca avulsos no final', () => {
    const groups = groupPublicAttendanceItems(
      [
        {
          id: 'i1',
          description: 'Banho',
          quantity: 1,
          unit_amount: 120,
          discount_amount: 0,
          line_total: 120,
          pet_id: 'p1',
          pet_name: 'Nina',
          item_kind: 'service',
          sort_order: 0,
        },
        {
          id: 'i2',
          description: 'Shampoo',
          quantity: 1,
          unit_amount: 40,
          discount_amount: 0,
          line_total: 40,
          pet_id: null,
          pet_name: null,
          item_kind: 'product',
          sort_order: 2,
        },
        {
          id: 'i3',
          description: 'Unhas',
          quantity: 1,
          unit_amount: 20,
          discount_amount: 0,
          line_total: 20,
          pet_id: 'p2',
          pet_name: 'Thor',
          item_kind: 'service',
          sort_order: 1,
        },
      ],
      pets,
    );

    expect(groups.map((g) => g.key)).toEqual(['p1', 'p2', '__no_pet__']);
    expect(groups[0]?.items).toHaveLength(1);
    expect(groups[1]?.pet?.name).toBe('Thor');
    expect(groups[2]?.pet).toBeNull();
  });

  it('comanda só de produtos', () => {
    const groups = groupPublicAttendanceItems(
      [
        {
          id: 'i1',
          description: 'Ração',
          quantity: 2,
          unit_amount: 50,
          discount_amount: 0,
          line_total: 100,
          pet_id: null,
          pet_name: null,
          item_kind: 'product',
          sort_order: 0,
        },
      ],
      [],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.pet).toBeNull();
  });
});

describe('petInitials', () => {
  it('gera iniciais', () => {
    expect(petInitials('Nina')).toBe('NI');
    expect(petInitials('Thor Odinson')).toBe('TO');
    expect(petInitials('')).toBe('?');
  });
});
