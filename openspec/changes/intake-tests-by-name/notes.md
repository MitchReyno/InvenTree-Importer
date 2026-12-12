# Implementation notes

Implementation has not started. This file holds the plan's review rounds until it does.

## Review rounds

Scope: the plan's artifacts (proposal, design, tasks) and the BI-060 and BI-052 index entries. A blocking finding is one where following the plan would fail, break a check or a run that exists today, or deliver something other than what Mitch agreed: kinds by need, the kind in the name, the three location rules, every test in a `describe()`. Wording and doc drift do not block, and nor do speed findings.

### Adversarial pass before round 1 (2026-12-13T01:41+11:00, on `ceeb4d47`)

Tried the plan's claims against the code. Found and fixed before review:

1. **The guard blocks `localhost` connects through DNS.** `net` resolves names with `dns.lookup`, which the guard wraps. Fixed: a `localhost` lookup is allowed, with a fixture case.
2. **`test:pg` and the process scripts do not load the guard today.** Fixed: PR-A adds `--import`. The guard acts only when `argv[1]` is a test file, so global setup and the runner's parent are untouched; fixture cases cover both.
3. **The smoke exception missed `session-worker`.** `smoke.sh` runs it inside the app container with `shared-vm` and `shared-vm-cancellation`. Fixed: the exception is every file the smoke scripts name.
4. **The container resolves `#test/` through the app image's `package.json`.** An image built before PR-A cannot load the moved smoke files. Fixed: recorded in the design, and task 4.8 loads the three files in a freshly built image.
5. **#658 is a media-decoder test.** Fixed: its split stays in media-decoder's existing layout, named as the one piece outside the intake server.
6. **The functional rule counted only child processes.** App workers are threads. Fixed: a worker counts as a start.
7. **Two design references pointed at the wrong task.** The selector check is task 5 and the budget remeasure task 4. Also added: the `describe()` selector covers `test.skip`, `test.only` and `it` forms, and a helper outside the `describe()` that calls `test()` is refused.

Checked and found sound:

- CI selects intake checks by the `intake-server/` prefix, so tests in `src` still trigger the intake jobs.
- `tier-baseline.yml` exists.
- #740's HTTP case needs no move under the new kinds; the proposal already says so.
- `test:unit` becoming the same as `test` only adds the former local integration and functional files.
