# Implementation and delivery tasks

## Plan context

- Change name: `bi-077-move-agent-profiles-to-stage-inputs` (appears in every delivering branch and commit/PR subject).
- Related changes: [`bi-011-remove-unused-legacy-code`](../2027-01-02-bi-011-remove-unused-legacy-code/) follows this change; [`bi-010-assess-native-session-admission`](../../bi-010-assess-native-session-admission/) keeps the host profile `native_unverified`; BI-071 PR-B, BI-072 and [`revalidate-stale-lots-in-session`](../2027-01-02-revalidate-stale-lots-in-session/) must keep host packs in step (design D3); BI-079 PR-A can land in either order with this change, BI-079 PR-C moves D5b's refusal, and BI-031's optional task 9 waits for PR-B and PR-C (design "Effect on other changes"). See the [proposal](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md), deltas for [`app-settings`](specs/app-settings/spec.md), [`development-launcher`](specs/development-launcher/spec.md), [`processing-agent-sessions`](specs/processing-agent-sessions/spec.md), [`processing-stage-pipeline`](specs/processing-stage-pipeline/spec.md) and [`shared-vm-execution`](specs/shared-vm-execution/spec.md), and [notes.md](notes.md) for Mitch's decisions.
- Reuse decision: no package. Reuse the stage pipeline and `shared-vm-agent/4`'s texts with a fixed list of host edits (design D3).

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

Task 1 (a contracts-only PR) was folded into task 2 after review round 1, so each contract change ships with its readers (design D2); retiring the bridge left task 4 with no contract change. The task numbers are kept so references stay stable.

| Task | Type                                              | Outcome                                                                                                                                                            | Prerequisites         |
| ---- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- |
| 2    | Contract, server, migration                       | `native-agent/3` with its contract variant and every reader, rows, digests, parity test, predicate, driver, web-source rule                                        | None                  |
| 3    | Server behaviour                                  | The host tool server records a host session's photo release after the reply is written                                                                             | 2                     |
| 4    | Configuration, server, guest, relay, smoke, tests | The synthetic bridge retired: refused at every entry point, removed from worker, coordinator, guest, relay and keeper; ask and resume rebuilt on `/4`; #506 closed | None                  |
| 5    | Configuration, harness, docs                      | Every configuration seals `/7`; retired profiles and switch refused at every entry point; smoke on `/4`; docs; wipe                                                | 3, 4                  |
| 6    | Sync and archive                                  | Specs synced and change archived                                                                                                                                   | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                                                                                                                                                                                                                                    | Task/checklist coverage | Why this boundary is sensible                                                                                                                                    | Prerequisites and merge order | Base, branch and subject                                                                                                                                                         | Verification and merge gates                                                                                                                                                                                                                                                                    |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-B   | The host stage profile (size L): contract variant and its readers, migration, predicate, release point, web-source rule; selectable by `INTAKE_PROCESSING_PROFILE=native-agent/3` only                                                                                       | 2, 3                    | A host `/7` session is only correct with its release and rule, and the contract variant does not typecheck without its readers; the launcher is not switched yet | None; any order with PR-C     | Base `main`; branch `feat/bi-077-move-agent-profiles-to-stage-inputs-host`; subject `feat(bi-077-move-agent-profiles-to-stage-inputs): add the host stage profile`               | `pnpm contracts:check`, `pnpm typecheck`, frontend typecheck, `pnpm test`, `pnpm lint:readability`, `pnpm test:obligations`, the named integration and functional files with `pnpm db:intake test:files`, full PostgreSQL and functional tiers in CI, review, CI green                          |
| PR-C   | Retire the synthetic bridge (size M): refusals at every entry point, removal from worker, coordinator, guest, relay, keeper and smoke, the `/4` `ask-resume` scenario mode, `manual-process.ts` on a test-only entry module, docs, runner image rebuild and keeper reinstall | 4                       | One route removed end to end with the coverage that replaces it; independent of the host profile                                                                 | None; any order with PR-B     | Base `main`; branch `feat/bi-077-move-agent-profiles-to-stage-inputs-retire-bridge`; subject `feat(bi-077-move-agent-profiles-to-stage-inputs): retire the synthetic VM bridge`  | As PR-B, plus `pnpm test:tooling`; qualification rows O1 and O3 (with `ask-resume`) on a runner image rebuilt from this branch, as design D7 describes                                                                                                                                          |
| PR-D   | The cutover (size M): launcher and server select only `/7` profiles, the retired switch and profiles refused at every entry point, smoke and paired flow test on `/4`, docs, BI-010 text, wipe                                                                               | 5                       | The single point where `/6` stops being reachable; docs and harnesses change with the behaviour they describe                                                    | PR-B and PR-C merged          | Base `main`; branch `feat/bi-077-move-agent-profiles-to-stage-inputs-cutover`; subject `feat(bi-077-move-agent-profiles-to-stage-inputs): seal stage inputs under every profile` | `pnpm test`, `pnpm test:tooling`, `pnpm docs:check`, the named functional files, `pnpm test:deployment:smoke` (syntax only), qualification rows O1 (`controlled-provider`) and O2 (`controlled-lifecycle`) on a paired VM, full tiers in CI, review, CI green; wipe instructions in the PR body |
| PR-Z   | Sync delta specs into main specs and archive the change. Fully archived only after merge and post-merge checkout cleanup.                                                                                                                                                    | 6                       | Closes the change once all delivered work has merged                                                                                                             | Every other bundle merged     | Base `main`; branch `docs/bi-077-move-agent-profiles-to-stage-inputs-archive`; subject `docs(bi-077-move-agent-profiles-to-stage-inputs): sync specs and archive`                | Overlap check, strict validation, no unchecked box in `tasks.md`, review, CI green; post-merge checkout cleanup after merge                                                                                                                                                                     |

