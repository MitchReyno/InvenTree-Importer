# Change proposal

## Problem and intended outcome

When a `/7` lot's identity changes after its Research and Images sessions have run, the lot is taken from them and started again elsewhere:

- Examine publishing the lot's identity again stops the lot's Research and Images work, ends its membership in their groups and, once Match settles, queues it as a new job that a new session claims. This happens even when the identity says exactly what it said before, because the identity revision counts the proposal, not what the lot is.
- An operator's identity correction and another session's amendment take the same path at Match's settlement.
- A lot whose identity broke before its group's first turn is released at the claim, so a group sealed a second before an identity change costs a second session (the batch in [`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/README.md) showed two extra sessions from one such lot).
- A session told that its work is stale has one way back: publish it again in full. It cannot say that an earlier output still holds.

[`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) (BI-072) stops count and same-item corrections from staling the identity, and keeps the release for reading and region corrections only as an interim that this change owns (its NS-3 and NS-7).

After this change:

1. **The lot stays.** An identity change never ends the lot's membership of a Research or Images group. The lot is held in the group until its new identity has settled with Match, while its other lots go on.
2. **The session is told what went stale and why.** At once, a hold says to stop work on the lot; when the identity has settled, one notice names the change, its causes, the session's outputs on the lot that no longer hold and its open questions on the lot, and how to respond.
3. **The session decides the redo.** For each such output it keeps it with a new `keep_output` tool, which republishes the earlier output under the lot's new identity either as it was or with a patch of only the fields the session changes, or it publishes a new output. The app applies a patch to the earlier output and runs every publish check on the result. Values a patch leaves alone keep the lot's review.
4. **An unchanged identity is not a change.** The identity revision follows what the identity says (MPN, manufacturer, aliases and what could not be determined), not which proposal said it. Examine publishing an identical identity again stores nothing and tells no one. One with the same content but another level or source is stored at the same revision, so BI-071 decides from it, and the sessions are asked to keep the outputs that cited the one it replaced.
5. **Sessions work under an identity revision.** Publish, keeping, asking and flagging about a lot, the claim and a lot's wait check the identity revision the session works under, which moves when it acknowledges Match's item for the new identity, not the identity proposals its input sealed.
6. **The session closes the questions the change settled.** An identity change closes no question. The decision notice lists the session's open questions on the lot, and the session closes, with a new `close_question` tool and a reason, each one the change answered, made invalid or made redundant. Until then a question stays open, a blocking one keeps blocking, and Review marks it as asked before the identity changed. Flags stay.

Mitch decided RV-1 to RV-7 on 2026-12-21 and RV-8 on 2026-12-29 ([notes.md](notes.md#decisions)); the outcomes above follow his answers.

## Change identity and linked items

- Change: `revalidate-stale-lots-in-session`. Branches `<type>/revalidate-stale-lots-in-session-<suffix>`; subjects `type(revalidate-stale-lots-in-session): …`. It has no BI number, and none is allocated ([docs/openspec.md](../../../docs/openspec.md#capture-and-change-identity)).
- Needs [`bi-072-notify-sessions-of-overrides`](../archive/2026-12-29-bi-072-notify-sessions-of-overrides/) (BI-072): its reading-or-region identity basis (D6), quiet period (D7), steering (D11), blocking questions and flags (D12) and per-value references (D4). This change replaces its interim release (NS-3) and decides NS-7.
- Needs [`bi-071-decide-fields-from-confidence`](../archive/2026-12-24-bi-071-decide-fields-from-confidence/) (BI-071): the identity's `undetermined` fields, which the identity revision counts, and the rule that a lot's review binds to values, not to the output that gave them, which lets a kept output keep the review.
- [`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/) (BI-068) lists this change as a prerequisite. After it, an identity change no longer releases a lot, so a released lot rejoining its session (one of BI-068's open questions) arises only from Start fresh and failures.
- [`match-provisional-answers`](../bi-050-match-provisional-answers/) (BI-050) changes a lot's decision later; a changed decision reaches a session that keeps its lot as a `match` item, as today, unless the binding no longer continues.

## Current behavior and evidence

Paths are under `intake-server/src` unless they start with another package or with `intake-server/` (its migrations are in `intake-server/migrations/`). Checked on 2026-12-21 against `main` at `714d79591`.

**How an identity change releases a lot.**

- `onLeadIdentity` (`processing/stable-identity.service.ts:93`) runs when the Examine lead publishes a stable identity. Under `/7`, for each successor that has run, `releaseSuccessor` (`:308`) marks the job's current proposals stale (`source_superseded`) and tells the job's lineage that "it starts again from the new one"; then `supersedeJobAttempts` (`processing/supersede.service.ts:21`) ends the job's live work. In a group with other active lots, `endGroupMembership` (`processing/lot-groups.service.ts:98`) ends the lot's membership as `released`, supersedes its open questions on that attempt and tells the group with a `lot_left` item; a one-lot group's attempt is superseded whole with the job's open questions (`supersede.service.ts:39-43`). A successor that has not run, or whose first turn started nothing, is ended the same way. The function then requests a Match search.
- When the search settles, `reconcileOutcomeStages` (`processing/match/queue.service.ts:151`) decides, per stage, whether existing work continues. A session continues with a `match` item only when it has started, its binding continues, and the lot's identity proposals are its sealed ones plus amendments it published itself (`continuable`, `:126`). Otherwise the stage is queued again (`queuePlannedStages` → `queueJob`, `processing/jobs/job-queue.service.ts:61` → `queueLotWork` with `requeue`, `processing/lot-work.service.ts:81`), and a new group claims it. So an operator's identity correction (`kind: 'operator'`, whose pins are only amendments, `pinsOf`, `queue.service.ts:32`) and another session's amendment also release the lot here.
- The claim checks each lot's sealed `pinned_proposal_ids` (`memberClaim`, `agents/session/group/group-turn.service.ts:103`): before the group's first turn a broken pin releases the lot (`claimGroupLots`, `:137`); after it, the lot waits with block `identity` (`memberBlock`, `:57`) until the next identity releases it.
- Publish refuses a `/7` Research or Images output while the sealed pin is not current ("The identity for this lot changed. Wait for its fresh identity before publishing.", `agents/tools/handlers.service.ts:2976-2985`), and refuses a cited proposal that is neither the session's own nor in its sealed pins (`requireDeliveredSources`, `:1644`).

**What the identity revision counts.** `identityCore` (`processing/match/state.service.ts:70`) is the `MatchIdentity` without notes: an Examine identity's `proposal_id` and its amendments' IDs (`contracts/src/match.ts:162`). `nextIdentityRevision` (`:198`) advances whenever that differs, so every Examine publish is a new revision. An operator identity's own `revision` already advances only when the confirmed identifiers change (`processing/match/correction.service.ts:166-184`).

**What an output pins.** A `research/1` or `images/1` records the lot's outcome and identity revision at publish (`recordPublishedUnder`, `handlers.service.ts:1208`) in `processing_proposal_match`, one immutable row per proposal (`intake-server/migrations/0051_identify.sql:89-98`). Reads treat it as current only while both equal the lot's Match row and it has no stale row (`selectInForceLotProposal`, `processing/proposals.repository.ts:81`; `selectLotProposals`, `:139`). A session's effective outcome, mode and identity revision come from the latest `match` item it acknowledged, else its sealed input (`effectiveMatch`, `processing/match/modes.service.ts:83`).

**Corrections and holds.** A reading, region, count or same-item correction stales the proposals citing the observation, cascades to what was built on them, and tells the lead, those sessions and every session holding the observation's lot (`observationCorrected`, `processing/currentness.service.ts:687`). A Match question holds one lot of a running group with a `match_hold` control item (`holdInGroups`, `lot-groups.service.ts:158`), delivered on the group's control lane ahead of lot items (`laneConditions`, `agents/session/group/group-lanes.repository.ts:19-24`); a lot that cannot run parks its lane, so its items do not wake the session (`groupNeedsWake`, `agents/session/lot-delivery.service.ts:84`).

**Region corrections keep the media version.** Correcting an observation's region or page cannot change its evidence version (`observation_version_mismatch`, `capture/evidence-observations.service.ts:1148-1150` and `:379-381`), so the versions a session's media pin covers still cover the corrected observation.

**Questions.** A `/7` question names `fields` (`SessionAskArgsV2`, `contracts/src/sessions.ts:79`) and may replace an earlier one (`replaces`); there is no other way for a session to withdraw one. Release supersedes the lot's open questions (`updateMemberOpenQuestions`, `lot-groups.service.ts:106`; `updateJobOpenQuestions`, `supersede.service.ts:43`).

Not verified: how BI-071 represents an undetermined identity field in the merged identity (its PR-B adds `undetermined` to `examine-identity/2`); task 2.1 confirms it before the identity core is written.

## Scope and non-goals

In scope:

1. The identity revision follows the merged identity's content; an Examine identity identical to the lot's current one is not stored (RV-3).
2. Sessions work under an identity revision: one check for publish, keeping, a lot session's `ask` and `flag` about a lot (refused while the check fails), the claim, a lot's wait, citations and Start fresh.
3. No identity change ends a lot's group membership, before or after the first turn (RV-4, RV-6): `onLeadIdentity`, the claim and Match's reconciliation keep the lot and continue its session with a `match` item.
4. The `identity_hold` control item, the stale notice and the decision notice, with BI-072's quiet period and steering.
5. `close_question`, each `/7` question's identity revision, and the decision notice's question list (RV-5).
6. The `keep_output` tool, with its patch and its record, shown in session history and Review (RV-1, RV-2).
7. Pack wording for Research and Images, cutovers, a seeded sequence test with events between an agent's tool calls, and a live VM check.
8. Replacing BI-072's interim release (its D6 last bullet, and the scenarios that say a lot is released).

Non-goals:

- A Capture binding change that Match's `bindingContinues` refuses (the lot moved to another draft Part with other identifiers) still queues the stage again, as today. So do a regroup (`processing/regroup.service.ts:27`), Start fresh, cancellation, retirement and a session's failure.
- A stage the new outcome skips still ends the lot's work as finished (`finishLotWork`).
- Keeping an output other than `research/1` and `images/1`. A stale amendment cannot be kept; it leaves the lot's identity and can be published again (RV-8, design D14). A stale match note stops nothing: its keys stand until the identity revision or Capture binding changes (BI-072 design D13).
- Per-value currentness of an earlier output (RV-2 option C).
- Closing or rewording questions automatically on an identity change (RV-5).
- Waking an idle session for an unchanged identity.
- A lot joining a running session (BI-068).

Compatibility: Research's and Images' packs change, so batches sealed before the change are removed at each cutover, as in BI-070 to BI-072 ([AGENTS.md](../../../AGENTS.md#database-contents)). Configuration is kept. The meaning of `processing_match.identity_revision` changes for new revisions only; no row is rewritten.

## Reuse and dependency assessment

No external package applies: the change is the app's own Match state, lot groups and inbox items.

| Option                                                                                                                  | Goal fit and strengths                                                                                                               | Limitations, risks and total adoption cost                                                                                                                                          | Evidence (checked 2026-12-21)                                                         | Unknowns                                             |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Extend today's `match` item continuation to every identity change; pin sessions by identity revision; add `keep_output` | Reuses the continuation that already moves a running session to a new outcome, mode and identity revision; one rule for every writer | `continuable`'s pin rule and every reader of `pinned_proposal_ids` change; the claim's first-turn release goes; a new tool and table                                                | `continuable`, `sendMatchItem`, `effectiveMatch`, `memberBlock`, `holdInGroups`       | Whether models keep or redo sensibly: the live check |
| Keep releasing, but carry the old outputs into the new session                                                          | No change to group membership                                                                                                        | Still a new session per change, the cost BI-068 measured; the new session did not do the work it would vouch for                                                                    | `releaseSuccessor`, BI-068 brief                                                      | None                                                 |
| Revalidate in place: a revalidation row that currentness readers consult beside stale rows and pins                     | No copy of the output                                                                                                                | Stale rows and pins are immutable authority (`reject_authority_change`); every currentness reader (records, preparation, `finishedIn`, BI-071's field model) would need the new row | `processing_proposal_match` trigger, `selectInForceLotProposal`, `selectLotProposals` | None                                                 |

Recommended: the first. [design.md](design.md) gives the detail.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: lots stay in their group through identity changes; the hold, the stale notice and the decision notice; `keep_output` and its patch; a session closing its own questions; sessions working under an identity revision. "Lots leave a group individually" is removed and replaced by "Lots leave a group only for these causes", since a MODIFIED block cannot drop its scenario "Amendment releases one Images lot".
- `processing-coordination`: "Processing job and attempt identity" names the replacing requirement.
- `processing-stage-pipeline`: an identity change reworks without releasing; an unchanged identity changes nothing; the interim release in BI-072's "Evidence-based currentness" and "Changed facts leave the identity alone" goes.
- `processing-match`: the identity revision follows what the identity says.
- `processing-workspace`: session history and Review name the output a kept output was kept from and its patched fields; Review marks a question asked before the lot's identity changed and shows a closed question's reason.

## Impact and dependencies

- **contracts:** the `identity_hold`, `open_question` and `open_flag` change kinds; an optional `identity` on the answer payload; `keep_output`'s arguments, patch and result, and a shared patch applier; `close_question`'s arguments and result; an optional `identity_revision` and closure on the retained question; an optional `unchanged` on the publish result; optional `kept_from`, `kept_under` and `patched_fields` (derived from the stored patch at read) on the retained proposal; the tool names in the session tool list.
- **intake-server:** the identity core in `requestSearch`, with `processing_match.identity_content_digest` so an operator identity's content counts; Examine's publish skipping an identical identity; one rule for whether a lot may run (`lotMayRun`, with an SQL twin for the worker's claim query) and a store check over the identity revision, also refusing a lot session's `ask` and `flag` about a lot while it fails, with their readers; `onLeadIdentity`, `claimGroupLots`, `continuable` and `reconcileOutcomeStages` keeping the lot; the hold from every path that stops an identity, the stale notices and the decision notices (including a same-revision `identity_decision` item); each `/7` question's identity revision, `close_question` and its `processing_question_closure` table, and the answer item's revision lines; the `keep_output` handler and the `processing_proposal_kept` table; Research's and Images' pack rows; docs.
- **frontend:** session history and the Review record name a kept output's source and patched fields; Review marks a question asked before the identity changed and shows a closed question's reason.
- **Cutover:** existing batches are removed before each pack migration runs.

## Open decisions and assumptions

RV-1 to RV-7 were decided on 2026-12-21 and RV-8 on 2026-12-29 ([notes.md](notes.md#decisions)). RV-8: a stale amendment leaves the lot's identity. RV-7: an operator's answer to a question asked before the lot's identity changed commits as today, with no confirmation step.

Assumptions:

- BI-071 lands its identity `undetermined` fields and its review rule as planned.
- BI-072 lands as planned, including its D6 identity basis, so a count or same-item correction never reaches this change.
- A notice is advice. The operator's values and Match's decisions stand whatever a session keeps or publishes.
