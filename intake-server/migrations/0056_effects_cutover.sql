-- The effects cutover: a trusted operation fences earlier-build approvals for a target, then
-- records the switch to its owned-fake-effects/3 deployment once no earlier writer can run.
-- External activation stays with trusted provisioning; nothing here enables a deployment.
-- A target and its origin keep one earlier deployment, and may gain one /3 deployment to switch to.
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_target_id_key;
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_origin_key;
CREATE UNIQUE INDEX executor_deployment_earlier_target ON executor_deployment(target_id) WHERE build<>'bench-effects/3';
CREATE UNIQUE INDEX executor_deployment_stage_target ON executor_deployment(target_id) WHERE build='bench-effects/3';
CREATE UNIQUE INDEX executor_deployment_earlier_origin ON executor_deployment(origin) WHERE build<>'bench-effects/3';
CREATE UNIQUE INDEX executor_deployment_stage_origin ON executor_deployment(origin) WHERE build='bench-effects/3';
-- An origin is one physical inventory, so it serves one target whatever the build: a second
-- deployment on an origin must name the same target. The lock serializes concurrent provisioning.
-- Owned deployments use one spelling of the loopback, so [::1] or localhost can't name the same
-- listener as a different origin.
CREATE FUNCTION executor_deployment_origin_target() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.origin !~ '^http://127\.0\.0\.1:[1-9][0-9]{0,4}$' THEN
    RAISE EXCEPTION 'deployment_origin_not_canonical' USING ERRCODE='23514';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('executor-deployment-origin:' || NEW.origin, 0));
  IF EXISTS (
    SELECT 1 FROM public.executor_deployment WHERE origin=NEW.origin AND target_id<>NEW.target_id
  ) THEN
    RAISE EXCEPTION 'deployment_origin_bound_to_another_target' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER executor_deployment_origin_target BEFORE INSERT ON executor_deployment
  FOR EACH ROW EXECUTE FUNCTION executor_deployment_origin_target();
CREATE TABLE executor_effects_cutover (
  id uuid PRIMARY KEY,
  target_id uuid NOT NULL UNIQUE REFERENCES target(id),
  deployment_id uuid NOT NULL REFERENCES executor_deployment(id),
  build text NOT NULL CHECK(build='bench-effects/3'),
  actor_id uuid NOT NULL REFERENCES operator(id),
  fenced_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE executor_effects_switch (
  cutover_id uuid PRIMARY KEY REFERENCES executor_effects_cutover(id),
  switched_at timestamptz NOT NULL DEFAULT now()
);
-- An earlier run left unknown with no attributable record: its journal and source history stay,
-- and it no longer blocks the switch. Its build's writes are fenced once the switch is recorded.
CREATE TABLE executor_run_retirement (
  run_id uuid PRIMARY KEY REFERENCES executor_run(id),
  cutover_id uuid NOT NULL REFERENCES executor_effects_cutover(id),
  reason text NOT NULL CHECK(reason IN ('unattributable_unknown')),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- A target's host writer claim lives in one gate directory. The first writer to pass the gate
-- binds it; every later writer of the target, of either build, and the switch use that directory.
CREATE TABLE executor_target_claim (
  target_id uuid PRIMARY KEY REFERENCES target(id),
  claim_root text NOT NULL CHECK(claim_root LIKE '/%'),
  bound_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER executor_target_claim_immutable BEFORE UPDATE OR DELETE ON executor_target_claim
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
CREATE TRIGGER executor_effects_cutover_immutable BEFORE UPDATE OR DELETE ON executor_effects_cutover
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
CREATE TRIGGER executor_effects_switch_immutable BEFORE UPDATE OR DELETE ON executor_effects_switch
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
CREATE TRIGGER executor_run_retirement_immutable BEFORE UPDATE OR DELETE ON executor_run_retirement
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
CREATE TRIGGER executor_run_retirement_event AFTER INSERT ON executor_run_retirement
  FOR EACH ROW EXECUTE FUNCTION manual_supported_projection_event();
