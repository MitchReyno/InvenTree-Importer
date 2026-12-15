# Design assessment

## Context and grounding

The change touches four boundaries, each with its own owner:

| Part | Boundary | Owner today | Evidence |
| --- | --- | --- | --- |
| Guest manifests | Coordinator ↔ paired guest, over `bench-vm-turn/1` frames | `agents/shared-vm/coordinator.ts` (admission and claim), `guest-turn.ts` (greeting and validation), `frames.ts` | Greeting `guest-turn.ts:69-85`; validation and profile gates `guest-turn.ts:99-127`; admission `coordinator.ts:244-301`; on-demand starts `coordinator.ts:643-650`, `754-799`; record and send `coordinator.ts:881-888`; disconnect path `coordinator.ts:1032-1072` |
| Browser writes | Browser build ↔ API | `contracts/src/client-level.ts`, `intake-server/src/api/client-level.ts`, `frontend/src/lifecycle/write-gate.ts` (BI-028) | `api/server.ts:136`; `contracts/generated/openapi.json` from `contracts/scripts/generate.cjs` |
| Proposal currentness | Session tool ↔ Capture and Processing state | `agents/tools/handlers.ts` (`publish`, `requireCurrentReliance`) | `handlers.ts:1746-1822`, `2900-2991` |
| Write outcomes | Agent ↔ tool server, one transaction per call | `db/database.ts` (`transaction`), `agents/tools/handlers.ts` (`withSession`, `withLeadSession`), `server.ts`, `agents/session/synthetic-lead.ts` | `server.ts:278-300`; `finishEvidenceFetch`, `handlers.ts:628-688`; lead's error handling `synthetic-lead.ts:635-646`, `763-770` |

Complexity: moderate. Each part reuses an existing seam, and no part needs a new process, protocol identifier, dependency or migration.

## Goals and constraints

Goals, from the [proposal](proposal.md):

- A guest that cannot read a turn's manifest is never sent it; a route whose guests are outdated is reported before anything is recorded or sent ([shared-vm-execution delta](specs/shared-vm-execution/spec.md)).
- Changing a browser write's contract without a new client level fails a test, and an earlier ledger entry cannot be rewritten.
- A write tool reports what is known about its outcome, and the synthetic lead never resends an uncertain write ([processing-agent-sessions delta](specs/processing-agent-sessions/spec.md)).
- A `/6` proposal resting on a superseded source is stored stale, with no downstream effect ([processing-agent-sessions delta](specs/processing-agent-sessions/spec.md)).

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

Names registered by this change: `manifest`. BI-029 registers `raw_output`.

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

The required revision is derived from the frozen acceptance rules, not from a hand-written list of fields, so a bump cannot classify one new field and miss another or a widened constraint. Revision 1's frozen schema is the oldest `/6` schema any guest that can still be admitted validates: `ProcessingInputV6` as of 21e8eb19 (#151), the first paired guest. Plain-route guests have no minimum capability check at admission (the `turnPolicy` and `evidenceRelease` checks apply only to tool-worker peers, `coordinator.ts:279`), so one that old can still connect, and it predates `part_description_style` (#227) and `web` (#229). Revision 2's frozen schema is today's `ProcessingInputV6`. Task 5.1 diffs the two to list every field and constraint that needs revision 2. This was chosen over a per-route minimum for no-map peers because it needs no new admission rule.

**Revisions are cumulative:** a guest at revision N accepts every manifest that any revision up to N accepts. This is what lets the coordinator compare one number. A change that would make a guest refuse a manifest an earlier revision accepted (a tightened constraint, a dropped profile) is not a revision bump; it needs a new schema identifier, which `requiredManifestRevision` then classifies on its own.

