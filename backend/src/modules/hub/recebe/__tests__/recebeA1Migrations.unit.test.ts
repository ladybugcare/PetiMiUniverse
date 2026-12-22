import { readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.resolve(__dirname, '../../../../../database_migrations/petimi_hub');
const read = (file: string) => readFileSync(path.join(MIGRATIONS, file), 'utf8');

describe('migrations A1 do Recebe', () => {
  it('227 amplia provider sem remover infinitepay', () => {
    const sql = read('227_hub_recebe_multiprovider_constraints.sql');
    expect(sql).toContain("provider IN (''infinitepay'', ''mercadopago'')");
    expect(sql).toContain('hub_payment_intents');
    expect(sql).toContain('hub_payment_provider_transactions');
    expect(sql).toContain('hub_payment_webhook_inbox');
    expect(sql).toContain('hub_tutor_payment_provider_configs');
  });

  it('228 bloqueia cobrança cruzada de qualquer provedor sobre o mesmo recebível', () => {
    const sql = read('228_hub_recebe_shared_receivable_guards.sql');
    expect(sql).toContain('qualquer provedor ou canal');
    expect(sql).not.toContain("v_other.channel = 'infinite_tap' OR NEW.channel = 'infinite_tap'");
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.hub_recebe_guard_intent_insert() TO service_role');
  });

  it('229 não classifica método vazio como Pix', () => {
    const sql = read('229_hub_recebe_allocate_known_method.sql');
    expect(sql).not.toContain("COALESCE(NULLIF(trim(p_payment_method), ''), 'pix')");
    expect(sql).toContain('Método de pagamento desconhecido para Recebe');
    expect(sql).toContain('RECEBE_METHOD_UNKNOWN');
    expect(sql).toContain('Petmi Recebe / Mercado Pago');
  });
});
