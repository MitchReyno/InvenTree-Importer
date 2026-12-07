# Known issues

This register lists known defects and unhandled cases that a change found and deliberately left for follow-up, so none is lost when a review loop is scoped. A finding fixed before its change merges is recorded in that change, not here. Design and maintenance cost belongs in the [technical debt register](tech-debt.md), and planned features in the [planned functionality index](PLANNED_FUNCTIONALITY.md); entries cross-link where they overlap.

## Format

Each entry has a stable `KI-###` ID, allocated as the next unused number and never reused. An entry records its status, priority, area, how it is reached, its impact and the change or PR that found it. The area names the code and, where one applies, the [spec capability](../openspec/specs/) whose behavior the issue falls short of. Group open entries by priority; move closed ones to [Closed](#closed) with the change that closed them.

| Field    | Values                                                                                                                                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status   | Open: not yet planned. Planned: an OpenSpec change or PR is linked. Fixed: the closing change is merged. Won't fix: the reason is given.                                                                                                                                     |
| Priority | Critical: reachable in normal use and risks wrong or lost data. High: reachable in normal use, with recoverable or visible effects. Medium: needs a rare combination of events, or affects development and CI only. Low: reachable only in fixtures or by deliberate misuse. |

A defect that sits at one code site is marked there with `TODO(KI-###): <what is wrong here>`. `pnpm test:known-issues` fails when a `TODO(KI-…)` names an entry that is missing or closed, so remove the comment in the change that closes the entry.

## Open

### High

#### KI-001 — `/6` proposals are kept on a lot set that has moved

- **Status:** Open
- **Area:** `intake-server/src/agents/tools/handlers.ts` (`requireCurrentReliance`), `intake-server/src/processing/stable-identity.ts`
- **Reached by:** a `/6` session reads a lot, Review changes the lot's observation set, and the session then proposes an identity or estimate citing the earlier set version.
- **Impact:** the tool replies `ok`, and the server marks the proposal stale and starts no successors, so the writer records as published a proposal that is not current. Removing a cited photo and then undoing it restores the set version without clearing the stale marker, so a pending `/6` estimate can be published against a stale identity. This affects every `/6` agent, which is every deployed session.
- **Direction:** refuse such a `/6` proposal as `stale` before keeping it, as `/7` does.
- **Found in:** `synthetic-lead-review-edits`.

#### KI-002 — A lot's estimate can come from a removed photo or a corrected note

- **Status:** Open
- **Area:** `intake-server/src/capture/evidence-observations.ts` (`proposeLot`)
- **Reached by:** Review removes a photo, or corrects a note, after the agent last read it and before it calls `propose_lot` with an estimate.
- **Impact:** `proposeLot` writes the new lot's estimate before deciding membership, and still locks observations on a removed photo, so the lot can carry a count read from evidence the operator removed or corrected.
- **Direction:** refuse removed observations at the write boundary, and check the note an estimate was read from.
- **Found in:** `synthetic-lead-review-edits`.

#### KI-017 — A VM profile's Subscription cards show host sign-in steps

- **Status:** Open
- **Area:** `frontend/src/components/settings/agents/SignInHelp.tsx`; [app-settings](../openspec/specs/app-settings/spec.md), "Subscription sign-in in a dialog".
- **Reached by:** opening Settings › Agents on a profile whose agents run in the agent VM, which `pnpm dev` uses, with a provider's sign-in set to Subscription.
- **Impact:** under each card's sign-in choice, `SignInHelp` tells the operator to run `claude auth login` on the host or `codex login` with `CODEX_HOME`. Neither applies in the VM, where sign-in goes through the card's dialog, so the card gives steps that do nothing.
- **Direction:** show the VM's own wording on a VM profile, or nothing beside the sign-in dialog.
- **Found in:** `polish-ui-styling-and-loading`, PR-H's real-VM Settings check (#343).

### Medium

#### KI-003 — A retried agent write can be applied twice

- **Status:** Open
- **Area:** agent write tools (`record_observation`, `propose_lot`, `propose`); see item 5 of the [technical debt register](tech-debt.md#5-version-skew-between-components-fails-late).
- **Reached by:** a write commits, its response is lost, the caller sees `tool_failed` and retries.
- **Impact:** the tools take no caller-supplied operation ID, so the retry can duplicate the write.
- **Direction:** add an operation ID the server deduplicates on, and have the synthetic lead pass one.
- **Found in:** `harden-validation-follow-ups`.

#### KI-004 — Notes delivered after sealing cannot be cited

- **Status:** Open
- **Area:** session input contract and server
- **Reached by:** a photo is delivered to a running session after its input was sealed, and the agent reads a marking from the photo's note.
- **Impact:** an identity can cite only sealed notes, so such readings settle uncited for the operator to decide, and a later edit to the note does not make anything stale.
- **Direction:** let a session cite a note delivered after sealing, which needs a contract and server change.
- **Found in:** `synthetic-lead-review-edits`, `synthetic-lead-removal-and-notes`.

#### KI-005 — Intermittent hang in `agent-child.test.ts`

- **Status:** Open
- **Area:** `intake-server/tests/agent-child.test.ts`
- **Reached by:** the fast suite; "a memory kill is read from the CLI's own exit, after the frames it completed" hung once in three runs alone, past a 120-second timeout.
- **Impact:** a stalled fast-suite run.
- **Found in:** `synthetic-lead-review-edits`.

#### KI-006 — Intermittent failure in `session-effort.test.ts`

- **Status:** Open
- **Area:** `intake-server/tests/session-effort.test.ts`
- **Reached by:** the fast suite; "a failure the turn already had is kept when the kernel then kills the CLI" once reported `agent_memory_exhausted` instead of `agent_frame_capacity`, and passed three reruns alone.
- **Impact:** a failed fast-suite run unrelated to the change under test.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-007 — Intermittent failure in `shared-vm-codex-catalog.test.ts`

- **Status:** Open
- **Area:** `intake-server/tests/shared-vm-codex-catalog.test.ts`
- **Reached by:** the fast suite; "a sign-in change waits for a running catalogue read to stop and reap" failed once and passed three reruns alone.
- **Impact:** a failed fast-suite run unrelated to the change under test.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-009 — The synthetic lead can send a stand-in count over an operator edit it has not seen

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts` (`countFor`)
- **Reached by:** in a `/6` session, the operator edits the reading the lot's estimate counted, then removes its photo, both before the lead's next read of the batch.
- **Impact:** a reading on a removed photo is not listed, so the lead does not see the edit. It treats the removal as making the estimate stale and sends the newest remaining count in its place, over the count the operator set. Once Undo restores the photo the lead sees the edit and sends nothing more, but the stand-in stays the lot's estimate.
- **Direction:** have the batch read report operator edits on readings of removed photos.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-010 — `App.test.tsx` cannot find the Settings back link from a batch Review route

- **Status:** Open
- **Area:** `frontend/src/App.test.tsx` ("Settings opened from a batch Review route names it, and reload and Back keep the link")
- **Reached by:** the fast suite; the test fails on every run, alone or in the suite, at `interactive-app` base `4c0ca4e3` with no frontend changes on top, unable to find the link "Back to Separate packets › Review".
- **Impact:** a failed `pnpm test`, which stops before the intake and backend suites run. Not yet known whether the test or the Settings link is wrong.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-011 — A delivered photo removed before the synthetic lead reads it is never read after Undo

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts` (photo examination)
- **Reached by:** a photo is delivered to a running session by notice, and Review removes it before the lead's turn fetches it; the turn otherwise succeeds, so the notice is acknowledged. Review then restores it.
- **Impact:** the lead examines only sealed photos and the photos in the current turn's notices, and keeps no record of a delivered photo it could not read, so the restored photo's items are never recorded or placed in a lot.
- **Direction:** keep delivered photos that are not yet examined in the checkpoint until they are, as sealed ones are.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-013 — The synthetic lead's sequence world models `/7` proposal currentness too narrowly

- **Status:** Open
- **Area:** `intake-server/tests/synthetic-lead.test.ts` (`reviewWorld`)
- **Reached by:** a `/7` sequence where Review corrects a note an identity cites, or removes a lot member the identity did not cite.
- **Impact:** the server treats a replaced note as no longer current when read (`processing/identity-basis.ts`), stales proposals relying on the lot's observation set, and matches every past note on a removed photo (`processing/currentness.ts`); the world does none of these, and logs a violation where the server would refuse a write citing a replaced note (`agents/tools/handlers.ts`). A `/7` lead bug on these paths could pass the sequence test.
- **Direction:** model effective currentness apart from explicit stale notices, keep note IDs by saved revision, apply removal to set and past-note reliance, and return the server's `stale` refusal.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-014 — The synthetic lead's sequence world does not send Undo or `/7` correction notices

- **Status:** Open
- **Area:** `intake-server/tests/synthetic-lead.test.ts` (`reviewWorld`)
- **Reached by:** any sequence with Undo, or a `/7` operator edit that stales no modelled proposal.
- **Impact:** the server sends restored originals to the lead as evidence notices, and tells a `/7` lead of every correction with its revision metadata (`processing/currentness.ts`). The world sends neither, and runs a turn on every step whether or not anything woke it, so the lead's handling of those notices, and of turns that only a notice would start, is untested.
- **Direction:** queue the server's notices in its order and validate their shape; tell a turn woken by a notice from a retry or idle probe; inject Undo between turns and between tool calls.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-015 — The synthetic lead's sequence oracle exempts more than the cases it names

- **Status:** Open
- **Area:** `intake-server/tests/synthetic-lead.test.ts` (`settledViolations`)
- **Reached by:** a multi-lot sequence with an edit the server does not announce, a raced removal, or an operator-owned count.
- **Impact:** an unannounced edit exempts every lot from the citation and count checks until each writes again; a raced removal exempts the whole lot, even if a later read saw it; and a `/6` lot with no count to state is not checked for a stand-in written over the operator's. A wrong write in an exempt lot, or one repaired later, can pass.
- **Direction:** scope each exemption to the proposal and the removal or edit it is for, and check each accepted count against what the lead could see when it was written. Inject at read and fetch boundaries too.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-018 — Closing a Codex sign-in dialog can cancel another tab's sign-in

- **Status:** Open
- **Area:** `frontend/src/components/agents/useChatGPTSignIn.ts` (`finishLogin`, `adopt`) and the guest's ChatGPT sign-in `start` action; [shared-vm-execution](../openspec/specs/shared-vm-execution/spec.md), "ChatGPT sign-in for the runner".
- **Reached by:** one tab's ChatGPT sign-in is pending when another tab's Codex dialog closes or has its key edited. The second dialog takes the pending login as its own when a status read names it, or looks it up that way when its own `start` has no usable answer (the answer was lost, or the guest refused the `start` because the first login was pending).
- **Impact:** the closing dialog cancels whichever login is pending, so the first tab's sign-in ends and has to start again.
- **Direction:** cancel automatically only a login this dialog started, which needs a caller-supplied attempt ID in the guest's `start` and the dialog to track the ID it started rather than any login a status read names.
- **Found in:** `polish-ui-styling-and-loading`, PR-H.

#### KI-023 — Batch-level test gaps left by BI-020's PR-B and PR-D

- **Status:** Open
- **Area:** `frontend/src/components/batches/` and `frontend/src/App.test.tsx`.
- **Reached by:** the frontend suite, which has no test for these cases.
- **Impact:** untested: an `App`-level reload with bootstrap and Capture held separately, Review acceptance during a Processing refresh (PR-B), the Overview withholding the previous revision's attention read while the next lands, and a real `?lot=` hash through `Batch` with a restored snapshot and a delayed Capture read (PR-D). Their parts are tested at the workspace, route and hook levels.
- **Direction:** add a `Batch`-level harness with a revision change and cover them.
- **Found in:** `polish-ui-styling-and-loading`, PR-B and PR-D.

#### KI-025 — A later synthetic lot publishes from a batch read taken before an operator edit

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts` (`publishLot`, the publication read shared by pending lots)
- **Reached by:** two lots are pending. After the last read used to publish lot A, Review edits lot B's only observation. Lot B is planned from the read lot A left behind.
- **Impact:** under `/6`, B's note fetch still succeeds because only the observation changed, and the server accepts an identity citing the pre-edit reading. The estimate check sees the edit, but the replan has nothing left to cite and does not undo the identity. Under `/7`, the server refuses the stale observation revision and the lead fails the turn instead of replanning. It takes a Review edit landing between two lots' publication in a multi-lot run.
- **Direction:** take a fresh read for each lot before planning its identity, so the identity cites readings that still hold, and handle a `/7` `stale` refusal with a bounded fresh-read replan for that lot. A further case of the "check the whole plan before a write" class from review rounds 19 to 22 of `synthetic-lead-removal-and-notes`.
- **Found in:** post-merge review of `synthetic-lead-removal-and-notes` (#349).

#### KI-026 — A `/6` note correction can slip through the synthetic lead's last estimate check

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts` (`publishLot`, the `/6` estimate's last read)
- **Reached by:** in a `/6` session the lead publishes an identity and fetches its counted reading's note again, and Review corrects that note before the final `read_batch`.
- **Impact:** a `/6` batch read carries no note revisions, so the membership and count checks still agree with the old plan, and the lead publishes the estimate from the superseded note. This is the separate `propose` estimate, not the `propose_lot` write of KI-002.
- **Direction:** compare note revisions as well as observation state in the last check, from a fresh view that includes both, and make the estimate write conditional on the cited revisions so the guarantee holds through acceptance. Reordering the existing calls only moves the gap. A further case of the "check the whole plan before a write" class from review rounds 19 to 22 of `synthetic-lead-removal-and-notes`.
- **Found in:** post-merge review of `synthetic-lead-removal-and-notes` (#349).

#### KI-027 — A removal the synthetic lead saw is lost if Undo lands before the lot is revisited

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts` (`observe`, revision notice requeue, `forgetIfHidden`, the pending-lot loop)
- **Reached by:** lot C is settled in a `/6` session. While the lead publishes an estimate for unrelated lot A, Review removes C's photo. A's final batch read sees C's observation disappear and records it in `seenRemoved`, but C is not pending and the removal notice belongs to the next turn. Review clicks Undo before that turn, so the notice requeues C with its photo already live again and `seenRemoved` gone.
- **Impact:** the lead takes the no-write shortcut for C, leaving its identity and estimate stale, against the `estimateSent` invariant that a removal the lead has seen must not leave the estimate recorded as current. Unlike KI-008, the lead did read the batch while the photo was absent.
- **Direction:** when a read confirms a removal, invalidate and checkpoint every affected saved identity and estimate and queue their lots even if settled, applying it only to the proposals that existed when the removal was observed so it cannot wipe out a replacement written after Undo.
- **Found in:** post-merge review of `synthetic-lead-removal-and-notes` (#349).

#### KI-028 — Closing KI-001 fails the known-issues check on its own test fixtures

- **Status:** Open
- **Area:** `tooling/tests/known-issues.test.cjs`, `tooling/known-issues/check.cjs`
- **Reached by:** marking KI-001 Fixed and removing its source TODO, as [AGENTS.md](../AGENTS.md#known-issues) directs. Other real IDs are embedded in the same test, so closing those fails the same way.
- **Impact:** the repository scan reads the test's literal `TODO(KI-…)` fixture strings as live references, so `pnpm test:known-issues` fails until an unrelated fixture edit. Development and CI only.
- **Direction:** build the fixture tokens at runtime from separate strings, so the scanner still checks the test file without mistaking its test data for live TODOs.
- **Found in:** post-merge review of `synthetic-lead-removal-and-notes` (#349).

#### KI-029 — Full-tier test speed after BI-030 is unverified

- **Status:** Open
- **Area:** the PG and process test tiers; [`run-test-decodes-on-host`](../openspec/changes/archive/2026-12-07-run-test-decodes-on-host/) tasks 2.6.1 and 3.4.1.
- **Reached by:** comparing full PG or process tier durations before and after the host test decoder.
- **Impact:** the before and after totals ran under different machine load, so whether the tiers got slower is unknown; only paired per-file runs were compared, which do not measure contention at default concurrency.
- **Direction:** time both tiers on the same host and PostgreSQL allocation under comparable load, and lower the per-file capacity to 1 if they regressed.
- **Found in:** `run-test-decodes-on-host`.

#### KI-030 — Host decoder test cleanup does not confirm the decoder's process groups have gone

- **Status:** Open
- **Area:** every failure-path `finally` in the host decoder tests that signals a process group with `killProcessGroup` or `endGroup`: `intake-server/tests/host-decoder.test.ts` (`runControlled`, the two bootstrap cases, the failed-report case, the stopped-supervisor case and the dispatcher-exit case, which starts only a stand-in and no decoder), `tests/process/serial/host-decoder-supervisor.test.ts` and `tests/qualification/host-decoder-contention.ts`.
- **Reached by:** a host decoder test fails, or its watchdog wins, while a decoder is running.
- **Impact:** where a site launched a decoder, it could outlive a failed run unnoticed; at the dispatcher-exit case, which launches none, only the stand-in's exit is unconfirmed. Each of these paths signals the groups it knows and then waits for something else, or nothing: the launch, the watcher and stand-in, or the direct children. The contention check signals only its test runs' groups and leaves the detached decoder groups to the supervisor. None checks that the decoder's groups have gone.
- **Direction:** give the tests one cleanup helper that signals the known groups and waits, within a bound, for them to disappear, and fails if they remain; use it on every such path.
- **Found in:** `run-test-decodes-on-host`.

#### KI-031 — No test catches the supervisor starting the decoder before reporting its group

- **Status:** Open
- **Area:** `intake-server/tests/support/host-decoder-supervisor.ts`
- **Reached by:** a change that sends the go byte before writing the decoder's group ID to the runner.
- **Impact:** a decoder could run with no group known to the runner; only the order of two lines in the supervisor guards it, and the #342 mutation reversing them was not caught.
- **Direction:** add a test that observes the report before the decoder starts.
- **Found in:** `run-test-decodes-on-host`.

#### KI-032 — A journal outcome line whose `fsync` failed can still be read as complete

- **Status:** Open — [`name-agent-failure-causes`](../openspec/changes/name-agent-failure-causes/) keeps it as a known limit.
- **Area:** `intake-server/src/agents/shared-vm/journal.ts` (`journalTurn`); [shared-vm-execution](../openspec/specs/shared-vm-execution/spec.md), "Guest-reported provider error".
- **Reached by:** the guest appends a turn's whole outcome line, its `fsync` fails, and a later journal probe or replayed command reads the entry before the line is lost.
- **Impact:** the error propagates, but the entry reads as complete, with any detail record published beside it, so the turn can settle from an outcome the guest never confirmed on disk.
- **Direction:** confirm the outcome line in a form older guests still accept, which the two-line format can't express today.
- **Found in:** `name-agent-failure-causes` plan review.

#### KI-033 — A late refused Claude write loses a queued later failure until BI-031 PR-D

- **Status:** Planned — BI-031 (`explicit-agent-turn-state`) PR-D, with [`name-agent-failure-causes`](../openspec/changes/name-agent-failure-causes/) task 3.5.
- **Area:** `intake-server/src/agents/child.ts` (the stdin `error` handler), `intake-server/src/agents/session/session-adapters.ts`; [processing-agent-sessions](../openspec/specs/processing-agent-sessions/spec.md).
- **Reached by:** a Claude CLI writes a success result and then a later failure, such as a tool-policy refusal, while an operator write is in flight and the CLI refuses it.
- **Impact:** the stdin error fails the child and clears its queued frames, so the turn ends `agent_delivery_failed` rather than with the later failure the CLI reported.
- **Direction:** let a refused delivery write wait for the CLI's exit (BI-031's `awaitExit`), then expect the later failure.
- **Found in:** `name-agent-failure-causes` plan review.

#### KI-034 — `agent_request_refused` reads as a provider failure for local Codex requests

- **Status:** Open
- **Area:** `intake-server/src/agents/session/session-adapters.ts` (Codex JSON-RPC error replies), `intake-server/src/agents/failure-model.ts`; [processing-agent-sessions](../openspec/specs/processing-agent-sessions/spec.md), "Categorized failures with diagnostic disclosure".
- **Reached by:** the Codex app-server refuses a local request such as `initialize`, `account/read`, `config/read` or `mcpServerStatus/list`.
- **Impact:** the failure is `provider_network` with provider guidance, though the provider was never contacted.
- **Direction:** give local request refusals their own code or category, separately from thread and turn requests.
- **Found in:** `name-agent-failure-causes` plan review.

#### KI-035 — A lost VM final report is recovered only against a test peer

- **Status:** Open — [`name-agent-failure-causes`](../openspec/changes/name-agent-failure-causes/) task 6 records the limit.
- **Area:** `intake-server/tests/process/shared-vm-terminal.test.ts`, `tooling/deployment/tests/`; [shared-vm-execution](../openspec/specs/shared-vm-execution/spec.md).
- **Reached by:** verifying journal recovery of a turn's cause and provider error.
- **Impact:** the lost-report path is exercised by an inline peer in `intake-server/tests/process/shared-vm-terminal.test.ts`, which the plan extends to answer the probe with journal detail, and the qualification scripts check only outcome replay across images, so a real paired guest recovering detail after a dropped connection is untested.
- **Direction:** add a qualification run that drops the connection after a failed turn on a real paired guest and checks the stored cause.
- **Found in:** `name-agent-failure-causes` plan review.

#### KI-043 — A VM turn whose host inbox read fails settles through the journal probe, not by precedence

- **Status:** Open
- **Area:** `intake-server/src/agents/shared-vm/coordinator.ts` (the `nextDelivery` request), `intake-server/src/agents/shared-vm/guest-turn.ts`, `intake-server/src/agents/shared-vm/journal.ts`; [processing-agent-sessions](../openspec/specs/processing-agent-sessions/spec.md).
- **Reached by:** a running VM turn polls its inbox and the host's database read rejects.
- **Impact:** the coordinator throws before replying and closes the connection, and the guest treats the lost reply as an abort and doesn't append its outcome, so the turn goes to reconciliation. A provider result the CLI had already reached is not kept, and the failure is not reported as `agent_delivery_failed`.
- **Direction:** answer the guest with a versioned inbox-failure reply that its adapter records as a delivery failure, and test it through both relay paths.
- **Found in:** `name-agent-failure-causes` plan review.

### Low

#### KI-008 — The synthetic lead keeps an identity made stale without a notice

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts`
- **Reached by:** something other than a removal notice makes the lead's stated identity stale, such as a server-side cascade the lead is not told of. Under `/6` this includes Review removing a photo an identity or estimate relies on, including the photo of a fallback note, and undoing it before the lead next reads the batch: `/6` notices name no change, and the photo is back by the time the lead looks.
- **Impact:** the lead states nothing new for that lot until a new reading arrives, so the lot can be left without a current identity.
- **Direction:** read whether the lead's own proposals are current, rather than tracking it from notices.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-012 — A note corrected back to its sealed text does not bring a settled synthetic lot back

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts` (lots with nothing to cite)
- **Reached by:** Review corrects the sealed note of every reading a lot could cite, or the fallback note a label-only lot relies on, so the lot settles with no identity, and later edits that note back to exactly the text sealed.
- **Impact:** nothing requeues a lot with no stated identity, so it stays without an identity although a reading or note can be cited again. Correcting a note is common; correcting it back to the sealed text is not.
- **Direction:** requeue lots left without an identity on a revision notice, with note fetches that cannot fail the lot; making such lots wait instead would keep every corrected lot pending and fetching on each turn.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-016 — The synthetic lead's sequence world always forms lots as asked

- **Status:** Open
- **Area:** `intake-server/tests/synthetic-lead.test.ts` (`reviewWorld`, `propose_lot`)
- **Reached by:** Review editing an observation after it is recorded and before the lead proposes its lot.
- **Impact:** the server can refuse the lot write as `stale` and, after a re-read, suggest the observation rather than add it (`capture/evidence-observations.ts`). The world always adds active members at the old revision, so the lead's retry and suggestion paths are not exercised by the sequence test.
- **Direction:** advance write revisions, model the server's stale and suggested outcomes with citations, and inject an operator edit between recording and lot formation.
- **Found in:** `synthetic-lead-removal-and-notes`.

#### KI-019 — "Models listed from each provider" claims more than ships

- **Status:** Open
- **Area:** [app-settings](../openspec/specs/app-settings/spec.md), "Models listed from each provider"; `intake-server/src/agents/model-catalog/readers.ts`.
- **Reached by:** reading the requirement against the readers.
- **Impact:** the requirement says every list holds the exact models the provider offers for the current sign-in, kept with the CLI version of the read. A host Claude API-key read records no CLI version, Codex with an API key lists its built-in catalogue rather than only the models the key offers (the requirement's own scenario says so), and the shared VM's API-key fallback shows the generic built-in notice rather than a specific reason.
- **Direction:** reword the requirement to match what ships.
- **Found in:** `agent-model-catalog-and-step-instructions`.

#### KI-020 — The stored row and Settings for a Claude setup-token list are unchecked

- **Status:** Open
- **Area:** `intake-server/src/agents/model-catalog/` (the stored catalogue row) and the Claude card in Settings; [app-settings](../openspec/specs/app-settings/spec.md), "A provider that lists no models for its sign-in".
- **Reached by:** a live catalogue read of Claude signed in with a setup token, on the merged stack.
- **Impact:** task 8.4 checked only that the guest replies with the aliases and that the merged worker's reader classes the reply as not listed. Whether the stored row records `not_listed` and Settings shows the built-in list with that reason has not been seen live.
- **Direction:** read the stored row and open Settings after the next live Claude read.
- **Found in:** `agent-model-catalog-and-step-instructions`, PR-G (#300).

#### KI-021 — The effort each provider applies is unverified

- **Status:** Open
- **Area:** [processing-agent-sessions](../openspec/specs/processing-agent-sessions/spec.md), "Sessions run at the sealed effort".
- **Reached by:** any session run at a chosen effort.
- **Impact:** the session records the sealed and sent effort, but neither CLI reports the effort it applied, so a level the provider ignores or changes would go unnoticed. PR-E's live check confirmed only `sent_effort`.
- **Direction:** verify it if either CLI or provider starts reporting the applied effort.
- **Found in:** `agent-model-catalog-and-step-instructions`, PR-E.

#### KI-022 — "Codex checks stop and are forgotten" was not observed live

- **Status:** Open
- **Area:** [shared-vm-execution](../openspec/specs/shared-vm-execution/spec.md), "Codex checks stop and are forgotten"; `intake-server/tests/shared-vm-provider-status.test.ts`.
- **Reached by:** a Codex sign-in check that runs past 10 s, or a sign-out during a check.
- **Impact:** neither scenario happened in task 12.4's live check: every check finished in about 1–2 s, and signing out would have ended the live ChatGPT sign-in. Only PR-G2's guest tests cover them.
- **Found in:** `polish-ui-styling-and-loading`, task 12.4 (#343).

#### KI-024 — Task 9.4's phone checks ran on simulators only

- **Status:** Open
- **Area:** [capture-grouped-evidence](../openspec/specs/capture-grouped-evidence/spec.md), "Several photos from a phone in one go".
- **Reached by:** Take photos on a real iOS Safari or Android Chrome phone.
- **Impact:** the camera and library routes, including #344's Android Camera / Photo library choice, were checked on simulators, and picking several photos from the library was not recorded separately. Mitch accepted the task on that basis.
- **Direction:** repeat the check on real phones.
- **Found in:** `polish-ui-styling-and-loading`, task 9.4.

## Closed

None yet.
