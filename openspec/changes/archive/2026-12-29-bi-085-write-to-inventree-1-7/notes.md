# Implementation notes

Task 1 recorded InvenTree 1.7.8 beside 1.5.0. Task 2 checks the server's version before every dispatch. Task 3 moves `/5` to 1.7. Tasks 4 and 5 remain.

## Changes to the plan

- **2026-12-27T16:05+11:00, task 1 (PR-A):** The oldest supported patch is 1.7.8, the one recorded. Design V1.

- **2026-12-27T16:05+11:00, task 1 (PR-A):** An upgrade doesn't always stop the old server first, so design V2 now covers one that keeps running on an upgraded database.

- **2026-12-27T16:05+11:00, task 1 (PR-A):** `expression(` is the only encoded note text InvenTree changes. Design V4 now gives the exact rule, and notes no longer need BI-043's block on text that reads as HTML.

- **2026-12-27T16:05+11:00, task 1 (PR-A):** InvenTree 1.7.8 answers a deactivated user's role read with no roles, where 1.5.0 fails with a 500. The app denies access either way. Task 4 changes the sign-in check and the spec scenario that expect the 500.

- **2026-12-27T16:35+11:00, task 2 (PR-B):** The supported versions live in the contracts package, not in `CAPABILITY_GATES`, because the page names them too. Design V1.

- **2026-12-27T16:35+11:00, task 2 (PR-B):** A refused token answers the version read with a 401 first. That stays a writer problem, as "Writer identity unconfirmed" requires, and isn't called an unreadable version. Design V2.

- **2026-12-27T18:10+11:00, task 3 (PR-C):** The note's step holds the digest of its HTML, not the HTML. The stock line already holds the text, and a plan is limited to 256 KiB. Design V4.

- **2026-12-27T18:10+11:00, task 3 (PR-C):** The template issue is raised after preparation's reads, not before them. A template created in InvenTree since is then named by its ID, as for any other draft InvenTree already has.

- **2026-12-27T18:10+11:00, task 3 (PR-C):** BI-043's pending specs and design said stock notes are Markdown, part of the stock create and blocked as HTML, and named InvenTree 1.5.0. This change corrects them there, so only one delta updates each requirement.

## Unexpected challenges

- **2026-12-27T16:05+11:00, task 1:** A role without `stock` can still view stock, because InvenTree also grants it through the build and order roles. The user for the missing-view recordings holds only part categories and stock locations.

- **2026-12-27T16:05+11:00, task 1:** `docs/InvenTree API.yaml` was both the current schema and the one the 1.5.0 recordings are checked against. The 1.5.0 tests now read the few statuses they need from `inventree-1.5.0-statuses.json`.

- **2026-12-27T18:10+11:00, task 3:** The 1.7.8 server was new, so its recordings number a category, a template and a link alike. The fake's replay test now maps an ID by the field that names it.

- **2026-12-27T18:10+11:00, task 3:** The `/5` sequence test failed whenever the operator answered that a stock create made nothing. It had no case for that answer, which its default seeds never reached. It has one now.

## Decisions made during implementation

- **2026-12-27T16:05+11:00, task 1:** One script sent the same requests, in the same order, to a new 1.5.0 server and a new 1.7.8 server. Record IDs match, so a difference comes from the version. Comparing with the committed 1.5.0 recordings instead would have mixed in differences between their databases.

- **2026-12-27T18:10+11:00, task 3:** No `/5` capability is provisioned: `insertDesignatedDeployment` and the designation script accept only `inventree-effects/1`, and `owned-fake-effects/5` runs only on databases that tests create. So no retained approval holds the old `/5` manifests, and they changed in place.

- **2026-12-27T18:10+11:00, task 3:** The `/5` fake keeps its file names. Most of its code also answers for `/4`, which stays on 1.5.0 until BI-011 removes it.

## What differs from 1.5.0

Every other recorded request got the same status and the same fields. IDs and dates aside, values matched too. The API root and the user read also gained fields the app doesn't read. Currencies are the same eight, once the server has loaded its rates.

