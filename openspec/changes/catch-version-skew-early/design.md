# Design assessment

## Context and grounding

The change touches four boundaries, each with its own owner:

| Part | Boundary | Owner today | Evidence |
| --- | --- | --- | --- |
| Guest manifests | Coordinator ↔ paired guest, over `bench-vm-turn/1` frames | `agents/shared-vm/coordinator.ts` (admission and claim), `guest-turn.ts` (greeting and validation), `frames.ts` | Greeting `guest-turn.ts:69-85`; admission `coordinator.ts:244-301`; record and send `coordinator.ts:881-888`; disconnect path `coordinator.ts:1032-1072` |
| Browser writes | Browser build ↔ API | `contracts/src/client-level.ts`, `intake-server/src/api/client-level.ts`, `frontend/src/lifecycle/write-gate.ts` (BI-028) | `api/server.ts:136`; `contracts/generated/openapi.json` from `contracts/scripts/generate.cjs` |
| Proposal currentness | Session tool ↔ Capture and Processing state | `agents/tools/handlers.ts` (`publish`, `requireCurrentReliance`) | `handlers.ts:1746-1821`, `2899-2990` |
| Retries | Agent ↔ tool server, one transaction per call | `agents/tools/handlers.ts` (`withSession`, `withLeadSession`), `server.ts` | `server.ts:278-300`; the existing uncertainty pattern in `finishEvidenceFetch`, `handlers.ts:628-688` |

Complexity: moderate. Each part reuses an existing seam, and no part needs a new process, protocol identifier or dependency. One migration (the operation ledger) is new.

## Goals and constraints

Goals, from the [proposal](proposal.md):

- A guest that cannot read a turn's manifest is found when the coordinator claims its connection, before anything is recorded or sent ([shared-vm-execution delta](specs/shared-vm-execution/spec.md)).
- Changing a browser write's request contract without a new client level fails a test.
- A retried agent write that carries its operation ID does not repeat its effect, and a lost commit acknowledgement is reported as uncertain ([processing-agent-sessions delta](specs/processing-agent-sessions/spec.md)).
- The user decides whether `/6` sessions get the `/7` source checks.

Constraints:

