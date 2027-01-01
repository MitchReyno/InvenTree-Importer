# Implementation notes

With Auto tags on, Research suggests tags for each new Part and the operator adds them in Records. Delivered by PR-A; PR-Z archives the change.

## Changes to the plan

- **2026-12-30T16:43+11:00, task 2 (PR-A):** The Auto checkbox's help text says that a Part whose Research has finished needs Start fresh. The coordinating agent asked for it when it read the plan, so that Auto doesn't look broken again. The design, delta and task 2.3 carry it.
- **2026-12-30T16:43+11:00, task 1 (PR-A):** The read level is 27 and the migration 0125. Numbers below them went to #1664, #1666, #1670 and #1645, which merges first.

## Unexpected challenges

- **2026-12-30T16:43+11:00, task 2:** Between saving one tag and reading the records again, the next suggestion still adds to the tags the Part had, so its edit would be refused. Its button is disabled until the records catch up (`tagsMoved`).

## Decisions made during implementation

- **2026-12-30T16:43+11:00, task 2:** The old reader credited tags to any step whose output held an untyped `tags` list, which no output has had since BI-069. It is removed rather than kept beside the new one. This is the tags part of #1447; its other three fields are left.
- **2026-12-30T16:43+11:00, task 1:** A build before read level 27 has a record's `proposed_values` dropped when only tags were in it, because the contract asks for at least one.
- **2026-12-30T16:43+11:00, task 1:** The synthetic session suggests one tag, "Synthetic", so the mock and the pipeline tests exercise the search and the publish.

## Pre-review impact check

- **2026-12-30T16:43+11:00, PR-A:** Searched `category_check`, `read_vocabulary`, `proposed_values`, `'suggestion'`, `shared_tags` and `sessionToolNames`. Every reader of a category's check now reads the tags' checks where it applies (attempt repository, Processing read, history, read level). Records' readers of proposed values look values up by field or template, so a tag changes none of them. The lookup's process, limits and grants are shared, so nothing was added for tags.
- **Tried:** Auto turned off while a search waits, and between search and publish; Auto turned on for a session sealed without it; a tag in another case, with a comma, a line separator, or a zero-width space; two lots of one Part with different lists; a Part with 32 tags; an existing Part; a partial tag list; InvenTree down. The sequence test ran 30 seeds.

## Review rounds

- **2026-12-30T17:07+11:00, round 1 on e551676e7 (Codex):** 1 blocking, 3 not. All fixed. The blocking one: a Part made by an earlier round still offered its tags, and adding one stopped the next lot being prepared. It now offers none. The others: the synthetic session publishes without tags when they are refused; the flow has a test through the server; the contract test's fixtures use the builders.

- **2026-12-30T17:07+11:00, impact check on those fixes:** Searched `madeRecords(` and `partProposedValues(`. The Part's other proposed values and the batch's manual tags can still change a made Part, which is #1503. Only `unknown`, `made`, `kept` and `gone` rounds reach Records, and each keeps a claim on the Part, so any of them ends the offers. Origins of tags already added are read apart from the offers and stay. The synthetic retry keeps the quantity reference it last read, and runs once.

- **2026-12-30T17:12+11:00, round 2 on 0ace318e7 (Codex):** 0 blocking, 3 not. All fixed: the synthetic session recovers from a changed quantity and from Auto turned off in either order; `searchWords` has its own module below both tools; and the tag tool's test returns a tag its search can find.

- **2026-12-30T17:19+11:00, round 3 on f49062860 (Codex):** 0 blocking, 2 not, both about fixtures. Fixed: the retry test uses a full brief entry and checks that the newer quantity is named, and the fake's tag list holds orders' tags. A search of the fake's tables found no other with tags.

- **2026-12-30T17:27+11:00, round 4 on eae85a4bb (Codex):** 0 blocking, 3 not, all fixtures, as round 3's were. Shared rule: a fixture is built by the contract builders or the real projection, or checked against its schema, and its parts agree with each other. Every fixture in the change's test files was checked against it, not only the three named. Changed: the frontend's tag tests read the real projection; the sealed Auto note comes from one helper over a whole Capture read; the synthetic brief's references are derived from its values; a partial tag list holds a full page; an order's tags take the spelling already held. Left: `read-level.test.ts`, whose cases are fragments because the filter reads any shape.

