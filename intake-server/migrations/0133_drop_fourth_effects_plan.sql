-- The owned deployments of effects plan /4, whose code is gone. A retained approval or prepare
-- command still naming one refuses its deletion, so nothing changes until the batches are wiped.
ALTER TABLE executor_deployment DISABLE TRIGGER executor_deployment_immutable;
DELETE FROM executor_deployment WHERE capability = 'owned-fake-effects/4';
ALTER TABLE executor_deployment ENABLE TRIGGER executor_deployment_immutable;
-- A designated server's deployment is never deleted here: one on 'inventree-effects/1' refuses this.
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_capability_check;
ALTER TABLE executor_deployment ADD CONSTRAINT executor_deployment_capability_check CHECK(capability IN (
  'owned-fake-effects/5','inventree-effects/2'
));
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_owned_fourth_build;
ALTER TABLE executor_deployment DROP CONSTRAINT executor_deployment_designated_build;
