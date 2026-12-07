-- =============================================================================
-- 200_hub_fiscal_reserve_identity_and_enqueue.sql
-- DEV-FISCAL-001 — reserva atômica de identidade fiscal + outbox pré-HTTP
-- SECURITY: service_role only. Gate 0: environment deve ser homologation nesta fase.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.hub_fiscal_reserve_identity_and_enqueue(
  p_clinic_id uuid,
  p_obligation_id uuid,
  p_snapshot_id uuid,
  p_fiscal_emitter_id uuid,
  p_environment text,
  p_model text,
  p_serie text,
  p_document_number text,
  p_payload_hash text,
  p_operation_fingerprint text,
  p_dps_id_45 text DEFAULT NULL,
  p_dps_id_42 text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_doc_id uuid;
  v_job_id uuid;
  v_idempotency text;
  v_fencing bigint := 0;
BEGIN
  IF p_environment IS DISTINCT FROM 'homologation' THEN
    RAISE EXCEPTION 'FISCAL_HOMOLOG_ONLY: environment=% não permitido nesta fase', p_environment
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_model NOT IN ('nfse', 'nfce') THEN
    RAISE EXCEPTION 'FISCAL_MODEL_BLOCKED: %', p_model USING ERRCODE = 'check_violation';
  END IF;

  v_idempotency := lower(p_clinic_id::text) || ':transmit_document:' ||
    lower(coalesce(p_dps_id_42, p_document_number)) || ':-:' || lower(p_operation_fingerprint);

  INSERT INTO public.fiscal_documents (
    clinic_id, obligation_id, snapshot_id, fiscal_emitter_id,
    environment, model, serie, document_number,
    dps_id_45, dps_id_42,
    legal_status, transmission_status, event_status, is_live
  ) VALUES (
    p_clinic_id, p_obligation_id, p_snapshot_id, p_fiscal_emitter_id,
    p_environment, p_model, p_serie, p_document_number,
    p_dps_id_45, p_dps_id_42,
    'prepared', 'queued', 'none', true
  )
  RETURNING id INTO v_doc_id;

  INSERT INTO public.fiscal_outbox_jobs (
    clinic_id, fiscal_emitter_id, document_id, kind, status,
    idempotency_key, fencing_token, attempt_no, payload_hash
  ) VALUES (
    p_clinic_id, p_fiscal_emitter_id, v_doc_id, 'transmit_document', 'pending',
    v_idempotency, v_fencing, 0, p_payload_hash
  )
  RETURNING id INTO v_job_id;

  RETURN jsonb_build_object(
    'document_id', v_doc_id,
    'outbox_job_id', v_job_id,
    'idempotency_key', v_idempotency,
    'fencing_token', v_fencing,
    'identity_reserved_before_http', true,
    'environment', p_environment
  );
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'FISCAL_IDENTITY_OR_IDEMPOTENCY_CONFLICT'
      USING ERRCODE = 'unique_violation';
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_reserve_identity_and_enqueue(
  uuid, uuid, uuid, uuid, text, text, text, text, text, text, text, text
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_reserve_identity_and_enqueue(
  uuid, uuid, uuid, uuid, text, text, text, text, text, text, text, text
) TO service_role;

CREATE OR REPLACE FUNCTION public.hub_fiscal_outbox_lease(
  p_worker_id text,
  p_lease_ms integer DEFAULT 30000
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.fiscal_outbox_jobs%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v_job
  FROM public.fiscal_outbox_jobs
  WHERE status = 'pending'
     OR (status = 'leased' AND lease_expires_at IS NOT NULL AND lease_expires_at <= v_now)
  ORDER BY created_at ASC
  FOR UPDATE SKIP LOCKED
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('leased', false, 'reason', 'empty');
  END IF;

  UPDATE public.fiscal_outbox_jobs
  SET
    status = 'leased',
    fencing_token = fencing_token + 1,
    attempt_no = attempt_no + 1,
    worker_id = p_worker_id,
    lease_expires_at = v_now + make_interval(secs => GREATEST(1, p_lease_ms) / 1000.0),
    updated_at = v_now
  WHERE id = v_job.id
  RETURNING * INTO v_job;

  RETURN jsonb_build_object(
    'leased', true,
    'job', to_jsonb(v_job)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_outbox_lease(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_outbox_lease(text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.hub_fiscal_outbox_complete(
  p_job_id uuid,
  p_fencing_token bigint,
  p_status text,
  p_error_sanitized text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_job public.fiscal_outbox_jobs%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  IF p_status NOT IN ('succeeded', 'failed_transient', 'failed_permanent', 'cancelled') THEN
    RAISE EXCEPTION 'FISCAL_OUTBOX_STATUS_INVALID' USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_job
  FROM public.fiscal_outbox_jobs
  WHERE id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'job_not_found');
  END IF;

  IF v_job.fencing_token IS DISTINCT FROM p_fencing_token THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'stale_fencing_token');
  END IF;

  IF v_job.lease_expires_at IS NOT NULL AND v_job.lease_expires_at < v_now THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'lease_expired');
  END IF;

  UPDATE public.fiscal_outbox_jobs
  SET
    status = p_status,
    last_error_sanitized = p_error_sanitized,
    lease_expires_at = NULL,
    worker_id = NULL,
    updated_at = v_now
  WHERE id = p_job_id;

  RETURN jsonb_build_object('ok', true, 'status', p_status);
END;
$$;

REVOKE ALL ON FUNCTION public.hub_fiscal_outbox_complete(uuid, bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.hub_fiscal_outbox_complete(uuid, bigint, text, text) TO service_role;
