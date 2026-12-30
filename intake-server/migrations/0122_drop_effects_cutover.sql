-- The switch from a target's effects /2 deployment to its /3 one, and the deployments that predate
-- its records, which nothing reads now. Its dependents go first. A target's claim directory and an
-- origin's owner stay.
DROP TABLE executor_run_retirement;
DROP TABLE executor_effects_switch;
DROP TABLE executor_effects_cutover;
DROP TABLE executor_retained_deployment;
