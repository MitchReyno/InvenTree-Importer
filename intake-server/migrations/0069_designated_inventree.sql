-- A designated InvenTree: a server an operator has checked and designated as writable for one
-- target, through inventree-effects/1 on build bench-effects/4. Owned-fake rules are unchanged.
ALTER TABLE target DROP CONSTRAINT target_profile_check;
ALTER TABLE target ADD CONSTRAINT target_profile_check
  CHECK (profile IN ('protected-read-only','owned-disposable','designated-inventree'));
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_capability_check;
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_capability_check CHECK(capability IN ('owned-fake-stock/1','owned-fake-media/1','owned-fake-effects/1','owned-fake-effects/2','owned-fake-effects/3','inventree-effects/1'));
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_designated_build
  CHECK (capability <> 'inventree-effects/1' OR build = 'bench-effects/4');
-- A target's profile says who may write to it, so it stays fixed once a deployment names it.
CREATE FUNCTION target_profile_bound() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.profile IS DISTINCT FROM OLD.profile
    AND EXISTS (SELECT 1 FROM public.executor_deployment WHERE target_id=OLD.id) THEN
    RAISE EXCEPTION 'target_profile_bound_to_deployment' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER target_profile_bound BEFORE UPDATE OF profile ON target
  FOR EACH ROW EXECUTE FUNCTION target_profile_bound();
-- Who and what was designated. It holds no secret: the writer token stays in the runner's
-- private configuration. One designation per target, never deleted; disabling is by activation.
CREATE TABLE deployment_designation (
  deployment_id uuid PRIMARY KEY,
  target_id uuid NOT NULL UNIQUE REFERENCES target(id),
  context_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('local','external')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 100 AND label !~ '[[:cntrl:]]'),
  writer_username text NOT NULL CHECK (writer_username ~ '^[A-Za-z0-9_.@+-]{1,150}$'),
  writer_user_id text NOT NULL CHECK (writer_user_id ~ '^[1-9][0-9]{0,18}$'),
  api_version integer NOT NULL CHECK (api_version > 0),
  designated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (deployment_id,target_id,context_id) REFERENCES executor_deployment(id,target_id,context_id)
);
CREATE TRIGGER deployment_designation_immutable BEFORE UPDATE OR DELETE ON deployment_designation
  FOR EACH ROW EXECUTE FUNCTION reject_authority_change();
-- A designation names a designated deployment, local exactly when its origin is the local stack.
CREATE FUNCTION deployment_designation_bound() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.executor_deployment
    WHERE id=NEW.deployment_id AND capability='inventree-effects/1'
      AND (origin='http://127.0.0.1:4320') = (NEW.kind='local')
  ) THEN
    RAISE EXCEPTION 'designation_deployment_mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER deployment_designation_bound BEFORE INSERT ON deployment_designation
  FOR EACH ROW EXECUTE FUNCTION deployment_designation_bound();
-- A designated deployment commits only with its designation.
CREATE FUNCTION executor_deployment_designated() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.deployment_designation WHERE deployment_id=NEW.id) THEN
    RAISE EXCEPTION 'designated_deployment_without_designation' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER executor_deployment_designated AFTER INSERT ON executor_deployment
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.capability = 'inventree-effects/1')
  EXECUTE FUNCTION executor_deployment_designated();
-- A gate directory holds one activation, so a claim location belongs to one target. A trigger,
-- not a unique index, so an existing database that shares one still migrates; the advisory lock
-- serialises concurrent binds of one path.
CREATE FUNCTION executor_target_claim_root_bound() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- The owned writer re-inserts its own row on every gate check; ON CONFLICT then skips it.
  IF EXISTS (SELECT 1 FROM public.executor_target_claim WHERE target_id=NEW.target_id) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('executor_target_claim:' || NEW.claim_root, 0));
  IF EXISTS (
    SELECT 1 FROM public.executor_target_claim
    WHERE claim_root=NEW.claim_root AND target_id<>NEW.target_id
  ) THEN
    RAISE EXCEPTION 'claim_root_bound_to_another_target' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER executor_target_claim_root_bound BEFORE INSERT ON executor_target_claim
  FOR EACH ROW EXECUTE FUNCTION executor_target_claim_root_bound();
-- Owned deployments keep the one loopback spelling. A designated one names the local stack or an
-- HTTPS origin as a URL origin spells it (lower-case host, no default port), on a designated target.
CREATE OR REPLACE FUNCTION executor_deployment_origin_target() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  port int;
  designated boolean := NEW.capability = 'inventree-effects/1';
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
