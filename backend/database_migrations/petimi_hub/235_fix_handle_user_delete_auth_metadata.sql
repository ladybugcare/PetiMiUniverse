-- Correção independente do ciclo de exclusão de usuários Auth.
-- Não faz parte da integração Mercado Pago do PetMi Recebe.
-- Não aplicar em staging ou produção sem autorização.
--
-- Causa: public.handle_user_delete() lê OLD.user_metadata, coluna inexistente
-- em auth.users. O GoTrue expõe raw_user_meta_data. Quando raw_user_meta_data
-- não traz role, a exclusão falha com: record "old" has no field "user_metadata".
--
-- Escopo: remover só a referência inválida, preservar a lógica de clínica e
-- veterinário, SECURITY DEFINER e grants atuais. Não desabilita o trigger.
-- Não altera handle_new_user().
--
-- Rollback (reintroduz a falha de exclusão; só para emergência operacional):
--   restaurar a definição anterior de public.handle_user_delete() com
--   OLD.user_metadata.

CREATE OR REPLACE FUNCTION public.handle_user_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  user_role TEXT;
BEGIN
  -- auth.users guarda metadados em raw_user_meta_data. Não existe user_metadata.
  user_role := OLD.raw_user_meta_data->>'role';

  -- Soft delete baseado no papel, como na definição vigente do staging.
  IF user_role = 'clinic' THEN
    UPDATE public.clinics
    SET updated_at = NOW()
    WHERE id = OLD.id;
  ELSIF user_role = 'vet' THEN
    UPDATE public.vets
    SET updated_at = NOW()
    WHERE id = OLD.id;
  END IF;

  RETURN OLD;
END;
$$;

COMMENT ON FUNCTION public.handle_user_delete() IS
  'Antes de excluir auth.users, atualiza updated_at de clínica ou veterinário conforme raw_user_meta_data.role. Não lê user_metadata.';

REVOKE ALL ON FUNCTION public.handle_user_delete() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO anon;
GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO authenticated;
GRANT EXECUTE ON FUNCTION public.handle_user_delete() TO service_role;