| Revision | A guest at this revision accepts | How a manifest needs it |
| --- | --- | --- |
| 1 | `/6` as of 21e8eb19 (#151), the oldest admissible guest | a `/6` manifest that schema accepts |
| 2 | Today's `/6`: revision 1 plus `part_description_style` (#227), `web` (#229), `agent.effort` (#291), `stage_instructions` (#296) and any other change task 5.1 finds | a `/6` manifest only today's schema accepts |
| 3 (BI-022 PR-G2) | Revision 2 plus `/7` and `shared-vm-agent/4` | any `/7` manifest |

Until PR-G2 adds revision 3, `/7` is `unsupported`. The coordinator refuses such a turn with `agent_input_invalid` before claiming any connection: no guest version would help, so `agent_vm_outdated` would point at the wrong fix. Today no configuration sends `/7` to the VM.

Guests already deployed send no map and read as revision 1. Most of them accept the later fields, but nothing in their greeting proves it: `memoryBytes` (#303, after #296) is absent whenever the guest could not read its memory, and inferring revisions from unrelated fields is the ad hoc reading this change removes. Because the deployment guide pairs each server with its runner image, the one cost is that turns whose manifests carry any revision-2 field, including `web` and `part_description_style`, are refused with a clear code until the image is refreshed.

**Testing at the reader.** The guest's manifest acceptance (`validate` against `GUEST_MANIFEST_SCHEMAS`, then the profile and route gates at `guest-turn.ts:99-127`) moves into an exported pure function, `acceptManifest(manifest, { isolated, provider })`, which `serveGuestTurn` calls. Its schema check is cumulative: it accepts a manifest when any frozen schema up to `GUEST_MANIFEST_REVISION` accepts it, so a later revision that tightens a constraint cannot drop inputs an older revision read. The isolated tool worker validates the forwarded manifest a second time (`workerTurn` in `worker-turn.ts`, through `sessionManifest`, sent from `tool-client.ts:20`); it uses the same cumulative check and keeps its own route checks, so the two readers cannot disagree after dispatch. A retained-manifest corpus, `contracts/tests/fixtures/guest-manifests/`, holds sealed manifests for each revision, each route (plain, subscription, tool worker) and each profile the guest serves. A fast test runs the whole corpus through `acceptManifest` and requires every entry with a revision up to `GUEST_MANIFEST_REVISION` to be accepted, and `requiredManifestRevision` to give each its recorded revision. The corpus only grows; removing or rewriting an entry is caught by the history check below, which compares contents, not only names. Negative control: on a temporary copy, narrow a constraint of the latest schema where no corpus manifest reaches; a manifest that revision 1's frozen schema accepts and the narrowed one refuses must still be accepted by `acceptManifest`, so the test fails if the guest validates against the latest schema only.

**Enforcement of bumps.** A contracts test requires the canonical JSON of the schemas in `GUEST_MANIFEST_SCHEMAS` (keys sorted; annotations removed at schema-keyword positions) to equal the latest frozen copy, whose revision must equal `GUEST_MANIFEST_REVISION`; revisions rise by one, and each has corpus entries that need exactly that revision. A schema change fails the test until the author bumps the revision and freezes the new schema whole, so every newly accepted shape is classified. The frozen copies are under the history check, compared by content like the corpus, and stand in for a separate digest ledger. Negative control: add two optional fields to a temporary schema copy, bump the revision, and freeze a copy that has only one of them; the test must fail. A change in the guest's code-only acceptance, such as its profile gate, is caught by the corpus instead, when it refuses a retained manifest.

Alternatives rejected:

- **Bump the schema identifier for every field** (`/6` → `/8` for step instructions). Each identifier change spreads through queueing, claim and the stage pipeline (`processing/stage-policy.ts`), while the guest is the only reader that cares.
- **Negotiate a list of supported revisions** instead of a cumulative maximum. It would allow a guest to drop old revisions, but nothing needs that: retained attempts keep their manifests, and the corpus proves the cumulative rule. A schema identifier change covers a deliberate break.
- **A sentinel revision for unsupported schemas** (`GUEST_MANIFEST_REVISION + 1`). It reports the wrong cause and would collide with the next real bump.

### Claiming a compatible guest

Admission happens before the coordinator knows which turn a connection will carry, and the session worker does not know a guest's revision. The check lives in the coordinator's claim:

1. `runTurn` computes the turn's required revision. `unsupported` fails at once with `agent_input_invalid`.
2. One eligibility rule, `eligible(connection, turn)`, decides every step below: the connection's advertised manifest revision reads the turn's manifest. "Compatible" means eligible. Claim, demand, idle eviction and the timeout classification all call it. `turnConnection` waits as today, but `idlePeer` returns only an eligible connection of the route, preferring none over another. A mixed pool therefore serves the turn from its compatible connection and leaves the older one idle for other turns.
3. While no compatible connection is idle, the wait keeps asking the relay for a guest (`demand`), so a relay restarted on a refreshed image produces a guest that greets with the new revision and serves the turn. Nothing is cached across turns: no revision decides a turn before its own wait.
4. `demand` counts only compatible idle connections as satisfying the waiter. An incompatible idle connection the relay launched for an earlier turn already closes after `startedIdleMs` (30 s) if unclaimed. Starts and evictions are bounded separately. **Evictions:** when the relay has no free lane, each wait may close at most one incompatible idle connection of its route, and only one admitted before this wait began. **Starts:** once a guest of the route has greeted during this wait with a lower revision, the wait stops asking for guests, so it starts at most one guest after that evidence arrives; it still claims a compatible connection that becomes idle. The evidence is the recorded greeting, not the live connection: the wait never closes a guest that greeted during it, but the unclaimed timer (`startedIdleMs`, 30 s, `coordinator.ts:327-334`) may close it before a 45 s tool-worker wait ends, and its greeting still counts. Admission removing the guest from the starting count (`lane-offers.ts:110-126`, `153-157`) therefore cannot trigger a second start.
5. When the wait ends with no compatible connection claimed, the coordinator first checks for an admitted compatible connection of the route that is busy with another turn. If there is one, the route is at capacity, not outdated, and today's capacity requeue applies (`coordinator.ts:771-786`). Otherwise the turn fails with `NativeSessionError('agent_vm_outdated')` only when a guest of the route **greeted during this wait** with a lower manifest revision. That greeting is current evidence of the relay's image. Without it, the existing outcomes apply: requeue when the route is busy, `agent_vm_unavailable` when no relay is running.
6. The failure is thrown before `recordChild`, so no command is recorded or sent and the existing pre-dispatch failure handling releases the slot, as for `agent_vm_unavailable`. The coordinator writes one `vm_manifest_outdated` event to stderr with the route key and both revisions, and no manifest content.

A route whose image is outdated therefore costs a turn its connection wait (15 s, or 45 s for tool workers) before the failure, which is the price of not trusting a greeting older than the wait.

**Probes are unchanged.** Executing a command and answering a probe about it are different questions. A probe is bounded and read-only, and most of today's no-map images can read revision-2 manifests and return the digest-bound proof. `probeConnections` keeps choosing peers by `terminalProbe` and `reapProof` only. A guest that cannot read the recorded manifest refuses the probe before any effect, which today's code already treats as an unconfirmed outcome.

The guest keeps validating every manifest before any effect.

Alternatives rejected:

- **Cache the route's latest greeting revision and fail before waiting.** After an image refresh the cached revision 1 would keep refusing turns before any new guest is started, so the refresh would need a coordinator restart (first plan review, finding 1).
- **Refuse at admission.** A guest at revision 1 still serves every manifest its schema reads.
- **Check at the session worker's slot claim.** The worker would need a revision that is unknown until a guest greets; guests start on demand.
- **Filter probes by revision.** It would strand capacity that a capable no-map guest could release (first plan review, finding 3).
- **A typed refusal frame from the guest.** It comes after `recordChild` and the send, and older guests cannot send it.
- **Requeue instead of failing.** Refreshing the image is an operator action; a requeue would loop. A terminal failure matches `agent_profile_retired`.

### `agent_vm_outdated` is a new failure code

Category `configuration`. Text, following `session-failure-text.ts`: "{Provider}'s agent VM needs an update", with recovery "Refresh the runner image (`pnpm vm:setup`, or rerun the provider scripts for an installed deployment), then run the step again." The code joins `SESSION_FAILURE_CODES`, `failure-model.ts` categories and texts, and the generated contracts. BI-032 adds a table test over every code; whichever of the two lands second adds the row.

Reusing `agent_vm_unavailable` was rejected: its guidance says the VM connection is missing, and the operator's action is different.

### The client level is tied to a ledger of effective write contracts

A contracts test, `contracts/tests/contract/local/client-level.test.ts`, reads `contracts/generated/openapi.json` and computes a SHA-256 over a canonical projection of every operation whose method is not GET, HEAD or OPTIONS. For each operation the projection holds:

- the method and path template;
- the effective parameters: the path item's parameters merged with the operation's, an operation parameter replacing a path-item one with the same `name` and `in`, each with `required` and its schema;
- `requestBody.required`, and for each media type its schema with every `$ref` resolved and every `x-intake-*` constraint on the media entry (such as `x-intake-max-bytes`);
- each success response (every `2xx` status): the status code, and for each media type the media type and its schema with every `$ref` resolved. The user decided responses are covered, because an old tab that cannot decode a committed write's response reports a failure for a write that landed; any response change, additive ones included, needs a `CLIENT_LEVEL` bump.

It strips the annotation keywords `description`, `title`, `$comment` and `examples` only where they are schema keywords, walking the schema by its structure: never as keys inside a `properties` map (or `patternProperties`, `$defs` or `definitions`), because `BatchCreate.title` (`contracts/src/capture.ts:236`) and the `CaptureEdit` payload's `description` are real fields. It also strips the operation's `x-intake-client` timeout policy. Error responses are left out of each operation: every operation declares the same `default` response, `ErrorDto` (`generate.cjs:120`, `129`, `156`), which the typed client validates in one place (`client-policy.ts:93`). Instead `ErrorDto`'s schema enters the digest once, so a change to it still needs a bump. Error codes are not in the document; the few the frontend branches on (such as `stale_question`) stay under the `CLIENT_LEVEL` comment's rule. The guest manifest digest uses the same walker. Keys are sorted; arrays keep their order.

The ledger, `contracts/tests/fixtures/client-write-levels.json`, holds `{ level, digest }` entries. The test requires the last entry's level to equal `CLIENT_LEVEL`, its digest to equal the computed one, and levels to rise by one. Equal digests at two levels are allowed: BI-028 PR-B2 bumps the level for a header-carried history identity that the document does not describe. Its failure message names the fix: bump `CLIENT_LEVEL` and append an entry.

**The replayed inbox receipt keeps one wire shape.** The inbox route replays a committed receipt to a tab of any level (`client-level.ts:8-9`), serialized with the current schema and validated by the tab's own, older client validator (`client-policy.ts:85-109`). Before the receipt-only lookup, the route validates the old tab's body against the current `SessionInboxSubmission` (`routes.ts:214-231`), and the lookup compares the exact key and payload (`inbox.ts:128-148`). So the request is frozen too: the inbox request schema and the response schema each have a frozen copy, `contracts/tests/fixtures/inbox-replay-request.json` and `inbox-receipt-response.json`, under the history check, and a contracts test compares the current schemas with them. The key and payload comparison is pinned by the test below; changing any of the three needs a versioned replay, out of scope here. A cross-level test, extending the existing PG replay case (`session-tools.integration.test.ts:516`), sends a committed send's frozen old request through the current HTTP route and decodes the replayed receipt with the frozen response validator, standing in for the oldest supported tab. Freezing was chosen over a separate legacy decoder because it is one rule with no second code path. Freezing was chosen over versioning now because nothing needs to change the receipt today.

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
| Unknown commit | `COMMIT` was sent and anything else happened: no answer, a connection failure, a connection-class error (class `08`, including `08007` transaction_resolution_unknown) or any other error not listed above | `outcome_uncertain`: "The outcome is unknown; the change may have been made. Read the current state before trying again." |
| Known commit, later step failed | `COMMIT` succeeded, then a step outside the transaction failed. Today's one case is `ask` with `preview: true`: its transaction commits the render requests and returns before any question exists (`handlers.ts:3362-3370`), and the images are delivered afterwards (`handlers.ts:3446-3449`, `2397-2480`), where every outcome after the enqueue is a failure after commit: removed evidence, an oversized image or set, lost delivery authority (no store), an exhausted image budget, a failed render, each a returned refusal (`2429-2477`), or a thrown delivery error | The committed result: the render requests were stored and no question was created, with an `incomplete` note carrying the original error code and reason (`media_evidence_removed`, `validation_failed`, `capacity_reached`, `tool_failed`) or, for a throw, that delivery failed; never a bare refusal that implies nothing changed. This holds for the host MCP response and through the guest: see [the guest passes the host's outcome through](#the-guest-passes-the-hosts-outcome-through). Every failure after the enqueue carries this, including a refusal `finishImageTool` returns directly (`still.output`, `handlers.ts:2470-2473`) when the photo is removed after a ready render was read. `preview_not_ready` keeps its code and message for a render still pending at the wait's end and a preview the sweep expired (`handlers.ts:2414-2427`), and also reports the stored render requests and that no question was created |

Steps inside the transaction stay there. `publish` queues a lead's successors (`queueSuccessors`, `handlers.ts:984-999`, called at `3023-3029` and `3299-3304`) inside its transaction, so their failure rolls the proposal back and is a known rollback; this change keeps them transactional.

Every durable effect a tool writes goes through explicit outcome handling: the session and lead write wrappers (`withSession`, `withLeadSession`); `fetch_evidence`'s photo-view receipt (`handlers.ts:640-685`), which already answers `outcome_uncertain` after its work returns and now also classifies its own `COMMIT`; `withBriefRead`'s retained-view write after the snapshot commits (`handlers.ts:1014-1041`), whose failure is a known commit of the read with an uncertain retention: the page is returned with its continuation token withheld and an `incomplete` note telling the agent to restart the read (`brief-read.ts:234-242`, `282-295`). Both synthetic readers stop at a page with no `next_page_token` (`synthetic-lead.ts:307`, `synthetic-turn.ts:136`), so PR-D makes each check `incomplete` first: on `incomplete` it discards the partial view and restarts the read within its existing retry bound, or stops without acting when the bound is spent. This keeps the page the agent already paid for while never handing out a token for a view that may not be kept; `outcome_uncertain` with no page would waste a committed read; and `ask`'s preview render requests. Task 7.1 confirms the list against every `transaction(` call in `handlers.ts`. The tool server's catch-all (`server.ts:278-300`) claims a rollback only when the error carries the wrappers' affirmative rollback mark, and otherwise answers `outcome_uncertain`, so its "changed nothing" message is never wrong. `outcome_uncertain` is already in the tool error list; `incomplete` is a new optional result field in the tool result contract. Advice never mentions a same-ID retry, because tools take no ID in this change.

### The synthetic lead does not resend an uncertain write

The new codes go to every session with no capability gate. The guarantee that an uncertain write is not resent is narrow: it holds only for a lead that runs this change's guard, and only while the checkpoint that records the drop is saved and reused by the next turn or attempt. Today's lead treats an unfamiliar error as final:

- **`record_observation`.** Any error other than `tool_failed` and `media_evidence_removed` sets the item to `null` and checkpoints it (`synthetic-lead.ts:635-646`); an item already in the checkpoint is skipped on every later turn (`:616-618`), so it is never sent again.
- **`propose_lot`.** Any error other than `tool_failed` and `stale` marks the group unformed and checkpoints it (`:763-770`); unformed observations are left out of every later grouping (`:663-668`).
- **`propose`.** Not safe today: an error on a lot formed this turn throws so the lot stays pending (`unpublishable`, `:953-962`), and a replacement attempt publishes it again. PR-D adds the smallest guard: `unpublishable` drops a lot on `outcome_uncertain` (`drop`, `:856-862`), so it is not published again, exactly as for a refused lot formed in an earlier turn.

Today a lost acknowledgement answers `tool_failed`, which the lead retries (`:635-646`): the observation stays eligible and a later turn can resend it. After this change `tool_failed` means an affirmative rollback, so that retry is safe. A lead on an older image keeps today's `propose` handling and can still republish an uncertain lot proposal, and any lead whose checkpoint is lost (Start fresh, a lost lineage directory) can resend; the #388 follow-up (operation IDs) resolves both.

**Known limit, deferred.** A write that landed while the lead marked it unrecorded or unformed, or a publication dropped without being confirmed, leaves an extra observation, a lot the lead never reuses, or a proposal the lead did not follow up. The operator sees it in Review. Closing it needs server-side dedupe by operation ID (the #388 follow-up); rounds 3 to 8 showed lead-side reconciliation cannot, so it is out of proportion here. PR-D registers it when it merges (task 7.6).

### The guest passes the host's outcome through

On a VM route the guest proxy stages images from the host's reply before the agent sees it (`mcp-proxy.ts:40-90`, `stage-evidence.ts`). Today any staging failure, and a host reply that never arrives, becomes a bare 502 (`mcp-proxy.ts:96-98`), so the agent loses the host's outcome. PR-D makes three changes. The host's successful preview reply carries the committed render request IDs and states that no question was created; today it carries only the preview metadata (`handlers.ts:2480-2495`), so the guest has nothing to pass on. When the host answered and staging fails, the proxy returns that structured result with the images removed and an `incomplete` note, and releases nothing for citation. When the coordinator's fetch to the host, or its read of the reply body, fails while the paired channel is live, it sends a typed indeterminate reply instead of throwing and destroying the socket (`coordinator.ts:978-1000`, `1031-1034`); the proxy and the isolated tool worker answer it with `outcome_uncertain`. When the paired channel itself is gone, today's interruption handling stands (`guest-turn.ts:188-198`, `tool-client.ts:52-60`) and the agent is promised no reply. The guest changes reach VM routes only with a refreshed runner image; older images keep the 502.

### Operation IDs move to a follow-up

The first plan added optional operation IDs, an `agent_tool_operation` table and idempotent replay. Round 1 of its review found that the design needed more than this change should carry, so it moved to the follow-up for [#388](https://github.com/MitchReyno/InvenTree-Importer/issues/388), whose lessons the technical debt register's [other findings](../../../docs/tech-debt.md#other-findings) keeps. Rounds 3 to 8 tried client-side reconciliation instead (unresolved-write markers in the lead's checkpoint, receipt reads, a guest capability and rollback fences) and found a new hole each round; only server-side dedupe by operation ID closes them, so that machinery moved to the same follow-up. The register records the lessons, among them: `propose_lot` can create a duplicate lot when its observations are operator-edited, so it needs an ID too; group lineages live in `agent_session_lineage`, not `processing_job`; `ask` with previews commits before rendering, so a stored result cannot replay its images; the migration makes a server rollback a database restore; and a lead must checkpoint each exact request, not only its ID, because a replacement attempt rebuilds requests against a newer revision.

### `/6` proposals with a superseded source are stored stale

Decided by the user: `/6` publications are accepted and marked stale (BI-022 PR-G2, which moves new leads to `/7`, is not scheduled). The checks `/7` runs and `/6` skips are the six in `requireCurrentReliance` (`handlers.ts:1746-1822`):

1. a relied-on proposal that is not current, at any depth (`notCurrent`);
2. a relied-on proposal published under a Match outcome, identity or binding its lot has moved on from (`reliesOnMovedOutcome`);
3. a cited observation not active at the cited revision;
4. a lot whose observation set is not at the cited version;
5. a replaced note, relied on or cited anywhere in the value;
6. a retired relied-on lot.

`/6` batches have no Match stage, and no current path lets a `/6` session cite a proposal recorded under one: only `/7` lot publications record the Match basis (`handlers.ts:1251`, `2980`), successors and replacements follow the lead's sealed version (`stage-policy.ts:101`, `session-replacement.ts:220`), and a session may cite only its own or pinned proposals (`handlers.ts:1697`). Check 2 is carried over so the two versions share one rule, but its `/6` case is unreachable until a supported cutover can produce it; check 2 is qualified through real `/7` publication instead (rule 7).

For a `/6` session, `publish` decides currentness under the Capture lock, before any publication effect. When any of the six holds, the proposal is stored already stale with reason `source_superseded` and the session receives the usual revision notice, but no publication effect runs: no successors are queued or revised (`handlers.ts:3023-3035`), and Review's stage plan leaves it out as it does every stale proposal (`lotProposals` in `processing/reads.service.ts`). The typed lead estimate (`leadEstimate`, `handlers.ts:1525-1530`) needs `examine-identity/1` and renders need `propose_images`, both `/7`-only, so no `/6` request reaches either. `/6` sessions publish only through `propose` (`propose_images` is `/7`-only, `server.ts:137-164`, `handlers.ts:1224-1235`), so the gate is inside `publish` and covers every effect it writes. Check 4 for a lead identity is already handled today: `onLeadIdentity` stores the proposal stale with reason `lot_regrouped` and returns early (`stable-identity.ts:81-102`, called at `handlers.ts:3028`). The plan keeps `lot_regrouped` there, the more specific reason; the gate adds the other five checks, and check 4 for any other `/6` proposal. The stale proposal never reaches Review or approval as current, and agents see the same notice they already handle, with no refusal loop.

#386's Undo case needs one lead change. After Remove and Undo restore a lot's set version, the identity stays stale, but the lead's `/6` estimate cites only notes and the observation set (`synthetic-lead.ts:1538-1546`), so no check sees the stale identity. The estimate's `relies_on` gains a `proposal` source for the lot's current identity, so check 1 stores the estimate stale.

This needs the stale marker and notice path to accept a proposal stored stale (`processing/currentness.ts`), and `publish` split into a decision and its effects; task 8 confirms both first.

Alternatives rejected:

- **Leave `/6` as it is.** Until PR-G2, every deployed session could publish a proposal resting on any of the six, and it would look current.
- **Refuse as `/7` does.** `/6` instructions are sealed and do not describe these refusals, and lot sessions have no brief to re-read, so an agent may loop on `stale` until its turn ends.

## State, authority and failure behavior

### Turn claim

```text
session worker ── driver(turn) ──▶ coordinator.runTurn
                                    │ schema unsupported? ─▶ agent_input_invalid (nothing claimed)
                                    ▼
                               turnConnection (bounded wait)
                                    │ compatible idle connection? ─▶ claim it
                                    │ otherwise demand a guest; close one incompatible idle one if lanes are full
                                    │ wait ends: a guest greeted during it with a lower revision? ─▶ agent_vm_outdated
                                    │            otherwise ─▶ requeue / agent_vm_unavailable, as today
                                    ▼
                               recordChild(command) ─▶ send ─▶ guest validates (unchanged)
```

- A revision is read only from an admitted greeting; a refused greeting is not evidence.
- Probes go to any peer with the needed proof capabilities; a peer that cannot read the recorded manifest refuses before any effect, which is today's unconfirmed path.
- A server rollback to a coordinator without the parser ignores the map; the image's flat fields keep it working.

### Write outcomes

- No state is added. The classification reads the transaction's own progress; a known commit's result is returned from data the transaction already produced.
- The synthetic lead keeps its checkpoint as today; PR-D only changes how `unpublishable` treats `outcome_uncertain`.

### Client level and manifest ledgers

No runtime change. The tests read generated and source files; `pnpm contracts:check` already proves the document matches the source.

## Verification strategy

Every required test reaches its behaviour through the real caller's request: the payload the real agent or lead sends, on a route that can take the path. A test that hand-builds a source or field the caller never sends, or exercises an effect its route cannot reach, cannot tell a right implementation from a wrong one; name such paths as unreachable instead of testing them.

| Outcome | Check | Boundary it establishes |
| --- | --- | --- |
| Today's late failure is pinned first | Fast tier: a fake guest that greets with flat fields only and refuses the manifest as an old image would; a turn whose manifest carries step instructions records its command and ends in the reap-pending path | The behaviour the change replaces, through the real coordinator and frames |
| Today's write answers are pinned first | PG tier with `commit-ack-proxy`: a committed `record_observation` whose acknowledgement is lost answers `tool_failed` "changed nothing"; the synthetic lead keeps such an observation eligible and a later turn resends it | The behaviour the change replaces |
| Greeting parse, build and mixed builds | Fast tier with real `Frames`: round trip; flat-only, map-only, both agreeing and disagreeing; unknown names; each malformed map; the interim coordinator's flat `raw_output` rule against the new greeting; the exact legacy command and probe still served; two-key status and catalogue tests unchanged | The greeting contract in both directions |
| Claim | Fast tier with the real bridge and fake guests: a no-map relay and a step-instruction turn fail with `agent_vm_outdated`, `recordChild` never called; a plain `/6` turn runs on the same guest; a plain-route no-map guest using the 21e8eb19 validator and a manifest with `part_description_style` or `web`: `recordChild` is never called and the guest receives nothing; a mixed pool picks the compatible connection; a relay switched to a revision-2 image mid-run serves the next turn without restarting the bridge; a full relay whose only idle connection is incompatible gets a new guest; a one-lane relay whose image is still old, on a 45 s tool-worker wait, whose guest greets early so the 30 s unclaimed timer closes it within the wait: no second start, and the turn fails with `agent_vm_outdated`; no greeting during the wait gives today's outcomes; a busy revision-2 connection and a fresh revision-1 greeting give the capacity requeue, not `agent_vm_outdated` | Peer selection, on-demand starts and ordering against record and send |
| Probes | Fast tier: a recorded revision-2 command; a no-map peer that reads it returns the removal proof; a peer that refuses the manifest leaves the outcome unconfirmed | Probe eligibility unchanged |
| Cumulative acceptance | Fast tier: the retained-manifest corpus through `acceptManifest` | Compatibility at the guest's reader |
| Ledgers | Contracts tests: digests, sequences, frozen schemas; negative controls on temporary copies for a new optional manifest field, a bump whose frozen schema leaves out one of two new fields, a changed write request schema, a changed path-item parameter, a flipped `requestBody.required`, a changed `x-intake-max-bytes`, a changed constraint on a `properties.title` or `properties.description` field, an added field in a write's success response schema, a changed `ErrorDto`, and a changed inbox receipt response against its frozen copy; a cross-level test validating a replayed receipt with the frozen validator; CI script tests for an appended entry (pass), an edited entry (fail), a corpus manifest or frozen schema edited at the same path (fail) and a removed corpus file (fail) | The bump rules and their history |
| Outcome classification | PG tier with `commit-ack-proxy`, extended with a mode that drops `COMMIT` before PostgreSQL receives it: committed and uncommitted unknown commits answer `outcome_uncertain`; a work error and a commit-time constraint rejection answer `tool_failed` with `rolled_back: true`; `08007` and a connection-class error during `COMMIT` answer `outcome_uncertain`; an `ask` with `preview: true` whose render returns `failed` or whose delivery throws after the commit reports the stored render requests and `incomplete`, with no question row; `preview_not_ready` stays its own result; a `publish` whose `queueSuccessors` fails answers `tool_failed` and leaves no proposal; the `outcome_uncertain` message says the outcome is unknown and to read the current state before retrying, asserted as text; a typed refusal (an oversized image) after a successful render reports the stored render requests and keeps `validation_failed` as the reason; a `fetch_evidence` photo-view receipt and a `withBriefRead` retained-view write whose `COMMIT` loses its acknowledgement, and an unmarked error reaching the catch-all, each answer `outcome_uncertain` or the result with `incomplete`, never "changed nothing"; the synthetic lead and the synthetic turn given an `incomplete` brief page discard it and restart or stop, never treating it as the end | Each row of the classification table |
| Synthetic lead | Fast or PG tier, characterization first: after a lost acknowledgement answered `tool_failed`, a later turn resends the observation; `record_observation` and `propose_lot` answering `outcome_uncertain` are checkpointed as unrecorded or unformed and not sent again by a later turn or a replacement attempt that reuses the checkpoint; with PR-D's guard, `propose` answering `outcome_uncertain` on a lot formed this turn drops it and a replacement reusing the checkpoint does not publish it again | The lead does not resend uncertain writes while its checkpoint is reused |
| `/6` currentness | PG tier: a `/6` proposal for each of the four other checks a `/6` session can reach is stored stale with `source_superseded` and its notice; a lead identity on a moved observation set keeps `lot_regrouped`; a `/6` lot-session proposal on a moved observation set gets `source_superseded`, a notice and no effects; a `/6` lead identity through `propose` with a current observation set and a replaced note queues or revises no successor and is not in Review's stage plan; the lead's real estimate after Remove and Undo between its calls is stored stale; a current `/6` proposal publishes as today; check 2 through real `/7` publication: a `/7` lot proposal published under Match, the outcome moved, then a `/7` proposal relying on it refused | The decision runs before every publication effect |
| Failure text | Contracts and frontend tests: the code's category, summary and recovery render | API and UI text |

Limits: fake guests stand in for old and refreshed images; no real older runner image is run. A real-VM check that a refreshed image advertises `manifest: 2` belongs on the greeting PR as manual evidence, if Mitch wants one; the smoke suite (`tooling/deployment/tests/dispatch/smoke.sh`) can carry it.

## Migration, rollout and recovery

- **Greeting and claim.** Deploy the server and the runner image together, as the deployment guide asks. A server deployed before its image is refreshed refuses turns whose manifests need revision 2 with `agent_vm_outdated`. That includes every `shared-vm-agent/3` tool-worker turn, even one with none of the optional fields, because revision 1's schema predates that profile; refreshing the image and running the step again recovers, with no coordinator restart. The deployment guide's two per-field paragraphs (effort, step instructions) become one rule.
- **Write outcomes.** No server state. The publication guard ships in the lead, so it takes effect on the VM route only once the runner image is refreshed; older images keep today's handling. A server rollback returns to today's answers, where a lost acknowledgement is `tool_failed` again and the lead may retry it, as today.
- **Ledgers and CI.** Test and CI only.
- No migration. No live operation is authorized by this plan.

## Risks and decisions

Risks:

- Treating every pre-map guest as revision 1 refuses turns that today's images would run, until the image is refreshed. Mitigated by the clear code and the existing refresh step; managed `pnpm dev` rebuilds the image.
- An outdated route costs each affected turn its connection wait before failing.
- A write that landed while the lead treated it as final leaves an extra observation, a lot the lead does not reuse, or a proposal it did not follow up, visible in Review. Older images and lost checkpoints can still resend an uncertain write. The first is deferred (PR-D registers it) and #388 records the second; the #388 follow-up resolves both.
- An older runner image still answers a staging failure with a bare 502, until the image is refreshed.
- Coordinator and synthetic lead changes collide with BI-031's restructuring; whichever lands second rebases.

Decisions made by the user:

1. `/6` proposal currentness: accept and mark stale, as [above](#6-proposals-with-a-superseded-source-are-stored-stale).
2. The client-level digest covers write success responses as well as requests.
