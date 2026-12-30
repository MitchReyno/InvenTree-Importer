# Design assessment

## Context and grounding

The batch page takes a newer batch only while nothing on it is unsaved. That protects registered drafts, but not a choice in a picker, a save sent every value at once, or a command whose reply was lost. Listing the forms by hand didn't find them all: three reviews of this plan each found another. So the rules below are enforced by types and lint, and the lists are only where to start.

## Goals and constraints

The rule, in the words shared with `evidence-selection-lifetime`: **an edit, a selection or a command belongs to the read or command it started from.**

Its invariants on the batch page:

1. **An edit names the batch its first change was made on.** Choosing from a list counts as a change. No read, reply or tab change moves it.
2. **An edit moves to a newer batch only after a check.** Every saved value it was made over must be the same there. Otherwise nothing is saved, the input stays, and the page names what changed.
3. **An edit carries only what the operator changed.** Where the command holds more, the rest comes from the batch it is sent over.
4. **An unanswered command is repeated as sent.** It keeps its request and key until it is confirmed or definitely refused. The controls it was made from are locked meanwhile, and the page doesn't take a newer batch.
5. **A change elsewhere is announced only when something unsaved holds it back.**

## Decisions and alternatives

### An edit can't be sent without a base

`CaptureEdit` takes an `EditBase` in place of today's optional revision and `Replan`. The type is opaque, and two functions make one:

- `useFormBase(batch, depends, plan)` holds a form's or picker's input. It fixes the batch at the first change. `depends` picks the saved values the edit was made over, and `plan` builds the command from the operator's changes and a batch.
- `pressedOn(batch, depends)` is for a button that takes no input, such as "Ungroup".

A lint rule refuses component state in a change sent with `pressedOn`, so a picker can't use it to skip the first. `answerField` keeps its question's basis, which the server checks.

Rejected: a table of forms, checked by hand in each pull request. It is what failed.

### A refused edit is planned again if nothing it was made over changed

`commit` does this for answers today. It becomes the rule for every edit. On `revision_conflict` the page reads the latest batch and compares `depends` with the base. If equal, `plan` runs on the latest batch and is sent with a new key, as a refused command applied nothing. The server checks that revision too. After the existing limit of tries the input stays.

If a value differs, nothing is sent. The page names the value saved since, and the form's base becomes the latest batch. Saving again then replaces that value, and discarding shows it.

- A correction in Examine depends on the observation's readings, region, page, evidence version and lot.
- A region move depends on the lot the region is in. "Same item as…" depends on both regions' same-item groups.
- An edit that only adds, such as a note, depends on the same thing not being there yet.
- A record edit keeps the value it carries today, which the server checks. It gains only the resend.

Rejected: always resending at the newest revision. That would silently overwrite another client.

### Capture's settings

They have their own save queue, so they follow invariant 3 there. After "Keep my edits", settings the operator didn't change come from the newer batch, as the stock defaults already do (#1694). Custom instructions wait until the field shows the text a save would replace (#1676).

### Retries compare what was asked

`commit` compares the lot, the question's basis and the values given, not the planned request with its draft ID and revision (#1317). The repeat still sends the first request and key.

### One owner for commands

`Batch` holds the unanswered commands that don't go through `commit`, by name: the request, its key and its state. It extends `useRetainedCommand`, and outlives every reload and tab on the page. A command's client method takes a `CommandKey`, an opaque type only the owner makes, so a component can't make its own (#1695).

- A refusal that says the command is still running, `preparation_in_progress`, counts as unanswered.
- A read never settles one. "Discard local edits and load saved values" still ends an unanswered edit, as today.
- The page takes no newer batch while one is unanswered, as #1686 does for a start. So an approval keeps its workspace, and the list read after it finds the round (#1561).
- A line by the button says to press again to find out, or to reload the page.

This isn't needed by the edits, whose keys `commit` already keeps, so it comes last.

Rejected: a hook in each component. The component reloads with the batch and forgets the key.

### The banner

Review's "Saved capture changed in another client" shows only while something unsaved holds the page back and no save is unanswered. With nothing unsaved the page takes the batch, so there is nothing to announce (#1558).

## Starting list

Found by searching for calls to `edit`, for `expected_*revision` and for `crypto.randomUUID()`. The types find the rest.

