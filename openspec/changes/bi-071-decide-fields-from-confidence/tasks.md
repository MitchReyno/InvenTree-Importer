# Implementation and delivery tasks

## Plan context

- Change name: `bi-071-decide-fields-from-confidence` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-071 — Decide fields from confidence](.openspec.yaml).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas under [specs/](specs/) for `processing-agent-sessions`, `processing-stage-pipeline`, `processing-lot-forming`, `review-records`, `approval-preparation`, `processing-workspace`, `app-settings` and `ui-design-system`.
- Reuse decision: no package. One pure rule in `contracts`; today's questions, answers, gate and Review edits carry the rest.
- DF-1 to DF-7 and DF-10 were decided on 2026-12-20, DF-11 and DF-12 on 2026-12-21 ([notes.md](notes.md)). DF-8 and DF-9 are settled in task 7, before the interface PR.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                 | Outcome                                                                                                       | Prerequisites         |
| ---- | -------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------- |
| 1    | Contract             | `lotFields`, `valueOutcome`, the question material, the identity's undetermined fields and the settings shape | None                  |
| 2    | Server behaviour     | The two settings are stored, saved and read                                                                   | 1                     |
| 3    | Server and migration | Publish checks the material, field questions open, answers set values; packs and cutover                      | 2                     |
| 4    | Server behaviour     | The operator's quantity leaves the facts current; a doubtful identity holds Research and Images               | 3                     |
| 5    | Server behaviour     | Projections carry outcomes; Review blocks on doubtful values; preparation plans accepted ones                 | 4                     |
| 6    | Test                 | Seeded sequence test of outcomes, questions, holds and approval                                               | 5                     |
| 7    | Design               | DF-8 drawings and DF-9 colours approved                                                                       | None                  |
| 8    | Interface            | Outcomes, question and hold lines, the settings card and the approval check                                   | 6, 7                  |
| 9    | Manual check         | One batch on the real VM agents                                                                               | 8                     |
| 10   | Sync and archive     | Specs synced and change archived                                                                              | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                       | Task/checklist coverage | Why this boundary is sensible                                                                                                                                                                                                          | Prerequisites and merge order | Base, branch and subject                                                                                                                                            | Verification and merge gates                                                                                                                                                                                  |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The rule and the optional contract additions, which nothing consumes yet                                                                                                                        | 1                       | Pure functions and optional fields land alone without changing behaviour                                                                                                                                                               | None                          | Base `main`; branch `feat/bi-071-decide-fields-from-confidence-contracts`; subject `feat(bi-071-decide-fields-from-confidence): add the value outcome rule`         | `pnpm contracts:check`, `pnpm typecheck`, review, CI green                                                                                                                                                    |
| PR-B   | Settings, material checks, field questions and their answers, the facts' currentness, holds, Review's issues, preparation and the projections, the new packs, the cutover and the sequence test | 2, 3, 4, 5, 6           | The point where Examine's instructions and the outcome change; every reader of the outcome, and a minimal accurate display, change with it, so no merged state asks without holding or shows an accepted value as needing confirmation | PR-A merged                   | Base `main`; branch `feat/bi-071-decide-fields-from-confidence-server`; subject `feat(bi-071-decide-fields-from-confidence): decide each value from its confidence` | `pnpm typecheck`, `pnpm test:frontend`, `pnpm build`, the named integration and functional files locally, the sequence test at `TEST_PROFILE=deep`, full PostgreSQL and process tiers in CI, review, CI green |
| PR-C   | The approved display in Review, Processing › Examine and Settings › Agents, with a demo recording                                                                                               | 7, 8                    | Interface work with its own review and visual evidence                                                                                                                                                                                 | PR-B merged; DF-8, DF-9       | Base `main`; branch `feat/bi-071-decide-fields-from-confidence-display`; subject `feat(bi-071-decide-fields-from-confidence): show outcomes, questions and holds`   | `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, the end-to-end journeys touched, review, CI green                                                                                                   |
| PR-D   | The live VM check's findings and any pack wording fix they call for                                                                                                                             | 9                       | Needs a real VM run and Mitch's go-ahead; must not hold PR-C                                                                                                                                                                           | PR-C merged                   | Base `main`; branch `docs/bi-071-decide-fields-from-confidence-vm-check`; subject `docs(bi-071-decide-fields-from-confidence): record the live VM check`            | Evidence on the PR, review, CI green                                                                                                                                                                          |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                                                                       | 10                      | Closes the change once all delivered work has merged                                                                                                                                                                                   | Every other bundle merged     | Base `main`; branch `docs/bi-071-decide-fields-from-confidence-archive`; subject `docs(bi-071-decide-fields-from-confidence): sync specs and archive`               | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                                                                   |

## 1. The rule and the contract additions

- PR delivery: PR-A.

- Outcome: `valueOutcome` exists with vectors for both tables in design D1; Examine's fact fields and identity accept question material and undetermined fields; the settings shape exists. Nothing reads them yet.

- Scope and approach: `contracts/src/` beside `value-evidence.ts` and the Examine schemas in `processing.ts`; the settings fields in `agents.ts` stay out of the active `AgentSettings` until task 2, so the server and frontend still build unchanged (BI-070's D11 rule).

- Prerequisites: None.

- Acceptance: design D1 to D4; "Each agent value's outcome is worked out by the app", "Accepted and provisional values", "Values the app cannot use as given", "Outputs without a level keep today's handling", "Agent tags are suggestions", "The field model chooses each value once" and "Asked and holding values".

- TDD approach: RED vectors for every table row, an operator value, an answered question, both settings and a Research value, failing because the function does not exist; GREEN by writing it.

- Verification: `pnpm contracts:check`, `pnpm typecheck`.

- Risks and decisions: none.

- [x] 1.1 Confirm the Examine schemas, `sourcesSummary` and the settings contract are as the design describes.

- [x] 1.2 RED: add SHA-256 known-answer vectors; add contract vectors for a scalar stock field's operator value (packaging, date code, condition; never tags, whose suggestions survive any tag selection) from each `decided` case (set, cleared, unknown, an inherited set default) taking rule 1 over every agent value, and an inherited default that is not set leaving the agent's value in play; add a contract test that walks every registered output schema for `confidence` properties and checks `lotFields` places each (an outcome or shown only); contract vectors for Research's aliases and cross-references shown only; and contract vectors for `lotFields` over Research's catalogue output (each value with a level, including the name, at each level; one not applicable to the chosen record and the type, each shown only and never blocking; the datasheet getting no outcome), and further vectors, including values meeting several rules at once (conflict, importance, importability, an MPN or manufacturer before and after Match settles with its counterpart blank, at High, Medium and Low and from Examine or Research, an Examine pair taken from two candidates whose confirmation searches again, a Research MPN against searched keys of an MPN, an MPN and manufacturer, an NSN only, and each Low setting), for `lotFields` (merged-identity selection, `maker`, typed alternatives, the import mappings, which fields ask) and for `valueOutcome` (both parts of every table row), and the new schema shapes, and run them failing.

- [x] 1.3 GREEN: write a synchronous SHA-256 in `contracts` (checked against known vectors), `lotFields` and `valueOutcome`, the question material, the identity's `undetermined` and `questions`, `fieldBasis` (the opaque basis for a stock question and the identity basis for an MPN or manufacturer question, over both fields from `lotFields` plus each asked step), the question projection carrying it, the `FieldBasis` shape (lot and the echoed basis) that `CaptureEdit` gains in task 3.4 with its check, and the `field_question_changed` refusal carrying the current questions, and the settings fields as unregistered additions. The brief's identity and facts entries are typed by the kinds they hold, so `ProcessingInputV7` stays within the validator's limits (notes).

- [x] 1.4 Verify the contract, typecheck and build gates.

## 2. The settings

- PR delivery: PR-B.

- Outcome: `low_confidence` and `important_fields` are stored, saved with Settings › Agents and read by the server.

- Scope and approach: a migration adds both columns with defaults; `agents/settings.service.ts` saves them under the page's revision and lock; `AgentSettings` gains them; the frontend's page draft carries them without a control yet (task 8 adds it).

- Prerequisites: 1.

- Acceptance: "Settings decide doubtful values" (the saving half); design D3.

- TDD approach: RED a save-and-read integration test and a refused stale save; GREEN.

- Verification: `intake-server/src/agents/settings.service.save-receipts.integration.test.ts`, extended; `pnpm typecheck`; `pnpm test:frontend` for the draft.

- Risks and decisions: none.

- [x] 2.1 RED: extend the settings integration tests for both fields, their defaults and a stale save.

- [x] 2.2 GREEN: the migration, the contract registration, storage, save and read.

- [x] 2.3 Carry the fields through the frontend's page draft so a save keeps them.

- [x] 2.4 Verify the settings flow's tests and the typecheck.

## 3. Field questions, answers, packs and the cutover

- PR delivery: PR-B.

- Outcome: Examine's publish refuses a doubtful field without material; each asked field shows a question worked out from the field model; an answer, checked against its `basis`, sends the field's capture edit; Examine's packs ask for the material; existing batches are removed.

- Scope and approach: `agents/tools/handlers.service.ts` (`publish` and the ask dedupe), `fieldQuestion` in `contracts` (design D5), the field-question figure route beside `media/content.service.ts` and the `processing_proposal_figure` reference table with the sweep's reference check, the field-questions read and its own size limit (DF-13), Review's identity confirmation opened prefilled from an identity question and carrying its `basis`, `confirmedIdentifiers` for a drafted manufacturer, a field-answer route for quantity and stock fields beside `processing/sessions/session-answers.service.ts` reusing Review's Confirm edits (design D6), Needs you's projection (`attention/projection.ts`), the pack and guide migration and pinned digests. Also `CaptureEdit.field_basis` and its check in `capture/capture.service.ts`, and the Part-start form in `frontend/src/components/review/records/`.

- Prerequisites: 2.

- Acceptance: "Examine gives question material for a doubtful field", "An identity can say a field could not be determined", "A doubtful field's question is worked out from its fact", "A field question's step", "A field question's assumption follows the outcome", "A field question offers only importable values", "The operator's value ends a field question", "A stale field answer is refused", "Field questions take no room from the batch's results", "MPN and manufacturer are answered in Review", "An identity answer can start the Part", "A field question counts as asked", "A field answer becomes the accepted value"; design D4 to D6 and D11.

- TDD approach: RED integration tests for each refusal, each change to the model that changes or ends a question, a stale `basis`, each answer effect (quantity, a stock field, an identity answer requesting the search, "Keep", a non-number) and the dedupe; GREEN.

- Verification: `intake-server/src/agents/session/examine-lead.integration.test.ts` and `intake-server/src/agents/session/sessions.service.functional.test.ts`, extended; the pack digest test; the named files locally, full tiers in CI.

- Risks and decisions: the cutover removes every batch; the PR names the rows (design "Migration").

- [x] 3.1 RED: integration tests for the two publish refusals.

- [x] 3.2 RED: integration tests for figures (queued and referenced at publish, served by proposal, field and index, kept by the render sweep while unanswered, requeued after a removed photo as question figures are, left out when removed); Review's Needs answer count and filter, the header count, Processing's per-lot count and Needs you listing an asked field and dropping it once answered, and the field-questions read (DF-13): question material and figures not charged to the batch's results, many fields with material published without a refusal, the questions served by their own route and absent from the Processing snapshot, and no records within the result budget asking more than the read's own limit holds; that a field's question changes or ends with a newer record, a Research value (accepted or provisional), an operator edit, a Review confirmation and a Match decision; that an answer with an old `basis` is refused as changed; and that Needs you lists field questions.

- [x] 3.3 RED: tests for each step shape (two to six values, more than six, one or none), long candidate reasons, answering a structured packaging alternative by its index in the model, an agent value or alternative the operator edit refuses shown in `read_as`, never offered (including "Keep") and never the assumption, `read_as` at its limits (eight entries of 80 characters, the projection allowance test included), with a typed answer whose assumption still follows the outcome when none qualifies, identity candidates offered before Match settles and a typed answer the capture edit refuses refused as invalid, the assumption for a Low quantity of 50 under each Low setting ("Uses 50 until answered" when provisional, "Held until answered" when holding) and an undetermined important quantity with no alternatives ("Held until answered"), a single Low quantity of 50 with no alternatives as a number step under each Low setting ("Uses 50 until answered" / "Held until answered"), an unmappable provisional condition ("Left blank until answered"), a typed quantity of 2.5 accepted and "about a hundred" refused by Review's `Quantity` validation, a later stage's ask about a field the operator answered (or edited) refused as asked twice when it cites the original or a newer photo without a conflict, and allowed when it names one; a preview and an ask replacing its own open question not checked, each answer's capture edit, an identity question on a lot with no Part opening Review's Part start prefilled with the choice (under both Low settings, the held one with no Research category so the operator gives it) and sending `start_part` with `field_basis`, a stale `field_basis` on `start_part` and on `set_mpn` refused with no Part or record change, an MPN asked with the manufacturer accepted and nothing changed, sending the basis echoed from the question projection, applied, the manufacturer changed by Research while only the MPN was asked refused, the form shown on a lot with no Part when Confirm all is blocked, the form on a lot linked to a Part with no spec sending a `part` create with the manufacturer and a current `field_basis` (and a stale one refused with no change), a drafted manufacturer before the start, an identity question opening Review's identity confirmation prefilled with the chosen candidate and changing nothing until confirmed, an identity answer refused for a changed `basis` on either field, confirming an already-searched identity without a new search, an identity answer with a drafted manufacturer recording the correction and searching, and the dedupe across both kinds of question.

- [x] 3.4 GREEN: `fieldQuestion` in the projections and Needs you, the field-answer route, `CaptureEdit`'s optional `field_basis` and its check in `capture.service.ts` under the capture lock, and the Part-start form for a lot with no Part or a Part with no spec (prefilled, with a category picker, sending `start_part` or a `part` create) in its minimal form.

- [x] 3.5 GREEN: the publish checks and the answer effects.

- [x] 3.6 Replace Examine's pack and guide rows and the pinned digests; state the cutover in the PR.

- [x] 3.7 Fix the shared-Part `field_basis` limit (with or without a spec) (design risks), or file it as a Low `known-issue` and list it in the PR body.

- [x] 3.8 Verify the named tests, the flows `processing-examine` and `agent-question-answer`, and the build.

## 4. The facts' currentness and the identity hold

- PR delivery: PR-B.

- Outcome: an operator's quantity no longer makes the facts stale, nor an agent's open quantity question make them provisional; `matchGate` holds Research and Images on a doubtful identity and never holds Match's search.

- Scope and approach: `processing/currentness.service.ts` (`fieldsSuperseded`), `processing/read.service.ts` (the provisional check), `processing/match/gate.service.ts`, and the settings reads its callers already make.

- Prerequisites: 3.

- Acceptance: "Quantity questions and corrections reach the facts" (modified), "A doubtful identity holds Research and Images, not Match", "An identity nobody can settle stops holding", "Identify then continue" (modified), "Identity amendments update the lot" (modified); design D7 and D8.

- TDD approach: RED tests that a quantity edit and answer leave the facts current, and that the gate holds and releases; GREEN.

- Verification: `intake-server/tests/processing/facts-identity-sequence.integration.test.ts`, updated; `intake-server/tests/processing/stage-briefs.functional.test.ts` and `intake-server/tests/processing/match.integration.test.ts`, extended.

- Risks and decisions: every gate caller must hold on the new reason; the test covers the claim, the turn start and the send. Identify-mode Research is not held (DF-10).

- [x] 4.1 RED: the facts stay current after an operator's quantity and its answer; the existing sequence test's invariant is updated.

- [x] 4.2 RED: the gate holds full-mode Research and Images for a Low MPN or manufacturer under the hold setting and for an undetermined one until Match settles, releases on the answer, a Match decision or (for an undetermined field, or an MPN or manufacturer whose counterpart is blank) Match settling with the question still shown, and holds neither Match nor identify-mode Research; full mode after an identify-mode search waits while a field holds.

- [x] 4.3 GREEN: currentness and the gate.

- [x] 4.4 Verify the named tests and the flows `processing-rework`, `processing-stages` and `processing-match`.

## 5. Review, preparation and the projections

- PR delivery: PR-B.

- Outcome: the records and Processing projections carry each value's outcome; Review raises `value_unconfirmed` and `field_unanswered` for `/7` lots and keeps `quantity_required` for earlier ones; preparation plans accepted values and approval refuses a changed plan.

- Scope and approach: `contracts/src/records-projection.ts` and its stock and proposed helpers, `processing/read.service.ts`, `review/model.ts`, `review/media/media-material.service.ts` (`materializeWithMedia`), `review/approve-preparation.service.ts`; a minimal accurate display in Review › Records and Processing › Examine (an "Unconfirmed" marker on provisional values only, the "confirm to use" copy only where it is true, a plain question line with Answer), so no merged state shows accepted values as needing confirmation; PR-C replaces it with the approved display.

- Prerequisites: 4.

- Acceptance: "Agent values fill records by their outcome", "Existing Part gap fills still need confirmation", "An agent-made Part starts with Confirm all", "Doubtful values block approval", "Other provisional values wait for confirmation", "Accepted values reach the plan", "Accepted stock details follow the operator's path", "A changed agent value voids the lot's review", "Agent-attributed lot writes stay within draft authority" (modified); design D8 and D9.

- TDD approach: RED contract tests for the projections' outcomes, and integration tests for each issue, the plan and the stale refusal after a setting change; GREEN.

- Verification: `intake-server/tests/records/record-edits.integration.test.ts`, `intake-server/src/review/manual.functional.test.ts` and `intake-server/src/processing/processing-suggestions.functional.test.ts`, extended or updated; `pnpm test:frontend`.

- Risks and decisions: preparation now reads the rule; a mismatch with the projection would show a value Review fills but the plan omits. The sequence test checks both.

- [x] 5.1 RED: projection contract tests for each used state with and without a question, a batch default packaging neither asked nor blocking on an inheriting lot, a Medium Research parameter neither blocking nor planned until confirmed while a Medium condition blocks, a Research MPN on a started Part with no MPN neither blocking nor planned, an unstarted agent-made Part showing every value proposed with `part_choice_required` until Confirm all writes accepted and provisional values, never held ones, as the operator's, and a provisional Examine MPN settled by Confirm all ending its `value_unconfirmed` and question, accepted stock details prepared by the operator's path: planned where stock details are applied, left out with `stock_details_unapplied` where not, and, if `bi-043-import-parity-with-cli` task 5 has landed, blocking on a deployment that cannot apply them as the operator's do (the quantity planned in every case), a newer output changing a used value or its state voiding the lot's and Part's review, while a republish with the same values (a new proposal ID) keeps it, and a `/6` lot's fact bytes unchanged, an Images output getting no outcome and still needing confirmation before preparation, a Low observation reading getting no outcome and not blocking approval, a Research value for an existing Part shown only and not blocking approval, NOS signals at every level (High with and without sources, Medium, Low, conflicting) shown as a suggestion that is not planned or blocking, Add sending `add_tags`, no suggestion when the lot's tags include NOS, and Add then removal then a fresh read and preparation showing the suggestion again with no NOS planned, the same for an NSN tag at High, an NSN at any level never planned unless added, an unconfirmed existing-Part gap fill at High neither planned nor blocking and a confirmed one planned, and a High value that cannot be imported as given staying provisional and out of the plan.

- [x] 5.2 RED: a settings save during preparation and approval (read once with the row lock); Review's two issues, `quantity_required` kept for `/6` and for a `/7` lot with no quantity, the plan's accepted values and the stale refusal after a setting change.

- [x] 5.3 GREEN: the projections, Review's material, preparation and approval.

- [x] 5.4 RED then GREEN: component tests for the minimal display (an accepted value shows no confirm prompt; a provisional one is marked "Unconfirmed"; an asked field has a question line with Answer), then build it.

- [x] 5.5 Verify the named tests and the flows `review-lots-records`, `approval-prepare` and `capture-proposed-values`.

## 6. Sequence test

- PR delivery: PR-B.

- Outcome: the seeded sequence test in design "Verification strategy" runs with its invariants.

- Scope and approach: a new integration test beside `intake-server/tests/processing/facts-identity-sequence.integration.test.ts`, its generator injecting events between the lead's tool calls as well as between turns, printing the seed and sequence on failure.

- Prerequisites: 5.

- Acceptance: the invariants listed in the design hold after every step at the deep profile.

- TDD approach: the invariants are written first; any failure found becomes a hand-written regression.

- Verification: the test at the default profile and at `TEST_PROFILE=deep`.

- Risks and decisions: none.

- [x] 6.1 Write the generator (including Confirm all, and a Part start or `part` create from an identity answer with a current or stale `field_basis`) and the invariants, including those for a Part with no spec.

- [x] 6.2 Run the seed search at `TEST_PROFILE=deep`; add a regression for each failure found and fix it.

## 7. Approve the rest of the display

- PR delivery: PR-C.

- Outcome: DF-8 and DF-9 are settled: Settings › Agents' card, the approval check, both themes and the line colours are drawn on the board and approved by Mitch.

- Scope and approach: the design canvas, board "Confidence and sources on every value"; recorded in `notes.md`.

- Prerequisites: None; it can run beside tasks 1 to 6.

- Acceptance: Mitch's approval recorded with its date.

- TDD approach: not applicable; the evidence is the approval.

- Verification: the notes entry.

- Risks and decisions: DF-8, DF-9.

- [ ] 7.1 Draw the settings card, the approval check, the dark theme and the colour options on the board.

- [ ] 7.2 Record Mitch's choices in `notes.md` and fold them into the design and the `ui-design-system` delta.

## 8. Show outcomes, questions and holds

- PR delivery: PR-C.

- Outcome: Review › Records, the parameter table, Processing › Examine, Settings › Agents and the approval check show the approved display; Answer shows the question in place.

- Scope and approach: `frontend/src/components/review/records/` (`FieldSourceChip`, `ProposedValues`, `ParameterMatrix`), `processing/LotFields.tsx`, `settings/` (a new card with `FieldMark` keys), the issue panel; two status tokens if DF-9 goes that way.

- Prerequisites: 6, 7.

- Acceptance: "A value's outcome shows on the value", "Questions and holds show under the row", "Examine shows each lot's fields" (modified), "Settings decide doubtful values".

- TDD approach: RED component tests for each state, the sub-row, the settings card and the approval check; GREEN.

- Verification: `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`; `frontend/src/App.capture-review.feature.test.tsx`, `e2e/journeys/review-apply.spec.ts` and `e2e/journeys/settings.spec.ts`, extended; a demo recording on the PR.

- Risks and decisions: none beyond DF-8 and DF-9.

- [ ] 8.1 RED: component tests for the provisional, held, question and hold states, the popover's "not imported unless confirmed" for a provisional value that does not block, and the table sub-row.

- [ ] 8.2 GREEN: Review › Records, the parameter table and the Part-start form's final display, including a Part's provisional values in their own fields and the parameter table, marked unconfirmed (PR-B lists them only as proposed), and the Lots view's estimate texts, which still ask to accept an accepted quantity.

- [ ] 8.3 GREEN: Processing › Examine, with "Question open" in place of "Provisional".

- [ ] 8.4 GREEN: the settings card and the approval check.

- [ ] 8.5 Verify the frontend checks, the journeys and the demo recording.

## 9. Live VM check

- PR delivery: PR-D.

- Outcome: one batch on the real VM agents shows Examine giving material for its doubtful fields, the app asking and holding as planned, and how many values come back High.

- Scope and approach: as BI-070's task 8; findings in `notes.md`, evidence on the PR.

- Prerequisites: 8; Mitch's go-ahead for the run.

- Acceptance: the findings recorded; any defect filed as a known issue.

- TDD approach: not applicable; a manual check.

- Verification: the PR's evidence.

- Risks and decisions: provider behaviour varies by model.

- [ ] 9.1 Run the batch and record the findings.

- [ ] 9.2 Fix pack wording the findings call for, or file known issues.

## 10. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-071-decide-fields-from-confidence`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 10.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 10.2 Run `pnpm openspec:overlap --change bi-071-decide-fields-from-confidence`, then sync the delta specs into the main specs.

- [ ] 10.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
