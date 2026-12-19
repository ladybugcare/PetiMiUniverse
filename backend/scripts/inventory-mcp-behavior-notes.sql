-- Inventário P0-B: possível gravação indevida de veterinarian_notes em anamnesis.behavior.
-- Somente leitura. Sem backfill automático.

-- 1) Auditoria de ações ChatGPT da POC.
SELECT
  created_at,
  user_id,
  clinic_id,
  unit_id,
  action,
  entity_id,
  new_values
FROM public.audit_logs
WHERE action LIKE 'action.clinical.%'
  AND COALESCE(new_values->>'provider', '') = 'chatgpt'
ORDER BY created_at DESC;

-- 2) Atendimentos com behavior preenchido depois do primeiro save MCP conhecido.
-- Ajuste a data do primeiro uso real da POC antes de decidir correção humana.
SELECT
  e.id,
  e.clinic_id,
  e.unit_id,
  e.pet_id,
  e.status,
  e.updated_at,
  e.anamnesis->>'behavior' AS behavior
FROM public.hub_encounters e
WHERE e.deleted_at IS NULL
  AND NULLIF(BTRIM(COALESCE(e.anamnesis->>'behavior', '')), '') IS NOT NULL
ORDER BY e.updated_at DESC;
