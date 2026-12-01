-- PetMi Hub — categorias de termos clínicos livres (cadastrar na hora).
-- Pré-requisito: 168 (e preferencialmente 187).

ALTER TABLE public.hub_clinical_term_templates
  DROP CONSTRAINT IF EXISTS hub_clinical_term_templates_category_check;

-- Postgres nomeia CHECK inline como {table}_{column}_check; reforça drop por definição.
DO $$
DECLARE
  cname text;
BEGIN
  SELECT con.conname INTO cname
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'hub_clinical_term_templates'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) ILIKE '%category%castracao%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.hub_clinical_term_templates DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE public.hub_clinical_term_templates
  DROP CONSTRAINT IF EXISTS hub_clinical_term_templates_category_len_chk;

ALTER TABLE public.hub_clinical_term_templates
  ADD CONSTRAINT hub_clinical_term_templates_category_len_chk
  CHECK (char_length(btrim(category)) BETWEEN 1 AND 80);

COMMENT ON COLUMN public.hub_clinical_term_templates.category IS
  'Categoria livre: presets (castracao|anestesia|internacao|eutanasia|outro) ou texto cadastrado na clínica.';

NOTIFY pgrst, 'reload schema';
