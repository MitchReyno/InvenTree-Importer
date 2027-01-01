# Design assessment

## Context and grounding

BI-011 deletes code, schema and wording that exist only for versions, rows or peers from before a change. Each part touches a different owner and most wait for a different change, so the complexity is in ordering, spec coverage and data, not in new mechanisms. Overall size XL, delivered as thirteen PRs after PR-A, plus the archive: PR-B M, PR-C S, PR-D S, PR-E M, PR-F L, PR-G L, PR-H M, PR-I S, PR-J S, PR-K L, PR-L L, PR-M S, PR-O M. There is no PR-N (Q7).

Owners touched: Processing and agents (`intake-server/src/processing`, `agents`), Review, Capture and media (`review`, `capture`, `media`), execution and operations (`execution`, `operations`, `dev`), `contracts`, `frontend`, `media-decoder`, `tooling/dev` and `tooling/deployment`. Evidence is in the [proposal](proposal.md#current-behavior-and-evidence); paths below are under `intake-server/src` unless another package is named.

This design keeps decisions, invariants, the meaning of each persisted field, prerequisites, spec dispositions, what each migration refuses, and known traps. It does not list readers, tests, docs or line numbers to change. Two review rounds showed those lists go stale and miss entries; each PR derives them with tools in its first task ("Derived, not planned").

## Goals and constraints

- Each family keeps its current version only; a test of a refusal stays wherever a spec requires that refusal.
- No backfill, dual read or compatibility shim (AGENTS.md "Database contents"). Configuration and unaffected rows stay; applied migrations keep their bytes; a new migration narrows the schema.
- External-effect guarantees stay: deleting a retired deployment row deletes the local record only. Real designated targets (`inventree-effects/1`) are untouched by every PR.
- No PR moves code another planned change deletes or rewrites in the same window (BI-077, BI-042, BI-071, BI-078, BI-079, BI-081 and BI-031 task 9).

## Decisions and alternatives

### D1. One PR per family, ordered by what it waits for

Each PR removes one family and is landable alone: it compiles, passes its tiers and leaves the specs it owns true of the code. Requirements another active change holds can lag the code until PR-Z resolves them ("Deferred spec deltas"), and BI-043's effects lag (D8, Q5) may outlast PR-Z. The proposal's table gives the order; the PR delivery map in [tasks](tasks.md) gives branches and gates. PR-A is the delivered guest-protocol rule (#1144).

Rejected: one sweep PR after every prerequisite (waits for five changes, conflicts with every refactor), and grouping by package (a contract version and its server branches must go together or neither compiles).

The `/6` removal is three PRs so each stays reviewable and each compiles. PR-E changes the frontend while the contracts still carry `/6`: it stops reading `/6`-only fields and stops sending `inventory` in the Start request. PR-F removes every plain lane. PR-G then removes the contracts, Processing and agents branches.

### D2. One version per document; byte-keeping absence goes, meaningful absence stays

For the byte-keeping forks, each document keeps its newest version identifier and writes every field whose absence only kept older bytes unchanged, as an empty array, `null` or `false` as its schema allows:

| Document                | Kept version              | Always written                                                                                                         |
| ----------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Lot review facts        | `manual-lot-review/3`     | `captureContext` (`[]`), `stageInputs`, `mediaDigest`, `supplierDraft`, `locationSource` (`null` when absent)          |
| Part review facts       | `manual-part-review/2`    | `captureContext` (`[]`), `mediaDigest` (`null`)                                                                        |
| Review subject          | `manual-subject-review/3` | Always wrapped, with empty `dispositions` and `predecessorLotIds`. The fact digest dismissals key on keeps its meaning |
| Selection               | `manual-selection/3`      | `records` (`{ locations: [], companies: [] }` when empty)                                                              |
| Media input manifest    | `media-inputs/3`          | `context`, with empty `groups` and `evidenceNotes` when nothing is relevant                                            |
| Capture snapshot (PR-I) | Unversioned fields        | Every field but those below: empty lists, an empty `stock`, `settings_intent` as `null`, a lot's flags as `false`      |

Absence that means something stays. Known cases, each a trap a derivation by literal search would miss:

- `locationDraft` in lot facts: `usesLocationDraft` (`review/model.ts`, called from `review/runs.service.ts`) tests whether the key is present. A lot that takes the draft needs no preparation read receipt when an earlier run already created that location; the approved operation decides the location itself.
- Part `location` in the snapshot: absent means no assignment set or cleared, and Processing reuses the Part schema for its input subject and strips the location on purpose (`withoutAssignedLocation`).
- A lot's `excluded`: the brief treats `lot.excluded !== undefined` as a human edit (`processing/brief/brief.service.ts`), so writing `null` on an untouched agent-created lot would give it human precedence. The records projections also tell an undefined estimate from a cleared one.

Each PR's derivation (below) runs a presence search on every field it makes required: `'x' in`, `hasOwnProperty`, `=== undefined`, `!== undefined`, `??` and optional chaining on that field. A presence reader is a stop condition: the field stays optional, or the PR returns to design.

Keeping the newest identifier is valid because each newest version already admits every case. If a PR finds a newest schema that cannot express the empty case (for example a `minItems`), it bumps the family instead and records why in `notes.md`.

Rejected: bumping every family to a fresh version. It adds contract churn for no reader.

### D3. Spec ordering: unreachable states, written and deferred deltas

Each spec hit is one of:

- **Delta here.** No other active change's delta holds the requirement. This change holds the MODIFIED or REMOVED block, and PR-Z syncs it.
- **Written by a waiting PR.** No holder, or a holder the PR already waits for, but the text depends on what the PR's first task finds.
- **Deferred.** Another active change holds the requirement. The code removal may still land when the requirement then describes a state no configuration reaches. Only PR-Z resolves it, once every holder is archived ("Deferred spec deltas"); until then main's spec can lag the code.
- **Unaffected,** with the reason.

Retired scenarios keep their headings and state the behaviour after the removal, because the validator refuses a MODIFIED block that drops a scenario (as in BI-069).

### D4. What replaces the `media-inputs/2` signal

The producer writes `/2` for an input with a Part attachment and no context; the schema itself also admits a `/2` with no attachments, which only tests build. Processing refuses such an input (`unsupported_processing_input`) by two tests: the version is not `/1` or `/3`, or an attachment's destination is `part_attachment`. Every `/2` the producer writes has a Part attachment, so the destination test covers it, and PR-H keeps that test as the only rule; the `/2` schema goes with `/1`. The Part-attachment refusal already has a test, which must keep passing; the new failing case is a selected media input with no relevant context, which must now be written as `/3` with empty context instead of `/1`.

Rejected: a new field marking Part attachments; the destination already says it.

### D5. Outdated VM image guards: rule, not list

PR-C folds the lane offer's `bench-lane/1` constant into the family rule PR-A added (`guest-services.ts`). The rule still returns the offer's route, which the coordinator logs as outdated.

PR-C also stops accepting the `legacy` evidence format. The format is a header set on each evidence reply by the session tool server (`agents/tools/server.ts`, always `current`), which is built with the coordinator; the coordinator passes it to release preparation and guest staging.
The greeting check tests release support, not the format, so before PR-C a sender could still set `legacy`, though nothing in this build does. PR-C keeps the header, with `current` as its only accepted value.

The outdated reports stay. What asks for each:

| Case                                                                             | Asked for by                                                                                                |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A status connection that greets with an earlier version                          | Main `shared-vm-execution` spec, "Guest image from before the status protocol"                              |
| A guest that connects without an offer (`runner_lane_unbound`)                   | BI-040's `shared-vm-execution` delta, "Older guest image". The main spec still admits it until BI-040 syncs |
| A guest that greets without the lane it was started for (`runner_lane_outdated`) | The same scenario of BI-040's delta                                                                         |
| An earlier relay's plaintext `bench-lane/1` offer                                | BI-040's design, the "Lane offers" row of its protocol table                                                |
| Logging the route once (`noteOutdatedLane`)                                      | No spec; kept so an operator can see why turns wait                                                         |

### D6. What each migration refuses, and the wipe

`pnpm dev:wipe-batches --write` removes every batch and the rows linked to it and keeps configuration tables (`KEPT_TABLES`): profiles, stage instructions, agent settings and the executor deployment tables. No migration deletes batch rows.

The wipe is a manual prerequisite. A migration refuses only what a foreign key references, what a narrowed CHECK checks, and what an explicit check in that migration tests. Nothing guarantees that a reader rejects an older row it finds later: some readers accept older shapes (`usesLocationDraft` unwraps an unwrapped subject, and matching stored digests pass `runs.service.ts`'s checks), and some Capture state is rebuilt, not rejected.

| PR                     | The migration refuses                                                                                                              | It does not catch                                                                                                               | Acceptance                                                                                                                                                                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-B                   | An attempt bound to a deleted profile (FK); a job with stage `reading` or `identifying` (CHECK)                                    | Nothing else: the dropped tables have no writer                                                                                 | Delete the retired profile rows, then narrow both CHECKs, so the new constraints validate                                                                                                                                                                   |
| PR-D                   | Nothing                                                                                                                            | —                                                                                                                               | No wipe                                                                                                                                                                                                                                                     |
| PR-G                   | An attempt bound to `native-agent/2` or `shared-vm-agent/1` (FK); an `inventory` job (CHECK)                                       | A `/6` input or `/5`/`/6` proposal under a kept profile, and a proposal with no `schema_version`, which readers default to `/1` | An explicit check that decodes `processing_input.manifest_bytes` and `processing_proposal.value_bytes` (`convert_from(…, 'UTF8')::jsonb`) and raises, naming the wipe, on a removed input version, a removed proposal version or a missing `schema_version` |
| PR-H, PR-I, PR-J, PR-M | Nothing: documents and recipes are opaque bytes                                                                                    | Every older row                                                                                                                 | Wipe, named in the PR body                                                                                                                                                                                                                                  |
| PR-K                   | Nothing: it drops cutover tables, not deployments                                                                                  | —                                                                                                                               | Drop order only (D8)                                                                                                                                                                                                                                        |
| PR-L                   | A deleted deployment still referenced by an approval or a prepare command (FK; a prepare command can exist before its preparation) | Nothing else: after the `bench-effects/3` rows go, the remaining deployments already satisfy one per target and origin          | FK refusals tested; shared bindings kept (D8)                                                                                                                                                                                                               |
| PR-O                   | Nothing: it strips one key from `agent_settings`                                                                                   | —                                                                                                                               | No wipe                                                                                                                                                                                                                                                     |

A PR that deletes configuration rows lifts that table's immutability trigger only for that statement inside the migration. The remedy for a refusal is in the PR body and `docs/development.md`: stop `pnpm dev`, run the wipe, start again.

Agent settings survive every wipe. PR-O's migration is the only one that changes them (D9).

### D7. Capture intent: the stored batch context stays (Q8, decided)

Mitch decided on 2026-12-23 to keep the batch-level `capture_context` row and its write in the settings save. Deriving it cannot reproduce what readers get today: records carry their own `id`, `version`, `actor_id` and `created_at` into Processing notes and review facts, and the save writes a row only when the context changes. That needs a reader over the settings-intent history, which is larger than the write it would replace.

PR-J removes the pre-intent `settings` and `defaults` capture change kinds. Every field they write has a current writer (`batch`, `batch_settings` or `note`) except the batch-wide default quantity, which nothing in the app has set since Batch settings replaced them. Mitch decided on 2026-12-30 to remove that default too, with the wipe it needs. A lot's own quantity stays, and its `inherit` mode means nobody gave one.

With the old kinds gone, only a settings save writes the batch context, so it is always the one its intent gives. The merge that kept a field's earlier mode goes, as does the mapping from context back to intent: a batch with no saved intent has no context either.

### D8. Effects: machinery first, versions second

PR-K removes the cutover and activation code BI-042 PR-E left, the pre-0065 readers, and the cutover tables. PR-L then removes plans `/1`–`/3`, `bench-stock-plan/1`, `bench-media-plan/1`, the old capabilities and their source, plan, receipt and fake-endpoint paths, moves the fixtures to `/5` (`/4` where a test needs it), replaces `0065`'s partial unique indexes, and drops the eleven journal tables only those plans' runs wrote.

PR-K waits for BI-042 PR-Z: BI-042's `apply-execution` delta keeps the `/2`→`/3` switch scenarios this code serves. PR-K keeps the external activation gate ("Apply external activation gate") and anything it still reads.

Invariants and traps:

- **Drop order.** `executor_run_retirement` and `executor_effects_switch` reference `executor_effects_cutover`; drop them first.
- **Claim grants.** `executor_target_claim`'s grants are applied only while `executor_effects_cutover` exists (`ifRelation`). `/4` designation and ownership read and insert claims, so PR-K makes those grants unconditional before dropping the table, and tests designation and an apply under the restricted roles.
- **Shared bindings.** `executor_target_claim` (immutable, one per target) and `executor_origin_target` (one per listener) are shared by every deployment of a target, whatever its build. PR-L never deletes them.
- **Uniqueness.** `0065` allows one `bench-effects/3` and one other deployment per target and origin. Once PR-L deletes the `bench-effects/3` rows, the other index already holds; PR-L makes it unconditional and drops the `/3` one. No duplicate state is reachable, so no duplicate check is needed. The test is a `/3` plus `/4` pair that leaves one survivor.
- **Read-only verification.** The read-only `verify_attachment` entry serves an earlier run only after the switch (`earlier_build_fenced`). PR-K removes it: `/4` and later runs are checked through the ordinary writer, and the "Apply single physical writer" delta says so.
- **`owned-fake-media/1`.** `/4` sends attachments without it. It survives in the `pnpm dev` profile, the media source, the media plan, the receipt contract and the attachment fake. PR-L removes each path; `dev/state.ts` refuses a profile that names it, and the developer starts a fresh mock namespace.
- **Journal tables.** `executor_intent`, `executor_result`, `executor_effect`, `executor_verification`, `executor_recovery`, `executor_attachment` and its `_recovery`, `_intent`, `_result`, `_effect` and `_verification` tables held only the runs of stock and media plans, and the `/1`–`/3` stock attachments. Every row in them belongs to an approval of a retired deployment, so the foreign key refuses the migration before it drops one that holds data.
- **Stage effects.** The `/3`-named stage-effects code is not legacy: `/4` stage effects run through it. PR-L changes only its `/3`-only version tests.

### D9. Read levels, write levels and the Inventory model selection

PR-O removes `api/read-level.ts`, `READ_LEVEL` and its header, and every "older server" fallback, after BI-032 and BI-040 have synced. It makes required only the fields that an older server or a read level withheld. Optional fields whose absence means something stay optional, such as the literal-`true` flags their producers omit when false.

What stays (Mitch, 2026-12-22, Q3): the `legacy` server mode in `frontend/src/test/app-feature.tsx` and its tests; `CLIENT_LEVEL`, `HISTORY_HEADER`, `UPDATE_REQUIRED_HEADER` and the server's write gate; the frontend's history-less fallback and `update_required` latch. Accepted limit: a tab rolled back to a server older than PR-O's fields fails schema validation on the reads that carried them.

PR-O also removes the Inventory model selection: `inventory` in `AGENT_SETTINGS_STAGES`, its picker, and a migration that strips the key from stored `stage_selections` and keeps every other selection. It waits for BI-077's cutover (its PR-D) as well as the two syncs, because until then `/6` Inventory work resolves its model from that saved choice.

**Write-level rule.** BI-028's active `live-updates` delta, "Writes from an outdated client are refused" (not yet synced to main), requires a server whose write contract changes to change its levels, and BI-034's design records Mitch's decision that success responses count, additive changes included: an old tab that cannot decode a committed write's response reports a failure for a write that landed. So a PR moves `CLIENT_LEVEL` when its effective write contract changes, or when what a write means changes. The effective write contract is BI-034's effective write-contract projection ([BI-034 design](../../bi-034-catch-version-skew-early/design.md), "The client level is tied to a ledger of effective write contracts"), which defines the operations, parts and schemas it covers, `ErrorDto` included. This plan does not restate it, so the two cannot differ. The route checks the level before parsing the body.

There is no hand-predicted table: each PR's derivation regenerates contracts and computes that projection of `contracts/generated/openapi.json` at its base and at its head, with BI-034's ledger test once it has landed and by the projection's definition before then. A difference without a level move is a stop condition. A frontend producer change ahead of a narrowing (PR-E before PR-G) does not by itself remove the move. Expected outcomes, derived by trial for the two PRs that start next:

- **PR-H: no move.** Removing `media-inputs/1` and `/2` from `MediaInputManifest` leaves `openapi.json` identical, so the projection, `ErrorDto` included, is unchanged; the review fact, subject and selection versions are not in contracts, and no write's meaning changes.
- **PR-M: move.** Removing `documentary-crop/1` narrows `MediaRecipe`, `MediaVersion`, `MediaSnapshot`, `MediaReceipt` and `MediaEdit`, reaching `POST /api/v1/batches/{batchId}/media/commands` (request and 2xx) and `POST /api/v1/batches/{batchId}/media/originals` (2xx). `ErrorDto` is unchanged.

A move changes only the constant in `contracts/src/client-level.ts`: its readers (`client-policy.ts`, `intake-server/src/api/client-level.ts`, `intake-server/tests/support/client-level.ts`, `frontend/src/test/fake-intake.ts`) and tests use it symbolically or as `CLIENT_LEVEL ± 1`. If BI-034's ledger (`contracts/tests/fixtures/client-write-levels.json`) has landed by then, the PR appends an entry. GET responses are outside the write level. PR-B and PR-G remove required fields from them (`lane_occupied`, the `/6` fields), and PR-O sends every tab the fields the read levels used to withhold, which an older tab's strict schemas reject as unknown; either way an open older tab fails response validation until reload. That is accepted, as for Q3, and each PR body says so.

### D10. Operator rotated crops keep `documentary-rotated-region/1` (Q7, decided)

Mitch decided on 2026-12-23 to keep `documentary-rotated-region/1` as the operator recipe, reversing Q2. It is current, not legacy: the crop dialog produces it, it holds the drawn selection exactly (centre and size in micropixels, any angle), and it shares the sampler (`sampleRotatedWindow`) with `bench-intake-view/2`. Giving `/2` that representation would change a shape agents write in stage outputs and image tools. PR-N and its `capture-media` delta are dropped. PR-M still removes `documentary-crop/1`.

## Derived, not planned

The design does not list each removal's readers, tests, docs or lines. Each PR's first task derives them from the code at its base and records every hit, with its disposition (remove, rewrite, keep and why), in `notes.md` before the real change:

- **Trial removal.** Delete the identifier, field, type, table or schema branch, then run `pnpm typecheck` (or each package's typecheck: contracts, intake-server, frontend, media-decoder). Each error is a reader.
- **Searches beyond literals.** Search by field name, type name, table and column, the enclosing schema or union (for example every schema that embeds `MediaRecipe` or `MediaDerivedRecipe`), and the camel-case schema object, not only the version string. Include `tooling`, `docs`, `openspec/specs` and package READMEs.
- **Presence and absence.** For each field the PR makes required or removes, the presence search in D2.
- **Database.** Grants (including `ifRelation` blocks keyed on a dropped relation and row locks that need an `UPDATE` grant), foreign keys in both directions, CHECKs, triggers and functions on dropped tables, `table-ownership.json`, `tooling/dev/wipe-batches.cjs`.
- **Tests.** The fast suite after the trial removal, then the integration and functional files that reach each changed file (from `pnpm test:obligations` and the search). Each failing test is classified: dedicated to the retired version (delete), mixed (keep its current-format part and its refusal controls), or pinning bytes or digests (rewrite with independently computed expectations, not the code's own output).
- **Frontend producers and the write level.** Every request the frontend sends that carries the removed value. Regenerate contracts and compare the effective write-contract projection of `contracts/generated/openapi.json` with the base (D9).

A PR stops and returns to design when its derivation finds: a presence reader of a field it would make required; a current producer of a value it removes; a reader that needs the removed state for a behaviour a spec requires; a difference in the effective write-contract projection without a level move (D9); or a migration refusal different from D6's table.

## Known traps

Traps a derivation would not surface on its own, by PR:

- **PR-B.**
  - The lane row stays as the actor's start, cancel and Start fresh lock. `SELECT … FOR UPDATE` needs an `UPDATE` grant on some column, and `UPDATE(attempt_id)` is the only one. Replace it with `UPDATE(actor_id)` plus an immutability trigger; a row lock fires no `UPDATE` trigger.
  - `lane_occupied` is always false today, because nothing writes `processing_lane.attempt_id`. A test that "a foreign slot doesn't count" already passes, so the failing test is the removal itself: a contract test that the field is gone, and a migration test that the column and tables are gone.
  - `require_processing_dependency_order()` goes with `processing_dependency`.
  - The `batches` prop of `AgentSessions` has many test callers whose fixtures carry the batch titles and lot membership assertions use. Move them onto the normal display data before removing the prop.
  - Some integration tests mix retired profiles with current checks (stored profile lists, profile digests, refusal controls). Keep the current part.
- **PR-C.**
  - The coordinator destroys the socket after release preparation throws. A test of a refused `legacy` reply followed by a successful `current` one needs a separate turn.
  - Evidence tests built on `legacy` also cover repeated and large transfers, owner-only permissions, provider guidance, write errors and digest mismatches. Rewrite them on `current` with a delivered digest; delete only the format cases. Keep the zero-grant assertions.
- **PR-E.** The `/7` Start request from `ProcessingWorkspace` sends `['research', 'images', 'inventory']`. PR-E drops `inventory` from it and keeps the request's retry key; the server already filters unsupported stages.
- **PR-G.**
  - Proposal values are `processing_proposal.value_bytes` (`bytea`); SQL must decode them. A missing `schema_version` is a removed case (D6).
  - The failing Start test is `['research', 'inventory']` answered with 400 `invalid_request` and no jobs, not an Inventory-only request, which `/7` already refuses with 422.
  - `ProcessingConfig.syntheticRoute`'s test-only `bridge` value and the claim's `bridge` wait (marked `TODO(BI-011)` by BI-077) and `tests/fixtures/web-bridge.ts` go with `/6`; `processingFixture` moves to `/7`, and `manualFixture` to no Processing profile unless a test asks for Match ([#1455](https://github.com/MitchReyno/InvenTree-Importer/issues/1455)).
- **PR-H.**
  - Digest pins (`review/model.vectors.test.ts`) need new expected values computed independently of `materialize`, for example from hand-built canonical bytes. Keep the dismissal, lineage and preparation cases.
  - Operator review assumes the review digest equals the fact digest for an unwrapped subject. Always wrapping breaks that; use the fact digest where the fact digest is meant.
  - `locationDraft` stays optional (D2).
- **PR-I.** `lot.excluded` and the estimate fields stay optional where absence is read (D2).
- **PR-J.** The change kinds carry edits other kinds now write; only the default quantity has no other writer (D7).
- **PR-K, PR-L.** D8's traps.
- **PR-M.** The decoder applies a clockwise quarter turn after extraction, while a rotated region turns its window the other way. A test moved from a one-quarter-turn crop to a rotated region needs `rotation_millidegrees: 270000`, not `90000`, for the same content. Keep the 400 × 500 window centred at (350, 250) and the 256 × 320 thumbnail, and assert orientation as well as size. The decoder validates its input schema before dispatch, so the refusal test goes through the decoder protocol, not only the contract.
- **PR-O.** The BI-077 prerequisite (D9).

### Spec traps

Found in the deferred rows by review rounds 3 to 5, each checked against the code:

- **Lead jobs still supersede at once.** "Processing job and attempt identity" puts lead jobs and earlier inputs in one sentence. A `/7` lead restart still supersedes the prior attempt and creates the next numbered attempt at once (`processing/sessions/session-replacement.service.ts`); only `/7` lot stages wait unclaimed. Remove only the earlier-input condition.
- **API-key tool turns keep raw text.** BI-029 allows text for an API key "on the host or a direct VM guest". `/7` API-key turns run in the isolated tool worker and keep text too (`agents/session/session-raw-output.ts`, `agents/shared-vm/raw-output-trailer.ts`). Removing the direct guest must restate the allowance for the tool worker, keeping redaction and the subscription limits.
- **BI-034 defines manifest revisions by `/6` schemas in normative text,** not only in scenarios. Restate cumulative validation and guest and tool-worker agreement on `/7`. Its connection wait is 45 s for a tool worker and 15 s otherwise in its text; PR-F removed the 15 s case with the plain lanes, so `peerWaitMs` in `agents/shared-vm/coordinator.ts` is 45 s for every turn.
- **BI-071's "earlier pipelines SHALL keep it"** in "Doubtful values block approval" is normative text beside its scenario; both go, and the `/7` quantity rules stay.
- **"No Inventory session"** in "Examine stage and parallel successors" is `/7` behaviour and stays.
- **The VM connection wait has two holders.** BI-032 and BI-034 both modify "A turn without a free VM connection goes back to the queue", and BI-032's owner drops its scenario "No relay for a route without tools or a subscription" before it syncs, as BI-077 synced first. BI-032 also adds that a turn whose claimed connection closes before its command is sent fails with `agent_vm_unavailable` (`agents/shared-vm/coordinator.ts` checks `socket.destroyed` before sending); that rule and the 45 s tool-worker wait stay.
- **`native-agent/3` survives.** BI-077 adds `native-agent/3` as the host profile, so host routes (API-key raw text on the host, the host profile's credential dialog) stay; only `native-agent/2` goes.
- **BI-034's `/6` stale-storage requirement retires whole.** `/7` refuses a stale publication before storage (`processing-stage-pipeline`), so if it reaches main it is REMOVED, not restated on `/7`. BI-034's notes plan to drop it before sync; then it is absent from main and already resolved.
- **BI-028's "Lane occupancy outside the subscription"** shows another target context's lane release through the aggregate flag. After PR-B a foreign target's slot release never changes this target's header, so the scenario must exercise a release with an in-scope slot.

## Spec dispositions

Searches ran on 2026-12-22 and 2026-12-23 over `openspec/specs` and every active change's deltas, including the BI-077 and BI-078 to BI-081 plans (on their branches then, merged to main since), by version and profile string and by behaviour: the Inventory stage and step, earlier inputs and pipelines, the plain and synthetic routes, lanes and the aggregate lane flag, legacy formats, outdated guests, rollback and older images, older builds and read levels, rotated recipes, byte stability, cutover and earlier runs.

### Deltas in this change

| Capability and requirement                                                                                                                                                | Operation | PR   | Why                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | ---- | ---------------------------------------------------------------------------------------------------------- |
| `header-workflow-status` "An idle summary needs proof"                                                                                                                    | MODIFIED  | PR-B | The aggregate lane flag goes; only slots in the batch's target context count                               |
| `header-workflow-status` "The summary names what needs attention"                                                                                                         | MODIFIED  | PR-B | A cut work list drops the counts only when the read doesn't count the batch's steps                        |
| `processing-lot-forming` "One Examine lead session per batch"                                                                                                             | MODIFIED  | PR-B | The saved-default condition applies to provider profiles only                                              |
| `review-records` "Steering routed to the proposing step"                                                                                                                  | MODIFIED  | PR-B | "When agent sessions don't exist" is unreachable                                                           |
| `review-workspace` "Review map"                                                                                                                                           | MODIFIED  | PR-B | Same                                                                                                       |
| `processing-coordination` "Processing durable command dispatch"                                                                                                           | MODIFIED  | PR-B | Delivery has no predecessor check once `processing_dependency` goes                                        |
| `processing-agent-sessions` "Configurable VM evidence delivery"                                                                                                           | MODIFIED  | PR-C | The `legacy` format is refused                                                                             |
| `shared-vm-execution` "Tool workers negotiate evidence release confirmation", "Guest-staged evidence matches the delivered image"                                         | MODIFIED  | PR-C | Same                                                                                                       |
| `shared-vm-execution` "Status reads never change the guest" ("Older image after an upgrade")                                                                              | MODIFIED  | PR-D | An older store is neither imported nor rebuilt                                                             |
| `header-workflow-status` "Stage rows in workflow details"                                                                                                                 | MODIFIED  | PR-E | No Inventory row                                                                                           |
| `review-records` "Locations view"                                                                                                                                         | MODIFIED  | PR-E | No Inventory ask box                                                                                       |
| `processing-workspace` "Inventory step page", "Inventory session drawer"                                                                                                  | REMOVED   | PR-E | Only `/6` batches had the step                                                                             |
| `batch-navigation` "Second tab row"                                                                                                                                       | MODIFIED  | PR-E | Processing's tabs end with Match                                                                           |
| `development-launcher` "Launcher brings up the VM, tunnels and relays"                                                                                                    | MODIFIED  | PR-F | Relays take no built-in tools flag: every lane has the tool worker                                         |
| `capture-records` "Capture selection modes and history"                                                                                                                   | MODIFIED  | PR-J | A batch has no default quantity; an inheriting default is refused as an invalid edit                       |
| `capture-media` "Media full-resolution crop source"                                                                                                                       | MODIFIED  | PR-M | A documentary crop has the output size its recipe states; the quarter-turn swap was `documentary-crop/1`'s |
| `processing-workspace` "Processing overview", "The brief on the session page"                                                                                             | MODIFIED  | PR-E | No Inventory state; every session has a brief                                                              |
| `processing-stage-pipeline` "Structured catalogue proposals"                                                                                                              | REMOVED   | PR-G | `native-agent/2` proposal shape                                                                            |
| `processing-stage-pipeline` "Successors start on a stable identity", "Superseded values invalidate relying proposals immediately", "Evidence removal and restore notices" | MODIFIED  | PR-G | Earlier input and Inventory wording go; PR-G checks the `/7` consumer wording first                        |
| `processing-agent-sessions` "Stage sessions get only live groups' instructions"                                                                                           | MODIFIED  | PR-G | The `/6` branch goes                                                                                       |
| `processing-agent-sessions` "Typed stage outputs"                                                                                                                         | MODIFIED  | PR-G | Earlier profiles no longer publish their proposal versions                                                 |
| `processing-coordination` "Processing start command"                                                                                                                      | MODIFIED  | PR-G | Earlier-input start and Inventory go                                                                       |
| `processing-match` "Approval checks the latest search", "Validation searches are preparation reads"                                                                       | MODIFIED  | PR-G | No configuration or batch from before `/7`                                                                 |
| `approval-preparation` "Confirmed images and gap fills become effects"                                                                                                    | MODIFIED  | PR-G | The retained `/6` lot cannot exist                                                                         |
| `inventory-target-protection` "Target writes only to owned or designated targets", "Target protected loopback grouping"                                                   | MODIFIED  | PR-K | Only `127.0.0.1` is writable for an owned target                                                           |

### Deltas a waiting PR writes at its start

| Requirement                                                                                                                                                                                                                                                                                                                                                                                              | PR   | Why                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---- | -------------------------------------------------------------------- |
| `apply-execution` "Apply single physical writer" ("Read-only verification beside the writer")                                                                                                                                                                                                                                                                                                            | PR-K | Depends on whether the read-only entry outlives the switch (D8)      |
| `apply-execution` "Apply supported capability scope", "A record proven deleted takes no more writes", "An effect on a deleted record settles", "Apply values InvenTree rewrites"; `capture-media` "Media attachment selection"; `changes-commit` "Added", "Added stock checks follow the run's plan"; `approval-preparation` "Parameter fills create or update", "Changes an earlier round already made" | PR-L | BI-042 and BI-043 are archived, so no other change holds them        |
| `app-settings` "Agent settings section" (Inventory among the steps)                                                                                                                                                                                                                                                                                                                                      | PR-O | Held by BI-040; PR-O waits for its sync                              |
| `processing-agent-sessions` "The server works out how each session continues" ("or Inventory")                                                                                                                                                                                                                                                                                                           | PR-O | Held by BI-032; PR-O waits for its sync                              |
| `app-settings` "Model list read again by hand"; `processing-agent-sessions` "Every surface renders the session's continuation" (read levels)                                                                                                                                                                                                                                                             | PR-O | BI-040 and BI-032 are archived, so PR-O writes them rather than PR-Z |

### Deferred spec deltas

The table names what to check, not the wording: the holders' text can still change. Only PR-Z resolves these rows, so no code PR races a holder's sync or archive.

- **Code PRs write no delta for these rows.** A code PR whose spec search finds a new hit in another active change's delta records it in `notes.md` as a new row.
- **Changed on 2027-01-02, at Mitch's choice.** PR-Z did not wait for the last four holders. For a row whose holder is active, it corrects main and the holder's own delta together, so the holder's sync can't bring the old text back.
- **PR-Z starts a row only when every holder is archived,** not just synced, so a holder's conditional archive edits (such as BI-032's dropped scenario) have already run. Holders are derived, not taken from the table: PR-Z searches every active change's spec deltas and plans for a block on, or an archive task editing, the requirement. The table lists the holders known on 2026-12-23.
- **Four outcomes, per requirement.** PR-Z reads the requirement in main as it stands, normative text and every scenario, and records exactly one outcome for each requirement (a grouped row gets one line per requirement):
  - **Already resolved:** nothing in it describes a removed family, or it is absent from main (never synced, or dropped by its holder). Record the check; write no delta.
  - **MODIFIED:** some behaviour survives. Remove only what describes the removed version, profile or route, restate every behaviour that survives on a kept route, and keep retired scenario headings with the surviving behaviour (D3).
  - **REMOVED,** with Reason and Migration: the requirement is in main and describes only the removed family.
  - **Not a requirement** (a Purpose, for example): edited by the change that owns it, named in the row.
- **Whole delta.** PR-Z also searches each holder's archived requirements by version, profile, route and schema, not only the named one, and adds any new hit as a row.
- **Stop conditions.** A clause left describing a removed family, or a kept route left without its rule, returns PR-Z to design.
- **Accepted limit.** Until PR-Z, main's specs can describe removed versions or routes for these rows while the code no longer has them. The overlap check compares deltas, not code, so it does not flag this. BI-043's effects lag (Q5) may stay open past PR-Z; every other row blocks PR-Z until resolved.

The traps found in these rows are under "Known traps", "Spec traps".

| Requirement                                                                                                                                                                                          | Holders known on 2026-12-23                         | Removed family                               | Removed by |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------- | ---------- |
| `processing-stage-pipeline` "Examine stage and parallel successors"                                                                                                                                  | BI-077                                              | `/6` input                                   | PR-G       |
| `processing-agent-sessions` "Session tool boundary", "Waiting does not hold capacity", "Instructions describe the VM web tools"                                                                      | BI-077                                              | `native-agent/2`, `shared-vm-agent/1`        | PR-G       |
| `shared-vm-execution` "Scoped guest execution and tool access", "Host sessions keep no built-in tools"                                                                                               | BI-077                                              | `native-agent/2`, `shared-vm-agent/1`        | PR-G       |
| `development-launcher` "Processing switches select the profile"                                                                                                                                      | BI-077                                              | `native-agent/2`, `shared-vm-agent/1`        | PR-G       |
| `processing-coordination` Purpose (not a requirement)                                                                                                                                                | BI-077 (its task 6.3)                               | `native-agent/2`, `shared-vm-agent/1`        | PR-G       |
| `processing-coordination` "Processing job and attempt identity"                                                                                                                                      | `revalidate-stale-lots-in-session`                  | `/6` input                                   | PR-G       |
| `processing-stage-pipeline` "Selective rework from answers and edits"                                                                                                                                | `revalidate-stale-lots-in-session`                  | `/6` input                                   | PR-G       |
| `review-records` "Agent values fill records by their outcome"                                                                                                                                        | BI-071                                              | `/6` proposals                               | PR-G       |
| `approval-preparation` "Doubtful values block approval"                                                                                                                                              | BI-071                                              | `/6` input                                   | PR-G       |
| `processing-lot-forming` "Agent-attributed lot writes stay within draft authority"                                                                                                                   | BI-071                                              | `/6` input                                   | PR-G       |
| `provider-runtime` "Provider default sealed at queue time"                                                                                                                                           | BI-040                                              | `native-agent/2`                             | PR-G       |
| `app-settings` "Credential changes held until the page saves"                                                                                                                                        | BI-040; BI-077 (renamed the profile when it synced) | `native-agent/2`                             | PR-G       |
| `processing-agent-sessions` "VM turns carry their raw output", "Provider credentials never enter raw output"                                                                                         | BI-029                                              | Plain lanes                                  | PR-F       |
| `processing-agent-sessions` "Outcome reports reach the agent through the host response"                                                                                                              | BI-034                                              | Plain lanes                                  | PR-F       |
| `processing-agent-sessions` "A turn without a free VM connection goes back to the queue"                                                                                                             | BI-032, BI-034                                      | Plain lanes                                  | PR-F       |
| `processing-agent-sessions` "A `/6` proposal with a superseded source is stored stale"                                                                                                               | BI-034                                              | `/6` input                                   | PR-G       |
| `shared-vm-execution` "Guests advertise a cumulative manifest revision" and the rest of BI-034's delta                                                                                               | BI-034                                              | `/6` input, plain lanes                      | PR-F, PR-G |
| `shared-vm-execution` "API keys kept in the guest"                                                                                                                                                   | BI-040                                              | Plain lanes                                  | PR-F       |
| `inventory-target-protection` "Target effect capability gating", "Target semantic read allowlist"; `apply-execution` "Apply unknown outcomes block further creates" ("Exact keys a run may look up") | BI-005                                              | Effects `/1`–`/3`, the stock and media plans | PR-L       |
| `processing-agent-sessions` "Resume idle sessions for pending input"                                                                                                                                 | BI-072                                              | The drain fence                              | PR-B       |
| `live-updates` "Live client reconciliation and polling fallback"                                                                                                                                     | BI-028                                              | The aggregate lane flag                      | PR-B       |

### Unaffected hits

- `live-updates` "Live authorized channel" (BI-028's delta), "Protocol mismatch": the refusal stays.
- `shared-vm-execution` "Relays carry concurrent turns", "Relays start guests only on demand", "Read-only provider sign-in status", "Model lists read without a provider turn" (BI-040, BI-034): their older-image cases are relay admission, greeting, status and catalogue protocol cases, which stay after PR-D. PR-D's older-store change is the "Status reads never change the guest" delta. BI-034 and BI-040 conflict on the older relay: BI-034's "Relays start guests only on demand" admits a connection that starts with TLS, while BI-040 refuses that relay's ready guest. The implemented refusal (`runner_lane_unbound` in `agents/shared-vm/coordinator.ts`) stays; BI-040's task 12.2 reconciles the two deltas, and PR-D does not.
- `capture-media` "Media immutable derived crops": its "Rotated region" scenario names `documentary-rotated-region/1`, which stays (Q7); `documentary-crop/1` is named nowhere.
- `processing-agent-sessions` "Questions carry pictures": question figures keep `bench-intake-view/1`.
- `processing-agent-sessions` "VM web tool sessions run under the stage profile": its refusal of retired profiles stays, through the configuration check.
- `processing-agent-sessions` "Legacy conversation compatibility": any pre-policy conversation, not a retired version.
- `processing-match` "Lots the operator adds"; `processing-workspace` "Processing › Match"; `processing-stage-pipeline` "Evidence-based currentness", "Identify first when nothing can be searched"; their `/7` conditions stay true of every batch.
- Session slots and relay lanes (`header-workflow-status` "Active-agent occupancy and scoped freshness", `provider-runtime` "Restart with an occupied lane" and BI-029's "Provider bounded supervision and reap", BI-040's "Relays carry concurrent turns", "Held capacity writes need the supervisor lock", `ui-design-system` "Research lanes") stay.
- "Inventory" as the InvenTree target (`header-connection-status`, `import-request-observation`, "Protected destinations come from the deployment").
- `capture-records` lineage predecessors are lots, not attempts.
- Redirects, the legacy subject link, retired launcher names and the WebGL fallback: kept (proposal non-goals).
- `durable-import-execution`, `digikey-durable-import`: the Python importer's "legacy" path.
- `approval-preparation` byte-identical facts and fact-digest dismissals: true after D2; digests change once, at the wipe.
- Other "earlier run" hits: an earlier run of the same version.

## State, authority and failure behavior

Persisted state this change alters, after the owning PR has merged:

| Field or object                                                                                                                   | Meaning                                                                | Set by                        | Cleared by                                                                                                               | Invariant after                                                                 | PR         |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ---------- |
| `processing_dependency`, `research_receipt`, `require_processing_dependency_order()`                                              | Retired pipeline ordering and receipts                                 | Nothing                       | Migration                                                                                                                | Absent                                                                          | PR-B       |
| `agent_vm_drain_fence`, `agent_session_parked`, `agent_session_drain_turn`                                                        | The one-time `/3`→`/4` drain                                           | Nothing                       | Migration                                                                                                                | Absent; not in `KEPT_TABLES`                                                    | PR-B       |
| `processing_lane` row                                                                                                             | The actor's start, cancel and Start fresh lock                         | Processing, insert only       | Never                                                                                                                    | Locked with `UPDATE(actor_id)` granted and updates refused by trigger           | PR-B       |
| `processing_lane.attempt_id`, `lane_occupied`                                                                                     | An attempt holding the actor lane (never written)                      | Nothing                       | Migration                                                                                                                | Absent; `occupies_lane` comes from `agent_slot` only, within the target context | PR-B       |
| `processing_job.stage` CHECK                                                                                                      | Allowed stages                                                         | —                             | —                                                                                                                        | PR-B: no `reading`, `identifying`. PR-G: no `inventory`                         | PR-B, PR-G |
| `processing_profile` rows and pair CHECK                                                                                          | Profiles an attempt can bind                                           | Migrations                    | PR-B: the six fixture and earlier profiles. PR-G: `native-agent/2`, `shared-vm-agent/1` (neither has stage instructions) | Only selectable profiles                                                        | PR-B, PR-G |
| `processing_input.manifest_bytes`                                                                                                 | Sealed session input                                                   | Processing                    | Wipe                                                                                                                     | `bench-intake-input/7` only                                                     | PR-G       |
| `processing_proposal.value_bytes` `schema_version`                                                                                | Proposal kind                                                          | Stage outputs                 | Wipe                                                                                                                     | Always present; no `/1` default, no `/5` or `/6`                                | PR-G       |
| Review fact and subject bytes, their digests                                                                                      | Review subject facts                                                   | Review (D2)                   | Wipe                                                                                                                     | One version per document; byte-keeping absence written; meaningful absence kept | PR-H, PR-I |
| Selection bytes                                                                                                                   | Preparation selection                                                  | Review (D2)                   | Wipe                                                                                                                     | `manual-selection/3` only                                                       | PR-H       |
| Media input manifest bytes                                                                                                        | Media input                                                            | Media (D2)                    | Wipe                                                                                                                     | `media-inputs/3` only; Part attachments refused by destination                  | PR-H       |
| Batch-level `capture_context`                                                                                                     | The batch context the settings save last changed                       | Settings save                 | Wipe                                                                                                                     | Unchanged (Q8)                                                                  | —          |
| `agent_settings` rollback columns                                                                                                 | Selection for a build before independent providers                     | Nothing                       | Migration                                                                                                                | Absent                                                                          | PR-D       |
| `agent_settings.stage_selections` `inventory` key                                                                                 | A model chosen for the Inventory step                                  | Nothing after PR-O            | PR-O's migration                                                                                                         | Absent; other selections unchanged                                              | PR-O       |
| Cutover tables (`executor_effects_cutover`, `executor_effects_switch`, `executor_run_retirement`, `executor_retained_deployment`) | The `/2`→`/3` switch                                                   | Nothing                       | PR-K's migration, dependents first                                                                                       | Absent; claim grants unconditional                                              | PR-K       |
| `executor_deployment` rows, capability CHECK, `0065` partial indexes                                                              | Deployments                                                            | Designation, dev provisioning | PR-L deletes `/1`–`/3` capability rows                                                                                   | `/4` and later; one per target and origin; claims and origin bindings untouched | PR-L       |
| The eleven journal tables of the stock and media plans (D8)                                                                       | Requests, results, effects, checks and recoveries of those plans' runs | Nothing                       | PR-L's migration, dependents first                                                                                       | Absent; every run journals in the `executor_supported_` tables                  | PR-L       |
| Derived recipe bytes                                                                                                              | Derived image recipes                                                  | Media, decoder                | Wipe                                                                                                                     | No `documentary-crop/1`; operator crops stay `documentary-rotated-region/1`     | PR-M       |

Authority and effects: no PR adds a write. Deleting retired deployment rows removes local records of owned-fake targets only and never undoes a remote write; no designated `inventree-effects/` deployment is touched. The schema compatibility gate still refuses startup on a migration mismatch.

## Wipe scope per PR

"Batches" means `pnpm dev:wipe-batches --write`. Configuration stays unless named.

| PR         | Rows removed                                                                                                                                                                                                                       | Why                                                      |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| PR-B       | Batches if an attempt references a retired profile or a job has a removed stage; the retired profile rows; the drain fence                                                                                                         | FK and CHECK refuse otherwise                            |
| PR-C       | None; rebuild a guest image older than release confirmation (`pnpm vm:setup`)                                                                                                                                                      | No persisted state                                       |
| PR-D       | The settings rollback columns; no guest credentials: a store from before versioned stores is ignored, not deleted, and only a guest that never imported it needs a new sign-in                                                     | Older stores are not imported                            |
| PR-E, PR-F | None beyond BI-077's wipe                                                                                                                                                                                                          | Reads and routes only                                    |
| PR-G       | Batches; the two profile rows                                                                                                                                                                                                      | D6's explicit check                                      |
| PR-H, PR-I | Batches                                                                                                                                                                                                                            | Digests change                                           |
| PR-J       | Batches                                                                                                                                                                                                                            | Sealed inputs hold the default quantity                  |
| PR-K       | The cutover tables, by migration                                                                                                                                                                                                   | Tables dropped                                           |
| PR-L       | Batches; deployments with `owned-fake-stock/1`, `owned-fake-media/1`, `owned-fake-effects/1`–`/3` or build `bench-effects/1`–`/3` (claims and origin bindings stay); the `pnpm dev` mock namespace that names `owned-fake-media/1` | Capability CHECK; `dev/state.ts` refuses the old profile |
| PR-M       | Batches                                                                                                                                                                                                                            | Derived versions may hold the removed recipe             |
| PR-O       | None; the migration strips the `inventory` selection                                                                                                                                                                               | One configuration key                                    |

## Effect on other changes

- **BI-077:** PR-E, PR-F, PR-G and PR-O follow its PR-D (cutover and wipe). It retires the synthetic bridge (its D6, decided 2026-12-23), so no lane without a provider remains: PR-F refuses every plain lane offer. PR-G removes the test-only `bridge` value of `ProcessingConfig.syntheticRoute`, the claim's `bridge` wait and `tests/fixtures/web-bridge.ts`, and moves `processingFixture` and `manualFixture` to `/7`. The deferred rows naming the synthetic route are gone with its PR-C.
- **BI-078:** only the three guest services ([#1143](https://github.com/MitchReyno/InvenTree-Importer/pull/1143), merged). It waits for nothing beyond PR-A, and leaves `noteOutdatedLane`, turn lanes and turn running in `coordinator.ts`, so PR-C and PR-F do not conflict with it (Q6).
- **BI-079:** its later bundles wait for PR-G (and PR-F for `requirePreviewRelay`). The #386 marker goes with PR-G.
- **BI-031 task 9** (formerly BI-080): PR-G removes the `/6` opening branches in the runner; whichever lands second rebases.
- **BI-081:** keeps `useLegacySubjectRedirect`.
- **BI-042:** PR-K and PR-L wait for its PR-Z (D8).
- **BI-043:** archived before PR-L with effects `/1`–`/3` still in the specs, so PR-L's own deltas remove them (Q5's accepted lag is over).
- **BI-005:** still holds three requirements that name them ("Deferred spec deltas").
- **BI-034:** its PR-E is no longer needed. If its client-level ledger lands first, every PR that moves the level appends an entry (D9).

## Verification strategy

Every PR runs the common gates in [tasks](tasks.md). Each removal is checked by:

- the identifier `git grep` and the derivation record (above), in the PR body and `notes.md`;
- for a migration, an integration test, in the area that owns its tables, that it applies on a migrated database, drops and narrows what it names, and refuses each case D6's table lists;
- for each dropped table, column or grant, restricted-role tests of the paths that read, write or lock it;
- the refusal tests a spec requires, kept or rewritten onto a version that is not a removed literal;
- a RED test that fails before the change. A test that already passes is a characterisation test and is named as one.

Core flows touched: `workflow-status` (PR-B, PR-E), `processing-start` (PR-B, PR-E, PR-G), `agent-turn` and `agent-web-tools` (PR-C, PR-F), `processing-examine`, `processing-stages`, `processing-match`, `processing-rework` (PR-G), `review-lots-records` and `review-map` (PR-E, PR-H, PR-I), `approval-prepare`, `apply-run`, `apply-attachments`, `apply-cancel-recover`, `target-protection` (PR-H, PR-K, PR-L), `capture-create-batch` and `capture-edit-lots` (PR-I, PR-J), `capture-media-pipeline` (PR-M), `settings-agents` and `vm-setup` (PR-D, PR-O), `access-bootstrap` and `live-updates` (PR-O). Each PR's derivation names the evidence files. No flow is created or retired.

## Migration, rollout and recovery

Each PR with a migration adds one forward migration at the next free number; none edits an applied migration. Rollout per PR: merge, stop `pnpm dev`, run the wipe the table names, start. The wipe is a manual prerequisite: startup refuses an unwiped database only for D6's cases, and other older rows are not reliably refused anywhere. The remedy is in the PR body and `docs/development.md` (AGENTS.md "Database contents": never delete retained data to resolve startup failure). There is no rollback path: reverting a PR means restoring the code and wiping again.

Once real batches exist, the remaining PRs must be replanned: AGENTS.md then requires migrating or preserving compatibility instead of wiping.

## Risks and decisions

- **Drift while PRs wait.** The derivation task re-reads everything at the PR's base.
- **A newest version that cannot express the empty case** (D2): the PR bumps the family and records why.
- **Spec lag behind BI-043** (D8, Q5): accepted.
- **Open tabs across PR-B, PR-G and PR-O** (D9): accepted.
- **Deferred deltas never added:** PR-Z's resolution table (task 15.2).

Decisions by Mitch:

- **Q1 (2026-12-22). Plain provider route:** BI-011 PR-F removes it. After BI-077's bridge retirement, every plain lane goes.
- **Q2 (2026-12-22).** Extend `bench-intake-view/2` with arbitrary rotation. Superseded by Q7.
- **Q3 (2026-12-22). `legacy` server mode:** stays (D9).
- **Q4 (2026-12-22). Old-link redirects:** stay.
- **Q5 (2026-12-22). BI-043:** its rework drops `/1`–`/3`; PR-L does not wait for it.
- **Q6 (2026-12-22, revised 2026-12-23). BI-078:** only the three guest services; it waits for nothing beyond PR-A and leaves `noteOutdatedLane`, turn lanes and turn running in `coordinator.ts`.
- **Q7 (2026-12-23). Operator rotated crops:** keep `documentary-rotated-region/1`; PR-N, its delta and Option B are dropped (D10).
- **Q8 (2026-12-23). Batch capture context:** keep the stored row; no derivation (D7).

Open questions: none.