- **2026-12-30T17:44+11:00, round 5 on ee36d758d (Codex):** 1 blocking, 3 not. Blocking: the tag comparison lowered its upper case, so the ohm sign and Greek omega counted as one tag. The rule came unchanged from `inventory/tags.ts`, so its fault is pre-existing there and introduced for suggestions; both now compare in upper case alone, one character for one as PostgreSQL does. Not blocking: the notes two fixtures cite carry their real digest, the synthetic brief is a whole tool reply, and a test names its type.

- **Impact of round 5's fix:** every use of `tagKey` was listed: the publish check, the tag check, Records, the synthetic session and the inventory writer. Each compares keys only with keys, so none depended on a lower-case key.

- **2026-12-30T17:56+11:00, round 6 on ca5dae2dc (Codex):** 1 blocking, 3 not. Blocking, introduced: an older build lost every listed item whose `field` was `tag`, a parameter of that name in a preparation included. Tags are now taken out of `proposed_values` alone. Not blocking: letters whose capital is one character in PostgreSQL and several in JavaScript pair up; the synthetic brief is the real projection and its new replies are whole; the batch helper's options type is named.

- **Impact of round 6's fix:** the level's other two rules were checked for the same fault. `tag_checks` is a contract field, and `tags` is dropped only from a `research/1` output.

- **2026-12-30T18:08+11:00, round 7 on 714d03414 (Codex):** 1 blocking, 1 not. Blocking, a new way to reach a pre-existing fault: a suggested tag accepted first, then the batch's own tags added, could save `10μF` beside `10µF`. The code had two comparisons, one that folded ASCII names alone and InvenTree's. This is the third finding about comparing tags, after rounds 5 and 6, so the ASCII one is removed and `tagKey` is the only comparison. Not blocking: the synthetic retry's second brief comes from an edited Capture read.

- **Impact of round 7's fix:** a search for `tagKey` and for tags compared by `toLowerCase` found every use: stock tags (merge, edit base, origin, candidates), a lot's NOS and NSN tags, the shared tags input and merge, the Part spec, plan and transport checks. All now take accented names and Greek letters as InvenTree does. The NOS check compares with fixed ASCII words and stays. No key is stored or hashed.

- **2026-12-30T18:20+11:00, round 8 on 405b53ebd (Codex):** 1 blocking, 1 not. Blocking, pre-existing and easier to reach with suggestions: Records keyed a tag's record by its text, so two Parts with `Audio` and `audio` showed two. Not blocking: the fake refused a list with the ohm sign and omega. Round 7's search looked only for `tagKey` and `toLowerCase`, so it missed a key made from the text.

- **Impact of round 8's fix:** this time every line naming a tag in the three packages was read, not only those that compare. No other key or comparison uses the text, apart from checks that a Part's tags are still exactly as read, which refuse rather than merge. `main` was merged in the same commit, and #1645 took read level 26 and migrations 0123 and 0124.

- **2026-12-30T18:34+11:00, round 9 on 806885219 (Codex):** 1 blocking, 3 not. Blocking, introduced: an added tag was shown as the operator's once the output that suggested it went stale. What is offered still comes from the first current output; who gave a tag now comes from every retained one, current first, as `records.md` says of other values. Not blocking: the stage guide names both `propose` schemas and the tag tests' replies are whole. Not done: opening a saved link to `tag:Audio`, now `tag:AUDIO`. It lands on the tags list, and AGENTS.md rules out reading old shapes before real batches exist.

- **Impact of round 9's fix:** `confirmed` from `partProposedValues` feeds field origins alone, so what is offered, Confirm all and the plan are unchanged.

- **2026-12-30T18:47+11:00, round 10 (Codex):** it was given 806885219 again by mistake, so it doesn't count for the head. Its blocking finding, an added tag losing its source once another lot's list came first, was already fixed with round 9's, and now has its own test. The guide's list of an opening's lines names the step and group lines too.

