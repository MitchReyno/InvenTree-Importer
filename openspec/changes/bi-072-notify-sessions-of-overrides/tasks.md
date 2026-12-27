# Implementation and delivery tasks

## Plan context

- Change name: `bi-072-notify-sessions-of-overrides` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-072 — Notify sessions of overrides](.openspec.yaml).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas under [specs/](specs/) for `processing-agent-sessions`, `processing-stage-pipeline`, `processing-match`, `approval-preparation` and `review-workspace`.
- Reuse decision: no package. One derived rule, `valueNotices`, over BI-071's field model; today's inbox, delivery, wake and staleness carry the rest. Delivery reuses steering, `read_inbox` and resume; responses reuse `ask` and Review's blocking issues.
- Mitch decided NS-1 to NS-8 on 2026-12-21 ([notes.md](notes.md#decisions)). Mitch decided NS-9 on 2026-12-23; NS-10 on 2026-12-24. Notices use today's delivery (design D11); the live check decides whether task 13 is needed.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                            | Outcome                                                                                             | Prerequisites              |
| ---- | ------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------- |
| 1    | Contract                        | `override` and `value` changes, the `values` brief entry, `valueInForce` and `valueRef`; and `flag` | BI-071 PR-A merged         |
| 2    | Server and migration            | Only a reading or region change makes the identity stale                                            | 15                         |
| 3    | Server and migration            | Blocking questions and flags, and the approval issues                                               | 1; BI-071 PR-B merged      |
| 4    | Frontend, migration and cutover | Review shows and resolves flags; packs teach responses                                              | 3; BI-071 PR-C merged      |
| 5    | Server behaviour                | `valueNotices` tells the session that gave a value                                                  | 1, 3; BI-071 PR-B merged   |
| 6    | Server behaviour                | Override and value notices wait for a quiet period before waking                                    | 5                          |
| 7    | Migration and cutover           | Examine's pack teaches overrides                                                                    | 5                          |
| 8    | Test                            | Seeded sequence test of overrides and waking                                                        | 5, 6, 7                    |
| 9    | Server and frontend             | Research relies on values; changed values stale its outputs and tell it                             | 8                          |
| 10   | Migration and cutover           | Research's pack teaches values                                                                      | 9                          |
| 11   | Test                            | The sequence test covers value reliance                                                             | 9, 10                      |
| 12   | Manual check                    | One batch on the real VM agents, with the two steering checks                                       | 11                         |
| 13   | Server behaviour (conditional)  | A steered item is acknowledged only once the agent could see it, if the check shows a loss          | 12                         |
| 14   | Sync and archive                | Specs synced and change archived                                                                    | Every other PR merged      |
| 15   | Server behaviour                | A stale Research note no longer holds its lot in Match; an amendment can’t rely on the quantity     | None; merges before task 2 |
| 16   | Server behaviour                | A new `research/1` only adds search keys to its lot                                                 | 15, 17                     |
| 17   | Server behaviour                | Accepting a Part no longer stops a lot that has a match note                                        | 15                         |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                   | Task/checklist coverage | Why this boundary is sensible                                                                                           | Prerequisites and merge order                                                                                                                                                                                                                                                    | Base, branch and subject                                                                                                                                                                     | Verification and merge gates                                                                                                                           |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-A   | The contract additions, which nothing consumes yet                                                                                          | 1                       | Optional fields and new kinds land alone without changing behaviour                                                     | BI-071 PR-A merged                                                                                                                                                                                                                                                               | Base `main`; branch `feat/bi-072-notify-sessions-of-overrides-contracts`; subject `feat(bi-072-notify-sessions-of-overrides): add notices and flags to the contracts`                        | `pnpm contracts:check`, `pnpm typecheck`, review, CI green                                                                                             |
| PR-B   | Count and same-item corrections leave the identity and the lot's sessions; reading and region corrections still stale it                    | 2                       | Independent of the notices, and removes most of the blunt release on its own; its own cutover                           | PR-H merged; may merge before BI-071                                                                                                                                                                                                                                             | Base `main`; branch `fix/bi-072-notify-sessions-of-overrides-identity-readings`; subject `fix(bi-072-notify-sessions-of-overrides): stale an identity only when a reading or region changes` | `pnpm test`, the named integration files locally, the full PostgreSQL and process tiers in CI, review, CI green                                        |
| PR-C   | Blocking questions and flags, Review's display, approval's issues, and every pack's response paragraph                                      | 3, 4                    | The responses the notices will invite must exist before any notice names them                                           | PR-A merged; BI-071 PR-B merged (the issues sit beside `field_unanswered` and `value_unconfirmed`, approval's stale-preparation refusal is BI-071 D9's, and BI-071 PR-B also replaces Examine's pack rows); BI-071 PR-C merged (the question and hold lines the flag rows reuse) | Base `main`; branch `feat/bi-072-notify-sessions-of-overrides-responses`; subject `feat(bi-072-notify-sessions-of-overrides): let sessions block approval with questions and flags`          | `pnpm test`, `pnpm test:frontend`, `pnpm build`, the named files locally, the full tiers in CI, review, CI green                                       |
| PR-D   | The session that gave a value is told when the operator replaces it, after a quiet period when idle; Examine's pack; the sequence test      | 5, 6, 7, 8              | The first audience the brief names, whole: the rule, its callers, its wake rule, its instructions and its sequence test | PR-C merged; BI-071 PR-B merged                                                                                                                                                                                                                                                  | Base `main`; branch `feat/bi-072-notify-sessions-of-overrides-originator`; subject `feat(bi-072-notify-sessions-of-overrides): tell the session that gave an overridden value`               | `pnpm test`, the named integration and functional files locally, the sequence test at `TEST_PROFILE=deep`, full tiers in CI, review, CI green          |
| PR-E   | Research names the values it used; a changed value stales those outputs and tells the session; Research's pack                              | 9, 10, 11               | The second audience, whole, on top of PR-D's rule                                                                       | PR-D merged                                                                                                                                                                                                                                                                      | Base `main`; branch `feat/bi-072-notify-sessions-of-overrides-reliance`; subject `feat(bi-072-notify-sessions-of-overrides): rely on lot values and tell their users`                        | `pnpm test`, `pnpm test:frontend`, `pnpm build`, the named files locally, the sequence test at `TEST_PROFILE=deep`, full tiers in CI, review, CI green |
| PR-F   | The live VM check, with the two steering checks, and any pack wording fix it calls for                                                      | 12                      | Needs a real VM run and Mitch's go-ahead; must not hold PR-E                                                            | PR-E merged                                                                                                                                                                                                                                                                      | Base `main`; branch `docs/bi-072-notify-sessions-of-overrides-vm-check`; subject `docs(bi-072-notify-sessions-of-overrides): record the live VM check`                                       | Evidence on the PR, review, CI green                                                                                                                   |
| PR-G   | Settlement keeps accepted-but-unseen steered items pending, if PR-F shows they are lost; otherwise only the record that no change is needed | 13                      | Its scope is decided by PR-F's evidence; small and separate so the check is not held by a fix                           | PR-F merged                                                                                                                                                                                                                                                                      | Base `main`; branch `fix/bi-072-notify-sessions-of-overrides-steered-ack`; subject `fix(bi-072-notify-sessions-of-overrides): acknowledge a steered item only once seen`                     | `pnpm test`, the named files locally, the sequence test at `TEST_PROFILE=deep`, full tiers in CI, review, CI green                                     |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                   | 14                      | Closes the change once all delivered work has merged                                                                    | Every other bundle merged                                                                                                                                                                                                                                                        | Base `main`; branch `docs/bi-072-notify-sessions-of-overrides-archive`; subject `docs(bi-072-notify-sessions-of-overrides): sync specs and archive`                                          | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                            |
| PR-H   | A stale Research note no longer holds its lot in Match, and an amendment can’t rely on the quantity                                         | 15                      | Fixes a hold `main` has today, and PR-B rests on its rule for what must be current                                      | None; merges before PR-B                                                                                                                                                                                                                                                         | Base `main`; branch `fix/bi-072-notify-sessions-of-overrides-match-hold`; subject `fix(bi-072-notify-sessions-of-overrides): keep a lot moving when a match note goes stale`                 |                                                                                                                                                        |
| PR-I   | Accepting a Part no longer stops a lot that has a match note, and a new `research/1` only adds search keys                                  | 17, 16                  | Both settle how long a note stands, in the same functions; task 17 comes first and each has its own tests               | PR-H and PR-B merged                                                                                                                                                                                                                                                             | Base `main`; branch `fix/bi-072-notify-sessions-of-overrides-accepted-match-note`; subject `fix(bi-072-notify-sessions-of-overrides): keep a lot moving after a Part is accepted`            | The sequence at deep, the full tiers in CI, review, CI green                                                                                           |

## 1. The contract additions

- PR delivery: PR-A.

- Outcome: the `override` and `value` change kinds, the `values` brief entry, `valueInForce` and `valueRef` exist with vectors; so do the `flag` tool's arguments and result. Nothing reads them yet. A field on a live tool's input is offered to agents as soon as it merges, so it lands with its reader: `blocks_approval` in task 3 and `relies_on.values` in task 9. The issue codes `question_unanswered` and `agent_problem_open` need no contract change: a manual issue's `code` is any `^[a-z_]{1,64}$` string (`ManualIssue`, `contracts/src/manual.ts:19`), so task 3 adds them as server constants.

- Scope and approach: `contracts/src/sessions.ts` (`RevisionChange`, `SessionFlagArgs` and its result), the continuation wait `notices_settling` and its words (`contracts/src/session-continuation.ts`), `contracts/src/processing.ts` (the value field names), `contracts/src/brief.ts` (`BriefValuesEntry` in `BriefEntry`), and a new module beside BI-071's field model for `valueInForce` and `valueRef`. Tasks 5 and 9 build the notice and brief fixtures. Every exhaustive `switch` over `RevisionChange` or `BriefEntry` in other packages gets the new kinds as a no-op, so the server and frontend build unchanged.

- Prerequisites: BI-071 PR-A merged (`lotFields`).

- Acceptance: design D1, D2's and D3's change shapes, D5's entry and D12's `flag` shapes.

- TDD approach: RED vectors for `valueInForce` (operator value, cleared, unknown, an inherited set default, a Match decision linking a Part and a new-Part decision, an agent value at each outcome, "could not determine" equal to unknown, a packaging object and a manufacturer in the catalogue and one to be drafted, each equal to its Keep mapping, none) and `valueRef` (digests computed independently in the test, equal for reordered keys, different for another lot or field), and schema cases for each new shape with a valid control beside each refusal (a flag with 501 characters or no fields), failing because they don't exist; GREEN by adding them.

- Verification: `pnpm contracts:check`, `pnpm typecheck`.

- Risks and decisions: none.

- [x] 1.1 Confirm `lotFields`, BI-071's operator-state input and `canonicalRecord` are as design D1 assumes, and list every exhaustive reader of `RevisionChange` and `BriefEntry` (`grep -rn "case 'lot_left'\|case 'facts'"` and the typed-rule failures after adding the kinds); confirm whether BI-071's accepted estimate reads the capture estimate that `followItemCountEstimate` moves (`capture/capture.service.ts:778`) or the facts record, so a same-item mark cannot make them differ.

- [x] 1.2 RED: add the vectors and schema cases above, and run them failing.

- [x] 1.3 GREEN: add the change kinds, the brief entry, `valueInForce`, `valueRef`, the field-to-coarse-field mapping (MPN and manufacturer to `identity`, the four facts fields to `quantity`), and the `flag` shapes; add no-op cases to the exhaustive readers.

- [x] 1.4 Verify the contract, typecheck and build gates.

## 2. Only a reading or region change makes the identity stale

- PR delivery: PR-B.

- Outcome: a count or same-item correction leaves the identity current and the lot in its groups; a reading or region correction still stales it and releases the lot, as an interim owned by [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/); the lead is told to publish facts, not the identity, for the first kind.

- Scope and approach: design D6. A migration adds `processing_identity_basis.cited`; `membersOf` and `insertIdentityBasis` (`processing/inputs.repository.ts`) keep digests of readings and region; `failingSql` compares them; `selectProposalsOnObservations` (`processing/attempts/attempt-currentness.repository.ts`) takes whether the reading or region changed, and otherwise leaves out Examine's identities and Research's amendments; `observationCorrected` and `correctionReason` (`processing/currentness.service.ts`) pass it, word the lead's reason, and, for a correction with no reading or region change, tell lot sessions only when one of their proposals went stale, with fields `['quantity']` and the count wording (design D6). Update `docs/agent-sessions.md` ("Handle operator changes") and the stage pipeline's architecture where they say an observation edit stales the identity, and say there that a reading or region change still releases the lot until `revalidate-stale-lots-in-session`.

- Prerequisites: task 15 (PR-H) merged.

- Acceptance: "A corrected count reaches the facts, not the identity"; "Evidence-based currentness" and "Changed facts leave the identity alone" as modified.

- TDD approach: RED integration cases: a count correction and a same-item mark each leave the identity current, its group membership active and the claim's pin check passing, with the facts citing the observation stale; a reading correction and a region move each stale the identity and release the lot (controls); a count correction telling a lot session whose Images crop cited the observation with fields `quantity`, and not telling a lot session with nothing stale, while a reading correction still tells both (control); the claim's backstop catching a reading changed by a path that marks nothing stale; and, with Research's parts of the identity (`identity-work.service.stale-outputs.integration.test.ts`), a count correction leaving an amendment current, and staling a noted `research/1` that cites the observation while the lot goes on. They fail because today every correction stales the identity.

- Verification: the new cases and `intake-server/src/processing/stable-identity.service.integration.test.ts`, `currentness.service.stale-edits.integration.test.ts` and `facts-identity-sequence.integration.test.ts` through `pnpm db:intake test:files`, its sequence at `TEST_PROFILE=deep`; `pnpm test`; `pnpm test:obligations`; the full tiers in CI. Flow: `processing-rework` (`facts-identity-sequence.integration.test.ts`, updated: an observation edit no longer breaks the identity unless it changes a reading or region).

- Risks and decisions: the basis rows change shape, so the PR states that existing batches must be removed first and names them; `pnpm dev:wipe-batches` removes them.

- [x] 2.1 Confirm every caller of `observationCorrected` and every reader of `processing_identity_basis` (`grep -rn "observationCorrected(\|membersOf\|failingSql\|identity_basis"`), and record the list in notes.md.

- [x] 2.2 RED: add the cases above and run them failing for the intended reason.

- [x] 2.3 GREEN: the migration, the basis shape, the check, the flagged stale write and the lead's reason.

- [x] 2.4 Update `facts-identity-sequence.integration.test.ts`'s invariants for count and same-item edits, run it at `TEST_PROFILE=deep`, and update the docs named above.

- [x] 2.5 Verify the named files, `pnpm test`, `pnpm test:obligations`, `pnpm lint:tests`, `pnpm docs:check` and the impact analysis before commit.

## 3. Blocking questions and flags

- PR delivery: PR-C.

- Outcome: `ask` takes `blocks_approval`, for lot sessions and the Examine lead; the `flag` tool raises, dedupes and withdraws suggestions and problems; Review's material raises `question_unanswered` and `agent_problem_open`; preparation and approval read them in their locked step.

- Scope and approach: design D12. A migration adds `processing_question.blocks_approval` (default false) and `processing_lot_flag` with its grants; the `ask` handler and `addQuestion`; a new `flag` handler in `agents/tools/handlers.service.ts` in `withSession` with `capture: true`, as `ask` runs, with the lots a session works on (`readsLot` for a lot session, any live lot of the batch for the lead, as its `ask` allows), `requireRoom` and the dedupe, offered to every `/7` session including the lead (`SESSION_TOOLS`, and the set of tools every `/7` session has in `offered`, `agents/tools/server.ts`); the flag row keeps its raising lineage (the lot's job lineage for a lot session, the lead's for the lead); a repository for flags beside the question repository; Review's operator command to resolve or dismiss a flag with its reason; the blocking issues in Review's material beside BI-071's `field_unanswered` and `value_unconfirmed`; preparation's and approval's locked reads, reusing BI-071 D9's refusal of a stale preparation.

- Prerequisites: 1; BI-071 PR-B merged, since the issues, the approval check and its stale-preparation refusal are BI-071's.

- Acceptance: "A session can ask a question that blocks approval", "A session can flag a suggestion or a problem on its lot" and "Agent questions and problems that block approval".

- TDD approach: RED integration cases, each with a valid control: a blocking question raising the issue and clearing on its answer, on replacement and on release; `blocks_approval` on a question with no subject refused; each flag kind; a flag on a lot the session does not read, an empty or long text, and a ninth open flag of one kind refused, while a lot with eight open suggestions still takes a problem; the lead flagging and asking a blocking question about any live lot of its batch, refused for a retired lot or a Part, and withdrawing its own flag from its next session; a repeated flag returning the first; withdrawal by the raising lineage's next session and refusal from another lineage; the operator resolving with and without a reason; a retired lot blocking nothing; approval refusing a preparation made before a flag. They fail because nothing blocks today.

- Verification: the new files through `pnpm db:intake test:files`; `pnpm test`; `pnpm test:obligations`. Flow: `approval-prepare` (`intake-server/src/review/approve-preparation.service.proposed-records.integration.test.ts`, extended with a flagged problem and a blocking question).

- Risks and decisions: whether approval's locked step holds the capture lock a flag takes is confirmed in 3.1.

- [x] 3.1 Confirm the `ask` path's lock and dedupe (`coveringQuestion`), and that the matched question's row can take the blocking mark there, approval's and preparation's locked step and its blocking-issue reads, and where BI-071 adds its issues; record them in notes.md.

- [x] 3.2 RED: add the cases above and run them failing.

- [x] 3.3 GREEN: the migration, `blocks_approval`, the `flag` tool, the operator command and the blocking issues. Add `blocks_approval` to `SessionStageAskArgs` as an optional boolean, storing `false` as not blocking, the same as leaving it out. `askOf` takes it out before the question is sealed: the envelope's `SessionAskArgsV2` is closed and refuses it. Cover a `/7` ask without it, with `false` and with `true`, each stored through the handler, and a `/2` ask refused for it. Cover a blocking ask matched to an open question that doesn't block (marked, and the issue raised), to one that already blocks, and to an answered one (nothing blocked).

- [x] 3.4 Verify the named files, `pnpm test`, `pnpm test:obligations`, `pnpm lint:readability` and the impact analysis before commit.

## 4. Review shows flags, and packs teach responses

- PR delivery: PR-C.

- Outcome: Review shows open flags and blocking questions on their lot with Resolve and Dismiss; the approval check names the two issues; Examine's, Research's and Images' packs say how to respond to a notice (design D10).

- Scope and approach: Review's lot rows and the approval check in `frontend/src`, reusing BI-071 PR-C's question and hold lines for the look; a migration replacing the three stages' pack and guide rows with the response paragraph, and the pinned digests in `stage-policy.service.ts`. BI-071 PR-B also replaces Examine's pack rows: whichever migration lands second starts from the other's text and digests. The synthetic sessions may flag in tests.

- Prerequisites: 3; BI-071 PR-C merged (its display, approved under its DF-8 and DF-9), or, if it has not merged, this task draws its own flag rows and the PR says so.

- Acceptance: "Review shows what sessions flagged" and design D10's response paragraph.

- TDD approach: RED component cases for a problem with Resolve (disabled without a reason), a suggestion with Dismiss and a blocking question's hold line; the pinned-digest policy test failing until the digests move; an e2e step in `e2e/journeys/review-apply.spec.ts` resolving a flagged problem before approval.

- Verification: `pnpm test:frontend`, `pnpm lint:frontend`, `pnpm build`, `pnpm test`, the journey. Flow: `approval-prepare` (`e2e/journeys/review-apply.spec.ts`, extended).

- Risks and decisions: the PR states that existing batches must be removed first and names them. The drawings for the flag rows follow BI-071's DF-8 and DF-9 once decided.

- [x] 4.1 RED: add the component cases, the journey step and the moved digests; run them failing.

- [x] 4.2 GREEN: the Review display, the operator actions, the migration and the digests.

- [x] 4.3 Verify the frontend gates, `pnpm test`, the journey and the impact analysis before commit.

## 5. Tell the session that gave the value

- PR delivery: PR-D.

- Outcome: `valueNotices` exists, works out overrides from the field model and the operator's values, and gives each originating lineage one item per call listing the pairs not told before, from every writer in design D8, with facts values in force read over the lot's latest facts and MPN and manufacturer over its current outputs, judged before and after the write's own stale rows; preparation and approval call it in their first locked step (design D1, D8).

- Scope and approach: a new `processing/value-notices.service.ts` (the rule and its scope), a repository read of each field's originating lineage beside `processing_proposal_job`, a repository read of the pairs already told on a lineage (a containment read like `selectOutcomeSessions`'), and an "append once by key" helper beside `appendSessionInbox` (`agents/tools/inbox.service.ts`) that reads the key and its first part's key (`<key>:part1`) first and never conflicts; the per-transaction call ordinal in the keys (design D2). Callers per D8: `edit` and the operator command's `commit` in `capture/capture.service.ts`, `answerSessionQuestion`, `applyAnswers` (single and batch Match answers), Examine's and Research's `publish` and the lot-forming tools in `agents/tools/handlers.service.ts`, and the app's amendment merge (`applyIdentityWork`, `applyAmendment` in `processing/match/identity-work.service.ts`). The model is built only for the lots in scope.

