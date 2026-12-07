# Design assessment

## Context and grounding

The change touches four boundaries, each with its own owner:

| Part | Boundary | Owner today | Evidence |
| --- | --- | --- | --- |
| Guest manifests | Coordinator ↔ paired guest, over `bench-vm-turn/1` frames | `agents/shared-vm/coordinator.ts` (admission and claim), `guest-turn.ts` (greeting and validation), `frames.ts` | Greeting `guest-turn.ts:69-85`; validation and profile gates `guest-turn.ts:99-127`; admission `coordinator.ts:244-301`; on-demand starts `coordinator.ts:643-650`, `754-799`; record and send `coordinator.ts:881-888`; disconnect path `coordinator.ts:1032-1072` |
| Browser writes | Browser build ↔ API | `contracts/src/client-level.ts`, `intake-server/src/api/client-level.ts`, `frontend/src/lifecycle/write-gate.ts` (BI-028) | `api/server.ts:136`; `contracts/generated/openapi.json` from `contracts/scripts/generate.cjs` |
| Proposal currentness | Session tool ↔ Capture and Processing state | `agents/tools/handlers.ts` (`publish`, `requireCurrentReliance`) | `handlers.ts:1746-1821`, `2899-2990` |
| Write outcomes | Agent ↔ tool server, one transaction per call | `db/database.ts` (`transaction`), `agents/tools/handlers.ts` (`withSession`, `withLeadSession`), `server.ts`, `agents/session/synthetic-lead.ts` | `server.ts:278-300`; `finishEvidenceFetch`, `handlers.ts:628-688`; lead's error handling `synthetic-lead.ts:455-466`, `582-589` |

Complexity: moderate. Each part reuses an existing seam, and no part needs a new process, protocol identifier, dependency or migration.

## Goals and constraints

Goals, from the [proposal](proposal.md):

- A guest that cannot read a turn's manifest is never sent it; a route whose guests are outdated is reported before anything is recorded or sent ([shared-vm-execution delta](specs/shared-vm-execution/spec.md)).
- Changing a browser write's contract without a new client level fails a test, and an earlier ledger entry cannot be rewritten.
- A write tool reports what is known about its outcome, and the synthetic lead reconciles uncertainty by reading state ([processing-agent-sessions delta](specs/processing-agent-sessions/spec.md)).
- The user decides whether `/6` sessions get the `/7` source checks.

Constraints:

