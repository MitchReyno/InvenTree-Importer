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
- **Each PR alone.** PR-A is additive; the generated types also reach the frontend, so its typecheck was added to PR-A. PR-B makes `native-agent/3` selectable only by `INTAKE_PROCESSING_PROFILE`; `hostAgentProfile` keeps `native-agent/2` working. PR-C needs no guest protocol change: the synthetic guest already reads `delivered` from `structuredContent` (`synthetic-turn.ts`, `handlers.service.ts`), so an older guest image still runs bridge `/7` and only lacks the #506 refusal. PR-D only refuses retired IDs and switches the launcher.
- **Release hold, every event order.** Abort, lost connection, retry, parallel request, slow or failed commit, worker restart: design "Release and route checks by event order". Found: the coordinator holds only its latest release (`releaseCommit` is overwritten), and the host design had copied that; two fetches finishing together could leave the first unheld. The host hold now waits for every pending release of the attempt. The bridge path is sequential, so one pending release suffices there.
- **Route check.** Route changed between seal and claim (waits; dev only, wiped), replacement sealed after a change (mixed routes, each claimed by its own worker), `local` manifest at the guest (refused). No gap found.
- **Pack parity, either order.** If a `/4` pack migration lands first, task 2.1 copies it and task 2.8 re-checks before merge; if this lands first, the parity test's message names the obligation (task 2.2).
- **Agreement.** Proposal, design, tasks, notes, README and `.openspec.yaml` now record the decisions above. No "assumption" or open question is left.

## Open items

- **`processing-coordination` Purpose** names the four profiles; PR-Z edits it by hand at sync (design "Spec ordering").
- **Live host run** (task 5.8) needs Mitch's authorisation for provider use.
