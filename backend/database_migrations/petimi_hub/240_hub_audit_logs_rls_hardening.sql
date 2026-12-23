-- PetMi Hub — hotfix P0: contenção e hardening de public.audit_logs.
-- Independente de convênios e de Recebe.
-- Não usar 239: reservada localmente para H15 na frente de convênios.
-- Produção está em 223; aplicar este SQL de forma independente, sem promover 224–239.
-- Staging já recebeu contenção equivalente em 23/12/2026; esta migration torna o estado versionado.
--
-- Não desabilitar RLS e não restaurar GRANT ALL para anon/authenticated como rollback.
-- Preserva registros históricos. Sem DELETE/TRUNCATE/UPDATE de dados.
--
-- Rollback seguro:
--   manter RLS ligada e grants revogados;
--   restabelecer apenas GRANT SELECT, INSERT para service_role se a escrita privilegiada falhar.

REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.audit_logs FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.audit_logs FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    REVOKE ALL ON TABLE public.audit_logs FROM service_role;
    GRANT SELECT, INSERT ON TABLE public.audit_logs TO service_role;
  END IF;
END $$;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

COMMENT ON TABLE public.audit_logs IS
  'Trilha de auditoria. Sem acesso direto de PUBLIC, anon ou authenticated. Escrita e leitura administrativa somente pelo backend privilegiado.';

NOTIFY pgrst, 'reload schema';
