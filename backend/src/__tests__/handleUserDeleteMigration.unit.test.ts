import { readFileSync } from 'node:fs';
import path from 'node:path';

const MIGRATION = path.resolve(
  __dirname,
  '../../database_migrations/petimi_hub/235_fix_handle_user_delete_auth_metadata.sql',
);

describe('migration 235 — handle_user_delete', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  const functionBody = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION public.handle_user_delete()'));

  it('é independente do Mercado Pago e corrige só a exclusão Auth', () => {
    expect(sql).toContain('Não faz parte da integração Mercado Pago');
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.handle_user_delete()');
    expect(functionBody).not.toContain('handle_new_user');
    expect(sql).not.toContain('hub_recebe_mp_');
    expect(sql).not.toContain('HUB_RECEBE_MERCADOPAGO');
  });

  it('lê somente raw_user_meta_data e não referencia user_metadata', () => {
    expect(functionBody).toContain("OLD.raw_user_meta_data->>'role'");
    expect(functionBody).not.toContain('OLD.user_metadata');
    expect(functionBody).not.toContain('NEW.user_metadata');
  });

  it('preserva a lógica vigente de clínica e veterinário, SECURITY DEFINER e search_path', () => {
    expect(sql).toContain("IF user_role = 'clinic' THEN");
    expect(sql).toContain('UPDATE public.clinics');
    expect(sql).toContain("ELSIF user_role = 'vet' THEN");
    expect(sql).toContain('UPDATE public.vets');
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('SET search_path = public');
    expect(sql).toContain('RETURN OLD');
  });

  it('não desabilita o trigger nem apaga usuários', () => {
    expect(sql).not.toMatch(/DISABLE TRIGGER/i);
    expect(sql).not.toMatch(/DROP TRIGGER/i);
    expect(sql).not.toMatch(/DELETE FROM auth\.users/i);
    expect(sql).not.toMatch(/DELETE FROM public\.clinics/i);
  });

  it('reafirma os grants já existentes da função', () => {
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO PUBLIC');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO anon');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO authenticated');
    expect(sql).toContain('GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO service_role');
  });
});
