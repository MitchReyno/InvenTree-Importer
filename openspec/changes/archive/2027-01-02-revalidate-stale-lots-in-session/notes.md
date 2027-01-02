# Notes: revalidate stale lots in session

This file holds Mitch's decisions (none is open), what planning found in the code, and the adversarial pass before the first review round.

## Decisions

Mitch decided RV-1 to RV-6 on 2026-12-21. RV-1 to RV-5 were the brief's open decisions; RV-6 came out of planning. RV-7 came out of the revision for RV-5, and Mitch decided it the same day.

### RV-1. How a session marks an earlier output valid for the new identity

Status: decided 2026-12-21 — A, the `keep_output` tool.

- **A. A new tool, `keep_output`, naming the earlier output (chosen).** The app stores a new output from the earlier one, with its reliance moved to the lot's current identity, under every check its publishing tool makes, recording which output it was kept from.
- B. `publish` with a field naming the output it keeps. The agent resends the whole output.
- C. Re-pin the earlier output in place. Stale marks and pins are immutable, so every currentness reader would need a "revalidated" table.

Design D6. Tasks 8 to 11.

### RV-2. Whether a partial redo keeps the unaffected values of the earlier output current

Status: decided 2026-12-21 — B, `keep_output` takes a patch.

Mitch's answer: `keep_output` takes a patch, not a revised whole output. The patch carries only the fields the session changes; the app applies it to the earlier output to make the new output and runs every publish check on the result. Its shape is derived from the contract schemas, generically if possible, and an empty patch is the plain keep.

What the plan does with it (design D6, D7):

- **Kinds.** `/7` Research and Images publish `research-identity/1`, `research/1` and `images/1` (`StageProposal`, `contracts/src/processing.ts:838`). Only `research/1` and `images/1` can be kept: they are the kinds pinned to an outcome and identity revision, so the only ones an identity change makes non-current. An amendment is merged into the identity and searched again, so a new one goes through `propose` as today.
- **Shape.** One generic patch for both kinds: up to 64 `set` or `remove` operations on a path of member names and array indexes, applied in order, never on `schema_version`, `subject_id` or `relies_on`. The result is validated whole against the kind's own schema and then put through every check of `propose` or `propose_images`. Chosen over a hand-written patch schema per kind, which would copy each schema and drift from it, and over RFC 6902 JSON Patch, whose pointer escaping and `move`, `copy` and `test` operations add nothing here.
- **Review.** Under BI-071 a lot's review binds to the accepted and provisional values the lot uses and their levels, not to the output that gave them (`bi-071-decide-fields-from-confidence`, "A changed agent value voids the lot's review"). A value a patch leaves alone, or sets to an equal value at the same level, is unchanged; the review is voided only by a patched value the lot uses whose record value or level changes.
- **State.** `processing_proposal_kept` records `kept_from` and the patch's canonical bytes and digest; an empty patch is a plain keep (design state table).

### RV-3. What the identity revision follows

Status: decided 2026-12-21 — A.

- **A. What the identity says: its MPN, manufacturer, aliases with their kinds, and which of them could not be determined (chosen).** An identity with the same content keeps the revision. Only an identical identity is not stored (design D2, narrowed in the coordinator's pass below); one that differs in a level or source is stored at the same revision.

  Implementation detail of this choice, not a new decision (review rounds 1 and 2): "what the identity says" for an operator's identity also counts its SKU, as an alias of kind `sku`, since an Examine identity can carry a SKU the same way and the operator's keys are only an MPN with its maker and a SKU with its supplier (design D1). An Examine identity's fields are every candidate's MPN and maker, so a changed candidate list advances the revision and only a reorder keeps it.
- B. The whole identity apart from its proposal IDs.
- C. As today.

Design D1, D2. Task 2.

### RV-4. Whether a lot that has not had its first turn is still released

Status: decided 2026-12-21 — A.

- **A. It stays in the group and waits, like a lot that has run (chosen).**
- B. It is released, as today.

Design D4. Task 4.

### RV-5. What happens to a session's open questions and flags on a lot whose identity went stale

Status: decided 2026-12-21 — Mitch's own answer.

Mitch's words: "Close only the questions which have become answered, invalid or redundant as a result of the identity change."

What the plan does with it (design D8): the session judges its own questions. An identity change closes nothing. A new `close_question` tool lets the session's current attempt close its own open question with a reason (`answered_by_change`, `invalid` or `redundant`) and an optional note; until now it could only replace one. The decision notice lists the session's open questions on the lot, each with the identity revision it was asked under, and asks it to close each the change answered, made invalid or made redundant and keep the rest. Until it acts, a question stays open and a blocking one keeps blocking; Review marks it as asked before the lot's identity changed. The operator's answer meanwhile writes only a quantity or a note (`answerPlan`, `processing/sessions/session-answers.service.ts:76-91`), neither of which rests on the identity, so it commits as today and tells the session both revisions. An answer and a close race on the question row lock, and the loser is refused. Flags stay. The draft's automatic closing of identity questions is removed.

Options at the time: A, close identity questions automatically (the draft's recommendation); B, everything stays open; C, close every question on the lot.

### RV-6. Which identity changes keep the lot

Status: decided 2026-12-21 — A.

- **A. Every identity change keeps the lot (chosen):** Examine's republished identity, an operator's identity correction, and another session's amendment. The question Mitch answered named operator identity corrections, not Part choices. Afterwards the coordinator told him that a Part choice relinking the lot to a different Part is a Match decision, not an identity change, and still requeues the stage; he did not object. So a Part choice that changes the lot's Capture binding still requeues (design D4).
- B. Only the brief's cases keep the lot.

Design D4. Task 4.

### RV-7. Whether an answer to a question asked before the identity changed needs confirmation: A (2026-12-21)

Status: decided — A, "Commit as today". Raised by the revision for RV-5.

The operator can answer a session's question after the lot's identity changed and before the session has decided whether the question still stands.

- **A. The answer commits as today; Review marks the question, and the answer item tells the session both revisions (Recommended).** The answer's capture edits are a quantity from a number step and a note, neither of which rests on the identity, and the session reads the answer in that light. Nothing waits on the session.
- **B. Review asks the operator to confirm before answering such a question**, naming the identity change. One more click on a question that may still be right; still no wait on the session.
- **C. The answer is refused until the session keeps or closes the question.** Needs a "keep" for questions too, and holds the operator on the session, which may be idle until the lot runs again.

Design D8. Task 5.

### RV-8. How a lot whose Research amendment went stale is released

Status: decided 2026-12-29 — A, with a condition. Raised by the re-evaluation. Mitch answered in the session that owns #1282, which passed the answer on.

Mitch's words: "Can we drop it, but ensure that each agent who then may propose any new identity is informed of the drop as a result of the stale state, the stale value, and why it went stale? It would help provide context to the other agent to make a better-informed call on proposing the new identity."

- **A. The stale amendment leaves the lot's identity, and Match searches again without it (chosen).**
- B. The lot stays held until Research publishes a replacement, which the app then lets replace the stale one.

Two limits come from the #1282 session, not from Mitch: a value from deleted evidence is not sent, and a dropped value can't be cited.

Design D14.

## Planning

### What the plan found in the code (2026-12-21)

Checked against `main` at `714d79591`. Paths are under `intake-server/src` unless they start with a package or with `intake-server/`.

- **Release happens in two places, not one.** `onLeadIdentity` ends the successors' work at once (`releaseSuccessor`, then `supersedeJobAttempts`), and the requeue comes later from Match's settlement: `reconcileOutcomeStages` continues a session only when `continuable` (`processing/match/queue.service.ts:126`) finds the lot's identity proposals are its sealed ones plus its own amendments, and otherwise queues the stage again. That second path is also how an operator's identity correction and another session's amendment release a lot today.
- **After the first turn, a lot already waits.** `memberClaim` releases only before the group's first turn; afterwards a broken pin makes the lot wait (`memberBlock`, block `identity`) until the next identity releases it. So the group behaviour this change needs (one lot waiting while others run) exists.
- **The continuation exists.** `sendMatchItem` already moves a running session to a new outcome, mode and identity revision when it acknowledges the item (`effectiveMatch`), and every `/7` grouped lot input seals `match.identity_revision` (`processing/lot-claim.service.ts:407`). The change widens who gets it rather than adding a path.
- **Pins are immutable and one per output.** `processing_proposal_match` has the proposal as its primary key and an immutable trigger (`intake-server/migrations/0051_identify.sql:89-98`). An output cannot be re-pinned, so a kept output must be a new proposal (RV-1).
- **An `identity` change kind exists** (`contracts/src/sessions.ts:489-502`: revision from and to, and changed fields), used by the amendment merge (`tellIdentity`, `processing/match/identity-work.service.ts:329`). The decision notice reuses it.
- **Research outputs cite identity proposals.** The synthetic Research cites its pinned identities as `proposal` sources (`agents/session/synthetic-turn.ts:221`), and `requireDeliveredSources` refuses a cited proposal outside the sealed pins (`agents/tools/handlers.service.ts:1644`). So a retired identity cascades staleness to Research outputs, and citation acceptance has to move with the identity revision (design D3).
- **A region correction keeps the evidence version** (`observation_version_mismatch`, `capture/evidence-observations.service.ts:1148-1150`), which settles the brief's unverified point about pinned media sets (design D10).
- **Questions name fields**, and a session can only replace an open question (`replaces`), not withdraw it (`contracts/src/sessions.ts:79-92`). That is why RV-5's option B leaves a blocking question in place.
- **Removing "Lots leave a group individually".** A MODIFIED block cannot drop the scenario "Amendment releases one Images lot" (strict validation refuses it), so the requirement is REMOVED and replaced by "Lots leave a group only for these causes", and `processing-coordination`'s "Processing job and attempt identity", which names it, is modified to name the replacement.
- **MODIFIED blocks drafted from BI-072's delta.** "Evidence-based currentness", "Changed facts leave the identity alone" and (since review round 2) "A session can ask a question that blocks approval" are copied from BI-072's delta text, not the main specs, because BI-072 merges first and changes both. Task 13.2 re-copies them from the main specs once BI-072 has synced.

### Corrections to the brief (2026-12-21)

- The brief said `onLeadIdentity` makes the lot leave through `queueLotWork` with `requeue`. It calls `supersedeJobAttempts` directly; the requeue (`queueJob` → `queueLotWork`) comes at Match's settlement through `reconcileOutcomeStages`.
- `leaveGroup` is in `processing/lot-work.service.ts:205`, not `processing/lot-groups.service.ts`; `endGroupMembership` is at `lot-groups.service.ts:98` as the brief said.
- The brief said `claimGroupLots` releases a lot whose pin broke before its first turn. That is right, and after the first turn such a lot already waits rather than leaving.
- "The claim and Review check those pins": the claim checks the sealed identity proposals (`pinned_proposal_ids`), not the identity revision; Review and the in-force reads check the revision and outcome pins in `processing_proposal_match`.
- Release is not only for Examine's identity: an operator's identity correction and another session's amendment release through Match's settlement (now RV-6).
- The brief's unverified points: a lot group with one stale lot already keeps the others running after the first turn; a pinned media set still covers a corrected region, since the version cannot change.

The brief's README is updated with these corrections.

### Adversarial pass before review round 1 (2026-12-21)

What the plan does: counts identity revisions by content and skips storing an equal identity (D1, D2); checks one identity revision per session instead of sealed proposal IDs (D3); removes the three release paths (D4); holds the lot and tells the session at once, then asks it to decide when the identity settles (D5); lets it keep an output as a new proposal (D6); closes identity questions when the revision moves (D8).

Tried against it, and what was folded in:

- **An equal identity retired without cascading.** First draft: store the new identity, retire the old one, and skip the cascade so outputs built on it stay current. Tried a later reading correction: it stales only the new identity, and an output still citing the old one escapes the cascade and stays current on a changed reading. Fixed by not storing an equal identity while the current one is current (D2); when the current one is already stale, the cascade has already run at the correction.
- **The pin check against an unchanged republish.** With proposal-ID pins, an equal identity under a new proposal would still break every session's pin and, at settlement, `samePins` would fail and requeue the lot. Fixed by pinning sessions to the identity revision (D3) and comparing revisions in `workingUnder` and `continuable`.
- **A changed identity's `match` item parked behind the identity wait.** Under the revision check the lot waits until the session acknowledges the new revision, but the item that carries it sits in the lot's parked lane. Fixed: the `identity` wait ends while a current `match` item carries the row's revision, as Match's own wait ends on a pending item (D3).
- **Deciding before Match settles.** First draft sent the decision at the moment of the change. The session could not act: its store is refused until the new revision is acknowledged, and Match may ask, skip or change the mode. Split into a hold at once and a decision when the lot runs again (D5).
- **An identity changed back.** A → B → A. If the revision returned to the first number, an output published under A two changes ago would become current with no decision. The revision advances on each change, compared only with the previous identity (D13, spec scenario "Changed and changed back").
- **An identity change between a session's read and its store.** Refused by the revision check under the capture lock, which every identity writer and `keep_output` take; the hold reaches the turn by steering. A hold lost at the end of a turn (BI-072's open steering question) is harmless for the same reason.
- **A session's own amendment.** It advances the revision and so sends its own group a hold. Today such a session already waits on the amendment's search and gets a `match` item; the hold is redundant but harmless, and its outputs published before the amendment are pinned to the old revision either way, so listing them to keep or revise is right. Accepted rather than adding a cause to `requestSearch`.
- **A lot that no session holds.** An unclaimed entry keeps today's path (requeued under a new generation at settlement): there is no session to keep it, so nothing is lost.
- **A blocking question on a held lot.** Under release it closed; under "everything stays open" it could hold approval on a question about an identity that no longer stands. RV-5's recommendation closes only identity questions, when the revision advances. (Replaced by Mitch's RV-5 answer; see the pass after the decisions.)
- **A group whose session fails while a lot is held.** `settleFailedGroup` requeues the unfinished lot once, as today, with the effective `match` it had; the claim ignores a retained mode sealed under another identity revision (`lot-claim.service.ts:416`).
- **Keeping while Match settles.** Settlement and `keep_output` both hold the capture lock, so a keep lands wholly before or after a settlement, and the revision check decides it.
- **Evidence for the sequence test.** It runs the real server modules; the only stand-in is the owned fake inventory, whose behaviour is cited from `intake-server/tests/fixtures/README.md`, and each driven event names the `src` function it calls (task 7).

