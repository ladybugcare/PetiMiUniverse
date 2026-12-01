-- PetMi Hub — Timeline: evento deworming_applied.
-- Pré-requisito: 169_alter_hub_pets_death.sql (constraint atual de event_type).

DO $$
DECLARE
  cname text;
BEGIN
  SELECT con.conname INTO cname
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'hub_clinical_timeline_events'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%event_type%'
  LIMIT 1;

  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.hub_clinical_timeline_events DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE public.hub_clinical_timeline_events
  ADD CONSTRAINT hub_clinical_timeline_events_event_type_check
  CHECK (event_type IN (
    'encounter_created',
    'encounter_completed',
    'encounter_amended',
    'exam_requested',
    'exam_result_received',
    'exam_order_issued',
    'exam_order_revoked',
    'specialist_referral_requested',
    'specialist_referral_issued',
    'prescription_issued',
    'vaccination_applied',
    'deworming_applied',
    'hospitalization_started',
    'hospitalization_discharged',
    'hospitalization_death',
    'hospitalization_transferred',
    'surgery_performed',
    'return_scheduled',
    'note',
    'pet_death_recorded',
    'pet_death_corrected',
    'pet_death_invalidated'
  ));

COMMENT ON COLUMN public.hub_clinical_timeline_events.ref_type IS
  'Tipo da entidade de origem: encounter, exam, prescription, vaccination, deworming, hospitalization, surgery.';

NOTIFY pgrst, 'reload schema';
