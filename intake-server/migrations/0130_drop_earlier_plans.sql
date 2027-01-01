-- Deployments of the stock and media plans and of effects plans /1 to /3, whose code is gone. A
-- retained approval or prepare command still naming one refuses its deletion, so nothing changes
-- until the batches are wiped. A target's claim directory and an origin's owner stay.
ALTER TABLE executor_deployment DISABLE TRIGGER executor_deployment_immutable;
DELETE FROM executor_deployment WHERE capability IN (
  'owned-fake-stock/1','owned-fake-media/1',
  'owned-fake-effects/1','owned-fake-effects/2','owned-fake-effects/3'
);
ALTER TABLE executor_deployment ENABLE TRIGGER executor_deployment_immutable;
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_capability_check;
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_capability_check CHECK(capability IN (
  'owned-fake-effects/4','owned-fake-effects/5','inventree-effects/1','inventree-effects/2'
));
-- A target and its origin have one deployment.
DROP INDEX executor_deployment_earlier_target;
DROP INDEX executor_deployment_stage_target;
DROP INDEX executor_deployment_earlier_origin;
DROP INDEX executor_deployment_stage_origin;
CREATE UNIQUE INDEX executor_deployment_target ON executor_deployment(target_id);
CREATE UNIQUE INDEX executor_deployment_origin ON executor_deployment(origin);
-- The journal of the stock and media plans. Only a run of a deployment deleted above had rows in
-- it: an effects run journals in the executor_supported_ tables. Dependents go first.
DROP TABLE executor_attachment_verification;
DROP TABLE executor_attachment_effect;
DROP TABLE executor_attachment_result;
ALTER TABLE executor_attachment_recovery DROP COLUMN create_intent_id;
DROP TABLE executor_attachment_intent;
DROP TABLE executor_attachment_recovery;
DROP TABLE executor_attachment;
DROP FUNCTION manual_attachment_projection_event();
DROP TABLE executor_verification;
DROP TABLE executor_effect;
DROP TABLE executor_result;
DROP TABLE executor_intent;
DROP TABLE executor_recovery;
CREATE OR REPLACE FUNCTION manual_projection_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE selected_stream uuid; selected_revision bigint; selected_sequence bigint;
BEGIN
  UPDATE public.manual_run SET revision=revision+1 WHERE id=NEW.run_id
    RETURNING stream_id,revision INTO selected_stream,selected_revision;
  IF selected_stream IS NOT NULL THEN
    UPDATE public.ui_stream SET head=head+1 WHERE id=selected_stream RETURNING head INTO selected_sequence;
    INSERT INTO public.ui_event(stream_id,sequence,kind,public_bytes)
      VALUES(selected_stream,selected_sequence,'manual_run_changed',
        pg_catalog.convert_to(pg_catalog.jsonb_build_object('run_id',NEW.run_id::text,'revision',selected_revision::text)::text,'UTF8'));
  END IF;
  RETURN NULL;
END;
$$;
