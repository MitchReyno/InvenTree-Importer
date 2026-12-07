# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Reuse recommendation: extend the existing greeting, contracts, CI and tool wrappers; no new dependency and no migration.
- Specs: [shared-vm-execution](specs/shared-vm-execution/spec.md) and [processing-agent-sessions](specs/processing-agent-sessions/spec.md) deltas. The client-level test has no delta; the optional `/6` slice adds one once the user chooses an option.
- Change name: `catch-version-skew-early`. Every branch and commit/PR subject includes it.
- Linked item: BI-034 in `docs/PLANNED_FUNCTIONALITY.md`; the [technical debt register](../../../docs/tech-debt.md#5-version-skew-between-components-fails-late)'s item 5 links here. Operation IDs are a follow-up in the register's other findings, not part of this change.
- Read before any code or review: `AGENTS.md`, `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `intake-server/TESTING.md`, `intake-server/ARCHITECTURE.md` and `intake-server/src/agents/ARCHITECTURE.md`; for the failure text, `frontend/CODE_GUIDELINES.md` and `frontend/ARCHITECTURE.md`.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its work, staging the `tasks.md` update in the same commit. Keep incomplete actions and parents with unfinished subtasks unchecked. Review, publication, CI and merge actions stay pending until they happen.

## Task map and dependencies

| Task | Type | Prerequisites | Acceptance |
| --- | --- | --- | --- |
| 1. Client-level ledger and ledger history check | Test and CI guard | None | Design "The client level is tied to a ledger of effective write contracts" |
| 2. Characterize the late guest failure | Characterization | None | Pins today's behaviour for task 6 |
| 3. Characterize write outcomes | Characterization | None | Pins today's behaviour for task 7 |
| 4. Greeting module and capability map | Behaviour (additive) | None | "Turn greetings carry a capability map"; "The coordinator reads turn greetings through one parser" |
| 5. Cumulative manifest revision, frozen schemas and corpus | Behaviour (additive) | Tasks 1 (history check), 4 | "Guests advertise a cumulative manifest revision" |
| 6. Claim a compatible guest; `agent_vm_outdated` | Behaviour | Tasks 2, 4, 5 | "A manifest schema no revision reads is refused as invalid input"; "A manifest the guest can't read is refused before dispatch"; "Probes keep reaching guests that can answer them"; "An outdated agent VM is its own failure"; modified "Relays start guests only on demand" and "A turn without a free VM connection goes back to the queue" |
| 7. Outcome classification and the lead's reconciliation | Behaviour | Tasks 3, 4, 6 | "Write tools report what is known about their outcome"; "Only capable sessions receive uncertain outcomes"; "Synthetic lead turns claim only guests that handle uncertain outcomes"; "The synthetic lead reconciles uncertain writes" |
| 8. `/6` proposal currentness (optional) | Behaviour | The user's choice of option | Design "`/6` proposal currentness options" |

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | A contracts test fails when a write operation's effective contract changes without a new client level; CI refuses edits to earlier ledger entries | Task 1 | Test and CI only, independent; it must exist before BI-028's first real bump | None. Land before or with BI-028 PR-B2 | `interactive-app`, `test/catch-version-skew-early-client-level`, `test(catch-version-skew-early): tie the client level to the write contracts` | `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; negative controls on the PR; independent review; CI |
| PR-B | Today's late guest failure and write answers, pinned by tests | Tasks 2, 3 | Characterization before behaviour changes, so reviewers of PR-C2 and PR-D see each assertion flip | None. Merges before PR-C2 and PR-D | `interactive-app`, `test/catch-version-skew-early-characterize`, `test(catch-version-skew-early): pin late manifest failures and write answers` | `pnpm test:intake`, `pnpm db:intake test` run locally and recorded (CI skips PG); review; CI |
| PR-C1 | The turn greeting carries a capability map read through one parser; guests advertise cumulative manifest revision 2; the corpus and frozen revision schemas | Tasks 4, 5 | Additive and safe alone: nothing is refused yet, older coordinators ignore the map | After PR-A (its history check covers the new ledger). BI-029 coordination as task 4 describes. Before BI-022 PR-G2 if possible | `interactive-app`, `feat/catch-version-skew-early-greeting`, `feat(catch-version-skew-early): advertise guest capabilities and manifest revision` | `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`, lint and format; `pnpm db:intake test:process` for the shared-VM process tests; review; CI |
| PR-C2 | The coordinator claims only a compatible guest and reports `agent_vm_outdated` from current evidence; deployment guide and architecture updated | Task 6 | The one behaviour change for guests, with its failure code and docs | After PR-B and PR-C1. Coordinate with BI-032 and BI-031 | `interactive-app`, `feat/catch-version-skew-early-claim-check`, `feat(catch-version-skew-early): claim only guests that can read the manifest` | As PR-C1 plus `pnpm test:frontend`, `pnpm lint:frontend`, `pnpm build`; optional real-VM greeting check; review; CI |
| PR-D | Write tools distinguish known rollback, unknown commit and known commit; the synthetic lead reconciles uncertain writes | Task 7 | The answer and its first caller's handling must ship together, or uncertain observations are checkpointed as unrecorded | After PR-B and PR-C1 (the parsed `uncertain_outcomes` capability), and PR-C2 (the compatible claim it extends). Coordinate the lead with BI-031 | `interactive-app`, `fix/catch-version-skew-early-write-outcomes`, `fix(catch-version-skew-early): report what is known about a write's outcome` | `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test` recorded; review; CI |
| PR-E | `/6` proposal currentness, by the option the user chooses | Task 8 | Optional and independent; may never be built | The user's decision; meaningful mainly before BI-022 PR-G2 | `interactive-app`, `feat/catch-version-skew-early-v6-currentness`, `feat(catch-version-skew-early): check /6 proposal sources at publish` | As PR-D, plus the spec delta added with it; review; CI |

PR-A and PR-B can proceed in parallel. PR-C1 follows PR-A; PR-C2 needs PR-B and PR-C1; PR-D needs PR-B, PR-C1 and PR-C2.

## 1. Client-level ledger and ledger history check

- PR delivery: PR-A.
- Outcome: a contracts test that fails when a browser write operation's effective contract changes without `CLIENT_LEVEL` moving, with a ledger at the current level; a CI step that refuses a PR which edits or removes an earlier entry of any ledger.
- Scope and approach: `contracts/tests/client-level.test.ts`, `contracts/tests/fixtures/client-write-levels.json`, `tooling/ci/check-ledgers.cjs` and its test, and a step in the contracts job of `.github/workflows/test.yml` on pull requests. The projection covers path-item and operation parameters merged, `requestBody.required`, each media entry's schema and `x-intake-*` constraints, as the design lists, and strips annotations only at schema-keyword positions, never inside `properties` maps. The history script takes a list of ledger paths, checked as unchanged prefixes, and corpus directories, checked by comparing each base file's blob with the head's at the same path; task 5 adds its own. Keep `CLIENT_LEVEL`, `CLIENT_LEVEL_HEADER` and `UPDATE_REQUIRED_HEADER` unchanged; add a line to the `CLIENT_LEVEL` comment naming the ledger.
- Prerequisites: None. The user's answer on success responses (design, decision 2); if it is pending when the PR starts, cover requests only and record that in `notes.md`.
- Acceptance: the digest matches the ledger at level 2; each negative control fails with a message naming the fix; equal digests at two levels pass; the history script passes an appended entry and fails an edited entry, a corpus file edited at the same path and a removed corpus file.
- TDD approach: write the test against an empty ledger and see it fail with the computed digest; record it; then negative controls on temporary copies of the document; then script tests on temporary ledger pairs.
- Verification: `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; the CI step's first run on the PR.
- Risks and decisions: the history check compares with the base as fetched at the start of the run, so two PRs appending the same level both pass until one merges; a TypeBox upgrade that reorders output changes digests, which then needs a bump.

- [ ] 1.1 Confirm which operations are non-GET, and how `generate.cjs` emits path-item parameters, operation parameters, request bodies, media constraints and success responses.
- [ ] 1.2 RED: add the test with an empty ledger and record the expected failure.
- [ ] 1.3 GREEN: the projection, the canonical digest and the level 2 entry.
- [ ] 1.4 Negative controls on temporary copies, never the tracked document; record each for the PR.
  - [ ] 1.4.1 A changed request schema.
  - [ ] 1.4.2 A changed path-item parameter.
  - [ ] 1.4.3 A flipped `requestBody.required`.
  - [ ] 1.4.4 A changed `x-intake-max-bytes`.
  - [ ] 1.4.5 A changed constraint on a `properties.title` or `properties.description` field, which annotation stripping must not hide.
- [ ] 1.5 The history script, its tests and the CI step.
- [ ] 1.6 Run the checks above and record results.

## 2. Characterize the late guest failure

- PR delivery: PR-B.
- Outcome: a fast-tier test that pins today's failure: a guest that greets with flat fields only, standing in for an older image, refuses a manifest with `stage_instructions` after the coordinator has recorded and sent the command, and the turn ends on the reap-pending path.
- Scope and approach: `intake-server/tests/` beside `shared-vm-turn-capacity.test.ts`, using `startSessionBridge` with paired test certificates and a fake guest whose validation mimics an image from before #296. Assert `recordChild` was called and the error is `ResearchReapPendingError`.
- Prerequisites: None.
- Acceptance: pins the "before" for the spec scenario "An older guest with the same input identifier".
- TDD approach: characterization; the test passes against today's code, and task 6 changes its expectation.
- Verification: `pnpm test:intake`.
- Risks and decisions: the fake guest is a stand-in; it proves the coordinator's ordering, not a real old image's behaviour.

- [ ] 2.1 Build the fake old guest from the existing fast-tier fakes; no new helper if one fits.
- [ ] 2.2 Pin the recorded command and the reap-pending outcome; a nearby control with a plain `/6` manifest that completes.
- [ ] 2.3 Run `pnpm test:intake` and record the result.

## 3. Characterize write outcomes

- PR delivery: PR-B.
- Outcome: PG-tier tests that pin today's answers: a committed `record_observation` and `propose` whose acknowledgement is lost answer `tool_failed` "changed nothing" while the row exists; an `ask` with `preview: true` whose outcome after the render enqueue is a returned refusal (a failed render, and an oversized image after a successful render) or a thrown delivery error answers that refusal or `tool_failed` while the render requests are committed and no question row exists; `preview_not_ready` stays its own result; the synthetic lead given an unfamiliar error on `record_observation` checkpoints the observation as unrecorded.
- Scope and approach: `intake-server/tests/pg/` with `tests/fixtures/commit-ack-proxy.ts`, as `pg/session-photo-views.test.ts` uses it, and the session fixtures in `tests/support/sessions.ts`; the lead case in its existing test file.
- Prerequisites: None.
- Acceptance: pins the "before" for "Write tools report what is known about their outcome".
- TDD approach: characterization; task 7 changes the expectations.
- Verification: `pnpm db:intake test`, recorded in the PR (CI skips the PG tier); `pnpm test:intake`.
- Risks and decisions: None.

- [ ] 3.1 Pin the lost-acknowledgement answers for `record_observation` and `propose`, counting rows independently.
- [ ] 3.2 Pin the post-commit preview failures for `ask`: a returned render failure, a typed refusal after a successful render, and a thrown delivery failure, each with committed render requests and zero question rows, and `preview_not_ready` as a distinct result.
- [ ] 3.3 Pin the lead's checkpoint after an unfamiliar error.
- [ ] 3.4 Run both tiers and record the results.

## 4. Greeting module and capability map

- PR delivery: PR-C1.
- Outcome: `agents/shared-vm/greeting.ts` builds the turn greeting in the guest (`turnGreeting`) and parses it in the coordinator (`parseTurnGreeting`); the greeting carries `capabilities`; admission reads only the parsed value, with the existing refusals in their existing order.
- Scope and approach: `greeting.ts` (new), `guest-turn.ts`, `coordinator.ts` admission. Status and catalogue greetings untouched. BI-029: if its flat `raw_output` has merged, add it to the map and keep sending the flat field, with the map taking precedence in the parser; otherwise leave `raw_output` for BI-029 to register in the map only.
- Prerequisites: None.
- Acceptance: spec "Turn greetings carry a capability map" and "The coordinator reads turn greetings through one parser", all scenarios.
- TDD approach: RED with frame-level tests for a flat-only greeting, a map-only greeting, both forms agreeing and disagreeing, an unknown name, each malformed map and a round trip, plus a bridge test that a malformed map is refused at admission; GREEN by adding the module and moving admission onto it.
- Verification: `pnpm test:intake`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; `pnpm db:intake test:process` for the shared-VM process tests that greet.
- Risks and decisions: BI-031 may restructure admission; rebase onto whichever lands first.

- [ ] 4.1 Confirm the greeting's fields and every place that reads them, including the test fakes.
- [ ] 4.2 RED: parser and admission tests.
- [ ] 4.3 GREEN: the module, the guest's use of `turnGreeting` and admission on `parseTurnGreeting`.
  - [ ] 4.3.1 Keep the flat fields byte-for-byte; the existing two-key status and catalogue tests pass unchanged.
  - [ ] 4.3.2 Apply the BI-029 branch of the approach that matches what has merged.
- [ ] 4.4 Mixed-build wire cases: the interim coordinator's flat `raw_output` rule against the new greeting, and the new guest serving the exact legacy command and legacy probe bytes.
- [ ] 4.5 Update `intake-server/src/agents/ARCHITECTURE.md` for the greeting.
- [ ] 4.6 Run the checks above and record results.

## 5. Cumulative manifest revision, frozen schemas and corpus

- PR delivery: PR-C1.
- Outcome: `contracts/src/guest-manifest.ts` with `GUEST_MANIFEST_REVISION = 2`, `GUEST_MANIFEST_SCHEMAS`, frozen validator schemas for revisions 1 and 2, and `requiredManifestRevision` returning the lowest revision whose frozen schema accepts the manifest, or `unsupported`; the guest's acceptance extracted into `acceptManifest` and its advertised `capabilities.manifest`; the retained-manifest corpus and the frozen schemas, both added to the history check by content.
- Scope and approach: as the design's "A cumulative manifest revision". The extraction from `guest-turn.ts:99-127` keeps the profile and route gates and error codes; its schema check accepts a manifest that any frozen schema up to the guest's revision accepts. The isolated tool worker (`tool-worker.ts:30`) uses the same cumulative check and keeps its own route checks. Corpus manifests are sealed through the real input builders where they exist, covering each route and profile the guest serves, at revisions 1 and 2.
- Prerequisites: Task 4; task 1's history script.
- Acceptance: spec "Guests advertise a cumulative manifest revision", all scenarios.
- TDD approach: RED with the corpus test against the extracted function, required-revision tests (including `unsupported` for `/7`) and the frozen-schema test with no frozen copy yet; GREEN with the module; negative controls adding an optional field to a temporary schema copy, and tightening a constraint so a corpus manifest is refused.
- Verification: `pnpm --filter @invimport/contracts test`, `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`.
- Risks and decisions: BI-022 PR-G2 adds revision 3 with its own corpus manifests; if it merges first, this task records whatever revision its guest needs.

- [ ] 5.1 Confirm every optional field of `ProcessingInputV6` and when it was added, against the table in the design.
- [ ] 5.2 Extract `acceptManifest` with the existing guest tests passing unchanged.
- [ ] 5.3 RED: corpus, required-revision and frozen-schema tests.
- [ ] 5.4 GREEN: the module, the guest's validation through the schema list, and the advertised revision.
- [ ] 5.5 Negative controls on temporary copies; record them for the PR.
  - [ ] 5.5.1 Two new optional fields, a bumped revision and a frozen schema with only one of them: the test fails.
  - [ ] 5.5.2 The latest schema narrowed where no corpus manifest reaches: a manifest revision 1's frozen schema accepts is still accepted, and the test fails if `acceptManifest` checks only the latest schema.
  - [ ] 5.5.3 The isolated tool worker path: a manifest accepted only by revision 1's frozen schema is accepted by both the guest and the tool worker, each keeping its own route checks.
- [ ] 5.6 Add the frozen schema and corpus paths to the history check.
- [ ] 5.7 Run the checks above and record results.

## 6. Claim a compatible guest; `agent_vm_outdated`

- PR delivery: PR-C2.
- Outcome: the coordinator claims only a connection whose revision reads the turn's manifest, keeps starting guests on demand, refuses an unsupported schema with `agent_input_invalid` before claiming, and fails with `agent_vm_outdated` only when a guest greeted during the turn's wait without meeting a claim requirement; probes keep today's eligibility; the failure code, texts and docs.
- Scope and approach: `coordinator.ts` (`runTurn`, `turnConnection`, `idlePeer`, `demand`, the per-wait greeting record; `probeConnections` unchanged), `contracts/src/session-failures.ts` and `session-failure-text.ts`, `agents/failure-model.ts`, regenerated contracts, `tooling/deployment/README.md` (replace the two per-field paragraphs with the revision rule), `agents/ARCHITECTURE.md`. Log `vm_manifest_outdated` with the route key and both revisions.
- Prerequisites: Tasks 2, 4 and 5. BI-032's category table if merged. If BI-032 has synced first, rebase this change's MODIFIED "A turn without a free VM connection goes back to the queue" onto its text and rerun `pnpm openspec:overlap`.
- Acceptance: spec "A manifest schema no revision reads is refused as invalid input", "A manifest the guest can't read is refused before dispatch", "Probes keep reaching guests that can answer them" and "An outdated agent VM is its own failure", all scenarios.
- TDD approach: flip task 2's characterization to expect `agent_vm_outdated` with `recordChild` never called (RED); add the cases below; GREEN by implementing the claim.
- Verification: `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`, lint and format; `pnpm test:frontend`, `pnpm lint:frontend` and `pnpm build` for the failure text; `pnpm db:intake test:process` for shared-VM process tests. Optional, with Mitch's go-ahead: one real-VM turn after an image refresh showing the advertised revision, as PR evidence.
- Risks and decisions: deployed images read as revision 1 until refreshed; the README and PR say so.

- [ ] 6.1 Confirm the pre-dispatch failure handling releases the slot for a `NativeSessionError` thrown before `recordChild`, and how `LaneOffers` decides a waiter is satisfied.
- [ ] 6.2 RED: flip the characterization test and add the new cases.
  - [ ] 6.2.1 A no-map relay and a step-instruction turn: refused, nothing recorded, the connection reusable by a plain `/6` turn.
  - [ ] 6.2.2 A relay switched to a revision-2 image while the bridge runs: the next revision-2 turn is served without restarting the bridge.
  - [ ] 6.2.3 A mixed pool: the compatible connection is claimed and the older one stays idle.
  - [ ] 6.2.4 A full relay whose only idle connection is incompatible: one is closed and a new guest starts.
  - [ ] 6.2.9 One `eligible` rule used by claim, demand, idle eviction and timeout classification. (The synthetic lead variant, a full relay whose idle guest has `manifest: 2` but no `uncertain_outcomes`, is 7.2.8 once the capability exists.)
  - [ ] 6.2.5 No greeting during the wait: today's requeue and `agent_vm_unavailable` outcomes.
  - [ ] 6.2.8 A busy revision-2 connection and a fresh revision-1 greeting: the capacity requeue, not `agent_vm_outdated`.
  - [ ] 6.2.6 A `/7` manifest: `agent_input_invalid` before any claim.
  - [ ] 6.2.7 Probes: a capable no-map peer returns the removal proof for a recorded revision-2 command; an incompatible peer refuses and the outcome stays unconfirmed.
- [ ] 6.3 GREEN: the claim, `demand`'s eligibility, the per-wait evidence and the failure code.
- [ ] 6.4 Failure text in contracts and its frontend rendering test.
- [ ] 6.5 Update the deployment guide and the agents architecture.
- [ ] 6.6 Run the checks above and record results.

## 7. Outcome classification and the lead's reconciliation

- PR delivery: PR-D.
- Outcome: write tools answer `tool_failed` for a known rollback, `outcome_uncertain` for an unknown commit with advice to read state before retrying, and the committed result with an `incomplete` note for a known commit whose later step failed; the synthetic lead never replays an uncertain write: it adopts an uncertain `record_observation` only from the one matching Capture revision command of the marker's attempt, and keeps uncertain `propose_lot` and `propose` pending.
- Scope and approach: a wrapper around `transaction()` that reports whether the work returned and whether `COMMIT` was answered, used by `withSession` and `withLeadSession`; `ask` with `preview: true` reporting its committed render requests for every outcome after the enqueue, with the original reason; the `uncertain_outcomes` greeting capability, carried from the claimed connection to the turn's tool capability, gating the new answers; a scoped `/6` read of the `record_observation` Capture revision commands recorded by attempts of the caller's lineage (request and ID); `rolled_back: true` on known-rollback `tool_failed`; the deployment guide's rule to reconcile or cancel every lineage with an open marker before rolling the server build or the image back past PR-D; the read-only `intake-server/scripts/list-lead-markers.ts` for host-driver lineages; synthetic lead turns requiring `uncertain_outcomes` at claim, computed in `runTurn` with no persisted state; `queueSuccessors` kept inside `publish`'s transaction; the `incomplete` result field in the tool result contract; `synthetic-lead.ts` with unresolved-write markers in its lineage checkpoint; the attempt ID passed to the synthetic turn from `guest-turn.ts`; a mode of `commit-ack-proxy.ts` that drops `COMMIT` before PostgreSQL receives it.
- Prerequisites: Tasks 3 and 4 (the greeting parser for `uncertain_outcomes`), and task 6 (the compatible claim that synthetic lead turns extend).
- Acceptance: spec "Write tools report what is known about their outcome" and "The synthetic lead reconciles uncertain writes", all scenarios.
- TDD approach: flip task 3's expectations (RED); add the uncommitted case, the `COMMIT`-answered-with-error case and the lead's two outcomes; GREEN with the wrapper, the post-commit reporting and the lead's handling.
- Verification: `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test` recorded.
- Risks and decisions: old images keep `tool_failed` until refreshed. Pending items wait for an operator edit in Review or the operation ID follow-up; a rerun never resends them.

- [ ] 7.1 Confirm which steps in each write tool run after the commit, where per-turn tool policy is carried, that a rerun of the step reads the lineage checkpoint, and where the host driver keeps the lead's checkpoint for `list-lead-markers`.
- [ ] 7.2 RED: classification cases.
  - [ ] 7.2.1 Committed, acknowledgement lost: `outcome_uncertain`.
  - [ ] 7.2.2 `COMMIT` dropped before PostgreSQL: `outcome_uncertain`, and no row.
  - [ ] 7.2.3 Work error, and a commit-time constraint rejection: `tool_failed` with `rolled_back: true`, no row.
  - [ ] 7.2.4 `ask` with `preview: true`: removed evidence, an oversized image, lost delivery authority, an exhausted image budget, a failed render and a thrown delivery error each report the stored render requests and `incomplete` with the original reason, with zero question rows; a typed refusal after a successful render among them; `preview_not_ready` unchanged.
  - [ ] 7.2.5 `publish` whose `queueSuccessors` fails: `tool_failed` and no proposal.
  - [ ] 7.2.6 A turn whose guest did not advertise `uncertain_outcomes` (a new server with an old image): `tool_failed` without `rolled_back`, with the message asserted to say the outcome is unknown and to read state before retrying; a host-driver turn: `outcome_uncertain`.
  - [ ] 7.2.7 `08007`, and a connection-class error during `COMMIT`: `outcome_uncertain`.
  - [ ] 7.2.8 A full relay whose only idle guest has `manifest: 2` but no `uncertain_outcomes`: a synthetic lead turn evicts it and a refreshed guest takes the turn.
- [ ] 7.3 RED: the lead with uncertain writes; nothing sent again and nothing checkpointed as unrecorded or unformed.
  - [ ] 7.3.1 `record_observation` committed: adopted by matching the checkpointed request against the attempt's Capture revision command through the real `/6` `read_batch` path; not committed: pending.
  - [ ] 7.3.2 `propose_lot` committed onto an existing lot with other members, and as suggestions only for a new lot: pending, with no second lot.
  - [ ] 7.3.3 A replacement attempt started after the acknowledgement is lost for a suggestion-only new lot: it finds the marker, sends no `propose_lot` and no second lot exists.
  - [ ] 7.3.4 A server rolled back to today's answers with a marker already present: the lead sends nothing for the marked write.
  - [ ] 7.3.5 A write committed but unacknowledged, then a replacement turn when only a guest without `uncertain_outcomes` is available: no command is dispatched and no second lot exists; the turn requeues or fails with `agent_vm_outdated` as for any incompatible claim.
  - [ ] 7.3.6 Two items with identical geometry: one uncertain is adopted with the right ID; two identical requests both uncertain stay pending.
  - [ ] 7.3.7 After a server rollback, a lost acknowledgement answered with `tool_failed` without `rolled_back`: the marker stays and nothing is sent again. The image-rollback drain is checked by following the deployment guide, not by a test.
  - [ ] 7.3.8 Two identical requests in one attempt, both uncertain, exactly one committed: both stay pending and nothing is adopted.
  - [ ] 7.3.9 `list-lead-markers` lists a host lineage whose failed attempt holds an open marker, and an empty list otherwise; replacing that attempt after a server-build rollback is checked by following the deployment guide.
- [ ] 7.4 GREEN: the wrapper, the post-commit reporting, the contract field and the lead's reconciliation.
- [ ] 7.5 Update `intake-server/src/agents/ARCHITECTURE.md` for the outcome answers.
- [ ] 7.6 Run the checks above and record results.

## 8. `/6` proposal currentness (optional)

- PR delivery: PR-E.
- Outcome: the option the user chooses from the design's table. Nothing is built for option A.
- Scope and approach: option B extends `requireCurrentReliance` to `/6` with `/6` wording; option C decides currentness under the Capture lock before any publication effect; when any of the six holds it stores the proposal stale with `source_superseded` and sends the usual revision notice, but queues or revises no successors, applies no estimate and, through the decision `publish` returns, queues no renders from `propose_images`. Either adds a `processing-agent-sessions` delta in this PR.
- Prerequisites: the user's decision, made with BI-022 PR-G2's timing in view.
- Acceptance: defined with the delta when the option is chosen; it covers all six checks the design lists.
- TDD approach: RED with a `/6` proposal for each of the six, each accepted as current today: a relied-on proposal that is no longer current; one published under a moved Match outcome (on a batch upgraded across PR-G2's cutover, if the fixtures can build one, otherwise recorded as not reachable for `/6`); a cited observation at an old revision; a moved observation set; a replaced note; a retired relied-on lot. For option C, also assert the stale proposal and its notice are kept while no successor is queued or revised, the estimate is not applied and the render queue is unchanged after `propose_images`. GREEN with the chosen option.
- Verification: `pnpm test:intake`, `pnpm db:intake test` recorded.
- Risks and decisions: option C needs the stale marker and notice to accept a proposal stored stale, and `publish` split into a decision before its effects; confirm both before choosing it.

- [ ] 8.1 Record the user's choice in `notes.md`; stop here for option A.
- [ ] 8.2 Add the spec delta for the chosen option.
- [ ] 8.3 RED: the six reliance cases on a `/6` session.
- [ ] 8.4 GREEN: implement the chosen option.
- [ ] 8.5 Run the checks above and record results.

## Delivery evidence and lifecycle follow-up

- [ ] PR-A to PR-D: each implemented, reviewed independently at its exact head until a round finds nothing new, published with local PG and process results in the description (CI skips those tiers), CI green, and merged when authorized, in the order the map allows.
- [ ] PR-E: built only if the user chooses option B or C; otherwise recorded as not needed in `notes.md`.
- [ ] Update BI-034's status in `docs/PLANNED_FUNCTIONALITY.md` and item 5's status in `docs/tech-debt.md` as PRs merge; Done only after the required PRs have merged.
- [ ] Run `pnpm openspec:overlap --change catch-version-skew-early` before syncing or archiving, and sync or archive only when authorized.
