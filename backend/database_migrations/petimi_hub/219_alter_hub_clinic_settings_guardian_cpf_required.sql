-- PetMi Hub — CPF obrigatório ou opcional no cadastro de tutor PF.
-- Pré-requisitos: `016_create_hub_clinic_settings.sql`.
-- Default true preserva o comportamento atual. CNPJ de empresa continua obrigatório na API.

ALTER TABLE public.hub_clinic_settings
  ADD COLUMN IF NOT EXISTS guardian_cpf_required boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.hub_clinic_settings.guardian_cpf_required IS
  'Se true (default), cadastro de tutor PF exige CPF válido. Se false, CPF pode ficar vazio; se informado, continua validando dígito verificador. CNPJ de PJ não é afetado.';
