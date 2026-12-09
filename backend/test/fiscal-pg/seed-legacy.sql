-- Estado legado equivalente ao preprod em 704da808 (aplicado ANTES da migration 206).
-- Reproduz as inconsistências auditadas para provar que a 206 aplica sem alterar dados históricos.

INSERT INTO public.clinics (id, name, cnpj) VALUES
  ('d1a0a111-1111-4111-8111-111111111111', 'Clínica A (homologação)', '62312291000100'),
  ('e2b0b222-2222-4222-8222-222222222222', 'Clínica B (outro tenant)', '11222333000181');

INSERT INTO public.units (id, clinic_id, name) VALUES
  ('3ed9bfaa-0000-4000-8000-00000000000a', 'd1a0a111-1111-4111-8111-111111111111', 'Unidade A1'),
  ('3ed9bfaa-0000-4000-8000-00000000000b', 'd1a0a111-1111-4111-8111-111111111111', 'Unidade A2'),
  ('4fe0c0bb-0000-4000-8000-00000000000c', 'e2b0b222-2222-4222-8222-222222222222', 'Unidade B1');

INSERT INTO public.fiscal_emitters (
  id, clinic_id, legal_name, cnpj, ie, im, tax_regime, address_cmun, onboarding_status
) VALUES
  ('d6896eca-0000-4000-8000-0000000000e1', 'd1a0a111-1111-4111-8111-111111111111',
   'Ladybug Labs LTDA', '62312291000100', '123456789012', '3550308', 'unknown', '3513009', 'homologation_ready'),
  ('d6896eca-0000-4000-8000-0000000000e2', 'd1a0a111-1111-4111-8111-111111111111',
   'Ladybug Filial LTDA', '11444777000161', NULL, '1234', 'simples_me_epp', '3550308', 'draft'),
  ('f7000000-0000-4000-8000-0000000000e9', 'e2b0b222-2222-4222-8222-222222222222',
   'Outra Clínica LTDA', '11222333000181', NULL, '999', 'normal', '3550308', 'homologation_ready');

INSERT INTO public.fiscal_unit_emitters (clinic_id, unit_id, fiscal_emitter_id, effective_from) VALUES
  ('d1a0a111-1111-4111-8111-111111111111', '3ed9bfaa-0000-4000-8000-00000000000a',
   'd6896eca-0000-4000-8000-0000000000e1', now() - interval '30 days'),
  ('e2b0b222-2222-4222-8222-222222222222', '4fe0c0bb-0000-4000-8000-00000000000c',
   'f7000000-0000-4000-8000-0000000000e9', now() - interval '30 days');

INSERT INTO public.hub_service_types (id, clinic_id, code, name) VALUES
  ('5e000000-0000-4000-8000-000000000001', 'd1a0a111-1111-4111-8111-111111111111', 'CONS', 'Consulta'),
  ('5e000000-0000-4000-8000-000000000002', 'd1a0a111-1111-4111-8111-111111111111', 'BANHO', 'Banho');
INSERT INTO public.hub_inventory_items (id, clinic_id, name) VALUES
  ('1e000000-0000-4000-8000-000000000001', 'd1a0a111-1111-4111-8111-111111111111', 'Ração');

INSERT INTO public.fiscal_tax_profiles (id, clinic_id, fiscal_emitter_id, code, name, profile_kind, target_model) VALUES
  ('7a000000-0000-4000-8000-000000000001', 'd1a0a111-1111-4111-8111-111111111111',
   'd6896eca-0000-4000-8000-0000000000e1', 'VET', 'Serviços veterinários', 'service', 'nfse'),
  ('7a000000-0000-4000-8000-000000000002', 'd1a0a111-1111-4111-8111-111111111111',
   'd6896eca-0000-4000-8000-0000000000e1', 'BT', 'Banho e tosa', 'service', 'nfse'),
  ('7a000000-0000-4000-8000-000000000003', 'd1a0a111-1111-4111-8111-111111111111',
   'd6896eca-0000-4000-8000-0000000000e2', 'FILIAL', 'Perfil da filial', 'service', 'nfse');

INSERT INTO public.fiscal_tax_profile_versions (
  id, clinic_id, fiscal_tax_profile_id, version_no, effective_from, approval_status, c_trib_nac, has_valid_tax_codes
) VALUES
  ('7b000000-0000-4000-8000-000000000001', 'd1a0a111-1111-4111-8111-111111111111',
   '7a000000-0000-4000-8000-000000000001', 1, now() - interval '20 days', 'approved', '050801', true),
  -- Código inválido (5 dígitos) aprovado no legado: deve permanecer intacto.
  ('7b000000-0000-4000-8000-000000000002', 'd1a0a111-1111-4111-8111-111111111111',
   '7a000000-0000-4000-8000-000000000002', 1, now() - interval '20 days', 'approved', '05938', true);

