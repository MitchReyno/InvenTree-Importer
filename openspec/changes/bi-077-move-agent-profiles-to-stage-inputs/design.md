# Design assessment

## Context and grounding

The stage pipeline (`bench-intake-input/7`), its tools, briefs, lot groups, Match and image tools already run for `shared-vm-agent/4` and for `synthetic-session/1` on the local route. They are selected by the sealed input, not by the profile: `offered` in `agents/tools/server.ts` and `sessionToolNames` in `agents/session/session-runner.service.ts` read the input's version and stage, and the host worker already has the image tools (`configuredImageOperations`, with `pnpm dev` passing the shared local decoder owner to every worker in `tooling/dev/stack.cjs`). What a configuration lacks to seal `/7` is:

1. **Host:** a profile with `/7` instruction rows and digests, a `/7` input shape for it, and something that records a photo release after a host CLI receives an image.
2. **Synthetic bridge:** a sealed route the bridge worker accepts, a release on the coordinator's synthetic tool path, and a guest that checks the route.
3. **Retirement:** configuration that can no longer choose `native-agent/2` or `shared-vm-agent/1`.

Complexity: moderate. One migration of instruction rows, contract additions, a new release point in two places, and configuration changes across the launcher and server, each following an existing pattern. The work is mostly in tests that start processes with a retired profile and in docs.