| Request                                                  | 1.5.0                                         | 1.7.8                                                                    |
| -------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------ |
| Parameter template by a non-staff                        | 201                                           | 403                                                                      |
| Stock quantity in a `PATCH`                              | 200                                           | 400                                                                      |
| `notes` in a stock create                                | Stored                                        | Ignored, with a 201                                                      |
| `/api/note/`                                             | 404                                           | Create, read and list                                                    |
| Stock, Part and company records                          | `notes`; stock also `tracking_items`          | Neither field                                                            |
| Company records                                          | -                                             | `is_internal`                                                            |
| Part prices without the pricing role                     | Shown                                         | Left out                                                                 |
| Roles                                                    | -                                             | `pricing`                                                                |
| The role read's `permissions` for the writer             | `stockitemtracking`; add and change on prices | No `stockitemtracking`; only view on prices; add and change on `bomitem` |
| An attachment's `thumbnail`                              | `/media/thumb_<name>`                         | Beside the file                                                          |
| Parameters and attachments of a type the user can't view | Listed                                        | Left out, with a 200                                                     |
| A request outside a sign-in token's scopes               | Answered                                      | 403                                                                      |
| A deactivated user's roles                               | 500                                           | 200, all null                                                            |

Every filter the app sends works on 1.7.8 as on 1.5.0. A filter InvenTree doesn't know is still ignored.

**During an upgrade.** A 1.5.0 database was upgraded to 1.7.8 while its server ran and took requests:

| State                              | API root                                  | Reads                   | Writes                                                                                   |
| ---------------------------------- | ----------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| Migrations running                 | 200, still 1.5.0                          | 200, then 500           | Company creates and barcode links fail first, then stock, Part and parameter writes: 500 |
| Migrated, old server still running | 200, still 1.5.0                          | 500 for stock and Parts | 500, except location and attachment creates, which are stored                            |
| Server stopped                     | Connection refused, or 502 from the proxy | The same                | The same                                                                                 |
| New server started                 | 200, 1.7.8                                | 200                     | 201. The old tokens work, and old stock notes have become notes titled `Note`            |

## What a 400 means on 1.7.8

Each kind was refused on a running server, with a checksum of every table and of the media files before and after. Only sessions, error reports, the task queue and the tables that log a user's last visit were left out. No 400 changed either. The source says the same for what wasn't provoked:

- Stock, Part, company, manufacturer part and supplier part creates are still atomic (`stock/api.py:1287`, `part/serializers.py:985`, `company/serializers.py:206`, `:279`, `:583`).
- Parameters, templates, category links, categories, locations, Part images, tags and barcode links still validate before they save.
- `stock_note` stores nothing on a 400: `Note.save` is atomic (`common/models.py:3338`) and validates before it writes.
- An attachment is still saved twice with no transaction, so a 400 can follow a kept file.
- The audit entry 1.7 saves beside a record raises no validation error, so it can't turn a saved record into a 400 (`audit/signals.py`, `audit/helpers.py`).

What InvenTree changes in a value is also unchanged for every kind BI-043 lists. A note is the one addition.

A tag over 100 characters gets a 500 on both versions. A stock tags update has saved the item by then; a Part create is undone. The app allows at most 100.

## Open items

- Task 3 can start: BI-043's #1434 has merged.

## Review rounds

**Before round 1 (PR-A).** Readers of `inventree-recordings.ts`, found by searching for its name: the 1.5.0 fakes, which `pnpm dev`'s mock also runs on, their suites, and twelve unit tests under `src/`. All use the unqualified exports, which still mean 1.5.0. Readers of `docs/InvenTree API.yaml`, by searching for its name: the backend's test stub (its suite passes on the new routes), the CI path rule, the notices and comments in the 1.5.0 fakes, which now name 1.5.0's schema.

Adversarial pass: sent 300 random texts through the V4 encoding, and separately carriage returns, control characters, direction marks, entities and the longest allowed notes. Only `expression(`, carriage returns, no-break spaces and NUL changed or were refused. Signed in as a deactivated superuser, who also holds no role. Upgraded a server under load.

**Round 1 (PR-A, `d9808cf93`, Opus).** One blocking finding. The currency list was recorded empty, because the new server hadn't loaded its rates, and these notes said nothing else differed. Recorded again and pinned. Smaller findings, fixed: InvenTree's `expression(` pattern also matches three letters outside ASCII, the design didn't say which upgrade was recorded, the guide described `minimal` and the resent requests loosely, and the "same outcome" test didn't compare the requests.

