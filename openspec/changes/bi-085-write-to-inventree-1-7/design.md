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

**Decision.** Each designated capability in `CAPABILITY_GATES` lists `{ apiVersion, series, minPatch }` in place of its API version numbers. `inventree-effects/2` lists API 570, series 1.7 and the patch task 1 records against. `inventree-effects/1` lists API 530 and series 1.5 until task 4. `readApiVersion` becomes a read of both `apiVersion` and `version`, which `GET /api/` returns to any caller.

**Why.** API 570 covers nine releases that don't behave alike, so the API version alone can't say what was tested.

**Rejected:**

- *Only exact tested releases.* InvenTree has been releasing about weekly, so most upgrades would stop writes.
- *API version only.* It would accept 1.7.0 to 1.7.6, which have known holes and different stock rules.

**Accepted.** A later 1.7 patch can change behaviour before anyone tests it. The reply checks turn most of that into a run that stops and asks, not a wrong record. WM-1 asks Mitch to accept this.

### V2. The version is checked before every dispatch

**Decision.** `requireDesignatedWriter` (`execution/designation.service.ts`) reads the server's version before the writer's identity, through the same read-only profile, and checks it against the deployment's capability. It throws one of two new waits: `server_version_unsupported` or `server_version_unreadable`. They join `WriterWait` in `review/runner/dispatch-wait.ts`, so the dispatch stays queued, is retried on the existing schedule and starts by itself once the check passes.

**Why.** The version is read only at designation today, so an upgraded server keeps getting writes. The writer check already runs at the right moment, before the claim, and already has a wait the operator sees.

- The designation row keeps the API version seen at designation, as history. The check doesn't compare with it, so a supported upgrade needs no new designation.
- An upgrade in the middle of a run isn't caught until the next dispatch. The InvenTree server restarts during an upgrade, so the run's next request fails and stops it, and its recovery is a new dispatch.

**Rejected.** *Check before every request.* It doubles the requests to close a gap that an upgrade's restart already closes in practice.

### V3. `/5` moves to 1.7.x in place, and `/4` stays on 1.5.0 until it is retired

**Decision.** No deployment holds a `/5` capability until BI-043's task 8. Until then the `/5` manifests, plan shape and fake change in place: `sourceVersion`, `replyDecoding` and `stockDetails` name 1.7 behaviour. `inventree-effects/1` keeps API 530 so that local work continues, and stops being offered for designation when the local InvenTree moves (task 4). The `/4` fake keeps answering as 1.5.0. BI-011 already plans to remove old effects versions.

**Why.** One wipe moves the local stack to both 1.7.x and `/5`.

**Rejected.** *A `/6` for 1.7.x.* It would keep a `/5` that no server may use.

**If `/5` is provisioned first** (WM-4 declined), its manifests are sealed into approvals and can't change in place. This design then needs new capability versions and another wipe.

### V4. Stock notes are an effect of their own

**Decision.** `/5` drops `notes` from the stock create body and adds a `stock_note` effect after the item is confirmed. It sends one `POST /api/note/` with the item's model type and ID and the approved text.

