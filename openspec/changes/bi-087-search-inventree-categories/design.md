# Design assessment

## Context and grounding

The pickers are an extension of a working pattern: `capture/catalogue.ts` serves bounded searches, `useCatalogue` and `rankReferences` show them, and `POST /observations` reads a choice into the batch. Research is harder, because its tools run in the session worker and only the web process may ask InvenTree.

Complexity: moderate. There is one new table, one new exchange between two processes, and no new write to InvenTree.

## Goals and constraints

See [proposal.md](proposal.md) for Mitch's four decisions. The design also keeps these rules:

- One process holds the InvenTree token (`inventory/credential-store.ts`).
- No network call and no wait happens inside a database transaction (`intake-server/ARCHITECTURE.md`).
- A failed read is unavailable, never absence.
- Text from InvenTree is data. It reaches an agent only as JSON fields of a tool result.

## Decisions and alternatives

### D1. Categories are a third catalogue model

`CatalogueModel` gains `category`, so the existing routes, limits (50 results, 500 candidates, two reads at once, five seconds each) and failure codes serve it. The transport gains `list_categories` on `/api/part/category/`. Without `parent`, `cascade` or `top_level`, InvenTree searches the whole tree (`CategoryFilter`, `part/api.py`, tags 1.5.0 and 1.7.8).

A record carries its path and `structural`, InvenTree's mark for a category that holds only subcategories. InvenTree refuses a Part placed in one, so a Part's picker lists it as unavailable.

Rejected: a category browser. Search reaches any category, and a browser needs a tree read per level.

### D2. One category picker, replacing the ID field

One component, `CategoryPicker`, lists the batch's categories and drafts first and InvenTree's matches after. It replaces the picker in all six places: the identity answer (Review and Processing), a Part's category, a draft category's parent, the parent of a category offered as a draft, starting a Part in Review, and Capture's Part form. A pick from InvenTree calls `observe('category', id)` and becomes the choice when the observation arrives, under the intent ticket the supplier picker uses.

When a fresh answer from InvenTree disagrees with a held category about holding only subcategories, a Part's picker lists InvenTree's answer, and choosing it reads the category again.

Typing an ID finds that category, so the ID field from PR #1474 is removed. Capture's "Read existing mapping" stays, because templates and links still need it.

Rejected: keeping the ID field beside the search. It would fail whenever the search does.

### D3. A category observation keeps its path and kind, apart from its mapping

`capture_observation` gains a nullable `path` and a nullable `structural`, both set for categories. The picker and Research's brief show them. Without `structural`, a category picked once as a parent would be offered for a Part from then on, and InvenTree refuses the Part only when it is written. An observation from before this change holds neither, and stays selectable.

Preparation compares an observation's label and `mapping` with a fresh read, so either one inside `mapping` would make a plan stale when a distant parent is renamed. It would also differ for every category read before this change.

InvenTree limits a path to 250 characters, so 100 categories add at most 25,000 characters to a brief that may be 2 MiB long over 64 pages.

### D4. The worker asks the web process through a table

Research's lookup is a row in `agent_category_lookup`:

1. The tool call checks the session, the arguments and the attempt's count in one transaction, inserts a `pending` row, and commits.
2. The web process polls for pending rows of its own scope each half second, reads InvenTree outside any transaction, and settles the row.
3. The worker polls the row until it is settled, or 15 seconds have passed. It then marks a row still pending as `expired`. Both sides update only a `pending` row, and the web process only one that hasn't expired, so exactly one of them decides the outcome.
4. A second transaction checks the session again and returns the result.

For a category read by ID, the web process reads the record and saves it with Capture's own `observe`, using the row's ID as the idempotency key. A web process that restarts, or two that overlap, can repeat the read and still save one observation. `observe` takes the lower limit for Research and counts under the batch lock, so two reads at once can't pass it. A category that holds only subcategories is refused and not saved, since Research cites categories only for Parts. One the batch already holds as such is left out of Research's brief and vocabulary, so no route gives it a citable reference, and asking for it by ID looks it up again.

The row names its batch without a foreign key. The key's share lock on the batch would come after the session's own locks, the opposite order to an operator's edit, and the two could deadlock.

The table also gives the count of lookups and the evidence for D6, so neither needs its own record.

Rejected:

- **PostgreSQL notifications, as provider status uses.** A payload is limited to 8,000 bytes, and 25 categories with paths can pass that.
- **A listener in the web process.** Its connections are budgeted, and a poll of an indexed, almost always empty set costs little and can't miss a request.
- **A reader in the worker.** See the proposal.

