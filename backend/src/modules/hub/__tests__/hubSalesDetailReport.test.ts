import { buildSalesDetailReport } from '../hubSalesDetailReport';

describe('buildSalesDetailReport', () => {
  it('lista cada linha cobrada com cliente, pet e data da venda', () => {
    const report = buildSalesDetailReport({
      fromYmd: '2026-12-23',
      toYmd: '2026-12-23',
      headers: [
        {
          id: 'rec-1',
          created_at: '2026-12-23T14:10:00.000Z',
          competence_date: '2026-12-23',
          status: 'paid',
          guardian_id: 'g-1',
          guardian_name: 'Ana Souza',
        },
        {
          id: 'rec-2',
          created_at: '2026-12-23T18:00:00.000Z',
          competence_date: null,
          status: 'pending',
          guardian_id: null,
          guardian_name: null,
        },
      ],
      lines: [
        {
          id: 'line-2',
          receivable_id: 'rec-1',
          line_kind: 'product',
          description: 'Ração 1kg',
          quantity: 2,
          line_total: 80,
          pet_id: 'pet-1',
          pet_name: 'Thor',
        },
        {
          id: 'line-1',
          receivable_id: 'rec-1',
          line_kind: 'appointment_service',
          description: 'Banho',
          quantity: 1,
          line_total: 70,
          pet_id: 'pet-1',
          pet_name: 'Thor',
        },
        {
          id: 'line-3',
          receivable_id: 'rec-2',
          line_kind: 'product',
          description: 'Shampoo',
          quantity: 1,
          line_total: 35,
        },
        {
          id: 'line-orfa',
          receivable_id: 'rec-missing',
          line_kind: 'product',
          description: 'Ignorada',
          quantity: 1,
          line_total: 10,
        },
      ],
    });

    expect(report.summary).toEqual({
      receivables_count: 2,
      lines_count: 3,
      quantity: 4,
      total: 185,
      truncated: false,
    });
    expect(report.items.map((row) => row.description)).toEqual(['Banho', 'Ração 1kg', 'Shampoo']);
    expect(report.items[0]).toMatchObject({
      sale_date: '2026-12-23',
      guardian_name: 'Ana Souza',
      pet_name: 'Thor',
      line_total: 70,
    });
    expect(report.items[2]).toMatchObject({
      guardian_name: null,
      pet_name: null,
      description: 'Shampoo',
    });
  });

  it('usa created_at em America/Sao_Paulo quando não há competence_date', () => {
    const report = buildSalesDetailReport({
      fromYmd: '2026-12-22',
      toYmd: '2026-12-23',
      headers: [
        {
          id: 'rec-noite',
          created_at: '2026-12-23T02:30:00.000Z',
          competence_date: null,
          status: 'paid',
          guardian_id: 'g-1',
          guardian_name: 'Ana Souza',
        },
      ],
      lines: [
        {
          id: 'line-1',
          receivable_id: 'rec-noite',
          line_kind: 'product',
          description: 'Antipulgas',
          quantity: 1,
          line_total: 50,
        },
      ],
    });

    expect(report.items[0]?.sale_date).toBe('2026-12-22');
  });

  it('mantém o total do período quando a lista é truncada', () => {
    const report = buildSalesDetailReport({
      fromYmd: '2026-12-23',
      toYmd: '2026-12-23',
      maxItems: 1,
      headers: [
        {
          id: 'rec-1',
          created_at: '2026-12-23T12:00:00.000Z',
          competence_date: '2026-12-23',
          status: 'paid',
          guardian_id: null,
          guardian_name: null,
        },
      ],
      lines: [
        {
          id: 'a',
          receivable_id: 'rec-1',
          line_kind: 'product',
          description: 'A',
          quantity: 1,
          line_total: 10,
        },
        {
          id: 'b',
          receivable_id: 'rec-1',
          line_kind: 'product',
          description: 'B',
          quantity: 1,
          line_total: 20,
        },
      ],
    });

    expect(report.summary.lines_count).toBe(2);
    expect(report.summary.total).toBe(30);
    expect(report.summary.truncated).toBe(true);
    expect(report.items).toHaveLength(1);
  });
});
