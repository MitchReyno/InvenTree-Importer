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
-- New owned deployments use one spelling of the loopback. A deployment retained from before this
-- migration may spell it [::1], localhost or another 127/8 address, so retained origins are
-- compared by the listener they name, never rewritten.
CREATE FUNCTION executor_origin_listener(origin text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN parsed.m IS NULL THEN lower(origin)
    ELSE 'http://127.0.0.1:' || coalesce((parsed.m[2])::int, 80)::text
  END
  FROM (
    SELECT regexp_match(
      lower(origin),
      '^http://(localhost\.?|127(?:\.[0-9]{1,3}){3}|\[::1\]|\[(?:0{1,4}:){7}0{0,3}1\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|\[::ffff:127(?:\.[0-9]{1,3}){3}\])(?::([0-9]{1,5}))?/?$'
    ) AS m
  ) parsed
$$;
-- Each listener belongs to one target. A primary key, unlike a lookup in the inserting
-- transaction's snapshot, also sees a concurrent insert that committed after the snapshot.
CREATE TABLE executor_origin_target (
  listener text PRIMARY KEY,
  target_id uuid NOT NULL REFERENCES target(id)
);
-- Retained deployments of two targets on one listener can't be given one owner: refuse, changing
-- nothing, until the operator resolves them.
DO $$
DECLARE
  shared record;
BEGIN
  SELECT executor_origin_listener(origin) AS listener, string_agg(id::text, ',' ORDER BY id) AS ids
    INTO shared
    FROM executor_deployment
    GROUP BY executor_origin_listener(origin)
    HAVING count(DISTINCT target_id) > 1
    LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'retained_listener_shared_by_targets'
      USING DETAIL = format('Listener %s is named by deployments %s of different targets.', shared.listener, shared.ids);
  END IF;
END $$;
INSERT INTO executor_origin_target(listener,target_id)
  SELECT DISTINCT ON (executor_origin_listener(origin)) executor_origin_listener(origin), target_id
  FROM executor_deployment ORDER BY executor_origin_listener(origin), target_id
  ON CONFLICT DO NOTHING;
CREATE FUNCTION executor_deployment_origin_target() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  port int;
BEGIN
  -- The runner's URL origin: port 80 has no port, any other port in range is explicit.
  IF NEW.origin !~ '^http://127\.0\.0\.1(:[1-9][0-9]{0,4})?$' THEN
    RAISE EXCEPTION 'deployment_origin_not_canonical' USING ERRCODE='23514';
  END IF;
  port := coalesce(substring(NEW.origin FROM ':([0-9]+)$')::int, 80);
  IF port > 65535 OR NEW.origin = 'http://127.0.0.1:80' THEN
    RAISE EXCEPTION 'deployment_origin_not_canonical' USING ERRCODE='23514';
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
-- An earlier run left unknown with no attributable record, or a stock or media plan's stock create
-- left unknown, which no verifier settles: its journal and source history stay,
-- and it no longer blocks the switch. Its build's writes are fenced once the switch is recorded.
CREATE TABLE executor_run_retirement (
  run_id uuid PRIMARY KEY REFERENCES executor_run(id),
  cutover_id uuid NOT NULL REFERENCES executor_effects_cutover(id),
  reason text NOT NULL CHECK(reason IN ('unattributable_unknown','unverifiable_unknown')),
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Deployments from before this migration. Their writers may hold a claim in a gate never recorded,
-- so they don't bind one by writing: the trusted bind names it from their own retained gate.
CREATE TABLE executor_retained_deployment (
  deployment_id uuid PRIMARY KEY REFERENCES executor_deployment(id)
);
INSERT INTO executor_retained_deployment(deployment_id) SELECT id FROM executor_deployment;
CREATE TRIGGER executor_retained_deployment_immutable BEFORE UPDATE OR DELETE ON executor_retained_deployment
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
-- A target's host writer claim lives in one gate directory. The first writer of a deployment made
-- after this migration binds it by passing the gate; every later writer of the target, of either
-- build, and the switch use that directory.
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
