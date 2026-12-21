# Implementation and delivery tasks

## Plan context

- **Change:** `bi-042-write-to-real-inventree`, delivering [BI-042](.openspec.yaml). Every branch and every commit or PR subject carries the change name. `.openspec.yaml` owns the item's current metadata.
- **Plan:**
  - [proposal](proposal.md);
  - [design](design.md), decisions D1–D10;
  - delta specs for `inventory-target-protection`, `apply-execution`, `approval-preparation`, `operations-backup-restore`, `header-connection-status`, `app-settings` and `changes-commit`.
- **Reuse recommendation:** extend the existing TypeScript executor and transport, with no new dependency. The CLI's barcode flow is the model for attribution.
- **Before writing code,** read `CODE_GUIDELINES.md` and `intake-server/CODE_GUIDELINES.md`, plus `frontend/CODE_GUIDELINES.md` for task 7. Pass them to any delegated implementer or reviewer.

## Completion and commit ordering

- Check an action only after it is done and verified, and stage the `tasks.md` update in the same commit as its work.
- Review, publication, CI and merge actions stay unchecked until the event happens.
- Record departures, surprises and open decisions in `notes.md` as they happen; create it when implementation starts.
- The final sync-and-archive PR is the only place to check lines whose work was done but left unticked.

## Task map and dependencies

