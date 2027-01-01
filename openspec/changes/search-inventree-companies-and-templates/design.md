# Design assessment

## Context and grounding

This extends a working pattern to two more kinds of record. `capture/catalogue.ts` serves bounded searches, `useCatalogue` and `useReferenceMatches` show them, and `observe` reads a choice into the batch. Complexity: small to moderate. There is no stored state, no migration and no write to InvenTree.

## Goals and constraints

See [proposal.md](proposal.md). These rules stay true:

- Enter picks the highlighted option and nothing else.
- A failed or slow search says so, and the batch's own records stay choosable.
- A late answer to an older search never replaces a newer one.

## Decisions and alternatives

### D1. Manufacturers and templates are two more catalogue models

| Model                | Path                       | Fixed filters                         | By ID, found when                           |
| -------------------- | -------------------------- | ------------------------------------- | ------------------------------------------- |
| `manufacturer`       | `/api/company/`            | `is_manufacturer=true`                | It is a manufacturer                        |
| `parameter_template` | `/api/parameter/template/` | `enabled=true`, `for_model=part.part` | It is enabled, and for Parts or every model |

The existing routes, limits and failure codes serve both. The server checks each row against the same rule as the filter: in a list, a row that fails it makes the answer invalid, and by ID it is `not_found`, as a supplier is today.

A manufacturer record has the fields of a supplier record. A template record carries its units, which tell apart templates with similar names.

Rejected: one `company` model with a role. The role is a filter on InvenTree's side, and the route names a model, not a filter.

### D2. One record picker beside the category picker

`RecordPicker` chooses a manufacturer, supplier or template. It lists the batch's own first and InvenTree's after, under "In InvenTree".

`CategoryPicker` and `RecordPicker` are both thin over `CataloguePicker`, which holds what they share: the search, the read into the batch, the intent ticket, the "Reading…" status, the lock on the form's save, and the message when the read fails.

One rule covers every form while a choice is being read. Only the picker itself and free text stay live. A control that saves, resets the draft, or sets something the choice would replace is disabled until the read ends.

A control that closes the form, or discards it whole, stays live: the picker goes with it, and its read is dropped.

A record picked from InvenTree is always read again, and refused if it no longer fits. That is the promise. What is listed can be out of date, because the loaded list, the search, the exact ID and the batch's own reads have no common time order. Three cases are still removed from the list:

- An exact ID answered `not_found` removes that record, the batch's own copy included.
- A pick that is refused drops the loaded list, so the picker loads it again.
- Among the batch's own, the latest read decides, so a company that has lost the role is not offered from an older read.

The one already chosen stays shown. Picking the batch's own stale copy reads nothing, as on every picker. Preparation reads each record a new Part names again and compares its role or mapping (`observePreparation`), and apply checks it once more before creating the Part (`cataloguePreconditions`).

Rejected: giving every answer a time and letting the newest win, which would compare the server's clock with the browser's.

A pick is made over what its form showed, so on Records the batch shown stays as it is while a record is being read. `Batch` sends every read, so it holds the page there, once for all forms (`useRecordReads`, `useHeldBatch`). Only records read since are added to what is shown.

| While a record is being read               | What happens                                                                                                                                   |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| A newer batch arrives in the background    | It waits. Only the newest is kept, and it is shown when the read ends                                                                          |
| The operator presses "Load current values" | It loads, then waits. The button says it is loading and the notice says it waits for the record                                                |
| The operator saves something else          | The save is sent at once and its button stays busy. Its result is shown when the read ends, so the operator never sees their change go missing |
| Reads overlap                              | The page is held until the last one ends. The newest pick is shown as soon as its own read ends                                                |
| The operator picks what the form shows     | That is no change, and the pending pick is dropped                                                                                             |

The hold ends when the read succeeds or fails, when it has run for 30 seconds (it then counts as failed), and when the operator leaves Records or the batch. Nothing about it is stored.

| State                    | Meaning                            | Set by                  | Cleared by                                   | Read by                           | Invariant                                            |
| ------------------------ | ---------------------------------- | ----------------------- | -------------------------------------------- | --------------------------------- | ---------------------------------------------------- |
| `running`, `reading`     | How many reads are out, and if any | Each read starting      | Each read ending, after its picker has acted | The hold, the reload notice       | Above zero only while a read within its limit is out |
| `waiting`                | Saves and reloads to finish        | `ended()` during a hold | The last read ending, or leaving Records     | `release`                         | Empty whenever the page isn't held                   |
| `kept` in `useHeldBatch` | The batch as the hold began        | The hold beginning      | The hold ending                              | `batch`, what every form is given | Changes only by gaining records read since           |

Capture needs no hold: a pick there fills a new Part or its own setting, and its settings save themselves.

Rejected: each form remembering what it showed at the pick. Every form had to do it, and a form that compared with the remembered value could drop a later choice.

A read also counts as unsaved, so leaving the record asks first. A read the operator has moved past reports nothing, not even a failure.

The form's own message and the search's are both shown, never one in place of the other.

Rejected: putting companies and templates into `CategoryPicker`, whose parent-only and path rules don't apply to them.

### D3. Ranked as categories are

`matchingGroups` ranks the options, unchanged but moved to `records/catalogue-options.ts` beside the option type both pickers use. It takes names, an optional path and an ID, and a company or template gives it a name and an ID. Its rules and its known tie (#1516) are left as they are.

Labels stay as each picker shows them today, so a read company is `Name (#ID)`.

### D4. What counts as held

InvenTree's answer is left out of "In InvenTree" when the batch already lists that record. The batch lists a company only in a role it had when it was read, and a template only if it was enabled and for Parts. One that has gained the role since is therefore offered from InvenTree, and choosing it reads it again.

The form checks the new observation against the same rule, because the list can be older than the read. If it no longer fits, the earlier choice is kept and the picker says why.

## State, authority and failure behavior

Nothing is stored beyond the observation `observe` already saves. The server reads with the web process's credential, and the browser never talks to InvenTree.

| Event                                               | Outcome                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| InvenTree down, slow, or answering in another shape | The records already loaded stay choosable, and the picker says InvenTree can't be searched |
| The chosen record can't be read                     | The earlier choice is kept, and the picker says so                                         |
| Another choice is made during a read                | The later choice stands                                                                    |
| A form is saved during a read                       | Its save is disabled until the read ends                                                   |
| A page from before the server was updated           | It asks only for the models it knows, which are still served                               |

## Verification strategy

- **Unit:** the two list paths and their refusals; decoding a page and a record of each kind, and each malformed or unfit row; the options, held and not.
- **Integration (PostgreSQL):** the catalogue routes for both models against the fake, whose rows and filters cite InvenTree's source and recorded answers.
- **Component:** each of the nine pickers finds and chooses a record in a batch that holds none; a failed search, a failed read, a read overtaken by a later choice, and a save held during a read.
- **Browser:** by keyboard in a headless browser against the mock, in an isolated setup.

Core flows touched:

- `capture-references`: gains two kinds of record. `capture-catalogue.integration.test.ts` covers the server, and the pickers' component tests the page.
- `target-protection`: gains two allowed reads. `capture-catalogue.integration.test.ts` checks the reads a picker makes, and is extended.

## Migration, rollout and recovery

None needed. Reverting the change removes it whole.

## Risks and open decisions

- **The mapping picker stays empty in a new batch.** A template chosen from InvenTree still needs a category parameter mapping, which has to be read by its ID. That is #1849.
- **A batch can fill.** Each choice adds an observation, up to the limit of 100. The read then fails, and the picker says so.
- **Two companies with one name.** Both are listed with their IDs.
- Open decisions: none.