| Form or command                                                            | Names today                                                             | Will name                                      | Changed by |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------- | ---------- |
| Capture's settings and custom instructions                                 | Its queue's revision                                                    | The same, once it shows what it replaces       | PR-A       |
| Readings, regions, lots and Parts in Examine                               | The page's                                                              | Its base                                       | PR-B       |
| Identity answers                                                           | The page's or the last save's; planned again                            | Its base; retry compared by what was asked     | PR-B       |
| Quantity and field answers                                                 | The page's; planned again                                               | Same; the server checks the question           | None       |
| Lot and Part editors, exclusion, tags, matches                             | The page's                                                              | Its base                                       | PR-C       |
| Records editors                                                            | The page's, with the value held                                         | Its base, with the same value                  | PR-C       |
| Region moves, "Same item as…", new lots on the Map                         | The page's, at the press                                                | Its base                                       | PR-C       |
| Evidence notes, group location and other capture edits by a photo or group | The page's                                                              | Its base                                       | PR-C       |
| Instructions on Processing                                                 | The page's, with a new key each press                                   | The same at the first press, kept with its key | PR-D       |
| Mark reviewed, Prepare, Approve and a round's Stop, Resume and Retry       | The page's, the preparation's or the round's, with a new key each press | The same at the first press, kept with its key | PR-D       |
| Restart a session                                                          | None, with a new key each press                                         | None, kept with its key                        | PR-D       |
| Queue new processing attempts                                              | The page's, kept while unanswered                                       | Same, in the owner                             | PR-D       |
| Bulk edit and restructure                                                  | The preview's                                                           | Same                                           | None       |
| Session and Match answers                                                  | The question's, key kept                                                | Same                                           | None       |
| File moves, groups, deletes, Undo and uploads                              | The selection's                                                         | `evidence-selection-lifetime`                  | None       |

## State, authority and failure behavior

Nothing is persisted. State held by the mounted page:

| Field                                  | Meaning                                     | Set                                                                      | Cleared                                                               | Read by                                                           | Invariant                             |
| -------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------- |
| Form base                              | The batch a form's first change was made on | The first change; the latest batch, once the page has named what changed | Save confirmed, or discard                                            | That form's save                                                  | No read, reply or other form moves it |
| Unanswered edit (`editIntent`, exists) | Its request, key and what was asked         | The first send                                                           | Confirmed, definitely refused, or saved values loaded by the operator | Its retry                                                         | Repeated byte for byte                |
| Unanswered command                     | The same, for each named command            | The first send                                                           | Confirmed or definitely refused                                       | Its retry, its locked controls, the page's rule for a newer batch | Repeated byte for byte                |

Reloading the browser forgets all three, as today. The server's own checks still stand then.

## Verification strategy

- **Reproduction**: each issue in one fixed order, failing first, through the mounted page.
- **Rules**: `useFormBase`, the comparison before a resend, the command owner and the lint rule are tested alone. Type tests show that an edit without a base and a command with a made-up key don't compile.
- **Sequences**: PR-B adds a seeded test of drafts, picks, saves, refusals, lost and late replies, reads and other clients' writes, with events between any two calls of a save. After each step no saved value is replaced unless the page named it first, no command runs twice, and no input is lost. PR-C and PR-D add their forms and commands. The simulated server cites the intake server for each behaviour it models.
- **Core flows touched:**
  - `capture-create-batch`: what a kept settings save sends. PR-A extends `frontend/src/App.capture-review.feature.test.tsx`.
  - `capture-edit-lots`, `review-lots-records` and `review-map`: a refused edit is sent again. PR-C extends `App.capture-review.feature.test.tsx`, and `e2e/journeys/review-apply.spec.ts` stands. The register names no UI test for the Map, so the page tests carry it.
  - `approval-prepare`, `apply-run` and `processing-start`: a command is repeated as sent. PR-D adds page tests, and `review-apply.spec.ts` stands. The register names no UI test for a start.
  - The server side is unchanged, and its tests stand.

## Migration, rollout and recovery

None. Each PR can be reverted alone, in reverse order.

## Risks and open decisions

- **Resending hides a conflict that matters.** `depends` names too little. Each one is reviewed with its form, and the sequence test changes every saved field.
- **A form gets round the lint rule** by passing state through a helper. The types still demand a base, so the review sees it.
- **`Batch.tsx` is also in BI-081's plan.** PR-D and BI-081's PR-B shouldn't be open together.
- **PR-C is the largest.** The compiler makes it move every caller of `edit` at once. Most are a one-line `pressedOn`.