| Task                                            | Type                    | Prerequisites                              | Acceptance                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------- | ----------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Record InvenTree 1.5.0 behaviour             | Investigation, fixtures | BI-009 local stack                         | Inputs to D4–D6, D10                                                                                                                                                                                                                                                                                                                                                       |
| 2. Designated profile and manifest gating       | Behaviour               | None                                       | "Target writes only to owned or designated targets", "Target effect capability gating", "Target web process read-only transport"                                                                                                                                                                                                                                           |
| 3. Designation, migration and writer identity   | Behaviour, migration    | Task 2; task 1 for role names              | "Designating a writable InvenTree", "Designation creates one bound deployment", "Runner write credential"                                                                                                                                                                                                                                                                  |
| 4. The fake follows InvenTree 1.5.0 for `/4`    | Test support            | Task 1                                     | D10                                                                                                                                                                                                                                                                                                                                                                        |
| 5. `bench-effects-plan/4` execution             | Behaviour               | Tasks 2–4                                  | "Apply supported capability scope", "Apply unknown outcomes block further creates", "Apply real stock attribution", "Apply real response shapes", "Apply real stock attachments", "Apply links only to unkeyed items", "Attachments within the server's upload limit", "Apply original-run recovery", "Parameter fills create or update", "Target semantic read allowlist" |
| 6. Mock on `/4`                                 | Behaviour               | Task 5                                     | "Apply supported capability scope" (fourth-version scenario), "Target development profiles" (retained earlier-build mock)                                                                                                                                                                                                                                                  |
| 7. Writable local profile, readiness and labels | Behaviour, UI           | Tasks 3, 5                                 | "Target development profiles", "Operations liveness and readiness", "Safe target details and navigation", "InvenTree and appearance sections", "Ready to add", "Added"                                                                                                                                                                                                     |
| 8. Local qualification and documentation        | Verification, docs      | Tasks 6, 7                                 | Design verification row "Local qualification"                                                                                                                                                                                                                                                                                                                              |
| 9. Sync specs and archive                       | Lifecycle               | Every other bundle merged; BI-022 archived | –                                                                                                                                                                                                                                                                                                                                                                          |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                     | Task/checklist coverage | Why this boundary is sensible                                                         | Prerequisites and merge order              | Base, branch and subject                                                                                                         | Verification and merge gates                                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Recorded 1.5.0 behaviour fixtures and CLI defect triage                                                                                                                                       | Task 1                  | Evidence the later PRs build on; no product change                                    | None                                       | `main`; `test/bi-042-write-to-real-inventree-real-shapes`; `test(bi-042-write-to-real-inventree): record InvenTree 1.5.0 write behaviour`      | Fixtures validate against the API yaml; issues filed; review; CI                                                                                                                                                           |
| PR-B   | Designated profile, manifest gating, designation command, migration and writer identity                                                                                                       | Tasks 2, 3              | Together they give a target authority to write, and no `/4` plan exists yet to use it | PR-A                                       | `main`; `feat/bi-042-write-to-real-inventree-designation`; `feat(bi-042-write-to-real-inventree): designate a writable InvenTree`              | Fast, PG and process tests for the touched files; zero forbidden sends; migration check; review; CI                                                                                                                        |
| PR-C   | Conformant fake for `/4`                                                                                                                                                                      | Task 4                  | Test-support change reviewable on its own against the recorded behaviour              | PR-A                                       | `main`; `test/bi-042-write-to-real-inventree-fake`; `test(bi-042-write-to-real-inventree): make the fake follow InvenTree 1.5.0`               | Each behaviour cites its source; existing fake tests unchanged; review; CI                                                                                                                                                 |
| PR-D   | `/4` plan, attribution, reply decoding, stock attachments and preparation                                                                                                                     | Task 5                  | One plan version and its executor belong together                                     | PR-B, PR-C                                 | `main`; `feat/bi-042-write-to-real-inventree-effects-4`; `feat(bi-042-write-to-real-inventree): apply effects plan 4 with barcode attribution` | Seeded sequence test; `/1`–`/3` byte stability; PG tests; review; CI                                                                                                                                                       |
| PR-E   | `pnpm dev` mock on `/4`; an earlier-build mock namespace is refused, not migrated                                                                                                             | Task 6                  | Changes how development state starts; reviewed apart from new code                    | PR-D                                       | `main`; `feat/bi-042-write-to-real-inventree-mock-effects-4`; `feat(bi-042-write-to-real-inventree): run the pnpm dev mock on effects plan 4`  | Dev state, refusal and setup tests; `/2`→`/3` cutover tests unchanged; review; CI                                                                                                                                          |
| PR-F   | Writable local profile, readiness contract and UI labels                                                                                                                                      | Task 7                  | One operator-visible switch with its labels                                           | PR-B, PR-D                                 | `main`; `feat/bi-042-write-to-real-inventree-local-target`; `feat(bi-042-write-to-real-inventree): write to the local development InvenTree`   | Launcher, contract and frontend checks; review; CI                                                                                                                                                                         |
| PR-G   | Local qualification evidence and documentation                                                                                                                                                | Task 8                  | Evidence for real-server claims, and docs that describe them                          | PR-E, PR-F                                 | `main`; `docs/bi-042-write-to-real-inventree-qualification`; `docs(bi-042-write-to-real-inventree): qualify writes on the local InvenTree`     | Qualification evidence attached to the PR; doc reference checks; review; CI                                                                                                                                                |
| PR-Z   | Sync the delta specs into the main specs and archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | Task 9                  | It closes the change once its delivered work has merged                               | Every other bundle merged; BI-022 archived | `main`; `docs/bi-042-write-to-real-inventree-archive`; `docs(bi-042-write-to-real-inventree): sync specs and archive`                          | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green |

PR-B and PR-C can proceed in parallel after PR-A.

## 1. Record InvenTree 1.5.0 behaviour

- PR delivery: PR-A.

- Outcome: Recorded reply shapes and status codes from the local stack, for every endpoint `/4` uses. These become test fixtures and cited sources for the fake. The CLI defects the investigation suspected are confirmed or dismissed.

- Scope and approach:
  - A throwaway script under `.temp/` drives a freshly seeded local stack (`tooling/inventree-dev`) with the `intake-writer` and `intake-reader` tokens.
  - It records each request and response for:
    - `GET /api/`, `/api/user/me/` and `/api/user/me/roles/`;
    - stock create (with and without `barcode` and `tags`, with and without `?tags=true`);
    - barcode scan (miss, hit, plugin match), link (free, taken), unlink;
    - `/api/attachment/` with `stockitem`;
    - Part image PATCH and parameter create.
  - It times uploads of 1, 5 and 20 MiB.
  - Trimmed responses are committed as fixtures under `intake-server/tests/fixtures/inventree-1.5.0/`, with secrets and hostnames removed. Timings and the script output go in the PR description.