Each PR also gets local review rounds before it is marked ready, exact-head review and the merge decision, as `apply.md` describes; those are not checkboxes here.

## 2. The host stage profile

- PR delivery: PR-B.

- Outcome: a server configured with `native-agent/3` seals `/7` inputs with the host packs and guides and runs them on the host driver; its texts follow `/4`'s by the D3 edits, checked by a parity test; a host publication carrying a web address (a `web_page` source anywhere or `datasheet.url`) is refused.

- Scope and approach: the host contract variant and `ProcessingCommandV5` (`contracts/src/stage-input.ts`, `processing.ts`), regenerated; every consumer in design "Consumers of what this plan changes" marked PR-B; the new migration (next free number); `session-policy.ts` (`sessionProfiles`, `hostAgentProfile`); `stage-policy.service.ts` (`stagePacks`, `stageGuides`, `stageOnlyProfile`, `configuredInputVersion`); `session-input.ts`; `reads.service.ts`, `stage-config.repository.ts` and `agents/tools/stage-reads.service.ts` profile unions; `config.ts` accepts `native-agent/3`; `session-runner.service.ts` (`builtInDriver`, `packCarriesRules`, `sealedStagePack`); the seven host checks; `toolDefinition`, `requireDeliveredSources` and `SessionToolError` for D5b. Design D1–D5b, D9.

- Prerequisites: None.

- Acceptance: ADDED "Host sessions run under the host stage profile" (except the retired-profile scenario, task 5); MODIFIED "Agent-reported web page sources" "Host session cites a web page"; "Session tool boundary" scenarios for `native-agent/3`; "Instructions describe the VM web tools" "Host session"; `shared-vm-execution` "Host sessions keep no built-in tools".

- TDD approach: RED first: contract tests for the host variant; the parity and digest test against the not-yet-written migration; `prepareSessionAttempt` under `native-agent/3` expecting a `/7` input with the host pack's digest, web off and `expectedToolProfile`'s value; a changed-pack claim test expecting `agent_input_invalid`; the D5b tests through the real tool response: host `research/1` with a listed, value-cited web page, with a web page only in the top-level `sources`, and with `datasheet.url`, and host `research-identity/1` with a `web_page` in `mpn_evidence`, each expecting `web_source_unavailable`; a batch-PDF datasheet and notes-only provenance accepted; the listed-page synthetic control accepted and an unlisted one refused.

- Verification: `pnpm contracts:check`, `pnpm typecheck`, frontend typecheck, `pnpm test`, `pnpm lint:readability`, `pnpm test:obligations`; `pnpm db:intake test:files` with the new integration files and `tests/agents/session-worker.functional.test.ts` (`processing-start`).

- Risks and decisions: if BI-071 PR-B or another `/4` pack migration has merged first, copy its result (D3). Record the exact edit list in `notes.md`. If BI-048 has merged, host inputs seal its tool profile (D9).

