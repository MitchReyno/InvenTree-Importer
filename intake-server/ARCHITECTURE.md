# Intake server architecture

**Purpose** — Trace retained work from the HTTP boundary to the process authorised to act.

**Include** — Ownership, transaction order, selection, delivery, freshness and safe recovery across modules.

**Exclude** — For service startup use the [README](README.md). For operator actions use [operations](operations.md) and the [deployment guide](../tooling/deployment/README.md).

## Public boundaries and process ownership

`api/server.ts` creates the API server and `web-routes.ts` registers everything it serves. `main.ts` gives `registerWeb` the real pools, target reads and stores, and the test fixtures give it theirs, so a new route or hook is added there once. The web process never starts an apply worker, decoder or provider. Review the [development launcher](../docs/development.md) before changing supervision. Keep migrations explicit and separate from restricted runtime credentials.
Use configured actor, target and context. Validate Host, Origin, CSRF, content and exact scalars before commands. Never let request input select an origin, role, credential or deployment.

A request the app declines is a `Refusal` (`errors/refusal.ts`), whichever module declines it, and every route module answers one through `api/errors.ts`. Any other error is left to `api/server.ts`: a request Fastify rejects keeps its 4xx, and anything else is a logged 500.

## Signing in with InvenTree

`access` owns who is asking. The server has one access mode, fixed at startup: the development key, or sign-in through the configured InvenTree. The [setup guide](../docs/sign-in.md) covers registration and settings.

`access/gate.ts` decides every request in sign-in mode, inside the same hook as the Host and Origin checks. A new API route is refused until a rule there lets it through. Only status, bootstrap and the sign-in callback are open to a signed-out browser.

- **Sessions.** The browser holds a random ID in a cookie, and the database holds its hash. Every use compares the session's operator, issuer, client, target, context and key with the current configuration. Anyone in InvenTree can get a session, which gives no access until their permissions have been checked. They all act as the one operator. A session that doesn't match is deleted before its tokens are opened.
- **InvenTree tokens** are encrypted with keys made from `session-key` in the secrets directory. They are sent only to the issuer's own origin, and only to read who the user is. Inventory reads keep their configured token.
- **Refresh.** A refresh token works once. The session is marked in the database before a refresh is sent, and while the mark stands that token is never sent again.
- **Permissions.** `access/manifest.ts` lists the InvenTree roles the running release needs, and designation holds the writer to the same list. `access/access-rule.ts` decides how long a stored check may be used. Only a granting answer widens access. A denial or an unusable answer takes effect at once, and an unreachable InvenTree leaves a grant usable for 15 minutes.
- **Setup.** `access/start.ts` builds the mode from the settings and secret files. While anything is missing, nobody can sign in and readiness fails. The server never falls back to the development key.
- **Write permissions** are needed whenever the server was started with a deployment, because a new approval can write only then. That holds even before the deployment is designated. A server without one refuses to start or recover a run in sign-in mode (`run_writes_unavailable`), since another server could still carry it out.
- **Public addresses.** The gateway names its address in `x-intake-public-origin`, replacing whatever the request carried. The server only uses it to choose from its configured list.
- **Fresh checks.** A new approval, and starting or recovering a run, ask InvenTree themselves before their transaction opens. Repeating an accepted approval or start doesn't, because it only returns the first result.
- **Live connections** ask at each heartbeat whether their session still has access, and close when it doesn't.
- **Database use.** No transaction or pooled connection is held while InvenTree is asked.

Archives leave out session and sign-in rows, and a restore deletes any it finds.

## Manual capture boundary

Capture owns batches, physical lots, shared Part proposals, selections and immutable human notes. Preserve omission, inheritance, explicit clear and unknown as distinct states. Bind edits to the accepted revision. Keep read observations separate from human decisions.
Use only bounded semantic reads. Check identity, status, JSON and body deadlines. A denied, malformed or timed-out read is unavailable. Never treat it as absence. Match and catalogue queries allow only named filters, bounded paging and fixed endpoints.