- Prerequisites: the BI-009 local stack. This writes only to the repository's own disposable InvenTree.

- Acceptance: inputs to D4, D5, D6 and D10, and the role names for D2.

- TDD approach: investigation, so there is no RED step. A fixture test validates each recorded response against the `docs/InvenTree API.yaml` schema and lists each deviation explicitly. The barcode link status is expected to differ.

- Verification: `pnpm test:intake` for the fixture test; a reference check of each fixture's source note.

- Risks and decisions: if a recorded behaviour contradicts the design (for example, the scan reply names no owner kind), update the design and specs before PR-B and note it in `notes.md`.

- [x] 1.1 Start a freshly seeded local stack and confirm its version is 1.5.0 / API 530 from `GET /api/`.

- [x] 1.2 Record every endpoint and case listed above, and commit the trimmed fixtures with a source note each.

- [x] 1.3 Add the fixture validation test against the API yaml and list each deviation (barcode link status, `tags`). The test checks operations and success statuses against the yaml, and pins reply facts case by case; see `notes.md`.

- [x] 1.4 Record whether a barcode scan stores a scan-history row (`/api/barcode/history/`), and how a resent link to the same item is refused. Update D4 if either differs from the design.

- [x] 1.5 Record the writer and reader roles' names and permissions for D2. Update `design.md` if they differ.

- [x] 1.6 Measure upload times and record whether the five-second deadline holds; update the design's upload-deadline risk with the result.

- [x] 1.7 Check the two suspected CLI defects (dotted attachment `model_type` in `backend/src/invimport/execution/stock_evidence.py`, and `received` on order lines) against the recorded behaviour. File a `known-issue` for each one confirmed, per `docs/KNOWN_ISSUES.md`, and list them in the PR body.

- [ ] 1.8 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 2. Designated profile and manifest gating

- PR delivery: PR-B.

- Outcome: The transport and runner accept a `designated-inventree` profile for exactly its designated origin. Every send kind is gated by the capability manifest. Nothing can use this yet, because no `/4` capability exists.

- Scope and approach:
  - `inventory/transport.ts`: rename `requireOwnedMutationTarget` to `requireWritableTarget` with an explicit designated branch (D1); add manifest-driven `effectsAllowed` (D7); make the read-only verifier's `readSupported` accept a designated profile.
  - `execution/effects/effects-capability.ts`: add a `holder` profile kind and the admitted kinds to each manifest.
  - `review/runner/runner-config.ts`: accept designated profiles, refusing with `apply_runner_profile_refused`.
  - `review/selection.service.ts` and `stage-plan.service.ts`: read capability names from manifests.

- Prerequisites: None.

- Acceptance: spec scenarios:
  - "Designated server accepts one write";
  - "Designated profile aimed elsewhere";
  - "Owned-fake capability on a designated profile";
  - "Barcode link before the fourth effects version";
  - "Runner configured for a real server";
  - "Web transport profile".

- TDD approach: RED with transport tests showing a designated profile is refused today, and that a designated profile aimed at another origin, at HTTP or at another port must be refused. GREEN once the branch exists. The existing owned-fake tests must stay green unchanged.

- Verification: `pnpm --filter intake-server test` for transport and runner-config files; `pnpm lint:readability`; typecheck.

- Risks and decisions: keep the protected-loopback grouping rules unchanged for owned profiles.

- [x] 2.1 Baseline: run the transport and runner-config tests and record them green.

- [x] 2.2 RED: add the designated-profile acceptance and refusal cases, and the manifest-gating table cases; confirm they fail for the intended reason.

- [x] 2.3 GREEN: implement the designated branch, the manifest-driven gating and the runner-config acceptance.

- [x] 2.4 Refactor the preparation checks to read capabilities from manifests; rerun the review and preparation tests.

- [x] 2.5 Verify zero sends to protected controlled endpoints in every refusal case.

## 3. Designation, migration and writer identity

- PR delivery: PR-B.

- Outcome: `pnpm apply:designate` checks a server and writer token, then provisions an `inventree-effects/1` deployment, gate and activation. The runner refuses a changed writer identity.

