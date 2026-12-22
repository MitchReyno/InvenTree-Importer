# Notes: move agent profiles to stage inputs

Planning only so far: no implementation has started. This file holds Mitch's decisions, where planning departs from the brief, the adversarial pass on the plan, and open items.

## Decisions

Mitch decided these on 2026-12-22, relayed by the planning session. None is open.

- **A1. Name: `native-agent/3`.** "Go with the recommendations". Design D1. Keeps the `native-agent/*` family that `runsOn` and "Host sessions keep no built-in tools" already use.
- **A2. Host Research runs without web; no per-profile stage gating.** Mitch accepted the quality limit: identify-mode Research mostly ends `unresolved` without a printed MPN and maker, and full and gaps Research fills values only from the batch's own PDFs. Design D4.
- **A3. Host texts are `shared-vm-agent/4`'s minus web and guest-workspace lines, as own rows and digests.** "Go with the recommendations". Design D3, kept in step by a parity test.
- **Plain provider route: BI-011's PR-F removes it, not this change.** BI-011's plan (draft PR #1148) has it as PR-F after this change's PR-D. BI-078 in #1143 is being corrected by another session. Design D7.
- **BI-010's blocker text.** [docs/openspec.md](../../../docs/openspec.md) only asks for a pointer in a change's own brief, and gives no rule for editing another change's plan, so PR-D, which retires `native-agent/2`, updates it (task 5.7).
- **Pack parity.** BI-071 PR-B, BI-072 and `revalidate-stale-lots-in-session` update the host rows when they change `/4`'s packs once `native-agent/3` exists. Their plans are not edited here (BI-071 is in implementation, #1138). Tasks 2.1, 2.2 and 2.8 cover either order (design "Effect on other changes").

## Departures from the brief

- **The host tool server already has the stage tools and image decoding** (2026-12-22T00:00:00+10:00). The brief listed them as work. `agents/tools/server.ts` offers tools by the sealed input's version and stage, not by profile, and `pnpm dev` already gives every worker the shared local decoder owner (`tooling/dev/stack.cjs`). The host's real gap is recording a photo release (design D5). This is why PR-B is M–L rather than larger.
- **The synthetic bridge also needs a contract change.** `ProcessingInputV7` pins synthetic inputs to `session_route: 'local'`; the bridge needs `bridge` (design D2, D6).
- **The plain provider route is left for BI-011's PR-F, not removed here** (design D7). BI-078's proposal (draft PR #1143) listed it as BI-077's; Mitch decided BI-011 owns it.
- **#506 is fixed here** rather than changing meaning: the plain guest checks a synthetic `/7` manifest's sealed route (design D6).
- **The retired switch is refused, not silently removed** (2026-12-22T00:00:00+10:00). The brief allowed either; refusing follows "Switch values and retired names", which already refuses `INTAKE_VM_AGENT_DRAIN` as unused.

## Spec search

Run on 2026-12-22 on `main` at `894db3ed`:

- `git grep -lE 'native-agent/2|shared-vm-agent/1|synthetic bridge|bridge route' -- openspec/specs 'openspec/changes/*/specs/*'`: `development-launcher`, `processing-agent-sessions`, `processing-coordination`, `processing-stage-pipeline`, `provider-runtime`, `shared-vm-execution` main specs; `bi-040-save-agent-settings-together` (`app-settings`, `provider-runtime`) and `bi-029-capture-agent-raw-output` (`processing-agent-sessions`) deltas.
- By behaviour: `INTAKE_VM_AGENT_TOOLS`, `INTAKE_SYNTHETIC_ROUTE`, `host profile`, `tool worker`, `web access`, `release`, `shared-vm-agent/4` over the same paths.

Every hit's disposition is in design "Spec ordering".

## Merge of `main` and re-verification (2026-12-22)

Merged `origin/main` at `765e9c8a` (#1144, #1145, #1150, #1151) into the plan branch. What they change for this plan:

- #1144 moved the outdated-guest protocol rule into `agents/shared-vm/guest-services.ts`. `coordinator.ts` moved by about 12 lines; the plan cites no coordinator line numbers, and the synthetic `msg.tool` path (now about line 1657), `RELEASE_HOLD_MS` (line 156), `releases.confirm` and `vm_view_release_failed` are unchanged.
- #1145 and #1150 changed the dev mock target and fixtures; `tooling/dev/stack.cjs` still passes the decoder owner to every worker. #1151 added a brief. No main spec changed.
- Re-checked on the merged tree: the seven `=== 'native-agent/2'` sites, the plain guest's admitted profiles (`guest-turn.ts:216`), the claim's bridge check (`session-runner.service.ts:915`), the latest migration (`0080`), and every path and symbol the artifacts cite.

## Adversarial pass on the plan (2026-12-22)

What was tried, and what was found:

- **Citations.** Every path, symbol, migration, error code and script the artifacts name exists on the merged tree (scripted search). Every requirement and scenario name cited in "Spec ordering" exists. Found: "Profile without web access" is an `app-settings` scenario, not a requirement; relabelled.
- **MODIFIED text.** Diffed each MODIFIED requirement against `main`'s (unchanged by the merge): only the intended profile, switch, release and route edits differ, and no scenario is dropped (`overlap.mjs` agrees).
- **Each PR alone.** PR-A is additive; the generated types also reach the frontend, so its typecheck was added to PR-A. PR-B makes `native-agent/3` selectable only by `INTAKE_PROCESSING_PROFILE`; `hostAgentProfile` keeps `native-agent/2` working. PR-D only refuses retired IDs and switches the launcher. (Corrected by round 1: PR-A did not typecheck alone, and an older guest refuses a bridge input; see below.)
- **Release hold, every event order.** Abort, lost connection, retry, parallel request, slow or failed commit, worker restart: design "Release and route checks by event order". Found: the coordinator holds only its latest release (`releaseCommit` is overwritten), and the host design had copied that; two fetches finishing together could leave the first unheld. The host hold now waits for every pending release of the attempt. The bridge path is sequential, so one pending release suffices there.
- **Route check.** Route changed between seal and claim (waits; dev only, wiped), replacement sealed after a change (mixed routes, each claimed by its own worker), `local` manifest at the guest (refused). No gap found.
- **Pack parity, either order.** If a `/4` pack migration lands first, task 2.1 copies it and task 2.8 re-checks before merge; if this lands first, the parity test's message names the obligation (task 2.2).
- **Agreement.** Proposal, design, tasks, notes, README and `.openspec.yaml` now record the decisions above. No "assumption" or open question is left.

## Review round 1 (Codex, 2026-12-22, on `e5563e82`)

11 blocking and 5 non-blocking findings. Each was checked against the code on the merged tree; all were valid and fixed. None was rejected; the one partial deviation is non-blocking 5.

| #   | Finding                                                                      | Verified                                                                                                                                  | Fix                                                                                                       |
| --- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | PR-A breaks typecheck                                                        | `readStageInstructions` and `readStageGuide` (`reads.service.ts:107,215`) and `stageGuides` take only synthetic and `/4`                     | No PR-A; contracts ship with readers (D2); consumers table                                                 |
| 2   | Bridge loses lot groups                                                      | Runner passes `lots` (`session-runner.service.ts:1341`); command sends only `manifest` (`coordinator.ts:1428`); guest calls `syntheticTurn` with `{ cwd, manifest }` | Command carries `lots`, bounded and validated (D6), with a context table                                   |
| 3   | Synthetic release wording contradicts transport                              | Image bytes are in `content`, the guest gets `structuredContent` (`coordinator.ts:1669`)                                                   | Spec says delivery details are sent; failed-send scenario added                                             |
| 4   | Host worker could run a bridge input locally                                 | `workerRuns` lets a host worker claim synthetic; its driver is `syntheticSessionDriver`; the start check is synthetic-only                  | One `syntheticRunRoute` rule used by claim and driver table (D6)                                           |
| 5   | Older guest claim false                                                      | `sessionManifest` validates `/7` against `session_route: 'local'` before the profile gate                                                    | Notes corrected; image rebuild in PR-C docs; BI-034 ordering (D6)                                          |
| 6   | Fixtures select `/6` via bridge                                              | `processingFixture` defaults `bridge`; `manualFixture` picks it without Match; 78 and 39 caller files                                       | Test-only `sealInputVersion` (D6b); route-specific tests moved                                              |
| 7   | Retired switch dropped from allowlist; `vm:setup` lacks refusal              | `environment.cjs` filters env-file names; only `resolveDevelopmentSettings` calls `refuseRetiredSettings`                                    | Name kept readable; `resolveVmSetup` refuses (D7); env-file tests                                           |
| 8   | Web process skips validation without a database                              | `processingConfig` is inside `if (db)` (`main.ts`)                                                                                          | Call moved before the branch; entry-point test (D7)                                                         |
| 9   | Paired flow test move breaks the smoke                                       | `smoke.sh` starts plain key relays; `check-journals.sh` checks `*-key-plain-sessions`; `/4` needs protected origins                         | Harness changes in PR-D (D7, task 5.3)                                                                     |
| 10  | BI-048 tool profile conflict                                                 | BI-048's ADDED requirement seals tools `/2`; the host scenario named `/1`                                                                   | Scenario names the current stage tool profile; D9 records either order                                      |
| 11  | Host Research can cite web pages                                             | `requireDeliveredSources` skips `web_page`; `propose`'s stage description offers web pages                                                  | Host-only refusal `web_source_unavailable` and host description (D5b); MODIFIED "Agent-reported web page sources" |
| N1  | Examine pack has a web line                                                  | Migration `0079`: "Use web search only to read an unfamiliar logo or marking"                                                               | Listed in D3's edit table                                                                                  |
| N2  | Slow commit outcome overstated                                               | A release committing after the hold but before validation is visible                                                                       | Event table row split                                                                                      |
| N3  | No sequence tests; host Images flow missing                                  | Tasks 3 and 4 had scenarios only; task 2.5 named Examine and Research                                                                       | Seeded sequence tests for both release paths; host Images lot added                                        |
| N4  | Wipe covers one namespace                                                    | `wipe-batches.cjs` reads one app record                                                                                                     | Once per namespace, after removing the retired switch (D8, task 5.6)                                       |
| N5  | Scenario still named "Relays without tools"                                  | The overlap check (`tooling/openspec/overlap.mjs`) reports a MODIFIED that drops a scenario name as an error, so the delta cannot rename it | Kept in the delta; PR-Z renames it in the main spec after sync (task 6.4)                                   |

**Web-source rule scope (finding 11).** A rule keyed on "sealed web off" would refuse `/4` sessions with public pages off, which still have provider web search, and breaks three synthetic tests that cite web pages under web off (`history.service.integration.test.ts`, `session-photo-views.integration.test.ts`, `research-value-sources.integration.test.ts`); the synthetic scripts cite none. So the rule is limited to host profiles.

### Class searches (2026-12-22)

- **A. Widened types and changed functions.** `git grep` for `'shared-vm-agent/4'`, `ProcessingInputV7`, `session_route`, `syntheticRoute`, `processingConfig`, `RETIRED_SETTINGS`, `resolveVmSetup` across `contracts`, `intake-server/src`, `intake-server/tests/support`, `frontend/src` and `tooling`. Every hit and its PR is in design "Consumers of what this plan changes". Found besides the review: `tests/support/lot-pipeline.ts:187` copies `syntheticRoute` into a child config and must copy `sealInputVersion` too (PR-C); `contracts/src/testing/session.ts` and the frontend fixtures are type-only.
- **B. What crosses the bridge.** Every `SessionDriverContext` field compared in design D6's table; only `lots` (and with it inbox acknowledgement and lot selection) and `releaseView` were missing.
- **C. Run eligibility.** One rule, `syntheticRunRoute`, for claim and driver table; `INTAKE_SYNTHETIC_ROUTE` is not refused for non-synthetic profiles because the launcher and `host-runner.compose.yaml` pass `bridge` to `/4` workers.
- **D. Harnesses selecting behaviour through what changes.** `git grep` for `syntheticRoute: 'bridge'` and `INTAKE_SYNTHETIC_ROUTE` in tests and tooling (9 files), plus the fixture defaults, `smoke.sh` and `check-journals.sh`. All listed in D6b and D7.
- **E. Active changes.** `git grep` for `native-session-stage-tools`, `tool profile`, `configuredInputVersion`, `stageOnlyProfile`, host profile and `native-agent` in every active change's design, tasks and deltas. Hits: BI-048 (tool profile `/2`, D9), BI-050 and BI-051 (need a lead sealed with tools `/2`; the host lead gets it when BI-048 lands, nothing more), BI-040 (host credential dialogs, plain-turn launcher; recorded in design "Effect on other changes"), BI-034 (guest manifest revisions, D6). **What the second to land must do with BI-048:** if BI-048 lands after PR-B, add a `native-agent/3` case to its admission and stage-tool-set tests; if before, PR-B's task 2.8 confirms host inputs seal `/2`.

### Adversarial pass after round 1 (callers and consumers)

- The test-only `sealInputVersion` reaches `configuredInputVersion` only; `processingConfig` never sets it, so a deployed server cannot. `lot-pipeline.ts` must forward it (added to the consumers).
- Moving `processingConfig` before `if (db)` only adds the profile and route checks it already makes; it reads no database or secret, so no database-free start that works today starts failing for another reason.
- `syntheticRunRoute` for a `/4` worker is irrelevant: `workerRuns` never lets a VM worker claim a synthetic attempt.
- The D5b rule sits in the shared source check every publishing tool calls, so a later publishing tool (for example `revalidate-stale-lots-in-session`'s `keep_output`) inherits it.
- `lots` frames: at most 20 members (`lots_per_session` maximum); the coordinator checks the encoded size against the guest's 4 MiB `frameLimit` before recording the child, so an oversized group fails before any guest effect.
- The PR-C smoke still runs `shared-vm.functional` on the plain route until PR-D, since the plain route stays; PR-D converts it.

## Open items

- **`processing-coordination` Purpose** names the four profiles; PR-Z edits it by hand at sync (design "Spec ordering").
- **Live host run** (task 5.8) needs Mitch's authorisation for provider use.
- **Synthetic bridge scope.** Round 1 grew PR-C to L and the change to XL. Design "Risks and open decisions" sets out keeping the bridge (recommended) or retiring it, for Mitch to decide.