Not resolved by the plan, left to implementation with a task: where BI-071 records an undetermined identity field (task 2.1); the lock order and grants for holds inside `requestSearch` on Examine's publish path (task 4.1); whether any other reader of `pinned_proposal_ids` exists by the time PR-C starts (task 3.1).

### Adversarial pass after Mitch's decisions (2026-12-21)

What changed: RV-1 to RV-6 recorded as decided; `keep_output` takes a generic `set`/`remove` patch applied to the earlier output and re-validated whole (D6, D7); automatic closing of identity questions removed; `close_question`, each `/7` question's identity revision, the decision notice's question list, Review's marker and the answer item's revision lines added (D8); state table, sequence-test events and invariants, packs, contracts, tasks 1, 5, 7 to 12, proposal, README and planning.json brought into line.

Tried against it, and what was folded in:

- **A patch that would not pass publishing.** Removing a value's last source, a recipe naming another original, a result over the envelope limit: each is caught because the whole result goes through the kind's schema and then the same checks and store as `propose` or `propose_images`. First draft said "every check `publish` makes"; `images/1` goes through `propose_images` (`handlers.service.ts:3507`), so D6 now names both tools.
- **A plain keep after the mode changed.** Match can move a lot from full to gaps mode with the new identity. A plain keep of a full-mode output would then carry fields gaps mode refuses; D6 now says the keep is refused as that publish would be, and the session patches them away or publishes anew.
- **Patch paths.** First draft allowed member names `^[a-z_]{1,64}$`. Checked the member names of `ResearchV1`, `ImagesV1` and `MediaLitViewRecipe` (`contracts/src/media.ts:255`); none has a digit today, but the pattern now allows digits after the first letter so a future name does not make a field unpatchable. A contract vector pins one real recipe key.
- **Patching a child of an absent optional member.** Refused as `patch_path_missing`; the session sets the whole member. Accepted rather than creating parents implicitly, which would let a typo create a member the schema then refuses with a less useful error.
- **Chained and repeated keeps.** Keeping a kept output applies the patch to that output's value, so the state table's invariant holds per row. A plain keep after a patched keep of the same source stores a new output, the newest in force, as a second publish would. Only a plain keep of an output that is current, or whose plain kept copy is current, is deduplicated.
- **BI-071's review.** Checked BI-071's "A changed agent value voids the lot's review" (`bi-071-decide-fields-from-confidence/specs/approval-preparation/spec.md:85`): it binds to values and their levels, not outputs, so "unchanged" for a patch is per value, as D6 says. Unbuilt; BI-071 PR-B delivers it.
- **The operator answering a question asked before the identity changed.** Checked `answerSessionQuestion` and `answerPlan` (`processing/sessions/session-answers.service.ts:76-91`, `:156-250`): the only capture edits are a quantity from a number step and a note; it checks the question is open, at the expected question revision, of the current attempt and input, before writing. So an answer cannot commit an identity edit; it commits as today, and Mitch chose no confirmation step (RV-7).
- **An answer and a close at once.** Both lock the question row after the capture lock (the answer through `lockQuestion` after `lockProcessingAttempt`; the close runs in `withSession` with `capture: true`). Whichever commits first wins; the answer then fails `stale_question` (its `state === 'open'` check) and the close is refused naming the answer. Both orders are in the sequence test's events and in spec scenarios. Lock order to confirm in task 5.1.
- **Who may close.** First draft said "its own lineage". An open question of an earlier attempt already reads as superseded (`history-entries.service.ts:308`), and `replaces` accepts only the current attempt's (`handlers.service.ts:2058-2068`), so `close_question` follows the same rule.
- **A new state or not.** Using `superseded` plus a closure row keeps every reader of `processing_question.state` (CHECK in `intake-server/migrations/0006_processing.sql:89`: open, answered, superseded) and `ask`'s dedupe (`question-dedupe.service.ts:58`: only open and answered are live) as they are, so a closed question can be asked again. Task 5.1 lists every reader to confirm.
- **A lead question with no identity yet.** Records no revision and is never marked; stated in D8.
- **A decision notice listing a question already closed.** Closing it again returns its closure; nothing is stored.
- **A lot that leaves the session (a skipped stage) with open questions.** Unchanged from today; the sequence invariant about listed questions excludes lots that left.
- **Retries.** The close and its question state are one transaction; a rolled-back close leaves the question open.

Not resolved by the plan, left to implementation with a task: where a group session's question about a lot is stored, its lineage or the lot's (task 5.1); the lock order of `close_question` against `ask` and `answerSessionQuestion` (task 5.1).

### Coordinator's adversarial pass before review round 1 (2026-12-21)

**Blocking finding: D2 dropped identities BI-071 needs.** D2 skipped storing an Examine identity whose D1 content (MPN, manufacturer, aliases with kinds, undetermined marks) equalled the current one. BI-071 decides each field from its level and sources, which D1's content leaves out. A lead that re-reads a lot and publishes the same MPN at High instead of Low, or with new sources, was dropped, so the field stayed asked or provisional for good. That is a stuck lot in normal use.

Fix (design D2, D1, D5, D13, state table, specs, tasks 2 and 4, sequence test):

- D2 now skips only an identity identical to the current, current one: the canonical encoding of the whole `examine-identity/2` value. That value holds no proposal or message ID of its own (`ExamineIdentityV2`, `contracts/src/processing.ts:579`), so the comparison covers everything its readers take from it:
  - BI-071's `lotFields` (each value's level, sources, typed alternatives and candidate reasons, BI-071 design D1) and `valueOutcome`, which decides from them;
  - Match's identifiers and notes;
  - Review's markings, candidates, maker and NSN.
- Any other identity is stored. By D1 it keeps the revision when its content is equal.
- **The dependants rule chosen.** Storing an identity replaces the old one and cascades stale onto outputs citing it, as today. I checked that `onLeadIdentity` under `/7` retires earlier identities and runs `cascadeAll(..., 'source_superseded')` (`processing/stable-identity.service.ts:177-183`). The session gets D5's same-revision decision notice and answers with a plain keep, a patch or a new output. No hold is sent while the replaced identity was current, because the revision check still holds. A store in flight that cites the replaced identity is refused by `requireCurrentReliance` (`agents/tools/handlers.service.ts:1704`, "A relied-on proposal is no longer current; read your brief again and revise.").
- **Why this rule.** It is one rule for every replacement, and it keeps the cascade intact, so the escape found in the planning pass cannot happen: nothing current cites the old identity, so a later correction cannot miss anything. A higher level can change BI-071's outcome for the session's own values, so the session should look again, and a plain keep is cheap.
- **Rejected:** no cascade with the old identity retired (the escape again); rewriting citations onto the new identity (immutable `relies_on` and stale rows).
- New spec scenarios: "The same MPN at a higher confidence" (pipeline) and "The same identifiers at a higher confidence" (match). The skipped case is now "an identical identity".
- New sequence-test events: republishing the same content with a different confidence or sources. New invariants: no stored identity is identical to the current one it replaced; every output citing a replaced identity is stale; BI-071's outcome follows the newest identity's levels.

Tried and found sound:

- **A kept output with stale BI-072 value references.** `keep_output` runs `propose`'s reliance checks, so a value reference that no longer holds is refused with a message saying to cite the current value (D6).
- **A hold lost at the end of a turn.** Harmless, because every store checks the session's identity revision (D3) under the capture lock.
- **An answer racing a close.** The question row lock decides: the later answer gets `stale_question`, and the later close is refused naming the answer (D8).
- **A Part choice that changes the binding.** It still requeues the stage. Linking the lot to a different Part is a Match decision that changes the Capture binding, not an identity change: `bindingContinues` (`processing/match/modes.service.ts:57`) refuses any relink except a lot with no Part moving onto its own draft under New Part. D4 now says this explicitly as a consequence of RV-6, and task 4 has a control case for it.

### Review round 1 (Opus subagent on `2a2386006`)

Four blocking and thirteen non-blocking findings. All were fixed in the plan; none goes to the issue register (unbuilt behaviour, fixed before implementation). One deliberate limit (non-blocking 13) is in the open items.

**Blocking**