- Scope and approach:
  - Migration (next free number): widen `target.profile`, the deployment capability CHECK and the origin trigger with an HTTPS canonical form for designated deployments (D8 origin part); add `deployment_designation`.
  - `src/operations/designate-main.ts` and a domain module for the checks (D2).
  - Grants in `execution/grants.ts`, or BI-033's matrix if merged.
  - Runner identity read before the first mutation (D9).
  - Contracts for the new error codes.

- Prerequisites: task 2; task 1's role names.

- Acceptance: "Designating a writable InvenTree" (all scenarios), "Designation creates one bound deployment", "Runner write credential".

- TDD approach: RED with PG and process tests for each refusal (missing role, unsupported version, same user, unconfirmed origin, existing designation), and for a crash before `activation.json` that leaves no writable deployment. They fail because no command exists. GREEN when each refusal creates nothing and success creates exactly one bound set.

- Verification:
  - the individual PG and process test files for designation;
  - the migration name check;
  - `pnpm lint:readability`;
  - not the full intake PG or process tiers locally (AGENTS testing rule).

- Risks and decisions: the token file path must never be logged; add a test that asserts error output contains no token.

- [x] 3.1 Baseline: run the deployment and gate tests in `tests/pg`.

- [x] 3.2 RED: add the designation refusal, success, crash-before-activation and identity-change tests against the fake's identity endpoints (identity endpoints from task 4 may be stubbed in a test server until PR-C merges).

- [x] 3.3 GREEN: write the migration, the designation command and module, and the runner identity check.
  - [x] 3.3.1 Migration with the widened CHECKs, the origin trigger and `deployment_designation`, and its grants.
  - [x] 3.3.2 The designation command, ordered as in D2, refusing before any write.
  - [x] 3.3.3 The runner's `GET /api/user/me/` check before the first mutation of a run.

- [x] 3.4 Refactor and verify that no secret reaches logs, readiness or errors.

- [x] 3.5 Update `intake-server/src/execution/ARCHITECTURE.md` (provisioning and designated targets) and `tooling/deployment/README.md` (designation procedure).

- [x] 3.6 PR-B: independent review of the exact head covering tasks 2 and 3, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 4. The fake follows InvenTree 1.5.0 for `/4`

- PR delivery: PR-C.

- Outcome: When provisioned for `owned-fake-effects/4`, the owned fake behaves like the recorded 1.5.0 server for every endpoint `/4` uses, and each behaviour cites its source.

- Scope and approach:
  - `tests/fixtures/inventory-fake.ts`, `effects-fake.ts` and `part-attachment-fake.ts` gain the `/4` behaviour set from D10.
  - New faults: link-lost, scan-unreadable, key-taken, and a list stock reply with two rows.
  - `/1`–`/3` behaviour stays.
  - `tests/support/manual.ts` gains a `/4` provisioning option.
  - A migration adds `owned-fake-effects/4` to the deployment capability CHECK, paired with build `bench-effects/4`; PR-B's migration admits only `inventree-effects/1`.

- Prerequisites: task 1.

- Acceptance: D10. Each modelled behaviour cites a task 1 fixture, the API yaml or upstream source.

- TDD approach: RED with contract tests that replay task 1's recorded requests against the fake in `/4` mode and compare statuses and shapes; they fail on today's fake. GREEN when they match, with documented deviations only where the fixture says so.

- Verification: the fake contract test file; existing fake-dependent tests unchanged.

- Risks and decisions: keep `/4` behaviour behind its provisioning flag so retained tests don't change meaning.

- [x] 4.1 Baseline: run the tests that use the inventory fake.

- [x] 4.2 RED: add the replay contract test against the task 1 fixtures.

- [x] 4.3 GREEN: implement the `/4` behaviour set with a source citation per behaviour, plus the new faults.

- [x] 4.4 Refactor shared fake helpers and verify the `/1`–`/3` tests unchanged.

- [ ] 4.5 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 5. `bench-effects-plan/4` execution

- PR delivery: PR-D.

- Outcome: Preparation encodes `/4` plans for a `/4` deployment. The executor attributes stock by scan, create, link and read-back, decodes real replies, and uploads stock attachments through `/api/attachment/`. Recovery covers every branch in D4.