`inventory/transport.ts` enforces a target binding. It cannot authorise a request. Keep writes out of web and research. The apply child needs committed intent and a permitted capability for each send. Do not redirect or automatically retry.
Check [target designation](src/execution/ARCHITECTURE.md#designated-targets) before changing transport. Reject protected aliases before any network call.
Keep owned disposable writes on literal loopback. Designated deployments require exact origin, separate writer and reader users, verified identity and activation witnesses.
A new designation runs `/5`, which is [qualified](src/execution/ARCHITECTURE.md#qualification-on-a-real-server) on the local development InvenTree 1.7.8 for the effects listed there. For some of the others, recordings of 1.5.0 and 1.7.8 cover the endpoint behaviour they rely on.

## Evidence observations and agent-formed lots

The Examine lead uses a restricted agent writer. Observations refer to regions of exact evidence versions. Protect human changes from automatic regrouping and distinguish a suggested move from an applied one. See [Capture invariants](src/capture/README.md).

## PostgreSQL and exact authority

Use reviewed SQL migrations and the existing transaction client throughout a command. Preserve exact numeric text, row locks, SQLSTATE and atomic increments. Never expose query parameters in errors.
The runner records migrations by file name, so never rename an applied one. Two open branches can each pass with the same new number: run the migration file test against the updated base after the first merges, because rerunning an old workflow checks the earlier merge commit.

`db/authority.ts` exposes payload-bound idempotency inside the caller-owned transaction, byte verification and commit-ordered event allocation.
Media edits, warning dismissals and instructions are answered with a state that can be larger than the 256 KiB a retained answer holds, so they retain only the revision they made (`db/answered-by-read.ts`). A replay of one changes nothing and is answered with the state as it is by then. Other commands, such as Capture edits, replay their first answer.
Idempotency serializes absent as well as present keys using a transaction advisory lock; exact canonical bytes are compared as well as their digest.
Damaged stored data that the command's own work meets is refused as `stored_data_damaged`, since that attempt saved nothing; in a retained answer, or after an effect, it stays a failure.
Different property order is equivalent; changed semantic payload conflicts. Domain writes and dedup result must commit together.
A lost commit acknowledgement is **not automatically retried**; consuming features must inspect stable keys read-only and retain uncertainty.
No network call belongs inside a retried database transaction.

The global order is idempotency scope → target head → source guard → batch → subject/current heads sorted by ID → media revision → blob digests sorted by digest → per-handle lifetime sentinel → actor lane → job/attempt/question → run/operation/request → stream heads sorted by ID.
Skip absent domains, never acquire earlier domains after later locks. `appendEvent` holds the stream-head row lock until the caller commits/rolls back; an unrelated transaction cannot publish a later sequence first.
Consistent future snapshots require one repeatable-read view of state and stream head.

## Data ownership

Every table and view in the `public` schema has one owning module, recorded in [`table-ownership.json`](table-ownership.json). A table's owner is the module whose code decides what is written to it. The map gives the reason wherever that differs from where the table is declared. An owner is a top-level `src` directory, or a sub-area with its own `schema.ts`, such as `processing/match`. `db` owns the shared tables: `command`, `outbox`, `idempotency_record`, `ui_stream`, `ui_event`, `target`, `operator` and `target_context`.

Statements on a table live in its owner's `*.repository.ts` files, and other modules call the owner's services, as the [code guidelines](CODE_GUIDELINES.md#services-and-repositories) describe. The map lists the exceptions:

- `joined`: statements that name tables of several owners, each in one repository;
- `fragments`: SQL a repository function returns and another module splices into its statement, with each consumer;
- `exempt`: statements that name tables without using their data, such as archive's lock over a relation list built at run time;
- `functions`: the stored functions the application calls, with the tables each reads and writes.

The map has no list of statements still to move: every module's statements are in its repositories, and the check refuses a map that carries one.

`src/db/table-ownership.policy.test.ts` checks the map against `src` and the migrations, using the TypeScript compiler.
It fingerprints each statement: raw SQL by its text with whitespace collapsed and interpolations as placeholders, and Drizzle builder chains by their syntax.
It fails when a table has no owner or the map names one nothing creates, when a statement sits outside its owner's repositories with no matching entry, when a file imports another module's repository or table constant without one, statically or with a literal `import()`, when a repository imports a service, a route, `transaction` or a `db/authority.ts` value, when an entry matches a different number of statements, or when a repository writes a value that is neither a parameter nor a storage shape the guidelines name.
Privilege commands (`GRANT`, `REVOKE`, `ALTER DEFAULT PRIVILEGES`, `ALTER … OWNER TO`, `COMMENT ON`), table names passed as strings to catalogue functions, and command-line arguments need no entries.
The check does not see test and script files, SQL built at run time, the tables a trigger touches, or table-free effects such as advisory locks and transaction control; review covers those.
The written-values rule reads the statement's text and Drizzle's written values. It does not look inside a spliced constant, a row object a service builds, the array of values bound to a raw statement or a stored function's body, and it recognises the named shapes by form, so review still checks what a repository writes.

## Time and logging

Follow the [clock](CODE_GUIDELINES.md#time) and [logging](CODE_GUIDELINES.md#logging) rules. Use wall time for durable timestamps and monotonic time for local deadlines. Preserve request context and keep raw provider data out of ordinary logs.

## Exact manual approval and dispatch

`review/model.ts` builds only the selected dependency closure. Effective inherited defaults, selected lot/shared Part facts and relevant human notes bind review fingerprints.
Unselected lot edits do not stale another lot; shared edits do. The API rejects duplicate/foreign/over-ten scope before reads or a partial successful plan.

`review/prepare-selection.service.ts` commits a preparation command, then an intent before each actual Part/location read and a bounded result afterwards.
Reads occur outside locks, with three concurrent requests and a thirty-second overall budget. Incomplete/unavailable reads never mean absence or an executable plan.
A second locked dependency/history check precedes immutable plan/preview/index publication. The sealed prepare-outcome response binds the complete canonical preview, including human-facing labels and excluded lot IDs; workspace and approval verify its digest, schema, encoding and exact preview/command/batch/preparation identity.
Approval (`review/approve-preparation.service.ts`) rechecks current authority but executes the exact retained plan bytes; it never substitutes a freshly serialized draft.

Before the first Examine lead in a fresh batch, Start waits while any present, ready original other than a fetched datasheet lacks an observation, including an unassigned original within the quiet period.
An evidence-free batch uses its operator-entered lots’ Match decisions. Creating the first Examine lead later preserves those decisions.

Preparation also runs Match's validation before approval (`review/match/match-gate.service.ts`, `processing/match/validation.service.ts`).
Its first locked step blocks a selected lot without searching while it has an open match question, a pending search or identity work, no outcome in force, or an executable target its outcome didn't decide; then pass 3 reruns Match's search outside the locks, within the same read budget, each read journalled as a list-read intent and result (migration `0052`, `manual_list_read_intent`/`manual_list_read_result`), and checks the import reference in the retained contribution history as a local result.
Pass 3 keeps every Part and stock item the search finds, not the five a question shows, and any unavailable read, a follow-up read included, makes the validation unavailable.
Every proof of absence, in Match's searches, pass 3 and the executor's re-read, goes through `proveCompleteList` (`inventory/complete-list.ts`): one response with a stable total, as many unique rows as it states, each the scoped Part's; anything else is unknown.
The lot's target is compared with its outcome by `targetAgrees` (contracts) on `resolvedTarget` (`review/resolved-target.ts`, which includes an earlier run's output for the lot's draft), at preparation and again at approval. Pass 3 covers that Part too, but none of its stock.
Pass 3's facts about the target are present, absent or unknown, and a plan depending on an unknown one is blocked. Publication records each lot's validation (`manual_match_validation`) with the search generation, identity and outcome revisions and key digest it pinned.
Approval refuses a lot without a passed validation, or under its Match lock with an open question, pending identity work, a newer search or a changed revision.
Every issue about an earlier approval names its run only when the operator may read it (`review/run-access.service.ts`).
Each validation binds its ordered read intents and results, and the preparation seals the full set of lot validations. Reopening the preparation or approving it verifies the seal.
A lot with no remote reads binds an empty journal. A preparation journals its [catalogue draft and new supplier checks](src/execution/effects.md#catalogue-creates) in the same tables (`subject_kind`), and reopening it requires exactly the reads its new records need. A first approval requiring Match validation must be prepared again if it predates migration `0061`.

A batch that asks for a [purchase order](src/review/purchase-order/README.md) has it planned by the same preparation, from the same read budget and journal. Approval plans it again from the kept reading, not a new one.

New approval, executor reservation/run, command/outbox, semantic idempotency and event commit together. Exact replay recalls the original approval/run even after later draft edits or fake stock deletion.
Changed payload/actor conflicts. New approval checks cumulative source history; unresolved/unknown work blocks later rounds, and an approved contribution can be approved again only when its run is over and never made it ([claims](src/execution/claims.md)).

Start, cancellation and selected safe recovery are durable original-run commands. Only the explicit `review/runner/runner-main.ts` process receives private runner configuration.
The runner takes queued dispatches from their own rows, one at a time and oldest first. Only one runner may run for a deployment. A dispatch it finds already claimed is only inspected.
The runner's loop also sends each settled round's [provenance files](src/execution/record-files.md), giving way to any waiting dispatch.
Only the supervisor/physical child may write, under the unchanged host/advisory/activation/witness protocol. Imports, web/autoreload and migrations start no runner.

Journal changes and dispatch receipts append projection events and advance the retained run revision/owning stream in the same transaction.
Repeatable-read snapshots pair complete original journal outcomes with a consistent cursor. An interrupted physical owner is recovery-required, never permission to relaunch.

The runner delivers work. Only the [executor](src/execution/ARCHITECTURE.md) owns physical exclusion, request certainty and external witnesses. Never replay an uncertain write to repair a read. Before changing dispatch, read the executor’s intent, cancellation and restore rules.

## Retained media and additive attachment execution

Bind each private blob root to its database. Check capacity before claiming. Preserve originals, immutable recipes, pins and hash verification. Removal must exclude evidence from future selection without changing approved history.
Check [media lifecycle](media.md) before touching workers, crops, figures or removal. Seal exact destinations and verify supporting bytes before dispatch. Resolve unknown acknowledgements by explicit reads. Recovery stays on the original run and cannot create extra stock.

## Operator review and unapproved restructuring

Review uses `src/operator-review/`, registered from `registerManual`. It composes the capture and review modules and reads media through the existing public media snapshot; it does not query Processing or media tables.
The one schema-level dependency is `capture_instruction`'s composite foreign key to the evidence group table, which proves a group belongs to the batch without reading it.
Migration `0008_operator_review.sql` adds append-only capture tables: lot lineage, lot retirement, warning dispositions and versioned batch/evidence-group instructions.
Those four writes, and the review-context reads, use Drizzle on the caller-owned client. An unknown evidence group still fails as `group_not_found` from SQLSTATE `23503`.

`GET /api/v1/batches/:id/operator-review` is a repeatable-read projection. It returns each active lot's review state (`unreviewed`, `reviewed`, `changed_after_review`), typed blocking issues and warnings with any current dismissal, lineage, retired lots, the last round each lot was approved in and what became of it there (`last_round`), and the latest instructions.
This read and `GET /api/v1/batches/:id/manual` build each lot's material from one shared read of the batch (`batchMaterials` in `review/media/media-material.service.ts`), so their cost barely grows with its lots. Nothing may write to the batch between two materials from one `batchMaterials`, so a command that changes the batch makes another after its write.
Review state uses the same exact-bytes rule as preparation.
A Part or lot whose own media is over what one takes gets a blocking issue that names it (`media_scope_limit`), and every other lot reads as usual. The review itself has no size limit: its contract bounds each list, and nothing retains it.

Warnings are deterministic: `no_supporting_evidence` and `possible_duplicate_part`. A dismissal needs a reason and binds to the subject's fact digest, so it stops counting once those facts change.
A subject's review bytes are a `manual-subject-review/3` document: its facts, its current dismissals and its predecessor lots, with an empty list where there are none.
Unresolved warnings block review, preparation and approval. Blocking issues cannot be dismissed. The gate also applies to lots created before T08, so an older unapproved preparation for a lot with no supporting evidence refuses approval until the warning is resolved.

Bulk edits, restructures (split, merge with explicit same-contribution confirmation, move between Part proposals) and instructions lock the batch, check the expected revision and commit one capture revision.
Restructures refuse lots a round still has, and a split or merge also refuses one the operator said wasn't made (`lot_said_not_made`). With `preview: true` the server applies the command inside a savepoint, reports the exact impact and rolls back; previews keep no idempotency record and return no new IDs.

Retired lots stay in `CaptureSnapshot.lots` so Processing and media history remain readable; every lot in the snapshot carries `retired`, `true` once it is split or merged.
Capture edits, notes, media links and attachment selections refuse them with `lot_retired`, and selection for review or preparation treats them as blocking.
Processing refuses new starts with `subject_retired` and treats their existing work as stale, as described in the [Processing boundary](src/processing/ARCHITECTURE.md#retired-subjects).

## Retained research coordination

[Processing](src/processing/ARCHITECTURE.md) owns attempts, input currentness, questions, cancellation, Match and lot succession. Human answers commit the edit, inbox message and events together. An attempt ending logically does not prove its child is gone.

An operator's message names the attempt it was written for, and a Records Ask also its record and Capture revision. The [inbox](src/agents/tools/README.md) replays a committed receipt first, then checks those under the Processing locks; a page that can't know its session still reads asks only for the receipt. Processing gives each session job's `chat_eligible` by the same rule (`jobsTakingMessages`), so a page offers a message only where the inbox would take it.
Each `start_fresh` decision carries the agent settings revision it used, or null when settings weren't read, so a page can tell a decision made with older settings.

## Live projections and operational recovery

Live frames invalidate scoped observations. Read state and stream heads together. Recover gaps through a fresh HTTP read. Use [stream consistency](live.md) for projection ordering and [quarantine](operations.md#coherent-archive-and-quarantined-restore) before restoring retained work.

## Native provider sessions

The [agent runtime](src/agents/ARCHITECTURE.md) owns worker admission, supervision, capacity and recovery. Read it before changing session behaviour. A settings check creates no work. Never infer permission to run a provider from a saved credential.

## Capture settings and grouped context foundations

Group membership, human notes and effective context enter versioned inputs. Review [Capture rules](src/capture/README.md) before changing precedence or movement.

## Batch settings intent

Saving a supplier, order context, tag or location draft records human intent only. Revalidate dependent selections and drafts before planning. Only the approved executor path may create records.

## Record edits and the records read

Keep ownership of edits in Capture. Review combines a consistent projection of selected facts, proposals and sources. See [record composition](records.md) before changing provenance or preparation.

## Header observation foundations

Status is an observation. Scope, observation age, work coverage and command authority are independent. Check [token custody and probe ordering](observations.md) before changing settings, startup or diagnostics. Keep the store private, single-owner and outside served assets. Never echo a token.

## Explicit native conversation replacement

`processing/sessions/session-replacement.service.ts` owns the revision-checked replacement command for terminal or non-resumable session attempts, including the Examine lead.
It locks current capture/media and the processing lane/job/attempt, verifies the session state and absence of a held agent slot, then creates a fresh scoped attempt while retaining lineage history and pending input. Chat sent to the old session through that lot, and never given to it, moves to the replacement in the same transaction.
`processing/start-fresh-eligibility.service.ts` runs every refusal the command makes before its first write as a read: an archived batch, a retired lot, unready or oversized media, a session that isn't stopped, a slot still held by any attempt of the job, a lot Match hasn't cleared, a stale pinned identity and, through `prepareSessionAttempt` shared with the command, missing agent settings, an oversized input and an unconfigured runner channel.
It reads capture, media and settings once per read and takes no locks, and `db/read-transaction.ts` answers a check repeated in one read-only snapshot from its first answer; the command still checks everything in its transaction, and agent settings aren't on a batch's event stream.
Adapter policy and private conversation provenance are owned by [agents](src/agents/ARCHITECTURE.md). Replacement never grants inventory effects or live qualification.

Session failure diagnostics are owned by the [agents runtime](src/agents/ARCHITECTURE.md#retained-failure-diagnostics). The additive diagnostic migration must precede runtime deployment; historical rows are retained without rewriting legacy sessions.
