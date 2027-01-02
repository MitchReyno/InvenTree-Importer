# Implementation notes

## Departures, surprises and open items

- 2027-01-02T11:38+11:00, task 1: the server composes the whole settings from what is saved and the edit, then runs its existing complete-state code. The purchase order hook composes them too before the lock, and reads nothing from InvenTree for a save that will be refused.

- 2027-01-02T11:38+11:00, task 1: a draft whose kind a save changes is now refused as `setting_changed` while it is in use, because its base can't match. `reference_draft_kind_changed` still covers a retired one.

- 2027-01-02T11:38+11:00, task 1: the main spec's "without silent rebasing" and "stays at its own save's revision" still hold, since the batch revision check stays. The delta only adds requirements.

- 2027-01-02T12:20+11:00, task 2: `base` and `kept` live in the settings form with the values, not in a ref beside it, so Discard and following reset all three at once.

- 2027-01-02T12:20+11:00, task 2: the stock defaults are sent only when one of them changed. Each save used to send all of them, so a title could be refused for a default somebody else saved.

- 2027-01-02T12:20+11:00, task 2: a logo chosen while Keep was reading counted as allowed by that press. The seeded test's model showed it. Keep now compares the chosen logo too.

- 2027-01-02T13:05+11:00, task 2: an edit put back while its save's answer was lost is an edit of its own, because the save may have landed. The page already did this. The seeded test first took it for an edit nobody made, so its model now follows it until the save is answered.

- 2027-01-02T14:09+11:00, task 2: the seeded test found an edit dropped when Keep was pressed again after a refusal. What a permission remembered as the earlier value was the operator's own, for fields not in conflict. `Introduced`, and fixed here.

- 2027-01-02T14:09+11:00, task 2: the page sent the batch's revision with a logo upload, and the server compares the media revision ([#1913](https://github.com/MitchReyno/InvenTree-Importer/issues/1913)). `Pre-existing`, introduced by #87. Checking the seeded test's server against `lockMediaBatch` showed it. It is fixed here because Keep could never end that conflict. A browser journey covers it against the real server.

- 2027-01-02T14:09+11:00, task 2: a second logo, chosen while the first was unconfirmed, was dropped unsent if the first was then refused. `Pre-existing`. The seeded test found it, and it is fixed here.

- 2027-01-02T14:09+11:00, task 2: the seeded test opens every fourth seed with one of two exact orders, because random events almost never reach a logo chosen in Keep's read or one uploaded while text is composed. CI's count runs both.

- 2027-01-02T14:18+11:00, task 2: with a logo waiting, unticking No supplier on a kept supplier counted as putting it back, so the supplier went and the logo with it. `Introduced`, and fixed here. The seeded test found it. `logoWaitsFor` is now the one rule for a waiting logo, and both `mergeSaved` and `afterChange` use it.

- 2027-01-02T14:18+11:00, task 2: the seeded test ran with time moving by itself, so a seed could give another result on a slower machine. Only its events move time now. Two of its failures were its own: it typed after its last round, and it forgot an uploaded logo when a later one was refused.

- 2027-01-02T15:05+11:00, plan: split into two PRs. The design said one was needed, because two would mean reading both shapes. That was wrong: the page can send the new shape first, with the values its save was going to replace anyway, and change its own logic afterwards.

- 2027-01-02T15:05+11:00, plan: #1913 moved to #1925, because it is small and High. Its first review found that reading before the upload let the upload go by itself after access returned. `Introduced` there, and fixed before it merged. Any save that reads first needs the same check.

- 2027-01-02T15:05+11:00, task 1: the rule moved to `contracts/src/replaced-value.ts`, which knows nothing about settings. Behaviour is the same.

### For other forms that want this rule

Harder than planned:

- **Comparing is the easy part. What counts as one value is hard.** A supplier, No supplier and the new record it names have to be decided together. Most faults found here came from comparing one part with the wrong thing. Decide the units first, and compare each with what that unit was taken from.
- **When a permission ends.** It needs the draft it covers and the value from before it. Without the second, putting a draft back sends the old value over the newer one.
- **A change the value doesn't show yet**, such as a file still uploading. It has to count as an edit everywhere the value is compared, hence `pending`.
- **An edit made between the page's own calls.** Keep reads twice and then writes. Only a seeded test that puts events between those calls found those faults.
- **A lost reply.** Until it is answered, the saved value may be either one, so a put-back is an edit of its own.

What wouldn't suit every form:

- **Merging two edits of one record field by field.** It suits a record nobody else uses yet. A form whose fields depend on each other, such as a quantity and its unit, should treat them as one value.
- **Values instead of versions.** It is right where a saved value means the same whoever wrote it. It can't tell that something was approved, counted or sent in between. A form that must notice that needs the version as well.
- **Following newer values while open.** It suits a form that saves by itself. One with its own Save button may need to show what changed first.
- **Exact text.** A quantity that can be written as 1 or 1.0 needs its own `same`, used on both the page and the server.

## Review rounds

- 2027-01-02T14:09+11:00, round 1, `gpt-6.3-astra` on 235b05e9a: 3 blocking, 3 not. All fixed.
  - `Pre-existing`, blocking: a logo chosen in Keep's read replaced another client's under the same supplier name. A waiting logo is now a change to that field.
  - `Introduced`, blocking: when both clients first turned on a purchase order, its other two choices were merged as if nobody had made them. Each part is now compared as it was given.
  - `Pre-existing`, blocking: a logo uploaded while instructions were composed stayed unsaved. Both are now sent when composing ends.
  - `Introduced`: the server took a new record the settings start using without its base. It now refuses it, as it did for one they stop using.
  - The seeded test didn't follow the logo. It does now, with its own revision.
  - The design said an instruction retry gives its first answer. It gives the review as it is by then.
- Two of these and the seeded test's fault share one rule: compare each part of a setting with what that part came from, and give back only what was in conflict. `mergeSaved` and `mergedRecord` are the only places that merge. `afterSave` goes through them. `putBack`, `withLogo` and `afterChange` take whole settings, so the rule doesn't reach them.
- 2027-01-02T15:05+11:00: from the next round on, a fresh Claude Opus 5.6 reviews instead of `gpt-6.3-astra`.