- Scope and approach:
  - **Plan:** `execution/effects/effects-plan.ts` (`EFFECTS_VERSIONS` `/4`, decoder, `link_stock_barcode` and `stock_attachment` operations); `effects-capability.ts` (`/4` and `inventree-effects/1` manifests).
  - **Executor:** `effects-body.service.ts` (stock create without barcode); a new `effects/stock-attribution.service.ts` for the four steps; `effects-evidence.ts` and `response.ts` (`/4` decoders, D5); `effects-recovery.service.ts` (link resume and verify); attachments via the Part attachment path (D6).
  - **Transport:** the own-key scan read.
  - **Preparation and review:** `review/effects-plan.service.ts` and `stage-plan.service.ts` choose `/4` by deployment, plus preview labels; `review/supported-effect-result.ts` maps the new outcomes.
  - **Contracts:** new codes and preview rows.
  - **Migration:** operation kinds and result codes.
  - **Limits found by task 4 (the `/4` fake follows the recordings, so `/3` shortcuts fail there):**
    - **Parameter model type.** `/3` sends a parameter create and a parameter fill destination with `model_type` "part.part" (`effects-body.service.ts`, the sent-body check in `effects-sent-body.service.ts`, `parameterDestination` in `stage-effects-apply.service.ts`). 1.5.0 was recorded accepting only "part" (`parameter_create.json`) and refuses a dotted attachment model type, and the `/4` fake answers "part.part" with 501. `/4` sends "part" and its sent-body checks expect "part"; the server's reply and reads keep the dotted label. `/3`'s sent bytes and checks stay as they are.
    - **Reply subsets.** The fake's Part image `PATCH` and parameter create and fill replies keep the `/3` subset of fields; the recordings (`part_image_patch.json`, `parameter_create.json`, `sequence_parameter_update.json`) return more. A `/4` decoder that reads a field the fake doesn't return extends the fake from the recording first.
    - **Runner configuration.** `review/runner/runner-config.ts` refuses an owned profile holding `owned-fake-effects/4` (`effectsCapable`); `/4` admits it.
    - **Attachment faults.** Under the 1.5.0 behaviour the fake's own `/api/attachment/` handler answers Part attachments, so the `/3` Part-attachment faults (`part_attachment_wrong_content`, `_redirect`, `_oversized`, `_wrong_parent`, `_malformed`, `_drop`) don't apply. Task 5 adds `/4` faults for wrong downloaded bytes and a redirected download, and their tests, so `/4` keeps the `/3` coverage; `attachment_drop` already covers a lost upload.

- Prerequisites: tasks 2–4.

- Acceptance: the `apply-execution` scenarios listed in the task map, and "Barcode scan of a foreign value".

- TDD approach:
  - RED:

    - PG tests against the `/4` fake for an attributed line, key taken, lost link, unreadable scan, a lost create with no PK, a two-row reply, and a lost stock-attachment upload;
    - a seeded sequence test injecting cancellation, crash, recovery selection and fake faults between the four attribution steps, checking that no line is created twice, no key is linked to two items, and an unknown create blocks later rounds.

    All fail because `/4` doesn't exist.
  - GREEN: implement until they pass. Print the seed and sequence on failure.

- Verification:
  - the touched PG test files and the sequence test;
  - `/1`–`/3` byte-stability tests;
  - contract regeneration;
  - `pnpm lint:readability`;
  - typecheck.

- Risks and decisions: watch `MAX_PLAN_EFFECTS` (100) with the extra link operation per stock line. If real batches approach the limit, record it in `notes.md` and decide before merging.

- [x] 5.1 Baseline: run the supported-effects, stage-effects and record-effects PG tests.

- [x] 5.2 RED: add the attribution, reply and attachment scenario tests, and the seeded sequence test with the event list above. The sequence test also lets a lost link commit late, before or after `resend_link`. Provision `/4` on fresh targets until task 6 generalises the `0065` indexes.

