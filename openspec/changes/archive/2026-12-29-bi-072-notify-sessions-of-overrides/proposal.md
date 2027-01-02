# Change proposal

## Problem and intended outcome

When the operator replaces an agent's value, the session that gave it is often not told, and the sessions that used it are told too broadly or not at all:

- After [`bi-071-decide-fields-from-confidence`](../2026-12-24-bi-071-decide-fields-from-confidence/) (BI-071), an operator's quantity no longer makes Examine's facts stale, and a field question's answer is only the operator's edit, so the lead is never told of either (its design D6 and D7).
- An operator's packaging, date code or condition tells no session at all.
- Reliance is per proposal and per coarse field (`identity`, `quantity`), so every proposal naming `quantity` goes stale on any quantity change, and a fact Examine republishes reaches a working Research session only through its brief's current view.
- Any edit to one of a lot's observations, even its visible count, makes the lot's identity stale and releases the lot from its Research and Images sessions.
- A told session has no way to hold the lot for the operator: its questions never block approval, and it cannot flag a problem.
- Whether a running agent acts on an item steered into its turn has not been checked on a real session, and a Claude item accepted as the turn ends may be acknowledged without the model seeing it.

After this change:

1. **The session that gave the value is told first.** When the operator's value for a field differs from the agent's, the session whose proposal gave the agent's value gets an `override` notice naming both values, once for each pair of values.
2. **Then every session that used it.** A Research output names the lot values it used, each by a reference its brief gives. When a value it used changes, by anyone, the output goes stale and its session gets a `value` notice naming the new value and its reference.
3. **A changed fact is a notice, not a release.** A corrected count or same-item mark reaches the facts, not the identity, so the lot stays in its sessions. A corrected reading or region still makes the identity stale and releases the lot, as an interim: [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/) replaces that release with a notice and the session's own redo.
4. **Notices settle before they wake.** A finished or waiting session is woken by these notices only once a minute has passed since the last one, or five minutes since the first, so a run of Review edits costs one turn.
5. **A told session can answer back.** It may ask a question that blocks approval, suggest another change, or flag a problem the change causes elsewhere in the lot; a flagged problem blocks approval until the operator resolves it.
6. **Notices use today's delivery, checked live.** No new delivery path: a running turn gets notices by steering, as every item today. The live VM check confirms an agent acts on a steered notice in the same turn, and finds whether an item accepted as a turn ends is lost; if it is, such an item stays pending until the agent could see it.

