# Implementation and delivery tasks

## Plan context

- Change name: `bi-077-move-agent-profiles-to-stage-inputs` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-011-remove-unused-legacy-code`](../bi-011-remove-unused-legacy-code/) follows this change; [`bi-010-assess-native-session-admission`](../bi-010-assess-native-session-admission/) keeps the host profile `native_unverified`; BI-071 PR-B, BI-072 and [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/) must keep host packs in step (design D3); BI-078 to BI-080 (draft PR #1143) wait for this change. See the [proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md), deltas for [`development-launcher`](specs/development-launcher/spec.md), [`processing-agent-sessions`](specs/processing-agent-sessions/spec.md), [`processing-stage-pipeline`](specs/processing-stage-pipeline/spec.md) and [`shared-vm-execution`](specs/shared-vm-execution/spec.md), and [notes.md](notes.md) for Mitch's decisions.
- Reuse decision: no package. Reuse the stage pipeline and `shared-vm-agent/4`'s texts with a fixed list of host edits (design D3).

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

Task 1 (a contracts-only PR) was folded into tasks 2 and 4 after review round 1, so each contract change ships with its readers (design D2). The task numbers are kept so references stay stable.

| Task | Type                     | Outcome                                                                                                   | Prerequisites         |
| ---- | ------------------------ | --------------------------------------------------------------------------------------------------------- | --------------------- |
| 2    | Contract, server, migration | `native-agent/3` with its contract variant and every reader, rows, digests, parity test, predicate, driver, web-source rule | None        |
| 3    | Server behaviour         | The host tool server records a host session's photo release after the reply is written                   | 2                     |
| 4    | Contract, server, guest, tests | The synthetic bridge seals and runs `/7` with lot groups and releases; one run-route rule; the guest checks the route (#506); fixtures keep `/6` through a test-only field; VM image rebuilt | None |
| 5    | Configuration, harness, docs | Every configuration seals `/7`; retired profiles and switch refused at every entry point; smoke on `/4`; docs; wipe | 3, 4      |
| 6    | Sync and archive         | Specs synced and change archived                                                                          | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                  | Task/checklist coverage | Why this boundary is sensible                                                                                                         | Prerequisites and merge order    | Base, branch and subject                                                                                                                                                                   | Verification and merge gates                                                                                                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR-B   | The host stage profile (size L): contract variant and its readers, migration, predicate, release point, web-source rule; selectable by `INTAKE_PROCESSING_PROFILE=native-agent/3` only | 2, 3 | A host `/7` session is only correct with its release and rule, and the contract variant does not typecheck without its readers; the launcher is not switched yet | None; any order with PR-C | Base `main`; branch `feat/bi-077-move-agent-profiles-to-stage-inputs-host`; subject `feat(bi-077-move-agent-profiles-to-stage-inputs): add the host stage profile` | `pnpm contracts:check`, `pnpm typecheck`, frontend typecheck, `pnpm test`, `pnpm lint:readability`, `pnpm test:obligations`, the named integration and functional files with `pnpm db:intake test:files`, full PostgreSQL and functional tiers in CI, review, CI green |
| PR-C   | The synthetic bridge on `/7` (size L): route contract and readers, run-route rule, lot groups across the bridge, release, guest check closing #506, fixture field, test moves, VM image rebuild notes | 4 | One seam (coordinator, guest, claim) and the fixtures that depended on the bridge meaning `/6`; independent of the host profile | None; any order with PR-B | Base `main`; branch `feat/bi-077-move-agent-profiles-to-stage-inputs-bridge`; subject `feat(bi-077-move-agent-profiles-to-stage-inputs): run synthetic bridge sessions on stage inputs` | As PR-B, plus `pnpm test:deployment:smoke` on a rebuilt image |
| PR-D   | The cutover (size M): launcher and server select only `/7` profiles, the retired switch and profiles refused at every entry point, smoke and paired flow test on `/4`, docs, BI-010 text, wipe | 5 | The single point where `/6` stops being reachable; docs and harnesses change with the behaviour they describe | PR-B and PR-C merged | Base `main`; branch `feat/bi-077-move-agent-profiles-to-stage-inputs-cutover`; subject `feat(bi-077-move-agent-profiles-to-stage-inputs): seal stage inputs under every profile` | `pnpm test`, `pnpm test:tooling`, `pnpm docs:check`, the named functional files, `pnpm test:deployment:smoke` (default and controlled), full tiers in CI, review, CI green; wipe instructions in the PR body |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                                  | 6 | Closes the change once all delivered work has merged | Every other bundle merged | Base `main`; branch `docs/bi-077-move-agent-profiles-to-stage-inputs-archive`; subject `docs(bi-077-move-agent-profiles-to-stage-inputs): sync specs and archive` | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge |

Each PR also gets local review rounds before it is marked ready, exact-head review and the merge decision, as `apply.md` describes; those are not checkboxes here.

## 2. The host stage profile

- PR delivery: PR-B.
- Outcome: a server configured with `native-agent/3` seals `/7` inputs with the host packs and guides and runs them on the host driver; its texts follow `/4`'s by the D3 edits, checked by a parity test; a host publication citing a web page is refused.
- Scope and approach: the host contract variant and `ProcessingCommandV5` (`contracts/src/stage-input.ts`, `processing.ts`), regenerated; every consumer in design "Consumers of what this plan changes" marked PR-B; the new migration (next free number); `session-policy.ts` (`sessionProfiles`, `hostAgentProfile`); `stage-policy.service.ts` (`stagePacks`, `stageGuides`, `stageOnlyProfile`, `configuredInputVersion`); `session-input.ts`; `reads.service.ts`, `stage-config.repository.ts` and `agents/tools/stage-reads.service.ts` profile unions; `config.ts` accepts `native-agent/3`; `session-runner.service.ts` (`builtInDriver`, `packCarriesRules`, `sealedStagePack`); the seven host checks; `toolDefinition` and `requireDeliveredSources` for D5b. Design D1–D5b, D9.
- Prerequisites: None.
- Acceptance: ADDED "Host sessions run under the host stage profile" (except the retired-profile scenario, task 5); MODIFIED "Agent-reported web page sources" "Host session cites a web page"; "Session tool boundary" scenarios for `native-agent/3`; "Instructions describe the VM web tools" "Host session"; `shared-vm-execution` "Host sessions keep no built-in tools".
- TDD approach: RED first: contract tests for the host variant; the parity and digest test against the not-yet-written migration; `prepareSessionAttempt` under `native-agent/3` expecting a `/7` input with the host pack's digest, web off and `expectedToolProfile`'s value; a changed-pack claim test expecting `agent_input_invalid`; a host `propose` citing a web page expecting `web_source_unavailable`, with a synthetic control accepted.
- Verification: `pnpm contracts:check`, `pnpm typecheck`, frontend typecheck, `pnpm test`, `pnpm lint:readability`, `pnpm test:obligations`; `pnpm db:intake test:files` with the new integration files and `tests/agents/session-worker.functional.test.ts` (`processing-start`).
- Risks and decisions: if BI-071 PR-B or another `/4` pack migration has merged first, copy its result (D3). Record the exact edit list in `notes.md`. If BI-048 has merged, host inputs seal its tool profile (D9).

- [ ] 2.1 Confirm `/4`'s current texts on `main` (the latest migration touching `processing_stage_instructions` and `processing_stage_guide` for `shared-vm-agent/4`) and list every web, guest-workspace and download line, including Examine's web search line.
- [ ] 2.2 RED: write the contract tests, the parity and digest test with the edit list as data, the sealing test, the changed-pack claim test and the web-source tests; run them and record the failures. The parity failure message names the rule: a `/4` pack or guide change adds the matching `native-agent/3` rows in the same migration (design D3).
- [ ] 2.3 GREEN: add the host contract variant and command literal, regenerate, and widen every PR-B consumer in the design's consumers table; `pnpm typecheck` and the frontend typecheck pass.
- [ ] 2.4 GREEN: write the migration (constraint, profile row, packs, guides) with texts produced by applying the edit list to `/4`'s, and pin the digests.
- [ ] 2.5 GREEN: add `native-agent/3` to `sessionProfiles`, `stagePacks`, `stageGuides`, `stageOnlyProfile`, `packCarriesRules` and `processingConfig`; add `hostAgentProfile` and use it at the seven host checks and in `builtInDriver`; add the D5b rule and the host `propose` description.
  - [ ] 2.5.1 Re-run the consumer searches (`git grep -n "native-agent/2\|'shared-vm-agent/4'\|stageOnlyProfile\|packCarriesRules\|vmAgentProfile\|ProcessingInputV7"` over `contracts`, `intake-server`, `frontend/src`, `tooling`), record each match in `notes.md`, and say whether it now covers `native-agent/3`.
- [ ] 2.6 Extend `tests/agents/session-worker.functional.test.ts` with a `native-agent/3` worker running a `/7` lead, a two-lot Research group and an Images lot on the controlled CLI; keep its `native-agent/2` case until task 5.
- [ ] 2.7 Check admission: the Claude and Codex host checks accept the `/7` stage tool lists and still refuse any built-in or web tool; add a case per provider.
- [ ] 2.8 Before PR-B merges, merge `main` and check whether a `/4` pack or guide migration (BI-071 PR-B, BI-072, `revalidate-stale-lots-in-session` or another) or BI-048's tool profile landed since 2.1; if so, re-derive the host texts and digests in a new migration number, rerun the parity test, and confirm host inputs seal `expectedToolProfile`'s value.
- [ ] 2.9 Run the PR-B checks and the named files; confirm `pnpm test:obligations` reports no new gap.

## 3. Host photo release

- PR delivery: PR-B.
- Outcome: a host session's fetched photo is released once the reply is written in full, and the next tool call waits for every pending release of the attempt.
- Scope and approach: `agents/tools/server.ts` and a small helper beside it; `RELEASE_HOLD_MS` moved to a module the coordinator also imports. Design D5.
- Prerequisites: task 2.
- Acceptance: "Authoritative citations for fetched evidence" scenarios "Host citation right after a fetch" and "Host reply not written"; no release recorded by the server for VM or synthetic principals.
- TDD approach: RED: an integration test of the tool server with a real HTTP client: a host `/7` fetch then a citing `propose` is refused today as unreleased; a client that disconnects mid-reply. Then the seeded sequence test (design "Verification strategy"), injecting events between the tool calls of a turn and between turns. GREEN: record on `finish`, hold the next request.
- Verification: the new integration files with `pnpm db:intake test:files`; `src/agents/tools/session-photo-views.integration.test.ts` and `handlers.service.evidence-citations.integration.test.ts` still pass.
- Risks and decisions: what `finish` proves is that the bytes were handed to the kernel for the CLI's loopback connection, the same standard as the guest's acknowledgement after writing; recorded in `stages.md`.

- [ ] 3.1 Confirm the transport writes one JSON response per call (`enableJsonResponse`) and where the handler's `view_seq` is visible to the server.
- [ ] 3.2 RED: write the release cases, the VM and synthetic principal controls and the seeded sequence test; run and record failures and the seed.
- [ ] 3.3 GREEN: register the view on a host `/7` image reply, record on `finish` only, hold the attempt's next request for every pending release up to the shared bound, log `view_release_failed` on a failed write.
- [ ] 3.4 Impact check: list every writer of `photo_release` and every reader of `RELEASE_HOLD_MS` by search, and confirm the coordinator's behaviour is unchanged by the move.
- [ ] 3.5 Update `intake-server/src/agents/stages.md` ("Release before citation") for the host route.

## 4. Synthetic bridge on `/7`

- PR delivery: PR-C.
- Outcome: `synthetic-session/1` on the bridge seals `/7` with `session_route: 'bridge'`; one run-route rule decides which worker runs it; the guest runs lot groups as the local driver does; the coordinator records releases on its synthetic tool path; the plain guest admits a synthetic `/7` manifest only on the `bridge` route; fixtures keep their pipeline through a test-only field.
- Scope and approach: `contracts/src/stage-input.ts` (synthetic route), regenerated; `session-input.ts`; `stage-policy.service.ts` (`configuredInputVersion`, `sealInputVersion`); `worker-profiles.ts` (`syntheticRunRoute`), the claim in `session-runner.service.ts` and the driver table in `session-worker-main.ts`; `coordinator.ts` (command `lots`, size check, synthetic release and hold); `guest-turn.ts` (route check, `lots` validation into `syntheticTurn`); `tests/support/processing.ts` and `manual.ts` (D6b) and the tests D6b lists; `tooling/deployment/dispatch.md` and `docs/development-vm.md` (image rebuild). Design D6, D6b.
- Prerequisites: None.
- Acceptance: `processing-stage-pipeline` "Synthetic bridge seals its route", "Synthetic bridge lot group" and "Every configuration starts the stage pipeline" for the bridge; "Synthetic bridge citation" and "Synthetic bridge send fails"; #506's direction.
- TDD approach: RED: contract test for a bridge input; `syntheticRunRoute` and claim cases for a paired synthetic, unpaired synthetic and host worker set to `bridge`; guest admission for a `local` synthetic `/7` (expect `invalid_profile`) and `lots` validation; the coordinator sequence test; a functional test on the paired guest of a lead, a two-lot Research group and a two-lot Images group sharing a photo, with a resumed turn, whose citation is refused as unreleased and whose group runs as single lots today. GREEN: implement D6 and D6b.
- Verification: `pnpm test`; `pnpm db:intake test:files` with the synthetic VM functional files, `tests/processing/stage-briefs.functional.test.ts` extended with the bridge route (`processing-stages`), and every test file D6b moves; `pnpm test:deployment:smoke` on a rebuilt image.
- Risks and decisions: the VM image must be rebuilt with this PR; an older image refuses bridge inputs (design D6). If BI-034's manifest revisions have landed, bump the guest manifest revision here.

- [ ] 4.1 Confirm `syntheticTurn` runs the `/7` lead, group, Research and Images scripts on the guest as locally, that `turn.tools` gives the stage tool names, and the guest's command read limit.
- [ ] 4.2 RED: write the contract, run-route, guest, coordinator sequence and functional cases above, including a #506 regression; run and record failures and the seed.
- [ ] 4.3 GREEN: widen the synthetic route in the contract and seal it from configuration; add `syntheticRunRoute` and use it in the claim and the driver table.
- [ ] 4.4 GREEN: carry `lots` in the command with the size check, validate it in the guest and pass it to `syntheticTurn`; record the release after the send and hold the next request; check the route in the guest.
- [ ] 4.5 GREEN: add `sealInputVersion` with `TODO(BI-011)`, set it in the two fixtures, and move the tests D6b lists; `pnpm test` and the touched files pass.
- [ ] 4.6 Impact check: every reader of `session_route`, `syntheticRoute`, `configuredInputVersion` and the turn command (`git grep -n "session_route\|syntheticRoute\|configuredInputVersion\|syntheticTurn(\|tools: turn.tools"` across `intake-server`, `tooling` and `contracts`), recorded with each match in `notes.md`.
- [ ] 4.7 Update `intake-server/src/agents/stages.md` ("Stage briefs": the bridge seals `/7`), `tooling/deployment/dispatch.md` and `docs/development-vm.md` (rebuild the runner image and run `pnpm vm:setup` with this change), and mark #506 fixed in the PR body (`Fixes #506`).

