# Settings name what they replace

## Problem and intended outcome

Capture's batch settings can save over a change that another tab or client made, without the operator seeing it. Two known issues describe it:

- [#1676](https://github.com/MitchReyno/InvenTree-Importer/issues/1676): **Keep my edits** can save old custom instructions over newer ones.
- [#1694](https://github.com/MitchReyno/InvenTree-Importer/issues/1694): **Keep my edits** also restores old values of settings the operator never changed.

Building it also found [#1913](https://github.com/MitchReyno/InvenTree-Importer/issues/1913), a supplier logo refused for the wrong revision, which [#1925](https://github.com/MitchReyno/InvenTree-Importer/pull/1925) fixes alone, and [#1929](https://github.com/MitchReyno/InvenTree-Importer/issues/1929), a second logo dropped with a refused first one, which this change fixes.

After this change a save carries only what the operator changed. Each change names the value it replaces, and the server refuses it when that value is no longer saved.

## Change identity and linked items

- Canonical change name: `settings-name-what-they-replace`.
- Related changes: [load-inventory-details-on-demand](../load-inventory-details-on-demand/proposal.md) mentions the same panel and doesn’t change how it saves.
- An earlier attempt, [#1707](https://github.com/MitchReyno/InvenTree-Importer/pull/1707), was closed. It tried to work out on the page alone what was newest.

## Current behavior and evidence

- `batch_settings` (`contracts/src/capture-intent.ts`) is a complete state. The server writes each fact that differs from what is saved, so a field the page never refreshed undoes a newer value.
- The save's `expected_revision` is checked under the batch lock. **Keep my edits** (`keepEdits` in `BatchSettingsPanel.tsx`) then moves that revision to the newest one, and the same complete state goes again.
- It reads the batch, but custom instructions come with the operator review, which it doesn't read.
- Stock defaults in the same save already carry a `base`. The server refuses one that has changed since (`planStockDefaultsEdit`). Record edits and catalogue drafts do the same.

## Scope and non-goals

Included:

- The `batch_settings` edit, the instruction edit, and every page that sends one.
- **Keep my edits**, its effect on each setting, and when its permission ends.
- A supplier logo's upload: it goes during a conflict, Keep waits for it, and the operator can drop it.
- A conflict over the supplier, location or purchase order names each detail that **Keep my edits** would replace, because it takes the operator's whole version.
- A new client level. No migration, as nothing new is stored.

Not included:

- Showing which setting differs, apart from the supplier, location and purchase order, or choosing per setting. The banner's buttons stay.
- Saving both people's changes to one new supplier, location or purchase order edited at once ([#2002](https://github.com/MitchReyno/InvenTree-Importer/issues/2002)). The page says what would be replaced.
- Saving without the operator when two clients changed different settings. A conflict still waits for them.
- Stock defaults, which keep their own comparison and choices.
- Review and Records forms.

## Reuse and dependency assessment

| Option                                                | Goal fit and strengths                                                                                                | Limitations, risks and total adoption cost                                                        | Primary evidence and date checked            | Unknowns / proof of fit |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------- |
| The repository's `base` comparison                    | The server compares inside the write's transaction. Already used by stock defaults, record edits and catalogue drafts | Both sides of the contract change together                                                        | `contracts/src/capture-stock.ts`, 2027-01-02 | None                    |
| The page's own check (`replan.ts`, `useFieldEdit.ts`) | One comparison decides what is sent and what is checked, which the settings form follows too                          | It runs on the page before a resend, so a change after its read still needs the server            | `frontend/src/capture/`, 2027-01-02          | None                    |
| A version number for each setting                     | Notices a value that changed and changed back                                                                         | Title, location and each part of the intent have no version of their own, so it needs a migration | `capture/schema.ts`, 2027-01-02              | Backfill                |
| A merge library or CRDT                               | Merges concurrent edits by itself                                                                                     | It decides without the operator, which the spec forbids                                           | Not researched further                       | Not applicable          |

Compare values. A value that changed and changed back is what the operator saw, so replacing it loses nothing.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-batch-settings`

## Impact and dependencies

`contracts`, `intake-server` (`capture`, `operator-review`, the purchase order settings hook) and `frontend` (Capture settings, and the instruction forms in Processing and evidence groups). Client and server ship together, and the client level refuses a tab from before.

## Open decisions and assumptions

None. The operator keeps every choice they have today, and can also drop a logo that is stuck. **Keep my edits** waits while a logo uploads.
