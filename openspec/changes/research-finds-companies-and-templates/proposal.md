# Let Research find InvenTree's companies and parameter templates

## Problem and intended outcome

Research can cite only the companies, parameter templates and category links its batch has already read. A new batch has read none, so Research proposes a maker InvenTree already has as new and reports templates as missing (known issue #1545). The operator then has to find each record by hand.

Afterwards Research searches InvenTree for these records as it already does for categories, reads the ones it wants into the batch, and cites them. When InvenTree can't be read, it says so instead of reporting a record as missing.

## Change identity and linked items

- Canonical change name: `research-finds-companies-and-templates`.
- Planned fix for #1545. Related: #1531, the same gap in Records' own pickers, which stays separate.
- Related changes, checked on 2026-12-30: [`bi-087-search-inventree-categories`](../archive/2026-12-28-bi-087-search-inventree-categories/) built the lookup this extends. `bi-005-purchase-order-support` changes how the operator chooses a supplier, which this leaves alone.

## Current behavior and evidence

- `read_vocabulary` asks InvenTree only when `kind` is `category` (`agents/tools/vocabulary-tool.service.ts`). Research's pack and guide say the rest of the vocabulary is only what the batch has looked up.
- A parameter on a Part needs a template and that template's link to exactly the Part's category (`assessCatalogue`, `contracts/src/catalogue-assessment.ts`). With a template but no link, Review offers the link as a draft where the deployment can create catalogue records and the Part has a spec, and otherwise says the link is missing.
- InvenTree's company search needs every word to appear, in the name, description, website or tax ID (`company/api.py`, 1.7.8). "National Semiconductor Corporation" therefore doesn't find "National Semiconductor".
- Records already suggests a likely match for a proposed company, but only among companies the batch has read (`likelyMatch`, `contracts/src/records-projection.ts`).
- The transport already allows every read this needs: Match and preparation use `list_companies`, `search_parameter_templates`, `list_category_parameters` and the detail reads.

BI-087's live check showed Research proposing makers as new because the batch held none. No real duplicate has been confirmed, so the change stays small.

## Scope and non-goals

Included: searching and reading companies, templates and category links from `read_vocabulary`; one set of limits for all kinds; Research's instructions; and a stricter rule for the maker Records fills in from Match, now that batches hold more companies.

Not included:

- any write to InvenTree, or a record created without the operator choosing it;
- the app choosing between close matches;
- a mark in Review for a new company that wasn't checked, as a new category has. The agent's reason says so. Preparation catches some second companies of one name, not all;
- Records' pickers (#1531).

## Reuse and dependency assessment

No package is relevant. The options are to extend BI-087's lookup to more kinds or to copy it for each. Extending keeps one table, one web loop, one set of limits and one answer shape, at the cost of renaming them from "category" to "catalogue". A copy for each kind would need its own limits, and those could add up past the operator's room.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: Research looks companies, templates and category links up in InvenTree.
- `review-records`: a maker is filled from Match's merged identity only by its name.

## Impact and dependencies

- `contracts`: `read_vocabulary` takes `pk` with its `kind` in place of `category`, and answers in `inventree` in place of `categories`. Both are between the session worker and its agents, so no browser write changes.
- `intake-server`: the lookup's table, loop and tool; Research's pack and guide for both profiles, by migration.

No external prerequisite.

## Open decisions and assumptions

None open.