Impact of the fixes: only fixtures, their test and prose changed. No other test reads the 1.7.8 currency recording. The comparison with 1.5.0 now covers methods, paths and query names for every shared recording.

Left: BI-043's proposal still calls `docs/InvenTree API.yaml` version 530, which was true when it was written, and one fake identity server cites shapes the current schema still has.

**Round 2 (PR-A, `135d93a85`, Opus).** Nothing blocking. Three wording points fixed after it, in prose and one comment. V4's pattern now leaves out U+FEFF, which JavaScript counts as whitespace and InvenTree doesn't.

**Before round 1 (PR-B).** Readers searched for by name: `WriterWait`, `writer_identity_`, `dispatch_waiting`, `readApiVersion`, `apiVersions` and `inv-`. Every reader of a wait goes through `isWriterWait`, the contract's union or the page's `WAITING` table, which must name each reason. Recovery and checks use the same dispatch, so they wait too, as design V2 accepts. A cancelled dispatch is settled before the wait is recorded. The token patterns in the local setup still expect the old form and move in task 4.

Adversarial pass: a server upgraded between two attempts, a version with no text, a 502, an echoed token and a 401 at the root; versions with a suffix, a longer series, a missing or extra patch part and padding. An upgrade between the version read and the claim isn't caught, which design V2 accepts.

**Round 1 (PR-B, `c5940af75`).** Nothing blocking. Fixed: the runner's wait-then-apply test and its seeded sequence now include the version reasons; the page's text speaks of the round rather than of Bench Intake, and names the API version; each reason names its check in an exhaustive table; the redaction test plants the 1.7 form. The plan now names the tests that cover the check, since the core flows' own fixtures have no designated server. Filed as Low, both pre-existing: #1480 (a wait logs no cause) and #1481 (a token after a percent escape).

**Before the merge (PR-B).** The fixes change wording, comments and tests only. The page's text is read by its own tests and by the demo, which was recorded again. The runner's sequence passed at the `ci` count. At the deep count it can't finish within its own time limit, which was so before (#1489).

**Before round 1 (PR-C).** Readers searched for by name:

- `stock_tags` and `isStockStepKind`, to find every list of effect kinds. The note is in each: the state, refusal, record, evidence, transport, journal and preview tables on the server, and the lost-record, refusal and outcome tables on the page. The typed tables don't compile without it.
- `details.notes` and `'notes'`. A line's notes are read by the review facts, the limits, the preview, the step's digest and the request. Only the stock create stopped sending them.
- `### Markings` and Markdown. Nothing reads either any more.
- `drafts` in preparation. The template block looks at the drafts a plan still needs, so a Part that an earlier run made brings in none of its templates.

Adversarial pass: notes with leading, trailing and repeated breaks and spaces, entities, line separators and InvenTree's non-ASCII spellings of `expression(`; the longest notes; a line with notes but no tags; a note named on another item; one rewritten, deleted or never stored after its reply was lost; a template created in InvenTree between two preparations; a second lot that needs no template. The seeded sequence ran 180 seeds beyond its default ones. It found the test gap noted above and no fault in the app.

**Round 1 (PR-C, `91fc7d1c0`, Opus).** Two blocking findings, both introduced here and both fixed:

- A note resumed after its item was deleted was sent without a read, so it was confirmed on nothing and the run called complete. My pass had taken this for #1339, which is only the gap of one request. The item is now read before every note, as it is before an attachment, and its 404 rules the note out.
- The `/5` fake kept an item's notes when the item, or its Part, was deleted. InvenTree deletes them.

Smaller findings, fixed: two comments that sat on the wrong function, stale lines in the guides and in BI-043's plan, and one page that called a note's text its "content". The planned flow tests weren't extended. The tests that already go from the operator's notes to the stored one, from a drafted parameter to the block, and through each answer now belong to those flows.

Impact of the fixes:

- Every other step that writes to a stock item reads it first: the link, the tags and the attachment. Searched for `readSupported` and `sendSupported`; no other kind returns early from `cataloguePreconditions`.
- The read's request is a `get_stock`, which `deletedRecords` and the answers' stock reads already know. An item that can't be read stops the run with the note unsent, and it can be resumed.
- The sequence test now checks that a read comes straight before each note, and that no note follows a deletion the read could have seen.
- Anything that deletes an item in the fake goes through `deleteItem` or `deletePart`. Both now take the notes.