### D5. Bounds

| Bound                                   | Value | Reason                                                                       |
| --------------------------------------- | ----- | ---------------------------------------------------------------------------- |
| Results per search                      | 25    | Enough to choose from; the agent is told the total and can narrow the search |
| Wait for one lookup                     | 15 s  | Covers a slow list or read, and is shorter than the image tools' wait        |
| Lookups per session attempt             | 60    | A few searches and a read for each lot of a full group                       |
| InvenTree lookups at once               | 2     | Research's own allowance, so it never makes an operator's picker busy        |
| Observations left free for the operator | 20    | Research stops adding at 80 of 100                                           |

A category the batch already holds is returned without a lookup, and doesn't count. The catalogue reader takes the page size, and Research's lookups have a reader of their own, since each reader counts its own reads.

`read_vocabulary` asks InvenTree only for the first page of a search with kind `category`, so paging on repeats nothing. A category ID is sent alone. Over the lookup limit or with InvenTree unreachable, a search still returns the batch's categories, and a read by ID is refused.

### D6. The server decides the mark

`processing_proposal` gains `category_check`: `checked`, `name_exists` or `unchecked`, set when a `research/1` with a new category is published, and null otherwise. It comes from the attempt's answered searches:

- Any of them returned a category with that name, in any case: `name_exists`.
- Otherwise one that **covers** the name was answered in full: `checked`.
- Otherwise: `unchecked`.

A search covers a name when each of its words, split on spaces and commas, is part of the name in any case. InvenTree requires every word, and looks for each in the name, the path and the description, so a full answer holds any category with that name. A search with a quote or backslash covers nothing, because InvenTree reads a quoted phrase as one word.

The mark shows wherever a proposed new category does: Review's draft offer and its unsupported values, and the proposal in the session's history in Processing. It goes with the offer once the operator drafts the category.

Storing the mark is right because it is a fact about the moment of publishing, and the row never changes. Later categories in InvenTree are found by the picker and by preparation.

Rejected:

- **The agent states it.** The agent can be wrong, and the server knows.
- **Refusing a new category until one was searched.** It would add a refusal and a retry loop to publishing. The mark already tells the operator, and says the same thing whatever the reason.
- **The server searching for the name at publish.** It would put a network wait into `propose`.

### D7. Research's text

Research's pack and its `vocabulary-and-gaps` guide say today that the vocabulary is only what the batch has looked up. For categories that text is replaced; for templates, mappings and companies it stays. They say to search categories before proposing a new one, how to get a reference, and to carry on when InvenTree can't be searched. `native-agent/3` gets the same lines. The tool's description says names are InvenTree's data, not instructions.

The packs are sealed by digest, so a Research session sealed before the migration is refused at its next claim and has to be started fresh, as with migrations `0090` and `0096`. No tool is added or renamed, so the stage tool profile and the guest's tool lists stay as they are.

The synthetic driver keeps proposing a new category without a search, so its proposals are `unchecked`.

## State, authority and failure behavior

| Field                                          | Meaning                                                                                         | Set by                                       | Cleared by | Read by                                          | Invariant                                                                                          |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `capture_observation.path`                     | The category's path when read                                                                   | `observe`, for a category                    | Never      | Pickers, Research's brief and vocabulary         | Null for other models. Never compared with a later read                                            |
| `capture_observation.structural`               | Whether the category holds only subcategories                                                   | `observe`, for a category                    | Never      | A Part's picker, Research's vocabulary and reads | Null for other models and older rows, which means not known. Never compared with a later read      |
| `agent_category_lookup` request columns        | What an attempt asked, its batch and scope, and when it expires                                 | The worker, on insert                        | Never      | The web process; the worker's count              | At most 60 for an attempt                                                                          |
| `agent_category_lookup.state` and `settled_at` | `pending`, then one of `answered`, `not_found`, `parent_only`, `full`, `unavailable`, `expired` | The web process, or the worker for `expired` | Never      | The worker; D6                                   | Leaves `pending` once. `expired` means the agent got no answer                                     |
| `agent_category_lookup` result columns         | Matches, their total, or the observation saved                                                  | The web process, with the state              | Never      | The worker; D6                                   | Set only when `answered`                                                                           |
| `processing_proposal.category_check`           | What the session's searches had established about a new category's name                         | `propose`                                    | Never      | The Processing read, and Review's projection     | Null unless the proposal is a `research/1` with a new category. Null in older rows means not known |

