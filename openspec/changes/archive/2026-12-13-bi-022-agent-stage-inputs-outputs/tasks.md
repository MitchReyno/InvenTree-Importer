# Implementation and delivery tasks

## Plan context

- **Plan:**
  - the [proposal](proposal.md) and [design](design.md);
  - the full reference, [docs/agent-sessions.md](../../../../docs/agent-sessions.md);
  - deltas for `processing-stage-pipeline`, `processing-agent-sessions`, `processing-match` (new), `processing-workspace`, `processing-lot-forming`, `capture-media`, `review-records`, `approval-preparation`, `apply-execution`, `inventory-target-protection` and `development-launcher`.
- **Reuse:**
  - TypeScript ports of the skills' scripts on the decoder's existing `sharp` and `@napi-rs/canvas`;
  - the app's InvenTree read credential;
  - BI-019's stepped questions, history and session page.
- **Change name:** `bi-022-agent-stage-inputs-outputs`. Branches are `feat/agent-stage-inputs-outputs-<suffix>` (`docs/agent-stage-inputs-outputs-<suffix>` for the plan and PR-Z), and subjects are `type(bi-022-agent-stage-inputs-outputs): …`.
- **Items:** BI-022.
- **Activation before the profile:** PR-A makes every queueing entry point follow the lead's sealed input version. PR-A to PR-F, PR-I1, PR-I2, PR-G1, PR-G2a and PR-G2c4 build and test the `/7` pipeline through a test-only fixture switch (PR-G2c2's `/3` drain tests run with it unset, since `config.ts` rejects it on `/3`), because a complete `/7` flow needs typed output (PR-B), Match (PR-C), identify mode for weak-key lots (PR-D) and the pass-3 approval gate (PR-F). No configuration writes `/7` before PR-G2c. PR-G2c, which depends on all of them, makes `synthetic-session/1` and `shared-vm-agent/4` write `/7` for new leads. Earlier profiles keep today's pipeline. PR-G2c1's effects activation command and `pnpm dev` migration refuse until PR-G2c flips `EFFECTS_ACTIVATION_ENABLED`, so the `/3` effects activation also happens at PR-G2c.

## Completion and commit ordering

- Check a completed action in the same commit as its work.
- Review, publication, CI and merge actions stay unchecked until they happen.
- Never commit in a worktree while an intake test tier runs there.

## Task map and dependencies

