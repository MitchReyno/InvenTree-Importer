# Change proposal

## Problem and intended outcome

Bench Intake runs Processing in two ways. Agent sessions are the one in use. The older one-shot pipeline (one result per command, on the `bench-research` queue) is still built, tested and selectable with `INTAKE_USE_AGENT_SESSIONS=false`, although no instance depends on it. It costs a second worker, a second set of contracts and envelope checks, about 92 test cases and roughly 20 further test files that run on it only because the shared test fixture defaults to a one-shot profile.

Two smaller sets of code have the same standing. Several read paths exist only for stored shapes nothing writes any more. The `shared-vm-agent/3` cutover drain moves an instance from `/3` to `/4`, and no instance is on `/3`.

No instance holds data that must be kept, and [database contents](../../../../AGENTS.md#database-contents) need not stay readable until real batches exist. This change removes all three sets, so the server, the launcher, the contracts and the tests describe one way of processing.

Requested: remove the one-shot pipeline, the leftovers nothing writes, and the `/3` drain (groups 1 to 3 of the candidate list). The change was renamed from `remove-one-shot-processing` when its scope grew.

## Change identity and linked items

- Canonical change name: `bi-069-remove-retired-processing-paths` (used in the directory, all delivering branches and every commit/PR subject).
- Linked BI items: [BI-069](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md). It takes over the three leftovers that [BI-011](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md) (`bi-011-remove-unused-legacy-code`) listed from BI-040. BI-011 stays open for the rest of the sweep.

## Current behavior and evidence

Line numbers are from `main` at `6fa8e251e`, checked 2026-12-18.

One-shot pipeline:

- `tooling/dev/settings.cjs:180-208` reads `INTAKE_USE_AGENT_SESSIONS` and selects `synthetic-research/2` or `native-agent/1` when it is false. It is the only reader that selects a profile from it; `tooling/dev/environment.cjs:24` passes it through.
- The server accepts one-shot profile IDs for `INTAKE_PROCESSING_PROFILE` (`intake-server/src/config.ts:148-157`); its default when the variable is unset is `synthetic-session/1`. Separately, services given a configuration object with no profile fall back to `synthetic-research/2` (`processing/attempts/attempts.service.ts:83`, `processing/jobs/job-queue.service.ts:65`); task 3 removes those fallbacks.
- `POST /processing` serves both modes in one function (`processing/jobs/jobs.service.ts:60-160`). Only the one-shot branch chains attempts through dependencies (`dependencies = sessions ? [] : [attemptId]`) and accepts the `reading` and `identifying` stages.
- Runner envelopes, the lane holder and predecessor lineage have one-shot callers only: `processing/messages.service.ts` holds every `runner_*` error, and `updateLaneAttempt` (`processing/lanes.repository.ts:76`) is called only from `processing/runner.service.ts:131`.
- The research broker (`intake-server/src/research/`) serves only `restricted-research-stub/1`, a `fixture_only` profile.
- `contracts/src/processing.ts` keeps inputs `/1` to `/5`, commands `/1` to `/4`, runner envelopes `/1` to `/4` and proposals `/1` to `/4`. Kept versions are built on removed ones: input `/6` takes fields from `/2`, proposal `/5` spreads `/4`, command `/5` is built on `/2`, and `contracts/src/stage-input.ts` takes fields from input `/2`.
- `intake-server/tests/support/processing.ts:40,175` gives `processingFixture()` a one-shot default, and `tests/support/manual-process.ts:46` pins `synthetic-research/2` for the e2e server.

Leftovers nothing writes:

- Session questions without a version and answer `/1` (`processing/retained.service.ts:174`, `brief/brief.service.ts:227`, `processing/read.service.ts:716`, `contracts/src/questions.ts:8-65`, `frontend/src/components/processing/questions/SingleAnswerForm.tsx`).
- Fallbacks for `/7` Research and Images inputs sealed without `match` (`agents/tools/stage-outputs.ts:166`) and session inputs sealed without `web` (`agents/session/session-runner.service.ts:647`).
- The synthetic lead's checkpoint upgrade (`synthetic-lead-state.ts:352-405`) and the history cursor's nil-UUID form (`agents/tools/history.service.ts:322-333`).
- The three BI-040 leftovers in `openspec/changes/bi-011-remove-unused-legacy-code/README.md`, each rechecked as still unused.
- Unused exports and a handful of frontend and launcher fallbacks, listed in `tasks.md`.

Cutover drain:

- `agents/vm-drain.service.ts`, `vm-drain.repository.ts` and `drain-build.ts`, with fence checks in about ten session services, `INTAKE_VM_AGENT_DRAIN` in the launcher and compose files, and five test files.
- `requireDrainComplete` is also called from `operations/effects-activation.service.ts:138` and `dev/effects-migration.ts:39`, which stay.

Test cost, from the summed per-file seconds of CI run 50220074784: the one-shot files take about 160 to 195 s and the drain files 242 s, of 5,581 s in the intake PostgreSQL and process tiers. Together that is about 7%.

Not verified: the inventories come from repository searches. Each delivering task starts by confirming its list against the code. The session wording of the start command in the `processing-coordination` delta comes from reading `jobs.service.ts` and `job-queue.service.ts`; task 1 adds the test that confirms it.

## Scope and non-goals

In scope:

1. The one-shot pipeline: its profiles, switch, worker, queue, runner envelopes, research broker, contracts, tests and docs.
2. Read paths and fallbacks for stored shapes nothing writes, including BI-011's three listed leftovers and the unused exports found on the way.
3. The `shared-vm-agent/3` cutover drain and the `shared-vm-agent/2` and `/3` profiles.

Non-goals:

- The effects cutover and activation between fake-inventory versions. It overlaps `bi-042-write-to-real-inventree` (BI-042), which is in progress.
- The `/6` pipeline, `native-agent/2`, `shared-vm-agent/1` and the mock route through the VM bridge.
- Guards for old links, retired setting names, older browsers and outdated VM images, and the VM credential import and rollback.
- The Python `backend/`.
- The "Legacy conversation compatibility" and legacy evidence format requirements of `processing-agent-sessions`.

Those stay with BI-011 or their own items.

Compatibility and authority:

- No backfill, dual read or fallback decoder is added. Rows the new code cannot read fail validation on open, and the operator removes them with `pnpm dev:wipe-batches` before the app runs. The change itself removes no rows.
- Applied migrations stay byte-for-byte. Only task 7 adds a migration.
- A row that records a write already sent to an inventory server keeps its external-effect rules.
- Planning only. Implementation, commits and PRs wait for the owner's go-ahead.

## Reuse and dependency assessment

External research does not apply: the change deletes repository code and adds no dependency.

| Option and relevant version                                                            | Goal fit and strengths                                                                         | Limitations, risks and total adoption cost                                  | Primary evidence and date checked     | Unknowns / proof of fit                            |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------- |
| Delete in dependency order: tests and launcher first, then server code, then contracts | Each PR leaves the build green, and `pnpm dev` cannot start a one-shot run after the second PR | Nine delivery PRs                                                           | Repository at `6fa8e251e`, 2026-12-18 | Inventories are search results, confirmed per task |
| One PR for everything                                                                  | Fewest merges                                                                                  | Too large to review, and it would conflict with every active change at once | Same                                  | None                                               |
| Leave the code and only remove the switch                                              | Smallest change                                                                                | Keeps the tests, contracts and worker that are the cost                     | Same                                  | None                                               |

Recommended: delete in dependency order. It is the only option that removes the cost in reviewable steps.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-coordination`: the start command and job identity are restated for sessions; the lane, envelope, lineage, continuation and interruption requirements are removed.
- `research-broker`: every requirement is removed, and the capability with it.
- `provider-runtime`: the one-turn runner's requirements are removed; the supervisor, sealed default and reap requirements lose the lane and `native-agent/1`.
- `development-launcher`: the sessions and drain switches are removed and refused as retired names.
- `processing-stage-pipeline`: retained `reading` and `identifying` jobs and questions from earlier runner profiles are no longer shown.
- `processing-agent-sessions`: the drain fence, the `/2` and `/3` profiles, the lane check at startup, and the fallbacks for inputs sealed without web fields or effort.
- `processing-lot-forming`: the drain exception for a finished `/3` lead.
- `processing-workspace`: "Works before agent sessions exist" is removed, and the earlier answer format with it.
- `shared-vm-execution` and `operations-backup-restore`: the VM web profile is named as `shared-vm-agent/4`.
- `agents-overview`: no "sessions are not available" state.

## Impact and dependencies

- Intake server: `processing/`, `agents/`, `research/`, `dev/`, `config.ts`, `main.ts`, the session worker and the read model.
- Contracts: `processing.ts`, `stage-input.ts`, `questions.ts`, `research.ts`, `agent-selection.ts`, `agents.ts`, and the generated OpenAPI files and client.
- Frontend: the single-answer form, the one-shot sources and suggestions panels, the `sessions_supported` reads and the `reading` and `identifying` start stages.
- Launcher and deployment: `tooling/dev/`, `.env.example`, two compose files.
- Tests: the one-shot and drain files are deleted, and about 30 files move to a session profile. `tooling/test-obligations/register.json` changes for the `processing-start`, `processing-research`, `agent-question-answer` and `capture-proposed-values` flows.
- Stored data: batches holding one-shot jobs, `/2` or `/3` sessions, or the older stored shapes stop loading. `design.md` lists them.
- Active changes that touch the same files or requirements: `bi-040-save-agent-settings-together` (BI-040), `bi-029-capture-agent-raw-output` (BI-029), `bi-042-write-to-real-inventree` (BI-042) and `bi-033-provision-grants-once` (BI-033). `design.md` says how each is handled.

## Open decisions and assumptions

Decided by the owner on 2026-12-18:

1. **Name.** The change is `bi-069-remove-retired-processing-paths`, renamed from `remove-one-shot-processing` once it covered groups 2 and 3.

2. **Retired switch names.** `INTAKE_USE_AGENT_SESSIONS` and `INTAKE_VM_AGENT_DRAIN` are refused as retired names instead of being ignored, so a leftover `INTAKE_USE_AGENT_SESSIONS=false` cannot silently do nothing. This adds two entries to the retired-name guard, which is otherwise out of scope.

3. **Unused tables.** `processing_dependency`, `research_receipt` and the drain tables stay in the schema, unwritten, for BI-011. This change needs no migration that depends on rows having been removed.

4. **Pre-0065 retained-deployment readers.** Task 8 removes them only if BI-042 has no open work on the same files; otherwise they move to BI-011.

5. **Priority** of BI-069 stays Unassessed.

6. **Processing candidates panel.** `ProcessingSuggestions` and its test are deleted. It renders only for proposal `/4` and returns nothing for the session versions `/5` and `/6`. `mergeTags`, which `SharedTagsChoice.tsx` uses, moves to its own file. A session's estimated quantity reaches Review by its own path. The same task removes the "Processing candidates" block in `LotEvidence.tsx:160-190` if nothing is left to show in it.

7. **`/6` with VM web tools.** `shared-vm-agent/3` is removed entirely, not kept as a plain profile without its drain. VM web tools then run on `shared-vm-agent/4` and the `/7` pipeline only; `shared-vm-agent/1` keeps `/6` without web tools.

Open, with the plan's default:

- **Auto tags.** The one-shot runner is the only producer of tag suggestions and the only check of the Auto tags setting; no session tool reads it. Sessions already run without it, so the gap is in merged code today. Default in this plan: remove the one-shot producer, leave the setting, the Auto checkbox and the `capture-inference-preferences` requirement as they are, and file a known issue in task 1. The alternatives are to remove the setting and requirement here, or to build a session producer first.
