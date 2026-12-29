# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md). Design: [design.md](design.md). Reuse recommendation: extend the existing greeting, contracts, CI and tool wrappers; no new dependency and no migration.
- Specs: [shared-vm-execution](specs/shared-vm-execution/spec.md) and [processing-agent-sessions](specs/processing-agent-sessions/spec.md) deltas. The client-level test has no delta.
- Change name: `bi-034-catch-version-skew-early`. Every branch and commit/PR subject includes it.
- Linked item: BI-034 in `.openspec.yaml`; it delivers part of [#1183](https://github.com/MitchReyno/InvenTree-Importer/issues/1183): [#1184](https://github.com/MitchReyno/InvenTree-Importer/issues/1184) (PR-C1 and PR-C2) and [#1185](https://github.com/MitchReyno/InvenTree-Importer/issues/1185) (PR-A). Operation IDs are the [#388](https://github.com/MitchReyno/InvenTree-Importer/issues/388) follow-up, not part of this change. PR-E fixes [#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386). Deferred: the lead's unreconciled uncertain writes, registered by task 7.6. Found in review, in today's code: [#434](https://github.com/MitchReyno/InvenTree-Importer/issues/434).
- Read before any code or review: `AGENTS.md`, `CODE_GUIDELINES.md`, `intake-server/CODE_GUIDELINES.md`, `intake-server/TESTING.md`, `intake-server/ARCHITECTURE.md` and `intake-server/src/agents/ARCHITECTURE.md`; for the failure text, `frontend/CODE_GUIDELINES.md` and `frontend/ARCHITECTURE.md`.

## Completion and commit ordering

Complete and verify a checkbox action, then mark it checked before committing its work, staging the `tasks.md` update in the same commit. Keep incomplete actions and parents with unfinished subtasks unchecked. Review, publication, CI and merge actions stay pending until they happen.

## Task map and dependencies

| Task                                                       | Type                 | Prerequisites              | Acceptance                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------- | -------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Client-level ledger and ledger history check            | Test and CI guard    | None                       | Design "The client level is tied to a ledger of effective write contracts"                                                                                                                                                                                                                                                                     |
| 2. Characterize the late guest failure                     | Characterization     | None                       | Pins today's behaviour for task 6                                                                                                                                                                                                                                                                                                              |
| 3. Characterize write outcomes                             | Characterization     | None                       | Pins today's behaviour for task 7                                                                                                                                                                                                                                                                                                              |
| 4. Greeting module and capability map                      | Behaviour (additive) | None                       | "Turn greetings carry a capability map"; "The coordinator reads turn greetings through one parser"                                                                                                                                                                                                                                             |
| 5. Cumulative manifest revision, frozen schemas and corpus | Behaviour (additive) | Tasks 1 (history check), 4 | "Guests advertise a cumulative manifest revision"                                                                                                                                                                                                                                                                                              |
| 6. Claim a compatible guest; `agent_vm_outdated`           | Behaviour            | Tasks 2, 4, 5              | "A manifest schema no revision reads is refused as invalid input"; "A manifest the guest can't read is refused before dispatch"; "Probes keep reaching guests that can answer them"; "An outdated agent VM is its own failure"; modified "Relays start guests only on demand" and "A turn without a free VM connection goes back to the queue" |
| 7. Outcome classification and the lead's publication guard | Behaviour            | Task 3                     | "Write tools report what is known about their outcome"; "Outcome reports reach the agent through the host response"; "The synthetic lead does not resend an uncertain write"                                                                                                                                                                   |
| 8. `/6` proposals stored stale                             | Behaviour            | None                       | "A `/6` proposal with a superseded source is stored stale"                                                                                                                                                                                                                                                                                     |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                     | Task/checklist coverage | Why this boundary is sensible                                                                     | Prerequisites and merge order                                                                                                  | Base, branch and subject                                                                                                                                 | Verification and merge gates                                                                                                                                                                                               |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | A contracts test fails when a write operation's effective contract changes without a new client level; CI refuses edits to earlier ledger entries                                             | Task 1                  | Test and CI only, independent                                                                     | None                                                                                                                           | `main`, `test/bi-034-catch-version-skew-early-client-level`, `test(bi-034-catch-version-skew-early): tie the client level to the write contracts`        | The touched test files, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; negative controls in the test; independent review; CI, which runs the full tiers                           |
| PR-B   | Today's late guest failure and write answers, pinned by tests                                                                                                                                 | Tasks 2, 3              | Characterization before behaviour changes, so reviewers of PR-C2 and PR-D see each assertion flip | None. Merges before PR-C2 and PR-D                                                                                             | `main`, `test/bi-034-catch-version-skew-early-characterize`, `test(bi-034-catch-version-skew-early): pin late manifest failures and write answers`       | `pnpm test:intake`, `pnpm db:intake test` run locally and recorded (CI runs PG only when Intake is selected); review; CI                                                                                                   |
| PR-C1  | The turn greeting carries a capability map read through one parser; guests advertise cumulative manifest revision 2; the corpus and frozen revision schemas                                   | Tasks 4, 5              | Additive and safe alone: nothing is refused yet, older coordinators ignore the map                | After PR-A (its history check covers the new ledger). BI-029 coordination as task 4 describes. Before BI-022 PR-G2 if possible | `main`, `feat/bi-034-catch-version-skew-early-greeting`, `feat(bi-034-catch-version-skew-early): advertise guest capabilities and manifest revision`     | `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`, lint and format; `pnpm db:intake test:functional` for the shared-VM process tests; review; CI                                                                |
| PR-C2  | The coordinator claims only a compatible guest and reports `agent_vm_outdated` from current evidence; deployment guide and architecture updated                                               | Task 6                  | The one behaviour change for guests, with its failure code and docs                               | After PR-B and PR-C1. Coordinate with BI-032 and BI-031                                                                        | `main`, `feat/bi-034-catch-version-skew-early-claim-check`, `feat(bi-034-catch-version-skew-early): claim only guests that can read the manifest`        | As PR-C1 plus `pnpm test:frontend`, `pnpm lint:frontend`, `pnpm build`; optional real-VM greeting check; review; CI                                                                                                        |
| PR-D   | Write tools distinguish known rollback, unknown commit and known commit for every session; the synthetic lead does not republish an uncertain publication                                     | Task 7                  | The answers and the one lead guard they need ship together, so no lead resends an uncertain write | After PR-B. Coordinate the lead with BI-031                                                                                    | `main`, `fix/bi-034-catch-version-skew-early-write-outcomes`, `fix(bi-034-catch-version-skew-early): report what is known about a write's outcome`       | `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test` recorded; review; CI                                                                                                                                     |
| PR-E   | A `/6` proposal resting on a superseded source is stored stale with its notice and no downstream effect                                                                                       | Task 8                  | Independent of the guest and outcome work; one behaviour change in `publish`                      | None; before BI-022 PR-G2                                                                                                      | `main`, `feat/bi-034-catch-version-skew-early-v6-currentness`, `feat(bi-034-catch-version-skew-early): store /6 proposals with superseded sources stale` | `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test` recorded; review; CI                                                                                                                                     |
| PR-Z   | Sync the delta specs into the main specs and archive the change. After this pull request merges into `main`, remove its worktrees and local branches. The change is fully archived only then. | Task 9                  | It closes the change once its delivered work has merged                                           | Every other bundle merged                                                                                                      | `main`, `docs/bi-034-catch-version-skew-early-archive`, `docs(bi-034-catch-version-skew-early): sync specs and archive`                                  | Overlap check, strict validation, no unchecked box in the archived `tasks.md`, after this pull request merges into `main`, its worktrees and local branches are removed and the change is fully archived, review, CI green |

PR-A and PR-B can proceed in parallel. PR-C1 follows PR-A; PR-C2 needs PR-B and PR-C1; PR-D needs only PR-B. PR-E is independent. PR-Z follows every other bundle.

## 1. Client-level ledger and ledger history check

- PR delivery: PR-A.

- Outcome: a contracts test that fails when a browser write operation's effective contract changes without `CLIENT_LEVEL` moving, with a ledger at the current level; a CI step that refuses a PR which edits or removes an earlier entry of any ledger.

- Scope and approach: `contracts/src/client-level.contract.test.ts`, the projection and the ledger comparison in `contracts/tests/support/` (`write-contracts.ts` and `client-level-ledger.ts`), `contracts/tests/fixtures/client-write-levels.json`, `tooling/ci/check-ledgers.cjs` and `tooling/tests/check-ledgers.test.cjs`, and a step in the contracts job of `.github/workflows/test.yml` on pull requests. The projection covers path-item and operation parameters merged, `requestBody.required`, each media entry's schema and `x-intake-max-bytes`, each success response's status, media types and schemas, and `ErrorDto` once, as the design lists, plus the frozen inbox replay request and receipt response (`contracts/tests/fixtures/inbox-replay-request.json` and `inbox-receipt-response.json`, under the history check), and strips annotations only at schema-keyword positions, never inside `properties` maps. The history script takes a list of ledger paths, checked as unchanged prefixes, and corpus directories, checked by comparing each base file's blob with the head's at the same path; task 5 adds its own. Keep `CLIENT_LEVEL`, `CLIENT_LEVEL_HEADER` and `UPDATE_REQUIRED_HEADER` unchanged; add a line to the `CLIENT_LEVEL` comment naming the ledger.

- Prerequisites: None.

- Acceptance: the digest matches the ledger at the current level (7 when it was added); each negative control fails, naming what differs, expected and actual; equal digests at two levels pass; the history script passes an appended entry and fails an edited entry, a corpus file edited at the same path and a removed corpus file.

- TDD approach: write the test against an empty ledger and see it fail with the computed digest; record it; then negative controls on copies of a small document of the test's own; then script tests on temporary ledger pairs.

- Verification: the new contracts and tooling tests, `pnpm contracts:check`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; `pnpm db:intake test:files src/agents/session-tools.integration.test.ts` for the PG replay case; the full tiers and the CI step's first run on the PR.

- Risks and decisions: the history check compares with the first parent of the run's merge commit, so two PRs appending the same level both pass until one merges, and a rerun keeps the older base; the other then needs a new merge with `main`, where different entries for one level conflict and identical ones, from bumps that change no document, do not; a TypeBox upgrade that reorders output changes digests, which then needs a bump.

- [x] 1.1 Confirm which operations are non-GET, and how `generate.cjs` emits path-item parameters, operation parameters, request bodies, media constraints and success responses.

- [x] 1.2 RED: add the test with an empty ledger and record the expected failure.

- [x] 1.3 GREEN: the projection, the canonical digest and the entry for the current level.

- [x] 1.4 Negative controls on temporary copies, never the tracked document; record each for the PR.
  - [x] 1.4.1 A changed request schema.
  - [x] 1.4.2 A changed path-item parameter.
  - [x] 1.4.3 A flipped `requestBody.required`.
  - [x] 1.4.4 A changed `x-intake-max-bytes`.
  - [x] 1.4.5 A changed constraint on a `properties.title` or `properties.description` field, which annotation stripping must not hide.
  - [x] 1.4.6 An added field in a write's success response schema.
  - [x] 1.4.7 A changed `ErrorDto` schema.
  - [x] 1.4.8 A changed inbox request or receipt response against its frozen copy; and a cross-level test sending a committed send's frozen old request through the current HTTP route and decoding the replayed receipt with the frozen response validator, by extending the existing PG replay case in `intake-server/src/agents/session-tools.integration.test.ts` with the frozen request and response validators.

- [x] 1.5 The history script, its tests and the CI step.

- [x] 1.6 Run the checks above and record results.

## 2. Characterize the late guest failure

- PR delivery: PR-B.

- Outcome: a fast-tier test that pins today's failure: a guest that greets with flat fields only, standing in for an older image, refuses a manifest with `stage_instructions` after the coordinator has recorded and sent the command, and the turn ends on the reap-pending path.

- Scope and approach: `intake-server/src/agents/shared-vm/` beside `coordinator.turn-capacity.functional.test.ts`, using `startSessionBridge` with paired test certificates and a fake guest whose validation mimics an image from before #296. Assert `recordChild` was called and the error is `ResearchReapPendingError`.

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

- Outcome: PG-tier tests that pin today's answers: a committed `record_observation` and `propose` whose acknowledgement is lost answer `tool_failed` "changed nothing" while the row exists; an `ask` with `preview: true` whose outcome after the render enqueue is a returned refusal (a failed render, and an oversized image after a successful render) or a thrown delivery error answers that refusal or `tool_failed` while the render requests are committed and no question row exists; `preview_not_ready` stays its own result; the synthetic lead after a lost acknowledgement answered `tool_failed` resends the observation in a later turn; given `outcome_uncertain` and reusing its checkpoint, it does not resend a `record_observation` or `propose_lot` in later turns or a replacement attempt, and does republish a lot `propose` from a replacement attempt.

- Scope and approach: `intake-server/src/agents/` with `tests/fixtures/commit-ack-proxy.ts`, as `src/agents/tools/session-photo-views.integration.test.ts` uses it, and the session fixtures in `tests/support/sessions.ts`; the lead case in its existing test file.

- Prerequisites: None.

- Acceptance: pins the "before" for "Write tools report what is known about their outcome".

- TDD approach: characterization; task 7 changes the expectations.

- Verification: `pnpm db:intake test`, recorded in the PR (CI runs the PG tier only when Intake is selected); `pnpm test:intake`.

- Risks and decisions: None.

- [ ] 3.1 Pin the lost-acknowledgement answers for `record_observation` and `propose`, counting rows independently.

- [ ] 3.2 Pin the post-commit preview failures for `ask`: a returned render failure, a typed refusal after a successful render, and a thrown delivery failure, each with committed render requests and zero question rows, and `preview_not_ready` as a distinct result.

- [ ] 3.3 Pin the lead: after a lost acknowledgement answered `tool_failed`, a later turn resends the observation; after `outcome_uncertain`, reusing the checkpoint, `record_observation` and `propose_lot` are not resent; a lot `propose` formed this turn is published again by a replacement attempt.

- [ ] 3.4 Run both tiers and record the results.

## 4. Greeting module and capability map

- PR delivery: PR-C1.

- Outcome: `agents/shared-vm/greeting.ts` builds the turn greeting in the guest (`turnGreeting`) and parses it in the coordinator (`parseTurnGreeting`); the greeting carries `capabilities`; admission reads only the parsed value, with the existing refusals in their existing order.

- Scope and approach: `greeting.ts` (new), `guest-turn.ts`, `coordinator.ts` admission. Status and catalogue greetings untouched. BI-029: if its flat `raw_output` has merged, add it to the map and keep sending the flat field, with the map taking precedence in the parser; otherwise leave `raw_output` for BI-029 to register in the map only.

- Prerequisites: None.

- Acceptance: spec "Turn greetings carry a capability map" and "The coordinator reads turn greetings through one parser", all scenarios.

- TDD approach: RED with frame-level tests for a flat-only greeting, a map-only greeting, both forms agreeing and disagreeing, an unknown name, each malformed map and a round trip, plus a bridge test that a malformed map is refused at admission; GREEN by adding the module and moving admission onto it.

- Verification: `pnpm test:intake`, `pnpm typecheck`, `pnpm lint:readability`, `pnpm format:check`; `pnpm db:intake test:functional` for the shared-VM process tests that greet.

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

- Scope and approach: as the design's "A cumulative manifest revision". The extraction from `guest-turn.ts:99-127` keeps the profile and route gates and error codes; its schema check accepts a manifest that any frozen schema up to the guest's revision accepts. The isolated tool worker (`workerTurn` in `worker-turn.ts`, through `sessionManifest`) uses the same cumulative check and keeps its own route checks. Corpus manifests are sealed through the real input builders where they exist, covering each route and profile the guest serves, at revisions 1 and 2.

- Prerequisites: Task 4; task 1's history script.

- Acceptance: spec "Guests advertise a cumulative manifest revision", all scenarios.

- TDD approach: RED with the corpus test against the extracted function, required-revision tests (including `unsupported` for `/7`) and the frozen-schema test with no frozen copy yet; GREEN with the module; negative controls adding an optional field to a temporary schema copy, and tightening a constraint so a corpus manifest is refused.

- Verification: `pnpm --filter @invimport/contracts test`, `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`.

- Risks and decisions: BI-022 PR-G2 adds revision 3 with its own corpus manifests; if it merges first, this task records whatever revision its guest needs.

- [ ] 5.1 Build revision 1's frozen schema from `ProcessingInputV6` at 21e8eb19 and diff it with today's to list every field and constraint that needs revision 2; confirm no admissible guest is older.

- [ ] 5.2 Extract `acceptManifest` with the existing guest tests passing unchanged.

- [ ] 5.3 RED: corpus, required-revision and frozen-schema tests.

- [ ] 5.4 GREEN: the module, the guest's validation through the schema list, and the advertised revision.

- [ ] 5.5 Negative controls on temporary copies; record them for the PR.
  - [ ] 5.5.1 Two new optional fields, a bumped revision and a frozen schema with only one of them: the test fails.
  - [ ] 5.5.2 The latest schema narrowed where no corpus manifest reaches: a manifest revision 1's frozen schema accepts is still accepted, and the test fails if `acceptManifest` checks only the latest schema.
  - [ ] 5.5.3 Cumulative fallback, as a mutation test like 5.5.2: revision 2 accepts every plain manifest revision 1 does, so narrow a test-only copy of revision 2; assert a plain-route fixture passes revision 1's frozen schema and fails the narrowed copy, then that the guest accepts it. Then the tool-worker route: a real revision-2 `shared-vm-agent/3` manifest and a newer, narrowed test schema that refuses it, sent through the guest and the isolated tool worker (`tool-client.ts`, `workerTurn` in `worker-turn.ts`); both accept it through revision 2, and the test fails if either reader validates only the latest schema. Separately, unmodified (the 21e8eb19 schema predates `shared-vm-agent/3`, so no tool-worker manifest can be revision 1): guest and isolated tool worker agreement with a real revision-2 `shared-vm-agent/3` manifest; a wrong-profile manifest still refused.

- [ ] 5.6 Add the frozen schema and corpus paths to the history check.

- [ ] 5.7 Run the checks above and record results.

## 6. Claim a compatible guest; `agent_vm_outdated`

- PR delivery: PR-C2.

- Outcome: the coordinator claims only a connection whose revision reads the turn's manifest, keeps starting guests on demand, refuses an unsupported schema with `agent_input_invalid` before claiming, and fails with `agent_vm_outdated` only when a guest greeted during the turn's wait without meeting a claim requirement; probes keep today's eligibility; the failure code, texts and docs.

- Scope and approach: `coordinator.ts` (`runTurn`, `turnConnection`, `idlePeer`, `demand`, the per-wait greeting record; `probeConnections` unchanged), `contracts/src/session-failures.ts` and `session-failure-text.ts`, `agents/failure-model.ts`, regenerated contracts, `tooling/deployment/README.md` (replace the two per-field paragraphs with the revision rule), `agents/ARCHITECTURE.md`. Log `vm_manifest_outdated` with the route key and both revisions.

- Prerequisites: Tasks 2, 4 and 5. BI-032's category table if merged. BI-032 synced first, and this change's MODIFIED "A turn without a free VM connection goes back to the queue" already builds on its text.

- Acceptance: spec "A manifest schema no revision reads is refused as invalid input", "A manifest the guest can't read is refused before dispatch", "Probes keep reaching guests that can answer them" and "An outdated agent VM is its own failure", all scenarios.

- TDD approach: flip task 2's characterization to expect `agent_vm_outdated` with `recordChild` never called (RED); add the cases below; GREEN by implementing the claim.

- Verification: `pnpm test:intake`, `pnpm contracts:check`, `pnpm typecheck`, lint and format; `pnpm test:frontend`, `pnpm lint:frontend` and `pnpm build` for the failure text; `pnpm db:intake test:functional` for shared-VM process tests. Optional, with Mitch's go-ahead: one real-VM turn after an image refresh showing the advertised revision, as PR evidence.

- Risks and decisions: deployed images read as revision 1 until refreshed; the README and PR say so.

- [ ] 6.1 Design the claim on guests started for one waiter, from the rules in the design's "Claiming a compatible guest", and have it reviewed before 6.2. Confirm the pre-dispatch failure handling releases the slot for a `NativeSessionError` thrown before `recordChild`, and how `LaneOffers` decides a waiter is satisfied.

- [ ] 6.2 RED: flip the characterization test and add the new cases.
  - [ ] 6.2.1 A no-map plain-route relay and a step-instruction turn: refused and nothing recorded; then a plain-route `/6` turn whose manifest revision 1's frozen validator accepts runs on its own guest from the same image.
  - [ ] 6.2.2 A relay switched to a revision-2 image while the bridge runs: the next revision-2 turn is served without restarting the bridge.
  - [ ] 6.2.9 One `eligible` rule, by manifest revision, used by the claim and the timeout classification.
  - [ ] 6.2.5 No greeting during the wait: today's requeue and `agent_vm_unavailable` outcomes.
  - [ ] 6.2.8 A revision-2 connection that is busy, and one idle for another turn's or probe's waiter, each with a fresh revision-1 greeting: the capacity requeue, not `agent_vm_outdated`.
  - [ ] 6.2.6 A `/7` manifest: `agent_input_invalid` before any claim.
  - [ ] 6.2.7 Probes: a capable no-map peer returns the removal proof for a recorded revision-2 command; an incompatible peer refuses and the outcome stays unconfirmed.
  - [ ] 6.2.10 A relay still on an old image, on a 45 s tool-worker wait, whose guest greets early: no guest starts after the greeting, the guest closes 30 s after greeting, within the wait, its greeting still counts, and the turn fails with `agent_vm_outdated`.
  - [ ] 6.2.11 A plain-route no-map guest using the 21e8eb19 validator and a manifest with `part_description_style` or `web`: `recordChild` is never called and the guest receives nothing.

- [ ] 6.3 GREEN: the claim's eligibility, the per-wait evidence that stops `demand`, and the failure code.

- [ ] 6.4 Failure text in contracts and its frontend rendering test.

- [ ] 6.5 Update the deployment guide and the agents architecture.

- [ ] 6.6 Run the checks above and record results.

## 7. Outcome classification and the lead's publication guard

- PR delivery: PR-D.

- Outcome: for every session, write tools answer `tool_failed` with `rolled_back: true` only on affirmative rollback evidence, `outcome_uncertain` otherwise once `COMMIT` was sent (with a message that the outcome is unknown and to read the current state before retrying), and the committed result with an `incomplete` note for a known commit whose later step failed; the synthetic lead drops a lot whose `propose` answers `outcome_uncertain`, so it is not published again; the guest proxy passes the host's outcome through a staging failure or a lost host reply.

- Scope and approach: a wrapper around `transaction()` that reports whether the work returned and whether `COMMIT` was answered, used by `withSession` and `withLeadSession`; `rolled_back: true` on known-rollback `tool_failed`; `ask` with `preview: true` reporting its committed render requests for every outcome after the enqueue, with the original reason; `queueSuccessors` kept inside `publish`'s transaction; the `incomplete` result field in the tool result contract; `unpublishable` in `synthetic-lead.ts` dropping on `outcome_uncertain`; the committed render IDs and no-question outcome on the successful host preview reply; the guest proxy's staging-failure answer (`mcp-proxy.ts`, `stage-evidence.ts`); the coordinator's typed indeterminate reply for a failed host exchange on a live channel (`coordinator.ts`), answered as `outcome_uncertain` by the proxy and the isolated tool worker (`tool-client.ts`); a mode of `commit-ack-proxy.ts` that drops `COMMIT` before PostgreSQL receives it. The synthetic lead's and synthetic turn's brief readers check `incomplete` before treating a missing token as the end.

- Prerequisites: Task 3.

- Acceptance: spec "Write tools report what is known about their outcome", "Outcome reports reach the agent through the host response" and "The synthetic lead does not resend an uncertain write", all scenarios.

- TDD approach: flip task 3's expectations (RED); add the uncommitted case, the constraint rejection, `08007` and connection-class cases, and the publication guard; GREEN with the wrapper, the post-commit reporting and the guard.

- Verification: `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test` recorded.

- Risks and decisions: a write that landed while the lead treated it as final stays in Review as an extra observation, an unused lot or an unfollowed proposal. That limit is deferred and task 7.6 files it. The guard and the proxy change reach VM routes only with a refreshed image, and older images and lost checkpoints can still resend (#388).

- [ ] 7.1 List every durable effect a tool writes (each `transaction(` call in `handlers.ts`, `fetch_evidence`'s photo-view receipt, `withBriefRead`'s retained view, `ask`'s render requests), which steps run after each commit, and the lead's handling of each write's errors against the design.

- [ ] 7.2 RED: classification cases.
  - [ ] 7.2.1 Committed, acknowledgement lost: `outcome_uncertain`, with its message asserted as text.
  - [ ] 7.2.2 `COMMIT` dropped before PostgreSQL: `outcome_uncertain`, and no row.
  - [ ] 7.2.3 Work error, and a commit-time constraint rejection: `tool_failed` with `rolled_back: true`, no row.
  - [ ] 7.2.4 `ask` with `preview: true`: removed evidence, an oversized image, lost delivery authority, an exhausted image budget, a failed render and a thrown delivery error each report, in the host MCP response, the stored render requests and `incomplete` with the original reason, with zero question rows; a typed refusal after a successful render among them, and, through the host MCP response, the photo removed after a ready render was read, so `finishImageTool` refuses (`still.output`): the original refusal, the committed render IDs and zero question rows. A render still pending at the wait's end and a preview the sweep expired each keep `preview_not_ready` and its message, and also report the stored render requests and that no question was created.
  - [ ] 7.2.5 A lead identity `publish`, the only one that queues successors, whose `queueSuccessors` fails: `tool_failed` and no proposal.
  - [ ] 7.2.6 `08007`, and a connection-class error during `COMMIT`: `outcome_uncertain`.
  - [ ] 7.2.7 `fetch_evidence`'s photo-view receipt and `withBriefRead`'s retained view with a lost acknowledgement, and an unmarked error at the catch-all: never "changed nothing".
  - [ ] 7.2.8 A valid `ask` preview through the real host MCP handler and the real guest proxy, with no injected host reply: staging fails only after the host replies, and what the agent receives (render request IDs, no question, no images, `incomplete`, nothing released) matches the stored render rows. A fetch whose staging fails is not released. Through the real coordinator and isolated tool worker: a host fetch failure and a broken reply body on a live channel each reach the provider as `outcome_uncertain`; a closed channel keeps today's interruption.
  - [ ] 7.2.9 A multi-page brief whose retention `COMMIT` is dropped before PostgreSQL receives it: the page with no continuation token and an `incomplete` note to restart the read.
  - [ ] 7.2.10 The synthetic lead (`synthetic-lead.ts:307`) and the synthetic turn (`synthetic-turn.ts:136`) each given an `incomplete` brief page: the partial view is discarded and the read restarts within the retry bound or stops without acting.

- [ ] 7.3 RED: the lead's publication guard: a lot `propose` formed this turn answering `outcome_uncertain` is dropped, and a replacement attempt that reuses the checkpoint does not publish it again; task 3's `record_observation` and `propose_lot` cases still pass.

- [ ] 7.4 GREEN: the wrapper, the post-commit reporting, the contract field and the guard.

- [ ] 7.5 Update `intake-server/src/agents/ARCHITECTURE.md` for the outcome answers.

- [ ] 7.6 File the known issue for the lead's unreconciled uncertain writes (Low, a fixture agent), which this PR's guard leaves until the #388 follow-up.

- [ ] 7.7 Run the checks above and record results.

## 8. `/6` proposals stored stale

- **Not needed:** BI-011 PR-G removes `/6` inputs and proposals and closes #386. Drop this section and its spec requirement when this change is next revised.

- PR delivery: PR-E.

- Outcome: as the design's "`/6` proposals with a superseded source are stored stale": a `/6` session's `publish` decides currentness under the Capture lock before any publication effect; when any of the six checks holds it stores the proposal stale with `source_superseded` (a lead identity on a moved observation set keeps today's `lot_regrouped`) and sends the usual revision notice, but queues or revises no successors, all inside `publish`, the only `/6` publication path. Review does not show it as current (`lotProposals` in `processing/reads.service.ts`). The typed lead estimate (`leadEstimate`, `examine-identity/1` only) and `propose_images` renders are `/7`-only, so no `/6` request reaches them. The synthetic lead's `/6` estimate cites the lot's current identity proposal in `relies_on`, so an estimate on a stale identity is stored stale by check 1.

- Scope and approach: `agents/tools/handlers.ts` (`publish` split into a decision and its effects, `requireCurrentReliance`'s checks reused for `/6` as a decision rather than a refusal), `processing/currentness.ts` if the stale marker needs it, and the lead's `/6` estimate request (`synthetic-lead.ts:1538-1546`), which gains a `proposal` source for the identity it follows.

- Prerequisites: None.

- Acceptance: spec "A `/6` proposal with a superseded source is stored stale", all scenarios.

- TDD approach: RED with a `/6` proposal for each of the four checks a `/6` session can reach and that are accepted as current today: a relied-on proposal that is no longer current; a cited observation at an old revision; a replaced note; a retired relied-on lot. Check 2 (a moved Match outcome) cannot be reached from `/6` today, as the design explains; it is qualified through real `/7` publication (a `/7` lot proposal published under Match, the outcome moved, a `/7` proposal relying on it refused), added if no existing test covers it, and the `/6` case is named unreachable until a supported cutover. A lead identity on a moved observation set is already stored stale with `lot_regrouped` (`stable-identity.ts:81-102`); pin that it keeps `lot_regrouped` and runs no effect. Then, through the lead's real `propose` request, a `/6` lead identity whose observation set is current and which cites a replaced note (not a moved set, which `onLeadIdentity` already marks stale): the proposal and its notice are kept, no successor is queued or revised, and Review's stage plan does not list it; and a current `/6` proposal publishes as today. Each case is sent as the real caller sends it (rule 7 of the [verification strategy](design.md#verification-strategy)). GREEN with the decision and the gated effects.

- Verification: `pnpm test:intake`, `pnpm contracts:check`, `pnpm db:intake test` and `pnpm test:known-issues` recorded.

- Risks and decisions: the stale marker and notice must accept a proposal stored stale in its own publishing transaction; 8.1 confirms it before the split.

- [ ] 8.1 Confirm the stale marker and revision notice accept a proposal stored stale in its own transaction, and where `publish`'s effects start; find or add the `/7` check-2 test through real `/7` publication.

- [ ] 8.2 RED: the four reachable reliance cases on a `/6` session stored stale with `source_superseded` and a notice; a `/6` lot-session proposal on a moved observation set gets `source_superseded`, a notice and no publication effects; a lead identity on a moved set keeps `lot_regrouped`. #386's Undo case, driven through the synthetic lead: after the lead publishes an identity, Review removes a cited photo and Undo restores it between the lead's calls, before the estimate's final read; the lead's actual estimate request is stored stale (check 1) and Review's stage plan does not list it.

- [ ] 8.3 RED: no successor queued or revised for a stale lead identity, and no stale proposal in Review's stage plan; a current proposal unchanged.

- [ ] 8.4 GREEN: the decision under the Capture lock and the gated effects.

- [ ] 8.5 Close #386: remove its marker from `requireCurrentReliance` and mark the entry Fixed. #413, which would have blocked this, is already Fixed.

- [ ] 8.6 Run the checks above and record results.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: the delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after this pull request has merged into `main` and the worktrees and local branches used by the change have been removed.

- Prerequisites: every other task complete and every other bundle merged.

- Verification: `pnpm openspec:overlap --change bi-034-catch-version-skew-early`, strict validation of the change and the main specs, and no unchecked box left in `tasks.md`. After this pull request has merged into `main`, the change's worktrees and local branches are removed, and only then is the change fully archived.

- [ ] 9.1 Reconcile `tasks.md` so every box outside this task is checked. Check each unchecked line whose action has already been done, in this PR. Do not check work that has not been done: finish it first, or stop and ask the user.

- [ ] 9.2 Run `pnpm openspec:overlap --change bi-034-catch-version-skew-early`, then sync the delta specs into the main specs.

- [ ] 9.3 Record the final open items in `notes.md`, archive the change and repair active links to the archive.

After the sync-and-archive pull request merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

- [ ] PR-A to PR-E: each implemented, reviewed independently at its exact head until a round finds nothing new, published with local PG and process results in the description (CI runs those tiers only when Intake is selected), CI green, and merged when authorized, in the order the map allows.
- [ ] Update BI-034's status in `.openspec.yaml` and #1184 and #1185 as PRs merge (#1183 stays open while its other sub-issues do); Done only after the required PRs have merged.
- [ ] Sync and archive through task 9, in PR-Z.

After that pull request merges into `main`, remove the change's worktrees and local branches. The change is fully archived only then. Do not make that removal a checkbox.