- Prerequisites: 1, 3; BI-071 PR-B merged.

- Acceptance: "The session that gave a value is told when the operator replaces it", "Overrides are judged when values are written", "An override keeps the agent's facts current", the "An override no writer told" scenario of "Preparation catches a value change no notice covered", "An override is told once for each pair of values", "Notices invite a response", and the "An overridden value" scenario of "Revisions carry the change".

- TDD approach: RED: an integration case for each D8 writer that changes an Examine field (quantity edit, bulk edit, stock field edit, field answer, agent question answer, identity confirmation, Match decision) expecting one item on the lead's lineage with one `override` change; an identity confirmation of a different MPN, which stales Examine's identity in the same write, still telling the lead (the value is read before the write's stale rows); a lot whose Research published a manufacturer in one group, was released, and published another in a group with a different anchor, then the operator setting the second: no override, since only the current output is in force; a Research publish and the later merge of its amendment giving items under different write keys; a Match batch answer telling nobody when the exact match is by the agent's own MPN and maker, and telling the MPN when the Part was found by its IPN; a Match decision whose new outcome skips or requeues Research, overriding the manufacturer of Research's amendment, telling the Research lineage before its work is ended; a Match decision replacing Research's catalogue choice, telling the lead when its manufacturer differs from the decision's and telling Research only through its `match` item; two transactions on one pooled client getting distinct write keys; a same-item mark moving the operator's confirmed quantity telling the lead (old, new) in that write; a quantity edit staling Research's catalogue choice after the operator's Match decision, telling the lead its different manufacturer in that write; evidence removal doing the same, told at the next writer call or at preparation; after the operator's identity confirmation or Match decision, a full-mode Research publish of a different MPN through an amendment, and of a different manufacturer through its catalogue choice, where the catalogue choice tells the Research lineage once, and an amendment that contradicts the operator asks in Match and gives no value until it is answered; a write reaching two writers giving two items with distinct keys, the second not dropped; a split item's part keys found by the append-once helper; a Research-selected MPN expecting the Research lineage; a Keep, a Confirm and an accepted estimate expecting none; a republish of the same value, a new value and a value changed back; a batch default overriding several lots in one item; a cancelled lead; an archived batch and a retired lot; the reason ending with the response guidance. They fail because no writer tells the originator.

- Verification: the new integration file through `pnpm db:intake test:files`; `pnpm test`; `pnpm test:obligations`; the model's cost measured on a 33-lot batch for a bulk edit of every lot, recorded in notes.md. Flows: `processing-examine` (`lot-delivery.service.integration.test.ts` covers an override landing in the lead's turn, since `examine-lead.integration.test.ts` runs a `/6` lead, which gets no notices) and `capture-edit-lots`, which gains the new integration file. That file also holds the answer to an agent's question, since `sessions.service.functional.test.ts` runs `/6` sessions, which get no notices.

