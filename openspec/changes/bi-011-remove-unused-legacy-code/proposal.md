# Change proposal

## Problem and intended outcome

Every family of contract, plan, protocol and recipe versions in Bench Intake keeps the versions a newer one replaced, so that rows and peers from before the change stay readable.
The cost lands on every later change: a Processing edit carries a `/6` branch beside its `/7` one, the execution plan decoder carries four effects versions, the session-input contracts inline the `/5` and `/6` proposal kinds (`ProcessingInputV7` had under 5% of its size limit left before BI-071), and fixtures default to plans nothing produces.
Five known issues stay reachable only through `/6` ([#386](https://github.com/MitchReyno/InvenTree-Importer/issues/386), [#411](https://github.com/MitchReyno/InvenTree-Importer/issues/411), [#412](https://github.com/MitchReyno/InvenTree-Importer/issues/412), [#1043](https://github.com/MitchReyno/InvenTree-Importer/issues/1043), [#1165](https://github.com/MitchReyno/InvenTree-Importer/issues/1165)).

Mitch decided on 2026-12-21 that no backward compatibility or safe cutover is needed and the development databases may be wiped. The outcome:

- each family keeps only its current version, with its decoder branches, schemas, fake-inventory modes, fixtures and old-version-only tests gone;
- each document that forked its version to keep earlier bytes has one version with its fields always present;
- tables, CHECK values, columns, grants and reads nothing writes are dropped;
- guards that exist only for peers, rows or tabs from before a change are removed, except where a current requirement still asks for them;
- the specs stop describing states that can no longer occur.

The work is split into independent pull requests, each landable alone, because most parts wait for a different change. The [brief](README.md) is the requested outcome; this plan says how, in which order and against which requirements.

## Change identity and linked items

- Canonical change name: `bi-011-remove-unused-legacy-code` (BI-011), used in every delivering branch and every commit and PR subject.
- Related changes and pull requests:
  - Delivered and merged (`b6864d47`): PR-A, [#1144](https://github.com/MitchReyno/InvenTree-Importer/pull/1144) (`refactor/bi-011-outdated-guest-rule`), one outdated-version rule per guest protocol family in `intake-server/src/agents/shared-vm/guest-services.ts`.
  - [`bi-077-move-agent-profiles-to-stage-inputs`](../archive/2026-12-24-bi-077-move-agent-profiles-to-stage-inputs/) (BI-077, plan merged in [#1146](https://github.com/MitchReyno/InvenTree-Importer/pull/1146) as `a309cd6a`) moves every profile to `/7` and wipes the development batches in its PR-D. The `/6` removal (PR-E, PR-F, PR-G) follows it. BI-077 retires the synthetic bridge (its design D6); removing the remaining plain lanes and their VM test support is PR-F here.
  - [`bi-042-write-to-real-inventree`](../archive/2026-12-23-bi-042-write-to-real-inventree/) (BI-042) PR-E ([#1145](https://github.com/MitchReyno/InvenTree-Importer/pull/1145)) has merged (`301678e3`): it provisions the `pnpm dev` mock on effects plan `/4` in a fresh namespace. BI-042's delta still keeps the `/2`→`/3` switch scenarios, so the effects removal (PR-K, PR-L) follows its PR-Z; its notes estimate the cutover and activation removal that PR-K does.
  - [`bi-043-import-parity-with-cli`](../archive/2026-12-29-bi-043-import-parity-with-cli/) holds deltas on "Apply supported capability scope" and "Target effect capability gating" that still list `/1`–`/3`; Mitch decided its rework drops them and PR-L does not wait for it to sync (design D8).
  - [`bi-071-decide-fields-from-confidence`](../archive/2026-12-24-bi-071-decide-fields-from-confidence/) draft [#1138](https://github.com/MitchReyno/InvenTree-Importer/pull/1138) edits `capture.service.ts`, `contracts/src/capture.ts` and the agent settings service. PR-D and PR-I follow it.
  - [`bi-040-save-agent-settings-together`](../archive/2026-12-23-bi-040-save-agent-settings-together/) still needs the VM credential import and rollback (its task 11.1) and its `app-settings` delta requires the read-level negotiation for `read_underway` (task 19.5, done; scenario "A tab left open across the update"). [`bi-032-name-agent-failure-causes`](../archive/2026-12-27-bi-032-name-agent-failure-causes/) requires the negotiation for `continuation`. PR-D and PR-O follow them.
  - [`bi-034-catch-version-skew-early`](../bi-034-catch-version-skew-early/) no longer needs its PR-E once `/6` is gone; its delta still holds `/6` requirements (design, "Deferred spec deltas").
  - [#1143](https://github.com/MitchReyno/InvenTree-Importer/pull/1143), merged as `b36dfb30`, planned BI-078 to BI-081 ([`bi-078-split-session-bridge-by-service`](../archive/2026-12-23-bi-078-split-session-bridge-by-service/) and its siblings). BI-078 covers only the three guest services and waits for nothing beyond PR-A; BI-079's later bundles wait for PR-G; BI-080 was cancelled into BI-031 task 9, which rebases on PR-G or the reverse; BI-081 keeps the old-link redirect this plan keeps (design, "Effect on other changes").

## Current behavior and evidence

Checked on `main` at `894db3ed` and the named branches on 2026-12-22. Paths are under `intake-server/src` unless another package is named.

- **`/6` pipeline.** About 22 Processing and 11 agents source files branch on the input version (`/6` against `/7`, or whether stage inputs are present); `agents/tools/handlers.service.ts` alone has 23 such tests. `configuredInputVersion` and `leadInputVersion` (`processing/stage-policy.service.ts:66-90`) still seal `/6` for `native-agent/2`, `shared-vm-agent/1` and the synthetic bridge route. `/7` sessions publish only typed stage outputs (`StageProposal`, `contracts/src/processing.ts:871`); `ProcessingProposalV5` and `V6` (`:417`, `:474`) exist for `/6`. `bench-intake-proposal/1` survives only as the default for a proposal without `schema_version` (`processing/proposals.repository.ts:59-64`, `currentness.service.ts:279`).
- **Test-only versions.** Proposal `/2` and `/4`, `bench-intake-live/1` and `/2`, `bench-intake-answer/1`, `examine-identity/1`, `native-agent/1` and `shared-vm-agent/2`, `/3` appear only in tests and applied migrations. `processing_profile_version_pair_check` (migration `0044`) also lists `synthetic-research/1`, `/2` and `restricted-research-stub/1`, which no source names; `processing_job_stage_check` (`0018`) still allows `reading` and `identifying`.
- **Dead tables and reads.** Nothing writes `processing_dependency`, which `selectDispatchableCommands` still joins (`processing/attempts/attempt-state.repository.ts:282-293`), or `research_receipt`, or the drain tables of `0075` (`agent_vm_drain_fence`, `agent_session_parked`, `agent_session_drain_turn`), which keep only grants. Nothing sets `processing_lane.attempt_id`, yet `read.service.ts` derives `lane_occupied` from it (`:545`), the header passes it on (`header/work.service.ts:78`), the masthead reads it (`ActivityPopover.tsx:128,175`) and `session-list.repository.ts:124-125` adds it to `occupies_lane`.
- **Byte-keeping forks.** `review/model.ts` picks `manual-lot-review/1`–`/3` (`lotFactsVersion`, `:264-269`), `manual-part-review/1`–`/2` (`:453-462`), `manual-selection/1`–`/3` (`:690-703`) and a raw or `manual-subject-review/3`-wrapped subject (`:299-347`) by which fields are present. `media/inputs.service.ts:237-250` picks `media-inputs/1`–`/3`; the producer writes `/2` only for a Part attachment without context, and Processing's check (`processing/model.ts:288-293`) already refuses any `part_attachment`, so its version test is redundant. `capture/capture.service.ts:189-280` omits a dozen optional snapshot fields when absent, per the rule in `capture/README.md:71`.
- **Capture-intent dual write.** A settings save inserts the settings intent and also retains a batch-level `capture_context` row derived by `nextLegacyContext` (`capture/settings-intent.service.ts:310-327`), because Processing inputs (`processing/model.ts:228`, `brief/brief.service.ts:365`, `match/search.service.ts:549-555`), Review fingerprints (`review/model.ts:453,472`) and lot inheritance (`capture/operator-commands.service.ts:117-122,161-162`) read that row.
- **Guest and VM guards.** PR-A replaced the per-version greeting lists. The lane offer still names `bench-lane/1` (`agents/shared-vm/lane-offers.ts:24-48`); the evidence envelope still accepts a `legacy` format (`shared-vm/evidence/evidence-release.ts:41`, `stage-evidence.ts:49`) although the tool server, built with the coordinator, only sends `current` (`agents/tools/server.ts:310`); `shared-vm-policy.functional.test.ts:173-216` shows a `legacy` preview still succeeding. The credential worker imports pre-version stores on every start (`shared-vm/credentials/credential-import.ts`) and a rollback rebuilds the older layout (`credential-rollback.ts`, `shared-vm/rollback-main.ts`); the agent settings save keeps rollback columns for an older build (`legacySelection`, `agents/settings.service.ts:143-158,328-357`).
- **Execution plans.** `EFFECTS_VERSIONS` and `decodeEffectsPlan`'s `fourth`, `stage` and `records` flags (`execution/effects/effects-plan.ts:74-87,355-357`) keep `/1`–`/3`; `bench-stock-plan/1` and `bench-media-plan/1` keep about 20 source files each. Of about 197 `manualFixture(` calls, three pass `fourth: true`. `/4` sends attachments without `owned-fake-media/1` (`execution/apply.service.ts:85-88`), which still survives in the `pnpm dev` profile (`dev/state.ts:259`), the media source (`execution/media-source.service.ts`), the media plan (`review/media/media-plan.ts`), the receipt contract (`contracts/src/media.ts`) and the attachment fake. The cutover and activation code and the pre-0065 retained-deployment readers remain after BI-042 PR-E, which leaves them in place.
- **Media recipes.** No source produces `documentary-crop/1`; the frontend produces only `documentary-rotated-region/1` (`frontend/src/media/crop-model.ts:33-45`), at any angle. `bench-intake-view/2` turns by quarter turns and straightens at most 15° (`contracts/src/media.ts:138`), so today it cannot express an oblique selection, though it cuts its window with the same sampler (`media-decoder/src/view-pixels.ts`). The rotated region is the current, exact operator recipe and stays (Q7). `bench-intake-view/1` is the current recipe for question figures (`agents/tools/figures.service.ts:176-177`), not a superseded one.
- **Frontend compatibility.** `read-level.ts` strips `continuation` (level 1), five Match and session fields (level 2) and `read_underway` (level 3) for a tab on an older build; the frontend keeps "older server" fallbacks for them, and four other contract fields are marked absent from older servers. `AgentSessions.tsx` keeps a `batches` fallback that `ProcessingProof` and the component's own tests pass.

## Scope and non-goals

In scope, by pull request (the [design](design.md) gives each one's removals, prerequisites and wipe):

| PR   | Removes                                                                                                                                                                            | Can start                                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| PR-A | Per-version guest greeting lists (delivered, #1144)                                                                                                                                | Done                                         |
| PR-B | Dead tables, CHECK values, the lane reads and `lane_occupied`, test-only versions, the `batches` fallback, wording for unreachable states                                          | Now                                          |
| PR-C | The `legacy` evidence format and the `bench-lane/1` offer constant                                                                                                                 | Now (#1144 merged)                           |
| PR-D | VM credential import and rollback, and the agent settings rollback columns                                                                                                         | After BI-040 task 11.1 and #1138 merge       |
| PR-E | Frontend reads of `/6` work (the Inventory step, its drawer, the Locations ask box, the header's Inventory row, `/5`–`/6` proposal display) and `inventory` in the Start request   | After BI-077 PR-D                            |
| PR-F | Every plain lane (BI-077 retires the synthetic bridge) and its VM test support                                                                                                     | After BI-077 PR-D                            |
| PR-G | `bench-intake-input/6`, proposals `/1`, `/5`, `/6`, `native-agent/2`, `shared-vm-agent/1`, the test-only `bridge` route and every Processing and agents `/6` branch                | After PR-E and PR-F                          |
| PR-H | The review and media-input version forks                                                                                                                                           | Now                                          |
| PR-I | Capture snapshot fields omitted to keep earlier bytes                                                                                                                              | After #1138 merges                           |
| PR-J | The pre-intent `settings` and `defaults` change kinds and the batch-wide default quantity only they write; the batch context row stays (Q8)                                        | After PR-I                                   |
| PR-K | Effects cutover, switch, run retirement and activation, and the pre-0065 retained-deployment readers; claim grants made unconditional                                              | After BI-042 PR-Z                            |
| PR-L | Effects plans `/1`–`/3`, `bench-stock-plan/1`, `bench-media-plan/1`, `owned-fake-stock/1`, `owned-fake-media/1` and their paths; fixtures moved to `/4`; one deployment per target | After PR-K                                   |
| PR-M | `documentary-crop/1`                                                                                                                                                               | Now                                          |
| PR-O | Read-level negotiation, the frontend's older-server fallbacks and the Inventory model selection                                                                                    | After BI-032 and BI-040 sync and BI-077 PR-D |
| PR-Z | Deferred spec deltas, sync and archive                                                                                                                                             | Last                                         |

Non-goals, each with its reason:

- **Old-link redirects** (`legacyRedirect`, `legacySubject`): four `batch-navigation` requirements and a `capture-batch-settings` scenario require them. Mitch confirmed on 2026-12-22 that they stay (Q4).
- **Retired development setting names** (`RETIRED_SETTINGS`, `tooling/dev/settings.cjs`): "Switch values and retired names" requires the refusal, and BI-077 adds `INTAKE_VM_AGENT_TOOLS` to it. It is current behaviour, not a legacy path.
- **Older-browser checks:** the WebGL fallback is required by `ui-design-system`; the `typeof ResizeObserver`, `WebSocket` and `sessionStorage` checks serve jsdom and server rendering, not old browsers.
- **The outdated-guest reports themselves:** PR-A and PR-C keep them and remove only per-version lists. Design D5 says what asks for each.
- **"Legacy conversation compatibility"** in processing-agent-sessions: it applies to any conversation from before the current admission policy, not to one retired version.
- **`update_required`:** it fences an open tab from a newer server.
- **The `legacy` server mode in the frontend feature tests** (`frontend/src/test/app-feature.tsx`) and the history handling it exercises: Mitch kept them on 2026-12-22 (Q3). PR-O leaves them untouched (design D9).
- **`documentary-rotated-region/1`:** the crop dialog's current recipe, which holds the drawn selection exactly. Mitch kept it on 2026-12-23 (Q7).
- **`bench-intake-view/1`:** the current recipe for question figures, whose 15° bound "Questions carry pictures" requires. It renders at view size rather than full resolution, so `/2` would not draw the same pixels.
- **Refusals a spec requires** stay with a test: an unknown live protocol (`live-updates` "Protocol mismatch"), `shared-vm-agent/2` or `/3` as the configured profile, a removed stage name.
- **Applied migrations** keep their bytes. New migrations narrow CHECK values and drop tables.
- **Planned BI-078 to BI-081 refactors, BI-077's profile moves and BI-042's `/4` work** belong to those changes.

No provider call, live inference, inventory write or deployment is authorised by this plan.

## Reuse and dependency assessment

This is deletion inside the existing stack. No external package does any part of it, and none is added.

| Option and relevant version                                              | Goal fit and strengths                                                                    | Limitations, risks and total adoption cost                                                                          | Primary evidence and date checked                                              | Unknowns / proof of fit                 |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------- |
| Remove each family in its own PR, after the change it waits for (chosen) | Each PR reviews one family; parts that can start now are not held behind BI-042 or BI-077 | Many small migrations and several wipes; deferred spec deltas to track                                              | The brief; BI-077 and BI-042 plans; `tooling/dev/wipe-batches.cjs`, 2026-12-22 | Each PR re-runs its search at its start |
| One sweep PR after every prerequisite lands                              | One wipe, one review                                                                      | Waits for BI-042, BI-077, BI-040, BI-032 and BI-071; an XL diff across four packages; conflicts with every refactor | The prerequisites' PR maps                                                     | —                                       |
| Keep the old versions behind a compatibility layer                       | No wipe                                                                                   | Contradicts Mitch's 2026-12-21 decision and AGENTS.md "Database contents"                                           | AGENTS.md                                                                      | —                                       |

## Capabilities

### New capabilities

None.

### Modified capabilities

Deltas written now, for requirements no other active change holds:

- `header-workflow-status`: "An idle summary needs proof" and "The summary names what needs attention" (PR-B), "Stage rows in workflow details" (PR-E).
- `batch-navigation`: "Second tab row" (PR-E).
- `development-launcher`: "Launcher brings up the VM, tunnels and relays" (PR-F).
- `capture-records`: "Capture selection modes and history" (PR-J).
- `capture-media`: "Media full-resolution crop source" (PR-M), "Media attachment selection" (PR-L).
- `processing-lot-forming`: "One Examine lead session per batch" (PR-B).
- `review-records`: "Steering routed to the proposing step" (PR-B), "Locations view" (PR-E).
- `review-workspace`: "Review map" (PR-B).
- `processing-agent-sessions`: "Configurable VM evidence delivery" (PR-C), "Stage sessions get only live groups' instructions" and "Typed stage outputs" (PR-G).
- `shared-vm-execution`: "Tool workers negotiate evidence release confirmation" and "Guest-staged evidence matches the delivered image" (PR-C), "Status reads never change the guest" (PR-D).
- `processing-workspace`: REMOVED "Inventory step page" and "Inventory session drawer"; MODIFIED "Processing overview" and "The brief on the session page" (PR-E).
- `processing-stage-pipeline`: REMOVED "Structured catalogue proposals"; MODIFIED "Successors start on a stable identity", "Superseded values invalidate relying proposals immediately" and "Evidence removal and restore notices" (PR-G).
- `processing-coordination`: "Processing durable command dispatch" (PR-B), "Processing start command" (PR-G).
- `processing-match`: "Approval checks the latest search", "Validation searches are preparation reads" (PR-G).
- `approval-preparation`: "Confirmed images and gap fills become effects" (PR-G), "Parameter fills create or update" and "Changes an earlier round already made" (PR-L).
- `apply-execution`: "Apply single physical writer" (PR-K), "Apply supported capability scope", "A record proven deleted takes no more writes", "An effect on a deleted record settles" and "Apply values InvenTree rewrites" (PR-L).
- `changes-commit`: "Added" and "Added stock checks follow the run's plan" (PR-L).
- `inventory-target-protection`: "Target writes only to owned or designated targets" and "Target protected loopback grouping" (PR-K).

Requirements another active change's delta holds are listed in the design with their order. PR-O writes two more deltas at its start (design, "Spec dispositions"). PR-Z resolves every deferred row before archiving.

## Impact and dependencies

- **Applications:** `intake-server`, `contracts` (regenerated), `frontend`, `media-decoder`, `tooling/dev` and `tooling/deployment`. No backend (Python) change.

- **State:** new migrations drop twenty tables (five in PR-B, four in PR-K, eleven in PR-L), four columns (the lane's `attempt_id` in PR-B and three agent settings rollback columns in PR-D) and two trigger functions (PR-B, PR-L), narrow three CHECK constraints (stage and profile in PR-B and again in PR-G, capability in PR-L), replace `0065`'s four partial unique indexes with two (PR-L), delete retired `processing_profile` and `executor_deployment` rows and strip one `agent_settings` key; the design's state table lists each.

- **Contracts:** a PR moves `CLIENT_LEVEL` when its regenerated contracts change BI-034's effective write-contract projection, `ErrorDto` included, or what a write means (design D9; BI-028 holds the requirement). By trial, PR-M moves it and PR-H does not; each other PR finds out in its derivation.

- **Data:** PR-G to PR-M, except PR-K, each need the development batches wiped (`pnpm dev:wipe-batches --write`) when they land, and PR-B does when a batch references a retired profile or stage; PR-E to PR-G rely on BI-077's wipe. PR-K drops the cutover tables, PR-L deletes retired deployment rows but keeps target claims and origin bindings, and PR-O strips the Inventory model selection from the agent settings, which the wipe keeps. The wipe is a manual prerequisite: migrations refuse only the rows the design's D6 table lists.

- **Known issues:** PR-G is the planned fix for #386, #411, #412, #1043 and #1165 and rechecks #393, #394, #410 and #506.

## Open decisions and assumptions

Mitch decided Q1 to Q6 on 2026-12-22 and Q7 and Q8 on 2026-12-23; the design's "Risks and decisions" records each. Q7 keeps `documentary-rotated-region/1` as the operator recipe, so there is no PR-N; Q8 keeps the stored batch capture context. No question is open. Assumptions:

- A requirement that only describes a state no longer reachable does not block removing its code; its delta waits for the holder to sync (design D3).
- Each PR derives its readers, tests and docs with tools at its start (design, "Derived, not planned") and adds any new spec hit to its delta or the deferred list.
