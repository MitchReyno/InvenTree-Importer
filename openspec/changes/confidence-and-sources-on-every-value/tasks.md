# Implementation and delivery tasks

## Plan context

- Change name: `confidence-and-sources-on-every-value` (appears in every delivering branch and commit/PR subject).
- Linked items: [BI-070 — Confidence and sources on every value](../../../docs/PLANNED_FUNCTIONALITY.md#bi-070--confidence-and-sources-on-every-value).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas under [specs/](specs/) for `processing-agent-sessions`, `processing-stage-pipeline`, `processing-lot-forming`, `review-records`, `processing-workspace` and `ui-design-system`.
- Reuse decision: no package. Facts are proposals of a new kind, an Examine value cites observations for its regions, and the display extends the existing source chip.
- Open before delivery: the rest of the display drawings (task 6.3), before PR-C. CS-2 was decided on 2026-12-19 and is recorded in [notes.md](notes.md). CS-1 and CS-3 to CS-6 were decided on 2026-12-18 and are recorded in [design.md](design.md#risks-and-open-decisions).

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                  | Outcome                                                                                                       | Prerequisites         |
| ---- | --------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------- |
| 1    | Contract              | The confidence type, the two Examine schemas (unregistered) and the sources-summary function exist with tests | None                  |
| 2    | Contract              | The kinds are registered, `confidence` is required, and the projections read them                             | 1                     |
| 3    | Server behaviour      | Sessions publish the new kinds; a lot's facts record supersedes its earlier one; readers follow               | 2                     |
| 4    | Migration and cutover | Packs and guides ask for the new outputs; old kinds and their readers are removed                             | 3                     |
| 5    | Test                  | Seeded sequence test of facts, identity and rework                                                            | 3                     |
| 6    | Design                | The display's look is approved                                                                                | CS-2                  |
| 7    | Interface             | Confidence and sources are shown in Review, Processing and Capture                                            | 4, 6                  |
| 8    | Manual check          | One batch on the real VM agents                                                                               | 7                     |
| 9    | Sync and archive      | Specs synced and change archived                                                                              | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                           | Task/checklist coverage | Why this boundary is sensible                                                                                                                                                 | Prerequisites and merge order | Base, branch and subject                                                                                                                                                                        | Verification and merge gates                                                                                                                                                                                  |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Types and pure functions nothing consumes yet: `Confidence`, the two Examine schemas as unregistered objects, the sources-summary function                                          | 1                       | The active contract unions have exhaustive consumers, so only unregistered additions can land alone (design D11); every package still builds and no session behaviour changes | None                          | Base `main`; branch `feat/confidence-and-sources-on-every-value-contracts`; subject `feat(confidence-and-sources-on-every-value): add the confidence type, Examine schemas and sources summary` | `pnpm contracts:check`, `pnpm test:intake`, `pnpm typecheck`, review, CI green                                                                                                                                |
| PR-B   | The contracts register the new kinds and require `confidence`, and the server and the frontend switch to them together; packs replaced; old kinds removed; existing batches removed | 2, 3, 4, 5              | The one point where stored shapes change, so the cutover, its migration and its sequence test land together                                                                   | PR-A merged                   | Base `main`; branch `feat/confidence-and-sources-on-every-value-server`; subject `feat(confidence-and-sources-on-every-value): publish Examine facts and one confidence level`                  | `pnpm typecheck`, `pnpm test:frontend`, `pnpm build`, the named integration and functional files locally, the sequence test at `TEST_PROFILE=deep`, full PostgreSQL and process tiers in CI, review, CI green |
| PR-C   | The approved display in Review, Processing › Examine and observation readings, with a demo recording                                                                                | 6, 7                    | Interface work with its own review and visual evidence                                                                                                                        | PR-B merged; CS-2 approved    | Base `main`; branch `feat/confidence-and-sources-on-every-value-display`; subject `feat(confidence-and-sources-on-every-value): show confidence and sources on every value`                     | `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, the end-to-end journey touched, review, CI green                                                                                                    |
| PR-D   | The live VM check's findings and any pack wording fix they call for                                                                                                                 | 8                       | Needs a real VM run and Mitch's go-ahead; must not hold PR-C                                                                                                                  | PR-C merged                   | Base `main`; branch `docs/confidence-and-sources-on-every-value-vm-check`; subject `docs(confidence-and-sources-on-every-value): record the live VM check`                                      | Evidence on the PR, review, CI green                                                                                                                                                                          |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                                                           | 9                       | Closes the change once all delivered work has merged                                                                                                                          | Every other bundle merged     | Base `main`; branch `docs/confidence-and-sources-on-every-value-archive`; subject `docs(confidence-and-sources-on-every-value): sync specs and archive`                                         | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                                                                   |

## 1. Types and the sources summary

- PR delivery: PR-A.

- Outcome: `contracts` exports the `Confidence` type, the `examine-identity/2` and `examine-facts/1` schemas as objects that no union or registry names yet, and a function that builds a value's sources summary.

- Scope and approach: `contracts/src/value-evidence.ts` (`Confidence`, with agent-visible descriptions of each level, beside `SourceAgreement`, which stays), the two Examine schemas in `processing.ts` beside `ExamineIdentityV1` (a new module would form an import cycle with PR-B's registration; see [notes.md](notes.md#pr-a-the-types-the-examine-schemas-and-the-sources-summary-task-1)) (values that name sources by reference, the required quantity basis, "could not determine"), a new module for the summary function (`count`, `kinds`, `conflict`, design D2 and D7), and builders beside the contract tests under `contracts/tests`. Nothing existing changes shape, so no session, projection or consumer is affected. Design D1, D3, D4 and D11.

- Prerequisites: None.

- Acceptance: the `processing-agent-sessions` scenarios "Quantity with no source", "Illegible date code" and "An identity field among the facts", as schema refusals with a valid control beside each; the summary for no sources, counted kinds, a declared conflict and a refinement.

- TDD approach: RED with contract tests of each schema's accepted and refused vectors and of the summary's hand-written expectations, failing because the modules do not exist.

- Verification: `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`, `pnpm typecheck`.

- Risks and decisions: an unregistered schema can drift from its later registration; task 2 registers these same objects without editing them, or records why in `notes.md`. If `pnpm lint:unused` refuses exports that only tests use, this task is delivered in PR-B instead and PR-A is dropped; record that in `notes.md`.

- [x] 1.1 Confirm the fields and readers in [proposal.md](proposal.md#current-behavior-and-evidence) against current source, and start `notes.md`.

- [x] 1.2 RED: contract tests for the type, the two schemas and the summary function.

- [x] 1.3 GREEN: the modules and builders.

- [x] 1.4 Run the checks above.

## 2. Register the kinds and project them

- PR delivery: PR-B.

- Outcome: the new kinds are in the active contract, `confidence` is required on every agent value, and the records projections read the identity and the lot's facts with a sources summary on each value.

- Scope and approach: `contracts/src/processing.ts` (register the kinds, `valueEvidence` requires `confidence`, `alternatives` on Research's sourced values, a listed web page as a Research value source, evidence siblings for the MPN and manufacturer of `research-identity/1`, and confidence on its aliases and cross-references), `evidence-observations.ts` (readings with `confidence`, required in the `record_observation` arguments), `brief.ts` (a `facts` entry), `records.ts` (`confidence` and `sources` on proposed values and step origins), the schema registry in `index.ts`, and `records-proposed.ts`, `records-projection.ts` and `records-stock.ts`. `mpnCandidate` gives the winning MPN and manufacturer their confidence and sources from the proposal behind them, in place of today's empty evidence for a merged value, and keeps each differing losing value for the conflict display, whether the winner is Research's catalogue value or the merged identity. The generated files under `contracts/generated` are regenerated. `lotEstimate` looks for the lot's facts record. `examine-identity/1` and `agreement` are removed in task 4 of the same PR. Design D1, D2, D5 and D7.

- Prerequisites: task 1.

- Acceptance: the `processing-agent-sessions` scenario "A reading without a level"; the `review-records` scenarios "A value with no sources", "Two stages disagree", "Research's catalogue disagrees with Examine", "A refinement is not a conflict" and "Sources counted by kind".

- TDD approach: RED with projection vectors whose expected summaries are written out by hand.

- Verification: `pnpm --filter @invimport/contracts test`, `pnpm contracts:check`. The workspace typechecks only with task 3, which ships in the same PR.

- Risks and decisions: the cross-stage rule compares Research's amended identity fields with Examine's under identifier normalisation, with the extension rule of design D2; any field with no normalisation is compared as trimmed text and the limit is recorded in `notes.md`.

- [x] 2.1 RED: projection tests for the summary on each value, a declared conflict, a cross-stage conflict, an operator value and an undetermined field.

- [x] 2.2 GREEN: the registrations, the required level and the projections.

- [x] 2.3 Run the checks above.

## 3. Publishing, currentness and readers

- PR delivery: PR-B.

- Outcome: Examine publishes `examine-identity/2` and `examine-facts/1`, every agent value carries a level, and every server reader follows.

- Scope and approach: `agents/tools/stage-outputs.ts` (`STAGE_KINDS`, `VALUE_FIELDS`), `agents/tools/handlers.service.ts` (the publish checks; a value's source references resolved against the proposal's reliance; the lot check on relied-on observations; the reliance rules between facts and identities; a facts publish that supersedes the lot's earlier record and does not call `onLeadIdentity`; the estimate from the quantity and its basis; a Research value's listed web page), `processing/provenance.ts` (a resolved-source function for history; `proposalCitations` unchanged for Examine, so the publish and retained-read citation checks are untouched), `agents/tools/history-entries.service.ts` (an observation link), `processing/stable-identity.service.ts`, `processing/match/identity-work.service.ts`, `processing/attempts/attempt-currentness.repository.ts` and `proposals.repository.ts` (the lot's current facts record), `processing/match/identity.service.ts` and `keys.ts`, `processing/brief/brief.service.ts` and `brief-removal.service.ts` (the `facts` entry, Research only), `capture/evidence-observations.service.ts`, the synthetic lead and turn. The frontend takes every contract change in the same PR so it still builds, with no new display: `operator/value-evidence.ts`, `components/processing/ProposalDetails.tsx`, `records/parameter-matrix.ts`, `components/operator/LotObservations.tsx`, `processing/brief-view.ts` with `components/processing/brief/BriefContent.tsx` and `BriefIdentities.tsx` (a `facts` entry), `components/processing/ExamineView.tsx` (tells an identity from a facts record) and the fixtures the reader inventory lists. Every file in the inventory's "Readers that change" column for the server and frontend is in this task unless task 4 or 7 names it. `intake-server/ARCHITECTURE.md`, `intake-server/src/processing/ARCHITECTURE.md`, `intake-server/src/agents/ARCHITECTURE.md`, `frontend/ARCHITECTURE.md` and `docs/agent-sessions.md` are updated for the facts record and the reliance rules. Design D3, D4, D8, D10 and D11.

- Prerequisites: task 2.

- Acceptance: the `processing-stage-pipeline` scenarios "A corrected date code", "Quantity no longer determined", "The lot is regrouped", "An identity resting on the facts", "Facts published after a regroup", "The operator corrects the quantity", "A question about the quantity", "Quantity corrected while Research runs" and "The identity is republished"; the `processing-lot-forming` scenario "Estimate from the typed output"; the `processing-agent-sessions` scenarios "A source the record does not rely on", "Another lot's observation", "A web page behind one value" and "Sure of a value whose sources conflict"; a facts record whose quantity cites a label observation publishes, reads back through the retained read and opens its crop from session history; and the 33-lot measurement of design D10.

- TDD approach: RED with integration tests of publishing a lot's facts and reading them back, failing because the kind is refused.

- Verification: `pnpm typecheck`, `pnpm test:intake`, `pnpm lint`, `pnpm test:frontend`, `pnpm build`, and through `pnpm db:intake test:files`: `src/agents/session/examine-lead.integration.test.ts`, `tests/processing/stable-identity.integration.test.ts`, `tests/processing/match.integration.test.ts`, `tests/processing/stage-briefs.functional.test.ts`, `tests/records/record-edits.integration.test.ts` and the new files. The full tiers run in CI.

- Risks and decisions: every read that assumed one Examine proposal per lot is found by search and listed in `notes.md` with whether it filters by kind or by `relies_on`.

- [x] 3.1 Measure the 33-lot case of design D10 with full-size fixture values before any other server work, and stop for a plan revision if it does not fit. It did not fit; design D10 was revised to raise the limits.

- [x] 3.1a Raise the limits as design D10 now says (snapshot 512 KiB, retained results 384 KiB, the input's own 240 KiB constant), add the 33-lot measurement as an integration test against the new budget, and resize the tests that fill a batch to it.

- [x] 3.2 List in `notes.md` each spec delta scenario no task names (scenarios carried over unchanged from the main specs), with the existing test that covers it, and add a test where a changed fixture or contract leaves one uncovered.

- [x] 3.3 Repeat the search behind the [reader inventory](design.md#reader-inventory) and record any reader it does not list, with its change, in `notes.md`.

- [x] 3.4 RED: integration tests for the acceptance scenarios above.

- [x] 3.5 GREEN: the publish path, supersession of the facts record, the estimate and the readers.

- [x] 3.6 Update the synthetic lead and turn, the frontend's readers and the architecture documents.

- [x] 3.7 Run the checks above.

## 4. Packs, old kinds and the cutover

- PR delivery: PR-B.

- Outcome: the Examine and Research packs and guide sections ask for the new outputs, `examine-identity/1` and `agreement` are gone, and the PR says which rows are removed.

- Scope and approach: one migration that replaces the `shared-vm-agent/4` pack rows and affected guide sections (design D6), the digests in `processing/stage-policy.service.ts`, removal of the old schema and field, new wording for `LEAD_INSTRUCTIONS` and `CATALOGUE_GUIDANCE`, which earlier pipelines still send, and for the `propose_lot` and `propose` tool descriptions in `agents/tools/server.ts`, which name the old kind and say a web page cannot be a value source, fixtures and tests that named the old kinds.

- Prerequisites: task 3.

- Acceptance: a session sealed after the migration reads a pack that names `examine-identity/2`, `examine-facts/1` and the confidence levels and never `agreement`; the stored digests equal the pinned ones; no source file names a removed kind.

- TDD approach: the existing pack-digest tests fail first on the new text; a policy test refuses the removed names in `src`.

- Verification: `pnpm test:intake`, `pnpm lint`, and through `pnpm db:intake test:files` the stage-policy and stage-profile test files that check pack digests. The PR body names the removed rows and the command that removes them.

- Risks and decisions: the pack text is agent-facing prose; task 8 checks that real agents follow it.

- [x] 4.1 Confirm no migration since `0044` has replaced a pack or guide row, so this is the first.

- [x] 4.2 Write the pack and guide text and the migration, and pin the digests.

- [x] 4.3 Remove `examine-identity/1`, `agreement` and their readers, and update fixtures.

- [ ] 4.4 Run the checks above and write the cutover statement in the PR body.

## 5. Sequence test of facts and identity

- PR delivery: PR-B.

- Outcome: a seeded sequence test holds the invariants in [design.md](design.md#verification-strategy) over random orders of facts and identity publishes, observation edits, regroups, evidence removal and restore, and successor claims and turns.

- Scope and approach: a new test beside the publish path, built on the test kit's sequence check and registered in the run profiles; its generator injects operator events between the lead's tool calls as well as between turns; its simulated pieces cite the server code they follow. It becomes the `processing-rework` flow's server test in the register.

- Prerequisites: task 3.

- Acceptance: the invariants hold after every step at `TEST_PROFILE=deep`; a hand-written regression exists for each defect the search finds.

- TDD approach: the harness is written against task 3's behaviour; each invariant is shown to fail once under a deliberate fault, restored from a copy.

- Verification: the test file through `pnpm db:intake test:files`, at the default profile and at `TEST_PROFILE=deep`; `pnpm test:obligations`.

- Risks and decisions: none.

- [x] 5.1 Write the generator, the invariants and the register entry.

- [x] 5.2 Prove each invariant detects its fault, and run the seed search at `deep`.

- [x] 5.3 Fold in fixes and regressions for anything found.

## 6. Approve the display

- PR delivery: PR-C.

- Outcome: Mitch has approved how confidence and the sources summary look on the chip, in its popover and in the Examine field list.

- Scope and approach: two or three options on the design canvas, each showing every state (the three levels, a count with kinds, no sources, conflict, operator edit, could not determine), in both themes. The approved option and any departures from [design.md](design.md#d9-the-display-extends-the-source-chip) go in `notes.md`.

- Prerequisites: none; it can run beside PR-A and PR-B.

- Acceptance: a recorded approval naming the option.

- TDD approach: not applicable; this is a design decision.

- Verification: the approval in `notes.md`.

- Risks and decisions: CS-2.

- [x] 6.1 Draw the options and put them to Mitch.

- [x] 6.2 Record the approved option in `notes.md`.

- [ ] 6.3 Draw the chosen option's could-not-determine state, the Examine field list, observation readings and session history, in both themes, and put them to Mitch.

## 7. Show confidence and sources

- PR delivery: PR-C.

- Outcome: every place that shows an agent's value shows its level and sources summary in the approved look, and Processing › Examine lists each lot's fields.

- Scope and approach: `frontend/src/components/ui/SourceChip.tsx` and `SourceChipPopover.tsx`, `operator/value-evidence.ts`, Review's `FieldSourceChip`, `ProposedValues`, `ParameterMatrix` and `records/parameter-matrix.ts`, `components/processing/ExamineView.tsx`, `ObservationReading.tsx`, `ProposalDetails.tsx`, `components/operator/LotObservations.tsx`, and the fixtures and proof pages. Each source in the popover opens its evidence, with the observation's crop where it has one. The confidence colours become tokens in `frontend/src/theme/tokens.json`: a mark colour and a word colour for each level, in both themes, as CS-2 in `notes.md` gives them. Each word token is added to the pairs in `frontend/scripts/check-contrast.cjs` for the grounds the chip sits on.

- Prerequisites: tasks 4 and 6.

- Acceptance: the `ui-design-system` scenarios "Read why a value is trusted", "Attention survives without colour", "No sources" and "A compact chip in a table"; the `processing-workspace` scenario "A lot's fields"; the five `review-records` scenarios as rendered.

- TDD approach: RED with component tests of the chip's states and the Examine field list.

- Verification: `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm typecheck`, `pnpm build`, the Review journey under `e2e/` if it reads a changed label, and a demo recording attached to the PR.

- Carried from PR-B's review (round 7): a Research parameter offered to an existing Part as a fill (`RecordFill`, `existingPartFills` in `contracts/src/records-proposed.ts`) carries only its value and proposal, not its level and sources summary. This task adds them to `RecordFill`, from `citingEvidence` as the proposed values do, and shows them with the fill.

- Risks and decisions: warning noise; if most fixture values show "No sources", check the fixtures cite sources as real agents must and review how the warning is presented; which values require sources is already decided.

- [ ] 7.1 RED: component tests for the chip, the popover and the Examine field list.

- [ ] 7.2 GREEN: the components and their fixtures.

- [ ] 7.3 Run the checks above and record the demo.

## 8. Live VM check

- PR delivery: PR-D.

- Outcome: one batch run on the real VM agents shows Examine and Research giving a level on every value, citing sources on the required ones and using "could not determine" where it applies.

- Scope and approach: a small batch with a legible label, a partly legible one and an item with no markings, run on the personal VM after Mitch agrees to the run. Findings and any pack wording fix go in this PR.

- Prerequisites: task 7.

- Acceptance: every published value has a level; required sources are present; refusals the agents hit are listed with whether the pack or the contract should change.

- TDD approach: not applicable; manual evidence.

- Verification: screenshots and the proposals' values attached to the PR.

- Risks and decisions: a pack wording fix is a new migration with new digests, and batches sealed under the earlier digests are removed again, as in task 4; the PR says so.

- [ ] 8.1 Get Mitch's go-ahead and run the batch.

- [ ] 8.2 Record the findings in `notes.md` and on the PR, and make any pack fix.

## 9. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change confidence-and-sources-on-every-value`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 9.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 9.2 Run `pnpm openspec:overlap --change confidence-and-sources-on-every-value`, then sync the delta specs into the main specs.

- [ ] 9.3 Record final open items in `notes.md`, archive the change and update any functionality index links to the archived path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-index-updates` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
