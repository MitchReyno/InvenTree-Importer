# Implementation notes

With Auto tags on, Research suggests tags for each new Part and the operator adds them in Records. Delivered by PR-A; PR-Z archives the change.

## Changes to the plan

- **2026-12-30T16:43+11:00, task 2 (PR-A):** The Auto checkbox's help text says that a Part whose Research has finished needs Start fresh. The coordinating agent asked for it when it read the plan, so that Auto doesn't look broken again. The design, delta and task 2.3 carry it.
- **2026-12-30T16:43+11:00, task 1 (PR-A):** The read level is 25, not 24, which #1664 took. Both it and the migration number are checked against `main` again before merging.

## Unexpected challenges

- **2026-12-30T16:43+11:00, task 2:** Between saving one tag and reading the records again, the next suggestion still adds to the tags the Part had, so its edit would be refused. Its button is disabled until the records catch up (`tagsMoved`).

## Decisions made during implementation

- **2026-12-30T16:43+11:00, task 2:** The old reader credited tags to any step whose output held an untyped `tags` list, which no output has had since BI-069. It is removed rather than kept beside the new one. This is the tags part of #1447; its other three fields are left.
- **2026-12-30T16:43+11:00, task 1:** A build before read level 25 has a record's `proposed_values` dropped when only tags were in it, because the contract asks for at least one.
- **2026-12-30T16:43+11:00, task 1:** The synthetic session suggests one tag, "Synthetic", so the mock and the pipeline tests exercise the search and the publish.

## Pre-review impact check

- **2026-12-30T16:43+11:00, PR-A:** Searched `category_check`, `read_vocabulary`, `proposed_values`, `'suggestion'`, `shared_tags` and `sessionToolNames`. Every reader of a category's check now reads the tags' checks where it applies (attempt repository, Processing read, history, read level). Records' readers of proposed values look values up by field or template, so a tag changes none of them. The lookup's process, limits and grants are shared, so nothing was added for tags.
- **Tried:** Auto turned off while a search waits, and between search and publish; Auto turned on for a session sealed without it; a tag in another case, with a comma, a line separator, or a zero-width space; two lots of one Part with different lists; a Part with 32 tags; an existing Part; a partial tag list; InvenTree down. The sequence test ran 30 seeds.

## Open items

None.