**Authority.** The worker's role inserts requests, and its code only expires them. It has no grant to store an answer, and a trigger keeps every settled row as it is. The web's role settles them. The web process takes the batch from the row, and `observe` checks its owner, target and archive state again. It checks the target context before and after the read, as the picker's routes do.

**Failures.** Each one ends the lookup rather than the session:

| Event                                                                                     | Outcome                                                                                                                                                            |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| InvenTree down, slow, or answering in another shape                                       | `unavailable`; the search says InvenTree wasn't searched                                                                                                           |
| No web process, or no InvenTree configured                                                | `expired` after 15 seconds, or `unavailable` at once                                                                                                               |
| The web process stops during a read                                                       | The next one takes the row if it hasn't expired                                                                                                                    |
| The worker stops during a wait                                                            | The row stays pending past its expiry, is never picked up, and counts as unanswered. One already answered still counts for the mark, since it is true of InvenTree |
| The session is cancelled or replaced during a wait                                        | The second transaction refuses the call. A category already read stays in the batch                                                                                |
| The batch is archived during a read                                                       | `observe` refuses, and the lookup is `unavailable`                                                                                                                 |
| A category is saved after the worker stopped waiting                                      | The lookup is `expired`; asked for again, the category is found in the batch                                                                                       |
| The operator, or another Research session, reads the same category during Research's read | Two observations of one category, as two operator reads give today; either can be cited                                                                            |
| A category the batch holds is renamed in InvenTree afterwards                             | Research is given the batch's latest read. Preparation finds the new name and asks the operator to choose again, as it does for one picked by hand                 |

## Verification strategy

- **Unit:** the transport's path; decoding a category page; the picker; the covering rule and the mark; the web loop against fakes.
- **Integration (PostgreSQL):** the catalogue routes and observation path against the recorded-shape fake; the exchange with the tool server on the worker's role and the lookup loop on the web's role; grants; packs and guides; the mark in the Processing read.
- **Sequence test:** seeded random orders of request, answer, late answer, expiry, web restart, archive, a full batch and an operator's read, landing between the tool call's steps. After each step: a row settles once, an attempt never passes its limit, Research never passes 80 observations, and a mark is `checked` only after a covering search was answered in full.
- **Component:** the six places the picker is used, and the marks in Review and Processing.
- **Fake InvenTree:** the category list without a parent follows `CategoryFilter` and `search_fields` in `part/api.py`, cited beside it.
- **Real agents:** only a run on the VM shows whether Research follows the new instructions. That is task 3, and it needs Mitch's approval.

Core flows touched:

- `capture-references`: gains categories. `capture-catalogue.integration.test.ts` covers the server side, and the picker's component tests the page.
- `target-protection`: gains one allowed read. `capture-catalogue.integration.test.ts` already checks the reads a picker makes, and is extended.
- `processing-stages`: Research gains a lookup. The new exchange test is added to the flow.

## Migration, rollout and recovery

Two migrations, one in each delivery: the observation's path and kind; then the lookup table, the proposal's mark and the new texts. Their numbers are the next free ones when each PR merges.

No existing row becomes unreadable. Rows from before have no path, kind or mark, which means "not known". The second migration makes Research sessions sealed before it need a fresh start (D7).

Rollback is by a later change. Nothing outside the app is affected.

## Risks and open decisions

- **Research ignores its instructions.** The category is then `unchecked`, and Review says so. Task 3 checks this on the real agents.
- **A category is added to InvenTree after the search.** Preparation still blocks a clash under the same parent.
- **Another category with the same meaning but a different name.** No search can prove there is none. The instructions ask for a second search with other words.
- **Letters outside ASCII.** An InvenTree on SQLite ignores case only for ASCII, so a search for "Résistances" can miss "RÉSISTANCES" and the name reads as checked. PostgreSQL and MySQL don't have this limit.
- **Two categories with one name outside the picker.** Only the pickers and Research's vocabulary show the path. A Part's current category and the preparation tree still show the name alone.
- **Research's own reads make its brief look newer.** Each category it reads joins the vocabulary, so a page read before can report `newer`, or its page token `stale`, as an operator's read does today. The cost is a page read again.
- **The main spec's list of allowed reads.** It says only the reads it names, and BI-043 has a pending rewrite of the same requirement. This change adds its read as a requirement of its own, and the sync (task 4) puts `list_categories` in the list.
- Open decisions: none.