1. **No single "lot may run" rule.** D3's table left out two SQL readers of the sealed pins that its own grep returns. The first is `groupMemberPinFailuresSql` (`processing/inputs.repository.ts:212`), which feeds `attemptNotHeld` (`processing/match/held.repository.ts:105-125`). The second is `selectLineagesPinningProposals` (`:71`), which feeds `addPinned` (`processing/currentness.service.ts:304-318`). Also, `memberClaim` checks the pins before `memberBlock` (`agents/session/group/group-turn.service.ts:103-130`), so D3's pending-`match`-item exception never reached the claim. Fix (D3, task 3):

   - one rule in `processing/stable-identity.service.ts`: `identityPinCurrent` for stores, and `lotMayRun` for waits, claims and wakes (the row's identity is current, and either the revision equals the session's or a current `match` item carries the row's revision);
   - an SQL twin, `lotMayRunSql`, replaces `groupMemberPinFailuresSql` in `attemptNotHeld`, and one decision table runs against both forms (`processing/match/held.repository.integration.test.ts`);
   - `memberClaim` runs it first; `lookAtPin`, `claimGate` and `groupNeedsWake` use it;
   - `addPinned` reads each lot session's lot's current identity sources;
   - both SQL readers and `lookAtPin` are in D3's table;
   - an integration case claims a finished one-lot group through the worker's claim query after a correction and a republish;
   - new sequence invariants: "no session queued for resume twice without a turn" and "no live membership unclaimable while its lot may run".

   Non-blocking 2 is folded in: the exception requires the row's identity to be current.
2. **Operator identity content.** D1 said the content was "computed from immutable proposals". But an operator identity is `{kind: 'operator', revision}` (`contracts/src/match.ts:162-176`), whose fields come from the operator's keys (`mergeIdentity` → `operatorFields`, `processing/match/identity.service.ts:185-213`; `read.service.ts:114-121`), and `nextIdentityRevision` (`state.service.ts:198`) gets no keys. So an operator MPN correction would have kept the revision, and `operatorFields` drops SKU keys. Fix (D1, task 2, match spec):
   - D1's content now includes `other_keys`: an operator identity's non-MPN core keys.
   - `requestSearch` computes the content from the identity and `input.coreKeys ?? input.keys` and stores its digest as `processing_match.identity_content_digest`. The digest is stored because the retained request's keys include match notes' keys (`state.service.ts:104-113`, `:146-150`), so the row's operator core keys can't be recovered from it.
   - New vectors and scenarios: two operator identities differing in MPN and in SKU advance the revision; an operator confirming only Examine's MPN and manufacturer keeps it.
3. **Decision list relative to the last acknowledgement.** After two changes in a row, the second item listed nothing. Fix (D5, D13, task 4, the sessions spec "Two changes in a row"): the list is each kind's newest output for the lineage and lot that is not current and has no current successor, whatever was acknowledged. A new invariant says every such output is listed in the latest decision notice; a new sequence event is two changes with an inbox read between them.
4. **RV-6 recorded too widely.** The RV-6 record now matches what Mitch answered: Examine's identity, an operator's identity correction, an amendment. A Part choice that relinks the binding is a Match decision and still requeues; the coordinator told Mitch so and he did not object. Updated: RV-6 here, README's decisions line, D4 (which now names `tellPartChoice` as the draft-Part identifier correction it is) and task 4's RED case. The design was unchanged.

**Non-blocking**

1. **Operator correction standing over a republished Examine identity.** The citing outputs went stale with no decision item. Fix: `requestSearch` sends the same-revision decision item whenever the revision does not advance and the lineage has outputs to decide on, from one place (D5). New spec scenario: "An operator correction that stands".
2. Folded into blocking 1.
3. **Hold callers.** `holdStoppedLots` now evaluates `lotMayRun` at the end of `requestSearch`, of every currentness entry point calling `cascadeAll` (`fieldsSuperseded`, `observationRemoved`, `evidenceRemoved`, `observationCorrected`, `lotRegroupedNotices`), and of `claimPinnedIdentity`'s repair (D5, task 4).
4. **Key collision.** The same-revision item is keyed `identity_decision:<lot>:<generation>:<lineage>`, distinct from `tellDependents`' `identity:<proposal>:<lineage>` (`processing/stable-identity.service.ts:192`).
5. **Pack rows.** Task 6 now needs BI-072 PR-E merged (its pack replaces the same Research rows, BI-072 tasks.md PR-E), and 6.1 states the rebase rule.
6. **"One value patched".** The scenario's MPN change voided the review on its own. It now uses an identity replaced at the same revision with the identifiers unchanged.
7. **"Keep after a moved region".** The plain keep would have been refused. The session now restates `relies_on` at the observation's new revision.
8. **State-table invariant for `processing_question.identity_revision`.** It now reads null only for a question asked before the lot had a Match row.
9. **`patched_fields`.** Now in D6 (derived at read from `patch_bytes`: the sorted distinct first path segments), the contract tests and proposal Impact.
10. **Migration paths.** Now `intake-server/migrations/...` in design D6, proposal (and its path note) and notes.
11. **Outcome-only `match` items.** Later decisions and late matches carry the outputs list and `KEEP_GUIDANCE` too. This is intended: an outcome change makes outputs pinned to the old outcome not current (D5).
12. **NSN.** Outside D1's core. An NSN-only change keeps the revision but changes the core keys digest, so `outcomePinned` (`state.service.ts:183-195`) no longer holds and Match settles again (D1).
13. **The lead's open questions.** These are not listed in any notice. They are marked in Review and closable; this is stated as a limit in D5 and the open items.

**Pre-review impact check of the fixes**

- **`lotMayRun` / `lotMayRunSql` (blocking 1).**
  - Search: `grep -rn "pinned_proposal_ids\|pinnedIdentityCurrent(\|claimPinnedIdentity(\|groupMemberPinFailuresSql\|selectLineagesPinningProposals" intake-server/src`, without tests. Every match, and whether the fix applies:
    - `processing/session-input.ts:78`, `:170`, `:193`, `:261`: sealing, no (still sealed for the brief).
    - `processing/currentness.service.ts:313`: `addPinned`, yes.
    - `processing/lot-claim.service.ts:402`: reads the row's own identity, no.
    - `processing/inputs.repository.ts:71`: yes, through `addPinned`.
    - `processing/inputs.repository.ts:212`: yes, replaced by `lotMayRunSql`.
    - `processing/match/modes.service.ts:320`: question amendment, no.
    - `processing/match/queue.service.ts:85`: `workingUnder`, yes (revision compare, already in D3).
    - `processing/start-fresh-eligibility.service.ts:72`, `:227`, `:291`: yes (already in D3).
    - `processing/match/held.repository.ts:4`, `:114`: yes.
    - `processing/stable-identity.service.ts:468`, `:481`, `:485`: the definitions; `claimPinnedIdentity`, yes.
    - `processing/match/validation.service.ts:88`, `match/gate.service.ts:91`, `match/identity-work.service.ts:548`, `match/answers.service.ts:147`: Match's own identity, no.
    - `processing/sessions/session-replacement.service.ts:188`: yes (already in D3).
    - `agents/tools/handlers.service.ts:1644`, `:2980`: yes (already in D3).
    - `agents/session/lot-delivery.service.ts:94`: yes.
    - `agents/session/claim-gate.service.ts:53`, `:75`: yes.
    - `agents/session/group/group-turn.service.ts:70`, `:94`, `:118`: yes, all three.
    - `agents/session/synthetic-turn.ts:221`, `:367`, `:590`: yes (already in D3).
  - Readers of `lookAtPin`: `agents/session/continuation.service.ts:441`, `:485`, both through `memberClaim`.
  - Order: `memberClaim` now runs `lotMayRun` before `memberBlock`, so the retired check, then may-run, then Match's gate.
  - Set and cleared: the predicate reads the Match row (written by `requestSearch` under the capture lock) and the inbox cursor (acknowledged by `read_inbox`). Each can change between the worker's query and the claim, which re-checks under its locks, as today.
- **`identity_content_digest` (blocking 2).**
  - Search: `grep -rn "nextIdentityRevision(\|identityCore(" intake-server/src`. Matches: `processing/match/state.service.ts:70`, `:102`, `:198`, `:202`; all in `requestSearch`'s path, so the fix applies to all.
  - Callers of `requestSearch`: `grep -rn "requestSearch(" intake-server/src` gives 13 matches:

    - `processing/stable-identity.service.ts:240`, `:250`;
    - `processing/match/match.service.ts:199`, `:375`, `:462`;
    - `processing/match/identity-work.service.ts:389`, `:501`, `:699`;
    - `processing/match/correction.service.ts:256`, `:331`, `:347`;
    - `processing/match/choice.service.ts:100`;
    - the definition at `processing/match/state.service.ts:82`.

    Each passes `keys`, and `coreKeys` where there are notes (enforced at `state.service.ts:98-100`), so the content can always be computed. The column is set only there and never cleared; it is read only by `nextIdentityRevision`.
- **Outputs to decide on (blocking 3).** Search: `grep -rn "sendMatchItem(" intake-server/src`. Matches: `processing/match/queue.service.ts:211`, the only caller (fix applies), and `:268`, the definition. The new `identity_decision` item uses the same selection. A Part choice (`choice.service.ts:100`) or a later decision that requests a search at the same revision can now get both an `identity_decision` item and a `match` item listing the same output. Harmless: keeping an output that already has a current kept copy returns that copy.
- **Hold callers (non-blocking 3).** Search: `grep -rn "cascadeAll(\|requestSearch(\|claimPinnedIdentity(" intake-server/src`.
  - `cascadeAll` calls: `processing/currentness.service.ts:368` (`fieldsSuperseded`), `:461` (`observationRemoved`), `:562` (`lotRegroupedNotices`), `:640` (`evidenceRemoved`), `:732` (`observationCorrected`): yes, at each entry point's end. `processing/stable-identity.service.ts:183` (`onLeadIdentity`'s retirement) and `:502` (the basis repair): covered by `requestSearch` running last (`:240`/`:250`) and by the repair's own call. The `requestSearch` calls listed above are covered by its own call.
  - Order: in `onLeadIdentity`, the retirement and cascade (`:178-183`) run before `requestSearch` (`:240-257`). Because the hold is evaluated after `requestSearch`'s row write, a same-content replacement of a current identity sends no hold.
- **Key prefix (non-blocking 4).** Search: ``grep -rn '`identity:${' intake-server/src``. Matches: `processing/stable-identity.service.ts:155` (`/6` notice), `:192` (`tellDependents`), `:328` (`releaseSuccessor`), `processing/match/identity-work.service.ts:347` (`tellIdentity`). None uses `identity_decision:`, so no collision.
- **RV-6 record (blocking 4).** Search: `grep -rn "Part choice" openspec/changes/revalidate-stale-lots-in-session`. Matches after the fix: design D4's paragraph on relinks, notes (RV-6 and the coordinator's pass), task 4's control case. All now say a relinking Part choice requeues.

### Coordinator's adversarial pass before review round 2 (2026-12-21)

- **The new `identity_content_digest` column.** It has a state-table row. A null digest, written before the migration, advances the revision at the row's next identity. That is safe, since batches are removed at the cutover. (Corrected in review round 2: PR-B has no cutover; a null digest advances once, as every identity does today.)
- **An output the session chose not to keep.** It is listed again only at the next identity change, not on every wake, so it cannot loop. (This note was the coordinator's and was wrong, review round 2: the round-1 design sent a same-revision item on every same-revision search request, and every `match` item carries the list. The design now sends the same-revision item only when the list holds an output no earlier decision item on that lineage listed; `match` items still carry the whole list, but they come only from Match's settlements, not from wakes.)
- **One output listed in two items.** This happens when a same-revision item and an outcome-only `match` item both name it. It is harmless: keeping an output that already has a current kept copy returns that copy.
- **The `lotMayRun` SQL twin.** Its reads of the effective revision and the pending `match` items are left to task 3, with the shared decision table as the guard. Accepted.

### Review round 2 (Opus subagent on `f591470e4`)

The round 1 fixes were verified. Round 2 found one blocking and thirteen non-blocking findings, all fixed in the plan; none goes to the issue register.

**Blocking**

1. **Sequence invariants stated as always true.** Three invariants ignored the window the design opens on purpose between a correction or requested search and Match's settlement; one also missed BI-072's count stale, and one missed questions closed when a lot's work ends.
   - The decision-notice invariant and the two listing invariants now hold "once the lot may run under its settled identity" (`lotMayRun` holds and its latest search has settled).
   - The listing invariant covers only outputs staled by an identity or outcome change; BI-072's notices cover count and value stales.
   - The closed-question invariant allows the end of the lot's work in the session (`endGroupMembership` → `updateMemberOpenQuestions(..., 'superseded')`, `processing/lot-groups.service.ts:106`, reached from `finishLotWork` through `processing/lot-work.service.ts:213` and from `supersede.service.ts:32`).
   - Every other invariant was checked for the same window, and design "Verification strategy" now says which:
     - The stale cascade, revision, pin, store check, closure and flag invariants are written in the same transaction as their change, so they hold at every step.
     - BI-071's outcome is a read of current state, so it holds at every step.
     - Claim eligibility had the same kind of gap through Match's gate. It now requires both `lotMayRun` and the gate.

**Non-blocking**

