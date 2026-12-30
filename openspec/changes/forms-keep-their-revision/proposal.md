# Change proposal

## Problem and intended outcome

Agents change a batch while an operator works on it. The batch page then has to choose between showing the new batch and protecting what the operator typed, and today each screen chooses on its own. The result is lost input, corrections that must be typed again, banners that blame another client for the operator's own save, and pages that stay behind.

After this change the page shows one batch, the newest it has read, and each form keeps the revision it was opened on. Nothing but the operator drops what the operator typed.

## Change identity and linked items

- Canonical change name: `forms-keep-their-revision`.
- Planned fix for [#1695](https://github.com/MitchReyno/InvenTree-Importer/issues/1695), [#1696](https://github.com/MitchReyno/InvenTree-Importer/issues/1696), [#1694](https://github.com/MitchReyno/InvenTree-Importer/issues/1694), [#1676](https://github.com/MitchReyno/InvenTree-Importer/issues/1676), [#1307](https://github.com/MitchReyno/InvenTree-Importer/issues/1307), [#1317](https://github.com/MitchReyno/InvenTree-Importer/issues/1317), [#1558](https://github.com/MitchReyno/InvenTree-Importer/issues/1558) and [#1561](https://github.com/MitchReyno/InvenTree-Importer/issues/1561). All are Pre-existing.
- [#1686](https://github.com/MitchReyno/InvenTree-Importer/pull/1686) fixes #1527 and #1413 first, with limits this change lifts.
- [#1674](https://github.com/MitchReyno/InvenTree-Importer/pull/1674) tried all of it in one pull request and is replaced by this plan. Its branch `fix/batch-page-read-order` stays until this change is delivered, as a source for the simulated server, the sequence tests and the table of what a remount used to reset.
- `evidence-selection-lifetime` (#1675, #1678, #1679) applies the same rule to file selections in the media workspace. Those are not part of this change.
- [`bi-081-split-processing-workspace-batch-and-app`](../bi-081-split-processing-workspace-batch-and-app/proposal.md) moves code in the same files. Whichever lands second rebases.

## Current behavior and evidence

`Batch.tsx` holds one **accepted** batch. It is both what the page shows and what every edit names. So the page can only take a newer batch by changing the revision under an open form, or by remounting the form.

| Seen                                                                                       | Cause                                                                             | Evidence                            |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------- |
| A draft on Processing keeps the whole page on an older batch                               | A draft names the accepted revision, so it can't move                             | #1686's stated limit                |
| A save, an answer or a late reply on Processing closes a drawer or drops other typed input | Each one remounts the page                                                        | #1674 rounds 2 and 3                |
| A correction is refused after any agent write, and typed again                             | It names the revision the page opened on, and nothing checks whether that matters | #1307                               |
| An unchanged retry is refused as different                                                 | The planned request is compared, with its random draft ID and revision            | #1317                               |
| A banner names another client after the operator's own save                                | Two reads are compared without knowing a save is unanswered                       | #1558, reproduced in #1674          |
| A new approval round is called unavailable                                                 | The page remounts while the approval is sent                                      | #1561, reproduced in #1674          |
| Old custom instructions replace another client's                                           | The save queue moves to a revision whose instructions the field never showed      | #1676                               |
| "Keep my edits" restores old values of settings nobody changed here                        | The save sends every setting as the form holds it                                 | #1694, found in this plan's review  |
| A second press after a lost reply is a new command                                         | Three commands make a new key at each press                                       | #1695, found in this plan's review  |
| Moving a region undoes another client's move                                               | The destination is kept, but not the lot the region was in                        | #1696, found in this plan's review  |
| A correction begun while "Discard local edits and load saved values" loads is dropped      | The discard applies when the read lands, to whatever is typed by then             | #1674 round 3, reproduced on `main` |
| A failed read of the operator review, the lots to review or the round stays failed         | Only the Capture read has a retry                                                 | #1674 rounds 1 and 2                |

## Scope and non-goals

In scope: every form and command on the batch page that names a batch revision, how the page takes a newer batch, its banners and its failed reads.

Not in scope:

- File selections, moves and Undo in the media workspace, which `evidence-selection-lifetime` owns.
- Splitting `Batch.tsx`, `App.tsx` or `ProcessingWorkspace.tsx`.
- Server or contract changes. Every revision check the server makes today stays.
- Settings pages outside a batch.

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

- `live-updates`: what the page shows, what a form's save names, what is announced and what is read again.
- `capture-batch-settings`: a settings save sends only what was changed, over the text shown.
- `review-records`: a record edit is sent again after an unrelated change.

## Impact and dependencies

Frontend only. #1686 lands first. No database, contract or configuration change.

## Open decisions and assumptions

- **Changes keeps its round.** Changes shows the round that is open and says when the batch moves on under it. This is the one place where the batch on screen isn't what the operator acts on.
- **A saved correction leaves Examine's editor open**, because nothing remounts it. Several readings of one photo are often corrected together.
