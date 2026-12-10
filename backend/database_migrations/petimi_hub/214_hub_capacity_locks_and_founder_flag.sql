-- Capacidade Hub (users/units): lock transacional + contagem canônica.
-- Fundador: marca persistente em access_grant_conditions (não confundir com is_beta/limites).

CREATE OR REPLACE FUNCTION public.hub_founder_program_member_from_conditions(p_conditions jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_conditions IS NULL THEN false
    WHEN COALESCE((p_conditions->>'founder_program_member')::boolean, false) THEN true
    WHEN EXISTS (
      SELECT 1
      FROM jsonb_array_elements(COALESCE(p_conditions->'origin_history', '[]'::jsonb)) h
      WHERE lower(COALESCE(h->>'origin', '')) = 'founder_beta'
    ) THEN true
    ELSE false
  END;
$$;

COMMENT ON FUNCTION public.hub_founder_program_member_from_conditions(jsonb) IS
  'Participação no Programa Parceiros Fundadores (independente de is_beta / status financeiro).';

-- Backfill: quem já foi founder_beta ou ainda é beta.
UPDATE public.clinic_hub_subscriptions s
SET access_grant_conditions = COALESCE(s.access_grant_conditions, '{}'::jsonb)
  || jsonb_build_object('founder_program_member', true),
  updated_at = now()
WHERE COALESCE((s.access_grant_conditions->>'founder_program_member')::boolean, false) = false
  AND (
    s.is_beta = true
    OR s.status = 'beta'
    OR s.access_grant_origin = 'founder_beta'
    OR public.hub_founder_program_member_from_conditions(s.access_grant_conditions)
  );

CREATE OR REPLACE FUNCTION public.hub_resolve_max_users(p_clinic_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub record;
  v_max integer;
BEGIN
  SELECT
    s.is_beta,
    s.current_contract_snapshot_id,
    s.access_grant_conditions,
    p.max_users AS plan_max_users
  INTO v_sub
  FROM public.clinic_hub_subscriptions s
  LEFT JOIN public.hub_platform_plans p ON p.id = s.base_plan_id
  WHERE s.clinic_id = p_clinic_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_sub.current_contract_snapshot_id IS NOT NULL THEN
    SELECT cs.max_users INTO v_max
    FROM public.hub_platform_contract_snapshots cs
    WHERE cs.id = v_sub.current_contract_snapshot_id;
    IF v_max IS NOT NULL THEN
      RETURN v_max;
    END IF;
  END IF;

  IF (v_sub.access_grant_conditions->>'capacity_max_users') ~ '^[0-9]+$' THEN
    RETURN (v_sub.access_grant_conditions->>'capacity_max_users')::integer;
  END IF;

  -- Sem teto contratado: Fundador/beta permanece ilimitado.
  IF v_sub.is_beta THEN
    RETURN NULL;
  END IF;

  RETURN v_sub.plan_max_users;
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_resolve_max_units(p_clinic_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub record;
  v_max integer;
BEGIN
  SELECT
    s.is_beta,
    s.current_contract_snapshot_id,
    s.access_grant_conditions,
    p.max_units AS plan_max_units
  INTO v_sub
  FROM public.clinic_hub_subscriptions s
  LEFT JOIN public.hub_platform_plans p ON p.id = s.base_plan_id
  WHERE s.clinic_id = p_clinic_id
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF v_sub.current_contract_snapshot_id IS NOT NULL THEN
    SELECT cs.max_units INTO v_max
    FROM public.hub_platform_contract_snapshots cs
    WHERE cs.id = v_sub.current_contract_snapshot_id;
    IF v_max IS NOT NULL THEN
      RETURN v_max;
    END IF;
  END IF;

  IF (v_sub.access_grant_conditions->>'capacity_max_units') ~ '^[0-9]+$' THEN
    RETURN (v_sub.access_grant_conditions->>'capacity_max_units')::integer;
  END IF;

  IF v_sub.is_beta THEN
    RETURN NULL;
  END IF;

  RETURN v_sub.plan_max_units;
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_user_capacity_person_keys(p_clinic_id uuid)
RETURNS TABLE(person_key text, seat_kind text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth
AS $$
  -- 1) Memberships ativos (uma pessoa = um user_id; e-mail quando existir).
  SELECT DISTINCT
    COALESCE(
      NULLIF(lower(trim(u.email)), ''),
      'uid:' || cu.user_id::text
    ) AS person_key,
    'active'::text AS seat_kind
  FROM public.clinic_users cu
  LEFT JOIN auth.users u ON u.id = cu.user_id
  WHERE cu.clinic_id = p_clinic_id
    AND cu.status = 'active'

  UNION

  -- 2) Convites pendentes válidos (não duplica quem já é ativo pelo e-mail).
  SELECT DISTINCT
    lower(trim(i.email)) AS person_key,
    'reserved_invite'::text AS seat_kind
  FROM public.user_invitations i
  WHERE i.clinic_id = p_clinic_id
    AND i.status = 'pending'
    AND i.expires_at >= now()
    AND NULLIF(lower(trim(i.email)), '') IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.clinic_users cu2
      JOIN auth.users u2 ON u2.id = cu2.user_id
      WHERE cu2.clinic_id = p_clinic_id
        AND cu2.status = 'active'
        AND lower(trim(u2.email)) = lower(trim(i.email))
    )

  UNION

  -- 3) Staff com Hub habilitado ainda sem membership ativo / convite (reserva).
  SELECT DISTINCT
    COALESCE(
      NULLIF(lower(trim(s.hub_access_email)), ''),
      'staff:' || s.id::text
    ) AS person_key,
    'reserved_staff'::text AS seat_kind
  FROM public.hub_staff_members s
  WHERE s.clinic_id = p_clinic_id
    AND s.deleted_at IS NULL
    AND s.has_hub_access IS TRUE
    AND (
      s.clinic_user_id IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.clinic_users cu3
        WHERE cu3.id = s.clinic_user_id
          AND cu3.clinic_id = p_clinic_id
          AND cu3.status = 'active'
      )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.user_invitations i2
      WHERE i2.clinic_id = p_clinic_id
        AND i2.status = 'pending'
        AND i2.expires_at >= now()
        AND NULLIF(lower(trim(s.hub_access_email)), '') IS NOT NULL
        AND lower(trim(i2.email)) = lower(trim(s.hub_access_email))
    );