| Task                                                                           | Type                                          | Prerequisites                                          | Acceptance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Briefs, input `/7`, read tools and stage packs scaffold                     | Contracts, intake server, migration           | BI-019 PR-D1 (`photo_view`)                            | agent-sessions "Sessions start from a sealed brief", "Session tool boundary" and "Stage tool sets" (read tools)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2. Typed outputs, boundaries, revisions and no repeated questions              | Contracts, intake server                      | 1; BI-019 PR-B (merged, #251) and PR-D1                | agent-sessions "Typed stage outputs", "Human facts take precedence" (data), "Questions are not asked twice"; agent-sessions "Authoritative citations for fetched evidence" ("Released view after a restart"); pipeline "Revisions carry the change"; lot-forming "Agent-attributed lot writes stay within draft authority" ("Estimate from the typed output"); the design's citation admission over `photo_view`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3. Match: search, verdicts, questions, modes and queueing                      | Intake server, migration, frontend            | 2; BI-019 PR-B (merged, #251)                          | inventory-target-protection "Target semantic read allowlist", "Match search reads", "Category mappings in one response" and "Part-scoped reads name their model"; processing-match "Deterministic search by strong keys", "Verdicts and sufficiency", "Fillable gaps", "Import reference lookup", "Original-contribution hits", "Lots the operator adds", "Earlier-run details follow run access", "Already imported is a Match decision", "The match question", "Add stock needs an InvenTree Part", "Decisions set stage modes" ("Add stock"), "A decision binds only its lot", "A clear search doesn't drop a confirmed target", "When Match searches" (its after-Examine and check-again triggers), "Match questions are pinned", "Match waits are recorded" ("Searches settle out of order"); pipeline "Examine stage and parallel successors", "Successors start on a stable identity" ("Parallel start", "Lot regrouped before successors start", "Regrouped `/7` lot with a candidate"), "Evidence-based currentness" (the decision and mode); workspace "Processing › Match" (including its questions on the page, the Match exception to the step page pattern), "Inventory step page" (earlier-version batches only) |
| 4. Identify mode and identity amendments                                       | Intake server                                 | 3                                                      | pipeline "Identify first when nothing can be searched", "Identify then continue", "Unresolved identification", "Amendments don't change a shared draft Part", "Identity amendments update the lot", "Successors start on a stable identity" (identify-mode start); match "When Match searches" ("Alias found during research"), "When Match doesn't search", "Decisions reach a paused identify lot" (a one-lot session)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 5. Media decoder ports and recipe `/2`                                         | Media decoder, contracts                      | BI-019 PR-K (the shared view recipe and `render_view`) | capture-media "Media immutable derived crops"; the parity tests behind agent-sessions "Image and logo tools run in the app"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 10. Image tools and the Images review                                          | Intake server, frontend                       | 2, 5                                                   | agent-sessions "Image and logo tools run in the app", "Stage tool sets" (image tools); workspace "Images step shows proposed crops"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 6. Outputs into records and approval, and validation before approval           | Intake server, frontend                       | 3, 4, 10                                               | review-records "Agent values are proposed until confirmed", "Unsupported record changes are honest", "Locations view" (`/7` proposed locations); approval-preparation all ten added requirements and the modified "Preparation cumulative contribution history"; apply-execution "Apply supported capability scope" (without its switch scenarios) and "Apply attachment confirmation"; inventory-target-protection "Target effect capability gating"; match "Validation before approval", "Validation without a searchable key", "Validation searches are preparation reads", "Approval checks the latest search", "Approval checks the lot's Match state"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 12. Effects cutover and read-only verification                                 | Intake server, migration                      | 6                                                      | apply-execution "Apply supported capability scope" (the switch scenarios: "Switch waits for retained runs", "Writer still stopping", "Irrecoverably uncertain run at the switch", "Verification alone doesn't block the switch", "Verifying an earlier run after the switch", "Add stock under the third effects version" after a switch) and "Apply single physical writer" (the read-only verification exemption)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 7. Profile scaffold, instruction packs and guides                              | Intake server, migration                      | 1                                                      | agent-sessions "Human facts take precedence" (instructions), "Stage guides on demand"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 16. Effects `/3` activation command and dev migration, refused until switch-on | Intake server, tooling                        | 12                                                     | the effects activation of the design's "Switch-on decisions", for packaged deployments and `pnpm dev`, built and tested against disposable targets and run through apply-execution "Apply supported capability scope"'s switch scenarios, which task 12 accepts; refused, changing nothing, until task 11 enables it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 17. Drain fence and completion check, behind `VM_AGENT_DRAIN_ENABLED`          | Intake server, migration, tooling             | 14                                                     | agent-sessions "Resume idle sessions for pending input" ("Chat during the cutover drain": the fence keeps the item pending); the drain fence, parking and completion check of the design's "Cutover" and its "State for the cutover" rows; development-launcher "Processing switches select the profile" ("Drain then switch": the `/3` drain phase only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 19. Start before a lead                                                        | Intake server                                 | 17                                                     | Fresh-batch Start, the Examine quiet period and evidence-free Match entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 11. Activation and live requalification                                        | Intake server, tooling, frontend, live        | 1–10, 12–17 and 19; BI-019 PR-F; BI-023 PR-F           | development-launcher "Processing switches select the profile" (including "Drain then switch" in full: the two launches with only the drain setting changed); agent-sessions "Stage tool sets" (admission), "Web tools run under a new VM profile version"; the design's route setting and default changes; the `/3` effects activation at switch-on (task 16's command and dev migration, called here); the popover's Match row and a `/7` lead, live once `/7` is on; live evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 20. Sync specs and archive                                                     | Docs                                          | 11 and every other task, their PRs merged              | [docs/openspec.md](../../../../docs/openspec.md) "Final step: sync and archive": `tasks.md` reconciled, the overlap check, the delta specs synced, final open items recorded, the change archived and the index links updated                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 8. The brief on the session page                                               | Frontend                                      | 1; BI-019 PR-E                                         | workspace "The brief on the session page"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 9. Multi-lot Research and Images sessions                                      | Contracts, intake server, migration, frontend | 3, 4, 10; BI-019 PR-E and PR-G                         | agent-sessions "Research and Images sessions serve lot groups", "Lots per session settings", "Per-lot handling inside a group", "Lots leave a group individually", "Skipped lots leave their group", "Proposals name their lot"; agent-sessions "Resume idle sessions for pending input" ("Chat for a held lot"), "Cancellation and recovery" ("Crash after a decision is acknowledged"); match "Decisions reach a paused identify lot" ("One lot skipped"); pipeline "Selective rework from answers and edits" (the `/7` group case), "Lot sessions pick up observation changes" ("Notice for a held `/7` lot") and "Evidence-based currentness" (the `/7` pins)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 13. Lot groups in the Processing read and session views                        | Intake server, frontend                       | 9; BI-019 PR-G                                         | workspace "Sessions show the lots they serve"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

## PR delivery map

| Bundle  | Outcome                                                                                        | Tasks    | Why this boundary                                                                                                                                                                                      | Prerequisites and order                                                                                                                                | Base, branch and subject                                                                                                                           | Gates                                                                                                                             |
| ------- | ---------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| PR-0    | This plan, the design doc and BI-022                                                           | Planning | Review before code                                                                                                                                                                                     | None                                                                                                                                                   | `main` ← `docs/agent-stage-inputs-outputs`; `docs(agent-stage-inputs-outputs): plan agent stage inputs and outputs`                                | `openspec validate --strict`; review; CI                                                                                          |
| PR-A    | Sealed briefs and read tools                                                                   | 1        | The data path everything else reads                                                                                                                                                                    | PR-0; BI-019 PR-D1                                                                                                                                     | `main` ← `feat/agent-stage-inputs-outputs-briefs`; `feat(agent-stage-inputs-outputs): give every session a sealed brief`                           | Contracts, intake unit, PG and process tiers; review; CI                                                                          |
| PR-B    | Typed outputs, boundaries, revisions and the duplicate check                                   | 2        | The contract every stage publishes to                                                                                                                                                                  | PR-A; BI-019 PR-B (merged, #251) and PR-D1                                                                                                             | `main` ← `feat/agent-stage-inputs-outputs-typed-outputs`; `feat(agent-stage-inputs-outputs): typed stage outputs with enforced boundaries`         | Intake tiers; review; CI                                                                                                          |
| PR-C    | Match replaces the Inventory agent                                                             | 3        | One pipeline change with its UI and question                                                                                                                                                           | PR-B; BI-019 PR-B (stepped questions; merged, #251)                                                                                                    | `main` ← `feat/agent-stage-inputs-outputs-match`; `feat(agent-stage-inputs-outputs): match lots against InvenTree before research`                 | Intake tiers, frontend checks; demo video; review; CI                                                                             |
| PR-D    | Identify mode and identity amendments                                                          | 4        | Builds on Match's search passes                                                                                                                                                                        | PR-C                                                                                                                                                   | `main` ← `feat/agent-stage-inputs-outputs-identify`; `feat(agent-stage-inputs-outputs): identify items before matching them`                       | Intake tiers; review; CI                                                                                                          |
| PR-E1   | Media decoder ports and recipe `/2`                                                            | 5        | Depends only on the contracts, the decoder and BI-019's shared view recipe, so the longest single task starts as soon as that lands                                                                    | PR-0; BI-019 PR-K                                                                                                                                      | `main` ← `feat/agent-stage-inputs-outputs-decoder-ports`; `feat(agent-stage-inputs-outputs): port the image and logo scripts to the media decoder` | Decoder parity tests, contracts tests; review; CI                                                                                 |
| PR-E2   | Image tools, `propose_images` and the Images review                                            | 10       | Exposes PR-E1's operations to sessions with their consumers                                                                                                                                            | PR-B, PR-E1                                                                                                                                            | `main` ← `feat/agent-stage-inputs-outputs-images`; `feat(agent-stage-inputs-outputs): images proposed as recipes and rendered by the app`          | Intake tiers, frontend checks; demo video; review; CI                                                                             |
| PR-F    | Outputs into records and approval, and validation before approval                              | 6        | Everything that reaches InvenTree, reviewed together                                                                                                                                                   | PR-C, PR-D, PR-E2                                                                                                                                      | `main` ← `feat/agent-stage-inputs-outputs-records`; `feat(agent-stage-inputs-outputs): confirmed agent output reaches records and approval`        | Intake tiers including execution tests, frontend checks; review; CI                                                               |
| PR-F2   | The effects cutover and the read-only verification entry point                                 | 12       | Split from PR-F by Mitch on 2026-12-01: the two-deployments-per-target cutover kept finding retained-state gaps in review, and nothing uses it before activation                                       | PR-F                                                                                                                                                   | `main` ← `feat/agent-stage-inputs-outputs-effects-cutover`; `feat(agent-stage-inputs-outputs): cut the effects runner over to the third version`   | Intake tiers including execution and process tests; review; CI                                                                    |
| PR-I1   | Multi-lot Research and Images sessions: the server core                                        | 9        | The session model change with its claim, routing, release, recovery and settings, reviewable apart from the views (Mitch's split, 2026-11-30)                                                          | PR-D, PR-E2; BI-019 PR-E and PR-G                                                                                                                      | `main` ← `feat/agent-stage-inputs-outputs-lot-groups`; `feat(agent-stage-inputs-outputs): run research and images sessions over several lots`      | Contracts tests, intake PG and process tiers, frontend checks (the settings steppers); review; CI                                 |
| PR-I2   | Lot groups in the Processing read and session views                                            | 13       | The UI over PR-I1's group model                                                                                                                                                                        | PR-I1                                                                                                                                                  | `main` ← `feat/agent-stage-inputs-outputs-lot-group-ui`; `feat(agent-stage-inputs-outputs): show the lots each session serves`                     | Intake tiers, frontend checks; demo video; review; CI                                                                             |
| PR-G1   | The profile scaffold, instruction packs and guides, behind the test-only switch                | 7        | Lets the long pack and guide work start early; nothing selects the profile yet                                                                                                                         | PR-A                                                                                                                                                   | `main` ← `feat/agent-stage-inputs-outputs-profile-scaffold`; `feat(agent-stage-inputs-outputs): add the stage profile, packs and guides`           | Profile and guide tests, intake tiers; Mitch's review of the wording; review; CI                                                  |
| PR-G2a  | The VM stage profile, behind the test switch                                                   | 14       | `/4` on the VM with its web gates, image tools and per-lot acknowledgements, reviewable before anything selects it (Mitch's split, 2026-12-08)                                                         | PR-I1, PR-I2, PR-E2; BI-023 PR-F                                                                                                                       | `main` ← `feat/agent-stage-inputs-outputs-vm-profile`; `feat(agent-stage-inputs-outputs): run the stage profile on the VM`                         | Contracts tests, intake PG and process tiers, frontend checks; Mitch's review of the pack wording; review; CI                     |
| PR-G2b  | Match within Examine and Research in the activity popover                                      | 15       | Read and UI change, independent of the VM work                                                                                                                                                         | BI-019 PR-F                                                                                                                                            | `main` ← `feat/agent-stage-inputs-outputs-popover-match`; `feat(agent-stage-inputs-outputs): show Match in the activity popover`                   | Intake PG files for the reads, contracts and frontend checks; demo video; review; CI                                              |
| PR-G2c1 | Effects `/3` activation command and `pnpm dev`'s migration, refused until switch-on            | 16       | Independent of agent profiles, and its retained-gate checks deserve their own review (split from PR-G2c on 2026-12-11)                                                                                 | PR-F2                                                                                                                                                  | `main` ← `feat/agent-stage-inputs-outputs-effects-activation`; `feat(agent-stage-inputs-outputs): activate the third effects version`              | Intake tiers including execution and process tests, dev setup tests; review; CI                                                   |
| PR-G2c2 | The `/3` drain fence and completion check, behind `VM_AGENT_DRAIN_ENABLED`, false until PR-G2c | 17       | Deployable before the switch: `VM_AGENT_DRAIN_ENABLED` ships false, so both children refuse a true drain setting without writing a fence, and only PR-G2c enables it (split from PR-G2c on 2026-12-11) | PR-G2a                                                                                                                                                 | `main` ← `feat/agent-stage-inputs-outputs-drain`; `feat(agent-stage-inputs-outputs): drain shared-vm-agent/3 work behind a fence`                  | Intake PG and process tiers, launcher tests; review; CI                                                                           |
| PR-G2c4 | Start before a lead                                                                            | 19       | Fresh batches enter Examine or Match                                                                                                                                                                   | PR-G2c2                                                                                                                                                | `main` ← `feat/agent-stage-inputs-outputs-lead-less`                                                                                               | Targeted intake tests, review and CI                                                                                              |
| PR-G2c  | Activation and the live requalification                                                        | 11       | The switch-on and its live proof together, after every part it switches on has merged alone; the last implementation PR                                                                                | PR-G2c1, PR-G2c2 and PR-G2c4 and all other implementation PRs, PR-F2, PR-G2a and PR-G2b included; Mitch's go-ahead for the live run (given 2026-12-11) | `main` ← `feat/agent-stage-inputs-outputs-activation`; `feat(agent-stage-inputs-outputs): switch on the stage profile`                             | Activation and launcher tests, intake tiers, frontend checks; demo video of the activated UI; live evidence on the PR; review; CI |
| PR-H    | The brief on the session page                                                                  | 8        | UI over PR-A, after the page exists                                                                                                                                                                    | PR-A; BI-019 PR-E                                                                                                                                      | `main` ← `feat/agent-stage-inputs-outputs-brief-page`; `feat(agent-stage-inputs-outputs): show the brief a session started from`                   | Intake tiers; frontend checks; demo video; review; CI                                                                             |
| PR-Z    | Sync the specs and archive the change                                                          | 20       | The change's final step ([docs/openspec.md](../../../../docs/openspec.md) "Final step: sync and archive"), once every implementation PR has merged and Mitch has accepted the live evidence            | PR-G2c and every other PR merged; the live evidence accepted                                                                                           | `main` ← `docs/agent-stage-inputs-outputs-archive`; `docs(agent-stage-inputs-outputs): sync specs and archive`                                     | `pnpm openspec:overlap --change bi-022-agent-stage-inputs-outputs`; `openspec validate --strict`; Markdown checks; review; CI     |

## Parallel work

How the PR map above lets work run at the same time. A PR can start once every PR it depends on has merged; PRs in the same wave share no dependency on each other and can be built by separate people or agents at once.

**Progress:** PR-G2c1 (#669) and PR-G2c2 (#755) have merged. PR-G2c4 and PR-G2c remain before PR-Z.

**External gates** (BI-019): PR-B (#251), PR-D1 (#257), PR-E (#263), PR-F (#258), PR-G (#266) and PR-K (#272) have merged, so none holds anything back.

**External gate** (BI-023): PR-G2a, and so PR-G2c, waits for BI-023 PR-F, which keeps each multi-lot group's step instructions consistent before `/7` is switched on. BI-023 PR-F itself waits for this change's PR-I1 (not PR-I2) and BI-023 PR-D, so it can run beside PR-I2 in wave 6.

| Wave | Can run in parallel                        | Waits for                                                                                       |
| ---- | ------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| 1    | PR-A (merged, #275) · PR-E1 (merged, #274) | historical: done                                                                                |
| 2    | PR-B (#299) · PR-G1 (#294) · PR-H (#292)   | historical: PR-A; all merged                                                                    |
| 3    | PR-C (#305) · PR-E2 (#304)                 | historical: PR-B (both); PR-E1 (PR-E2); both merged                                             |
| 4    | PR-D (#306)                                | historical: PR-C; merged                                                                        |
| 5    | PR-F (#316) · PR-I1 (#320)                 | historical: PR-C, PR-D and PR-E2 (PR-F); PR-D, PR-E2, BI-019 PR-E and PR-G (PR-I1); both merged |
| 5b   | PR-F2 (#328)                               | historical: PR-F; merged                                                                        |
| 6    | PR-I2 (#338; BI-023 PR-F, #331, beside it) | historical: PR-I1; merged                                                                       |
| 7    | PR-G2a (#510) · PR-G2b (#600)              | historical: PR-I2 and BI-023 PR-F (PR-G2a); BI-019 PR-F (PR-G2b); both merged                   |
| 8a   | PR-G2c1 · PR-G2c2                          | PR-F2 (PR-G2c1); PR-G2a (PR-G2c2); both merged, so both can start now                           |
| 8c   | PR-G2c4                                    | PR-G2c2                                                                                         |
| 8d   | PR-G2c                                     | PR-G2c1, PR-G2c4 and everything else; Mitch's go-ahead for the live run (given 2026-12-11)      |
| 9    | PR-Z                                       | PR-G2c merged and its live evidence accepted                                                    |

- **Critical path:** PR-G2c4 → PR-G2c → PR-Z.
- **Most parallel moment (historical):** waves 2 and 3 overlapped: PR-B, PR-G1 and PR-H, then PR-C and PR-E2 once PR-B merged, so up to four PRs were in progress at once.
- **Conflicts to expect between parallel PRs:** PR-G2c1 and PR-G2c2 share no file the plan names; if both add a migration, whichever merges second rebases and renumbers its own. Earlier (historical): PR-C and PR-E2 both added session tools to `agents/tools/server.ts` and `handlers.ts`; PR-F and PR-I2 both touched the Processing read and session rows.

### Re-carving that would allow more parallel work

This section is historical: every PR it concerns has merged. Mitch applied suggestions 2 and 5 on 2026-11-23, and BI-019 split its photo views into PR-D1, which this map now waits for instead of BI-019's whole PR-D; the map above includes all three. Suggestion 1 is superseded; suggestions 3 and 4 stay proposals.

1. **Superseded by BI-019's PR-D1: move PR-A off BI-019 PR-D.** PR-A needs `photo_view` only for durable delivery tracking, which the citation rules in PR-B use. Moving that piece into PR-B lets PR-A start right after PR-0 instead of waiting for BI-019's history work. Cost: none beyond moving one task item. Alternatively, BI-019's own proposed re-carving splits its photo views into an early PR-D1; waiting for that instead keeps this map as it is while still not waiting for BI-019's history read.
2. **Applied: split PR-E into decoder ports and wiring.** The decoder ports (recipe `/2`, `inspect_region`, `preview_images`, `match_logo`, the logo set and their parity tests) depend only on the contracts and the media decoder, not on PR-B. As **PR-E1** they form their own lane, needing no other implementation PR of this change's, and start once BI-019 PR-K has landed the view recipe they extend (added 2026-11-24; PR-E1 merged in wave 1 as #274); **PR-E2** (the intake tools, `propose_images`, and the Images review) still follows PR-B. The parity work is likely the longest single task, so this moves it off the critical path. Cost: one more PR and a contract that lands before its consumer.
3. **Split PR-C into the Match search core and the Match flow.** **PR-C1**: key extraction, InvenTree and cross-batch search, verdicts, sufficiency and `processing_match` storage, tested against a fake read model with keys supplied by fixtures, so it can start in wave 2 beside PR-B. **PR-C2**: questions, decisions, modes, queueing and Processing › Match, after PR-B and BI-019 PR-B. Cost: the core lands before anything calls it; the key-extraction interface must be settled early.
4. **Superseded by PR-F2 (2026-12-01), which split the effects cutover out of PR-F instead. Split PR-F into records and approval.** **PR-F1**: proposed values on Parts and their confirmation in Review only needs PR-B's typed outputs, so it can run in wave 3. **PR-F2**: Match targets, image effects, gaps-fill effects and pass 3 still wait for C, D and E. Cost: one more PR; Review shows proposed values before they can be approved into new effects.
5. **Applied: start PR-G's content early.** The instruction packs and guide text (task 7.1, which needs Mitch's review of the wording) can be drafted from wave 1 as a reviewed document, and the profile row, `/4`'s stage packs in the stage-instructions table that PR-A creates, and the guides (**PR-G1**) can land behind the test-only switch after PR-A. Only admission, the switch-on, the cutover and the live requalification (**PR-G2c**) stay last. Cost: the guide text may need revising as later PRs settle the output contracts.

With suggestions 3 and 4 also applied, Match's search core (PR-C1) would start in wave 2 beside PR-B, and Part confirmation (PR-F1) in wave 3, so both leave the critical path; up to five PRs could then be in progress at once.

## 1. Briefs, input `/7`, read tools and stage packs scaffold

- **PR delivery:** PR-A.

- **Outcome:**
  - every `/7` session's input, written through the test-only fixture switch until PR-G2c, seals its brief (shared plus stage), rendered in the opening within 48 KiB;
  - `read_lot` and full `read_batch` return the current brief;
  - the brief's sections exist from PR-A, and each is filled as its data arrives: match state in PR-C, the merged identity in PR-D, the vocabulary in PR-G1;
  - the stage instruction table and the input's `stage_instructions_sha256` exist, empty for earlier profiles, with minimal fixture stage packs for `synthetic-session/1`, so `/7` synthetic inputs seal those packs and `native-session-stage-tools/1` while `/6` keeps its existing binding;
  - the immutable page store for what doesn't fit in the manifest;
  - read tools page the sealed brief by its revision, or return the current view with its revision, each page with a continuation token bound to its revision and current-view pages kept as a bounded snapshot;
  - stable-identity queueing, Start and replacement follow the lead's sealed input version, not process config; Start on a batch with no lead keeps today's configured pipeline unless the configuration seals `/7`, and from PR-G2c waits for the `/7` lead only under that same profile-and-route check and only while the batch has evidence awaiting Examine; a batch with only operator-entered lots follows the configuration: under one that seals `/7` its lots go through Match, and otherwise it keeps today's Start and Inventory step (`shared-vm-agent/4`, or `synthetic-session/1` on the local route); the paired synthetic bridge keeps today's Start;
  - the manifest stays within the 240 KiB retained-input cap.

- **Scope:**
  - `contracts/src/processing.ts` (`/7`, the brief);
  - `intake-server/src/processing/session-input.ts` and queueing;
  - `agents/session/session-runner.ts` (opening, claim check);
  - `agents/tools/` (read tools);
  - a migration for `processing_stage_instructions`.

- **TDD approach:** PG tests for assembly of each section, the human marking, the asked-list scope, regions, budget summaries, the retained-input cap, the stage-instructions digest and sealed tool profile checked at claim, a retained `/6` synthetic input claiming with its original binding, read-tool scope and paging, an edit between queueing and the first page read, an edit between two current-view pages, an edit to a field held only in a page, a retained synthetic `/6` lead receiving new evidence without queueing `/7` successors, a legacy regroup superseding a previously run successor queued for a resume, Start before lead creation on both synthetic routes, a batch created with only an operator-entered lot keeping today's Start and Inventory step under a configuration that doesn't seal `/7` fail first.

- **Verification:** contracts tests, and `pnpm db:intake test` and `test:process` (with the decoder and probe images).

- [x] 1.1 Read the code guidelines, the intake architecture and the doc's Part 1. Correcting an observation replaces its readings in place and sets `operator_edited` (`capture/evidence-observations.ts:968-985`), so `read_batch` projects only the current markings; the brief's corrections need the reading before and after, so task 1 retains it.

- [x] 1.2 RED: contract and PG tests for the brief, `/7`, `read_lot`, `read_batch` with full readings, and the stage-instructions claim check.

- [x] 1.3 GREEN: implement them, retaining the earlier reading, author and time when an observation is corrected. A correction made before this change shows its current reading marked as corrected, with the earlier reading not known. The before-and-after brief test drives a real observation correction.

- [x] 1.4 Add a process test with a fake session reading its brief. Update `intake-server/src/agents/ARCHITECTURE.md`, and run the tiers.

## 2. Typed outputs, boundaries, revisions and no repeated questions

- **PR delivery:** PR-B.

- **Outcome:**
  - the typed proposals and their stage and mode checks, with the persisted Match outcome contract (a decision or a clear verdict, its outcome revision and modes) and a test fixture that PR-C replaces with real outcomes;
  - `revision/2` with typed changes from every sender;
  - Examine woken by operator corrections;
  - a publishing `ask` in `/7` sessions returning an existing question unless it names new evidence, a new conflict or the open question it `replaces`; a `preview: true` ask skips the check and follows BI-019's preview rules. `replaces` arrives with BI-019 PR-J and `preview` with BI-019 PR-K; whichever of this PR and each of those merges second adds that exception and its test;
  - the shipped synthetic lead and lot drivers (`agents/session/synthetic-lead.ts`, `synthetic-turn.ts`) on `/7`: the lead calls `propose_lot` without estimate arguments and publishes `examine-identity/1`, and the lot driver publishes Research's typed outputs, while `/6` inputs keep today's driver behaviour; the synthetic Images publisher is task 10's, with `propose_images`;
  - the release of a `photo_view` recorded by the synthetic driver after it inspects a successful image result (direct native sessions never run `/7`), and citations admitted only for a released view on the current attempt; the VM relay's acknowledgement is task 14's.

- **Scope:** the contracts, `agents/tools/handlers.ts`, `processing/currentness.ts`, `stable-identity.ts`, `session-answers.ts`, and the capture correction paths.

- **TDD approach:** process tests of the synthetic lead and lot drivers on `/7` forming a lot and publishing accepted Examine and Research outputs, with a retained `/6` driver regression, and PG tests for kind and field refusals, a `/7` `propose_lot` with a count refused, its retry without the count creating the lot, and that lot's `examine-identity/1` estimate reaching Review, each revision sender's changes, the correction wake, the duplicate-check cases (including a preview beside an existing question answered under BI-019's preview rules, and a publishing ask with no new evidence that names the open question it replaces being stored and closing it), a withheld reply, a view from an older attempt, a released view cited after a worker restart, and a synthetic fetch followed by an admitted citation fail first.

- **Verification:** intake tiers.

- [x] 2.1 Map every revision sender and every proposal reader.

- [x] 2.2 RED: write the tests listed above. (Written after the implementation, with negative controls instead of a failing first run; see notes.md.)

- [x] 2.3 GREEN: implement them. Keep `/5` and `/6` readers working, including a retained `/6` proposal with agent-reported web sources from BI-019 PR-D1.

- [x] 2.4 Run the tiers.

## 3. Match: search, verdicts, questions, modes and queueing

- **PR delivery:** PR-C.

- **Outcome:**
  - the Match module with key extraction, InvenTree and cross-batch search, verdicts, the sufficiency check and the `processing_match` state;
  - app-owned match questions on BI-019's stepped form in their own store, pinned to the match revision and candidates, including the batch form;
  - searches run after commit in the API process, which owns the target-bound reader and the contribution history query, from requests that session-side triggers commit, and settle only as the lot's latest search generation;
  - persisted Match waits checked at claim, resume, Start and replacement, for the initial search and decision;
  - decisions setting modes, writing the lot's existing-Part binding and retained Part observation for both add stock options, and queueing Research and Images, which replaces `onLeadIdentity`'s direct queueing;
  - Inventory no longer queued for the new profile;
  - Processing › Match replacing Inventory for batches whose lead input is `/7`, while batches with an earlier-version lead, or no lead under a configuration that doesn't seal `/7`, keep the Inventory step.

- **Scope:**
  - a new `intake-server/src/processing/match/`;
  - `inventory/transport.ts` Match list reads with named filters, and `inventory/` read helpers;
  - the owned fake's list routes for those reads (`tests/fixtures/inventory-fake.ts`), which `pnpm dev` starts as its default target;
  - the match question store and its Needs you read;
  - a migration;
  - the Match exception on the step page as it stands when PR-C is built; the spec deltas are reconciled with BI-019 once, before archive (see the lifecycle follow-up);
  - `frontend/src/components/processing/` (Match step, Needs you);
  - the Inventory step shown only for batches with an earlier-version lead, or no lead under a configuration that doesn't seal `/7`.

- **TDD approach:** transport tests for each Match list read's fixed path and bounds, the refusal of unnamed filters, `list_stock` sending `include_variants=false` with a parent and variant sharing a batch code, `list_category_parameters` by category PK in one bounded response sorted locally, with an over-bound category reported unavailable against the pinned API as well as the fake, stock found only by its canonical `nsn:5961-01-123-4567` tag resolving its Part in Match, with the tag filter tested against the pinned API as well as the fake, Part parameter and attachment reads sending their fixed `model_type` and `model_id` with a second model sharing the numeric id, and each filter checked against the pinned InvenTree 1.5.0 API as well as the fake, and PG tests against a fake InvenTree read model, fail first. They cover fill what's missing with only the Part image missing skipping Research while Images takes the Part image, a note-only lot added after the `/7` lead finished entering Match from its confirmed MPN and manufacturer as a revisioned operator identity, with Research and Images claimable after a clear verdict and after a decision, and one with a confirmed MPN alone, which isn't a strong key, asked of the operator without identify-mode Research, an identical key in a batch of another actor, target or context giving no candidate, two lots in one batch sharing a Part key without becoming competing candidates, two lots sharing a draft Part where only one is decided as add stock to an existing Part, two lots decided for one existing Part sharing its Part subject through Review and preparation with no duplicate-Part gate, a clear search after an add-stock decision opening a question rather than settling, then moving the lot to its own draft while its peer keeps the Part, a lot switched from add stock back to new Part moving to its own draft while a peer keeps its existing Part, an add-stock decision on a Part never observed in Capture writing its retained observation with the target context checked, an Examine quantity question that leaves Examine working on its assumption while `/7` Research still follows Match, every verdict, an approved contribution found through its retained approvals, an original-contribution hit offering only already imported or inspecting the earlier run and queueing no stage, its already-imported answer recorded on the Match decision when the earlier approval created no stock, a weak-key lot's lookup completing without a hit and recorded as clear, approved contributions whose stock was never created, is uncertain or was deleted still reported as hits with their stock status, and a hit from another actor or a rotated context blocking the lot with a generic already-approved message and no run link or stock status, a mapped parameter with no value row listed as missing, inherited mappings counted only from the category and its ancestors, an invalid or deleted category reporting the key parameters unavailable, sufficiency, question options, each decision's modes, waiting stages, the search-failure state, the batch question, Needs you before any lot job exists, a stale question's refused answer, a restart between a search request's commit and its read, run with the deployed API and session-worker roles and credentials, two searches on the same identity settling in reverse order, an answer arriving before a newer search settles, a queued stage whose identity changes before its first claim, and a finished lot through a Check again that returns the same result, keeping its outcome revision and current proposals while its search generation advances (approval's refusal during that search is task 6's). The paused identify session, late candidates holding running and queued stages, two decisions on the same identity with the first `match` item still pending, and an unrelated inbox item while Research waits are task 4's, since they need identify mode and late matches; the peer-lot cases are task 9's. Frontend tests cover the Match step rows a retained `/6` batch with an open Inventory question keeping its Inventory step, and a batch with no lead keeping it.

- **Verification:** intake tiers, frontend checks, and a demo video.

- **Risks and decisions:** the search strategy and normalisation are open questions. Record the chosen rules in `notes.md`.

- [x] 3.1 Read the guidelines and the D44–D45 boards. Settle the search endpoints and MPN normalisation.

- [x] 3.2 RED: write the Match PG tests and the frontend tests.

- [x] 3.3 GREEN: implement the module, questions, modes, queueing and the Match step.

- [x] 3.4 Run the checks, and record the demo video.

## 4. Identify mode and identity amendments

- **PR delivery:** PR-D.

- **Outcome:**
  - Research identify mode publishing `research-identity/1` and pausing;
  - the merged identity with per-field sources and an identity revision that successors pin, with each published amendment recorded as pending work under the lot's Match lock and applied, with any resulting search request, by the session worker's writer loop in an app-owned transaction on the `agent_writer` connection after Research's `propose` records the amendment on the runner connection;
  - label updates and proposed draft Part values for agent-made, unedited lots, with the Part selection written only on the operator's confirmation, tested with the deployed `agent_writer` and operator roles, and new label and draft Part suggestions for edited lots, since today's edited-lot suggestions cover observation membership only;
  - replacing amendments opening an app-owned match question under the lot's Match lock;
  - Match passes 2 and late matches, with late candidates holding running and queued stages and superseded `match` items delivered as obsolete.

- **Scope:** `processing/stable-identity.ts` (merged identity), `capture/` (proposed lot edits), the match module, and inbox `match` items.

- **TDD approach:** PG and process tests fail first. They cover an amendment to one of two lots sharing a draft Part updating that lot's proposed label while leaving the shared Part and the other lot's executable Part and Match outcome intact until confirmation, a clean pass 2 after identification continuing the same Research session in full mode and queueing Images, the house-numbered reel flow run with the deployed runner and `agent_writer` roles, an operator correction racing the writer after publication, superseding the amendment and clearing its pending marker, a restart between the amendment's runner commit and the writer transaction recovered by the session worker's writer loop by proposal id against its base revision, with the merge and its search request committed together and the search run by the API's sweep, using the deployed roles, an unresolved identification asked of the operator with Images waiting for the answer and both stages starting only after a new Part answer, unresolved and replacing amendments launching no remote key search before they are resolved, including a replacing amendment that carries an alias, a weak-key lot starting identify-mode Research once its contribution lookup completes without a hit, refinement updating the label, a replacing amendment, an amendment published in full mode after identify, an edited lot getting suggestions, a late alias, a late candidate while a one-lot Images session runs (the peer lot publishing while the question is open is task 9's), two decisions on the same identity with the first `match` item still pending, a Check again settling unchanged before the decision's `match` item is acknowledged and the mode reissued for the settled generation, an older search result arriving after a replacing amendment's question opens and being discarded, with Check again deferred, a replacing-amendment question opening between a `match` item's delivery and acknowledgement so the item is acknowledged as obsolete without applying its mode or a continuation, a second identity change between a decision and the resume, and an unrelated inbox item arriving while Research waits.

- **Verification:** intake tiers.

- [x] 4.1 RED: write the tests listed above. (Written alongside the implementation, and not every case; notes.md lists those left uncovered.)

- [x] 4.2 GREEN: implement them.

- [x] 4.3 Run the tiers. The identify-mode PG and process tiers ran locally on #306 at `a1871d04`: PG 762 of 765 passed (two failures passed when rerun alone, and the third, in `header-work.test.ts`, fails the same way on the trunk, as #306's body explains), and the process tier passed 150 with 7 skipped (its one failure passed when rerun alone). The full PG and process tiers passed in CI on #600 (merge head `70309e11`).

## 5. Media decoder ports and recipe `/2`

- **PR delivery:** PR-E1.

- **Outcome:**
  - recipe `/2`: BI-019's shared view recipe `bench-intake-view/1` (region, quarter turns, straightening of at most 15°) extended with hue-keeping light adjustments, with its contract, rendered by BI-019's `render_view` with the light step added;
  - `inspect_region`, `preview_images` and `match_logo` ported to TypeScript in the decoder as decoder operations, with the logo set bundled;
  - nothing calls them yet outside tests.

- **Scope:** `media-decoder/src/`, `contracts/src/media.ts` and the decoder's dispatch protocol, extending BI-019's view recipe and `render_view` rather than adding a second geometry path.

- **Prerequisites:** BI-019 PR-K, which adds the view recipe and `render_view`; no intake dependency of this change.

- **TDD approach:** parity tests against the skills' scripts' outputs on fixtures fail first, measured on the rendered crop pixels before labels, downscaling or encoding, for crop, turns and straightening, and for white balance's per-channel gains when the hue guard leaves them intact, with a neutral reference showing the cast reduced, a regression where the guard scales gains back so resistor bands shift at most 5°, and a recipe refused when it can't. Contrast, gamma and sharpening are luminance adjustments, exempt from parity, with coloured-pixel fixtures testing that hue is kept. They also include the corner guard, matcher top-1 on degraded logos, and grid labels in source pixels.

- **Verification:** decoder tests and contracts tests.

- **Risks and decisions:** the light-adjustment bounds are open; record the chosen bounds in `notes.md`. Recipe `/2` has no marks; marks belong only to BI-019's question figures.

- [x] 5.1 Read the guidelines, the decoder README, the skills' scripts and BI-019's view recipe and `render_view`. Generate parity fixtures from the scripts.

- [x] 5.2 RED: write the parity tests.

- [x] 5.3 GREEN: implement the ports and recipe `/2`.

- [x] 5.4 Run the decoder and contracts tests.

## 10. Image tools and the Images review

- **PR delivery:** PR-E2.

- **Outcome:**
  - `inspect_region`, `preview_images` and `match_logo` exposed as intake session tools over task 5's decoder operations;
  - `propose_images` publishing `images/1`, whose recipes carry no marks;
  - `preview_images` and `propose_images` rendering through the same `render_view` operation as BI-019's question pictures, with recipe `/2`'s light step;
  - the VM relay carrying the new tools' image replies within one aggregate per-run budget;
  - Processing › Images showing proposed crops to confirm, redo or crop in Capture;
  - `/7` image selections with a role, keeping one Part image and an ordered set of stock images per lot;
  - the synthetic lot driver publishing `images/1` through `propose_images`.

- **Scope:** `intake-server/src/media/`, `agents/tools/` and the relay in `agents/shared-vm/` (`evidence-request.ts`, `native-turn.ts`), and `frontend/src/components/processing/ProcessingImages.tsx`.

- **Prerequisites:** tasks 2 and 5.

- **TDD approach:** a test that an `images/1` recipe with a marks field is refused and that a derived crop never has marks drawn in; the tool scope tests, montage and logo-sheet replies framed and staged through the isolated relay's test harness with a test manifest (the packaged `/4` worker and dispatcher test is task 14's), two confirmed stock images both retained, a synthetic Images session publishing an accepted `images/1` recipe, and the frontend review tests fail first.

- **Verification:** intake tiers, frontend checks, and a demo video.

- [x] 10.1 RED: write the tool, relay and UI tests. (The server tool tests were written after the handlers, with a negative control; see notes.md.)

- [x] 10.2 GREEN: implement the tools, `propose_images` and the review.

- [x] 10.3 Run the checks, and record the demo video.

## 6. Outputs into records and approval, and validation before approval

- **PR delivery:** PR-F.

- **Outcome:**
  - proposed values on agent-made Parts, confirmed in Review, with each field from its owning stage;
  - preparation and execution consuming the lot binding that PR-C's Match decisions write, refusing a lot whose executable target disagrees with its current Match outcome;
  - app-proposed locations in Records › Locations for `/7` batches, with no Inventory ask box, and a confirmed location not yet in Capture retained as a location observation through a scoped read before it binds the lot;
  - confirmed images as the Part image and stock attachments;
  - gaps-mode update effects;
  - the Part image and gaps fill as new effect kinds in `bench-effects-plan/3`, build `bench-effects/3`, gated by `owned-fake-effects/3`, built and tested against the owned fake on a target with one deployment; the cutover from an earlier deployment is task 12 (PR-F2), and task 16 (PR-G2c1) builds its activation command and task 11 (PR-G2c) calls it at switch-on;
  - Match pass 3 as a preparation gate, recorded on the preparation and checked at approval, with a versioned list-read intent and result in the preparation journal;

- **Scope:** `contracts/src/records-projection.ts`, `contracts/src/manual.ts`, `intake-server/src/records/` and `review/`, `execution/effects/`, `inventory/transport.ts`, and the Review frontend.

- **TDD approach:** projection, preparation and effects tests fail first. They cover proposed and confirmed values, confirming a different MPN on a shared Part subject advancing each lot's identity and requesting a new search, its Match outcome resolved and the lot prepared again, never overwriting operator values, the existing-Part target, an add-stock lot blocked without a confirmed stock image and, when the Part has none, without a confirmed Part image, two confirmed stock images becoming two stock attachments end to end, 8 stock images on one lot accepted and a ninth blocked, a preparation at exactly 64 evidence versions (derived stock images, their originals and a Part image) accepted and one more blocked, with the manual preview, run and activity contracts and generated clients updated for more than ten attachments, and the full run read over HTTP after approval and execution of that largest plan, two lots targeting one image-less Part with different Part images blocked until one is chosen and then executed with one image effect, two lots filling one Part field coalesced when equal and blocked when different, a datasheet fill adding a "Datasheet" attachment from a retained PDF while a product page in the Part's `link` stays, a URL-only datasheet blocking the fill until the operator adds the file, a datasheet upload interrupted after its remote PK is retained settled through attachment verification, and one whose response is lost before the PK is retained left unknown and never uploaded again, a parameter fill creating a missing row and updating an empty one, each refused when a value appears before the send, the image effects on a created and an existing Part (including an image added to the existing Part after preparation, refused as a conflict), gaps-only effects, a gaps fill refused when the field was filled meanwhile (the race between that read and the update is documented, not prevented), a retained `/6` proposal shown only as an attribution and filling no proposed value, a retained `/6` lot prepared on the `/3` deployment keeping today's single attachment with no new effects, a confirmed location absent from Capture retained through a scoped read, and refused after a target-context change, refusal of the new effects on a deployment with only `owned-fake-effects/1` or `/2`, an entire `/3` add-stock run with its Part image, stock and stock attachment, a `/3` runner preparing and applying a new-location plan, retained earlier-version plans still executing, uncertain effects against the owned fake, the pass-3 block, its searches, including the category parameter mappings and any stock-by-PK status read, with the retained contribution-history check recorded separately as a local result, recorded as list-read intents and results (several pages, an empty result, an unavailable read, and the preparation read budget running out), a partial selection and a retained earlier-profile batch left ungated, stock found only by its canonical `nsn:` tag resolving its Part in pass 3, a Part appearing after a clear verdict blocking pass 3, an existing Part newly matching after a clear verdict blocking pass 3, stock the decision covered passing pass 3 unchanged while stock appearing after the decision blocks, a replacing-amendment question opened after preparation refusing the original approval, approval refused between an amendment's publication and its writer settlement, a no-searchable-key validation for an unidentified lot decided as new Part, replaced by a normal search once a strong key appears, a lot whose executable target disagrees with its current Match outcome blocked, a blocked preparation leaving the lot's Match outcome, stage eligibility and proposal currentness unchanged, preparation blocked without running pass 3 for a lot with a pending amendment, preparation blocked without validating a lot whose match question is open or whose interactive search is pending, leaving the question open, an intervening approval whose stock was never created blocking pass 3, with a link to the earlier run for the owning actor and a generic blocker with no run id or stock status for another actor or a rotated context, in the preparation API projection too, with the existing contribution-history issue redacted the same way so the whole blocked response names no inaccessible run (`review/prepare-selection.ts:398,433`), a preparation made on a `/6` lead refused at approval after an upgrade, an evidence-free batch prepared before `/7` activation refused at approval and accepted after a fresh preparation through Match, and approval refusing a preparation while a newer search is pending on the same identity, including an equivalent Check again, after it settles, or after a failed validation read.

- **Verification:** intake tiers including the execution tests, and frontend checks.

- [x] 6.1 RED: write the tests listed above.

- [x] 6.2 GREEN: implement them.

- [x] 6.3 Run the checks.

## 12. Effects cutover and read-only verification

- **PR delivery:** PR-F2, split from task 6 by Mitch on 2026-12-01. Its code is on `feat/agent-stage-inputs-outputs-effects-cutover`, branched from PR-F's work before the cutover was taken out; it lands after PR-F, rebuilt on PR-F's merge.

- **Outcome:** the effects runner's switch from an earlier deployment to the `/3` deployment of the same target, as the design's "Outputs into records and approval" describes: the approval fence under the target lock, the switch refused while an earlier write dispatch or write-capable recovery remains or an earlier writer's child hasn't exited, retirement of earlier runs with no attributable record, one physical writer per target across both builds, and a read-only verification entry point for earlier runs after the switch. Activating it is task 16's (PR-G2c1).

- **Scope:** `intake-server/src/execution/` (cutover, ownership and the verification entry point), `review/` (the fence at approval, the verify-only runner), and the deployment migration.

- **TDD approach:** a retained `/2` command settling through the real scheduler on its own runner before the `/3` deployment is activated, and that activation refused while an earlier run is queued, running, recovery-required or settled incomplete with a write-capable recovery (an effect to resume or an attachment to repair), and allowed when one, settled or recovery-required with a single attributed PK, offers only verification; an earlier run with no verifiable PK retired at cutover with its journal and history block kept; an earlier-version approval racing the cutover refused by the fence; activation waiting for the child's confirmed exit while an authorized request is held open and cancellation is requested; a completed `/2` run's `verify_effect` and `verify_attachment`, and a retained media plan's attachment verification, served after activation through the read-only verification entry point, with the old write activation revoked, `/3` active, and no mutation dispatchable from that path; and an entire `/3` add-stock plan with its Part image, stock and stock attachment run after a real `/2` drain and switch on the same target and gate. PR-F's review rounds 1–7 findings on the cutover (notes.md, task 12) are the regression list to carry.

- **Verification:** intake tiers including the execution and process tests.

- [x] 12.1 RED: write the tests listed above.

- [x] 12.2 GREEN: implement them.

- [x] 12.3 Run the checks.

## 7. Profile scaffold, instruction packs and guides

- **PR delivery:** PR-G1.

- **Outcome:**
  - the new profile row with base instructions, and per-stage packs written from the skills, in the stage-instructions table;
  - `read_guide` and `read_vocabulary`;
  - all of it reachable only through the test-only fixture switch; no configuration selects the profile yet.

- **Scope:** migrations for the profile row and its stage packs, `processing/session-policy.ts`, the guides, and the two tools in `agents/tools/`.

- **Prerequisites:** task 1. The pack wording can be drafted from wave 1, before task 1 merges.

- **TDD approach:** profile and guide tests fail first: the claim's stage-instructions digest check for `/4`, `read_guide` sections sealed with the profile, and `read_vocabulary` through the lookup interface PR-G1 settles (settled as both a search parameter and paging, recorded in `notes.md`).

- **Verification:** intake tiers.

- **Risks and decisions:** Mitch reviews the instruction wording; later PRs may revise a pack as their output contracts settle. Until PR-G2c activates `/4`, only tests seal it, so a later migration may replace its packs; from activation, a revision is a new profile.

- [x] 7.1 Draft the base and stage packs from the skills, including BI-019's guidance on attaching pictures to questions (the packs are digest-bound, unlike BI-019's `ASK_GUIDANCE`); get Mitch's review of the wording.

- [x] 7.2 RED: write the profile, stage-instructions and guide tests.

- [x] 7.3 GREEN: write the migrations, policy entry, guides, `read_guide` and `read_vocabulary`.

- [x] 7.4 Run the tiers.

## 16. Effects `/3` activation command and dev migration, refused until switch-on

- **PR delivery:** PR-G2c1, split from task 11 on 2026-12-11 (see task 11).

- **Outcome:**
  - a trusted operator command that activates a packaged target's `/3` effects deployment by wrapping task 12's seams: the approval fence (`execution/cutover-policy.ts`, `fenceEffectsCutover`), the switch (`review/cutover.ts`, `switchManualEffectsDeployment`), the `activation.json` replacement in the same gate directory, and the earlier runner restarted verify-only;
  - a `pnpm dev` migration that provisions the owned fake's `/3` deployment and moves the dev state to `owned-fake-effects/3` through the same seams (`intake-server/src/dev/setup.ts`), so dev exercises the path deployments use. Today `dev/state.ts:199` accepts only `EFFECTS_CAPABILITY` (`owned-fake-effects/1`), so the migration's starting point is the stock `/1` dev state, and the reader learns to accept `/3`;
  - **refused until switch-on.** Both the command and the dev migration check one build-time constant, `EFFECTS_ACTIVATION_ENABLED`, exported `false` from the command's module. While it is false, each refuses before it fences approvals, switches, replaces `activation.json` or writes the dev state, so a packaged target cannot cross the `bench-effects-plan/3` boundary on a PR-G2c1 build. Tests reach the enabled path only by passing `enabled: true` to the command's and the migration's functions against disposable targets and dev states; the operator entry point and `pnpm dev` pass the constant. Task 11 flips it to `true` in the switch-on build, which keeps Mitch's 2026-12-08 decision that the `/3` effects activation happens at switch-on, in the same build as the VM and local route move;
  - nothing calls the command or the dev migration: `pnpm dev` keeps `owned-fake-effects/1` and packaged deployments keep their current deployment until task 11's switch-on calls them;
  - provisioning checks before the switch, from task 12's open items in notes.md: the `/3` origin reaches the same inventory as the earlier deployment's (inventory identity across loopback spellings), and the earlier runner, the upgrade step and the switch mount the same gate volume;
  - independent of agent profiles: no session, input version or launcher profile changes. The deployment README's operator steps are task 11's, written when the command can run.

- **Why a build-time constant:** it needs no new persisted state, and no operator can set it early. The alternatives were rejected: an environment setting can be set on a PR-G2c1 build; checking the switched-on configuration would tie the guard to `configuredInputVersion`, which before task 11 reports `/7` only under the test switch `INTAKE_TEST_STAGE_INPUTS`, so setting the test switch would unlock packaged activation; and a persisted enable flag is one more stored fact with its own lifecycle.

- **Scope:**
  - the command over the existing seams in `intake-server/src/execution/` and `review/`, beside the retained-runner upgrade in `operations/retained-apply.ts`, with `EFFECTS_ACTIVATION_ENABLED` in its module;
  - `intake-server/src/dev/setup.ts` and `dev/state.ts` (the migration and the reader's `/3` acceptance; setup doesn't call the migration yet);
  - task 12's open item on a legacy gate missing an unsent create's witness, fixed here only if it blocks the switch and registered as a known issue otherwise; its open item that the cutover has no operator command is closed by this task.

- **Prerequisites:** task 12 (PR-F2).

- **TDD approach:** command and dev migration tests fail first.
  - **Refusal while disabled:** the operator entry point, with the constant as shipped, refuses on a target with a retained `/2` deployment and leaves the approval fence unset, the deployments unswitched, `activation.json` unchanged and the earlier runner as it was; the dev migration, as shipped, refuses and leaves the dev state file byte-identical.
  - **The enabled path, against disposable targets:** the command on a target with a retained `/2` deployment fencing approvals, switching, replacing `activation.json` in the same gate directory and leaving the earlier runner verify-only; the command refused, changing nothing, when the `/3` origin reaches another inventory or the gate volume differs; a rerun after activation changing nothing; and preparation after the switch offering the new effects while retained `/2` runs keep their verification.
  - **The dev migration, enabled:** a retained stock `owned-fake-effects/1` dev state, with a settled `/1` run, moved to `owned-fake-effects/3` with that run still verifiable; a fresh dev state starting on `/3`; a rerun on a `/3` dev state changing nothing; and a dev state naming `owned-fake-effects/2`, which `dev/state.ts` doesn't accept today, refused unchanged. If this task widens the reader to accept `/2`, it adds a `/2` migration test instead.

- **Verification:** intake tiers including the execution and process tests, and the dev setup tests.

- **Risks and decisions:** a target switched by the command writes `bench-effects-plan/3`, a format earlier builds reject. Because the shipped constant refuses every activation before task 11, only tests switch a target before PR-G2c, and the forward-only boundary stays at PR-G2c (design, "Rollout is forward-only").

- [x] 16.1 Read the guidelines, the execution architecture and task 12's notes. Decide whether the legacy-gate witness item blocks the switch, and register it as a known issue if it doesn't.

- [x] 16.2 RED: write the refusal, command, provisioning-check and dev migration tests.

- [x] 16.3 GREEN: implement the command, the dev migration, the reader's `/3` acceptance and `EFFECTS_ACTIVATION_ENABLED`, shipped `false`.

- [x] 16.4 Run the checks.

## 17. Drain fence and completion check, behind `VM_AGENT_DRAIN_ENABLED`, false until PR-G2c

- **PR delivery:** PR-G2c2, split from task 11 on 2026-12-11 (see task 11).

- **Outcome:**
  - `INTAKE_VM_AGENT_DRAIN`, read in `config.ts` by the API and the session worker, each of which sets the actor's persisted drain fence at start when it is true, so there is no window in which one child runs before the fence is written. The fence follows the design's "State for the cutover": a restart keeps it, and a false setting never clears it;
  - while the fence is set, no boundary creates or requeues a `/3` attempt: the Examine trigger's new lead, `onLeadIdentity`'s successor queueing, every settlement requeue branch below, Start, replacement, the resume sweep (`wakePendingSessions`, `agents/session/session-execution.ts:98-174`) and the wake on a new inbox item (`queueSessionResume`, `session-runner.ts:606-650`); a turn already running may finish and settles without requeueing, its pending items staying in the inbox; new evidence for a batch without a lead stays unprocessed for the trigger's scan after the switch;
  - each settlement branch in `runSessionTurn`'s `settle` (`agents/session/session-runner.ts`, on `main` at `0cc53251`) that sets a `/3` attempt `queued` has a fenced outcome:
    - the unstarted turn (`requeueUnstartedTurn`, lines 1621-1623, after `SessionCapacityUnavailable`): the attempt is parked with its input, inbox and turn count kept, since it never ran;
    - the provider admission retry (`requeueStartupTimeout`, lines 1624-1628, below `MAX_STARTUP_RETRIES`): the attempt is parked with its startup-timeout count kept, not retried;
    - the unread-inbox requeue (lines 1659-1663, `pending > 0`): the turn settles as it would with nothing pending, `waiting_input` with open questions and otherwise `finished`, and its items stay pending;
    - the owed-work continuation (lines 1666-1669, `turnOwed`): the turn settles without the continuation, `finished` or `waiting_input` as above, and the owed modes stay unspent;
    - the claim's own returns that leave an attempt queued are fenced too: a paused or archived batch (lines 1003-1018, 1224-1225) and the Inventory gate's wait (lines 1090-1113, `agents/session/claim-gate.ts:80-86`) park it; the paired-profile wait (lines 1045-1052) and the bounded slot wait (lines 1205-1212) leave it queued and claimable, so it counts against the drain until a `/3` worker of this build runs it;
  - the drain's completion check, derived from the database each time (design, "State for the cutover"): the actor has no retained `/3` work, meaning no `/3` attempt running, none queued unless parked, and every lane and agent slot of the actor free, reusing `agents/held-capacity.ts`; an attempt cancelled with an unconfirmed reap keeps the drain incomplete, and with no unfinished `/3` session the drain completes at once;
  - queued `/3` attempts that can't run (a paused or archived batch, an Inventory attempt whose gate fails) parked during the drain with their input and inbox kept, and not counted;
  - a restart-safe parking pass independent of normal dispatch. The resume sweep's queued scan skips paused and archived batches (`agents/session/session-execution.ts:175-203`), so an attempt whose workflow already ended never reaches the fenced claim's parking branch and would block the drain forever. The pass finds such attempts under the fence, ordered against a concurrent claim and pause, unpause and archive, so each is parked or claimed, never both;
  - the completion check as the shared admission prerequisite of a switched start (design, "Admission after the drain"): the API configured for `shared-vm-agent/4` with the drain setting off runs it before it listens and reports `web_ready`, and the session worker under the supervisor lock before its first claim, wake or sweep; each refuses to start while retained `/3` work exists, whether the fence is absent, set and incomplete, or set by an earlier launch, and the worker stamps a set fence completed once it passes; a genuinely fresh actor, with no retained `/3` work, starts as today;
  - `pnpm dev`'s `/3` drain phase: VM agents with tools and `INTAKE_VM_AGENT_DRAIN=true` serve `shared-vm-agent/3` with the fence set. The setting reaches both children through their real environment paths: the dotenv input allowlist (`SETTINGS` in `tooling/dev/environment.cjs`, which `developmentEnvironment` filters `.env` through); the API child's environment (`pnpm dev`'s `child('api', …)` call in `tooling/dev.cjs`, and `API_SETTINGS` through `apiEnvironment` in `tooling/dev/environment.cjs` for `dev:intake`'s API child in `tooling/dev/api.cjs`); and the session worker's environment, which `agentChildEnvironment` in `tooling/dev/stack.cjs` builds (called from `tooling/dev.cjs`);
  - with the setting off and no fence ever set, behaviour is unchanged;
  - inert before PR-G2c (regression: each real child entry point started with `INTAKE_VM_AGENT_DRAIN=true` and the shipped constant refuses and writes no fence): a build constant, `VM_AGENT_DRAIN_ENABLED`, ships `false`; while it is false both children refuse to start with `INTAKE_VM_AGENT_DRAIN=true`, writing no fence, and the admission check runs only with the constant true. On an actor whose fence is already set (a switch-on build rolled back mid-drain), both children of a build with the constant false refuse to start as `vm_agent_drain_fence_unsupported` before they admit or write anything, local stores included, so the fence is never ignored or cleared (regression: a retained fence and queued work, both children refused, nothing written to the database, the secrets directory, the blob root or the agent state root). The recover-only check (`pnpm agents:reap`) is never a drain launch: the launcher doesn't pass the setting and the worker's check mode sets no fence (regressions: the launcher's environment, and a check with the setting on leaves an unfenced actor unfenced). Tests reach the working path by passing `enabled: true`, as task 16's do; task 11 flips the constant in the switch-on build, whose first launch drains `/3` and whose second switches to `/4`.

- **Scope:**
  - `config.ts`; the dotenv input allowlist and `API_SETTINGS` in `tooling/dev/environment.cjs`; the API child's environment in `tooling/dev.cjs`; `agentChildEnvironment` in `tooling/dev/stack.cjs`; and the launcher's drain row in `tooling/dev/settings.cjs`;
  - a migration for the persisted fence and the parked mark (design, "State for the cutover");
  - the fenced boundaries: `processing/examine-trigger.ts`, `onLeadIdentity` in `processing/stable-identity.ts`, the settlement in `agents/session/session-runner.ts`, Start, `processing/session-replacement.ts` and the resume sweep in `agents/session/session-execution.ts`;
  - the completion check over `agents/held-capacity.ts`, and where the operator reads it (settled here and recorded in notes.md);
  - the parking pass, and when it runs (settled here and recorded in notes.md);
  - the admission check at both switched starts: the API's start in `intake-server/src/main.ts`, before `server.listen` and `web_ready`, and the worker's start in `agents/worker.ts` under the supervisor lock.

- **Prerequisites:** task 14 (PR-G2a).

- **TDD approach:** PG and process tests fail first.
  - **Scenarios:** retained `/3` attempts draining on a `/3` worker of this build; each fenced boundary refusing to create or requeue a `/3` attempt; evidence arriving during a running `/3` turn, which settles without requeueing and leaves its items pending, and on a batch without a lead, which stays unprocessed; the fence-only regression for "Chat during the cutover drain": chat and evidence for a finished `/3` lead staying pending under the fence, with no `/3` turn queued; a worker restart during the fenced drain keeping the fence and resuming the completion check; a restart with the setting changed to false before the drain completes keeping the fence, so a restarted `/3` worker still queues nothing; an attempt cancelled during the drain keeping it incomplete until its reap is confirmed; a cutover starting with a paused batch and a gated Inventory attempt, both parked and not counted, and the paused batch unpaused during the drain staying parked; a regression seeded with an already-ended workflow for a queued `/3` attempt on a paused batch, where the parking pass parks it and the drain completes without unpausing the batch; the drain completing at once with no unfinished `/3` session; each settlement branch above under the fence: an unstarted turn and a provider admission timeout each parked, a turn settling with unread items and one owing a continuation each left `finished` or `waiting_input` with nothing requeued; the admission check at both switched starts (`/4` under the test switch), each refusing before it admits work with retained `/3` work and no fence ever set (a queued claimable `/3` attempt and, separately, a held slot), with a fence set and the drain incomplete, and allowing once the drain completes, the worker then stamping the fence completed; the switched API refusing before `web_ready`, so it takes no Start; a genuinely fresh actor, with no `/3` work, starting both children as today; and the setting off with no fence ever set leaving every boundary as today.
  - **Seeded sequence test:** from a fixed seed, a generator interleaves chat and evidence arrival (for a finished lead, a running lead and a batch without a lead), Start, replacement, a turn's settlement, cancellation with its reap confirmed or left unconfirmed, a worker or API restart with the setting true or false, batch pause, unpause and archive, and an Inventory gate failure. It injects the fence being set (by an API or worker restart with the setting true) and Review mutations (an operator edit, chat, a lot removed and restored with Undo, a pause) at the claim, between the turn's real tool calls (each `read_inbox` and the acknowledgement it carries, `ask`, `reply` and the propose tools a `/3` turn uses), at the provider send, and at settlement before and after each requeue branch's decision, as well as between turns; the driver for the turn is the synthetic `/3` driver making those calls through the real tool handlers. After every step it checks: once the fence is set, no `/3` attempt is created, requeued or resumed; the fence stays set; no pending inbox item is lost or delivered to a `/3` turn that started after the fence; a parked attempt is never claimed; no settlement branch sets a `/3` attempt `queued` under the fence; the completion check reports complete exactly when no `/3` attempt is running, none is queued unless parked, and every lane and slot is free; and a switched start admits work only when it does. A failure prints the seed and the sequence; each bug found keeps a hand-written regression.
  - **Launcher tests:** `pnpm dev`'s `/3` phase under the drain setting; the setting accepted from `.env` through the dotenv input allowlist; and the value asserted at both child boundaries, in the API child's environment (`pnpm dev`'s and `dev:intake`'s) and in the worker's environment from `agentChildEnvironment`.

- **Verification:** intake PG and process tiers, and the launcher tests.

- **Risks and decisions:** the launcher's full "Drain then switch" acceptance (the second launch, with only the drain setting changed, serving `/4`) needs task 11's `/4` selection, so task 11 tests it; this task tests the `/3` drain phase. Once set, the fence has no abort: a drain started by mistake can only finish (design, "State for the cutover").

- [x] 17.1 Read the guidelines and the design's "Cutover" and "State for the cutover". Map every boundary that creates or requeues a `/3` attempt.

- [x] 17.2 RED: write the fence, settlement-branch, completion-check, admission, parking, sequence and launcher tests.

- [x] 17.3 GREEN: implement the setting at both children, the persisted fence and its checks at every boundary and settlement branch, the completion check, the admission check at both switched starts, parking with its independent pass and the launcher's drain phase.

- [x] 17.4 Run the checks, including the sequence test's seed search.

## 18. Retained-batch upgrade withdrawn

Mitch withdrew PR-G2c3 on 2026-12-12. Operators start fresh batches after the switch.

## 19. Start before a lead on a fresh batch

- **PR delivery:** PR-G2c4, split from task 11 on 2026-12-11 (see task 11).

- **Outcome:**
  - Start on a batch with no lead but evidence awaiting Examine (a pending quiet period or an uncovered ready original) waiting for the `/7` lead and a stable identity instead of queueing Research or Images;
  - an evidence-free batch's operator-added lots entering Match directly from their confirmed identifiers, with a later `/7` lead joining without changing their Match state;
  - still behind the test switch.

- **Scope:** Start, Examine evidence readiness and operator-lot routing through Match.

- **Prerequisite:** task 17.

- **TDD approach:** PG and process tests fail first.
  - **Scenarios:** On a fresh batch with evidence awaiting Examine, Start waits for the quiet period and a stable identity. With only operator-entered lots, Start routes their confirmed identifiers through Match. If photos arrive later, Examine joins without resetting Match. Cover both a pending quiet period and an uncovered ready original.
  - **Seeded sequence:** interleave Start, new evidence, identity publication and Match decisions. Check for duplicate work and preservation of existing Match state.

- **Verification:** intake tiers.

- [x] 19.1 RED: write fresh-batch Start, evidence-free Match and event-order tests.

- [x] 19.2 GREEN: implement Start before a lead and Match entry for evidence-free batches.

- [x] 19.3 Run the normal suite, focused PostgreSQL and process files, and the CI-sized sequence locally. Full PostgreSQL and process tiers run on the PR.

## 11. Activation and live requalification

- **PR delivery:** PR-G2c follows PR-G2c4. The live VM run was approved on 2026-12-11.

- **Outcome:**
  - the server's fallback profile switched to `synthetic-session/1` when `INTAKE_PROCESSING_PROFILE` is unset, and `pnpm dev`'s default `synthetic-session/1` moved from `/6` to `/7` inputs, each verified through its own entry point;
  - `/7` turned on for new leads of `shared-vm-agent/4` and of `synthetic-session/1` on the local synthetic driver, replacing the test-only switch `INTAKE_TEST_STAGE_INPUTS`; the paired bridge route keeps `/6`; a non-secret route setting shared by the API and the worker decides whether the API seals `/7` (local only), and `/7` inputs record it, while unbound `/6` inputs claim on either route as today; process tests cover worker-created leads and API-initiated replacement on each route, retained `/6` attempts on both routes, and a `/7` input refused by a bridge worker at claim;
  - VM agents moved to `shared-vm-agent/4` with `/7` inputs, in the same build as the local route, after task 17's `/3` drain: `tooling/dev/` selects `/4` for VM agents with tools when the drain setting is false;
  - the switched worker refuses every wake or sweep that would requeue a finished `/3` attempt, including when direct `/4` admission found no unfinished work or held slots and no drain fence existed. Test chat and ready evidence arriving after that admission and a subsequent worker restart. Pending inbox items stay pending and admission still passes;
  - the route setting and profile defaults in the Compose files and the deployment README;
  - the `/3` effects activation at switch-on, in the same build as the VM and local route move (Mitch's 2026-12-08 decision): `EFFECTS_ACTIVATION_ENABLED` flipped to `true`; both call sites run only in the switch phase, never in an `INTAKE_VM_AGENT_DRAIN=true` launch of the same build (design, "Effects activation at the switch"): `pnpm dev`'s setup, given the drain setting in its environment (`setupEnv` in `tooling/dev.cjs`), runs task 17's admission check and then task 16's dev migration before it starts the API and the worker, so a retained stock `owned-fake-effects/1` dev state moves to `/3` and a fresh one starts there; and the packaged switch-on sequence, after the drain completes and the `/3` API and worker stop, runs task 17's admission check and then task 16's command, stopping unchanged while the check fails, before it starts the switched API and worker, with the deployment README's operator steps for it;
  - the packaged activation entry point safe on its own: once enabled, task 16's command runs task 17's admission check itself and refuses in a drain launch, before any mutation, unless the checked switch-on sequence is made the only packaged entry point (the delivery PR chooses and records it in notes.md). Calling the command directly during the drain or with retained `/3` work changes nothing;
  - one resolved launch plan for `pnpm dev`: setup and both children take the same resolved profile, route and drain phase. Today a source-change reload reruns setup against the changed source and restarts the children with the launch's original resolution (`tooling/dev.cjs:637-665`, resolved at `:209-212` and `:422`). A reload whose plan would cross the cutover boundary is refused and needs a fresh launch;
  - the activated UI checked on the real configuration: the popover's Match row (task 15) and a `/7` lead's session drawer, live once `/7` is on;
  - a live requalification on Claude and Codex in the VM, which is this change's acceptance test.

- **Scope:**
  - `config.ts` (the fallback and the route setting) and every caller of `configuredInputVersion` (`processing/stage-policy.ts`), which reads the route setting instead of the test switch;
  - the route recorded in `/7` inputs, and the bridge worker's claim check;
  - `tooling/dev/`: `/4` once the drain setting is false; the route setting through the dotenv input allowlist (`SETTINGS` in `tooling/dev/environment.cjs`), the API child's environment (`pnpm dev`'s `child('api', …)` in `tooling/dev.cjs`, and `API_SETTINGS` for `dev:intake`) and the worker's environment from `agentChildEnvironment` in `tooling/dev/stack.cjs`;
  - the effects call sites: `EFFECTS_ACTIVATION_ENABLED` and the entry point's own checks in task 16's command module, the dev migration's call in `intake-server/src/dev/setup.ts` and the drain setting in `setupEnv` in `tooling/dev.cjs`, and the packaged switch-on sequence and its README steps;
  - the runners task 16's activation leaves (limits it recorded in notes.md): `pnpm dev` starts the earlier deployment's verify-only runner from the migrated dev state's `verifyRunnerConfigPath` beside the `/3` writer, since `tooling/dev.cjs` starts one runner from `runnerConfigPath` today; the packaged sequence restarts Apply from the command's `/3` configuration and runs the earlier deployment verify-only from its verify-only configuration, with a Compose entry for the command (`pnpm apply:activate-effects`) that mounts the same `apply-gates` volume and passes the operator's `--confirm-inventory` for a retained `[::1]` or `localhost` origin
  - the launch plan shared by setup and both children, and the source-change reload in `tooling/dev.cjs`;
  - the Compose files and the deployment README defaults;
  - the live harness.

- **Prerequisites:** tasks 1–10 and 12–17 and 19; Mitch's go-ahead for the live run (given 2026-12-11).

- **TDD approach:** activation tests fail first.
  - **End to end:** the default local configuration with the fixture switch removed running through the default synthetic driver (it forms a lot, reaches Match through the owned fake's list routes, calls `preview_images` and gets the render back, and publishes accepted stage outputs).
  - **Effects at switch-on:** an integration test drives `pnpm dev`'s real setup from a retained stock `owned-fake-effects/1` dev state and asserts the dev state is on `owned-fake-effects/3` before the API accepts its first Start and before a worker claims; a second drives the packaged switch-on sequence on a disposable target with a retained `/2` deployment and asserts the `/3` deployment is active, with the earlier runner verify-only, before the switched API and worker accept work, and that its drain step leaves the deployments, `activation.json` and the approval fence unchanged; a third runs the switch phase with retained `/3` work and asserts that `pnpm dev`'s setup and the packaged sequence each stop before activating anything; a fourth invokes the shipped packaged entry point directly, outside the sequence, during the drain and again with retained `/3` work, and asserts each refuses with the fence, the deployments and `activation.json` unchanged.
  - **Reload across the cutover:** a running pre-switch `pnpm dev` launch serving `/3` reloaded into the switch-on build is refused before setup migrates anything, with the dev state and both children's profile unchanged, and a fresh launch then switches.
  - **Drain then switch, in full:** two `pnpm dev` launches of the switch-on build with VM agents, sessions and VM tools on and a retained stock `owned-fake-effects/1` dev state, the first with `INTAKE_VM_AGENT_DRAIN=true` serving `/3` with the fence set until the drain completes, and the dev state byte-identical through it; the second with only the drain setting changed to false, its setup moving the dev state to `owned-fake-effects/3` before the API reports `web_ready` and before the worker claims, then serving `/4`, each through the session worker.
  - **Fallback through the server's own entry point:** a direct server start with `INTAKE_PROCESSING_PROFILE` unset seals `synthetic-session/1` `/7` on the local route, independent of `pnpm dev`.
  - **Build constants flipped:** the switch-on build has `EFFECTS_ACTIVATION_ENABLED` and `VM_AGENT_DRAIN_ENABLED` true.
  - **Child environments:** the profile and route values asserted at both child boundaries, the API child's environment and the worker's from `agentChildEnvironment`, with the route accepted from `.env` through the dotenv input allowlist.
  - **Frontend:** the frontend typecheck, lint, tests and build on the switch-on build, without repeating task 15's popover component tests.
  - The live run is manual evidence.

- **Verification:** intake tiers, frontend checks, and a demo video of the activated UI on the real configuration (`pnpm dev`'s defaults after the switch, VM agents on `/4`): a `/7` batch's Match row in the activity popover and a `/7` lead in its session drawer. It doesn't repeat task 15's popover demo. Then live runs on `bench-agent-m1-local` on Claude and Codex, recorded on the PR. They cover an exact match decided before research, a house-numbered item identified then matched, and Images producing a Part image.

- **Risks and decisions:** the live run is a sample, not a guarantee.

- **Numbering:** 11.4 and 11.5 moved to task 14 (14.4 and 14.5) and are not reused; 11.6 and 11.7 were added by the 2026-12-11 split's review, and the live run, 11.3, stays last.

- [x] 11.1 RED: write the activation, route, effects switch-on, direct entry point, reload, drain-then-switch and child-environment tests.

- [x] 11.2 GREEN: implement the default profile change, the route setting, `/7` activation and the launcher's `/4` selection.

- [x] 11.6 GREEN: flip `EFFECTS_ACTIVATION_ENABLED` and `VM_AGENT_DRAIN_ENABLED`, and in the switch phase only, after task 17's admission check, call task 16's dev migration from `pnpm dev`'s setup and its command from the packaged switch-on sequence, guard the packaged entry point itself, refuse a reload across the cutover, and write the deployment README's operator steps.

- [x] 11.7 Run the checks, including the frontend checks, and record the demo video of the activated UI.

- [x] 11.3 Run live with Mitch's go-ahead (given 2026-12-11), and attach the evidence to the PR.

## 8. The brief on the session page

- **PR delivery:** PR-H.

- **Outcome:** the brief as the first, collapsible item of a session's conversation, with corrections marked.

- **Scope:** where the history read places each brief (`briefs`, beside its entries), the brief's own read (`…/attempts/:attemptId/brief`; see notes.md), and the session page in `frontend/src/components/processing/`.

- **TDD approach:** read and component tests fail first, including a `/7` history response placing the sealed brief, its read, and an earlier-version response keeping its existing shape.

- **Verification:** intake tiers (`pnpm db:intake test`), frontend checks, and a demo video.

- [x] 8.1 RED: write the history-read and component tests.

- [x] 8.2 GREEN: implement them.

- [x] 8.3 Run the checks, and record the demo video.

## 9. Multi-lot Research and Images sessions

- **PR delivery:** PR-I1. The Processing read and session views are task 13's (PR-I2).

- **Outcome:**
  - an attempt binds 1 to N lot jobs of one stage and mode (`processing_attempt_lot`), each lot job pointing at the attempt that holds it;
  - the claim groups queued lots that Match allows, oldest first, up to the attempt's sealed cap, and seals the group into the `/7` input;
  - "Lots per Research session" (default 5) and "Lots per Images session" (default 8), integers 1–20, in the agent settings and Settings › Agents › Sessions, sealed per attempt;
  - one brief section per lot within the budget split, and `read_lot` scoped to the group;
  - typed proposals naming a lot of the group;
  - per-lot Match waits and identify pauses inside a running session;
  - revisions, `match` items and answers routed to the lot's own lineage, which the session holding the lot reads with its group lineage, and a lot released and requeued when its identity changes after the claim;
  - each lot's inbox items kept on its own job lineage, its per-job cursor serving as the per-lot cursor; the group lineage carrying only lot releases (`lot_left`), `match_hold` and drawer chat; batch instructions reaching a group's conversation once per lot, deduplicated by instruction id;
  - per-lot retry after a session failure (each unfinished lot requeued once as unclaimed, and left Failed until Start fresh if its next group also fails), Start fresh moving one lot, and one slot per session;
  - a durable dispatch and recovery path for unclaimed lot jobs in a new `unclaimed` job state with a nullable current attempt, and a versioned Start and Start fresh receipt that may name no attempt;
  - the group's lineage and attempt as the authority for session liveness, resume, recovery, settlement and capabilities, with capability and handler checks projected to the lot through active membership.

- **Scope:** `contracts/src/agents.ts` and `processing.ts`; `processing/session-attempts.ts`, the claim in `agents/session/session-runner.ts` and `session-execution.ts`; the job-keyed constraints in migrations 0006 and 0018; a migration adding the group lineages (`agent_session_lineage`), the memberships (`processing_attempt_lot`), `processing_lot_group`, the nullable current attempt and the `unclaimed` job state; per-lot inbox reads in `agents/tools/inbox.ts`; inbox routing; `processing/session-replacement.ts`; `frontend/src/components/settings/` (the Settings › Agents › Sessions steppers).

- **TDD approach:** PG and process tests fail first. They cover:
  - grouping by stage, mode and cap
  - the cap taken from sealed settings after a settings change
  - a lot that is waiting, superseded or stale left out of a claim
  - an unclaimed job superseded by a regroup under the claim lock with no attempt, and the lot requeued as unclaimed by a fresh identity
  - a per-lot pause in identify mode while the session works on another lot
  - a late candidate from a match-note alias on an unchanged identity revision holding one lot's membership while a peer lot publishes, with the `match_hold` item observed reaching the active turn ahead of pending chat for that lot, leaving its per-lot cursor unchanged and never waking a parked group
  - an amendment releasing an Images lot while its peer keeps running, and the lot joining a later group once Match allows it
  - release and requeue on an identity change after the claim
  - per-lot retry after a failure: each unfinished lot requeued once as unclaimed, and a lot whose next group also fails left Failed until Start fresh
  - a batch instruction reaching a group's conversation once per lot, deduplicated by instruction id
  - Start fresh on one lot
  - `read_lot` refusing a lot outside the group
  - a proposal naming another lot refused
  - Examine still proposing for any live lot of its batch
  - one slot per session
  - a restart between queueing an unclaimed lot and its claim
  - a cancel racing a claim with each side winning, a cancel before a retry claim, and a lot failing before claim
  - a release revision reaching a parked original group while the released lot carries its pending items
  - a Start command retried before and after its lot is claimed
  - releasing or starting fresh on the anchor lot while a peer publishes and settles, then parks, receives an answer and resumes
  - a held lot's own later `match` item leaving its earlier chat deliverable
  - a declined earlier delivery stopping that lot's delivery before its later mode change
  - a lost `read_inbox` response and an interrupted steered turn redelivering a lot's unacknowledged items in order, a crash after an acknowledgement commits, both before the turn settles and after it settles but before dispatch, keeping its mode and resuming from the continuation, through an actual supervisor restart with a confirmed reap (dispatched) and an unconfirmed one (still waiting with the slot occupied), with a `match` item's mode applied only with its acknowledgement
  - a decision acknowledged as the session's last inbox item, and one acknowledged while a held peer lot's chat is pending, each persisting a continuation so the same session publishes under its new mode without another message
  - a self-amendment keeping a lot in its group and a peer's amendment releasing it
  - a second amendment published before the first is applied refused as correctable, then accepted against the applied revision its `revision/2` delivered, in one mode with no intervening `match` item
  - a second amendment after the same session changes mode, pinned to the revision its `match` item delivered, with the first amendment staying current and its MPN and manufacturer still in the merged identity and Match's search
  - a held Images lot decided as already imported ending its membership while its peer continues, and the group settling when it was the last active member
  - an identify group whose lots get different decisions, including lot A skipped by add stock while lot B keeps identifying
  - a question answered for a non-anchor lot and that lot moved while a peer runs
  - a held lot's chat at sequence 10 with a runnable lot's answer at 11
  - an observation notice for a held lot of a finished Images session staying pending
  - an all-held group staying parked, and woken by one lot's decision
  - a cancel racing a claim and cancelling the anchor lot while a peer runs
  - two claimers racing, and a restart between queueing and claim, run with the deployed runner and `agent_writer` roles, with group creation on the `agent_writer` connection
  - a group whose combined evidence passes 64 media versions
  - the synthetic lot driver reading and proposing for every lot of its group, a cross-lot citation refused, an Images recipe for lot A over evidence exclusive to lot B refused, shared evidence accepted, and a proposal after release refused
  - Frontend tests cover the settings fields.

- **Verification:** contracts tests, intake PG and process tiers, and frontend checks.

- [x] 9.1 Read the guidelines and the `bi-016-settings-debug-mode` settings pattern. Map every reader of a job's current attempt and of a lineage's single subject, including BI-019 task 13's answer delivery (the answer's inbox item, the acknowledgement log and its read time) and task 14's figure scope check.

- [x] 9.1.1 Keep BI-019's answered-question delivery truthful for groups: a lot's answer item that moves with a released lot keeps its answer identity and its first read time, and per-lot cursor advances are logged in the same interval log; an `ask` figure must cite evidence in the named lot's scope, as proposals must. Extend the moved-lot answer and cross-lot citation tests to the Answered card's delivery and to figures.

- [x] 9.2 RED: write the tests listed above. (Written alongside the implementation, and not every case; notes.md lists those left uncovered.)

- [x] 9.3 GREEN: implement the group model, claim, settings and their steppers, brief sections, routing, release, retry and recovery.

- [x] 9.4 Run the checks and record the settings demo.

## 13. Lot groups in the Processing read and session views

- **PR delivery:** PR-I2, after PR-I1.

- **Outcome:**
  - the Processing read showing unclaimed lots as waiting for a session, before claim, and the groups that hold claimed lots, with lot status from lot jobs;
  - session rows and pages naming the lots they serve, adapting BI-019's one-subject rows and drawer after its PR-G;
  - one group giving one row and one slot in the totals.

- **Scope:** the Processing read (`processing/read.ts`, left-joining through the nullable current attempt) and the session reads; `frontend/src/components/processing/` session rows and page.

- **Prerequisites:** task 9; BI-019 PR-G.

- **TDD approach:** read and frontend tests fail first. They cover an unclaimed lot shown waiting for a session, a group's lots named on its session row and page, and one group giving one row and one slot in the totals. Frontend tests cover the session rows.

- **Verification:** intake tiers, frontend checks, and a demo video.

- [x] 13.1 RED: write the read and frontend tests.

- [x] 13.2 GREEN: implement the Processing read and the session rows and pages.

- [x] 13.3 Run the checks, and record the demo video.

## 14. The VM stage profile, behind the test switch

- **PR delivery:** PR-G2a.

- **Outcome:** `shared-vm-agent/4` runs on the VM on both providers when an input seals it, which only tests do until PR-G2c: admitted wherever a profile is checked, with web access as `/3` has it, image tools through the decoder dispatcher (or, locally, the shared decoder owner), and the relay acknowledging each lot's items. Nothing a launcher or environment file sets selects it yet.

- **Scope:**
  - admission, which is spread across the profile gates rather than `session-admission.ts`: `processingConfig` (`config.ts`), the bridge configuration and driver map (`agents/session/session-worker-main.ts`), and the tool-worker route in `agents/shared-vm/coordinator.ts`, `guest-turn.ts` and `tool-worker.ts`;
  - the web-policy gates for `/4`, changed together and matching `/3`: `webAccess()` in `processing/session-policy.ts` and its readers (queueing's sealed web setting in `session-attempts.ts`, readiness and so the Settings › Agents Web research switches, `WebResearchForm.tsx`, `main.ts`, the history read and the session runner), sealed public-page access in `agents/shared-vm/turn-policy.ts`, and protected origins in `protected-hosts.ts`;
  - `/4`'s pack web lines revised to the VM's current tools (provider web search, Claude's `WebFetch`, `curl` under the per-turn egress policy) before any configuration seals `/4`, for Mitch's review of the wording;
  - the worker image and deployment: the VM runner image with the extended image relay (`tooling/deployment/images/runner.Dockerfile`), and the decoder dispatcher socket and pinned decoder image mounted read-only into the coordinator, with image tools refused when no socket is configured; the local launcher (`tooling/dev.cjs`, `tooling/dev/stack.cjs`) gives the session worker the pinned image and selects the host's shared local decoder owner, which the media worker's decodes also use, so one slot limit covers both;
  - the VM release acknowledgement in `agents/shared-vm/native-turn.ts`, `tool-client.ts` and the coordinator, for the `/7` view release, with a bounded hold that fits the coordinator's concurrent relay turns;
  - `/4` in the launcher's session-worker profiles (`tooling/dev/settings.cjs`, `tooling/dev/profile.cjs`), not yet selected by default.

- **Prerequisites:** tasks 1–10, 12 and 13; BI-023 PR-F.

- **TDD approach:** admission tests fail first, with a paired `/4` turn with sealed web on and off, each from an input sealed by normal queueing, Settings › Agents enabling the Web research switches when the actor serves `/4` (readiness and `WebResearchForm`), and a protected origin refused, the VM release acknowledgement through the isolated relay (guest staging failing after the view commits, a response write failing after staging succeeds, an immediate citation behind a delayed acknowledgement, an acknowledgement whose commit is delayed past the bound, and an acknowledgement that never arrives, which leaves the view uncitable and the turn running), and a packaged coordinator running an image tool through the dispatcher and refusing it without the socket. Tests for 14.4 and 14.5 cover a Match hold landing while a turn waits for a peer, and a lot group's VM turn whose provider accepts one lot's items and not another's.

- **Verification:** contracts tests, intake PG and process tiers, frontend checks (the Web research switches).

- [x] 14.1 RED: write the admission, web-gate, image-tool and release acknowledgement tests.

- [x] 14.2 GREEN: admit `/4` in every gate, add its web gates and revised pack web lines, mount the decoder socket, and add the release acknowledgement.

- [x] 14.3 Run the checks, and get Mitch's review of the revised pack wording.

- [x] 14.4 The shared-VM send path re-checks Match holds at the real send point, after the coordinator acquires a peer, serialised against Match changes (was 11.4).

- [x] 14.5 The VM relay reports each item the provider accepted, per lot, so a lot group's turn on the VM acknowledges each lineage through its accepted prefix (was 11.5, deferred from PR-I1's review round 2).

## 15. Match within Examine and Research in the activity popover

- **PR delivery:** PR-G2b.

- **Outcome:** the activity popover and the masthead chip show a Match batch's Match work within its Examine and Research rows, as the design's "Match in the activity popover" describes (Mitch's decisions of 2026-12-10, canvas board `ActivityPopoverMatch`, design log M1 at v242). A Match batch shows three rows, Examine, Research and Images; an earlier batch keeps its four, Inventory included. Today the popover lists a fixed Examine, Research, Images, Inventory (`frontend/src/header/workSegments.ts`) and neither read it uses says whether a batch goes through Match.

- **Scope:**
  - contracts: a shared `MatchWork` object, optional `match_work` on the header read's `batch_steps` entries and on the attention read's `processing`, present only for a Match batch;
  - intake server: one helper for a lot's owning stage, one for whether its Match has settled, and one that builds `MatchWork` from `batchMatchIn` and the batch's current jobs, used by `header/processing.ts` and `attention/projection.ts`;
  - frontend: `workSegments.ts`, `ActivityPopover.tsx`, `StageRow.tsx` and `ActivityIndicator.tsx`.

- **Not in scope:** Something else follow-ups, provisional answers and any other Match with Examine behaviour (the follow-up change "Match with Examine"); counts of lots matched or of existing and new Parts (Mitch chose none).

- **Prerequisites:** BI-019 PR-F (merged).

- **TDD approach:**
  - intake PG tests fail first: both reads carry `match_work` for a Match batch and omit it for an earlier one; a lot's Match counts under Examine until its Research has run and under Research after, an identifying lot under Research; `unsettled` counts a live lot with no Match row or one not clear or decided; `held` counts, per successor stage and split into a match choice and other Match work, the lots that stage hasn't finished that Match holds it for; ownership survives a requeue; a retired lot counts nowhere;
  - frontend tests fail first: three rows for a Match batch and four for an earlier one, mixed in one popover and the chip; the owning row Waiting for you with the question reason, Working with the sheen while searching, Waiting for you for a search that couldn't run, each linking to Processing › Match; Research and Images Queued for held lots; one cause sets each row's state, pill, reason and link; an open batch with only Match work shows its rows and bars; Examine's share and done counting only settled lots.

- **Verification:** intake `tsc`, the PG files covering both reads, contracts check, frontend checks, and a demo video.

- [x] 15.1 RED: write the read and popover tests.

- [x] 15.2 GREEN: implement Match within Examine and Research.

- [x] 15.3 Run the checks, and record the demo video.

## 20. Sync specs and archive

- **PR delivery:** PR-Z, the change's final PR, after PR-G2c (the last implementation PR) and every other PR have merged and Mitch has accepted the live evidence.

- **Outcome:** `tasks.md` reconciled, the delta specs reconciled with the specs other changes synced and then synced, the final open items recorded, the change archived and the index links updated, in the order [docs/openspec.md](../../../../docs/openspec.md) "Final step: sync and archive" sets. BI-022's Done rests on the merged implementation (every PR before PR-Z) and Mitch's acceptance of the live evidence, not on PR-Z's own merge, so 20.1 can reconcile the lifecycle line before the sync and PR-Z updates only the archive links. This task holds the reconciliation steps that the "Delivery evidence and lifecycle follow-up" list carried before 2026-12-11.

- **Scope:** `tasks.md` and `notes.md`, the delta specs under `specs/`, the main specs the sync writes, the archive move and `docs/PLANNED_FUNCTIONALITY.md`.

- **Prerequisites:** task 11 and every other task, with their PRs merged; the live evidence accepted.

- **Approach:** documentation only, so no RED step: the checks are the overlap check, strict validation and the Markdown checks. Obey any hold Mitch places on the archive; the `openspec-archive-change` skill asks its own sync and archive questions.

- **Verification:** `pnpm openspec:overlap --change bi-022-agent-stage-inputs-outputs`, `pnpm exec openspec validate bi-022-agent-stage-inputs-outputs --strict` before the archive, `pnpm lint:markdown`, `pnpm format:check` and `pnpm test:known-issues`.

- [x] 20.1 Reconcile `tasks.md`: check every line outside this task whose action has already happened, and stop and ask Mitch about any that hasn't.

- [x] 20.2 After `bi-019-improve-agent-interaction` syncs: this change's "Step page pattern" block was taken out of its delta on 2026-11-24 so both changes pass the overlap gate meanwhile; "Processing › Match" carries the Match exception. If the synced step page pattern still says every step has a session drawer, add a MODIFIED "Step page pattern" on the synced text in full, keeping its plural questions and backdrop dismissal and adding the Match exception.

- [x] 20.3 After `bi-020-polish-ui-styling-and-loading` syncs, add a modified app-settings "Agent settings section" on its synced text that enables the Web research switches for `shared-vm-agent/4` as for `/3`.

- [x] 20.4 After BI-019 syncs, reconcile the deltas with its specs in one pass: apply 20.2; add a modified `Non-blocking questions with assumptions` on BI-019's text that tells agent questions from Match questions; and carry BI-019's change to the pipeline's quantity-question scenario, keeping Examine working on its assumption while Research for a `/7` lot still waits for Match.

- [x] 20.5 Run `pnpm openspec:overlap --change bi-022-agent-stage-inputs-outputs` and resolve what it reports.

- [x] 20.6 Sync the delta specs, after BI-019's (both edit `processing-workspace`, `processing-agent-sessions` and `processing-stage-pipeline`), and confirm none is left pending.

- [x] 20.7 Record the final open items in `notes.md`, each open item about merged behaviour with its known issue.

- [x] 20.8 Archive the change, and update BI-022's OpenSpec link in the index, and every other index entry that links into this change. BI-022's status is already Done from the lifecycle line, reconciled in 20.1.

## Delivery evidence and lifecycle follow-up

- [x] PR-0: review the plan read-only, fix findings, publish, CI green, merge.
- [x] PR-A to PR-I: each implemented, reviewed at its exact head, published (with a demo where the UI changes), CI green and merged, in the order the PR delivery map's prerequisites allow, with PR-G2c the last implementation PR. PR-H needs only PR-A and BI-019 PR-E and can merge at any point after them.
- [x] PR-G2c4 (#793) reviewed, CI green and merged following PR-G2c1 (#669) and PR-G2c2 (#755).
- [x] PR-G2c: published with a demo of the activated UI, and the live requalification on `bench-agent-m1-local` (Mitch's go-ahead given 2026-12-11) on Claude and Codex, its evidence attached to the PR and accepted by Mitch.
- [x] Update BI-022 as PRs merge. It is Done once every implementation PR (PR-0 to PR-G2c) has merged and Mitch has accepted the live evidence; PR-Z's merge is not a prerequisite, and PR-Z checks this line in 20.1 before the sync.
- [x] Mark design log D43–D46 Built.