- [x] 2.0 Apply the tests rule (design "Verification strategy"): add the host contract variant, `ProcessingCommandV5` literal, `SessionToolError`'s `web_source_unavailable` and `processingConfig`'s acceptance alone; run `pnpm typecheck` and `pnpm test`; run every integration and functional file `git grep -l "native-agent/2\|'shared-vm-agent/4'\|stageOnlyProfile\|packCarriesRules\|ProcessingInputV7\|SessionToolError\|processing_profile"` finds under `intake-server` with `pnpm db:intake test:files`; record each failure and its disposition in `notes.md` before task 2.1. `tests/agents/session-schema.integration.test.ts`'s profile list and row count are expected to change.

- [x] 2.1 Confirm `/4`'s current texts on `main` (the latest migration touching `processing_stage_instructions` and `processing_stage_guide` for `shared-vm-agent/4`) and list every web, guest-workspace and download line, including Examine's web search line.

- [x] 2.2 RED: write the contract tests, the parity and digest test with the edit list as data, the sealing test, the changed-pack claim test and the web-source tests; run them and record the failures. The parity failure message names the rule: a `/4` pack or guide change adds the matching `native-agent/3` rows in the same migration (design D3).

- [x] 2.3 GREEN: add the host contract variant and command literal, regenerate, and widen every PR-B consumer in the design's consumers table; `pnpm typecheck` and the frontend typecheck pass.

- [x] 2.4 GREEN: write the migration (constraint, profile row, packs, guides) with texts produced by applying the edit list to `/4`'s, and pin the digests.

- [x] 2.5 GREEN: add `native-agent/3` to `sessionProfiles`, `stagePacks`, `stageGuides`, `stageOnlyProfile`, `packCarriesRules` and `processingConfig`; add `hostAgentProfile` and use it at the seven host checks and in `builtInDriver`; add the D5b rule in `requireDeliveredSources`'s `proposalCitations` loop, before its `web_page` skip, and the host `propose` description.
  - [x] 2.5.1 Re-run the consumer searches (`git grep -n "native-agent/2\|'shared-vm-agent/4'\|stageOnlyProfile\|packCarriesRules\|vmAgentProfile\|ProcessingInputV7"` over `contracts`, `intake-server`, `frontend/src`, `tooling`), record each match in `notes.md`, and say whether it now covers `native-agent/3`.

- [x] 2.6 Extend the session worker functional test (`tests/agents/session-worker.functional.test.ts`, or `src/agents/session/session-worker-main.functional.test.ts` on Vitest if PR-C has moved it; design D6) with a `native-agent/3` worker running a `/7` lead, a two-lot Research group and an Images lot on the controlled CLI; keep its `native-agent/2` case until task 5.

- [x] 2.7 Check admission: the Claude and Codex host checks accept the `/7` stage tool lists and still refuse any built-in or web tool; add a case per provider.

- [x] 2.8 Before PR-B merges, merge `main` and check whether a `/4` pack or guide migration (BI-071 PR-B, BI-072, `revalidate-stale-lots-in-session` or another) or BI-048's tool profile landed since 2.1; if so, re-derive the host texts and digests in a new migration number, rerun the parity test, and confirm host inputs seal `expectedToolProfile`'s value.

- [x] 2.9 Run the PR-B checks and the named files; confirm `pnpm test:obligations` reports no new gap.

## 3. Host photo release

- PR delivery: PR-B.

- Outcome: the host tool server follows design D5's release, hold and citation rules.

- Scope and approach: `agents/tools/server.ts` and a small helper beside it; `RELEASE_HOLD_MS` moved to a module the coordinator also imports. Design D5.

- Prerequisites: task 2.

- Acceptance: "Authoritative citations for fetched evidence" and its host scenarios; no release attempted by the server for VM or synthetic principals.

- TDD approach: RED: an integration test of the tool server with a real HTTP client: a host `/7` fetch whose response emits `finish` attempts no release today; a client that disconnects before `finish`. Then the seeded sequence test (design "Verification strategy"), injecting events between the tool calls of a turn and between turns. GREEN: implement D5's release and hold rules.

- Verification: the new integration files with `pnpm db:intake test:files`; `src/agents/tools/session-photo-views.integration.test.ts` and `handlers.service.evidence-citations.integration.test.ts` still pass.