$$;

CREATE OR REPLACE FUNCTION public.hub_assert_user_capacity(
  p_clinic_id uuid,
  p_person_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max integer;
  v_keys text[];
  v_active int := 0;
  v_reserved int := 0;
  v_total int := 0;
  v_key text := NULLIF(lower(trim(COALESCE(p_person_key, ''))), '');
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('hub_user_cap:' || p_clinic_id::text, 0));

  v_max := public.hub_resolve_max_users(p_clinic_id);

  SELECT
    COALESCE(array_agg(DISTINCT person_key), ARRAY[]::text[]),
    COUNT(*) FILTER (WHERE seat_kind = 'active'),
    COUNT(*) FILTER (WHERE seat_kind <> 'active')
  INTO v_keys, v_active, v_reserved
  FROM (
    SELECT DISTINCT ON (person_key) person_key, seat_kind
    FROM public.hub_user_capacity_person_keys(p_clinic_id)
    ORDER BY person_key,
      CASE seat_kind WHEN 'active' THEN 0 WHEN 'reserved_invite' THEN 1 ELSE 2 END
  ) d;

  v_total := COALESCE(array_length(v_keys, 1), 0);

  IF v_key IS NOT NULL AND v_key = ANY (v_keys) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_seated', true,
      'max_users', v_max,
      'active_seats', v_active,
      'reserved_seats', v_reserved,
      'consumed_seats', v_total,
      'available_seats', CASE WHEN v_max IS NULL THEN NULL ELSE GREATEST(v_max - v_total, 0) END,
      'exceeded', CASE WHEN v_max IS NULL THEN false ELSE v_total > v_max END
    );
  END IF;

  IF v_max IS NOT NULL AND v_total >= v_max THEN
    RAISE EXCEPTION 'PLAN_LIMIT_USERS:%:%:%', v_max, v_total, v_reserved
      USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'already_seated', false,
    'max_users', v_max,
    'active_seats', v_active,
    'reserved_seats', v_reserved,
    'consumed_seats', v_total,
    'available_seats', CASE WHEN v_max IS NULL THEN NULL ELSE GREATEST(v_max - v_total, 0) END,
    'exceeded', CASE WHEN v_max IS NULL THEN false ELSE v_total > v_max END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_assert_unit_capacity(p_clinic_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max integer;
  v_units integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('hub_unit_cap:' || p_clinic_id::text, 0));
  v_max := public.hub_resolve_max_units(p_clinic_id);
  SELECT COUNT(*)::int INTO v_units FROM public.units WHERE clinic_id = p_clinic_id;

  IF v_max IS NOT NULL AND v_units >= v_max THEN
    RAISE EXCEPTION 'PLAN_LIMIT_UNITS:%:%', v_max, v_units
      USING ERRCODE = 'P0001';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'max_units', v_max,
    'used_units', v_units,
    'available_units', CASE WHEN v_max IS NULL THEN NULL ELSE GREATEST(v_max - v_units, 0) END,
    'exceeded', CASE WHEN v_max IS NULL THEN false ELSE v_units > v_max END
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.hub_user_capacity_snapshot(p_clinic_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max integer;
  v_active int := 0;
  v_reserved int := 0;
  v_total int := 0;
BEGIN
  v_max := public.hub_resolve_max_users(p_clinic_id);
  SELECT
    COUNT(*) FILTER (WHERE seat_kind = 'active'),
    COUNT(*) FILTER (WHERE seat_kind <> 'active'),
    COUNT(*)
  INTO v_active, v_reserved, v_total
  FROM (
    SELECT DISTINCT ON (person_key) person_key, seat_kind
    FROM public.hub_user_capacity_person_keys(p_clinic_id)
    ORDER BY person_key,
      CASE seat_kind WHEN 'active' THEN 0 WHEN 'reserved_invite' THEN 1 ELSE 2 END
  ) d;

  RETURN jsonb_build_object(
    'max_users', v_max,
    'active_seats', v_active,
    'reserved_seats', v_reserved,
    'consumed_seats', v_total,
    'available_seats', CASE WHEN v_max IS NULL THEN NULL ELSE GREATEST(v_max - v_total, 0) END,
    'exceeded', CASE WHEN v_max IS NULL THEN false ELSE v_total > v_max END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hub_founder_program_member_from_conditions(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_resolve_max_users(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_resolve_max_units(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_user_capacity_person_keys(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_assert_user_capacity(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_assert_unit_capacity(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hub_user_capacity_snapshot(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.hub_founder_program_member_from_conditions(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_resolve_max_users(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_resolve_max_units(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_user_capacity_person_keys(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_assert_user_capacity(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_assert_unit_capacity(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.hub_user_capacity_snapshot(uuid) TO service_role;