- [x] 5.3 GREEN: implement the plan version, manifests, migration and executor steps.
  - [x] 5.3.1 `/4` plan and decoder with `link_stock_barcode` and `stock_attachment`; parameter creates and fills sent with `model_type` "part", with `/3`'s bytes unchanged.
  - [x] 5.3.2 The four attribution steps with committed intents and witnesses, and their outcomes.
  - [x] 5.3.3 `/4` reply decoders shared by confirmation and verification.
  - [x] 5.3.4 Stock attachments through `/api/attachment/` with byte verification.
  - [x] 5.3.5 Recovery: `resend_link` after a scan showing no owner, a confirming scan after a refused resend, and verify for an unreadable scan.
  - [x] 5.3.6 The other task 4 limits in the scope: extend the fake from the recordings for any reply field a `/4` decoder reads, let the runner configuration admit `owned-fake-effects/4`, and add the wrong-bytes and redirect attachment faults with their tests.

- [x] 5.4 Preparation and review choose `/4` for a `/4` deployment; preview and result labels for the new steps; contracts regenerated.

- [x] 5.5 Refactor and verify `/1`–`/3` behaviour and bytes are unchanged.

- [x] 5.6 Update `intake-server/src/execution/ARCHITECTURE.md` with the `/4` section.

- [ ] 5.7 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 6. Mock on `/4`

- PR delivery: PR-E.

- Outcome: `pnpm dev`'s writable mock runs `owned-fake-effects/4` (`bench-effects-plan/4`), provisioned directly in a new namespace, with the fake answering as InvenTree 1.5.0. A retained mock namespace on an earlier build is refused with a reset to run, not migrated (D8).

- Scope and approach:
  - `src/dev/setup.ts` provisions a new mock namespace with `manualFixture({ fourth: true })` and stores the fake's reader token as the state's `readKey`;
  - `src/dev/state.ts` accepts only a `/4` mock and refuses an `owned-fake-effects/1` or `/3` one with `development_state_earlier_effects_build`; `src/dev/setup-refusal.ts` names the remedy for its database server: `pnpm inventree:dev reset --yes --database-server` for the shared one, or a new `INTAKE_APP_STATE` when `INTAKE_DEV_ADMIN_URL` names another, which the reset never reaches;
  - `src/dev/fake-main.ts` runs the fake's `inventree-1.5.0` behaviour, and the launcher gives the API the reader token;
  - the dev `/1`→`/3` migration (`src/dev/effects-migration.ts`), its verify-only child, its retained-runner bind and its launch gate go, since nothing can reach them now;
  - no cutover to `/4`: the `/2`→`/3` cutover code stays as it is, with no build list and no change to migration `0065`'s indexes;
  - **limit from task 5:** `execution/cutover.service.ts`'s `earlierRunFinding` counts a write offer only as a `none` effect or an untouched attachment, so a `/4` run whose only offer is `resend_link` would not block a switch. No cutover from `/4` exists or is planned here, so nothing reaches it. A later change that switches a target from `/4` must count `resend_link` as a pending write.

- Prerequisites: task 5.

- Acceptance: "Owned fake moves to the fourth version" and "Retained mock namespace on an earlier build"; the existing `/2`→`/3` cutover scenarios still pass.

- TDD approach: RED with a dev state test that refuses `/1` and `/3` and accepts `/4`, a refusal-text test, a setup process test (a new namespace lands on `/4` and its fake answers the reader token as 1.5.0; a retained `/1` or `/3` namespace is refused unchanged) and the launcher's API-environment test. GREEN by moving setup, state, fake and launcher to `/4`.

- Verification: `src/dev/state.test.ts`, `src/dev/setup-refusal.test.ts`, `src/dev/setup.functional.test.ts`, `tooling/tests/dev-stack.test.cjs`, `tests/dev/dev-stack.functional.serial.test.ts` and the cutover and activation test files, each run alone.

- Risks and decisions: Mitch's decision of 2026-12-21 removes backward compatibility for development state; see D8 and `notes.md`.

- [x] 6.1 RED: the dev state, refusal, setup and launcher tests fail on the `/1`→`/3` mock.

- [x] 6.2 GREEN: provision the mock on `/4`, refuse an earlier build with the reset, and remove the dev migration.

