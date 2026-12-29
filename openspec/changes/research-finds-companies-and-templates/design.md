# Design assessment

## Context and grounding

BI-087 built an exchange between the session worker, which holds no InvenTree credential, and the web process, which does ([its design, D4 and D5](../archive/2026-12-28-bi-087-search-inventree-categories/design.md)). This change lets that exchange carry more kinds. Complexity: moderate, with no new process, table or write.

## Goals and constraints

See [proposal.md](proposal.md). BI-087's rules stay: only the web process reads InvenTree, no transaction is open during a wait, a failed read is never absence, and InvenTree's text is data.

## Decisions and alternatives

### D1. One lookup for every kind

`agent_category_lookup` becomes `agent_catalogue_lookup`, and each request says which kind it asks for (`model`). `inventree.service.ts` holds a read for each kind, a search for each but links, and the listing of a category's links (D4). The table, the web loop, expiry, settlement and saving are shared.

`read_vocabulary` with a `search` and the `kind` category, company or parameter template also searches InvenTree, on the first page only. With links it searches only the batch's own. With `kind` and `pk` alone, it reads one record from InvenTree and returns it, saving it when the batch doesn't hold it as it is now. If InvenTree can't be read, or no lookups are left, it is refused, and `kind` alone still lists what the batch holds. The answer's `inventree` field says `searched`, with the kind, its results and the total, or `not_searched` with why.

### D2. One set of limits

| Bound                                        | Value | Reason                                                                                                                      |
| -------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------- |
| Lookups per session attempt, all kinds       | 60    | As before. Lots of one category share links, whose references the brief and a listing give                                  |
| Results per search                           | 25    | As before. The agent is told at least how many match. A category's own links may number 100                                 |
| Wait for one lookup                          | 15 s  | As before. A company search makes two bounded reads                                                                         |
| InvenTree lookups at once, per web process   | 2     | As before, apart from the operator's pickers. A web process being replaced can overlap the new one                          |
| Research stops adding records at             | 80    | As before: 20 of the batch's 100 observations stay for the operator                                                         |
| Research stops adding templates and links at | 60    | A parameter takes two observations, so without this they could use up the room a later lot needs for its category and maker |

Rejected: a limit for each kind. Their sum, not any one of them, is what would use up the operator's room.

### D3. Close company matches are listed, never picked

InvenTree misses a company when the search holds a word its name doesn't. So the server also searches for the name without its trade and legal endings, using the list Match compares makers with (`companyWords`). The answer lists the matches for the whole name, then those from the shorter one, with names that agree first. If either read fails, the search counts as not made.

A match says when InvenTree doesn't have it set up as a manufacturer. It can still be cited, which is better than a second company of the same name. `assessCatalogue` decides what a citation can fill, from the record as the batch read it, and this change leaves that alone.

The instructions tell Research to check a differently named match against a source. When it can't tell, it reads the match in, proposes its own name as new and names the other in its reason. The operator chooses, with the reason to go by. Records' own suggestion and picker are unchanged, and don't use that reason.

