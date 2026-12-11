-- The owned fake's fourth effects capability, on the build a designated server runs, so the fake
-- exercises the same executor code. Owned-fake rules are unchanged: it needs an owned target.
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_capability_check;
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_capability_check CHECK(capability IN ('owned-fake-stock/1','owned-fake-media/1','owned-fake-effects/1','owned-fake-effects/2','owned-fake-effects/3','owned-fake-effects/4','inventree-effects/1'));
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_owned_fourth_build
  CHECK (capability <> 'owned-fake-effects/4' OR build = 'bench-effects/4');