## 5. Cutover, retirement, docs and wipe

- PR delivery: PR-D.
- Outcome: no configuration starts a `/6` session. The launcher selects `native-agent/3` and `shared-vm-agent/4`; `INTAKE_VM_AGENT_TOOLS` is refused as unused by every command that loads settings; relays always carry tools; the web process and worker refuse `native-agent/2` and `shared-vm-agent/1`, the web process before its database branch; the smoke and paired flow test run `/4`; docs and deployment notes name the new profile; the development databases' batches are removed.
- Scope and approach: `tooling/dev/settings.cjs` (`resolveProcessing`, `RETIRED_SETTINGS`, `resolveVmSetup` refusal, `resolveVmLaunch`), `tooling/dev/environment.cjs` (keep the name readable for refusal), `vm.cjs`, `config.ts`, `intake-server/src/main.ts`; `tests/agents/shared-vm.functional.test.ts` with protected origins and tool-worker setup, `tooling/deployment/tests/dispatch/smoke.sh` and `check-journals.sh`; `.env.example`, `docs/development.md`, `docs/development-vm.md`, `tooling/deployment/dispatch.md`, `intake-server/src/agents/worker.md`, `stages.md`, `agents/ARCHITECTURE.md`, root `ARCHITECTURE.md`; `tooling/tests/dev-settings.test.cjs`, `dev-environment.test.cjs`, `dev-stack.test.cjs`. Design D7, D8. BI-010's blocker text (task 5.7).
- Prerequisites: tasks 3 and 4.
- Acceptance: `development-launcher` deltas; ADDED requirement's "Retired host or plain VM profile configured"; `processing-stage-pipeline` "Every configuration starts the stage pipeline".
- TDD approach: RED: `dev-settings.test.cjs` and `dev-environment.test.cjs` with the retired switch in an env file and in the shell for `pnpm dev`, `pnpm vm:setup` and `pnpm codex:login`; an entry-point test that the web process with a retired profile and no database exits before listening; `config.test.ts`; an integration test sealing a new batch's inputs under each selectable configuration. GREEN: implement D7.
- Verification: `pnpm test`, `pnpm test:tooling`, `pnpm docs:check`; `tests/agents/session-worker.functional.test.ts` (`processing-start`) on `native-agent/3` only; `tests/agents/shared-vm.functional.test.ts` (`agent-turn`) on `shared-vm-agent/4`; `pnpm test:deployment:smoke` in its default and controlled modes (the paired tests are skipped in CI: say so in the PR).
- Risks and decisions: the wipe removes every batch, not only `/6` ones, and runs once per development namespace (design D8); the PR body names the incompatible rows and the commands.