- Risks and decisions: what `finish` proves is that the bytes were handed to the kernel for the CLI's loopback connection, the same standard as the guest's acknowledgement after writing; recorded in `stages.md`.

- [x] 3.1 Confirm how the transport writes responses (`enableJsonResponse`; a batched POST of up to 100 messages returns one HTTP response) and where each handler's `view_seq` is visible to the server, so every qualifying reply in a response is collected for its `finish` (design D5 rule 1).

- [x] 3.2 RED: write the release cases (including a batched POST of two image fetches that must attempt two releases on one `finish`), the VM and synthetic principal controls and the seeded sequence test; run and record failures and the seed.

- [x] 3.3 GREEN: implement D5's rules: attempt the release on `finish` only, check the hold for the releases registered and unresolved at each request's check up to the shared bound, and log `view_release_failed` when a write reports failure.

- [x] 3.4 Impact check: list every writer of `photo_release` and every reader of `RELEASE_HOLD_MS` by search, and confirm the coordinator's behaviour is unchanged by the move.

- [x] 3.5 Update `intake-server/src/agents/stages.md` ("Release before citation") for the host route.

## 4. Retire the synthetic bridge

- PR delivery: PR-C.

- Outcome: scripted sessions run only on the host. The web process, the worker and the launcher commands refuse `INTAKE_SYNTHETIC_ROUTE=bridge`; the launcher refuses mock agents with agents in the VM; the coordinator, guest, relay and keeper have no synthetic turn and no lane without a provider; ask, wait and resume across VM turns is covered on `/4` by a new `ask-resume` scenario mode; fixtures keep `/6` through the test-only `bridge` value until BI-011.