Accepted:

- A note whose item is deleted between that read and the send is confirmed on nothing (#1339).
- InvenTree answers the same 404 for a deleted note and for one the token may not view. If the writer loses its stock role while a note's result is unknown, a check would call the note deleted. The designation check requires that role.
- Three or more line breaks in a row become one paragraph break, as design V4 decides.

**Round 2 (PR-C, `918ad7d33`, Opus).** Nothing blocking; every fix confirmed, and both regressions fail without the item read. Since then, only wording in this file and the fixtures guide changed.

**After round 2 (PR-C).** CI's full PostgreSQL tier failed on one count in `deleted-created-records.integration.test.ts`: a `/5` line now also makes its note. Only the test changed.

Merging main brought BI-043's datasheets, which add a step kind of their own at the same places. Both kinds are kept:

- The note's migration was renumbered as main took each number. It merged as `0103` just after another `0103`, so a follow-up made it `0105`. Its list of kinds holds both, since each migration replaces the whole list.
- A datasheet has its own step function. A note still takes the plain create path, so it is left out of `OWN_STEPS`.
- The plan limit stays 420: main's 410 plus one note for each of the ten lines. Datasheets count among the 300 catalogue effects.
- BI-043's "prepare again" (#1485) came with a second merge, and replaced the rule for which refused fields are named. Its rule already covers a note. The table of every step kind now holds the note, so its test checks that a note ruled out by its lost stock is planned again in the next round.
- The search for stock an earlier round may have made compares the request that round sent, which never holds the notes.
- A refused note on stock that was made can't be prepared again, since its line stays claimed. The page still says to add it in InvenTree.

**Rounds 3 and 4 (PR-C, `75199305a` and `1dbfe6865`, Opus).** Both merges are clean. Round 4 asked for a test of a refused note on stock that was made, as the next round sees it, and corrected one sentence above.

**Before round 1 (PR-D).** Departures from design V6:

- An instance from before 1.7 is refused (`inventree_dev_reset_required`) rather than upgraded. Without that, the next `up` after this merge would have migrated the local 1.5.0 database in place, before anyone agreed to the wipe. It is recognised by the form of its tokens.
- The CLI still checks a saved token in full. InvenTree keys the digest with its secret key, which the private state holds, so the CLI works out the same digest.
- `bootstrap.py` has no unit test, since a stub of InvenTree's token model would only repeat this code. It ran for real, below. The unit test covers a second `up` in the CLI.

Run on a throwaway copy of the stack, under its own names, ports and database, since removed:

| Step                                 | Result                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------ |
| First `up`                           | Migrated and seeded in 152 seconds: 110 categories, 158 templates and 22 records     |
| Second `up`                          | Skipped init, kept both tokens, created nothing                                      |
| `up` with a changed bootstrap script | Ran init again and kept both tokens                                                  |
| The writer                           | Not staff. Creating a parameter template: 403                                        |
| An attachment through the proxy      | Same bytes with the reader's and the writer's token. 401 with none or a wrong secret |
| Sign-in check                        | Every check passed, including a 403 outside the token's scopes                       |

Not done until the wipe: 4.3, the sign-in check on the real local stack, and one sign-in through the app (4.4).

Impact: `IMAGE` and `TOKEN` are read only in `tooling/inventree-dev/` and its tests. The token form is in three places, which the contract test and `local-inventree.test.ts` hold together. The importer's default server uses the writer token, so `invimport parameters` needs the admin account there, as the guide now says. `credentials`, `env`, `seed` and `check-sign-in` also stop on an instance from before 1.7. `status` still lists its containers. `down` and `reset` don't read its state, so they still work.

Adversarial pass: an old state with an old image, a wrong secret on a real identifier, a stored token whose owner differs (the query names both), and a root environment holding another server's token, which would win over the admin's password. The seed drops every inherited `INVENTREE_` setting, and its test now plants a token.

**Round 1 (PR-D, `5faccb275`, Opus).** One blocking finding, in the guide: with `INVENTREE_TOKEN` only unset, the importer takes the token in the root `.env` and never uses the admin's password. The guide now says to export it empty. Also fixed:

- An instance whose first init never finished on an earlier image had no tokens to recognise it by, and would have been migrated. It is refused too.
- `status` lists the containers of an instance from before 1.7, which the list of what the wipe deletes needs. The guide names the commands that stop.
- BI-043's design still told the local stack to wipe itself a second time.
- Two comments described the change to the proxy, which every stack that still runs has made.

Impact of the fixes: `madeEarlier` is asked only in `readState`, which every command but `down` and `reset` goes through. A later 1.7 image with tokens still migrates in place, as its test shows. One whose init never finished needs a reset, which loses nothing.

**Round 2 (PR-D, `667cdab75`, Opus).** One blocking finding, introduced here and missed by round 1 and by my own pass. The refusal named the reset command in backticks on stdout, and the guide has a shell evaluate what `env` prints. So on an earlier instance `eval "$(pnpm --silent inventree:dev env)"` would have wiped it. The message now goes to stderr and holds no backticks, and a test keeps both.

Impact of the fix: `readState` is the only function `env` calls that prints anything. Its message is the only one moved. The two others that hold backticks come from `up`, whose output nothing evaluates.

**Round 3 (PR-D, `96c3a8710`, Opus).** Nothing blocking, and no other ordinary command found that wipes a stack unasked. Three small points fixed in the guide and the refusal: a failed `env` no longer goes on to the server in the root `.env`, the advice for an old mock namespace says its reset also wipes the local InvenTree, and the reset command stands on its own line, so it copies cleanly.

## The wipe and what followed (2026-12-29)

- **4.3.** Mitch agreed after seeing what it deletes: everything in the local InvenTree and every intake database on its server. The reset and seed took 2 minutes 23 seconds and gave InvenTree 1.7.8 with 4 Parts, 4 stock items and 110 categories.
- **4.4.** All 45 sign-in checks passed there, the deactivated user's empty roles included. The test owner then signed in through the app, on the approval page and back to Batches.
- **Acceptance.** `/5` wrote to that server in BI-043's qualification: 109 checks made and passed at `4739b6684`, and again at `2275cf129` ([output](https://github.com/MitchReyno/InvenTree-Importer/pull/1524#issuecomment-8152841469)). The execution guide says what it covers and what it doesn't.
- **A deadlock it found.** Recording a write could deadlock with a job claim and stop the round part way. Pre-existing (#58), fixed in #1538.

## Final open items (at archive, 2026-12-29)

This replaces "Open items" above.

**Limits with an owner**

- Writing to any server but the local stack: BI-086 (WM-6). It also designates the real server.
- What isn't qualified on 1.7 is listed in the execution guide.

**Limits with no owner,** each kept as it is unless someone asks for it

- `/4` stays in the code with nothing provisioning it. BI-011 keeps it.
- A server upgraded between the version read and the claim isn't caught (design V2).
- A drafted parameter template must be created in InvenTree by hand on a designated server (WM-3).
- Three or more line breaks in a row in a stock note become one paragraph break (design V4).
- A local stack from before 1.7 can only be reset, not upgraded.

**Open known issues, Introduced by this change.** Each is older, and this change added one more way to reach it:

- **Low:** #1339. A parameter or file could already be stored on a deleted Part. A note can now be stored on an item deleted between its last read and the send.
- **Low:** #1480. A run waiting on the writer check already logged no cause. The version check now does the same.
- **Low:** #1481. Log redaction already missed a token after a percent escape. The pattern for 1.7 tokens has the same gap.

**Open known issues, Pre-existing:** #1489 (the two-run sequence can't finish at the deep count) and #1149 (a failed seed can't say why).

## Sync and archive (2026-12-29)

- **Order.** This change syncs after BI-043, agreed with the session that archived it. BI-011, BI-050, BI-072 and BI-086 change some of the same capabilities, and none changes the same requirement.
- **Roles.** The delta asked for only view on Part categories. BI-043 made add needed too, since `/5` creates categories, so the synced text follows `WRITE_ROLES`.
- **"Runner write credential"** was over 500 characters once merged, so its last two sentences are shorter. The rule is the same.

**Review of the archive,** on `4e2fa0e21` (Claude Opus 5.6): nothing blocks. All Introduced and fixed in the next commit: `/4` was given an owner that keeps it, the three issues above were called Pre-existing, and BI-084 stated PM-5 loosely.
