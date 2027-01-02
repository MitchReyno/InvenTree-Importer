# Change proposal

## Problem and intended outcome

Three opt-in configurations still seal `bench-intake-input/6` for a new batch. `configuredInputVersion` (`intake-server/src/processing/stage-policy.service.ts`) returns `/7` only for `shared-vm-agent/4` and for `synthetic-session/1` on the local route:

| Configuration (`pnpm dev` switches)                                           | Profile today                       | Seals |
| ----------------------------------------------------------------------------- | ----------------------------------- | ----- |
| Real agents on the host (`INTAKE_USE_MOCK_AI_AGENTS=false`)                   | `native-agent/2`                    | `/6`  |
| Mock agents in the VM (`INTAKE_RUN_AGENTS_IN_VM=true`)                        | `synthetic-session/1` on the bridge | `/6`  |
| Real agents in the VM without the tool worker (`INTAKE_VM_AGENT_TOOLS=false`) | `shared-vm-agent/1`                 | `/6`  |

While they do, every Processing change keeps a `/6` branch, the known issues reached only through `/6` stay reachable ([#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386), [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411), [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412), [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043)), and `bi-011-remove-unused-legacy-code` cannot remove the `/6` pipeline. Mitch decided on 2026-12-21 to move every configuration to `/7`, with no backward compatibility: the development databases are wiped when this lands.

The outcome: every profile a server can be configured with seals `/7`, so no configuration starts a `/6` session.

- A host stage profile, `native-agent/3`, replaces `native-agent/2`: Claude Code or Codex on the host, the `/7` stage tools, its own base instructions, stage packs and guides with no web or guest-workspace lines, and no web access.
- The synthetic route through the VM bridge is retired (decided by Mitch on 2026-12-23): scripted sessions run only on the host, where they already seal `/7`, and mock agents with agents in the VM are refused.
- `shared-vm-agent/1` and the `INTAKE_VM_AGENT_TOOLS` switch are retired: the launcher refuses the switch as unused, and the server refuses `native-agent/2` and `shared-vm-agent/1` as its configured profile.

## Change identity and linked items

- Canonical change name: `bi-077-move-agent-profiles-to-stage-inputs` (BI-077), used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-011-remove-unused-legacy-code`](../2027-01-02-bi-011-remove-unused-legacy-code/) (BI-011) removes the `/6` pipeline once this merges: the `/6` input, proposals `/5` and `/6`, the Processing `/6` branches, `native-agent/2`'s and `shared-vm-agent/1`'s contract literals and profile entries, and, in its PR-F, the plain provider route that only `shared-vm-agent/1` reached (design D7). BI-011's guest-protocol item merged in #1144 (`guest-services.ts`); this plan does not touch it.
  - [`bi-010-assess-native-session-admission`](../../bi-010-assess-native-session-admission/) (BI-010, Blocked) owns confining Codex's extra tools on host subscription turns. `native-agent/3` keeps `native_unverified` until it lands.
  - [`bi-034-catch-version-skew-early`](../../bi-034-catch-version-skew-early/) (BI-034): its PR-E is no longer needed once this merges ([its notes](../../bi-034-catch-version-skew-early/notes.md)). If its PR-C1 lands first, this change's PR-C removes the synthetic entry from its frozen guest corpus without a new schema identifier (design "Effect on other changes").
  - [`bi-048-match-with-examine`](../../bi-048-match-with-examine/) (BI-048) adds a second stage tool profile; the host seals whichever is current (design D9).
  - [`bi-071-decide-fields-from-confidence`](../2026-12-24-bi-071-decide-fields-from-confidence/) (PR-B), [`bi-072-notify-sessions-of-overrides`](../2026-12-29-bi-072-notify-sessions-of-overrides/) and [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/) each add a pack migration for `shared-vm-agent/4`. Design D3 makes the host packs follow `/4`'s, checked by a test, so whichever lands second carries both.
  - [`bi-040-save-agent-settings-together`](../2026-12-23-bi-040-save-agent-settings-together/) and [`bi-029-capture-agent-raw-output`](../2027-01-01-bi-029-capture-agent-raw-output/) hold deltas on requirements whose scenarios name `native-agent/2` or the plain guest route; design "Spec ordering" records how those are updated.
  - PR #1143 (merged to `main` as `b36dfb30`) planned `bi-078-split-session-bridge-by-service`, now only its three guest services and independent of this change (Mitch, 2026-12-23), and `bi-079-split-session-tool-handlers`, whose PR-A can land in either order with this change; `bi-080-split-session-turn-and-worker-start` was cancelled into BI-031's task 9, which waits for this change's PR-B and PR-C. This plan keeps its edits to `handlers.service.ts` and `session-runner.service.ts` local; design "Effect on other changes" gives the dependencies per PR.

## Current behavior and evidence

Paths are under `intake-server/src` unless they start with another package. Checked on `main` at `894db3ed`, 2026-12-22.

- **Profile selection.** `tooling/dev/settings.cjs` `resolveProcessing` maps the three switches to the four profiles; `processingConfig` (`config.ts`) accepts any key of `sessionProfiles` (`processing/sessions/session-policy.ts`). `configuredInputVersion` and `requireStageInputs` (`processing/sessions/session-attempts.service.ts`) decide `/7`; `stagePacks` and `stageGuides` in `stage-policy.service.ts` hold digests only for `synthetic-session/1` and `shared-vm-agent/4`.
- **The stage tools are not per profile.** `agents/tools/server.ts` offers the stage tools by the sealed input's version and stage (`offered`), and `sessionToolNames` (`agents/session/session-runner.service.ts`) gives admission the same list. The host worker already starts the tool server with `configuredImageOperations(process.env)`, and `pnpm dev` passes every worker `INTAKE_MEDIA_DECODER_IMAGE` with `INTAKE_MEDIA_LOCAL_DECODER_OWNER=shared` (`tooling/dev/stack.cjs`). So `read_lot`, `read_batch`, `read_guide`, `read_vocabulary`, `propose`, `propose_images` and the image tools with host decoding exist for a host `/7` input today; what is missing is a profile that seals one.
- **Photo release.** A `/7` citation of a photo, or a question figure of its page, needs a `photo_release` naming the view (`agents/tools/photo-release.service.ts`). It is recorded by whatever hands the image over: the local synthetic driver once it has inspected a result carrying the image (`syntheticSessionDriver`), and the coordinator once the VM guest acknowledges the reply (`coordinator.ts`, `releases.confirm`). A host CLI reads its tool results straight from the tool server, so nothing records a release for it.
- **Synthetic bridge.** The claim leaves a synthetic `/7` input `waiting` on a bridge worker (`session-runner.service.ts`, the `syntheticRoute === 'bridge'` check). The `/7` contract seals `session_route: 'local'` for every synthetic input (`contracts/src/stage-input.ts`, `session-input.ts`). The coordinator runs a synthetic guest's tool calls itself and returns only `structuredContent` (`coordinator.ts`, the `msg.tool` path), records no release, and does not hold the next call for one. The plain guest admits `synthetic-session/1` and `shared-vm-agent/1` manifests (`shared-vm/turns/guest-turn.ts`); [#506](https://github.com/MitchReyno/InvenTree-Importer/issues/506) records that it accepts a synthetic `/7` manifest without checking its route.
- **Host specifics.** `=== 'native-agent/2'` decides host behaviour at seven sites: `builtInDriver` (runner), `jobManifestQualification` and `configuredRunnerStatus` (`processing/read.service.ts`), host key status (`session-worker-main.ts`, `agents/routes.ts`, `agent-readiness.service.ts`) and the host model catalogue (`agents/model-catalog/readers.ts`). `runsOn` (`agents/tools/history.service.ts`) treats every non-VM, non-synthetic profile as `host`.
- **Instructions.** `shared-vm-agent/4`'s base instructions, packs and guides are in migrations `0044` and `0079`. Its base text tells the agent to use web search, `WebFetch`, `curl` and built-in tools in the guest workspace; its Research pack and guides tell it to read web pages and NSN, CAGE and data-book sites. The opening's web lines come from `webGuidance`, which gives none to a profile without web access.
- **Retained `/6` state** keeps running under any configuration: a `/6` lead's successors seal `/6` (`leadInputVersion`), a queued `/6` attempt runs when claimed, and a `/6` session resumes on an inbox message.
- **Tests that start a process with a retired profile in its environment:** `tests/agents/session-worker.functional.test.ts` (`native-agent/2`, the `processing-start` flow test) and `tests/agents/shared-vm.functional.test.ts` (`shared-vm-agent/1`, the `agent-turn` flow test). About fifty other test files build a `native-agent/2` or `shared-vm-agent/1` config or input directly; they do not pass through `processingConfig`.

## Scope and non-goals

In scope:

- The `native-agent/3` profile: its contract variant with every reader, migration (profile row, three stage packs, guides), digests, host predicate, driver, photo release by the tool server, refusal of web-page sources in host publications, and tests.
- Retiring the synthetic bridge: `INTAKE_SYNTHETIC_ROUTE=bridge` and mock agents with agents in the VM refused at every entry point; the synthetic turn removed from the worker, coordinator, guest, relay, keeper and smoke (closes #506); ask and resume across VM turns rebuilt on `/4` with the fake CLI; `manual-process.ts` moved to a test-only entry module (design D6's fallback); the fixtures keep `/6` through a test-only config value until BI-011; a runner image rebuild and keeper reinstall.
- Cutover: every selectable profile seals `/7`; the server refuses `native-agent/2` and `shared-vm-agent/1` as its configured profile; the launcher selects `native-agent/3`, refuses `INTAKE_VM_AGENT_TOOLS` as unused from every command that loads settings, and always starts relays with the tool worker; the deployment smoke and the paired VM flow test move to `/4`.
- Docs: `docs/development.md`, `docs/development-vm.md`, `.env.example`, `tooling/deployment/dispatch.md`, `intake-server/src/agents/worker.md`, `stages.md`, `agents/ARCHITECTURE.md` and the root `ARCHITECTURE.md` where they name a profile.
- Wiping the development databases' batches when the cutover lands.

Non-goals:

- Removing `/6`: the input, proposals `/5` and `/6`, Processing branches, `native-agent/2`'s and `shared-vm-agent/1`'s rows, contract literals and `sessionProfiles` entries. BI-011 does that.
- Removing the plain provider route in the coordinator, guest and relay, which only `shared-vm-agent/1` used. Nothing selects it after this change; BI-011's PR-F removes it (design D7).
- Web access for host agents, and per-profile stage gating (design D4).
- Confining Codex's extra tools on host subscription turns (BI-010).
- Compatibility for retained rows: no backfill, refusal path or dual-read for `/6` state. The batches are removed instead.

No provider call, live inference or inventory write is authorised by this plan.

## Reuse and dependency assessment

This is configuration, instructions and wiring inside the existing Processing and agents boundaries. No external package does any part of it.

| Option and relevant version                                                    | Goal fit and strengths                                                                       | Limitations, risks and total adoption cost                                                                                                 | Primary evidence and date checked                                                                    | Unknowns / proof of fit                                                                |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Reuse the stage pipeline, stage tools and `shared-vm-agent/4`'s texts (chosen) | The tool server, briefs, groups, Match and image tools are profile-agnostic; one new row set | Host texts must follow `/4`'s as those change (D3's parity test); a host release point is new code                                         | `agents/tools/server.ts` `offered`; `stage-policy.service.ts`; migrations `0044`, `0079`, 2026-12-22 | Host lot groups and image delivery on a real CLI are unqualified (`native_unverified`) |
| Give `native-agent/2` the stage tools in place                                 | No new profile ID                                                                            | Its sealed instruction digest and tool profile describe `/6`; changing them in place breaks the immutable profile row and BI-011's removal | `processing_profile` immutability, migration `0018`                                                  | —                                                                                      |
| Write host texts from scratch                                                  | Free wording for the host                                                                    | Two sets of rules to keep consistent; contradicts decision A3                                                                              | Mitch's decisions, 2026-12-22                                                                        | —                                                                                      |

Recommended: reuse, with the host texts derived from `/4`'s by a fixed list of edits that a test re-applies.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: the tool boundary names the host stage profile; host sessions run under `native-agent/3`; synthetic sessions run only on the host; every route records a photo release after its handover; host instructions carry no web lines.
- `processing-stage-pipeline`: every configuration seals `/7`; the synthetic profile runs only on the host.
- `development-launcher`: the profile table (mock agents in the VM refused), the bridge route refused, the retired `INTAKE_VM_AGENT_TOOLS`, and relays always with tools.
- `shared-vm-execution`: `shared-vm-agent/1`'s egress line removed; the host scenario names `native-agent/3`.

## Impact and dependencies

- **Applications:** `contracts` (the `/7` input and the `/5` command), `intake-server` (migration, Processing policy, agents runtime, coordinator, guest), `tooling/dev` (launcher), `tooling/deployment` (smoke harness, runner image), test fixtures, docs. No frontend source change: the session page reads `runs_on`, which `runsOn` already gives as `host`; two frontend fixtures that name `native-agent/2` are test data BI-011 sweeps.
- **State:** new `processing_profile`, `processing_stage_instructions` and `processing_stage_guide` rows; a new setter of `photo_release`; `ProcessingConfig.syntheticRoute`'s `bridge` value becomes test-only until BI-011. See the design's state table.
- **Data:** the development databases' batches are removed when the cutover lands (`pnpm dev:wipe-batches --write --yes`); configuration stays.
- **Deployment:** a host deployment changes `INTAKE_PROCESSING_PROFILE=native-agent/2` to `native-agent/3`; one on `shared-vm-agent/1` moves to `shared-vm-agent/4` with public web pages off in Agent settings. The VM runner image is rebuilt and the keeper reinstalled with the bridge retirement PR; a deployment's `host-runner.compose.yaml` no longer sets `INTAKE_SYNTHETIC_ROUTE`.

## Open decisions and assumptions

Mitch decided the brief's three open questions on 2026-12-22 ("go with the recommendations"), recorded in the design as A1 to A3:

1. The profile is named `native-agent/3`.
2. Host Research runs without web, as every host stage does today, accepting the quality limit; no per-profile stage gating.
3. The host texts are `/4`'s with the web and guest-workspace lines removed and one no-web line added, as their own rows and digests.

He also decided that BI-011's PR-F removes the plain provider route, that the pack changes in BI-071 PR-B, BI-072 and `revalidate-stale-lots-in-session` update the host rows once `native-agent/3` exists, and that BI-010's blocker text is updated with the retirement (task 5.7).

On 2026-12-23 he decided to retire the synthetic bridge rather than move it to `/7` (design A4, D6), accepting the loss of the VM test of an exception thrown inside the guest. No question is open.
