# Design assessment

## Context and grounding

BI-042 built one write path to a real server: a designated deployment, a runner that checks its writer, and effects confirmed against recorded InvenTree 1.5.0 replies. BI-043 is adding `bench-effects-plan/5` to it. This change keeps that path and moves what it was tested against. The [proposal](proposal.md) lists the InvenTree differences and their sources.

This is a medium change. Most of the work is evidence. The only new behaviour is the version check, the note effect and one blocking issue.

## Goals and constraints

- Nothing is written to a server version that isn't supported, whenever that is discovered.
- BI-042's guarantees stay: one intent and at most one send per request, and an unknown result stays unknown until a read settles it.
- Every InvenTree behaviour relied on is recorded from a running 1.7.x server first. Reading its source, as this plan does, isn't enough.

## Decisions and alternatives

### V1. A supported version is an API version plus a release floor

**Decision.** Each designated capability lists `{ apiVersion, series, minPatch }` in `contracts/src/inventree-versions.ts`, in place of its API version numbers in `CAPABILITY_GATES`. The page names the supported versions from the same table. `inventree-effects/2` lists API 570, series 1.7 and patch 8, the one task 1 recorded. `inventree-effects/1` lists API 530 and series 1.5. `readApiVersion` becomes a read of both `apiVersion` and `version`, which `GET /api/` returns to any caller.

**Why.** API 570 covers nine releases that don't behave alike, so the API version alone can't say what was tested.

**Rejected:**

- *Only exact tested releases.* InvenTree has been releasing about weekly, so most upgrades would stop writes.
- *API version only.* It would accept every earlier 1.7 release. They have known holes, and some have different stock rules.

**Accepted.** A later 1.7 patch can change behaviour before anyone tests it. The reply checks turn most of that into a run that stops and asks, not a wrong record. Mitch accepted this (WM-1).

### V2. The version is checked before every dispatch

**Decision.** `requireDesignatedWriter` (`execution/designation.service.ts`) reads the server's version before the writer's identity, through the same read-only profile, and checks it against the deployment's capability. It throws one of two new waits: `server_version_unsupported` or `server_version_unreadable`. A 401 to the version read stays `writer_identity_unreadable`, because InvenTree refuses an unknown token on every path. The two join `WriterWait` in `review/runner/dispatch-wait.ts`, so the dispatch stays queued, is retried on the existing schedule and starts by itself once the check passes.

**Why.** The version is read only at designation today, so an upgraded server keeps getting writes. The writer check already runs at the right moment, before the claim, and already has a wait the operator sees.

- The designation row keeps the API version seen at designation, as history. The check doesn't compare with it, so a supported upgrade needs no new designation.
- An upgrade in the middle of a run isn't caught until the next dispatch. A stopped server refuses the connection, or its proxy answers 502, so the run's next request fails and stops it. Its recovery is a new dispatch.
- InvenTree's database can also be upgraded while the old server still runs. Task 1 recorded this from 1.5.0 to 1.7.8: the server keeps reporting the old version, and answers most reads and writes with a 500, which stop the run. Location and attachment creates still work, and what they make is stored. A new dispatch would pass both checks in that state, and stop at its first 500. An upgrade between two later releases may break fewer writes.
- A run stopped that way can't be checked or resumed until Bench Intake supports the new version, because InvenTree can't be downgraded. It keeps its lots, and the round says why. That is the safe side of the choice, and this plan accepts it.
- The round names the supported versions, not the one it found. A wait is stored as a code of lower-case letters, and the server menu already shows the server's version.

**Rejected.** *Check before every request.* It doubles the requests to close a gap that an upgrade's restart already closes in practice.

### V3. `/5` moves to 1.7.x in place, and `/4` stays on 1.5.0 until it is retired

**Decision.** No deployment holds a `/5` capability until BI-043's task 8. Until then the `/5` manifests, plan shape and fake change in place: `sourceVersion`, `replyDecoding` and `stockDetails` name 1.7 behaviour. `inventree-effects/1` keeps API 530 so that local work continues. Once the local InvenTree moves, the version rule refuses it there. BI-043's PR-H then offers `inventree-effects/2` for designation, as it already plans. The `/4` fake keeps answering as 1.5.0. BI-011 already plans to remove old effects versions.

**Why.** One wipe moves the local stack to both 1.7.x and `/5`.

**Rejected.** *A `/6` for 1.7.x.* It would keep a `/5` that no server may use.

**If `/5` is provisioned first** (against WM-4), its manifests are sealed into approvals and can't change in place. This design then needs new capability versions and another wipe.

### V4. Stock notes are an effect of their own

**Decision.** `/5` drops `notes` from the stock create body and adds a `stock_note` effect after the item is confirmed. It sends one `POST /api/note/` with the item's model type and ID, a fixed title and the approved text as HTML.