- Older coordinators and the status and catalogue peers keep working: flat greeting fields stay, and two-key status and catalogue greetings stay unchanged.
- BI-029 needs a structure where an absent capability means the legacy form, with integer revisions.
- BI-028 keeps one client level, its constant and header names, and no overlap window.
- Never blindly replay unknown writes ([shared guidelines](../../../CODE_GUIDELINES.md#contracts-effects-and-failures)); the server deduplicates, the caller decides to retry.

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
- **The flat fields stay.** The guest keeps sending them unchanged, and the parser keeps reading them. Existing capabilities are not copied into the map, so there is one source for each. New capabilities go only in the map.
- **Status and catalogue greetings are unchanged.** Older coordinators refuse them unless they have exactly two keys (`coordinator.ts:339-365`).

Names registered by this change: `manifest`. BI-029 registers `raw_output`.

One module, `agents/shared-vm/greeting.ts`, owns the turn greeting: `turnGreeting(options)` builds it in the guest, and `parseTurnGreeting(frame)` returns a typed `TurnGreeting` for the coordinator. The parser replaces the ad hoc reads in admission, keeping the existing refusal order: capacity, the tool-worker refusals, then the protocol check. The status and catalogue dispatch on `ready` stays before it.

Alternatives rejected:

- **A new protocol identifier, `bench-vm-turn/2`.** An older coordinator refuses it outright, so image and server would have to change in lockstep, and it carries no per-capability "absent means legacy".
- **Booleans only.** BI-029 and the manifest both need revisions.
- **Copying the legacy fields into the map.** Two places could then disagree, and older coordinators would still read only the flat ones.
- **Per-field manifest capabilities**, a list of the optional fields a guest accepts. The coordinator would need the set of optional fields each manifest uses, and the list grows with every field. BI-022's view, that per-field capabilities pay off only with several optional fields in flight at once, holds: fields arrive one per image build.

### A manifest revision with a ledger

`contracts/src/guest-manifest.ts` holds:

- `GUEST_MANIFEST_REVISION`, the revision a guest built from this source advertises (`2` in this change);
- `GUEST_MANIFEST_SCHEMAS`, the schema names the guest validates (`['ProcessingInputV6']`); `guest-turn.ts` validates against this list instead of the literal;
- `requiredManifestRevision(manifest)`, the lowest revision that reads a sealed manifest.

The revisions:

| Revision | A guest at this revision accepts | How a manifest needs it |
| --- | --- | --- |
| 1 | `/6` with every field except `agent.effort` and `stage_instructions` | the default for a `/6` manifest |
| 2 | Revision 1 plus `agent.effort` (#291) and `stage_instructions` (#296) | a `/6` manifest carrying either field |
| 3 (BI-022 PR-G2) | Revision 2 plus `/7` and `shared-vm-agent/4` | any `/7` manifest |

Until PR-G2 adds revision 3, `requiredManifestRevision` gives a `/7` manifest a revision no guest advertises (`GUEST_MANIFEST_REVISION + 1`), so a `/7` manifest routed to the VM by mistake is refused at claim rather than mid-turn. Today no configuration sends one there.

Guests already deployed send no map and read as revision 1. They do accept effort and step instructions, but nothing in their greeting proves it: `memoryBytes` (#303, after #296) is absent whenever the guest could not read its memory, and inferring revisions from unrelated fields is the ad hoc reading this change removes. Because the deployment guide pairs each server with its runner image, the one cost is that effort and step-instruction turns are refused, with a clear code, until the image is refreshed.

**Enforcement.** A contracts test computes a SHA-256 over the canonical JSON of the schemas in `GUEST_MANIFEST_SCHEMAS` (keys sorted; `description`, `title`, `$comment` and `examples` removed) and compares it with a ledger, `contracts/tests/fixtures/guest-manifest-revisions.json`, of `{ revision, digest, rule }` entries. The test requires:

- the last entry's revision to equal `GUEST_MANIFEST_REVISION`, and its digest to equal the computed one;
- revisions to rise by one, starting at 2, the first with a digest;
- each entry to name the rule it added, and a fixture manifest exercising that rule to need exactly that revision from `requiredManifestRevision`.

A new optional field, a loosened constraint, or a schema added to the guest's list changes the digest, so the test fails until the author bumps the revision, appends an entry and adds a rule. A change to what the guest accepts in code alone, such as its profile check, is not seen; the module's comment says such a change bumps the revision too, and PR-G2 changes the schema list as well. The ledger is append-only by review.

Alternatives rejected:

- **Bump the schema identifier for every field** (`/6` → `/8` for step instructions). Each identifier change spreads through queueing, claim and the stage pipeline (`processing/stage-policy.ts`), while the guest is the only reader that cares.
- **A field inventory without a digest**, listing each property path with its revision. It misses constraint changes such as a longer `maxLength`, which an older guest also refuses.

### The check happens when the coordinator claims a connection

Admission happens before the coordinator knows which turn a connection will carry, and the session worker does not know a guest's revision. The coordinator checks in `runTurn`:

1. **Before waiting.** It keeps, per route, the manifest revision of the latest admitted turn greeting, as it already does for the status and catalogue flags (`coordinator.ts:268-277`). If the route has one and it is below the turn's need, the turn fails at once.
2. **At claim.** `turnConnection` returns an idle connection of the route as today. If that connection's revision is below the need, the connection goes back to the idle pool for other turns and the turn fails.

Both failures are `NativeSessionError('agent_vm_outdated')`, thrown before `recordChild`, so no command is recorded or sent and the existing pre-dispatch failure handling releases the slot, as for `agent_vm_unavailable`. The coordinator writes one `vm_manifest_outdated` event to stderr with the route key and both revisions, and no manifest content.

Journal probes and removal proofs (`probeConnections`) only choose connections whose revision reads the recorded command's manifest. Otherwise the guest would refuse the probe's manifest; without an eligible connection the existing unconfirmed path applies.

The guest keeps validating every manifest before any effect.

Alternatives rejected:

- **Refuse at admission.** A guest at revision 1 still serves every manifest without effort or step instructions.
- **Check at the session worker's slot claim.** The worker would need the coordinator's latest revision per route, which is unknown until a guest greets; guests start on demand. The slot is held for at most the connection wait (15 s, or 45 s for tool workers) before the claim check fails the turn.
- **A typed refusal frame from the guest.** It comes after `recordChild` and the send, and older guests cannot send it.
- **Requeue instead of failing.** Refreshing the image is an operator action; a requeue would loop. A terminal failure matches `agent_profile_retired`.

### `agent_vm_outdated` is a new failure code

Category `configuration`. Text, following `session-failure-text.ts`: "{Provider}'s agent VM needs an update", with recovery "Refresh the runner image (`pnpm vm:setup`, or rerun the provider scripts for an installed deployment), then run the step again." The code joins `SESSION_FAILURE_CODES`, `failure-model.ts` categories and texts, and the generated contracts. BI-032 adds a table test over every code; whichever of the two lands second adds the row.

Reusing `agent_vm_unavailable` was rejected: its guidance says the VM connection is missing, and the operator's action is different.

### BI-029's `raw_output` lives in the map

`raw_output` is registered under that name, with revision `1` meaning "send the envelope `{ command, capture_ms }`", and absence meaning "send the exact legacy packet". Either order works:

- **This change lands first.** BI-029 adds `raw_output` to the map through `turnGreeting` and reads it through `parseTurnGreeting`.
- **BI-029 lands first,** with a flat `raw_output: 1`. This change's greeting PR moves it into the map and has the parser read the flat field as a legacy alias, so an image from between the two still negotiates.

### The client level is tied to a ledger of write contracts

A contracts test, `contracts/tests/client-level.test.ts`, reads `contracts/generated/openapi.json` and computes a SHA-256 over the canonical JSON of every operation whose method is not GET, HEAD or OPTIONS. For each it covers the method, the path template, its parameters, the request media type and request schema with every `$ref` resolved, and, if the user agrees (see [Risks and open decisions](#risks-and-open-decisions)), the success status and success response schema. It strips `description`, `title`, `$comment`, `examples` and the `x-intake-client` timeout policy, and leaves out error responses, which are shared by reads.

The ledger, `contracts/tests/fixtures/client-write-levels.json`, holds `{ level, digest }` entries. The test requires the last entry's level to equal `CLIENT_LEVEL`, its digest to equal the computed one, and levels to rise by one. Equal digests at two levels are allowed: BI-028 PR-B2 bumps the level for a header-carried history identity that the document does not describe. Its failure message names the fix: bump `CLIENT_LEVEL` and append an entry.

The two level-exempt routes (the inbox receipt replay and the Records lookup) are included. Their exemption is a server rule; leaving them out would need the server's patterns in contracts, and including them costs at most an unneeded bump.

Alternatives rejected:

- **Compare the ledger with the base branch in CI**, so an in-place edit of the current entry fails. It needs Git history in the contracts test and breaks on shallow checkouts. Review sees an edited entry as a changed line.
- **A per-operation level.** BI-028 chose one level and one latch.
- **A runtime digest exchanged between browser and server.** The level already does this job at runtime; the gap is only that nothing forces a bump.

Timing: land before or with BI-028 PR-B2, its first real bump, so that bump is the first one the test checks.

### Which writes get an operation ID

| Tool | A replay after a lost acknowledgement | Guard today | Plan |
| --- | --- | --- | --- |
| `record_observation`, new | A second observation | None | Operation ID |
| `record_observation`, revising | `stale`: the row's revision is above `base_revision` | `base_revision` | Operation ID (same argument schema), so the caller gets its own result instead of `stale` |
| `propose_lot` | `stale`: its observations changed after `base_revision` | `base_revision` on observations and lots | None |
| `regroup` | `stale` | `base_revision` | None |
| `propose` | A second proposal, session message and outbox item | None | Operation ID |
| `propose_images` | A second proposal with its stored images | None | Operation ID |
| `ask` | A second question; for `/7`, a repeat an earlier question covered is refused | Partial, `/7` only | Operation ID |
| `reply` | Nothing: an earlier reply to the same item is found and kept | Inbox item ID | None |
| `status` | One more status line, inside its rate limit | Rate limit | None |
| `read_inbox` | The same items acknowledged again | Read token or `after_seq` | None |
| `fetch_evidence` | Already answers `outcome_uncertain` | Existing | None |

Every write tool can be retried: provider agents may call any tool again after `tool_failed`, and the synthetic lead retries `record_observation`, `propose_lot` and its lot publications in a later attempt. Only the four without a guard can duplicate. `propose_lot` and `regroup` replays answer `stale`, which the synthetic lead already treats as "plan again" (`synthetic-lead.ts:585`, and `synthetic-lead-review-edits`). Adding IDs there would only replace a `stale` with the original answer.

### The operation ledger commits with the effect

A migration adds `agent_tool_operation`:

| Column | Meaning |
| --- | --- |
| `lineage_id` | The capability's own session lineage, before a lot group's session picks the lot it acts as; foreign key to the job, cascading on delete |
| `operation_id` | The caller's UUID |
| `tool` | The tool name |
| `request_digest` | SHA-256 of the canonical validated arguments without `operation_id` |
| `result` | The tool's result object, as returned |
| `attempt_id`, `created_at` | Which attempt wrote it, and when |

Primary key `(lineage_id, operation_id)`. Inside `withSession` and `withLeadSession`, after `requireRunningSession` has taken the job, attempt and session row locks:

1. Look up the operation. Same tool and digest: return the stored result with `replayed: true` and the current `pending_inbox`, and run no work. Different tool or digest: refuse `operation_conflict`.
2. Otherwise run the work, then insert the operation row with the result in the same transaction.

Calls of one session serialize on those row locks, so two calls with one ID cannot both miss the lookup. A refusal rolls back and records nothing, so a corrected call may reuse the ID. Rows go with their job; each tool's existing room checks bound how many a lineage can hold. The coordinator's runner role and the Examine writer role need `SELECT, INSERT` on the table.

Scoping by lineage, not attempt, lets a replacement or resumed attempt replay its predecessor's operation. Scoping by batch was rejected: two sessions could choose the same ID.

Agents learn the field from its schema description, which the tool server passes to the provider (`server.ts:190-200`): "A new UUID for each distinct write. Reuse it only to retry the same call after `tool_failed` or `outcome_uncertain`." The sealed instruction packs are unchanged, so no profile revision is needed.

The synthetic lead writes each planned operation's ID into its checkpoint before the call, using the existing write-then-rename, and reuses it until the call is confirmed. This closes the open item in `harden-validation-follow-ups`.

Alternatives rejected:

- **Server-derived IDs from the arguments.** Two deliberate identical writes, such as two observations of identical items in one photo, would merge.
- **An HTTP idempotency layer.** It would sit outside the tool's transaction and locks, so the record could not commit with the effect.

### A lost commit acknowledgement answers `outcome_uncertain`

`withSession` and `withLeadSession` note when the transaction's work has returned, as `finishEvidenceFetch` does. An error after that point comes from `COMMIT`: the tool answers `outcome_uncertain` ("The change may have been made. Call again with the same operation_id to find out.") instead of throwing to the tool server's `tool_failed`, which says nothing changed. An error before it still throws, and `tool_failed` stays accurate. This applies to every write tool, with or without an operation ID; `outcome_uncertain` is already in the tool error list.

### `/6` proposal currentness options

The user chooses one. The slice is independent of the rest.

| Option | What `/6` sessions get | Benefit | Cost and risk |
| --- | --- | --- | --- |
| A. Leave `/6` as it is | Only the removed-source refusal | No work; PR-G2 moves new leads to `/7` | Until PR-G2, every deployed session can publish a proposal resting on a replaced note, a changed observation, a moved observation set or a stale proposal. It looks current until a later change marks it stale, and nothing may |
| B. Refuse as `/7` does | `requireCurrentReliance` for `/6` | One rule for both versions | `/6` instructions are sealed and do not describe these refusals, and lot sessions have no brief to re-read, so an agent may loop on `stale` until its turn ends. New refusal texts would be needed for `/6`. Instructions cannot change without a new profile revision |
| C. Accept and mark stale | The proposal is stored, then marked stale with reason `source_superseded` in the same transaction, and the session receives the usual revision notice | It never reaches Review or approval as current; agents see the same notice they already handle; no refusal loop | Needs a check that the stale marker and notice path accept a proposal marked in its own publishing transaction (`processing/currentness.ts`) |

After PR-G2, the `/6` population is retained attempts, sessions draining at the cutover (whose Start and replacement are refused after the switch) and the paired synthetic bridge route. The recommendation therefore depends on PR-G2's timing: if it is near, A; if it is far off, C. B is not recommended.

## State, authority and failure behavior

### Turn claim

```text
session worker ── driver(turn) ──▶ coordinator.runTurn
                                    │ route revision known and too low? ─▶ agent_vm_outdated (nothing recorded)
                                    ▼
                               turnConnection ─▶ idle connection
                                    │ its revision too low? ─▶ back to idle; agent_vm_outdated (nothing recorded)
                                    ▼
                               recordChild(command) ─▶ send ─▶ guest validates (unchanged)
```

- The revision is read only from an admitted greeting; a refused greeting changes no route revision, as for `memoryBytes`.
- A guest image rollback below a recorded command's need leaves that command's probes without an eligible connection; the existing unconfirmed path keeps the slot until a proof arrives or the bounded wait ends.
- A server rollback to a coordinator without the parser ignores the map; the image's flat fields keep it working.

### Operation ledger

- Authority: the capability resolves the session; the operation is looked up under the same locks as the write. A replay changes nothing and appends no live event.
- Identity: `(lineage_id, operation_id)`; the argument digest binds the payload; a mismatch is a conflict, never an overwrite.
- Uncertainty: an `outcome_uncertain` call with an ID is resolved by repeating it; without an ID the agent can only re-read state, as today.

### Client level

No runtime change. The test reads the generated document; `pnpm contracts:check` already proves the document matches the source.

## Verification strategy

| Outcome | Check | Boundary it establishes |
| --- | --- | --- |
| Today's late failure is pinned first | Fast tier: a fake guest that greets with flat fields only and refuses the manifest as an old image would; a turn whose manifest carries step instructions records its command and ends in the reap-pending path | The behaviour the change replaces, through the real coordinator and frames |
| Greeting parse and build agree | Fast tier: `turnGreeting` round-trips through `parseTurnGreeting`; flat-only, unknown-name and malformed maps; status and catalogue greetings still need exactly two keys | The greeting contract |
| Old guest with the same `/6` identifier | Fast tier with the real bridge and a fake guest: a no-map guest is refused a step-instruction turn with `agent_vm_outdated`, `recordChild` never called, the connection still idle and usable by a plain `/6` turn; a `manifest: 2` guest runs it; a route whose first guest greets during the wait | The claim check and its ordering against record and send |
| Probes after a rollback | Fast tier: a recorded revision-2 command and only revision-1 guests: no probe sent, unconfirmed path taken | Probe selection |
| Manifest ledger | Contracts test: digest, revision sequence, rule fixtures; a deliberate extra optional field fails it (negative control, recorded on the PR) | The bump rule |
| Client-level ledger | Contracts test: digest equals the ledger at `CLIENT_LEVEL`; a changed write request schema fails it (negative control) | The bump rule |
| Duplicate write after a lost acknowledgement | PG tier with `tests/fixtures/commit-ack-proxy.ts`: today a `record_observation` replay adds a second observation (characterization); after, the same ID returns the first result and one row exists; changed arguments give `operation_conflict`; a replacement attempt of the lineage replays | The ledger committing with the effect, against real PostgreSQL |
| Uncertain answer | PG tier with the same proxy: `propose` answers `outcome_uncertain`; a failure before the work answers `tool_failed` with nothing recorded | Commit-acknowledgement classification |
| Synthetic lead | Fast or PG tier: a lost acknowledgement on `record_observation` followed by a replacement attempt yields one observation | The checkpointed ID |
| Failure text | Contracts and frontend tests: the code's category, summary and recovery render | API and UI text |

Limits: the fake guest stands in for an old image; no real older runner image is run. A real-VM check that a refreshed image advertises `manifest: 2` belongs on the greeting PR as manual evidence, if Mitch wants one; the smoke suite (`tooling/deployment/tests/dispatch/smoke.sh`) can carry it.

## Migration, rollout and recovery

- **Greeting and claim check.** Deploy the server and the runner image together, as the deployment guide asks. A server deployed before its image is refreshed refuses effort and step-instruction turns with `agent_vm_outdated`; refreshing the image and running the step again recovers. The deployment guide's two per-field paragraphs (effort, step instructions) become one rule: a turn the image can't read fails with `agent_vm_outdated` before it starts.
- **Operation ledger.** One migration, numbered when the PR is written; its grants refresh as each migration's do today, or through BI-033's matrix if that has merged. Rolling back the server leaves the table unused. The older tools' argument schemas refuse the unknown `operation_id` field, so an agent mid-session across a rollback sees `validation_failed` and has to call again without it.
- **Client-level ledger.** Test only.
- No live operation is authorized by this plan.

## Risks and open decisions

Risks:

- Treating every pre-map guest as revision 1 refuses turns that today's images would run, until the image is refreshed. Mitigated by the clear code and the existing refresh step; managed `pnpm dev` rebuilds the image.
- The two ledgers are append-only by review only.
- Provider agents may ignore `operation_id`; then they get the honest `outcome_uncertain` but no deduplication.
- Coordinator and synthetic lead changes collide with BI-031's restructuring; whichever lands second rebases.

Decisions for the user:

1. `/6` proposal currentness: option A, B or C [above](#6-proposal-currentness-options). Recommendation: A if PR-G2 is near, C if not.
2. Whether the client-level digest covers write success responses. Recommendation: yes, because an old tab that cannot decode a committed write's response reports it as failed.
