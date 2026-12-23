import { readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATIONS = path.resolve(__dirname, '../../../../../database_migrations/petimi_hub');
const raw = readFileSync(path.join(MIGRATIONS, '238_hub_recebe_a5_manual_payment_mp_guard.sql'), 'utf8');
const sql = raw
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

describe('migration 238 da baixa manual Mercado Pago', () => {
  it('usa a próxima numeração livre depois da 237', () => {
    expect(raw).toContain('Pré-requisitos: 225, 226, 228, 237');
  });

  it('bloqueia baixa manual nos status Mercado Pago ainda pagáveis, inclusive expired', () => {
    expect(sql).toContain("v_intent.provider = 'mercadopago'");
    expect(sql).toContain("v_intent.status IN ('draft', 'creating', 'creation_unknown', 'open', 'expired')");
    expect(sql).toContain('RECEBE_MP_CHARGE_OPEN');
    expect(sql).toContain('hub_recebe_lock_keys');
  });

  it('preserva InfiniteTap, ciência de link InfinitePay e alocação autoritativa', () => {
    expect(sql).toContain("v_intent.channel = 'infinite_tap'");
    expect(sql).toContain('RECEBE_TAP_OPEN');
    expect(raw).toContain('Link aberto da InfinitePay continua seguindo o fluxo existente');
    expect(sql).toContain('hub_recebe_allocation_idempotency');
    expect(sql).not.toContain("v_intent.provider = 'infinitepay'");
  });

  it('protege UPDATE que transforma reversed em posted, sem bypass da A6', () => {
    expect(sql).toContain('BEFORE INSERT OR UPDATE ON public.hub_payments');
    expect(sql).toContain("COALESCE(OLD.status, '') = 'posted'");
    expect(sql).not.toMatch(/A6|liquidação autoritativa|bypass/i);
    expect(sql).not.toContain('cancelled_locally');
  });
});