INSERT INTO public.fiscal_catalog_links (
  clinic_id, fiscal_emitter_id, fiscal_tax_profile_id, binding_mode, hub_service_type_id, effective_from
) VALUES
  ('d1a0a111-1111-4111-8111-111111111111', 'd6896eca-0000-4000-8000-0000000000e1',
   '7a000000-0000-4000-8000-000000000001', 'specific', '5e000000-0000-4000-8000-000000000001', now() - interval '10 days');

-- Obrigações/snapshots/documentos legados (números vindos do relógio).
DO $$
DECLARE
  c uuid := 'd1a0a111-1111-4111-8111-111111111111';
  u uuid := '3ed9bfaa-0000-4000-8000-00000000000a';
  e uuid := 'd6896eca-0000-4000-8000-0000000000e1';
  rec record;
  o uuid;
  s uuid;
BEGIN
  FOR rec IN
    SELECT * FROM (VALUES
      ('6f0b0d28-0000-4000-8000-000000000001'::uuid, '199607', 'cancelled', 'succeeded', 'cancel_authorized', 'succeeded', 1000, 'chave-cancelada'),
      ('97ec2e05-0000-4000-8000-000000000002'::uuid, '208208', 'superseded', 'succeeded', 'substitute_authorized', 'succeeded', 1000, 'chave-substituida'),
      ('e442529e-0000-4000-8000-000000000003'::uuid, '208387', 'prepared', 'queued', 'none', 'failed_permanent', 100, NULL),
      ('a3416776-0000-4000-8000-000000000004'::uuid, '208415', 'prepared', 'queued', 'none', 'failed_permanent', 100, NULL),
      ('fde095db-0000-4000-8000-000000000005'::uuid, '208624', 'authorized', 'succeeded', 'none', 'succeeded', 1000, 'chave-autorizada')
    ) AS t(doc_id, num, legal, trans, ev, job_status, cents, chave)
  LOOP
    INSERT INTO public.fiscal_obligations (clinic_id, unit_id, fiscal_emitter_id, environment, model,
      operation_nature, source_origin, obligation_status)
    VALUES (c, u, e, 'homologation', 'nfse', 'service_execution', 'manual_panel', 'snapshot_frozen')
    RETURNING id INTO o;
    INSERT INTO public.fiscal_allocation_snapshots (clinic_id, obligation_id, revision_no,
      net_amount_at_sale_cents, total_gross_cents, total_item_discount_cents,
      total_header_discount_cents, total_net_cents, frozen_at, payload_hash)
    VALUES (c, o, 1, rec.cents, rec.cents, 0, 0, rec.cents, now(), 'legacy')
    RETURNING id INTO s;
    INSERT INTO public.fiscal_documents (id, clinic_id, obligation_id, snapshot_id, fiscal_emitter_id,
      environment, model, serie, document_number, access_key, legal_status, transmission_status,
      event_status, is_live)
    VALUES (rec.doc_id, c, o, s, e, 'homologation', 'nfse', '1', rec.num, rec.chave, rec.legal,
      rec.trans, rec.ev, true);
    INSERT INTO public.fiscal_outbox_jobs (clinic_id, fiscal_emitter_id, document_id, kind, status,
      idempotency_key, fencing_token, attempt_no, payload_hash, last_error_sanitized)
    VALUES (c, e, rec.doc_id, 'transmit_document', rec.job_status, 'legacy:' || rec.num, 1, 1, 'legacy',
      CASE WHEN rec.job_status = 'failed_permanent' THEN 'sefin_rejected' END);
    IF rec.chave IS NOT NULL THEN
      INSERT INTO public.fiscal_document_artifacts (clinic_id, document_id, artifact_kind, storage_path, sha256_hex)
      VALUES (c, rec.doc_id, 'authorized_xml', 'ephemeral:inline-b64:PE5GU2Uv', 'sha-auth-' || rec.num),
             (c, rec.doc_id, 'signed_xml', 'ephemeral:inline-b64:PERQUy8=', 'sha-signed-' || rec.num);
    END IF;
  END LOOP;

  UPDATE public.fiscal_documents SET supersedes_document_id = '97ec2e05-0000-4000-8000-000000000002'
  WHERE id = 'fde095db-0000-4000-8000-000000000005';

  -- Obrigação órfã (criada antes da falha de XSD, sem documento).
  INSERT INTO public.fiscal_obligations (clinic_id, unit_id, fiscal_emitter_id, environment, model,
    operation_nature, source_origin, obligation_status)
  VALUES (c, u, e, 'homologation', 'nfse', 'service_execution', 'manual_panel', 'snapshot_frozen');
END $$;
