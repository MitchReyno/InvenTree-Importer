# Design assessment

## Context and grounding

The page has one accepted batch with two jobs: what is shown and what an edit names. The change separates them. Each step is small, but the order of events matters, so sequence tests carry most of the proof. #1674 failed by changing every part at once: three review rounds each found new cases in the same three classes.

## Goals and constraints

The rule, in the words shared with `evidence-selection-lifetime`: **an edit, a selection or a command belongs to the read or command it started from.**

Its invariants on the batch page:

1. **One batch on screen.** The page shows the newest batch it has read. It never goes back, and no two views show different batches. A form may show its own older values, marked as such.
2. **A form's revision is fixed when its first change is made.** Choosing from a list counts, though nothing is typed. Its save names that revision. A newer read, a reply or a tab change never moves it.
3. **A save moves to a newer revision only after a check.** Every saved value the form was opened over must be the same in the latest batch. Otherwise it is refused and the operator decides.
4. **Only the operator drops input.** No read, reply or refusal clears a draft, closes an open drawer or forgets an unanswered command. A discard drops what was there when it was pressed, nothing typed since. A drawer with nothing typed may close when its session no longer exists.
5. **An unanswered command is repeated exactly.** It keeps its request and key from the first send until it is confirmed or definitely refused, and the choices it was made from can't change meanwhile.
6. **A banner says what is held back.** It shows only when a form's values changed elsewhere, the batch moved on while a round was open, or a read failed. A wait, or the operator's own save, shows no banner.
7. **A failed read recovers by itself** once the server answers, unless asking again can't help.

## Decisions and alternatives

### Each form carries its own base

`useFormBase(batch)` returns the current batch while the form is untouched, and the batch at its first change from then on. It clears on save or discard. The form renders and compares against the base, and passes it to `edit`, which names `base.revision`. `edit` without a base is a type error, so a new form can't forget it.

