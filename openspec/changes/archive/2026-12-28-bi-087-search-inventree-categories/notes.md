# Notes

## Plan review

**Round 1**, at `54f4a2968`: two blocking findings, both fixed in the plan.

- Nothing kept that a category holds only subcategories, so one picked as a parent would be offered for a Part from then on. The observation keeps it (D3).
- Review's "name taken" scenario needed a search that covers the name, which a search with the parent's name doesn't. Any search that returned the name now counts (D6).

The same round settled the lookup row's missing foreign key, a settled row after a crash, the tool's argument rules, the four places the mark shows, and searches with quotes.

**Impact of those fixes.** `structural` follows the path's rule in every reader of an observation: preparation, runs and catalogue reads compare the label and `mapping` only. Research's refusal of a held parent-only category is checked before the batch's own entry is returned. The name-taken rule needs only the retained matches, so a partial answer is enough for it.

**Round 2**, at `8c8cf57ed`: nothing blocks, and the plan merged at that commit (#1508). PR-A carries its smaller points into the plan:

- Research gets no citable reference to a held parent-only category by any route (D4).
- A fresh InvenTree answer corrects a held category's kind (D2).
- Batch-only wording stays for templates, mappings and companies (D7).
- The quote exception is in the spec, and the design records the brief's `newer` pages and the read allowlist at sync.

## Task 1

**1.1, call sites.** `git grep noun="categories"` gave the six pickers design D2 names. Readers of an observation's row are `batchObservations` alone; preparation, runs and catalogue reads use its label and `mapping`. Session inputs keep only Part and location observations. `CatalogueModel` is read by the routes, `catalogueReader`, `useCatalogue` and Batch defaults, which passes only `location` and `supplier`.

**Departures.**

- Starting a Part in Review also offers the batch's category drafts, as the other Part pickers do, because all six share one component.
- Capture's options no longer carry `(#81)` after each name. A path tells categories apart, and the ID shows only when two have the same text.
- InvenTree's fake answered 501 to a category list with no parent. It now lists the whole tree for the picker's query, read from `CategoryFilter` in the source, and its detail read gives the path a real one has.

**Impact check before review.** Each reader of `CatalogueModel` was followed: routes, reader, client, `useCatalogue`, Batch defaults and three fixtures. Mutating each `use` prop, the late-read guard and the latest-form reference fails a test. Two things came of it: `ExamineView`'s test needed the app's providers, since an identity answer now reads the catalogue, and a category moved in InvenTree has a preparation regression.

A browsed list is cached for five minutes, so a category whose kind changed twice in that time can show its older kind until the operator types. The search then corrects it.

**Code review, round 1**, at `b6d57f753`: three blocking findings, all introduced by the picker and all fixed.

- A save during the read used the earlier category. The picker now tells its form while a pick is being read, and the form can't save until that ends. Capture's form was already locked, because the batch's own reads lock it.
- An older open tab refused a batch with the new `path` and `structural`. Both are read level 16, taken out by the record holding them, because a stock location has fields of the same names.
- A category the batch holds disappeared from a search that InvenTree matched by description, near spelling or a path the batch didn't know. InvenTree's match now keeps it listed.

**Impact of those fixes.** `git grep '<CategoryPicker'` gives six uses: five pass `onReading`, and Capture's is locked by `Batch.observe`. The reading state ends when the read settles, a later choice replaces it, or the picker goes, so a form can't stay locked. An unsaved identity answer counts a pick being read; in the other forms, leaving during that second drops a pick the form never held, as before. Every other holder of `path` or `structural` was checked for `observed_at`: only an observation has it.

**Code review, round 2**, at `69d0381e2`: one blocking finding, made by round 1's third fix. A held category matched only by a near spelling led the list, so typing "Transistors" and pressing Enter chose the batch's "Resistors".

The two rounds share one rule, now stated and tested in one function (`matchingGroups`): everything InvenTree or the text matches is listed, and the best match by name leads, whichever group holds it. Its test types each of eight names against a batch holding each other one.

Two smaller findings were fixed with it. A category read back as holding only subcategories no longer becomes a Part's choice, and one category with a blank path no longer makes the whole search unavailable.

**Impact of those fixes.** Only `CategoryPicker` uses the two functions. With nothing typed the order is unchanged. The strength is worked out over options that can be chosen, since Enter skips the others. A blank path falls back to the name in the list, and is kept as no path when read, which every reader already allows.

**Code review, round 3**, at `6e5b71778`: one blocking finding of round 2's class. A typed full path tied with the paths under it, and a tie went to the batch, so `Passives/Resistors` and Enter chose a held `Passives/Resistors/SMD`.

Two rounds of ordering faults called for a changed design, not another case. Options are now in one order of closeness across both groups: a tier, then length. Only options equally close fall back to the batch's own first. The tests type every name and every path of a small tree against a batch holding each of the others.

Fixed with it: accents and spaces fold as the shared ranking folds them, and a category named with digits only, such as `0805`, is found by its name. That second fix is in the shared ranking, so the location and supplier pickers also find a number within a name, after an exact ID.

**Impact of those fixes.** `rankReferences` has one caller, `useReferenceMatches`, used by `CategoryPicker` and `SearchableReferencePicker`. A number never matched a name before, so results are only added after the exact ID. Nothing reads `label` to match any more, so the marks in it can't match.

**Code review, round 4**, at `ecc59cc53`: two blocking findings with one cause. The order was right, but a held option was matched on the batch's own text only. A draft's name carried "(new)", and a category read without a path, or since moved or renamed, didn't answer to the path InvenTree has now.

Each option now carries every name and path it is known by, from the draft, the batch's read and InvenTree's answer, and the closest counts. The test types each name and path of the tree with every other category held in four ways: as now, without a path, moved and renamed.

**Impact of that fix.** `known` replaces `name` and `path` and is read by `closeness` alone. What is shown and what is stored are unchanged.

**Code review, round 5**, at `3afc2ff40`: nothing blocks. One smaller finding is filed as #1516.

**Code review, round 6**, at `a336998b1`, for the merge that made the picker's fields read level 16: nothing blocks. Its one suggestion, a level 15 assertion for main's own field, is added with task 2.

**CI at `a336998b1`** failed one integration test that this change doesn't touch, the known race #659: a late answer to an earlier status request was counted against a replayed one. The test now waits for the requests already sent and counts only its own request's answers, which fixes #659 and #426. Injecting a late answer failed the old test and passes the new one, and a worker that answers replays still fails it.

**Code review, round 7**, at `f74c1eda0`, for that test fix: nothing blocks.

**CI at `f74c1eda0`** passed except Test speed, which is not required. Four unit files this change doesn't touch went over the 2.6 s budget in its runs, and two of them did in main's. They are listed in `allow.json` under #1101.

## Task 2

**2.1, call sites.** `readVocabulary` has one caller, the tool; `catalogueVocabulary` three, the brief, the tool and its lookup. `addProposal` has one caller, `propose`. A pack change needs a migration for both profiles and the digests in `stage-policy.service.ts`. The host text parity test passed without an edit, because no changed line is one the host text rewrites.

**Departures.**

- The mark shows in three places, not four. A lot's category field holds existing categories only, so a new one never reaches it. D6 is corrected.
- The runner's insert is written as SQL. Drizzle names every column, which the runner's column grant refuses, and that grant keeps it from storing an outcome.
- `category_check`, and the path on a brief's category, need read level 17, because an older tab's schemas refuse an unknown field.
- `deep.yml` gains the sequence test's file.

**Impact check before review.** Every reader of a proposal row was followed: the Processing read, the session's history, and Review's records, which share one projection. The operator review and preparation don't read the check. Leaving a parent-only category out of `catalogueVocabulary` also leaves it out of the brief, as D4 asks. The session page's brief read returns the vocabulary, so its new `path` has a read level too.

**Adversarial pass.** The deep run of the sequence test (60 seeds of 30 steps) passes. Its first run filled the test database's disk at seed 54, because every seed kept its database until the test ended, so each seed now drops its own. Eleven mutants of the lookup, the tool, the check and the projection were tried. Two survived, and a test was added for each: a held category that InvenTree has since made parent-only gets no reference, and a later page never searches InvenTree.

**Code review of task 2, round 1**, at `e245a7e56`: nothing blocks. All five smaller findings are fixed:

- Two task lines still held the issue's TODO marker, which fails CI's closing-reference check. They are reworded.
- Of two reads of one category, Research could be given the older one, because the choice went by name and ID. It now goes by read order. A category renamed after the batch read it stays the operator's to choose again, which the design now says.
- Two Research sessions can each save the same category. Either can be cited, so the design records it as accepted.
- Only the code kept a settled lookup as it is. A trigger does now.
- Review's note could be read as about the category the Part has. It is now part of the sentence that names the proposed one.

**Impact check of those fixes.** The held categories have two readers, the read by ID and a search's references, and both now take the latest. The brief lists every read, so it has no choice to make. Every write to a lookup already asks for a pending row, so the trigger refuses nothing the code does. The other two places that show the note name the category beside it.

**Code review of task 2, round 2**, at `681291c51`: nothing blocks. Review's note followed the agent's reason, which may not end in a full stop, so it now comes before it. The deep sequence run passes with the trigger.

**Code review of task 2, round 3**, at `15dfd306b`: nothing blocks.

**CI at `15dfd306b`** failed one tooling test, made by this change: the sequence test's entry in `deep.yml` set a timeout, which only a moved file may, and the test counts the entries. The timeout is gone and the count is 8. The tooling suite had not been run locally.

## Task 3

**The live check, 2026-12-28.** One new batch of two photos on the VM agents (Codex `gpt-6.2-sol`, medium effort), approved by Mitch, with inventory writes off and the dev InvenTree as the target. The same two parts were in BI-071's live check on 2026-12-24, before this change, where Research proposed a new category for each.

| Part        | Before, proposed as new | Searches (results)           | Read into the batch                                                 | Published             |
| ----------- | ----------------------- | ---------------------------- | ------------------------------------------------------------------- | --------------------- |
| U-197       | Rectifier Diodes        | "diode" (8)                  | Diodes/Rectifier Diodes                                             | That category, Medium |
| DS7833J/883 | Bus Transceiver ICs     | "interface" (1), "logic" (8) | Integrated Circuits/Logic/Buffers, Drivers, Receivers, Transceivers | That category, High   |

- Every search and read came before the `research/1` that cites its category. All five were answered, in 0.28 to 0.67 s.
- Research compared what it found: it gave Rectifier Diodes as more specific than Other Diodes, and the transceiver category as more specific than Integrated Circuits/Interface.
- No wording needs changing.

**What the run doesn't show.** One run on one model shows the instructions can work, not that they always will. InvenTree was reachable throughout and a category fitted each part, so no category was proposed as new and the unchecked mark was not seen live. Tests cover both.

**Seen on the way, and intended.** Match asked about both parts, because the earlier batch holds them. For the transceiver it asked before Research started, and again once Research had named its maker (`processing-match`: a decision carries forward only within the same identity revision). For U-197 it asked once, after Research had identified the part. Research still proposed both makers and the parameter templates as missing from the batch, since this change covers categories only.

**Code review of task 3, round 1**, at `783bcbfb3`: one finding blocked, that the notes had Match asking before Research for both parts. Fixed above, with the second maker.

## Task 4

- The overlap check gave no errors before the allowlist was added. Its warnings name other active changes to the same spec files. With the allowlist in this delta it reports one error, that BI-043 rewrites the same requirement. Both now name `list_categories` in the same words, and this delivered change syncs first, so BI-043's later sync keeps it.

- The allowlist edit is in this change's delta as a modified requirement, so the archive matches the main spec.

## Open items

- \#1514 (Medium, introduced): the arrow keys' place returns to the first option when the search answers. It needs the answer to land between the arrow and Enter, the pick shows before it is saved, and the location picker does the same. The obvious fix, stable option objects, would keep a weak first option highlighted when a better one arrives, which is round 2's fault again.
- \#1516 (Medium, introduced): a category that moved after the batch read it ties with one created since at its old path, and the batch's is chosen first. It needs both changes in InvenTree while the batch is open.
