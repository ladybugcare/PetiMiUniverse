-- PetMi Recebe — restringe a execução das funções criadas pela migration 225.
-- Não aplicar sem autorização. Aplicar somente depois da 225.
-- Não altera a definição das funções, os triggers nem os dados.
--
-- As oito funções são usadas pelos triggers de hub_payment_intents e hub_payments
-- e pelas chamadas internas entre essas funções. O backend grava essas tabelas
-- com service_role. As funções de lançamento hub_post_payment e
-- hub_allocate_provider_transaction executam como o proprietário postgres.
-- PUBLIC, anon e authenticated não precisam chamar essas funções diretamente.
--
-- A 225 revogou apenas PUBLIC. Os privilégios padrão do Supabase concedem
-- EXECUTE diretamente a anon e authenticated, e essa concessão permaneceu.
--
-- Rollback:
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_allocation_idempotency(uuid, uuid) TO anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_lock_keys(text[]) TO anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_intent_receivables(uuid, uuid, text, uuid, jsonb) TO anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_receivable_intents(uuid, uuid) TO anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_intent_block_reason(uuid, uuid) TO anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_tap_source_blocked(uuid, text, uuid) TO anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_guard_intent_insert() TO anon, authenticated;
--   GRANT EXECUTE ON FUNCTION public.hub_recebe_guard_manual_payment() TO anon, authenticated;

REVOKE ALL ON FUNCTION public.hub_recebe_allocation_idempotency(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_recebe_lock_keys(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_recebe_intent_receivables(uuid, uuid, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_recebe_receivable_intents(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_recebe_intent_block_reason(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_recebe_tap_source_blocked(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_recebe_guard_intent_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_recebe_guard_manual_payment() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.hub_recebe_allocation_idempotency(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_recebe_lock_keys(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_recebe_intent_receivables(uuid, uuid, text, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_recebe_receivable_intents(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_recebe_intent_block_reason(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_recebe_tap_source_blocked(uuid, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_recebe_guard_intent_insert() TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_recebe_guard_manual_payment() TO service_role;

NOTIFY pgrst, 'reload schema';