- **2026-12-30T18:51+11:00, round 11 on 026b42d21 (Codex):** 1 blocking, 1 not. Not taken as blocking: after Start fresh an added tag reads as the operator's, because the read no longer has the output that suggested it. On `main` every value Research gives already does this, and naming a suggestion's source was out of scope from the start, as BI-028's. Building a history of outputs here for tags alone would give the fact two owners. Filed as #1682, and design D5 now states the limit. Not blocking: the synthetic retry cases use whole replies throughout.

- **Third finding about who gave a tag, after rounds 9 and 10:** the shared rule is that a tag is credited as any other value is, from the outputs the Processing read holds. It is now written in D5.

- **2026-12-30T19:01+11:00, round 12 on beb2d32e7 (Codex):** 0 blocking, 2 not, both fixtures. The synthetic briefs now start from the revision and quantity the input sealed, and the fake's list search compares in PostgreSQL's upper case. Only tests, fixtures and this file changed after it, and that change has its own review.

- **2026-12-30T19:10+11:00, round 13 on 5a84b5ad4, that commit alone (Codex):** 0 blocking, 2 not, both in the synthetic turn's test. Its briefs now come from the Capture read its input is sealed from, and its `propose` refuses by the state of Auto and the quantity, tags first as the server does, instead of by call number.

- **2026-12-30T19:14+11:00, round 14 on bc46d31ab, that commit alone (Codex):** 0 blocking, 2 not, both in the same test. Each brief now carries the sealed input's own note, and the Auto refusal carries the server's `/proposal/tags` issue, with the server code each follows named beside it.

- **First full CI run, on bc46d31ab:** two checks failed. The table ownership map still had the old text of the history query that now reads `tag_checks` too, on the same tables, and `stages.md` was seven words over its limit. Both are fixed. Neither is run by the unit suite, so run `pnpm docs:check --base origin/main --head HEAD` and the intake `policy` project after changing a joined query or a guide.

- **2026-12-30T19:28+11:00, round 15 on abfd53b60, that commit alone (Codex):** 0 blocking, 3 not, all in the synthetic turn's test. Fixed in the archive PR.

- **Second full CI run, on abfd53b60:** one unit test failed. It still expected an effects plan to take `Ω` and `ω` as two tags, the rule the effects plan kept until round 7. InvenTree has one tag for both, so the plan is right to refuse them, and the test now says so.

- **2026-12-30T19:41+11:00, round 16 on 106498cce, the merge of main and that commit (Codex):** 0 blocking, 1 not: this file named the wrong round for the change to the effects plan. Corrected in the archive PR. #1671 merged at that commit with every CI check green.

- **Archive:** BI-048 also modifies "Stage tool sets" and isn't built yet, so this change syncs first and BI-048's block now carries `read_tags`. No other active change modifies a requirement this one does.

- **2026-12-30T19:55+11:00, archive review on 618aefab9 (Codex):** 2 blocking, 3 not. Two requirements said more than the merged code does, and are corrected in the deltas and the main specs: Research may suggest no tags, and all can be added at once only when the Part has room. The other three are the synthetic briefs again. The shared rule is that a brief and the input it goes with come from one outcome, so the test now builds both from the server's own helpers.

- **2026-12-30T20:06+11:00, archive review on 7d3812de1, that commit alone (Codex):** 1 blocking, in the test: a lot is identified by Research only when Examine named nothing to search by, and the brief gave it an operator's identity. Its briefs now have Examine's identity from the lot's photo, with Research's amendment on top once the lot is named.

- **2026-12-30T20:17+11:00, archive review on fd57b1b2d, that commit alone (Codex):** 1 blocking, in the test again: Examine's identity cited an observation set the sealed lot did not have. Each of these findings was a brief that disagreed with its sealed input, because the test built the two apart. Both now come from one Capture read, with the brief's scope from `briefScope` and the Auto note from the batch's saved settings.

- **2026-12-30T20:27+11:00, archive review on e9679149a, that commit alone (Codex):** the briefs now agree with their sealed input. 2 marked blocking, both pre-existing in tests this change didn't touch, and in the synthetic turn's test only. Filed as #1692 instead of widening this PR.

## Open items

- \#1680, pre-existing: an accepted Part name reads as the operator's once the Research that gave it is stale.
- \#1682, pre-existing: an accepted value, tags now included, reads as the operator's after Research is started fresh.
- \#1692, pre-existing: two synthetic turn tests use input the server never gives.
