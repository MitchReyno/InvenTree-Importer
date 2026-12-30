# Design assessment

## Context and grounding

[proposal.md](proposal.md#current-behavior-and-evidence) lists the queries and where they are. Complexity: low in state (one append-only table), moderate in the queries, because each has small differences that must survive.

## Goals and constraints

- One definition of a proposal's links, used by the publish checks and by every query.
- Every current, stale and provisional answer stays as it is, and so does every notice.
- A later change adds a source kind in one place.

## Decisions and alternatives

### One row per link, with how the proposal names it

`processing_proposal_link` has one row for each thing a proposal names. `relation` says how:

- `relied`: listed in `relies_on.sources`.
- `cited`: in the proposal's own sources or a value's, as `proposalCitations` gives them, a datasheet's retained file included.
- `marked`: an observation one of Examine's markings reads.

One source can have a row for each. A query names the relations it asks about, so today's differences stay visible instead of being hidden in a JSON path. Rejected: one row per source without `relation`. It would make an observation leaving a lot reach proposals that only cite it, which is a behavior change.

Examine's candidates and facts name their sources by id only, each of which publish requires in `relies_on.sources` (`refuseUnreliedReferences`). Those links are `relied`, not `cited`. Today's JSON path finds them in both places, which gives the same answer, because every query that reads citations also reads what is relied on.

### Web pages are not linked

A web page is a citation with no row in the database, and nothing here can make it stale. Rejected: a text key for every kind, which would lose the type of the other ids for a row nobody reads.

### The table is filled where the proposal is inserted

`proposalLinks(proposal)` in `provenance.ts` builds the rows from `relies_on.sources`, `proposalCitations` and the markings. `addProposal` takes the typed proposal and writes the proposal and its links together, so no caller can write one without the other. A source named in several places, such as one note behind several values, gives one link for each relation. Rejected: a separate call in `handlers.service.ts`, which the next publish path could forget.

### One walk in each direction

`proposal-links.repository.ts` owns two SQL fragments:

- `restsOnSql(seed)`: the proposals each seed rests on, itself included, at any depth.
- `builtOnSql(seed, { throughStale })`: the proposals resting on the seeds, at any depth. `throughStale` keeps the one real difference between today's walks. It has no default, so each caller decides.

Both use `UNION`, so a cycle ends. Only `relied` links to a proposal are followed, as now.

`cascadeAll` keeps going one level at a time, because it tells each level's sessions in order. It reads its level from the table. `selectProposalsOnFields` drops its own extra level: `supersede`, which every caller passes the rows to, already reaches it through `cascadeAll`. The `stale` list `fieldsSuperseded` returns then holds only the direct proposals. No caller outside tests reads it.

### "Not stale" is written once

About twenty queries repeat the same `NOT EXISTS` on `processing_proposal_stale`. The ones this change edits use one fragment, `notStaleSql(alias)`. The rest are left, so the diff stays about links.

[#1218](https://github.com/MitchReyno/InvenTree-Importer/issues/1218) also suggests one named "in force" check. `proposalCurrentnessFacts` is that check for reads: it joins the stale row, the broken basis and the moved outcome. `notCurrent` deliberately leaves the outcome out, since the Match gate asks that separately. They stay two functions, now over the same walk.

## State, authority and failure behavior

| Field         | Meaning                                                                                        | Set by        | Cleared by                         | Read by                                                                           | Invariant                                                   |
| ------------- | ---------------------------------------------------------------------------------------------- | ------------- | ---------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `proposal_id` | The proposal that names the source                                                             | `addProposal` | Never; removed only with the batch | Every link query                                                                  | Its proposal exists                                         |
| `relation`    | `relied`, `cited` or `marked`                                                                  | `addProposal` | Never                              | Each query names the ones it asks about                                           | Matches where the sealed value names it                     |
| `kind`        | `evidence_observation`, `media_version`, `note`, `inbox_item`, `proposal` or `observation_set` | `addProposal` | Never                              | Every link query                                                                  | One of the source kinds in the contract, web pages excepted |
| `source_id`   | The id the source names; for an observation set, its lot                                       | `addProposal` | Never                              | Every link query                                                                  | As in the sealed value                                      |
| `version`     | The observation set's version; null for other kinds                                            | `addProposal` | Never                              | The broken-basis check, `selectStableLotIdentity` and `selectProposalsOnPastSets` | Set exactly when `kind` is `observation_set`                |

The links are a projection of an immutable value, as `relies_on` already is, so they can't go stale. `proposal_id` is `REFERENCES processing_proposal(id) ON DELETE RESTRICT`; `pnpm dev:wipe-batches` finds the tables to clear by their foreign keys, so without it the links would be left behind. The table is append-only, with the same trigger as `processing_identity_basis`. Unique on all five columns, with nulls equal. A second index on `(kind, source_id)` serves "what names this?".

`source_id` has no foreign key, because it points at a different table for each kind. Publish checks already refuse a source that doesn't exist.

Roles that may insert a proposal may insert its links, and roles that may read proposals may read them.

The insert is in the publish transaction. If it fails, the proposal isn't published.

## Verification strategy

- **Unit:** `proposalLinks` for each proposal schema. The fixture names a different id in every place a source can appear, except that an Examine value repeats the `relies_on` entry it names, and the test asserts the exact rows, so a missing link or a wrong relation shows. One more case names the same id as relied on, cited twice and marked.
- **No place is forgotten:** a test lists every place a source can appear from the proposal contract's own schema, and fails if a fixture leaves one empty. Without it, a new field that no fixture fills would lose its links unnoticed, which today's JSON path would have found.
- **Agreement with today's SQL (PR-A only):** an integration test publishes the same fixtures and compares the rows, markings included, with what the existing SQL finds in the sealed value. PR-B removes it with that SQL.
- **Same answers (PR-B):** the existing integration tests of the moved queries pass unchanged. Before a query moves, any of these it lacks is added and passes on the old SQL first: a cycle, a chain of three, a stale proposal in the middle, a source only cited, and a source only marked. Unit fakes that recognise a query by its SQL text change only that text, never their replies or assertions.

Core flows touched: `processing-rework`, `processing-examine`, `processing-stages` and `capture-remove-restore` run these queries. Their behavior doesn't change, so their registered flow tests are the evidence, and CI runs them.

## Migration, rollout and recovery

PR-A's migration creates the table and refuses to run while `processing_proposal` has rows, naming `pnpm dev:wipe-batches --write --yes`. PR-B needs no migration.

Between the two merges the table is written and not read, so PR-B can be reverted alone. Applied migrations are never edited; reverting PR-A needs a new one.

## Risks and open decisions

- **Existing tests hold proposals the migration refuses.** `earlier-inputs-migration.integration.test.ts` migrates a database with a proposal to the latest version. PR-A stops it at its own migration, as `dead-state-migration.integration.test.ts` does.
- **Four fixtures insert a proposal with SQL**, so it has no links. `tests/support/research-datasheet.ts` holds a real proposal and moves to the shared insert. `tests/support/job-rows.ts` seeds schemas older than the table, and the values in `agents/schema.integration.test.ts` and `records/fills.service.integration.test.ts` name no source. Those three stay as they are.
- **`revalidate-stale-lots-in-session` PR-C replaces a caller of `failingSql`.** Whichever merges second rebases onto the other. Each PR starts from the latest `main`, and PR-B lists the queries again before moving them.
- **`bi-072-notify-sessions-of-overrides` has recorded its live run** (#1565), so the wipe for PR-A doesn't wait for it.
