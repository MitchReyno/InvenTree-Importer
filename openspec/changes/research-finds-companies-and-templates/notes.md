# Implementation notes

PR-A delivers the plan, the shared lookup and companies. PR-B delivers templates and category links.

## Changes to the plan

None.

## Unexpected challenges

None.

## Decisions made during implementation

- **2026-12-30T03:45+11:00, task 1:** The company search reads InvenTree through Match's reader, not the pickers' `catalogueReader`, because that one knows companies only as suppliers.
- **2026-12-30T03:45+11:00, task 1:** The tool's `category` argument and `categories` answer were replaced, not kept beside the new ones. A running Research session is refused at its next claim anyway, since its pack changed, and nothing else reads them.

## Reviews

Scope: Research's lookups of categories and companies, through the tool, the table, the web loop and the instructions, with InvenTree reachable, unreachable, slow or answering late. Not in scope: templates and links (PR-B), Records' pickers (#1531), the supplier choice (BI-005).

Blocking: something a normal Research session or operator can reach that writes to InvenTree, cites a record the batch hasn't read, says a record is missing when InvenTree wasn't read, passes a limit, or loses what categories did before.

- **2026-12-30T03:45+11:00, impact check before the first round.** Search `rg -n "category.?lookup" -i` outside migrations and archived plans: every site is renamed. Readers of `selectAnsweredSearches`: the category mark only, now limited to category searches, so a company search named like a category can't mark it checked or taken. Tried: a maker's name that is only an ending ("Group") or only quotes; a short name with hundreds of matches; the second company read failing after the first answered; a company and a category with the same ID; a pending lookup across the migration. None gave a wrong answer.

## Open items

- \#1531 (Pre-existing): Records' company and template pickers list only what the batch has read. Left there.
