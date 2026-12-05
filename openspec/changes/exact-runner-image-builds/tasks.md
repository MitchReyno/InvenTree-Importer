# Implementation and delivery tasks

## Plan context

Proposal and design in this change. Spec delta: `development-launcher`. Change name: `exact-runner-image-builds`. Linked BI items: None.

## Completion and commit ordering

Check a completed action before committing the work it describes, in the same commit. Leave review, publication, CI and merge unchecked until they happen.

## Task map and dependencies

Task 1 makes builds and loads exact. Task 2 makes the digest follow the build contexts. Both close open items of `streamline-dev-vm-startup` and share its test harness.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Each runner image holds exactly what its digest describes, and the guest gets that image | Tasks 1 and 2 | Both are follow-ups to one change's open items and share the digest and launcher tests | `streamline-dev-vm-startup` merged. Base is `interactive-app` | Branch `fix/exact-runner-image-builds`. Subject `fix(exact-runner-image-builds): build and load the exact runner image its digest describes` | `pnpm test:dev`, tooling lint and format checks, a live refresh, independent review |

## 1. Build and load the exact runner image

- PR delivery: PR-A.
- Outcome: no build reads another's base images, and the load sends the run's own runner, held under its own tag.
- Scope and approach: `buildImages`, `currentLocalRunner`, `loadRunner` and `checkRunnerTag` in `vm-provision.cjs`; `ensureImages`, `ensureRunnerLoaded`, `refreshRunner` and `startLocalBuild` in `vm-setup.cjs`.
- Prerequisites: None.
- Acceptance: the delta's "Two checkouts build at once" and "Runner tag moved before the load" scenarios.
- Verification: fake host and guest tests, a mutation check, and a live refresh.

- [x] 1.1 RED: tests for build-unique base tags and their removal, and for a runner tag moved between build and load.
- [x] 1.2 GREEN: build-unique tags, a build-unique runner tag or pin held until the load, the load through a transfer tag, and the reserved repositories.
- [x] 1.3 Verify live: a refresh on the developer's VM leaves no build or transfer tag on either engine.

## 2. Digest the files the build contexts send

- PR delivery: PR-A.
- Outcome: the digest follows each context's `.dockerignore`, not Git.
- Scope and approach: `ignoreMatcher`, `contextFiles` and `sourceDigest` in `runner-digest.cjs`; the `digestOf` option for tests.
- Prerequisites: None.
- Acceptance: the delta's Git-ignored and Docker-ignored file scenarios.
- Verification: digest tests; the listing compared with what BuildKit sends for each real ignore file.

- [x] 2.1 RED: tests for the matcher, the walk, and a Git-ignored copied file changing the digest.
- [x] 2.2 GREEN: the matcher and the walk, replacing the Git listing.
- [x] 2.3 Compare the listing with BuildKit's for the three real ignore files.

## 3. Review and publication

- [x] 3.1 Independent local review until a round finds nothing new. Stopped after eight rounds by the user's decision; see `notes.md`.
- [x] 3.2 Publish PR-A to `interactive-app`.