- Scope and approach: everything design D6 lists under "What is removed" and "Refused at every entry point"; `intake-server/src/main.ts` (the `processingConfig` call moved before `if (db)`); `tests/support/manual-process.ts` and its callers moved to a test-only entry module (D6's fallback); `tests/fixtures/session-agent.cjs` (`settings.subjectId`), `tests/support/vm-smoke.ts` (`configureFakeCli` options), `tests/agents/shared-vm-ask-resume.functional.test.ts`, `smoke.sh` and `qualification.md` for the new mode; `TODO(BI-011)` on the test-only `bridge` value and the claim's `bridge` wait. Design D6.

- Prerequisites: None.

- Acceptance: ADDED "Synthetic sessions run only on the host"; `development-launcher` "Processing switches select the profile" ("Profile table", "Unsupported combination", "Bridge route requested"), "VM settings have defaults" ("The worker gets the resolved pairing") and "VM management is on by default for real VM agents" ("Scripted agents in the VM", "Management asked for without real VM agents"); `processing-stage-pipeline` "Every configuration starts the stage pipeline" for `synthetic-session/1`; #506 closed.

- TDD approach: RED: the `ask-resume` cases against the unchanged fake; entry-point tests for the bridge route (web with and without a database, worker); launcher tests for the scripted VM combination and the bridge route; a guest test refusing a synthetic manifest (#506); relay and offer tests for a flagless relay and a `none none plain` offer. GREEN: implement D6.

- Verification: `pnpm typecheck`, `pnpm test`, `pnpm test:tooling`, `pnpm test:obligations`, `pnpm lint:tests`, `pnpm docs:check`; every file the first task's search finds with `pnpm db:intake test:files`; on a paired VM, qualification rows O1 and O3 (with `ask-resume`) on a runner image rebuilt from this branch and the keeper reinstalled with `pnpm vm:setup` (design D7, "How the smoke runs").

- Risks and decisions: `manual-process.ts`'s browser and functional callers were to run `/7`; design D6's fallback was taken, so they still seal `/6` through a test-only entry module. The PR body tells a developer who ran mock agents in the VM to let turns finish or wipe batches before upgrading, and names the `agent_reap_confirmation_required` startup refusal otherwise (design D6, upgrade). If BI-034's PR-C1 has landed, remove the synthetic entry from its frozen guest corpus without a new schema identifier and say so in the PR body (design "Effect on other changes"). Deployment notes say to rebuild the runner image and reinstall the keeper.

- [x] 4.0 First, before any edit, derive what design D7 "Derived, not planned" lists for this PR (VM runs, every register naming a moved file, and each `manual-process.ts` fixture's owning command) and record it in `notes.md`, stopping on any of its stop conditions. Then apply the tests rule (design "Verification strategy"): make `processingConfig` refuse `bridge` from the environment and move its `main.ts` call before `if (db)`, alone; run `pnpm typecheck` and `pnpm test`; run every integration and functional file `git grep -l "synthetic-session/1\|syntheticRoute\|INTAKE_SYNTHETIC_ROUTE\|syntheticTurn\|runSynthetic\|vmBridgeConfiguration\|manual-process\|none none plain\|catalogRoute\|route: 'none'"` finds under `intake-server` with `pnpm db:intake test:files`, and `pnpm test:tooling` (the functional files run in CI only); record each failure and its disposition in `notes.md` before task 4.1.

- [x] 4.1 RED: write `tests/agents/shared-vm-ask-resume.functional.test.ts` (ask, answer, requeue with `queueSessionResume`, resume reading with the previous `read_token` and `after_seq`, steering off; assert the group's pending inbox is empty and both turns share one provider session; `crash` journaled and reported failed), register it as `vm-mounted` (`tests/placement.json`, `KEPT_ON_NODE_TEST`, `test:functional:mounted`) and add the `ask-resume` mode to `smoke.sh` on `controlled-provider`; confirm `ask-steps` and `crash` run on the guest path in `work()` and record what the fake needs.

- [x] 4.2 GREEN: add `settings.subjectId` to `steppedQuestion`, `read_token` passing to the fake's inbox reads, a steer refusal where no existing mode gives one, and `mode`, `subjectId` and `toolProfile` to `configureFakeCli`; the mode passes on a paired VM before any removal task starts. Keep the host session worker test's `local` ask, wait and resume case and its assertion that the resumed proposal relies on the answer's inbox item (worker wake-up, which `smokeWorld` does not cover).

- [x] 4.3 RED: write the entry-point, launcher, guest (#506), relay, offer and catalogue cases in design "Verification strategy"; run and record failures.

- [x] 4.4 GREEN: refuse the scripted VM combination and the bridge route in the launcher; drop `INTAKE_SYNTHETIC_ROUTE` from `host-runner.compose.yaml`; remove the worker's synthetic pairing and driver, the coordinator's synthetic turn and `none:plain` route, the guest's synthetic turn, the relay's `none` route, the `none none plain` offer form, the keeper's `none` route and `catalogRoute`'s synthetic guest route.

- [x] 4.5 Move `manual-process.ts` to `/7` with Match served and the settled-Match wait in `manual-runner.functional`, or take design D6's fallback (taken: a test-only entry module); run its functional callers in CI, and its browser fixtures with their owning commands as recorded in 4.0, with the development `inventree-db` service running (`pnpm db:intake start` when needed; `run-media-pg.cjs` and the previews use it without starting it) and `INTAKE_MEDIA_DECODER_IMAGE` set to an explicit `sha256:` decoder digest for the media and attachment fixtures (`pnpm db:intake e2e`, `node intake-server/scripts/run-media-pg.cjs '' browser`, then `pnpm db:intake preview:manual` and `pnpm db:intake preview:attachments` one at a time until their first page loads; design D7 known traps; done instead in CI for the journeys and by driving the preview setups by hand, as `notes.md` records); mark the test-only `bridge` value and the claim's `bridge` wait `TODO(BI-011)`; delete or move the synthetic VM tests design D6 lists.

- [x] 4.6 Smoke: remove the default mode's general relay (start the first `relay_command` only in the controlled branch, which O2 still needs), its synthetic case and `check_route sessions 2`, and the `none` journals in `smoke-guard.test.cjs`; move `tests/agents/session-worker.functional.test.ts` to `src/agents/session/session-worker-main.functional.test.ts` on Vitest and update every register 4.0 recorded for it, including its three `tooling/test-obligations/register.json` references in order, and run `pnpm test:obligations` (design D6); check each VM run 4.0 recorded is left working; check whether `run_guests` now covers every default-mode guest and write `Fixes #478` or narrow #478 and its TODO.

- [x] 4.7 Impact check: rerun the 4.0 search plus `git grep -n "'none'\|none:plain\|bridge" -- tooling/deployment intake-server/src/agents/shared-vm`, record every match in `notes.md` and say for each whether it is removed, kept test-only until BI-011, or unrelated (the session bridge, `session_route: 'bridge'` for `/4`).

- [x] 4.8 Docs: `docs/development.md`, `.env.example`, `docs/development-vm.md`, `intake-server/src/agents/stages.md`, `worker.md`, `catalogue.md`, `tooling/deployment/dispatch.md` (rebuild the runner image, reinstall the keeper) `qualification.md` (the `ask-resume` mode in the scenario table and row O3; no general relay in O1) and `tooling/deployment/credentials.md` (no ordinary flagless relay; the `pnpm dev` line requires both switches); `Fixes #506` in the PR body.

## 5. Cutover, retirement, docs and wipe

- PR delivery: PR-D.

- Outcome: no configuration starts a `/6` session. The launcher selects `native-agent/3` and `shared-vm-agent/4`; `INTAKE_VM_AGENT_TOOLS` is refused as unused by every command that loads settings; relays always carry tools; the web process and worker refuse `native-agent/2` and `shared-vm-agent/1`, the web process before its database branch (moved there in PR-C); the smoke and paired flow test run `/4`; docs and deployment notes name the new profile; the development databases' batches are removed.

- Scope and approach: `tooling/dev/settings.cjs` (`resolveProcessing`, `RETIRED_SETTINGS`, `resolveVmSetup` refusal, `resolveVmLaunch`), `tooling/dev/environment.cjs` (keep the name readable for refusal), `vm.cjs`, `config.ts`; `tests/agents/shared-vm.functional.test.ts` with protected origins and tool-worker setup, `tooling/deployment/tests/dispatch/smoke.sh` and `check-journals.sh`; `.env.example`, `docs/development.md`, `docs/development-vm.md`, `tooling/deployment/dispatch.md`, `intake-server/src/agents/worker.md`, `stages.md`, `agents/ARCHITECTURE.md`, root `ARCHITECTURE.md`; `tooling/tests/dev-settings.test.cjs`, `dev-environment.test.cjs`, `dev-stack.test.cjs`. Design D7, D8. BI-010's blocker text (task 5.7).

- Prerequisites: tasks 3 and 4.

- Acceptance: `development-launcher` deltas; ADDED requirement's "Retired host or plain VM profile configured"; `processing-stage-pipeline` "Every configuration starts the stage pipeline".

- TDD approach: RED: `dev-settings.test.cjs` and `dev-environment.test.cjs` with the retired switch in an env file and in the shell for `pnpm dev`, `pnpm vm:setup` and `pnpm codex:login`; an entry-point test that the web process with a retired profile and no database exits before listening; `config.test.ts`; an integration test sealing a new batch's inputs under each selectable configuration. GREEN: implement D7.

- Verification: `pnpm test`, `pnpm test:tooling`, `pnpm docs:check`; `src/agents/session/session-worker-main.functional.test.ts` (`processing-start`, moved by PR-C) on `native-agent/3` only; `tests/agents/shared-vm.functional.test.ts` (`agent-turn`) on `shared-vm-agent/4`; `pnpm test:deployment:smoke` (syntax only); on a paired VM, qualification rows O1 and O2 as design D7 describes (the paired tests are skipped in CI: say so in the PR).

- Risks and decisions: the wipe removes every batch, not only `/6` ones, and runs once per development namespace (design D8); the PR body names the incompatible rows and the commands.

- [x] 5.0 First, before any edit, derive what design D7 "Derived, not planned" lists for this PR (every VM run and relay instruction after PR-D) and record it in `notes.md`, stopping on any of its stop conditions. Then apply the tests rule (design "Verification strategy"): make the launcher table, retired switch and `processingConfig` refusals alone; run `pnpm typecheck`, `pnpm test` and `pnpm test:tooling`; run every integration and functional file `git grep -l "native-agent/2\|shared-vm-agent/1\|INTAKE_VM_AGENT_TOOLS\|INTAKE_VM_BUILTIN_TOOLS\|plainTurn\|plain-sessions"` finds with `pnpm db:intake test:files`; record each failure and its disposition in `notes.md` before task 5.1.

- [x] 5.1 RED: write the launcher, environment, entry-point, config and sealing tests; run and record failures.

- [x] 5.2 GREEN: change the launcher table, retire the switch (kept in the env allowlist; refused by `resolveVmSetup` too), always start relays with tools, and refuse the two profiles in `processingConfig` (whose web call PR-C already moved before `if (db)`).

- [x] 5.3 Move the two flow tests off the retired profiles with their harness: protected origins and tool-worker setup for `shared-vm.functional`, a settled, Research-eligible Match before Research in `shared-vm.functional` (D7); the worker's `INTAKE_AGENT_WRITER_DATABASE_URL` with Research started inside `fixture.beforeClaim(...)` capturing the job ID Start returns and observing the attempt the worker claims for it (not the first `agent_session` row, and not through `receiptAttempts`), the `controlled-provider` fake's baked `toolProfile` default (settings files still win), provider key relays with tools, `browser-seccomp.json` installed in `smoke.sh`'s default mode (design D7 known traps), and the launch and journal checks in `smoke.sh`, `check-journals.sh` and `qualification.md` as 5.0 derived them (design D7), with `smoke-guard.test.cjs` building its journals from the tool-turn spec and `dev-vm.test.cjs` asserting the four relays' flags; and any other test that starts a process with a retired profile (`git grep -nE "PROCESSING_PROFILE.{0,4}(native-agent/2|shared-vm-agent/1)"`).

- [x] 5.4 Update the docs listed above, `.env.example`, `tooling/deployment/dispatch.md`, `credentials.md` (every relay command with `INTAKE_VM_BUILTIN_TOOLS=1`, keeping its auth flag) and `qualification.md` row L1 (tool relays and the tool lane's launch evidence); check each run 5.0 recorded is left working; check every remaining mention of `native-agent/2`, `shared-vm-agent/1` and `INTAKE_VM_AGENT_TOOLS` outside tests, migrations, `/6` contract literals and archives (`git grep`), and record the search in `notes.md`.

- [x] 5.5 Impact check for the cutover: every caller of `configuredInputVersion`, `batchInputVersion`, `processingConfig`, `resolveProcessing`, `refuseRetiredSettings` and `resolveVmSetup`, with each match recorded.

- [x] 5.6 Write the PR body's database section: the incompatible rows (design D8), removing `INTAKE_VM_AGENT_TOOLS` from env files first, and `pnpm dev:wipe-batches` then `pnpm dev:wipe-batches --write --yes` once per development namespace.

- [x] 5.7 Update `bi-010-assess-native-session-admission`'s blocker text (`.openspec.yaml`) to name `native-agent/3` in place of `native-agent/2`, changing nothing else.

- [x] 5.8 Optional, only with Mitch's authorisation for live provider use: one batch on real host agents (`INTAKE_USE_MOCK_AI_AGENTS=false`); record the outcome on the PR. Otherwise record it as not run. **Not run:** no live provider use was authorised.

## 6. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: Delta specs are merged into main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`. The change is fully archived only after PR-Z merges into `main` and post-merge checkout cleanup completes.

- Prerequisites: Every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change bi-077-move-agent-profiles-to-stage-inputs`, strict validation, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup after PR-Z merges into `main`.

- [x] 6.1 Reconcile `tasks.md` so every box outside this task is checked (check already-done lines in this PR; never check undone work).

- [x] 6.2 Run `pnpm openspec:overlap --change bi-077-move-agent-profiles-to-stage-inputs`, then sync the delta specs into the main specs.

- [x] 6.3 Apply the design's "Spec ordering" items that fall to this PR: edit `processing-coordination`'s Purpose to name `native-agent/3` and drop the retired IDs; if `bi-040-save-agent-settings-together` has synced, rename its "Host profile API key" scenario's profile in a MODIFIED delta, otherwise record it in `notes.md` for bi-040's archive.

- [x] 6.4 Rename the `development-launcher` scenario "Relays without tools" in the synced main spec to "Relays always carry tools" (a delta cannot rename a scenario without the overlap check reporting it dropped). If BI-032 has synced first, remove its scenario "No relay for a route without tools or a subscription" from the main spec, since no synthetic session has a VM route (design "Spec ordering").

- [x] 6.5 Record final open items in `notes.md`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup` to remove this change's safe worktrees and local branches and report any unsafe or ambiguous checkout. Do not add a checkbox for this removal; the change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur, attach evidence to PR descriptions rather than committing it, and keep `notes.md` current as departures happen.
