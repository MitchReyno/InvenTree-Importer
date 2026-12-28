# Implementation and delivery tasks

## Plan context

- Change name: `bi-085-write-to-inventree-1-7` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-042-write-to-real-inventree`](../archive/2026-12-23-bi-042-write-to-real-inventree/proposal.md), [`bi-043-import-parity-with-cli`](../archive/2026-12-29-bi-043-import-parity-with-cli/proposal.md), [`bi-083-sign-in-with-inventree`](../archive/2026-12-25-bi-083-sign-in-with-inventree/proposal.md) and [`bi-084-write-as-signed-in-user`](../bi-084-write-as-signed-in-user/README.md).
- Artifacts: [proposal](proposal.md), [design](design.md) and the [`inventory-target-protection`](specs/inventory-target-protection/spec.md), [`apply-execution`](specs/apply-execution/spec.md) and [`approval-preparation`](specs/approval-preparation/spec.md) deltas.
- Reuse decision: extend BI-042's recordings, fake and executor. No new package.
- Decisions WM-1 to WM-6 are settled in the proposal.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                       | Outcome                                                 | Prerequisites                                              |
| ---- | -------------------------- | ------------------------------------------------------- | ---------------------------------------------------------- |
| 1    | Investigation and fixtures | 1.7.x replies recorded for every request the app sends  | None                                                       |
| 2    | Behaviour                  | The server's version is checked before every dispatch   | 1                                                          |
| 3    | Behaviour                  | `/5` and its fake follow 1.7.x: notes and templates     | 1; BI-043's lost-write recovery (#1434) merged             |
| 4    | Tooling and docs           | The local InvenTree runs 1.7.x, and sign-in works on it | 2 and 3; Mitch's yes to the wipe                           |
| 5    | Sync and archive           | Specs synced and change archived                        | Every other PR merged, and BI-043's task 8 proven on 1.7.x |

## PR delivery map

| Bundle | Outcome and included work                                     | Task/checklist coverage | Why this boundary is sensible                                  | Prerequisites and merge order               | Base, branch and subject                                                                                                                                       | Verification and merge gates                                                                                    |
| ------ | ------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| PR-A   | Recorded 1.7.x fixtures, and the plan corrected to match them | Task 1                  | Evidence only; later PRs depend on what it finds               | None                                        | Base `main`; branch `test/bi-085-write-to-inventree-1-7-recordings`; subject `test(bi-085-write-to-inventree-1-7): record InvenTree 1.7 behaviour`             | Recordings test, review, CI green                                                                               |
| PR-B   | Version rule and check before each dispatch                   | Task 2                  | Closes a gap that exists today, and is useful without the rest | PR-A                                        | Base `main`; branch `feat/bi-085-write-to-inventree-1-7-version-check`; subject `feat(bi-085-write-to-inventree-1-7): check the server version before writing` | Unit, integration and flow tests, review, CI green                                                              |
| PR-C   | Note effect, template issue and the 1.7 fake                  | Task 3                  | One plan version changes once                                  | PR-A; BI-043's lost-write recovery          | Base `main`; branch `feat/bi-085-write-to-inventree-1-7-notes-templates`; subject `feat(bi-085-write-to-inventree-1-7): follow InvenTree 1.7 in plan 5`        | Unit, integration, sequence at deep profile and flow tests, demo recording, review, CI green                    |
| PR-D   | Local InvenTree on 1.7.x, sign-in proven, guides updated      | Task 4                  | Needs a wipe, and turns local writes off until BI-043's task 8 | PR-B and PR-C; just before BI-043's PR-H    | Base `main`; branch `chore/bi-085-write-to-inventree-1-7-local-stack`; subject `chore(bi-085-write-to-inventree-1-7): move the local InvenTree to 1.7`         | Tooling tests, sign-in check, review, CI green, Mitch's yes to the wipe                                         |
| PR-Z   | Sync delta specs into main specs and archive the change       | Task 5                  | Closes the change once all delivered work has merged           | Every other bundle and BI-043's PR-H merged | Base `main`; branch `docs/bi-085-write-to-inventree-1-7-archive`; subject `docs(bi-085-write-to-inventree-1-7): sync specs and archive`                        | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup |

## 1. Record InvenTree 1.7 behaviour

- PR delivery: PR-A.

- Outcome: recorded requests and replies from a running 1.7.x server for every request `/4`, `/5`, the reads and sign-in send, and a list of what differs from the 1.5.0 recordings.

- Scope and approach: run the newest 1.7 release in a separate throwaway Compose project with its own ports and volumes, so the local InvenTree isn't touched. Reuse the cases behind `tests/fixtures/inventree-1.5.0/`. Trim secrets and host names. Commit the recordings beside the 1.5.0 ones, and update `docs/InvenTree API.yaml` to the recorded version.

- Prerequisites: none. Pulling the InvenTree image needs Mitch's yes.

- Acceptance: each row of the proposal's difference table is confirmed or corrected from a recording.

- TDD approach: investigation, so there is no RED step. The recordings test checks each fixture against the API schema and lists every deviation.

- Verification: `pnpm --filter @invimport/intake-server test` for the recordings test; `pnpm lint:markdown`.

- Risks and decisions: a finding that contradicts the design changes the design and specs in this PR.

- [x] 1.1 Start the throwaway 1.7.x server. Record its version, API version, reader, writer and roles.

- [x] 1.2 Record every existing 1.5.0 case again, and list each difference.

- [x] 1.3 Record the new cases by a non-staff writer with the required roles, and the part category roles BI-043 adds to: a note create and read; one with no title; notes with `&`, `<`, `>`, quotes, line breaks, `expression(`, repeated spaces, a real proposed note and the longest text, as sent and as encoded by design V4; a template created by a staff and a non-staff user; lists read by a role missing view; a stock create that still sends `notes`; and a token in the new format.

- [x] 1.4 Record sign-in with `openid g:read`: the user and role reads, and a request outside those scopes.

- [x] 1.5 Check every filter the app's reads send. InvenTree ignores a filter it doesn't know, so compare filtered and unfiltered results.

- [x] 1.6 Record what a server answers while it is being upgraded, to check the design's V2 claim that a run in progress stops.

- [x] 1.7 From 1.7's source and the recordings, check for each effect kind, notes included, that a 400 stored nothing, and what InvenTree changes in a value. BI-043's D11 rests on both.

- [x] 1.8 Correct the proposal, design and specs where the recordings differ, and set the oldest supported patch.

## 2. Check the server's version before every dispatch

- PR delivery: PR-B.

- Outcome: a run on a designated server waits, with nothing sent, while the server's version isn't supported or can't be read.

- Scope and approach: design V1 and V2. `effects-capability.ts`, `server-identity.ts`, `designation.service.ts`, `designate.service.ts`, `dispatch-wait.ts`, the run state contract and the round's wording. Also `redaction/log-redaction.ts` (design V6).

- Prerequisites: task 1.

- Acceptance: "Supported InvenTree versions", and the version scenarios of "Designating a writable InvenTree" and "Runner write credential".

- TDD approach: RED with a runner test that upgrades the server between two dispatches and expects no request but the checks; it fails today because the run is applied.

- Verification: intake unit tests, the runner's integration and functional tests, the designation functional test, and frontend component tests.

- Risks and decisions: none beyond WM-1.

- [x] 2.1 Baseline: run the designation, runner and run-state tests.

- [x] 2.2 RED: add the version table, runner, designation and wording tests.

- [x] 2.3 GREEN: implement the rule, the read, the two waits and what the round says.

- [x] 2.4 Check every reader of `WriterWait` and of the capability's versions, including recovery and cancellation while waiting.

- [x] 2.5 Recognise the 1.7 token format in log redaction, beside the old one, with a RED test first.

- [x] 2.6 Update the execution architecture guide.

## 3. Follow InvenTree 1.7 in plan 5

- PR delivery: PR-C.

- Outcome: `/5` saves stock notes as notes, and blocks a drafted template on a designated server. The `/5` fake answers as 1.7.x.

- Scope and approach: design V3 to V5. The plan, body, steps, evidence and recovery under `execution/effects/`, preparation, Review's and Changes' rows, and the fake.

- Prerequisites: task 1, and BI-043's recovery for refused and lost writes. No deployment may hold a `/5` capability yet; stop and revise the design if one does.

- Acceptance: "Apply stock notes as their own record", "Refused and lost stock notes settle as other creates do", "Stock item notes are created and read back only", "Stock notes InvenTree would change" and "New parameter templates on a designated server".

- TDD approach: RED with a plan whose stock line has notes, run against the 1.7 fake; it fails because the create's notes are ignored. Then a refused note, a lost reply with each operator answer, and the template issue.

- Verification: effects unit and integration tests, the `/5` seeded sequence test (at `TEST_PROFILE=deep` before the PR is ready), the parity test, and the `apply-cancel-recover` and `approval-prepare` flow tests.

- Risks and decisions: WM-3. The change alters what Changes shows, so the PR has a demo recording.

- [x] 3.1 Baseline: run the `/5` and preparation tests.

- [x] 3.2 RED: add the encoding, note, refusal, operator answer, deleted item, template and parity tests. Extend the sequence test with the note create, a refusal, a lost reply and each answer.

- [x] 3.3 GREEN: move the `/5` fake to the 1.7 recordings, then make `renderStockNotes` plain without losing Examine as a source (design V4), and add the operation kind's migration, the note effect with its entries in BI-043's D11 records, and the template issue.

- [x] 3.4 Name 1.7 in the `/5` manifests, and check that no retained approval holds the old ones.

- [x] 3.5 Check every reader of a stock line's notes: the plan, preview, digest, limits, Changes and recovery.

- [x] 3.6 Agree with BI-043 which change's delta updates "Apply supported capability scope", which names only the writer's identity read as sent before a refusal, and "Apply refused writes", which names InvenTree 1.5.0. BI-043's design also still says notes are Markdown.

- [x] 3.7 Update the effects guide.

## 4. Move the local InvenTree to 1.7

- PR delivery: PR-D.

- Outcome: `pnpm inventree:dev up` runs the recorded 1.7 release, seeded, and sign-in works on it. The guides say which versions are supported and why.

- Scope and approach: design V6. `tooling/inventree-dev/` and its tests, `intake-server/src/dev/local-inventree.ts`, the matching pattern in `backend/`, `docs/development.md`, `docs/sign-in.md` and `tooling/deployment/release.md`. Which capability designation offers stays with BI-043's PR-H.

- Prerequisites: tasks 2 and 3. BI-043's PR-H is ready to follow. Mitch's yes to wiping the local InvenTree and the intake development databases, asked at the time with what they hold.

- Acceptance: a fresh stack is seeded, the reader and writer tokens work, and the sign-in check passes with a request outside its scopes refused.

- TDD approach: RED with the pinned image's tests and a bootstrap test for the new token format.

- Verification: `pnpm test:tooling`, `pnpm lint:backend`, the sign-in check against the running stack, and `pnpm lint:markdown`.

- Risks and decisions: WM-5. From this merge until BI-043's PR-H, a writable local InvenTree refuses to start.

- [x] 4.1 RED: add the image, token format and bootstrap tests, including that a second `up` keeps its tokens.

- [x] 4.2 GREEN: move the image, token handling, seed and proxy, and make the writer non-staff.

- [ ] 4.3 Ask Mitch, listing what the wipe deletes. Then reset the stack and seed it.

- [ ] 4.4 Change the sign-in check to expect no roles for a deactivated user, not a 500. Run it, and sign in through the app once. Correct the `access-identity` scenario "InvenTree answers with an error", which gives a deactivated owner as the example of a 500.

- [x] 4.5 Update the guides, including which token `invimport` uses to create templates. Keep the warning that a real server can't be written to yet, naming what is still missing (WM-6).

- [x] 4.6 Update BI-043's task 8 to prove `/5` on the new version. It adds notes and a run held back by an unsupported version, and replaces creating a template with showing that one is blocked.

## 5. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged. BI-043's task 8 has shown approved runs writing to 1.7.x, which is this change's acceptance evidence.

- Verification: `pnpm openspec:overlap --change bi-085-write-to-inventree-1-7`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 5.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 5.2 Run `pnpm openspec:overlap --change bi-085-write-to-inventree-1-7`, then sync the delta specs into the main specs.

- [ ] 5.3 Record final open items in `notes.md`, archive the change and repair active links to its new path. Update BI-084, which owns 1.7 support until this change is delivered.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