- **Title:** `Import notes`. InvenTree requires one of at most 100 characters.
- **Content:** 1.7 stores a note as HTML, cleans it on save and shows it as HTML. The operator's text is plain, so one pure function encodes it: `&`, `<` and `>` are escaped, a blank line starts a new `<p>` and a single line break becomes `<br>`. The plan holds the text Review showed and the digest of the HTML it sends. Holding both would count long notes twice towards the plan's 256 KiB.
- **Spaces:** HTML collapses repeated and leading spaces, so the encoding writes them as `&nbsp;`, the spelling InvenTree's cleaning keeps.
- **Proposed notes:** `renderStockNotes` (`contracts/src/capture-stock.ts`) writes Markdown headings, bullets and indented blocks, which 1.7 would show literally. It changes to plain headings and lines. `contracts/src/records-stock.ts` finds out whether Examine contributed by looking for the `### Markings` heading, so it changes to ask whether any marking has text. A Markdown converter in the write path isn't worth its risk.
- **What can't be sent:** encoded text that still holds `expression(`, in any case, inside a longer word or with whitespace before the bracket. InvenTree removes it. Its pattern ignores case the way Python does, so in JavaScript it is `/expre[sſ]{2}[iıİ]on[^\S\ufeff]*\(/iu`. Preparation blocks it with the existing `stock_text_unsupported`. Task 1 found no other encoded text that InvenTree changes, apart from the carriage returns, no-break spaces and NULs that `storedText` already removes or replaces. Text BI-043 blocks as HTML no longer has to be blocked in notes, since the encoding escapes it.
- **Confirming:** the reply must name one note on that item, with the title and HTML that were sent. The encoding is chosen so that cleaning leaves it unchanged, which makes an exact comparison safe.
- **Size:** no character encodes to more than six, so the longest notes the app allows (`STOCK_ITEM_NOTES_MAX_CHARACTERS`, about 8,220) stay under 49,500. That fits InvenTree's 50,000 characters and the runner's 64 KiB reply limit.
- **Refused or lost:** BI-043's D11 applies unchanged. A 400 settles the note as refused once its entry in the "what a 400 means" record is proven. A lost reply takes the operator's answer: "I found it", checked by reading that note, or "Nothing was made". No search adopts a note. The row links InvenTree's own list of the item's notes, where the ID can be read, as D11 does for templates.
- **Item deleted:** it settles as the other effects on a deleted record do. InvenTree saves a note for an item that doesn't exist, as it does an attachment, so a 201 doesn't prove the item is there. The item is read just before the note, and its 404 rules the note out.
- **Database:** the operation kind is limited by a CHECK, so a migration adds `stock_note`, after BI-043's 0099.

InvenTree marks an item's first note as its primary one, so the note shows on the item's Notes tab without the app choosing.

**Why.** InvenTree 1.7 has no `notes` field on stock and ignores unknown fields, so a create that sent them would succeed and lose them. BI-043 also records an approximate quantity there.

The transport's list of allowed reads and sends gains the note create and a read of one note by its ID. They are a requirement of their own, because BI-043 has pending edits to the requirements that list the others.

**Rejected:**

- *Put the notes in the packaging or batch field.* That puts text where nobody looks for it, under shorter limits.
- *Attach them as a file.* Searching InvenTree wouldn't find them.
- *Send the plain text.* InvenTree rewrites `&` and `<`, so the reply wouldn't match, and it would show several lines as one paragraph.
- *Settle a lost note by listing the item's notes.* It is a second rule for lost creates, and it can't settle a note that never arrived.

### V5. Drafted templates block approval on a designated server

**Decision.** Preparation adds a blocking issue for a plan that creates a parameter template when the deployment is designated. It names the template and links to its draft. The other catalogue creates (categories, category links and manufacturers) stay allowed.

**Why.** InvenTree 1.7 requires `is_staff` for templates. The same flag also lets a token change InvenTree's global settings.

**Rejected:**

- *Require a staff writer.* It gives the token far more power than the runner needs.
- *Send it and let InvenTree refuse.* The run would stop after its other records were created.

### V6. The local InvenTree moves to 1.7.x

**Decision.** The pinned image moves to the recorded release, and the stack is wiped, not migrated (WM-5).

- **Token format.** A 1.7 token looks like `inv-2-<identifier>.<secret>-<date>`, and InvenTree stores only the identifier and a digest. These places expect the old form and change with it:
  - `tooling/inventree-dev/lib.cjs`: the token pattern and `tokensStillValid`;
  - `tooling/inventree-dev/scripts/bootstrap.py`: it takes a new token's text at the moment of creation and checks a stored one the way InvenTree does;
  - `intake-server/src/dev/local-inventree.ts`;
  - `backend/src/invimport/inventree/local_dev.py`, only because `tooling/tests/inventree-dev-contract.test.cjs` keeps the patterns equal.
- **Log redaction.** `intake-server/src/redaction/log-redaction.ts` recognises only the old form, so a 1.7 token would no longer be caught by its shape. Task 2 fixes this, before any 1.7 token is used by the app.
- **Writer.** `bootstrap.py` makes `intake-writer` a staff user, which would hide a staff-only refusal. It stops being staff, and seeding uses the admin account for what needs it. `docs/development.md` also gives this token to `invimport`, whose parameter command creates templates, so the guide names another account for that.
- **Sign-in.** `sign-in-check.cjs` runs against the new image. Its note that scopes are ignored becomes a check that a request outside the token's scopes is refused. It expects a 500 for a deactivated user's roles, where 1.7.8 answers with none. Every other check passes on 1.7.8.

