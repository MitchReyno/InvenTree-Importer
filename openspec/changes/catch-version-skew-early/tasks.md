# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Reuse recommendation: extend the existing greeting, contracts and tool transaction; no new dependency.
- Specs: [shared-vm-execution](specs/shared-vm-execution/spec.md) and [processing-agent-sessions](specs/processing-agent-sessions/spec.md) deltas. The client-level test has no delta; the optional `/6` slice adds one once the user chooses an option.
- Change name: `catch-version-skew-early`. Every branch and commit/PR subject includes it.
- Linked item: BI-034 in `docs/PLANNED_FUNCTIONALITY.md`; the [technical debt register](../../../docs/tech-debt.md#5-version-skew-between-components-fails-late)'s item 5 links here.
- Read before any code or review: `AGENTS.md`, `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `intake-server/TESTING.md`, `intake-server/ARCHITECTURE.md` and `intake-server/src/agents/ARCHITECTURE.md`; for the failure text, `frontend/CODE_GUIDELINES.md` and `frontend/ARCHITECTURE.md`.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its work, staging the `tasks.md` update in the same commit. Keep incomplete actions and parents with unfinished subtasks unchecked. Review, publication, CI and merge actions stay pending until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Client-level ledger | Test-only guard | None | Design "The client level is tied to a ledger of write contracts" |
| 2. Characterize the late guest failure | Characterization | None | Pins today's behaviour for task 6 |
| 3. Characterize write replays | Characterization | None | Pins today's behaviour for tasks 7 and 8 |
| 4. Greeting module and capability map | Behaviour (additive) | None | "Turn greetings carry a capability map"; "The coordinator reads turn greetings through one parser" |
| 5. Manifest revision and its ledger | Behaviour (additive) | Task 4 | "Guests advertise the manifest revision they accept" |
| 6. Refuse at claim with `agent_vm_outdated` | Behaviour | Tasks 2, 4, 5 | "A manifest the guest can't read is refused before dispatch"; "An outdated agent VM is its own failure" |
| 7. `outcome_uncertain` for lost commit acknowledgements | Behaviour | Task 3 | "A lost commit acknowledgement is reported as uncertain" |
| 8. Operation IDs and the operation ledger | Behaviour and migration | Tasks 3, 7 | "Agent writes can be retried with an operation ID"; "A reused operation ID must match its operation" |
| 9. The synthetic lead passes operation IDs | Behaviour | Task 8 | "Retry from a later attempt of the same lineage" |
| 10. `/6` proposal currentness (optional) | Behaviour | The user's choice of option | Design "`/6` proposal currentness options" |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | A contracts test fails when a write operation's contract changes without a new client level | Task 1 | Test-only and independent; it must exist before BI-028's first real bump | None. Land before or with BI-028 PR-B2 | `interactive-app`, `test/catch-version-skew-early-client-level`, `test(catch-version-skew-early): tie the client level to the write contracts` | `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; negative control on the PR; independent review; CI |
| PR-B | Today's late guest failure and duplicate write replays, pinned by tests | Tasks 2, 3 | Characterization before behaviour changes, so reviewers of PR-C2, PR-D1 and PR-D2 see each assertion flip | None. Merges before PR-C2, PR-D1 and PR-D2 | `interactive-app`, `test/catch-version-skew-early-characterize`, `test(catch-version-skew-early): pin late manifest and replay failures` | `pnpm test:intake`, `pnpm db:intake test` run locally and recorded (CI skips PG); review; CI |
| PR-C1 | The turn greeting carries a capability map read through one parser; guests advertise manifest revision 2; the revision ledger test | Tasks 4, 5 | Additive and safe alone: nothing is refused yet, older coordinators ignore the map | None for the code; BI-029 coordination as task 4 describes. Before BI-022 PR-G2 if possible | `interactive-app`, `feat/catch-version-skew-early-greeting`, `feat(catch-version-skew-early): advertise guest capabilities and manifest revision` | `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`, lint and format; `pnpm db:intake test:process` for the shared-VM process tests; review; CI |
| PR-C2 | A turn whose manifest the guest can't read fails with `agent_vm_outdated` before dispatch; deployment guide and architecture updated | Task 6 | The one behaviour change for guests, with its failure code and docs | After PR-B and PR-C1. Coordinate with BI-032 and BI-031 | `interactive-app`, `feat/catch-version-skew-early-claim-check`, `feat(catch-version-skew-early): refuse manifests a guest can't read before dispatch` | As PR-C1 plus `pnpm test:frontend`, `pnpm lint:frontend`, `pnpm build`; optional real-VM greeting check; review; CI |
| PR-D1 | Write tools answer `outcome_uncertain` when a commit's acknowledgement is lost | Task 7 | Small and honest on its own, and the basis for the operation ID's retry advice | After PR-B | `interactive-app`, `fix/catch-version-skew-early-uncertain-writes`, `fix(catch-version-skew-early): report lost commit acknowledgements as uncertain` | `pnpm test:intake`, `pnpm db:intake test` recorded; review; CI |
| PR-D2 | Operation IDs on four write tools with the ledger migration; the synthetic lead passes them | Tasks 8, 9 | One storage decision and its first caller, reviewed together | After PR-D1. Migration number chosen when written; grants per BI-033's state; coordinate the lead with BI-031 | `interactive-app`, `feat/catch-version-skew-early-operation-ids`, `feat(catch-version-skew-early): deduplicate retried agent writes by operation ID` | `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test`, `pnpm db:intake test:process` recorded; review; CI |
| PR-E | `/6` proposal currentness, by the option the user chooses | Task 10 | Optional and independent; may never be built | The user's decision; meaningful mainly before BI-022 PR-G2 | `interactive-app`, `feat/catch-version-skew-early-v6-currentness`, `feat(catch-version-skew-early): check /6 proposal sources at publish` | As PR-D1, plus the spec delta added with it; review; CI |

PR-A, PR-B and PR-C1 can proceed in parallel. The longest chain is PR-B → PR-D1 → PR-D2; PR-C2 needs PR-B and PR-C1.

## 1. Client-level ledger

- PR delivery: PR-A.
- Outcome: a contracts test that fails when a browser write operation's contract changes without `CLIENT_LEVEL` moving, with a ledger at the current level.
- Scope and approach: `contracts/tests/client-level.test.ts` and `contracts/tests/fixtures/client-write-levels.json`, as the design describes. Canonicalize with sorted keys and resolved `$ref`s. Keep `CLIENT_LEVEL`, `CLIENT_LEVEL_HEADER` and `UPDATE_REQUIRED_HEADER` unchanged; add a line to the `CLIENT_LEVEL` comment naming the ledger.
- Prerequisites: None. The user's answer on success responses (design, decision 2); if it is pending when the PR starts, cover requests only and record that in `notes.md`.
- Acceptance: the digest matches the ledger at level 2; a changed write request schema fails with a message naming the fix; equal digests at two levels pass.
- TDD approach: write the test against an empty ledger and see it fail with the computed digest; record the digest; then a negative control that edits one request schema in a temporary copy of the document and fails.
- Verification: `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`.
- Risks and decisions: digests may change on a TypeBox upgrade that reorders output; the test's message explains that such a change also needs a bump or an explained equal-meaning entry.

- [ ] 1.1 Confirm which operations the generated document marks non-GET, and how `generate.cjs` emits parameters, request bodies and success responses.
- [ ] 1.2 RED: add the test with an empty ledger and record the expected failure.
- [ ] 1.3 GREEN: add the canonical digest and the level 2 ledger entry.
- [ ] 1.4 Run the negative control on a temporary copy, never the tracked document, and record the result for the PR.
- [ ] 1.5 Run the checks above and record results.

## 2. Characterize the late guest failure

- PR delivery: PR-B.
- Outcome: a fast-tier test that pins today's failure: a guest that greets with flat fields only, standing in for an older image, refuses a manifest with `stage_instructions` after the coordinator has recorded and sent the command, and the turn ends on the reap-pending path.
- Scope and approach: `intake-server/tests/` beside `shared-vm-turn-capacity.test.ts`, using `startSessionBridge` with paired test certificates and a fake guest whose validation mimics an image from before #296 (it refuses `stage_instructions`). Assert `recordChild` was called and the error is `ResearchReapPendingError`.
- Prerequisites: None.
- Acceptance: pins the "before" for the spec scenario "An older guest with the same input identifier".
- TDD approach: characterization; the test passes against today's code, and task 6 changes its expectation.
- Verification: `pnpm test:intake`.
- Risks and decisions: the fake guest is a stand-in; it proves the coordinator's ordering, not a real old image's behaviour.

- [ ] 2.1 Build the fake old guest from the existing fast-tier fakes; no new helper if one fits.
- [ ] 2.2 Pin the recorded command and the reap-pending outcome; a nearby control with a plain `/6` manifest that completes.
- [ ] 2.3 Run `pnpm test:intake` and record the result.

## 3. Characterize write replays

- PR delivery: PR-B.
- Outcome: PG-tier tests that pin today's behaviour after a lost commit acknowledgement: `record_observation` answers `tool_failed` saying nothing changed while the observation exists, and a replay creates a second observation; `propose` likewise creates a second proposal; `propose_lot` replay answers `stale`.
- Scope and approach: `intake-server/tests/pg/`, using `tests/fixtures/commit-ack-proxy.ts` as `pg/session-photo-views.test.ts` does, and the session tool fixtures in `tests/support/sessions.ts`.
- Prerequisites: None.
- Acceptance: pins the "before" for "Retry after a lost acknowledgement" and "Commit acknowledgement lost".
- TDD approach: characterization; tasks 7 and 8 change the expectations.
- Verification: `pnpm db:intake test`, recorded in the PR (CI skips the PG tier).
- Risks and decisions: None.

- [ ] 3.1 Pin `record_observation`'s answer and the duplicate on replay, counting rows independently.
- [ ] 3.2 Pin `propose`'s duplicate on replay.
- [ ] 3.3 Pin `propose_lot`'s `stale` on replay, which stays after this change.
- [ ] 3.4 Run the PG tier and record the result.

## 4. Greeting module and capability map

- PR delivery: PR-C1.
- Outcome: `agents/shared-vm/greeting.ts` builds the turn greeting in the guest (`turnGreeting`) and parses it in the coordinator (`parseTurnGreeting`) into a typed `TurnGreeting`; the greeting carries `capabilities`; admission reads only the parsed value, with the existing refusals in their existing order.
- Scope and approach: `greeting.ts` (new), `guest-turn.ts`, `coordinator.ts` admission. Status and catalogue greetings untouched. BI-029: if its flat `raw_output` has merged, move it into the map and read the flat field as a legacy alias; otherwise leave `raw_output` for BI-029 to register.
- Prerequisites: None.
- Acceptance: spec "Turn greetings carry a capability map" and "The coordinator reads turn greetings through one parser", all scenarios.
- TDD approach: RED with parser tests for a flat-only greeting, an unknown name, each malformed map and a round trip, plus a bridge test that a malformed map is refused at admission; GREEN by adding the module and moving admission onto it.
- Verification: `pnpm test:intake`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; `pnpm db:intake test:process` for the shared-VM process tests that greet.
- Risks and decisions: BI-031 may restructure admission; rebase onto whichever lands first.

- [ ] 4.1 Confirm the greeting's fields and every place that reads them, including the test fakes.
- [ ] 4.2 RED: parser and admission tests.
- [ ] 4.3 GREEN: the module, the guest's use of `turnGreeting` and admission on `parseTurnGreeting`.
  - [ ] 4.3.1 Keep the flat fields byte-for-byte; check the existing two-key status and catalogue tests still pass unchanged.
  - [ ] 4.3.2 Apply the BI-029 branch of the approach that matches what has merged.
- [ ] 4.4 Update `intake-server/src/agents/ARCHITECTURE.md` for the greeting.
- [ ] 4.5 Run the checks above and record results.

## 5. Manifest revision and its ledger

- PR delivery: PR-C1.
- Outcome: `contracts/src/guest-manifest.ts` with `GUEST_MANIFEST_REVISION = 2`, `GUEST_MANIFEST_SCHEMAS` and `requiredManifestRevision`; the guest validates against the schema list and advertises `capabilities.manifest`; the ledger test.
- Scope and approach: as the design's "A manifest revision with a ledger". The ledger lives in `contracts/tests/fixtures/guest-manifest-revisions.json`, starting at revision 2 with its rule (`agent.effort` or `stage_instructions`).
- Prerequisites: Task 4.
- Acceptance: spec "Guests advertise the manifest revision they accept"; `requiredManifestRevision` gives a `/7` manifest a revision above the guest's; the ledger test fails on an added optional field.
- TDD approach: RED with table tests of required revisions and the ledger test against an empty ledger; GREEN with the module; negative control adding an optional field to a temporary schema copy.
- Verification: `pnpm --filter @invimport/contracts test`, `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`.
- Risks and decisions: BI-022 PR-G2 adds revision 3; if it merges first, this task records whatever revision its guest needs, and the `/7` rule with it.

- [ ] 5.1 Confirm every optional field of `ProcessingInputV6` and when it was added, against the table in the design.
- [ ] 5.2 RED: required-revision tests and the ledger test.
- [ ] 5.3 GREEN: the module, the guest's validation through the list, and the advertised revision.
- [ ] 5.4 Run the negative control on a temporary copy and record it for the PR.
- [ ] 5.5 Run the checks above and record results.

## 6. Refuse at claim with `agent_vm_outdated`

- PR delivery: PR-C2.
- Outcome: the coordinator refuses a turn whose manifest needs a higher revision than its route's guests advertise, before recording or sending anything, with `agent_vm_outdated`; probes skip guests that can't read the recorded command; the failure code, texts and docs.
- Scope and approach: `coordinator.ts` (`runTurn`, `turnConnection`, `probeConnections`, the per-route revision), `contracts/src/session-failures.ts` and `session-failure-text.ts`, `agents/failure-model.ts`, regenerated contracts, `tooling/deployment/README.md` (replace the two per-field paragraphs with the revision rule), `agents/ARCHITECTURE.md`. Log `vm_manifest_outdated` with the route key and both revisions.
- Prerequisites: Tasks 2, 4 and 5. BI-032's category table if merged.
- Acceptance: spec "A manifest the guest can't read is refused before dispatch" (all scenarios) and "An outdated agent VM is its own failure".
- TDD approach: flip task 2's characterization to expect `agent_vm_outdated` with `recordChild` never called and the connection still idle (RED); add the current-guest, late-greeting and probe cases; GREEN by implementing the check.
- Verification: `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`, lint and format; `pnpm test:frontend`, `pnpm lint:frontend` and `pnpm build` for the failure text; `pnpm db:intake test:process` for shared-VM process tests. Optional, with Mitch's go-ahead: one real-VM turn after an image refresh showing the advertised revision, as PR evidence.
- Risks and decisions: deployed images read as revision 1 until refreshed; the README and PR say so.

- [ ] 6.1 Confirm the pre-dispatch failure handling releases the slot for a `NativeSessionError` thrown before `recordChild`.
- [ ] 6.2 RED: flip the characterization test and add the new cases.
  - [ ] 6.2.1 A no-map guest and a step-instruction turn: refused, nothing recorded, connection reusable by a plain `/6` turn.
  - [ ] 6.2.2 A `manifest: 2` guest runs the same turn.
  - [ ] 6.2.3 A route whose first guest greets during the wait.
  - [ ] 6.2.4 A probe for a recorded revision-2 command with only revision-1 guests.
- [ ] 6.3 GREEN: the claim check, the per-route revision, probe selection and the failure code.
- [ ] 6.4 Failure text in contracts and its frontend rendering test.
- [ ] 6.5 Update the deployment guide and the agents architecture.
- [ ] 6.6 Run the checks above and record results.

## 7. `outcome_uncertain` for lost commit acknowledgements

- PR delivery: PR-D1.
- Outcome: every write tool answers `outcome_uncertain` when its transaction's work finished and the commit then failed or went unacknowledged; earlier failures still answer `tool_failed`.
- Scope and approach: `withSession` and `withLeadSession` in `agents/tools/handlers.ts`, following `finishEvidenceFetch`. The message refers to the operation ID, which task 8 adds; until then it says to re-read before retrying.
- Prerequisites: Task 3.
- Acceptance: spec "A lost commit acknowledgement is reported as uncertain".
- TDD approach: flip task 3's answer assertions (RED), then implement (GREEN); keep the duplicate-row assertions for task 8.
- Verification: `pnpm test:intake`, `pnpm db:intake test` recorded.
- Risks and decisions: None.

- [ ] 7.1 RED: expect `outcome_uncertain` from `record_observation` and `propose` after a lost acknowledgement, and `tool_failed` for a failure before the work.
- [ ] 7.2 GREEN: classify the commit failure in both wrappers.
- [ ] 7.3 Run the checks above and record results.

## 8. Operation IDs and the operation ledger

- PR delivery: PR-D2.
- Outcome: `operation_id` on `record_observation`, `propose`, `propose_images` and `ask`; `agent_tool_operation` stores each accepted operation with its effect; replays return the first result; mismatches answer `operation_conflict`.
- Scope and approach: argument schemas in contracts with the field's description, `operation_conflict` in the tool error list, a migration with the next free number, grants for the coordinator runner and Examine writer roles (through BI-033's matrix if merged), the lookup and insert in the two wrappers, `outcome_uncertain`'s message, and `agents/ARCHITECTURE.md`. Key by the capability's own lineage, before a lot group picks its lot.
- Prerequisites: Tasks 3 and 7.
- Acceptance: spec "Agent writes can be retried with an operation ID" and "A reused operation ID must match its operation", all scenarios.
- TDD approach: flip task 3's duplicate assertions to one row and a replayed result (RED); add conflict, refusal-reuse, lot-group and cross-attempt cases; GREEN with the ledger.
- Verification: `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test` and `pnpm db:intake test:process` recorded; the migration name test.
- Risks and decisions: confirm with a test which lineage a lot group's call is keyed by.

- [ ] 8.1 Confirm the principal fields available before and after `principalForLot`, and the grants each role holds.
- [ ] 8.2 RED: replay, conflict, refused-then-reused, lot group and replacement-attempt cases.
- [ ] 8.3 GREEN: schemas, migration, grants, lookup and insert.
- [ ] 8.4 Update the architecture and the tool description text; regenerate contracts.
- [ ] 8.5 Run the checks above and record results.

## 9. The synthetic lead passes operation IDs

- PR delivery: PR-D2.
- Outcome: the synthetic lead writes each planned write's operation ID into its checkpoint before the call and reuses it until the call is confirmed, so a replacement attempt after a lost acknowledgement records nothing twice.
- Scope and approach: `agents/session/synthetic-lead.ts` and its checkpoint, using the existing write-then-rename. Record the closed open item in this change's `notes.md` when implemented.
- Prerequisites: Task 8.
- Acceptance: spec scenario "Retry from a later attempt of the same lineage".
- TDD approach: RED with a lost acknowledgement on `record_observation` followed by a replacement attempt that today records a second observation; GREEN with the checkpointed ID.
- Verification: `pnpm test:intake`, `pnpm db:intake test` recorded.
- Risks and decisions: BI-031 rewrites the lead as a state machine; rebase onto whichever lands first.

- [ ] 9.1 RED: the replacement-attempt case.
- [ ] 9.2 GREEN: checkpointed operation IDs for `record_observation` and the lot publications.
- [ ] 9.3 Run the checks above and record results.

## 10. `/6` proposal currentness (optional)

- PR delivery: PR-E.
- Outcome: the option the user chooses from the design's table. Nothing is built for option A.
- Scope and approach: option B extends `requireCurrentReliance` to `/6` with `/6` wording; option C stores the proposal, marks it stale with `source_superseded` in the same transaction and sends the usual revision notice. Either adds a `processing-agent-sessions` delta in this PR.
- Prerequisites: the user's decision, made with BI-022 PR-G2's timing in view.
- Acceptance: defined with the delta when the option is chosen.
- TDD approach: RED with a `/6` proposal relying on a replaced note, a changed observation, a moved observation set and a stale proposal, each accepted as current today; GREEN with the chosen option.
- Verification: `pnpm test:intake`, `pnpm db:intake test` recorded.
- Risks and decisions: option C needs the stale marker and notice to work for a proposal marked in its own transaction; confirm before choosing it.

- [ ] 10.1 Record the user's choice in `notes.md`; stop here for option A.
- [ ] 10.2 Add the spec delta for the chosen option.
- [ ] 10.3 RED: the four reliance cases on a `/6` session.
- [ ] 10.4 GREEN: implement the chosen option.
- [ ] 10.5 Run the checks above and record results.

## Delivery evidence and lifecycle follow-up

- [ ] PR-A to PR-D2: each implemented, reviewed independently at its exact head until a round finds nothing new, published with local PG and process results in the description (CI skips those tiers), CI green, and merged when authorized, in the order the map allows.
- [ ] PR-E: built only if the user chooses option B or C; otherwise recorded as not needed in `notes.md`.
- [ ] Update BI-034's status in `docs/PLANNED_FUNCTIONALITY.md` and item 5's status in `docs/tech-debt.md` as PRs merge; Done only after the required PRs have merged.
- [ ] Run `pnpm openspec:overlap --change catch-version-skew-early` before syncing or archiving, and sync or archive only when authorized.
