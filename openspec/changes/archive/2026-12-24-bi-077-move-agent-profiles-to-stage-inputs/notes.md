# Notes: move agent profiles to stage inputs

PR-B (tasks 2 and 3) is implemented; PR-C, PR-D and PR-Z are not started. This file holds Mitch's decisions, where planning departs from the brief, the adversarial pass on the plan, and open items.

## Decisions

Mitch decided these on 2026-12-22 and 2026-12-23, relayed by the planning session. None is open.

- **A1. Name: `native-agent/3`.** "Go with the recommendations". Design D1. Keeps the `native-agent/*` family that `runsOn` and "Host sessions keep no built-in tools" already use.
- **A2. Host Research runs without web; no per-profile stage gating.** Mitch accepted the quality limit: identify-mode Research mostly ends `unresolved` without a printed MPN and maker, and full and gaps Research fills values only from the batch's own PDFs. Design D4.
- **A3. Host texts are `shared-vm-agent/4`'s minus web and guest-workspace lines, as own rows and digests.** "Go with the recommendations". Design D3, kept in step by a parity test.
- **Plain provider route: BI-011's PR-F removes it, not this change.** BI-011's plan (draft PR #1148) has it as PR-F after this change's PR-D. BI-078 in #1143 is now only its three guest services (Mitch, 2026-12-23). Design D7.
- **BI-010's blocker text.** [docs/openspec.md](../../../../docs/openspec.md) only asks for a pointer in a change's own brief, and gives no rule for editing another change's plan, so PR-D, which retires `native-agent/2`, updates it (task 5.7).
- **Pack parity.** BI-071 PR-B, BI-072 and `revalidate-stale-lots-in-session` update the host rows when they change `/4`'s packs once `native-agent/3` exists. Their plans are not edited here (BI-071 is in implementation, #1138). Tasks 2.1, 2.2 and 2.8 cover either order (design "Effect on other changes").
- **A4. Retire the synthetic bridge (2026-12-23).** Round 2's option B, recommended by the plan. Reason: the `controlled-provider` and `controlled-lifecycle` runner targets already drive the deployed VM path on `/4` without a provider, so moving a synthetic script that no deployment runs to `/7` was not worth an L-sized PR. Losing the VM test of an exception thrown inside the guest is accepted. Design D6.
- **Codex's own tools, on `main` (2026-12-24).** The "Session tool boundary" delta takes the main spec's new text: Codex's two resource listings are allowed when they name no server, any other of its own tools or requests that Codex reports ends the turn, and admission requires the intake server to report no resources. It covers `native-agent/3` and the VM alike.

## Departures from the brief

- **The host tool server already has the stage tools and image decoding** (2026-12-22T00:00:00+10:00). The brief listed them as work. `agents/tools/server.ts` offers tools by the sealed input's version and stage, not by profile, and `pnpm dev` already gives every worker the shared local decoder owner (`tooling/dev/stack.cjs`). The host's real gap is recording a photo release (design D5). This is why PR-B is M–L rather than larger.
- **The synthetic bridge also needed a contract change** to move to `/7` (`ProcessingInputV7` pins synthetic inputs to `session_route: 'local'`). Superseded by A4: the bridge is retired and the contract is unchanged.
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

- \#1144 moved the outdated-guest protocol rule into `agents/shared-vm/guest-services.ts`. `coordinator.ts` moved by about 12 lines; the plan cites no coordinator line numbers, and the synthetic `msg.tool` path (now about line 1657), `RELEASE_HOLD_MS` (line 156), `releases.confirm` and `vm_view_release_failed` are unchanged.
- \#1145 and #1150 changed the dev mock target and fixtures; `tooling/dev/stack.cjs` still passes the decoder owner to every worker. #1151 added a brief. No main spec changed.
- Re-checked on the merged tree: the seven `=== 'native-agent/2'` sites, the plain guest's admitted profiles (`guest-turn.ts:216`), the claim's bridge check (`session-runner.service.ts:915`), the latest migration (`0080`), and every path and symbol the artifacts cite.

## Adversarial pass on the plan (2026-12-22)

What was tried, and what was found:

- **Citations.** Every path, symbol, migration, error code and script the artifacts name exists on the merged tree (scripted search). Every requirement and scenario name cited in "Spec ordering" exists. Found: "Profile without web access" is an `app-settings` scenario, not a requirement; relabelled.
- **MODIFIED text.** Diffed each MODIFIED requirement against `main`'s (unchanged by the merge): only the intended profile, switch, release and route edits differ, and no scenario is dropped (`overlap.mjs` agrees).
- **Each PR alone.** PR-A is additive; the generated types also reach the frontend, so its typecheck was added to PR-A. PR-B makes `native-agent/3` selectable only by `INTAKE_PROCESSING_PROFILE`; `hostAgentProfile` keeps `native-agent/2` working. PR-D only refuses retired IDs and switches the launcher. (Corrected by round 1: PR-A did not typecheck alone, and an older guest refuses a bridge input; see below.)
- **Release hold, every event order.** Abort, lost connection, retry, parallel request, slow or failed commit, worker restart: design "Release and route checks by event order". Found: the coordinator holds only its latest release (`releaseCommit` is overwritten), and the host design had copied that; two fetches finishing together could leave the first unheld. The host hold now waits for every pending release of the attempt. The bridge path is sequential, so one pending release suffices there.
- **Route check.** Route changed between seal and claim (waits; dev only, wiped), replacement sealed after a change (mixed routes, each claimed by its own worker), `local` manifest at the guest (refused). No gap found.
- **Pack parity, either order.** If a `/4` pack migration lands first, task 2.1 copies it and task 2.8 re-checks before merge; if this lands first, the parity test's message names the obligation (task 2.2).
- **Agreement.** Proposal, design, tasks, notes, README and `.openspec.yaml` now record the decisions above. No "assumption" is left, and since A4 no question is open.

## Review round 1 (Codex, 2026-12-22, on `e5563e82`)

11 blocking and 5 non-blocking findings. Each was checked against the code on the merged tree; all were valid and fixed. None was rejected; the one partial deviation is non-blocking 5.

| #  | Finding                                                         | Verified                                                                                                                                                             | Fix                                                                                                               |
| -- | --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1  | PR-A breaks typecheck                                           | `readStageInstructions` and `readStageGuide` (`reads.service.ts:107,215`) and `stageGuides` take only synthetic and `/4`                                             | No PR-A; contracts ship with readers (D2); consumers table                                                        |
| 2  | Bridge loses lot groups                                         | Runner passes `lots` (`session-runner.service.ts:1341`); command sends only `manifest` (`coordinator.ts:1428`); guest calls `syntheticTurn` with `{ cwd, manifest }` | Command carries `lots`, bounded and validated (D6), with a context table                                          |
| 3  | Synthetic release wording contradicts transport                 | Image bytes are in `content`, the guest gets `structuredContent` (`coordinator.ts:1669`)                                                                             | Spec says delivery details are sent; failed-send scenario added                                                   |
| 4  | Host worker could run a bridge input locally                    | `workerRuns` lets a host worker claim synthetic; its driver is `syntheticSessionDriver`; the start check is synthetic-only                                           | One `syntheticRunRoute` rule used by claim and driver table (D6)                                                  |
| 5  | Older guest claim false                                         | `sessionManifest` validates `/7` against `session_route: 'local'` before the profile gate                                                                            | Notes corrected; image rebuild in PR-C docs; BI-034 ordering (D6)                                                 |
| 6  | Fixtures select `/6` via bridge                                 | `processingFixture` defaults `bridge`; `manualFixture` picks it without Match; 78 and 39 caller files                                                                | Test-only `sealInputVersion` (D6b); route-specific tests moved                                                    |
| 7  | Retired switch dropped from allowlist; `vm:setup` lacks refusal | `environment.cjs` filters env-file names; only `resolveDevelopmentSettings` calls `refuseRetiredSettings`                                                            | Name kept readable; `resolveVmSetup` refuses (D7); env-file tests                                                 |
| 8  | Web process skips validation without a database                 | `processingConfig` is inside `if (db)` (`main.ts`)                                                                                                                   | Call moved before the branch; entry-point test (D7)                                                               |
| 9  | Paired flow test move breaks the smoke                          | `smoke.sh` starts plain key relays; `check-journals.sh` checks `*-key-plain-sessions`; `/4` needs protected origins                                                  | Harness changes in PR-D (D7, task 5.3)                                                                            |
| 10 | BI-048 tool profile conflict                                    | BI-048's ADDED requirement seals tools `/2`; the host scenario named `/1`                                                                                            | Scenario names the current stage tool profile; D9 records either order                                            |
| 11 | Host Research can cite web pages                                | `requireDeliveredSources` skips `web_page`; `propose`'s stage description offers web pages                                                                           | Host-only refusal `web_source_unavailable` and host description (D5b); MODIFIED "Agent-reported web page sources" |
| N1 | Examine pack has a web line                                     | Migration `0079`: "Use web search only to read an unfamiliar logo or marking"                                                                                        | Listed in D3's edit table                                                                                         |
| N2 | Slow commit outcome overstated                                  | A release committing after the hold but before validation is visible                                                                                                 | Event table row split                                                                                             |
| N3 | No sequence tests; host Images flow missing                     | Tasks 3 and 4 had scenarios only; task 2.5 named Examine and Research                                                                                                | Seeded sequence tests for both release paths; host Images lot added                                               |
| N4 | Wipe covers one namespace                                       | `wipe-batches.cjs` reads one app record                                                                                                                              | Once per namespace, after removing the retired switch (D8, task 5.6)                                              |
| N5 | Scenario still named "Relays without tools"                     | The overlap check (`tooling/openspec/overlap.mjs`) reports a MODIFIED that drops a scenario name as an error, so the delta cannot rename it                          | Kept in the delta; PR-Z renames it in the main spec after sync (task 6.4)                                         |

**Web-source rule scope (finding 11).** A rule keyed on "sealed web off" would refuse `/4` sessions with public pages off, which still have provider web search, and breaks three synthetic tests that cite web pages under web off (`history.service.integration.test.ts`, `session-photo-views.integration.test.ts`, `research-value-sources.integration.test.ts`); the synthetic scripts cite none. So the rule is limited to host profiles.

### Class searches (2026-12-22)

- **A. Widened types and changed functions.** `git grep` for `'shared-vm-agent/4'`, `ProcessingInputV7`, `session_route`, `syntheticRoute`, `processingConfig`, `RETIRED_SETTINGS`, `resolveVmSetup` across `contracts`, `intake-server/src`, `intake-server/tests/support`, `frontend/src` and `tooling`. Every hit and its PR is in design "Consumers of what this plan changes". Found besides the review: `tests/support/lot-pipeline.ts:187` copies `syntheticRoute` into a child config and must copy `sealInputVersion` too (PR-C); `contracts/src/testing/session.ts` and the frontend fixtures are type-only.
- **B. What crosses the bridge.** Every `SessionDriverContext` field compared in design D6's table; only `lots` (and with it inbox acknowledgement and lot selection) and `releaseView` were missing.
- **C. Run eligibility.** One rule, `syntheticRunRoute`, for claim and driver table; `INTAKE_SYNTHETIC_ROUTE` is not refused for non-synthetic profiles because the launcher and `host-runner.compose.yaml` pass `bridge` to `/4` workers.
- **D. Harnesses selecting behaviour through what changes.** `git grep` for `syntheticRoute: 'bridge'` and `INTAKE_SYNTHETIC_ROUTE` in tests and tooling (9 files), plus the fixture defaults, `smoke.sh` and `check-journals.sh`. All listed in D6b and D7.
- **E. Active changes.** `git grep` for `native-session-stage-tools`, `tool profile`, `configuredInputVersion`, `stageOnlyProfile`, host profile and `native-agent` in every active change's design, tasks and deltas. Hits: BI-048 (tool profile `/2`, D9), BI-050 and BI-051 (need a lead sealed with tools `/2`; the host lead gets it when BI-048 lands, nothing more), BI-040 (host credential dialogs, plain-turn launcher; recorded in design "Effect on other changes"), BI-034 (guest manifest revisions, D6). **What the second to land must do with BI-048:** if BI-048 lands after PR-B, add a `native-agent/3` case to its admission and stage-tool-set tests; if before, PR-B's task 2.8 confirms host inputs seal `/2`.

### Adversarial pass after round 1 (callers and consumers)

- The test-only `sealInputVersion` reaches `configuredInputVersion` only; `processingConfig` never sets it, so a deployed server cannot. `lot-pipeline.ts` must forward it (added to the consumers).
- Moving `processingConfig` before `if (db)` adds its profile and route checks to a database-free start. It reads no database. It does read `INTAKE_PROCESSING_CHANNEL_SECRET`, defaulting to empty without throwing, and it refuses an `INTAKE_SYNTHETIC_ROUTE` other than `local` or `bridge` (`unsupported_synthetic_route`), so a database-free start with a bad route value now fails too. That is intended: it is the refusal a database start already makes. (Corrected in round 2; this line first said it read no secret.)
- `syntheticRunRoute` for a `/4` worker is irrelevant: `workerRuns` never lets a VM worker claim a synthetic attempt.
- The D5b rule sits in the shared source check every publishing tool calls, so a later publishing tool (for example `revalidate-stale-lots-in-session`'s `keep_output`) inherits it.
- `lots` frames: at most 20 members (`lots_per_session` maximum); the coordinator checks the encoded size against the guest's 4 MiB `frameLimit` before recording the child, so an oversized group fails before any guest effect.
- The PR-C smoke still runs `shared-vm.functional` on the plain route until PR-D, since the plain route stays; PR-D converts it.

## Review round 2 (Codex, 2026-12-23, on `b1496bf9`)

11 blocking and 5 non-blocking findings. The same class as round 1: consumers and tests the plan did not trace. So the fix is a rule, not more list entries: design "Verification strategy" now has a tests rule, and each PR's first task (2.0, 4.0, 5.0) makes its contract or configuration change alone, runs typecheck, the fast suite and the integration and functional files a named `git grep` finds, and records every failure with its disposition here before going on. The plan keeps only the test consequences that need a design decision.

Each finding was checked against the code before it was fixed. None was rejected.

| #  | Finding                                                                                                                     | Verified                                                                                                               | Disposition                                                                                                                                                                                                                              |
| -- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | `web_source_unavailable` is not in `SessionToolError`                                                                       | `contracts/src/sessions.ts` union; `refusal.ts` requires it                                                            | D5b adds the literal in PR-B; tests go through the real tool response (task 2.0, TDD)                                                                                                                                                    |
| 2  | `datasheet.url` bypasses the `web_page` check                                                                               | `contracts/src/processing.ts` (`datasheet.url` reuses `WebPageSource.properties.url`; not a `web_page` source)         | D5b is now one rule over a field list taken from the stage output schemas: a `web_page` source anywhere, plus `datasheet.url`. Examine and Images outputs carry neither. Regressions for a batch-PDF datasheet and notes-only provenance |
| 3  | The host scenario's synthetic control would hit the unlisted-page refusal                                                   | Main spec "A Research value may cite a listed web page"; `handlers.service.ts`                                         | Scenario uses a listed page; the host check runs before the listed-page check (D5b); spec ordering lists the requirement as unaffected                                                                                                   |
| 4  | `session-schema.integration.test.ts` asserts six profiles and the migration's row count                                     | Lines 95–106 and 483                                                                                                   | Consumers row added (PR-B); task 2.0 names it as an expected change                                                                                                                                                                      |
| 5  | `sealInputVersion` on `/4` fixtures and route-switching callers                                                             | `processingFixture` defaults `bridge` for every profile; `lot-pipeline.ts` sets `local` to reach `/7`; the named tests | Option A only: honoured only for `synthetic-session/1`; one helper sets route and field (D6b)                                                                                                                                            |
| 6  | `manual-process.ts` starts the real `main.ts` from env, cannot inherit the field; Match hooks race                          | `manual-process.ts` sets `INTAKE_SYNTHETIC_ROUTE=bridge`; `processing/match/validation.service.ts`                     | Option A only: moves to `local` `/7` with Match served and a settled-Match wait (D6b). Under option B, unchanged                                                                                                                         |
| 7  | The recovery envelope is 39 bytes larger than the command                                                                   | `coordinator.ts` resends as `{"inspectTerminal":…,"requireReap":true}`                                                 | Option A only: size check on the recovery envelope with boundary tests (D6)                                                                                                                                                              |
| 8  | Paired flow tests need a settled, Research-eligible Match for `/7`                                                          | `processing/match/start.service.ts` returns 409 `match_waiting`                                                        | Provider half: D7 and task 5.3 for `shared-vm.functional`. Synthetic half: option A only (D6b)                                                                                                                                           |
| 9  | `smoke-guard.test.cjs` builds journals with `plainTurn`; `dev-vm.test.cjs` asserts relay flags                              | `tooling/tests/smoke-guard.test.cjs`; `keeper/container-specs.mjs` tool peer mounts                                    | D7, consumers row and task 5.3                                                                                                                                                                                                           |
| 10 | `pnpm test:deployment:smoke` is syntax-only                                                                                 | `smoke-check.cjs`; real runs are `smoke.sh` on runner targets                                                          | D7 "How the smoke runs" names qualification rows O1 (`controlled-provider`), O2 (`controlled-lifecycle`) and O3, the keeper and image prerequisites; gates in tasks fixed                                                                |
| 11 | The launcher delta named two subscription relays; `vm.cjs` starts four routes                                               | `tooling/dev/vm.cjs` routes; `relay.mjs` rejects a key with a subscription flag                                        | Delta names the four routes, each with only its own flag, all with tools. The main spec's "Default on" scenario says "both relays" too; outside the requirements this change modifies, so PR-Z corrects it at sync (task 6.4)            |
| N1 | "each call names its lot" is too broad                                                                                      | Lot selection applies to shared photos                                                                                 | Scenario narrowed to calls on the shared photo                                                                                                                                                                                           |
| N2 | Release preconditions missing from scenarios                                                                                | D5 and D6 release only for `/7`, `ok`, image block and `view_seq`                                                      | The four release scenarios state them                                                                                                                                                                                                    |
| N3 | Wrong command reader; D5b's handler change not in "Effect on other changes"; spec ordering omits the web-source requirement | `agents/session/session-execution.service.ts` validates `ProcessingCommandV5`                                          | All three corrected                                                                                                                                                                                                                      |
| N4 | "No open question remains" contradicts the bridge decision                                                                  | —                                                                                                                      | Design, proposal, README and notes now name the bridge as the one open question                                                                                                                                                          |
| N5 | Notes said `processingConfig` reads no secret                                                                               | `config.ts` reads `INTAKE_PROCESSING_CHANNEL_SECRET` and validates the route                                           | Corrected above                                                                                                                                                                                                                          |

**Bridge rationale corrected.** Round 1's recommendation said the bridge was "the only VM path tested without a provider". That is false: the runner's `controlled-provider` and `controlled-lifecycle` targets replace both CLIs, and `smoke.sh`'s modes run `/4` tool sessions on them. Design "Risks and open decisions" now sets out keep (A) and retire (B) as two complete options, verified from code (launcher resolution, coordinator routing, relay offers, the scenario modes' relay flags, fixture plumbing), and recommends B. Not decided; for Mitch.

### Adversarial pass after round 2

- **D5b field list.** Searched `contracts/src` for `WebPageSource`, `web_page` and `url`. The `web_page` walk covers every `researchSources` and `researchValueSources` array, whatever its path, so a future value field inherits the rule; `datasheet.url` is the only bare URL field in a stage output. History entries (`external_url`, `web_read`) are app-written. Free text stays instruction-only.
- **Order of host and listed-page checks.** With the host check first, a host proposal citing an unlisted page gets `web_source_unavailable`, not the listed-page error; both are correctable and the host has no page to list, so the more specific host error is the useful one.
- **Option B's fixture claim.** `session-worker-main.ts` already refuses `bridge` without a VM pairing; with B no worker has one, so a `bridge` input is sealed but never claimed. Fixtures run sessions in process (`processingFixture`) or not at all (`manual-process.ts` starts only the web process), so they keep `/6` behaviour.
- **Scenario modes and the general lane.** `smoke.sh` exports `INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1` for the controlled and scenario modes, and `vm-smoke-world.ts` drives `shared-vm-agent/4`; only the default mode's flagless relay offers `none none plain`.
- **Tests rule.** Each first task's search terms are the identifiers its PR changes; a term missed there can leave an integration or functional file unrun locally, which CI's full tiers then catch before merge.

## Bridge retirement rewrite (2026-12-23, from `dc846583`)

Mitch chose option B. The plan was rewritten to it:

- design D6 replaced (D6b removed): what is removed, the refusal at each entry point, what is kept test-only for BI-011, `manual-process.ts` on `/7`, the `/4` `ask-resume` coverage, #506 and #478, the upgrade, and the image and keeper;
- the release table, consumers, state table, verification, core flows, rollout, effects, spec ordering and risks were updated to match;
- tasks section 4 is now the retirement PR, size M, and the change is L;
- the deltas lost the four bridge scenarios. The launcher delta refuses scripted VM agents and the bridge route, and MODIFIES "VM settings have defaults" and "VM management is on by default for real VM agents", so PR-Z's "both relays" fix became a delta. A new ADDED requirement, "Synthetic sessions run only on the host", covers the server, guest and relay refusals.

Round 2 findings 5–7 and the synthetic half of 8 no longer apply: there is no `sealInputVersion`, `lots` or recovery-envelope check. Finding 6's `manual-process.ts` point still applies, because the web process now refuses `bridge`. It moves to `/7` (D6).

**Spec holders.** Searched `git grep -n -i synthetic -- openspec/specs`, filtered for VM, guest, bridge, relay, lane, route and paired. The hits are:

- `development-launcher`: the profile table, "The worker gets the resolved pairing" and "Scripted agents in the VM". All three are MODIFIED here.
- `processing-stage-pipeline` "Examine stage and parallel successors": MODIFIED here.

No other main requirement names a synthetic VM session. Searched the same terms in active changes' deltas: only BI-032's scenario "No relay for a route without tools or a subscription" names a synthetic VM route; it is recorded under other changes and in design "Spec ordering".

**Other changes** (searched their plans on `main` and on draft PRs #1143 and #1148 for synthetic, bridge, general relay, `none none` and `INTAKE_SYNTHETIC_ROUTE`). Design "Effect on other changes" lists what each owner must change. None is edited here.

- **BI-011 (#1148).** PR-F's acceptance keeps "the synthetic bridge's `none none plain` lane"; it should now refuse every plain offer. Its `/6` removal also takes the test-only `bridge` value and the claim's `bridge` wait.
- **BI-034.** Its rule says a dropped guest profile needs a new schema identifier. Settled by the no-compatibility rule (round 3): if its PR-C1 lands first, PR-C removes the synthetic corpus entry without a new identifier.
- **BI-032.** Its delta adds a scenario about "no relay connected for a synthetic session's route". Its owner drops or rewords it; PR-Z here removes it if BI-032 syncs first.
- **BI-040.** Its merged work includes the synthetic journals check and `catalogRoute`'s synthetic guest route, both removed by PR-C. Its open tasks name neither.
- **BI-078 and BI-080 (#1143).** BI-078 waits for a "release hold in the synthetic tool path" and lists `shared-vm-synthetic-failure`. BI-080 expects a route comparison in the claim and a kept pairing check. All are gone or different now. BI-080 has since been cancelled into BI-031's optional task 9, and BI-078 may shrink to its guest services PR; design "Effect on other changes" is worded to hold either way.

### Adversarial pass after the rewrite (readers of what is removed; what still needs the general lane)

- **Who still needs `none none plain`.** `smoke.sh`'s scenario and controlled modes export `INTAKE_VM_BUILTIN_TOOLS=1 INTAKE_VM_CLAUDE_SUBSCRIPTION=1`, so their relays offer `claude tools`. `vm-smoke-world.ts` drives `/4`. `shared-vm.functional` uses the key relays. Only the default mode's flagless relay and the session-worker synthetic case used the general lane. Probes wait on the route of the turn they inspect (`probeConnections`), so only synthetic turns probed `none:plain`.
- **Readers the first draft missed.** The guest's non-VM branch requiring lane route `none` (`guest-turn.ts`), `guest-main.ts`'s `none` default, `lane-binding.ts`'s `ROUTES`, and tests that bind lanes on route `none`: `shared-vm-protected-hosts.test.ts`, `vm-hops.ts`, `tooling/tests/turn-keeper-specs.test.cjs` and `turn-keeper.test.cjs`. All were added to D6 and to task 4.0's search.
- **Deployment default.** `host-runner.compose.yaml` sets `INTAKE_SYNTHETIC_ROUTE` to `bridge` by default, even under `/4`. With `processingConfig` refusing `bridge`, the deployment would stop starting, so PR-C drops both lines.
- **`main.ts` order.** The database-free refusal is needed for the bridge route in PR-C, so the `processingConfig` move happens there, before PR-D's profile refusals.
- **Upgrade with a recorded synthetic VM child.** No lane remains to reap it. Round 3 corrected the outcome to `agent_reap_confirmation_required` at worker start; no compatibility added. The PR body says to finish turns or wipe first.
- **Fixtures.** Test configs are object literals (`tests/support/processing.ts`) and never reach `processingConfig`, so the test-only `bridge` value keeps them on `/6`. `manual-process.ts` is the one env-started fixture, and it moves to `/7`.
- **`ask-resume` on the fake.** `ask-steps` and `crash` live in `work()`, reached by both CLIs' guest paths. `steppedQuestion` parses a `/6` JSON opening, so the fake gains `settings.subjectId`. `settings.toolProfile` reports guest built-ins as `guest-tools` mode does.
- **`session_route: 'bridge'`** remains the `/4` input's route (`session-input.ts`) and is unrelated. Task 4.7 records it as such.

## Review round 3 (Codex, 2026-12-23, on `e27c36de`)

6 blocking and 4 non-blocking findings. Each was checked against the code before it was fixed. None was rejected.

| #  | Finding                                                                                                                            | Verified                                                                                                                                                                                   | Disposition                                                                                                                                                                                                                                                                                          |
| -- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | `ask-resume` reads by `after_seq`, but a `/7` group acknowledges by `read_token`; steering could deliver the answer instead        | `handlers.service.ts` group branch of `read_inbox` (`readGroupInbox` with `read_token`); `lot-delivery.service.ts`                                                                         | D6: the fake passes the previous `read_token`, steering is off, and the test asserts an empty pending inbox and one provider session. `smokeWorld` calls `runSessionTurn` directly, so worker wake-up stays on the host `local` worker case, which gains a proposal relying on the answer (task 4.2) |
| 2  | VM runs not walked for the state after PR-D: O1's fake reports no built-ins on a key tool lane, whose mount is not `tool-sessions` | `session-agent.cjs` (built-ins only with `toolProfile` or `guest-tools`); `writeSessionFile` hard-codes `tool-sessions`; `sessionDirectory` gives key routes `<route>-key-<role>-sessions` | D7 run table: PR-D writes `toolProfile` into each key worker's mount, installs `browser-seccomp.json` in the default mode, and checks the supervisors' journals (task 5.3)                                                                                                                           |
| 3  | L1 and `credentials.md` relay instructions not updated                                                                             | `qualification.md` L1 (plain subscription relays, tools unset); `credentials.md` ordinary relay, `pnpm dev` line, key relay text                                                           | PR-C: no flagless relay, both switches for `pnpm dev`; PR-D: every relay with tools, L1 on the tool lane (tasks 4.8, 5.4)                                                                                                                                                                            |
| 4  | `session-worker.functional` stays `vm-mounted` with no smoke script naming it                                                      | `placement.json` entry; `check.cjs` `unmounted-vm-entry`; `KEPT_ON_NODE_TEST`; `test:functional:mounted`                                                                                   | PR-C moves it to `src/agents/session/session-worker-main.functional.test.ts` on Vitest, as `session-worker-main.media-removal.functional.test.ts` is; valid in either PR-B/PR-C order (D6, tasks 2.6, 4.6). The new `ask-resume` file is registered `vm-mounted` (task 4.1)                          |
| 5  | Launcher scenarios use a configuration the plan refuses                                                                            | "VM pairing required", "VM pairing defaults" and "VM credential management" set VM on with mock agents at their default                                                                    | Every delta scenario checked (below). Also fixed: "Credential paths are not proxied", "Explicit values win", "Pairing follows the state directory" (real VM agents), and "Cited datasheet" (public pages on, which WebFetch needs)                                                                   |
| 6  | D5b names `valuePages`, which skips top-level sources; `mpn_evidence` is research-identity/1                                       | `valuePages` walks values only; `proposalCitations` (`processing/provenance.ts`) covers top-level, values and `match_notes`, and `requireDeliveredSources` skips `web_page` there          | The host refusal goes in that loop before the skip; regressions add a top-level-only web page and move `mpn_evidence` to research-identity/1 (D5b, tasks 2.5 and TDD)                                                                                                                                |
| N1 | Release scenarios and the sequence oracle treat authority as per view                                                              | `releasedPages` (`photo-release.service.ts`) grants per version and page across views                                                                                                      | Requirement text and two scenarios qualified; oracle states per-page authority                                                                                                                                                                                                                       |
| N2 | `turn-policy.ts` gives route `none` to a manifest without `agent`                                                                  | `turns/turn-policy.ts` lines 40–42                                                                                                                                                         | Added to D6's removal table: a policy requires an admitted provider manifest                                                                                                                                                                                                                         |
| N3 | Upgrade outcome and the "15 s otherwise" row are wrong                                                                             | `heldCapacityVerdict` keeps a VM child without proof (`vm_reap_unconfirmed`); `requireFreeCapacity` throws `agent_reap_confirmation_required`                                              | D6 upgrade corrected; "otherwise" is the plain provider route until BI-011                                                                                                                                                                                                                           |
| N4 | `manual-process` browser fixtures are not run by `test:files`                                                                      | `e2e/package.json`, `run-media-pg.cjs` `browser`, `preview:manual`, `preview:attachments`                                                                                                  | Task 4.5 names the commands; D6 and Risks no longer say the first task runs them                                                                                                                                                                                                                     |

Coordinator decisions folded in: BI-034's frozen corpus loses the synthetic entry without a new schema identifier if its PR-C1 lands first (design "Effect on other changes"); BI-080 is cancelled into BI-031's optional task 9 and BI-078 may shrink, so those references now hold either way; BI-011 (#1148) has been told to refuse every plain lane and remove the test-only `bridge` value.

**Delta scenario sweep.** Every GIVEN in the four deltas was checked against the plan's refusals (scripted VM agents, bridge route, retired profiles and switches, host web addresses). Refused configurations were found only in the launcher scenarios listed under finding 5; "Cited datasheet" needed public pages on. The others name a selectable configuration or a state the code can still reach (an older coordinator's synthetic manifest, a pre-PR-D VM conversation).

**Pre-review impact check.** Readers of what changed: the worker test path (tasks 2.6, 5 verification, core flows table, D6 note covering old-path mentions); `smoke.sh`'s first relay, which O2's controlled branch still needs; `writeSessionFile`'s callers (scenario modes keep `tool-sessions`); `proposalCitations`' other readers (`retained.service.ts`, history entries) are unchanged because the refusal is host-only and in the tool path. Searches: `git grep -n "session-worker.functional"` over the change (every match updated or covered by D6's path note); `git grep -n "BI-080\|BI-034\|PR-C1"` over the change (every match updated).

**Adversarial pass (run walks and deltas).** Walked O1, O2, O3, `ask-resume`, L1 and `credentials.md` for after PR-C and after PR-D (design D7 table). Found: removing the default mode's general relay must not remove the controlled branch's first relay, since `smoke.sh` starts it before that branch (folded into the table and task 4.6); a key tool lane in O1 needs the seccomp file the default mode never installs (folded); L1's live case after PR-D gets `-egress` only with public pages on. Tried the PR-B/PR-C orders for the moved worker test and for D5b's site (unaffected by PR-C). Tried each launcher scenario with the default mock switch; the six that set VM on are fixed.

## Review round 4 (Codex, 2026-12-23, on `f1bcec08`)

4 blocking and 4 non-blocking findings. Each was checked against the code; none was rejected.

| #  | Finding                                                                           | Verified                                                                                                                                                         | Disposition                                                                                                                                                                                                                                                                                                                    |
| -- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1  | O1 cannot write per-lineage fake settings; `/7` groups need the writer connection | `smoke.sh` gives VM variables only to scenario modes; the test may run in the app container; `claimLotGroups` runs only with `writer` (`session-worker-main.ts`) | Decision: PR-D bakes `toolProfile: true` as a default into the `controlled-provider` fake (settings files still win; scenario modes already write `guest-tools`), and the worker gets `INTAKE_AGENT_WRITER_DATABASE_URL`. Holds for host-run and container-run tests. Stop condition if a plain lane still runs on that target |
| 2  | Egress expectations wrong                                                         | `keeper.mjs` starts egress for plain key turns with a version and every tool turn with a version or subscription                                                 | Table removed; egress is a known trap in D7                                                                                                                                                                                                                                                                                    |
| 3  | `register.json` still names the old worker test path                              | Lines 7, 115 and 399; `obligations.cjs`, `flows.cjs`                                                                                                             | D6 and task 4.6 update all three in order; PR-C runs `pnpm test:obligations`; `agent-question-answer` added to the core flows table                                                                                                                                                                                            |
| 4  | Browser fixture commands wrong                                                    | `run-media-pg.cjs` takes pattern then suite; `dev-services.cjs` owns `e2e` and the previews; both previews bind 4330                                             | Owning commands in D6 and task 4.5; traps in D7                                                                                                                                                                                                                                                                                |
| N1 | Release scenario overstates success; authority is per version                     | `handlers.service.ts` uses released version keys; `requireFigures` checks pages                                                                                  | Requirement says per version with a separate figure page check; the immediate-success scenario requires the commit within the hold; oracle and helper path fixed                                                                                                                                                               |
| N2 | O3 summary conflated fixtures and routes                                          | `smoke.sh` raw-output's Codex case; lifecycle and greeting targets                                                                                               | Table removed; D7 says each mode has its own target and route                                                                                                                                                                                                                                                                  |
| N3 | Internal reason is `vm_bridge_unavailable`                                        | `vmReapProof` returns `unavailable` with no bridge                                                                                                               | D6 corrected (round 3's table row said `vm_reap_unconfirmed`)                                                                                                                                                                                                                                                                  |
| N4 | Requeue step missing; host reliance assertion already exists                      | `runSessionTurn` needs a queued session; worker test asserts reliance on the answer item                                                                         | D6 and task 4.1 name `queueSessionResume` and keep `after_seq`; task 4.2 keeps the existing assertion                                                                                                                                                                                                                          |

**Form change (2026-12-22 13:50 UTC).** Rounds 2 to 4 kept finding hand-written predictions of VM runs, launches, journals, commands and file moves. D7's per-run table is gone. D7 keeps the decisions and invariants (lanes and flags after PR-C and PR-D, no run left broken, coverage each run proves) and says what PR-C's and PR-D's first tasks derive from the code and record here before the change, with stop conditions and a known-traps list for what derivation alone would not show.

**Adversarial pass (2026-12-22 13:50 UTC).** Tried the baked fake default against every run on `controlled-provider`: scenario modes write `guest-tools`, which implies `toolProfile`; only O1 used a plain lane there and it moves to tools in the same PR (stop condition kept for any other). Tried the claim path for the container-run and host-run test: both need the writer URL, not VM access. Tried PR-B/PR-C order for the `register.json` move (PR-C moves whatever the file then holds). Checked the release scenarios against a failed and a slow commit: only the qualified scenario promises acceptance. Checked spec wording on figures against `requireFigures`.

**Form change regression check (2026-12-22 13:52 UTC).** The coordinator found that removing D7's table dropped the only instruction to install `browser-seccomp.json` in O1's default mode. Compared the removed table and the `f1bcec08` tasks against `6bae51ff`, fact by fact. Restored as D7 known traps: the seccomp file (the keeper uses it when present, otherwise Docker's default profile, so a run without it silently tests another sandbox; also in task 5.3), the first relay belonging to O2, the per-mode fixtures and routes in O3, `writeSessionFile`'s hard-coded directory no longer mattering for O1, L1 being a filtered run of the flow test PR-D moves, and journals being checked only in the default mode. Facts a derivation would surface (launch counts, session mounts, supervisor journal directories) were left to tasks 4.0 and 5.0.

## Review round 5 (Codex, on `2736ef23`, recorded 2026-12-22 13:58 UTC)

4 blocking and 2 non-blocking findings, all inaccurate statements; the mechanisms held. Each was checked against the code; none was rejected.

| #  | Finding                                                          | Verified                                                                                                                                                      | Disposition                                                                                                                                                     |
| -- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | Browser commands need an explicit decoder digest                 | `media-browser.ts`, `part-attachment-browser.ts` throw `explicit_decoder_image_required`; `run-media-pg.cjs` and `dev-services.cjs` only forward the variable | Prerequisite stated in D6 and task 4.5                                                                                                                          |
| 2  | Wrong reason for the plain-lane stop condition                   | A plain Claude turn passes an empty `--tools`, which the fake filters; Codex reads its real overrides                                                         | Reason deleted; kept as a coverage stop condition                                                                                                               |
| 3  | Egress policy attributed to `turn-policy.ts` for plain key turns | `plainKeyPolicy` (`container-specs.mjs`) is written by the keeper; `turnPolicy` applies to isolated turns                                                     | Trap states both policies                                                                                                                                       |
| 4  | Release authority overstated: lot scope and earlier releases     | `handlers.service.ts` checks the citing lot's manifest and notices; `image-tools.service.functional.test.ts` refuses another lot's private photo              | Requirement says a release is necessary, not sufficient; release table rows qualified by an earlier surviving release; oracle and generator use a two-lot group |
| N1 | Fixture claims groups itself                                     | `processingFixture` calls `claimLotGroups` after commands unless inside `beforeClaim`                                                                         | D7, trap and task 5.3 use `beforeClaim`                                                                                                                         |
| N2 | Derivation order differs between D7 and tasks                    | Tasks 4.0 and 5.0 edited configuration first                                                                                                                  | Derivation now comes first in both, and the tests rule says so                                                                                                  |

**Sweep of D5 to D7 (2026-12-22 13:58 UTC).** Each statement that explains code rather than stating a decision, invariant, trap or stop condition was deleted or checked. Deleted: the smoke-guard explanation of what it will build (now left to PR-D's derivation), the real-run prerequisites list (points to `dispatch.md`), the O1/O2/O3 run descriptions in "How the smoke runs" (derivable, and wrong in earlier rounds), the plain-lane stop condition's reason. Checked and kept: `RELEASE_HOLD_MS` in `coordinator.ts`; `recordPhotoRelease` in `agents/tools/photo-release.service.ts`; `vm_view_release_failed`; `smoke-check.cjs` exists; the environment allowlist comment ("Readable only so `pnpm dev` can refuse them"); `configuredInputVersion` in `stage-policy.service.ts`; `plainTurn` in `smoke-guard.test.cjs`; seccomp being optional in `keeper.mjs`; `plainKeyPolicy`; `beforeClaim`.

**Adversarial pass (2026-12-22 13:58 UTC).** Tried the qualified release rules against a two-lot group where lot A's private photo is released and lot B cites it (refused by scope, as the oracle now allows), and against a failed refetch after an earlier release (still citable). Tried the derivation-first order against 4.0's own `processingConfig` edit (derivation reads only harnesses and registers, so nothing depends on the edit). Tried the decoder prerequisite for `e2e` and `preview:manual` (`e2e` installs its own host test decoder (`installHostDecoder` in `e2e-server.ts`) and `preview:manual` needs none, so only the two media fixtures need an external digest (corrected in round 6)).

## Review round 6 (Codex, on `2ac6b7f2`, recorded 2026-12-22 14:06 UTC)

5 blocking and 3 non-blocking findings. Each was checked against the code; none was rejected.

Findings B1 to B4 are one class: per-event predictions of whether a citation succeeds (failed refetch after an earlier release, a peer lot's citation, a parallel request, a commit whose acknowledgement is lost). Qualifying rows again would repeat the class, so the plan now states one rule, checked against `deliveredSourcePredicate` and `releasedPages` (`handlers.service.ts`, `photo-release.service.ts`): when citation validation reads, a photo citation has delivery authority exactly when a release for a view of that version is persisted on the current attempt; the citing lot's own evidence scope and the existing validity checks still apply; nothing else about the fetch, connection, request order, commit acknowledgement or worker restart decides it. D5's table now says only what each event does to the release (not attempted, attempted, persisted, rolled back or unknown). The spec requirement says the rule, and each release scenario's GIVEN names the lot's scope and whether a release persists. The sequence oracle expects acceptance exactly when the release persists, the version is in scope and the citation is otherwise valid, and refusal when either is missing; its generator adds a commit whose acknowledgement is lost.

| #     | Finding                                          | Disposition                                                                                       |
| ----- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| B1–B4 | Per-event citation predictions                   | Replaced by the rule above                                                                        |
| B5    | Development database prerequisite                | D6 and task 4.5 require `inventree-db` running (`pnpm db:intake start`); `e2e` provisions its own |
| N1    | Decoder note wrong about `e2e`                   | Corrected: `e2e` installs its own host decoder                                                    |
| N2    | Oracle silent on released but out of scope       | Refused when either release or scope is missing                                                   |
| N3    | Paired test may observe an auto-queued successor | It observes the exact attempt its start creates (D7, task 5.3)                                    |

Also from the coordinator: Mitch decided on 2026-12-23 that BI-078 is only its three guest services and no longer waits for this change; design, proposal, tasks and `.openspec.yaml` corrected.

**Search (2026-12-22 14:06 UTC).** `grep -n -i "refused|accepted|succeeds|fetched again|fetch again|refetch"` over the change, filtered for citation, fetch and release. Each match: the D5 bullet and the Failure paragraph now point to the rule; task 3's RED case names "no earlier release"; the spec scenarios follow the rule from their GIVEN; the D5b web-address refusals and "A Research value may cite a listed web page" are unrelated to release authority.

**Adversarial pass (2026-12-22 14:06 UTC).** Tried each D5 event against the rule: a lost acknowledgement after commit leaves the release persisted, so the rule (not the log line) decides; a parallel request's validation reads whatever is persisted when it runs; a worker restart keeps persisted releases. Tried the main spec's "Staging cannot establish a new citation after a failed delivery" and "A peer cites a shared page after delivery": both follow from the rule with scope. Tried "New evidence during a session" for `/6`: the release clause is limited to `/7`.

## Review round 7 (Codex, on `07b18661`, recorded 2026-12-22 14:14 UTC)

4 blocking and 3 non-blocking findings. Each was checked against the code; none was rejected. All four blocking findings were event timings again (a pending earlier release committing after a failed refetch, file delivery ignoring the image budget, a parallel request reaching the hold check after `finish`, a turn abort while the response still finishes), so D5's event table was deleted with no replacement. D5 now states three rules by what the server observes, checked against `coordinator.ts` (its hold races the pending release against `RELEASE_HOLD_MS` at the check), `handlers.service.ts` (`deliveredSourcePredicate`, `releasedPages`) and `photo-release.service.ts`:

1. Release: attempted when, and only when, the HTTP response of an `ok` image fetch reply with a `view_seq` emits `finish`.
2. Hold: at a request's hold check, wait for the attempt's releases registered and unresolved at that check, up to `RELEASE_HOLD_MS`; send time is irrelevant; an unresolved release's outcome is the database's.
3. Citation: authority exactly when a release of the version is persisted when validation reads, with lot scope and existing checks.

| #  | Finding                                                   | Disposition                                                                                  |
| -- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| B1 | Pending earlier release can commit after a failed refetch | Scenarios state the release condition at validation time                                     |
| B2 | Exhausted budget applies only to inline delivery          | "Failed or unauthorized fetch" says inline delivery; main's file-delivery behaviour kept     |
| B3 | Hold predicted from client send time                      | Rule 2, at the server's hold check                                                           |
| B4 | Turn abort does not decide `finish`                       | Rule 1; the two host timing scenarios replaced by "Host release follows the response"        |
| N1 | Start returns a job, not an attempt                       | The test captures the job ID and observes the worker's claimed attempt; no `receiptAttempts` |
| N2 | Two BI-078 references                                     | Removed from D7 and the open items                                                           |
| N3 | Hold timeout row                                          | Gone with the table; rule 2 covers it                                                        |

The sequence test's invariants are the three rules; its generator adds a pending earlier release, an abort while a response is being written, and a parallel request on each side of the hold check; its oracle reads persisted releases from the database. #1143 merged to `main` as `b36dfb30`; `origin/main` merged into this branch and the "draft PR #1143" references updated.

**Search (2026-12-22 14:14 UTC).** `grep -n -i "next request|next tool|written in full|abort|refetch|fetch again|fetched again|unreleased|still committing|pending release"` over design, tasks, proposal, README and specs. Remaining matches are the rules themselves, the sequence generator's event list, and task 3's RED case, now stated by rule 1. The Failure paragraph and the state table row now point to the rules.

**Adversarial pass by ordering (2026-12-22 14:14 UTC).** Rule 1: `finish` then client close attempts a release (the bytes were handed over); close before `finish` attempts none even if the view was prepared; a VM or synthetic principal never reaches it. Rule 2: a release registered just after a request's hold check does not hold that request, and rule 3 then reads whatever is persisted; two releases, one resolving and one not, hold the request until the bound; a worker restart drops the hold and changes no persisted row. Rule 3: an earlier pending release that commits after the hold deadline but before validation grants authority; one that commits after validation does not; a released version outside the citing lot's scope stays refused. No ordering made two rules disagree.

## Review round 8 (Codex, on `76260313`, recorded 2026-12-22 14:19 UTC)

The three D5 rules held. 2 blocking and 2 non-blocking findings, each checked against the code and the plans on `main`; none was rejected.

| #  | Finding                                             | Verified                                                                                                                                                                                 | Disposition                                                                                                                                                                                                                                                      |
| -- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1 | Dependencies contradict BI-079 and BI-031 on `main` | BI-079 `.openspec.yaml` ("PR-A can start now; BI-077 changes only code PR-C moves"), its design's web-source refusal line; BI-031 `tasks.md` task 9 prerequisites and bridge-wait bullet | "Effect on other changes" gives dependencies per PR; items those plans carry removed from it and from open items. One item left, quoted: BI-078's `proposal.md` lists `shared-vm-synthetic-failure` among the tests that pin behaviour today, which PR-C deletes |
| B2 | Restart scenario no longer establishes durability   | Main's requirement: "A recorded release SHALL survive a worker restart for that attempt"                                                                                                 | Restored in the requirement; the scenario persists the first release before the restart and asserts it afterwards; the second's absence stays at validation time                                                                                                 |
| N1 | One `finish` can carry several views                | `@modelcontextprotocol/server` accepts batched messages in one POST                                                                                                                      | Rule 1 covers every qualifying reply in the response; task 3.1 and a two-fetch batched regression                                                                                                                                                                |
| N2 | Start can reuse a job                               | `job-queue.service.ts`, `lot-work.service.ts`                                                                                                                                            | D7 says Start leaves the job unclaimed under a new queue generation, reusing an existing one                                                                                                                                                                     |

**Requirement comparison (2026-12-22 14:19 UTC).** Diffed the MODIFIED "Authoritative citations for fetched evidence" against main clause by clause. Main's paragraph 1 is unchanged. Main's paragraph 2 had three clauses: authority by a recorded release (replaced by the citation rule), survival across a restart (restored), and refetch for a view without one (restated as "MAY be fetched again to obtain one"). The scenarios keep main's names; each GIVEN now states lot scope and the release condition at validation time.

**Adversarial pass (2026-12-22 14:19 UTC).** Tried rule 1 with a batched POST of two image fetches and one text call: two attempts on one `finish`; with the client closing before `finish`: none. Tried the restored durability against a restart between commit and acknowledgement: the release is persisted, so it survives and the citation follows rule 3. Tried BI-079 PR-A landing before PR-B: PR-B's D5b edit follows the moved helper, and its release helper sits in `server.ts`, which PR-A does not move.

## PR-B: host stage profile and photo release

### 2026-12-23T14:00:12+11:00: departures and decisions

- **Order.** Task 2 asked for failing tests before the contract, policy and migration. Those three were written first, so the contract, config, admission, parity and seal tests were never seen failing. The D5b refusals, the release cases and the sequence test were: each failed for its expected reason before the code they cover existed.
- **Task 2.0's run also included the wiring of 2.3 to 2.5**, not the contract literal alone. Of the 40 files its search finds, 21 integration files ran with one failure: `tests/agents/session-schema.integration.test.ts`, whose profile list and row count the plan expected to change (updated). All 19 functional files passed, apart from their cases that need a VM, which skipped.
- **D5b's call site.** `refuseHostWebSources` runs in `publishedProposal` (`agents/tools/handlers.service.ts`), not inside `requireDeliveredSources`: after the proposal's shape is checked and before its stage, mode and sources are, so a well-formed host proposal with a web address always gets this refusal. `propose_images` needs no check, as `images/1` has no web source. It uses `proposalCitations`, as planned.
- **An unlisted page a value cites** is refused the same way, before the listed-page check (`refuseUnlistedValuePages`). What the contract itself refuses, as `validation_failed`, is an address outside the URL rules.
- **`recordRelease` and `releaseHoldMs`** are options of the tool server for tests. Holding a real release at its commit would hold the session row's lock and block the very call under test, so the tests delay the write itself.
- **Admission needed no code.** `src/agents/session/host-stage-sessions.functional.test.ts` runs a lead, a two-lot Research group and an Images session on each provider's adapter against the real tool server, then one whose CLI reports a tool the server never offered. Built-in web search on Codex is refused by `requireCodexSessionConfig`, which `session-admission.test.ts` already covers for host sessions.
- **Migration number.** `main` took `0082` (#1155), so the host profile is `0083`. #1138 is open with `/4` pack changes and its own numbers; whichever merges second renumbers, and adds the host rows (task 2.8).

### Host text edits (tasks 2.1 and 2.4)

`/4`'s texts come from migrations `0044` and `0079`, read back from a migrated database. The edit list is `intake-server/tests/fixtures/host-stage-texts.ts`: 17 replacements and one dropped section (`guide/research/nsn-and-data-books`, whose every source is a web site). Unchanged: the Images pack and every Examine and Images guide section.

### Consumer search (task 2.5.1)

`git grep -n "native-agent/2\|'shared-vm-agent/4'\|stageOnlyProfile\|packCarriesRules\|vmAgentProfile\|ProcessingInputV7"` over `contracts/src`, `intake-server/src`, `frontend/src` and `tooling`, tests aside.

| Match                                                                                                                                                                                                                                                    | Covers `native-agent/3`                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `contracts/src/processing.ts`, `stage-input.ts`                                                                                                                                                                                                          | Yes: command literal and the two host `/7` variants                                       |
| `session-policy.ts`, `stage-policy.service.ts`, `session-input.ts`, `session-attempts.service.ts`                                                                                                                                                        | Yes: profile entry, packs, guides, `stageOnlyProfile`; route from `vmToolProfile`         |
| `session-runner.service.ts` (`builtInDriver`, `packCarriesRules`)                                                                                                                                                                                        | Yes: `hostAgentProfile` and `stageOnlyProfile`                                            |
| `read.service.ts` (2), `agent-readiness.service.ts`, `agents/routes.ts`, `model-catalog/readers.ts`, `session-worker-main.ts`                                                                                                                            | Yes: `hostAgentProfile`                                                                   |
| `vmAgentProfile` in `credential-cleanup.service.ts`, `model-catalog/api.service.ts`, `provider-check.service.ts`, `provider-status.service.ts`, `coordinator.ts`, `guest-turn.ts`; `worker-profiles.ts`; the VM driver entry in `session-worker-main.ts` | Rightly not: VM only                                                                      |
| `group-turn.service.ts`, `synthetic-turn.ts`, `brief-read.service.ts`, `stage-outputs.ts`, `stage-reads.service.ts`, `identity-work.service.ts`, `handlers.service.ts`, `session-manifest.ts`                                                            | Yes: they use the `/7` type or validator, not a profile                                   |
| `tooling/dev/settings.cjs`, `frontend` fixtures, `contracts/src/testing/session.ts`                                                                                                                                                                      | Not yet: PR-D moves the dev default (task 5); the fixtures are examples of other profiles |

### Release writers and hold readers (task 3.4)

`git grep -n "photo_release\|recordPhotoRelease\|holdForReleases\|RELEASE_HOLD_MS" -- intake-server/src`. `recordPhotoRelease` is the only writer; it has three callers: the synthetic driver and the coordinator, through `releaseView` in `session-runner.service.ts`, and the tool server for host sessions. `holdForReleases` has two callers: the coordinator, with the same bound, race and unreferenced timer as before the move, and `host-releases.ts`. The host rule asks for a host profile and a `/7` input, so no principal has two writers.

### Seeds

The sequence test (`host-releases.sequence.integration.test.ts`) passed seeds 1 to 24. `HOST_RELEASE_FIRST_SEED` and `HOST_RELEASE_SEEDS` choose others.

### Scope and bar for PR-B's review

- **Scope:** a server on `native-agent/3` seals, claims and runs `/7` lead, Research and Images sessions on the host; its texts; the D5 release, hold and citation rules under any order of fetch, reply, disconnect, abort and restart; the D5b refusal.
- **Not in scope:** retiring `native-agent/2` or the dev default (PR-D), the synthetic bridge (PR-C), a live provider run (task 5.8), web access for host sessions.
- **Blocking:** a defect an operator or a session can reach in normal use on `native-agent/3`, or any change to how the VM, synthetic or `native-agent/2` routes behave. Amended in round 3: `native-agent/2` shares the larger output limits.

### 2026-12-23T14:00:12+11:00: adversarial pass before round 1

- **Release:** two fetches in one batched POST release both views on one `finish`; a reply cut before `finish` releases none, which is also what an aborted turn looks like to the server; by reading `imageView`, a refused fetch and a text-only reply release none either; a release that fails logs and leaves the photo refetchable; a second request waits only for releases under way at its check.
- **Principals:** VM, synthetic and `native-agent/2` (`/6`) requests never enter the host path, so their latency and authority are unchanged.
- **D5b:** a web page in the top-level sources only, in a value only via a listed page, in identity evidence, and a datasheet address are each refused; notes-only provenance and a batch PDF are accepted; a synthetic session keeps citing pages.
- **Texts:** a `/4` pack change without host rows fails the parity test with the rule in its message; an edit whose text no longer occurs exactly once fails too.
- **Found:** the design's `worker.md` limit (inline image budget) and the writer connection a `/7` host worker needs were not documented. Both are now.

### 2026-12-23T14:17:18+11:00: PR-B review round 1 (Codex gpt-6.2-sol, on `e28d48f2`)

0 blocking, 1 non-blocking: `agents/ARCHITECTURE.md`'s "Resumable sessions" didn't name `native-agent/3`. Fixed with a sentence, not in the heading, whose anchor BI-079's design links to. The reviewer ran only seven commands, so this round isn't counted as clean; round 2 names the files to open.

### 2026-12-23T14:51:03+11:00: PR-B review round 2 (Codex gpt-6.2-sol, on `1a79471c`)

1 blocking, 8 non-blocking. All but the last are fixed.

- **Blocking: a host session failed on an ordinary photo.** Claude's CLI repeats each tool result in its output, so an inline image is one line over the 256 KiB limit of a session without VM tools, and the turn ended as `agent_frame_capacity`. `native-agent/2` had the same fault. The search for siblings found Codex failing the same way: its `mcpToolCall` item carries the result, and the adapter also kept every notification until the turn ended.
  Host sessions on both providers now take the limits VM tool sessions had, and the Codex adapter keeps only the notifications it reads (`turn/completed` and `error`). Both cases were seen failing first.
- **Tests.** The batch PDF was really a PNG; it is now a PDF with a decoded page. The host fixtures set inline delivery as the worker does, and a new case shows a reply whose image was withheld releases nothing. Photos reach one lot through a link in its sealed media scope, not an invented notice. A restart in the sequence test now interrupts the session, issues a new capability and loses unstarted releases.
- **The hold's proof.** The sequence test passed with the server's hold removed. It now fails then: with a release still held, a call may not answer until the release is let go or the bound passes.
- **Docs.** `worker.md` names the image tools' configuration, `stages.md` the right refusal (`tool_unavailable`), and the D5b entry above the right check order.
- **Not fixed: #1171.** The shared formed-batch fixture settles weak-key lots as Match never would. It predates this change and most stage tests rest on it.

**Impact and adversarial pass on the fixes.**

- `git grep -n "new AgentChild\|TOOL_SESSION_LIMITS\|DEFAULT_LIMITS" -- intake-server/src`: the two session adapters are the only children given images. The three others (`codex-login.ts`, `cli-readers.ts`, `readers.ts`) read sign-in and model lists, and keep the defaults. So do sessions in the plain guest, which PR-D retires, and Codex in the VM, which views images by path.
- The dropped notifications had no other reader: the turn's end reads `turn/completed` and `error`, item checks run as each frame arrives, and raw output is captured from the stream.
- Larger limits let a runaway host CLI print up to 512 MiB in a turn before it is stopped, as in the VM. Nothing but captured raw output, which has its own cap, keeps it.
- The sequence test passed seeds 1 to 24.

### 2026-12-23T15:43:36+11:00: PR-B review round 3 (Codex gpt-6.2-sol, on `f1fd034d`)

3 blocking, 3 non-blocking.

- **Blocking: the host driver skipped the last check before the opening.** The runner checks Match, the batch and the opening again under locks as a turn is sent (`sendGate`), for drivers that wait first. Host CLIs take seconds to admit, but the host driver ignored the gate. Both adapters now send a `/7` opening through it.
  A gated Codex turn records its thread after the send, not before, or a turn put back would leave an empty thread to resume. Without a gate (the VM guest, whose coordinator has gated the turn already, and `/6`) the order is as before.
- **Blocking: a full question preview still broke a Claude host session.** Up to five pictures, 6 MiB together, come back in one line of 8 MiB. Host sessions now have limits of their own (`HOST_SESSION_LIMITS`, 12 MiB a line), and `strictJson`'s ceiling rises to match. The VM is unaffected: it hands pictures over by path.
- **Blocking under this section's bar: the limits also changed `native-agent/2`.** Kept, and the bar is amended. The change only lets turns finish that failed on a photo, and `/2` retires in PR-D. The send check is not applied to it: `/6` has no Match state to check.
- **Fixed:** the sequence test could demand a citation of a release whose commit had passed the bound; it now does so only when it saw the release stored in time. Echo fixtures stay within real image sizes and are described as testing output limits only. Seeded photos record their own size.
- **Not changed:** the batch PDF's original is a header, not a readable file. `seedPages` is shared, nothing under test opens the original, and the version's type and decoded page are what these paths read.

**Impact and adversarial pass on the fixes.**

- **A gap in round 2's checks:** `session-adapters.effort.functional.test.ts` had failed since `2d92183b`, because its "oversize" line fitted the new limit. `git grep -l "session-agent.cjs"` lists every test on the shared fake CLI; all of them now pass.
- `git grep -n "sendGate" -- intake-server/src`: the coordinator, the runner and now the two adapters. The scripted driver waits only for its local MCP connection and sends nothing outside the process, so it needs none.
- Tried a chat and a Match hold landing while each CLI was held in admission: nothing is sent, no thread is recorded, and the next claim sends a fresh opening.
- The gate holds its locks while the opening is written. The CLI has just answered its admission, so it is reading, and a cancelled or expired turn kills it, which fails the write.

### 2026-12-23T16:14:14+11:00: PR-B review round 4 (Codex gpt-6.2-sol, on `7ac1d69f`)

2 blocking, 3 non-blocking, all fixed. The first run stopped early and said so; the same session was resumed to finish.

- **Blocking: a sent effort could go unrecorded.** Round 3's gated Codex order reported the effort after `onStarted`, so a failure to record the start lost it. The effort is now reported as soon as the opening is written.
- **Blocking: a mode refusal could hide the web address refusal.** In gaps mode a datasheet URL was refused as `validation_failed`. The address check now runs before the mode check.
- **Review events in the sequence test.** The operator now removes and restores photos between calls and beside a proposal. The oracle learned a rule it had not known: a removal makes the lot's sealed identity stale for good, Undo or not, so that lot publishes nothing more. No fault was found in the code.
- **A real Match change** replaces the bare revision bump: the operator checks both lots of a Research group again while its CLI starts.
- **`session/README.md`** gives both Codex orders.

**Impact and adversarial pass on the fixes.**

- `git grep -n "onEffortSent\|onStarted" -- intake-server/src`: Claude already reported the effort first; the ungated Codex order, which the VM guest uses, is unchanged.
- `git grep -n "publishedProposal\|publish(client" -- intake-server/src`: `propose` and `propose_images` are the only publishers. VM and scripted sessions return early from the address check, so their refusal order is unchanged.
- Rounds 3 and 4 each found a fault in the gated send. The rule they share: what a host turn records must match what its CLI was sent. The gated path now has a test for each order of refusal and failure: gate refused, start not recorded, opening changed, Match changed.
- Seeds 1 to 30 pass, and seed 3 fails when the server's hold is removed.

### 2026-12-23T16:46:24+11:00: PR-B review round 5 (Codex gpt-6.2-sol, on `b930845b`)

2 blocking, 6 non-blocking. The first run stopped early; the same session was resumed and opened every changed file.

- **Blocking, both in the gated send.** If the gate's commit failed after the opening was written, neither CLI's effort was recorded, nor the Codex thread. A failed effort report also lost the Codex thread.
- **The class, not the case.** Rounds 3, 4 and 5 each found a fault here, and round 4's per-case tests missed these two. The rule: once the opening is written, every report of it is made, whatever else fails; if it is not written, none is. Both adapters now send through one helper, `sendOpening`, which holds that rule. One table of tests fails every step of the send in turn on both providers; three of its cases fail on the old code.
- **Sequence oracle.** After a removal it allowed refusals the server can't give. It now follows `publish`'s order of checks.
- **Gaps regression.** It sealed a mode Match had not chosen. It now answers a real "Fill what's missing" question (`match.integration.test.ts`), and fails if the address check moves after the mode check.
- **VM limits.** The VM harness did not set `guest`, so it had tested the host's limits. It does now, and a new case shows the VM's smaller line limit still applies.
- **Lead fixture.** The scripted lead released its own photos as well as the tool server. In a host profile's place it no longer does.
- **`worker.md`** names the shared local decoder as well as the dispatcher.
- **Not fixed: #1234.** `read_inbox`'s description is wrong for a lot group. It predates this change and the VM profile shares it.

**Impact and adversarial pass on the fixes.**

- `git grep -n "sendGate" -- intake-server/src`: the VM coordinator is the one other sender. It has no such gap: its gate sends the turn to the guest, which starts the CLI only afterwards and is stopped if the gate fails.
- The first failure is still the one thrown, so a refused gate and a stopped attempt settle as before. An ungated Codex turn still records its thread before it writes.
- A report made after a failure cannot overwrite the turn's outcome: it runs inside the driver, and the runner settles the turn only once the driver has ended.
  Neither recorder checks that the worker still owns the turn. That was already so for every start and effort report.

### 2026-12-23T17:05:43+11:00: PR-B review round 6 (Codex gpt-6.2-sol, on `5c4762e1`)

0 blocking, 3 non-blocking, all in tests and all fixed. It opened every changed file.

- **Sequence oracle.** It still allowed `media_evidence_removed` for a removal beside a proposal. Both take the batch's lock, so the removal can't fall between the proposal's checks.
- **Cleanup order.** The release tests closed their server after the database had gone, and let held releases write then. The server and its writes now end first, and held ones are abandoned.
- **A comment** that listed the added profiles left out `native-agent/3`.

**Impact pass:** `git grep -n "steeredReleases" -- intake-server` gives the two release test files, both changed. No runtime code changed.

### 2026-12-23T17:26:20+11:00: tasks 2.8 and 2.9

`main` at `9de56a61` is merged. No migration has followed 0082 there, so no `/4` pack, guide or tool profile changed and the host texts stand; the parity test passes. #1138 would change the packs but is still an open draft. If it merges first, this check is due again.

The merge met BI-078's bridge split: the coordinator's own release hold is gone, and both routes use `tools/release-hold.ts`.

### 2026-12-23T17:32:39+11:00: PR-B review round 7 (Codex gpt-6.2-sol, on `d3486623`)

Nothing new blocking, 3 non-blocking, all fixed. It passed both merge resolutions.

- **Reported as blocking, already settled:** the output limits also apply to `native-agent/2`. Round 3 accepted that; the brief had left the exception out.
- **Two test cleanups:** the change landed during admission is now owned and joined like the turn beside it, and the new Match test closes its server before its database goes.
- **`session/README.md`** said Claude reports its start on a write. It does so on its init frame.

**Search for siblings:** `git diff 9de56a61 -- intake-server | grep "^+.*testCleanup"` finds no other server or task this change adds that ends after its fixture.

### 2026-12-23T17:54:00+11:00: PR-B review round 8 (Codex gpt-6.2-sol, on `6fc49557`)

0 blocking, 1 non-blocking, fixed: four session turns in tests this change added were not owned, so a stalled one could outlive its database.

**Search:** `git diff origin/main -- intake-server | grep "^+.*AbortController().signal"` lists those four and no others. The older tests with the same pattern are #726's.
Round 9, on that fix alone (`ab568535`), found the seven gated-send cases unowned too: they use a timeout signal, which the search missed. Fixed.

### 2026-12-23T18:21:20+11:00: The first full CI run fails the written-lines rule

On `ab568535` every test tier passed, but unit tests ran 28 of the 79 lines the change writes (35.4%). The behaviour was covered only by process and PostgreSQL tests.

**Moves, with no change in behaviour:**

- The opening's send and its reports go to `session/turn/opening.ts`, with the choice of which turns take the send gate.
- Both CLIs' output limits go to `session/turn/output-limits.ts`.
- `hostReleases` now follows a response itself, so `tools/server.ts` no longer keeps the views a reply carries.

**Checked for the move:** the response's `finish` listener is still attached before the hold, and a session that isn't a host stage session still attaches none. An ungated Codex turn still records its start before anything is sent.

### 2026-12-23T18:33:36+11:00: PR-B review round 10 (Codex gpt-6.2-sol, on `dc9826e6` and the merge `941b5ed5`)

0 blocking, 1 non-blocking, fixed: the new photo-release tests used replies the tools can't return. Each reply there now has the shape its tool sends and is checked against `SessionToolResult`. The review found no change in behaviour from the refactor.

### 2026-12-23T18:58:33+11:00: PR-B review round 11 (Codex gpt-6.2-sol, on `bd6e5e5d`)

0 blocking, 1 non-blocking, fixed: the same fixtures left out fields the tools always send, which the contract makes optional and so did not catch. They now carry `id`, `pages`, `source` and `crops`.

### 2026-12-23T19:08:41+11:00: Round 12 clean, then a merge of `main` at `e9e7f8e9`

Round 12 (Codex, on `b5485d7d`) found nothing. #1242 then rewrote the `propose` description, which conflicted. `stagePropose` now builds both texts from `main`'s wording: the web one is character for character `main`'s, and the host one leaves out both mentions of a web page. A unit test checks the host text names none.

### 2026-12-23T19:11:16+11:00: PR-B review round 13 (Codex gpt-6.2-sol, on the merge `5eb56a73`)

0 blocking, 1 non-blocking, filed as #1259: #1242's validator names `web_page` as an accepted kind to a host session that sends a malformed source. The next call is refused with the reason, and nothing wrong is stored. Fixing it means passing session rules through the shared validator, which is out of proportion here.

### 2026-12-23T21:33:17+11:00: `main` changed `/4`'s Examine pack (task 2.8 redone)

\#1138 merged with migrations 0083 to 0085. 0084 replaces `/4`'s Examine pack, which now asks for question material on each doubtful field.

- The host migration is `0086`. Its Examine pack is 0084's text with the one web search sentence removed, generated from that file rather than typed. Its digest in `stage-policy.service.ts` is new; the base, Research and Images texts and every guide are unchanged. `host-stage-texts.ts` needed no edit, and the parity test passes.
- **Development databases** that ran this branch's `0083_host_stage_profile` refuse to start on the migration mismatch. No merged code had it.
- **Readers of the profile:** #1138's new code reads the lead's sealed profile (`leadInputProfile`) and names no profile itself. Figures in an Examine record go through `deliveredPages`, so a host session may show only pages whose release is stored. The web address refusal reads `proposalCitations`, which every citation check uses.

**Adversarial pass.** Tried a host pack one sentence out of step with `/4` (parity test fails), the old digest (claim refuses it), a second web mention in the new text (the test's word check finds none), and a question figure of an unreleased page (refused by the shared check).

### 2026-12-23T22:23:18+11:00: Round 14 and `main` merged again

- **Round 14** (`c8eef8dc`) found nothing in PR-B. Its two findings are in #1138's code on `main`, filed as #1275 (a not-otherwise-specified question's figures are stored unchecked) and #1276 (an undetermined identity can be published without the observation set).
- **CI on `c8eef8dc`** passed after one rerun: #1138's random-sequence test drew no doubtful identity, which it counts as a failure (#1278).
- **`main` merged at `acbff414`** (#1273, #1277). Only the generated contract files conflicted; they were regenerated. Every other line of PR-B's patch is the same as in the reviewed commit, compared by diff, so round 14 still covers it.

## PR-C: derivation (task 4.0)

### 2026-12-23T19:03:14+11:00: VM runs, registers and fixtures

Read from `smoke.sh`, `check-journals.sh`, the keeper, `runner.Dockerfile`, `qualification.md` and `credentials.md`. No stop condition applies.

| Run                | Target                 | Relays now                                                   | After PR-C                                            | Journals                                   |
| ------------------ | ---------------------- | ------------------------------------------------------------ | ----------------------------------------------------- | ------------------------------------------ |
| O1, default mode   | `controlled-provider`  | One flagless general relay, one plain key relay per provider | The two key relays only                               | `sessions` 2 goes; one per key route stays |
| O2, `controlled`   | `controlled-lifecycle` | Two Claude subscription relays with tools                    | Unchanged; the first now starts in this branch only   | None: it exits before the check            |
| O3, scenario modes | Each mode's own        | Claude subscription with tools; `raw-output` also Codex      | Unchanged, plus `ask-resume` on `controlled-provider` | None                                       |
| L1 to L3           | `personal`             | Subscription relays                                          | Unchanged                                             | None                                       |

- **Launch check:** O1 loses its synthetic guests. Each key turn still starts `bench-turn-<run>` and its `-egress`, because the mode seeds key versions.
- **#478:** the guard records a launch when it is a tool turn or its route ends in `-key`. Once the general relay goes, that is every default-mode guest, so `run_guests` covers them all and PR-C can say `Fixes #478`.
- **Moved file `tests/agents/session-worker.functional.test.ts`** is named by `tests/placement.json`, `KEPT_ON_NODE_TEST`, `test:functional:mounted`, `smoke.sh` and `tooling/test-obligations/register.json` three times: the `session-worker-main.ts` entry point, and the second server test of flows 2 and 29 (counted from 0).
- **Fixture owners:** `e2e-server.ts` belongs to `pnpm db:intake e2e` (`e2e/playwright.config.ts`), `media-browser.ts` to `run-media-pg.cjs '' browser`, `manual-browser.ts` to `preview:manual` and `part-attachment-browser.ts` to `preview:attachments`.

### 2026-12-23T19:03:14+11:00: The refusal alone

`processingConfig` refuses `bridge`, and `main.ts` calls it before opening a database. Nothing else changed.

- `pnpm typecheck`, `pnpm test:tooling` and the policy tests pass, as do all 27 integration files the search finds.
- One unit test fails because of it: `tests/agents/stage-profile-admission.test.ts` seals `/6` through the environment. It moves to a config object, as design D6 keeps for tests.
- Four frontend component tests and one `blob-store` test failed under load. All pass alone.
- **Departure:** the functional files the search finds were not run. Mitch's rule is that functional tests run in CI only, so CI's functional jobs give their result. By reading, those that set `bridge` in a child's environment are `session-worker`, `stage-briefs`, `stage-replacement` and the callers of `manual-process.ts`.

### 2026-12-23T19:16:12+11:00: The ask-resume mode (tasks 4.1 and 4.2), written and not yet run

The test, its registers, the `ask-resume` smoke mode and the fake's additions are written. Neither has run on a VM, so neither task is ticked and no removal has started.

- **What the fake needed:** `ask-steps` read its subject from the opening's JSON, which a stage brief does not carry, so the test gives `settings.subjectId`. It acknowledged by `after_seq` alone, which a lot group ignores, so it now returns the `read_token` its last read gave. `crash` needed nothing.
- **Steering:** the test gives the turn no message to deliver, so no steer is ever sent and the fake needs no steer refusal. Only `read_inbox` can bring the answer.
- **A crash on the VM reads `failed`, not `interrupted`:** the guest reports `agent_turn_failed`, while a host turn reports `agent_process_failed`, which the runner treats as resumable. The test expects `failed`, as design D6 does.
- **The refusal's code:** `main.ts` printed the general `web_startup_refused` for it. It now prints `unsupported_synthetic_route`; its entry-point test belongs to task 4.3.

**Adversarial pass.** An answer delivered by a steer would pass without `read_inbox`: no delivery is offered. A second conversation would pass if only the final state were read: the test compares the provider session before and after, and the ID the CLI resumed. An unacknowledged answer would pass on the CLI's word: the group's pending count is read from the database, before and after. A CLI that never started would also end `failed`: the test requires its first tool call to have succeeded.

### 2026-12-23T21:43:12+11:00: `ask-resume` passes on a real VM

Both cases pass on a dedicated VM with the `controlled-provider` runner built from this branch. The guard's launch check passes too. Tasks 4.1 and 4.2 are done, so the removal may start.

- **First run:** the turn asked and its question was stored, then the answer never waited for the session. The fake's question covers `identity`, and an answer about the identity makes Examine's record stale, so the lot waits for a new one (`fieldsSuperseded`, `memberBlock`). That is the documented behaviour. The test's question now covers `quantity` only, through `settings.fields`.
- **Departure from D6:** the plan had the fake refuse a steer. The test offers no delivery during a turn instead, so none is sent.

### 2026-12-23T22:31:09+11:00: The synthetic bridge removed (tasks 4.3 to 4.5)

**RED.** Tooling: 6 failures, 181 passes (sign-in with the route set, a relay with no route flag, the keeper's selector and route refusals, the children's route, the local-only route, scripted VM agents). Intake unit: 6 failures, 18 passes (`catalogRoute`, a lane bound to `none`, two offer cases, a synthetic manifest reaching the guest (#506), a turn policy without a provider). The cases that refuse the route from an env file or the shell already passed.

**GREEN.** Typecheck, lint and test obligations pass, with 2,689 intake unit tests, the catalogue integration file and the tooling tests. `lint:tests` still reports that `session-worker.functional.test.ts` is on no VM run, which its move in task 4.6 closes. The new functional files run in CI only; the commands they start were run by hand and refuse with the codes the tests expect.

- **Fallback taken for `manual-process.ts`.** On `/7`, a lot whose stock is added to a Part cannot be prepared until its photos are confirmed (`stock_image_required`, `part_image_required`). Nearly every caller prepares such a lot, so design D6's fallback applies: `tests/fixtures/web-bridge.ts` starts the app from a config object that seals `/6`. `main.ts` exports `startWeb` for it and starts itself only when it is the process's entry. The environment still cannot choose the route, in that entry either. `stage-replacement.functional`'s local case runs `main.ts` itself (`stageInputs`). There is no settled-Match wait, since no caller prepares a `/7` lot.
- **Checked by hand:** two rounds of prepare, approve and apply on the plain and the records deployments, and the attachment preview's setup, all on a free port. `preview:manual` and `preview:attachments` themselves were not run: another process held port 4330. CI runs the end-to-end journeys.
- **An old synthetic command after an upgrade.** `confirmReaped` answers "not confirmed" for a manifest no guest runs. It does not throw, so the worker stops with `agent_reap_confirmation_required`, as design D6's upgrade note says.
- **The keeper's old runs.** Recovery and removal go by run ID and never check the route against `ROUTES`, so a run journaled on route `none` by an older keeper is still removed.
- **The worker's refusal code.** The worker reported the route as `session_agent_startup_refused`. It now prints `unsupported_synthetic_route`, as the web process does.
- **#478 closes.** The smoke guard records every key and tool launch. The synthetic guest was the only one outside it.
- **Seen, not caused here:** `dev-tailnet.test.cjs` hung once under a loaded `pnpm test:tooling` and was killed at 300 s. Alone it passes in 2 s.

**Adversarial pass.** A web process started some other way than by its own path would not start at all, with `import.meta.main` false: the launcher, the image, the compose file and every test start it by path, and `git grep` finds no import of it but the new fixture. A relay with an empty key provider still fails, on the provider check. An offer for the retired route is closed with nothing written back. A worker given a pairing with scripted agents, or a VM profile without one, refuses before it opens a database.

### 2026-12-23T22:55:22+11:00: `main` merged with PR-B, and tasks 4.6 to 4.8

PR-B merged as `4f86918a`. The merge kept its host profile and this branch's single-argument `catalogRoute`.

- **The session worker test** is now `src/agents/session/session-worker-main.functional.test.ts` on Vitest, without the pairing branch and the paired synthetic case. Its registers followed: `placement.json`, `KEPT_ON_NODE_TEST`, `test:functional:mounted` and three references in `register.json`. Three tooling tests counted the mounted files or named this one; `pnpm test:tooling` found them.
- **VM runs**, on a dedicated VM with images built from `4cf5348e`. All pass: the default mode (O1), `controlled` (O2) and the scenario modes `ask-resume`, `gate-cancel`, `admission`, `raw-output`, `capacity` (which reported 3) and `greeting-cancel` (O3). The guard's launch check passes in each.
- **#1275, #1276 and #1278**, found while reviewing PR-B, have their `TODO` markers.

**Search (task 4.7).** The 4.0 search plus `git grep -n "'none'\|none:plain\|bridge" -- tooling/deployment intake-server/src/agents/shared-vm`:

| Match                                                                                                                                                                        | Disposition                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `config.ts`, `tooling/dev/settings.cjs`, `environment.cjs`, `stack.cjs`, `dev.cjs`                                                                                           | Kept: the setting is read so that `bridge` is refused, and children get `local`           |
| `ProcessingConfig.syntheticRoute`, the claim's `bridge` wait, `stage-policy.service.ts`, `tests/fixtures/web-bridge.ts`, `tests/support/{manual,processing,lot-pipeline}.ts` | Test-only until BI-011, marked `TODO(BI-011)` at the type, the wait and the entry         |
| `catalogRoute`, `vmBridgeConfiguration`                                                                                                                                      | Kept for provider profiles; the scripted profile has no list route and no pairing         |
| `syntheticTurn`                                                                                                                                                              | Kept: the host's scripted driver, which tests also drive                                  |
| `'none'` in `lane-binding.ts`, `container-specs.mjs`                                                                                                                         | Unrelated: a guest with no credential version                                             |
| `'none'` in `lane-binding.test.ts`, `lane-offers.test.ts`, `coordinator.turn-capacity.functional.test.ts`                                                                    | Kept: the retired form is refused                                                         |
| `'none'` in `shared-vm-lane-sequence.functional.test.ts`                                                                                                                     | Unrelated: "no event"                                                                     |
| `bridge` in `shared-vm/` and `tooling/deployment/`                                                                                                                           | Unrelated: the session bridge between coordinator and guest, its directory and its relays |

**Scope and bar for PR-C's review.** In scope: scripted sessions run on the host only, every way to ask for the retired route is refused, and provider routes behave as before in the relay, keeper, coordinator, guest and smoke script. Blocking: a defect an operator or a session can reach in normal use, or a change to how a provider route behaves. Not in scope: retiring the `/6` profiles or moving the launcher's defaults (PR-D), and removing `/6` (BI-011).

**Adversarial pass.** Dropping the pairing branch could have lost the only paired start of the worker: the VM modes start the production worker paired, and `shared-vm-policy.functional` covers its refusals. `hostAgentProfile` could send a scripted profile to the host reader: the admission test checks every profile. The moved test could have kept a path relative to its old folder: each path was resolved, and the file typechecks. CI runs its cases.

### 2026-12-23T23:06:26+11:00: Guest routes in their own module

The written-lines rule found that unit tests ran 8 of the 39 lines this change writes. Most of the rest were in the coordinator, which only functional tests start.

- `shared-vm/guest-route.ts` now holds which guest a manifest needs, a route's key and whether an earlier command can be asked about. It has unit tests. The coordinator keeps its earlier function signatures, so its diff is almost only removals.
- `guestRoute` throws `runner_profile_refused` for a manifest no guest runs, so no caller can carry on without a route. `reapCommand` is the one place that expects it, and answers "not confirmed".
- New unit cases run a provider turn through the guest and check which catalogue readers each profile gets.

**Adversarial pass.** `reapCommand` returns the recorded command with its keys in the same order, since the guest compares the command's digest. `routeKey` of a connection that has greeted without a provider matches no route, and only greeted turn connections are looked up. `git grep -n "guestRoute\|routeKey" -- intake-server/src` shows the coordinator as the only caller; `lane-offers.ts` builds the same keys from an offer's route and kind.

### 2026-12-23T23:16:17+11:00: PR-C review round 1 (Codex gpt-6.2-sol, on `b8e7f987`)

0 blocking, 4 non-blocking, all fixed.

- `docs/development-vm.md` now says to rerun `pnpm vm:setup` after an update and how to upgrade from scripted turns in the VM. The wipe comes before the update, since the updated command refuses the old settings.
- `tasks.md` said the process fixture runs `/7` and that functional files and previews ran locally. It now matches this file.
- Four descriptions still named retired behaviour: the provider proxy's comment, `.env.example`'s credential tunnel, the smoke cleanup's container names, and which refusal scripted agents in the VM get.
- Two session worker cases left their temporary directories behind. They were like that before the move.

**Impact and adversarial pass.** The directories are registered before the worker, so the worker is stopped before its files go. `git grep -n -i "synthetic guest\|credential tunnel\|general relay"` outside `openspec/` finds only a test name that says there is no tunnel.

### 2026-12-23T23:38:00+11:00: PR-C review round 2 (Codex gpt-6.2-sol, on `d6bf1465`)

0 blocking, 4 non-blocking, all fixed. It also confirmed the round 1 fixes.

- The new upgrade text offered a wipe without saying that it deletes every development batch. It now says so, links to the full steps and puts the dry run first.
- The relay kept a check for a tool worker without a provider, which its first check now makes unreachable. Removed.
- `qualification.md` left `INTAKE_VM_API_KEY_PROVIDER` out of the variables to clear, and told the reader to restore a management tunnel that no longer exists.
- The relay's refusal test read its error output on `exit`, which can come before the last of it, and left a timer running. It waits for `close` with a bound.

**VM runs on `d6bf1465`.** The seven named modes pass. The default mode failed once: the Codex key turn's guest did not connect within 15 s, on a host with a load average near 20. It then passed five times out of five at similar load. The coordinator's wait and the guest's start are as on `main`. The cause is not confirmed; filed as #1293.

**Impact and adversarial pass.** `git grep -n "tool_worker_requires_selected_provider"` finds no reader of the removed code. Each relay test still passes, so no provider flag depended on it.

### 2026-12-23T23:45:13+11:00: PR-C review round 3 (Codex gpt-6.2-sol, on `54d6bcc8`)

0 blocking, 4 non-blocking, all in tests and all fixed. Three predate this change.

- **The VM smoke dropped the mounted credential.** Its wrapper passed `recordChild` the command only, so no scenario mode recorded which credential a turn ran on. It passes both now, and `ask-resume` checks that both turns recorded the same version.
- **The replacement test could not tell which entry the fixture ran**, because a replacement follows its lead's version. It now also starts Research on a batch without a lead: `/6` accepts it and `/7` answers `match_waiting`.
- **The concurrency test** could release a session before its directory existed. It waits for the directory.
- The fake keeper's description still named the `none` route.

**Impact and adversarial pass.** `git grep -n "recordChild" -- intake-server/tests intake-server/src`: the smoke world is the only wrapper around the real recorder; the others are stand-ins. The new replacement check was run by hand on both routes, and `ask-resume` on the VM.

### 2026-12-23T23:59:05+11:00: PR-C review round 4 (Codex gpt-6.2-sol, on `e7425b92`)

0 blocking, 1 non-blocking, fixed. The new credential check compared the two turns with each other, so two missing versions would have passed. It now compares both with the default that `seed-versions.sh` wrote.

All six scenario modes pass on the VM with the credential recorded.

### 2026-12-24T00:02:43+11:00: PR-C review round 5 (Claude Opus 5.6 subagent, on `1cd72bd4`)

Mitch asked for Claude Opus 5.6 subagents in place of Codex from this round. 0 blocking, 2 non-blocking, both documentation and both fixed.

- `diagnostics.md` still described what a synthetic guest turn sends.
- The round 1 correction missed two places in `tasks.md` and one in `proposal.md` that still put the process fixture on `/7`. `git grep -n "manual-process"` over the change found two more in `design.md`.

It also noted that qualification row O3 has never listed `raw-output`, which has its own smoke mode. Added.

### 2026-12-24T00:05:09+11:00: PR-C review round 6 (Claude Opus 5.6 subagent, on `ddefa510`)

0 blocking, 3 non-blocking, all documentation and all fixed. This round also checked the whole change against every guideline file and found nothing there.

- Qualification row O3 did not say which tool worker `raw-output` runs. It is the production one.
- `test-infrastructure.md` lists the VM smoke tests that skip without their mode. It lacked `ask-resume`, and `raw-output-vm` from before this change.
- D6 described the fallback for the process fixture without saying it was taken.

### 2026-12-24T00:06:23+11:00: PR-C review round 7 (Claude Opus 5.6 subagent, on `f9329e4a`)

0 blocking, 1 non-blocking, fixed. The design's state table left `tests/fixtures/web-bridge.ts` out of what sets the `bridge` value.

As three rounds found lines of this kind, every mention of the fixtures, the entry module and the test-only value was searched in this change and in BI-011's plan. Three more lists of what BI-011 removes lacked the entry module: one in this design and two in BI-011's. All name it now.

### 2026-12-24T00:07:28+11:00: PR-C review round 8 (Claude Opus 5.6 subagent, on `c020a32a`)

0 blocking, 2 non-blocking, both plan text. One of the three lists above had been missed and is fixed. The other was that the commit padded every table in BI-011's design. The commit hook does that whenever the file is edited, so it stays.

### 2026-12-24T00:31:37+11:00: PR-C's first full CI run (on `db4e93e0`)

Every test tier passes, the functional and PostgreSQL ones for the first time. The closing-reference check failed: it searches the whole tree for the marker of an issue the PR closes, and three plan texts still spelled out the one for #478. The marker in the code was already gone. The three now say "TODO" in words.

## PR-D: derivation (task 5.0)

### 2026-12-24T01:04:29+11:00: VM runs, relays and fixtures

Read from `smoke.sh`, `check-journals.sh`, the keeper, `runner.Dockerfile`, the fake CLI, `qualification.md` and `credentials.md`. No stop condition applies.

| Run                | Target                 | Relays now                                | After PR-D                           | Containers expected                                                    | Journals                                                                |
| ------------------ | ---------------------- | ----------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| O1, default mode   | `controlled-provider`  | One plain key relay per provider          | The same two, with tools             | Worker, supervisor and egress per turn; was one plain guest and egress | One in each of `claude-key-peer-sessions` and `codex-key-peer-sessions` |
| O2, `controlled`   | `controlled-lifecycle` | Two Claude subscription relays with tools | Unchanged                            | Unchanged                                                              | None: it exits before the check                                         |
| O3, scenario modes | Each mode's own        | Subscription relays with tools            | Unchanged                            | Unchanged                                                              | None                                                                    |
| L1                 | `personal`             | One plain subscription relay              | One subscription relay with tools    | Worker, supervisor and egress; was one plain guest                     | None                                                                    |
| L2, L3             | `personal`             | Already with tools, and `pnpm dev`'s      | L2 unchanged; L3's always have tools | Unchanged                                                              | None                                                                    |

- **Journals:** only the supervisor journals a turn (`guest-turn.ts`), so a key tool turn's record is in its `peer` directory. The `worker` directory holds the CLI's own files.
- **No plain lane is left** in a documented run, so nothing rests on how the fake behaves there.
- **Baked default:** `toolProfile` changes what the fake reports as built-in tools and config, and its `resume-only` tool call. The O3 modes that run it set `guest-tools` or `toolProfile` already, so the default changes nothing for them.
- **`browser-seccomp.json`:** installed for every mode now, since every mode has tool workers.
- **Fixture owners:** `shared-vm.functional` belongs to `smoke.sh` and row L1; `session-worker-main.functional` to the functional tier.

### 2026-12-24T01:04:29+11:00: The refusals alone

The launcher table, the retired switch and `processingConfig` changed first, with nothing else.

- `pnpm typecheck` passes.
- `pnpm test:tooling` fails eight tests in `dev-settings`, `dev-vm` and `dev-vm-setup`. Each asserts the retired switch or profile. They move to the new table; the test of every switch combination goes, because the table now covers them all.
- `config.test.ts` and `stage-profile-admission.test.ts` select the retired profiles through the environment. The first now expects a refusal. The second uses a config object, as PR-C did for the bridge.
- The twelve integration files the search finds pass. One test of 159 timed out while other work loaded the machine, and its file passes alone. The first `pnpm test` stopped at frontend timeouts under the same load; the suites were then run apart, and the results are on the PR.
- **Departure:** the functional files the search finds were not run here, by Mitch's rule. CI runs them. By reading, only `session-worker-main` and `shared-vm` start a process on a retired profile.

### 2026-12-24T01:15:00+11:00: The cutover (tasks 5.1 to 5.5)

- **RED:** against the old sources, the new and changed launcher tests fail ten times and `config.test.ts` once. All pass with the change. The entry-point tests are functional, so CI runs them.
- **The refusal's code:** neither entry point printed `unsupported_processing_profile`; both gave their general code. Both now print it, as PR-C did for the route.
- **Sealing:** `config.test.ts` checks that every selectable profile seals `/7`, in place of the planned integration test. `configuredInputVersion` alone decides it, and the host-stage and VM tests already seal real batches.
- **Flow tests:** both use `formedLotBatch`, which gained a host profile and a way to start one lot's Research without claiming it. `shared-vm.functional` starts it inside `beforeClaim`, so the worker's own claim forms the session.
- **The slot test queues its four sessions before the worker starts.** The worker's claim seals no lot while every slot is taken, so a fourth lot started later would wait unclaimed, not queued.
- **`plan.tools` is gone** from the launcher's VM plan. `vm-setup.cjs` read it to skip the browser policy, and now always checks the policy.

**Callers checked (task 5.5).** Search: `git grep -nE "configuredInputVersion|batchInputVersion|processingConfig\(|resolveProcessing|refuseRetiredSettings|resolveVmSetup"`.

- `processingConfig`: `main.ts` and `session-worker-main.ts` only. Both call it before opening a database.
- `configuredInputVersion` and `batchInputVersion`: every caller is unchanged. They return `/7` under each selectable profile unless a batch's lead sealed `/6`, which the wipe removes (design D8).
- `isSessionProfile`: `capability.service.ts` keeps it, so a stored session on a retired profile still decodes.
- `resolveProcessing`, `refuseRetiredSettings`: `resolveDevelopmentSettings` and, for the refusal, `resolveVmSetup`. So `pnpm dev`, `vm:setup`, `codex:login` and `dev:wipe-batches` all refuse the switch.

**Remaining mentions (task 5.4).** `git grep -nE "native-agent/2|shared-vm-agent/1\b|INTAKE_VM_AGENT_TOOLS"` outside tests, migrations, `/6` contracts and plans finds the refusal itself (`settings.cjs`, `environment.cjs`, `docs/development.md`) and the policy code left for BI-011 (`session-policy.ts`, `session-input.ts`).

**Adversarial pass.**

- **An empty switch** (`INTAKE_VM_AGENT_TOOLS=`) counts as unset, like every retired name.
- **The shell sets `INTAKE_VM_BUILTIN_TOOLS=0`:** the launcher's value wins, and a test covers it.
- **An unmanaged VM with a relay started without tools:** it offers a plain lane that no profile asks for, so turns fail with `agent_vm_unavailable`. Every documented relay command carries the flag (round 2 found three that did not).
- **A lead already sealed `/6`:** its successors still ask for `/6` and are refused. The wipe removes it (design D8).
- **The flow test passing on the wrong session:** it reads the session through the started job's current attempt, and checks its profile and input version.
- **The slot test missing the queue:** all four sessions exist before the worker does, so only the worker's slot claim decides which wait.
- **O1 passing under another sandbox:** the smoke guard's test requires the seccomp file to be installed in the default mode.

### 2026-12-24T01:30:53+11:00: Review round 1 (Opus 5.6, on `df5a204e`)

One blocking finding, two others.

- **Fixed:** `pnpm vm:setup` printed only `retired_development_setting`, without the setting's name. `failureLine` now prints a settings refusal as the other commands do, which also names a malformed `INTAKE_VM_*` value.
- **Fixed:** `worker.md` still offered the plain VM route.
- **Open until row O1 runs:** the default smoke's turns now carry tools, so they wait 45 s for a guest, not the 15 s in #1293. O1's result decides whether this PR closes it.

**Impact and adversarial pass.** `failureLine` has two callers. `dev.cjs` handles a settings refusal before it calls it, so its output is unchanged. `settings.cjs` loads no launcher module, so the new import makes no cycle. A refusal never prints a value: `settingsRefusalLines` writes names and hints only.

### 2026-12-24T01:34:42+11:00: Review round 2 (Opus 5.6, on `bee04e40`)

One blocking finding, two others. No code defect.

- **Fixed:** both subscription relay commands in `credentials.md`, and the relay sentence in `dispatch.md`, left out `INTAKE_VM_BUILTIN_TOOLS=1`. A relay started that way fails every turn. The first search looked for retired names, which these commands never mentioned.
- **Fixed:** the first section of `dispatch.md` selected `/4` without naming `INTAKE_AGENT_PROTECTED_ORIGINS`, which the coordinator needs to start.
- **Corrected with round 4:** the PR text named round 1's commit and said no round had run.

**Impact and adversarial pass.** Searched every Markdown file, script, compose file and env example outside `openspec/` for `relay.mjs` and the three route flags. Each command that starts a relay now sets the tool flag, or runs under a script that exports it (`smoke.sh`, `live-tools.sh`). `personal-codex.sh` sets a route flag on a management container, not a relay.

### 2026-12-24T01:45:16+11:00: Review round 3 (Opus 5.6, on `75878a87`) and the VM runs

0 blocking, 1 non-blocking. No code defect.

- **Fixed:** both subscription sections of `credentials.md` start a tool relay but did not say to install the browser policy and guest memory first. They also said the long-lived egress service carries inference. Each turn has its own sidecar; that service carries credential checks and model lists.

**VM runs on `bee04e40`'s code**, on a dedicated VM with no provider services. The default mode (O1) passes six times out of six, with the host's load average between 14 and 22. `controlled` (O2) and `greeting-cancel` pass. The guard found a record for every guest that started. The commits since change only Markdown and one comment.

**#1293 is closed by this change.** Every selectable VM profile now runs tool turns, which wait 45 s for a guest. The 15 s wait serves only the plain lane, which only tests use. The original cause was never confirmed. The keeper still allows a tool worker only 15 s to open its socket (`WORKER_SOCKET_WAIT_MS`), so a much slower VM can still fail a launch, with `worker_socket_missing`.

**Impact and adversarial pass.** Read the mounts in `container-specs.mjs`: a tool turn mounts its own egress directory, never the long-lived one. `personal-claude.sh` mounts the long-lived one into the management and catalogue containers. No reader depends on the removed comment.

### 2026-12-24T01:50:40+11:00: Review round 4 (Opus 5.6, on `1f5e1c1b`, the commits since round 3)

0 blocking, 4 non-blocking. No code defect.

- **Fixed:** `credentials.md` named only `codex-state` as holding Codex credentials. Turns read them from `codex-versions`, so a backup could have included them. Older text, corrected here because this change edits the paragraph.
- **Fixed:** the #1293 entry above now names the keeper's own 15 s wait.
- **Fixed:** the PR text records the rounds and VM runs.
- **CI's known-issue check** failed on markers that `main` has since removed, and on two new issues without a Priority. Merged `main` again. The two issues are not from this change.

**Impact and adversarial pass.** Checked each directory against `personal-codex.sh`'s mounts and the version mounts in `container-specs.mjs`.

### 2026-12-24T01:54:54+11:00: Review round 5 (Opus 5.6, on `59663926`, the commits since round 4)

0 blocking, 1 non-blocking. No conflict with BI-011's #1291, which `main` brought in.

- **Fixed:** round 4's correction gave `codex-state` a role it does not have. That pass had read the mounts, not what the service writes there. A sign-in in progress is in `codex-versions`; `codex-state` holds only a home from an older release or a rollback.

**Impact and adversarial pass.** Read `credential-versions.ts` (`reserve`), `credential-process.ts`, `credential-start.ts`, `credential-import.ts` and `credential-rollback.ts` for every write to the three directories.

### 2026-12-24T02:44:38+11:00: CI on `dafe0f20`, and the slot test's directory

Review round 6 (Opus 5.6, on `dafe0f20`) found nothing. CI then failed one functional test, the four-session slot test, and passed the rest.

- **Cause:** the rewritten test released a session through a directory named for its lineage. That is the VM's layout. On the host the worker names it for the attempt's job (`session-runner.service.ts`, `privateDirectory`), so the test waited for a directory that never came. The queue part had already passed: three running, one queued.
- **Fixed:** the test uses the job, as `host-stage-sessions.functional.test.ts` does. No product change.

**Impact and adversarial pass.** `git grep` for every test that builds a path under `sessions`: the other host tests use the job and the VM tests use the lineage. After `release` the fixture's `hold` mode goes on as `normal`, which the host stage test already runs to the end.

### 2026-12-24T07:35:28+11:00: PR-Z, sync and archive (task 6)

PR-D merged as `de062065` (#1308). The four-session slot test passed on its second CI run, on `ea0d3066`.

- **BI-040 had synced**, so its "Host profile API key" scenario is renamed to `native-agent/3` here, in a new `app-settings` delta (design "Spec ordering").
- **BI-032 has not synced.** Its delta still holds the scenario "No relay for a route without tools or a subscription", which names a scripted session's VM route. Its owner drops it before syncing; its sync task and notes now say so.
- **`provider-runtime`'s "No default saved"** and the plain provider route's scenarios still name retired profiles. BI-011 removes them.
- **Edited by hand after the sync**, as a delta cannot: `processing-coordination`'s Purpose, and the `development-launcher` scenario "Relays without tools", now "Relays always carry tools".
- **The overlap check** reports no conflict. It warns that other active changes also change `processing-agent-sessions`, `processing-stage-pipeline` and `shared-vm-execution`. This change is complete and they are not, so it syncs first.

**Impact and adversarial pass.** A sync replaces whole requirements, so 13 of the 14 modified ones were compared on `main` now and when this plan merged. The 14th, in `app-settings`, was copied from `main` for this PR. One had changed ("Session tool boundary", #1311), and that change had updated this delta too, so nothing is lost. Links into this folder from five files in four active plans now point at the archive.

### 2026-12-24T07:40:02+11:00: PR-Z review round 1 (Opus 5.6, on `dd242684`)

0 blocking, 4 non-blocking, all in plans and records, all fixed.

- BI-032's sync task and notes, and BI-034's notes, did not say what this change's retirement asks of them. BI-011's design still counted on this change's task 6.4 removing BI-032's scenario.
- BI-011's README described this change as undelivered.
- Two counts above were wrong, and `tasks.md` did not list the `app-settings` delta.

**Impact and adversarial pass.** `git grep -n -i "bi-077"` over the active changes, with every match read for a condition this archive settles.

### 2026-12-24T07:42:38+11:00: PR-Z review round 2 (Opus 5.6, on `26028d72`)

0 blocking, 3 non-blocking, all fixed: BI-011's README named one of the two profiles that refuse a `/6` successor, its design still counted three holders of the VM connection wait, and the PR body's link count was out of date.

**Impact and adversarial pass.** Both sentences were checked against `stageOnlyProfile` and the active deltas; nothing else counts those holders.

## Open items

- **#1275** (Medium): question figures on an Examine NOS signal are stored unchecked. In #1138's code.
- **#1276** (Medium): an undetermined identity can be published without the lot's observation set. In #1138's code.
- **#1278** (Medium): `field-outcomes-sequence` fails when its random sequences publish no doubtful identity.
- **#1259** (Medium): a malformed source from a host session is told `web_page` is an accepted kind.
- **#1234** (Medium): `read_inbox`'s description is wrong for a lot group.
- **#1176** (Medium): `synthetic-lead.resume.test.ts` failed once with `ENOENT` in code this change does not touch; cause unknown.
- **#1171** (Low): the formed-batch fixture's Match results for weak-key lots.
- **Live host run** (task 5.8) was not run. It needs Mitch's authorisation for provider use.
- **Other changes' plans** (BI-032's delta, BI-034's corpus, BI-011 PR-F) follow the retired bridge (design "Effect on other changes"). Each plan now says so; the edits to their own deltas are their owners'. BI-079 and BI-031 task 9 already carry theirs. BI-011's owner has been told to refuse every plain lane and remove the test-only `bridge` value.