Evidence paths are listed in the [proposal](proposal.md#current-behavior-and-evidence).

## Goals and constraints

- Every profile a server can be configured with seals `/7` for a batch with no lead ([processing-stage-pipeline delta](specs/processing-stage-pipeline/spec.md)).
- Host sessions run under `native-agent/3` with no web, no built-in tools and `native_unverified` ([processing-agent-sessions delta](specs/processing-agent-sessions/spec.md), [shared-vm-execution delta](specs/shared-vm-execution/spec.md)).
- Every route records a `/7` photo release after its handover, and only then.
- `INTAKE_VM_AGENT_TOOLS` is refused as unused; relays always carry tools ([development-launcher delta](specs/development-launcher/spec.md)).
- No compatibility for retained `/6` rows: the batches are removed ([AGENTS.md, Database contents](../../../AGENTS.md#database-contents)). No backfill, refusal path or dual-read is added.
- Leave the `/6` pipeline and superseded profile code for BI-011, and keep edits in the files BI-078 to BI-080 will split local and small.

## Decisions by Mitch

Mitch answered the brief's three open questions on 2026-12-22: "go with the recommendations", and he kept host Research without web, accepting the quality limit below. They are decided, not assumptions.

- **A1. The profile is `native-agent/3` (decided).** It follows `native-agent/2` in the `native-agent/*` family that "Host sessions keep no built-in tools" already names, and `runsOn` already reports any non-VM, non-synthetic profile as `host`. A name such as `host-stage-agent/1` would need those two rules changed too. Applied in D1 and D2.
- **A2. Research runs on the host without web, and every stage is queued as today (decided; quality limit accepted).** `webAccess` (`processing/sessions/session-policy.ts`) stays true only for `shared-vm-agent/4`, so the host seals web off, as the synthetic profile does. No per-profile stage gating is added. Applied in D4.
- **A3 (decided). The host texts are `shared-vm-agent/4`'s with the web and guest-workspace lines removed,** plus one line saying the session has no web access, stored as the host profile's own rows with their own digests. Applied in D3.

**The quality limit A2 implies, which Mitch accepted.** A host Research session can use only its brief, the batch's photos and PDFs, the operator's facts, Examine's identity, the catalogue vocabulary and `match_logo`. It cannot look up a datasheet, an NSN or CAGE record, a data book or a cross-reference. So in identify mode most lots without a printed MPN and maker end `unresolved`, and Match then asks the operator; in full and gaps modes a parameter, description or datasheet is filled only when a PDF of the batch states it, so most `research/1` values stay empty. Host Research mainly restates Examine's identity in Research's shape and records what the batch's documents say. Examine and Images do not depend on web and are unaffected. For web-backed Research, use `shared-vm-agent/4`.

## Decisions and alternatives

### D1. `native-agent/3` is a stage-only host profile

- `sessionProfiles` gains `native-agent/3` with instruction version `native-agent/3`, its base digest and tool profile `native-session-stage-tools/1`. `stageOnlyProfile` and `packCarriesRules` (runner) include it, so it seals only `/7` and its opening leaves out the rules its packs carry, as `/4`'s does.
- `session_route` is `local` (it runs on the worker's host), `qualification` `native_unverified`, handler `processing/5`.
- One predicate, `hostAgentProfile(profileId)` in `session-policy.ts`, replaces the seven `=== 'native-agent/2'` checks listed in the proposal. It is true for `native-agent/2` and `native-agent/3`, so the `/6` host tests that build a `native-agent/2` config directly keep running until BI-011 removes them. `jobManifestQualification` and `configuredRunnerStatus` use it with `vmAgentProfile`.
- `builtInDriver` accepts a manifest whose profile is a host profile.
- Rejected: giving `native-agent/2` the stage tools in place. Its row, instruction digest and tool profile are immutable and describe `/6`; BI-011 removes them.

### D2. Contracts

- `ProcessingInputV7` (`contracts/src/stage-input.ts`) gains a host variant: `session_route: 'local'`, `profile_id` and `instruction_version` `native-agent/3`, `agent: AgentSelection`, `settings_revision: Revision`, for the lead and lot scopes.
- The synthetic variant's `session_route` becomes `'local' | 'bridge'`.
- `ProcessingCommandV5`'s `profile_id` union gains `native-agent/3`.
- The generated OpenAPI and types are regenerated. These are additive; nothing reads a retained input of the new shapes before PR-B and PR-C seal them.

### D3. Host texts derived from `/4`'s, with a parity test

One migration (the next free number; `0081` on `main` today) adds the `native-agent/3` pair to `processing_profile_version_pair_check`, inserts the profile row with its base instructions, one `processing_stage_instructions` row per stage and the `processing_stage_guide` sections. The rows are immutable like `/4`'s. Digests go in `sessionProfiles`, `stagePacks` and `stageGuides`.

Each host text is `/4`'s current text (as migration `0079` and any later pack migration left it) with a fixed list of edits:

| Text                      | Edit                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base instructions         | Remove the web search/`WebFetch`/`curl` line, the guest-workspace sentence, "web pages" from the data list and "then web sources" from the precedence; add one line under Working: no web access, work from the brief, the batch's evidence and documents and the vocabulary, and say where you looked when they don't settle a value |
| Examine pack              | None expected (no web or guest line today); kept as its own row                                                                                                   |
| Research pack             | Datasheet: "a PDF of the batch you opened", without "by URL"; remove the distributor-page and web-page source lines; drop `nsn-and-data-books` from the guide list |
| Images pack               | None expected; own row                                                                                                                                            |
| Research guides           | Drop the `nsn-and-data-books` section (all web sites); remove the identify-mode web search lines and the guest-workspace and download lines in `datasheets`; a datasheet fill is a PDF of the batch |
| Examine and Images guides | None expected; own rows                                                                                                                                           |

The implementing PR writes the exact list as data next to its test (a fixture of `{ text, find, replace }` entries) and records it in `notes.md`. An integration test reads both profiles' rows after the migrations and checks, for each text, that every `find` occurs exactly once in `/4`'s text and that applying the list gives the host's text byte for byte; it also checks that no host text contains `WebFetch`, `curl`, `web search`, `guest` or `web page`, and that the digests in `session-policy.ts` and `stage-policy.service.ts` match the stored rows.

The test is what keeps the two in step: BI-071 PR-B, BI-072 and `revalidate-stale-lots-in-session` each plan a new `/4` pack migration. Whichever lands after this change fails the parity test until it adds the matching host rows in the same migration. If one lands before this change, PR-B copies its result.

- Rejected: sharing `/4`'s rows. The packs tell the agent to use web search and the guest workspace, which a host session lacks, and a profile's rows are keyed by profile.
- Rejected: host texts written independently. Two rule sets would drift; A3 asks for reuse.

### D4. No web and no stage gating on the host

`webAccess` is unchanged: true only for `shared-vm-agent/4`. The host seals `WEB_OFF`, `webGuidance` gives its opening no web lines, the session history shows its web setting as null, and Agent settings keeps both Web research switches disabled for it ("Profile without web access" in `app-settings`, already true for any profile other than `/4`). Examine, Research and Images are all queued as today.

- Rejected by Mitch (2026-12-22): queuing only Examine and Images on the host until host web containment exists. It needs per-profile stage gating in Start, Match's queueing and the Processing view, and leaves host batches with no Research output for Match's identify path.

### D5. The host tool server records a host session's photo release

A host CLI reads its MCP replies straight from the intake tool server, so the server is the component that hands the image over.

- For a principal whose profile is a host profile and whose input is `/7`, a `fetch_evidence` reply that carries an image and a `view_seq` registers that view on the request. The server records the release (`recordPhotoRelease`) when the response emits `finish`, that is when the whole reply has been written to the CLI's connection. A response that closes without finishing records nothing.
- The attempt's next tool request waits for every release of that attempt still committing, at most `RELEASE_HOLD_MS` in all, as the coordinator's next request does (`coordinator.ts`); the constant moves to a module both import. A citation that still finds the view unreleased is refused and the session can fetch again.
- The hold is keyed by attempt and kept in the tool server process; a worker restart drops it, and the release, once committed, survives as today.
- VM tool sessions keep the coordinator's guest acknowledgement; the local synthetic driver keeps its own release. Neither changes.
- Rejected: recording the release before replying. A reply that never reaches the CLI would then be citable.
- Rejected: a host MCP proxy process like the guest's. The tool server already writes the reply directly over loopback; a proxy adds a process and a hop and changes nothing about when the bytes arrive.

This sits in `agents/tools/server.ts` and a small release-on-handover helper, not in `handlers.service.ts`, which already returns `view_seq`. BI-079 moves handler code and does not need to move this.

### D6. The synthetic bridge seals and runs `/7`

- **Sealing:** a synthetic `/7` input seals `session_route` from the configuration's `syntheticRoute` (`session-input.ts`), and `configuredInputVersion` returns `/7` for `synthetic-session/1` on either route.
- **Claim:** the runner's blanket `waiting` for a synthetic `/7` input on a bridge worker becomes a route comparison: a synthetic `/7` input whose sealed route is not the worker's `syntheticRoute` stays `waiting`. The worker's startup check that its pairing matches `INTAKE_SYNTHETIC_ROUTE` (`session-worker-main.ts`) stays.
- **Coordinator:** on the synthetic tool path (`msg.tool`), after it sends the result frame of a `/7` `fetch_evidence` whose result is `ok`, carries an image content block and a `view_seq`, the coordinator records the release through `context.releaseView` in the background and holds the next tool or MCP request on that commit, as its `mcp` path does. Only `structuredContent` still goes to the guest; the synthetic guest needs no image bytes.
- **Guest:** the plain guest admits a synthetic `/7` manifest only when its sealed `session_route` is `bridge`, and otherwise refuses it with `invalid_profile` before any effect. This is the check [#506](https://github.com/MitchReyno/InvenTree-Importer/issues/506) asks for; the PR fixes it.
- The coordinator offers the synthetic turn its `/7` tool names (`turn.tools` from `sessionToolNames`), so the scripted lead, Research and Images reach the stage tools. Image tools run in the host worker's tool server with its decoder, as for `/4`.

### Release and route checks by event order

| Event                                                              | Host (D5)                                                                                     | Synthetic bridge (D6)                                                                              |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Turn aborted or connection lost before the reply is written        | No `finish`, no release; a later citation is refused until the photo is fetched again         | Send fails, no release; the turn ends as today                                                     |
| Turn aborted after the reply is written, before the CLI used it    | Released, as on the VM route once the guest acknowledges; the view was handed over            | Released after the send; the scripted guest has the result                                          |
| Next request arrives before the release commits                    | Waits for every pending release of the attempt, up to `RELEASE_HOLD_MS`                       | The coordinator holds the next tool or MCP request the same way                                    |
| Request sent in parallel, before the fetch reply finished          | Not held; the session has not seen the image, so a citation of it is correctly refused        | The guest sends calls in sequence; not reachable                                                   |
| Release write fails or outlasts the hold                           | Logged (`view_release_failed`); the next request runs; a citation is refused; refetch works   | Logged as `vm_view_release_failed` today; same outcome                                             |
| Worker restarts between `finish` and commit                        | The hold is lost; the release is either committed or absent, and absent means refetch         | Same                                                                                               |
| The same photo fetched twice (retry)                               | Each view gets its own release; recording one twice keeps the first (`recordPhotoRelease`)    | Same                                                                                               |
| Synthetic route changed between sealing and claim                  | —                                                                                             | The input waits until a worker on its sealed route claims it; dev only, and the wipe clears it     |
| Replacement attempt sealed after a route change                    | —                                                                                             | It seals the current route; a batch can hold both routes, each attempt run by its own worker      |
| A `local` synthetic `/7` manifest reaches the plain guest          | —                                                                                             | Refused with `invalid_profile` before any effect (#506)                                            |

### D7. `shared-vm-agent/1` and `native-agent/2` are retired at configuration

- `processingConfig` (`config.ts`) accepts only `synthetic-session/1`, `native-agent/3` and `shared-vm-agent/4`; it refuses the other `sessionProfiles` keys with `unsupported_processing_profile`, so the web process and the worker both refuse at startup.
- The launcher (`tooling/dev/settings.cjs`) selects `native-agent/3` for real agents on the host and `shared-vm-agent/4` for real agents in the VM. `INTAKE_VM_AGENT_TOOLS` joins `RETIRED_SETTINGS` as unused, so `pnpm dev`, `pnpm vm:setup` and `pnpm codex:login` refuse it with `retired_development_setting`; `resolveVmLaunch` always starts relays with the tool flag, and the `INTAKE_PROCESSING_PROFILE` replacement text names only the two remaining switches. The environment allowlist (`tooling/dev/environment.cjs`) drops it.
- `configuredInputVersion` seals `/7` for every selectable profile. It still returns `/6` for the two retired IDs, which only tests that build a config directly can reach; BI-011 removes those tests with `/6`.
- **Left for BI-011** (decided by Mitch on 2026-12-22; BI-011's plan, draft PR #1148, puts the plain route in its PR-F, which waits for this change's PR-D): the two profiles' contract literals, `sessionProfiles` entries and migration rows; the plain provider lane in the coordinator, the guest's plain provider path and relay `plain` mode; `VM_PROFILES` and `vmAgentProfile`'s `shared-vm-agent/1`; `requirePreviewRelay`; and the test support (`tests/support/guest-turn.ts`, `vm-hops.ts`, `vm-lanes.ts`) that drives the plain provider route directly. Nothing selects them after this change, which is BI-011's "remain only in tests and applied migrations" case. Moving that test support onto the tool route is large and touches the coordinator file BI-078 also splits.
- Rejected: deleting the plain provider route here. It would add moving three VM test-support modules onto the tool route and editing the coordinator alongside BI-011's work. BI-078's proposal (draft PR #1143) is being corrected to match.

### D8. The wipe replaces any `/6` refusal

When the cutover (PR-D) lands, the development databases' batches are removed with `pnpm dev:wipe-batches --write --yes`, which keeps configuration ([local development](../../../docs/development.md)). No code refuses retained `/6` state: without the wipe, a retained `/6` lead's successors would still seal `/6` (refused as `unsupported_processing_profile` under `native-agent/3`, which is stage-only), and a retained `native-agent/2` or `shared-vm-agent/1` session would fail at claim or wait for a VM worker that no longer serves it.

**Rows the wipe removes** (incompatible test rows, per AGENTS.md): every batch with a `processing_input` sealed `bench-intake-input/6`, or with an attempt or command sealed for `native-agent/2` or `shared-vm-agent/1`, or whose Examine lead sealed `/6`, with everything `dev:wipe-batches` removes for a batch (capture, media and stored files, Processing jobs, attempts, sessions, messages, proposals and questions, Review and apply history). The command removes every batch, so `/7` batches go too; that is the decision. It keeps agent settings, credentials, target and actor configuration. Test databases are disposable and need nothing.

## State, authority and failure behavior

No new table or column. The change adds rows, a new value of a sealed field and new setters of an existing outbox item.

| State                                                    | Meaning                                                              | Set by                                                                                     | Cleared by                                                         | Read by                                                                                                  | Invariant                                                                                                                       |
| -------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `processing_profile` row `native-agent/3`                | The host stage profile: base instructions, digest, tool profile, qualification | The new migration only                                                                | Never (immutable; `ON DELETE RESTRICT` from inputs and packs)       | Claim (`row.instructions`, digest check), `sessionProfiles` digest pin, session history                  | Its digest equals `sessionProfiles['native-agent/3'].instructionDigest`; pair check admits only `processing/5` + `native-session-stage-tools/1` + `native_unverified` |
| `processing_stage_instructions` rows (`native-agent/3`, stage) | Each stage's host pack                                         | The new migration; a later pack migration replaces them in step with `/4`'s (D3)            | Only a later pack migration, as `0079` did for `/4`                 | `sealStageInput` (digest), claim (`sealedStagePack`), `stage-config.repository.ts`                       | Stored digest equals `stagePacks['native-agent/3'][stage]`; text equals `/4`'s with the D3 edits                               |
| `processing_stage_guide` rows (`native-agent/3`, stage, section) | The host guides `read_guide` serves                          | The new migration; later guide migrations in step with `/4`'s                              | Only a later guide migration                                        | `read_guide` (`tools/stage-reads.service.ts`)                                                            | The ordered sections give `stageGuides['native-agent/3'][stage]`; no section is served otherwise                               |
| `bench-intake-input/7` `session_route` for `synthetic-session/1` | Where a synthetic `/7` session runs: `local` or now `bridge`   | `stageInputManifest` at seal, from `config.syntheticRoute`                                 | Never (sealed input)                                               | Claim route check (runner), plain guest admission                                                        | A worker runs a synthetic `/7` input only when the sealed route is its own; the guest runs one only when it is `bridge`         |
| `photo_release` outbox item (existing, migration `0046`) | A view was handed to the session and may be cited                     | Now also: the tool server on a host reply's `finish` (D5); the coordinator after a synthetic result frame (D6) | Never (it records a handover); a later attempt's views are separate | Citation and figure checks (`releasedPages`, `photo-release.service.ts`)                                 | Recorded only after the reply carrying the image was written or sent; at most one per view (first kept)                         |
| In-memory release hold (tool server, per attempt)        | The set of release writes still committing                            | D5 on each `finish`                                                                        | Each entry on its commit or failure; the wait ends at `RELEASE_HOLD_MS` | The attempt's next tool request                                                                          | Not persisted; losing it only means a citation may need a refetch                                                               |
| `INTAKE_VM_AGENT_TOOLS` (setting)                        | Retired                                                               | —                                                                                          | —                                                                  | `refuseRetiredSettings`                                                                                  | Any value refuses startup with `retired_development_setting`                                                                    |

**Authority.** The host profile adds no capability: the same attempt-scoped capability, tool checks and `native_unverified` label apply, and Codex's extra tools on subscription turns stay as BI-010 describes. A release grants citation of a view the session was given; it never grants a version the session could not fetch.

**Failure.** A host reply cut off before `finish` records no release; the citation is refused and the session fetches again. A release write that fails is logged as the coordinator's is (`vm_view_release_failed` today; the tool server logs its own `view_release_failed`) and the next request goes on after the hold. A synthetic `/7` input with the wrong route waits, and the guest refuses one before any effect. A retired profile refuses startup before any work.

## Verification strategy

- **Contracts (PR-A):** contract tests accept a host `/7` lead and lot input and a synthetic input with `session_route: 'bridge'`, and refuse `native-agent/3` with `agent: null`, a host input with `session_route: 'bridge'`, and `native-agent/3` with `instruction_version` of another profile.
- **Host profile (PR-B):**
  - Integration: the parity test (D3) and the digest pins; `prepareSessionAttempt` under `native-agent/3` seals `/7` with the host pack's digest and web off; a stored pack that changed is refused at claim as `agent_input_invalid`; `read_guide` serves the host guide and refuses a changed one.
  - Unit: `hostAgentProfile`, `stageOnlyProfile`, `packCarriesRules` and `configuredInputVersion` for every profile and route; `processingConfig` accepts `native-agent/3`.
  - Release (D5), at the real seam: an integration test of the tool server (it resolves capabilities in PostgreSQL) with a real HTTP client on loopback, where a reply written in full records one release and the next request waits for it; a reply whose client disconnects mid-body records none; a VM-tool and a synthetic principal record none from the server. An integration test runs a host `/7` session with the fake CLI through fetch, propose citing the photo and ask with a figure.
  - Functional: a host `/7` Examine lead and a host Research lot group through the session worker with the controlled CLIs (`tests/agents/session-worker.functional.test.ts` extended).
- **Synthetic bridge (PR-C):** unit tests of the claim's route comparison and the guest's admission (bridge `/7` admitted, local `/7` refused, `/6` admitted); a regression for #506 (a synthetic `/7` sealed `local` dispatched to the plain guest is refused); a functional test of a synthetic `/7` lead and Research on the paired guest (`src/agents/shared-vm/shared-vm-synthetic-failure.functional.test.ts`'s setup, or a sibling) where Research's citation of the fetched photo is accepted, and with the coordinator's release write delayed, the next call waits.
- **Cutover (PR-D):** `tooling/tests/dev-settings.test.cjs` for the table, the retired switch (any value refused, `vm:setup` too) and relays always with tools; `config.test.ts` refusing `native-agent/2` and `shared-vm-agent/1`; an integration test that a new batch under each selectable configuration seals `/7` (the delta's "Every configuration starts the stage pipeline").
- **Docs:** `pnpm docs:check`; every remaining mention of `native-agent/2`, `shared-vm-agent/1` and `INTAKE_VM_AGENT_TOOLS` outside tests, migrations, contracts' `/6` literals and archives is gone or names BI-011 (`git grep`).

**Core flows touched** (`tooling/test-obligations/register.json`):

| Flow                | What changes                                                              | Evidence                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `processing-start`  | A host start now seals `/7` under `native-agent/3`                        | `tests/agents/session-worker.functional.test.ts`, moved from `native-agent/2` to `native-agent/3` and extended with a `/7` lot (PR-B and PR-D) |
| `processing-stages` | Every configuration hands Examine on through Match to Research and Images | `tests/processing/stage-briefs.functional.test.ts` already runs the local synthetic `/7` path; extended with the bridge route in PR-C    |
| `processing-images` | Images on the host and on the synthetic bridge                            | `src/agents/tools/image-tools.service.functional.test.ts` already covers the tools; the host functional test in PR-B runs an Images lot |
| `agent-turn`        | The VM flow test no longer runs `shared-vm-agent/1`                       | `tests/agents/shared-vm.functional.test.ts` moves to `shared-vm-agent/4` (PR-D); it runs only on a paired VM and is skipped in CI         |
| `dev-launcher`      | The profile table and relays                                              | `tests/dev/dev-stack.functional.serial.test.ts` exercises the default synthetic route; the table is unit-tested in `dev-settings.test.cjs` |
| `vm-setup`          | `vm:setup` refuses the retired switch                                     | No flow test exists (manual); `dev-settings.test.cjs` covers `resolveVmSetup`                                                           |

No new flow.

**Limits.** No live provider runs: the host profile stays `native_unverified`, and the controlled CLIs do not show that a real Claude Code or Codex host session reads MCP image results or follows the host packs well. A host batch on real agents is a manual check only after Mitch authorises it (task 5 records it as optional). `tests/agents/shared-vm.functional.test.ts` needs a paired VM.

## Migration, rollout and recovery

- **Order:** PR-A (contracts) → PR-B (host profile, selectable by `INTAKE_PROCESSING_PROFILE` but not by the launcher) → PR-C (synthetic bridge) → PR-D (cutover, retirement, docs, wipe) → PR-Z. PR-B and PR-C are independent after PR-A.
- **Migration:** one additive migration in PR-B. It runs on the existing database; nothing reads its rows until a server is configured with `native-agent/3`.
- **Wipe:** when PR-D merges, run `pnpm dev:wipe-batches` to list what goes, then `--write --yes`. The PR body names the incompatible rows (D8) and the command.
- **Deployments:** a host deployment sets `INTAKE_PROCESSING_PROFILE=native-agent/3` on web and worker; one on `shared-vm-agent/1` moves to `shared-vm-agent/4` (with public web pages off in Agent settings for the same reach) and starts relays with `INTAKE_VM_BUILTIN_TOOLS=1`. `tooling/deployment/dispatch.md` and `intake-server/src/agents/worker.md` say so.
- **Rollback:** reverting PR-D restores the launcher and configuration; the `native-agent/3` rows stay (immutable, unused). Batches sealed `/7` under `native-agent/3` would be unreadable by a reverted build's claim only if PR-A were reverted too.

## Effect on other changes

- **BI-011** removes `/6` and the superseded-route code listed in D7 after this merges. Its "Session inputs, proposals and profiles" section already plans this order.
- **BI-078, BI-079, BI-080** (draft PR #1143) wait for this change. Edits here are local: two route checks and a release hold in `coordinator.ts`'s synthetic path; the claim's route comparison in `session-runner.service.ts`; `builtInDriver`'s predicate; nothing in `handlers.service.ts` except `requirePreviewRelay`, which stays; `session-worker-main.ts`'s host-key predicate. The plain lane goes in BI-011's PR-F (D7); BI-078's proposal is being corrected to say so.
- **BI-071 PR-B, BI-072, `revalidate-stale-lots-in-session`:** decided by Mitch on 2026-12-22: once `native-agent/3` exists, a change to `/4`'s packs or guides updates the host rows in the same migration. Their plans are not edited here (BI-071 is in implementation, #1138). Whichever lands second carries both: if one lands first, task 2.1 derives the host texts from its result; if this lands first, the parity test fails their migration with a message naming the obligation (task 2.2), and task 2.8 re-checks before PR-B merges.
- **BI-034:** PR-E is no longer needed; its notes already say so.
- **BI-010:** its blocker names `native-agent/2`; the same Codex surface applies to `native-agent/3`. [docs/openspec.md](../../../docs/openspec.md) gives no rule for editing another change's plan from this one, so PR-D, which retires `native-agent/2`, updates the blocker text (task 5.7).

## Spec ordering

Searches run on 2026-12-22: the brief's `git grep -lE 'native-agent/2|shared-vm-agent/1|synthetic bridge|bridge route' -- openspec/specs 'openspec/changes/*/specs/*'`, and by behaviour for `INTAKE_VM_AGENT_TOOLS`, `INTAKE_SYNTHETIC_ROUTE`, host sessions, tool workers, web access, photo release and `shared-vm-agent/4`. Each hit is a delta in this change or listed here with its reason.

| Spec and requirement or scenario                                                                                         | Disposition                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `development-launcher`: "Processing switches select the profile", "Switch values and retired names", "Launcher brings up the VM, tunnels and relays" | MODIFIED here                                                                                                                                                 |
| `processing-agent-sessions`: "Session tool boundary", "Waiting does not hold capacity", "Authoritative citations for fetched evidence", "Instructions describe the VM web tools" | MODIFIED here; ADDED "Host sessions run under the host stage profile"                                                                           |
| `processing-stage-pipeline`: "Examine stage and parallel successors"                                                     | MODIFIED here; its `/6` paragraph stays for BI-011 to remove                                                                                                                  |
| `shared-vm-execution`: "Scoped guest execution and tool access", "Host sessions keep no built-in tools"                  | MODIFIED here                                                                                                                                                                 |
| `processing-stage-pipeline`: "Structured catalogue proposals" ("For `native-agent/2` work")                              | `/6` proposal shape; BI-011 removes it with `/6`                                                                                                                              |
| `processing-coordination`: Purpose lists the four profiles                                                               | A delta cannot change a Purpose. PR-Z edits the sentence in the main spec when it syncs (names `native-agent/3`, drops the two retired IDs)                                     |
| `provider-runtime` "Provider default sealed at queue time", scenario "No default saved" (`native-agent/2`); also in `bi-040`'s delta | A Research start that seals at once is `/6` behaviour (a `/7` lot waits unclaimed, as the next scenario says). BI-011 rewrites or removes it after bi-040 syncs; not edited here |
| `bi-040` `app-settings` "Credential changes held until the page saves", scenario "Host profile API key" (`native-agent/2`) | Still true of the code (`hostAgentProfile` covers both). Whichever of bi-040's PR-Z and this change's PR-Z syncs second renames it to `native-agent/3`; recorded in notes       |
| `processing-agent-sessions` "VM turns carry their raw output", scenario "A direct guest turn" (also in `bi-029`'s delta)  | The plain provider route stays in code until BI-011's PR-F (D7), which removes the scenario with it                                                                                 |
| `processing-agent-sessions` "VM web tool sessions run under the stage profile", "Stage tool sets" (also `bi-048`), the VM wait "45 s for a tool worker, 15 s otherwise" | Unaffected: still true; "otherwise" is now the synthetic route                                                                                  |
| `app-settings` scenario "Profile without web access"; `provider-runtime` "existing host profiles"; `operations-backup-restore` readiness; `shared-vm-execution` `/4` admission and egress | Unaffected: true for `native-agent/3` as written                                                                                      |

`node tooling/openspec/overlap.mjs --change bi-077-move-agent-profiles-to-stage-inputs` reports no conflicting operation; it warns that other active changes also change `processing-agent-sessions`, `processing-stage-pipeline` and `shared-vm-execution`, so sync order decides.

## Risks and open decisions

- **Host lot groups and live steering on a real CLI** are untested beyond the controlled CLIs. Mitigation: the PR-B functional test runs a two-lot host group; real behaviour stays `native_unverified`.
- **Inline image budget on the host.** Host delivery is inline with the 8 MiB run budget, so a long Examine of many photos can exhaust it (`capacity_reached`) where the VM's file delivery would not. Accepted; recorded as a limit in `worker.md`.
- **Pack drift** if a later `/4` pack change lands without host rows: caught by the parity test (D3).
- **Decided 2026-12-22.** Q1: keep host Research without web (A2). Q2: BI-011's PR-F removes the plain provider route (D7). Q3: PR-D updates BI-010's blocker text (task 5.7). No open question remains.