- [x] 6.3 Verify a retained `/1` or `/3` mock namespace is refused unchanged, and the `/2`→`/3` cutover tests still pass.

- [x] 6.4 Record what removing the remaining cutover machinery would take in `notes.md`, as a candidate follow-up.

- [ ] 6.5 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 7. Writable local profile, readiness and labels

- PR delivery: PR-F.

- Outcome:
  - `INTAKE_USE_LOCAL_INVENTREE=true` with read-only off designates the local stack and starts a runner.
  - An external writable setting points at the designation command.
  - Readiness, the header, Settings › InvenTree and Changes name where approvals write.

- Scope and approach:
  - **Launcher:** `tooling/dev/settings.cjs`, `stack.cjs` and `tooling/dev.cjs`; `src/dev/state.ts` and `target.ts` (a local writable state carrying runner config); `tooling/inventree-dev` exports the writer token to the runner config only.
  - **Contracts:** `contracts/src/live.ts` readiness (`apply`, `apply_target`) and connection status (`target.writes`); `operations/readiness.ts`.
  - **Frontend:** the header server menu, the Settings › InvenTree row, the Ready to add button and footer, and the Added notes.
  - **Media proxy:** `tooling/inventree-dev` gains a media proxy, following InvenTree's own deployment, that authenticates a request first and then serves `/media/`. Today gunicorn serves no `/media/`, so an attachment download gets 302 to `/web` (design "Risks and open decisions", "Attachment downloads on the local stack"). A recorded test shows that a token download returns the uploaded bytes. The fake's unrecorded download (`attachmentFile` in `tests/fixtures/inventree-1.5.0-fake.ts`, and Part images) is then replaced by a replay of that recorded proxy download, and the fake serves files to the reader token only if the recording shows the proxy does.
  - **Deleted-record 404:** record `GET /api/stock/<pk>/` and `GET /api/part/<pk>/` for a record that doesn't exist. Replace the fake's cited, unrecorded DRF body (`notFound` in `tests/fixtures/inventree-1.5.0-fake.ts`) with the recording, and tighten `recordGone` in `attachments/part-attachment-apply.service.ts` from "any `detail` but the unknown-route one" to the recorded shape.

- Prerequisites: tasks 3, 5.

- Acceptance: "Writable local development InvenTree", "Writes to a real server", "Owned fake target label", "Apply target follows the deployment", "Approvals write to a designated server", "Where approvals write", "Approval names a designated server", "Lost create under the `/4` plan", "Matched stock under the `/4` plan", "Run that names no plan".

- TDD approach: RED with launcher tests (`tooling/tests/dev-settings.test.cjs`, `dev-stack.test.cjs`), contract tests and frontend tests for each label. GREEN once implemented.

