import { readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.resolve(__dirname, '../../../../../database_migrations/petimi_hub');
const raw = readFileSync(path.join(MIGRATIONS, '237_hub_recebe_a5_mp_unresolved_guards.sql'), 'utf8');
const sql = raw
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

describe('migration 237 do Recebe', () => {
  it('inclui Mercado Pago expired no índice de origem ativa', () => {
    expect(sql).toContain('uniq_hub_payment_intents_open_source');
    expect(sql).toContain("status IN ('open', 'creating', 'creation_unknown')");
    expect(sql).toContain("provider = 'mercadopago' AND status = 'expired'");
  });

  it('bloqueia recebível compartilhado quando a cobrança Mercado Pago expired ainda pode ser paga', () => {
    expect(sql).toContain('hub_recebe_guard_intent_insert');
    expect(sql).toContain('há cobrança em andamento sobre o mesmo recebível');
    expect(sql).toContain('hub_recebe_lock_keys');
  });

  it('não liquida pagamento e não altera InfinitePay histórico', () => {
    expect(sql).not.toContain('hub_allocate_provider_transaction');
    expect(sql).not.toContain('UPDATE public.hub_payment_intents');
    expect(sql).not.toMatch(/DROP COLUMN|DROP TABLE/i);
  });
});
