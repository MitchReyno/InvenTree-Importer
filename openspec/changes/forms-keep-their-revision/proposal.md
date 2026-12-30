# Change proposal

## Problem and intended outcome

Agents and other clients change a batch while an operator works on it. A save on the batch page can then replace a value the operator never saw, be refused though nothing it touches changed, or be sent as a new command after a lost reply. Each form and button decides alone what it names, so each fix misses the next one.

After this change every edit names the batch it was made on, every command keeps its request until it is answered, and a form or command that does neither doesn't compile or fails lint.

## Change identity and linked items

- Canonical change name: `forms-keep-their-revision`.
- Planned fix for [#1676](https://github.com/MitchReyno/InvenTree-Importer/issues/1676), [#1694](https://github.com/MitchReyno/InvenTree-Importer/issues/1694), [#1307](https://github.com/MitchReyno/InvenTree-Importer/issues/1307), [#1317](https://github.com/MitchReyno/InvenTree-Importer/issues/1317), [#1696](https://github.com/MitchReyno/InvenTree-Importer/issues/1696), [#1558](https://github.com/MitchReyno/InvenTree-Importer/issues/1558), [#1695](https://github.com/MitchReyno/InvenTree-Importer/issues/1695) and [#1561](https://github.com/MitchReyno/InvenTree-Importer/issues/1561). All are Pre-existing.
- [#1686](https://github.com/MitchReyno/InvenTree-Importer/pull/1686) fixes #1527 and #1413 first. Its rule stays: a page takes a newer batch only while nothing on it is unsaved or unanswered.
- [#1674](https://github.com/MitchReyno/InvenTree-Importer/pull/1674) tried all of it, and more, in one pull request and is replaced by this plan. Its branch `fix/batch-page-read-order` stays until this change is delivered, as the source of a simulated server and sequence tests.
- `evidence-selection-lifetime` (#1675, #1678, #1679) applies the same rule to file selections in the media workspace.
- [`bi-081-split-processing-workspace-batch-and-app`](../bi-081-split-processing-workspace-batch-and-app/proposal.md) moves code in the same files. Whichever lands second takes the other in.

## Current behavior and evidence

| Seen                                                                            | Cause                                                                                   | Evidence                   |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------- |
| Old custom instructions replace another client's                                | The save queue moves to a revision whose instructions the field never showed            | #1676                      |
| "Keep my edits" restores old values of settings nobody changed here             | The save sends every setting as the form holds it                                       | #1694, from the code       |
| A correction is refused after any agent write, and typed again                  | It names the revision the page opened on, and nothing checks whether the change matters | #1307                      |
| An unchanged retry is refused as different                                      | The planned request is compared, with its random draft ID and revision                  | #1317                      |
| Moving a region, or marking it the same item, overrides another client's change | The choice is kept while the page takes a newer batch                                   | #1696, from the code       |
| A banner names another client after the operator's own save                     | Two reads are compared without knowing a save is unanswered                             | #1558, reproduced in #1674 |
| A second press after a lost reply is a new command                              | Three commands make a new key at each press                                             | #1695, from the code       |
| A new approval round is called unavailable                                      | The page reloads while the approval is sent                                             | #1561, reproduced in #1674 |

The three marked "from the code" are reproduced with a failing test before their fix is built. One that can't happen is closed with the evidence, and what only it needs is dropped.

## Scope and non-goals

In scope: what an edit or command sent from the batch page names, when it is sent again, and the two banners above.

Not in scope, each with its owner:

- [#1698](https://github.com/MitchReyno/InvenTree-Importer/issues/1698): saving on Processing reloads it and drops other typed input, and a draft holds the page on an older batch. It changes what every form there relies on a reload to clear. #1674 lost drafts that way in three rounds. It follows this change, which gives each form its own base first.
- [#1699](https://github.com/MitchReyno/InvenTree-Importer/issues/1699): a failed read of the review, its lots or a round isn't tried again. It is independent of forms, and adds reads.
- [#1477](https://github.com/MitchReyno/InvenTree-Importer/issues/1477): a failed InvenTree read offers only to discard edits. It is queued separately.
- File selections, moves and Undo in the media workspace, which `evidence-selection-lifetime` owns.
- Splitting `Batch.tsx`, `App.tsx` or `ProcessingWorkspace.tsx`.
- Server or contract changes. Every revision check the server makes today stays.

## Reuse and dependency assessment

| Option                                      | Goal fit and strengths                                                                                                                                                   | Limitations and cost                                                              | Evidence                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Extend what the page has (recommended)      | `Replan` already plans an answer again on the latest batch, `useFieldDraft` already holds the value a draft was made over, and `InstructionForm` already pins a revision | Each form must be moved to the shared rule                                        | `capture/types.ts`, `review/records/draft.tsx`, `operator/InstructionForm.tsx` |
| Check only the edited values, on the server | Closes the race without a second send                                                                                                                                    | A new contract for every edit kind, for a race the existing revision check covers | `lockCaptureForEdit` in `intake-server/src/capture/capture.service.ts`         |
| A form or sync library                      | Handles field state                                                                                                                                                      | None decides which batch revision an edit may name, which is the whole problem    | React Hook Form is already used where it fits                                  |

No external package is relevant: the rule is about this server's revisions.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `live-updates`: what an edit names, when it is sent again, how an unanswered command is repeated and when a change elsewhere is announced.
- `capture-batch-settings`: a settings save sends only what was changed, over the text shown.
- `review-records`: a record edit is sent again after an unrelated change.

## Impact and dependencies

Frontend only. #1686 lands first. No database, contract or configuration change.

## Open decisions and assumptions

- **Saving again is the choice.** When a value really changed elsewhere, the page names it, and a second save replaces it. No separate "Keep mine" button is added outside Records, which has one.