- Verification: `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, the tooling tests, and readiness contract tests.

- Risks and decisions: the readiness `apply` literal is a contract change; update the frontend in the same PR.

- [x] 7.1 Baseline: run the launcher, readiness and affected frontend tests.

- [x] 7.2 RED: add the launcher profile cases, readiness values and the four UI label cases.

- [x] 7.3 GREEN: implement the launcher profile, contracts, readiness and UI labels.

- [x] 7.4 Verify the writer token appears only in the runner's private config, never in the API environment, logs or browser bundles.

- [x] 7.5 Update `docs/development.md` (writable local profile, external designation) and `frontend/ARCHITECTURE.md` if labels move.

- [ ] 7.6 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 8. Local qualification and documentation

- PR delivery: PR-G.

- Outcome: Recorded evidence that a `/4` approval applies correctly to the local InvenTree 1.5.0, including a crash-and-recover case, plus documentation of what is and isn't qualified.

- Scope and approach:
  - Precondition: start from wiped development data. With every `pnpm dev` stopped, run `pnpm inventree:dev reset --yes --database-server`, which removes the local InvenTree's data and every intake dev database (Mitch approved wiping both on 2026-12-21), then `pnpm inventree:dev up`, which seeds the new InvenTree, so neither keeps state from before `/4`.
  - Precondition: adopt task 7's media proxy on the local stack. The first `pnpm inventree:dev up` after task 7 recreates `inventree-server` to move port 4320 to `inventree-proxy`, which briefly interrupts every session using the stack, so agree a time with them first. Task 7 ordered the two starts but could not rehearse the adoption: the tooling fixes the Compose project name, the database container name and the volume names, so a second stack would share them with the shared one. Check afterwards that `/api/` answers through the proxy and a token download of an attachment returns its bytes.
  - A scripted run on a freshly seeded local stack through the app:
    - one batch with a new Part, existing-Part stock, a stock image, a Part image and a gaps fill;
    - a second run with the runner killed between create and link, then `verify_effect` and link resume.
  - Read back the records in InvenTree.
  - Confirm that the run covers attachment confirmation (the downloaded bytes against the approved digest) through task 7's media proxy.
  - Attach the evidence (outcome views, InvenTree record screenshots, trimmed journal) to the PR.
  - Update `ARCHITECTURE.md`, `intake-server/ARCHITECTURE.md` and `intake-server/src/execution/ARCHITECTURE.md` so they state that designated writes exist and what was qualified.
  - Decide whether a stock photo held by a lot found changed needs an operator release (design "Risks and open decisions", "A stock photo held by a changed lot"). Today nothing sends it once the lot verifies as changed.
  - Before any external designated write, revisit the priority of #632 (an unknown Part attachment or stage effect can't settle once its Part is deleted). It now applies to `/4` against real servers, where someone else may delete a Part.

- Prerequisites: tasks 6, 7.

- Acceptance: the design's "Local qualification" row.

- TDD approach: not test-first. This is a manual qualification on a real server, whose evidence is the recorded run. Automated coverage comes from tasks 2–7.

- Verification: the evidence on the PR; doc reference and link checks; `pnpm lint:markdown`.

- Risks and decisions: if the run finds a defect, fix it in this PR when small, or reopen the owning task's PR scope, and record it in `notes.md`.

- [ ] 8.1 Wipe the local InvenTree and the intake dev databases, adopt the media proxy on the local stack (preconditions above), then seed the fresh stack and enable the writable local profile.

- [ ] 8.2 Run the first batch and read every record back in InvenTree.

- [ ] 8.3 Run the crash-between-create-and-link case and its recovery; confirm one stock item with one linked key.

- [ ] 8.4 Attach the evidence to the PR in a collapsed section.

- [ ] 8.5 Update the architecture documents, keeping qualified and unqualified behaviour distinct.

- [ ] 8.6 Independent review of the exact head, fixes and re-review until clear; CI green; merge with Mitch's authorization.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: The change's delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: Every other task is complete and every other PR bundle has merged. BI-022 (`bi-022-agent-stage-inputs-outputs`) has synced and archived, because both changes modify "Apply supported capability scope", "Target semantic read allowlist" and "Target effect capability gating", and this change modifies BI-022's "Parameter fills create or update", which exists only in BI-022's delta until then.

- Verification: `pnpm openspec:overlap --change bi-042-write-to-real-inventree`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`. After this pull request has merged into `main`, the change's worktrees and local branches are removed, and only then is the change fully archived.

- [ ] 9.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user how to handle it.

- [ ] 9.2 Rebase the MODIFIED blocks onto the current main specs if BI-022's sync changed them, run `pnpm openspec:overlap --change bi-042-write-to-real-inventree`, then sync the delta specs into the main specs. Edit the `inventory-target-protection` Purpose by hand, since a sync doesn't change it: it must no longer say only owned fakes are writable.

- [ ] 9.3 Record the final open items in `notes.md`, archive the change and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

- For each bundle, record the reviewed commit, check results and merged state in its PR description after they exist.
- Attach evidence to the PR description, in a collapsed section when there are three or more items.
- Update BI-042 in `.openspec.yaml` as evidence changes:

  - In progress when PR-A starts.
  - Done only after PR-G's local qualification is accepted and merged.

  The external first run is not a condition for Done; it is an operation Mitch authorizes separately.
- The deferred limit (cross-tool duplicates between `invimport:` and `bi1:` keys) is listed in each delivery PR body and `notes.md`.
