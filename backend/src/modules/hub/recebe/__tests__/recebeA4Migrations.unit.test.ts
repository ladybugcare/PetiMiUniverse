import { readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.resolve(__dirname, '../../../../../database_migrations/petimi_hub');
const raw = readFileSync(path.join(MIGRATIONS, '236_hub_recebe_mp_order_fields.sql'), 'utf8');
const sql = raw
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

describe('migration 236 do Recebe', () => {
  it('adiciona colunas anuláveis sem alterar intents InfinitePay históricos', () => {
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS provider_order_id text');
    expect(sql).toContain('ADD COLUMN IF NOT EXISTS provider_external_reference text');
    expect(sql).not.toMatch(/DROP COLUMN|DROP TABLE|ALTER COLUMN .* SET NOT NULL/i);
    expect(sql).not.toContain('UPDATE public.hub_payment_intents');
  });

  it('garante unicidade da Order por clínica e provedor, ignorando nulos', () => {
    expect(sql).toContain('uniq_hub_payment_intents_provider_order');
    expect(sql).toContain('(clinic_id, provider, provider_order_id)');
    expect(sql).toContain('WHERE provider_order_id IS NOT NULL');
  });

  it('não depende de confirmação financeira nem do backend antigo', () => {
    expect(sql).not.toContain('hub_payment_provider_transactions');
    expect(sql).not.toContain('allocated');
    expect(sql).toContain('order_nsu permanece a referência interna do Hub');
  });
});
