# Implementation notes

PR-A delivers #1433, #1510 and part of #1505. PR-Z archives the change.

## Changes to the plan

The plan began with four issues. Two parts moved to changes of their own, as the entries for rounds 4 and 8 record: the rest of #1505, and #1518.

## Unexpected challenges

- The main spec's "Two imports in one batch" scenario said a failed import leads one at work. The code and its test already had it the other way round, as BI-043's D12 decided, so the delta corrects the scenario.

## Decisions made during implementation

- **2026-12-30T22:13+11:00, task 1, scope and bar:** the scope is what attention, the header, Batches and Added say of a round, for these events: settle, keep, clear, exclude, include, a later round and a retry. Non-goals are in the proposal. A finding blocks when an operator can reach it in normal use and a round that needs someone goes quiet, a write not known to be made is called made or finished, or two places disagree about the same round.

- **2026-12-30T22:13+11:00, task 1, D12:** "Which rounds need somebody" in `openspec/changes/archive/2026-12-29-bi-043-import-parity-with-cli/design.md` listed a round that fell short only in records kept as found. No main spec held the rule. The `changes-commit` delta now does, and DR-3 says what changed.

- **2026-12-30T22:13+11:00, task 1, readers of a round's state and outcome** (search: `git grep -nE "needsSomebody|roundNeed|unanswered\(|onlyKept|recoverable\(|neverStarted\(|settled_incomplete|recovery_required"` over the three packages' sources):

| Reader                                                             | Never queued                            | Running                | Recoverable or unknown            | Left changes to do something about           | Left out, nothing to do             |
| ------------------------------------------------------------------ | --------------------------------------- | ---------------------- | --------------------------------- | -------------------------------------------- | ----------------------------------- |
| Attention (`attention/projection.ts`)                              | "A round is approved but not queued"    | Not listed             | "A run needs recovery"            | "Some changes weren’t made"                  | Not listed                          |
| Header (`imports.service.ts`, `workSegments.ts`, `workSummary.ts`) | Waiting for you                         | Working                | Import failed                     | "Some import changes weren’t made"           | Not listed                          |
| Batches (`batchState.tsx`)                                         | "Waiting to be queued"                  | "Working in InvenTree" | "Needs recovery"                  | "Some changes weren’t made"                  | What its lots say                   |
| Added (`Added.tsx`, `RoundOutcome.tsx`)                            | Needs attention, "waiting to be queued" | "Working in InvenTree" | Needs attention, "needs checking" | Needs attention, "Some changes weren’t made" | Same words, no longer in the filter |

The other matches run, settle, recover or approve rounds, or are the enum's own definitions. They read the journal's state and not whether somebody is needed, so nothing there changes.

- **2026-12-30T22:13+11:00, task 1:** a retired lot settles a stock step or a record nothing made, because the lots it became ask for them. It doesn't settle a change to an existing Part, which nothing else shows.

- **2026-12-30T22:13+11:00, task 1:** a refused image links only to its Part in InvenTree once no round can send it. Its Images page can no longer do anything about it.

- **2026-12-30T22:26+11:00, task 1, failing first:** with the server never giving `needs_nobody`, the three tests of a cleared change and an excluded lot, and the released-sequence test of a lot left out, fail as #1505 describes. The kept record and never-queued cases failed on the old shared rule and the old Batches mapping.

- **2026-12-30T22:26+11:00, before review round 1, impact and adversarial pass:**
  - **Readers** of what changed: the table above. `needs_nobody` is read by `roundNeed` and `wayOn` only (`git grep needs_nobody`), `round_need` by Batches and the header only (`git grep round_need`).
  - **Siblings** of the by-hand link: each of the seven by-hand sentences names its kind of record in one table, which doesn't compile with one missing. Records' own sentences for the same steps (`round-standing.ts`) sit on the page the change is cleared on, so they need no link.
  - **Query cost:** three more reads for a run with unmade steps, whatever its number of steps. The read-count tests pass unchanged.
  - **Order:** excluding, including, clearing and a second window's approval now happen between a round's requests and between rounds in the seeded test.
  - **Tried:** a value cleared while another lot still wants it; a cleared value whose lot is still to be added; two lots of one new Part in different rounds; a lot excluded while a round has it (refused by the server); a split lot; a kept Part whose lot is free again (asks); a complete round whose later check found a record missing (still "may or may not"); a header read with a failed, a working and an incomplete import together; an older tab.
  - **Found and fixed:** a by-hand step on something its own round made went quiet once its lot was in a later round. It now has a unit and a database test.
  - **Found and fixed, Pre-existing:** a complete round whose later check couldn't find a record was listed in attention and called done in its own batch's header. The header now waits for the operator there. Other batches' complete rounds still aren't listed.
  - **Found and left, Pre-existing:** #1706, and the deleted-record case, which was added to #1702.