Mitch decided NS-1 to NS-8 on 2026-12-21; [notes.md](notes.md#decisions) records each.

This is the third of four changes agreed on 2026-12-18. [`bi-070-confidence-and-sources-on-every-value`](../2026-12-20-bi-070-confidence-and-sources-on-every-value/proposal.md) lists all four; [the brief](README.md) keeps the discussion this plan comes from.

## Change identity and linked items

- Change: `bi-072-notify-sessions-of-overrides`. Branches `<type>/bi-072-notify-sessions-of-overrides-<suffix>`; subjects `type(bi-072-notify-sessions-of-overrides): …`.
- Legacy ID: [BI-072](.openspec.yaml).
- Needs [`bi-070-confidence-and-sources-on-every-value`](../2026-12-20-bi-070-confidence-and-sources-on-every-value/) (BI-070, archived): a lot's facts apart from its identity.
- Needs [`bi-071-decide-fields-from-confidence`](../2026-12-24-bi-071-decide-fields-from-confidence/) (BI-071, delivered): the field model (`lotFields`), "the operator gave the field" (its D1 rule 1) and field answers.
- [`bi-068-join-running-lot-group-sessions`](../../bi-068-join-running-lot-group-sessions/) (BI-068) builds on this change's delivery; design "Reuse by BI-068" says what it can take and what it still owns.
- [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/) builds on this change and owns the interim release on a reading or region change (NS-3) and the unchanged identity republish (NS-7).

## Current behavior and evidence

Paths are under `intake-server/src` unless they start with another package. Checked on 2026-12-21 against the branch carrying BI-071's plan.

**How a session is told today.**

- A notice is a `revision` inbox item on a session lineage: a job's own, or a lot group's (`notifyRevision`, `processing/currentness.service.ts:139`). A `/7` item is `bench-intake-revision/2`, naming coarse fields, a reason, each change and its source: the operator, a session, Match or the app (`contracts/src/sessions.ts:367-533`).
- Items for a lot go on the lot's job lineage and follow it from group to group, including while it waits unclaimed (`selectLineageLive`, `agents/tools/inbox.repository.ts:218`).
- A running turn is fed pending items as it runs, as text through provider steering (`nextDelivery` in `agents/session/session-runner.service.ts:1129`; `nextGroupDelivery`, `agents/session/lot-delivery.service.ts:258`; `deliveryLoop`, `agents/session/session-adapters.ts:80`), acknowledged when the turn succeeds through what the provider accepted (`session-runner.service.ts:1488`). Delivery is at least once: an item counts only once the session acknowledges it (`acknowledgeSessionInbox`, `agents/tools/inbox.service.ts:272`).
- Every app tool result carries `pending_inbox`, the count of items waiting (`principalPending`, `agents/tools/handlers.service.ts:929`); `read_inbox` returns up to `INBOX_READ_LIMIT` (20) items and acknowledges the previous read's on the next call (`readSessionInbox`, `inbox.service.ts:310`; `readGroupInbox`, `lot-delivery.service.ts:354`). The prompt says to call `read_inbox` whenever the count is above zero (`INBOX_GUIDANCE`, `session-runner.service.ts:640`).
- `ask` never blocks: "Questions do not block: the attempt keeps running on the stated assumption" (`handlers.service.ts:3461`). A released lot supersedes its open questions (`supersedeJobAttempts`, `processing/supersede.service.ts:21`). Nothing a session raises blocks approval; Review's warnings are derived from facts (`ReviewWarningCode`, `review/model.ts:32`).
- Any pending item resumes a waiting, finished or interrupted session (`RESUMABLE`, `session-runner.service.ts:224`; `queueSessionResume`; the wake sweep `wakePendingSessions`, `agents/session/session-execution.service.ts:78`).
- An inbox key that repeats with a different payload is a conflict, not a no-op (`appendSessionInbox`, `inbox.service.ts:115-128`).

**Which operator overrides reach the session that gave the value.**

| Operator action                                                                | Who is told today                                                                                               | Evidence                                                                                                                                        |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Lot quantity edit, Review bulk edit or move                                    | Sessions with a current proposal relying on `quantity`, which until BI-071 includes the lead through its facts  | `edit` and `tellChangedLots` call `fieldsSuperseded` (`capture/capture.service.ts:1459-1500`, `1640-1663`); BI-071 D7 removes the facts from it |
| Packaging, date code or condition edit                                         | Nobody                                                                                                          | `lotCorrections` names only the Part link and quantity (`capture.service.ts:1515`)                                                              |
| A Part choice or record edit that changes what identifies the Part (`set_mpn`) | Sessions relying on `identity`, including the lead through its identity, unless it confirms the merged identity | `tellPartChoice` (`capture.service.ts:1412-1455`)                                                                                               |
| Other Part spec edits (name, category, description, parameters)                | Nobody                                                                                                          | `tellPartChoice` compares only the identifying choice (`identifyingChoice`)                                                                     |
| Answer to an agent question                                                    | The asker gets an `answer` item; other sessions relying on the question's fields go stale and are told          | `answerSessionQuestion` (`processing/sessions/session-answers.service.ts:156-250`)                                                              |
| Field answer (BI-071)                                                          | Nobody: it is only the operator's capture edit                                                                  | BI-071 design D6                                                                                                                                |
| Match decision                                                                 | Stage sessions get a `match` change from Match; the lead is not told                                            | `tellOutcome` (`processing/match/settle.service.ts:259`)                                                                                        |
| Observation reading, region, count or same-item correction                     | The lead, the lot's sessions and the sessions relying on it                                                     | `observationCorrected` (`currentness.service.ts:687`)                                                                                           |

**Reliance.** `relies_on` has coarse `fields` and `sources` (`ProcessingReliance`, `contracts/src/processing.ts:293`). `fieldsSuperseded` stales every current proposal of the lot naming one of the fields (`selectProposalsOnFields`, `processing/attempts/attempt-currentness.repository.ts:20`). A Research proposal may cite the lot's facts record as a `proposal` source, so a republished facts record stales it through `cascadeAll` whatever changed (`refuseExamineReliance`, `agents/tools/handlers.service.ts:1815`, checks only identities and facts).

**Observation edits and the identity.** Every `/7` identity keeps each member observation's revision and same-item mark (`membersOf`, `processing/inputs.repository.ts:18`), and the basis check also compares each cited observation's revision (`failingSql`, lines 191-208). Any correction bumps the revision, so `selectProposalsOnObservations` (`attempt-currentness.repository.ts:182`) stales the identity at once, and a claim releases the lot when its pin fails (`claimGroupLots`, `agents/session/group/group-turn.service.ts:137`). A republished identity always advances the identity revision, because the identity names its proposal (`identityCore`, `processing/match/state.service.ts:70`), and releases running successors (`onLeadIdentity`, `processing/stable-identity.service.ts:93`).

**What a Research session sees.** Its brief has the lot's identity and facts entries (`BriefIdentityEntry`, `BriefFactsEntry`, `contracts/src/brief.ts:256-273`) and the operator's lot edits (`BriefLotEditEntry`: label, quantity, Part link, exclusion). The operator's packaging, date code and condition are not in it.

Not verified: what caused the identity change in the batch of 2026-12-17 that the brief cites. The batch has been removed.

## Scope and non-goals

In scope:

1. One derived rule, `valueNotices`, that works out overrides and changed reliance from BI-071's field model and the operator's values, and sends the notices. Each write judges overrides before and after its own stale rows, so one it hides and one it exposes are both told in that write.
2. `override` notices to the session that gave a value (MPN, manufacturer, quantity, packaging, date code, condition) when the operator's value differs (NS-4, NS-5).
3. Per-value reliance for quantity, packaging, date code and condition: `relies_on.values` with references from a new `values` brief entry; outputs relying on a changed value go stale with a `value` notice (NS-1, NS-6).
4. Only a reading or region change makes the identity stale; a count or same-item correction reaches the facts (NS-3, interim for reading and region).
5. A quiet period before these notices wake an idle session (NS-2).
6. Delivery through today's steering, `read_inbox` and resume (NS-8), with a live check of steering and, only if the check shows a loss, a fix that keeps accepted-but-unseen steered items pending.
7. A told session's responses: `ask` with `blocks_approval`, and a new `flag` tool for suggestions and problems, with Review showing them and approval blocked by open blocking questions and problems (NS-6).
8. New Examine, Research and Images pack wording, the cutover, two seeded sequence tests and a live VM check.
9. A stale Research output that gave Match a search key no longer holds its lot, and an amendment can't rely on the quantity (NS-9; design D13, [#1238](https://github.com/MitchReyno/InvenTree-Importer/issues/1238)).
10. Accepting an InvenTree Part no longer stops a lot with a match note ([#1281](https://github.com/MitchReyno/InvenTree-Importer/issues/1281); design D14), and publishing again only adds search keys (NS-10; design D15).

Non-goals:

- Telling Research when the operator edits its Part values (name, category, description, parameters): NS-5 option B, deferred.
- Keeping the lot in its sessions on a reading or region correction, and when Examine republishes an identity with the same MPN, manufacturer and keys: NS-3's intent and NS-7, owned by [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/).
- Per-value reliance on MPN and manufacturer. Research and Images already pin the identity revision, and a real identity change still releases the lot.
- Images relying on lot values.
- Showing in Review whether a session was told. Session history already lists every notice.
- A join notice for BI-068.
- A new delivery path, such as inbox items carried in app tool results (NS-8, rejected 2026-12-21).
- Notices to the session when the operator resolves its flag or answers its blocking question beyond today's `answer` item.

Compatibility: Examine and Research packs change, so batches sealed before the change are removed at the cutover, as in BI-070 and BI-071 ([AGENTS.md](../../../../AGENTS.md#database-contents)). The identity basis changes shape. Configuration is kept.

## Reuse and dependency assessment

No external package applies: the notices are the app's own inbox items, and the rule reads the app's own field model.

| Option                                                                    | Goal fit and strengths                                                                                         | Limitations, risks and total adoption cost                                                                                      | Evidence (checked 2026-12-21)                                   | Unknowns                                                                     |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Derive notices from BI-071's field model; send them as `revision/2` items | Reuses delivery, wake, acknowledgement, history and idempotency keys; nothing new is stored about who was told | Every write that changes a model input must call the rule; a missed writer is caught at publish and at preparation, not at once | `notifyRevision`, `appendSessionInbox`, `lotFields` (BI-071 D1) | Cost of building the model in each write's transaction; measured in task 5.5 |
| A stored fact ledger: each fact a row with value, origin and readers      | Direct queries for "who read this"                                                                             | A second copy of BI-071's model with its own lifecycle; every writer must also update it                                        | The brief's "fact ledger" discussion                            | None                                                                         |
| Record what each session was given, not what it used                      | No pack change                                                                                                 | Tells sessions that read but did not use the value; cannot target readers                                                       | `read_lot` returns whole brief pages                            | None                                                                         |

Recommended: derive. Design D1 to D12 give the detail.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: override and value notices, their keys and their wake rule; the `values` brief entry; steered items acknowledged only once seen; blocking questions and flags.
- `processing-stage-pipeline`: per-value reliance, its publish check and its staleness; which observation edits make the identity stale.
- `processing-match`: which parts of a lot's Match identity must be current, and what an amendment may rely on.
- `approval-preparation`: open blocking questions and flagged problems block approval.
- `processing-workspace`: Needs you's order, with blocking questions first and flagged problems after the questions.
- `review-workspace`: Review shows a session's flags and lets the operator resolve or dismiss them, and lists an open problem in Needs you.

## Impact and dependencies

- **contracts:** the `override` and `value` change kinds, `relies_on.values`, the `values` brief entry, `valueRef` and `valueInForce` beside BI-071's field model; `ask`'s `blocks_approval`; the `flag` tool's arguments and result; the two blocking issue codes.
- **intake-server:** `valueNotices` and its callers (capture commands, Match answers, Examine and Research publishes, the amendment merge, preparation); the publish check; the brief's `values` entry; the identity basis migration and checks; the quiet period in wake decisions; settlement's acknowledgement of steered items, if the live check shows a loss; the `flag` tool, its table and the blocking issues; the Examine, Research and Images pack and guide rows.
- **frontend:** the session brief view lists the `values` entry; Review shows flags and blocking questions and resolves them.
- **Cutover:** existing batches are removed before the server switches to the new packs.

## Open decisions and assumptions

NS-1 to NS-8 were decided on 2026-12-21 ([notes.md](notes.md#decisions)). NS-8 was revised the same day to keep today's steering. What the live check finds about steered items decides whether task 13 changes anything.

Assumptions:

- BI-071 lands as planned: `lotFields` returns each field's selected agent value with its proposal, and capture says whether the operator gave the field.
- A notice is advice. The operator's value stands whatever the agent publishes next.
