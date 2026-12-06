# Change proposal

## Problem and intended outcome

Components of Bench Intake are deployed separately: the API and session worker, the agent VM's runner image, and the browser tab left open across a deploy. When they disagree, the failure shows up late, in the middle of a turn or after a write, instead of before anything starts (technical debt register, [ranked item 5](../../../docs/tech-debt.md#5-version-skew-between-components-fails-late)). Four gaps make up the item:

- **Guest manifests.** A server that seals a manifest field an older runner image does not know sends the turn anyway. The guest refuses the manifest only after the coordinator has recorded and dispatched the command, so the turn ends as an unexplained interruption and the slot waits on a reap. Each new field (`agent.effort` in #291, `stage_instructions` in #296) made older guests refuse whole turns until the image was refreshed.
- **Browser writes.** A tab sends a client level with every request, and the server refuses unsupported levels (BI-028 PR-B1, #336). Nothing makes a PR that changes a write operation bump that level.
- **Proposal currentness.** Proposals from `/6` sessions skip four of the `/7` source checks at publish.
- **Retries.** An agent write whose commit acknowledgement was lost is reported as `tool_failed`, "changed nothing", and a retry duplicates it. The tools take no operation ID.

The outcome:

- The guest's turn greeting carries one named capability map, read through one parser, with a manifest revision. The coordinator refuses a turn whose sealed manifest needs a higher revision when it claims a guest connection, before it records or sends the command, with its own failure code, `agent_vm_outdated`.
- A contracts test fails when the request contract of a browser write operation changes without a new client level.
- An agent write that can create a duplicate takes an optional operation ID. A retry with the same ID returns the first call's result instead of writing again, and a lost commit acknowledgement is reported as uncertain rather than as a failure that changed nothing.
- Whether `/6` sessions get the `/7` source checks is left to the user, as a separate optional slice, because BI-022's activation shrinks the gap to retained and bridge sessions.

## Change identity and linked items

Change name: `catch-version-skew-early`. Branches and commit/PR subjects use it, for example `feat(catch-version-skew-early): refuse manifests a guest can't read before dispatch`.

Linked item: BI-034 (Catch version skew between components early), added to `docs/PLANNED_FUNCTIONALITY.md` under Maintenance by this change. The register's item 5 links here.

## Current behavior and evidence

### Guest manifests

- The guest greets with a flat object (`shared-vm/guest-turn.ts:69-85`): `ready: 'bench-vm-turn/1'`, booleans (`reapProof`, `terminalProbe`, `builtinTools`, `evidenceFiles`, `turnPolicy`, `claudeSubscription`, `codexSubscription`, `providerStatus`, `modelCatalog`), one integer revision (`evidenceRelease`) and one report (`memoryBytes`). Status and catalogue peers greet with exactly `{ ready, provider }`, and the coordinator refuses any other key count (`coordinator.ts:339-365`).
- The coordinator reads each field ad hoc while admitting a turn connection (`coordinator.ts:244-301`). The two early refusals there, `runner_turn_policy_unsupported` and `runner_evidence_release_unsupported`, destroy the socket at admission, before any turn is matched to it.
- Nothing in the greeting says which manifest fields the guest accepts. The guest validates every command's manifest against the `ProcessingInputV6` schema built into its image (`guest-turn.ts:99`), and every manifest object has `additionalProperties: false`, so an unknown field fails validation.
- That validation runs after the coordinator has committed the command with `recordChild` and sent it (`coordinator.ts:881-888`). The guest's refusal closes the connection; the coordinator's disconnect path probes the journal, finds no record and throws `ResearchReapPendingError` (`coordinator.ts:1032-1072`). The operator sees an interrupted turn, not a version problem.
- Optional `/6` fields added under the same `bench-intake-input/6` identifier: `pinned_proposal_ids` (#97), `part_description_style` (#227), `web` (#229), `agent.effort` (#291) and `stage_instructions` (#296, BI-023). The guest started sending `evidenceRelease: 1` in #262, after `web` and `part_description_style`, and the coordinator refuses tool-worker guests without it. The [deployment guide](../../../tooling/deployment/README.md) says an older guest refuses manifests with an effort or step instructions "and the turn fails before the CLI starts".
- `/7` (`contracts/src/stage-input.ts`) is sealed only under a test-only switch (`config.ts:172-186`, `processing/stage-policy.ts:66-78`) and the guest does not accept it yet; BI-022 PR-G2 (`agent-stage-inputs-outputs` task 11) changes the guest, coordinator and tool worker to accept `/7` and `shared-vm-agent/4`.

### Browser writes

- `CLIENT_LEVEL = 2` and the header `x-intake-client-level` (`contracts/src/client-level.ts`), set by the typed-client middleware on every request (`contracts/src/client-policy.ts:68`).
- The server accepts only `SUPPORTED_CLIENT_LEVELS = {CLIENT_LEVEL}` and refuses any other level with 409 `update_required` before routes run, except the inbox receipt replay and the Records lookup POST (`intake-server/src/api/client-level.ts`, `api/server.ts:136`). The frontend latches update-required (`frontend/src/lifecycle/write-gate.ts`).
- BI-028 PR-B2, PR-B4 and PR-B5 plan to bump the level to 3, 4 and 5 with no overlap window. Nothing ties a bump to a change in the write operations: `contracts/generated/openapi.json` (73 paths, 34 non-GET operations, generated by `contracts/scripts/generate.cjs`) can change without one.

### Proposal currentness

- Every session's publish refuses removed sources (`agents/tools/handlers.ts` `refuseRemovedSources`). Only `/7` sessions also run `requireCurrentReliance`: a stale relied-on proposal, one published under a moved Match outcome, an observation not at the cited revision, a changed observation set, a replaced note or a retired lot (`handlers.ts:1746-1821`).
- `/5` and `/6` proposals carry the same `relies_on` sources (`contracts/src/processing.ts:453-469`), so the checks could apply. Deployed sessions all seal `/6` today. After PR-G2, new leads seal `/7`; `/6` remains for retained attempts, sessions draining at the cutover, and the paired synthetic bridge route.

### Retries

- Write tools: `record_observation`, `propose_lot`, `regroup`, `propose`, `propose_images`, `ask`, `reply`, `status` and the acknowledgement in `read_inbox` (`handlers.ts:3105-3488`). Each runs in one transaction (`withSession`, `withLeadSession`).
- Any thrown error, including a lost acknowledgement of a `COMMIT` that took effect, becomes `tool_failed`, "The tool failed unexpectedly and changed nothing. Try again later." (`agents/tools/server.ts:278-300`). `fetch_evidence` alone tells the two apart and answers `outcome_uncertain` (`handlers.ts:628-688`).
- Who retries: provider agents may call any tool again after `tool_failed`, as its message invites. The synthetic lead retries `record_observation` and `propose_lot` in a later turn when they answered `tool_failed` (`agents/session/synthetic-lead.ts:459`, `585`), and the lot publications through `propose`.
- The [archived notes of `harden-validation-follow-ups`](../archive/2026-12-06-harden-validation-follow-ups/notes.md) record the gap as an open item: "Add an operation id the server deduplicates on, and have the synthetic lead pass one."

Which writes a replay duplicates is in the design's [retry classification](design.md#which-writes-get-an-operation-id).

## Scope and non-goals

Included:

- A named capability map in the turn greeting, a single parser for the greeting, the manifest revision and its ledger, the claim-time refusal and its failure code, the deployment guide and architecture updates.
- A contracts test and ledger that tie `CLIENT_LEVEL` to the request contracts of the write operations.
- An optional operation ID on `record_observation`, `propose`, `propose_images` and `ask`, with idempotent replay stored in the effect's transaction; `outcome_uncertain` for a lost commit acknowledgement in every write tool; the synthetic lead passing IDs from its checkpoint.
- Characterization tests of today's behaviour, first.
- The `/6` proposal currentness slice, only if the user chooses it, as described in [Open decisions](#open-decisions-and-assumptions).

Non-goals:

- A new turn protocol identifier. The map is additive under `bench-vm-turn/1`.
- Changing the status and catalogue greetings, which older coordinators require to have exactly two keys.
- Per-field capabilities. One revision covers the whole manifest (see the design).
- A second browser version, or an overlap window of supported client levels. BI-028 owns the level, its bumps and the update-required latch.
- Detecting a semantic change to a write that leaves its schema unchanged, or a contract carried only in headers. The test is a tripwire for schema changes; the comment on `CLIENT_LEVEL` still governs the rest.
- Operation IDs on `propose_lot`, `regroup`, `reply`, `status` and `read_inbox`, whose replays cannot duplicate (see the design).
- Retrying anything automatically. The server deduplicates; it never replays an unknown write by itself.
- Changing `fetch_evidence`, which already reports uncertainty.

Compatibility: an image built before this change sends no map, so the coordinator treats it as manifest revision 1 and refuses manifests that carry an effort or step instructions until the image is refreshed. The deployment guide already tells the operator to refresh the runner image with every server update, and managed `pnpm dev` rebuilds it.

## Reuse and dependency assessment

All four parts extend existing code: the greeting and admission in `agents/shared-vm/`, TypeBox schemas and AJV in `contracts`, the generated OpenAPI document, `node:crypto` for digests, PostgreSQL for the operation ledger and the existing `fetch_evidence` uncertainty pattern. No external package decides any of these contracts.

| Option and relevant version | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Extend the existing greeting, contracts and tool transaction (recommended) | Keeps `bench-vm-turn/1`, the coordinator's admission and the tool server's transaction seam; one parser and two small ledgers; no new runtime dependency | Custom canonicalization for the two digests; the ledgers are append-only by review, not by tooling | `shared-vm/guest-turn.ts`, `coordinator.ts`, `contracts/src/client-level.ts`, `contracts/scripts/generate.cjs`, `agents/tools/handlers.ts:628-688`; checked 2026-12-07 | Digest stability across TypeBox upgrades, checked by the ledger tests themselves |
| OpenAPI diff tools such as [oasdiff](https://github.com/oasdiff/oasdiff) to detect breaking write changes | Classifies changes as breaking or not | A Go binary in CI; "non-breaking" additive changes still change what an old tab sends or decodes, and BI-028 refuses any other level anyway, so any change needs a bump; it would need the base document from Git | Project README, checked 2026-12-07 | Not adopted; no proof of fit attempted |
| JSON canonicalization packages (RFC 8785, for example [`canonicalize`](https://www.npmjs.com/package/canonicalize)) | Standard key ordering for the digests | The inputs are this repository's own TypeBox and OpenAPI JSON, with no floats or non-ASCII keys that need RFC 8785's number rules; sorting keys is a few lines | [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785), checked 2026-12-07 | Revisit if a schema gains non-integer numeric constraints |
| Idempotency libraries or middleware (for example Stripe-style idempotency keys in Express or Fastify plugins) | A familiar pattern | Agent tools run over MCP inside this app's own transaction and locks; an HTTP-level cache would sit outside the transaction and could not commit the record with the effect | `agents/tools/server.ts`, `handlers.ts` `withSession`; checked 2026-12-07 | Not applicable |

Recommendation: extend the existing stack. The policies that matter, which manifest revision a guest reads, which level a browser must send and which writes may replay, are this application's own, and each must commit with or be checked against its own state.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `shared-vm-execution`: added requirements "Turn greetings carry a capability map", "The coordinator reads turn greetings through one parser", "Guests advertise the manifest revision they accept" and "A manifest the guest can't read is refused before dispatch".
- `processing-agent-sessions`: added requirements "An outdated agent VM is its own failure", "Agent writes can be retried with an operation ID", "A reused operation ID must match its operation" and "A lost commit acknowledgement is reported as uncertain".

The browser-write test changes no runtime behaviour, so it has no delta; BI-028's `live-updates` delta owns the client-level requirement. The optional `/6` currentness slice would add its own delta once the user chooses an option.

## Impact and dependencies

- **Contracts:** a guest manifest revision module and its ledger test; the client-level ledger test; the new failure code and its text; `operation_id` on four argument schemas; `operation_conflict` in the tool error list; regenerated `openapi.json` and `api.d.ts`.
- **Intake server:** `agents/shared-vm/` (greeting, parser, coordinator claim, guest), `agents/failure-model.ts`, `agents/tools/handlers.ts` and `server.ts`, `agents/session/synthetic-lead.ts`, one migration for the operation ledger and its grants, `agents/ARCHITECTURE.md`.
- **Frontend:** the new failure code's text through the shared contracts; no new UI.
- **Deployment:** the runner image must be refreshed with the server (already required); the deployment guide's per-field paragraphs are replaced by the revision rule.
- **BI-029** (`capture-agent-raw-output`, #329): `raw_output` goes in the map under the same name, meaning "absent sends the legacy packet". Whichever lands second adapts, as the design describes.
- **BI-028** (`push-agent-activity-live`): the client-level test should land before or with PR-B2, the first real bump. It keeps `CLIENT_LEVEL` and the header names.
- **BI-022** (`agent-stage-inputs-outputs`) PR-G2: accepting `/7` and `shared-vm-agent/4` in the guest is the first bump after this change (manifest revision 3). PR-G2 is not scheduled and is gated on the user.
- **BI-032** (`name-agent-failure-causes`, #339) adds a table test over every failure code's category and text; `agent_vm_outdated` joins it, whichever lands second.
- **BI-031** (`explicit-agent-turn-state`, #337) restructures `coordinator.ts` and the synthetic lead; the claim check and the lead's operation IDs rebase onto whichever lands first.
- **BI-033** (`provision-grants-once`, #340): the operation ledger's grants join its matrix if it has merged, or use today's grant functions if not.

## Open decisions and assumptions

Decisions for the user:

1. **`/6` proposal currentness.** Three options, described in the design's [`/6` currentness options](design.md#6-proposal-currentness-options): leave `/6` as it is; refuse `/6` publications as `/7` does; or accept them and mark them stale at once. The recommendation depends on when PR-G2 is expected. If it is near, leave `/6` alone; if it is far off, accept and mark stale, because refusing would reach agents whose sealed `/6` instructions don't explain the refusal. The slice is optional and nothing else depends on it.
2. **Write responses in the client-level digest.** The recommendation is to cover each write's success response as well as its request, because an old tab that cannot decode a committed write's response reports a failure for a write that landed. The cost is a forced reload for additive response fields too.

Assumptions:

- A guest that sends no map accepts every `/6` field except `agent.effort` and `stage_instructions`. Tool-worker guests without `evidenceRelease` (#262) are refused already, and #262 came after `web` and `part_description_style`. A plain-route guest older than #229 would still fail late; none is expected to be deployed.
- The runner image and the server are deployed together, as the deployment guide asks, so no bridge rule infers a revision from unrelated greeting fields.
- Provider agents read tool argument descriptions; the operation ID guidance goes there, not in the sealed instruction packs, so no profile revision is needed.