- [ ] 5.1 RED: write the launcher, environment, entry-point, config and sealing tests; run and record failures.
- [ ] 5.2 GREEN: change the launcher table, retire the switch (kept in the env allowlist; refused by `resolveVmSetup` too), always start relays with tools, refuse the two profiles in `processingConfig`, and move the web entry point's call before `if (db)`.
- [ ] 5.3 Move the two flow tests off the retired profiles with their harness: protected origins and tool-worker setup for `shared-vm.functional`, provider key relays with tools and tool-lane journal checks in `smoke.sh` and `check-journals.sh`, the general synthetic relay kept; and any other test that starts a process with a retired profile (`git grep -nE "PROCESSING_PROFILE.{0,4}(native-agent/2|shared-vm-agent/1)"`).
- [ ] 5.4 Update the docs listed above, `.env.example` and `tooling/deployment/dispatch.md`; check every remaining mention of `native-agent/2`, `shared-vm-agent/1` and `INTAKE_VM_AGENT_TOOLS` outside tests, migrations, `/6` contract literals and archives (`git grep`), and record the search in `notes.md`.
- [ ] 5.5 Impact check for the cutover: every caller of `configuredInputVersion`, `batchInputVersion`, `processingConfig`, `resolveProcessing`, `refuseRetiredSettings` and `resolveVmSetup`, with each match recorded.
- [ ] 5.6 Write the PR body's database section: the incompatible rows (design D8), removing `INTAKE_VM_AGENT_TOOLS` from env files first, and `pnpm dev:wipe-batches` then `pnpm dev:wipe-batches --write --yes` once per development namespace.
- [ ] 5.7 Update `bi-010-assess-native-session-admission`'s blocker text (`.openspec.yaml`) to name `native-agent/3` in place of `native-agent/2`, changing nothing else.
- [ ] 5.8 Optional, only with Mitch's authorisation for live provider use: one batch on real host agents (`INTAKE_USE_MOCK_AI_AGENTS=false`); record the outcome on the PR. Otherwise record it as not run.

## 6. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.
- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.
- Prerequisites: Every other task is complete and every other PR bundle has merged.
- Verification: `pnpm openspec:overlap --change bi-077-move-agent-profiles-to-stage-inputs`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [ ] 6.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).
- [ ] 6.2 Run `pnpm openspec:overlap --change bi-077-move-agent-profiles-to-stage-inputs`, then sync the delta specs into the main specs.
- [ ] 6.3 Apply the design's "Spec ordering" items that fall to this PR: edit `processing-coordination`'s Purpose to name `native-agent/3` and drop the retired IDs; if `bi-040-save-agent-settings-together` has synced, rename its "Host profile API key" scenario's profile in a MODIFIED delta, otherwise record it in `notes.md` for bi-040's archive.
- [ ] 6.4 Rename the `development-launcher` scenario "Relays without tools" in the synced main spec to "Relays always carry tools" (a delta cannot rename a scenario without the overlap check reporting it dropped).
- [ ] 6.5 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