1. **PR map.** The PR-C row and planning.json conditions now name BI-072 PR-E.
2. **Same-revision item on every same-revision search.** `requestSearch` now sends it only when the lineage's list holds an output no earlier decision item on that lineage listed, and never to a lineage whose binding does not continue, which a relinking Part choice requeues (D5). The coordinator's note in its round-2 pass was wrong and is corrected in place, attributed.
3. **"One notice" in the sessions spec.** It now says one decision item, possibly with a continuation `match` item listing the same outputs.
4. **The `identity` change's `fields`.** D1's content maps onto the existing list (`contracts/src/sessions.ts:495-497`): an undetermined mark names the field it marks, and an operator's SKU is one of the `aliases`. So no new literal is needed; task 1 pins it with vectors.
5. **Operator and Examine keys.** `other_keys` is replaced by counting an operator's SKU as an alias of kind `sku`, the form an Examine identity can carry (`aliasKey`, `processing/match/keys.ts:147-148`). The operator's keys are only an MPN with its maker and a SKU with its supplier (`operatorKeys`, `keys.ts:231-271`). A supplier-only change keeps the revision and re-settles through the keys digest. Recorded under RV-3 as an implementation detail. Task 2 has the vector for an operator confirming on a draft Part with a SKU.
6. **Candidates.** D1 now says `examineFields` adds every candidate's MPN and maker (`identity.service.ts:157-180`), so a changed candidate list advances the revision and only a reorder keeps it. D2 and D13 do not depend on it.
7. **`ask`'s revision.** It records the asking session's effective revision; the lead records the Match row's (D8, state table, task 5).
8. **`patched_fields`.** Its derivation in the retained proposal read and its unit vectors are in task 8.
9. **A stage the new outcome holds.** New D13 bullet (`processing/match/queue.service.ts:178-180`). The hold wording no longer promises a mode, and task 4 has the control case.
10. **Doc drift.** "Two new columns". PR-B has no cutover (design migration section, task 2, removed rows), which agrees with the PR-B row.
11. **Closing a blocking question.** BI-072's "A session can ask a question that blocks approval" is MODIFIED in this change's sessions delta, copied from BI-072's delta, with closing added and a scenario. `openspec validate --strict` passes and notes that archive would refuse it until BI-072 is archived; task 13.2 now re-copies three blocks.
12. **Hold key.** Now `identity_hold:<lot>:<search generation>:<search|stale>`. Each `requestSearch` advances the generation, so every stopped state, an operator identity's included, gets its own key.
13. **Wording.** The notes header now says no decision is open. "Lots leave a group only for these causes" names Start fresh as "the operator starting the stage again for that lot", the cause behind the coordination scenario "Re-queue one lot of a larger group".

**Pre-review impact check of the fixes**

- **Same-revision item rule (NB2).**
  - Writers, `grep -rn "requestSearch(" intake-server/src` (tests excluded); every call gets the rule, which reads only state:
    - `processing/stable-identity.service.ts:240`, `:250`;
    - `processing/match/match.service.ts:199`, `:375`, `:462`;
    - `processing/match/identity-work.service.ts:389`, `:501`, `:699`;
    - `processing/match/correction.service.ts:256`, `:331`, `:347`;
    - `processing/match/choice.service.ts:100`.
  - Its `bindingContinues` reads, `grep -rn "bindingContinues(" intake-server/src`:
    - `processing/match/modes.service.ts:57`, the definition;
    - `:220` and `:356`, `processing/match/queue.service.ts:130` and `processing/match/gate.service.ts:140`: existing readers, unchanged. The new rule is one more reader and uses the same function.
  - Order: the rule runs after the row write in `requestSearch`, the same place as the hold.
  - Set and cleared: the "earlier decision item listed it" read is of inbox items, which are never deleted.
- **Question revision (NB7).** `grep -rn "addQuestion(" intake-server/src`: one writer, `agents/tools/handlers.service.ts:3462` (`ask`), so the fix applies at its only site. Readers are the state-table row's: Review's marker, the decision notice and the answer item.
- **D1 content (NB5, NB6).** `grep -rn "nextIdentityRevision(\|identityCore(" intake-server/src`: `processing/match/state.service.ts:70`, `:102`, `:198`, `:202`, all in `requestSearch`'s path. The SKU-as-alias mapping uses `operatorKeys`, whose only writer of keys is `processing/match/keys.ts:231`.
- **Field list (NB4).** `grep -rn "'aliases', 'cross_references'" contracts/src intake-server/src frontend/src`: one match, `contracts/src/sessions.ts:496`, unchanged.
- **Hold key (NB12).** `grep -rn "identity_hold" intake-server/src`: no matches (unbuilt), so there is no collision with an existing key. The key is set only by `holdStoppedLots`, and the generation only by `requestSearch`.
- **Invariants (B1).** Checked by reading every invariant in design "Verification strategy" (the bullet list under "Sequence test"). The question-closing paths came from `grep -rn "updateMemberOpenQuestions(" intake-server/src`, which matches `processing/lot-groups.service.ts:106` (the fix applies: added as a cause) and the definition at `processing/questions/questions.repository.ts:65`. `grep -rn "endGroupMembership(" intake-server/src` matches its callers `processing/supersede.service.ts:32` and `processing/lot-work.service.ts:213`, which are covered by the same cause.

### Coordinator's adversarial pass before review round 3 (2026-12-21)

- **A kept copy that goes stale again.** The same-revision rule sends an item only for outputs no earlier decision item listed. A kept copy that goes stale again is a new output, so it is listed and sent.
- **An output the session ignored.** It is not sent again until something new goes stale on that lineage. That bounds wakes by the session's own outputs.
- **Invariant windows.** The scoped invariants and the claim-eligibility invariant, which needs both `lotMayRun` and Match's gate, were read against D5's settle-then-notify order. Found no remaining always-true claim.

### Review round 3 (Opus subagent on `12b3e0e21`)

The round 2 fixes were verified. Round 3 found one blocking and ten non-blocking findings, all fixed in the plan; none goes to the issue register.

**Blocking**

1. **A question asked in the hold window was never listed.** The window is after Match settled revision 4 and before the session acknowledged it. Such a question was recorded under revision 3 and never listed in a decision notice, breaking the open-question invariant. The fix is the coordinator's choice, option (a), applied in D8, the D3 readers table, the sessions spec ("A question while the lot is held"), task 5's RED cases and the sequence-test events:

   - A Research or Images session's `ask` about a lot is refused as correctable while `identityPinCurrent` fails for that lot, with "This lot's identity changed. Acknowledge its new identity (read_inbox) before asking about it."
   - BI-072's `flag` about a lot follows the same rule.
   - `close_question` is allowed, since closing is what the notice asks for.
   - The lead has no working revision for a lot, so its `ask` and `flag` are not refused and record the Match row's revision.

   Now every stored lot-session question carries the revision the session had acknowledged, which equals the row's at that moment. A question under an older revision was therefore asked before the change and is listed once the lot may run, so the invariant holds. A new invariant says no `/7` question about a lot was stored while its session's check failed.

**Non-blocking**

1. **The pipe in the hold key split the state-table cell.** The key now reads `<search or stale>`. Remark had added an empty seventh column to the whole state table in round 2; it is removed. Every table in the change was checked for literal pipes: none is left, and each table's rows now have the same cell count.
2. **The state table's decision-item row** now carries D5's conditions: a newly listed output, or an unstarted lineage whose identity this request replaced; and a binding that continues, judged against the row's current outcome.
3. **Task 5's Outcome** now says the session's effective revision, and the row's for the lead.
4. **Task 4 RED cases added:** a same-revision search listing only already-listed outputs sends nothing; a kept copy staled again sends an item (D5 states it).
5. **The basis for `bindingContinues` at request time.** D5 now says it is the row's current outcome. A New Part decision that continues the lineage is covered by settlement's continuation `match` item.
6. **Two invariants** now add "or its binding did not continue".
7. **"Claimed again once the identity settles"** now uses a different MPN, so the item is the new revision's `match` item. A same-content republish to a finished session sends `identity_decision` (`processing/match/queue.service.ts:195-205`).
8. **An unstarted member at the same revision** now gets the same-revision item when the request replaced the row's identity, one rule in D5. D4's first-turn sentence names the item, and task 4 has the case.
9. **Holds.** `holdStoppedLots` sends only on a lineage's transition to not allowed. It sends none while the lineage has a hold for the lot newer than its latest decision item, read from the lineage's inbox. The sessions spec's singular "the hold" now holds; there is a scenario "One hold until the session is told to decide" and a new invariant.
10. **A session's own amendment.** `requestSearch` takes `requestedBy`, the lineage of the Research proposal behind the request, from the three calls in `processing/match/identity-work.service.ts` (`:389` `askWithoutSearch`, `:501` `applyAmendment`, `:699` `applyNote`). That lineage gets no hold, since Match's gate already holds it (`processing/match/gate.service.ts:75-84`). Added to D5, the sessions spec ("The session's own amendment"), task 4 and an invariant.

**Pre-review impact check of the fixes**

- **`ask` and `flag` refusal (B1).**
  - `grep -rn "addQuestion(" intake-server/src`: one writer, `agents/tools/handlers.service.ts:3462` (`ask`), so the refusal covers every question write.
  - `flag` is BI-072's and unbuilt; the rule is recorded for its handler.
  - `grep -rn "pinnedIdentityCurrent(" intake-server/src/agents/tools/handlers.service.ts`: `:2980` (`publish`), the sibling the new refusal mirrors. `requireDeliveredSources` at `:1644` reads the sealed pins, already in D3.
  - Order: the check runs under the capture lock `withSession` takes, before the insert, as `publish`'s does.
- **`requestedBy` (NB10).** `grep -rn "requestSearch(" intake-server/src`, the 12 call sites listed in round 2:
  - The three in `processing/match/identity-work.service.ts` (`:389`, `:501`, `:699`) pass it; the fix applies.
  - The rest (`stable-identity.service.ts:240`, `:250`; `match.service.ts:199`, `:375`, `:462`; `correction.service.ts:256`, `:331`, `:347`; `choice.service.ts:100`) come from the lead, the operator or a sweep, and pass none, so every group holding the lot is eligible.
- **The hold transition (NB9).** The rule reads the lineage's inbox items (`identity_hold`, `match`, `identity_decision`), which are never deleted. `grep -rn "identity_hold\|identity_decision" intake-server/src` has no matches (unbuilt), so nothing else writes those kinds. `match` items are written only by `sendMatchItem` (`grep -rn "sendMatchItem(" intake-server/src`: `processing/match/queue.service.ts:211`, the definition at `:268`).
- **The same-revision rule (NB2, NB4, NB5, NB8).** It is evaluated after `requestSearch`'s row write, reading the row's current outcome. `grep -rn "bindingContinues(" intake-server/src`: `processing/match/modes.service.ts:57` (the definition), `:220`, `:356`, `processing/match/queue.service.ts:130`, `processing/match/gate.service.ts:140`. These are unchanged; the rule reuses the function.
- **Tables (NB1).** Checked every Markdown table in the change by counting cells per row (`grep -n "^|" <file> | awk -F'|' '{print NF}'`) for design.md, tasks.md, proposal.md, notes.md and the specs. Each table is consistent after the fix.

### Coordinator's adversarial pass before review round 4 (2026-12-21)

**Gap: a hold not closed by an item.** The round-3 hold dedupe suppresses a hold while the lineage has an `identity_hold` for the lot newer than its latest `match` or `identity_decision` item. Some holds were never followed by either. The sequence:

1. A started lineage has no output on the lot yet; Research is still working on it.
2. A correction holds it.
3. The lead republishes the same content. The revision is the same, nothing is newly listed and the lineage has started, so no `identity_decision` item is sent. No `match` item is sent either: the revision is unchanged and `workingUnder` holds.
4. A later correction sends no hold, so the session works blind and is never told the lot can run again.

Fix (one rule, design D5, state table, sessions spec, task 4, sequence test):