## State, authority and failure behavior

No new table or column, apart from the operation kind V4 adds. One existing field gains values:

| Field                                    | Meaning                          | Set by                                   | Cleared by                                        | Read by                         | Invariant                                                   |
| ---------------------------------------- | -------------------------------- | ---------------------------------------- | ------------------------------------------------- | ------------------------------- | ----------------------------------------------------------- |
| `manual_dispatch.safe_code` while queued | Why the runner hasn't claimed it | The runner, when a pre-claim check fails | The runner's claim, or the dispatch being settled | Run state, and the round's text | A dispatch with a wait reason has sent none of its requests |

Its CHECK allows only lower-case letters and underscores, which both new reasons satisfy. The operation kinds do need a migration (V4).

- **Authority:** unchanged. The version read uses the runner's read-only profile and needs no gate or intent.
- **Permissions:** the writer's required roles are unchanged by this change. BI-043's task 8 adds add on part categories. A note create needs only change on stock.
- **Compatibility:** no old rows are kept readable. The local wipe is named in the PR that does it.

## Verification strategy

| Outcome or risk                                                   | Evidence                                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.7.x answers as the plan assumes                                 | Recorded fixtures under `intake-server/tests/fixtures/`, checked by the existing recordings test                                                                    |
| The fake behaves as 1.7.x does                                    | The existing parity test, run against the new recordings; each modelled behaviour cites its recording                                                               |
| Version rule                                                      | Unit table: supported, older patch, later patch, other series, development build, missing and malformed                                                             |
| No request but the checks reaches an unsupported server           | Runner integration test, with the server upgraded between two dispatches; the designation functional test                                                           |
| Notes are saved once, shown as approved, and survive a lost reply | Effects integration tests; a table test of the HTML encoding; the `/5` seeded sequence test gains the note create, a refusal, a lost reply and each operator answer |
| Drafted template blocked                                          | Preparation integration test and a component test of the issue                                                                                                      |
| Sign-in works, and its token is limited, on 1.7.x                 | `sign-in-check.cjs` against the local stack                                                                                                                         |
| Approved runs write to 1.7.x                                      | BI-043's task 8 on the upgraded local stack. The fake can't establish this                                                                                          |
| A real external server                                            | Not verified by this change                                                                                                                                         |

Core flows touched:

- `apply-run`: gains the version check and the note effect. The check is covered from waiting to applied once by `runner.service.functional.test.ts`, since the flow's own fixture has no designated server. For the note, `prepare-selection.service.integration.test.ts` goes from the operator's notes to the stored one, and joins the flow's tests.
- `apply-cancel-recover`: a lost note takes the operator's answer. `apply.service.stock-notes.integration.test.ts` covers it and joins the flow's tests.
- `approval-prepare`: gains the template issue. `prepare-selection.service.catalogue.integration.test.ts` covers the blocked path and joins the flow's tests.
- `target-protection`: gains the version rule. `designation.functional.test.ts` covers it against an upgraded server.
- `access-sign-in`: unchanged in code, and proven on 1.7.x by the sign-in check.

## Migration, rollout and recovery

1. Tasks 1 to 3 change nothing on the running local stack, except that task 2's check starts to apply. It passes on 1.5.0 under `/4`.
2. Task 4 moves the local InvenTree. Its volumes and the intake development databases are wiped, with Mitch's yes. `/1` isn't supported there, so `pnpm dev` with a writable local InvenTree refuses to start until BI-043's task 8 designates the stack on `/5`. The two PRs should merge close together. Read-only use and the mock keep working.
3. Going back means the old image and another wipe, because InvenTree can't downgrade a database.

A server that was designated on 1.5.0 can't be moved. It is upgraded first, and then designated in a fresh intake database, as BI-043 plans for `/5`. No external server is designated today.

## Risks and open decisions

- **What was recorded.** Task 1 recorded 1.7.8 only, with plugins off. Later patches and servers with plugins can differ, which the reply checks are for.
- **The "what a 400 means" record.** BI-043 proves from 1.5.0's source that a 400 stored nothing, for each kind. 1.7 saves more alongside a record, such as audit events. A wrong entry would call a saved record "not made". Task 1 checked each kind again on 1.7.8 and the entries still hold ([notes](notes.md#what-a-400-means-on-178)).
- **BI-043's later uploads.** Its PR-F and PR-G may merge after task 1. If so, they record their requests against 1.7.
- **1.8.** It is in development. Supporting it is a new capability entry and new recordings, not a new design.
- **The real server still needs a runner.** Outside `pnpm dev`, no packaged runner writes to an external InvenTree (`tooling/deployment/release.md`, "Designating a writable InvenTree"). No change owns that, and this one doesn't either.
- **Decisions:** WM-1 to WM-6 in the proposal are settled.