- **2026-12-30T22:53+11:00, review round 1 (`b43477088`, Codex `gpt-6.3-astra`), three blocking and one not, all Introduced:**
  - A cleared company part still asked while another lot had one of another company on the same Part. The first pass had matched a change by its Part and role alone.
  - The step said it could go again for a lot that had never confirmed it. Both this and the first now come from one set, the lots that confirm the change.
  - Batches kept a full green bar beside "Needs recovery" for a complete round with a record found missing.
  - A value whose parameter was deleted said to clear it in Records without a link there. The words and the link now share one flag.
  - **Pass over the fixes:** searched every reader of a change's lots (`git grep -nE "lotsOf\(|openLots\(|linesNeeding\("`) and every step that needs, or is needed by, a change (`everyStep`). Found and fixed: a company drafted only for a cleared change, and a file for its manufacturer part, still asked. A lot split since was told to clear a change it no longer shows.

- **2026-12-30T23:30+11:00, review round 2 (`6fd4905d0`, Codex `gpt-6.3-astra`), three blocking and one not, all Introduced:**
  - The activity popover said "Failed" beside "Waiting for you" for a round that left changes out, and "Done" for one with a record found missing.
  - A file for an added manufacturer part still asked for another lot on the same Part.
  - A change's Records link went to the Part it was planned from, not the one of the lot that still asks for it.
  - Not blocking: a stock link found missing after a lost send was in the list of steps with nothing to add, though it can never get there. It is gone from the list, and such a send still asks.
  - **Same class as round 1:** both rounds found places that worked out a change's lots for themselves. The rule is now in the design ("One set of lots decides everything about a change"), and one function, `stepAskers`, applies it.
  - **Pass over the fixes:** searched every step that waits for another (`dependencies:` in `execution/effects`), every reader of a step's lots (`git grep -nE "lotsOf\(|openLots\(|linesNeeding\(|part_subject_id"` in Added and the server's review code) and every import state shown as words (`git grep -nE "stateWord\(|workState\(|jobState\("`). Found and fixed: a file for a manufacturer part InvenTree already has still asked for lots that chose none. The rule for a company made for nothing is now the same rule, so its own one is gone.
  - **Tried:** a refused manufacturer with its part, pages and book, beside another lot of the Part that was added; excluding that lot, including it again and clearing the choice.

