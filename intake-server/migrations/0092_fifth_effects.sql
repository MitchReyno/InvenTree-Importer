-- `bench-effects-plan/5` on build `bench-effects/5`: the owned fake's `owned-fake-effects/5` and a
-- designated server's `inventree-effects/2`. Every rule for a designated capability covers both of
-- its versions; `/4` deployments keep theirs unchanged.
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_capability_check;
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_capability_check CHECK(capability IN ('owned-fake-stock/1','owned-fake-media/1','owned-fake-effects/1','owned-fake-effects/2','owned-fake-effects/3','owned-fake-effects/4','owned-fake-effects/5','inventree-effects/1','inventree-effects/2'));
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_owned_fifth_build
  CHECK (capability <> 'owned-fake-effects/5' OR build = 'bench-effects/5');
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_designated_second_build
  CHECK (capability <> 'inventree-effects/2' OR build = 'bench-effects/5');
CREATE OR REPLACE FUNCTION deployment_designation_bound() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.executor_deployment
    WHERE id=NEW.deployment_id AND capability IN ('inventree-effects/1','inventree-effects/2')
      AND (origin='http://127.0.0.1:4320') = (NEW.kind='local')
  ) THEN
    RAISE EXCEPTION 'designation_deployment_mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER executor_deployment_designated ON executor_deployment;
CREATE CONSTRAINT TRIGGER executor_deployment_designated AFTER INSERT ON executor_deployment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.capability IN ('inventree-effects/1','inventree-effects/2'))
  EXECUTE FUNCTION executor_deployment_designated();
CREATE OR REPLACE FUNCTION executor_deployment_origin_target() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  port int;
  designated boolean := NEW.capability IN ('inventree-effects/1','inventree-effects/2');
BEGIN
  IF designated IS DISTINCT FROM EXISTS (
    SELECT 1 FROM public.target WHERE id=NEW.target_id AND profile='designated-inventree'
  ) THEN
    RAISE EXCEPTION 'deployment_target_profile_mismatch' USING ERRCODE='23514';
  END IF;
  IF designated AND NEW.origin <> 'http://127.0.0.1:4320' THEN
    IF NEW.origin !~ '^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[1-9][0-9]{0,4})?$' THEN
      RAISE EXCEPTION 'deployment_origin_not_canonical' USING ERRCODE='23514';
    END IF;
    port := coalesce(substring(NEW.origin FROM ':([0-9]+)$')::int, 443);
    IF port > 65535 OR NEW.origin LIKE '%:443' THEN
      RAISE EXCEPTION 'deployment_origin_not_canonical' USING ERRCODE='23514';
    END IF;
  ELSIF NOT designated THEN
    -- The runner's URL origin: port 80 has no port, any other port in range is explicit.
    IF NEW.origin !~ '^http://127\.0\.0\.1(:[1-9][0-9]{0,4})?$' THEN
      RAISE EXCEPTION 'deployment_origin_not_canonical' USING ERRCODE='23514';
    END IF;
    port := coalesce(substring(NEW.origin FROM ':([0-9]+)$')::int, 80);
    IF port > 65535 OR NEW.origin = 'http://127.0.0.1:80' THEN
      RAISE EXCEPTION 'deployment_origin_not_canonical' USING ERRCODE='23514';
    END IF;
  END IF;
  INSERT INTO public.executor_origin_target(listener,target_id)
    VALUES (public.executor_origin_listener(NEW.origin), NEW.target_id)
    ON CONFLICT (listener) DO NOTHING;
  IF EXISTS (
    SELECT 1 FROM public.executor_origin_target
    WHERE listener=public.executor_origin_listener(NEW.origin) AND target_id<>NEW.target_id
  ) OR EXISTS (
    SELECT 1 FROM public.executor_deployment
    WHERE public.executor_origin_listener(origin)=public.executor_origin_listener(NEW.origin)
      AND target_id<>NEW.target_id
  ) THEN
    RAISE EXCEPTION 'deployment_origin_bound_to_another_target' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
-- A stock line's tags are their own step after its barcode link. An item that holds other tags
-- settles it as `tags_conflict`, one that reads as deleted as `own_record_missing`, and an update
-- whose read-back shows no tags may be sent again as `resend_tags`.
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_kind_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_kind_check CHECK(kind IN ('create_part','parameter','manufacturer','supplier','part_attachment','create_stock','create_location','create_company','part_image','datasheet_fill','parameter_fill','link_stock_barcode','stock_attachment','stock_tags'));
ALTER TABLE executor_supported_conflict DROP CONSTRAINT executor_supported_conflict_reason_check;
ALTER TABLE executor_supported_conflict ADD CONSTRAINT executor_supported_conflict_reason_check CHECK(reason IN ('image_present','datasheet_present','parameter_present','parameter_filled','parameter_missing','attribution_key_taken','attribution_conflict','attribution_key_unlinked','link_not_attributed','attachment_parent_missing','link_item_missing','part_missing','own_record_missing','tags_conflict'));
ALTER TABLE executor_supported_recovery DROP CONSTRAINT executor_supported_recovery_kind_check;
ALTER TABLE executor_supported_recovery ADD CONSTRAINT executor_supported_recovery_kind_check CHECK(kind IN ('resume_effect','verify_effect','resend_link','settle_without_link','resend_tags'));
-- A stock line and its create carry notes of up to 8 Ki characters, up to 32 KiB of UTF-8.
ALTER TABLE executor_operation DROP CONSTRAINT executor_operation_request_bytes_check;
ALTER TABLE executor_operation ADD CONSTRAINT executor_operation_request_bytes_check
  CHECK(octet_length(request_bytes) BETWEEN 1 AND 65536);
ALTER TABLE executor_supported_operation DROP CONSTRAINT executor_supported_operation_spec_bytes_check;
ALTER TABLE executor_supported_operation ADD CONSTRAINT executor_supported_operation_spec_bytes_check
  CHECK(octet_length(spec_bytes) BETWEEN 1 AND 65536);
ALTER TABLE executor_supported_intent DROP CONSTRAINT executor_supported_intent_request_bytes_check;
ALTER TABLE executor_supported_intent ADD CONSTRAINT executor_supported_intent_request_bytes_check
  CHECK(octet_length(request_bytes) BETWEEN 1 AND 65536);