Rejected: keeping one accepted batch and showing a second, newer one (#1674). Two forms with drafts begun at different times would share one revision, and the first keystroke after a newer read had to choose which batch it belonged to. That is the round 3 loss.

### A refused save is planned again if nothing it was made over changed

`commit` already does this for answers through `Replan`. It becomes the rule for every edit that changes named values. On `revision_conflict`, the page reads the latest batch and compares every saved value the form was opened over. If all are equal, the edit is sent once more at the latest revision with a new key, as a refused command applied nothing. The server checks that revision too, so a change between the read and the send is refused again. After the existing limit of tries, or if a value differs, the draft stays and the form shows both values with "Keep mine" and "Use the new one".

Instructions are compared with the operator review read at that revision. For a correction in Examine, the values are the observation's readings, region, page, evidence version and lot (#1307).

A form that sends values the operator didn't change takes them from the latest batch. Commands made from a preview (restructure, bulk edit) are previewed again instead, because the operator agreed to an impact, not to values.

Record edits already carry the value they were made from, and the server refuses one that would replace another. They keep that check, and gain only the resend.

Rejected: always resending at the newest revision. That would silently overwrite another client.

### Batch settings send only what the operator changed

The settings save sends every setting. After "Keep my edits", the settings the operator didn't change come from the newer batch, as the stock defaults already do, and the operator's own go over it (#1694). Custom instructions wait until the field shows the text a save would replace (#1676).

### A form outlives what it was opened on

A list built only from the newest batch would drop a form whose lot was split, merged or removed elsewhere, or whose warning was resolved, and its draft with it. Each page keeps the subjects of its unsaved forms and unanswered commands: a subject no longer in the batch stays where it was, taken from the form's base, marked with what happened to it. Its form is locked, shows what was typed, and can be discarded. It goes once it is. This covers Examine's lots, photos and questions, Review's lots, Parts and warnings, and a media group with a note, instruction or location open.

Rejected: lifting every draft into a store above the pages. It keeps the text but not a place to show it.

### Every command path owns its retry

`commit` covers edits and answers only. Commands sent another way use the existing `useRetainedCommand`, which keeps the request and key until it is answered: Processing's instructions, Queue work, Mark reviewed and Prepare. All but Queue work make a new key at each press today (#1695).

Loading current values also settles an unanswered edit. The page then sees whether it was stored, and a changed draft is a new edit made over what was read.

### Retries compare what was asked

`commit` compares the lot, the question's basis and the values given, not the planned request with its draft ID and revision (#1317). The repeat still sends the first request and key.

### Nothing but a discard remounts

Each page's key is the batch and a discard counter. Each form and store clears its own state when its own command is confirmed. #1674's notes list what each caller relied on the remount to clear; that table is the checklist for PR-C. A control that takes "still mounted" to mean the reload failed, as `GroupLocationControl` does, uses the reload's result instead.

A discard clears the named drafts when pressed. The read that follows is taken like any other.

### Changes and its approval

`ManualWorkspace` holds both Review's lots and Changes. On Changes its key loses the revision first. On Review it keeps it until every form there has a base, because an untouched editor copies the batch's values when it mounts, and would send old ones at the new revision. An approval in flight keeps its workspace, and the round it makes is found by the list read after it (#1561).

A preparation carries no batch revision, so the page can't tell from it whether the batch moved on. It says so only when a newer batch is read while the round is open. On reopening, the server decides. It refuses the approval of a round that no longer fits, as `stale_preparation` or with the problem it found first, such as `lot_retired`. The page says which and offers to prepare again. Mark reviewed and Prepare name the batch on screen.

### Banner rule

One function takes the forms' changed values, whether the batch moved on under an open round, failed reads and unanswered commands, and gives the banner or none. It replaces the comparisons in `Batch`, `ReviewWorkspace`, `ManualWorkspace` and `RecordsStage`. A revision first read while a command is unanswered waits for the answer before anything is called a change (#1558).

### One retry for failed reads

`useFailedReadRetry` covers every failed read of the batch on screen: after 5, 10, 20, 40, then 60 seconds, starting over once one works. It waits while the page is hidden or offline. It doesn't repeat a refusal that asking again can't change, except 408, 429 and server errors. It checks all of this again when the timer fires, not only when it is set, which #1674 missed. These are extra reads only while something has failed.

## Every form and command that names a revision

| Form or command                                                          | Revision named today                                       | After                                                                                 | PR         |
| ------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------- |
| Batch settings (`BatchSettingsPanel`)                                    | Its save queue's, which follows while clean                | Same; after "Keep my edits", only what the operator changed goes over the newer batch | PR-A       |
| Group location (`GroupLocationControl`)                                  | The page's                                                 | Its base; the saved location compared                                                 | PR-E       |
| Custom instructions (same queue)                                         | The queue's, even when the text shown is older             | The queue's, once its instructions are shown                                          | PR-A       |
| Instructions on Processing (`InstructionField`)                          | The page's                                                 | Its base; text compared before a resend                                               | PR-B       |
| Readings and regions in Examine (`ReadingEdit`, region lens)             | The page's                                                 | Its base; the observation compared before a resend                                    | PR-B       |
| Field answers (`FieldQuestion`, Examine and Records)                     | The page's; planned again on a conflict                    | Its base; same check                                                                  | PR-B       |
| Identity answers (`useIdentityAnswer`)                                   | The page's or the last save's; planned again on a conflict | Its base; retry compared by what was asked                                            | PR-B       |
| Lot edit, exclusion, flags (`QuickLotEdit`, `ExcludeLot`, `FlagLine`)    | The page's; flags name none                                | Its base; edited fields compared                                                      | PR-E       |
| Records editors (stock details, drafts, Part changes and fills, matches) | The page's; `useFieldDraft` holds the old value            | Its base; the held value compared                                                     | PR-E       |
| Lot and Part editor in Review (`ReviewSubjectEditor`)                    | The page's                                                 | Its base; edited fields compared                                                      | PR-E       |
| Archive, resume, titles, notes, observation suggestions                  | The page's, at the press                                   | The page's, at the press; its target compared                                         | PR-E       |
| Observation moves (`ObservationMove`, the Map)                           | The page's, at the press                                   | Its base; the lot the region was in compared (#1696)                                  | PR-E       |
| Queue work                                                               | The page's, kept while unanswered (#1686)                  | Same, and kept through any save                                                       | PR-C       |
| Restart a session                                                        | Processing's capture revision and the job's                | Same                                                                                  | None       |
| Cancel an attempt                                                        | The job's                                                  | Same                                                                                  | None       |
| Session answers (page, drawer, session page, Decision panel)             | The question's, and the capture revision it was pinned at  | Same; the form outlives reads and other saves                                         | PR-C       |
| Match answers                                                            | The question's                                             | Same; a save elsewhere no longer clears an unconfirmed key                            | PR-C       |
| Image choices and redo (`ImagesProposalSection`)                         | The media revision they were confirmed on                  | Same                                                                                  | None       |
| Bulk edit and restructure                                                | Preview: the page's. Apply: the preview's                  | Same; refused, they are previewed again with the choices kept                         | PR-E       |
| Group instructions (`InstructionForm`)                                   | The one it was opened at                                   | Its base, through the shared hook                                                     | PR-E       |
| Dismiss a warning                                                        | The page's, at the press                                   | Its base                                                                              | PR-E       |
| Crop dialog                                                              | The media revision it was opened at                        | Same                                                                                  | None       |
| Region and link on the Map (`RegionStage`, `ReviewMapStage`)             | The page's for a region; the media snapshot's for a link   | Its base for a region; a link's stays                                                 | PR-E       |
| Mark reviewed (`ManualWorkspace`)                                        | The page's, with a new key each press                      | The page's at the first press, kept with its key until answered                       | PR-D       |
| Prepare                                                                  | The page's, with a new key each press                      | The page's at the first press, kept with its key until answered                       | PR-D       |
| Approve, stop files                                                      | The preparation's target revision; the run's               | Same; the page isn't reloaded while one is unanswered                                 | PR-D       |
| Message to a session, Tell Examine, ask an agent, datasheet fetch        | None                                                       | None; their text is a draft that no read drops                                        | PR-C, PR-E |
| File moves, groups, deletes, Undo and uploads (`useEvidenceWorkspace`)   | The selection's                                            | `evidence-selection-lifetime`                                                         | None       |

## State, authority and failure behavior

Nothing is persisted. State held by the mounted page:

| Field              | Meaning                                       | Set                   | Cleared                                    | Read by                    | Invariant                                      |
| ------------------ | --------------------------------------------- | --------------------- | ------------------------------------------ | -------------------------- | ---------------------------------------------- |
| Shown batch        | The newest batch read                         | A newer read or reply | Page unmount                               | Every view                 | Its revision never goes back                   |
| Form base          | The batch a form's first change was made over | The first change      | Save confirmed, discard, "Use the new one" | That form and its save     | Never moved by a read, a reply or another form |
| Unanswered command | Its request, key and what was asked           | The first send        | Confirmed, or definitely refused           | Its retry, the banner rule | Repeated byte for byte                         |
| Discard counter    | How often the operator discarded              | The discard button    | Page unmount                               | Page key                   | No read, reply or save raises it               |
| Retry step         | How long the next read of a failed one waits  | A failure             | A read that works                          | `useFailedReadRetry`       | At most one timer for each read                |

A save's reply updates the shown batch only if it is newer. Every revision check on the server stays, so an edit that names its own base gives a refusal, never a silent overwrite. The exceptions today are in Capture's settings, where the page names a newer revision than the values it sends (#1676, #1694), so they go first.

## Verification strategy

- **Rules**: `useFormBase`, the comparison before a resend, the banner function and the retry are tested alone.
- **Scenarios**: each issue in one fixed order, failing first, through the mounted page and a simulated server that cites the intake server for each behaviour it models.
- **Sequences**: a seeded test of saves, refusals, late replies, hints, failed reads, tab changes, agent writes, lots split, merged and removed, archiving and discards, with events between any two calls of a save. After each step it checks invariants 1 to 6, and that the page settles on the newest batch. PR-B adds it for corrections and each later PR adds its forms and events.
- **Table check**: each PR confirms its rows against the code by searching for each `expected_*revision`, `useReportDirty` and `forSource`.
- **Core flows touched:**
  - `capture-create-batch`: what a kept settings save sends changes. Its UI evidence is `frontend/src/App.capture-review.feature.test.tsx`, which PR-A extends with a second client's change.
  - `review-lots-records`: a refused edit is sent again. The same file covers the UI side, and PR-E extends it with a lot and a record edit.
  - The server side of both is unchanged, and their existing tests stand.
- **Limits**: overlap in a real browser is checked against the mock only.

## Migration, rollout and recovery

None. Each PR can be reverted alone, in reverse order.

## Risks and open decisions

- **Resending hides a conflict that matters.** It happens only when every value the form showed is unchanged. A lot whose Part changed is not equal, as the Part is among the values shown.
- **A form left out of the table.** `edit` requires a base, so the compiler finds it.
- **`Batch.tsx` is also in BI-081's plan.** PR-C and BI-081's PR-B shouldn't be open together.
- **PR-E is the largest.** If its first review round finds more than one class of problem, Records and Review's lot forms are split into two PRs.