- Older coordinators and the status and catalogue peers keep working: flat greeting fields stay, and two-key status and catalogue greetings stay unchanged.
- BI-029 needs a structure where an absent capability means the legacy form, with integer revisions.
- BI-028 keeps one client level, its constant and header names, and no overlap window.
- Recovery that works today keeps working: an image refresh takes effect without a coordinator restart, and journal probes still reach any guest that can answer them.
- Never blindly replay unknown writes ([shared guidelines](../../../CODE_GUIDELINES.md#contracts-effects-and-failures)).

## Decisions and alternatives

### One named capability map in the turn greeting

The turn greeting gains one field, `capabilities`: an object from capability name to a positive safe integer revision.

```json
{
  "ready": "bench-vm-turn/1",
  "reapProof": true,
  "terminalProbe": true,
  "builtinTools": true,
  "evidenceFiles": true,
  "evidenceRelease": 1,
  "turnPolicy": true,
  "claudeSubscription": true,
  "codexSubscription": false,
  "providerStatus": true,
  "modelCatalog": true,
  "memoryBytes": 4294967296,
  "capabilities": { "manifest": 2 }
}
```

Rules:

- **Values are revisions.** A boolean capability is revision `1`. A capability absent from the map, or a greeting with no map, means the legacy form: for `manifest` that is revision 1, for `raw_output` the legacy packet. Absence is never a refusal on its own.
- **Unknown names are ignored**, so a newer guest can advertise more than this coordinator reads.
- **A malformed map is refused at admission**, like the two existing refusals. The guest builds its map from the same module as the coordinator's parser, so a malformed one means a broken image.
- **The flat fields stay.** The guest keeps sending them unchanged, and the parser keeps reading them. Existing capabilities are not copied into the map. New capabilities go only in the map, with one exception below for `raw_output`.
- **Precedence.** When a capability arrives both flat and in the map, the map decides, including by leaving it out.
- **Status and catalogue greetings are unchanged.** Older coordinators refuse them unless they have exactly two keys (`coordinator.ts:339-365`), and those tests stay as they are.

Names registered by this change: `manifest`, and `uncertain_outcomes` (revision 1: the image's synthetic lead keeps unresolved-write markers and reconciles uncertain writes; see [Who receives `outcome_uncertain`](#who-receives-outcome_uncertain)). BI-029 registers `raw_output`.

One module, `agents/shared-vm/greeting.ts`, owns the turn greeting: `turnGreeting(options)` builds it in the guest, and `parseTurnGreeting(frame)` returns a typed `TurnGreeting` for the coordinator. The parser replaces the ad hoc reads in admission, keeping the existing refusal order: capacity, the tool-worker refusals, then the protocol check. The status and catalogue dispatch on `ready` stays before it.

Alternatives rejected:

- **A new protocol identifier, `bench-vm-turn/2`.** An older coordinator refuses it outright, so image and server would have to change in lockstep, and it carries no per-capability "absent means legacy".
- **Booleans only.** BI-029 and the manifest both need revisions.
- **Copying the legacy fields into the map.** Two places could then disagree, and older coordinators would still read only the flat ones.
- **Per-field manifest capabilities**, a list of the optional fields a guest accepts. The coordinator would need the set of optional fields each manifest uses, and the list grows with every field. BI-022's view, that per-field capabilities pay off only with several optional fields in flight at once, holds: fields arrive one per image build.

### BI-029's `raw_output` lives in the map

`raw_output` is registered under that name, with revision `1` meaning "send the envelope `{ command, capture_ms }`", and absence meaning "send the exact legacy packet".

- **This change lands first.** BI-029 adds `raw_output` to the map only.
- **BI-029 lands first,** with a flat `raw_output: 1`. This change's greeting PR puts it in the map and keeps sending the flat field too, because a coordinator from between the two reads only the flat one. The parser reads both, and the map decides. Once no such coordinator can be deployed, a later change may drop the flat field.

Either way the guest still accepts the exact legacy packet and legacy probe, so a coordinator that does not negotiate `raw_output` keeps working, without raw capture, which is BI-029's own design for that pairing.

Wire cases, at the frame level with real `Frames`: a flat-only greeting, a map-only greeting, both agreeing and both disagreeing into the new parser; the interim coordinator's reading rule (`raw_output === 1` on the flat field) against the new guest's greeting; the new guest serving the exact legacy command and legacy probe bytes; and the existing two-key status and catalogue tests unchanged.

### A cumulative manifest revision

`contracts/src/guest-manifest.ts` holds:

- `GUEST_MANIFEST_REVISION`, the revision a guest built from this source advertises (`2` in this change);
- `GUEST_MANIFEST_SCHEMAS`, the schema names the guest validates (`['ProcessingInputV6']`);
- one frozen copy of the guest's validator schema for each revision, `contracts/src/guest-manifest-revisions/r1.json`, `r2.json` and so on, never edited once merged;
- `requiredManifestRevision(manifest)`, which returns `{ kind: 'revision', revision }` with the lowest revision whose frozen schema accepts the manifest, or `{ kind: 'unsupported', schema }` when none does.

The required revision is derived from the frozen acceptance rules, not from a hand-written list of fields, so a bump cannot classify one new field and miss another or a widened constraint. Revision 1's frozen schema is `ProcessingInputV6` without `agent.effort` and `stage_instructions`; revision 2's is today's `ProcessingInputV6`.

**Revisions are cumulative:** a guest at revision N accepts every manifest that any revision up to N accepts. This is what lets the coordinator compare one number. A change that would make a guest refuse a manifest an earlier revision accepted (a tightened constraint, a dropped profile) is not a revision bump; it needs a new schema identifier, which `requiredManifestRevision` then classifies on its own.

| Revision | A guest at this revision accepts | How a manifest needs it |
| --- | --- | --- |
| 1 | `/6` with every field except `agent.effort` and `stage_instructions` | the default for a `/6` manifest |
| 2 | Revision 1 plus `agent.effort` (#291) and `stage_instructions` (#296) | a `/6` manifest carrying either field |
| 3 (BI-022 PR-G2) | Revision 2 plus `/7` and `shared-vm-agent/4` | any `/7` manifest |

Until PR-G2 adds revision 3, `/7` is `unsupported`. The coordinator refuses such a turn with `agent_input_invalid` before claiming any connection: no guest version would help, so `agent_vm_outdated` would point at the wrong fix. Today no configuration sends `/7` to the VM.

Guests already deployed send no map and read as revision 1. They do accept effort and step instructions, but nothing in their greeting proves it: `memoryBytes` (#303, after #296) is absent whenever the guest could not read its memory, and inferring revisions from unrelated fields is the ad hoc reading this change removes. Because the deployment guide pairs each server with its runner image, the one cost is that effort and step-instruction turns are refused, with a clear code, until the image is refreshed.

**Testing at the reader.** The guest's manifest acceptance (`validate` against `GUEST_MANIFEST_SCHEMAS`, then the profile and route gates at `guest-turn.ts:99-127`) moves into an exported pure function, `acceptManifest(manifest, { isolated, provider })`, which `serveGuestTurn` calls. Its schema check is cumulative: it accepts a manifest when any frozen schema up to `GUEST_MANIFEST_REVISION` accepts it, so a later revision that tightens a constraint cannot drop inputs an older revision read. The isolated tool worker validates the forwarded manifest a second time (`tool-worker.ts:30`, sent from `tool-client.ts:20`); it uses the same cumulative check and keeps its own route checks, so the two readers cannot disagree after dispatch. A retained-manifest corpus, `contracts/tests/fixtures/guest-manifests/`, holds sealed manifests for each revision, each route (plain, subscription, tool worker) and each profile the guest serves. A fast test runs the whole corpus through `acceptManifest` and requires every entry with a revision up to `GUEST_MANIFEST_REVISION` to be accepted, and `requiredManifestRevision` to give each its recorded revision. The corpus only grows; removing or rewriting an entry is caught by the history check below, which compares contents, not only names. Negative control: on a temporary copy, narrow a constraint of the latest schema where no corpus manifest reaches; a manifest that revision 1's frozen schema accepts and the narrowed one refuses must still be accepted by `acceptManifest`, so the test fails if the guest validates against the latest schema only.

**Enforcement of bumps.** A contracts test requires the canonical JSON of the schemas in `GUEST_MANIFEST_SCHEMAS` (keys sorted; annotations removed at schema-keyword positions) to equal the latest frozen copy, whose revision must equal `GUEST_MANIFEST_REVISION`; revisions rise by one, and each has corpus entries that need exactly that revision. A schema change fails the test until the author bumps the revision and freezes the new schema whole, so every newly accepted shape is classified. The frozen copies are under the history check, compared by content like the corpus, and stand in for a separate digest ledger. Negative control: add two optional fields to a temporary schema copy, bump the revision, and freeze a copy that has only one of them; the test must fail. A change in the guest's code-only acceptance, such as its profile gate, is caught by the corpus instead, when it refuses a retained manifest.

Alternatives rejected:

- **Bump the schema identifier for every field** (`/6` → `/8` for step instructions). Each identifier change spreads through queueing, claim and the stage pipeline (`processing/stage-policy.ts`), while the guest is the only reader that cares.
- **Negotiate a list of supported revisions** instead of a cumulative maximum. It would allow a guest to drop old revisions, but nothing needs that: retained attempts keep their manifests, and the corpus proves the cumulative rule. A schema identifier change covers a deliberate break.
- **A sentinel revision for unsupported schemas** (`GUEST_MANIFEST_REVISION + 1`). It reports the wrong cause and would collide with the next real bump.

### Claiming a compatible guest

Admission happens before the coordinator knows which turn a connection will carry, and the session worker does not know a guest's revision. The check lives in the coordinator's claim:

1. `runTurn` computes the turn's required revision. `unsupported` fails at once with `agent_input_invalid`.
2. One eligibility rule, `eligible(connection, turn)`, decides every step below: the connection's advertised revision reads the turn's manifest and, for a synthetic lead turn, it advertises `uncertain_outcomes` (see [Who receives `outcome_uncertain`](#who-receives-outcome_uncertain)). "Compatible" means eligible. Claim, demand, idle eviction and the timeout classification all call it. `turnConnection` waits as today, but `idlePeer` returns only an eligible connection of the route, preferring none over another. A mixed pool therefore serves the turn from its compatible connection and leaves the older one idle for other turns.
3. While no compatible connection is idle, the wait keeps asking the relay for a guest (`demand`), so a relay restarted on a refreshed image produces a guest that greets with the new revision and serves the turn. Nothing is cached across turns: no revision decides a turn before its own wait.
4. `demand` counts only compatible idle connections as satisfying the waiter. An incompatible idle connection the relay launched for an earlier turn already closes after `startedIdleMs` (30 s) if unclaimed; when the relay has no free lane, the waiting turn closes one incompatible idle connection of its route so a new guest can start.
5. When the wait ends with no compatible connection claimed, the coordinator first checks for an admitted compatible connection of the route that is busy with another turn. If there is one, the route is at capacity, not outdated, and today's capacity requeue applies (`coordinator.ts:771-786`). Otherwise the turn fails with `NativeSessionError('agent_vm_outdated')` only when a guest of the route **greeted during this wait** without meeting one of the turn's claim requirements: a lower manifest revision or, for a synthetic lead turn, no `uncertain_outcomes`. That greeting is current evidence of the relay's image. Without it, the existing outcomes apply: requeue when the route is busy, `agent_vm_unavailable` when no relay is running.
6. The failure is thrown before `recordChild`, so no command is recorded or sent and the existing pre-dispatch failure handling releases the slot, as for `agent_vm_unavailable`. The coordinator writes one `vm_manifest_outdated` event to stderr with the route key and both revisions, and no manifest content.

A route whose image is outdated therefore costs a turn its connection wait (15 s, or 45 s for tool workers) before the failure, which is the price of not trusting a greeting older than the wait.

**Probes are unchanged.** Executing a command and answering a probe about it are different questions. A probe is bounded and read-only, and today's no-map images can read effort and step-instruction manifests and return the digest-bound proof. `probeConnections` keeps choosing peers by `terminalProbe` and `reapProof` only. A guest that cannot read the recorded manifest refuses the probe before any effect, which today's code already treats as an unconfirmed outcome.

The guest keeps validating every manifest before any effect.

Alternatives rejected:

- **Cache the route's latest greeting revision and fail before waiting.** After an image refresh the cached revision 1 would keep refusing turns before any new guest is started, so the refresh would need a coordinator restart (first plan review, finding 1).
- **Refuse at admission.** A guest at revision 1 still serves every manifest without effort or step instructions.
- **Check at the session worker's slot claim.** The worker would need a revision that is unknown until a guest greets; guests start on demand.
- **Filter probes by revision.** It would strand capacity that a capable no-map guest could release (first plan review, finding 3).
- **A typed refusal frame from the guest.** It comes after `recordChild` and the send, and older guests cannot send it.
- **Requeue instead of failing.** Refreshing the image is an operator action; a requeue would loop. A terminal failure matches `agent_profile_retired`.

### `agent_vm_outdated` is a new failure code

Category `configuration`. Text, following `session-failure-text.ts`: "{Provider}'s agent VM needs an update", with recovery "Refresh the runner image (`pnpm vm:setup`, or rerun the provider scripts for an installed deployment), then run the step again." The code joins `SESSION_FAILURE_CODES`, `failure-model.ts` categories and texts, and the generated contracts. BI-032 adds a table test over every code; whichever of the two lands second adds the row.

Reusing `agent_vm_unavailable` was rejected: its guidance says the VM connection is missing, and the operator's action is different.

### The client level is tied to a ledger of effective write contracts

A contracts test, `contracts/tests/client-level.test.ts`, reads `contracts/generated/openapi.json` and computes a SHA-256 over a canonical projection of every operation whose method is not GET, HEAD or OPTIONS. For each operation the projection holds:

- the method and path template;
- the effective parameters: the path item's parameters merged with the operation's, an operation parameter replacing a path-item one with the same `name` and `in`, each with `required` and its schema;
- `requestBody.required`, and for each media type its schema with every `$ref` resolved and every `x-intake-*` constraint on the media entry (such as `x-intake-max-bytes`);
- if the user agrees (see [Risks and open decisions](#risks-and-open-decisions)), the success status and success response schema.

It strips the annotation keywords `description`, `title`, `$comment` and `examples` only where they are schema keywords, walking the schema by its structure: never as keys inside a `properties` map (or `patternProperties`, `$defs` or `definitions`), because `BatchCreate.title` (`contracts/src/capture.ts:236`) and the `CaptureEdit` payload's `description` are real fields. It also strips the operation's `x-intake-client` timeout policy, and leaves out error responses, which are shared by reads. The guest manifest digest uses the same walker. Keys are sorted; arrays keep their order.

The ledger, `contracts/tests/fixtures/client-write-levels.json`, holds `{ level, digest }` entries. The test requires the last entry's level to equal `CLIENT_LEVEL`, its digest to equal the computed one, and levels to rise by one. Equal digests at two levels are allowed: BI-028 PR-B2 bumps the level for a header-carried history identity that the document does not describe. Its failure message names the fix: bump `CLIENT_LEVEL` and append an entry.

The two level-exempt routes (the inbox receipt replay and the Records lookup) are included. Their exemption is a server rule; leaving them out would need the server's patterns in contracts, and including them costs at most an unneeded bump.

**Append-only history is enforced in CI.** The local test alone is a drift detector: it cannot tell a new entry from an edited current one. A small script, `tooling/ci/check-ledgers.cjs`, run in the existing contracts job on pull requests, fetches the base branch's copy of the client-level ledger and requires its entries to be an unchanged prefix of the head's. For the manifest corpus and the frozen revision schemas it compares the blob ID of every file present at the base with the head's at the same path. An edit to an existing entry, a retained manifest rewritten in place, or a removed one fails the PR. This was chosen over calling the test a drift detector with a review gate because the point of the ledger, from BI-028's ask, is that a write change cannot merge without a bump; a review gate is the failure mode the register describes. Limits: the check compares with the base as fetched when the run started, so two open PRs that each append the same next level both pass until one merges and the other is rebased, as the [migration name checks](../../../docs/tech-debt.md#migration-name-checks) already accept; and direct pushes to trunk do not run it.

Alternatives rejected:

- **A per-operation level.** BI-028 chose one level and one latch.
- **A runtime digest exchanged between browser and server.** The level already does this job at runtime; the gap is only that nothing forces a bump.

Timing: land before or with BI-028 PR-B2, its first real bump, so that bump is the first one the test checks.

### Write tools report what is known about their outcome

`withSession` and `withLeadSession` classify a failure by when it happened, using a small wrapper around `transaction()` that records whether the work returned and whether `COMMIT` was answered:

| Case | How it is known | Answer |
| --- | --- | --- |
| Known rollback | Affirmative evidence only: the work threw before `COMMIT` was sent, or PostgreSQL rejected the commit itself with a constraint error (SQLSTATE class `23`, such as a deferred constraint) | `tool_failed`, as today, with `rolled_back: true`; "changed nothing" stays true |
| Unknown commit | `COMMIT` was sent and anything else happened: no answer, a connection failure, a connection-class error (class `08`, including `08007` transaction_resolution_unknown) or any other error not listed above | `outcome_uncertain`: "The change may have been made. Read the current state before trying again." |
| Known commit, later step failed | `COMMIT` succeeded, then a step outside the transaction failed. Today's one case is `ask` with `preview: true`: its transaction commits the render requests and returns before any question exists (`handlers.ts:3361-3369`), and the images are delivered afterwards (`handlers.ts:3445-3448`, `2396-2479`), where every outcome after the enqueue is a failure after commit: removed evidence, an oversized image or set, lost delivery authority (no store), an exhausted image budget, a failed render, each a returned refusal (`2428-2476`), or a thrown delivery error | The committed result: the render requests were stored and no question was created, with an `incomplete` note carrying the original error code and reason (`media_evidence_removed`, `validation_failed`, `capacity_reached`, `tool_failed`) or, for a throw, that delivery failed; never a bare refusal that implies nothing changed. `preview_not_ready` is unchanged and stays its own result |

Steps inside the transaction stay there. `publish` queues a lead's successors (`queueSuccessors`, `handlers.ts:984-999`, called at `3022-3028` and `3298-3303`) inside its transaction, so their failure rolls the proposal back and is a known rollback; this change keeps them transactional.

The tool server's catch-all (`server.ts:278-300`) then only sees known rollbacks, so its "changed nothing" message becomes accurate. `outcome_uncertain` is already in the tool error list; `incomplete` is a new optional result field in the tool result contract. Advice never mentions a same-ID retry, because tools take no ID in this change.

### The synthetic lead reconciles uncertain writes

The lead today retries after `tool_failed` and treats every other error as a refusal: the observation becomes unrecorded, or the lot unformed, and the checkpoint keeps that (`synthetic-lead.ts:455-466`, `582-589`). An uncertain write must not take that path, so the lead's handling ships in the same PR as the answer:

The lead never replays an uncertain write, in this attempt or any later one. Before it dispatches each write it checkpoints an unresolved-write marker holding the tool, the exact request and the attempt ID, and clears the marker when the answer is known. The checkpoint lives in the lineage directory and is read by replacement attempts (`synthetic-lead.ts:272`), which today rebuild unfinished work from it (`:435`, `:483`). A turn that finds a marker never resends that write: it reconciles only from evidence attributed to the marker's attempt, and otherwise keeps the item pending, neither done nor refused. The synthetic turn receives the attempt ID from the guest command (`guest-turn.ts:134`, `245`) so it can attribute observations:

- **`record_observation`.** A committed call writes a Capture revision attributed to its attempt whose command holds the exact request and the resulting observation ID (`{ tool, ...args, id }`, `evidence-observations.ts:528`; `agent_session_id` and `command_bytes`, `repository.ts:1343-1354`). That is the receipt. The lead's `/6` read does not reach it today, so PR-D adds a scoped read: the `record_observation` commands recorded by attempts of the caller's lineage, each with its request and ID. The lead adopts the ID only when exactly one such command from the marker's attempt equals the checkpointed request and its ID is not already in the checkpoint; no match or several matches stay pending. When more than one open marker in an attempt carries an identical request, none of them is adopted: one receipt cannot be assigned to one of several identical calls. The lead still sends the second identical request rather than holding it back, because the items are distinct work and the ambiguity already resolves safely to pending. Region alone is no receipt: the lead's regions can collide when a page has more items than pixel rows (`synthetic-lead.ts:432-453`).
- **`propose_lot`.** Membership is not a receipt: a committed call can add observations to an existing lot that has other members, or write only suggested memberships when the operator has edited the observations (`evidence-observations.ts:697-722`, `788-828`). No durable record ties a lot change to one call, so the lot stays pending, with no replay. Replaying could create a second lot in the suggestion-only case.
- **`propose`** for a lot's identity or estimate: also pending, with no replay, because a committed proposal is indistinguishable from an earlier one in the same attempt.

An item left pending this way is resolved by the operator in Review, or properly by the operation ID follow-up, which gives each call a receipt. Running the step again does not resend it: the rerun reads the same lineage checkpoint, keeps the marker, reconciles from the marker's attempt as above and otherwise leaves the item pending. Only an operator edit in Review that forms, moves or dismisses the observations involved settles it, and the next turn then re-plans from the batch as it is and drops the marker. Task 7.1 confirms that a rerun reads the lineage checkpoint; if it starts a fresh one, PR-D carries open markers into it. The turn ends incomplete so its notices stay unacknowledged.

`ask` with previews is not used by the lead.

Alternatives rejected:

- **Ship `outcome_uncertain` alone and the lead's handling later.** Between the two, uncertain observations would be checkpointed as unrecorded (first plan review, finding 8).
- **Treat `outcome_uncertain` like `tool_failed` in the lead.** A committed observation would be recorded again on retry.
- **Adopt a lot whose members match the request** (the first plan). A committed call that joined an existing lot or wrote only suggestions would not match, and the retry would duplicate it (second plan review, finding 5).

### Operation IDs move to a follow-up

The first plan added optional operation IDs, an `agent_tool_operation` table and idempotent replay. Round 1 of its review found that the design needed more than this change should carry, so it moved to a follow-up, recorded in the register's [other findings](../../../docs/tech-debt.md#other-findings) with the lessons: `propose_lot` can create a duplicate lot when its observations are operator-edited, so it needs an ID too; group lineages live in `agent_session_lineage`, not `processing_job`; `ask` with previews commits before rendering, so a stored result cannot replay its images; the migration makes a server rollback a database restore; and a lead must checkpoint each exact request, not only its ID, because a replacement attempt rebuilds requests against a newer revision.

### Who receives `outcome_uncertain`

On the paired synthetic route the lead runs inside the guest image (`guest-turn.ts:245-257`), so a new server can meet a lead that predates the marker and would checkpoint an uncertain write as unrecorded. The new answers therefore go only to leads that handle them:

- A guest advertises `uncertain_outcomes: 1` only when its synthetic lead has the markers and reconciliation.
- The coordinator hands the claimed connection's parsed greeting back to the session worker before sending the command, and the worker records the flag with the turn's tool capability. Task 7.1 confirms where per-turn tool policy is carried; no migration is needed.
- The tool server answers `outcome_uncertain`, and the known-commit result, only for a turn whose flag is set. Every other turn keeps today's `tool_failed`, the documented limit for old images.
- The host driver ships with the server, so its turns always count as capable.
- `fetch_evidence`'s existing `outcome_uncertain` is unchanged.

An older guest must also never take a synthetic lead turn once PR-D ships: its lead ignores markers and would rebuild and resend an unresolved write in a replacement attempt (`synthetic-lead.ts:274`, `483`, `557`). The lead's checkpoint is inside the guest, where the claim cannot read it, so the requirement is not persisted per lineage. Instead it is a static claim requirement computed in `runTurn` from the turn: every synthetic lead turn requires `uncertain_outcomes: 1` as well as the manifest revision, for every lineage, marker or not. Nothing has to survive a worker restart, and a capable guest is a compatible one for every rule in [Claiming a compatible guest](#claiming-a-compatible-guest): with none, the turn requeues if a compatible guest is busy and otherwise fails with `agent_vm_outdated` on a fresh older greeting. The cost is that old images run no synthetic lead turns until refreshed, which the deployment guide already requires.

**Rolling back past PR-D.** Marker-blind code is a server build from before PR-D, which also runs the host driver's lead, or a runner image from before PR-D. A server from before PR-D answers `tool_failed` even after a lost acknowledgement, and an image from before PR-D ignores markers. The fence is operational, because no host state records markers:

- A new lead clears a marker, or retries a write later, only on a success or on `tool_failed` with `rolled_back: true`. A `tool_failed` without it, which is what an older server sends, is treated as uncertain: the marker stays and the write is not resent. A server rollback alone therefore cannot reopen duplicates while the image is new.
- Rolling either the server build or the runner image back past PR-D is documented in the deployment guide as requiring every synthetic lead lineage with an unresolved marker to be reconciled, or its step cancelled, first. This includes lineages whose latest attempt failed or was cancelled, because a replacement or rerun would resume them under marker-blind code.
- For host-driver lineages, whose checkpoints are on the host, PR-D adds a small read-only script, `intake-server/scripts/list-lead-markers.ts`, that lists lineages whose checkpoint holds an open marker; the operator confirms the list is empty. VM checkpoints are inside the guests, where the host cannot read them, so for VM routes the guide's manual check is to cancel every synthetic lead step that is not finished before rolling back.

This was chosen over persisting markers on the host because it needs no migration and no server-side reconciliation; the image rollback is a rare operator action that already follows the guide.

### `/6` proposal currentness options

The user chooses one. The slice is independent of the rest.

The checks `/7` runs and `/6` skips are the six in `requireCurrentReliance` (`handlers.ts:1746-1821`):

1. a relied-on proposal that is not current, at any depth (`notCurrent`);
2. a relied-on proposal published under a Match outcome, identity or binding its lot has moved on from (`reliesOnMovedOutcome`);
3. a cited observation not active at the cited revision;
4. a lot whose observation set is not at the cited version;
5. a replaced note, relied on or cited anywhere in the value;
6. a retired relied-on lot.

`/6` batches have no Match stage, so check 2 can only matter for a `/6` proposal relying on a proposal recorded under a Match outcome, such as on a batch upgraded at PR-G2's cutover; it is carried over all the same, so the two versions share one rule.

| Option | What `/6` sessions get | Benefit | Cost and risk |
| --- | --- | --- | --- |
| A. Leave `/6` as it is | Only the removed-source refusal | No work; PR-G2 moves new leads to `/7` | Until PR-G2, every deployed session can publish a proposal resting on any of the six. It looks current until a later change marks it stale, and nothing may |
| B. Refuse as `/7` does | All six as refusals | One rule for both versions | `/6` instructions are sealed and do not describe these refusals, and lot sessions have no brief to re-read, so an agent may loop on `stale` until its turn ends. New refusal texts would be needed for `/6`. Instructions cannot change without a new profile revision |
| C. Accept and mark stale | Under the Capture lock, before any publication effect, `publish` decides whether any of the six holds. If so, the proposal is stored already stale with reason `source_superseded` and the session receives the usual revision notice, but no publication effect runs: no successors are queued or revised and its estimate is not applied (`handlers.ts:3022-3034`). `publish` returns the decision, and `propose_images` skips `storeProposalImages` for a stale proposal, so no renders are queued (`handlers.ts:3481-3483`, `1444-1448`) | It never reaches Review or approval as current and changes nothing downstream; agents see the same notice they already handle; no refusal loop | Needs the stale marker and notice path to accept a proposal stored stale (`processing/currentness.ts`), and a split of `publish` into deciding and effects |

After PR-G2, the `/6` population is retained attempts, sessions draining at the cutover (whose Start and replacement are refused after the switch) and the paired synthetic bridge route. The recommendation therefore depends on PR-G2's timing: if it is near, A; if it is far off, C. B is not recommended.

## State, authority and failure behavior

### Turn claim

```text
session worker ── driver(turn) ──▶ coordinator.runTurn
                                    │ schema unsupported? ─▶ agent_input_invalid (nothing claimed)
                                    ▼
                               turnConnection (bounded wait)
                                    │ compatible idle connection? ─▶ claim it
                                    │ otherwise demand a guest; close one incompatible idle one if lanes are full
                                    │ wait ends: a guest greeted during it missing a requirement? ─▶ agent_vm_outdated
                                    │            otherwise ─▶ requeue / agent_vm_unavailable, as today
                                    ▼
                               recordChild(command) ─▶ send ─▶ guest validates (unchanged)
```

- A revision is read only from an admitted greeting; a refused greeting is not evidence.
- Probes go to any peer with the needed proof capabilities; a peer that cannot read the recorded manifest refuses before any effect, which is today's unconfirmed path.
- A server rollback to a coordinator without the parser ignores the map; the image's flat fields keep it working.

### Write outcomes

- No state is added. The classification reads the transaction's own progress; a known commit's result is returned from data the transaction already produced.
- The synthetic lead's reconciliation uses reads it already makes and the checkpoint it already writes with write-then-rename.

### Client level and manifest ledgers

No runtime change. The tests read generated and source files; `pnpm contracts:check` already proves the document matches the source.

## Verification strategy

| Outcome | Check | Boundary it establishes |
| --- | --- | --- |
| Today's late failure is pinned first | Fast tier: a fake guest that greets with flat fields only and refuses the manifest as an old image would; a turn whose manifest carries step instructions records its command and ends in the reap-pending path | The behaviour the change replaces, through the real coordinator and frames |
| Today's write answers are pinned first | PG tier with `commit-ack-proxy`: a committed `record_observation` whose acknowledgement is lost answers `tool_failed` "changed nothing"; the synthetic lead marks such an observation unrecorded | The behaviour the change replaces |
| Greeting parse, build and mixed builds | Fast tier with real `Frames`: round trip; flat-only, map-only, both agreeing and disagreeing; unknown names; each malformed map; the interim coordinator's flat `raw_output` rule against the new greeting; the exact legacy command and probe still served; two-key status and catalogue tests unchanged | The greeting contract in both directions |
| Claim | Fast tier with the real bridge and fake guests: a no-map relay and a step-instruction turn fail with `agent_vm_outdated`, `recordChild` never called; a plain `/6` turn runs on the same guest; a mixed pool picks the compatible connection; a relay switched to a revision-2 image mid-run serves the next turn without restarting the bridge; a full relay whose only idle connection is incompatible gets a new guest; a full relay whose only idle guest has the right manifest revision but no `uncertain_outcomes` evicts it for a synthetic lead turn, and a refreshed guest takes the turn; no greeting during the wait gives today's outcomes; a busy revision-2 connection and a fresh revision-1 greeting give the capacity requeue, not `agent_vm_outdated`; a synthetic lead turn whose only fresh guest advertises `manifest: 2` without `uncertain_outcomes` fails with `agent_vm_outdated` | Peer selection, on-demand starts and ordering against record and send |
| Probes | Fast tier: a recorded revision-2 command; a no-map peer that reads it returns the removal proof; a peer that refuses the manifest leaves the outcome unconfirmed | Probe eligibility unchanged |
| Cumulative acceptance | Fast tier: the retained-manifest corpus through `acceptManifest` | Compatibility at the guest's reader |
| Ledgers | Contracts tests: digests, sequences, frozen schemas; negative controls on temporary copies for a new optional manifest field, a bump whose frozen schema leaves out one of two new fields, a changed write request schema, a changed path-item parameter, a flipped `requestBody.required`, a changed `x-intake-max-bytes`, and a changed constraint on a `properties.title` or `properties.description` field; CI script tests for an appended entry (pass), an edited entry (fail), a corpus manifest or frozen schema edited at the same path (fail) and a removed corpus file (fail) | The bump rules and their history |
| Outcome classification | PG tier with `commit-ack-proxy`, extended with a mode that drops `COMMIT` before PostgreSQL receives it: committed and uncommitted unknown commits answer `outcome_uncertain`; a work error and a commit-time constraint rejection answer `tool_failed` with `rolled_back: true`; `08007` and a connection-class error during `COMMIT` answer `outcome_uncertain`; an `ask` with `preview: true` whose render returns `failed` or whose delivery throws after the commit reports the stored render requests and `incomplete`, with no question row; `preview_not_ready` stays its own result; a `publish` whose `queueSuccessors` fails answers `tool_failed` and leaves no proposal; a turn whose guest did not advertise `uncertain_outcomes` gets `tool_failed` without `rolled_back` and the text that the outcome is unknown, and a host-driver turn gets `outcome_uncertain`; a typed refusal (an oversized image) after a successful render reports the stored render requests and keeps `validation_failed` as the reason | Each row of the classification table |
| Synthetic lead | PG tier, same proxy: `record_observation` uncertain once committed and once not: the committed one is adopted from its writing attempt, the other stays pending, and neither is sent again; `propose_lot` uncertain after joining an existing lot that has other members, and after writing only suggestions for a new lot: both stay pending, no second call is sent and no second lot exists; a replacement attempt started after a lost acknowledgement for a suggestion-only new lot finds the marker and sends no second `propose_lot`, and no second lot exists; nothing is checkpointed as unrecorded or unformed; `/6` adoption through the real `read_batch` path from the attempt's Capture revision command; two items with identical geometry, one uncertain: the right ID is adopted, and two identical requests both uncertain, exactly one committed, both stay pending and nothing is adopted; after a server rollback with a marker present, the lead sends nothing for the marked write; after a server rollback, a lost acknowledgement answered with legacy `tool_failed` keeps the marker and sends nothing again; after a server-build rollback, a host attempt that had already failed with an open marker is listed by `list-lead-markers`, and its replacement is not started until the step is cancelled (a script test with a fixture checkpoint; the replacement itself is checked by following the guide) | The lead's reconciliation |
| Failure text | Contracts and frontend tests: the code's category, summary and recovery render | API and UI text |

Limits: fake guests stand in for old and refreshed images; no real older runner image is run. A real-VM check that a refreshed image advertises `manifest: 2` belongs on the greeting PR as manual evidence, if Mitch wants one; the smoke suite (`tooling/deployment/tests/dispatch/smoke.sh`) can carry it.

## Migration, rollout and recovery

- **Greeting and claim.** Deploy the server and the runner image together, as the deployment guide asks. A server deployed before its image is refreshed refuses effort and step-instruction turns with `agent_vm_outdated`; refreshing the image and running the step again recovers, with no coordinator restart. The deployment guide's two per-field paragraphs (effort, step instructions) become one rule.
- **Write outcomes.** No server state; a server rollback returns to today's answers, and a new lead treats a legacy `tool_failed` as uncertain, so markers stay and items stay pending. Rolling the server build or the image back past PR-D requires reconciling or cancelling every lineage with an open marker first, checked with `list-lead-markers` for host-driver lineages and by cancelling unfinished synthetic lead steps for VM routes. New images advertise `uncertain_outcomes`; old images keep `tool_failed` until refreshed.
- **Ledgers and CI.** Test and CI only.
- No migration. No live operation is authorized by this plan.

## Risks and open decisions

Risks:

- Treating every pre-map guest as revision 1 refuses turns that today's images would run, until the image is refreshed. Mitigated by the clear code and the existing refresh step; managed `pnpm dev` rebuilds the image.
- An outdated route costs each affected turn its connection wait before failing.
- Uncertain `propose_lot` and `propose` calls, and observations the lead cannot attribute, stay pending until the operator runs the step again or the operation ID follow-up lands. Lost acknowledgements are rare, so this trades a stuck item for never duplicating one.
- Coordinator and synthetic lead changes collide with BI-031's restructuring; whichever lands second rebases.

Decisions for the user:

1. `/6` proposal currentness: option A, B or C [above](#6-proposal-currentness-options). Recommendation: A if PR-G2 is near, C if not.
2. Whether the client-level digest covers write success responses. Recommendation: yes, because an old tab that cannot decode a committed write's response reports it as failed.