- **2026-12-31T00:15+11:00, review round 3 (`6f3de167c`, Codex `gpt-6.3-astra`), two blocking and three not:**
  - Introduced: a lot that confirmed another value, or another number, for the same field counted as asking for the change. Asking is now judged by what each lot confirmed over time, not by its latest choice alone.
  - Pre-existing (#1485): a later round that put the same file on another manufacturer part took over this round's file. A later file must now go on the same manufacturer part. Only what the run read says was wrong, never what is written: `plansAgain` is called by `preparedAgain` alone, which only the run read calls, and no server code reads the `prepared_again` it gives. What a round attaches is decided in `manufacturerDatasheetScope`, which matches an earlier file by its manufacturer part's number and digest.
  - Not blocking, all fixed: Added's fixture gave by-hand advice the server no longer gives after a record was kept; an order's steps kept asking after a split when the order was never made; the proposal counted two response fields, not three.
  - **Same class a third time.** Rounds 1 and 2 settled which steps share a set of lots. This one settles what puts a lot in it, so the rule in the design now says both. It is tested directly: a table over values, numbers, clearing and replacing (`nothing-left.service.test.ts`), and the seeded test, where the other lot confirms another value between rounds and no change may ever name a lot that didn't ask for it.
  - **Pass over the fixes:** searched every comparison of a later plan with a step (`git grep -nE "plansAgain|sameFile|\.claims|claim\.plan" -- intake-server/src/review`). An upload to a Part is matched by its Part and file, which is where it goes, so only files for manufacturer parts needed a destination. A refused file whose manufacturer part someone has added by hand since isn't matched to the later round, and is settled by the lot being in that round.

- **2026-12-31, review round 4 (`18dea5f00`, Codex `gpt-6.3-astra`), three blocking:**
  - Pre-existing (#1485), filed as #1717: a later round that plans another value for the same parameter silences this round's change.
  - Introduced: a cleared change whose lot moved to another Part linked to that Part's record.
  - Pre-existing, fixed: the header's Inventory step said done while a stock note's result was unknown. It counted stock lines and attachments only.

- **2026-12-31, split:** four rounds in a row found cases of one question: which change a step is, and which lot still wants it. That needs a definition of its own, so this change no longer asks it. The per-step list of lots, its use on the page, the "clear it in Records" advice, and settling a change by clearing, by a later round or by what InvenTree had are all gone. A step ends only by a kept record or by excluding every lot it could be for. Entries above that describe the removed parts are history. The work is kept on `feat/same-change-per-step` for the follow-up change of that name, which also fixes #1717.
  - **What is left was checked for the same question:** `git grep -nE "wanted_by|stepAskers|clearedInRecords|confirmations\("` finds nothing in the three packages. `linesNeeding` gives every lot that could need a step, so it can only ask too long. A by-hand link reads the step's inputs, its stock item, the create it depends on, or its round's one order.
  - **Contract:** `needs_nobody` is read by `roundNeed` and by Added's advice, and `round_need` by the header and Batches. Both are new to an older tab, so read level 30 stays.
  - **The seeded test's drain stopped on an excluded lot.** With fewer event kinds its seeds excluded a lot while a drained round was sent, and the test took lots back in only once, before draining. The app was right to refuse the lot. The test now includes lots again on every pass.

- **2026-12-31, review round 5 (`608076cb1`, Codex `gpt-6.3-astra`), three blocking and two not.** It found the split clean. The three are one class: a page or count that works out a round's need its own way. The rule is that each reads `roundNeed`, or a field made from it. `grep -rnE "settled_complete|settled_incomplete|neverStarted|round_need"` over the header, attention, review, Batches and Changes code gave every such reader:
  - Introduced, fixed: the header's "+N" left out a complete round that needs checking again (`openGroups`).
  - Pre-existing, fixed: Added's count left out a round nobody queued. The attention read now counts those in `to_queue`.
  - Pre-existing, fixed: an archived batch dropped a by-hand step's advice, so its link fell back to Records (`wayOnNow`).
  - Pre-existing, found by the search and fixed: the header left a complete round that needs checking out of every page but its own batch's (`imports.service.ts`).
  - Not blocking, fixed: the header fixture gave a done Inventory step to a round that needs somebody, and the design said an older tab shows a round as before.
  - The other matches describe a round's own state, not what it needs: Added's titles in `RoundOutcome.tsx`, the runner, dispatch and run commands. `FAILED_RUN_STATES` only splits the rounds `needsSomebody` found into failed and uncertain. `batchState.tsx` reads `round_need`.

- **2026-12-31, review round 6 (`3a1ec46a4`, Codex `gpt-6.3-astra`), two blocking and one not:**
  - Introduced, fixed: excluding a lot silenced a file missing from a Part the round had made. Whether a step goes on something its round made was worked out from claims, and a file's claim is on its upload. `GOES_ON` (`nothing-left.service.ts`) now says it for every kind, and a new kind doesn't compile without a row. Writing it out also covered three kinds the claims missed: a category link on a new category, a supplier part on a new manufacturer part, and an order's issue and completion.
  - Pre-existing, fixed: queuing another check of a complete round hid what the last check had missed, because a check under way withdraws every recovery. `roundNeed` now keeps asking until a check answers.
  - Not blocking, fixed: a by-hand file for a Part an earlier round made had no link, though its file names the Part.
  - Checked for siblings: every reader of `recovery_action` in `run-outcome.ts`. An unknown result already asks while a check is queued. A round that isn't complete reads as running or queued meanwhile, so it says it is at work.

- **2026-12-31, review round 7 (`0cace4175`, Codex `gpt-6.3-astra`), two blocking:**
  - Pre-existing, fixed: the header's Inventory step said done while a stock note's recovery was queued. The earlier fix followed what the round needs, which a queued recovery clears. The step now also needs every one of the round's steps confirmed.
  - Introduced, fixed: a by-hand step linked to a Part since found deleted. Only a step never sent was marked as having lost its record, not one refused or settled. The server now says `destination_deleted` from what any round of the source last found, for a Part, stock item, manufacturer part or order alike. It isn't `parent_deleted`, which an older tab reads as a confirmed step.

- **2027-01-01, review round 8 (`969854839`, Codex `gpt-6.3-astra`), two blocking and one not, all introduced and all in #1518's link.** Added still linked to a deleted Part from the row's "On", told the operator to put a barcode on a deleted item, and lost the explanation once the batch was archived. The page worked out which record a step goes on in three places, so each fix for a deletion reached only some.

- **2027-01-01, #1518 taken out:** its link, `destination_deleted` and the text that a record was deleted are gone, so a by-hand step links as it did before this change. Entries above that describe them are history. #1518 gets a change of its own, where the server gives one answer for the record a step goes on and whether it is still there. The work so far is on `feat/by-hand-destination`.
  - What stays of Added: a step that needs nobody is no longer advised to be done by hand. `GOES_ON` stays too, since it decides what still asks.

- **2027-01-01, review round 9 (`d1e3c96e7`, Codex `gpt-6.3-astra`), one blocking and one not, both introduced.** #1518's removal was clean.
  - Excluding a lot and then splitting it left the round quiet though the new lots were open. Splitting first and excluding both new lots left it asking for good. A lot split or merged since now always keeps its step asking, so no round is hidden. Following it to the lots it went into is which lot wants what, so the second order stays with the rest of #1505 in `same-change-per-step`.
  - The opening of these notes still gave the first scope. Fixed.

- **2027-01-01, review round 10 (`ecdf6c6ab`, Codex `gpt-6.3-astra`), one blocking, introduced.** The header read only "Queued" for a round that left a change unmade while a check of another change was queued. Attention and Batches still said some changes weren’t made.
  - This is round 5's and 7's class again: a reader that asks for the need only in some states. The header now takes the need first, so an import that needs somebody never reads as queued, at work or done. A test covers every state with every need, so the class can't return there.
  - Search: `grep -rnE "settled_incomplete|reportedRunState|round_need|roundNeed|to_queue|needsSomebody|leftUnmade"` over the frontend, intake-server and contracts. Attention, its counts, Batches, the inbox and Added's filter and count already take the need first. Added's status line still says "Queued for the supervised runner" for such a round, which is true of the round, and lists the unmade change under it. The header's progress step still shows the queued check.
  - Before the next round I tried: a queued check beside a refused change, with and without counts and in the popover; a cancelled queued check, which still asks; a recovery that is itself queued, which still reads as failed until it runs; a running round, which needs nobody; and another batch's round, which is set aside as before. With the old rule 15 of the new and changed tests fail.

- **2027-01-01, review round 11 (`a2535b142`, Codex `gpt-6.3-astra`), one blocking and one not, both introduced.** The header fix was good.
  - Added's strip said "0 not made" over a round whose heading said some changes weren’t made, once nobody was needed for them. The strip used the operator's need to count what happened. It again counts what wasn't made, as on main; the need decides only the strip's warning colour, the filter and the order.
  - Siblings, from `grep -rnE "unanswered\(|notMade\(|needsSomebody"`: the strip was the only count of what happened that read the need. A step a later round took up stays out of it, as on main, because that round answers for it.
  - Not blocking, fixed: `needsSomebody` took its type from another function's parameters.

- **2027-01-01, review round 12 (`bd032fc1f`, Codex `gpt-6.3-astra`), none blocking and one not, introduced:** round 11's regression had a later round add the same lot the operator had left out, which the server would report as taken up. The other round now adds another lot, the refused one is excluded in the batch, and the test asserts the exact counts.

- **2027-01-01, review round 13 (`e786d920a`, Codex `gpt-6.3-astra`), none blocking and one not, introduced:** the same test left out `may_prepare_again`, which the server sends beside `needs_nobody` for an excluded lot. Added.

- **2027-01-01, review round 14 (`eee9ba792`, Codex `gpt-6.3-astra`), one blocking and one not:**
  - Pre-existing (#146), fixed: on a page open on one round, which an approval opens, "Needs attention, 1" could show nothing, because it counted every round but filtered the one shown. Found while fixing it: the filter also stayed on from the list, so approving the next round could open an empty page. The filter is now only on the list. A page open on one round shows that round whatever it needs, links to every round and says how many need attention.
  - Introduced, fixed: the excluded lot of round 11's test was missing from the workspace read, which lists every lot with why it can't be added.

- **2027-01-01, review round 15 (`a5ab88c9a`, Codex `gpt-6.3-astra`), none blocking and two not, both introduced and fixed:** "Show every round" went back to the list with its old filter still on, and now clears it. The excluded lot in round 11's test read as reviewed, which the server never says of a lot that can't be added.

- **2027-01-01, review round 16 (`af3d433cd`, Codex `gpt-6.3-astra`), none blocking and two not, both fixed:** the same link on a page for an unavailable round kept the filter on (pre-existing), so both places now share one link. Introduced: round 14's test had a lot its workspace left out.

- **2027-01-01, first full CI run (`36fae9372`):** one failure, in `work.service.match-work.integration.test.ts`. It lists the fields a level 1 tab doesn't get, and `to_queue` is now one. The test says so.

- **2027-01-01, main taken in:** #1757 removed `attachments` from a round's result, so `roundNeed` no longer reads it. The other effects plans are gone with it, and `GOES_ON` still has a row for every remaining kind.

- **2027-01-01, one commit in a new PR:** #1709's first commit message closes #1505 and #1518, which stay open, and a squash merge copies commit messages. The same content goes up as one commit that closes only #1433 and #1510.

- **2027-01-01, review round 17 (`c51dc3853`, #1780, Codex `gpt-6.3-astra`), none blocking and two not, both introduced and fixed:** a comment in `imports.service.ts` still said a round's certainty covers its files, and round 14's test had an unknown result without the issue the server gives every lot then. The test now uses a round that finished short.

- **2027-01-01, review round 18 (`88ae6e207`, Codex `gpt-6.3-astra`), none blocking and one not, introduced and fixed:** the round that finished short had no step to say why. Four rounds in a row found these two tests' data short of something, so both now build their refused round with `fourthRound`, which gives only what the server can.

- **2027-01-01, review round 19 (`e66cead8d`, Codex `gpt-6.3-astra`), one blocking and one not, both introduced:**
  - The header's Inventory step said "Waiting for you" while a queued recovery was all a round had left, though nobody was needed. Round 7's fix made the step read as unfinished, and unfinished reads as waiting. Round 10 settled that an import that needs somebody never reads otherwise; this is the other half. No step waits for the operator unless the import itself does or has failed (`segmentSteps`).
  - Not blocking, fixed: the two Added tests skipped round numbers and used a Part result without two required fields.

- **2027-01-01, review round 20 (`085550079`, Codex `gpt-6.3-astra`), none blocking and one not, pre-existing and left:** a later round never counts as taking up an order that was left as it is, since that one was sent. So its round keeps asking, as every such round did before this change. It is recorded on #1505, which owns what a later round left out.

- **2027-01-01, review round 21 (`138b2b845`, `main` taken in, Codex `gpt-6.3-astra`), none blocking and one not, introduced and fixed:** the lots that were retired and those left out were read one after the other. `main` now pipelines reads that don't need each other (`allAnswered`), so they are sent together.

- **2027-01-01, `main` no longer has read levels:** the fields' read level 30 is gone with them. `to_queue` is always sent, so the contract now requires it. `round_need` and `needs_nobody` stay optional, since each is sent only when it applies.

- **2027-01-01, review round 22 (`e30756f91`, `main` taken in, Codex `gpt-6.3-astra`), none blocking and one not, introduced:** the Changes proof's count of rounds to queue is always 0. It is fixed in `by-hand-step-record`.

- **2027-01-01, delivered by #1780.**

- **2027-01-01, review of the archive (`e004fae25`, Codex `gpt-6.3-astra`), four blocking and one not, all in the wording:** the synced rules said more than the code does. They now leave out a round the runner is working on, tell a kept record from what it ruled out, limit the Batches page to the latest round (#1706), and say what comes before "Waiting to be queued". Round 20's origin above is corrected to pre-existing.

- **2027-01-01, second review of the archive (`4ab027de3`, Codex `gpt-6.3-astra`), two blocking and one not, in the wording again:** the link to every round and its count have conditions, and a queued job outranks "Waiting to be queued" as a running one does. Two rounds found the same kind of fault, so every sentence of the new rules was then read against `roundNeed`, `nothingLeft`, `BatchState` and Added. That found one more: an excluded lot accounts for a step only while no round has it.

## Final open items

All pre-existing:

- \#1505: a change that was cleared or that a later round left out still asks, as does a step for a lot split or merged since, and an order left as it is. Owner: the follow-up `same-change-per-step`.
- \#1717: a later round with another value for the same parameter silences a change nobody made. Same owner.
- \#1518: a step to do by hand links to Records. Owner: `by-hand-step-record`.
- \#1702: nothing records that a step was done by hand in InvenTree, or settles one whose record was deleted there, so its round keeps asking.
- \#1706: Batches says a batch is complete while an earlier round still needs somebody.
