# Search InvenTree's categories when one is needed

## Problem and intended outcome

A batch can use an InvenTree category only once it has read it, and nothing reads any into a new batch. So:

- every category picker starts empty, and the operator has to know a category's InvenTree ID (the interim step from PR #1474);
- Research's vocabulary lists no categories, so it proposes ones InvenTree already has as new.

This is known issue #1407 (High). Afterwards the operator searches InvenTree from any category picker, Research searches it before proposing a new category, and Review says when a new category wasn't checked.

## Change identity and linked items

- Canonical change name: `bi-087-search-inventree-categories`.
- Planned fix for #1407.
- Related changes, checked for overlap on 2026-12-27:
  - [`bi-043-import-parity-with-cli`](../2026-12-29-bi-043-import-parity-with-cli/) creates categories. Its lists under one parent block a name clash while a plan is prepared. They stay, as the last check before a write.
  - [`bi-072-notify-sessions-of-overrides`](../2026-12-29-bi-072-notify-sessions-of-overrides/) also edits stage packs: PR #1469 has merged, and its Research pack (its task 10) is still to come. Whichever merges second works its pack digests out again.
  - [`bi-079-split-session-tool-handlers`](../../bi-079-split-session-tool-handlers/) moves the tool handlers. The lookup gets its own module, so only the registry entry can conflict.
  - [`bi-085-write-to-inventree-1-7`](../2026-12-29-bi-085-write-to-inventree-1-7/) changes writes only. The category list and its search are the same in InvenTree 1.5.0 and 1.7.8.

## Current behavior and evidence

- A Part's category must be an observation in the batch (`requireReference`, `contracts/src/capture-catalogue.ts`). A batch holds at most 100 observations of every kind (`observe`, `intake-server/src/capture/capture.service.ts`).
- An observation keeps the record's name, not its path. InvenTree lets two categories share a name under different parents (`category_create_same_name_other_parent.json`).
- Every category the batch holds is in each Research brief (`processing/vocabulary.ts`), which has a hard size limit.
- `read_vocabulary` searches the batch's observations only (`agents/tools/stage-reads.service.ts`).
- The location and supplier pickers already search InvenTree through `capture/catalogue.ts` and `useCatalogue`, then read the chosen record into the batch.
- The session worker, which serves the agents' tools, has no InvenTree credential. The web process holds the only target-bound reader, and runs Match's searches for that reason.
- InvenTree's category list searches name, description and path. Every word must appear in one of them, in any case. With no `parent`, it covers the whole tree (`CategoryList` and `CategoryFilter`, `part/api.py`, read at tags 1.5.0 and 1.7.8 on 2026-12-27). Paths are at most 250 characters (`constructPathString`, `InvenTree/helpers.py`).

## Scope and non-goals

Mitch decided these on 2026-12-27 (the last comment on #1407):

1. Search InvenTree when needed, for the pickers and for `read_vocabulary`. The tree isn't loaded into the batch.
2. A Research session may cause live, read-only InvenTree searches through the intake server.
3. If InvenTree can't be reached, Research carries on and its category is marked unchecked.
4. Categories only, not parameter templates or companies.

Included: the six places a category is picked, the path beside a category's name, Research's search and its instructions, and the mark in Review and Processing.

Not included: any write to InvenTree; a category browser; searching for templates or companies; checking again a category Research proposed earlier.

## Reuse and dependency assessment

No package is relevant: this extends the app's own InvenTree reads.

| Option                                                                     | Goal fit and strengths                                                                     | Limitations and cost                                                                             | Evidence (2026-12-27)                                            | Unknowns |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- | -------- |
| **Extend the catalogue search to categories; the web process serves both** | Same bounds, ranking and failure wording as locations; the credential stays in one process | The worker must ask the web process and wait                                                     | `capture/catalogue.ts`, `processing/match/sweep.service.ts`      | None     |
| Give the session worker its own reader                                     | No exchange between processes                                                              | A second holder of the InvenTree token, and a saved token replaced in Settings wouldn't reach it | `inventory/credential-store.ts` claims its store for one process | None     |
| Read the whole tree into each batch                                        | Pickers and Research work unchanged                                                        | Rejected by Mitch: breaks the 100-observation limit and fills the brief                          | #1407                                                            | None     |

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-reference-selection`: category pickers search InvenTree.
- `capture-records`: a category observation keeps its path.
- `inventory-target-protection`: the bounded category list read.
- `processing-agent-sessions`: Research looks categories up in InvenTree.
- `review-records`: a proposed new category says when it wasn't checked, or when its name is taken.

## Impact and dependencies

- `contracts`: the catalogue model gains `category`; an observation and a brief's vocabulary entry gain an optional path and kind; `read_vocabulary` gains an argument and a result; a retained proposal gains an optional mark.
- `intake-server`: one list read, two migrations, a lookup exchange between the worker and the web process, Research's packs and guides.
- `frontend`: one category picker in six places.

No external prerequisite.

## Open decisions and assumptions

None open. The [design](design.md) records the defaults chosen.
