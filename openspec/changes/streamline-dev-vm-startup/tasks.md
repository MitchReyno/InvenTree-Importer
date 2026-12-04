# Implementation and delivery tasks

## Plan context

Proposal and design in this change. Spec deltas: `development-launcher`, `shared-vm-execution`. Change name: `streamline-dev-vm-startup`. Linked BI items: None.

## Completion and commit ordering

Check a completed action before committing the work it describes, in the same commit. Leave review, publication, CI and merge unchecked until they happen.

## Task map and dependencies

Task 1 fixes the failure and stops it recurring. Task 2 makes startup faster. They touch the same launcher code and tests, and are delivered together.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | The VM's disk no longer fills over refreshes, a full disk is named, and startup rebuilds and reloads less | Tasks 1 and 2 | Both change the runner refresh in `vm-setup.cjs` and `vm-provision.cjs` and share its test harness | None. Base is `interactive-app` | Branch `fix/streamline-dev-vm-startup`. Subject `fix(streamline-dev-vm-startup): reclaim agent VM disk and skip needless runner rebuilds` | `pnpm test`, tooling lint and format checks, a live refresh against a development VM. Independent review before merge. |

## 1. Keep the agent VM's disk from filling up

- PR delivery: PR-A.
- Outcome: a refresh removes the runner images it replaces and the turn containers a stopped VM left. A full guest disk fails as `vm_disk_full`. The template's disk is 20 GiB, and setup grows a smaller one.
- Scope and approach: `reclaimRunnerImages` and `loadRunner` in `vm-provision.cjs`; `refreshRunner`, `ensureRunnerLoaded` and `provisionGuest` in `vm-setup.cjs`; `ensureVmSize` and the Lima template; docs in `docs/development.md`, `README.md` and the deployment README.
- Prerequisites: None.
- Acceptance: the `development-launcher` and `shared-vm-execution` deltas.
- Verification: fake host and guest tests; a live refresh on the developer's VM.

- [x] 1.1 RED: tests for pruning after a load, removing leftover turns first, setup leaving turns, a failed reclaim, `vm_disk_full` from refresh and setup, and disk growth.
- [x] 1.2 GREEN: implement the reclaim, the out-of-space failure, the disk size and its growth.
- [x] 1.3 Clean the developer's VM by hand: prune unlabelled and superseded images and the stale build cache.
- [x] 1.4 Verify against the developer's VM, and update the docs.

## 2. Rebuild and reload the runner less, and sooner

- PR delivery: PR-A.
- Outcome: frontend and test-fixture edits leave the runner current, the runner's build skips the UI, and a stale local image builds while the VM boots.
- Scope and approach: a `runtime` stage in `app.Dockerfile`; stage-aware `copySources` and `RUNNER_DOCKERFILES` targets in `runner-digest.cjs`; `--target runtime` in `buildImages`; `startLocalBuild` and `startManagedVm` in `vm-setup.cjs`.
- Prerequisites: None.
- Acceptance: the `development-launcher` delta's "Only the UI changed" scenario.
- Verification: digest tests; launcher order tests; a live build of the `runtime` target.

- [x] 2.1 RED: digest tests for the stage graph and a UI edit; launcher tests for the build running beside the boot and settling before return.
- [x] 2.2 GREEN: implement the stage, the digest targets and the parallel build.
- [x] 2.3 Verify the live build skips the UI stage and the full default build still produces the UI.

## 3. Review and publication

- [x] 3.1 Independent local review until a round finds nothing new.
- [x] 3.2 Publish PR-A to `interactive-app`.
