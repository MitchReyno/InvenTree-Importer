# Design assessment

## Context and grounding

[proposal.md](proposal.md#current-behavior-and-evidence) lists the code each statement below rests on. In short: notices are `revision/2` inbox items on a session lineage, delivered at least once, mid-turn or on resume; any pending item wakes an idle session; reliance is per proposal and per coarse field; and every observation edit stales the lot's identity.

Complexity: high in its readers, moderate in new state. The notices add no table: the rule is one function over BI-071's field model, and the work is calling it from every write that changes a model input and proving with a sequence test that none is missed. Delivery reuses today's steering, read and wake paths (D11); session responses (D12) add one table of flags and a column on questions.

Every decision below that rests on one of Mitch's decisions names it (NS-1 to NS-8, [notes.md](notes.md#decisions), all dated 2026-12-21).

## Goals and constraints

- Two audiences, in order, as the brief agreed: the session that gave the value, then the sessions that used it.
- A notice is advice. It never changes Capture, never replaces the operator's value and never releases a lot from its group. (A reading or region correction still releases the lot, through the identity, until [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/) replaces that; D6.)
- A told session can answer back: a question that blocks approval, a suggestion, or a flagged problem that blocks approval until resolved (D12).
- A running session gets notices through today's paths: steering while its turn runs, and `read_inbox` (D11). No new delivery path.
- Nothing new records who was told. The inbox item and its idempotency key are the record, as for every notice today.
- Each notice is sent once for each change it describes, however many writes or retries reach it, and an agent republishing a value cannot start a loop of notices.
- A Research output never stays current on a value that has changed since it read it.

## Decisions and alternatives

### D1. Notices follow the value in force, worked out from the field model

Two pure functions in `contracts`, beside BI-071's `lotFields`:

- **`valueInForce`** takes one field from `lotFields` and the operator's state for it (BI-071 D1 rule 1: an edit, an answer, a Match decision for MPN and manufacturer, or an inherited set batch default for a scalar stock field). It returns the operator's value when the operator gave the field, otherwise the agent's selected value whatever its outcome, otherwise none. "Cleared" and "unknown" are values: `{cleared: true}` and `{unknown: true}`, and an agent's "could not determine" is `{unknown: true}`. A Match decision gives the MPN and manufacturer of the Part it links the lot to; a new-Part decision gives none, so the agent's value stays in force.
- **The value is in the record's form.** An agent value is mapped as the field's "Keep" option maps it (BI-071 D5: Review's Confirm mappings in `contracts/src/records-stock.ts`, and for an identity the `set_mpn` the confirmation sends); a value with no such mapping keeps its typed form. So the operator keeping or confirming the agent's value yields the same value.
- **`valueRef`** is the SHA-256 of the canonical record `{lot_id, field, value}`, with `value` the value in force in the record's form, or null. It leaves out who gave the value and which proposal, so republishing the same value, or the operator confirming the agent's value, keeps the reference.

From these, `valueNotices` (D2, D3) works out two conditions for each `/7` lot in its scope (`batchInputVersion`, as BI-071's rule applies only to `/7`):

- **An override:** the operator gave the field, the model has an agent value for it (a value, or "could not determine"), and the operator's value is not the agent's value in the record's form. Equality is canonical, so a packaging object equal field by field is equal, and keeping, confirming or accepting the agent's value is never an override (NS-4).
- **A broken reliance:** a current `/7` proposal names the field in `relies_on.values` with a reference that is not the current `valueRef`.

Rejected:

- **Diffing the model before and after each write.** It needs two model builds per write and misses changes made by a write that forgot to diff. The conditions above need only the state after, so a later caller finds what an earlier one missed.
- **A notice ledger** (who was told what). The inbox item's key already says it, and a ledger would need its own clearing rules.

### D2. The session that gave the value is told: `override`

For each override, `valueNotices` tells the lineage of the job that published the agent value's proposal (`processing_proposal_job`): the Examine lead for Examine's fields, a Research lot's job for an MPN or manufacturer selected from a Research amendment (NS-5). Each lineage gets one `revision/2` item for each write, listing every override of that write not told before, split into parts as `notifyRevision` splits any long revision:

- each change is `{kind: 'override', lot_id, field, proposal_id, agent_value, operator_value, via, pair}`, where `via` is `edit`, `answer` or `match`, each value is display text (up to 512 characters, as `RevisionChange`'s field values) or null, and `pair` is the SHA-256 of the canonical agent and operator values;
- `fields`: `identity` for MPN and manufacturer, `quantity` for the four facts fields (the facts record's coarse field, BI-070 D3);
- source: the operator;
- reason: "The operator set this lot's quantity to 480; you gave 500. Their value stands. Check anything else of yours that rested on 500, and publish the field again only with new evidence that conflicts. If the change needs the operator's decision, ask, marking the question as blocking approval when it must be settled first; use flag to suggest other changes or to flag a problem it causes elsewhere in the lot." The last sentence is `RESPONSE_GUIDANCE`, one constant shared with D3's reasons (D12).

An override is told when no item on that lineage already has a change with the same lot, field and `pair`, a containment read over the lineage's items like the one `selectOutcomeSessions` uses for `match` changes (`processing/match/stage-work.repository.ts:36`). The item's key is `override:<write key>:<lineage>`, where the write key is the writer's own command key, revision or proposal ID, so a repeated call in one write finds its pairs already told and appends nothing. This also stops a loop: a lead that republishes the same value after the notice forms the same pair again and is not told twice. A new operator value, or a new agent value, is a new pair (D9). A batch default that overrides many lots' packaging at once is one item, not one for each lot.

The overridden proposal is left as it is. BI-071 already lets the operator's value take precedence, and keeps Examine's facts current when the operator sets the quantity (its D7). An operator's identity edit still stales Examine's identity as today (`tellPartChoice`); the lead then gets both that stale notice and the override. A session that asked the question the operator answered gets both its `answer` item and, when the answer replaced its own value, the override: the `answer` says what was asked and answered, the override that its value no longer stands.

Nothing is sent when the lineage is no longer live (`selectLineageLive`), the batch is archived or the lot is retired: there is no session to act on it.

Rejected: telling the originator in the write's existing notice (`fieldsSuperseded`). Only some overrides have one, and a stock field has none.

### D3. The sessions that used it are told: `value`, and their outputs go stale

For each broken reliance, `valueNotices` writes a stale row for the proposal, cascades with `cascadeAll` as today, and tells each lineage once (NS-6):

- change `{kind: 'value', lot_id, field, to, ref}`: the value now (display text or null) and the new reference to cite. It does not repeat the value the proposal read: the proposal holds only that value's reference, and the session's own output says what it used;
- the stale proposals, as `staleChanges` names them today;
- stale reason by who changed the value: `operator_correction`, `answer_received` or `source_superseded`, the existing reasons; the item's reason text names the field and new value, says the outputs are stale, and ends with `RESPONSE_GUIDANCE` (D12);
- one item for each lineage and write, key `value:<write key>:<lineage>`.

The stale row is what makes this idempotent: a stale proposal is no longer a current one, so a later call finds nothing to tell. A lot's group membership is untouched, so the lot stays in its session (the brief's "a notice, not a release").

As `fieldsSuperseded` does today, the lineage that receives an `answer` item for the same write is not also sent a `value` item (`except`); its proposals still go stale.

For `/7` work the coarse path no longer covers what values cover: `fieldsSuperseded` skips, for the field `quantity`, any `/7` proposal that names the lot in `relies_on.values`. Earlier inputs keep today's path.

Rejected: a notice only, with the output left current (NS-6 option A). A Research value accepted without a Confirm under BI-071 could then be imported though it was built on a value that has since changed.

### D4. Outputs rely on lot values by reference

`ProcessingReliance` gains optional `values`: up to four `{lot_id, field, ref}`, unique by lot and field, where `field` is `quantity`, `packaging`, `date_code` or `condition` (NS-1). For `/7` work, `publish` checks, under the capture lock it already holds:

- only Research gives `values`; Examine and Images are refused as correctable (`validation_failed`), since Examine is the values' origin and Images' brief has no `values` entry;
- each entry names the proposal's own lot and a current reference, otherwise it is refused as `stale` with "The lot's quantity changed since you read it; read the lot again and cite its current reference";
- a Research proposal naming `quantity` in `relies_on.fields` names at least one value (`value_reliance_required`, correctable);
- a Research proposal does not cite an `examine-facts/1` as a `proposal` source (`facts_cited`, correctable: "cite the values you used instead").

MPN and manufacturer get no value reliance (NS-1): Research and Images pin the identity revision, and a changed identity stales and releases their work as today.

Because publish and every operator capture command take the same capture lock (`lockCaptureSubjectHeads` through `lockCaptureForEdit` and `lockCaptureForAgentWrite`, `capture/capture.service.ts:1064`, `1145`), a value cannot change between the check and the store. A change landing after the session read the lot and before it publishes is caught by the check, which is how that session learns of it.

Rejected: recording what each session was given instead of what it used. `read_lot` returns whole brief pages, so every reader would be told of every change.

### D5. Research's brief gives each lot's values

A new brief entry, `values`, in Research's `identity` section beside the `identity` and `facts` entries (Research uses all eight sections the contract allows, as BI-070 D8 found). For each of the four fields it gives the value in force (typed), who gave it (`operator`, or the stage and proposal), its BI-071 "used" state and its `ref`. The sealed brief carries it from the claim; the current view works it out on each read.

A new entry kind has two exhaustive readers that change with it: evidence removal (`processing/brief/brief-removal.service.ts`), which treats it as it treats the `facts` entry, and the session history view (`frontend/src/processing/brief-view.ts`), which lists it.

### D6. Only a reading or region change makes the identity stale (NS-3, interim)

- **The basis keeps content digests, not revisions.** `processing_identity_basis.members` keeps each member's ID and a digest of its readings and region, and a new column `cited` keeps the same digest for each observation the identity cites. `failingSql` compares those, instead of each member's revision and same-item mark and each cited observation's revision. A retired lot, a member joining or leaving, a removed version and a moved observation set still fail it.
- **The stale write follows the same rule.** `observationCorrected` passes whether the reading or region changed. When neither did, `selectProposalsOnObservations` leaves out proposals with an identity basis, for all three of its clauses. Other proposals citing the observation (facts, Images crops) go stale as today.
- **The lead is told what to do.** For a count or same-item correction, the lead's reason says "publish the lot's facts again; its identity stands", replacing "look at its lot again".
- **A reading or region change releases the lot, as today.** The identity goes stale, and Research and Images work that has run on the lot is released and queued again (`onLeadIdentity`, `releaseSuccessor`). This is interim: Mitch's intent is that the running session is told and decides its own redo, which [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/) owns, with the unchanged-republish case (NS-7).

The lead's next identity publish still cites observations at their revision, and `requireCurrentReliance` refuses one cited at an older revision. That is left as it is: it makes the lead read again, which is cheap and safe.

Rejected: a separate content revision on `capture_evidence_observation`. Capture owns that table, and the digest gives the same answer without a write path.

### D7. Notices settle before they wake an idle session (NS-2)

An item whose changes are all `override` or `value` counts toward waking an idle session only once the newest such item pending on its lineage is `VALUE_NOTICE_QUIET_MS` (60 000 ms) old, or the oldest is `VALUE_NOTICE_MAX_WAIT_MS` (300 000 ms) old, so an operator editing without pause cannot keep a session asleep for ever. Any other pending item wakes the session as today and delivers the quiet items with it. A running turn receives them at once through steering (`nextDelivery`, D11).

The rule applies only to the decision to wake: `resumeOwed`, `groupNeedsWake`, `resumeWithdrawn` (`agents/session/lot-delivery.service.ts`), the wake sweep's candidate reads (`selectPendingLineages`, `selectPendingGroups`, `agents/session/session-reads.repository.ts`) and the settle step's own check at the end of a turn, which queues the session again when anything is pending (`agents/session/session-runner.service.ts:1496`). Without that last one, a quiet item that lands after the turn's last tool call would start the next turn at once. Items steered into the turn and accepted by the provider are acknowledged just before that check when the turn finishes (`session-runner.service.ts:1471-1490`), so the check never counts them and the quiet rule does not delay them; only items the turn never took are judged by it. If task 13 keeps accepted-but-unseen items pending (D11), those are then judged by the quiet rule too, which is intended: they arrived in the turn's last moments and wait for edits to settle like any other notice. The pending count a tool result carries (`pending_inbox`, from `groupPendingInbox` with `activeTurn`, `handlers.service.ts:931`) and delivery itself do not apply it, so a running session always sees every item. One SQL predicate in `agents/tools/inbox.repository.ts`, beside `deliverableInboxItem`, holds the rule; it compares `created_at` with the database's `now()` and takes the periods as parameters, as the claim's quiet period does (`selectRecentlyUnclaimedJob`, `processing/jobs/lot-jobs.repository.ts:54`).

Nothing is stored: `created_at` is the only input, and the wake sweep runs on every worker pass, so the session is woken on the first pass after the period ends.

Rejected: never waking (NS-2 option B). A finished session would then never hear of the override.

### D8. Who calls the rule, and the backstops

`valueNotices(client, {batchId, lotIds, origin, briefRevision, except})` runs in every transaction that changes an input of the field model for a lot, scoped to the lots it changed:

| Writer                                                                                                                                               | Where                                                                                                                                                                                                                                                                                                                                                                    | Lots                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| Operator capture commands: lot and record edits, Part starts, field answers, Review bulk edits and moves, batch defaults, answers to agent questions | Beside today's notices, before the command takes the stream head ("Notices take job locks, so they come before the revision takes the stream head", `capture/capture.service.ts:1353`): in `edit` beside `tellPartChoice` (line 1643), in the operator command's `commit` beside `tellChangedLots` (line 1355), and in `answerSessionQuestion` beside `fieldsSuperseded` | Lots whose lot row, linked Part or inherited defaults differ between the locked snapshot and the applied one |
| Match's operator decisions                                                                                                                           | `answerMatchQuestion` (`processing/match/answers.service.ts:498`)                                                                                                                                                                                                                                                                                                        | The deciding lot                                                                                             |
| Examine publishes and lot-forming writes                                                                                                             | `publish` and the lot-forming tools in `agents/tools/handlers.service.ts`                                                                                                                                                                                                                                                                                                | The proposal's lot, or the lots the write changed                                                            |
| Staleness that can remove an agent value                                                                                                             | The currentness entry points in `processing/currentness.service.ts`: `fieldsSuperseded`, `observationCorrected`, `observationRemoved`, `lotRegroupedNotices`, `evidenceRemoved`                                                                                                                                                                                          | The lots whose proposals they made stale                                                                     |

Task 5.1 confirms each row against the code before anything is wired, and adds a call where a path does not reach the named point.

**Where in the write.** A writer calls `valueNotices` once its capture change is applied and before it writes its own stale rows (`tellPartChoice`, `fieldsSuperseded`), so the model still holds the agent values the write replaces: an operator's MPN makes Examine's identity stale in the same write, and a call after that would find no agent MPN to compare. Each currentness entry point the write then reaches calls it again after its own stale writes, which catches reliance broken by that staleness and finds the overrides already told.

Two backstops catch a writer the table misses, without a sweep:

- **Publish.** D4's reference check refuses a proposal resting on a changed value.
- **Preparation and approval.** Their first locked step runs `valueNotices` for the selected lots before deriving the plan, so a proposal resting on a changed value is stale before planning reads it.

A missed writer can still leave a finished session untold until something else runs the rule for its lot. The sequence test's generator covers every writer in the table so that review sees each one exercised.

Rejected: a periodic sweep over all live sessions. It costs a model build for every lot on every pass, to catch defects the sequence test should catch.

### D9. Order of events and retries

- **An override between two of a session's tool calls.** The session reads the lot, the operator edits it, then the session publishes: D4 refuses the publish as stale. A session that already published is told by D3 in the operator's transaction, and gets the item mid-turn.
- **A newer output racing the notice.** The lead republishes facts with 500 after the operator set 480. The value in force stays 480, so no `value` item is sent. The pair (500, 480) was already told, so no `override` item either. If the lead publishes 470, the pair (470, 480) is new and it is told once.
- **The operator changes the value back.** 500 to 480 to 500: the first edit tells the lead (500, 480); the second makes the operator's value equal the agent's, which is no override, so nothing more. Dependents get one `value` item each time the reference changes.
- **Retries and lost responses.** Everything is written in the writer's transaction, so a rolled-back write tells nobody. A repeated call finds its pairs already told and its proposals already stale, and appends nothing. Delivery stays at least once.
- **A finished session.** Woken after the quiet period (D7). One whose provider conversation is lost keeps the items pending, and Start fresh receives them, as "Resume idle sessions for pending input" says today.
- **A cancelled originator.** Its lineage is not live, so it is not told. There is no session to act on it.

### D10. Pack wording

Examine's and Research's pack and guide rows for `shared-vm-agent/4` are replaced in place by a migration, as BI-070 and BI-071 did, and the pinned digests in `stage-policy.service.ts` move with them:

- **Examine:** an `override` means the operator's value stands; do not publish the field again unless new evidence conflicts; check related lots and other fields that rested on your value.
- **Research:** read the lot's `values` entry; name in `relies_on.values` each value you used with its `ref`; a `value` item means your outputs that used it are stale, so publish them again from the new value.
- **Both, and Images:** how to respond to a notice (D12): `ask` with `blocks_approval` when the operator must decide before approving the lot, `flag` with `suggestion` for another change worth making, `flag` with `problem` for something the change breaks elsewhere in the lot, and `flag` with `withdraw` once a problem no longer holds. Images' pack gains only this paragraph, since an Images session gets the release notices of D6 and may need to flag a crop that no longer fits.

### D11. Delivery reuses steering (NS-8)

No new delivery path. Override and value notices are inbox items, so they reach a session as every item does today:

- **While a turn runs: steering.** `deliveryLoop` (`agents/session/session-adapters.ts:80`) polls `nextDelivery` (`agents/session/session-runner.service.ts:1129`; `nextGroupDelivery` for a lot group, `agents/session/lot-delivery.service.ts:258`) every `DELIVERY_POLL_MS` (500 ms) and writes each item as text: a stream-JSON user message on the Claude CLI's stdin, which the CLI adds to the running turn after the next tool result, or a Codex `turn/steer`, which reaches the turn's next provider request. On a VM, the same calls go through the coordinator (`agents/shared-vm/turns/native-turn.ts:122`).
- **In tool results: the count.** Every app tool result carries `pending_inbox`, and `read_inbox` returns the items, acknowledging the previous read's (`readSessionInbox`, `readGroupInbox`).
- **Between turns: resume,** subject to D7's quiet period.

**Acknowledgement.** Items the provider accepted by steering are acknowledged when the turn finishes, up to the accepted prefix (`onDelivered`, then `acknowledgeSessionInbox` or `acknowledgeGroupLane` at settle, `session-runner.service.ts:1471-1490`), as the archived `simplify-intake-entry` design's "In-turn delivery" section set out. That design confirmed at the CLI layer that Claude adds a stdin message after the next tool result, but left unverified whether models act on it promptly.

**The gap the live check settles (task 12).** A Claude item written to stdin after the turn's last tool result has no "next tool result" to follow. If the CLI ends the turn without showing it to the model, settlement still acknowledges it, and the notice is lost. The live check sends such an item on a real VM session and reads what happens.

- **If the item is shown** (a further model step in the same process): nothing changes, and the result is recorded in notes.md.
- **If it is lost:** task 13 changes settlement so that a steered item counts as acknowledged only once the turn has shown it to the agent: a later tool call in the same turn after the item was accepted, or a `read_inbox` past it. The tool server sees each app tool call, and the runner sees the provider's events; task 13.1 confirms which of them can mark a call as coming after an accepted item. Accepted items with neither stay pending and are given again on resume, so the requirement "A steered item is acknowledged only once the agent could see it" holds. Codex is checked the same way where the run allows, though a steer that misses the turn is already refused and left pending (`session-adapters.ts:677`).

The requirement is stated now, whatever the check shows; when the item is shown, today's code already meets it and task 13 only records that.

Rejected (Mitch, 2026-12-21): a new path that puts the items themselves in app tool results, with a setting to turn it on. Steering already gives the text mid-turn, so a second path would need one acknowledgement rule across both for no gain the live check has shown.

### D12. A told session can answer back (NS-6)

A session told of an override or a changed value may respond three ways, each about its own lot:

- **A question that blocks approval.** `SessionStageAskArgs` gains `blocks_approval: true`, allowed only on a question about a live lot of the session (`subject_id` set). It is stored as `processing_question.blocks_approval`. While such a question is open, Review's material raises the blocking issue `question_unanswered` on the lot ("Answer the agent's question about this lot before approving it."). It stops blocking once answered, or once it closes unanswered (replaced, or superseded when the lot is released or its attempt ends), following the question's existing states. A replacing question carries its own `blocks_approval`.
- **A suggestion.** The new `flag` tool with `kind: 'suggestion'`, `lot_id`, `fields` (coarse fields, at least one) and `text` (1 to 500 characters). Review shows it on the lot with its text and a Dismiss action. It never blocks.
- **A flagged problem.** `flag` with `kind: 'problem'`: something the change causes elsewhere in the lot. While open it raises the blocking issue `agent_problem_open` ("Resolve the problem the agent flagged on this lot before approving it."). It is resolved by the operator in Review with a reason (1 to 500 characters), as a warning is dismissed, or withdrawn by the lineage that raised it (`flag` with `withdraw: <flag id>`).

A flag is stored in `processing_lot_flag`, one row each, on the lot and the lot's own job lineage (for a lot group's session too), so a flag outlives the attempt and the group, and whichever session holds the lot next can withdraw it. A `flag` call takes the batch's capture lock for agent writes (`lockCaptureForAgentWrite`), as `ask` does, and appends `processing_changed`. It is refused as correctable when the lot is not one the session reads (`readsLot`), when the text is empty or too long, or when the lot already has 8 open flags (`capacity_reached`). A flag with the same lot, kind, fields and text as one of the lineage's open or resolved flags returns that flag instead of adding one, as `ask` dedupes, so an agent that is told the same thing twice cannot stack flags. Its bytes are charged to the session's result budget through `requireRoom`, as questions are.

Preparation and approval read open blocking questions and open problems in their locked step, with the issues BI-071 adds, so a flag or question raised after preparation makes approval refuse the stale preparation, as BI-071 D9 refuses one after a settings change. Every reader that counts a lot's blocking issues (Review's material, the approval check's summary) counts the two new ones.

A flag is advice to the operator; it never changes Capture or any proposal. Flags on a retired lot are not shown and block nothing, since a retired lot is not approved.

Rejected:

- **A blocking question only.** A problem the agent cannot phrase as a question with steps (a crop that now shows the wrong item) would have nowhere to go.
- **Reusing Review's warnings for flags.** Warnings are derived from facts and their dismissals bind to a fact digest; a flag is raised by a session and has no digest to bind to, so it gets its own row and keeps the reasoned resolution.
- **Blocking every open question.** Questions are asked on a stated assumption and do not block today; only a question the agent marks as blocking does.

## State, authority and failure behavior

| Field                                                                                                                                                           | Meaning                                                                  | Set by                                                                                                                                                         | Cleared by                                            | Read by                                                                                                                                    | Invariant                                                                                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `relies_on.values` on a `/7` proposal (in `processing_proposal.relies_on`)                                                                                      | The lot values the proposal used, each with the reference it read        | Research's `publish`, after D4's checks                                                                                                                        | Never; the proposal is immutable                      | `valueNotices`, `fieldsSuperseded`'s `/7` skip, the history view                                                                           | A current `/7` proposal's every reference equals its value's `valueRef`, except between a missed writer (D8) and the next backstop                               |
| `override` changes in `agent_session_inbox` items (kind `revision`)                                                                                             | The operator's value for a field replaced this session's value           | `valueNotices`, one item for each lineage and write                                                                                                            | Never deleted; the session's cursor acknowledges them | Delivery, the wake predicate (D7), session history, `valueNotices`' told-pair read                                                         | At most one change per lineage, lot, field and `pair`; none for a value the operator left equal to the agent's                                                   |
| `value` changes in the same items                                                                                                                               | A value this session's outputs used changed, and those outputs are stale | `valueNotices`, one item for each lineage and write                                                                                                            | Same                                                  | Delivery, the wake predicate (D7), session history                                                                                         | Every proposal an item names as stale has a stale row written in the same transaction                                                                            |
| Stale rows written by `valueNotices` (`processing_proposal_stale`)                                                                                              | The proposal used a value that has changed                               | `valueNotices`                                                                                                                                                 | Never                                                 | Every currentness reader, as today                                                                                                         | Written in the same transaction as the item that names them                                                                                                      |
| `processing_identity_basis.members` (new shape)                                                                                                                 | Each member observation's ID and a digest of its readings and region     | `recordIdentityBasis`, at an identity's publish                                                                                                                | Never; removed with the batch                         | `failingSql`: the claim, Review, `pinnedIdentityCurrent`, `brokenBases`                                                                    | Fails only when a member's readings or region change, a member joins or leaves, its lot is retired or its version is removed; never on a count or same-item mark |
| `processing_identity_basis.cited` (new)                                                                                                                         | The same digest for each observation the identity cites                  | `recordIdentityBasis`                                                                                                                                          | Never                                                 | `failingSql`                                                                                                                               | Fails only when a cited observation's readings or region change or it stops being active                                                                         |
| Settlement's acknowledgement of steered items (existing `agent_session_cursor` and `agent_session_ack`; changed by task 13 only if the live check shows a loss) | The session was given items up to this sequence                          | The runner when a turn finishes, up to the accepted prefix; after task 13, up to the last accepted item the agent could see                                    | Never; moves forward only                             | Pending counts, wake decisions (D7), delivery                                                                                              | An item is acknowledged only once the agent could see it                                                                                                         |
| `processing_question.blocks_approval` (new)                                                                                                                     | The asking session needs the answer before the lot is approved (D12)     | `ask`, from `blocks_approval`                                                                                                                                  | Never; the question's state decides whether it blocks | Review's material (`question_unanswered`), preparation and approval                                                                        | Only a question about a live lot can block; it blocks only while `open`                                                                                          |
| `processing_lot_flag` (new table: lot, job lineage, attempt, kind, fields, text, state `open`, `withdrawn` or `resolved`, resolver, reason, times)              | A suggestion or a problem a session raised about its lot (D12)           | `flag` (open), `flag` with `withdraw` (withdrawn, by the raising lineage), Review's resolve or dismiss (resolved, by the operator with a reason for a problem) | Never deleted; removed with the batch                 | Review's material (`agent_problem_open` for an open problem; suggestions shown), preparation and approval, the session's own `flag` dedupe | An open problem on a lot that is not retired blocks its approval; at most 8 open flags per lot; one row per lineage, lot, kind, fields and text                  |
| Pack and guide rows for `shared-vm-agent/4`                                                                                                                     | Examine's and Research's instructions                                    | The new migration                                                                                                                                              | Never                                                 | Sealing, the claim's digest check, `read_guide`                                                                                            | Their digests equal those pinned in `stage-policy.service.ts`                                                                                                    |

- **Authority.** Only the app writes notices; no session can send one. A notice changes nothing in Capture. A session raises flags and blocking questions only about a lot it reads; only the operator resolves a problem, and only the raising lineage withdraws one.
- **Failure.** `valueNotices` fails with its writer: an operator edit whose notice cannot be written is refused whole, as a failed `fieldsSuperseded` refuses it today.
- **Ordering.** `valueNotices` takes job and lineage locks only through `appendSessionInbox` and the stale writes, as `notifyRevision` does, so it runs where today's notices run: after the capture lock and before the stream head. Every operator writer and Examine publish holds the capture lock, so the model it reads cannot change under it. Task 5.1 confirms which lock the currentness entry points reached from media edits hold.
- **Removed rows.** Batches and what hangs off them, as in BI-070's cutover. The identity basis rows and flags go with them. Settings, credentials, profiles and the inventory binding stay.

## Reuse by BI-068

[`join-running-lot-group-sessions`](../join-running-lot-group-sessions/README.md) needs to deliver new work to a running or finished session and know it arrived (its findings 3 to 5). From this change it can take:

- **Addressing.** A notice about a lot goes on the lot's job lineage and follows the lot between groups (existing).
- **Sending once.** The "append only when the key is absent" helper (D2), which never conflicts with an earlier payload.
- **Waking.** The wake predicate (D7) decides by the item's change kinds; a join notice is an item that wakes at once.
- **Steering** (D11). A join notice on the group's lineage reaches a running session by steering, as any item does, and after task 13 (if needed) is never acknowledged unseen.
- **Self-contained notices** (finding 3). An `override` or `value` item carries every value the session must act on, never only a pointer to the brief. A join notice should carry the lot's instruction the same way.
- **Acknowledgement is receipt, not work** (finding 4). Nothing here treats an acknowledged item as done work; what needs doing is worked out from current outputs and references. A joined lot's readiness should be derived the same way.

BI-068 still owns proof that a session never saw a lot (finding 5). The acknowledgement log does not name the acknowledging attempt (`agent_session_ack`, `agents/schema.ts`); if BI-068 needs it, it adds that column.

## Verification strategy

- **Contract tests** (`contracts`): `valueInForce` for an operator value, each cleared and unknown state, an inherited default, an agent value at each outcome and none; `valueRef` with independently computed digests, equal for reordered object keys and different for a different lot; the `override` and `value` change kinds; `relies_on.values` limits; the `values` brief entry.
- **Unit tests** (`intake-server`): the override condition and the pair key; the wake predicate's decision table (only quiet items, mixed items, old and new); the mapping from field to coarse field.
- **Integration tests** (`intake-server`, PostgreSQL), each with a valid control beside the refusal: each D8 writer sends its `override` and `value` items and stale rows, and a confirmation sends none; the publish refusals of D4; `fieldsSuperseded`'s `/7` skip; a count and same-item correction leaving the identity current and the lot in its groups, and a reading and a region correction making it stale and releasing the lot; the claim's basis check on the new shape; the `values` brief entry, sealed and current; preparation's backstop; the quiet period with the installed clock and the database's `now()`, including the settle step's check; the migrated pack digests; the settle step not re-queuing a session whose only pending items are young quiet ones, while acknowledging what steering delivered; for D12, `ask` with `blocks_approval` raising and clearing `question_unanswered`, each `flag` kind with its refusals and dedupe, a problem's resolution and withdrawal, and approval refusing a preparation made before a flag.
- **Sequence test** (new, seeded; tasks 8 and 11, and task 13 if it changes settlement). Events: the lead reading and publishing identities and facts at different values; Research reading a lot and publishing with or without `values`; the operator's quantity, packaging, date code and condition edits, a Confirm of the agent's value, a field answer, an answer to an agent question, a batch default change, an identity confirmation, a Match decision; count, reading, region and same-item corrections; a regroup; evidence removal; settings saves; a claim, a turn, an item steered into a turn with or without a later tool call, a session finishing, and the wake sweep with time moved past the quiet period. They are injected between the agent's tool calls within a turn (between a read and its publish) as well as between turns. Invariants after every step:
  - for every lot and field with an override, an `override` change for that pair exists on the originator's lineage when it is live, no two changes on a lineage share a lot, field and pair, and no write gives a lineage more than one item;
  - no `override` item exists for a pair whose values are equal;
  - no current `/7` proposal has a reference that differs from its value's current `valueRef`;
  - every proposal made stale by a changed value is named by a `value` item on its lineage, unless that lineage got the write's `answer` item;
  - a count or same-item correction leaves every identity's currentness and every group membership as it was;
  - no idle session is woken by `override` and `value` items alone before the quiet period, and one with such items is owed a resume after it or after the longest wait;
  - the number of `override` changes never exceeds the number of distinct pairs the run produced;
  - after task 13 (if needed), no item is acknowledged at settlement unless a tool call or `read_inbox` followed its acceptance in that turn.
- **Live VM check** (task 12): one batch on the real VM agents, overriding a quantity and a packaging in Review, to see the lead and Research act on the notices and how often agents ask blocking questions or flag; plus D11's two steering checks: (a) an override sent while a turn runs reaches the agent by steering after its next tool result and is acted on in the same turn, and (b) what becomes of an item the Claude CLI accepted on stdin when the turn ends before another tool result. It needs Mitch's go-ahead for the run.

Core flows touched:

| Flow                    | What changes                                                                                                   | Evidence                                                                                                                                                                                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `processing-rework`     | Overrides tell the originator; changed values stale and tell what used them; count edits leave the identity    | `intake-server/tests/processing/facts-identity-sequence.integration.test.ts`, updated for count edits, and the new sequence test added to the flow                                                                                       |
| `processing-stages`     | Research relies on values and gets value notices                                                               | `intake-server/tests/processing/stage-briefs.functional.test.ts`, extended                                                                                                                                                               |
| `processing-examine`    | The lead gets override notices; count corrections ask for facts only                                           | `intake-server/src/agents/session/examine-lead.integration.test.ts`, extended                                                                                                                                                            |
| `agent-question-answer` | An answer that sets a value tells the value's originator; notices settle before waking an idle session         | `intake-server/src/agents/session/sessions.service.functional.test.ts`, extended with the answer, and `intake-server/tests/agents/session-worker.functional.test.ts`, extended with a finished session woken only after the quiet period |
| `agent-turn`            | A steered item is acknowledged only once the agent could see it (task 13, only if the live check shows a loss) | `intake-server/tests/agents/session-worker.functional.test.ts`, extended                                                                                                                                                                 |
| `approval-prepare`      | Preparation runs the backstop; an open blocking question or problem blocks approval                            | `intake-server/src/review/manual.functional.test.ts`, extended, and `e2e/journeys/review-apply.spec.ts`, extended with a flagged problem resolved before approval                                                                        |

## Migration, rollout and recovery

- One migration for each bundle that changes stored shape or instructions: PR-B adds `processing_identity_basis.cited` (the `members` shape changes in code); PR-C adds `processing_question.blocks_approval` (default false) and `processing_lot_flag`, and replaces the response paragraph in Examine's, Research's and Images' pack rows; PR-D replaces Examine's pack and guide rows; PR-E replaces Research's. Task 13's fix, if needed, changes no schema.
- Each of those pull requests states that existing batches must be removed first and names them; on a development machine `pnpm dev:wipe-batches` removes them. Nothing is backfilled.
- The server and the frontend ship the contract additions together.
- Rollback is reverting the pull requests and removing batches again.

## Risks and open decisions

- **Decided: NS-1 to NS-8** ([notes.md](notes.md#decisions)), on 2026-12-21.
- **Unverified: steered notices at the end of a turn** (D11). Whether the Claude CLI shows the model a stdin message accepted after the turn's last tool result. Settled by the live check; task 13 fixes it if it is lost.
- **Unverified: models act on steered notices promptly.** Left unverified by the archived `simplify-intake-entry` design; the live check's (a) settles it for override notices.
- **Risk: a missed writer.** A write that changes a model input without calling `valueNotices` leaves a finished session untold. Mitigations: D8's table confirmed in task 5.1, the two backstops, and the sequence test's generator covering each writer.
- **Risk: the model's cost in a write's transaction.** Building `lotFields` for the lots a write touches; measured in task 5.4 on a batch of 33 lots, as BI-070 measured its brief. A Review bulk edit over many lots is the worst case.
- **Risk: agents forget `values`.** A Research proposal naming `quantity` is refused without one (D4); one using packaging without naming it is not caught. The live check counts how often Research names values.
- **Risk: a blocking question ends with a release.** A blocking question closes unanswered when a reading or region correction releases its lot (D12), so it stops blocking. The released work is redone, and the new session may ask again. Flags are on the lot's lineage and survive the release. This lasts until `revalidate-stale-lots-in-session` replaces release.
- **Risk: agents over-flag.** A session could flag problems freely and hold approval. Bounded by 8 open flags per lot, the dedupe, and the operator's resolve; the live check counts flags raised.
- **Interim: a reading or region correction still releases the lot** (NS-3). Owned by [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/).
- **Deferred limit: an unchanged identity republish still releases the lot** (NS-7). Owned by the same change.
- **Deferred limit: Research is not told when the operator edits its Part values** (NS-5 option B). A follow-up, recorded in notes.md's open items.
- **Dependency: BI-071.** The notice tasks need BI-071's server bundle merged and the contract task needs its contract bundle.
