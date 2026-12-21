-- Petmi Recebe — encerra o intent InfiniteTap após confirmação e alocação.
-- Não aplicar sem autorização. Aplicar antes de publicar o backend que grava status 'completed'.
-- Compatível com intents existentes: nenhum status atual é alterado por esta migration.

ALTER TABLE public.hub_payment_intents
  DROP CONSTRAINT IF EXISTS hub_payment_intents_status_check;
ALTER TABLE public.hub_payment_intents
  ADD CONSTRAINT hub_payment_intents_status_check
  CHECK (status IN (
    'draft', 'creating', 'creation_unknown', 'open',
    'superseded', 'expired', 'cancelled_locally', 'completed'
  ));

COMMENT ON CONSTRAINT hub_payment_intents_status_check ON public.hub_payment_intents IS
  'completed: cobrança InfiniteTap confirmada manualmente e alocada.';

NOTIFY pgrst, 'reload schema';