- **Before sending:** it reads the item's notes, so a later read can tell this note from one that was already there.
- **Confirming:** the reply, or a read of the item's notes, must show the exact text on that item.
- **Lost reply:** the note stays unknown and is settled by a read, following the rule `/5` uses for its other lost creates (BI-043's `settle` recovery, in progress as #1434). Not finding the note doesn't prove it was never saved, so it is never resent by itself.
- **Item deleted:** it settles as the other effects on a deleted record do.

InvenTree marks an item's first note as its primary one, so the note shows on the item's Notes tab without the app choosing.

**Why.** InvenTree 1.7 has no `notes` field on stock and ignores unknown fields, so a create that sent them would succeed and lose them. BI-043 also records an approximate quantity there.

The transport's list of allowed reads and sends gains the two note requests. They are a requirement of their own, because BI-043 has pending edits to the requirements that list the others.

**Rejected:**

- *Put the notes in the packaging or batch field.* That puts text where nobody looks for it, under shorter limits.
- *Attach them as a file.* Searching InvenTree wouldn't find them.

### V5. Drafted templates block approval on a designated server

**Decision.** Preparation adds a blocking issue for a plan that creates a parameter template when the deployment is designated. It names the template and links to its draft. The other catalogue creates (categories, category links and manufacturers) stay allowed.

**Why.** InvenTree 1.7 requires `is_staff` for templates. The same flag also lets a token change InvenTree's global settings.

**Rejected:**

- *Require a staff writer.* It gives the token far more power than the runner needs.
- *Send it and let InvenTree refuse.* The run would stop after its other records were created.

### V6. The local InvenTree moves to 1.7.x

**Decision.** The pinned image moves to the recorded release. `bootstrap.py` takes a new token's text from where 1.7 provides it once, when it is created. `sign-in-check.cjs` runs against the new image, and its note that scopes are ignored becomes a check that a request outside the token's scopes is refused. The stack is wiped, not migrated (WM-5).

## State, authority and failure behavior

No new table or column. One existing field gains values:

| Field                                    | Meaning                          | Set by                                   | Cleared by                                        | Read by                         | Invariant                                                   |
| ---------------------------------------- | -------------------------------- | ---------------------------------------- | ------------------------------------------------- | ------------------------------- | ----------------------------------------------------------- |
| `manual_dispatch.safe_code` while queued | Why the runner hasn't claimed it | The runner, when a pre-claim check fails | The runner's claim, or the dispatch being settled | Run state, and the round's text | A dispatch with a wait reason has sent none of its requests |

The column is unconstrained text, so the new reasons need no migration.

- **Authority:** unchanged. The version read uses the runner's read-only profile and needs no gate or intent.
- **Permissions:** the writer's required roles are unchanged by this change. BI-043's task 8 adds add on part categories. Task 1 checks that the note create needs only change on stock.
- **Compatibility:** no old rows are kept readable. The local wipe is named in the PR that does it.

## Verification strategy

| Outcome or risk                                         | Evidence                                                                                                                               |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1.7.x answers as the plan assumes                       | Recorded fixtures under `intake-server/tests/fixtures/`, checked by the existing recordings test                                       |
| The fake behaves as 1.7.x does                          | The existing parity test, run against the new recordings; each modelled behaviour cites its recording                                  |
| Version rule                                            | Unit table: supported, older patch, later patch, other series, development build, missing and malformed                                |
| No request but the checks reaches an unsupported server | Runner integration test, with the server upgraded between two dispatches; the designation functional test                              |
| Notes are saved once and survive a lost reply           | Effects integration tests; the `/5` seeded sequence test gains the note create, a lost reply and a note added by hand between requests |
| Drafted template blocked                                | Preparation integration test and a component test of the issue                                                                         |
| Sign-in works, and its token is limited, on 1.7.x       | `sign-in-check.cjs` against the local stack                                                                                            |
| Approved runs write to 1.7.x                            | BI-043's task 8 on the upgraded local stack. The fake can't establish this                                                             |
| A real external server                                  | Not verified by this change                                                                                                            |

Core flows touched:

- `apply-run`: gains the version check and the note effect. Its functional test is extended.
- `apply-cancel-recover`: a lost note is settled by a read. Its flow test is extended.
- `approval-prepare`: gains the template issue. Its flow test covers the blocked path.
- `target-protection`: gains the version rule. Its flow test is extended.
- `access-sign-in`: unchanged in code, and proven on 1.7.x by the sign-in check.

## Migration, rollout and recovery

1. Tasks 1 to 3 change nothing on the running local stack, except that task 2's check starts to apply. It passes on 1.5.0 under `/4`.
2. Task 4 moves the local InvenTree. Its volumes and the intake development databases are wiped, with Mitch's yes. Local writes are then off until BI-043's task 8 designates the stack on `/5`, so the two PRs should merge close together. The mock inventory keeps working throughout.
3. Going back means the old image and another wipe, because InvenTree can't downgrade a database.

A server that was designated on 1.5.0 can't be moved. It is upgraded first, and then designated in a fresh intake database, as BI-043 plans for `/5`. No external server is designated today.

## Risks and open decisions

- **Unproven facts.** Everything said here about 1.7.x comes from its source. If task 1 finds otherwise, the design and specs change before task 2 starts.
- **Markdown in notes.** 1.5.0 refused some Markdown. 1.7 cleans notes in different code, so task 1 records what it changes or refuses, and BI-043's text rules follow it.
- **1.8.** It is in development. Supporting it is a new capability entry and new recordings, not a new design.
- **The real server still needs a runner.** Outside `pnpm dev`, no packaged runner writes to an external InvenTree (`tooling/deployment/release.md`, "Designating a writable InvenTree"). No change owns that, and this one doesn't either.
- **Decisions for Mitch:** WM-1 to WM-6 in the proposal.