More companies in a batch also reach the rule that fills a Part's maker from Match's merged identity. That rule took the first company Match's loose comparison agreed with, for which "National Semiconductor" agrees with "National Instruments" once its ending is dropped. It now fills nothing once any current `research/1` about the Part or its lots gives a maker, whether new or one that can't be used. An identity amendment isn't a `research/1`: Match decides whether it enters the merged identity. Otherwise the makers of all the Part's lots need to agree with each other and with one company, by names that differ only by such endings (`sameCompanyName`). Which of several Research outputs Records shows is unchanged (#1609). An operator's identity answer names a maker too. The server checks which company that is, and asks when several have the name (#1615, fixed first in #1617).

Rejected: the server marking a best match. Two makers can share a first word ("National Instruments"), and the agent has the sources to tell them apart.

### D4. A template comes with its link to the category

A parameter cites a template and its link to the Part's exact category. So `kind: category_parameter` with `category` lists the links InvenTree has for that category, each with its template's name, units and whether it can be used on a Part. Reading a link by its `pk` saves the link with its template, in one Capture command under the lookup's own key. Under the batch lock the command leaves out a record the batch already holds as InvenTree has it now, counts what is left against the limit, and saves all of it or none. So a full batch, a restart or an operator's read in between never leaves half a pair. When the batch holds a link but not its template, both are read and only the template is saved. The lookup keeps both observations, and the answer returns both references.

`kind: parameter_template` searches templates by name, for one the category doesn't link. It is cited with no link, which `research/1` already allows, and Records handles it as it does now.

InvenTree also lists the links of the categories above. `assessCatalogue` needs a link to the exact category, so those are marked `inherited`, and Research cites the template alone. They stay in the list because a template the parent category links is a likely fit.

A template that is disabled or for another model is marked `unusable`, and reading it is refused. The vocabulary gives each record as it was last read and leaves an unusable one out, as `validatePartSpec` refuses a parameter that uses it.

InvenTree lists every link when asked for a category it doesn't have (`intake-server/tests/fixtures/README.md`). So a listing reads the category after the list, whatever the list gave. If InvenTree no longer has it, the answer says so. Read after the list, it covers a category deleted at any point before; `observeCatalogueClashes` relies on the same order. A list too long to read then counts as not searched only if the category is there.

A listing is a third kind of request, stored in a `category` column of its own. Like a search it ends with matches and a total and saves nothing; only a read by `pk` ends with an observation. Task 2's migration changes the table's checks to match: exactly one of `query`, `pk` and `category` is set, `category` only for links, `query` never for them, and links may have 100 matches where other kinds keep 25. More links than 100 can't be read in full, so the listing counts as not made.

Rejected: saving all of a category's links at once. A category can have 100, and most go unused.

### D5. "Couldn't look" is never "doesn't exist"

A search that couldn't be made says `not_searched` with a reason. A read that couldn't be made is refused, with a message saying it isn't known whether InvenTree has the record, and to say so in the proposal. When a search already listed the record, the proposal names it instead, whatever kept its reference back: a failed read, a full batch or no lookups left. Only InvenTree's own 404 for that record says it has none, or for a link its template's, since InvenTree deletes a template's links with it: `readers.service.ts` checks the reply as `recordGone` does, so a proxy's page or an unknown route counts as a read that couldn't be made. Match and preparation keep their own readers and rules. The pack asks for the same words in `config_gaps`.

## State, authority and failure behavior

| Field                                                     | Meaning                           | Set by                                       | Cleared by | Read by                         | Invariant                                           |
| --------------------------------------------------------- | --------------------------------- | -------------------------------------------- | ---------- | ------------------------------- | --------------------------------------------------- |
| `agent_catalogue_lookup.model`                            | The kind asked for                | The worker, on insert                        | Never      | The web loop; the category mark | Never changes; earlier rows are categories          |
| `agent_catalogue_lookup.query`, `pk`                      | The search, or the record to read | The worker, on insert                        | Never      | The web loop                    | Exactly one is set, counting `category`             |
| `agent_catalogue_lookup.category` (task 2)                | The category whose links to list  | The worker, on insert                        | Never      | The web loop                    | Set only for `category_parameter`, alone            |
| `agent_catalogue_lookup.template_observation_id` (task 2) | The template read with a link     | The web process, with the outcome            | Never      | The worker                      | Set only when a read of a link is `answered`        |
| `agent_catalogue_lookup` state and results                | As BI-087's design gives them     | The web process, or the worker for `expired` | Never      | The worker; the category mark   | Leaves `pending` once; results only when `answered` |

`processing_proposal.category_check` counts only category searches, so a company with a category's name doesn't mark it as taken.

The failures and their outcomes are BI-087's, for each kind. The company and template reads are the ones Match and preparation already make, so the read allowlist doesn't change.

## Verification strategy

- **Unit:** each kind's search and read, the order and total of company matches, either read failing; the tool's arguments, answers and refusals.
- **Integration (PostgreSQL):** a session finding, reading and citing a record of each kind through the web loop; grants; the pack and guide texts and digests.
- **Sequence test:** BI-087's seeded test, with searches and reads of every kind among its events and the same invariants.
- **Fake InvenTree:** company rows follow the recorded `company_search.json` and `company_read.json` of 1.7.8, and template and link rows its `template_read.json` and `category_parameter_list.json`. A unit test also runs the recordings themselves through the reads.

Core flows touched: `processing-stages`, whose flow test `serve.service.integration.test.ts` gains the new kinds. No flow is added.

## Migration, rollout and recovery

A migration in each delivery renames or extends the lookup's table and replaces Research's pack and guide. A Research session sealed before it is refused at its next claim and starts fresh, as with BI-087. Existing lookup rows become category requests.

## Risks and open decisions

- **Research may ignore the instructions.** The outcome is then today's: a new company the operator checks. Preparation doesn't catch every second company of one name (`catalogue-clashes.ts` has its rule).
- **A maker under an unrelated name.** "TI" isn't found by "Texas Instruments". The instructions ask for a second search with other names.
- **A short name lists many companies.** "ON Semiconductor" is also searched as "on". D3's order puts agreeing names before the rest, and the total shows the list is partial.
- **A held record can be out of date.** InvenTree can change after the batch reads a record. So an answer from InvenTree gives a reference only where the batch's read agrees with it, in its results and in the batch's list beside them. That list leaves out a record InvenTree didn't list, since it may be renamed or gone. A partial result can then hide a good one, which a narrower search or the batch's own list still shows. Reading the record by `pk` then refreshes it. Agreement covers all that preparation compares, and a category's path besides: a category's name and path, a company's name and both roles, a template's name and model, and a link's category and template. The brief, a list read without a search, and a search InvenTree didn't answer still show what the batch last read. InvenTree can also change in the seconds between a lookup's read and Research's use of it, or between a link's read and its template's. Preparation reads each record again and refuses one whose name or mapping changed, so the cost is a proposal the operator corrects. It accepts a category that only moved, which is still the category Research chose. When two Parts prepared together cite different reads of one record, it compares only one of them (#1633).
- **No mark in Review for an unchecked company.** The operator sees the agent's reason only.
- Open decisions: none.