- Risks and decisions: a writer missing from D8 is found in 5.1 and added before 5.2.

- [x] 5.1 Confirm each row of design D8 against the code: that the path reaches the named point, which lock it holds (including the currentness entry points reached from media edits, preparation's `lockedCapture` and the amendment merge, and whether each serialises the told-pair read against agent writes), Match's first call between `updateMatchDecided` and `settleOutcomeStages`, whether lots whose observation set changed are in a capture command's scope, and whether any D8 writer follows evidence removal in the same transaction, whether Match's `afterEdit` changes any field-model input, and which lots it changes; confirm that no currentness entry point writes an output or a capture value (so none needs a call, design D8), and that the longest write key fits the 128-character key limit with a part suffix; add any missing writer to D8 and notes.md.

- [x] 5.2 RED: add the cases above and run them failing for the intended reason. Build each notice fixture by running the real `lotFields`, `valueOverride` and `valueInForce` on schema-checked Capture and Examine inputs, never by hand-writing a `LotField` or a notice; share a helper with task 9 only if both need the same setup.

- [x] 5.3 GREEN: write `valueNotices`' override half (run before the call's own stale rows and again after them, the second pass dropping the first's pairs in memory, into one item; in PR-D the call has no stale rows of its own, so it makes one pass, and task 9 adds the second), its call in preparation's and approval's first locked step, the originating-lineage and told-pair reads and the append-once helper, and call it from every D8 writer twice, as D8's "The rule for overrides" and "Where in the write" name: once after the capture change is applied and before the writer's own stale rows, and again after them, both before the stream head, each call with its own ordinal.

- [x] 5.4 Put the wording function for override and value text in `@invimport/contracts`, so the server and the tests share it.

- [x] 5.5 Measure the model's cost on a 33-lot bulk edit and record it in notes.md.

- [x] 5.6 Verify the named files, `pnpm test`, `pnpm test:obligations`, `pnpm lint:readability`, `pnpm format:check` and the impact analysis before commit.

## 6. Notices settle before they wake

- PR delivery: PR-D.

- Outcome: an idle session is woken by `override` and `value` items alone only once the newest on the lineages it reads is `VALUE_NOTICE_QUIET_MS` old or the oldest `VALUE_NOTICE_MAX_WAIT_MS` old; other items wake it as today; tool results and delivery still count and give every item.

- Scope and approach: design D7. One predicate in `agents/tools/inbox.repository.ts` beside `deliverableInboxItem`, deciding the quiet class by key prefix (`override:` or `value:`, parts included), used only by the wake decisions: `resumeOwed`, `groupNeedsWake` and `resumeWithdrawn` (`agents/session/lot-delivery.service.ts`), the sweep's `selectPendingLineages` and `selectPendingGroups` (`agents/session/session-reads.repository.ts`) and the settle step's pending check (`agents/session/session-runner.service.ts`). The continuation view (`agents/session/continuation.service.ts`), which reads `resumeOwed` and `resumeWithdrawn`, shows a session holding only young quiet items as waiting for them to settle, with the `notices_settling` wait task 1 adds. `groupPendingInbox` with `activeTurn` (tool results) and delivery reads stay as they are. The periods are named constants passed as parameters, as `selectRecentlyUnclaimedJob` passes its own.

- Prerequisites: 5.

- Acceptance: "Override and value notices wait for a quiet period before waking a session" and the modified "Resume idle sessions for pending input".

- TDD approach: RED: a unit table of the predicate's inputs, including a `value` item with its stale `proposal` changes and a part (`value:...:part2`) holding only `proposal` changes, both quiet, and an item whose changes are all `value` kinds but whose key is not `value:` (not quiet); integration cases for a finished single session and a finished group with only quiet items (not owed, then owed after the period, with the periods passed small), items arriving faster than the quiet period (owed after the longest wait), a chat beside a quiet item (owed at once), a turn ending with only a young quiet item pending (not queued again until the period ends), a tool result counting a young quiet item as pending, a turn ending with a steered quiet item that the provider accepted (acknowledged at settle, so not counted), and a running turn receiving one through `nextDelivery`. A continuation view case shows such a session as settling. They fail because every pending item wakes today.

- Verification: the cases through `pnpm db:intake test:files`; `pnpm test`. Flow: `agent-question-answer` (`intake-server/src/agents/session/session-worker-main.functional.test.ts`, extended with a finished lead woken only after the quiet period).

- Risks and decisions: none.

- [x] 6.1 Confirm every reader that counts pending items, and which of them decide waking (`grep -rn "acked_seq\|selectPending\|PendingInbox" intake-server/src/agents`); record the list in notes.md.

- [x] 6.2 RED: add the cases above and run them failing.

- [x] 6.3 GREEN: the predicate, its uses and the constant.

- [x] 6.4 Verify the named files, `pnpm test` and the impact analysis before commit.

## 7. Examine's pack teaches overrides

- PR delivery: PR-D.

- Outcome: Examine's pack and guide rows for `shared-vm-agent/4` say what an `override` means and what to do (design D10), and the server switches to them.

- Scope and approach: a migration replacing the rows in place, as BI-070 (`0079_confidence_and_sources_packs.sql`) and BI-071 did; the pinned digests in `stage-policy.service.ts`; the synthetic lead acknowledges `override` items and publishes nothing for them.

- Prerequisites: 5.

- Acceptance: design D10's Examine wording.

- TDD approach: RED: the pinned-digest policy test fails against the new rows until the digests move; a synthetic-lead case receives an `override` and does not republish the field.

- Verification: `intake-server/src/processing/stage-policy` tests, the synthetic lead's tests, `pnpm test`.

- Risks and decisions: the PR states that existing batches must be removed first and names them.

- [x] 7.1 Confirm the current pack rows and digests and how BI-071 replaced them.

- [x] 7.2 RED: move the expected digests and add the synthetic-lead case; run them failing.

- [x] 7.3 GREEN: the migration and the synthetic lead's handling.

- [x] 7.4 Verify `pnpm test` and the impact analysis before commit.

## 8. Sequence test of overrides and waking

- PR delivery: PR-D.

- Outcome: a seeded sequence test runs the override and wake invariants of design "Verification strategy" after every step.

- Scope and approach: a new integration test beside `intake-server/src/processing/facts-identity-sequence.integration.test.ts`, using its pattern: a publish uses the lead's last read, so an operator event after the read and before the publish lands between two tool calls of one turn. Events: the lead reading and publishing facts and identities at several values; the operator's quantity, packaging, date code and condition edits, a Confirm, a field answer, an agent question's answer, a batch default change, an identity confirmation, a Match decision; Research publishing an amendment or a catalogue manufacturer choice and the app merging an amendment; a write reaching two writers; count, same-item, reading and region corrections; a regroup; evidence removal; a settings save; an item steered into a turn with and without a later tool call; a session finishing; a turn ending with a quiet item pending; a flag and a blocking question raised after a notice, by a lot session and by the lead; a cancel; the wake sweep with the database clock moved past the quiet period. It prints the seed and the sequence on failure.

- Prerequisites: 5, 6, 7.

- Acceptance: the override and wake invariants listed in the design hold after every step at the deep profile.

- TDD approach: the invariants are written first; each failure found becomes a hand-written regression in task 5's or 6's file.

- Verification: the test at the default profile and at `TEST_PROFILE=deep`. Flow: `processing-rework`, which gains this test.

- Risks and decisions: none.

- [x] 8.1 Write the generator and the invariants, and add the test to the `processing-rework` flow in `tooling/test-obligations/register.json`.

- [x] 8.2 Run the seed search at `TEST_PROFILE=deep`; add a regression for each failure found and fix it.

## 9. Research relies on values, and changed values reach it

- PR delivery: PR-E.

- Outcome: Research's brief has the `values` entry; its publish names values and is checked; a changed value stales the outputs that named it and tells their sessions once; `fieldsSuperseded` skips `/7` outputs that name values; preparation and approval run the backstop.

- Scope and approach: design D3, D4, D5 and D8's backstops. `relies_on.values` joins `ProcessingReliance` in `contracts/src/processing.ts`, with its reader. The same-item branch of `edit` (`capture/capture.service.ts:765-779`) calls `fieldsSuperseded` with the field `quantity` when it moves the operator's quantity, loading Processing lazily as `edit` does. `valueNotices`' reliance half; a repository read of current `/7` proposals naming a lot and field with another reference, beside `selectProposalsOnFields`; the publish checks in `agents/tools/handlers.service.ts` beside `requireCurrentReliance`; the brief builder (`processing/brief/brief.service.ts`), `brief-removal.service.ts` and `frontend/src/processing/brief-view.ts`; `fieldsSuperseded`'s skip, only for proposals whose values name every changed field, with the changed fields passed by callers that know them; the first locked step of preparation and approval (`review/approve-preparation.service.ts` and the preparation service).

- Prerequisites: 8.

- Acceptance: "Research relies on lot values by reference", "Publishing checks the values relied on", "A changed value stales the outputs that used it" and "Research's brief gives each lot's values with their references", and "Preparation catches a value change no notice covered".

- TDD approach: RED integration cases, each with a valid control: every refusal of D4 (this task adds `relies_on.values` to `ProcessingReliance`: one to four unique `{ lot_id, field, ref }` over `ReliedValueField`, with schema refusals for an empty or fifth entry, an identity field, a bad reference and an extra key), and `relies_on.values` on an output outside `/7` refused as for Examine and Images; a publish accepted with a current reference; the operator, an answer and an Examine publish each staling only the outputs naming the changed value, with one `value` item per lineage and none to the asker; the operator's value standing over a new Examine value; a confirmation keeping the reference; the brief entry sealed and current; preparation staling an output whose value changed through a path the test leaves uncalled; a count or same-item correction staling the facts record of a lot whose quantity the operator hasn't given, which tells no other session of the gap (NS-11), then the lead republishing the same values, leaving every reference, every Research output and every inbox as they were, and a republish with a new quantity then staling and telling once; `fieldsSuperseded` staling a proposal whose values name only packaging when the quantity changes, and skipping one whose values name the quantity; a Research output with a catalogue manufacturer naming the quantity in `values`, staled by a quantity edit after the operator's Match decision, telling the lead its manufacturer in that write; a same-item mark that moves a confirmed quantity staling and telling the outputs naming the quantity once, and staling through `fieldsSuperseded` an output relying on the coarse quantity that names only packaging. They fail because nothing reads values yet. A frontend unit case lists the `values` entry.

- Verification: the new files through `pnpm db:intake test:files`; `pnpm test`; `pnpm test:frontend`; `pnpm build`; `pnpm test:obligations`. Flows: `processing-stages` (`intake-server/tests/processing/stage-briefs.functional.test.ts`, extended: Research names a value and gets a `value` notice when it changes) and `approval-prepare` (the backstop, in `intake-server/src/review/prepare-selection.service.proposed-records.integration.test.ts`, which prepares over HTTP what a real session published; the manual flow's tests run no sessions).

- Risks and decisions: none.

- [x] 9.1 Confirm the brief builder's Research sections, the readers of `relies_on` (`grep -rn "relies_on" intake-server/src contracts/src`) and preparation's first locked step; record them in notes.md.

- [x] 9.2 RED: add the cases above and run them failing. Build each notice and brief fixture by running the real `lotFields`, `valueOverride` and `valueInForce` on schema-checked Capture and Examine inputs, with staleness set on the whole facts record; share a helper with task 5 only if both need the same setup.

- [x] 9.3 GREEN: `relies_on.values` on `ProcessingReliance` (`contracts/src/processing.ts`), the brief entry (each slot built through the `BriefValuesEntry` schema check, since the blank slot's TypeScript type leaves `value` and `from` optional), the publish checks, the reliance half of `valueNotices` (between the override half's two passes, so an override its stale rows expose is told in the same item), the skip, the same-item branch's `fieldsSuperseded` call and the backstops.

- [x] 9.4 Verify the named files, `pnpm test`, `pnpm test:frontend`, `pnpm build`, `pnpm lint:frontend` and the impact analysis before commit.

## 10. Research's pack teaches values

- PR delivery: PR-E.

- Outcome: Research's pack and guide rows say how to read the `values` entry, name values with their references, and act on a `value` item (design D10).

- Scope and approach: a migration replacing Research's rows, the pinned digests, and the synthetic turn naming values and republishing on a `value` item.

- Prerequisites: 9.

- Acceptance: design D10's Research wording.

- TDD approach: RED: the pinned digests fail until moved; a synthetic Research turn without values is refused, and one naming them is accepted.

- Verification: the policy and synthetic tests, `pnpm test`.

- Risks and decisions: the PR states that existing batches must be removed first and names them.

- [x] 10.1 RED: move the expected digests and add the synthetic cases; run them failing.

- [x] 10.2 GREEN: the migration and the synthetic turn.

- [x] 10.3 Verify `pnpm test` and the impact analysis before commit.

## 11. The sequence test covers value reliance

- PR delivery: PR-E.

- Outcome: task 8's test also runs Research reading a lot and publishing with values, between which operator and Examine events land, and checks the reliance invariants of the design.

- Scope and approach: extend task 8's generator with Research's read and publish (with and without values, citing its last read's references) and preparation; add the invariants that no current `/7` output has a reference other than its value's, that every output a changed value staled is named by a `value` item, except to the asker, and that a reference changes only when its importable value in force does (a count correction or a same republish changes none); add a value item with parts to the quiet-period invariant.

- Prerequisites: 9, 10.

- Acceptance: all the design's invariants hold after every step at the deep profile.

- TDD approach: the invariants are written first; each failure found becomes a regression in task 9's file.

- Verification: the test at the default profile and at `TEST_PROFILE=deep`.

- Risks and decisions: none.

- [x] 11.1 Extend the generator and the invariants.

- [x] 11.2 Run the seed search at `TEST_PROFILE=deep`; add a regression for each failure found and fix it.

## 12. Live VM check

- PR delivery: PR-F.

- Outcome: one batch on the real VM agents shows the lead acting on an override, Research naming values and acting on a `value` notice, and whether agents ask blocking questions or flag; and two steering checks of design D11 are answered with evidence: (a) an override sent while a turn runs reaches the agent by steering after its next tool result, and the agent acts on it in the same turn; (b) an item the Claude CLI accepted on stdin when the turn ends before another tool result is either shown to the model (a further step in the same process) or lost.

- Scope and approach: on Mitch's go-ahead, one batch of a few lots on `bench-agent-m1-local`. Override a quantity and a packaging in Review while Research runs, and once after the lead has finished; read each session's history. For (a), override a lead's lot while its turn is between tool calls and read the provider transcript for the steered message and the agent's next step. For (b), time an override so it is accepted after the turn's last tool result (the session history's delivery record and the raw output show the stdin write and the turn's end), then read the transcript and the next turn: does the model see it before the turn ends, and does the session's cursor already count it? Run (b) on Codex as well if the run allows. Record what each agent did, how often Research named values, the flags and blocking questions raised, and the two answers in notes.md, with the evidence on the PR.

- Prerequisites: 11; Mitch's go-ahead for the run.

- Acceptance: the lead neither republishes an overridden value without new evidence nor stays silent on a related lot; Research republishes from the new value; (a) holds; (b) is answered either way, and decides task 13.

- TDD approach: not test-first; a manual check of real agent behaviour, which no fake can show.

- Verification: the session histories, the provider transcripts and the PR evidence.

- Risks and decisions: pack wording found wanting is fixed in this PR with its digests. If (a) fails (the agent ignores a steered notice), that is recorded and raised with Mitch before PR-Z; it is not fixed here.

- [ ] 12.1 Run the batch with Mitch's go-ahead and record the outcome, including (a) and (b).

- [ ] 12.2 Fix any pack wording the run shows wanting, with its migration and digests.

## 13. A steered item is acknowledged only once the agent could see it

- PR delivery: PR-G.

- Outcome: if task 12's (b) showed an accepted item lost, settlement acknowledges a steered item only when a later tool call or `read_inbox` in the turn followed its acceptance (or the provider showed it), and leaves the rest pending, given again on resume under the quiet rule. If (b) showed the item is shown, nothing changes and this task records that.

- Scope and approach: design D11. `deliveryLoop`'s `onDelivered`, the runner's accepted prefix and group deliveries (`groupDelivery.accept` and `acknowledged()` in `agents/session/lot-delivery.service.ts`), and settlement's acknowledgement (`session-runner.service.ts`, the `next === 'finished' && live` branch). The mark that a tool call came after an accepted item comes from the tool server's calls or the provider's events, whichever 13.1 shows is reliable for both providers and the VM path. Update `docs/agent-sessions.md` where it describes acknowledgement.

- Prerequisites: 12 with (b) answered.

- Acceptance: "A steered item is acknowledged only once the agent could see it".

- TDD approach: RED: a unit case on the delivery bookkeeping (accepted, then a tool call, then settle: acknowledged; accepted, then settle: pending), a group case per lane, and a functional case in `intake-server/tests/agents/session-worker.functional.test.ts` with the fake provider accepting an item as the turn ends; task 8's generator gains "item accepted with and without a later tool call" and the invariant in design "Verification strategy". They fail because settlement acknowledges the whole accepted prefix.

- Verification: the named files; task 8's sequence test at `TEST_PROFILE=deep`; `pnpm test`; `pnpm test:obligations`. Flow: `agent-turn` (`session-worker.functional.test.ts`, extended).

- Risks and decisions: when (b) shows no loss, only 13.1 is done, and 13.2 to 13.4 are checked as not needed with a link to task 12's evidence; PR-G then carries only that record.

- [ ] 13.1 Read task 12's (b) answer. If the item is shown, record "no change" in notes.md with the evidence link and check 13.2 to 13.4 as not needed. If lost, confirm which signal marks a tool call after an accepted item (tool server or provider events) for Claude, Codex and the VM coordinator, and record it.

- [ ] 13.2 RED: add the cases above and the generator event; run them failing.

- [ ] 13.3 GREEN: the settlement change.

- [ ] 13.4 Verify the named files, the sequence test at `TEST_PROFILE=deep`, `pnpm test`, `pnpm test:obligations` and the impact analysis before commit.

## 14. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-072-notify-sessions-of-overrides`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 14.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 14.2 Run `pnpm openspec:overlap --change bi-072-notify-sessions-of-overrides`, then sync the delta specs into the main specs.

- [ ] 14.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## 15. A stale Research output doesn't hold its lot in Match

- PR delivery: PR-H, merged before PR-B. It is numbered last so that no earlier task moves.

- Outcome: a quantity edit or answer no longer stops a lot whose Research output joined its Match identity. The output still goes stale and its session is told.

- Scope and approach: design D13. `identityPartsCurrent` (`intake-server/src/processing/match/modes.service.ts`) replaces the three separate checks in `gate.service.ts`, `answers.service.ts` and `validation.service.ts`; `propose` refuses `quantity` in an amendment's `relies_on.fields` (`agents/tools/handlers.service.ts`).

- Prerequisites: None.

- Acceptance: "A stale match note leaves the lot in Match", "What a lot is doesn't rely on its quantity" and "A stale amendment holds the lot" in the `processing-match` delta.

- TDD approach: RED integration cases in `intake-server/src/processing/match/identity-work.service.stale-outputs.integration.test.ts`: a noted `research/1` naming the quantity, then a quantity edit, an answered quantity question, and an edit while the match question its key found is open; an amendment naming the quantity. They fail because Match holds the lot and the amendment is taken. A stale amendment still holding is the control.

- Verification: that file, `identity-work.service.identify.integration.test.ts` and the Match, stage output and records files that read the gate, through `pnpm db:intake test:files`; `pnpm test`; `pnpm test:obligations`. Flow: `processing-rework`.

- Risks and decisions: NS-9, decided. Republishing is task 16.

- [x] 15.1 List every reader that treats a stale identity part as blocking, SQL included, and say for each whether the rule applies (notes.md).

- [x] 15.2 RED: add the cases above and run them failing for the intended reason.

- [x] 15.3 GREEN: the one helper, its three readers and the amendment's refusal.

- [x] 15.4 Correct `revalidate-stale-lots-in-session` where its identity check would include notes.

- [x] 15.5 Verify the named files, `pnpm test`, `pnpm test:obligations`, `pnpm lint:tests`, `pnpm docs:check` and the impact analysis before commit.

## 16. Republishing only adds search keys

- PR delivery: PR-I, with task 17, which comes first.

- Outcome: a session's new `research/1` adds the search keys it brings and removes none. One that brings nothing new changes nothing in Match.

- Scope and approach: design D15. `recordIdentityWork` and `stillBuildsOn` (`intake-server/src/processing/match/identity-work.service.ts`), and the limits in one function (`identityFull`, `identity.service.ts`).

- Prerequisites: PR-H merged; task 17; NS-10 decided by Mitch on 2026-12-24.

- Acceptance: "Research match notes only add keys" in the `processing-match` delta.

- TDD approach: RED integration cases for the same names published again, and for a note waiting to be merged when a quantity edit or a count correction stales its output (#1284); controls for a name left out after its Part was declined, and a new name that finds a Part. `facts-identity-sequence.integration.test.ts` publishes notes with varying names and corrects before the merge.

- Verification: the named files through `pnpm db:intake test:files`, the sequence at `TEST_PROFILE=deep`, `pnpm test`, `pnpm test:obligations`, the full tiers in CI. Flow: `processing-rework`.

- Risks and decisions: NS-10, decided. A wrong name can't be withdrawn by leaving it out.

- [x] 16.1 Record NS-10's decision in the design, and write its requirement.

- [x] 16.2 RED, then GREEN: the cases above.

- [x] 16.3 Correct `revalidate-stale-lots-in-session`, so a kept identity revision keeps the notes.

- [x] 16.4 Verify the gates and the impact analysis before commit.

## 17. Accepting a Part doesn't stop a lot with a match note

- PR delivery: PR-I, before task 16. It is numbered last so that no earlier task moves.

- Outcome: after add stock or fill what's missing, Research and Images carry on as the decision says, whatever match notes the lot has, and nothing already decided is asked again (#1281).

- Scope and approach: design D14. `notesCurrent` goes from `gate.service.ts`, `answers.service.ts` and `modes.service.ts`; one `operatorKeysOf` (`state.service.ts`) serves `match.service.ts` and `identity-work.service.ts`.

- Prerequisites: PR-H and PR-B merged.

- Acceptance: "No outcome carries across identities" (modified) and "An operator's identifiers stay their own" in the `processing-match` delta.

- TDD approach: RED through the answer route in `intake-server/src/processing/match/identity-work.service.stale-outputs.integration.test.ts` and `match/identity-work.service.integration.test.ts`: both answers on a Part a note found and on the lot's own match beside a note that found nothing, Decide again, and two operator lots; controls for an unlink, a relink and a note still waiting to be merged.

- Verification: those files and the files that read the gate or Match's identity work, through `pnpm db:intake test:files`; `pnpm test`; `pnpm test:obligations`; the full tiers in CI. Flow: `processing-rework`.

- Risks and decisions: none open. No migration.

- [x] 17.1 RED: reproduce the gate's hold and each operator lot fault separately.

- [x] 17.2 GREEN: remove the second check, and read the operator's identifiers from Match's requests.

- [x] 17.3 Verify the gates and the impact analysis before commit.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