- A lineage holding an unanswered hold for the lot now also gets the same-revision `identity_decision` item. The item is sent even when its list of outputs and questions is empty; its reason then says the lot can be worked on again and there is nothing to decide.
- `claimPinnedIdentity`'s basis repair sends the same item when it makes the identity current again without a search.
- The item's conditions are now: a newly listed output, an unstarted lineage whose identity was replaced, or a lineage holding an unanswered hold for the lot.
- New spec scenario "Same content after a hold, nothing to decide".
- New task 4 RED case.
- New invariant: every `identity_hold` delivered to a lineage is followed by a `match` or `identity_decision` item for the lot once the lot may run, unless the lineage is no longer live or its binding did not continue.
- No repeated wakes: each item answers exactly one hold, and the next hold needs a new cause. (Superseded by round 6's trigger; the earlier wording said "a new transition to not allowed".)

The coordinator also checked these and found them sound:

- **`ask` refused mid-hold, then a same-content republish.** Once the stale identity is replaced, `identityPinCurrent` holds again (same revision, current identity), so `ask` is allowed from then on.
- **BI-072's blocking-question response to an override notice on a lot that is not held.** Unaffected: the refusal applies only while the session's identity check for that lot fails.

### Review round 4 (Opus subagent on `95c37d1bd`)

The round 3 fixes were verified. Round 4 found two blocking and seven non-blocking findings, all fixed in the plan; none goes to the issue register.

**Two rounds in a row found the same class: hold bookkeeping.** Round 3 found holds that were never answered by an item. Round 4 found that "answered" compared items on two lineages by sequence or time. Following the convergence rule, the plan now states the shared rule once, in design D5 ("The hold rule"), and every reader uses it:

- `holdStoppedLots`' dedupe;
- the same-revision sender's "unanswered hold" condition;
- the state table rows for `identity_hold` and the decision items;
- the two hold invariants;
- the sessions spec scenarios.

The rule as written:

> A hold for lot L on group G is answered when the lot's job lineage J (the member of G for L) holds a `match` or `identity_decision` item for L whose generation answers it: a `search` hold at generation `g` is answered by such an item at generation `g` or later; a `stale` hold at generation `g` is answered only by one at a generation later than `g`, since a settlement already in flight for `g` settles the identity the correction staled.

The hold is read from G's lineage and the decision items from J's, each by the generation in its key (`identity_hold:<lot>:<g>:<cause>`, `match:<lot>:<settled generation>:…`, `identity_decision:<lot>:<generation>:<lineage>`). Nothing compares sequence numbers or times. D5 checks the rule against four orders:

- a correction, then a same-content republish;
- a correction, then a republish with other content;
- two corrections before settlement;
- a settlement in flight when a correction lands.

The sessions spec has a scenario for the last one and task 4 has all four, so the class is tested directly.

**Blocking**

1. **"Newer than" compared items on two lineages.** Holds go on the group's lineage (`notifyGroup`, `intake-server/src/processing/lot-groups.service.ts:137-151`); `match` items go on the lot's job lineage (`sendMatchItem`, `processing/match/queue.service.ts:211`, `:268-283`). Inbox `seq` is per lineage (`intake-server/src/agents/schema.ts:133-141`), and `created_at` is the transaction's start. Fixed by the hold rule above, which compares by generation. `requestedBy`, a Research proposal's job lineage, maps to its group through `groupHolding` (`processing/lot-groups.service.ts:75`).
2. **`claimPinnedIdentity`'s repair never makes an identity current.** It writes `insertBrokenPinsStale`, cascades, tells the owner and returns `current: false` (`processing/stable-identity.service.ts:481-520`). The D5 clause that sent an item from the repair, and its state-table setter, are deleted. The repair stays a hold caller (it stops an identity), and its hold is answered by the lead's next identity through `requestSearch`.

**Non-blocking**

1. **The D8 "Asked under a revision" bullet.** It is now limited to a lot Match holds (`match_hold`, the same revision). A question asked after the identity changed, before acknowledging, is refused.
2. **The refusal message.** It is now "This lot's identity changed. Wait for its new identity, then acknowledge it (read_inbox) before asking about it." (`flag`: "…before flagging it."), matching `publish`'s wording, in D8 and the spec scenario. It no longer loops before Match settles.
3. **processing-match spec.** It now reads "match notes other than aliases SHALL NOT count", since Examine's alias notes count (`processing/match/identity.service.ts:176-181`).
4. **proposal.md.** Outcome 5, scope item 2 and Impact now include the `ask` and `flag` refusal.
5. **README.** The "Open decisions" section is now "Decisions", with each item marked decided by its RV id.
6. **`MAX_MERGED_FIELDS`.** D1's content is taken before the cap (`identity.service.ts:25`, applied at `:239`): the merge and the cap become two steps, so a change past the 64th field advances the revision. Task 2 has the vector. It is simple, so it is fixed rather than deferred.
7. **Ungrouped lot sessions.** D5 says a retained ungrouped `/7` lot session gets no hold, and that this is harmless: D3's store checks refuse its stores and its claim waits on `lotMayRun`. Task 4 has the control case.

**Pre-review impact check of the fixes**

- **The hold rule (B1).** Writers of the items it reads:
  - `grep -rn "notifyGroup(\|groupHolding(" intake-server/src` (tests excluded):
    - `processing/lot-groups.service.ts:75` and `:83`: `groupHolding` and its lineage helper; used for `requestedBy`, so the fix applies.
    - `:125`: `lot_left`, not a hold or a decision item; no.
    - `:137`: the definition of `notifyGroup`; `holdStoppedLots` uses it.
    - `:162` and `:166`: `holdInGroups`, `match_hold`; no, since the rule reads only `identity_hold` and decision items.
  - `grep -rn "sendMatchItem(" intake-server/src`: `processing/match/queue.service.ts:211` (the lot's job lineage) and the definition at `:268`. The generation comes from `row.settledGeneration` (`:278`), so the fix reads it.
  - `identity_hold` and `identity_decision` are unbuilt (`grep -rn "identity_hold\|identity_decision" intake-server/src`: no matches), so their keys are set only by this design.
  - Readers in the plan: `grep -n "unanswered hold" design.md` finds the hold paragraph, the hold rule, the four orders, the same-revision bullet and both state-table rows. All now say "by the hold rule". The two invariants are reworded to the rule.
- **The repair (B2).** `grep -rn "claimPinnedIdentity(" intake-server/src`:
  - `processing/stable-identity.service.ts:481`: the definition, which returns `current: false` on every path after a failed check.
  - Its callers pass it as `PinCheck` (D3's table). Removing the item clause changes nothing they read.
- **The content before the cap (NB6).** `grep -rn "mergeIdentity(" intake-server/src`:
  - `processing/match/identity.service.ts:205`: the definition.
  - `processing/match/correction.service.ts:124`, `processing/match/identity-work.service.ts:472`, `:509` and `processing/match/read.service.ts:114`: these keep the capped result, unchanged.
  - Only `requestSearch`'s content reads the uncapped step.

### Coordinator's adversarial pass before review round 5 (2026-12-21)

- **A correction, then the lead's republish.** The hold sits at the row's generation g. The republish's search at g+1 answers it, whether by the same-revision item or by the `match` item.
- **A correction while a search at g+1 is requested but not settled.** The `stale` hold is keyed at g+1 and needs a later generation. The in-flight settlement searches the identity the correction staled, so it correctly does not answer the hold. (This note was the coordinator's and was wrong, review round 5: it holds only for a same-revision request made while the identity was current. In the common new-revision case, a `search` hold at g+1 is already unanswered, so the correction sends no `stale` hold; the settlement answers the `search` hold, the lot still waits, and the lead's next identity sends a new `search` hold. Design D5 now lists both orders.)
- **The lead never republishes.** The lot stays held, which is correct because its identity is stale. BI-072 tells the lead to republish.

### Review round 5 (Opus subagent on `f81d186d4`)

The round 4 fixes, the hold rule included, were verified. Round 5 found one blocking and three non-blocking findings, all fixed in the plan; none goes to the issue register.

**Blocking**

1. **Order descriptions ignored the hold rule's dedupe in the new-revision case.** Fixed in D5, the sessions spec, task 4, D13, and the coordinator's round-5 note (corrected in place and marked as wrong):

   - Order 4, its spec scenario and its task case are now limited to a same-revision request made while the identity was current.
   - The new-revision variant is added as its own D5 order, a spec scenario ("A correction while a new revision's search is in flight") and a task 4 case.
   - D13 now says one hold for two changes before Match settles.

   Walked against the rule, dedupe included:

   - D5: all five orders.
   - D13: "Two identity changes before Match settles", "An identity change between a session's read and its store" (no hold dependence), "The lead republishes the same content…" (no hold while current) and "A stage the new outcome holds".
   - Spec: "One hold until the session is told to decide", "Same content after a hold, nothing to decide", "The session's own amendment", both in-flight scenarios and "The hold alone does not wake a session".
   - Task 4: the hold cases.

   Each matches the rule as written.

**Non-blocking**

1. **Order inside `requestSearch`.** Holds are written first, then the same-revision items. Stated in D5 and both state-table rows; task 4.1 names the hold rule and this order.
2. **The same-revision item's `identity` change.** It now runs from the lineage's effective revision (`effectiveMatch`) to the row's, with empty `fields` when they are equal (D5, state table). A lineage on an older revision is moved by the `match` item that follows.
3. **Requeued lots.** D9 says the old group's hold is not carried to a requeued lot's new group G′, which is harmless (G′'s claim waits on `lotMayRun`, and G′ has done no work there). The invariant now reads "delivered to a group that still holds the lot".

**Impact check.** Every change is to the plan's text; no code reader changes. The searches:

- `grep -n "hold" design.md`, reading every order bullet in D5 and D13;
- `grep -n "hold" specs/processing-agent-sessions/spec.md`;
- the task 4 hold cases.

Each match was walked against the hold rule, as listed above. The `effectiveMatch` reader the same-revision item now uses is D3's (`processing/match/modes.service.ts:83`), unchanged.

### Review round 6 (Opus subagent on `ead311696`)

The round 5 fixes were verified. Round 6 found no blocking findings, so the review loop stops here. Its three non-blocking findings were batch-fixed:

1. **A hold was triggered by `lotMayRun` going false for reasons other than the identity.**
   - **What went wrong.** Every `requestSearch` raises the search generation. `itemCurrent` (`intake-server/src/processing/match/modes.service.ts:147-159`) treats a pending `match` item as not current while a search is pending. So a lineage that had not yet acknowledged its `match` item got a `search` hold from any drift search, Part choice, decision, match note or same-content republish. Worse, in a race (a same-revision search answered at once by its `identity_decision` item, then a count correction), a `stale` hold was written that no settlement answers, and it hid the next real hold.
   - **The fix.** The hold now follows the identity check's own cause:
     - currentness paths and the basis repair send a `stale` hold only when the lot's identity sources are not current (`pinnedIdentityCurrent` fails);
     - `requestSearch` sends a `search` hold only when the identity is not current or the request advanced the row's revision past the lineage's effective revision.
   - The hold rule for answering is unchanged.
   - **Where it is written.** D5, the state table's `identity_hold` row, a new invariant (every hold has its cause), task 4 (the behind-lineage case and the race as RED cases) and the sequence generator (both added as events).
   - **"No hold" and "sends nothing" claims re-walked.** Each agrees with the new trigger:
     - D2's "no hold is sent while the replaced identity was current";
     - D5's `requestSearch` caller bullet (same-revision replacement while current);
     - D5's same-revision bullet ("a drift search, a Part choice, a decision or a match note that stales nothing therefore sends nothing");
     - D5's in-flight orders;
     - D13's same-content republish bullet;
     - the stage-pipeline spec's "The same MPN at a higher confidence" ("with no hold");
     - the sessions spec's in-flight and "Same content after a hold" scenarios;
     - task 4's "no hold" cases.
2. **"Ended by that identity's settlement."** The new-revision in-flight order (D5) and its spec scenario now say what happens at the lead's next identity. With other content, it sends a new `search` hold answered by that identity's `match` item. With the same content, it sends no new hold, because the identity is current again and the revision does not move; the stale identity's hold was already answered at `g1`.
3. **The `endGroupMembership` citation.** It is now `processing/lot-groups.service.ts:98`, which calls `updateMemberOpenQuestions` at `:106`. I checked every `:106` citation: notes rounds 2 and 3 cite `:106` for the `updateMemberOpenQuestions` call, which is correct.

**Impact check.** These are plan-text changes only.

- **The trigger's readers in code.** Each was re-read in the code at `ead311696`:
  - `pinnedIdentityCurrent` (`processing/stable-identity.service.ts:468`);
  - `effectiveMatch` (`processing/match/modes.service.ts:83`);
  - `itemCurrent` (`:147-159`).
- **The plan.** `grep -n "no hold\|sends nothing\|sends no hold\|gets no hold" design.md specs/*/spec.md tasks.md`:
  - design.md: `:57`, `:141`, `:142`, `:144`, `:148`, `:159`, `:237`, `:278`, `:306`;
  - `specs/processing-stage-pipeline/spec.md:17`;
  - `tasks.md:134`.
  - Each was checked as listed in finding 1. `:237` (D9's requeue) and `:278` (retries) don't depend on the trigger.

### Focused verification of the round 6 batch (Opus subagent on `00b0ed844`)

No blocking findings. The reviewer walked every hold order against the new trigger and the unchanged hold rule. Every hold is answered once the lot may run, and no real identity change goes untold.

Three non-blocking findings, fixed by the coordinator:

- **Old wording:** the leftover "transition to not allowed" in D5 and the notes now reads "a new cause".
- **Invariant too weak:** the "every hold has its cause" invariant and its state-table cell now require that the request moved the revision. The weaker form would have let a regression of round 6's fix pass the sequence test.
- **Spec wording:** the sessions spec now says "current for a session".

## Corrections from BI-072's Match hold fix (2026-12-23)

BI-072 design D13 (NS-9) decided that a stale `research/1` that only gave a search key doesn't hold its lot. D3's check read the identity with its notes, which would have brought the hold back. Corrected:

- D3's `identityPinCurrent` uses `identityPartsCurrent`; `lotMayRunSql` reads the base and amendments; "identity sources" now means those, for every reader in D3's table, the basis repair, `addPinned`, D5's `stale` hold and D6's reliance.
- The decision table gains a stale note, in D3 and task 3.
- D3's list of unchanged readers names functions, since their lines moved.
- The proposal no longer says that a stale match note must be published again.

## Correction from BI-072's republishing rule (2026-12-24)

BI-072 design D15 (NS-10) decided that a lot's match notes stand until its identity revision or Capture binding changes. D1 keeps the revision for an equal identity, but `onLeadIdentity` requests the search with no notes, so the lot would have lost them. D1, task 2's cases and the `processing-match` requirement now say that a kept revision keeps the notes.

## Re-evaluation against main (2026-12-29)

Checked at `6648a6699`, 186 commits after the plan's own check. Read from the code; no test was run for it.

**Still right.** Both release paths, the claim's release before a first turn and the revision that counts proposals are all still there, so the problem stands. RV-1 to RV-7 and the PR order stand. BI-071 is archived and BI-072's PR-A to PR-E are merged, so PR-A and PR-B can start.

**Corrected in the plan:**

- A stale amendment has no way out, so a hold could go unanswered. Raised as RV-8 (design D14), before PR-C.
- Undetermined fields are on Examine's proposal and not in the merged identity (design D1).
- `native-agent/3` also runs Research and Images, so its packs change too (design D12, tasks 6 and 10).
- `LOT_ONLY` and the session runner's tool lists replace `STAGE_LOT_ONLY` and `STAGE_ONLY`. A new tool must be in both files.
- A patch path's index goes to 99, not 63: `sources` holds up to 100 entries.
- The `/6` pipeline is gone, so the non-goal about earlier inputs is removed. BI-011 removed the words about them from the `processing-coordination` delta and the main spec when it was archived.
- `RESPONSE_GUIDANCE` and "override judgement" were BI-072's planned names. The code has `valueNotices`, which a kept output must reach through `publish`'s shared store. Task 4.1 finds the notices' current response wording.

**Answered since the plan was written:** a message that arrives after a turn's last tool call is not lost (BI-072's live check, with a chat message on Claude; Codex was not checked).

**Overlaps:** `link-proposal-sources` moves the queries that `groupMemberPinFailuresSql` is built from, and whichever merges second rebases. BI-079's PR-B waits for this change's PR-C.

## Implementation

### PR-A (task 1)

- **2026-12-29T17:40+11:00, readers (1.1).** Only `changeWords` (`frontend/src/processing/revision-words.ts`) switches over every change kind. The control lane's SQL (`group-lanes.repository.ts`, `session-reads.repository.ts`) and the group prompt (`session-runner.service.ts`) name `match_hold` themselves and learn `identity_hold` in task 4. Tools are declared in `TOOLS` (`agents/tools/server.ts`) and offered by the lists in `session-runner.service.ts`.

- **2026-12-29T17:40+11:00, departures.** The applier refuses a protected path, not the schema (design D6). No fixture builders, since nothing would call one yet. The kept and closure fields are on session history's entries as well as the Processing read, because task 9 shows them in both. `closure` carries the reason, the note and the time; the closing attempt and revision stay in the table.

- **2026-12-29T17:40+11:00, impact check.** Every new field is optional and no server code writes one, so today's replies are unchanged. A test walks both output schemas and fails if a later field is out of a patch path's reach. Tried on the applier: inherited member names, an index on an object, a member name on a list, an index past the end, and a value shared between the patch and the result.

- **2026-12-29T18:20+11:00, review round 1** (Opus 5.6 subagent on `92eef71a1`): two blocking findings, both fixed here. The answer payload had no place for the two identity revisions design D8 promises, and a retained kept output did not say which revision it was kept under. Of six others, all fixed: the decision notice's questions and flags became change kinds, since `reason` is cut without an error; D14 now follows Match's sweep, which also covers the claim's basis repair; the drop's decision notice follows D5; documents that disagreed; the schema walk fails on a keyword it can't follow; and a patch value's missing type is checked live in task 12.

- **2026-12-29T18:20+11:00, #1282's PR changed shape.** Its drop runs in Match's sweep (`requestDriftedSearches`), not in the transaction that staled the amendment. Checked against the hold rule: a `stale` hold at `g` is answered at the drop's later generation, and a drop no currentness call saw sends its own `search` hold when it moves the revision.

- **2026-12-29T18:20+11:00, impact check for round 2.** The added fields are optional and unwritten. The two new kinds reach only `changeWords`, which now words them.

- **2026-12-29T19:00+11:00, review round 2** (same reviewer, on `4b0f3cea4`): nothing blocking. Four wording points in the plan, all fixed: which item answers a hold when the dropped amendment had added nothing, a cause the store check does not see and why that is safe, the basis repair's hold, and the lists that omitted the new shapes. #1282's PR should check that `claimPinnedIdentity`'s request to publish again does not contradict its drop notice.

- **2026-12-29T19:30+11:00, review round 3** (same reviewer, on `c2a705089`): nothing blocking. One gap in the plan, fixed: no PR gave the fields it returns a read level, so a tab open across the deploy would have refused the whole response. PR-C and PR-D now each add one. PR-A needs none, since nothing returns the fields yet.

### PR-B (task 2)

- **2026-12-29T21:30+11:00, callers and readers (2.1).** `nextIdentityRevision` has one caller, `requestSearch`. Its ten callers pass the identity's own keys as `coreKeys`, or as `keys` for an identity without notes. `undetermined` is on Examine's proposal. The revision's readers are the outcome pin (`outcomePinned`, `held.repository.ts`), what an output was published under (`processing_proposal_match`, read by `selectProposalsMovedOnMatch`, `selectReliesOnMovedOutcome`, `selectLotProposals`, `selectCurrentLotProposals` and `selectProposalForFill`), match items (`modes.service.ts`, `queue.service.ts`), identity work (`stillBuildsOn`, what a session knows), restarts, validation's pin and the claim's sealed match.

- **2026-12-29T21:30+11:00, the readers under a kept revision.** Each one that could now take an output of the replaced identity also checks that output is not stale, which the replacement makes it. The exception is a `research/1` whose match note waits to be merged: its keys now merge instead of being superseded, as D1's rule for notes says.

- **2026-12-29T21:30+11:00, departures.** The merge stays synchronous: `requestSearch` reads the proposals and `identityContent` is a pure function. `propose`'s description explains `unchanged`, since a tool result has no text of its own (design D2). The equal-identity flow is tested in `stable-identity.service.integration.test.ts`, where the lead publishes, not in the settle tests. The 64-field, reordered-alias and SKU-as-alias cases are unit tests of `identityContent`. The operator's MPN and SKU corrections were already integration tests that expect the revision to advance.

- **2026-12-29T21:30+11:00, consequences.** A stage the operator cancelled, or that failed, stays so when an equal identity keeps the outcome, since Match keeps such a stage's state with a kept outcome; Start fresh restarts it. A finished stage, or one stopped by its stale identity, starts again. An open match question is still asked afresh after an equal identity, because `questionPinned` compares the identity itself.

- **2026-12-29T21:30+11:00, impact check.** Four existing tests republished a current identity word for word, which now stores nothing; those now change its summary, or its maker where the test needs a new revision. Removing the publish check, or capping the content at 64 fields, fails the test written for it.

- **2026-12-29T23:40+11:00, review round 1** (Opus 5.6 subagent on `3fecdcdaa`): two blocking findings, both introduced here and both fixed.
  - An operator identity that kept the lot's notes was never searched without them, so Match lost which identifiers were the operator's, and Research's next note dropped their MPN from the search. A request with notes now also seals the identity's own keys (`core_keys`).
  - Start fresh on a failed or cancelled stage waited for an identity that had already been replaced by one saying the same. It now takes the lot's current identity when the attempt works under the same revision.
  - Also fixed: an identical identity is stored when a merged amendment is stale, since that drops it. A seeded sequence test of search requests (`state.service.sequence.test.ts`) checks the revision, the notes and the operator's identifiers; the wider sequence test stays in task 7.

- **2026-12-29T23:45+11:00, impact check for round 2.** Every reader of a request's bytes goes through `decodeRequest`, and only `operatorKeysOf` looks one up by identity. `restartIdentity` has four callers: the two with a sealed input pass its revision, and the two for a stage no session claimed pin the current identity already. Each fix, taken out, fails its test.

- **2026-12-29T23:57+11:00, merged `main` with #1576.** It keeps an operator's correction on an existing Part by reading its identifiers with `operatorKeysOf`, so it depends on the round 1 fix to that function. Its tests pass on the merged code; one now gives each republished identity its own summary.

- **2026-12-30T00:15+11:00, review round 2** (same reviewer, on `047a6ab27`): nothing blocking. Five small points, all fixed: searches stored before `core_keys` are named as incompatible test rows in task 2 and the PR; the fake batch leaves notes out as the query does; the sequence test restarts the operator's revision after an Examine identity and keeps it for the same identifiers; `decodeRequest` checks `core_keys`; and D2's wording about stale amendments covers only lots on Examine's identity. The sequence test has no amendments; task 7's does.

- **2026-12-30T00:32+11:00, review round 3 and CI.** Round 3 (same reviewer, on `f87c9071d`) was clean. CI's policy job then failed: `table-ownership.json` pins the statement that stores the lot's Match row, which gained the digest column. Its fingerprint is updated; its tables and access are the same. The policy tests now run locally too.

### PR-C (tasks 3 to 7)

- **2026-12-30T09:29+11:00, readers of the sealed pins (3.1).** Search: the grep in task 3.1 on `main` at `4d70d4e4d`. Every match is in design D3's table, which gains three:
  - `finishedIn` (#1587) asks whether a finished session's sealed pins that left the identity are current.
  - `workRestsOn` (#1602) keeps work an operator's correction covers when Examine names the lot again.
  - The claim of an unclaimed lot already reads the row's own identity, so it doesn't change.
- **2026-12-30T09:29+11:00, what seals a revision (3.1).** Every `/7` lot input seals `match.identity_revision`: the claim, `queuePlannedStages`, Start (`match/start.service.ts`) and replacement.
- **2026-12-30T09:29+11:00, causes of a drop (3.1).** `staleAmendments` acts on a stale row, a broken basis or replaced note at any depth, and an output whose outcome moved. `pinnedIdentityCurrent` sees the first three. The last can't arise, since publishing refuses an amendment resting on the lot's own outputs.
- **2026-12-30T09:29+11:00, departure.** #1587's restart of finished work and #1602's `workRestsOn` exist because a session is tied to the proposals it was sealed with. PR-C removes that tie, so it removes both and keeps their tests' outcomes, except that finished Research now stays finished after a drop instead of starting again (design D14, and the modified scenario in `processing-match`).
- **2026-12-30T12:10+11:00, paths that end or requeue a lot's work (4.1).** Search: `supersedeJobAttempts(`, `queueLotWork(`, `leaveGroup(` and `endGroupMembership(` in `intake-server/src`. An identity change reaches none of them now. What still does:
  - a regroup or retirement (`regroup.service.ts`, `group-turn.service.ts`) and a cancel (`jobs.service.ts`);
  - Start fresh (`session-replacement.service.ts`) and finished or failed work (`lot-work.service.ts`);
  - an outcome that skips the stage or a binding the session can't continue (`match/queue.service.ts`, through `job-queue.service.ts`).
- **2026-12-30T12:10+11:00, who holds a lot (4.1).** Search: `cascadeAll(`, `requestSearch(` and the claim's repair. `holdStoppedLots` runs last in the three currentness writers, in `bumpObservationSet` and in the claim's repair. `requestSearch` covers the rest: holds first, then same-revision items. Its lock order is the capture's, then the jobs', then the inbox rows', as `notifyRevision` has it. A decision's changes go through `notifyRevision`, which splits a long one.
- **2026-12-30T12:10+11:00, questions (5.1).** A group's question is stored on the lot's job. `close_question` locks the capture, the job, attempt and session, then the question, and writes the stream head last, as `answerSessionQuestion` does. Each reader of `processing_question.state` asks for `open`, or shows the state, so a closed question reads as `superseded` already did.
- **2026-12-30T12:10+11:00, packs (6.1).** The pack rows changed; no guide row did, since none said that an identity change releases a lot. A session sealed under the old digests is refused at its claim, so existing batches must be removed first.
- **2026-12-30T12:10+11:00, departures.**
  - `identityPinCurrent` and `lotMayRun` are in `match/modes.service.ts`, beside the mode they compare with, and the notices in `identity-notices.service.ts`.
  - `holdStoppedLots` takes the batch and asks about each lot its sessions hold, so no writer has to say which lots it touched.
  - Start fresh with an unread `match` item starts from that item's outcome (`restartMatch`).
  - The decision table for `lotMayRun` is `match/held.repository.integration.test.ts`, beside the SQL it checks.
  - In the sequence test Images publishes nothing; the synthetic turn's tests cover its output.
- **2026-12-30T12:10+11:00, found by the sequence test and the task 4 cases; all fixed.**
  - A publish citing the replaced identity was refused as `source_not_delivered`, which reads as a mistake in the citation. The identity check now runs before the source check, and a proposal that was once part of the lot's identity is refused as `stale`.
  - A hold woke an idle group whenever another of its lots could run. `wakingInboxItem` now leaves holds out, and the sequence test checks that something else was unread. A group with only a hold unread would then have shown as waiting for notices to settle, so a group counts value notices alone, as a single session does.
- **2026-12-30T12:10+11:00, the sequence test's databases.** Its first version kept every run's database until the end, which could have filled the shared test server. Each run now drops its own, and so does the facts and identity sequence, which had the same fault.
- **2026-12-30T13:20+11:00, tests that expected a released lot (4.4).** The facts and identity sequence now checks that a republish or a correction ends no membership. Its model of flags and questions expects a refusal while the session is behind its lot's identity. Two Match gate tests expected a held lot to have no session; it now waits in the ones it had.
- **2026-12-30T14:00+11:00, the functional case waits for PR-D.** The design extends `stage-briefs.functional.test.ts` with a reading corrected mid-turn, after which the session keeps an output. Keeping needs `keep_output`, so the case lands with it. Until then the stale-lots sequence test covers the lot staying and the other lot publishing.
- **2026-12-30T14:50+11:00, PR-C review round 1 (Opus 5.6 subagent, `c0eef9af8`).** Nothing blocking. Three integration files not run before the review failed: two expected the lot to leave its session, and the Records read sends one more query for the closures, so its limit is now 170. Fixed as well:
  - A second search of an identity the session hadn't read yet said the lot could be worked on again. It can't until Match's item moves the session to that revision, so the same-revision item is no longer sent to a session behind it.
  - A decision item gave every output the reason `source_superseded`. It now gives the reason stored for it.
  - The sequence test gains an operator's stated identity, evidence removal and restore, same-item marks, Check again and an unavailable Match. It checks that each hold had its cause, and that the slot scan and the claim agree. A retired lot stays out of it: retirement ends the membership, which the group turn tests cover.
  - Not a defect: an output published after Match's item but before the session reads it is stale at once, because it was worked out under the earlier outcome. The item says to acknowledge it before publishing. This was so before the change.
  - Left for follow-up, pre-existing: a search that settles while its batch is archived tells the lot's sessions nothing, so the lot waits after a restore until Check again (#1650). Reproduced.
- **2026-12-30T15:40+11:00, migrations 0120 and 0121, read level 24.** `main` took 0118 and 0119, and #1618 holds 0117 and read level 23. `main`'s 0118 also changes Research's packs, so their digests were read again from a database with both applied. Check the numbers again before merging.
- **2026-12-30T16:20+11:00, review round 2** (Opus 5.6 subagent, `475292ed4`): nothing blocking.
  - The events added after round 1 rarely ran at CI's four cases, and none was required. A fixed run now takes each kind once and requires its result. It fails when `tellSameRevision` tells a session behind the revision to go on, checked by removing that return.
  - A lot excused from the membership check stayed excused. It is now excused until Match records its next outcome. One settlement is too short: a changed draft Part takes effect at the lot's next search.
  - Read level 24 was safe only behind #1618, which has since merged with 23.
- **An observation added to or moved from a lot still releases it from a session that hasn't started** (`lotRegrouped`), as the proposal keeps it. The fixed run covers it.
- **2026-12-30T16:35+11:00, migrations now 0121 and 0122.** `main` took 0120. Read level 24 stands, as #1618 merged with 23. Its 0120 refuses a database holding proposals, so existing batches must go before either change starts.
- **2026-12-30T17:10+11:00, review round 3** (same reviewer, `950b48463`): nothing blocking. Four nits, fixed: these entries sat under open items, the architecture guide read as if a held lot's question couldn't be closed, and two required results in the fixed run were too loose or too exact.
- **2026-12-30T17:40+11:00, a deep run left a lot held.** Its last search found InvenTree unavailable, so it waited for Check again, as Match's spec says. The test's final step only republished the same identity, which starts no search; it now checks such a lot again.
- **2026-12-30T18:30+11:00, migrations now 0122 and 0123.** `main` took 0121.
- **2026-12-30T19:20+11:00, review round 4** (same reviewer, `9fa845f8d`): no product fault. The merge broke `held.repository.integration.test.ts`, whose proposals are written by hand and had none of the links `main`'s staleness queries now read. They get them now. The files run after a merge must include every test this branch adds, not only those near the conflict.
- **2026-12-30T19:50+11:00, review round 5** (`b78084022`): clean. **Read level is now 25**, as `main` took 24 before CI finished.
- **2026-12-30T20:50+11:00, first full CI run** (`2df68aae7`), after review round 6 was clean. Two tests still expected the old behaviour, and are changed:
  - `lot-groups-more.functional.test.ts` expected a new decision to move an unstarted lot to another session. It keeps its session.
  - The host releases sequence expected an undelivered photo to be refused before a changed identity. `publish` checks the identity first, so a held lot's session hears the reason that applies.
  - The Coverage job found the new notices service one line short of the written-lines rule. The rule for when a decision answers a hold is now `holdAnswered`, with unit cases.
- **2026-12-30T21:00+11:00, migrations now 0123 and 0124.** `main` took 0122.
- **2026-12-30T21:20+11:00, read level now 26.** `main` took 25.
- **2026-12-30T21:35+11:00, review round 7** (`ebfcad1e0`): clean on the code. One nit, fixed: #1660 halved the Records read to 78 queries, so its limit is now 85, not the 170 this change had raised it to.

### PR-D (tasks 8 to 11)

- **2026-12-30T19:00+11:00, task 8.1: `publish`'s steps, all of which a keep repeats.** The tool's own checks (kind, mode, text, web sources; for images, repeated and uncited recipes, page scope and lot scope), then `publish`: web pages, the lot, misplaced values, retirement, the changed identity, delivered sources, current reliance, current values, the hold, markings, reference rules, removed sources, room, then the store and its notices. A keep calls the same functions with one more argument, the earlier output, so no step can differ. A retained proposal is read by the Processing read (`selectCurrentProposalsByJob`) and the session history (`selectAttemptProposals`); both now say what an output was kept from.
- **A whole copy is found at any remove.** The design returns an output's plain kept copy when it is current. A copy can itself be kept at a later change, so `keep_output` follows the chain from the output named.
- **A changed source is named by the keep, not by `publish`.** `requireCurrentReliance` moved to its own module so a keep can ask about one source at a time. That runs only for a reliance taken from the earlier output; a restated one gets `publish`'s own message.
- **2026-12-30T18:55+11:00: the kept `images/1` cases moved to the integration file.** They are in `keep-output.service.integration.test.ts`, not `image-tools.service.functional.test.ts` as planned. A keep renders nothing, so it needs no decoder, and the integration file runs before a push. The keep in `stage-briefs.functional.test.ts` waits for task 10, whose synthetic turns make one.
- **"The lot stays reviewed" is tested on the bytes a review binds.** The case reads them from `materializeWithMedia`, for a lot whose new Part takes its description from Research. The seeded lot can't be marked reviewed without more choices that have nothing to do with keeping. A reworded summary leaves those bytes alone; a new description, or a lower level on it, changes them.
- **2026-12-30T19:24+11:00, task 9: a record names its kept outputs itself.** The records read gives each record `kept_outputs`: the outputs its values come from that were kept, with their session's job. The Records page doesn't always read Processing, so it can't look them up. One line per output, not per value, says what it was kept from.
- **An earlier output is named by a way to it, not by its ID.** History leads to its entry when that is loaded; a record's line leads to the session. The app shows IDs only in debug mode.
- **Whether a question predates the identity comes from the Match read.** That read has the lot's revision now. Review reads it only for a lot whose open question has a revision, under the key the Match step uses.
- **2026-12-30T19:32+11:00, task 10: the scripted session keeps what a decision item lists.** Images keeps its output whole. Research patches the summary, in full mode only, since gaps mode takes fewer fields than an earlier output may have. A keep refused as `stale` is published anew; any other refusal fails the turn. A stale output with no identity change (a changed quantity) is still published anew.
- **The decision item's own reason now names `keep_output`.** It said to publish a revised output, which would have contradicted the pack.
- **2026-12-30T19:46+11:00, task 11: the sequence test keeps Research outputs only.** Its Images group publishes nothing, so it has nothing to keep; the integration file covers kept images. Outputs there rely on the lot's note and identity alone, so a keep without `relies_on` must be accepted exactly when the session is under the lot's current identity, and the test requires that.
- **2026-12-30T20:00+11:00, PR-D review round 1 (Opus 5.6, `eac91e08b`): one blocking finding and four smaller ones, all fixed.**
  - An output that relied on nothing but the earlier identity was refused with another tool's error once the operator gave the identity, which has no proposal to cite. The refusal now asks for `relies_on`.
  - A plain keep after a patched one returned the older whole copy and left the patched one newest. It now stores a new copy.
  - The scripted Images session kept before fetching its photo. A refusal with no issues sent an empty list. Three guides didn't name the tool.
  - Impact check: `selectHeldCopy` has one caller, `currentCopy`, and that has one, `prepareKeep`. `listIssues` has two, the tool reply and the keep's wrapper, and both take none. A repeated plain keep still returns the first one's copy.
- **2026-12-30T20:29+11:00, PR-D review round 2 (Opus 5.6, `3bc7f80d8`): three blocking findings and two smaller ones, all fixed.**
  - Two queries took a lot's newest output by attempt number and message sequence. A group's number comes from its anchor lot's job and the sequence starts again in each session, so after Start fresh the older session's output could win. A keep of the current output then stored a copy each time, and the decision item (merged in #1645) listed the replaced session's output. Both now read `lotOutputsSql`, which orders by when the lot joined each session. The regression fails under the old order.
  - The ownership map hadn't followed the first round's query, so the policy suite failed. The spec's scenario still gave the old rule. A keep that restated `relies_on` dropped it when a copy was current.
  - Impact check: every `number DESC` order in `intake-server/src` was read. Those left are on one job's own attempts (Examine's lead), already order by `joined_at` first, or are the two datasheet reads in #1690.
  - The sequence test now takes the newest output from the order it saw them stored, not from the query.
- **2026-12-30T20:45+11:00, PR-D review round 3 (Opus 5.6, `86c7d599f`): nothing blocking; three small findings, fixed.**
  - A kept output was said to follow an identity change, but a changed Part decision or a patch of a current output can also lead to a keep. The line now says which identity revision it holds for.
  - A Part record shared by two lots could show two identical lines. Each now names its lot.
  - The sequence test picked the output to keep by message sequence alone, so a tie could change what a seed did. It now uses the order it saw them stored.
  - Records can show an earlier current output of a lot instead of its newest (#1609, pre-existing). Keeping an output whole and then patching it is one more way there.
  - A random seed then failed: a lot moved to another Part left its session after Match had asked about it. That is the designed release. The test took Match's question for its decision, so it expected the lot to stay; it now waits for the decision. The failing seed passes.
- **2026-12-30T21:03+11:00, PR-D is now migrations 0126 and 0127 and read level 28.** `main` took 0125 and level 27 for suggested tags (#1671).
  - Keeping an output runs publish's checks, so one with suggested tags is refused once the operator turns Auto tags off. The refusal now says to remove them with a patch, and a test covers both.
  - The scripted session stops on that refusal instead of patching. Only a developer who turns Auto tags off between two scripted turns meets it.
- **2026-12-30T21:15+11:00, PR-D review round 4 (Opus 5.6, `ccb80a15d`): nothing blocking; three small findings.**
  - The line on a kept output could be read as naming the earlier output's identity revision, and one kept output on a shared Part didn't say whose it was. The revision has its own sentence now, and the lot is always named.
  - A keep after Start fresh marks a new category or suggested tag as unchecked when the new session hasn't searched for it by then, even if the replaced session had, and the copy stays marked so. Left as it is and written in design D6: a check belongs to the session that made it, and the mark only asks for more care.
  - The server's release code was compared with the sequence test's new rule, and they match.
- **2026-12-30T21:22+11:00, PR-D review round 5 (Opus 5.6, `4e548ea6e`): nothing blocking.** Design D6 said a copy's unchecked mark ends when the session searches; it stays, since the mark is stored with the copy. Corrected.
- **2026-12-30T21:32+11:00, the deep sequence run found the test too strict about a keep.** It expected one to succeed whenever the lot's identity was current. Match can ask about a lot again under the same identity, such as after its Part is added to InvenTree, and then nothing may be stored for it (design D6). The test now asks Match's gate, fails if anything is stored for a held lot, and a direct case covers the refusal.
- **2026-12-30T21:51+11:00, the scripted keep moved from the functional file to an integration test.** Its first CI run failed: the functional case waited for the scripted Examine session to identify the lot again after the operator corrected its reading, and that session leaves a corrected reading alone. The integration test gives the new identity itself, and runs the session's real turn and tool server without a worker. `stage-briefs.functional.test.ts` is as it was on `main`. The case planned for `lot-groups.functional.test.ts` is the fixed start of the stale-lots sequence test, so the design now names that.
- **2026-12-30T21:58+11:00, PR-D is now migrations 0127 and 0128 and read level 29.** `main` took 0126 and level 28 for the zip of a batch's files (#1681).
- **2026-12-30T22:04+11:00, the deep sequence run moved to CI.** A local run stopped after 19 clean cases when the shared test server's disk filled. The Deep workflow's PostgreSQL list also left this sequence test out since PR-C added it (introduced by this change), so its nightly run never searched it. It is now in the list, and changing the workflow makes this PR run it. The other files the list leaves out are pre-existing and belong to #788.
- **2026-12-30T22:09+11:00, PR-D review round 6 (Opus 5.6 subagent, `ff47627a7`).** Nothing blocking. Both findings were introduced by this PR.
  - The keep tests the design names for `processing-stages` and `processing-images` weren't in those flows' lists in the test register. They are now. No test has a running worker wake a session that then keeps: the integration test queues the resume itself.
  - The sequence test asks `matchGate` whether Match holds a lot, as the server does, so it can't catch a fault inside that function. Accepted: the gate has three test files of its own, and the fixed-order case must still store a whole and a patched keep.
- **2026-12-30T22:42+11:00, the deep sequence run passed in CI on `845a7f641`.** Forty random orders from seed 1938467535, with keeps stored whole, stored patched, refused as stale and already current among them. The tooling test that counts Deep's PostgreSQL files failed in CI on the same commit and now expects nine.
- **2027-01-02T14:12+11:00, the live check ran on `main` at `046a3c003` (task 12.1).** One batch of three lots (1N4148TR, LM358N, BC547B) ran in the agent VM, with `claude-haiku-5-5` for Examine, Research and Images. Two Images sessions were then restarted on `gpt-6.1-sol`. Nothing was applied to InvenTree, which was the mock.
  - One Research session and one Images session held all three lots throughout. No correction claimed a new Research or Images session. The only other Images attempts were the two restarts asked for.
  - Five corrections were made: two to the LM358N reading and three to regions. Some landed during Research's turn and some after Images had finished. Each time the groups holding the lot were held, then told what to decide.
  - Holds lasted from 1 to 58 seconds. BC547B's wait for Match lasted 152 seconds, because Match was waiting for an answer from Review.
  - Both providers kept outputs, whole and with a patch: text in `research/1`, and a whole crop view in `images/1`.
  - Research revised LM358N's output after each identity change, and kept BC547B's twice: once with a patch to its description, and once whole since nothing it said had changed. Images revised LM358N's set twice, and kept or patched the others when only a region had moved.
  - Images asked one question when LM358N's reading stopped matching the photo, and closed it as answered by the change once the reading was put back. No session closed a question the change hadn't settled.
  - Holds reached Research while its turn was running. None was seen arriving just as a turn ended, so BI-072's answer for that case still rests on its own check.
  - Publishing BC547B's identity again with the same content stored nothing and sent nothing.
- **2027-01-02T14:12+11:00, the live check found two faults in what the server tells a session, both introduced by this change and fixed here (task 12.2).** The wording is in server code, so no pack changed and there is no migration.
  - **A hold read together with its release was obeyed.** An idle session gets both in its next read, the hold first. Claude's Images session took the hold as still in force four times out of four, and left stale outputs undecided. Claude's Research session and Codex read it correctly. The `match` item and the same-identity decision now say that any hold on the lot is over. That is always true when one is read, since a held lot's own items wait.
  - **The turn owed for a released lot said only that nothing was new.** The session answered that there was nothing to do. The prompt now names the released lots.
  - Withdrawing the answered hold was considered and not done: an item already given in a read can't be taken back, so the wording would still be needed.
  - The tests missed both because the scripted agent skips a hold that a decision follows. They now check the wording itself.
  - Checked again on the same batch with the fix: a region correction reached the idle Images session as a hold and its release in one read, and the session previewed the new crop and kept its output with a patch. The owed turn didn't come up again live, so only tests cover its prompt.
- **2027-01-02T14:12+11:00, one pre-existing fault found by the live check is #1921.** A refused citation doesn't say which source was at fault. Research published test outputs to find out, and one was stored and made Match ask the operator.
- **2027-01-02T14:12+11:00, impact check before review.** `owedModes` now returns each mode's lot with its item. Its callers, found by searching for the name, are the claim, the turn's send check and `turnOwed`; the first two were changed and the last only counts. `promptedInbox` in the test support reads the new prompt. `HOLD_OVER` is used by the two places that send an item releasing a lot.
- **2027-01-02T14:25+11:00, PR-E review round 1 (Opus 5.6, `ac726e5e5`): nothing blocking, six small findings, all introduced by this PR and fixed.**
  - The prompt could name a lot held again between the claim and the send. Such a turn now goes back to the queue, and its next prompt is built again. No debt is spent.
  - "You have not worked there since" was untrue for a session that had only asked a question. It now says that no output was stored, which is what the server knows.
  - The spec named owed lots only for a turn with nothing new; the code names them on every resumed turn, and the spec and a test now do too.
  - Task 12.1's record lacked what was closed and whether a hold came at a turn's end, and task 12.2 didn't say that no pack changed.
  - The blank lines added between older entries are gone. The 2026-12-30T22:42 entry's "failed in the same run" was wrong: the tooling test failed in CI on the same commit, not in the Deep run.
  - Impact: the put-back reuses the path a changed inbox count takes, for resumed group turns only. A fresh turn names no owed lots, so it still sends and only the lots it works on spend their debt.
- **2027-01-02T14:36+11:00, PR-E review round 2 (Opus 5.6, `5abd1d8fa`): nothing blocking, three small points, all introduced by this PR and fixed.** The spec named every released lot without an output, where the code names only those still owed a turn. The integration case now checks that the turn is put back by itself. A comment lost a clause that another comment already covers.
- **2027-01-02T14:43+11:00, PR-Z: specs synced and the change archived.**
  - Three requirements in the delta predated changes to the main specs, so each took the newer text first: the lot's Capture binding among the pins in "Evidence-based currentness", "each once in a row" in "Lots leave a group only for these causes", and the more exact conditions in "A lot waits until it is matched without its stale amendment".
  - `keep-match-lots-answerable` also modifies that last requirement. This change went first, since its behaviour is merged and the other still has open tasks. The other's copy now has this change's scenario about finished Research, with its own additions kept.
  - The overlap check's other warnings name changes that touch the same capabilities but none of the same requirements, so their order doesn't matter.
- **2027-01-02, PR-Z review round 1 (Opus 5.6, `368613734`): two blocking spec errors and two small points, all fixed.**
  - Introduced: "Sessions work under an identity revision" left out a revision the session's own merged amendment made, which design D3 and `worksUnder` allow.
  - Introduced, in part: "Stage work is sealed with the binding" still refused work sealed under an earlier outcome even when a `match` item was waiting to move it on. The delta now modifies it. For sessions that had already started, this was wrong before this change.
  - Pre-existing: a scenario said that Match queues any finished lot again. It now leaves out a lot that a session still holds.
  - Introduced: blank lines added between older notes of `keep-match-lots-answerable` are gone.
- **2027-01-02, PR-Z review round 2 (Opus 5.6, `73badcf40`): two blocking errors, both in round 1's rewrite of "Stage work is sealed with the binding", fixed together.** It covered a waiting `match` item but not one already applied, and its last sentence still queued again work whose binding can continue. Both were partly wrong before this change. The paragraph now follows what an attempt works under (`effectiveMatch`), as the gate and the settlement do, rather than adding another exception.
- **2027-01-02, PR-Z review round 3 (Opus 5.6, `f9a242260`): one blocking error, introduced by round 2's rewrite and fixed.** The last sentence said that only unfinished work is queued again. Finished work is too, since a changed binding makes its output stale, and cancelled or failed work is not when the outcome is kept. Three rounds found errors in this one paragraph, so each of its sentences was checked against every branch of `reconcileOutcomeStages` and `matchGate`.

## Open items

- The Examine lead's open questions on a lot are not listed in any notice after an identity change (design D5). Review marks them and the lead can close them. This is a deliberate limit; a later change that sends the lead a decision notice would own it.
- \#1921 (pre-existing, found by the live check): a refused citation doesn't say which source was at fault.
