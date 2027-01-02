# Implementation and delivery tasks

## Plan context

- Change name: `revalidate-stale-lots-in-session` (appears in every delivering branch and commit/PR subject). It has no BI number.
- Related changes: [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) (BI-072), whose interim release this replaces and whose bundles PR-A to PR-E come first; [`bi-071-decide-fields-from-confidence`](../archive/2026-12-24-bi-071-decide-fields-from-confidence/) (BI-071), whose PR-B gives the identity's `undetermined` fields and the review rule; [`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/) (BI-068), which follows this change.
- Artifacts: [proposal.md](proposal.md), [design.md](design.md) and the deltas under [specs/](specs/) for `processing-agent-sessions`, `processing-stage-pipeline`, `processing-match`, `processing-coordination` and `processing-workspace`.
- Reuse decision: no package. Today's `match` item continuation, `effectiveMatch`, `memberBlock` and the control lane carry the lot through an identity change; two new tools and two tables let a session keep or patch an output and close its own questions; the patch applier is about forty lines over the kind's own schema, so no JSON Patch package.
- RV-8 (a stale amendment leaves the lot's identity, [design D14](design.md#d14-a-stale-amendment-leaves-the-identity-rv-8)) was decided on 2026-12-29 and is delivered by #1282's own PR before PR-C. RV-1 to RV-7 were decided by Mitch on 2026-12-21 ([notes.md](notes.md#decisions)); RV-7 means an answer to a question asked before an identity change needs no confirmation.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type                        | Outcome                                                                                                                                                          | Prerequisites                          |
| ---- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 1    | Contract                    | `identity_hold`, `keep_output`'s shapes and patch, `close_question`'s shapes, `unchanged` on the publish result, `kept_from` and the closure on retained records | BI-072 PR-A merged                     |
| 2    | Server                      | The identity revision follows content; an identical identity is not stored                                                                                       | 1; BI-071 PR-B and BI-072 PR-B merged  |
| 3    | Server                      | Sessions work under an identity revision                                                                                                                         | 2; #1282 (RV-8) and BI-072 PR-D merged |
| 4    | Server                      | Lots stay through identity changes, with the hold, the stale notice and the decision notice                                                                      | 3                                      |
| 5    | Server and migration        | A session closes its own questions; questions record their identity revision                                                                                     | 4; BI-072 PR-C merged                  |
| 6    | Migration, cutover and docs | Research's and Images' packs teach the hold and the decision; docs say a lot stays                                                                               | 4, 5; BI-072 PR-E merged               |
| 7    | Test                        | Seeded sequence test of lots staying through identity changes                                                                                                    | 4, 5, 6                                |
| 8    | Server and migration        | `keep_output` and `processing_proposal_kept`                                                                                                                     | 7; BI-072 PR-E merged                  |
| 9    | Frontend                    | Session history and Review name a kept output's source                                                                                                           | 8                                      |
| 10   | Migration and cutover       | Research's and Images' packs teach `keep_output`                                                                                                                 | 8                                      |
| 11   | Test                        | The sequence test covers keeping                                                                                                                                 | 8, 10                                  |
| 12   | Manual check                | One batch on the real VM agents                                                                                                                                  | 11; BI-072 PR-F merged                 |
| 13   | Sync and archive            | Specs synced and change archived                                                                                                                                 | Every other PR merged; BI-072 archived |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                             | Task/checklist coverage | Why this boundary is sensible                                                                                                                         | Prerequisites and merge order                                                                                                                                                                                                                                                                                            | Base, branch and subject                                                                                                                                                      | Verification and merge gates                                                                                                                               |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | The contract additions, which nothing consumes yet                                                                                                    | 1                       | Optional fields and a new kind land alone without changing behaviour                                                                                  | BI-072 PR-A merged (both add `RevisionChange` kinds)                                                                                                                                                                                                                                                                     | Base `main`; branch `feat/revalidate-stale-lots-in-session-contracts`; subject `feat(revalidate-stale-lots-in-session): add the hold and keep_output to the contracts`        | `pnpm contracts:check`, `pnpm typecheck`, review, CI green                                                                                                 |
| PR-B   | The identity revision follows what the identity says, and the lead's identical identity stores nothing                                                | 2                       | Removes the unchanged-republish release on its own, with no pack change or cutover                                                                    | PR-A merged; BI-071 PR-B merged (the identity's `undetermined`); BI-072 PR-B merged (its identity basis, which "current" reads)                                                                                                                                                                                          | Base `main`; branch `feat/revalidate-stale-lots-in-session-identity-content`; subject `feat(revalidate-stale-lots-in-session): count identity revisions by content`           | `pnpm test`, the named integration files locally, the full PostgreSQL tier in CI, review, CI green                                                         |
| PR-C   | Lots stay in their sessions through every identity change: the revision pin, the hold, the notices, `close_question`, the packs and the sequence test | 3, 4, 5, 6, 7           | The whole replacement of release: removing release without the pin, the hold or the packs would leave sessions working on a lot they cannot store for | PR-B merged; #1282 merged (RV-8, a stale amendment leaves the identity); BI-072 PR-C merged (blocking questions, flags, the response paragraph in the packs); BI-072 PR-D merged (the quiet class, its notices' response wording, the append-once helper); BI-072 PR-E merged (its pack replaces the same Research rows) | Base `main`; branch `feat/revalidate-stale-lots-in-session-keep-lots`; subject `feat(revalidate-stale-lots-in-session): keep a lot in its sessions when its identity changes` | `pnpm test`, the named integration and functional files locally, the sequence test at `TEST_PROFILE=deep`, the full tiers in CI, review, CI green          |
| PR-D   | A session keeps an earlier output, whole or patched: the tool, its table, its display and its pack wording; the sequence test covers it               | 8, 9, 10, 11            | The redo choice, whole, on top of PR-C                                                                                                                | PR-C merged; BI-072 PR-E merged (value references a kept Research output is checked against)                                                                                                                                                                                                                             | Base `main`; branch `feat/revalidate-stale-lots-in-session-keep-output`; subject `feat(revalidate-stale-lots-in-session): let a session keep an earlier output`               | `pnpm test`, `pnpm test:frontend`, `pnpm build`, the named files locally, the sequence test at `TEST_PROFILE=deep`, the full tiers in CI, review, CI green |
| PR-E   | The live VM check and any pack wording fix it calls for                                                                                               | 12                      | Needs a real VM run and Mitch's go-ahead; must not hold PR-D                                                                                          | PR-D merged; BI-072 PR-F merged (its answer on steered items read alongside)                                                                                                                                                                                                                                             | Base `main`; branch `docs/revalidate-stale-lots-in-session-vm-check`; subject `docs(revalidate-stale-lots-in-session): record the live VM check`                              | Evidence on the PR, review, CI green                                                                                                                       |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                             | 13                      | Closes the change once all delivered work has merged                                                                                                  | Every other bundle merged; BI-072 archived, so the MODIFIED blocks drafted from its delta are re-copied from the main specs                                                                                                                                                                                              | Base `main`; branch `docs/revalidate-stale-lots-in-session-archive`; subject `docs(revalidate-stale-lots-in-session): sync specs and archive`                                 | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                |

## 1. The contract additions

- PR delivery: PR-A.

- Outcome: the `identity_hold` change kind, `SessionKeepOutputArgs` with its `OutputPatch` and its result, `SessionCloseQuestionArgs` and its result, an optional `unchanged` on the publish result, an optional `kept_from`, `kept_under` and `patched_fields` on the retained proposal, an optional `identity_revision` and `closure` on the retained question, the `open_question` and `open_flag` change kinds, and an optional `identity` on the answer payload exist with vectors. Nothing reads them yet.

- Scope and approach: `contracts/src/sessions.ts` (`RevisionChange`, the publish result, the keep and close tools' shapes and their names where the session tool list is declared), `contracts/src/processing.ts` (`RetainedSessionProposal`, the retained question), a pure `applyOutputPatch(value, patch)` beside the shapes, so the server and the tests share one applier. No builder: nothing would call one until PR-C and PR-D, which add any their tests need. Every exhaustive `switch` over `RevisionChange` in other packages gets `identity_hold` as a no-op, so the server and frontend build unchanged. The existing `identity` change already allows `from` equal to `to` and an empty `fields`; a vector pins that.

- Prerequisites: BI-072 PR-A merged.

- Acceptance: design D5's, D6's and D8's shapes; the applier's vectors.

- TDD approach: RED schema cases, each refusal beside a valid control: `identity_hold` without a lot; `keep_output` without `proposal_id`, with extra properties, with a `relies_on` over the contract's limits, with 65 operations, a path of nine segments, a segment with a capital letter, an index of 100, and a segment `contrast_clip_permille` accepted (control); every member name, depth and array length of `research/1` and `images/1` fitting the path's limits; `close_question` with an unknown reason and with a 501-character note; the applier's set, replace, append at the length, remove with later elements moving up, and its refusals of a missing parent, an index past the length and a path starting at `schema_version`, `subject_id` or `relies_on`, with expected values written out; `unchanged` only as `true`; an `identity` change with equal revisions and no fields accepted; an `identity` change naming `aliases` (an operator's SKU change) and `mpn` (an MPN newly marked undetermined) accepted, and one naming `other_identifiers` refused, pinning that D1's content maps onto today's field list. They fail because the shapes don't exist; GREEN by adding them.

- Verification: `pnpm contracts:check`, `pnpm typecheck`.

- Risks and decisions: none.

- [x] 1.1 List every exhaustive reader of `RevisionChange` (`grep -rn "case 'match_hold'"` and the typed-rule failures after adding the kind) and where the session tool names are declared; record them in notes.md.

- [x] 1.2 RED: add the vectors and schema cases above, and run them failing.

- [x] 1.3 GREEN: add the kind, the shapes and the no-op cases.

- [x] 1.4 Verify the contract, typecheck and build gates.

## 2. The identity revision follows content; an identical identity is not stored

- PR delivery: PR-B.

- Outcome: `nextIdentityRevision` advances only when the identity's merged content changes (design D1); the lead's `/7` identity identical to the lot's current one, while that one is current, stores nothing and returns `unchanged`; any other is stored, at the same revision when its content is equal (design D2). The content of an operator identity comes from its core keys, stored as `processing_match.identity_content_digest`.

- Scope and approach: a migration adding `processing_match.identity_content_digest` (nullable; no backfill; no cutover, since a row without a digest advances once at its next identity, as every identity does today); `identityCore` and `nextIdentityRevision` in `processing/match/state.service.ts`, computing D1's content from the identity and `input.coreKeys ?? input.keys` in `requestSearch` and comparing digests, made asynchronous over `mergeIdentity` (`processing/match/identity.service.ts`); `requestSearch`, its one caller. In `agents/tools/handlers.service.ts`, the lead's `publish` of a stable `/7` identity compares the canonical encoding of the whole `examine-identity/2` value with the current identity's before sealing the envelope, under the capture lock it already holds. `docs/agent-sessions.md` ("Handle operator changes") says an identical identity changes nothing and one with the same content keeps the revision.

- Prerequisites: 1; BI-071 PR-B merged; BI-072 PR-B merged.

- Acceptance: "The identity revision follows what the identity says" and "An identity published again unchanged changes nothing".

- TDD approach: RED unit vectors for the content (equal for reordered aliases, for an Examine and an operator identity with the same MPN and manufacturer and no other operator keys, and for different provenance; different for two operator identities differing in MPN, and for two differing only in a SKU; different for another alias kind and for an undetermined manufacturer), with the expected canonical records written out in the test; RED integration cases: the lead publishing an identical identity while it is current stores no proposal, requests no search and appends no inbox item, while a different MPN does (control); the same MPN, manufacturer and aliases with the MPN at High instead of Low, and again with one more source, each stored at the same revision with the outcome in force and the outputs citing the replaced identity stale; with BI-071's `lotFields`, that MPN no longer asked; a stale identity replaced by an equal one keeps the revision and the outcome; an operator MPN correction 74HC00 to 74HCT00 and a SKU-only correction each advancing the revision; an NSN-only change keeping the revision with the outcome no longer in force; a candidate added to Examine's identity advancing the revision while the same candidates reordered keep it; a change past the 64th merged field advancing the revision (the content reads the fields before `MAX_MERGED_FIELDS`); an operator confirming Examine's MPN and maker on a draft Part with a SKU keeping the revision when Examine's identity gives that SKU as an alias, and advancing it when it does not; an identity changed and changed back advances twice; an equal identity published while a note's Part is accepted keeps the note, searches its key and asks nothing, while a changed MPN drops the note (control). They fail because the revision counts proposals today.

- Verification: the cases through `pnpm db:intake test:files`, `intake-server/src/processing/match/settle.service.integration.test.ts` and `stable-identity.service.integration.test.ts`; `pnpm test`; `pnpm test:obligations`. Flow: `processing-match` (`match/settle.service.integration.test.ts`, extended with an equal identity keeping its revision and outcome).

- Risks and decisions: the undetermined fields are read from the base proposal (design D1). The PR has no cutover: existing batches stay, and the PR says why (a null digest advances once). Test lots on an operator identity whose stored search already has a match note are incompatible: that search doesn't say which keys are the operator's, so the note's count as theirs.

- [x] 2.1 Confirm `mergeIdentity`'s output, where BI-071 puts `undetermined`, every caller of `nextIdentityRevision` and of `requestSearch` with the keys each passes (an operator identity's from `operatorIdentity`, `processing/match/match.service.ts`, and `correctedIdentity`, `processing/stable-identity.service.ts`), every reader of `processing_match.identity_revision` (`grep -rn "identityRevision\|identity_revision" intake-server/src`); record them in notes.md.

- [x] 2.2 RED: add the cases above and run them failing for the intended reason.

- [x] 2.3 GREEN: the content core, the asynchronous comparison and the publish check.

- [x] 2.4 Verify the named files, `pnpm test`, `pnpm test:obligations`, `pnpm lint:readability`, `pnpm docs:check` and the impact analysis before commit.

## 3. Sessions work under an identity revision

- PR delivery: PR-C.

- Outcome: one rule decides for every `/7` lot session whether it may store for a lot (`identityPinCurrent`), whether the lot may run, be claimed or wake its session (`lotMayRun` and its SQL twin `lotMayRunSql`), and which identity proposals it may cite (design D3).

- Scope and approach: the helper in `processing/stable-identity.service.ts`, and each reader in design D3's table: `publish` and `requireDeliveredSources` (`agents/tools/handlers.service.ts`), `memberBlock`, `memberClaim` and `claimPinnedIdentity` (`agents/session/group/group-turn.service.ts`, `processing/stable-identity.service.ts`), `groupNeedsWake` (`agents/session/lot-delivery.service.ts`), `claimGate` (`agents/session/claim-gate.service.ts`), Start fresh (`processing/start-fresh-eligibility.service.ts`, `processing/sessions/session-replacement.service.ts`), `restartIdentity` (`processing/match/modes.service.ts`), the synthetic sessions' citations (`agents/session/synthetic-turn.ts`), `lookAtPin` (`agents/session/group/group-turn.service.ts`), `attemptNotHeld` (`processing/match/held.repository.ts`) through `lotMayRunSql` replacing `groupMemberPinFailuresSql` (`processing/inputs.repository.ts`), and `addPinned` (`processing/currentness.service.ts`) reading each lot session's lot's current identity sources instead of `selectLineagesPinningProposals`' sealed pins. `memberClaim` runs `lotMayRun` before `memberBlock`.

- Prerequisites: 2; RV-8 delivered (#1282); BI-072 PR-D merged.

- Acceptance: "Sessions work under an identity revision", and the "Identity changes during a running lot's turn" scenario of "Evidence-based currentness".

- TDD approach: RED: one decision table (row identity current or not, an amendment not current with no stale row, a stale note or none, revisions equal or not, a current `match` item carrying the row's revision or not, acknowledged or not) run against `lotMayRun` and `lotMayRunSql` in `processing/match/held.repository.integration.test.ts`; a finished one-lot group whose lot's reading is corrected, once the new identity settles, returned by the worker's claim query and run with its `match` item delivered, and not returned while its identity is stale with no item (control); a woken group not sent back to waiting by the claim while its `match` item is pending; `addPinned` naming a lot session's current identity sources; integration cases: a publish refused after an identity change and accepted after the session acknowledges the `match` item; a citation of the lot's current identity accepted, and of another lot's refused (control); Start fresh refused only while the lot's current identity is stale. They fail because the sealed pins decide today.

- Verification: the cases through `pnpm db:intake test:files`, with `intake-server/src/processing/currentness.service.stale-identities.integration.test.ts` and `intake-server/src/processing/stable-identity.service.successors.integration.test.ts`; `pnpm test`; `pnpm test:obligations`.

- Risks and decisions: a reader not in the table is found in 3.1 and added to design D3 before 3.2.

- [x] 3.1 Re-run `grep -rn "pinned_proposal_ids\|pinnedIdentityCurrent(\|claimPinnedIdentity(\|groupMemberPinFailuresSql\|selectLineagesPinningProposals\|lookAtPin" intake-server/src`, confirm each match against design D3's table, list each cause #1282's sweep drops an amendment for and whether `identityPartsCurrent` sees it (design D14), confirm every `/7` lot input seals `match.identity_revision` (`lot-claim.service.ts`, `queuePlannedStages`), and record the list in notes.md.

- [x] 3.2 RED: add the cases above and run them failing.

- [x] 3.3 GREEN: the helper and every reader.

- [x] 3.4 Verify the named files, `pnpm test`, `pnpm test:obligations` and the impact analysis before commit.

## 4. Lots stay through identity changes, with the hold and the notices

- PR delivery: PR-C.

- Outcome: no identity change ends a lot's membership; each group holding a lot whose identity stopped being current gets an `identity_hold`; the stale notices say the lot is held; the decision notice comes with the `match` item, or alone for an equal revision (design D4, D5, D9, D11).

- Scope and approach: `onLeadIdentity` and `releaseSuccessor` (renamed `tellSuccessor`) in `processing/stable-identity.service.ts`; `memberClaim` and `claimGroupLots`; `reconcileOutcomeStages`, `workingUnder`, `continuable` and `sendMatchItem` in `processing/match/queue.service.ts`; `holdStoppedLots` beside `holdInGroups` in `processing/lot-groups.service.ts`, evaluated at the end of `requestSearch`, `fieldsSuperseded`, `observationRemoved`, `evidenceRemoved`, `observationCorrected`, `lotRegroupedNotices` and `claimPinnedIdentity`'s repair; the same-revision `identity_decision` item from `requestSearch`; the outputs-to-decide-on selection (newest per kind not current with no current successor) used by it and `sendMatchItem`; the control-lane predicates (`agents/session/group/group-lanes.repository.ts`, `agents/session/session-reads.repository.ts:493`) and the group prompt (`session-runner.service.ts:702`) learn `identity_hold`; the reasons of `observationCorrected`, `tellPartChoice` and `tellIdentity`; `KEEP_GUIDANCE` beside the response wording of BI-072's notices.

- Prerequisites: 3.

- Acceptance: "A lot stays in its sessions when its identity changes", "The session is told what went stale and why", "Lots leave a group only for these causes", "Selective rework from answers and edits" as modified, and the modified scenarios of "Evidence-based currentness" and "Changed facts leave the identity alone".

- TDD approach: RED integration cases, each writer with a valid control: a dropped stale amendment (design D14), its cause seen by a currentness call or not, and its content new or not: one hold answered by the `match` item (new content), one answered by the `identity_decision` item (seen, nothing new), and no hold (unseen, nothing new); a reading correction, a region move, Examine's new MPN, an operator's identity correction (a changed identifier on the lot's draft Part) and another session's merged amendment each keep the lot in a running group of two, with one hold on the group's lineage and, after Match settles, one `match` item listing the outputs to decide on; an equal identity after a correction sending one same-revision item and no `match` item; the same content at a higher confidence while the identity is current sending one same-revision item, no hold and no `match` item, and a publish in flight citing the replaced identity refused as stale; a Part choice linking the lot to another existing Part requeuing it (control); a lot before its group's first turn waiting instead of leaving; a binding Match cannot continue still requeuing the lot (control); a skipped stage still finishing it (control); a finished one-lot session not woken by the hold, and woken once the lot runs again; a hold steered into a running turn ahead of lot items; holds from `fieldsSuperseded`, `observationRemoved` and `evidenceRemoved` when they stop the lot's identity; an operator correction standing over Examine's republished identity sending one `identity_decision` item and no `match` item; two identity changes in a row with the first `match` item acknowledged, the second still listing the undecided output; an outcome-only `match` item (a later decision) listing outputs pinned to the old outcome; a drift search and a Part choice that stale nothing at the same revision sending no `identity_decision` item, and a relinking Part choice sending none to the lineage it requeues; a held Images lot in identify mode getting no `match` item while Research identifies, and one once Research's identity settles with a mode (control); a correction followed by a republish with other content sending one hold to the group, not two, and a later change after the decision item sending another; a Research session's own amendment sending no hold to its own group while the Images group holding the lot gets one; a later same-revision search whose list holds only outputs an earlier decision item listed sending nothing, and a kept copy staled again sending a new item; a lot before its group's first turn, whose identity is replaced at the same revision with no outputs, getting a same-revision item; a started lineage with no output on the lot, held after a correction, getting a same-revision item with nothing to decide when the lead republishes the same content, and a later correction then sending a new hold; the hold rule's five orders (a correction then a same-content republish, a correction then a republish with other content, two corrections before settlement, a correction landing while a same-revision settlement is in flight, where the settlement's item at the same generation leaves the `stale` hold unanswered, and a correction landing while a new revision's settlement is in flight, where no `stale` hold is sent, the settlement answers the `search` hold, the lot still waits, and the lead's next identity sends a new `search` hold), each checked by generation across the group's and the lot's job lineages; a retained ungrouped `/7` lot session getting no hold and its store refused (control); a lineage behind on its `match` item getting no hold from a later drift search, Part choice, decision, match note or same-content republish; and the race where a same-revision search at `g2` is answered at once by its `identity_decision` item and a count correction then lands, which sends no `stale` hold since the identity stays current. They fail because the lot is released today.

- Verification: the cases through `pnpm db:intake test:files`, with `intake-server/src/processing/stable-identity.service.integration.test.ts`, `stable-identity.service.successors.integration.test.ts`, `lot-groups.functional.test.ts` and `lot-groups-more.functional.test.ts`; `pnpm test`; `pnpm test:obligations`. Flows: `processing-rework` (`facts-identity-sequence.integration.test.ts`, updated so a republish no longer releases) and `processing-stages` (`intake-server/tests/processing/stage-briefs.functional.test.ts`, extended with a reading corrected mid-turn in a group).

- Risks and decisions: the agent writer role's grants for the inbox writes on Examine's publish path are confirmed in 4.1.

- [x] 4.1 Confirm every path that ends a membership or requeues a lot stage (`grep -rn "supersedeJobAttempts(\|queueLotWork(\|leaveGroup(\|endGroupMembership(" intake-server/src`), say for each whether an identity change reaches it, confirm the hold rule (design D5) and the order inside `requestSearch` (holds first, then same-revision items), confirm the callers of `holdStoppedLots` with `grep -rn "cascadeAll(\|requestSearch(\|claimPinnedIdentity(" intake-server/src`, the lock order of the hold and the decision item in `requestSearch` and the writer's grants, confirm the decision notice's changes fit `notifyRevision`'s split, and find the response wording BI-072's notices use now; record them in notes.md.

- [x] 4.2 RED: add the cases above and run them failing for the intended reason.

- [x] 4.3 GREEN: keep the lot in the three paths, the hold, the reworded stale notices and the decision notice.

- [x] 4.4 Update `facts-identity-sequence.integration.test.ts`'s invariants for a republish that keeps the lot and run it at `TEST_PROFILE=deep`.

- [x] 4.5 Verify the named files, `pnpm test`, `pnpm test:obligations`, `pnpm lint:tests`, `pnpm lint:readability` and the impact analysis before commit.

## 5. A session closes its own questions

- PR delivery: PR-C.

- Outcome: an identity change closes no question; `ask` records, on each `/7` question about a lot, the asking session's effective identity revision (the lead: the Match row's), and a Research or Images session's `ask` and `flag` about a lot are refused while its identity check for that lot fails; `close_question` lets a session's current attempt close its own open question with a reason; the decision notice lists the session's open questions on the lot; an answer to a question asked under an earlier revision commits as today and tells the session both revisions (design D8).

- Scope and approach: a migration adding `processing_question.identity_revision` (nullable) and `processing_question_closure` (`question_id` primary key referencing `processing_question`, `reason`, `note`, `attempt_id`, `identity_revision`, `created_at`), its `reject_authority_change` trigger, its grants and its `intake-server/table-ownership.json` entry; `ask`'s insert reading the session's effective revision (`effectiveMatch`; the lead's from the Match row), and the refusal of `ask` and BI-072's `flag` about a lot while `identityPinCurrent` fails, beside `publish`'s; the handler beside `replaceQuestion` in `agents/tools/handlers.service.ts`, locking the question as `answerSessionQuestion` does, and the tool in `TOOLS` (`agents/tools/server.ts`) and `SESSION_TOOLS` (`agents/session/session-runner.service.ts`); the answer item's revision lines in `processing/sessions/session-answers.service.ts`; the decision notice's question and flag lines; the retained question's `identity_revision` and `closure`.

- Prerequisites: 4; BI-072 PR-C merged (`blocks_approval`, `processing_lot_flag`).

- Acceptance: "A session closes its own questions after an identity change".

- TDD approach: RED integration cases, each refusal with an accepted control: an MPN change closing no question and the decision notice listing a blocking and a quantity question; `close_question` on the blocking one clearing `question_unanswered`; closing another session's question, an earlier attempt's, an answered one and a replaced one refused; closing twice returning the closure; an `ask` about a lot refused while the lot is held after Match settled revision 4 and before the session acknowledges it, and the same `ask` accepted and recorded under revision 4 after `read_inbox` (control); a `flag` about that lot refused the same way; `close_question` accepted in that window; the lead's `ask` about the lot accepted in it, recorded under the row's revision; an answer after the identity change committing its count and naming both revisions; an answer after a close refused as `stale_question`; the lead's question and a flag staying. They fail because the column, the table and the tool do not exist.

- Verification: the cases through `pnpm db:intake test:files`; `pnpm test`; `pnpm test:obligations`.

- Risks and decisions: the question row lock comes after the capture lock and the job lock, as in `answerSessionQuestion`; 5.1 confirms it.

- [x] 5.1 Confirm the lock order of `ask`, `answerSessionQuestion` and the new handler against the global order in `intake-server/ARCHITECTURE.md`; confirm where a group session's question about a lot is stored (group lineage or lot lineage) and that `close_question`'s attempt check matches `replaces`'; list every reader of `processing_question.state` and confirm each treats a closed question as `superseded` already does; record them in notes.md.

- [x] 5.2 RED: add the cases above and run them failing.

- [x] 5.3 GREEN: the migration, the insert, the handler, the tool, the notice lines and PR-C's read level (design, Migration), with cases in `intake-server/src/api/read-level.test.ts` that an older level gets neither the new fields nor the new change kinds and keeps `MatchLot`'s `identity` and `identity_revision`.

- [x] 5.4 Verify the named files, `pnpm test`, `pnpm test:obligations` and the impact analysis before commit.

## 6. Packs teach the hold and the decision; docs say a lot stays

- PR delivery: PR-C.

- Outcome: Research's and Images' pack and guide rows explain `identity_hold`, the stale notice, the decision notice, closing the session's own questions with `close_question`, and a partial redo as a revised publish until PR-D adds the patch (design D12); the docs no longer say an identity change releases a lot.

- Scope and approach: a migration replacing the rows of `shared-vm-agent/4` and `native-agent/3` in place, starting from BI-072's text and digests, its live check's included (#1565); the pinned digests in `stage-policy.service.ts`; the synthetic Research and Images turns stopping work on a held lot, publishing again and closing one question on a decision notice. Docs: `docs/agent-sessions.md` ("Handle operator changes"), `intake-server/src/processing/ARCHITECTURE.md` (membership), `intake-server/src/agents/stages.md` (turns), and the sentences BI-072 task 2 added about the interim release.

- Prerequisites: 4, 5; BI-072 PR-E merged, since its pack migration replaces the same Research rows.

- Acceptance: design D12's PR-C wording, and design D11's list.

- TDD approach: RED: the pinned-digest policy test fails until the digests move; a synthetic group turn receiving `identity_hold` publishes nothing more for that lot and goes on with the other.

- Verification: the stage-policy and synthetic tests, `pnpm test`, `pnpm docs:check`.

- Risks and decisions: the PR states that existing batches must be removed first and names them; `pnpm dev:wipe-batches` removes them.

- [x] 6.1 Confirm the current pack rows and digests after BI-072's migrations, PR-E's included; if a BI-072 pack migration lands after this one is written, rebase onto it and start again from its text and digests.

- [x] 6.2 RED: move the expected digests and add the synthetic case; run them failing.

- [x] 6.3 GREEN: the migration, the synthetic turns and the docs.

- [x] 6.4 Verify `pnpm test`, `pnpm docs:check` and the impact analysis before commit.

## 7. Sequence test of lots staying through identity changes

- PR delivery: PR-C.

- Outcome: a seeded sequence test runs the invariants of design "Verification strategy" (those not about keeping) after every step.

- Scope and approach: a new `intake-server/src/processing/stale-lots-sequence.integration.test.ts`, in the pattern of `facts-identity-sequence.integration.test.ts`: a session's store uses its last read, so an event after a read and before the store lands between two tool calls of one turn. It runs the real server modules on PostgreSQL. Match's searches read the owned fake inventory, which behaves as `intake-server/tests/fixtures/README.md` says; the test cites, beside each event it drives, the `intake-server/src` function it calls (`requestSearch`, `settlePendingSearches`, `observationCorrected`, `runSessionTurn`, `wakePendingSessions`, `answerSessionQuestion`). Events: design "Verification strategy", including the lead republishing the same content with a different confidence or sources, a session asking or flagging about a lot between its read of the lot and its `read_inbox` while the lot is held (refused), a Research session's own amendment, a question closed between two tool calls of a turn and the operator answering a question in the same step as the session closes it, in both orders. It prints the seed and the sequence on failure.

- Prerequisites: 4, 5, 6.

- Acceptance: the invariants hold after every step at the deep profile.

- TDD approach: the invariants are written first; each failure found becomes a hand-written regression in task 4's or 5's file.

- Verification: the test at the default profile and at `TEST_PROFILE=deep`. Flow: `processing-rework`, which gains this test in `tooling/test-obligations/register.json`.

- Risks and decisions: none.

- [x] 7.1 Write the generator and the invariants, and add it to the `processing-rework` flow.

- [x] 7.2 Run the seed search at `TEST_PROFILE=deep`; add a regression for each failure found and fix it.

## 8. `keep_output`

- PR delivery: PR-D.

- Outcome: a `/7` Research or Images session keeps an earlier `research/1` or `images/1` of its lot's lineage under the lot's current identity, whole or with a patch, through every check `publish` makes (design D6, D7).

- Scope and approach: a migration adding `processing_proposal_kept` (`proposal_id` primary key referencing `processing_proposal`, `kept_from`, `lot_id`, `patch_bytes`, `patch_digest`), its `reject_authority_change` trigger, its grants and its entry in `intake-server/table-ownership.json` (owner `processing`); a repository beside `processing/proposals.repository.ts`; the handler in `agents/tools/handlers.service.ts`, with `publish`'s checks and store extracted into one function both call, so a patched value meets the same checks in the same order; the contracts' `applyOutputPatch`; the tool in `TOOLS` and `LOT_ONLY` (`agents/tools/server.ts`) and `STAGE_LOT_SESSION_TOOLS` (`agents/session/session-runner.service.ts`) with its description; `kept_from`, `kept_under` and `patched_fields` (the sorted distinct first path segments of the stored patch, worked out at read) on the retained proposal read.

- Prerequisites: 7; BI-072 PR-E merged.

- Acceptance: "A session can keep an earlier output" and "A partial redo is a patched keep".

- TDD approach: RED integration cases, each refusal beside an accepted control: keeping after a reading correction once the identity settled; keeping without `relies_on` when a cited observation moved, refused naming it, then accepted with it restated; keeping while the lot waits; keeping another lot's or another lineage's output; keeping an amendment; keeping a current output, and a plain keep twice, returning the current one; a patch setting one Research value accepted, and its result equal to the earlier output with that value; a patch whose result `publish` would refuse (a description left with no sources) refused the same way; a patch path past an array's end refused naming the operation; a patched `images/1` whose recipe names another original refused as `propose_images` refuses it; a kept `images/1` with its image rows; a kept Research output whose value reference changed, refused; the lot staying reviewed after a plain keep and after a patch of a value the lot does not use, and voided by a patch changing a used value. Unit vectors for `patched_fields`, derived in the retained proposal read from `patch_bytes` (`processing/proposals.repository.ts`): an empty patch giving none, two operations under `description` giving `description` once, and operations on `notes` and `name` giving both sorted. They fail because the tool does not exist.

- Verification: the cases through `pnpm db:intake test:files`; `pnpm test`; `pnpm test:obligations`. Flows: `processing-stages` (`session-runner.service.synthetic.integration.test.ts`, extended with a keep once task 10's synthetic turns make one) and `processing-images` (`intake-server/src/agents/tools/keep-output.service.integration.test.ts`: a keep renders nothing, so it needs no decoder).

- Risks and decisions: a patch's `value` has no type in the tool's schema, so a provider may send an object as JSON text. The tool's description says `value` is the JSON value itself, and task 12 has both Claude and Codex patch an object. The PR states that existing batches must be removed first and names them.

- [x] 8.1 Confirm `publish`'s steps in order, which of them a keep repeats, and the readers of a retained proposal; record them in notes.md.

- [x] 8.2 RED: add the cases above and run them failing.

- [x] 8.3 GREEN: the migration, the extracted store, the handler and the tool. Give `kept_from`, `kept_under` and `patched_fields` PR-D's read level (design, Migration), with a case that an older level gets none of them.

- [x] 8.4 Verify the named files, `pnpm test`, `pnpm test:obligations`, `pnpm lint:readability` and the impact analysis before commit.

## 9. Session history and Review name a kept output's source

- PR delivery: PR-D.

- Outcome: session history and the Review record of a lot show a kept output as kept, naming its source, the identity revision and the fields its patch changed; Review marks a question asked before the lot's identity changed and shows a closed question's reason.

- Scope and approach: `frontend/src/components/processing/history/`, the Review record's source line, reading `kept_from`, `kept_under` and `patched_fields`, and Review's question rows, reading `identity_revision` and `closure` against the lot's current revision.

- Prerequisites: 8.

- Acceptance: "A kept output names its source" and "Questions asked before an identity change are marked".

- TDD approach: RED component cases for a kept and a patched output in history and on the record, an ordinary output showing no kept line (control), a question asked under an earlier revision marked and one at the current revision not (control), and a closed question with its reason.

- Verification: `pnpm test:frontend`, `pnpm lint:frontend`, `pnpm build`. Flow: `processing-stages`, no frontend flow test changes.

- Risks and decisions: the wording follows the design system's existing source lines; no new layout.

- [x] 9.1 RED: add the component cases; run them failing.

- [x] 9.2 GREEN: the display.

- [x] 9.3 Verify the frontend gates and the impact analysis before commit.

## 10. Packs teach `keep_output`

- PR delivery: PR-D.

- Outcome: Research's and Images' packs say when to keep whole, when to patch and when to publish anew, and how to restate `relies_on` (design D12).

- Scope and approach: a migration replacing the rows of both profiles again, from task 6's text and digests; the synthetic turns keeping one output whole and patching another on a decision notice.

- Prerequisites: 8.

- Acceptance: design D12's PR-D wording.

- TDD approach: RED: the pinned digests fail until moved; a synthetic turn keeping an output is accepted.

- Verification: the policy and synthetic tests, `pnpm test`.

- Risks and decisions: the PR states that existing batches must be removed first and names them.

- [x] 10.1 RED: move the expected digests and add the synthetic case; run them failing.

- [x] 10.2 GREEN: the migration and the synthetic turns.

- [x] 10.3 Verify `pnpm test` and the impact analysis before commit.

## 11. The sequence test covers keeping

- PR delivery: PR-D.

- Outcome: task 7's test also runs `keep_output` between which identity events land, and checks the keeping invariants of the design.

- Scope and approach: extend the generator with keeping (plain and patched, with and without `relies_on`, citing the last read) and add the invariant that every kept output is its source with the stored patch applied and `relies_on` replaced, and validates against its kind, and that a kept output is current only under a revision its session acknowledged.

- Prerequisites: 8, 10.

- Acceptance: all the design's invariants hold after every step at the deep profile.

- TDD approach: the invariants are written first; each failure found becomes a regression in task 8's file.

- Verification: the test at the default profile and at `TEST_PROFILE=deep`.

- Risks and decisions: none.

- [x] 11.1 Extend the generator and the invariants.

- [x] 11.2 Run the seed search at `TEST_PROFILE=deep`; add a regression for each failure found and fix it.

## 12. Live VM check

- PR delivery: PR-E.

- Outcome: one batch on the real VM agents shows a lot staying in its Research and Images groups through a reading correction, the hold reaching a running turn, the decision notice after Match settles, and each session keeping, patching or revising sensibly and closing the questions the change settled; and the lead's equal identity changing nothing.

- Scope and approach: on Mitch's go-ahead, one batch of three lots on `bench-agent-m1-local`, Research and Images in groups of at least two. Correct a reading of one lot while its Research turn runs, and a region of another after Images has finished. Then ask the lead, through chat, to publish one lot's identity again. Have a Claude session and a Codex session each keep an output with a patch that sets an object. Read each session's history and the provider transcripts. Record in notes.md what each agent kept, patched, revised and closed and why, whether a hold steered at a turn's end was seen (beside BI-072's answer), and how long lots stayed held; put the evidence on the PR.

- Prerequisites: 11; BI-072 PR-F merged; Mitch's go-ahead for the run.

- Acceptance: no new Research or Images session is claimed for the corrected lots; each session keeps an output that still holds, patches one that partly holds, and closes only questions the change answered, invalidated or made redundant; the equal identity stores nothing.

- TDD approach: not test-first; a manual check of real agent behaviour, which no fake can show.

- Verification: the session histories, the provider transcripts and the PR evidence.

- Risks and decisions: pack wording found wanting is fixed in this PR with its digests. Agents that keep outputs that do not hold are raised with Mitch before PR-Z, not fixed here.

- [x] 12.1 Run the batch with Mitch's go-ahead and record the outcome.

- [x] 12.2 Fix any pack wording the run shows wanting, with its migration and digests. None was: both faults were in the server's own wording (see `notes.md`), so there is no migration.

## 13. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged; BI-072 is archived, so "Evidence-based currentness" and "Changed facts leave the identity alone" in the main specs carry its text.

- Verification: `pnpm openspec:overlap --change revalidate-stale-lots-in-session`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 13.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [ ] 13.2 Re-copy the three MODIFIED blocks drafted from BI-072's delta ("Evidence-based currentness", "Changed facts leave the identity alone", and "A session can ask a question that blocks approval", which `openspec validate` reports archive would refuse until BI-072 is archived) from the main specs, keeping this change's edits; run `pnpm openspec:overlap --change revalidate-stale-lots-in-session`, then sync the delta specs into the main specs.

- [ ] 13.3 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
