-- Capacidade: staff inativo não reserva vaga Hub (mesmo se has_hub_access legado ficar true).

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

  -- 3) Staff ativo com Hub habilitado ainda sem membership ativo / convite (reserva).
  SELECT DISTINCT
    COALESCE(
      NULLIF(lower(trim(s.hub_access_email)), ''),
      'staff:' || s.id::text
    ) AS person_key,
    'reserved_staff'::text AS seat_kind
  FROM public.hub_staff_members s
  WHERE s.clinic_id = p_clinic_id
    AND s.deleted_at IS NULL
    AND s.active IS TRUE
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

COMMENT ON FUNCTION public.hub_user_capacity_person_keys(uuid) IS
  'Chaves de capacidade Hub: memberships ativos + convites pendentes + staff ativo com Hub sem membership.';

REVOKE ALL ON FUNCTION public.hub_user_capacity_person_keys(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hub_user_capacity_person_keys(uuid) TO service_role;
