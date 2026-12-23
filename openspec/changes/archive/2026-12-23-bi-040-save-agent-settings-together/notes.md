# Notes

## 2026-12-10T13:34+11:00 — Plan review: scope and bar

**Decision folded in before review.** On 2026-12-10, Mitch decided to use a Claude subscription token against Anthropic's `GET /v1/models`. It serves both as the token check and as the source of the shared VM's Claude subscription model list, in this change. He confirmed that a `claude setup-token` token gets the full list. His fallbacks apply only when Anthropic refuses OAuth on that endpoint: the list falls back to the CLI `initialize` read, and the check to a shape-only hold. Task 1 became a confirmation probe. #404 and #405 are now claimed fixed.

**Scope.** The plan artifacts: proposal, design, tasks, the three delta specs, and the BI-040 index entry. It covers:

- the page save, with validation and outcome states;
- held credentials and the ordered save with undo and resume (as first scoped; now credential versions chosen in one transaction, see the 21:30 entry);
- API keys in the guest;
- the Claude models-endpoint check and list, with their fallbacks;
- the readiness strip;
- the PR map.

**Non-goals.** These are settled decisions, not open for review:

- the approved S3 design;
- including API keys;
- the subscription-token terms decision;
- autosave on the other Settings pages.

Wording style is below the bar unless it makes a requirement ambiguous.

**Blocking bar.** A finding blocks when, if built as written, it leads to one of these:

- a user-visible wrong outcome in normal use;
- a secret leak;
- a credential or settings state the plan can't recover;
- a spec scenario that contradicts the design or the code it cites;
- a sync conflict;
- a task or PR map gap that leaves required behaviour unowned.

The plan is unmerged, so fixture and test detail warrants a lower bar.

**Checks run on the round 1 commit:**

| Check                                                                                                               | Result                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `openspec validate bi-040-save-agent-settings-together --strict`                                                    | Passed                                                                     |
| `pnpm openspec:overlap --change bi-040-save-agent-settings-together`                                                | Passed. It warns only that four active changes touch the same capabilities |
| `npx remark docs/PLANNED_FUNCTIONALITY.md openspec/changes/bi-040-save-agent-settings-together --frail --no-stdout` | Passed                                                                     |

No code tests apply.

## 2026-12-10T14:20+11:00 — Plan review round 1 (f3b1720b)

GPT-6.2 Sol, read-only. It found 1 critical and 10 important issues, all fixed in the plan.

**Findings and fixes:**

1. **Critical. Turns could read holds.** Turns mount `claude-store` read-only and `codex-state` read-write.
   - Fix: holds, journals and restore points move to `claude-holds` and `codex-holds`, mounted only into the management containers.
   - Fix: API keys go in `claude-key` and `codex-key`.
   - Fix: `tool-turn.sh` mounts only the turn's route credential, including only its own Codex generation.
2. **Lost commit answers and outages beyond an hour could lose recovery.**
   - Fix: a guest journal keyed by save ID and step; restore points kept until finish or undo is confirmed.
   - Fix: the intent's `direction` goes forward → undo once and never back.
   - Fix: a save journalled undone refuses late commits.
3. **The xact advisory lock doesn't span guest calls.** Fix: the intent row has an owner and a lease, every write checks the owner, and a busy scope answers 409 `save_in_progress` (new app-settings scenario).
4. **Catalogue reply versions.** Exact-key decoders on both sides, and the publisher overwrote the source. Fix: the greeting advertises `catalogReply: 2`, a version 2 request is sent only to such guests, and `read.source ?? reader.source` is stored. Both mixed-version directions are tested.
5. **Classifier evidence.** Fix: the OAuth-refusal discriminator is pinned only from a recorded live answer. Otherwise the fallback ships disabled as a deferred limit, and no other endpoint is called to provoke one.
6. **Credential-use clauses.** Fix: the token, key and egress requirements name the check and list-read uses. Codex egress no longer has a widen-for-all-turns option; task 3 stops and asks instead.
7. **#404's closure.** Fix: the Codex API-key exception is stated in "Models listed from each provider", the guest Codex API-key list is specified, and #404 closes in PR-Z when the wording syncs.
8. **#405's closure.** Fix: no longer claimed. The fallback still ships without a live check, so #405 stays open with its text updated.
9. **Readiness.** Fix: a session's sign-in refusal counts only if that session started after the credential in place was saved. A saved replacement clears the strip at once.
10. **Holds dropped by a second check.** Fix: holds are independent, with at most four per kind, a fifth refused, and Use releasing only the hold it replaces.
11. **Rollback.** Fix: the Claude store is unchanged (keys and holds go in new directories), and a Codex conversion script turns the generation layout back into a plain `account` before the old image starts.

**Self-found before round 2:**

- The guest trims models-endpoint entries to the fields the normaliser reads, to fit `CATALOG_FRAME_BYTES` (64 KiB).
- The design's mixed-version direction was backwards; now covered by fix 4.

**Impact check of these fixes:**

| Area           | Searched for                                        | Matches and result                                                                                                                                                                      |
| -------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hold clearing  | `newer hold`, `one hold per`, `at most one per`     | Only the rejected-alternative line remains. The state table, guest spec and server hold record are updated. The dialog's Use releases the replaced hold (app-settings body).            |
| Restore points | `one-hour expiry`                                   | None left. The state table merges restore point and journal. Codex generation retirement now waits for finish and the last turn's exit.                                                 |
| Ownership      | `scope lock`, `under the existing per-scope`        | Decision 4 and the state table use the lease. The failure table and app-settings gain "Another save in progress"; task 7's outcome lists it.                                            |
| Mounts         | `gains an api_key`, `gains columns`, `private /run` | Task 2's stale store line is fixed. The catalogue container gains `claude-key` read-only for Claude's API-key list (task 3). Status and catalogue still read only credentials in place. |
| Catalogue      | `source` readers                                    | `guestReader`, the publisher and the stored row are covered by task 2.2.6. The frame trim applies to Claude's subscription and both API-key guest reads.                                |
| Readiness      | Who reads the failure                               | The readiness read only. The card line stays historical; task 6 tests the replacement case.                                                                                             |

## 2026-12-10T14:55+11:00 — Plan review round 2 (946feb6e)

GPT-6.2 Sol found 10 important issues and no critical ones. It confirmed that round 1's other fixes hold. Nothing is fixed yet: the loop paused for Mitch's decision.

**The class that isn't converging: recovery and ownership of the cross-system save.** Round 1 found 2, 3 and 11 in it; round 2 found five more:

| #  | Finding                                                                                                    |
| -- | ---------------------------------------------------------------------------------------------------------- |
| 1  | A lost Postgres `COMMIT` reply is treated as failure, which undoes credentials whose settings did save.    |
| 2  | A guest crash between the live write and the journal write is unrecoverable.                               |
| 3  | The finish work is lost once the intent is deleted, and a confirmed undo drops its own replay fence.       |
| 4  | The lease fences the settings scope, but the guest credential is shared across scopes and legacy commands. |
| 10 | Codex rollback can delete the only restore point.                                                          |

The shared rule: the save is a distributed transaction with no durable decision record. Each case is a crash or lost reply at a boundary where neither side can work out the outcome.

**Other findings, outside the class:**

| # | Finding                                                                                                                                                                    |
| - | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5 | A confirmed undo leaves the draft naming a consumed hold.                                                                                                                  |
| 6 | PR-B doesn't own the coordinator, relay and launcher route contract for VM API-key turns. Codex subscription egress must deny `api.openai.com`, even on the public branch. |
| 7 | The versioned catalogue request must name the authentication method; PR-D must own catalogue invalidation on page save.                                                    |
| 8 | Readiness needs a projection keyed by route and credential generation, plus status-cache invalidation on save.                                                             |
| 9 | PR-C changes the live validator before its client exists. PR-D removes guest commands an app-only rollback needs.                                                          |

## 2026-12-10T15:40+11:00 — Round 2 fixes: the save becomes a two-phase commit

Mitch approved replacing apply-then-undo with a two-phase commit. Design decision 4 is rewritten: prepare locks the credential resource and changes nothing live; the settings transaction writes the decision row; apply is forward-only and idempotent; abort is presumed when there is no decision; tombstones fence late commands for 7 days. This settles round 2 findings 1–4 and 10 by construction, and finding 5 too, because holds aren't consumed until apply.

**The other findings:**

| # | Fix                                                                                                                                                                                                                                                                                                      |
| - | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6 | Task 3 owns the VM API-key route end to end: `guestRoute`, `bench-lane/2` offers, the relay passing the route before the container starts, and the worker's manifest check. Codex subscription turns treat `api.openai.com` as a protected host, so the public branch refuses it too.                    |
| 7 | Version 2 catalogue requests name the authentication method, with a generation per method and negotiation per connection, and API-key reads never go as version 1. The decision transaction marks changed sign-ins' lists. "Model list states" is modified, and task 9 removes the dialog-owned marking. |
| 8 | Readiness has its own projection keyed by route and credential identity, which each VM turn now reports. A confirmed save invalidates the status cache.                                                                                                                                                  |
| 9 | Page rules and `credentials` apply only to requests marked `page_save: 1` until PR-D makes the marker required. The guest keeps fenced legacy commands until a new task 12 in PR-E. Decision 10 has a version-pairing table. Sync and archive is now task 13.                                            |

**Impact check of these fixes:**

| Area              | Searched for                                              | Matches and result                                                                                                                                                                                                                                                                                             |
| ----------------- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Save protocol     | `undo`, `journal`, `restore point`, `finish`, `direction` | Only rejected alternatives and unrelated phrases remain. The state table replaces journal and restore point with prepared step, tombstone and save decision. The failure table, verification, risks, specs (now "Committing held credentials" with prepare, apply and abort) and tasks 2, 5 and 11 all follow. |
| Holds             | Where a hold's lifetime is read                           | The guest state row: a prepared hold doesn't expire. Server validation: the hold must be unexpired at prepare. The draft reference stays valid after an abort. The "Held credential expired" app-settings scenario still holds, since expiry is checked at prepare.                                            |
| Resource lock     | Every writer of a guest credential                        | Prepare from any scope; legacy `save`, `remove` and `disconnect`; Codex status promotion. All are refused as busy while a resource is prepared, in task 2.2.3 and the spec scenario "Another writer while prepared".                                                                                           |
| Recovery drivers  | Who reads the intent or decision                          | Save, retry, the settings read and the readiness read, each with a single-flight claim under the scope lock. Readiness now writes, through recovery, so task 6 depends on task 5's recovery helper; it already does.                                                                                           |
| Codex generations | Who deletes a generation                                  | Only after replacement and the last turn's exit. The rollback conversion refuses while a save is unsettled and handles the signed-out case.                                                                                                                                                                    |
| Rollout           | The PR map against decision 10                            | PR-C is gated by the marker. PR-D removes intake routes only. Task 12 in PR-E removes the guest legacy commands, after task 11's qualification.                                                                                                                                                                |

**Adversarial pass before round 3:** for each gap between the intent write, each prepare, the decision, each apply and the decision's deletion, I listed what can land there: lease takeover, hold expiry, other-scope prepares, a guest outage, dialog releases, concurrent recovery and a guest restart. Each is handled except one: a release of a prepared hold. That is now refused as busy (design decision 3; the spec scenario "Another writer while prepared").

## 2026-12-10T16:30+11:00 — Plan review round 3 (799e239a)

GPT-6.2 Sol found 1 critical and 9 important issues, all fixed.

| #  | Finding                                                                            | Fix                                                                                                                                                                                      |
| -- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | **Critical.** The Codex rename mount spanned Claude's directories.                 | Codex holds live in `codex-state/holds`, inside the one directory Codex management mounts. Turns mount only their own generation.                                                        |
| 2  | A lost apply reply couldn't be answered once another save replaced the credential. | Each step's outcome is recorded before unlock and kept until a `forget` sent after the server settles the save, then kept as a 7-day tombstone. Abort names every step, prepared or not. |
| 3  | The dispatch-key guard would suppress recovery deliveries.                         | The guest dedupes by save ID, step and phase, and every delivery gets a fresh dispatch key.                                                                                              |
| 4  | Try again and reconciliation lacked server outcomes.                               | Abort outcomes are bound to the payload digest, a receipt alone means saved, and outcomes are kept while anything is pending. Try again after a confirmed outcome is a new save ID.      |
| 5  | A Codex crash between the rename and the link swap.                                | Two replayable sub-steps, recognised by a marker written at prepare.                                                                                                                     |
| 6  | An old list could become current during the apply window.                          | The decision records the target generation, and publication keeps the mark until a read under it lands. The page marks its own queries before confirming.                                |
| 7  | Readiness during apply, and late outcomes.                                         | Outcomes are keyed by route and identity, the target identity counts while applying, and status is invalidated again on apply.                                                           |
| 8  | The plain launcher was missing from the API-key route.                             | Both launchers choose mounts and egress by route; the tool peer never gets a credential.                                                                                                 |
| 9  | Rollback can't cross the exact migration ledger.                                   | Settle, restore the database, then roll the guest back. The pairing table is limited to same-ledger releases.                                                                            |
| 10 | Task 12 removed the cancel the new dialog needs.                                   | Hold-flow `start`, `poll` and `cancel` commands are separate from the legacy ones, and the regression runs on the post-removal image.                                                    |

**Class note.** Findings 2–5 continue the cross-system recovery class, now as details of the two-phase commit: participant outcome retention, `forget`, delivery identity and replayable sub-steps. These are the protocol's standard parts, not new design cases.

**Impact check of these fixes:**

- **`forget` needed its own tracking.** The first draft deleted the decision before `forget`. The decision is now kept until `forget` is confirmed, and abort outcomes carry a forget-pending mark that recovery drives.
- **Readers of the target identity:** catalogue publication, readiness and phase 2 all read it from the decision row.
- **`codex-holds` references:** all replaced; the search found tasks 2 and design decision 7.
- **Launchers:** both are named in decisions 6 and 7, the state table and task 3.

## 2026-12-10T17:20+11:00 — Plan review round 4 (def14600)

GPT-6.2 Sol found 1 critical and 9 important issues. I checked each against the code (`relay.mjs:323-330`, `coordinator.ts:391-401`, `shared-vm/credential-command.ts:71-80`, `environment.ts:84-90`, main app-settings "Sign-in failures shown apart from the status"), and all are fixed.

| #  | Finding                                                                                                    | Fix                                                                                                                                                                                     |
| -- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | **Critical.** Holds inside `codex-state` were visible to turns from an older relay, which mounts it whole. | Codex holds move to `codex-holds`, mounted by name only into Codex management. Apply copies the held home into `codex-state` and renames it there, because the two are separate mounts. |
| 2  | An older guest closes the connection on an unknown action, so abort could never be acknowledged.           | The guest advertises `heldCredentials: 1` in its subscription greeting. No step is sent without it, each step is marked sent before dispatch, and abort fences sent steps only.         |
| 3  | A crash between recording a step's outcome and its cleanup.                                                | One store transaction for Claude; for Codex, the outcome is written with cleanup pending, which every later command finishes, and `forget` is refused until then.                       |
| 4  | Forget-pending abort outcomes had no recovery selector.                                                    | Recovery selects them, and rollback requires none left.                                                                                                                                 |
| 5  | The catalogue greeting change broke older workers.                                                         | Catalogue greetings stay unchanged; version 2 is advertised in the subscription greeting, which older workers tolerate.                                                                 |
| 6  | The catalogue mark could wait forever for a superseded generation.                                         | Keep it marked until apply is confirmed, then clear it for the target or any later generation.                                                                                          |
| 7  | Readiness used status facts about the old identity during apply.                                           | Every status fact carries its identity, and a decided save's target state is used while applying.                                                                                       |
| 8  | Host API-key saves had no presence source.                                                                 | Validation reads a per-profile presence: a worker-environment boolean on the host profile. Unknown never blocks. New scenario and task 5.2.9.                                           |
| 9  | Lane offers across versions.                                                                               | Subscription lanes keep `/1`; API-key lanes offer `/2` from their own relays, started by the managed launcher.                                                                          |
| 10 | The main spec's separate failure line contradicted the fixed-height card.                                  | "Sign-in failures shown apart from the status" is modified so the failure sits behind the credential row's help button.                                                                 |

**The loop is not converging on one class.** Findings 2–4 are more cross-system recovery cases, the third round running. I wrote down the rule they share, as four invariants in design decision 4: atomic or replayable writes, a recovery selector for every pending record, forgetting only after settlement and cleanup, and fencing exactly the steps that may have been delivered. Tasks 2.2.8 and 5.2.8 make the guest crash tests and the sequence test check these after every step, rather than patching one case at a time. I'm telling Mitch this at the round 5 report.

**Impact check of these fixes:**

- **Readers of the Codex hold location:** decisions 3 and 7, the state table, and tasks 2 scope, 2.2.4 and 2.2.8. A search for `codex-state/holds` now returns nothing.
- **`sent` step state:** read by abort, recovery and the sequence test; written only by phase 1.
- **The greeting flags:** both new flags go in the subscription greeting, which `coordinator.ts:302-312` already reads optionally; catalogue and command greetings are unchanged.
- **Presence per profile:** the validator in decision 2 and tasks 5 and 5.2.9. Readiness still uses the guest status only on VM profiles; it already handles the host profile through the provider status.

## 2026-12-10T18:05+11:00 — Plan review round 5 (89d9e2ca): stopped for a decision

GPT-6.2 Sol found 1 critical and 7 important issues. These are not fixed yet: the review loop reached its stopping point (about five rounds for a plan), so I'm asking Mitch how to go on.

| # | Finding                                                                                                                               | Class                         |
| - | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 1 | **Critical.** Turns from an older launcher still mount `codex-state` whole, so they can see a copied generation before the link swap. | Mixed versions during rollout |
| 2 | Capability flags ride on a turn guest's greeting, which may not exist yet; this would refuse an up-to-date VM.                        | Mixed versions (invariant 4)  |
| 3 | An abort deletes the only record of which participants must get `forget`.                                                             | Recovery (invariants 2 and 4) |
| 4 | The guest replay identity is the client's `save_id`, not a server-owned operation ID bound to scope and payload.                      | Recovery                      |
| 5 | The catalogue fence compares opaque identities (a Claude revision is a UUID); it needs an ordered epoch.                              | Recovery                      |
| 6 | Readiness status facts with identities have no mixed-version wire contract.                                                           | Mixed versions                |
| 7 | Plain Codex API-key turns have no defined path to `api.openai.com`.                                                                   | Route contract                |
| 8 | "Save the rest" after an expired hold can offer a save that validation would refuse.                                                  | Page rules                    |

**Two classes recur.** Cross-system recovery has come up in rounds 2–5, and support for mixed app and guest versions in rounds 3–5 (catalogue greetings, lane offers, old launchers' mounts, status decoders, capability negotiation). Most of the second class comes from promising rolling upgrades and app-only rollbacks between any app release and any guest image.

## 2026-12-10T18:40+11:00 — Round 5 fixes: the app and agent VM move together

Mitch decided on 2026-12-10 that this change doesn't need mixed-version compatibility. This applies only to this change; later changes keep their own rules once both sides include it. Design decision 10 is rewritten:

- The command, catalogue, status and lane-offer protocols take new version names, and a mismatched pair refuses the new behaviour.
- `vm:setup` drains turns before installing the image.
- Rollback across the change moves both sides: settle saves, run the Codex conversion, restore the database, then install both older builds.
- Today's guest commands stay only until PR-D removes their last caller in the same commit, so old task 12 (removal in PR-E) is gone. Sync and archive is task 12 again.

**The fixes:**

| # | Fix                                                                                                                                                                          |
| - | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | No turn from the older launcher runs after the draining refresh. Holds stay in `codex-holds`.                                                                                |
| 2 | Support is decided by the version 2 connection that carries the operation, not by another peer's greeting.                                                                   |
| 3 | The abort outcome records the providers it sent steps to and each `forget` acknowledgement; with nothing sent, it settles at once.                                           |
| 4 | Each intent gets a server-owned operation ID bound to scope, base revision and digest; the guest dedupes by it, and a reused `save_id` with another digest is refused first. |
| 5 | Every guest credential resource has an epoch that rises on every write, including today's commands. The catalogue fence and identities compare epochs.                       |
| 6 | The status protocol `/2` carries identity and epoch, and the worker's projection to the API keeps them; a mismatch is unknown status.                                        |
| 7 | Plain API-key turns get their own per-turn egress proxy and policy; plain subscription turns keep the shared socket.                                                         |
| 8 | Save the rest is offered only if the page is valid without the expired hold; a new fresh-setup scenario covers the refusal.                                                  |

**Impact check:** a search for `heldCredentials`, `modelCatalogVersion`, `legacy`, `older`, `version 1`, `task 13` and `/1` across the change found these:

- design decisions 3, 4, 6 and 10, and its compatibility, verification and rollback sections;
- tasks 2, 3, 5, 9 and 12, and the PR map;
- the proposal's reuse table and dependencies;
- two spec scenarios.

All are updated. The remaining "older" hits are about model groups. The epoch is read by prepare, status, turn records, the catalogue fence and readiness, all named in its state row.

## 2026-12-10T19:30+11:00 — Plan review round 6 (572709ae): no critical findings; stopped for a decision

GPT-6.2 Sol found no critical issues and 8 important ones. They are not fixed yet: the loop has passed its stopping point, so I'm asking Mitch.

| # | Finding                                                                                                                                                                                                | Class                            |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| 1 | Codex turns still open `/run/codex-state/use.lock` (`session-adapters.ts:457-463`), which the generation-only mount drops; a generation needs a pin from path resolution to teardown.                  | Delivery ownership               |
| 2 | `pnpm dev` also refreshes a stale image (`vm-setup.cjs:225-279,360-388`), and Pause all is per scope; the drain needs a VM-wide admission fence on both refresh paths.                                 | Lock-step cutover                |
| 3 | `guest-turn.ts:111-128` refuses API-key attempts before the worker, and the API-key child gets no loopback proxy (`environment.ts:84-91`).                                                             | Route contract (round 2's class) |
| 4 | A removal or sign-out leaves bare absence, so a crash before the epoch write can't be replayed.                                                                                                        | Recovery, invariant 1            |
| 5 | Recovery reaches an intent only through its own scope; a restart against another target context can't drain it. Claims after a driver dies, and `forget` after the tombstone expires, are unspecified. | Recovery, invariant 2            |
| 6 | The spec still dedupes guest commands by `save_id`, and receipts are global (`settings.ts:244-268`); one reconciliation lookup across intent, receipt and abort outcome is needed.                     | Recovery, stable identity        |
| 7 | Validation and readiness can read opposite credential states during a delayed apply; a settings-only save in that scope isn't refused as busy.                                                         | Recovery, epoch projection       |
| 8 | API-key "Check again" has no request path; today only Codex has `refresh` (`coordinator.ts:655-666`).                                                                                                  | Task coverage                    |

Round 6 also confirmed that the two-phase commit is viable, and that the `page_save` gate, PR-D's removal ordering and the archive ordering hold.

## 2026-12-10T20:10+11:00 — Round 6 fixes, part 1 (findings 1, 2, 3, 8)

Mitch asked to fix all eight findings and continue rounds until one is clean, checking in after five more rounds without a clean review, or sooner if a wider design change might address the recurring themes.

| # | Fix                                                                                                                                                                                                             |
| - | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Launchers pin a Codex generation with `codex-state/pins/<n>.lock`, taken under `link.lock` (which apply also takes), until confirmed teardown. The adapter drops its `use.lock` `flock` in PR-A.                |
| 2 | One refresh helper serves `vm:setup` and `pnpm dev`'s auto-refresh: a VM-wide admission fence, a verified drain, then admission reopened once the matching relays are active.                                   |
| 3 | The API-key route goes through `guest-turn.ts`'s route check, `guest-main.ts`'s loopback proxy, `environment.ts`'s child environment, the tool supervisor and terminal probes. Verified through real admission. |
| 8 | Check again for a key: a method-aware status refresh checks the key in place, and results are stored by epoch.                                                                                                  |

Findings 4–7 are held: they are all the recurring recovery class, and I'm proposing a wider design change to Mitch first.

## 2026-12-10T21:30+11:00 — Redesign: credential versions with the in-use choice in Postgres

Mitch's instruction on 2026-12-10: fix all of round 6's findings and keep running rounds until one is clean. Check in with him if five more rounds (through round 11) end without a clean one, or if a wider design change might settle recurring themes. One such change was proposed, and he approved it.

**The change.** The guest keeps each checked credential as an immutable version, deleted only when the server asks. Postgres holds an in-use row per paired VM and credential kind, written in the settings transaction. Each turn mounts only the version its start line names, pinned until teardown. Clean-up deletes versions nothing uses. Gone: prepare, apply, abort, `forget`, tombstones, epochs, intents, decisions, the recovery drivers and the Codex link swap.

**Round 6 findings, settled:**

| # | Settled by                                                                                                                             |
| - | -------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Pins are per version and taken by the launcher; the adapter drops its `flock` (decision 7).                                            |
| 2 | The refresh helper's admission fence (decision 10, kept).                                                                              |
| 3 | The API-key route through `guest-turn.ts`, `guest-main.ts` and `environment.ts` (decision 6, kept).                                    |
| 4 | Removal sets an in-use row to `none`; nothing on the guest changes.                                                                    |
| 5 | There is no pending save state to recover. Clean-up runs on any read for the paired VM, and a delete of an unknown ID answers deleted. |
| 6 | The guest has no save operations. Replay is today's receipt.                                                                           |
| 7 | Validation and readiness read the same in-use rows, and validation reads them in the save's transaction under a VM credential lock.    |
| 8 | Check again names the version (decision 6, kept).                                                                                      |

**Impact check:**

- **Search.** I searched for `prepar`, `apply`, `abort`, `forget`, `epoch`, `tombstone`, `generation`, `intent`, `applying`, `lease`, `in progress`, `didn't finish`, `claude-holds` and `codex-holds` in the proposal, design, tasks and specs. The hits are rewritten or deliberately historical: rejected alternatives, and today's code in the context section.
- **Readers of the in-use row:** dispatch, validation, readiness, status requests, the catalogue's current-list rule and clean-up. All are named in its state row and in tasks 5 and 6.
- **The guest default:** read through `go default`, status, catalogue and validation until a row exists.
- **Adversarial pass.** For the gaps between `has` and the transaction, clean-up's list, mark and delete, and dispatch and mount, these can land: a release, a save adopting a hold, a check answer arriving late, today's commands moving the default, and a turn pinning. Each is handled by:

  - the marking transaction re-reading records;
  - the one-hour rule for unknown versions;
  - the pin;
  - the attempt retry.

  One gap was fixed: the old default had no retirement time, so clean-up could delete it the moment the first row was written. It now counts as retired from that write.
- **Cross-change:** BI-036 (prepared VM guests) starts guests before a turn is known. The limit is recorded on its plan and in design risks.

## 2026-12-10T22:20+11:00 — Plan review round 7 (e7730961)

GPT-6.2 Sol found no critical issues, 6 important and 1 minor, and confirmed that the one-transaction design should stay. All are fixed.

| # | Finding                                                              | Fix                                                                                                                                                                                                     |
| - | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | The `has` preflight could hide a committed save after a lost answer. | The receipt is checked before any guest call and again under the locks.                                                                                                                                 |
| 2 | Expired holds stayed `held` forever.                                 | "Held" means `state = held` and unexpired, read under the VM credential lock, for the limit, for saves and for clean-up.                                                                                |
| 3 | Lanes were claimed by route only, and probes needed a credential.    | A lane is started for one attempt's version, an attempt claims only a peer of its route and version, probes start with `go probe`, and a failed mount greets `credential_missing`.                      |
| 4 | The fence and the pin stopped short of Docker's lifecycle.           | Launchers hold `admission.lock` from the fence check through confirmed creation, and label containers with their version. Delete refuses while a labelled container remains, even if its launcher died. |
| 5 | The replacement list read wasn't durable.                            | A version mismatch makes a read due on the worker's own schedule, for every scope; publication rechecks the version; the outside-app scenario is rewritten.                                             |
| 6 | Removal vs. the offline-refusal scenario.                            | A removal needs no guest; a new scenario covers removing while offline; the Management refusal scenario says so; provider-runtime wording now uses "in use".                                            |
| 7 | Stale wording.                                                       | The proposal migration, PR-B's checklist, and the attempt version in its own table `agent_attempt_credential`.                                                                                          |

**Impact check:**

- **The lane-per-version change** touches the coordinator in PR-A (task 2). Task 5's dispatch now reads the in-use row and starts no lane for `none`, and the verification table covers it.
- **Readers of "held"** (search for `held`): the four-hold limit (decision 3), save validation (decision 2), clean-up (decision 4) and the state table row. All use the same definition.
- **Removal without a guest:** the failure table, the spec scenario and task 5.2.6.

## 2026-12-10T23:10+11:00 — Plan review round 8 (3b34b6cd)

GPT-6.2 Sol found 1 critical, 7 important and 1 minor issue. All are fixed.

| # | Finding                                                                                                                     | Fix                                                                                                                                                                                                                  |
| - | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | **Critical.** Codex threads live under `CODEX_HOME`, so replacing a credential version, or a fresh API-key home, lost them. | Durable `codex-threads/<route>` stores are bind-mounted over the thread paths. The import moves existing threads; rollback copies them back. Task 2.1 confirms the paths from the pinned Codex source.               |
| 2 | `go default` had no match rule.                                                                                             | Three selectors (`<version_id>`, `default`, `probe`); `default` resolves once under the pin; a greeting binds to its offer; the per-turn command carries the resolved version; the relay's 16-byte start line grows. |
| 3 | An unconfirmed Docker create escaped the label.                                                                             | A `pending/<run_id>` record from before the create, reconciled with Docker by name; delete and the drain fail closed until then.                                                                                     |
| 4 | Nothing triggered clean-up when the VM returned unattended.                                                                 | The session worker runs clean-up on start, on reconnect and every ten minutes.                                                                                                                                       |
| 5 | A lost Codex completion reply stranded the sign-in.                                                                         | The guest keeps `login_id → version_id` until the login's deadline, with no device code; hold records are idempotent by version.                                                                                     |
| 6 | The `has` failure could hide a conflict or an unprovable outcome.                                                           | It is reported after the replay, pruning-watermark and revision checks; an unprovable outcome offers Reload.                                                                                                         |
| 7 | PR-C had two credential authorities.                                                                                        | PR-C refuses `credentials` and writes no in-use row; PR-D turns them on in the commit that removes today's commands.                                                                                                 |
| 8 | Two main requirements contradicted the change.                                                                              | "Provider default sealed at queue time" is modified, so page saves refuse all-off while stored rows still load. Check again moves to a `recheck` command, leaving the status read read-only.                         |
| 9 | Stale summaries.                                                                                                            | The notes' original scope is labelled; the BI-040 size line is updated.                                                                                                                                              |

**Impact check:**

- **Thread store:** touches the launchers (task 2), the import, rollback, and API-key turns (the `codex-api` home now holds threads only). A search for `codex-api` found decisions 6 and 7; both are updated.
- **`recheck`:** added to the command table in decision 10 and to task 3; the status protocol stays read-only.
- **Activation gate:** affects the PR-C and PR-D rows, task 5.2.5 and decision 10.

**Classes:** findings 2 and 3 continue round 7's route-contract and Docker-lifecycle threads, and 4–6 continue its post-commit recovery thread, each narrower than before. The critical finding is new: a credential home also held durable state. I'm not proposing another design change.

## 2026-12-10T23:50+11:00 — Plan review round 9 (f67ea6cd)

GPT-6.2 Sol found no critical issues and 8 important ones.

**Fixed now (one-off contract gaps):**

| # | Finding                                                                  | Fix                                                                                                                                                                                             |
| - | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6 | Codex background checks still followed the old sign-in lifecycle.        | MODIFIED "Codex checks stop and are forgotten": checks and results are per version, and a read naming another version or a delete stops the old check. Task 2.2.15.                             |
| 7 | PR-C's activation criteria contradicted each other.                      | PR-C's credential writes are built but off, in the task map, the task text and 5.2.5; PR-D turns them on.                                                                                       |
| 8 | Queue-time settings and dispatch-time credentials weren't distinguished. | The app-settings requirement and the proposal say that settings are sealed at queue time and credentials are resolved at each dispatch. Task 5.2.7 adds a queued-before, dispatched-after test. |

**Held for a design decision (recurring classes):** findings 1–5 are the third round in a row for three classes:

- **Docker lifecycle fencing** (round 7 #4, round 8 #3, round 9 #1). The shared rule: a credential version and the refresh drain must stay protected until Docker has proven every create and remove settled.
- **Guest preflight versus the authoritative outcome** (round 7 #1, round 8 #6, round 9 #2 and #3). The shared rule: a save's answer comes only from server records, and no guest result may come before or mask it.
- **Catalogue identity** (round 7 #5, round 9 #4 and #5). The shared rule: every asynchronous list outcome is stored under the identity it observed and is never compared later against a moving pointer.

Per the review-loop rule, I stopped patching case by case and proposed design changes that remove each class. They are listed in the next entry once Mitch decides.

## 2026-12-11T00:40+11:00 — Design change for the recurring classes

On 2026-12-10, Mitch chose all three proposed changes ("All three") for round 9's findings 1–5.

| Class            | Change                                                                                                                                                                                                                                                                                                                                                                                                                     | Settles                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Docker lifecycle | `bench-turn-keeper`, one guest service, makes every create and remove call for every container of a launch and journals each run with `fsync` before calling Docker. Delete asks it to `retire` a version; the refresh helper's `close` and `drain` go through it. A keeper restart with a create in flight restarts Docker before answering. Pins, labels, pending records, the fence file and `admission.lock` are gone. | Round 9 #1; rounds 7 #4 and 8 #3 by construction             |
| Save outcome     | A save makes no guest call; `has` is dropped. Expired hold records are kept as `deleted` for seven days, so Save still says "wasn't saved in time". A version lost after its check shows as missing at its first turn and status read.                                                                                                                                                                                     | Round 9 #2 and #3; round 7 #1 and round 8 #6 by construction |
| Model lists      | VM list rows are keyed by paired VM, provider, method and version. Every read outcome goes only to its own version's row. The worker works out the reads due from the in-use rows and hold records, not its scope.                                                                                                                                                                                                         | Round 9 #4 and #5; round 7 #5 by construction                |

**Impact check:**

- **Searches** for `has`, `pin`, `pinned`, `label`, `pending`, `admission.lock`, `fence`, `held key lost`, `confirm it still`, `publishing transaction` and `scope-keyed` across the proposal, design, tasks, specs and the BI-036 README. The remaining hits are unrelated: the pinned CLI and OAuth refusal, role and label tests, and the bar pinned to the window.
- **Readers of the keeper's journal:** delete (`retire`), the refresh drain, the keeper's restart, and dispatch resolving `default`. All are in the state table and tasks 2.2.3, 2.2.10, 2.2.12 and 2.2.13. The rollback conversion still runs while admission is closed.
- **Readers of the hold record's `deleted` state:** save validation and pruning, both covered in the state table and task 5.2.6.
- **Readers of VM list rows:** the settings and pickers, through the scope's version in use, and the worker's due-read set. The migration now re-keys VM rows. Task 5.2.7 and the Current list verification row cover them.
- **Specs:**
  - The shared-vm command requirement and its scenarios say a save needs no guest.
  - app-settings' "can't confirm the key" scenario became "Saved while the agent VM is offline".
  - The "outside the app" list scenario is updated.
  - A new "A launcher dies while its turn starts" scenario is added.

## 2026-12-11T01:30+11:00 — Plan review round 10 (a82eacd2)

GPT-6.2 Sol found no critical issues and 8 important ones, and said the one-transaction design should stay. All are fixed.

| # | Finding                                                                   | Fix                                                                                                                                                                                                                                                                                      |
| - | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | The refresh fence couldn't protect the keeper's first install.            | Step 0: stop the old relays and launchers, remove every turn container, install the keeper closed. Task 2.2.16.                                                                                                                                                                          |
| 2 | Keeper recovery gaps.                                                     | A launcher's closed connection counts as a stop. A restart in any phase restarts Docker and writes receipts. Retirements are journaled. The keeper writes the digest-checked reap receipt. Interrupted turns settle through the exact-journal probe, never retried blindly. Task 2.2.17. |
| 3 | Tasks still had the save preflight.                                       | Tasks 5.1, 5.4 and the verification row now have no guest call. The answer is sent on commit with after-commit work in the background. Clean-up's `list` holds no lock.                                                                                                                  |
| 4 | Clean-up had no recovery selector independent of the guest's list.        | `deleting`, released, retired and expired records are selected whether or not they are listed, and an idempotent delete settles them. Task 5.2.10.                                                                                                                                       |
| 5 | Catalogue v2 couldn't learn the default's ID.                             | A `default` selector whose answer names the concrete version; the scope shows the newest row read as default.                                                                                                                                                                            |
| 6 | The projection contradicted the hold, `not_listed` and failure scenarios. | Held versions are never read. Projection states are spelled out. The earlier list is kept after its version is deleted until a later list lands.                                                                                                                                         |
| 7 | Check again had no version-bound route.                                   | `POST …/providers/{provider}/check` with method and version, 409 `credential_changed` on a mismatch, and the status GET loses `refresh`. Task 5.2.11.                                                                                                                                    |
| 8 | Two UI outcomes were lost.                                                | MODIFIED "Effort beside every model picker" (changes go to the draft). Added the "Outcome no longer provable" scenario with Reload.                                                                                                                                                      |

**Impact check:**

- **Searches:** `fail and retry` (none left), `Deleted with its version` (state row updated), `refresh=true` / `refresh` (design Check again and task 5.2.11), `confirm` in tasks (5.1 and 5.4 updated), `default` in catalogue text (decision 6 and decision 10's table).
- **Readers of the kept list rows:** the scope projection and clean-up's delete settlement, which removes a row only once a later list exists.
- **Keeper restart vs. resume:** interrupted turns go through the existing exact-journal probe, and the main "Fenced resumes" requirement is unchanged.

**Classes:** findings 1–2 extend the keeper's ownership to its install and crash edges. Findings 5–7 are identity at the catalogue and Check again boundaries. Findings 3 and 8 are propagation. No finding reopens a class the round 9 design removed.

## 2026-12-11T02:15+11:00 — Plan review round 11 (6cb7e95d)

GPT-6.2 Sol found no critical issues and 7 important ones, and kept the one-transaction save. These are recorded here, not yet fixed. Rounds 7–11 ended without a clean review, so I checked in with Mitch as he asked.

1. First install can miss a legacy `docker run` that outlives its launcher. Fence legacy launches and quiesce Docker before installing the keeper.
2. After a keeper restart, a turn with no terminal record keeps its slot, because the probe reads the outcome journal, not the reap receipt. Use the removal proof to release the slot as interrupted.
3. The clean-up recovery selector takes every `retired` record, which bypasses the ten-minute grace. Use one eligibility predicate, and retry `deleting` records separately.
4. The newest `default` list isn't proof of the current default. Track the observed default, or `none`, apart from list reads; keep an unresolved failure on the selector; drop `held` from the proposal's due set.
5. Editing after a lost Save answer gives a new save ID before the first save is settled. Freeze the original payload and ID until it is settled, and read the settings after a confirmed replay.
6. The import leaves the legacy secret-bearing `claude-store` and Codex `account` behind with no retirement. Scrub them after verifying the import, and rebuild them only on rollback.
7. Two API-key isolation scenarios contradict each other for Codex's own key.

**Trend:** none is critical, and none reopens a class removed in round 9. The keeper findings are at its upgrade and crash edges, the catalogue finding is the default's identity, and findings 5–7 are new and narrow.

## 2026-12-11T02:50+11:00 — Round 11 fixes, and the decision to merge

On 2026-12-11, Mitch decided: fix round 11's seven findings, merge the plan PR, then review the merged plan and register its findings for follow-up.

| # | Fix                                                                                                                                                                                                                                                                                                |
| - | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | First install stops the old launchers, then restarts the guest's Docker so a create that outlived its launcher settles, before removing every turn container. Task 2.2.16.                                                                                                                         |
| 2 | With no terminal record but a digest-bound reap receipt, the probe settles the attempt as interrupted with its worker removed and releases the slot, never as succeeded or replayed. Task 2.2.17.                                                                                                  |
| 3 | One eligibility rule for listed and unlisted records: no version retired less than ten minutes ago is chosen; `deleting` records are retried as they are. Task 5.2.10.                                                                                                                             |
| 4 | New `agent_credential_observed_default` (a state-table row) is recorded from guest `list`, status and legacy command answers, including `none`. List reads are always bound to a concrete ID, and a failure before naming a version changes no row. `held` is dropped from the proposal's due set. |
| 5 | An unconfirmed save stays frozen, later edits are kept apart, and Save is disabled until it is settled. A confirmed replay reads the settings. Task 10.                                                                                                                                            |
| 6 | The import is resumable and scrubs the legacy `claude-store` secret and Codex `account` sign-in after verifying. Rollback rebuilds them. Task 2.2.5.                                                                                                                                               |
| 7 | The isolation scenario is split: subscription turns mount no key, and a Codex API-key turn mounts only its OpenAI key version.                                                                                                                                                                     |

**Impact check:**

- Searched for `default` in the catalogue text. The protocol rows now name concrete versions; dispatch's `go default` lane selector is unchanged and separate.
- Searched for `left as they were`; none left.
- Searched for `retired`; clean-up's steps 2 and 4 share one rule.
- The observed default is read by the catalogue due set and the scope's projection, and is listed in the state table and migration.

## 2026-12-11T03:40+11:00 — Post-merge review of the merged plan (caeb6839)

Mitch decided after round 11 to merge, then review the merged plan and register its findings. GPT-6.2 Sol confirmed round 11's clean-up predicate and the guest-free transaction. It found 10 important issues and no critical ones.

- **Fixed here (finding 10):** the rewritten "Effort beside every model picker" sat under `## REMOVED Requirements`, so sync would have deleted it. It is moved under MODIFIED. "One searchable model picker" and "Instructions for each step" are modified too, so no main scenario still saves a picker choice or step text at once.
- **Registered (findings 1–9):** deferred limits PM-1 to PM-9 in design.md "Risks and open decisions", each with its owning PR and a priority. Tasks 2.0, 3.0, 5.0, 7.0 and 8.0 make each one block its delivery PR. These are limits of unbuilt behaviour, not known issues, per AGENTS.md.
- **Impact check:**
  - `openspec validate --strict` and the overlap check pass.
  - The three moved or modified requirements keep the main spec's scenario names.
  - A search for "saves it", "saves at once" and "choose Save" in the main app-settings spec finds no remaining unmodified immediate-save scenario in Settings › Agents. The InvenTree token rows are a separate, explicit Save.

## 2026-12-10T19:00+11:00 — Implementation starts; PR-A's limits resolved and task 2 split

Mitch authorised implementation on 2026-12-11. Task 2.0 resolved PR-A's deferred limits in the design:

| Limit | Resolution                                                                                                                                                                                                                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PM-1  | `vm:setup` and `pnpm dev` share a per-VM host lock. `vm:setup` refuses while any relay for the VM runs on the host, found by its `relay.mjs <vm>` command line, so an older release's `pnpm dev` is caught too. Only the managed launcher reopens the keeper, with its image digest, after `confirmChildren`. |
| PM-2  | The keeper writes a `runs/<run_id>.removed` record for every removed run. The guest's greeting gives the coordinator the `run_id`, which it records in the command before sending, so the proof is bound to the exact command for plain and tool launches.                                                    |
| PM-3  | The versions store keeps `epoch` and `generation`. Observations are kept only if newer by generation within an epoch, or by request order across epochs. Catalogue `/2` has one request shape with a concrete version.                                                                                        |
| PM-5  | No import marker: legacy material is the trigger, and the version is found by content hash, so the import is idempotent across rollback and re-upgrade.                                                                                                                                                       |
| PM-8  | The existing turn command, already recorded before sending, is the dispatch envelope; it gains a `credential` field, and the manifest is unchanged.                                                                                                                                                           |

**Departure:** task 2 bundled the turn keeper, versions and lane selectors, which is too broad for one PR under the schema's one-task-one-PR rule. I split it:

- **Task 13 (PR-A0, first):** the turn keeper and the refresh helper.
- **Task 2 (PR-A):** versions, commands, the import, and default mounts through the keeper.
- **Task 14 (PR-A2):** lanes per version, the command's credential field, and probes reading removal records.

The moved checklist items are now 13.2.x and 14.2.x.

**Task 1:**

- The pinned CLI is 2.1.319.
- The reader sends `anthropic-version: 2023-06-01` (`readers.ts:327`).
- The malformed-token probe answered `401 authentication_error`, "Invalid bearer token".
- The valid and revoked probes wait for Mitch's tokens.

## 2026-12-10T19:10+11:00 — How the turn keeper runs

Task 13 departs from the design's wording in three places. None of them changes what the design guarantees.

- **The keeper runs on the VM's host.** It must restart the guest's Docker service after a crash, so it can't itself be a container. The Lima VM runs Alpine with OpenRC, not systemd. So the keeper is a dependency-free Node program under OpenRC, with Node from `apk`. The refresh helper installs and updates it. Its service is ordered after Docker but doesn't depend on it, so restarting Docker doesn't restart the keeper.
- **Launchers attach; they don't create.** The keeper creates each turn container. The client, `bench-turn launch`, then attaches with `docker start -ai` and holds the keeper connection for the run. Attaching is neither a create nor a remove, so every create and remove call still comes from the keeper.
- **The keeper owns the tool turn's directory.** The launcher doesn't pass the reap receipt's path in `start`. The keeper creates the tool turn's working directory, so it reads the receipt from there.

## 2026-12-10T19:25+11:00 — Turn keeper built; smaller decisions

The keeper, its client, the installer and the refresh changes are in place, with tests for 13.2.1 to 13.2.4.

- **The host lock lives in Lima's home.** It is `$LIMA_HOME/_bench-intake/<vm>.lock` (default `~/.lima`). That makes it shared by every checkout, unlike `pnpm dev`'s supervisor lock, which is per state directory. A holder whose process is gone, or whose pid was reused, is taken over.
- **`pnpm dev` checks for relays too.** The design asks only `vm:setup` to refuse while relays for the VM run. The managed launcher makes the same check before its refresh, because a `pnpm dev` from another checkout would otherwise keep launching through the old path while this one reinstalls.
- **The keeper is refreshed only when something changes.** `vm:setup`'s Turn keeper step and `pnpm dev`'s refresh run the installer only when the keeper's code or config, or the guest image, isn't current. The installer closes and drains before it changes anything, and leaves admission closed. When nothing changes, admission is left as it was, and the managed launcher reopens it after `confirmChildren` in either case. No relay of an older release can run then (lock and relay check), so leaving it open admits only this launcher's relays.
- **The fresh-boot sweep stays.** The main spec `development-launcher` has the launcher remove stopped turn containers left by a stopped VM. That sweep removes exited containers only, by ID and without force, so it can't race a run the keeper is creating. It stays as it is, and the keeper still confirms each of its runs gone.
- **Other plans cite `tool-turn.sh`.** `bi-038-faster-vm-agent-turns`, `bi-036-prepared-vm-guests`, `bi-037-automatic-qualification-cleanup` and `bi-032-name-agent-failure-causes` describe launches through the retired `tool-turn.sh`. Their launch steps now belong in `tooling/deployment/keeper/` (container specs and the keeper). Those plans need updating before their delivery PRs; that is listed in PR-A0's body as an open item for them.

## 2026-12-10T19:38+11:00 — Real-VM refresh; qualification runs through the keeper

`bench-agent-m1-local` was refreshed from the current release. The first install ran `turn-keeper.sh` directly. Its later upgrade ran through `pnpm vm:setup`, which went through the close, drain and config path and left admission closed. `open` then refused the old digest and accepted the new one. The keeper was also exercised on the VM: real launches, a keeper `SIGKILL` with a tool run journaled, and a launcher `SIGKILL`. Results are on the PR.

**Departure:** a start names its own guest directory and image. The first build refused any start whose directory or image differed from the managed installation's. That would have refused every `tests/dispatch/smoke.sh` run, since each one uses its own pairing directory and runner image. The keeper now checks only their shape, as the relay checks its arguments. Admission still gates every start, and `open` still takes only the installed digest. `smoke.sh` opens a closed keeper for its run and closes it again at cleanup only if it opened it.

**Mistake, cleaned up:** a first `pnpm vm:setup` from the worktree ran without the root `.env`. It fell back to the default VM name and created a new `bench-agent` VM. I stopped it and deleted that VM and the three image tags the run had made; nothing else was touched. Later runs used `INTAKE_ENV_FILE` pointing at the root `.env`, after printing the resolved plan.

## 2026-12-10T20:30+11:00 — PR-A0 review round 1 (GPT-6.2 Sol, 7d0aa114) and the merge of #549

The scope, the bar and the checks already run were given to the reviewer, as the PR body lists them. It found four blocking findings and three non-blocking ones; all seven are fixed in this PR.

| # | Finding                                                                                                | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| - | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A create call killed by its timeout can still finish in the daemon after the run is cleared.           | A call that ends without Docker's answer marks the entry `uncertain` in the journal. Its removal restarts Docker before trusting an empty list, as recovery does. A test with a daemon that registers the container after the CLI is given up on fails without the fix.                                                                                                                                                                                                                                                                                         |
| 2 | A reap claim under `/run` is lost on a guest reboot, and a failed receipt write dropped a valid claim. | Tool run directories live under `/var/lib/bench-turn-keeper/turns`. A missing, malformed or mismatched claim (or a missing session file) is final and logged. Any other failure is retried, and the run stays journaled until the receipt is written; the receipt's directory is synced.                                                                                                                                                                                                                                                                        |
| 3 | Two refreshes can both take over a stale host lock.                                                    | The lock is a kernel `flock` held by a small `perl` child for the claimant's life. The kernel frees it when the claimant exits however it exits, and only one claim can hold it. This supersedes the stale-holder takeover in the 19:25 entry.                                                                                                                                                                                                                                                                                                                  |
| 4 | An interrupted install wedges later refreshes.                                                         | `install.sh` starts an installed keeper that isn't running (it recovers its journal) before closing and draining it. It writes the client wrapper before the init script, and publishes the code marker only once the keeper answers. The host's probe takes the keeper as current only when `bench-turn status` answers.                                                                                                                                                                                                                                       |
| 5 | A `vm:setup` that only changes policy or services skips the fence.                                     | `vm:setup`'s keeper step closes and drains a current keeper as well. This supersedes "the keeper is refreshed only when something changes" in the 19:25 entry, for `vm:setup`. `pnpm dev`'s refresh still installs (and so fences) whenever anything is stale.                                                                                                                                                                                                                                                                                                  |
| 6 | Smoke runs bypassed the keeper.                                                                        | Smoke cleanup stops each of its runs with `bench-turn stop`. The keeper admits a run's own guest directory and image (19:38 entry).                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 7 | The branch predates #549 (prebuilt guest bundles, launch records).                                     | Merged `main`. The keeper's containers start the bundles (`node --no-experimental-strip-types --enable-source-maps dist/guest/<entry>.mjs`). `bench-turn launch` writes a `guest_launch` record for each container the keeper created, from the keeper's answer, including a refused start's. The relay writes only its `dispatch` record. `relayLaunches` counts only `dispatch` records. `tool-turn.sh` and its Python test stay deleted, with #549's new checks ported to `turn-keeper-specs.test.cjs`, which runs the records through `check-launches.cjs`. |

**Impact check before round 2:**

- Readers of the changed state:
  - `entry.uncertain` is set only by `launch()` and read only by `finishRemoval`. Recovery passes `dockerRestarted`, so a recovered uncertain run doesn't restart Docker twice.
  - The new `turns` default is read by `createToolTurn`, `finishRemoval` (receipt, `rm`) and the init script's `checkpath`; `/run/bench-turn-keeper` is no longer made.
  - A refused start's answer now carries `launches`, read only by `bench-turn launch`.
  - The probe's third line is read only by `keeperCurrent`.
- Sibling call sites: `rg "tool-turn|CREATE_TIMEOUT_MS|claimVmLock|run_guests|role === 'supervisor'"` across `tooling`, `intake-server/tests` and the deployment README.
  - `claimVmLock` has two callers, `vm:setup` and the managed launcher; both now await it.
  - `run_guests` is used in smoke cleanup and its post-mode check; the check still reads Docker's list, which is right.
  - The remaining `tool-turn` hits are archived changes and other active plans (open item below).
- Moved code: the fence now runs in `vm:setup` before the runner load and services; the marker is written after the keeper answers instead of before the restart.
- Set and cleared:
  - `uncertain` is cleared when the entry leaves the journal.
  - The lock is cleared by the kernel on exit, or by `release()`.
  - A turn directory is removed in `finishRemoval` after the receipt, never before.

## 2026-12-10T21:30+11:00 — PR-A0 review round 2 (GPT-6.2 Sol, d469f7b5): two design decisions

Round 2 found four blocking and three non-blocking findings. Two themes recur from round 1, so Mitch was asked rather than patching case by case.

- **Who reopens admission (findings 4 and 6).** Mitch chose: `vm:setup` reopens when it finishes. The keeper is closed only while a refresh runs. `vm:setup` opens it for the loaded digest as its last step; `pnpm dev`'s refresh still reopens after `confirmChildren`. Unmanaged relays and every smoke mode then work without extra steps, and `smoke.sh` only refuses to start on a closed keeper. Given up: keeping an older release's relay from using the new image after a refresh, which is mixed-version and not supported. Decision 10 step 4, task 13.2.4 and the README now say this.
- **Serialising refreshes (findings 2 and 3, and round 1 finding 3).**
  - Mitch chose a guest lock plus a recheck. `install.sh` holds a `flock` in the VM for its whole run, and each install stages in its own `mktemp` directory. Two installs never overlap, even after a force-quit host process.
  - Relays are checked again inside the keeper install and the fence, just before the VM changes.
  - An older checkout's relay starting after that check is a mixed-version non-goal, now stated in decision 10.

| # | Finding                                                                     | Fix                                                                                                                                                                                                                                                                                                    |
| - | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | An upgrade interrupted between its two moves wedges later refreshes.        | A keeper that can't be started or doesn't answer is fenced as on a first install (Docker restart, every turn container removed) and reinstalled. `install.sh` takes a scratch root, and `turn-keeper-install.test.cjs` covers a fresh install, a rerun, this interruption and a failed Docker listing. |
| 2 | Force-quitting setup frees the host lock while the guest install continues. | The guest install lock (above). Image loads and service steps outside the installer are not covered, as before this change.                                                                                                                                                                            |
| 3 | A legacy relay can start after the only check.                              | Recheck before the VM changes; the remainder is a stated non-goal (above).                                                                                                                                                                                                                             |
| 4 | Unmanaged mode can't launch after setup.                                    | `vm:setup` reopens (above).                                                                                                                                                                                                                                                                            |
| 5 | A failed Docker listing read as none on first install.                      | Each listing's status is checked; a failure fails the install.                                                                                                                                                                                                                                         |
| 6 | Smoke didn't restore admission, and only scenario modes opened it.          | Smoke no longer changes admission; every mode checks it is open first.                                                                                                                                                                                                                                 |
| 7 | Launch records could be lost with a launcher that died mid-start.           | The keeper sends each record to the launcher, and writes it to its own log, just before the Docker call. A test sees the record while the create is still in flight.                                                                                                                                   |

**Impact check before round 3:**

- **`openTurns`** is now called by `vm:setup`'s last step and by the managed launcher. Both pass the loaded image's digest.
- **The fence** now leaves admission closed only until that last step. A failed later step leaves it closed, and the next `vm:setup` or `pnpm dev` reopens it.
- **The relay check** now has four callers: `serialiseVm`, `installKeeper`, `fenceTurns` and the tests' injected check. `refreshRunner` and `runVmSetup` both pass it through their context.
- **`install.sh`:**
  - The lock file sits in the state directory, created before anything else.
  - Staging directories are per install; ones over an hour old are removed under the lock.
  - `turn-keeper.sh` checks the `mktemp` path it gets back.
- **Smoke:** `rg "keeper_opened|open_keeper"` finds nothing left.
- **`launches` in answers:** no readers are left; `rg "launches" tooling/deployment/keeper` finds only the keeper's log record.

## 2026-12-10T22:10+11:00 — PR-A0 review round 3 (GPT-6.2 Sol, 97adcfd9)

| # | Finding                                                                                                                                 | Fix or decision                                                                                                                                                                                                                                                                                                                                                                              |
| - | --------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Services the installer starts inherit the install lock's descriptor and hold it for their life, so the next install would wait forever. | Every `rc-service` call goes through `rc`, which closes descriptor 9. The installer test's fake `rc-service` reports an inherited descriptor; the test fails with the fix removed.                                                                                                                                                                                                           |
| 2 | The fallback for a keeper that doesn't answer could restart it with admission still open.                                               | The fallback confirms no keeper process remains and writes closed admission to disk before any keeper starts. The marker is published only once `status` shows `open: false`. Test: an open keeper that stops answering is reinstalled closed.                                                                                                                                               |
| 3 | The keeper probe printed a blank line after each file's own newline, so a current keeper always read as stale.                          | The probe prints exactly one line per field. A test runs the real probe in `sh` over files written as the installer writes them. Every earlier real-VM `vm:setup` reinstalled the keeper because of this, which is why the 19:38 entry's upgrade ran the installer.                                                                                                                          |
| 4 | The fresh-boot sweep still removes exited turn containers outside the keeper.                                                           | **Deferred, low.** The sweep is required by the `development-launcher` main spec (19:25 entry) and runs only on a VM this run just booted, by ID, on exited containers. A keeper recovering after it finds the containers gone and still writes receipts and records. Moving it behind the keeper belongs with task 14's lane work, which touches the same boot path. Open item for task 14. |

**Impact check before round 4:**

- `rc` is the only caller of `rc-service` in `install.sh`: `rg -n "rc-service" tooling/deployment/keeper/install.sh` finds only the wrapper.
- `admission.json` is now written by the keeper (`setAdmission`) and by the installer's fallback, in the same format. It is read only by the keeper's `recover`.
- The probe's only reader is `keeperCurrent`. The setup test's fake already printed the corrected layout.

## 2026-12-10T21:30+11:00 — PR-A0 real-VM run on ee81fc8e, review round 4 (GPT-6.2 Sol, ee81fc8e)

On `bench-agent-m1-local`, with `pnpm vm:setup` from this branch:

- The upgrade ran every step, ending with "Turn admission: done" and admission open for the new digest.
- A second run found every step already done (the probe fix), and no process held the install lock afterwards.
- A plain launch printed its record and was removed with a record.
- A tool launch with a reap claim, then SIGKILL of the keeper: recovery restarted Docker, removed every container, wrote the receipt and kept the record.
- With the keeper stopped, its code moved aside and admission recorded open, `vm:setup` reported `turn_keeper_unanswered_fencing_docker`, fenced through Docker and reinstalled.
- Seen once: the first SIGKILL of the keeper left OpenRC reporting it "unsupervised" until `rc-service bench-turn-keeper restart`. The second was respawned normally. Not reproduced; noted for the PR.

| # | Finding                                                                                                                        | Fix or decision                                                                                                                                                                                                                                                                                                                      |
| - | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | The host VM lock's holder shared the terminal's process group, so a Ctrl-C freed the lock while the refresh finished its step. | The holder runs in its own process group; its stdin closing is still its only end. Test: SIGINT to the refresh's group leaves the lock held.                                                                                                                                                                                         |
| 2 | One run's uncertain create restarted Docker at once, ending other live turns.                                                  | `recoverDocker` makes it one VM-wide operation: new starts are refused with `docker_recovering`, and the restart waits until every other run has ended. The refused start answers at once; its removal continues in the background. Test: an attached turn survives another run's timed-out create, and the restart follows its end. |
| 3 | The reap claim was written without a sync.                                                                                     | `writeNewDurably` in the guest's journal module syncs the file and its directory, sharing `syncDirectory` with `journalTurn`. The keeper syncs the run's turn directories and the turns directory before the peer starts.                                                                                                            |
| 4 | A failed turn-directory removal left a rejected removal, so drains failed until restart.                                       | The removal is retried like the others. Test: a directory that can't be removed at first, with a drain started meanwhile that settles once it goes.                                                                                                                                                                                  |
| 5 | The keeper socket was reachable before its chmod.                                                                              | The socket is bound under umask 077.                                                                                                                                                                                                                                                                                                 |

Mutation checks: with fixes 1, 2 and 4 each undone, their tests fail.

**Impact check before round 5:**

- `runs.delete` has one call site, and it wakes the Docker restart's waiters, so no wait is missed. Startup recovery passes `dockerRestarted` and never enters `recoverDocker`.
- `docker_recovering` reaches launchers as a refusal, exit 75, like `closed`; no reader matches on the code.
- `writeNewDurably` has one caller, the reap claim. The claim's reader, the keeper's `reapReceiptAttempt`, is unchanged.
- `detached` changes only the holder's process group. Its release is still stdin EOF, and the holder-death tests pass.

## 2026-12-10T22:30+11:00 — PR-A0 review round 5 (GPT-6.2 Sol, 85c95697), real-VM smoke

Real VM, `bench-agent-m1-local`, on 85c95697:

- `vm:setup` upgraded the keeper; every step passed and admission was open for the new digest. The socket is `srw-------` root:root.
- A SIGKILL of the keeper during a tool run: the supervisor respawned it, and recovery left no containers and wrote a removal record.
- `tests/dispatch/smoke.sh bench-agent-m1-local bench-intake-runner:sast-a0-controlled`, with the controlled-provider runner built from this checkout, passed its sealed codex session and the synthetic session worker. The launch check found a bundle record for every container.

| # | Finding                                                                                                                                                    | Fix or decision                                                                                                                                                                                                  |
| - | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Two overlapping create timeouts wedge the keeper: the Docker restart's wait rechecked only when a run was removed, not when a second run became uncertain. | See the rule below.                                                                                                                                                                                              |
| 2 | A transient read error on a journal entry during recovery became a run-ID-only stand-in, which loses its paths and the receipt due.                        | `Journal.entries` rejects on read errors and keeps the stand-in only for malformed JSON; `recover` retries the read. Test: an unreadable entry is retried and recovered as written; it fails on the old journal. |
| 3 | The README's fresh-VM smoke steps miss the keeper install, so smoke refuses before dispatch.                                                               | The README now installs the keeper with `bridge/turn-keeper.sh` and opens it before smoke on a dedicated VM. Not run on a fresh VM.                                                                              |

**Not converging: the run-lifecycle ordering class.** Round 4 finding 2 and round 5 finding 1 are both waits on run state in the keeper that missed an event. The shared rule: *every wait on the keeper's runs rechecks its condition after every change to them: a run admitted, a run becoming uncertain, a run removed.* Rather than patch the case:

- One `runsChanged()` hook is called at each of those three points. One `untilRuns(check)` serves both waits: the Docker restart's, and `idle()` for drains, which replaced its own waiter set.
- `tooling/tests/turn-keeper-sequence.test.cjs` checks the class directly. It drives the real keeper and journal in-process against a modelled engine and generates seeded sequences of starts, Docker answers, failures, timeouts, late registrations, stops, launcher deaths, `rm` failures, close-and-drain and reopen. Events land between the keeper's Docker calls, not only between runs. After every step it checks that Docker restarts only with every remaining run uncertain, and that no run settles while a timed-out create could still register. At the end: every start answered, runs and journal empty, no containers left, every admitted run recorded, the final drain settling.
- On 85c95697's keeper it fails at seed 39 with this finding's deadlock. On the fix, the 40 seeds in `test:dev` and a search of seeds 41–340 (`KEEPER_SEQUENCE_SEED=41 KEEPER_SEQUENCE_SEEDS=300`) pass.

**Impact check before round 6:**

- Waiters: `rg -n "runWaiters|idleWaiters|notifyIdle|untilRuns|runsChanged" tooling/deployment/keeper` shows `untilRuns` used by `recoverDocker` and `idle`, `runsChanged` called from `start` (admitted), `launch` (uncertain), `removeRun` (removed) and the idle timer. `idleWaiters` and `notifyIdle` are gone.
- `idle`'s timeout now wakes every waiter; each rechecks its own condition, so an early wake only costs a check.
- `Journal.entries` has two callers: `recover` (now retried) and `drain`'s final check, where a read error rejects the drain as retryable rather than reporting drained.

## 2026-12-11T00:30+11:00 — PR-A0 review round 6 (GPT-6.2 Sol, 048ee917), Docker restart decision

Real VM, `bench-agent-m1-local`, on 048ee917: `vm:setup` upgraded the keeper. With runners built from this checkout, `tests/dispatch/smoke.sh` passed in two modes:

- `capacity` with `controlled-lifecycle`: all four queueing and requeueing assertions, plus the launch check;
- `controlled` with `controlled-lifecycle` and this checkout's app image: a cancelled browser tool worker's removal confirmed while its sibling stayed live, plus the launch check.

The keeper refused no reap receipt and was idle and open afterwards.

| # | Finding                                                                                                                                                              | Fix or decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| - | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A detached `docker run -d` forwards the timeout's SIGTERM to its container instead of exiting, so a stalled create waits forever.                                    | `dockerCommand` kills with SIGKILL at the deadline and answers code null (uncertain) then, without waiting for the process to close. Test: a CLI that ignores SIGTERM answers at its deadline; on the old wrapper it hangs.                                                                                                                                                                                                                                                                              |
| 2 | A stopped sibling whose `rm`/`ps` fail during a Docker stall can't leave, and the restart waited for it. This is the third round running in this class (rounds 4–6). | **Mitch decided (2026-12-11): restart at once.** A create that loses its answer is handled like a keeper crash. Starts are refused, Docker restarts at once and ends every turn on the VM, and each settles through the exact-journal probe as interrupted. That takes away the wait on the other runs, which was what deadlocked. `recoverDocker` is now one shared restart. The task 13 risk line and the design's failure table record this, and so does the README.                                  |
| 3 | The sequence test didn't model tool launches, stalls, stops before attachment, out-of-order replies, or owner-death cleanup without forced stops.                    | Added to the model: tool launches (detached `run`, the worker's socket opening under `rpc`), any pending call answered, failed or timed out in any order, a stall that makes `rm` and `ps` time out until the restart, stops at any time, and restarts ending every attached launcher. The final phase stops nothing: every launcher exits, and while a restart is due the engine stays stalled, so only the keeper's restart can unstall it. Retries in the test run every 5 ms instead of backing off. |

The sequence test now fails on 048ee917's keeper with finding 2 (seed 7, stuck) and on a keeper with the restart removed (a late create leaks). On the fix it passes the 40 seeds in `test:dev` and a search of seeds 41–340.

One full `test:dev` run overlapped that search: `relay-turns.test.cjs` took 20 minutes and failed one test removing its temporary directory (`ENOTEMPTY`). Run alone, it passed 17 of 17 in 14 s; earlier full runs passed it too. Taken as load, not a defect, but noted in case it recurs.

**Impact check before round 7:**

- `recoverDocker` has one caller, `finishRemoval`, for uncertain entries outside startup recovery. `untilRuns` now serves only `idle`, and `runsChanged` is called where runs are added and removed and from `idle`'s timer. `rg -n "untilRuns|runsChanged|dockerRecovery" tooling/deployment/keeper` lists every use.
- `dockerCommand` is used by every Docker call and by the Docker restart (`fixedCommand`). The restart's two-minute bound is now a hard SIGKILL as well. A killed `rc-service docker restart` leaves OpenRC to finish what it started, and the keeper retries.
- The process test's fake restart now also ends attached `docker start` processes, as a real restart ends container processes. Only the rewritten restart test relies on that.

## 2026-12-11T02:30+11:00 — PR-A0 review round 7 (GPT-6.2 Sol, 6ba3de00)

Real VM on 6ba3de00: `vm:setup` upgraded the keeper, and the `controlled` smoke passed (a browser worker was cancelled while its sibling stayed live, and the launch check passed).

After round 7, Mitch chose on 2026-12-11 to fix 1, 2 and 4, defer 3, run one more round, then open PR-A0.

| # | Finding                                                                                                                                                 | Fix or decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | A run whose create finished before a lost create's restart could still be answered and attached afterwards. A tool launch could also cross the restart. | When recovery starts, every run already admitted is fenced: `launch` refuses any further Docker call, `start` answers `stopped`, and each fenced run is stopped once the restart is done, so a container started late is removed.                                                                                                                                                                                                                                                          |
| 2 | A Docker call left by a crashed keeper could reach Docker after recovery had confirmed its run gone.                                                    | Before recovery restarts Docker, it ends every `docker create`/`run` call for a turn container still running (`endOrphanCalls`: `pkill -9 -f`, then `pgrep` until none is left). Test: a call held before it reaches Docker across a keeper SIGKILL leaves no container; without the sweep, it leaks one.                                                                                                                                                                                  |
| 3 | A force-quit refresh from one checkout can change the keeper under another checkout's relays.                                                           | **Deferred** (Mitch). Recorded in design "Refreshes across two checkouts" and task 14.2.5. PR-A0 opens its known issue.                                                                                                                                                                                                                                                                                                                                                                    |
| 4 | A failing seed may not replay under load.                                                                                                               | Each step now waits until no file work is pending (`process.getActiveResourcesInfo`) and the model is unchanged. The test keeper waits for a worker's socket on the engine's word instead of polling. A printed sequence replays by name through `KEEPER_SEQUENCE_REPLAY`. Check: two concurrent 300-seed runs against 6ba3de00's keeper both failed at seed 56 with identical sequences. That sequence replayed through `KEEPER_SEQUENCE_REPLAY` fails on 6ba3de00 and passes on the fix. |

New in the sequence model: a launcher attaching is its own event, after the keeper's answer; the worker's socket opens as its own event; and a removed or restarted worker never opens it. A new phase checks that every run admitted before a restart is ended by it, without its launcher.

**Impact check before round 8:**

- `run.fenced` is set in `recoverDocker` and read in `launch` and `start`. A fenced run's stop after the restart joins any removal already under way, because `stop` is idempotent.
- `endOrphanCalls` runs only in startup recovery with entries journaled; its pattern names the keeper's own `--docker` binary and `--name bench-t`. pgrep exits 1 when nothing matches, which is the success case. BusyBox `pkill`/`pgrep` on Alpine take `-f`; this is to be checked on the VM.
- The sequence test's `QuickKeeper` now overrides `waitForSocket` and `untilSucceeded`; the real polling and backoff are covered by the process tests.

## 2026-12-11T05:30+11:00 — PR-A0 review round 8 (GPT-6.2 Sol, a639af2f)

Round 8 was meant to confirm round 7's fixes; it found three more blocking cases, each narrow. On a639af2f the real VM passed `vm:setup`, the installed `endOrphanCalls` ended a fake call (BusyBox `pkill`/`pgrep -f` with the extended pattern) and the `controlled` smoke.

| # | Finding                                                                                                                                                                                                           | Fix                                                                                                                                                                                                                                                                                                                                                                  |
| - | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A Docker call already running when a shared restart began could reach the new engine and lose its reply, joining the restart under way. Its run could then settle before the new engine registered the container. | `recoverDocker` ends every create or run call still running (`endOrphanCalls`) after fencing and before the restart, as crash recovery does. Model: a restart takes time and returns on its own event, a call alive across it can reach the new engine, and only the keeper's kill ends one. Without the kill, seed 63 leaks a lost create; with it, 300 seeds pass. |
| 2 | A first install fenced Docker but not a launch call that an old relay, dying mid-launch, left running in the guest.                                                                                               | `hard_fence` ends every `docker create`/`run` for a turn container first, with the same pattern as `endOrphanCalls`, and stops with `turn_launches_remain` if any survives. Test: the call is ended before Docker restarts; one that survives stops the install before the restart and before anything is published.                                                 |
| 3 | `docker info` or a keeper call that never answers held the guest install lock past the host's timeout.                                                                                                            | Every Docker, keeper and OpenRC call under the lock has an in-guest `timeout`, and both waits run on clock deadlines. Test: a `docker info` that never answers ends the install unpublished at its deadline, and the next install succeeds; without the timeout, it hangs.                                                                                           |
| 4 | The model had no worker that starts and never opens its socket.                                                                                                                                                   | A `workerExits` event ends a started worker before its socket opens. The check: its peer is never created, and the run is still removed and recorded.                                                                                                                                                                                                                |

The final phase keeps a stall only while a lost create is unfenced. A stall that begins after the restart recovers on its own, as no further restart is due.

**Impact check before the PR's review:**

- `endOrphanCalls` now runs before both restarts, in startup recovery and in `recoverDocker`. Its kills land on calls whose runs are already fenced. Each killed call answers code null, so its run is marked uncertain and joins the restart under way.
- The install test's fakes now include `timeout`, `date`, `pkill` and `pgrep`, so the installer never runs the Mac's own `pkill`.
- `rc()` wraps every OpenRC call in `timeout 150` while still closing descriptor 9.

## 2026-12-11T06:30+11:00 — PR-A0 open items

- \#568 (Medium): the fresh-boot sweep removes exited turn containers outside the keeper. Task 14.2.4 owns the fix in `vm-provision.cjs`.
- \#569 (Medium): a refresh force-quit mid-install can change the keeper under another checkout's relays. Task 14.2.5 owns the fix in `vm-setup.cjs`.
- Both are set to In progress, as is every issue this change will fix: #402, #404, #475, #495, #496, #502.
- Mixed-version non-goal (decision 10): relays from a checkout older than the keeper are not supported while a refresh runs.
- Other plans that still cite the removed `tool-turn.sh` are updated by their own changes.

## 2026-12-11T09:30+11:00 — PR-A0 review round 9 (GPT-6.2 Sol, 73f747d8), merge of main

Mitch chose (2026-12-11): fix finding 2, merge main with #547's handshake ported, defer finding 1 as a known issue, then review once more and merge when clean.

| # | Finding                                                                                                                                      | Fix or decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| - | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | The first install ends a legacy relay's Docker calls but not a `tool-turn.sh` shell paused between them, which can launch after the fence.   | **Deferred** (Mitch): #575, Medium, `TODO(#575)` in `install.sh`. Only a VM's one-time upgrade to the keeper can reach it.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2 | A fenced run whose killed call's result is seen only after the restart finished started a second restart, ending a turn admitted in between. | `fencedBy` maps each fenced run to the restart that fenced it until the run is removed; its removal awaits that restart instead of starting another. Model: a killed call's result can be held past the restart (`killedCallReturns`), and every restart must have a create lost since the last one began. 73f747d8's keeper fails seed 8 with a second restart; the fix passes seeds 1–300.                                                                                                                                                            |
| 3 | Merging main: #547 added the raw output handshake to `tool-turn.sh`, which this PR deletes.                                                  | Ported into the keeper. `inspectImage` makes one `docker image inspect` per tool launch, for the image ID and the `io.bench-intake.raw-output-handshake` label. Every tool container runs that ID; the worker and the peer get `INTAKE_VM_RAW_OUTPUT_HANDSHAKE` = 1 only for a label of `1`. Launch records name the ID. An image that can't be inspected starts nothing. Tests: ID and handshake for labels `1`, `0`, missing and `yes`; a failed inspection is refused. The `controlled-lifecycle` image's label `0` keeps it on the legacy sequence. |

Merge: `tool-turn.sh` and `test_tool_turn.py` stay deleted. Live references to `tool-turn.sh` in `intake-server/src/agents/ARCHITECTURE.md` and `native-turn.ts` now name the keeper; other changes' plans still cite it.

**Impact check before round 10:**

- `fencedBy` is set where runs are fenced (`recoverDocker`), read in `finishRemoval`, and cleared in `removeRun`. A completed restart's promise resolves at once. Startup recovery passes `dockerRestarted` and doesn't read the map.
- `inspectImage` is called only by `createToolTurn`, before any container. `launch` records take the image from the launch spec, which defaults to the entry's tag for plain turns. `check-launches.cjs` finds the record's image in its arguments, and both now name the ID.
- Every test fake now answers `image inspect`: the process test's Docker and the sequence engine.

## 2026-12-11T11:30+11:00 — PR-A0 review round 10 (GPT-6.2 Sol, 6734fd30)

Round 10 confirmed round 9's `fencedBy` fix.

| # | Finding                                                                                                                                   | Fix or decision                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| - | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A Docker that stalls during an ordinary teardown, with no create lost, left removal retrying forever, so every refresh's drain timed out. | The same restart as a lost create: when a removal attempt gets no answer from either `rm` or `ps`, the keeper fences and restarts Docker (`docker_stalled_docker_restart`). The installer's drain may now take up to 300 s. Model: a stall now lasts until a restart (or a random `recover` event) and never clears in the final phase, and a restart needs a lost create or a stall. Without the stall restart, seed 5 leaves a run never ended; with it, seeds 1–300 pass. |
| 2 | A create CLI that exits nonzero after its request reached Docker is taken as a definite rejection.                                        | **Known issue #577** (Medium), with `TODO(#577)` in `launch`. Treating every nonzero create as uncertain would restart Docker for ordinary rejections such as a missing image, and no routine trigger is known on the local socket.                                                                                                                                                                                                                                          |
| 3 | The handshake port took the label's first word, so `1 preview` enabled it.                                                                | The inspection prints the label as JSON and compares the whole value; `1 ` and `1 preview` are added to the label tests.                                                                                                                                                                                                                                                                                                                                                     |
| 4 | A listing cut at the 64 KiB output cap could pass as proof of removal.                                                                    | `dockerCommand` reports `truncated`, and a truncated listing fails the attempt. Test: a removal retries past a truncated listing.                                                                                                                                                                                                                                                                                                                                            |

VM: the redeploy of 6734fd30 failed at "Runner image in the VM": the containerd error was `lease does not exist`. Another session's `pnpm dev` (the `bi-029-capture-agent-raw-output` worktree, a `main` checkout without the keeper) started meanwhile and loaded images into the VM at the same time. Its relays launch through the old path and don't use the keeper. VM checks wait until it stops; until then the VM runs this branch's keeper with admission closed.

**Impact check before round 11:**

- `recoverDocker` now has two causes. Both fence every admitted run and kill running calls before the restart. The stall cause comes from inside a removal, whose own run is fenced too, and its stop after the restart joins that removal.
- A stall restart is triggered only when both calls give no answer (code null). A refusal or an error code is retried as before.
- `truncated` is set by `dockerCommand` and read only by `removeContainers`. The other callers ignore it.

## 2026-12-11T13:30+11:00 — PR-A0 review round 11 (GPT-6.2 Sol, 2ea1a4b6), one removal deadline

Round 11 confirmed the #547 port (the exact `"1"` label check, and one inspected image ID for all three tool containers). Its findings were in the same class as round 10's: a removal that can't confirm absence wedges drains and refreshes.

| # | Finding                                                                                                                                                     |
| - | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | `rm` can hang while `ps` still answers; the round 10 stall check needed both silent, so removal retried forever.                                            |
| 2 | The keeper's drain gave forced removals 60 s, less than its own restart budget, so a refresh could fail with admission closed.                              |
| 3 | A teardown result from before a restart could trigger a second restart after admission resumed. This is round 9's stale-result class, on the teardown path. |

**Not converging: a class across rounds 10–11.** Mitch chose (2026-12-11) to replace the cases with one rule: *a removal that hasn't confirmed its containers gone within its deadline, for any reason, gets the shared Docker restart; a result from before a restart is never acted on; every wait above the drain is sized to outlast it.*

- `removeContainers` has one deadline (`REMOVAL_DEADLINE_MS`, 60 s, on an injectable clock). It restarts after each Docker restart, and every escalation goes through `recoverDocker`. Each attempt notes `restartGeneration`, and a result from an attempt a restart overtook is retried, not escalated. Absence still needs an untruncated listing. The round 10 both-silent check is gone.
- **The deadline chain:**
  - `DRAIN_REMOVAL_MS` is derived from the removal deadline, two attempts with their retry waits, the call sweep and the restart: 335 s.
  - The installer gives `bench-turn drain 60000` 480 s, and the host's install and fence timeout is 15 min.
  - A spec test checks that each wait outlasts the one below it.
- **Model:**

  - `rm` and `ps` replies are events, and they can land after a restart.
  - `wedgeRm` hangs `rm` while `ps` works.
  - `timePasses` moves the keeper's clock past a deadline.
  - A restart needs a cause since the last one: a lost create, a stall, a wedged `rm`, or a deadline's worth of time.

  2ea1a4b6's keeper gets stuck at seed 11 (a wedged `rm`); the fix passes seeds 1–300.
- **Hand-written regression for 3:** B's listing is held while its deadline passes, a lost create restarts Docker, C starts, then B's stale result lands. Exactly one restart, and C runs. Without the generation check it fails. The generator rarely holds a reply that long; 300 seeds don't reach it.

**Impact check before round 12:**

- `restartGeneration` is incremented only where a recovery begins (`recoverDocker`), and read only by `removeContainers`. Startup recovery restarts before any removal and doesn't need it.
- `recoverDocker` has two causes now, `uncertain_create` and `removal_overdue`. Both fence, kill running calls, restart, then stop the fenced runs.
- `now` is used only for the removal deadline; the retry waits still use real timers.

## 2026-12-11T15:30+11:00 — PR-A0 review round 12 (GPT-6.2 Sol, b4ca5559), real VM on the merged head

On b4ca5559 the real VM (`bench-agent-m1-local`) passed:

- `vm:setup` on every step, ending with admission open for the new digest;
- the `controlled` smoke, with a `controlled-lifecycle` runner built from the merged checkout. Its label is `0`, and every worker and peer got `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=0` and the inspected image ID;
- the default smoke: sealed Claude and Codex sessions, the synthetic worker, and the launch check;
- a direct tool launch with the personal runner (label `"1"`). Egress, worker and peer ran `sha256:8d8a6a9a…`, the worker and peer got `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=1`, and the run was removed with a record.

Round 12 confirmed the #547 port again.

| # | Finding                                                                                                                                                                                            | Fix or decision                                                                                                                                                                                                                                                                                                                                                                           |
| - | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A teardown that began during a restart took the new generation, and its deadline could pass during that recovery. Its late result then restarted Docker again and ended a turn started afterwards. | Each removal attempt first waits out any recovery under way. Its generation and deadline are taken after that, and a result is stale if a recovery is under way or has begun since. Regression: B stopped during a held restart, its deadline passing before the restart returns, then C started and B's late result arriving. One restart, and C runs. b4ca5559's keeper restarts twice. |
| 2 | The drain budget doesn't count a start still creating its containers when the drain stops it.                                                                                                      | **Known issue #583** (Bug, Medium), `TODO(#583)` at `DRAIN_REMOVAL_MS`.                                                                                                                                                                                                                                                                                                                   |
| 3 | The sequence model computes a teardown result at delivery, not when the engine ran the call.                                                                                                       | **Known issue #584** (Testing, Medium), `TODO(#584)` at `answerTeardown`; the two hand-written stale-result regressions cover the case meanwhile.                                                                                                                                                                                                                                         |

Both stale-result regressions now stop every run and wait for each removal to settle before their state directory goes. Without that, a removal still retrying after cleanup kept the test process alive.

**Impact check before round 13:**

- `removeContainers` is the only place an attempt waits on `dockerRecovery`. The recovery never waits on a removal (it fences, sweeps, restarts, then stops runs in the background), so the wait can't deadlock. Overdue escalation calls `recoverDocker` and returns; the next attempt waits for that recovery.
- `finishRemoval` already awaited the covering restart before `removeContainers`, so uncertain runs are unchanged.

## 2026-12-11T17:00+11:00 — PR-A0 review round 13 (GPT-6.2 Sol, c7109669)

Round 13 confirmed round 12's fix and the handshake port.

| # | Finding                                                                                                                                                                                                                                                                | Fix or decision                                                                                                                                                                                                                                                                                                                                               |
| - | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | The host's keeper probe ran `bench-turn status` with no deadline in the guest, so a keeper that accepts the connection but never answers failed the probe on the host. `pnpm dev` and `vm:setup` then stopped before the installer's fallback for exactly that keeper. | The probe gives `bench-turn status` 10 s in the guest and reads a timeout as not ready, so both reach the installer. The host's fence and open calls have guest deadlines too: close 30 s, drain 480 s (matching the installer), open 30 s. Test: a status call that never answers reads as not ready at the probe's deadline; without the timeout, it fails. |
| 2 | In the sequence model, the first restart is free, and a restart's own sweep can supply its cause.                                                                                                                                                                      | **Known issue #593** (Testing, Medium), `TODO(#593)`.                                                                                                                                                                                                                                                                                                         |
| 3 | The sequence model checks admission from a start's eventual outcome, not at its boundary.                                                                                                                                                                              | **Known issue #594** (Testing, Medium), `TODO(#594)`.                                                                                                                                                                                                                                                                                                         |

**Impact check before round 14:**

- `keeperProbe` has one caller, `keeperCurrent`. A timed-out status reads exactly as a keeper that isn't running, which already led to the installer.
- `FENCE` and `openTurns` are the host's only other keeper calls. The setup test's fake now expects their `timeout` forms, and the probe tests stand in for the guest's `timeout`.

## 2026-12-11T18:30+11:00 — PR-A0 review round 14 (GPT-6.2 Sol, d4d0433c)

On d4d0433c the real VM passed `vm:setup` (upgrade, then a current rerun, so the bounded probe reads a healthy keeper as ready), the `controlled` smoke and the default smoke, each with the launch check.

| # | Finding                                                                                                                                                                     | Fix or decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| - | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | With the guest disk full, the `removing` phase write (and the `uncertain` write after a lost create) retried forever before the removal or restart, so cleanup never began. | The later phase writes are now single best-effort notes (`noteInJournal`, logged as `journal_note_skipped` on failure). Startup recovery removes every journaled entry whatever its phase, after a Docker restart, so nothing depends on them. The entry written before Docker is called, and the settle write after absence is confirmed, are still durable and retried. Regression: the disk fills as A's create is lost while B runs. The restart and the removals still go ahead, and both runs settle once space returns. On d4d0433c's keeper neither happens. |
| 2 | The sequence model checks a drain's answer only after final cleanup.                                                                                                        | **Known issue #595** (Testing, Medium), `TODO(#595)`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

**Impact check before round 15:** `noteInJournal` replaces the two `untilWritten` calls for later phases; `untilWritten` remains only for `settle`. Readers of `phase`: `status()` only. Readers of `uncertain`: `finishRemoval` in this keeper's lifetime, which holds it in memory; recovery passes `dockerRestarted` and ignores it.

## 2026-12-11T20:00+11:00 — PR-A0 review round 15 (GPT-6.2 Sol, 61020614)

| # | Finding                                                                                                                                                                                                        | Fix or decision                                                                                                                                                                                                                                                                                                                                               |
| - | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | On a full disk the keeper's own log write to its OpenRC log file fails. The unhandled stream error ends the keeper, and its replacement can die the same way before recovery, so round 14's cleanup never ran. | The keeper logs through `service-log.mjs`, which ignores stream errors and write failures, so a log line that can't be written is dropped. The new file is in the install copy list and the marker's file list. Test: with the keeper's stderr destroyed, a launch runs and is removed and recorded, and the keeper still answers. With the old log it exits. |
| 2 | The installer's 120 s readiness wait can cut short a slow but healthy startup recovery, which then gets fenced again.                                                                                          | **Known issue #597** (Bug, Medium), `TODO(#597)` in `install.sh`.                                                                                                                                                                                                                                                                                             |
| 3 | The sequence model never crashes the keeper or writes reap claims.                                                                                                                                             | **Known issue #598** (Testing, Medium), `TODO(#598)`.                                                                                                                                                                                                                                                                                                         |

**Impact check before the next round:** `log` was the keeper service's only writer to stderr; `keeper.mjs` logs only through the `log` it is given. The client `bench-turn.mjs` writes launch records to its own stderr and is unaffected. `turn-keeper.sh` and `KEEPER_FILES` list the same files.

## 2026-12-11T09:05+11:00 — Task 1: the models endpoint with subscription tokens

Probed from the developer's Mac (never CI), with `Authorization: Bearer`, `anthropic-version: 2023-06-01` and no beta header. The pinned Claude Code CLI is 2.1.319 (`tooling/deployment/guest/package.json`). Tokens were read from the clipboard and are not in the record. The sanitized answers are attached to PR-A.

| Token                            | Status | Answer                                                                                                                                                                                                                                                     |
| -------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Valid `claude setup-token` token | 200    | 14 models in one page (`has_more: false`), `claude-fable-5-2` … `claude-haiku-4-5-20251001`. Entry keys: `capabilities`, `created_at`, `deprecated_at`, `display_name`, `id`, `lifecycle`, `line`, `max_input_tokens`, `max_tokens`, `retires_at`, `type`. |
| Revoked token                    | 401    | `error.type` `authentication_error`, message "OAuth access token has been revoked."                                                                                                                                                                        |
| Malformed token (`not-a-token`)  | 401    | `error.type` `authentication_error`, message "Invalid bearer token".                                                                                                                                                                                       |

- The answers match decisions 5 and 6: no beta header is needed, a valid token lists models, and a revoked token gets 401.
- No answer refused OAuth on the models endpoint, so no discriminator can be pinned. The fallback classifier ships **disabled** (decision 5): every 401 or 403 is a refusal. This deferred limit goes in PR-A's body.
- Decisions 5 and 6 are unchanged. These answers become task 2's fake-server fixtures.

## 2026-12-11T09:20+11:00 — Task 2.0: PR-A's deferred limits

PM-1, PM-2, PM-3 (PR-A's part), PM-5 and PM-8 (PR-A's part) were all resolved in the design on 2026-12-11 ("Risks and open decisions" lists where each one is resolved). PM-1's fence and PM-2's removal records were built by PR-A0 (#571). PM-3's default identity, PM-5's generation-based import and PM-8's dispatch envelope are for PR-A to build. Tasks 13 and 14 were split out before PR-A0.

## 2026-12-11T10:30+11:00 — Task 2.1: the design checked against the code

A read-only pass checked the nine items in task 2.1 against `main` after PR-A0. It probed the pinned Codex 0.166.0 and Node 24.22.2 locally. The design changed where the code or the probes disagreed, before any implementation:

- **Thread paths (decision 7).** Confirmed by running Codex 0.166.0:
  - The rollout files live under `sessions/` and `archived_sessions/`. `state_5.sqlite` and `thread_history_1.sqlite` move to wherever `CODEX_SQLITE_HOME` names.
  - The state database stores absolute rollout paths, and a moved path fails `thread/resume`.
  - So `CODEX_HOME` stays fixed at `/run/codex-state/account`, the thread store is bind-mounted by directory, and `CODEX_SQLITE_HOME` points into the store.
  - The fake app-server keeps its threads in `cwd/fake-sessions`, so task 2.2.11 must first model the real layout, citing the probe.
- **The proxy (decision 5).**
  - `NODE_USE_ENV_PROXY=1` with `HTTPS_PROXY` at the loopback `providerProxy` sends `CONNECT api.anthropic.com:443` on Node 24.22.2, and a refused tunnel is a fetch error.
  - Both management containers run with `--network=none`, so a missing proxy can't fall back to a direct connection.
  - The Claude management process starts `providerProxy('claude')`, and `personal-claude.sh` mounts the egress directory into it.
- **`use.lock` goes entirely (decision 7).** A pending sign-in held it exclusively for up to 15 minutes. With versions, a sign-in has its own home and a sign-out is a delete the keeper guards.
- **Support detection (decision 10).** Support is decided per connection. A version 1 greeting on a version 2 worker is recognised and answered as outdated, not as a turn-admission mismatch.
- **Labels kept.** `bench-credential-command/1` and `bench-model-catalog/1` stay as the HMAC and generation labels of the API-to-worker channel and the host key catalogue. Only the guest protocol names move to `/2`.
- **Two token readers.** The raw-output recorder re-reads Claude's token at the end of a turn (`native-turn.ts`, `session-raw-output.ts`). It reads the mounted version instead, so the turn and its record use the same version.
- **The keeper** has no selector, version or `retire` yet (`keeper.mjs` `checkStartRequest`). PR-A adds `default` resolution, mounting one version, and `retire`.
- **Mount citations** now point at `tooling/deployment/keeper/container-specs.mjs`, since `tool-turn.sh` is gone.
- **The catalogue fence.** The worker's `reader.fenced ? reader.generation()` check goes for guest readers with the `generation` operation; a list is fenced by the version it names. `fetchJson` cancels a 401 or 403 body unread, so the OAuth classifier needs its own path. The classifier ships disabled (task 1).
- **`busy` while a check runs.** The command socket runs one command at a time. A slow `check` (bounded by the command deadline) answers `busy` to the server's clean-up `list` and `delete`, which retry on their next pass. This is accepted.
- **Open for task 3:** the design names one durable `codex-api` home, but today plain and tool API-key turns use `sessions` and `tool-sessions` respectively. Task 3, which builds the API-key route, decides which one is the API-key thread store.
- **Frames stay where they are.** The guest command frames remain in `intake-server/src/agents/shared-vm/`, with exact-key decoders, as today. Only the shared budget constant is in `@invimport/contracts`, since no other package speaks this guest protocol.

## 2026-12-11T16:00+11:00 — PR-A implementation decisions (slices 1–6)

Decisions settled while building, beyond the design's text:

- **Legacy revision.** Today's Claude `read`/`save`/`remove` keep their revision compare-and-swap. The revision is a UUID worked out from the token store's `epoch` and `generation` (`legacyRevision`), so any change of default makes an older revision stale.
- **Legacy changes delete what they replace.** Today's `save`/`remove` (and Codex's promotion and `disconnect`) delete the version they replace once the keeper grants `retire`. The server's clean-up arrives only in PR-C, and without this 32 saves through today's dialog would reach the version limit. A version a turn still holds is left for PR-C's clean-up.
- **`unchecked`.** A token today's `save` stores is recorded `checked: 'unchecked'`, since that path never called the provider.
- **Legacy answers and the default.**
  - Today's Claude answers carry the default fact (version, `epoch`, `generation`), as 2.2.18 asks.
  - Today's Codex answers don't, since Codex's default is reported by `list` and will be by status version 2. Adding the field would change every worker-side Codex fake for a field nothing reads before PR-C.
- **The keeper resolves `default` synchronously**, in the same step that registers the run. `retire` therefore sees every run that will mount a version. A retired, missing or unreadable default mounts nothing, and the turn reads as waiting for login. Task 14 adds explicit selectors and `credential_missing`.
- **The token mount.** Claude turns read `/run/claude-token/secret`. The raw-output recorder's end-of-turn read keeps its worker thread, so a stalled read is still abandoned at its deadline, but reads that file. A mounted version can't change mid-turn.
- **Raw output for a guest Codex subscription turn.** With the `flock` wrapper gone, Codex is the direct child, so a turn that started and failed now gets a withheld record (`credentials_unestablished`), as host turns do. Before, the wrapper's spawn didn't prove Codex started.
- **Codex sign-ins.** A device login runs in a staging home the versions store reserves (`.incoming-<id>`). Once `account/read` confirms the account, the home is renamed into place, so a sign-in is never copied. `use.lock` and the `sign-in-generation` file are gone. Until catalogue version 2 lands (slice 7), a Codex list's generation is its version's ID.
- **Hold polls after a restart.** A `poll_sign_in_hold` for a login this process never had, or one past its deadline, answers `expired`.

## 2026-12-11T19:30+11:00 — PR-A implementation decisions (slices 7–8)

- **Outdated before unreachable.** A version 1 service connection is destroyed as soon as it greets, so on an idle VM nothing else is connected. The worker therefore checks the outdated mark before reporting `vm_unreachable`. The mark stands until a current connection of that service and provider replaces it. `TODO(#476)` stays, since an image with no command service at all still reads `service_unavailable`.
- **Status 2 is strict.** Every non-failure status answer names `version_id` (null for none) and the kind's `default`. Codex's old age-less shape is refused, since version 1 peers are no longer admitted. The status service starts only after the import, so a read never comes before it.
- **One catalogue read, one version.** The worker asks the guest for the kind's default with `list` before each read, and binds the read to that version; with none, the read is `signed_out` and asks the catalogue nothing. The guest answers `unavailable` if its reader returns another version, and the worker refuses one that does. The publisher stores the read's own `source`.
- **Limit: catalogue reads share the command path.** The `list` before a read goes through the provider's one-at-a-time command path. While a long command runs, such as a Codex sign-in poll, the read fails as unavailable and is retried on its next schedule (5 min). PR-C reads `list` through the server's observed default instead, which removes the extra command.
- **Management containers have no network.** Both run with `--network=none`, so token checks and sign-ins reach their provider only through the egress socket, which `fetch` finds through `NODE_USE_ENV_PROXY`. Each mounts its versions directories by name and the keeper's retire socket's directory. That directory is the only mount outside the guest directory that the setup's service checks accept, and only for the two management containers.
- **Rollback.** `bridge/credential-rollback.sh` closes and drains the keeper, then runs `dist/guest/rollback-main.mjs` as a one-off container. It rebuilds `claude-store` and `codex-state/account` (threads included) from the guest defaults. Until PR-C writes in-use rows, the defaults are what turns use.
- **The fake app-server keeps threads under `CODEX_HOME/sessions`**, as Codex 0.166.0 does, so task 2.2.11 is shown on the real layout. A symbolic link stands in for the keeper's bind mount.

## 2026-12-11T22:30+11:00 — PR-A review round 1 (GPT-6.2 Sol, 6f66beda) and the first real-VM run

**Real VM.** The first deploy to `bench-agent-m1-local` found two of round 1's blocking findings independently:

- the Codex import's thread move failed with `EXDEV`, crash-looping the management container without losing data;
- `replace-containers.sh` refused the new management containers.

A root-only backup of the VM's `claude-store` and `codex-state` was taken first, under `/var/lib/bench-pra-backup-20261211`. After the fixes:

- **Import.** Mitch's real token and sign-in imported as default versions. The old account home was removed, and 95 rollout files and every state database moved into the thread store.
- **Turns.** A plain Claude turn mounted only its token version, read-only. A tool Codex turn mounted its sign-in at the fixed home, with the thread store over its three thread paths.
- **Smokes.** The default smoke (sealed Claude and Codex sessions, the synthetic worker) and the controlled smoke (tool-worker cancellation) passed, with runners built from this branch.

| #          | Finding                                                                                                                | Fix or decision                                                                                                                                                                                                                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1          | The Codex import renamed across two bind mounts (`EXDEV`).                                                             | `moveFile` falls back to a copy at a temporary name beside the target, synced, then renamed into place, so the target only ever holds a whole copy. The original is removed after. A rerun finds the target and drops the original. Test with an injected `EXDEV` rename.                                                  |
| 2          | `replace-containers.sh` refused the management containers' retire mount, which `vm-provision.cjs` accepts.             | The script accepts the retire socket's directory for the two management containers only, the same rule as setup. Tests run the script against a fake `limactl`. A search for `vm_guest_service_conflict` and `{{.Source}}` found no third ownership check.                                                                 |
| 3          | Codex `disconnect`, and today's `start` replacing a signed-out default, logged a version out before asking the keeper. | `signOut` retires first. A version a turn holds answers `unavailable`, its `auth.json` untouched, then it is logged out, the default moved and the version removed. Test: disconnect during a held run is refused and the home is intact.                                                                                  |
| 4          | After a rollback, a sign-out made on the older release was undone by the re-upgrade.                                   | The rollback conversion marks each versions store `rolled-back` after rebuilding the legacy layout. With the marker, missing legacy material moves the default to none. The marker is cleared only after the import or that change. Tests for both providers, and that without a rollback a missing store changes nothing. |
| 5          | A management restart during rollback could re-import the credentials just restored.                                    | `credential-rollback.sh` removes both management containers through `replace-containers.sh` before converting. That also means an older checkout's scripts, which would refuse the retire mount, recreate them instead.                                                                                                    |
| 6 (Medium) | A pending hold made a status read spin. The loop treated any pending login as a change, without the hold ever ending.  | Only a pending today's-flow login counts as a change. Test: a status read with a hold pending answers at once; it spins with the old condition.                                                                                                                                                                            |
| 7 (Low)    | The mounted version isn't reported at turn start.                                                                      | Moved to task 14 (14.2.6): the lane greeting reports it. The keeper already journals it.                                                                                                                                                                                                                                   |

**Impact check before round 2:**

- `moveFile` is used by `mergeMove` and the SQLite moves. Leftover `.incoming-<pid>` files carry no `.jsonl` or `.sqlite` suffix, so Codex ignores them.
- The `rolled-back` marker is written only by `convertForRollback`, and read and cleared only by the two imports.
- `signOut` replaced the two logout-first paths. `retireReplaced` (after a promotion) and `deleteVersion` already retired first.

## 2026-12-12 — PR-A review round 2 (GPT-6.2 Sol, 0273d492)

The findings were all one class: a multi-step credential change interrupted partway was misread on the next start. Rounds 1 and 2 both found such cases, so Mitch chose a rule over patches, now design decision 3's "Every multi-step change records its intent first" with its "Store intent" state-table row.

| #        | Finding                                                                                                                                    | Fix                                                                                                                                                                                                                                                                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1        | A re-upgrade import stopped between scrubbing the legacy token and clearing the rollback marker cleared its own default on the next start. | `beginImport` sets the default, clears `rolled_back` and records `pending: import` in one `store.json` write. A start finishes a pending import by scrubbing only and never reconciles absence for it.                                                                                                            |
| 2        | A Codex disconnect stopped after the keeper's retire grant left a default the keeper never mounts.                                         | `pending: sign_out` is recorded before retiring. Each start, and every later changing command, finishes it. A held version stays pending.                                                                                                                                                                         |
| 3 (High) | A completed hold's answer lived only in memory.                                                                                            | `pending: complete_login` is recorded before `adopt`. `finishLogin` moves it into `completed` (login, version and deadline; never the device code), and polls answer from there.                                                                                                                                  |
| 4 (High) | A re-upgrade kept the store's stale rollout over one the older release had resumed.                                                        | While `rolled_back` is set, the legacy copy wins (`placeFile`). SQLite files move as a set, and the store's stale WAL companions are dropped.                                                                                                                                                                     |
| 5        | Refresh reopened admission before the import finished.                                                                                     | Each management process writes `/tmp/bench-status/ready` on its tmpfs once the import and listeners are up. `vm:setup`, `pnpm dev`'s refresh (including its fast path) and the reopen each wait for both, within `CREDENTIAL_IMPORT_TIMEOUT_MS` (120 s), else `vm_guest_service_not_ready` with admission closed. |
| 6        | A failed `docker inspect` counted as "container absent" in the rollback interlock.                                                         | `container-listing.sh` separates confirmed absence from a failed listing (3 attempts). `replace-containers.sh` stops with `vm_guest_service_unknown`, and the rollback refuses to convert unless both management containers are confirmed absent.                                                                 |

**Crash test.** `shared-vm-credential-intent.test.ts` stops each change after each of its steps (41 stop points), restarts through `prepareClaude` or `prepareCodex`, and checks the invariants. Mutants of findings 1–4, and of the SQLite set rule, each fail it.

**Impact check before round 3:**

- **`store.json`.** Its readers are `decodeState`, which accepts the old shape, and the keeper, which reads only `default` (checked in `keeper.mjs`).
- **`pending`.** It is set by `beginImport` and `beginChange`, and cleared by `endChange`, `finishSignOut`, `finishLogin` and `markRolledBack` (for imports). It is read by each start and by the Codex changing commands.
- **The old `rolled-back` file.** It is migrated in `writeState`, the only writer.
- **Readiness.** The file is removed at start and written after the listeners, so a present file belongs to the running process; a restart also clears the tmpfs.
- **Callers of `replace-containers.sh`.** Searched with `grep -rn replace-containers tooling`: `personal-claude.sh`, `personal-codex.sh` and `credential-rollback.sh`. All three get the new listing.

**Limits left open, to file as known issues with PR-A.** Each of these is a leak, not a misread:

- **Changes without an intent record.** Both `deleteVersion` paths aren't intent-recorded, so a crash can leave a retired version behind. Task 3's server clean-up resends deletes. (Round 3 recorded `legacyChange` and today's sign-in replacement as `remove_replaced`.)
- **Archived threads duplicated.** A thread archived on the older release can end up in both `sessions` and `archived_sessions`.
- **Changes blocked behind a held sign-out.** A pending sign-out held by a turn makes the Codex changing commands answer unavailable until the turn ends, and defers a re-upgrade import to the next start.

## 2026-12-12 — PR-A review round 3 (GPT-6.2 Sol, 4421fc7b)

All four findings were the same interruption class, fixed under decision 3's rule rather than case by case. Mitch chose to fix all four.

| # | Finding                                                                                                                             | Fix                                                                                                                                                                                                                                                                                                                                                                       |
| - | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | The rollback conversion after an interrupted import erased the legacy credential (no default yet) or restored a superseded default. | `convertForRollback` first runs the start each management process runs (`credential-start.ts`: sweep, finish a recorded change, import), without the keeper. A recorded removal stays for the next start; a recorded sign-out is converted as signed out, as before. `credential-rollback.sh` mounts the thread store read-write, since the import moves threads into it. |
| 2 | The start's sweep removed the home a recorded `complete_login` named, so a poll after a stop answered `expired`.                    | The sweep spares that staging or unrecorded directory. `settleLogin` (`credential-intent.ts`) places it idempotently (rename if staged, record if missing) and ends it with its answer, for the command, the next command and the start alike.                                                                                                                            |
| 3 | A keeper the start couldn't reach during a recorded sign-out was swallowed, and the ready file written.                             | `finishAtStart` retries any failure after 1, 2, 4, 8, 16, 16 and 16 s (inside provisioning's 120 s wait), then throws, so the process never writes the ready file. Only `in_use` is left recorded. While a sign-out is recorded, Codex status reads and today's `status` answer signed out.                                                                               |
| 4 | An import could choose a retired version by content hash.                                                                           | `reusableVersion` asks the keeper to `release` the match first (`keeper.mjs` answers `released` for a version never retired) and makes a new version when the keeper can't answer. Claude's `legacyChange` and today's Codex sign-in record `remove_replaced` in the write that moves the default; `runRemoval` is the one removal path for it and the sign-out.          |

**Also changed.**

- A removal now ends only after the keeper's release, so a stop between removal and release no longer leaves a retirement journaled; the next start releases again. Found by the extended crash test.
- The older release signs out by renaming its home to `signed-out-*` (`0cc532518`, `codex-login.ts:610`), and never removes one. Under `rolled_back`, the import moves each such home's threads into the thread store (oldest first, legacy winning, before `account`) and removes it, never restoring its credential. The rollback renames homes already present to `kept-signed-out-*`, so homes predating it are never taken from. The test fixtures model the rename.

**Crash test.** `shared-vm-credential-intent.test.ts` now covers each finding: rollback after every stop of a first and a re-upgrade import for both providers (plus a stop before the import starts), every stop of a login's completion answering the same version, a held sign-out reading as signed out, a keeper unreachable at start, reuse with and without the keeper, and every stop of a Claude save replacing a token. Each fix was mutated and the mutant failed a test.

**Impact check before round 4:**

- **`pending`.** New op `remove_replaced`, set by `replaceDefault` and `finishLogin`. Searched `grep -rn "\.intent()\|beginChange\|endChange\|finishRemoval\|replaceDefault" src`: the start (`credential-start.ts`), the rollback's `chosen` (reads `sign_out` only, unchanged), both imports (defer on any non-import change), Codex `resumeChange` and status reads, Claude `legacyChange` and `delete` (finish it first). Each handles the new op.
- **Sweep.** Now reads `store.json`, and creates it if missing; its callers are the two starts and tests.
- **`adopt`.** One caller, `settleLogin`. `finishSignOut` became `finishRemoval`, which no longer ends the change; its only caller is `runRemoval`.
- **`findByContentHash`.** One caller, `reusableVersion`.
- **Ready file.** Written only after `prepareClaude`/`prepareCodex` return; both now throw when the keeper can't be reached.

**Limits left open.**

- The rollback conversion runs without the keeper, so its import never reuses a version: each rollback that imports makes a new one, which the server's clean-up removes.
- A `sign_out` still held by a turn at a re-upgrade start, followed by another rollback, would convert as signed out and drop a sign-in the older release made. It needs a turn holding a version across a drained rollback.
- Signed-out homes are ordered by directory mtime, which a stop part-way through moving one can change.

## 2026-12-12 — PR-A review round 4 (GPT-6.2 Sol, 272b1723) and the second real-VM run

**Real VM**, on `272b1723`:

- **Refresh.** Setup waited for both management containers' ready files before reopening turns.
- **Re-upgrade import.** The rollback had restored the old layout, and the import found Mitch's token and sign-in there. It reused their existing versions after the keeper's release. The old `rolled-back` file was folded into `store.json`, and the 95 thread files stayed in the thread store.
- **Smoke.** The default smoke passed.
- **Rollback.** `credential-rollback.sh` restored the old layout:

  - the Claude token is identical to the backup by hash; only its revision changed;
  - `auth.json` is identical, and all 95 rollout files are there;
  - both management containers were removed and admission was left closed.

  `main` was then redeployed. The first run's "token-same" check compared empty output, because the VM has no `sqlite3`; the token was rechecked through `node:sqlite` in the runner image.

| #          | Finding                                                                                                                                                                                     | Fix or decision                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1          | `legacyRevision` formatted hash digits as a UUID without version or variant bits. The app's routes check revisions against `Id`, so about 7 in 8 revisions failed and today's dialog broke. | The version nibble is now 5 and the variant bits are set. Test: 4096 revisions all match `Id`'s pattern and are distinct; the old formula fails it. |
| 2 (Medium) | A Claude save stopped between creating the version and the write that moves the default leaves an unchosen version.                                                                         | Known issue to file with PR-A: a leak, removable from the list, that matters only near the 32-version limit.                                        |
| 3 (Medium) | Rolling back while Codex is signed out leaves the threads where the older release, once signed in, can't resume them.                                                                       | Known issue to file with PR-A: the data stays on disk and needs a restore step without credentials.                                                 |

**Impact check.** `legacyRevision` is read by the Claude runner, provider status and the tests. Its value is never stored, so changing the formula only makes revisions issued by an earlier build of this branch stale, and a stale revision gets the existing conflict answer.

**Stopping.** Mitch agreed one round after round 3. A narrow review of this one fix follows. Anything else goes into known issues.

**Known issues filed with PR-A** (all Medium): [#644](https://github.com/MitchReyno/InvenTree-Importer/issues/644) unused versions after interrupted saves, deletes and rollbacks; [#645](https://github.com/MitchReyno/InvenTree-Importer/issues/645) a rollback while Codex is signed out leaves its threads out of reach; [#646](https://github.com/MitchReyno/InvenTree-Importer/issues/646) a thread archived on the older release shows twice; [#647](https://github.com/MitchReyno/InvenTree-Importer/issues/647) a held sign-out blocks sign-in changes and can be lost across a rollback; [#648](https://github.com/MitchReyno/InvenTree-Importer/issues/648) signed-out homes recovered out of order. Each covers the limits the round 2–4 entries left open.

## 2026-12-11T15:00+11:00 — Task 14.1: lane offers, greetings, claims and probes checked against decision 6

A read of `main` at `991ca4723` (PR-A merged) against decision 6, before any code for task 14:

- **Offers and starts.** A lane offers `bench-lane/1 <claude|codex|none> <tools|plain>` and the coordinator answers a bare `go` (`lane-offers.ts:15-28`, `relay.mjs:365-420`, start line capped at 16 bytes). Waiters are counted per route, and any waiter of a route claims any idle peer of it (`coordinator.ts:872-880`, `idlePeer`). As the design says, a lane is not started for one attempt yet.
- **Greeting.** The guest's greeting names no offer, run or version (`guest-turn.ts:79-99`). The keeper journals the version it resolved for `default` (`keeper.mjs:241`), but nothing passes it, the selector or the `run_id` into the container: the relay knows the `run_id` and the coordinator never learns it.
- **Claim and record.** The command is recorded with `recordChild` before it is sent (`coordinator.ts:1147`), as the design says. It has no credential field.
- **Probes.** The exact-journal probe reads only the turn's journal (`guest-turn.ts:152-172`). The reap probe needs a tool supervisor (`reapPeers`) and the digest-bound `.reaped` receipt, so a plain turn's slot can't be released by a probe at all, and a turn whose guest never read the command (#498) has no receipt. Removal records exist (`journal.mjs:105-112`) but sit in the keeper's root-only state directory (`0700`, records `0600`), which no container mounts.

Departures and decisions the design didn't spell out:

- **Every turn peer comes from a started lane.** A connection that starts with TLS (an older relay's ready guest) is still sniffed into the TLS server, and service connections still arrive that way, but a turn greeting on a connection that wasn't started from an offer is refused. Decision 10 already refuses a mismatched lane pair, and an older relay's guest is an older image; the main spec's "Relays carry concurrent turns" ("Older guest image") and "Relays start guests only on demand" still admitted it, so the shared-vm-execution delta modifies both. Tests that connected guests directly over TLS now go through an offer, as `relay.mjs` does.
- **The version boundary is the lane offer.** Lanes offer `bench-lane/2 <provider> <subscription|none> <tools|plain>`, as decision 10's table spells it, with `none none plain` for the general relay; `api_key` is refused until task 3. A `bench-lane/1` offer is recognised, logged once per route as outdated and refused, and turns read as for a VM that isn't ready. The turn protocol keeps its name, `bench-vm-turn/1`: a guest can only exist behind a `/2` lane, and a greeting without the lane binding (an older image behind a current relay) is refused as outdated, so no older guest ever receives a command with the credential field. Catalogue, command and status keep PR-A's per-connection rules.
- **The binding.** The keeper passes the run's `run_id`, the selector, the version it mounted and whether the mount failed to the paired guest as environment variables. For a tool turn the supervisor receives those variables and the worker receives the selected mount. The guest greets with `lane: { selector, route, version_id, run_id, credential_missing }`, and the coordinator admits it only on the offer it wrote that selector on, with a version consistent with it. The command's `credential` is `{ route, version_id, run_id }`, with `route` the keeper's route name (`claude`, `codex` or `none`); task 3 extends it with the method.
- **`credential_missing`.** The keeper starts a run with nothing mounted when an explicit version is missing or retired, or `default` resolves to none. The guest greets with `credential_missing: true` and the waiting attempt settles `waiting_for_login` with nothing recorded or sent. A `none` route mounts nothing and is never missing. `probe` mounts nothing and is never missing.
- **Probes read removal records.** A `go probe` launch mounts the keeper's `runs/` directory read-only at `/run/keeper-runs`. The directory becomes `0711` and records `0644`: a record holds only its time, and a guest can open one by its `run_id` but can't list them. A record written before this change stays `0600` and reads as absent; no command of that age carries a `run_id`. The probe reads the record before the journal, so a record means the journal is final: a terminal journal answers as recorded, a record with no terminal journal answers `worker_removed` (the attempt settles interrupted and its slot is released, as for a confirmed reap today), and neither leaves the slot pending as today. A reap probe (`requireReap`) accepts the record from any probe peer of the route, plain or tool, and still accepts a tool supervisor's `.reaped` receipt for a command recorded before this change.
- **#498 is fixed by this.** A worker that dies between recording the command and sending it leaves a guest that never read it; its run's removal record, named by the recorded `run_id`, now confirms it gone at startup. The change removes the issue marker.
- **What "start record" means in 14.2.1.** The recorded command (`agent_slot.vm_command`) and the keeper's journal entry both carry the route and the version mounted. The per-attempt credential row (`agent_attempt_credential`) is task 4's.
- **The worker's selector.** The driver context gains an optional `credentialVersion`; without it the coordinator writes `go default`. Task 5 sets it from the in-use row.

## 2026-12-11T17:30+11:00 — Task 14.2–14.3: lanes started for one credential version (RED, GREEN)

RED added the relay, keeper and coordinator tests named in 14.2.1–14.2.3 and 14.2.6, and a seeded sequence test (`intake-server/tests/shared-vm-lane-sequence.test.ts`). GREEN implements them as the 14.1 entry planned. Departures found while building:

- **One guest, one waiter.** `LaneOffers` now keeps waiters as objects with their selector (`wait(route, selector)`), starts at most one guest per waiter and records which waiter each guest was started for. The coordinator binds each admitted turn connection to that waiter, and `idlePeer` only returns a waiter's own guests. A waiter that leaves closes its starting guest and any admitted guest of its own not yet used. So a turn no longer takes a guest another turn or a probe started, and `vm_turn_admitted` always reports `started_by: this_attempt` and `was_idle: false`; the other values stay in `turn-timing.ts` and the docs say they are no longer produced.
- **A lane offer shows the VM reachable (superseded in round 3).** Status and command reads said `vm_unreachable` whenever no TLS connection was open, so an idle VM, whose relays hold only lane offers, read as unreachable. With TLS-first turn peers gone, the tests that relied on them would have lost their only way to show a reachable VM without a service. `vmReachable()` counts open offers too.
- **Where the guest checks the credential.** The guest checks a turn command's credential after the command's other checks and its opening, and before the session directory, journal or reap receipt exists, so an older refusal code (`invalid_turn`, `invalid_opening`, `runner_evidence_release_unsupported`) stays first. A probe checks only that a credential, if present, names its own route.
- **No separate tool-worker check.** The supervisor holds the same binding as its tool worker and refuses the command before the worker gets it, so the worker doesn't check the credential again.
- **Removal checks.** A command that names its run is confirmed removed by the keeper's record, from a probe guest of the route on either kind of lane; one recorded before commands named their run still needs a tool supervisor's `.reaped` receipt. A cancelled turn now asks a probe for the record on plain routes too, not only on tool routes.
- **Test fakes.** `tests/support/vm-lanes.ts` adds a fake keeper (selectors resolved once as `keeper.mjs` `resolveSelector` does, removal records with the journal's modes) and a fake relay (offer and start line as `relay.mjs` writes and reads them). Existing tests whose guests connected TLS-first now offer a lane and greet once a turn or probe starts it; `fake-vm-guest.ts` greets with the lane its launch arguments name.

Sequence test: each seed runs six attempts on one Claude plain route, each planned to finish, fail, drop at its record or drop during its turn, 30% naming a version. Between the coordinator's calls inside one dispatch (start line, greeting, record, send, in the turn) it injects a save, a sign-out or a retire, and holds removal records 40% of the time. Every lane is served by the real guest handler. Invariants: the recorded command's credential is exactly the keeper's run binding and never missing; the selector matches what the attempt asked for; a turn ran at most once and only on its own lane; probe lanes never run a turn; an attempt dropped at its record ran nothing; and each settlement is one its plan allows, with a pending reap later confirmed once the run is removed.

## 2026-12-13 — Task 14 resumed

The paused GREEN commit typechecked. Its guest comparison discarded the equality result, and the wrong-mount regression alone failed in the shared VM unit run. The guest now rejects a different route, run or version before writing the journal. The lane tests and expanded seeded sequence passed.

Four failing tooling tests reproduced the boot cleanup and guest install gaps. After a fresh boot the launcher keeps its pre-boot and name filters and passes full IDs to the keeper in bounded groups. The keeper rechecks state, name, age and current ownership and removes by ID without force. It discards inspections across a Docker recovery. Managed starts now take the guest install lock before checking the keeper, including when reusing it. A delayed installer checks its claim after locking, before any service change. A force-quit test pauses the guest while a second checkout acquires the released host lock. A second test covers the opposite order at the guest lock.

Development and deployment suites and tooling lint passed. Impact review traced start, probe and setup callers, the standalone bridge, service socket and fake Docker fixtures. The sweep regression also checks a current-boot container, a running one and a lookalike.

## 2026-12-13 — PR-A2 integration and pre-review impact

Merged main at 97694383d. The test layout moved while this branch was paused. The two lane files now run as local integration tests. The moved fixtures use the shared test kit. A tool policy case sharing one coordinator ran into the 30-second teardown hold after refusing the first guest. Each refusal now has its own bridge and checks that no command was recorded. Three drain cases still greeted before a lane had started. Their guest now offers a lane and waits for the worker to start it, including on restart.

Impact review followed the optional version through session drivers and the new test helpers through functional, integration and process callers. Existing callers omit the version and use the guest default. Checked both startup orders, a cancellation before send, probes across a rotation and a guest that never read its command. An unreadable journal exposed a false interruption even though a terminal result might exist. The probe now distinguishes a read failure from absence or an incomplete record. The regression covers both lane kinds and closes failed guest sockets as the guest entry point does.

Intake typechecking, the lane and sequence tests, the policy rerun, backend tests and development checks passed. The fast suite hit frontend hook and test timeouts and intake status and raw-output failures under load. All affected files passed with lower concurrency and unchanged timeouts. Readability, placement and test lint, unused code, tooling, Markdown, formatting, known issues and strict OpenSpec validation passed. Database checks are limited locally to turn capacity and the affected process files.

## 2026-12-13 — PR-A2 review round 1 (GPT-6.2 Sol, 82406a62c)

The pre-review pass above covered the merged layout. The agreed bar blocks reproducible task 14 failures, wrong credential or run selection, unsafe recovery or cleanup, install races, regressions and missing required tests. Unrelated findings are tracked separately. The drain rerun passed, as did the deployment checks. CI found three literal issue markers in the historical notes. Removed the marker syntax while keeping the issue references.

- **Delayed admission changes (#569).** Reproduced a reuse fence arriving after another checkout had taken over. The guest now holds the install lock and checks the claim through close and drain, and through open for the same reason. The managed launcher carries its original claim through relay startup. The design state table now records that lifecycle.
- **First boot with an older keeper (#568).** Reproduced the unsupported sweep before keeper installation. A fresh boot with a stale keeper defers reclamation until that keeper has been replaced, before loading the image or starting relays. A current keeper still sweeps immediately.
- **Worker restart.** The reviewer requested settling a guest's terminal journal after an intake worker restart. The shared VM startup reap scenario asks for removal proof. The processing agent sessions requirement for a mid-turn worker restart interrupts the session, retains inbox and outbox and honours a committed Match continuation. The live coordinator can still settle a lost guest connection from its exact journal. Requested clarification before changing the restart rule.

Impact after round 1 covered setup, managed refresh, the no-refresh path, admission after relay confirmation and first boot. Tried both orders at the guest lock, delayed close and open after takeover, and a keeper without sweep support. The two launcher regressions failed before the corrections. The development suite and tooling lint passed after them.

## 2026-12-13 — PR-A2 review round 2 (GPT-6.2 Sol, 17a2fa07c)

The pre-review impact pass above covered the two launcher corrections. The reviewer confirmed the first-boot sweep and withdrew the worker-restart finding after checking the session spec. A live intake worker losing its first journal probe is a separate case. Its later held-slot check only asks for removal, so a terminal outcome can still be missed.

The repeated takeover findings share one rule. Every guest command that can change the owner, installed keeper or admission must prove that its host still owns the start, under the same lock as the change. A delayed first claim can otherwise supersede a newer one. An installer from before claims existed cannot enforce that rule. Requested a choice of a rule and regressions or a design change, including how to cross that release boundary. The runbook also needs to cover plain-turn removal.

## 2026-12-14 — Round 2 decisions and integration with the new test names

Mitch approved the shared ownership rule, a one-time upgrade condition for old installers and retrying the live journal probe inside the original 45 seconds. Worker restart and exhausted-budget interruption handling stay unchanged.

- A delayed claim displaced an owner that had already started relays in the two-checkout regression. Claims now replace only an owner observed by the host. A mismatch returns the current owner without changing it. Only a still-running managed host can retry. A standalone installer also compares its observed owner under the lock. Older installers cannot do that, so the operator lets them finish before the first upgrade.
- A dropped first probe reproduced an unconfirmed reap with the terminal result already on disk. The replacement probe now receives the original command within the original deadline. The process regression checks the persisted finished session, released slot and single provider start. The runbook now covers removal of plain and tool turns.
- Merged main through #805. Moved the lane tests beside the coordinator, with functional suffixes because pairing starts a child process. Kept the source-adjacent raw-output cases distinct from the process cases in the agents test directory.

Pre-review impact checked the host and standalone installer, every owner change, startup and live probes, both cancellation paths, the shared test fixtures, scripts and deployment guidance. Tried a stale claim before the new open, a dropped reply after a durable outcome, an unreadable journal, and the retry deadline with a held removal record. Both new failures reproduced before the fixes. The lane and terminal tests passed, including persisted settlement. Typechecking, test placement, strict OpenSpec, lint, formatting and known-issue checks passed.

## 2026-12-14 — PR-A2 review round 3 (GPT-6.2 Sol, a7d313345)

The previous impact pass covered the merged test layout, probe deadline and both installer paths. The 1,220 unit and policy cases and 204 selected integration and functional cases passed. The reviewer confirmed the boot sweep, command identity and worker restart behaviour. The repeated ownership rule also reaches the keeper handler. A timed-out client can release its shell's lock while its request is still running. A successor must not inherit that pending change after taking ownership. Requested a choice on extending enforcement into the keeper.

Two regressions reproduced an unpaired offer turning an unreachable VM into an unavailable service. Only an admitted peer now establishes reachability. A fresh relay offer also no longer clears the once-per-route warning. The deadline test spends part of the original budget before dropping the first probe, then checks both a prompt reply and a silent replacement. The latter leaves the reap pending before a renewed budget could expire. Intake typechecking and all 56 tests in the three affected functional files passed.

Impact before the next review covered both diagnostic readers, relay and peer lifetimes, warning scope and timing defaults for other lane tests. An in-memory change that renewed the budget on retry failed the silent case as intended. Test lint, placement and readability passed.

Mitch approved extending the rule into the keeper. A stale request opened admission in the first regression. In the second, the next checkout took ownership while the previous handler was still reading its config after its client died. The test now detects contention on the actual lock instead of relying on elapsed time. Both failed before the fix and passed afterwards.

Claim writers now take the install lock then the admission lock. The keeper takes only the latter, checks the original managed claim and retains its own descriptor through open, close or drain. A timed-out client can no longer release the handler's lock. This also serializes manual operator commands. The one-time upgrade requirement still applies.

Pre-review impact covered both claim writers, client and service, installer replacement, manual commands, keeper recovery and the release order of both locks. Tried a stale open, close and drain, killed the client while the keeper was blocked reading configuration, and checked that takeover waited and the successor's closed state persisted. The development suite passed 474 tests and deployment passed 104. After bounding the pipe wait and limiting claim propagation to the installer's two commands, 21 selected tests and tooling lint passed again. Shell syntax, formatting, Markdown and unused code lint, known issues and strict validation passed. On df3f05c87 all 1,220 intake unit and policy tests passed. Real VM verification remains pending.

The complete tooling suite passed 719 tests. A separate disposable run of the standalone claim shell blocked on a held admission lock, then replaced the observed owner and refused a stale writer.

## 2026-12-14 — PR-A2 review round 4 (GPT-6.2 Sol, 62cc93eaf)

The previous impact pass covered both claim writers and handler lifetime. Round 4 found no further blocker there. Two gaps remained at the process boundary.

- A controlled capacity run had no Claude version. The keeper correctly reported the missing default before the synthetic worker could start. The same setup serves the cancellation and provider scenarios. Seed only inert versions under the smoke run's private pairing directory, including the raw-output Codex account. Publish new Claude fixture defaults during rotation without changing the version already mounted.
- The lane tests and process recovery tests separately covered the pieces of #498. Exercise them together by locking the batch before greeting, letting the VM command commit, killing the worker before any bytes reach the guest and restarting with only the keeper's removal record. Check the guest's actual probe and the persisted interruption.

### Open items

- Related: #806. A retained plain-route command without a run ID can occupy several lanes looking for a tool receipt. This predates the change and is outside the agreed blocking scope.
- Related: #807. The deployment guide assumes a lane port in both its relay and launch witness instructions. Packaged dispatch through the Docker byte pump has no local TCP port. Use the run ID there. This documentation mismatch predates the change.

### Pre-review impact

Checked the command record and send gate, restart and recovery-only paths, slot and capability cleanup, keeper defaults and both fixture providers. Tried a worker death with the batch row locked, zero command bytes delivered and no session journal. The replacement made a credential-free probe with the retained command. The first test cleanup sometimes sent termination after the slot release but before the replacement installed signal handlers. Waiting for the supervisor's ready line before shutdown fixed that race. The assertion on the probe now checks that a frame was actually read before comparing it.

The fake Lima run executed the capacity and raw-output seed through the smoke launcher. With no seed the real keeper reported a missing credential. With the seed it resolved the inert versions. A separate disposable check rotated the Claude fixture twice, verified three distinct version IDs and read back the unchanged initial version. Test placement, typechecking, readability, tooling, tests, Markdown, unused code, known issues, formatting, strict validation and all 12 smoke script syntax checks passed.

The final run passed all eight stale-slot functional tests, 1,220 intake unit and policy tests, 720 tooling tests and 104 deployment tests. Real VM verification remains pending.

## 2026-12-14 — PR-A2 review round 5 (GPT-6.2 Sol, 85b656db9)

The previous impact pass covered fixture defaults, restart between commit and send and slot recovery. The reviewer found no further blocker in those fixes. Corrected the binding note above after checking the supervisor and worker arguments.

- A probe failing before its greeting triggers the existing 30-second wait for cleanup on every route. A failure 20 seconds into a 45-second journal check leaves 25 seconds, so the next offer cannot start before the deadline. The retry scenario needs a decision on this ordering. Proposed retaining both bounds and testing both sufficient and insufficient time for another start.
- The existing rotation case admits the first provider before creating the second waiter. Task 14.2.1 also needs simultaneous waiters. Hold A's greeting across the save, let the bounded startup gate release B, greet B first and compare both recorded commands to their own attempt, run and version.

Checked in after five rounds without a clean review. The next pass must cover ordering before greeting as well as after dispatch.

Mitch approved keeping both limits and documenting the exception. The live coordinator retries only if cleanup leaves time in the original budget. Tests scale both times together through the existing test timing parameter. Production keeps a 30-second cleanup hold and a 45-second journal deadline.

Pre-review impact checked offer ownership through startup gate expiry, reversed greetings, recorded command bytes, failed-start cleanup across routes, journal recovery and pending reap. The early loss resumed after cleanup and read the exact journal. The late loss started no replacement, even with an offer waiting. Deliberately choosing the first waiter in memory failed the attempt identity assertion and ignoring cleanup failed the earliest restart check. No production files were mutated. The 32-seed search passed 192 attempts including 18 losses before probe greeting.

OpenSpec strict validation passed. The overlap check reports that `bi-034-catch-version-skew-early` also modifies “Relays start guests only on demand”. Both changes already named that requirement at 85b656db9. Reconcile its manifest eligibility checks with this change's per-waiter binding and cleanup budget before sync. No other change was edited or synced here.

The two lane files passed 17 functional cases. The final intake unit and policy run passed 1,220 cases. Typechecking, placement, readability, tests, unused code, Markdown, formatting and known-issue checks passed. The shared VM is still occupied.

## 2026-12-14 — PR-A2 review round 6 (GPT-6.2 Sol, 6948fd766)

The reviewer confirmed both retry outcomes, reverse greeting ownership and the earlier fixes. The impact check had missed a disagreement between the launcher's kernel boot timestamp and the keeper's rounded uptime estimate. They could disagree on a stopped turn created just before boot. Both now use the guest's Linux `btime` and a strict comparison. A new test with a fixed kernel timestamp failed under the clock estimate, then passed with the kernel timestamp. The runbook now distinguishes an unbound TLS guest, refused without a route warning, from an old offer or missing lane greeting.

Pre-review impact checked launcher selection, the keeper's second inspection, full IDs, Docker recovery and the service entry point. Only the fixture selects a different statistics file. Tested stopped turns one nanosecond before, at and one nanosecond after boot, a running turn, an unrelated name, an unreadable creation time and malformed or missing boot data. Only the stopped turn from before boot was removed, by full ID without force. Both launcher cases and the keeper case passed.

The full development suite passed 475 tests and deployment passed 104. Tooling, Markdown, unused code, formatting, known issues and strict OpenSpec validation passed. No VM run.

## 2026-12-14 — PR-A2 review round 7 (GPT-6.2 Sol, 41c434b47)

Round 7 found a gap in coverage for a relay disconnect before greeting and no runtime defect. The existing cross-provider test exercised voluntary departure. The new checks queue Codex after a failed Claude probe, verify the hold survives the Claude deadline and confirm the original Codex attempt completes once cleanup ends. The runbook now describes forwarding bytes after a valid start line.

Pre-review impact covered both ways of setting the shared hold, leaving the failed waiter, the original probe deadline, offer consumption and the relay's split-line handoff. Restricting the hold to Claude in memory caused an early Codex start and failed the functional test as expected. Production code was unchanged.

All 17 lane and sequence cases, 1,220 unit and policy cases and 21 relay cases passed. Typechecking, placement, test and Markdown lint, formatting, known issues and strict OpenSpec validation passed. Real VM verification remains pending.

## 2026-12-14 — PR-A2 review round 8 (GPT-6.2 Sol, df681becd)

No blocking finding. The reviewer verified that the relay disconnect holds both providers until cleanup ends. The crash recovery paragraph still claimed that a Docker restart always meant interruption. After two rounds identified exceptions missing from the runbook, Mitch agreed to check each statement against the tested outcomes and keep the recovery design.

Pre-review impact checked the deployment guide's readers and compared the crash paragraph with the interrupted-turn instructions, exact-journal requirement and coordinator startup. Traced a terminal result persisted just before disconnect, a removal record alone, missing or unreadable proof and a worker killed after command persistence but before send. Both targeted functional tests passed. A surviving coordinator can recover the terminal result. A restarted worker interrupts after confirmed removal. This correction changes no runtime behavior.

## 2026-12-14 — PR-A2 review round 9 (GPT-6.2 Sol, 1a4584ea2)

No blocker. The live recovery statement still omitted the deadline, and “Lost turn acknowledgement” gave an obsolete 15-second limit. Applied the agreed rule across the guide by keeping the decision in one place and linking both the crash and operator instructions to it.

Pre-review impact compared the coordinator's abort signals, exact command check, terminal reply, removal confirmation and worker startup with the spec and tests. A probe lost after 20 seconds can exhaust the 45-second budget during the 30-second cleanup hold even when the guest wrote a result. An absent or incomplete journal alone cannot decide interruption. Reviewed the guide's links and distinguished the unrelated credential and admission deadlines. Runtime and tests are unchanged.

## 2026-12-14 — PR-A2 review round 10 (GPT-6.2 Sol, ea79da432)

No blocker. The reviewer confirmed the guide and found the same overstatement in the keeper's Docker recovery comment. Applied the agreed recovery rule there too. Docker ends the running containers. The coordinator determines the outcome.

Pre-review impact checked recovery callers, the shared restart, overlapping creates, admission and the delivery of a journal result after a lost reply. The keeper's installation digest includes comments. Its source bytes therefore differ from the live setup, although the executable code is unchanged. The live result belongs to 1a4584ea2.

## 2026-12-14 — PR-A2 review round 11 (GPT-6.2 Sol, b65c65427)

No blocker. The reviewer confirmed the recovery wording and found that a pause after the relay close could move the unit test's second clock reading past the intended boundary. A test-scoped clock now fixes the close time. The check covers the last millisecond of the hold and the exact expiry.

Pre-review impact checked the clock used at disconnect, waiter departure, the explicit times passed to the next offer and automatic mock restoration. A pause between the close and either assertion cannot move the fixed timestamp. The real socket and seeded functional tests retain their clocks. No runtime change.

## 2026-12-14 — PR-A2 review round 12 (GPT-6.2 Sol, aa850a6bc)

No blocker. The reviewer found two differences from production. The lane fixture refused guest bytes following a valid start line in the same read. The architecture description did not distinguish a journal read error from absence. A split start line with a binary suffix reproduced the fixture failure. The fixture now pauses and returns the suffix to the socket as the relay does.

Pre-review impact checked relay parsing, the fixture's callers, the TLS handoff and journal outcomes. The regression checks the probe selector and the exact bytes available before TLS. Invalid selectors still close the connection. The existing unreadable-journal case checks that a removal record does not override a read error. No runtime change.

## 2026-12-14 — PR-A2 review round 13 (GPT-6.2 Sol, 735bbe9a0)

No blocker. The reviewer suggested asserting the guest bytes at the production relay boundary too. The split-line test now uses an echo guest and checks its binary reply as well as the single launch and version.

Pre-review impact checked the isolated fake guest override, the coordinator's offer reader and the production relay's pause and handoff. The echo listener starts after the offer and accumulates chunks without decoding. Omitting the relay's return of the remaining bytes in memory failed the echo check. The normal relay returned the exact suffix. No runtime change.

## 2026-12-14 — PR-A2 review round 14 (GPT-6.2 Sol, 7fd449974)

No blocker. The reviewer found that the relay instructions did not say when the unclaimed guest timer starts. The guide now separates the turn's wait for a peer, idle time after greeting and cleanup after a disconnect before greeting.

Pre-review impact checked the start of the peer deadline in the turn driver, greeting admission, the idle timer, the cleanup hold and the separate journal budget. A tool guest greeting 35 seconds into acquisition can still be claimed. Its idle timer cannot expire before it greets. The same delay exceeds a plain turn's wait. Guide references and code are unchanged.

## 2026-12-14 — PR-A2 review round 15 (GPT-6.2 Sol, 355b7f060)

No blocker. The relay guide named only the tool prefix. At the five-round check-in Mitch approved correcting the guide and using the agreed task 14 blocking bar. Check route-specific claims against plain and tool branches separately.

Pre-review impact checked the launch record, keeper container names, cleanup and operator instructions. Looking up a plain run under the tool prefix misses its container. Verified both mappings with a synthetic run ID and checked the worker, peer and egress suffixes against the keeper. All 14 keeper spec tests passed. No runtime change.

## 2026-12-14 — PR-A2 review round 16 (GPT-6.2 Sol, bc4a51ae6)

No blocker under the agreed task 14 bar. The reviewer confirmed the plain and tool names. The remaining observation is tracked in #807. Pre-review impact compared both guide references with direct TCP and packaged dispatch, including the optional port and common run ID. The packaged stream has no local port and still reports its run. Only this decision and the open item changed.

## 2026-12-14 — PR-A2 review round 17 and CI (GPT-6.2 Sol, 4a8013eda)

No review blocker. CI's first functional shard found a sign-in refusal test still connecting its guest directly to the turn bridge. The coordinator correctly refused that unbound guest. Reproduced the disconnect at the first command read. The fixture now offers a Claude plain lane before starting the session, waits for its start and greets with its binding. The same provider refusal now reaches the original waiting-for-login and last-session assertions.

Pre-review impact traced the fixture's offer, start, greeting, command, refusal and socket cleanup. Checked sibling turn greetings for lane binding and distinguished service connections from turn guests. The test uses the real session runner and retains its provider and attempt assertions. No production admission rule changed.

## 2026-12-14 — PR-B, task 3.0

Mitch approved PM-6. The tool worker runs the provider. Its paired supervisor and the egress sidecar need no credential. Check the read-only mount and the child environment separately for each route. Decision 6 carries the selected version on the turn command alongside the sealed manifest. Corrected the task 14 acceptance reference to the main spec's current heading.

PR-B starts at 5f760219f after #803. Review blocks on task 3 failures, exposure or fallback, wrong route or version, widened egress, broken thread continuity, regressions and missing required tests.

Task 3.1 confirmed the subscription-only offers and tool worker, the missing API-key catalogue route and the shared Codex management and subscription socket. Keep a separate management socket for API access. Plain key turns need their own egress sidecar. Both launchers will bind the same codex-threads/api_key directory at /run/codex-api so thread paths survive rotation.

### Task 3 implementation

The key lanes initially selected the general relay, guest environments accepted ambient keys and the egress policy lacked a route. The new HTTP fixture belongs to the unit tier because it starts only a loopback server. Real guest admission tests exercise both profiles and both providers, with a controlled socket behind the loopback proxy. The Codex thread test replaces the key and deletes its predecessor before the second app-server process resumes.

The keeper writes the plain key policy outside the provider container. The tool supervisor publishes its policy after checking the manifest. Both use policy version 2, with the provider and method checked against the sidecar route. The Codex management process uses a second loopback port for key requests. Sign-in processes retain the existing proxy. Claude catalogue reads update a per-version check file through a writable checks mount while the versions themselves stay read-only.

Controlled CLI failures showed both adapters reporting a generic failure for refused API keys. Classify a final authentication rejection as login required without retrying another method. A retryable Codex frame and non-authentication errors retain their existing handling. PR-C owns in-use resolution and page saves. A held version alone cannot enable turns or refreshes.

### PR-B pre-review impact check

Fast-forwarded to 78a743382 for the merged logging changes. Traced credential commands through the coordinator, guest stores, check results and catalogue replies. Checked both launchers, the keeper, relay offers, terminal probes, Docker mounts, smoke fixtures and operator guidance. The app still needs PR-C to resolve the version in use.

Tried a mismatched lane, missing mount, ambient key, provider refusal, a late check during replacement, public-page access to the API host and thread resume after deleting the original key. Corrected rejection reporting, kept plain policy writes outside the provider container, restricted API access even with public pages enabled and moved the remaining session and smoke fixtures onto explicit key lanes. Checked that smoke cleanup tracks the new plain guests and sidecars. The general synthetic guest remains covered by #478.

The fast suite passed before the fast-forward. Selected intake runs passed 256 and 21 tests. Deployment passed 106 tests and the smoke and launch fixtures passed 16. Intake typecheck, guest build, known-issue checks, strict OpenSpec validation and lint for readability, tests, tooling, unused code and Markdown passed. No live provider, VM or inventory run. Full database and process tiers stay in CI.

A concurrent run failed the raw-output gap, sign-in expiry and installer alarm tests. Repeating the suites sequentially without changing timeouts passed all 1,799 intake and 480 development cases.

### PR-B review 1 and impact before review 2

Read-only review of 03434da68 blocked on lost Claude key transcripts, a missing plain key relay classified as missing login, older results overwriting newer checks on the same version and a Codex resume test that supplied its own home. No unrelated findings.

Reproduced the first three failures. Both controlled providers now go through nativeTurn and their real adapters. The test removes the transient Claude directory and the first key before resuming, and checks the actual rollout or transcript location. The plain relay test supplies a concrete version with no relay. Only an explicit missing credential on a key lane requires login.

Traced guest paths through the provider environment, both launchers, the fixture guest and the session driver. Kept the production root fixed at the container root. Checked overlapping catalogue and recheck calls in both provider stores by holding an older refusal until the next success was visible. A marker ordered before the HTTP request keeps the latest status even if delivery or file publication is delayed. The marker itself carries the result so concurrent pruning cannot remove data a status reader still needs. The state table records the new format.

All 37 selected tests passed after the fixes, along with the guest build, typecheck, formatting, strict validation and readability, test and tooling lint.

### PR-B review 2

Read-only review of 739c2dbfe blocked on reflected model metadata, a public DNS alias of the API host on subscription lanes, ordering across clock changes and a missing test of requests from the provider child through its configured proxy. No unrelated findings.

A controlled model echo reached the guest callback on both providers. Reject reflected keys before storing the admission or forwarding the model and session ID. A simulated public alias reached the API address. Subscription public requests now include the API host in the protected set. The 107 deployment and four thread tests passed after the fixes.

Two classes recurred. Check order must survive concurrency, restarts and wall-clock changes. Provider tests must observe the actual child using its supplied environment and persistent state. Asked Mitch about an atomic per-version sequence and child requests through the configured proxy on both profiles.

### PR-B impact before review 3

Mitch approved the two rules above and authorised recommended fixes for recurring findings. Replaced wall-clock ordering with exclusive per-version sequence reservations. Traced the management writer and separate catalogue process through concurrent reservations, a stopped writer, publication, pruning and deletion. A stale writer retries after pruning. Exhausting retries cannot report an earlier success as the new result. The state table records the sequence and completed markers.

Reproduced stale acceptance after clock rollback for both providers. Tested concurrent requests and delayed refusals. Exercised the real adapter and controlled child on plain and tool profiles for both providers. The child checks the configured proxy against the test listener before sending a request over the real proxy and controlled Unix socket. All four combinations failed with the wrong port and passed with the configured listener. Production still defaults to port 14316.

Checked the shared adapter, metadata readers, admission records, environment allowlist and public and provider egress branches. The child cannot echo its key into a model or session ID. The protected API address applies to subscription public pages without blocking an explicit provider on a shared address.

All 83 selected intake tests passed. The guest build, intake typecheck, strict validation, formatting, test, tooling, unused and Markdown checks passed. Corrected the missing braces caught by readability lint.

### PR-B review 3 and impact before review 4

Read-only review of e1ebedcc8 blocked on key reflection in tool calls, an accepted status left behind by a lost secret file and missing seeded coverage of check order. No unrelated findings.

Applied the same rule to both provider outputs. The provider-running guest rejects key material before sending metadata or a tool call to its peer. Checked the proxy's forwarding, evidence staging and receipt order, both profile launch paths and callers without keys. A controlled status call reflected its key before the fix. The tests send the literal key and a JSON escape and require refusal at the local proxy.

Removing only the secret reproduced an accepted status after recheck. Both status and recheck now report missing when the mounted material is gone. Four deterministic schedules alternate management and catalogue requests, reopen the store, hold requests after reservation and vary completion order and deletion. Check after each event that the greatest completed sequence wins and delayed replies cannot restore a deleted version.

The wider proxy run passed 128 cases. Two stage-profile assertions still expected a version 1 egress policy. Checked the actual /4 Claude subscription manifest, updated both web settings to require the version 2 route and searched for other old policy assertions. Intake typecheck, guest build, formatting, strict validation and readability and test lint passed.

All eight stage-profile cases passed on repeat. Updated malformed-policy fixtures to isolate each invalid field on version 2 and retained a separate old-version refusal. All 107 deployment tests passed.

### PR-B review 4 and impact before review 5

Read-only review of 9652dab73 raised CLI version reflection, clock reset and proxy wiring. No unrelated findings. The first claim did not reproduce. Claude's init frame must pass requireClaudeSessionConfig before the adapter reads its version. A controlled version echo was refused by the existing pinned-version check on both profiles without forwarding. Kept that regression.

At timestamp zero both providers incorrectly reported the old acceptance. The marker now accepts the full millisecond width of a Date, including times before the epoch. The sequence alone orders published results.

Traced both entrypoints, the keeper flags, synthetic and paired supervisor paths, socket cleanup and the fixture's egress root. Both production entrypoints and the controlled children now use startGuestProvider to select and start the listener from the keeper flags. Only the test socket directory and port differ. A negative control swapped the selected provider socket in memory for one test process. All four key child cases failed, and the two subscription thread controls passed. No source mutation was applied to the checkout.

All 60 selected tests passed on the actual implementation. Typecheck, readability and test lint, guest build and strict validation passed.

### PR-B review 5 and impact before review 6

Read-only review of ea7defb9a found an escaped key in an overwritten JSON member, an active subscription tunnel revoked by public-only API address protection and a missing paired Codex management test. No unrelated findings.

Reproduced ambiguous tool input reaching the callback. Key turns now use the contracts parser to reject duplicate members before forwarding. Checked the frame bound and the other MCP callers. Reproduced a held subscription stream closing on a public lookup with a shared address. Kept explicit protected names and their revocations in force. Only the public API alias rule exempts an approved subscription stream.

Traced the launcher environment through the Codex management listener, key command and catalogue services, pinned CLI and worker reader. The management listener derives its port from the same loopback URL as Node fetch and refuses the account port. A disposable paired test sends both requests through that listener to a local TLS fixture in place of the models endpoint. It checks the selected key on both requests, with independent model IDs and CLI fixtures. No provider or VM is involved.

All 108 simulated deployment and 31 selected intake tests passed. The seven credential-process tests passed again with the portable fixture directory. Typecheck, lint for tests and readability, formatting, guest build and strict validation passed.

### PR-B review 6 and impact before review 7

Read-only review of 93ca4df15 found one missing control at the deployed tool worker call site. No unrelated findings. Followed the approved rule to exercise the actual child using its production listener after paired admission. The tool entrypoint now calls openToolWorker and runToolWorker. Both tests use those functions with a temporary mount root and free port. The plain cases start the guest listener and use the real guest turn path too.

Traced the worker command through the paired supervisor, worker socket, manifest checks, child environment and API egress. Checked proxy closure on a failed listen and the existing shutdown path after turn settlement. All four controlled children reached their own provider socket. A process-local negative control changed the worker startup egress directory only. Both tool cases failed with a child failure while both plain cases still passed.

All 64 selected intake and 12 launch-record tests, guest build, typecheck, formatting, strict validation and readability, test and unused-code lint passed.

### PR-B review 7 and impact before review 8

Read-only review of 8a90b3873 found the keeper still selected a version when the directory survived loss of the secret. No unrelated findings. Both launch profiles reproduced a present credential in the journal when the named file had been removed. The keeper now checks for a nonempty regular file without reading its contents. The subscription, synthetic and terminal probe paths are unchanged.

Checked the selector before journal publication, the read-only mounts, guest greeting, dispatch gate and absence of an automatic fallback. The fixture holds a usable default and explicitly requests a different version whose file has disappeared. The keeper tests check the journal and mount arguments. The paired tests require the guest to see EOF without a command and the coordinator to have no child record.

The raw test greeting initially omitted the key provider and reported the VM unavailable. Matched the production guest greeting. All 30 lane and 482 dev cases passed, with typecheck, test and tooling lint.

### PR-B review 8 and impact before review 9

Review of 0e3df5797 found that nested JSON escapes could carry a reflected key past the guest checks and that unrelated OpenAI IDs could fill the catalogue frame. Both reproduced in three failing cases. No unrelated findings.

Checked the provider reply, CLI pages and version, admission metadata and tool request before forwarding. All use the same bounded JSON unquoting rule and refuse unresolved quoting. The tool proxy still checks the original body and rejects duplicate members. Tried literal, interior and chained escapes, a chain beyond the decoding bound and benign quoted text. Checked that the guest uses the same visible CLI models as the catalogue reader and returns only matching IDs. The paired fixture includes 1,500 unrelated IDs alongside a usable model and verifies both availability marks.

All 24 selected credential, proxy and thread cases passed, including both providers and launch profiles. The guest build, typecheck, test lint and strict validation passed.

### PR-B review 9

The independent review of 9b386331a found two blockers and no unrelated findings. The guest used the storage limit to judge a Claude key and awaited response cleanup before classifying an HTTP refusal. Both reproduced. The provider check now counts model IDs across pages. The catalogue still applies its own row limits after recording the provider result. A received status determines the outcome even if cancelling the body fails.

Checked the host and guest models readers, Claude token path, version checks and catalogue normalisation. A list of 201 models now holds and rechecks the key, fails catalogue validation and leaves its check accepted. Both providers refuse 401 and 403 responses with an errored body on initial check and recheck. The earlier revision passed the normal fast suite. The focused catalogue run needed the isolated test database for the functional cases.

### PR-B impact before review 10

All 96 selected catalogue and credential cases passed at 68e67b475 with the test database configured. Merged main at abeae536c after its logging changes reached the same entry points. Kept the log bindings and recovery messages, the guest's route and version checks, the worker's provider proxy and the separate management socket. Checked the HTTP error context against response cancellation and the paired method against both reader branches. The catalogue reports recovery only after the named read succeeds.

Traced the keeper offer through guest startup, the paired tool supervisor, the worker socket and provider admission. Checked wrong-method reads, loss of a key, proxy shutdown and a failed guest startup. The two sides still agree on the claim marker and the relay preserves complete records across concurrent launches. The architecture now describes both key and token reads.

### PR-B review 10 and impact before review 11

Review of 6d65a20f4 found four blockers. The merged log path needed registration of the mounted key, an unknown ID could reach global retirement, Claude key public requests omitted the API address check and the probe tests used only subscription turns. No unrelated findings.

Reproduced disclosure in a diagnostic with a prefix adjoining the credential, retirement of an ID from the token store, and the public request reaching an API address in simulated DNS. Registered the command key, mounted key and version-store reads before use. The shared read also fixes #838 for Claude tokens. The log redactor retains registered values for the process lifetime as tracked by #830.

Checked deletion against the key store before retirement. Its checks directory stays until release succeeds. Tried a retry after an interrupted release, missing metadata with the secret still present, a repeated delete and a foreign ID. Checked that the public DNS comparison covers every route without OpenAI API permission. Two lookup assertions now require exactly one refresh of each protected name. The four key recovery cases compare the recorded command byte for byte and exercise the actual removal record after losing the original version on each profile. The probe mounts nothing and keeps the original route.

All 247 selected intake and 108 deployment tests passed. After adding the interrupted metadata removal case, all eight key cases passed again. Typecheck, test and readability lint, Python lint, guest build, formatting and strict validation passed.

### PR-B review 11 and impact before review 12

Review of 109cfcd07 found that a paired disconnect replaced an accepted check with unavailable and that the negative tests covered only one direction of an authentication mismatch. No unrelated findings. Both providers reproduced the status and timestamp change. The guest now distinguishes closing the connection from reaching the provider deadline. Only the latter records a timeout. An HTTP refusal remains authoritative.

Checked cancellation during fetch and body reads, reservation ordering and persisted status. Tested a subscription manifest on a key lane with the correct provider, version and run, and directly at the isolated worker with the matching key case as a control. Neither refusal may run the provider. Folded in main at 5904ce140. CI's closing-reference job found the logging archive repeated the old issue marker for #838. Kept its historical issue link and removed the marker.

### PR-B review 12 and impact before review 13

Review of f6e22d107 found that a checks directory did not prove an earlier retirement. A held key whose metadata disappeared could still be mounted. The new control reproduced deletion while the keeper reported a live run. No unrelated findings.

A directory, record or surviving check identifies the key store that owns the ID. Every removal and retry still asks the keeper to retire it before touching a placed key. Checked the same rule at startup. The sweep collects placed IDs under the store lock and hands them to the guarded removal path after releasing the lock. Unplaced temporary files and subscription login completion keep their prior handling.

Tried both startup and explicit deletion with missing metadata and a busy keeper. The secret survived until retirement was granted. Verified idempotent keeper retirement, replay after a failed release, refusal of an active default and no keeper call for an unknown ID.

### PR-B review 13 and impact before review 14

Review of 4f18bcb9b found two blockers and no unrelated findings. The version record could outlive unsynced secret bytes. A deeply nested Claude models response could also throw during the output check, leaving the previous status in place.

Injected failures at the secret file and directory sync boundaries. Both cases published a version before the fix. The store now uses its durable replacement helper for the secret and syncs the parent of the initial check directory. Checked the order through the staging rename and the record write that syncs the store directory. Failed writes leave no listed version after reopening.

A response with 50,000 nested arrays reproduced the stale status. Provider model reads now use the shared strict JSON reader with the same byte budget so excessive depth fails inside the provider read. A malformed recheck records unavailable and a malformed initial check holds nothing. Checked the shared host, subscription and key callers.

### PR-B review 14 and impact before review 15

Review of 0ed0881bb found one blocker and no unrelated findings. Failing the store directory sync just after the record rename returned unavailable while a reopened store listed an accepted key. Reproduced with a single failed sync on the store inode after the record appeared.

Creation now withdraws the new record, temporary record and secret under the store lock on publication failure and syncs the withdrawal before letting the next list proceed. The check command clears its prepared result. Confirmed a reopened store lists no version and has no secret or check for that ID, then a retry creates exactly one version. Checked that the completed-record crash hook stays after successful publication and that adoption and imports still keep their existing recovery points.

### PR-B review 15 and impact before review 16

Review of f8a722b21 found two blockers and no unrelated findings. A failed store directory sync after removal could not prevent keeper release because the sync was missing. A key that lost its secret still appeared as provider-checked and consumed one of the 32 slots. Both regressions failed before the fixes.

Removal now syncs the store even on a retry with both entries absent. The checks directory identifies the retry until release, then its parent is synced. Exercised a failed removal sync followed by a failed keeper release, reopening between attempts. Checked the shared removal path, interrupted publication, default protection and startup cleanup.

Key listing, status, reads and capacity require a nonempty regular secret file. Tried missing, empty and directory entries at the limit, replacing one missing key and refusing another addition. No default changes or removal follow from missing material. Token capacity and Codex sign-in directory handling stay unchanged.

### PR-B review 16 and impact before review 17

Review of 4dd0ad630 found two blockers. The worker socket appeared before the egress sidecar bound its socket, allowing a tool peer to start too soon. A failed directory sync after a successful recheck left an accepted marker visible over a refusal. Both failed their new regressions before the fixes.

Plain and tool key turns now use the same bounded provider socket check. Tool turns wait for both sockets concurrently. Checked both provider names against the sidecar, which binds before reading the policy on a request. Delaying the bind after worker readiness withheld the peer, and publishing the socket let it start. Subscription and synthetic launch requirements stay unchanged.

A failed result write withdraws its own marker and temporary file and syncs the directory. Each successful writer prunes only results it supersedes so a slower writer cannot discard its own result on the strength of an unconfirmed newer rename. Checked both recheck and catalogue publication against an earlier refusal, then retried successfully.

### PR-B review 17 and impact before review 18

Review of 091273034 found two blockers and no unrelated findings. With no egress socket, plain and tool probes and missing-key greetings all timed out before guest creation. A status read during a catalogue marker sync saw acceptance that the failed publication then withdrew.

The keeper now skips the key sidecar entirely without a selected version. Checked both local paths through guest creation, including the probe removal mount, and retained the delayed-bind test with an actual selected version. Checked journal cleanup and the subscription and synthetic paths.

Management and catalogue take an exclusive filesystem lock on the same checks directory for publication and status. The guest image already provides Python. Its isolated lock helper receives an open descriptor and an empty environment. The parent keeps the lock through sync, withdrawal or pruning, and closing its descriptor releases it. HTTP and sequence reservation remain outside. Paused publication after rename, started a concurrent read through another store instance, then failed the sync. Both that read and the next returned the prior refusal. A retry succeeded.

The unit guard correctly refused the lock helper. Moved the key tests to the functional tier where the real child runs under the placement guard. The keeper fixtures use a fake engine and need no VM.

### PR-B review 18 and impact before review 19

Review of ddbb41ce9 found one blocker and no unrelated findings. Provider output could persist in the writable working directory even with correctly isolated key mounts. The mount comparison failed on the shared plain and tool roots. Related to #447, which covers existing subscription paths.

Key routes now separate their session roots by provider and role. The keeper prepares the same directories the launch specs bind, and resolves reap claims under the tool peer’s journal root. Probes retain the route and role of that journal. Rotation does not change the session root or the Codex thread home. Checked the two providers across rotation, including parent and child bind overlap with subscription, synthetic, other provider, peer and egress containers. Tested the digest-bound receipt after launcher loss on the isolated peer mount. No existing subscription directories are moved.

### PR-B review 19 and impact before review 20

Review of f5a69e97b found no blocker. The agent architecture still described subscription-only offers and omitted the provider mounts. Corrected both descriptions. Compared the offer grammar with the parser and the plain and tool layouts with the keeper specs, including the synthetic route, probe records, missing credentials and key rotation. No runtime change.

### PR-B review 20 and impact before review 21

Review of e8c1bc461 found one blocker and no unrelated findings. The default dispatch smoke still counted four completed journals under the shared root. With isolated mounts only the two synthetic journals are there.

The guest check now requires two completed synthetic journals and one in each provider’s plain key directory before checking launch records. The fixture takes the actual mount sources from the plain launch specs and runs the same shell check over temporary journals. A failed provider journal cannot be replaced by unrelated CLI output containing done or an extra synthetic completion. Checked the host and app image invocation paths and the separate controlled lifecycle branch.

### PR-B review 21 and impact before review 22

Review of 9151a95ec found a test gap and no unrelated findings. A ping to the selected socket did not establish that the provider request passed through the sidecar under the published policy.

The four admitted key cases now send a provider CONNECT from the controlled CLI through the real listener and Python sidecar. The fixture substitutes DNS and the outbound dial with a local socket pair. The plain test calls the keeper’s policy builder. The tool test reads the file published by the paired supervisor. Checked the shared session fixture’s original ping path for the rotation suite. An in-memory control forced the Codex tool policy to the subscription route while keeping the admitted lane unchanged. The turn failed. No file mutation was needed.

### PR-B review 22 and impact before review 23

Review of 9f7f57bd1 identified nested quoting in retained stderr. The reproduction retained key characters separated by backslashes after Unicode-only decoding. The normal quoting decoder did not reconstruct the original key from that transformed output, but retaining those characters is still a disclosure.

Redaction now checks the original quoting before that information is lost. When it reveals a known credential or pattern, replacement uses that mapped view. The recorder regression preserves an ordinary diagnostic and replaces the complete nested key. The controlled provider fixture emits the same form through raw capture, with a stored-record assertion after the guest boundary.

The first capture rerun exposed a formatting regression and then a mixed-block case where an ordinary credential masked a nested one. Kept the existing view for ordinary redaction and checked each known secret against the original quoting. The regression now runs through the guest’s stored capture as well as the recorder. The shared fixture uses a separate nested-output mode.

### PR-B review 23

Review of 3b6cd11e3 found that a literal copy of the same key masked its nested copy. Added the literal copy to both regressions. Selection now uses the quoting view whenever it differs and reveals a secret, without treating another occurrence as evidence that the whole block is safe.

### Main integration before review 24

Merged main through #864. Its subject-based test moves conflicted with the guest raw-output regression. Kept the full regression under the new source-area path and removed the old path. The placement check passes. Reviewed the two updated testing guides and the automatic merges in the session effort and shared-VM policy tests.

### PR-B review 24 and impact before review 25

Review of b5f65821f found two catalogue blockers. A complete-key substring check permitted a key split across model fields. Pagination fields were retained after paging and could exceed the paired frame budget.

Guest output checks now use the existing redactor's credential-fragment check in both raw and unquoted views. Claude pages retain only the fields normalization consumes. The paired catalogue fixture first supplies a large unused cursor with a valid list, then splits a synthetic key across id and display name. The former failed before removing pagination fields. Both cases now pass with the correct outcomes.

### PR-B review 25 and impact before review 26

Review of e54e5cd8b found that diagnostic pattern heuristics rejected valid tool text containing bearer. Guest output now checks only known credential fragments, while raw diagnostic redaction retains its pattern checks. Added the ordinary LTE bearer phrase as a forwarded control beside the reflected-key refusal.

A second finding concerned cleanup after a committed recheck. Pruning failure now leaves the committed result authoritative, with cleanup retried on a later check. Injected unlink failure on an older accepted marker after a refusal was synced and asserted the same refusal from recheck and status.

### PR-B review 26 and impact before review 27

Review of 30d48e9a3 found that the supervisor dropped its validated credential from the tool-worker frame, and the paired credential client accepted a reply naming a different version. The worker now receives the keeper's lane identity at startup and refuses missing or mismatched command credentials before creating a session or starting the provider. The supervisor forwards the binding it validated. A named credential operation discards a reply naming another version as lost, since the guest may already have performed an effect.

The impact and adversarial pass followed the keeper's mount and environment into worker startup, the supervisor's journaled command into the worker frame, and the reply into coordinator reuse. Checked version, run, route, missing binding and wrong method for both methods, with matching controls; checked same-provider wrong-version recheck, status and delete answers for both providers. Existing terminal outcomes and raw-output trailers use explicit fixture bindings. The first functional run exposed a misplaced fixture parameter; corrected it and reran the affected files. No mutation is retained.

### PR-B review 27 and impact before review 28

Review of 3f7f953b4 found a startup regression in the new worker guard: the keeper waits for its socket before launching the supervisor, including for probes and missing-credential greetings. Rejecting those lanes at worker startup prevented the supervisor from greeting or reading its journal. The worker now opens the control socket on those lanes but refuses to execute any turn without a mounted version.

The new seam regression feeds the keeper's actual worker environment into the production worker startup. Before the fix, all eight probe/missing cases failed with invalid_lane and the four ordinary selected-version controls passed. The impact pass checked keeper socket readiness, supervisor greeting/probe handling, absent sidecar behavior, worker admission before session creation and cleanup. No credential is manufactured or silently selected; null-version workers cannot execute. The missing-credential and recovery lane scenarios still cover the supervisor's final handling.

### PR-B review 28 and impact before review 29

Review of 61e952359 found that matching a reply's provider and version did not bind its kind or operation: a sign-in deletion reply could acknowledge a key deletion. The paired client now checks key-kind and action-specific outcomes as well as version, while preserving service-level busy/unavailable and uncertainty after dispatch. Regressions send wrong-kind and wrong-operation replies for every key command and both providers, alongside service-failure and matching controls.

Management and subscription CONNECTs also shared the provider DNS pool. Management now owns a separate bounded pool, leaving all four subscription slots available. The concurrency regression holds one management lookup and three subscription lookups while a fourth subscription destination resolves successfully. It uses the production handler and synthetic DNS/dial seams. The impact pass checks resolver lifetime, refusal/cancellation slot release, production listener routing, command decoders and their channel callers; no persisted state changes.

### PR-B review 29 and impact before review 30

Review of c6ae8a81c found that a credential split into model names shorter than the redactor's fragment threshold crossed the paired catalogue boundary. The regression reproduced the leak with nine-character chunks. Guest output now checks string values joined in wire order and by field across records, in addition to the wire/quoted forms, so punctuation and unrelated model IDs do not hide those pieces. The paired test covers nine-character and single-character chunks beside the ordinary catalogue controls.

The impact pass checks all callers: catalogue pages, session metadata and MCP replies. The walk is iterative and creates linear-size views; the existing known-credential matcher still controls refusal. No new stored state or network authority is introduced.

Open item: #869 tracks the pre-existing Claude subscription catalogue token-reflection defect, High priority and Backlog. It predates this PR on main and is outside the agreed API-key task 3 scope; the owning reader has its TODO. It is not fixed by this PR.

### PR-B review 30 and impact before review 31

Review of 1c25acb13 found two Codex catalogue boundary defects. RPC error diagnostics could reach guest logs with key fragments, and unused CLI descriptions could overflow the paired frame despite a valid, small normalized list. Both reproduced through the real credential process and paired catalogue socket with the fixture CLI.

API-key CLI failures now retain a fixed code and operation marker without arbitrary CLI text, causes or context; unconfirmed reap remains an unconfirmed reap with no borrowed diagnostic content. Successful Codex lists are normalized and projected to the fields the receiver consumes before the output guard and paired-frame check. The regression compares model/effort/default/availability data with the ordinary control after adding a 70 KB unused description, and checks the emitted guest log after a fragmented-key RPC error.

The impact pass checks the shared CLI reader's host/subscription callers, key-only error sanitization, cleanup and reap semantics, catalogue normalization and availability marks, and unchanged fixture defaults. No key reaches a host environment and no diagnostic text is retained to explain a key-based CLI failure.

### PR-B review 31 and impact before review 32

Review of 95eb86bf9 found that replacement decoding let malformed UTF-8 count as a successful provider check, and Claude effort-level descriptions survived projection into the paired frame. Both key providers reproduced the invalid-byte acceptance through the actual HTTP reader. The paired Claude read reproduced the oversized unused effort description failure.

The bounded HTTP reader now uses fatal UTF-8 decoding before strict JSON parsing, preserving BOM handling. The HTTP regressions cover invalid lead bytes, truncated sequences, overlong encoding and surrogate encoding, with the ordinary successful check afterwards. Claude effort projection keeps supported level names and flags, drops unused level metadata and unsupported levels, and preserves malformed level shapes for the normalizer to reject. The large-description reply must produce the same catalogue as the ordinary control.

The impact pass checks both models endpoints and host/guest callers of the shared body reader, byte limits and cancellation, Claude subscription and key projection callers, and normalizer semantics. No migration or new stored state is involved.

### PR-B review 32 and impact before review 33

Review of 0fc7a6db0 found three paired-boundary failures, all reproduced with disposable fixtures: ordinary rows interrupted the joined key-fragment views; deletion during an HTTP catalogue read became unavailable; malformed Claude capabilities were dropped before validation.

Guest output now detects a key formed by ordered whole string values while skipping unrelated metadata, keeping a bounded set of matched key-prefix positions. Existing literal/quoted/column views remain. The paired regression intersperses ordinary rows among nine-character and single-character fragments. Malformed capability arrays/scalars now reach the normalizer and are refused.

A named-key read now verifies the credential remains present after work or a failed publication. A concurrent delete gives signed_out for catalogue reads and missing for recheck status, without recreating the removed check directory. The paired Codex test deletes through the real command endpoint while HTTP is held; the seeded ordering test now asserts the exact missing-credential outcomes instead of accepting any rejection. The impact pass follows deletion/publication order, cancellation and HTTP failures, all output-guard callers, and malformed capability propagation.

### PR-B review 33 and impact before review 34

Review of 86479b840 found deletion could occur after the HTTP phase while the Codex CLI list was pending. The paired regression holds model/list in the real fixture child, deletes through the credential command, then releases the reply; it returned success before the fix. The reader now checks existence after CLI success and ordinary CLI failure. Unconfirmed reap retains its owning cleanup outcome. The regressions cover successful and failed CLI replies after deletion.

The other finding proposes reconstructing short substrings embedded within ordinary valid model names. The existing guard covers literal and quoted known values, the redactor's contiguous-fragment threshold, joined field/column values and ordered whole-value fragments. It is not proof against arbitrary encoding by a malicious provider or CLI that already receives the key. Treating arbitrary characters separated by arbitrary text as disclosure would also reject ordinary metadata that happens to contain that subsequence. We retain the bounded checks and do not claim general covert-channel prevention. This is a review-scope assessment for independent review, not a claim that every possible encoding is filtered; mounts, route isolation, diagnostic suppression and actual secret serialization remain blocking requirements.

The impact pass follows key existence through both HTTP and CLI awaits, error classification and unconfirmed child reaping, paired retry behavior, fixture gate defaults and all fixture callers. The optional method-specific fixture gate leaves existing callers unchanged. No migration or new persisted application state is involved.

### PR-B review 34 and impact before review 35

Review of 4c3322b92 accepted the bounded-filtering assessment but found the shared Claude projection newly copied malformed capabilities into subscription replies. The paired regression reproduced a literal synthetic token in the raw reply. Subscription reads now run the same catalogue normalizer in the guest before framing. Capability, effort and effort-level scalars are refused with only malformed; valid subscription lists still pass. This fixes the newly introduced projection regression; pre-existing reflection through valid subscription metadata remains #869.

The impact pass follows shared trimming into both key and subscription readers and their paired response framing. The normalizer is reused rather than duplicating field rules; missing/null capabilities and ordinary supported effort levels keep their established meaning. The adversarial pass supplies the token at each malformed nesting level and checks the actual bridge answer, not a later host normalization error.

### PR-C work in progress

The legacy command path bounded the guest wait but not all pool, lock and receipt work (#475). The new tests cover blocked receipt inserts and late checkouts on either side of a guest answer. The page path keeps the scope lock before the credential lock. The public marker still refuses credential edits during the staged rollout. Transaction tests exercise the internal path including replay after a retired version has been deleted.

Dispatch selects the version at lane acquisition. The sealed input still owns provider, authentication and model. An explicit removal must never select the guest default.

Open decision for cleanup: a database lock cannot identify a version owned by a different database using the same guest. Confirm the pairing boundary before enabling deletion of unrecognised versions.

### PR-C dispatch, status and cleanup

The coordinator resolves the selected credential after admission to the startup gate. A removed credential now waits for login before any lane request. A missing mount keeps the same pre-command failure as PR-A2. The slot transaction records the mounted identity per attempt and turn to match the failure's turn number, including after a rotation. Readiness compares each fact against a snapshot taken after the guest reads. The historical card line remains subscription-only.

The worker assigns request order before sending, reserving a range per worker start. Generation orders observations inside one epoch. A new epoch uses request order. Host workers report two presence booleans on the signed status channel. PR-C retains the previous Check again shapes for the current page, resolving PM-7. The PR-D switch removes them.

Cleanup lists without the credential lock and rechecks selections, expiry and retirement under it. A missing version still receives the idempotent delete, even on a retry after a lost answer. The separate decision on versions whose ownership is unknown remains open.

### PR-C status, checks and reconnects

The agreed review covers tasks 4–6. Reproducible failures, credential exposure or incorrect selection, unsafe cleanup, partial saves or incorrect replay, existing client regressions, wrong readiness and absent required tests block release.

The optional credentials query keeps the original status response for existing clients. The page can request version IDs and the last check of each API key. A replacement during a status read discards the earlier answer. The signed-in and disconnected Codex command replies now carry the observed default. Claude token checks need their own recorded result because the ordinary token status only reports presence. Readiness uses the latest completed explicit check for the selected ID.

A reconnect after the rate limit but during a long cleanup pass used to be lost. It now queues one follow-up. The worker cancels outstanding cleanup commands on shutdown so that waiting for a guest cannot hold up the bridge shutdown.

### PR-C multi-database ownership (2026-12-15)

On 2026-12-15 Mitch approved multiple intake databases sharing one agent VM, with clean-up restricted to the owning database (superseding the open decision above). No database may delete unknown versions based only on age, nor delete a shared imported/legacy default.

Design updates folded into `design.md`, `specs/shared-vm-execution/spec.md`, `tasks.md` and `proposal.md`:

- Migration `0077` adds immutable singleton `agent_credential_owner(owner_id uuid)` (regenerated on isolated test-database clones, matching `media_store_identity`).
- Check (`claude` token, `claude`/`codex` key) and Codex hold (`start_sign_in_hold`, `poll_sign_in_hold`, `cancel_sign_in_hold`) commands carry `owner_id`. The guest persists `owner_id` on `<version_id>.json`, across `complete_login` intent/crash recovery and `completed` login entries, and in `checks/<version_id>/owner` for API-key delete retries. Imported, legacy and pre-ownership versions have `owner_id: null`.
- `list` reports each version's `owner_id`. `delete` replaces `in_use_row_exists` with `owner_id`. The guest refuses `is_default` and `not_owned` (including `null` and foreign UUIDs), revalidating under the store lock.
- Server clean-up deletes only its own `agent_credential_hold` rows and listed versions with `owner_id === thisDb` past 1 hour (lost check/sign-in replies), without inserting rows for listed versions. `retireCredential` only retires previously `selected` rows and never synthesises an `imported` retirement row for a shared default.
- Reconciled `#475`: PR-C closes `#475` (task 4.5) because PR-C already bounds pool, lock and receipt writes on both the new and legacy credential command paths and removes that issue's TODO marker.

### PR-C pre-review impact and adversarial pass (2026-12-15)

Merged `origin/main` through `d59eb6fbe` (`#870` clock rule, `#897` `slots.ts` -> `slots.service.ts` rename). Wired injected `Clock` through `credential-receipt.service.ts`, `credential-cleanup.service.ts`, `credential-holds.service.ts`, `provider-check.service.ts`, `credential-commands.ts`, `routes.ts`, `main.ts` and `session-worker-main.ts`.

**Impact check:** traced all readers and callers of `agent_credential_owner`, `owner_id` across guest command decoders/runners/stores (`credential-command.ts`, `credential-versions.ts`, `api-key.ts`, `codex-login.ts`, `credential-intent.ts`), server hold/cleanup/page/status/readiness/catalogue services, `grants.ts`, `table-ownership.json` and the isolated test-DB cloner (`tests/support/database.ts`). Verified `retireCredential` only retires previously selected database-owned rows and never synthesises an `imported` row for a shared default.

**Adversarial pass:** tested two isolated databases sharing both a simulated guest and a real `VersionStore` guest: active foreign versions >1h survive cleanup; owned lost check replies survive <1h and are reclaimed only by the owning database >1h; unowned/imported/shared default versions survive even after one database moves off the default; guest `delete` refuses `is_default` and `not_owned` before `keeper.retire`; interrupted API-key delete retries verify ownership via `checks/<id>/owner` while refusing a foreign owner; Codex pending, completed and crash-recovered logins isolate `owner_id`; saves racing cleanup `list`, 10m retirement grace with keeper `in_use`, and guest resets settling `deleting` rows all hold. Verified 2,000 randomized seeds on `credential-sequence.test.ts` (including shared default, foreign active version, and owned lost-check orphans), 1,275 intake unit/policy tests, 407 contracts tests, targeted PG/functional tests, typecheck, readability/clock lint, test placement, contracts:check and data-ownership check.

### PR-C review 1 (55ef08332) and impact before review 2 (2026-12-15)

Independent read-only review of `55ef08332` returned `CHANGES_REQUESTED` with 3 Important findings, 1 Minor finding, and 1 Nitpick:

| # | Severity  | Finding                                                                                                                                                                                                                      | Resolution                                                                                                                                                                                                                                                                                                                         |
| - | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important | Stale `agent_vm_model_catalog.reading_since` was not cleared on worker startup (`versionPass()` did not call `clearStaleReads`), leaving `state: 'reading'` stuck and blocking `pruneVersionRows` and `removeOldTombstones`. | Added `clearStaleVersionReads(pool)` in `vm-catalog.repository.ts`, called in `model-catalog/worker.ts` before `versionPass()`.                                                                                                                                                                                                    |
| 2 | Important | `projectVersion` (`vm-catalog.service.ts`) did not emit `failure: 'signed_out'` + `attemptedAt` when the selected version (or observed default) is `null`.                                                                   | Added optional `at?: Date` to `CredentialResolution` (`credential-holds.repository.ts`) populated from `in_use.updated_at` / `default.observed_at`, and emitted `failure: 'signed_out'` + `attemptedAt` when `versionId === null`.                                                                                                 |
| 3 | Important | `credential-commands.ts` (still on `clock-rule.json` `legacy`) used `systemClock` in `commandLocks` and global `performance.now()` in `commandDeadline`/`budgetLeft`, mixing clocks with `context.clock`.                    | Passed `clock: Pick<Clock, 'now'>` into `commandLocks`, `commandDeadline`, and `budgetLeft`, updated all callers (`credential-routes.ts`, `credential-holds.service.ts`, `provider-check.service.ts`, `main.ts`, and tests), and removed `src/agents/credential-commands.ts` from `intake-server/clock-rule.json`'s `legacy` list. |
| 4 | Minor     | `vm-catalog.service.ts` used positional `Parameters<typeof settleVersionRead>[2]`.                                                                                                                                           | Exported `VersionReadResult` from `vm-catalog.repository.ts` and used it directly.                                                                                                                                                                                                                                                 |
| 5 | Nitpick   | `codex-login.ts` returns `'deleted'` early when `!info.present` without calling `keeper.release`.                                                                                                                            | Left as-is: consistent with `deleteKey` not sending unknown IDs to keeper, and a missing version has no active keeper state.                                                                                                                                                                                                       |

**Impact check:** searched all callers of `commandLocks`, `commandDeadline`, `budgetLeft`, `resolveCredentialForScope`, `clearStaleVersionReads`, and `projectVersion`. All production and test callers now pass the injected clock consistently; `clock-legacy.test.cjs` confirms the legacy shrink is valid. Verified `clearStaleVersionReads` clears only `reading_since` on `agent_vm_model_catalog` for the worker's `vm_host` before the first `versionPass()`, preserving cached `models_json`, `last_error`, and `tombstone_at`. Verified `projectVersion` preserves existing list rows when a selected version is present and only projects `signed_out` with `attemptedAt` when `versionId === null`.

**Adversarial pass:** added targeted PG regression in `vm-catalog.integration.test.ts` that seeds a stale `reading_since` on a version row before starting the worker (confirming startup clears it without waiting for a read) and sets an explicit `none` / `null` selection (confirming `projectVersion` returns `state: 'empty'`, `failure: 'signed_out'`, and `attemptedAt` matching the removal timestamp). Checked `budgetLeft` and `commandLocks` with a fake/injected clock so `commandDeadline`, lock timeouts, `budgetLeft`, and `credentialReceipt` all share one monotonic clock source. Verified formatting, typecheck, readability/clock lint, test placement, contracts:check, data-ownership, `clock-legacy.test.cjs`, `pnpm test:intake` (1,275 intake + contracts/test-kit/media-decoder), 2,000-seed `credential-sequence.test.ts`, and 30 targeted PG tests across `vm-catalog`, `credential-commands`, `credential-routes`, and `credential-cleanup`.

### PR-C review 2 (b162b83a2) and the merge of `origin/main` (2026-12-15)

Independent read-only review of `b162b83a2` returned `CLEAN`, with one nitpick: the round 1 table named `clearStaleVersionReads(pool, vmHost)`, and the function takes only the pool. The table is corrected.

`origin/main` then moved ten commits, to `eca4ab329`: the services and repositories split and its enforcement (#894, #905), the process-wide clock (#895, #903), the processing folders (#907, #912) and four plan or test changes. Ten files conflicted. Each resolution keeps PR-C's behaviour on main's file names and repository functions; the credential-command advisory lock now calls `tryLockCredentialCommand` and `unlockCredentialCommand` inside the same deadline as before.

Main's new rules also applied to PR-C code that merged without a conflict:

| Rule                                                        | What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Renamed modules                                             | Eleven PR-C files imported modules by their earlier names (`settings.ts`, `credential-commands.ts`, `provider-status.ts`, `sign-in-failures.ts`, `model-catalog/store.ts`, `worker.ts`, `api.ts`). They import the `*.service.ts` files. The plan's file references follow.                                                                                                                                                                                                                                    |
| A repository writes only parameters or named storage shapes | The services pass every hold state (`held`, `released`, `adopted`, `retired`, `deleting`, `deleted`). `claimDeletions` takes the mark for a row still held and keeps every other row's own (`CASE` on the row's state). `observeDefault` keeps the higher request order with a `CASE` between the row's value and the inserted one. `agent_token_check.singleton` gets `DEFAULT true` in migration `0077`, as `history_identity` has, and the insert no longer writes it. `markReleased` is `releaseLiveHold`. |
| Read the process-wide `clock`; add no clock parameter       | Round 1 had threaded an injected `Clock` through the credential commands, holds, receipt and clean-up services and the agents routes, under the rule of that day. They now import `clock`. `CredentialCommandContext` has no `clock`, `registerAgents` takes no clock, and `credential-commands.service.ts` stays off `clock-rule.json`'s `legacy` list.                                                                                                                                                       |

Migration `0077` is new in this PR and has been applied only to disposable test databases, so adding the default changes no applied migration.

**Impact check.** Search used: `commandLocks(`, `commandDeadline(`, `budgetLeft(`, `beforeCredentialDeadline(`, `credentialReceipt(`, `scheduleCleanup(`, `requestCleanup(`, `registerAgents(`, `insertHold(`, `markReleased(`, `adoptHold(`, `retireCredential(`, `claimDeletions(`, `finishDeletion(` and `recordTokenCheck(` across `intake-server/src` and `intake-server/tests`. Every caller is updated: `main.ts`, `session-worker-main.ts`, `routes.ts`, `credential-routes.ts`, `provider-check.service.ts`, `credential-holds.service.ts`, `agent-page.service.ts`, `credential-cleanup.service.ts` and their tests.

- **Readers.** `registerAgents` used to skip the clean-up request and the credential routes when no clock was passed. The web entry point always passed one, so production is unchanged; a test that registers the routes on a VM profile now needs a clock installed, and the credential tests install one.
- **Siblings.** The four other statements in PR-C's repositories that bound a state inside the repository (`released`, `adopted`, `retired`, `deleting`) follow the same rule as the two the check reported, although the check cannot see a bound array.
- **Order.** The clock install import stays the first import of `session-worker-main.ts`. No read moved within its function.
- **State.** No stored field's meaning, setter, clearer or reader changed. The three rewritten statements write the same values as before for every row.

**Adversarial pass.** Tried each rewritten statement against the cases its old form handled. `claimDeletions`: a held row is marked expired, a released, retired or deleting row keeps its mark, and an adopted row is still not claimed, since the `CASE` reads the row's state before the update. `observeDefault`: a reply with a newer generation and an older request order still stores the version and keeps the higher order. `recordTokenCheck`: the first insert takes the default key and a later one still conflicts on it. Tried the clock conversion against a test that mocks only `Date`: the clean-up scheduler test installs a clock whose monotonic reading follows the mocked `Date`, as it passed one before. Found nothing further.

**Stale test found by the targeted runs.** `agent-settings.integration.test.ts` still compared `credentialResolutions` rows without the `at` column that round 1's second fix added, so its late-default test failed at `b162b83a2` too; round 2's targeted runs had not included that file. The test now checks `at` is a timestamp and compares the rest. In the fast suite two `raw-output` tests failed once under machine load and passed on a re-run, as #777 records.

### PR-C review 3 (a2dbe5085) and impact before review 4 (2026-12-15)

Independent read-only review of `a2dbe5085` returned `CHANGES_REQUESTED` with four Important findings, all in PR-C's own code, and one out-of-scope Minor.

| # | Severity            | Finding                                                                                                                                                                                      | Resolution                                                                                                                                                                                                                                                                                                                                    |
| - | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important           | A refresh on a VM profile with no version known writes a scope-level request. The versioned worker reads only version rows, so the request stayed and the list showed `reading` without end. | The versioned worker clears the scope's refresh requests each pass (`clearScopeRequests`) and the scope's unfinished reads at startup. The request path is unchanged: `main`'s functional tests still run the scope-level worker under a VM profile until task 9 removes that path, so the API cannot refuse the request. Decision 6 says so. |
| 2 | Important           | `observeDefault` still worked out the request-order mark in the repository; the `CASE` was `greatest` respelled.                                                                             | `credential-default.service.ts` decides under a row lock: insert when the kind has no row, else lock the row, compare, and replace with the higher order. The repository holds three plain statements.                                                                                                                                        |
| 3 | Important           | The repository's `settleVersionRead` decided that `not_listed` clears the list and other failures keep it.                                                                                   | The service's `settleVersionRead` chooses between `storeVersionList` (a list, or the provider listing none) and `storeVersionFailure` (attempt fields only). Both keep the `read_seq` fence.                                                                                                                                                  |
| 4 | Important           | The versioned pass and `readVersion` read time from the worker's `now` callback, and the signed-out status used `new Date()`.                                                                | They read `clock.wallNow()`. `readVersion` takes no clock argument.                                                                                                                                                                                                                                                                           |
| 5 | Minor, out of scope | `shared-vm/api-key.ts` computes a version's age with `Date.now()`.                                                                                                                           | Already on `main` (`eca4ab329`, line 307) in a module the clock work has not converted; left for that conversion.                                                                                                                                                                                                                             |

Findings 2 and 3 are the class the merge's own written-values pass was meant to close. That pass relied on the ownership check plus a search for bound state literals; it did not read each statement for a decision made in SQL.

**Impact check.** Searches used, over the lines PR-C adds to production code against `main`: `new Date()`, `Date.now(`, `performance.now(`, a `now` callback or `Clock` parameter; and in PR-C's four repositories `CASE`, `greatest`, `least(`, `coalesce`, `||` and arithmetic on a column; and SQL keywords in PR-C's new services.

- **Clock siblings.** Two matches, `shared-vm/api-key.ts` and `coordinator.ts`'s `bridgeStatus(status, Date.now())`; both lines are on `main` and only re-indented here.
- **Repository siblings.** Two matches remain: `claimDeletions`' `CASE`, which applies the service's mark to a still-held row and otherwise keeps the row's own (the reviewer judged it a valid preservation shape), and `read_seq+1`, a counter. No SQL in a PR-C service.
- **Readers.** `observeDefault` callers (`session-worker-main.ts` and three test files) import the service. `settleVersionRead`'s callers are `readVersion` and one test. `readVersion`'s only caller is the versioned pass.
- **Order and state.** The observed default is still set by each guest answer and never cleared; the acceptance rule is the same, now evaluated on a locked row instead of inside one statement. A scope row's `refresh_requested_at` gains one clearer, the versioned worker's pass; its `reading_since` gains the same worker's startup. Neither is set by that worker.

**Adversarial pass.** Observed default: two first observations of a kind at once (one inserts, the other waits on the conflict, then locks and compares); a late reply with an older generation in the same epoch (dropped, mark unchanged, as before); a newer generation with an older request order (taken, higher order kept); a new epoch with an older order (dropped). Settlement: a late failure after a newer read began (the `read_seq` fence drops it in both statements); `not_listed` after a stored list (cleared); a timeout after a stored list (kept). Scope requests: a first attempt at fixing finding 1 in the API, by never serving a scope row on a VM profile, failed nineteen of `main`'s functional tests and was withdrawn; the worker-side fix leaves them passing. A refresh while the worker is stopped shows `reading` until the worker next runs, as a scope request always has. Found nothing further.

### PR-C review 4 (e8b0b790c) and impact before review 5 (2026-12-15)

Independent read-only review of `e8b0b790c` confirmed round 3's fixes 2 to 4 and returned `CHANGES_REQUESTED` with four Important findings.

| # | Severity  | Finding                                                                                                                                                                           | Resolution                                                                                                                                                                                                                                                                                  |
| - | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important | Round 3's fix cleared a scope request without asking the guest, so an outdated guest was never recorded as such (shared-VM scenario "A guest catalogue from before this change"). | The versioned worker answers a scope request with default discovery (`discoverDefaults`): the guest's `list` answer records the observed default; a failure is stored on the scope's row with its code. `clearScopeRequests` is gone.                                                       |
| 2 | Important | An invalidating refresh from today's dialogs read the old version again and left its list unmarked when the guest's answer to the change was lost.                                | With a version known, an invalidating refresh also writes the scope request, so the worker asks the guest for its default at once, and the receipt says the list is stale. The window while the VM is unreachable is recorded under "Risks and open decisions"; task 9 removes the dialogs. |
| 3 | Important | A restore copied `agent_credential_owner`, so a restored copy sharing its source's VM could delete versions the source created after the archive.                                 | The restore gives the database a new owner ID in the transaction that replaces the history identity. The limit this leaves (a replacing restore keeps versions it can no longer delete) is recorded under "Risks and open decisions".                                                       |
| 4 | Important | A Codex delete retry that found the version's files gone answered `deleted` without the keeper's release, leaving the retirement journaled. Round 1 had left this as a nitpick.   | The absent case retires and releases in the keeper before answering, as the Claude delete does.                                                                                                                                                                                             |

**Impact check.** Searches used: `deleteVersion(` and `keeper.release(` across `shared-vm/` for the delete paths; `refresh_requested_at` writers and readers; `agent_credential_owner` across `src`, `tests` and `migrations`; `replaceHistoryIdentity(` for other places a database takes a new identity.

- **Siblings.** The Claude token and API-key deletes already reach `keeper.release` for an absent version (`credential-command.ts` `deleteVersion`). Restore is the only caller of `replaceHistoryIdentity`; test clones already renew the owner ID (`tests/support/database.ts`).
- **Readers.** A scope row can now carry a discovery failure while the worker is versioned. `readModelCatalog` prefers a version row, so the scope row shows only for a kind with no observation, which is the outdated or unreachable case it describes.
- **Order.** Discovery runs before the versioned pass in the same round, so a default it records is read in that round.
- **State.** Scope row `reading_since` is now set by discovery (`beginCatalogRead`) and cleared by its success, its failure, or the next worker start. `refresh_requested_at` is cleared by `beginCatalogRead`, as in the scope-level worker. `agent_credential_owner.owner_id` gains one setter, the restore.

**Adversarial pass.** Discovery: a guest that is outdated, then updated (failure shown, then the list); a refresh made during a discovery (cleared with it; the discovery had just run); the worker stopping mid-discovery (the row's `reading_since` is cleared at the next start). Invalidation: the worker's read of the old version failing while the default moves (the earlier list is marked stale); the synthetic profile, whose scope-level worker serves the added request as before. Restore: the immutability trigger is disabled and enabled inside the restore's transaction, and the functional restore test passes as the restoring role. Codex delete: a retry for an absent version a run still holds answers `in_use`. Found the two limits recorded above and nothing further.

### Second merge of `origin/main` (2026-12-15)

`origin/main` moved to `eac5b4782`: the shared-VM files are grouped into `credentials/`, `turns/` and `evidence/` (#914), and the services and repositories change is archived (#916). Four files conflicted, each on an import or a file name: `coordinator.ts`, `shared-vm-credential-command.functional.test.ts`, `tests/support/vm-lanes.ts` and the agents `ARCHITECTURE.md`. Eight PR-C files that merged cleanly still imported `shared-vm/credential-command.ts` or `shared-vm/credential-versions.ts`; they import from `shared-vm/credentials/`. The plan's file references follow. No behaviour changed.

### PR-C review 5 (8622e8ea0) and impact before review 6 (2026-12-15)

Independent read-only review of `8622e8ea0` confirmed round 4's restore and Codex delete fixes and returned `CHANGES_REQUESTED` with three Important findings.

| # | Severity  | Finding                                                                                                                                                                                             | Resolution                                                                                                                                                                                                                                                  |
| - | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important | A VM turn put back unsent by the send gate kept its `agent_attempt_credential` row. The retry uses the same turn number, so its insert failed on the primary key before dispatch.                   | `requeueUnstartedTurn` deletes that turn's row in the transaction that rewinds the turn count (`forgetCredentialTurn`); the session role may delete from the table. The send-gate test mounts a version on each claim and checks the retry records its own. |
| 2 | Important | Default discovery cleared a request made after it started, could overlap with a second round, and treated a guest busy with a credential command as a failed read.                                  | See the rule below.                                                                                                                                                                                                                                         |
| 3 | Important | PR-C changed the credential command's message shapes (an owner ID in requests, the default in answers) under the greeting `bench-credential-command/2`, which a guest built before PR-C also sends. | The greeting is `/3`. `/1` and `/2` are both refused as outdated at the connection, before any command is sent.                                                                                                                                             |

**Not converging on one class.** Rounds 3, 4 and 5 each found a case in how the versioned worker treats a scope-level refresh request: left standing, then cleared without asking the guest, then cleared without a fence. The cases share one rule, which the scope-level worker already follows: **a round answers only the request it started from, and one runs at a time**. Discovery now follows that rule through the same `refresh_seq` fence (`endCatalogDiscovery`, and `recordCatalogFailure` as before), a single in-flight discovery per worker, and a deferred request when the guest answers busy. The rule is tested directly: a refresh and a second round arriving during a discovery, and a busy guest, each leave the request to be asked again.

**Impact check.** Searches used: `agent_attempt_credential` writers and readers; `updateTurnCount(` for other places a turn number is rewound; `COMMAND_PROTOCOL` and the greeting string across the repository; `refresh_requested_at` and `reading_since` writers.

- **Siblings.** `requeueUnstartedTurn` is the only caller that lowers a turn count; the startup-timeout put-back keeps the turn counted and so keeps its row. The status and catalogue greetings already changed with their shapes in PR-A and PR-B.
- **Readers.** Readiness reads the latest credential turn per version; a put-back turn no longer appears there as mounted. The API-to-worker channel's label `bench-credential-command/1` is a key-derivation label, not this greeting, and is unchanged.
- **State.** `agent_attempt_credential` gains a clearer (the put-back). Scope row `reading_since` is cleared by each of discovery's three endings; `refresh_requested_at` only by the ending that answers the request the discovery started from.

**Adversarial pass.** Put-back: a turn put back twice in a row (each rewind deletes the row the claim before it wrote); a put-back of a turn that mounted nothing (the delete matches no row). Discovery: a request during a discovery; two rounds at once; a busy guest; the worker stopping while a second round waits its turn (it runs and returns on the stop signal). Greeting: a `/1` or `/2` guest connecting to this worker is refused and reads as outdated (the functional test sends both greetings). The other direction, a new guest with a worker from before PR-C, was not tried. Found nothing further.

### PR-C review 6 (c75483621) and impact before review 7 (2026-12-15)

Independent read-only review of `c75483621` confirmed round 5's three fixes and returned `CHANGES_REQUESTED` with four Important findings and one out-of-scope Minor.

| # | Severity            | Finding                                                                                                                                                                 | Resolution                                                                                                                                                                              |
| - | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important           | Today's Codex dialog, whose first poll names no login, could read a held sign-in's device code and then cancel it, from this database or another.                       | A pending sign-in answers only its own flow: hold actions from the owning database reach a held sign-in, and today's `status` and `cancel` reach only a sign-in today's dialog started. |
| 2 | Important           | Once a default was observed, the catalogue's answer came from the version projection alone and hid a discovery that was outstanding or had failed.                      | `withDiscovery` (below). A successful discovery clears the scope row's failure.                                                                                                         |
| 3 | Important           | Each round that arrived during a discovery queued its own scan; `idle()` and `close()` did not wait for discovery, and a queued scan could start after the stop signal. | One discovery runs and rounds that arrive meanwhile share one follow-up. Discovery checks the stop signal before it starts and is part of `idle()` and the bounded `close()`.           |
| 4 | Important           | The API chose the versioned store by the catalogue route, which the synthetic guest profile shares, while its worker reads by scope.                                    | The API uses `vmAgentProfile`, the worker's own test.                                                                                                                                   |
| 5 | Minor, out of scope | The outdated-greeting test took its greetings from the production list.                                                                                                 | It names both greetings literally. Fresh coordinator state per greeting is not added.                                                                                                   |

**The scope-request class, fourth round.** Findings 2 and 3 are in the same area as one finding in each of rounds 3 to 5. Round 5's rule covered when a request is answered; it did not cover what the catalogue shows meanwhile, or how many discoveries wait. The rule is now stated whole and tested directly in `vm-catalog.integration.test.ts`:

- On a VM agent profile the scope's row carries only default discovery, its request and its outcome. The version rows carry lists and their reads.
- One discovery runs at a time, with at most one follow-up, and none starts after the stop signal.
- A discovery answers only the request it started from. A busy guest answers nothing.
- The catalogue shows a discovery that is outstanding as a read in progress, and a stored list as unconfirmed while one is outstanding. It shows a failed discovery when that is later than the version's own attempt.

If a further round finds this class again, the alternative is to move discovery's request and outcome onto the observed-default row and stop using scope rows on VM profiles, which means rewriting `main`'s scope-level worker tests that run under a VM profile.

**Impact check.** Searches used: `catalogRoute(` and `vmAgentProfile(` across `model-catalog/` and `session-worker-main.ts`; `performPending` callers and `promote` readers in `codex-login.ts`; `discovering`, `running` and `polling` in the worker.

- **Siblings.** `catalogRoute` still decides the view's `read_in` and the readers, where the synthetic profile's guest route is right. `requestForVersion` in the worker already branches on `options.versioned`.
- **Readers.** `performPending` is reached by every action while a sign-in is pending; the catalogue read and status checks read `pending?.promote` and are unchanged.
- **State.** The scope row's `failure` gains a clearer, a successful discovery. No field is added.

**Adversarial pass.** Codex: today's `status` with and without the login ID, and `cancel`, against a held sign-in (refused, no device code); hold actions against a sign-in today's dialog started (refused); an expired sign-in of either flow (ended by any action, as before). Projection: an outstanding discovery over a signed-out default, over a version with a list, and a failure older than the version's attempt (not shown). Scheduling: a burst of five rounds during one discovery (two discoveries in all); closing during a discovery with another round waiting (no second discovery). Profile: a synthetic-profile refresh with a default observed writes the scope row only. Found nothing further.

### Third merge of `origin/main` (2026-12-15)

`origin/main` moved to `42f72d969`: logging and the server modules read the process-wide clock (#919), and a docs change (#922). Three files conflicted, each on an import line or the architecture's Time paragraph: `model-catalog/worker.service.ts`, `shared-vm/coordinator.ts` and `intake-server/ARCHITECTURE.md`. Two test files had gained the same clock install from both sides. No behaviour changed.

In the fast suite after this merge one test in `src/live/projection-gate.service.test.ts` failed on an elapsed-time bound while the machine was loaded, and passed three times alone. It is not PR-C's code; it is recorded as #926, and both assertions of that bound are marked. The merge commit's message says it adds the mark; the mark is in the commit after it.

### PR-C review 7 (501d59341) and impact before review 8 (2026-12-15)

Independent read-only review of `501d59341` confirmed round 6's fixes 1 and 4 and returned `CHANGES_REQUESTED` with one Important finding in two parts, and one out-of-scope Minor.

| #  | Severity            | Finding                                                                                                                                                                                                                                                         | Resolution                                                                                                                                                                                                                                                             |
| -- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1a | Important           | An invalidating refresh asked for both a discovery and a list read of the version known before. If the discovery failed, its request was answered and the list read of the earlier version could clear the mark; Try again then read the earlier version again. | The invalidation lives on the scope's row until a discovery succeeds. While it stands, a refresh asks for a discovery and no list read, the stored list reads as from an earlier sign-in, and a successful discovery asks for the list of the version the guest named. |
| 1b | Important           | A stop that arrived during the write that starts a discovery could still reach the guest, and the guest reader dropped the signal.                                                                                                                              | Discovery checks the stop signal after that write, leaves the request standing and asks nothing; the guest reader checks its signal before the command.                                                                                                                |
| 2  | Minor, out of scope | The agents architecture still said a version 2 greeting clears the outdated mark.                                                                                                                                                                               | Corrected to `/1` or `/2` refused, version 3 admitted.                                                                                                                                                                                                                 |

**The scope-request class, fifth round.** The rule from round 6 gains one bullet, which is what 1a lacked: an invalidation is settled only by a successful discovery. The earlier bullets treated a discovery's request as the whole of its state; the sign-in mark is state too and had no stated clearer on a VM profile. The mark's row in the state table: set by an invalidating refresh; cleared by a discovery that succeeds with no later invalidation (`invalidation_seq` unchanged since it started); read by the catalogue's answer and by the refresh route. The fallback design named in round 6 stands if round 8 finds the class again.

**Impact check.** Searches used: `endCatalogDiscovery`, `updateCatalogReadEnded` and `withDiscovery(` across `intake-server/src` (one caller each: the versioned worker's discovery, the service wrapper, the catalogue view); `staleSignIn` readers in `model-catalog/`; `generation(` implementations in `readers.ts`.

- **Siblings.** The scope-level worker (other profiles) does not call `endCatalogDiscovery`, so its mark is still cleared only by a published list. The host readers' `generation` already ignore the signal and start no command.
- **Readers.** `refreshModelCatalog` now reads the scope's row when a version is known. The receipt's `stale_sign_in` is true whenever the route chose discovery and a list is stored.
- **Order.** The list read of the named version is requested before the discovery's request is answered, so a crash between them leaves the request standing and the next round repeats both.
- **State.** No field is added. The mark on a VM profile's scope row gains its clearer, above.

**Adversarial pass.** An invalidation followed by a failed discovery, then two more rounds (list stays marked, the earlier version is not read); Try again without invalidation (goes to the guest, then reads the named version); a second invalidation during a discovery (the mark stays, by `invalidation_seq`; checked by reading the statement, not by a test); a discovery naming no sign-in (no list read is requested); a stop during the starting write (guest not asked, request stands, `reading_since` cleared); the scope-level worker's functional tests under a VM profile (unchanged, pass). Found nothing further.

### PR-C review 8 (c2868a68c) and impact before review 9 (2026-12-15)

Independent read-only review of `c2868a68c` confirmed round 7's fix and returned `CHANGES_REQUESTED` with one Important finding and one out-of-scope Minor.

| # | Severity                                                      | Finding                                                                                                                                                                                                      | Resolution                                                                                                                                        |
| - | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important                                                     | A failed discovery answered its request and kept the invalidation, but nothing asked again. After the guest recovered, a freshly read list stayed marked as from an earlier sign-in until someone refreshed. | An unconfirmed invalidation is itself due for discovery, at the generation poll's pace (`discoveryDue`), with the failure shown between attempts. |
| 2 | Minor, out of scope (main drops the signal at the same place) | The guest reader checked its signal and then dropped it, so a discovery waiting for a command connection could still send after a stop.                                                                      | The signal is passed to the bridge's command, which already takes one.                                                                            |

**The scope-request class, sixth round: a sequence test instead of another scenario.** Rounds 3 to 8 each found an order of events the scenario tests had not listed. `vm-catalog-sequence.integration.test.ts` now generates them: one operator's refreshes and invalidations, the guest signing in and out and turning busy, outdated or unreadable, status observations and worker rounds, with a refresh or invalidation also injected while the worker waits on the guest. After every step a stored list must not read as current while an invalidation is unconfirmed. At the end the guest recovers and nobody clicks: the invalidation must settle and the mark clear; then one refresh must leave the list current, with no request, read or mark left on the scope's row.

The rule, complete:

- On a VM agent profile the scope's row carries only default discovery: its request, its outcome and the invalidation mark. The version rows carry lists and their reads.
- One discovery runs at a time, with at most one follow-up, and none starts after the stop signal.
- A discovery answers only the request it started from. A busy guest answers nothing.
- An invalidation is settled only by a discovery that succeeds and started after it. Until then it is due for discovery again at the poll's pace, a refresh asks for a discovery and no list read, and the stored list reads as from an earlier sign-in.
- A successful discovery asks for the list of the version the guest named.
- The catalogue shows an outstanding discovery as a read in progress, and a failed one when it is later than the version's own attempt.

**Seed search.** 1,080 seeds (six runs of 180; a run is one test inside the 60 s limit) pass. Two mutants fail it: the retry clause removed (seed 12), and the invalidation fence removed from `updateCatalogReadEnded` (seed 3). The search's own first failures were in the test: it kept injecting refreshes in the final phase, expected a signed-out kind's earlier list to lose its mark, and let one seed's observed default carry into the next.

**Impact check.** Searches used: `discoveryDue` and `staleSignIn` in `worker.service.ts`; `guestDefaultVersion(` (two callers, the read's own lookup passes no signal as before); `credentialCommand(` implementations of `GuestCatalog`.

- **Readers.** `discoverDefaults` is the only reader of the due rule. A retry sets `reading_since`, so the catalogue shows a read in progress during each attempt.
- **Siblings.** The scope-level worker does not run discovery. The version pass's own retry of a failed list read is unchanged.
- **State.** No field is added. `attempted_at` on the scope's row is now also read, as the last discovery attempt's time.

**Adversarial pass.** The sequence test's search above is the pass for event order. By hand: a kind whose method has no reader while the mark stands (the request is cleared and the row skipped each round, as before); the poll interval at its default, where a retry follows a failure by a minute; a stop while the bridge waits for a command connection (the signal now reaches the bridge). Found nothing further.

### Fourth merge of `origin/main` (2026-12-15)

`origin/main` moved to `14a6196c6`: the agent child and the shared-VM files read the process clock (#924), and a logging plan (#923). Two files conflicted where PR-C's lines sat beside a converted clock read, `shared-vm/coordinator.ts` and `shared-vm/credentials/api-key.ts`; both keep PR-C's lines with the process clock. `main` removed the `now` options from the version store, the Claude runner and the Codex status options, so two PR-C tests that passed one install a clock instead: the two-database cleanup test (its wall clock now starts at the real time, since the cleanup service shares it) and the Codex status-interval case in the credential-command functional test. No behaviour changed.

### PR-C review 9 (1b39087cc) and impact before review 10 (2026-12-15)

Independent read-only review of `1b39087cc` confirmed round 8's fix and returned `CHANGES_REQUESTED` with four Important findings, gaps in the sequence test, and one out-of-scope Minor.

| # | Severity                      | Finding                                                                                                                                                                                                    | Resolution                                                                                                                                                                                                                             |
| - | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important                     | A retry of an unconfirmed invalidation that met a busy guest was asked again every supervisor round, because the pace was read from the last recorded failure and a busy answer records none.              | The pace is counted from the last discovery the worker started (`discoveryStarted`, in memory, on the monotonic clock). A request is still due at once.                                                                                |
| 2 | Important                     | For a signed-out kind the projection's attempt time is when the default was observed, so a later status observation hid a failed discovery.                                                                | A discovery failure is compared only with a list read's attempt; with no version chosen it shows until a discovery succeeds.                                                                                                           |
| 3 | Important                     | A failure or running read the host route left on the scope's row was merged into the VM projection and relabelled.                                                                                         | `withDiscovery` takes the scope's failure and running read only when they were recorded for the VM route. A pending request still counts for either.                                                                                   |
| 4 | Important                     | Readiness took each version's latest recorded turn. A retry is recorded before the provider is asked, so it hid a known refusal while it started, and kept hiding it if it then failed for another reason. | Each version's latest turn with a credential outcome decides: a provider refusal, or a turn that ended with no failure (the session rested after it or went on). A turn still starting, and one that failed otherwise, is passed over. |
| 5 | Minor, out of scope (on main) | The guest reader's `read()` dropped its signal in its own default lookup.                                                                                                                                  | It passes the signal.                                                                                                                                                                                                                  |

**Sequence test gaps.** Taken: the invalidation now names the method, as the dialog does. Not taken, with reasons: driving the real `guestReader` through a scripted `GuestCatalog` and a manual clock at the real interval, and asserting the visible failure and the requested version after every step. Findings 1 to 3 have scenario regressions instead (`vm-catalog.integration.test.ts`: pace while busy on a manual clock, a repeated status observation, a host failure on the scope's row). The remaining gaps are one Testing known issue to file when PR-C merges; see open items.

**Impact check.** Searches used: `credentialTurns(` and `latestCredentialTurns(` (one caller, `readReadiness`); `discoveryDue`, `discoveryStarted`; `withDiscovery(` (one caller); `guestDefaultVersion(` (both callers now pass the signal).

- **Readers.** `readReadiness` is the only reader of credential turns. The query now returns every recorded turn of the scope with its session's state and turn count; the service decides.
- **Siblings.** `lastSignInFailures` (the last-session line) reads sessions, not credential turns, and is unchanged. The scope-level worker is unchanged.
- **State.** `discoveryStarted` is worker memory: set when a discovery starts, never cleared, read by `discoveryDue`. A restarted worker retries at once, then at the pace. No stored field is added.

**Adversarial pass.** Readiness: a refusal, then a recorded retry with no outcome (still refused), then a newer selected version (ready). Catalogue: busy retries at 500 ms steps inside one interval (asked once per interval); a repeated signed-out observation after a failed discovery (failure stays); a host failure and a host read in progress on the scope's row under a VM profile (not shown). The seed search was repeated: seeds 1 to 720 pass. Found nothing further.

**Open items.**

- Testing, Low: the catalogue sequence test uses a fake reader and a zero poll interval; it does not drive `guestReader`, a manual clock at the real interval, or assert the visible failure and requested version per step. To file as a known issue when PR-C merges.

### Fifth merge of `origin/main` (2026-12-15)

`origin/main` moved to `52c45ab57`: the agents, media and processing files are grouped into folders (#927, #929). Four files conflicted on import lines, the clock rule's file list and three bullets of the agents architecture. To follow the new grouping, PR-C's own files moved with it: the credential cleanup, default, holds, receipt and status modules and their tests, and the credential sequence test, into `src/agents/credentials/`; `provider-check.service.ts` into `src/agents/providers/`. The readiness and agent-page modules stay at the agents root, which has no group for them. Imports were repointed; no behaviour changed. File names in earlier sections of these notes are as they were when written.

### PR-C review 10 (2194f737c) and impact before review 11 (2026-12-15)

Independent read-only review of `2194f737c` closed round 9's findings 1 to 3, with no finding in the model catalogue for the first time since round 3, and returned `CHANGES_REQUESTED` with one Important finding in round 9's fix for finding 4.

| # | Severity  | Finding                                                                                                                                                                                                                                                                                                   | Resolution                                                                                                                                                                                                                                                              |
| - | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important | Readiness inferred a turn's credential outcome from the session's state and turn count. A turn requeued after an admission timeout counted as a success once the next was claimed, and a successful turn that settled straight to `queued`, or whose session an operator reply requeued, was passed over. | The outcome is stored, not inferred. `agent_attempt_credential.outcome` is set in the turn's settlement transaction: `refused` when the provider refused the sign-in, `accepted` when the turn ran to its end. Readiness reads each version's latest turn that has one. |

This replaces round 9's rule, which read session state. The round's own rule for the readiness fact: the latest known outcome for the credential version decides; claiming, queuing or starting a turn is not an outcome. The state table in `design.md` has the field's row. The column is added to this change's own migration, `0077`, which no retained database has applied.

**Impact check.** Searches used: `agent_attempt_credential` across `intake-server/src` and `migrations`; `settleCredentialTurn`, `updateCredentialTurnOutcome`, `latestCredentialOutcomes`; the settlement transaction's early returns in `session-runner.service.ts`.

- **Set.** One place, the settlement transaction, after its three early returns (a stale settlement, a turn put back unsent, a startup timeout requeued) and before the session's next state is chosen, so the choice between `finished`, `queued` and `waiting_input` does not affect it.
- **Cleared.** Never; the row goes with its attempt, and a turn put back unsent deletes its row as before.
- **Read.** `readReadiness` only.
- **Grants.** The Processing runner gains `UPDATE (outcome)` on the table.
- **Siblings.** The last-session line reads session failures, not this table, and is unchanged.

**Adversarial pass.** A refusal, then a retry recorded with no outcome (still refused), then a turn that finished with the same credential (ready), through the real runner; a turn cancelled after the provider refused (the refusal is stored, since the provider did answer); a turn with no recorded credential (the update matches no row); a stale settlement (returns before the write). Not tried through the runner: the admission-timeout requeue and the reply-requeue named in the finding; both take the early return or change only session state, and neither path writes an outcome.

### PR-C review 11 (397410efc) and impact before review 12 (2026-12-15)

Independent read-only review of `397410efc` confirmed that the stored outcome closes both of round 10's transitions, and returned `CHANGES_REQUESTED`.

| # | Severity                                     | Finding                                                                                                                                                                    | Resolution                                                                                                                                                                                                                   |
| - | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important                                    | A Claude turn refused with `oauth_org_not_allowed` and no 401 stored no outcome, because the settlement used the last-session line's predicate, so readiness stayed ready. | `credentialRefused` in `failures/sign-in-failures.service.ts` adds Claude's organisation refusal to `providerRefused`; the settlement uses it. The last-session line keeps `providerRefused`. A runner regression covers it. |
| 2 | Important as raised; taken as a Testing item | No test drives a mounted turn through an admission timeout and the next claim, or reads readiness after a successful turn settles to `queued` or is requeued by a reply.   | Not added. The reviewer confirmed the code handles each path; a missing test of correct behaviour is recorded, not fixed in the loop. See open items.                                                                        |
| 3 | Minor, out of scope, on main                 | A Claude token replaced while a turn holds it leaves the displaced version in the guest with no removal recorded.                                                          | Filed as #932 (Medium), related to #644, with a TODO at `runRemoval`.                                                                                                                                                        |

**Impact check.** Searches used: `providerRefused(` and `credentialRefused(` (the last-session line and its export; the settlement). The Codex side has no organisation-refusal kind in `contracts/src/session-failures.ts`.

**Adversarial pass.** A Claude turn refused for its organisation with no HTTP status, through the real runner, after an accepted turn with the same credential (readiness turns to refused). The same kind on a Codex session (not a Codex kind; no outcome). The last-session line for the same diagnostic (unchanged: still not shown, as on main). Found nothing further.

**Open items (all of PR-C).**

- \#932, Medium: a Claude token replaced while a turn holds it leaves the displaced version in the guest. On main.
- \#926, Low: the projection gate's elapsed-time test bound. On main.
- Testing, Low, to file when PR-C merges: the catalogue sequence test uses a fake reader and a zero poll interval.
- Testing, Low, to file when PR-C merges: readiness has no runner test for the admission-timeout requeue with a mounted credential, or for a successful turn that settles to `queued` or is requeued by a reply.

### Sixth merge of `origin/main` (2026-12-15)

`origin/main` moved to `c0f9b307d`: sessions, tools, raw output and the channels read the process clock (#930), and the small packages' tests moved to Vitest (#921). Five files conflicted: the clock rule's list (now empty of legacy files, as on main) and import lines in `credentials/credential-commands.service.ts`, `providers/provider-status-channel.ts`, `providers/provider-status.service.ts` and `session/slots.service.ts`. No behaviour changed. In the fast suite after the merge one `raw-output.test.ts` case failed under load and the file passed three times alone, the flake already recorded as #777.

### PR-C review 12 (c3e39e144) and impact before review 13 (2026-12-15)

Independent read-only review of `c3e39e144` confirmed round 11's fix and returned `CHANGES_REQUESTED` with one Important finding and one out-of-scope Minor. It found nothing else blocking in the whole diff.

| # | Severity                     | Finding                                                                                                                                                                            | Resolution                                                                                                                       |
| - | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important                    | Claude's `account_on_hold` and `verification_required`, without a 401, stored no credential outcome, so readiness stayed ready. The same class as round 11's organisation refusal. | `refusesCredential` in `failures/sign-in-failures.service.ts` names all three account kinds. The last-session line is unchanged. |
| 2 | Minor, out of scope, Testing | Round 11's runner regression puts an OAuth organisation refusal on an API-key turn, which the real system does not produce.                                                        | Not changed; added to the readiness Testing item below.                                                                          |

**The classification, tested directly.** Rounds 11 and 12 each found a kind the settlement did not count. The reviewer was asked to name every remaining one and named these two; it ruled out `cloud_credential_error` (cloud credential resolution, which no Intake route configures), billing, limits, model access and request-policy kinds, and every Codex kind but `unauthorized`. `sign-in-failures.service.test.ts` runs every kind in `CLAUDE_ERROR_KINDS` and `CODEX_ERROR_KINDS` through the classifier and pins which refuse the credential, so a kind added to the contract has to be placed.

**Impact check.** Searches used: `credentialRefused(`, `refusesCredential(`, `providerRefused(`: the settlement, the new test, and the last-session line, which does not call the wider one.

**Adversarial pass.** Each Claude and Codex kind with no status; `unknown` with 401 and with 403; `invalid_request` with 403 (not a refusal); `account_on_hold` with 403 (a refusal); Claude's account kinds on a Codex session (not a refusal). Found nothing further.

**Open items (all of PR-C).**

- \#932, Medium: a Claude token replaced while a turn holds it leaves the displaced version in the guest. On main.
- \#926, Low: the projection gate's elapsed-time test bound. On main.
- Testing, Low, to file when PR-C merges: the catalogue sequence test uses a fake reader and a zero poll interval.
- Testing, Low, to file when PR-C merges: readiness has no runner test for the admission-timeout requeue with a mounted credential, or for a successful turn that settles to `queued` or is requeued by a reply; and its organisation-refusal regression uses an API-key turn where a subscription turn is the real case.

### PR-C review 13 (9456abeae) and impact before review 14 (2026-12-15)

Independent read-only review of `9456abeae` confirmed round 12's fix and returned `CHANGES_REQUESTED` with one Important finding and one out-of-scope Minor.

| # | Severity                     | Finding                                                                                                                                                                                           | Resolution                                                                                                                                                                                   |
| - | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Important                    | Readiness chose each version's latest outcome by when its turn started. Of two overlapping turns, one that started first and was refused after the other finished lost to the earlier acceptance. | `outcome_at` is stored with the outcome in the settlement transaction, and `latestCredentialOutcomes` orders by it. A runner regression holds the first turn open while the second finishes. |
| 2 | Minor, out of scope, Testing | The classifier test filtered for refusals, so a kind added later and left unclassified would pass.                                                                                                | The Claude table lists both sides in full, and the Codex side is checked as everything but `unauthorized`.                                                                                   |

This is the readiness rule from round 10, the latest known outcome for the credential version decides, applied to order: "latest" is by when the outcome became known. The field's row in `design.md`'s state table says so. Both columns are in this change's own migration, `0077`, with a check that they are set together.

**Impact check.** Searches used: `outcome_at`, `updateCredentialTurnOutcome(`, `latestCredentialOutcomes(`: one writer (settlement), one reader (readiness). The runner's grant covers both columns. The time is the settling process's wall clock; two workers' clocks could disagree by their skew, which is far below the length of a turn.

**Adversarial pass.** Through the real runner: a first turn held open, a second that finishes, then the first refused (refused decides, though it started first). By reading: two outcomes stored in one millisecond (the earlier ordering columns break the tie); a turn with no outcome between them (not selected). Found nothing further.

### PR-C review 14 (0d8c6dfb9): clean, and the seventh merge (2026-12-15)

Independent read-only review of `0d8c6dfb9` confirmed round 13's fix and returned `CLEAN`: no finding under the agreed bar. It reported two Minor items, both out of scope and Low, to file as known issues when PR-C merges:

- Two overlapping turns on one version whose opposite outcomes settle in the same millisecond fall back to start order. Direction: a database sequence for the settlement order.
- A versioned model-list read that fails is stored as a failure and then logged by the worker as a recovered read run, which affects diagnostics only. Direction: return a typed result from `readVersion` to the scheduler.

`origin/main` then moved to `5c1dfe3b2`: the clock rule's emptied legacy list and its checks are removed (#934) and the clock change archived (#935). One conflict, the Time paragraph of `intake-server/ARCHITECTURE.md`, taken as main's, which no longer lists modules by name. With the merge, one change to PR-C's code after the clean round: `pnpm lint:unused` reported the six Drizzle table declarations PR-C had added to `src/agents/schema.ts`, which nothing imports because the repositories use SQL. They are removed, leaving that file as on main; typecheck and the fast suite pass without them. Nothing else of PR-C's code changed, so the reviewed behaviour is as reviewed.

**Open items (all of PR-C).**

- \#932, Medium: a Claude token replaced while a turn holds it leaves the displaced version in the guest. On main.
- \#926, Low: the projection gate's elapsed-time test bound. On main.
- To file when PR-C merges, each Low: the two items above; the catalogue sequence test's fake reader and zero poll interval (Testing); readiness's missing runner tests for the requeue paths and its API-key organisation-refusal fixture (Testing).

### PR-D split into PR-D1 and PR-D2, and PR-D1's build (2026-12-16)

**Departure from the plan.** PR-D (tasks 7 to 9) is delivered as two pull requests. PR-D1 is task 7, the page form and its Save, with task 8's "Off providers stay chosen" requirement, because removing the switch's automatic resets is part of the form. PR-D2 is the cards, the dialogs and task 9. The reason is review size: PR-C took fourteen rounds, and the form's save states can be reviewed alone against the server PR-C merged. `tasks.md`'s delivery table and the three task headers say which PR delivers what; every other "PR-D" in the plan now reads PR-D2, the PR that switches credential authority.

**What PR-D1 leaves for PR-D2.**

- The server still accepts an unmarked save, and `page_save` is still optional in the contract. Making it required touches about forty intake test files that save settings unmarked, and belongs with the server switch in task 9.
- Today's sign-in dialogs still apply at once, with their own catalogue marking (`afterSignInChange`). Between the two PRs the page holds no credential change: the draft's credential slots and the hold release rules exist in `useAgentsPage` and `page-draft.ts`, covered by unit tests, and nothing sets them yet.
- The page doesn't read what the agent VM holds, so "On, but no key" comes from the server's refusal, not the page's own check. PR-D2 reads the status with `credentials=true` and passes it to `pageProblems`.
- The cards keep today's layout and help text (`SignInHelp.tsx`).

**Decisions made while building.**

- The navigation guard's `beforeLeave` may answer `'stay'`: the operator chose Keep editing in the page's own prompt, so the guard shows no banner of its own.
- A conflict whose rebase leaves no change (the other save made the same edits) shows no conflict message: the page shows the newer settings and there is nothing to check or save.
- Reload after `save_outcome_unknown` shows what is saved, as the spec says, and keeps only edits made after that save was sent. The frozen save's own edits are not kept as changes, since the operator can't tell whether they applied until the page shows what is saved.
- The page is `inert` while a save is sent ("Everything locks", S3). An edit that still lands is kept on top of what was saved, which the hook's tests cover.
- After a confirmed save the bar leaves, so the page announces "Agent settings saved." and takes focus back if the bar held it.
- `SaveBar.tsx` moved from `settings/agents/` to `settings/`: Batch defaults still uses it, with its `SaveState` type.

**Tests replaced.** `AgentsAutosave.test.tsx`, `save-queue.test.ts` and `provider-form.test.ts` tested the debounce, the serial queue, the automatic resend and the switch's resets, none of which exists now. `AgentsPageSave.test.tsx` and `page-draft.test.ts` cover the acceptance scenarios of task 7. In `AgentsSection.test.tsx` and `AgentsStepInstructions.test.tsx`, the per-subsection Save, Reload and resend-focus tests were removed or rewritten to press the page's Save.

**Open items.**

- \#937, #938 (Low, bugs) and #939, #940 (Low, testing) were filed when PR-C merged.
- A Back between Agents subsections while the leave prompt is open drops the pending departure, so Discard and leave then discards without leaving. Low, and a limit of this change; PR-D2 reviews the prompt again with the dialogs.

**PR-D1 pre-review pass (`7632956f3`).** Tried: pressing Save twice in one tick (two sends; fixed with a guard and a test); Discard and leave while a save is unconfirmed (the guard stayed held; leaving now abandons the frozen save); a 422 `invalid_agent_settings` with no problems (the bar read as a plain draft; now "Couldn’t save"); a failed Reload (its wording changed; it now keeps its state); an edit during a save in flight and after a lost answer; a conflict whose rebase leaves no change; a background read during a draft; an older read after a save; turning off the default or only provider.

**PR-D1 review round 1 (`7632956f3`).** Independent read-only review: BLOCKING, three Important findings, all fixed.

1. A step choice was compared as JSON text, so the key order PostgreSQL's `jsonb` answers made an untouched step look changed, and a conflict rebase could carry the stale choice over another tab's. `sameField` now compares by value whatever the key order.
2. After a conflict, setting the field to the newer value left a Save that sent an empty draft, and its "Changed in both places" mark stayed. The marks are now derived from the fields still changed, a conflict with no change left is settled, and Save sends nothing when nothing is changed.
3. Reload after `save_outcome_unknown` announced "Agent settings saved." Only a replayed save, which is known to have applied, is announced now.

Also fixed from its follow-ups: `access_denied` is a refusal that proves nothing was saved, not a lost answer; a hold named by a save in flight is protected from the press that sends it (a ref, not the render's state), which matters once PR-D2's dialogs add holds; task 7's text no longer says this PR makes `page_save` required.

**Impact check of the round 1 fixes.** Readers of `sameField`: `pageChanges` and `rebaseDraft` in `page-draft.ts`, both wanting value equality. Sibling comparisons, by `grep -rn "JSON.stringify" frontend/src/components/settings`: one more, the credential comparison in `afterSaved`, which compares two values the page built itself in one key order, so it stands. Readers of `status` and `both`: `PageSaveBar` and `FieldMark`, which now get the derived values; the hook's own handlers keep reading the stored status. `pending` is set in `settle` before the send and cleared on settlement, on Reload and when leaving abandons the save; a save that settles after being abandoned is ignored. Each fix has a test that fails without it (checked by reverting the fixes).

**The fixture page's guard.** `SettingsProof.tsx` passed a no-op for `onDirtyChange`, so the fixture never asked before leaving. It now passes the guard's, as the app does.

**PR-D1 review round 2 (`3f73845a3`).** Independent read-only review: BLOCKING, four Important findings. Three were more cases of two classes round 1 had already found, so the loop was not converging and the fix changed approach: the two rules below are written down, the state they cover is derived in `useAgentsPage`, and a seeded sequence test checks them after every step.

- **Rule 1, outcomes.** Only evidence about one save changes what the page says of it. A refusal made before the save's receipt is looked up (`access_denied`, `invalid_contract`) proves only that this attempt wrote nothing, so on a resend it leaves the save unconfirmed with its request and `save_id`. "Agent settings saved." is said only straight after a confirmed save, and an edit, a new attempt, Discard or Reload takes it back. The leave prompt says whether a save was sent: "Leave before this save is confirmed?" when it may still apply, "Leave Agent settings?" when it applied and only its read failed, and "Discard N unsaved changes?" only when nothing was sent. It counts only the edits no sent save carries.
- **Rule 2, display.** What the page shows describes the current draft. Conflict marks and the conflict message are derived from the fields still changed. A note a control keeps about its last pick ("Effort set to Default", the cut-paste message) shows only while the control still holds that pick. One mark can stand for two fields, and "Show it" finds it by either.

Findings and fixes: (1) `access_denied` on Try again cleared a save that may have applied: fixed by rule 1. (2) Reload or Discard re-announced an earlier save: fixed by rule 1. (3) The leave prompt offered to discard a sent save: fixed by rule 1. (4) Discard left "Effort set to Default" under a row whose effort was back: fixed by rule 2. Non-blocking, fixed: "Show it" for a provider's default effort; the retry test used `credential_changed`, which this page can't receive yet, and now uses `access_denied`. The sequence test also found that a conflict whose settings read failed left the guard holding a draft with no change; fixed.

`useAgentsPage.dom.test.ts` (harness `frontend/agents-page`, 300 seeds in CI) drives random sequences of edits, saves with lost, refused and late answers, other tabs' saves, pruned receipts, Reload, Discard and leave prompts, with an edit injected while a save is in flight. It was checked by reverting five fixes, one per class; each is caught.

**Left for PR-D2 (a limit of behaviour not built yet).** Once dialogs can add holds, replacing a hold that ran out leaves the bar on its "wasn't saved in time" state, because that state is stored, not derived from the held credentials. Task 8 owns it.

**PR-D1 review round 3 (`281bf2cb7`).** Independent read-only review: BLOCKING, two Important findings, both further cases of the two rules that the sequence test's generator could not reach. Fixed, and the generator extended so it reaches them.

1. A save that succeeded while the leave prompt was open left the prompt saying "Discard 0 unsaved changes?". When a save leaves nothing unsaved, the prompt now closes and the navigation goes on.
2. A resent save refused for a problem (such as "On, but no key") marked it on a draft the operator had fixed since. A refusal is of the draft as sent: when the draft has changed since, the bar says "Couldn’t save" and marks nothing, and the next Save checks the draft as it is.

Non-blocking, fixed: a save known to have applied stays "applied" in the leave prompt while Reload reads; the sequence test now records what a request broke and asserts it outside the client the hook calls, requires a pending edit to be carried (not just the base value), generates late commits, a leave prompt held open across a save's answer, and a sign-in method change with a missing credential, and checks that every problem shown is a problem of the current draft. Reverting either round 3 fix is caught.

Non-blocking, left as they are (test fidelity, Low): the fake settings server compares a resend's payload as text where the server hashes canonical fields, and its `prune()` moves the watermark even when no receipt was deleted. Neither affects a resend of the same request, which is all the page sends. The leave prompt naming a held credential a sent save already carries is PR-D2's, with task 8.0a.

**PR-D1 review round 4 (`5ca7debdd`).** Independent read-only review: BLOCKING, two Important findings, both Rule 2. Fixed.

1. The Save bar and its marks outlived the last edit: after a refused Save, undoing the edit left "Can’t save" and a Save with nothing to send. What an attempt left behind (refused, failed, conflict, ran out) is now over once the draft has no change and no save is out, for the bar and the marks alike. The sequence test asserts it.
2. A step's effort-only edit was named "Research model". A step's change is now named for the part that changed: model, effort, or model and effort.

Non-blocking, fixed: a step's instructions box opened, filled, saved, cleared and saved in one visit now gives its button back; `changesSince` counts a credential change that was cleared; the sequence test's model no longer drops a value set back to the saved one while a save is out.

Non-blocking, left (Low): between a replayed save's receipt and the read that follows it, the leave prompt still says the save may apply. It lasts for that one read.

**PR-D1 review round 5 (`e776e0daf`).** Independent read-only review, with the blocking bar stated as: lost edits, a false statement about whether a save applied, an unrequested or doubled save, or a page the operator cannot leave without reloading. BLOCKING, one finding (Rule 1). Fixed.

1. After a replayed save was confirmed but its read failed, the bar said "Saved" while the saved fields still carried "Changed, not saved". The unsaved marks and count now compare against the request known to have applied, so only edits made since it was sent are marked. The sequence test asserts it.

Non-blocking, fixed: a conflict banner no longer comes back on a new edit after the draft was undone to nothing; the Web research row keeps its mark when readiness disables it.

Non-blocking, left for follow-up (to file as known issues when this merges): a save the app's write gate blocks before it is sent reads as a lost answer (Low; needs an app-wide lifecycle transition at the moment of the first Save); the sequence test's model accepts the base value for a field set back to the saved value while a save was out, so it could miss that edit being dropped (Low, Testing).

**PR-D1 review round 6 (`e1f93abdf`).** Independent read-only review, same bar as round 5. BLOCKING, one finding (an edit lost). Fixed.

1. A value set back to what was saved while a lost save was out was dropped when the retry met a conflict: the rebase compared the draft with the old settings only, so the field took the other tab's value. The rebase after a conflict now also keeps every field that differs from what the save carried, and marks it changed in both places when the newer value differs.

Non-blocking, fixed: a "Changed in both places" mark no longer returns on a fresh edit after the draft was undone to nothing.

Non-blocking, left (Low): when a replayed save is confirmed, its read fails and the operator has edited since, the bar says "Saved" with Reload and does not count the later edits, though their fields are marked; Reload keeps them. Confirmed credentials still counting as unsaved in that state is PR-D2's, with task 8.0a.

**PR-D1 review round 7 (`2b7fd30c8`).** Independent read-only review, same bar. BLOCKING, one finding: the round 6 case again, reached when the read after the conflict fails and the operator retries. Rounds 5 to 7 share one cause, so it is written as a third rule and the sequence test now checks it directly.

**Rule 3 (edits).** A value the operator set is theirs until a save of it is confirmed, Reload reads past it, or they discard it. Comparing the draft with the saved settings cannot tell a field set back to its saved value after a send from an untouched one, so the page keeps what a save carried for as long as that question is open: while the save is unsettled (`frozen`), and after a conflict until the newer settings are read (`unrebased`, new). While `unrebased` is set the page counts as unsettled for the navigation guard, the bar stays, Try again sends again so the conflict is read again, and the leave prompt counts the values set back. Reload, a confirmed save, a successful conflict read and Discard clear it.

State added (in memory only, not persisted): `unrebased`: the values a conflicted save carried. Set when the read after a conflict fails; cleared by a successful conflict read, a save, Reload and Discard; read by the conflict rebase, the bar's and guard's unsettled state, Save's nothing-to-send check and the leave prompt.

The sequence test now holds every operator edit in its model until one of those three endings and asserts after every step that the draft still has it. Its generator sets a carried field back while a save is unconfirmed and has another tab change the same field. Reverting the round 6 fix or the round 7 fix fails it. Extending it found one more case in the round 7 fix before review (the leave prompt reading "Discard 0 unsaved changes?" after a failed conflict read), fixed in the same commit. This closes the model gap recorded in round 5.

Non-blocking, fixed: a conflict mark no longer returns when a field set to the newer value is changed again. Left (Low, PR-D2): the frontend's fake settings server accepts a save carrying credentials, which the public route refuses until task 9.

**PR-D1 review round 8 (`066b7feb5`).** Independent read-only review, same bar. BLOCKING, one finding, not fixed: it is a question of what counts as the operator's edit, and is put to Mitch.

1. Open. The operator sets Sessions at once to 4 and edits another field; another tab saves 4; the conflict rebase shows 4 with no mark, since the draft and the saved settings agree. The other tab then saves 5; the next Save conflicts and the draft takes 5. The page defines a change by value: a field equal to the saved value is not a change (the spec's "A change back to the saved value" scenario, and round 1's fix for a conflict resolved to the newer value). By that definition the operator's 4 stopped being a change when the server held 4, and the bar said so. The reviewer's reading of Rule 3 is that a field the operator touched stays theirs across rebases until they accept the newer value, which needs a per-field record of what was touched, and a way to tell accepting a value from choosing it.

Non-blocking, fixed: a refusal of the next attempt while a conflict is unread no longer releases the navigation guard.

Non-blocking, left (same open question, Medium): `unrebased` keeps the first conflicted request's values, so a set-back made against a second request whose answer was also lost is not kept. Left (Low): Reload after an unprovable save can mark a provider's model list as from an earlier sign-in until its next read.

**Decision on round 8 (Mitch, 2026-12-17).** Keep the by-value definition of a change. Round 8's finding is recorded as #964 (Medium) and PR-D1 merges on green CI without a clean review round. Left in merged code and filed, each with a TODO at its site: #964 (a chosen value equal to the saved one is not kept across later conflicts; includes `unrebased` holding the first conflicted request only), #965 (after a confirmed replay whose read fails, the bar omits later edits and the leave prompt says unconfirmed), #966 (a save the write gate blocks before sending reads as a lost answer), #967 (Reload after an unprovable save can mark a current model list stale), #968 (browser Back between subsections while the leave prompt is open drops the departure), #969 (the frontend's fake settings server differs from the server; Testing). PR-D2 adds holds to the sequence test and owns the expired-hold and carried-hold limits (task 8.0a).

**CI on PR-D1 (2026-12-17).** Three failures after marking ready, all fixed. The end-to-end settings journey waited for an automatic save: it now presses Save changes, after turning Claude on and choosing it as the default provider, since a new server has neither and Save refuses such a page. The sequence test ran 8.9 s against the 2.6 s unit file budget: listed in `tooling/test-budgets/allow.json` against #970. The Deep workflow's larger seed list failed the sequence test at seed 1428, a model error and not a page defect: a field set back to the value the unsettled save carries was modelled as a later edit, where by value it is that save's own edit again (#964's definition); the model now follows the page, and the test's timeout covers the deep profile's count (94 s locally).

**PR-D2 split (2026-12-17).** PR-D1 took eight review rounds for the page form alone, so PR-D2 is delivered as three pull requests, each reviewable on its own:

- PR-D2a (task 9.0): the server requires `page_save`, so every save is a whole-page save. It still refuses `credentials`.
- PR-D2b (task 8): cards and dialogs on holds. The server takes credential changes in a page save from this PR, and the frontend stops calling the immediate routes in the same PR.
- PR-D2c (the rest of task 9): the immediate routes, the guest's old commands, their contracts and docs go.

This departs from design decision 10's "PR-D2 turns credential changes on in the same commit that removes those commands": between PR-D2b and PR-D2c the immediate routes and guest commands still exist, with no caller in the app. A request made by hand to one of them in that window would move the guest default. Where a page save has written an in-use row for that provider and method, sessions keep the credential the row names; where none exists yet, the next turn follows the moved default (design decision 3). That window is two merges on a server that holds only test data.

PR-D2a notes:

- A page save refuses a page with no provider on, so a saved row with every provider off can no longer be written through a save. The provider-runtime spec keeps such rows valid to load, and two tests of that state (`stable-identity`, `agent-session-rows`) now set the rows directly. The test of a first save with no provider on is removed with the behaviour.
- `checkAgentSettings`, the unmarked save's own check, is removed: `checkAgentSettingsPage` covers each of its rules. `saveAgentPage` stays as the save without the credential refusal, which the credential tests call directly; the route calls `saveAgentSettings`, which refuses `credentials` and then calls it.
- The first-save fallback for the rollback columns (`FIRST_SAVE_FALLBACK`) can no longer be reached through a save, because a valid page has a default provider. It is left in place; the rollback columns are outside this change.
- A browser tab left open from before PR-D1 sends unmarked autosaves. The server now refuses each as an invalid request (400) and changes nothing. `CLIENT_LEVEL` is not raised for this: the server does not read that write differently, it refuses it, and the tab shows a failed save until reloaded.

**PR-D2a impact check and adversarial pass (before review round 1).**

- Scope: the settings save contract and service. Non-goals: credential changes in a page save (PR-D2b), removing the immediate routes (PR-D2c). Bar for a blocking finding: a save the shipped client sends that the server now refuses or reads differently, or a saved state that sessions read wrongly.
- Readers of the changed code. `saveAgentSettings` has one caller in `src`, the route (`agents/routes.ts`). The shipped client has sent `page_save: 1` on every save since PR-D1 (`page-draft.ts`), so its saves are checked exactly as before. Search used: `saveAgentSettings|saveAgentPage|singleProvider|agent-settings'` across `intake-server`, `e2e`, `tooling`, `test-kit`, `scripts` and `.github`. Matches outside tests: the route only.
- What the unmarked path allowed that a page save refuses: a page with no provider on, and a provider on whose saved credential is recorded missing. Five tests saved the first; they now save a valid page or set the rows directly. No test relied on the second. Text over the new-batch and style lengths was already refused by the request schema (400) on either path.
- Siblings. `checkAgentSettings` (removed) and `checkAgentSettingsPage` were the two copies of the page rules. Each removed rule was matched to its line in `checkAgentSettingsPage`: model length and storable text, model ID for a provider that is on, default provider on, step provider on and step model ID, step instruction length and storable text. `storableText` refused NUL and unpaired surrogates, as `invalidText` does.
- Order. Unchanged for a marked save: receipt replay, `save_outcome_unknown`, `revision_conflict`, page validation, write. The credential refusal still runs before the transaction.
- State. No stored field added or changed. A receipt's digest covers `page_save`; a receipt written by an unmarked save before this change does not match a marked resend of the same `save_id`, which answers `save_receipt_mismatch` (409) and changes nothing. Only test data holds such receipts.
- Tried to break it: an unmarked body (refused by the contract, control: the same body marked saves); `page_save: 2` and `page_save: true` (refused by the literal); a marked body with `credentials` (still `credential_changes_disabled`, tested); the host profile route, which now always reads worker key presence where it read it only for marked saves (the shipped client always marked them); the real-VM smoke world, which saves through `singleProvider` on a fresh database with no resolution rows, so presence is unknown and the save passes.

**PR-D2a review round 1 (gpt-6.2-sol, `a7ceeeb27`).** No regression found in the save path or in session reads; the page check covers each removed rule. Three wording findings, fixed: the architecture said a provider on without its credential is refused, where only a credential known to be missing is; this note gave the wrong answer for a marked resend over an unmarked receipt (`save_receipt_mismatch`); and the split note left out that a hand-made call to an immediate route moves the credential of a method with no in-use row. One non-blocking finding, taken: the marker test stopped at the validator, so `credential-routes.integration.test.ts` now sends an unmarked and a marked `PUT` through the route. Impact of the fixes: docs and one added test; no code read by anything changed.

**PR-D2a review round 2 (gpt-6.2-sol, `f48749d47`).** No regression found in the save path or in session reads. Fixed: the architecture and this note said over-length text is a page refusal, where the request schema refuses it first (400), on the unmarked path too; the delivery map, design decision 10 and task 9's prerequisite still described one PR-D2; `agents.functional.test.ts` validated an unmarked update as its valid control, which the functional tier would have failed on (it built the body untyped, so the typecheck did not catch it, and the file was not among those run because it names neither the save function nor the helper). Search for other untyped bodies: `validate('AgentSettingsUpdate'`, `saveSettings(` and `api/v1/agent-settings` across `intake-server`, `contracts`, `frontend` and `e2e`. Matches: the service's two validations; the contract tests (marked in this PR); `page-draft.test.ts` and `useAgentsPage.ts` (the client's own marked request); `settings.service.save-receipts.integration.test.ts` (typed, passes); the new route test; `agents.functional.test.ts` (fixed); the qualification driver (#972). Out of scope, filed as #972 (Low): the native session qualification driver sends the settings shape from before independent providers, on `main` too.

Both rounds' blocking findings were statements in docs and the plan, not behaviour. If round 3 finds only more of the same, the wording is fixed in one batch and the PR goes ahead.

Open items: #972.

**PR-D2a review round 3 (gpt-6.2-sol, `5ac1e12db`).** No regression found. One plan finding, fixed: decision 10, tasks 2 and 9 and the proposal still said the old commands go "with their last caller", which did not say that the browser's calls go in PR-D2b and the routes and guest commands in PR-D2c. One wording finding, fixed: the schema refuses step instructions over 2,000 UTF-16 units before the page check counts 1,000 characters. Three rounds found no behaviour defect and one test defect; every blocking finding was a statement in docs or the plan. The loop stops here on wording: these fixes are not sent for a fourth round.

**PR-D2b split (2026-12-17).** Task 8 is delivered as two pull requests, for the same reason PR-D2 was split: each is reviewable on its own.

- PR-D2b1: the provider card. Four fixed rows (header with the pill and the On switch; sign-in method; credential; default model and effort), detail behind help buttons, the pill and the row's notes following the sign-in method the card shows, and Check again shown only on a failed check. (Check again by method and version was built here first and moved to PR-D2b2 after review round 2; see that round.)
- PR-D2b2: the dialogs on holds, Check again by method and version, the API key dialogs, Sign out, the pending-change text, the server taking `credentials` in a page save, the browser's last calls to today's commands, and task 8.0a.

What PR-D2b1 leaves as it is, until PR-D2b2:

- The credential button still opens today's subscription dialogs, which apply at once. It shows only while the card's method is Subscription. With API key chosen the row has no button; the sign-in help button says where the key is set.
- A sign-in change made in those dialogs still asks for a fresh status read (`refresh=true`), and so does Check again, with its provider-only list refresh, as before.

Departures from the S2 board in PR-D2b1, each because S3 replaced the rule or the contract cannot carry it:

- No automatic switch-off, no locked switch and no "refused switch" popover. S3 says nothing locks or flips by itself; Save refuses the page instead, with the problem marked on the card's row.
- The sign-in help shows saved and checked times, not the signed-in account: the status contract carries no account.
- A row's notes wrap beside its button. The credential row is as tall as two lines of notes, so the card keeps its height for one or two; three at once (a refused key, a failed session sign-in and a save's refusal) would grow it.

PR-D2b1 notes:

- The card and hook were written before their tests, not RED first. To show the tests detect what they claim, two mutations were run and restored from copies: the pill ignoring the method (4 card tests failed), and Check again never naming a version (2 hook tests and 2 card tests failed).
- `HelpButton` gained `detail`, for facts shown under its explanation. Its rule narrows from "never status" to "never a warning or anything a person must read to act": the S2 board puts saved and checked times behind an info button.
- Check again shows only where the pill reports a failed check (tone `warn`), as S2 says. A known answer, a refused key included, offers none: the VM already answered.
- With API key chosen, a status with no `credentials` block (a profile with no agent VM) reads "Host key not checked" (round 1 changed it from "Key set on the host"). With a block but no key in use, the server says `unknown` with no version; the card reads that as "No key", since there was nothing to check.

**PR-D2b1 impact check and adversarial pass (before review round 1).**

- Readers. `useProviderStatus` is read by `AgentsSection` only, which passes it to `ProvidersAndSteps`; `checkAgain` has that one caller, and `signInChanged` keeps its two (today's dialogs). `ProviderCard` has one caller. `HelpButton` has many, none passing `detail`. Search: `rg "useProviderStatus|checkAgain|ProviderCard\b|HelpButton" frontend/src` outside tests.
- Siblings. The status route's other client callers: `request-targets-api.ts` (unchecked query, #786) and the settings fixture's fake, which ignore the new `credentials=true`; the server's schema already takes it. `useModelCatalog.refresh` still sends its provider-only refresh from Check again (PM-7's other half, PR-D2b2).
- Order. A version-bound check awaits the POST, then a plain status read. A plain read asked for while a fresh read is out ends as the status read stands, as before. The fresh-read path is unchanged.
- State. No stored field. Two pieces of component state: `checking` (now true for the POST as well as the read) and `checkRefused`, set by a failed check and cleared by the next Check again; the card shows it only while the pill still reports a failed check, so it cannot sit beside a known answer.
- Tried to break it: Check again with the version replaced by another tab (`credential_changed`: read again, nothing reported, tested); the POST failing for any other reason (reported on that card only, status still read, tested); no version in use (falls back to the fresh read, tested); a profile with no VM (no block: "Key set on the host", no check offered); the method switched in the draft before any save (pill, button and notes follow at once, tested, and nothing is sent); a Codex check running while API key is shown (the "Checking…" note and the screen-reader announcement belong to the subscription sign-in, so both are silent on API key); a second click while a check runs (button disabled). Checked in a browser at 1440 and 430 px wide: both cards the same height on Subscription and API key, with and without a note.

**PR-D2b1 review round 1 (GPT-6.2-Sol, read-only, on `5cb60fd7c`): changes requested.** Four blocking findings and two minor ones.

1. Check again no longer shows on a settled status. Not fixed in code: the S2 board says "Check again appears only here" of the failed-check state, S3 keeps that state unchanged and shows a refused key with no Check again, and the designs are to be followed. The spec scenarios that started from a settled status were the stale part, so they now match the board: the status requirement says when Check again is offered, "Check again while the VM checks Codex" now starts from a failed check, "The VM checks Codex while it is signed in" keeps the quiet "Checking…" rule, and "A refused API key" and the model list's "Check again" no longer start from a settled status. The operator's remaining way to re-check a settled sign-in is to open the section again, which reads the status. This choice between the board and the earlier spec text was made in the change, not by Mitch; it is raised in the PR body.
2. The API-key pill could read "Token saved": after a failed status read, a token saved in the dialog made `keyStatus` borrow the subscription card's pill. Fixed: the key's loading and failed pills come from the read's own state. Regression test added and checked by restoring the old line (it failed).
3. "Key set on the host" claimed a key the status can't see. Fixed: "Host key not checked", with a spec sentence and scenario for it.
4. The header could wrap on a narrow card with a long pill. Fixed: the header is one line at every width and a pill too long for it is cut short, with its words as its `title`. Measured in a browser with "Session worker not answering" and an edited On switch at 12 widths from 1440 to 360 px: header 32 px and equal card heights in each.
5. (Minor, pre-existing) "Session sign-in failed" followed the operator onto the API-key row. Fixed: shown on Subscription only, since only subscription sessions report one (`failures/sign-in-failures.service.ts`). Test added.
6. (Minor) The check mocks answered less than the contract's result. Fixed: `checkProvider` is typed to `ProviderCheckResultDto` in the hook and the mocks echo the request.

Impact check of these fixes, before round 2:

- Readers of `keyStatus().pill`: `ProviderCard` only (pill, `checkFailed`, Check again). A failed read now gives "Status unavailable" (tone `warn`), so Check again shows on API key as it does on Subscription; with no version known it asks for the fresh read.
- Siblings of the key pill's error branch: `cardStatus` keeps the dialog's confirmed state on purpose (subscription only). Search: `rg "isError" frontend/src/components/agents/useProviderStatus.ts`, 8 lines: `waiting` (1, unaffected), the failed-sign-in line (2, subscription only), `cardStatus` (2), `announce` (1, subscription announcement), `keyStatus` (2, fixed).
- `KEY_ELSEWHERE` readers: `keyPill` only. Tone stays `outline`, so no Check again on a host profile.
- The header change moves nothing between rows; the pill's id stays on its wrapper, which the card's `aria-describedby` names, so a cut pill is still read in full.
- `failedAt` hidden on API key: the readiness strip and the session list read the failure elsewhere and are unchanged.
- Tried to break the fixes: the failed read followed by a slow one with the dialog's change (tested); switching to API key and back with a failed sign-in (tested); the longest pill at the narrowest side-by-side width (measured).

**PR-D2b1 review round 2 (GPT-6.2-Sol, read-only, on `8fecc401c`): changes requested.** The round 1 fixes were confirmed. Seven new findings and two minor ones.

Findings 1, 2, 3 and 5 are one class, which round 1's finding 2 also belonged to: the new version-bound Check again running beside today's fresh-read machinery. The POST also sent a provider-only list refresh (1); its follow-up read could be dropped for a dialog's fresh read already out (2); its in-flight guard was component state, so leaving and returning could send it twice (3); and its failure was kept by provider alone, so it followed the operator across methods (5). Two rounds running found this class, so the cases were not patched one at a time. The cause was removed: **Check again by method and version moves to PR-D2b2.** Two facts make that the right place. No operator can reach the path before PR-D2b2, because no in-use row exists until a page save may carry credentials. And three of the four cases come from the immediate dialogs' fresh read, which PR-D2b2 removes. PR-D2b1's Check again is again the fresh read it was on main. The rules the path must hold are written into design.md PM-7 for PR-D2b2. This was decided in the change, not by Mitch; it is raised in the PR body.

4. An unknown key took "Checking…" from a Codex subscription check and hid Check again. Fixed: a subscription check says nothing of the key, so it reads "Key not checked".
5. The model heading's warning could wrap under the label on a narrow card. Fixed: the label and help button keep their width and the warning is cut short on one line. Measured with a stand-in warning at 1440, 900, 660, 430 and 360 px: heading 22 px and equal card heights.
6. `SignInTimes` and `ListWarning` shared the card's file. Fixed: `SignInTimes.tsx`; the warning is a value in the card.
7. (Minor) The no-key fixture is now the absent-row form the server projects, citing `credential-status.service.ts`.
8. (Minor, pre-existing, out of scope) The `shared-vm-execution` overlap with `bi-034-catch-version-skew-early`: for PR-Z's sync.

Impact check of these changes, before round 3:

- Readers of the removed names: `rg "checkRefused|checkProvider|CheckTarget|versionInUse" frontend/src` finds nothing. `checkAgain()` has its one caller back in the form main has; `checking` is again the state and a read in flight.
- `keyPill` readers: `keyStatus` only. "Key not checked" is tone `warn`, so Check again shows and asks for the fresh read; Codex's check then runs and the key is read again with it.
- `ModelHead` holds the label, the help button and the warning only; `ModelEffortRow` sits outside it.
- Not covered: at 320 px wide, below the narrowest width measured elsewhere, an unsaved mark on the sign-in row wraps it and that card is 15 px taller.

**PR-D2b1 review round 3 (GPT-6.2-Sol, read-only, on `97663c1ec`): changes requested.** No ordering findings; three blocking findings about what the card displays, and two minor ones.

1. With no row for the API-key method the server answers `unknown` with no version, and the card read that as "No key", also with the VM stopped. Fixed: the provider's reason comes first ("Can't reach the agent VM"); otherwise "No key chosen" (outline, no Check again). "No key" is kept for the server's `not_saved`. Spec wording added.
2. A pill cut short on a narrow card could be read in full only by hover or a screen reader. Fixed: the sign-in help repeats the status in full, with the row's refusal or failed-sign-in note and the times (`SignInFacts`, was `SignInTimes`).
3. At 320 px an unsaved mark wrapped the sign-in row (recorded in round 2 as not covered). Fixed: the mark hangs off the help button without a place in the row.
4. (Minor) The unknown-key fixture had a save time and no check time, which neither real path gives. Fixed: both times, as the guest's `unavailable` gives, citing `api-key.ts`.
5. (Minor, pre-existing, out of scope) `SignInHelp` gives host steps on a VM profile: #402, fixed in PR-D2b2.

Card height came up in all three rounds (the header in round 1, the model heading in round 2, the sign-in row in round 3), so the rule the cases share is now written down and held by construction, not case by case: **no row's height depends on its content at any width.** The header, the sign-in row and the model heading are single lines whose parts cannot wrap; the credential row's notes are held to two lines; what a row cuts short is repeated in full in the sign-in help. Measured in a browser at 12 widths from 1440 to 360 px and at 320 px, before and after an edit: equal card heights in each. Left outside the rule: `ModelEffortRow`'s own picker and effort controls, shared with the step pickers and unchanged here, and a save's refusal text there.

Impact check of these changes, before round 4:

- `keyPill` readers: `keyStatus` only. "No key chosen" is tone `outline`, so no Check again; with the VM out of reach the reason pill is `warn` and Check again asks for the fresh read.
- `SignInFacts` has one user, `ProviderCard`. The help panel mounts only while open, so the repeated notes are not found twice by the card's tests or by a screen reader until it is opened.
- The mark: `changeMark` finds it by attribute wherever it sits, so the Save bar's "Show it" still scrolls to it; "Changed in both places" is text beside the dot and now runs past the row's end on a narrow card instead of wrapping it.
- Notes held to two lines: a third line is cut; the sign-in help has the refusal and failed sign-in, and the Save bar names a save's refusal.

**PR-D2b1 review round 4 (GPT-6.2-Sol, read-only, on `a56a895ec`): changes requested.** Two blocking findings and three minor ones.

1. A Codex subscription timeout showed on the API-key pill as "Status timed out" with Check again, though no key was chosen. This is the third case of the subscription's status reaching the key's pill (round 1: a dialog's confirmed token; round 2: a subscription check), so the rule is now one line of code, not a list of exceptions: **the key's pill takes the provider's reason only when that reason means the VM or its worker can't be asked at all** (`VM_WIDE`: unreachable, needs an update, worker not answering, no VM in the profile). Every other reason belongs to the subscription sign-in, and the key then reads "No key chosen" or "Key not checked". Tested for each subscription-only reason.
2. At an effective width near 240 px the credential row's button labels could wrap inside the buttons and grow the row when Check again appeared. Fixed under the row-height rule: a button in that row never wraps its label or shrinks. Measured with a stand-in Check again at 320, 280 and 240 px: the row stays 44 px.
3. (Minor) The unit helper's saved and refused keys had no times. Fixed: an answered version has both, an unanswered one neither, citing the guest and the projection.
4. (Minor) The architecture now says the Codex announcement speaks only on Subscription.
5. (Minor, pre-existing, out of scope) #402 again.

Impact check, before round 5: `keyPill` has one reader, `keyStatus`; the card's Check again follows the pill's tone, so a subscription-only failure no longer offers it on API key. The row's button rule reaches the credential button and Check again only (`rg "<CredentialRow" frontend/src` finds one use).

**PR-D2b1 review round 5 (GPT-6.2-Sol, read-only, on `7a1189aee`): changes requested.** Round 4's fixes confirmed. Two blocking findings and three minor ones.

1. On a 320 px card a failed session sign-in could fill the two lines of notes and cut a save's refusal ("On, but not signed in"). Fixed: the refusal is the first note in the row, so it is never the one cut. No component test pins the order (a refusal beside a failed sign-in needs a refused page save and a session failure together); recorded as a weak-test gap, not blocking.
2. A keyboard's focus on Check again was lost when a status read recovered and the button went. Fixed: focus the button held moves to the same card's sign-in help, which says the new status. Tested, and the test fails with the focus call removed.
3. (Minor) The spec said Check again goes at a known answer; it goes when the pill stops reporting a failed check, "Checking…" included. Reworded.
4. (Minor) The weak-test gap of finding 1, as above.
5. (Minor, pre-existing, out of scope) #402 again.

Impact check, before round 6: the effect reads `failed` only and acts once per disappearance; a button that loses focus normally clears the mark on blur, so a later recovery moves no focus. `FieldProblem`'s anchor id is unchanged, so "Show first problem" still scrolls to it.

**PR-D2b1 review round 6 (GPT-6.2-Sol, read-only, on `7b966cece`): changes requested.** One blocking finding and three minor ones.

1. Pressing Enter on Check again disabled the focused button, which a browser blurs, so round 5's focus hand-off had nothing to move. Fixed: the button stays focusable with `aria-disabled` while its read runs and ignores a second press. The test now holds the read open and checks focus, the attribute and that a second press asks for nothing.
2. (Minor, weak test) The model-list tests read the help button's `title`, not the opened panel. Not changed; `HelpButton.test.tsx` covers that the panel shows the same explanation.
3. (Minor) The architecture overview described the card's old layout. Shortened to point at the four-row description.
4. (Minor, pre-existing, out of scope) #402 again.

Impact check, before round 7: `Button` styles `aria-disabled` as it does `disabled`; `checking` is true only while a Check again read is out, so the guard and the attribute cover the same span the `disabled` did.

**PR-D2b1 review round 7 (GPT-6.2-Sol, read-only, on `193154608`): changes requested.** Round 6's fix confirmed. One blocking finding and two minor ones.

1. With Check again beside the credential button, a narrow card left about 22 px for a save's refusal. Round 5 found the same refusal cut another way, and measuring showed cards this narrow at about 660 to 720 px and 900 px as well as at 320 px, so the row's design changed instead of taking another patch: **the credential row is two lines of fixed height, the buttons and then the notes across the card's whole width.** No button can crowd a note, the refusal is first, and it fits whole at 320 px (119 px of 262). The row is 51 px on a wide screen where it was 44, and the same in every state. This departs from the boards, which draw a note beside its button at desktop width.
2. (Minor) The host-key unit test now uses the host worker's own answer, `not_configured`.
3. (Minor, pre-existing, out of scope) #402 again.

Impact check, before round 8: the row's `role="group"` and name are unchanged, so tests and the card's four-row structure find it as before; the buttons line is as tall with no button (API key) as with one, at the control height and at the touch height on a compact screen. Measured in a browser at 12 widths from 1440 to 360 px, and at 320, 280 and 240 px with a stand-in Check again and refusal: equal cards and a 62 px row in each compact case.

**PR-D2b1 review round 8 (GPT-6.2-Sol, read-only, on `906a5831d`): clean, no blocking finding.** Two minor findings, both applied in the commit after it, which was not reviewed again and changes no shipped code: the API-key retry test also asserts that the fresh read asks for the credentials, and the architecture says when Check again goes after a failed status read. #402 was noted again as out of scope.

Eight rounds ran. Three rules came out of the findings that repeated, each now held in one place: Check again by version waits for PR-D2b2 (round 2); the key's pill takes only a VM-wide reason from the provider's status (round 4); no row's height depends on its content, with the credential row's notes on their own line (rounds 3 and 7).

**PR-D2b2: the dialogs on holds (2026-12-17).** What it delivers: `CredentialCheckDialog` (Claude token, Claude and OpenAI API keys), `ChatGPTSignInDialog` on the hold routes, `HostCredentialDialog`, `CardCredential` (the card's button, Sign out, and the dialogs' hand-over to the draft), the server taking `credentials` in a page save (`credential_changes_disabled` removed, `saveAgentPage` folded into `saveAgentSettings`), and task 8.0a. The browser's last calls to today's immediate commands are gone with `ClaudeTokenDialog`, `PersonalClaudeCredential`, `usePersonalClaudeCredential`, `ChatGPTSignIn` and `SignInHelp`.

Departures from the plan, and choices the plan left open:

- **Check again by method and version moves to PR-D2c (task 8.6).** It replaces two legacy request shapes whose server support goes in PR-D2c, and PR-D2b1's review showed it needs its own rules (PM-7). PR-D2b2 was already the dialogs, the server change-over and 8.0a.
- **Sign out is a draft change with no confirmation** (S3 over S2's confirm): it changes nothing until Save, and Discard takes it back.
- **Removing a token or key lives in its dialog**, offered only while one is in use and the draft does not already remove it.
- **The ChatGPT dialog starts its login when it opens**; there is no "Get a code" step. "Get a new code" shows after a login ends.
- **The dialogs do not name the ChatGPT account.** The hold routes answer no account name, so the spec's "names the new account" and "shows the signed-in account" were reworded to what the dialog and card say.
- **A dialog asks for no fresh status read and marks no model list**, since it changes nothing in use. After a save that changed a provider's credential the page asks once for that provider's fresh status read (`useProviderStatus.signInChanged`, whose `state` and `late` options now have no caller and go in PR-D2c), and the server marks the list with the save. `useModelCatalog.signInChanged` had no caller left and is removed.
- **Save refuses a removal that leaves an on provider without a credential** ("On, but no token"), by the page rule PR-C built. The spec's "Removing the credential updates the card" turns the provider off first, as before.

Found by the change's own tests before any review:

- 8.0a's sequence test (`frontend/agents-page`, with holds, running out and Save the rest added) found two defects in `useAgentsPage`, both fixed: Save the rest with nothing left to save never told the leave guard (seed 115), and a save that applied before its answer was read listed its credential as still unsaved (seed 226, fixed by `pageChangesAfter`).
- My adversarial pass on the ChatGPT dialog found that a start could be sent while the dialog's own earlier login was still pending, which the guest refuses: on React's development double mount, on reopening, and on Get a new code straight after Cancel sign-in. A start with its clean-up, and an ending's poll with its cancel, are now each one entry in the Codex queue. The dialog's sequence test gained rule 5 for it and its generator was weighted until CI's 200 seeds reach the defect (seed 59 with the fix reverted). A start with no answer is now sent again under its key, so a login the guest did start is found instead of blocking new ones until its code expires.

Limit left open: a check whose answer is lost leaves its hold until it runs out (#974, Low).

Issues this pull request fixes: #402, #403, #496, #500 and #502. #495 stays open; its marker moved to `credential-failure.ts`'s list of answers that hold nothing.

Pre-review impact check and adversarial pass (mine, on the commit under review):

- Readers of what changed. `useProviderStatus`: `inPlace` and `noVm` are new and read only by `AgentsSection`; `signInChanged` keeps its signature. `page-draft.ts`: `credentialOf` and `pageChangesAfter` are read by `useAgentsPage` only. `classifyCredentialFailure` lost its `change` parameter; its callers are the two dialog hooks and `credential-check.ts`. `credential-api.ts` (test support) was rewritten; searched `from '#/test/credential-api'` and updated every importer: the two dialog tests and their sequence tests, `AgentsSection.test.tsx`, `AgentsModels.test.tsx`; `App.restore-handoff.feature.test.tsx` no longer imports it.
- Siblings. Searched `claudeCredential|changeClaudeCredential|codexSignIn\b|codexSignInStatus` under `frontend/src`: no caller remains outside the contracts client, which PR-D2c trims. Searched `saveAgentPage`: none left. The settings fixture (`fake-runner.ts`, `SettingsProof.tsx`) answers the hold routes and applies a save's credentials.
- Order. A dialog's hold is handed over before the dialog closes (`take` clears what it would release). The page releases a hold it replaces only when the new one differs. After a save, the fresh status read is asked for once the save is confirmed, never from a dialog.
- State. The dialogs keep nothing across openings but the module-scoped Codex queue and the key of an unanswered start, both reset for tests. The pasted text lives in the field and, while a check is out or unanswered, in the hook's refs, cleared on close.
- Tried to break: a newer text typed during a check; an edit, close or unmount with an answer still out; the same text after a lost answer and other text after it; a refused check retried; the write gate latched before a check; a restore with text in the field (Close and Cancel are held until the notice's discard); the hold the draft already uses offered again; Use pressed with the hold since run out (the page's 8.0a path); a start answered after close; a poll answered after Cancel sign-in; a sign-in completing on the final poll; a wrong verification page; the double mount; lost answers to start, poll, cancel and release in the sequence tests. Found the Codex queue defect above and the hold a lost answer leaves (#974); nothing else.

### PR-D2b2 review 1 (34ef27c26) and impact before review 2 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, seven blocking findings, two non-blocking. All fixed.

- **1 to 3, one rule.** A queued Codex call was judged when it was queued, not when it was sent: a closed dialog's queued start was still sent; a reopened dialog chose its start key before an earlier start's failure recorded the key to resend; a poll answered after its login stopped being shown released the sign-in, and the ending's final poll could release it again. The rule now in `useChatGPTSignIn`: an entry decides whether it is still wanted when its turn comes, a start's key is chosen at its turn, and only an ending releases or cancels. A late poll passes a held sign-in to that ending. The sequence test gained reopening, out-of-order answers and rules 6 and 7, and rule 5 no longer excuses a lost start. Each fix reverted in turn fails it (seeds 12, 125 and 86), restored from a copy. The new rules found one more case before review 2: a sign-in confirmed to a late poll was dropped when the final poll then got no answer.
- **4.** Typed credential text was not registered as unsaved input. The dialog now reports it from the input event (`useDraftHandle`), and Remove and the check are held with Close and Cancel during a restore.
- **5.** A credential replaced by another tab's save had no mark. A draft credential now records the version in use when it was made (`over`), the card derives "Changed in both places" from the status, and a save that conflicts while the draft changes a credential reads the status once more. The page stores no second copy of the version in use.
- **6 and 7.** The settings fixture and three test simulations accepted what the server refuses. Every key check is provider-checked (no check answers `shape_only` today; the dialog's wording for it stays, as the contract allows the value). The fixture's sign-in refuses a start or another login's command while one is pending, and its save runs the shared page check before changing anything. The check and page simulations keep one hold lifecycle and refuse a release or save of a hold that is released or in use; both gained a rule against releasing such a hold.
- Non-blocking, fixed: the architecture sentence saying API keys have no browser field.

`design.md`'s state table has a row for the new draft field, `over`.

Impact check of the fixes, before review 2:

- Readers. `CredentialsInPlace` gained `version`; its readers are `CardCredential` and, through `ProvidersAndSteps`, `ProviderCard` (searched `inPlace` and `CredentialsInPlace` under `frontend/src`: those two and `AgentsSection`). `useAgentsPage` gained the required `onCredentialConflict`; its callers are `AgentsPage` and the page sequence test. `fakeApplyCredentials` now takes the whole save; its one caller is `SettingsProof`.
- Siblings. Searched `queued(` in `useChatGPTSignIn.ts`: start, poll and ending, each now checked at its turn or always wanted (the ending). Searched `useDraftHandle`: the session composer and now this dialog; the ChatGPT dialog has no typed text. Searched `kind: 'hold'` and `kind: 'remove'` under `frontend/src`: the card sets `over` in each; tests and the page sequence test build drafts without it, which shows no mark.
- Order. The ending runs after any poll still out, since both are queue entries, so a late poll's held sign-in is recorded before the ending reads it. The status read after a conflict is asked for after the newer settings are published.
- State. `heldUnseen` lives for one dialog and is read only by that dialog's endings. `over` lives and dies with its draft credential. The page's own hold in use never reads as changed elsewhere (a save applied before its answer was read).
- Tried to break: close and reopen at every point of a start; two reopenings with the first start still out; a poll and a release answered out of order; a save applied unknown to the page followed by a status read; the fixture's walkthrough (token, sign-in, Save, Sign out, Discard) run again in a browser against the stricter fixture, which completed as recorded.

### PR-D2b2 review 2 (bddba50d3) and impact before review 3 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, five blocking findings, one non-blocking. All fixed.

- **1. A start that can never answer was sent for ever.** A start the worker passed to the guest, with its answer lost before the API kept a receipt, is refused as `credential_command_dispatched` on every resend, and the dialog kept that key as "no answer". The failure is now its own kind (`spent`): the key is dropped, and the dialog says a new sign-in can start once the lost one runs out. The guest ends it within 15 minutes, and a login whose ID the browser never learned cannot be cancelled (`performPending` cancels only the login a command names). The token and key dialogs drop a check's key the same way.
- **2. The both-places mark missed one case and gave a false one.** It compared only the sign-in method the card shows, and it read the page's own save as someone else's. The mark is now derived for each method with a draft change, naming the credential when the card shows the other method. A draft credential's `seen` lists the versions it accounts for, and the page adds every version its own saves named, set when a save is sent.
- **3. Save the rest could send a page the server refuses.** With presence unknown to the page, the page without the expired credential passed its check. Save the rest is now offered only when the agent VM has said another credential of that method is in use. If the status is stale and that credential has gone, the reduced save is refused as a page with no credential, which shows on the card; the edit dropped is a hold that had already run out.
- **4 and 5. The simulations again accepted what the server refuses.** This is the same class as review 1's findings 6 and 7, so the cases were not patched one at a time.

**The class, and the design change.** Four fakes each kept their own copy of the server's hold rules: the two dialog sequence tests, the page sequence test with `agentSettingsServer`, and the Settings fixture. A rule fixed in one was missed in another. They now share one model, `frontend/src/test/credential-vm.ts`: holds with their hour and their limit of four per kind, command receipts and the worker's send-once rule, the guest's one login with its expiry and its kept completions, the page check's facts, and adoption on a save. Each rule cites the server code it follows, and `credential-vm.test.ts` pins them. `agentSettingsServer` adopts in its one commit, which every delivery goes through, and presence is read from what is in use. The model lists what it leaves out.

Sequence tests, each proved by reverting its fix once and restoring from a copy:

- Sign-in dialog: a third kind of loss (the guest acted, no receipt kept) and rule 8, never resend a start the server said can never answer. Reverted: seed 31.
- Page: Save the rest is never refused as an invalid page (rule 4), with a key-only setup event and Save the rest weighted up, since 300 seeds reached it once before. Reverted: seed 115.
- Page: its own saves never read as a change elsewhere (rule 5). Reverted: seed 14.

The deep profile then failed the sign-in test once (seed 490). The cause was the generator, not the dialog: the new loss also deleted the receipt of a resend the server had answered from that receipt, which the server never does. The loss now applies only to a key's first dispatch.

Non-blocking, fixed: the architecture said a start answered after close gets a final poll (its queue entry cancels it), and an older paragraph still spoke of disconnect.

Impact check of the fixes, before review 3:

- Readers. `CredentialFailure` gained `spent`: searched `classifyCredentialFailure`, three callers, each handles it (`failureText`, `checkProblem`; `sendStart` keeps a key only for `unknown`). `useAgentsPage` gained `inPlace`: callers `AgentsPage` and the page sequence test. `canSaveRest` is read by `PageSaveBar` only. `agentSettingsServer` gained an optional model: `AgentsPageSave.test.tsx` passes none and keeps its own facts.
- Siblings. Searched `setCredential(`: the card's Use and Remove (both set `seen`) and Save the rest's clear. Searched `kind: 'hold'` and `kind: 'remove'` outside tests: the card only. Searched `fakeVm`, `holdState`, `releaseCredential` mocks and hand-built hold replies under `frontend/src`: the four fakes above now use the model; scenario tests with scripted replies (`credential-api.ts`) stay scripted, as each states the one reply it tests.
- Order. A save's versions are recorded before it is sent, so a change made while it is unsettled accounts for it. The page check runs before adoption in the fake, as `validatePage` runs before `applyCredentialChanges`.
- State. `sentVersions` lives for the page visit and only widens `seen` with versions this page sent; `design.md`'s state table row is updated. A `spent` key is forgotten at once.
- Tried to break: a start lost three ways, then reopened and retried; a key the server calls spent sent again; a removal drafted on the method the card isn't showing, then replaced elsewhere; a credential removed in both places (no mark: nothing is overwritten); a key used straight after the page's own save, before the status is read again; Save the rest with no word from the agent VM; a fifth held key in the page sequence (the check is refused, nothing to use); the fixture's walkthrough in a browser on the model, which completed as recorded.

### PR-D2b2 review 3 (1e49d6182) and impact before review 4 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, six blocking findings, two non-blocking. All fixed.

- **1. A status read could close an open sign-in dialog.** The card rendered its dialog inside the branch that draws the button, so a status read that found a ChatGPT sign-in (a slow first read, or another tab's save) swapped the button for Sign out and unmounted the dialog, whose clean-up cancelled the login. The dialog is now `CardCredentialDialog`, rendered beside the button for the sign-in method it was opened for. Only closing it, or using what it checked, ends it.
- **2. A retry could drop a key that still had a receipt.** A resend refused before the API read the first attempt's receipt, or never sent, said nothing about that attempt, yet both hooks dropped the key. One rule, `keepsRequestKey` in `credential-failure.ts`, now decides for both: a key is kept after no usable answer, and a resent key also after a refusal that says nothing of the first attempt (not sent, the receipt read failing, no sessions configured, access denied, a busy worker).
- **3. A refused save's version stayed accounted for.** This is the reverse of review 2's false mark. The page now lists the version each of its saves named, with the save's ID, and forgets a save answered as not applied.
- **4, 5 and 6. The shared model stated three server rules wrongly.** A check's hold row commits with its receipt, so an answer lost before that leaves neither (`loseAnswer`). The worker runs one command a provider and refuses another as busy, before it looks at the key (`occupy`). A method nothing was chosen for reads as unknown, not missing, and a save's credential changes apply all or none.

Non-blocking, done: `frontend/ARCHITECTURE.md` said twice that an unanswered start is sent again. The reviewer agreed with offering Save the rest on the agent VM's word, and asked for a stale-status case: not added, since the accepted outcome is a refused save the card already shows.

**Found by the deep profile after the first fix of finding 3 (seed 942).** A draft made while an earlier save was in doubt copied that save's version into `seen`, and kept it after the save was refused. Storing the versions on the draft was the cause, so they are now derived: the draft keeps only the status version it was made over and the IDs of the saves that status might not show (`unread`), and the card works out what those saves may have put in use from the page's list when it renders (`ownVersions`). `design.md`'s state table has both rows.

**The simulation class, a third time.** Findings 4 to 6 are the class of review 1's 6 and 7 and review 2's 4 and 5. One model was the right change: this round's three were each one correction in one file, with a test of the rule in `credential-vm.test.ts`, and every fake picked them up. The loop on this class is still not converging on "no difference from the server", and a test model will always leave something out. For review 4 the bar for the model is stated: a rule the model gets wrong blocks when it lets a defect of the dialogs or the page, reachable in normal use, pass the tests. Any other difference is recorded as one Testing issue when the PR merges, not fixed in the loop.

Tests, each fix reverted once and restored from a copy:

- Finding 1: `AgentsSection.test.tsx`, "a status read that finds a ChatGPT sign-in leaves the open sign-in dialog alone". Reverted: fails.
- Finding 2: `credential-failure.test.ts` (new), and one scenario in each dialog's tests. Reverted: all three fail. Both dialog sequence tests gained two answers that reach no guest, a busy worker and a failed receipt read. They add no rule of their own for this finding.
- Finding 3: `AgentsSection.test.tsx`, "a removal a refused save carried doesn't hide a later removal in another tab". Reverted: fails. `page-draft.test.ts` covers `unreadSaves` and `ownVersions`. The page sequence test gained a drafted removal, another tab replacing or removing the key, a removal saved after another tab's change, and rule 6: with each of its own saves settled, a draft is marked exactly when saving it would overwrite what another tab did. Rule 6 did not catch either reverted half at CI counts. It did find seed 942 at the deep profile.
- The new events also showed a gap in that test's own record of the operator's edits (deep seed 1051): after a conflict, an edit equal to the newer saved value is no longer an edit, as the page documents, and the test still counted it. The test's record now drops it.

Impact check of the fixes, before review 4:

- Readers. `checkProblem` now takes a classified failure: one caller, `useCredentialCheck`. `CheckProblem.unanswered` is gone: searched `unanswered`, no reader left outside the two hooks' own refs. `changedElsewhere` gained a third argument with a default: callers `ProviderCard` and the page sequence test pass it. The model's `inUse` option leaves a method out to mean no row: callers are the page sequence test and the fixture. `dropReceipt` became `loseAnswer`: three callers, all updated.
- Siblings. Searched `Dialog` under `components/settings`: `LeaveDialog` is rendered from the page's own state, and the card's dialog was the one drawn inside a status-dependent branch. Searched `idempotency_key: crypto.randomUUID()` and kept keys under `components/agents`: the start and the check keep a key, through the one rule; polls, cancels and releases send a new key each time, by design. Searched `seen:` and `setCredential(`: the card's Use and Remove, and Save the rest's clear.
- Order. A save's versions are listed as it is sent, before any answer. A refused save is forgotten in the same turn its answer is handled. The model reads a receipt, then checks capacity, then asks the worker, which refuses busy before a dispatched key, as the server does.
- State. `sentVersions` is page state for one visit: set on send, an entry dropped when its save is answered as not applied. A draft's `unread` is written once, when the change is made, and never rewritten.
- Tried to break, by a test: the sign-in dialog opened before the first status read lands, then used; a start and a check lost, then refused as unavailable or as busy, then retried (scenario tests and both sequence tests); a removal saved into a conflict, replaced by a new credential, then removed elsewhere; the same with the first save unanswered rather than refused, where no mark is right since that save may have applied (page sequence test); a save naming two holds with the second run out, and a check sent while the worker is busy (the model's tests); the fixture's walkthrough in a browser, which completed as recorded.
- Tried to break, by reading the code only: a token dialog open while another tab's save changes the status (the same component and state as the sign-in case); a resend the write gate never sent (covered by the rule's unit test, not by a dialog test); two checks at once in the fixture, where the second is answered by the busy worker.

### PR-D2b2 review 4 (571e2efd3) and impact before review 5 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, five blocking findings, three non-blocking. All five fixed. With the bar for the test model stated in the brief, none of the five was about the model; its remaining differences were listed as non-blocking.

- **1. A busy worker could leave a cancelled sign-in pending.** With another Codex command running (a key check in another tab), the ending's final poll and its cancel were both refused as busy, the dialog dropped the login, and the next start was refused for that login. A busy refusal reached no guest, so the call is still owed: the ending now sends it again every 2 seconds, up to 15 times, inside its queue entry, so a new start waits. A login still not ended after that is remembered (`unended`, module scope, like the queue) and the next start's entry ends it first.
- **2. The first status read could replace an open dialog.** On a host profile, a dialog opened before the status had answered was the agent VM's, and the answer swapped in the host's, dropping typed text. This is review 3's finding 1 again: a status read must not replace an open editor. The fix is by design this time. The status hook's `noVm` is unknown until a read has answered; the card's button waits for it; and the dialog keeps the method and the kind of profile it was opened on (`Opened`), so nothing a later read says can change which dialog is open.
- **3. Editing and putting back the same text could send a second check.** This is review 3's finding 2 again: a request's identity was tied to whether its answer would still be shown. The fix is by design this time. The hook knows each check by its text for as long as the dialog is open (`out`, `unanswered`): text put back while its check is out waits for that check, and a check that got no answer while other text was in the field is sent again under its own key.
- **4. A save that changed both providers' credentials sent two forced status reads.** One fresh read answers for every provider, so the save's providers now share one (`credentialsSaved`), through the helper `signInChanged` also uses.
- **5. A narrow card could cut the both-places note with nowhere to read it.** The note now comes before the draft's own, and the sign-in help says it in full, as the narrow-card scenario requires.

Non-blocking, done: closing a dialog whose button had become Sign out left focus on the page body. The card now renders one button whatever it does, so focus returns to it. The page sequence test's opening comment no longer says another tab never changes a credential. Not done: a scenario test of Save the rest on a stale status. The model's remaining differences (receipt keys not scoped, no in-progress refusal for one key, a simpler hold lifecycle, the fixture's removed key reading as unknown, its status reads not taking the worker's slot) go in one Testing issue when the PR merges.

**Two classes came back.** Findings 2 and 3 are review 3's findings 1 and 2 with a different trigger, so patching cases was not converging. Each now has the rule in one place: what a dialog is, is fixed when it opens; and a check is known by its text, apart from what the dialog shows. Each has a sequence-test rule or a regression: the check dialog's sequence test fails when one text is out twice or an unanswered check's text gets a new key.

Tests, each fix reverted once and restored from a copy:

- Finding 1: two scenarios in `ChatGPTSignInDialog.test.tsx`. Reverted: both fail. The sign-in sequence test no longer excuses a login whose poll or cancel was refused as busy, and fails at CI counts (seed 30) with the retry off.
- Finding 2: `AgentsSection.test.tsx`, "the credential button waits for the status to say what kind of profile this is". Reverted: fails. The dialog-lifetime test from review 3 now opens after the first read, has a later read find the sign-in, and checks the button is the same element.
- Finding 3: two scenarios in `CredentialCheckDialog.test.tsx`. Reverted: each fails for its half. The sequence test's new rules catch the first half at CI counts (seed 25) and not the second.
- Finding 4: `AgentsSection.test.tsx`, "a save that changes both providers' credentials reads their status afresh once". Reverted: fails.
- Finding 5: the both-places scenario also checks the note's order and the help's text. Reverted: fails.

Impact check of the fixes, before review 5:

- Readers. `noVm` is now `boolean | undefined`: its one reader is `AgentsSection`, which passes it to `CardCredential`. `signInChanged` keeps its signature; its production caller moved to `credentialsSaved`, so only tests call it until PR-D2c trims it. `cancelLogin` now resolves after its retries: its callers are the ending and the unseen-start clean-up, both inside a queue entry.
- Siblings. Searched `idempotency_key: crypto.randomUUID()` under `components/agents`: polls, cancels and releases, each a new command by design; the ending's poll and cancel are the two a busy refusal must not drop. A regular poll refused as busy shows the reason and Check again, as before. A release is the API's own write and no worker refuses it. Searched `host` under `components/settings`: `CardCredential` and `CardCredentialDialog` only.
- Order. An ending's retries run inside its queue entry, so the next start still waits for it, for up to 30 seconds more when the worker stays busy. The next start ends a left login before it sends its own start. The check hook records a kept key before it decides whether the answer is still shown.
- State. `unended` is set when an ending gives up on a busy worker, cleared when a start's entry takes it, and reset with the queue in tests. `out` holds a text from its send to its answer; `unanswered` from a failure that says nothing final until that text is checked again or the dialog closes.
- Tried to break, by a test: Cancel then Get a new code with the worker busy for both calls, and busy past the whole wait; the button pressed before the first status read; text edited and put back with its check out, and with its check lost meanwhile; a save changing both providers; the note order with a conflict and an unsaved key; both dialog sequence tests at CI and deep counts.
- Tried to break, by reading the code only: closing the dialog while an ending is waiting on a busy worker (the wait is in the queue, which outlives the dialog); two dialogs' endings left at once (the guest has one login, so one `unended` is enough); a status read failing after one that answered (`noVm` keeps the last answer); a status read that never answers (the button keeps waiting, and the card's status says why).

### PR-D2b2 review 5 (7845f54fd) and impact before review 6 (2026-12-17)

**The bar was restated for this round**, because four rounds had found 7, 5, 6 and 5 blocking findings. A finding blocks when an operator reaches it on an ordinary path: one tab, or two tabs each doing an ordinary thing in turn, with each request answered, refused, or one answer lost. A finding that loses or misstates what is saved blocks at any likelihood. A finding that needs two uncommon events to coincide is recorded as a limit and not fixed in this PR. The bar for the test model from round 4 stands.

GPT-6.2-Sol, read-only: changes requested, five blocking findings on ordinary paths, three non-blocking. All five fixed.

- **1. One refused or lost cancel left the sign-in stuck.** Round 4's fix kept a login for the next start only when the worker stayed busy. Any cancel not confirmed now does (`unended`): the next start's queue entry polls it and cancels it before starting. The reviewer judged the clean-up class still open at round 4's design, and it was: the rule is "an ending not confirmed is still owed", not "a busy ending is".
- **2. After a conflict, Save was enabled before the cards could show a credential changed elsewhere.** The conflict's status read now returns its promise, and Save changes waits for it, with the reason as a tooltip. A read that fails ends the wait: the card then shows the failed status, and no mark can be derived.
- **3. After a confirmed key save, the card still showed the old key's status.** The key's status now says "Checking…" while a save's fresh read is out, as the subscription's already did.
- **4. A release the API couldn't take stranded a known hold.** All four release sites (both dialogs, and the page's Discard and deferred releases) go through `releaseHold`, which sends the same request again up to three times after no answer or a server failure.
- **5. A status read the worker didn't answer chose the agent VM's dialog on a host profile.** `noVm` is known only from a read the worker answered, and the last answer stands through reads that say nothing.

Non-blocking, done: a start's queue entry checks again that its dialog still wants it after ending a left login. Not done, recorded as limits in the PR body: a long save refusal can still be cut on a narrow card, and the help doesn't repeat it; cancelling shows "The sign-in was cancelled" before the ending is confirmed. The model's differences stay for the one Testing issue at merge.

Tests, each fix reverted once and restored from a copy. All five fail when reverted:

- Finding 1: `ChatGPTSignInDialog.test.tsx`, "a cancel the API refused leaves its login for the next start to end first".
- Finding 2: `AgentsSection.test.tsx`, "after a conflict, Save waits for the read of which credentials are in use".
- Finding 3: `AgentsSection.test.tsx`, "after a save that replaces a refused key, the card says Checking, not the old refusal".
- Finding 4: `credential-release.test.ts` (new).
- Finding 5: `AgentsSection.test.tsx`, "a worker that gave no status answer says nothing of the profile, so the button waits".

Impact check of the fixes, before review 6:

- Readers. `onCredentialConflict` now returns a promise: `AgentsSection` passes `providerStatus.reread`, which returns the refetch; the page sequence test passes a resolved one. `readingInUse` is read by `PageSaveBar`. `noVm` keeps its type. `releaseHold` replaces four inline calls; searched `releaseCredential(` under `frontend/src`: no other production caller.
- Siblings. Save the rest calls `save`, which the same guard holds. Discard is not held: it sends nothing a card's mark would change. The subscription status already showed a pending change; the key status now follows the same rule through `changeShown`.
- Order. A start's entry ends a left login, checks its dialog still wants the start, then starts. The conflict path publishes the newer settings and rebases as before; only Save's availability waits on the read.
- State. `unended`: set by any cancel not confirmed and by an ending's poll the worker stayed too busy for; cleared when a start's entry takes it. `inUseReads`: a count, raised when a conflict starts its read and lowered when that read ends, either way. `knownNoVm`: set during render from a read the worker answered; never cleared.
- Tried to break, by a test: a refused cancel then a new code; Save pressed while the conflict's read is out, then after; a save replacing a refused key with the fresh read still out; a release refused as unavailable, then lost, then taken, and one never taken; a status read with no worker answer.
- Tried to break, by reading the code only: the conflict's read cancelled by a fresh read (the refetch promise still settles, so the count returns to zero); the page unmounted while that read is out (the count is set on an unmounted hook, which React ignores); a release retried after its dialog closed (the helper holds the client and the request, nothing of the dialog); two conflicts in a row (a count, not a flag).

### PR-D2b2 review 6 (72b692e81) and impact before review 7 (2026-12-17)

GPT-6.2-Sol, read-only, under the bar restated for round 5: changes requested, three blocking findings, two non-blocking. All three fixed.

- **1. A refused cancel still blocked a new sign-in from a reloaded page or another tab.** Round 5 kept an unconfirmed ending for the same page's next start, and no other page knows the login. The cancel is now sent again inside its queue entry, as the same request, up to three times after no answer or a server failure, and for as long as round 4 allows while the worker is busy. What remains is a limit: a cancel that fails four times running, followed by a reload, leaves the login for the guest to end when its code expires.
- **2. A first token drafted where the server's records named no version got no baseline, so a token another tab saved meanwhile was not marked.** The records leave a subscription out until one is chosen. A draft made over records that name none now has "none" as its baseline, so a version that appears later is marked. This can mark a change the agent VM's own first status read recorded, which is the cautious side. A draft made while the status itself was unread still has no baseline.
- **3. On an agent VM profile, one missed worker answer left both credential buttons waiting.** This was a regression from round 5's fifth fix. The server sends its credential records only for a profile with an agent VM, so their presence now says the profile has one; the worker's answer decides only when they are absent.

Non-blocking, done: the Settings fixture leaves out a subscription nothing was chosen for, as the server does. Left for the Testing issue: the model answers a replayed release with a refusal where the API answers from its receipt, and the sign-in sequence test still excuses a refused or lost ending, so it says nothing about recovery across page loads.

Tests, each fix reverted once and restored from a copy. All three fail when reverted:

- Finding 1: `ChatGPTSignInDialog.test.tsx`, "a cancel the API refused once is sent again as the same cancel, so another page can start", and the round 5 scenario, now with the cancel refused four times.
- Finding 2: `AgentsSection.test.tsx`, "a first token drafted over none on record is marked once another tab's token is in use", with the server's real shape: the subscription left out.
- Finding 3: `AgentsSection.test.tsx`, "with the server's credential records, a worker that gave no status answer is still an agent VM profile".

Impact check of the fixes, before review 7:

- Readers. `CredentialsInPlace` gained `recorded`; it is built in one place (`inPlace` in `useProviderStatus`) and read by `CardCredential.seenNow`. `cancelLogin` keeps its callers and now resolves after its retries.
- Siblings. The API key's version is always in the records (null for none), so only the subscription needed the baseline. The ending's poll keeps a new key each time and is retried only while the worker is busy: a poll with no answer goes on to the cancel, as before.
- Order. A cancel's retries run inside its queue entry, for up to 6 seconds more after failures that are not the worker being busy; a start still waits for it.
- State. No new stored state. `unended` is now reached only after the cancel's own retries.
- Tried to break, by a test: a cancel refused once, then a page with fresh state; a cancel refused four times, then the same page's next start; a first token over records that name none, then another tab's token; a VM profile whose worker gave no answer.
- Tried to break, by reading the code only: a cancel the write gate never sent (not retried; kept for the next start); a draft made on a host profile (no records, so no baseline and no mark, as before); records present with the status read later failing (`noVm` keeps its last answer).

### PR-D2b2 review 7 (9b822f4c9) and impact before review 8 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, three blocking findings, two non-blocking. All three fixed.

- **1. A cancel refused after the worker had reserved its key was answered `credential_command_dispatched` on the retry, and the retry stopped there.** A cancel told its key is spent now polls the login; one still pending gets a cancel under a new key, within the same bounded retries, and a login found over ends the retry. The limit from round 6 stands: retries that all fail, then a reload.
- **2. Round 6's "none" baseline was given whenever the records named no version, including for a token in place that the records hadn't named yet, so its first record read as a change elsewhere.** The baseline is "none" only when the records name no version and the status says none is in place; a credential in place but not on record leaves the baseline unknown, as before round 6.
- **3. The sign-in help said "Saved" with the time the credential was checked.** The agent VM reports when the version was created, which is the check or sign-in and not the page's Save. The help now says "Added". Sending the row's own change time is a server change, left out of this PR. The Settings fixture still stamps that time at Save; that goes with the model's differences in the Testing issue.

Tests, each behaviour fix reverted once and restored from a copy; both fail when reverted. The label has no test.

- Finding 1: `ChatGPTSignInDialog.test.tsx`, "a cancel whose key the server calls spent is followed by a poll and, for a login still pending, a new cancel".
- Finding 2: `AgentsSection.test.tsx`, "a token in place but not yet on record gives a replacement no baseline, so its first record is not a change"; round 6's test for a genuinely empty method still passes.

Impact check of the fixes, before review 8:

- Readers. `sendCancel` is called only by `cancelLogin`. `seenNow` is called by the three draft-making paths in `CardCredential`. `SignInFacts` is rendered only by `ProviderCard`; searched `Saved <` under `frontend/src`: the other match is the batch instructions record, which is a save time.
- Siblings. The start's spent key is already handled (`unansweredStart` and `keepsRequestKey`). The ending's poll takes a new key each time, so it cannot be spent.
- Order. The poll after a spent key runs inside the cancel's queue entry, before any start.
- State. None added.
- Tried to break, by a test: a cancel refused 503 and then told its key is spent, with the login still pending. By reading only: the poll after a spent key finding the sign-in held (released, and the cancel ends); that poll getting no answer or a busy worker (a new cancel is sent, which the guest answers for a login already over); a host profile (no records, no baseline).

### PR-D2b2 review 8 (2aa19abd0) and impact before review 9 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, one blocking finding, two non-blocking. All three done.

- **Blocking: a credential whose save was confirmed from its receipt, with the read after it failing, still said "New key · unsaved" on its card.** The Save bar already took such a save as what is saved (`pageChangesAfter`); the card read the draft itself. The page now gives the cards `pendingCredential`, derived from the same `changes`, and `ProviderCard` uses it for the unsaved note, its help and the both-places mark. `CardCredential` and its dialog still read the draft: there it says which hold must not be released and that a credential is in place, both true of an applied one.
- Non-blocking, done: the Settings fixture counts a Codex poll toward its staged approval only when the model's worker took it; the architecture paragraph that still called the token's time a save time.

Test, the fix reverted once and restored from a copy; it fails when reverted: `AgentsSection.test.tsx`, "a key whose save is confirmed, though its read failed, is no longer marked unsaved on the card".

Impact check, before review 9:

- Readers. `pendingCredential` is read by `ProviderCard` only. Searched `values.credentials` under `frontend/src/components/settings` outside tests: `CardCredential` and `CardCredentialDialog`, left as they are for the reason above.
- Siblings. The Save bar and the leave prompt already use `changes`. Field marks use `changes` through `FieldMark`.
- Order and state. None changed or added.
- Tried to break, by a test: a key saved with its answer lost, Try again answered from the receipt, the read refused. By reading only: a later replacement over an applied credential (it differs from the applied draft, so `changes` names it and the card marks it unsaved); a conflict or an ordinary draft (`changes` names every credential the draft holds, as before).

### PR-D2b2 review 9 (07ced1438) and impact before review 10 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, two blocking findings, one non-blocking (model and fixture differences, for the Testing issue). Both fixed.

- **1. After a save confirmed from its receipt with the settings read failing, the card kept the old key's status until Reload.** `settle` now calls `onSaved` when the receipt confirms the save, so the status and the model lists are read then. Reload's own `afterSaved` calls it again, which reads once more.
- **2. A save refused after the operator left the page stranded the holds it named.** Leaving clears the deferred releases with the draft. `settle` now releases the holds an abandoned save named when its answer proves nothing was put in place (a conflict, a refused check, any refusal of a first send).

Tests, each fix reverted once and restored from a copy; both fail when reverted:

- Finding 1: `AgentsSection.test.tsx`, "a key whose save is confirmed, though its read failed, is no longer marked unsaved on the card", now starting from a rejected key and ending on "Key saved".
- Finding 2: `AgentsSection.test.tsx`, "a save refused after the operator left releases the key it named".

Impact check, before review 10:

- Readers. `onSaved` is `AgentsSection.readAfterSave`; a second call at Reload invalidates and reads again, nothing else. `NOTHING_APPLIED` is read only in `settle`.
- Siblings. A save left in flight that applies keeps its holds, now in use. One whose answer is unconfirmed or unprovable leaves them to run out, as before: whether they were taken is unknown. Discard with a save unsettled goes through `release` and the deferred set, unchanged.
- Order. The release after leaving runs when the answer arrives, after the draft was dropped; nothing else of the page runs then.
- State. None added.
- Tried to break, by a test: both scenarios above. By reading only: leaving, then the save answered as saved (nothing released); a resend refused before its receipt (kind unconfirmed, so nothing released); the hold already released by Discard before leaving (the release helper's request is refused as gone, which ends it).

### PR-D2b2 review 10 (a877e56cf) and impact before review 11 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, two blocking findings, one non-blocking (model and fixture differences, for the Testing issue). Both fixed.

- **1. A save that succeeded after the operator left and came back left the reopened card on the status read before it applied.** `settle`'s abandoned branch returned before any read. It now publishes the saved settings (through the revision guard in `AgentsSection.publish`) and calls `onSaved`, as a save settled on the page does. Both act on the query client, so they reach the page that is open now.
- **2. The leave prompt said a credential a sent save carries "will be thrown away".** The prompt listed every hold in the draft. `LeavePrompt` now carries `dropped`, the keys its count already counts, and `AgentsPage` names only held credentials among them.

Rounds 8, 9 and 10 each found one more reader of "what a save that applied left": the card's note, the status read, then the leave prompt and the page left behind. The shared rule is that everything shown about the draft comes from `changes` (and `changesSince` the frozen save), never from the raw form values. Searched `page.values` and `values.credentials` under `frontend/src/components/settings` outside tests: `AgentsPage` (now filtered), `CardCredential` and `CardCredentialDialog` (the button's replace wording and the hold not to release, both right for a credential in place), `ProviderCard` (through `pendingCredential`). No other reader.

Tests, each fix reverted once and restored from a copy; both fail when reverted:

- Finding 1: `AgentsSection.test.tsx`, "a save that succeeds after the operator left and came back reads the status again".
- Finding 2: `AgentsSection.test.tsx`, "the leave prompt names a checked key no save carries, and not one a sent save carries".

Impact check, before review 11:

- Readers. `LeavePrompt.dropped` is read by `AgentsPage` only. `publish` and `onSaved` after leaving run in closures of the unmounted section: `publish` and `invalidateStartFreshReads` use the query client alone; `credentialsSaved` and `signInsSaved` fetch through the query client and set state on unmounted hooks, which React ignores.
- Siblings. A save unconfirmed or unprovable after leaving still reads nothing: whether it applied is unknown, and the next visit's own reads show it.
- Order. After leaving, the settings are published before the status read starts, as on the page.
- State. None added.
- Tried to break, by a test: both scenarios above, and the prompt with no save sent. By reading only: the page not reopened when the save answers (the reads refresh the cache for the next visit); a newer revision already published (the guard keeps it).

### PR-D2b2 review 11 (af1bdf406) and impact before review 12 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, two blocking findings, one non-blocking (the proof fixture's catalogue after a credential save, for the Testing issue). Both fixed.

- **1. A regression of round 10's first fix: a save answering after leaving wrote its settings into the cache, cancelling the reopened page's own read, and a cache write never opens the forms.** The abandoned branch now asks for the settings to be read again (`onSavedAfterLeaving`, which invalidates the settings query), so a page that is open gets a read it saw start. It no longer publishes.
- **2. A start whose answer was lost, then the dialog closed, left a login no page knew, which refused a start from another tab until it expired.** Closing now queues `endUnanswered`: it sends the kept start once more under its key to learn the login, and cancels it. It does nothing while a reopened dialog has a start queued (`startsQueued`), since that start sends the kept one again itself. A start still in flight at close whose answer is then lost queues the same clean-up.

Tests, each fix reverted once and restored from a copy; both fail when reverted:

- Finding 1: `AgentsSection.test.tsx`, "a save that succeeds after the operator left and came back reads the status again", now with the return visit's settings read still out when the save answers, ending with the forms open.
- Finding 2: `ChatGPTSignInDialog.test.tsx`, "closing after a start whose answer was lost sends that start again and cancels the login it began". The sequence test's rule changed from "no start with no dialog open" to "no new start with no dialog open": only a start already sent may be sent again then.

Impact check, before review 12:

- Readers. `onSavedAfterLeaving` is passed by `AgentsSection` and the page sequence test's harness. `startsQueued` is read by `endUnanswered` and reset by `resetCodexQueue`.
- Siblings. `unended` and `unansweredStart` are the two things a closed dialog can leave; both are now ended at close or by the next start.
- Order. The close's clean-up is queued after any start already queued. A reopened dialog's start decrements `startsQueued` as its entry begins, before it sends.
- State. `startsQueued`: module state, raised when a dialog queues a start and lowered when that entry runs, whatever it then does; reset with the queue in tests.
- Tried to break, by a test: both scenarios; "reopened while a start is still out" still sends the kept start once, as the reopened dialog's own. By reading only: the replayed start refused or lost again (the key is kept or dropped by the existing rule, and the clean-up stops: the recorded expiry limit); the replay answering a login that already ended (not pending, so nothing is cancelled); a save after leaving with no page open (the invalidation marks the cache stale for the next visit).

### PR-D2b2 review 12 (db61b9644) and impact before review 13 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, two blocking findings, one non-blocking (the proof fixture reports a removed key as unknown, for the Testing issue). Both fixed.

- **1. Round 11's close-time clean-up stopped when the lost start was still running on the server.** The same key is answered `credential_command_in_progress` until the start's receipt is written. `endUnanswered` now asks again every two seconds, up to 45 times (the start's 90-second budget), then cancels the login the answer names. It checks for a reopened dialog's queued start before each send, not while one is out: a replay already in flight that answers still has its login cancelled, and the reopened dialog then starts its own.
- **2. With a ChatGPT sign-in in place and a replacement drafted, there was no way to sign out without discarding the page.** The card's one button signs out only while no change is drafted. The ChatGPT dialog now takes `onSignOut` and shows "Sign out instead" when a sign-in is in place and the draft holds a new one; it makes the same draft change as the card's button, which releases the drafted sign-in through `setCredential`. This button is not in the Bench Intake Redesign canvas: it is the least addition that keeps the card at one button.

Tests, each fix reverted once and restored from a copy; both fail when reverted:

- Finding 1: `ChatGPTSignInDialog.test.tsx`, "closing while a lost start still runs on the server asks again until it answers, then cancels its login".
- Finding 2: `AgentsSection.test.tsx`, "over a drafted ChatGPT sign-in, the dialog still offers to sign out, keeping the page's other edits".

Impact check, before review 13:

- Readers. `onSignOut` is optional and passed only by `CardCredentialDialog`. `RUNNING_RETRIES` and `stillRunning` are used only by `endUnanswered`.
- Siblings. The pasted-credential dialog already offers Remove over a draft (`removable`). A start a dialog itself sends that meets `credential_command_in_progress` keeps its key (the classifier calls it unknown) and says the agent VM didn't answer; Get a new code sends it again.
- Order. Sign out instead closes the dialog, whose closing ends the login it had just started, as any close does.
- State. None added.
- Tried to break, by a test: both scenarios, the second with another edit on the page that Save still carries. By reading only: the dialog opened with nothing in place (no Sign out instead); with a removal drafted (none: the button's label already says sign in); the clean-up's wait outliving the page (module state and the queue only).

### PR-D2b2 review 13 (84367b7d0) and impact before review 14 (2026-12-17)

GPT-6.2-Sol, read-only: changes requested, two blocking findings on ordinary paths, two non-blocking. Both fixed.

- **1. After a confirmed save that changed a credential, the card's button still acted on the status read before the save**: Sign out again after a saved sign-out, or a second device sign-in after a first. The pill already said "Checking…" (round 5); the action did not wait. `inPlace` now says `reading` while a save's fresh read is out for the provider, and the button waits with "Reading the sign-in status after the save."
- **2. A credential only drafted, with nothing in place, could be replaced or discarded with the whole page, but not removed on its own.** Round 12 covered the case with one in place. The dialogs now offer the removal whenever the draft holds a credential: with one in place it drafts the removal as before; with none it clears the draft change (`setCredential(…, null)`), which releases the hold. The ChatGPT dialog's button then reads "Remove the unsaved sign-in".

Non-blocking: the note on round 12's clean-up overstated when it stops, corrected above. Model and fixture differences stay for the Testing issue.

Tests, each fix reverted once and restored from a copy; all fail when reverted:

- Finding 1: `AgentsSection.test.tsx`, "after a saved sign-out, the button waits for the status read before it offers anything".
- Finding 2: `AgentsSection.test.tsx`, "a first sign-in only drafted can be removed from the draft, keeping the page's other edits" (fails without the offer, and when the removal drafts a sign-out with nothing in place).

Impact check, before review 14:

- Readers. `CredentialsInPlace.reading` is built in `inPlace` and read by `CardCredential`. `remove` in `CardCredential` is called by the card's Sign out (only with a sign-in in place) and by both dialogs.
- Siblings. The key's pill and the subscription's pill already follow `changeShown`; the button now does too. The pasted dialog's `removable` follows the same rule as the ChatGPT dialog's offer.
- Order and state. None changed or added.
- Tried to break, by a test: both scenarios. By reading only: a removal drafted and the dialog reopened (no removal offered, as before); a status read that fails after the save (`changeShown` ends on a failed read, so the button stops waiting); Codex's longer check after a sign-in (the button waits for its run to end, as the pill does).

## 2026-12-17 — Plan revised after thirteen review rounds of PR-D2b2

**What happened.** PR-D2b2 ([#975](https://github.com/MitchReyno/InvenTree-Importer/pull/975)) had thirteen review rounds without a clean one: 7, 5, 6, 5, 5, 3, 3, 1, 2, 2, 2, 2 and 2 blocking findings. From round 8 on, each round found one or two new cases of the same three classes. The loop was not converging, so it was stopped at `c3316c080`, which is unreviewed, and Mitch was asked.

| Class                                      | Rounds             | Shared cause                                                                                                                           |
| ------------------------------------------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| A draft merged over another tab's save     | 5, 6, 7            | The page kept, for each drafted credential, what the agent VM's status showed when it was drafted, and compared it with a later status |
| A pending ChatGPT login nobody can end     | 4, 5, 6, 7, 11, 12 | Only the dialog that started a login knew its ID, so every way its cancel could be lost needed recovery code in the browser            |
| Parts of the page disagreeing after a save | 5, 8, 10, 13       | The pill, notes, button, Save bar and leave prompt each combined the draft, the sent save and the status read themselves               |

**Decisions, all by Mitch on 2026-12-17, in the session's conversation.**

1. Prioritise quality: stop patching one case at a time and change the designs.
2. When another tab has saved, this tab may not save until it reloads with those changes (design decision 8). He proposed this; the merge is removed.
3. A WebSocket notice tells the page the agent settings changed (decision 11). He proposed this too.
4. He asked whether a tab should subscribe only while Settings is open. Decision 11 records why the scoping is done in the browser instead; this is my default, and he can overrule it.
5. A new sign-in may end one another tab is still waiting on (decision 13).

**Departures from the earlier plan.**

- Decision 8 is replaced. Task 7's conflict rebase, delivered in PR-D1, is removed by task 17.
- "Closing a sign-in dialog drops its work" no longer asks for a final poll. The poll completed an approved login into a hold only so the dialog could release it; a cancel abandons it directly.
- `live-updates` joins the change's capabilities, with one added requirement.
- Tasks 15 to 18 and pull requests PR-D2b3 and PR-D2b4 are added. PR-D2b2 stays open and takes tasks 17 and 18.

**Sizing of the guest change (decision 13).** `CodexAccount.performPending` refuses every action but a poll or cancel of the pending login. The change is one more case there, for `start_sign_in_hold` from the login's own owner, plus tests. It needs no migration and no protocol change. The real VM gets it with the image refresh task 11.1 already needs.

**Open items.**

- PR-D2b2's limits and its planned Testing known issue, listed in its PR body, are reviewed again once tasks 17 and 18 land: several describe code those tasks remove.
- The redesign canvas has no board for the "changed in another tab or window" message or for the dialogs' "Remove the unsaved sign-in" button. Both follow the canvas's existing banner and button styles.

## 2026-12-17 — Task 15.1: what the code showed, and two departures from the first draft of decision 11

- `LiveUpdates` calls `hinted()` on every `ready`: it refreshes every retained read. So `ready` needs no settings revision, and the first draft's `agent_settings_revision` field was dropped before any code was written.
- A frame the browser does not know fails `validate('LiveFrame')`, and the handler then asks for a reload and closes the socket. So an old tab already ends where a protocol refusal would put it, and the protocol stays `/3`. That also keeps this change off "Live authorized channel", which `bi-028-push-agent-activity-live` modifies; the first draft's delta of it made `pnpm openspec:overlap` report a second conflict, and is removed.
- The frame is handled as a `changed` frame is (`hinted()`), not as a refresh of the settings read alone: other retained reads depend on the settings, and a command without a revision should wait for a read started after the change.
- A pass reads the heads in `projectHeads` (`live/projection.service.ts`) through a guarded statement runner, scoped by the server's actor, target and target context, which is also the settings row's key. The settings have no row before their first save, and a read then reports revision `0` (`unsavedAgentSettings`).

## 2026-12-17 — PR-D2b3 (task 15): scope, bar and the pass before review 1

**Scope.** The `agent_settings` live frame: its contract, the pass's revision read and send rule, and the browser treating it as a hint. The plan revision of 2026-12-17 rides in the same pull request.

**Non-goals.** What the Settings page does with a newer settings read (task 17), the guest's sign-in replacement (task 16), and subscriptions that follow the open page (decision 11).

**Bar.** Blocking: a save another tab makes that an open, connected page never hears of in normal use; a frame sent for a save that did not commit, or repeated without a change; a draft changed by the frame; an existing live behaviour broken. Wording and weak-test findings are not blocking.

**What the change does, and what I tried against it.**

- *The pass reads the revision in the heads' snapshot.* Tried: a save uncommitted during a pass (no frame, by test); a scope with no settings row (reads `0`, the first save then sends `1`); the API role's grants (`capture/grants.ts` gives it `SELECT` on `agent_settings`, and the twelve existing socket tests pass with the new read on that role).
- *A frame only when the revision differs from the last pass's and no `ready` goes out.* Tried: the first pass (baseline, no frame, by test); a pass that replaces `ready` in the step the revision changed (the browser refreshes everything on `ready`, and the baseline still moves); a revision that goes down after a restore (still a difference, so a frame); a second pass with no change (no frame, by test). Nothing awaits between the send and the baseline's assignment, so a failed pass cannot leave them apart.
- *The browser calls `hinted()`.* Tried: a frame with an extra field (refused, reload asked, by test); a heartbeat as the control (no read); the draft input (unchanged, by test). On `main` the Agents page keeps its pinned base while the form is touched (`useAgentsPage`: `base = touched ? pinned : newestRevision(...)`), and any batch `changed` frame already refreshed the settings read, so the page meets nothing new.
- *No protocol change.* Tried: an old tab against this server. It fails `validate('LiveFrame')` on the first frame and asks for a reload.

Each behaviour was broken once and its test failed: the frame sent on every pass, the baseline never moved, and the browser's hint removed. Each was restored from a copy.

**Siblings, by search** (`grep -rn "LiveFrame" --include=*.ts --include=*.tsx`, generated files apart): `contracts/src/live.ts` and `testing/live.ts` (changed), `intake-server/src/live/routes.ts` (changed), `frames.ts` (validates any frame; no change), `frontend/.../LiveUpdates.tsx` (changed), `frontend/src/test/app-feature.tsx` (relays frames a test sends; no change), `intake-server/tests/operations/operations-recovery.functional.test.ts` (reads frames by type and ignores others; no change).

**PR-D2b3 review round 1 (GPT-6.2-Sol, read-only, on `35255d196`): changes requested.** No blocking finding in task 15's code. Two blocking findings in the plan, one minor.

1. The plan gave two answers for a poll that completes a sign-in as its dialog closes: the spec released the unused hold, and task 18 sent nothing after the close but a cancel. Fixed in the plan: each hold has one owner. A hold the dialog has at the close is released then; one a poll in flight hands the browser afterwards is released once, when the answer arrives; one whose answer never arrives expires after an hour. Decision 13, the app-settings requirement with a scenario, task 18's tests and task 9's close-and-reopen test now say the same.
2. The shared-vm-execution requirement said any pending login this database started is replaced, while decision 13 and task 16 kept a login today's dialog started. Fixed: the requirement is limited to a held sign-in's login, both refusals are in the spec with a scenario each, and task 16's outcome names them.
3. (Minor) The live spec's committed-save scenario promised a frame even when the pass replaces `ready`. The scenario is qualified and one is added for that pass. No socket test covers it: both commits must land between two passes a second apart, which a test cannot place without reaching into the pass. Listed in the PR's "Not covered".

Impact check, before round 2: the fixes are plan text. Searched the change for "final poll" (three places, all now agree) and for "expired" in the sign-in requirements. The guest behaviour the reworded text describes for a late poll or cancel of a replaced login (answers expired, leaves the pending login) is what task 16's code and tests do in its own branch.

**PR-D2b3 review round 2 (GPT-6.2-Sol, read-only, on `44e8f8726`): changes requested.** Again no blocking finding in task 15's code. Three blocking findings in the plan text and two minor.

1. The close-and-reopen scenario still said a late answer is ignored, beside the new scenario that releases a late hold. One rule now covers both: a late response changes no dialog and never the draft, and a hold it carries is released once, whether or not a dialog is open.
2. The lost-cancel scenario and the state table's row did not name the held flow, so they included a login today's dialog started. Both now name `start_sign_in_hold` and a held sign-in's login.
3. The requirement said the old login is ended at the provider, and the task said a failed provider cancel still starts the new one. The requirement now says the guest asks the provider, abandons the login either way and starts the new one, with a scenario.
4. (Minor) Two live scenarios' preconditions tightened: the new batch must enter the socket's tracked streams, and an uncommitted save suppresses only the `agent_settings` frame.
5. (Minor, weak test) The browser test would pass with the refresh alone. A test now checks that a command with no revision is held from the moment the frame arrives until a read started after it settles; removing `noteHint` from the handler's path fails it.

**The same class twice.** Rounds 1 and 2 both found one rule stated differently in two artifacts of the plan revision. The cause is the same each time: I wrote each of decisions 8 and 11 to 13 into the design, a requirement, its scenarios, a task's test list and a table row, by hand, and fixed a finding only where it was reported. Before round 3 I read every statement of each rule side by side, using this list, and fixed what differed:

| Rule                                         | Stated in                                                                                                                                                                   |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What a start replaces, and what it refuses   | Decision 13; state table "Pending device login"; failure table; verification table; shared-vm-execution requirement and four scenarios; task 16 outcome and tests; proposal |
| The provider's cancel is best effort         | Decision 13; shared-vm-execution requirement and scenario; task 16 tests                                                                                                    |
| A late poll or cancel of a replaced login    | Decision 13; shared-vm-execution scenario; task 16 tests                                                                                                                    |
| What the browser sends after a dialog closes | Decision 13; app-settings "Closing a sign-in dialog drops its work" and three scenarios; task 18 tests and 18.3; task 9's test                                              |
| When a frame is sent                         | Decision 11; state table; live-updates requirement and five scenarios; task 15 tests; verification table                                                                    |
| What a change elsewhere does to the page     | Decision 8; failure table; app-settings requirement and four scenarios, and the three older scenarios reworded; task 17 tests                                               |

Impact check, before round 3: plan text and one added test. The test file's other cases are unchanged.

**PR-D2b3 review round 3 (GPT-6.2-Sol, read-only, on `3f9e1fdae`): changes requested.** No blocking finding in task 15's code. One blocking finding in the plan and one minor.

1. Decision 8 did not say how much a settled save accounts for. Tab A saves revision 11, loses the answer and edits again; tab B saves 12; Try again settles A at 11 and the read shows 12. The own-save scenario read as "no banner", which would put A's edit on B's settings. This is a missing rule, not a rule stated two ways: a save accounts for exactly the revision its answer or receipt names, settling moves the base there and no further, and a later revision is a change elsewhere. Decision 8, the state table's "Draft base revision" row, the requirement, a new scenario and task 17's tests now say it.
2. (Minor, weak test) The new browser test does not hold a read started before the frame and resolve it first. `useFreshRead`'s own tests cover a read in flight at a hint, and the frame reaches it through the same `noteHint` call as `changed`, so no defect is missed. Listed in the PR's "Not covered".

Impact check, before round 4: plan text only. Read the rule against decision 8's other bullets, the 412 path (reaches the same state; the base does not move) and the failure table's rows for a save; they agree.

**PR-D2b3 review round 4 (GPT-6.2-Sol, read-only, on `a664342b4`): changes requested.** No blocking finding in task 15's code. One blocking finding in the plan and one minor.

1. Decision 13 said a poll for a login "no longer pending" answers expired, which read as covering a login that completed into a version, against decision 7's rule that a lost answer's next poll gets the same version. The expired answer is now limited to a login that was abandoned or replaced and never completed, and a completed login's replay is stated in decision 13, a scenario and task 16's tests. The guest code already answers a completed login before it looks at the pending one.
2. (Minor) The uncommitted-save scenario's last clause now carries the `ready` exception.

This is the fourth round whose only blocking finding is the plan text for tasks 16 to 18, which this PR does not build. Each of those tasks has its own delivery PR and review, where its plan text is read against its code. The bar for this PR from round 5 on: a plan statement blocks only if it contradicts task 15's code or would break the spec sync; other disagreements in the text for tasks 16 to 18 are fixed in the PR that builds the task.

**PR-D2b3 review round 5 (GPT-6.2-Sol, read-only, on `c431c29fb`, narrowed bar): changes requested.** No finding in the code. One blocking finding against the bar: the live spec's uncommitted-save scenario said the pass sends no `agent_settings` frame at all, while the code rightly sends one for an earlier committed revision the socket has not read. The scenario, the verification table and task 15's test list now say a revision is never announced before it commits. Two out-of-scope items: decision 13's close rule now carries "when it knows of a login still pending" (task 18); the overlap error with `bi-034-catch-version-skew-early` is the one task 12.2 already owns.

**PR-D2b3 review round 6 (GPT-6.2-Sol, read-only, on `8f3304183`): clean, no blocking finding.** Merged as #976 (`e16f9ec24`) after its CI passed, the intake Integration and Functional jobs included. Two items carried into PR-D2b4: a comment in `settings.service.ts` that sat above the constant instead of the function it describes (moved), and the reload requirement not saying that nothing is reported while the page's own save is unsettled (requirement and task 17's tests now say it).

## 2026-12-17 — Design asks from Mitch after the canvas review

- The Screens board for Settings › Agents now shows the S2/S3 design (canvas v353). Against it Mitch named four styling gaps in the built cards, added as task 18.5: a light border under the card's top strip, the strip darker when the switch is off, the grey uppercase field labels, and no separator above the Default provider row. He agreed they go into #975.
- A manual read of the model list (board S9) is design decision 14 and task 19, with its own pull request after #975. He agreed it joins this change.
- The S3 board's "changed elsewhere" state was redrawn to decision 8's reload rule. The two authentication modal boards on Screens still show a Save inside the dialog; S3's check then "Use this …" is what this change builds.

## PR-D2b4 (task 16): scope, bar and the pass before review 1

**Scope.** The guest's `CodexAccount`: a `start_sign_in_hold` from the database whose own held login is pending cancels it at the provider as best effort, abandons it and starts a new one; a late poll or cancel naming the replaced login answers expired and leaves the pending one. Plus the plan additions above. **Non-goals:** the browser's clean-up removal (task 18), the reload rule (17), Read again (19). **Bar:** blocking is a start that ends another database's login or one today's dialog started; a replaced login that can still complete into a version; a completed login that stops answering its version; a pending login the new rule leaves unable to be replaced by its owner. Plan text for tasks 17 to 19 blocks only where it contradicts this PR's code.

**16.1, confirmed by reading.** `perform` answers a completed login's poll from `completedVersion` before it looks at the pending login, so replay is unaffected. `performPending` refused every start. The expiry timer and staging home are cleared by `abandon()`. The server's start (`codexHoldCommand`) sends each start under its own idempotency key through `mutateCredential`; its only check before sending is the hold capacity, which counts holds, not pending logins. Nothing there refuses a second start, so no server change.

**What changed.** `replaceLogin` (cancel in a try, `abandon()` in its finally, then `startLogin(false, ownerId)`), reached from `performPending` when the pending login is a held one of the caller's database. One more case there: a hold poll or cancel from that database naming another login answers expired. `ownFlow` now reads the same `ownHold` value.

**Impact check.** Readers of `performPending`: only `perform`. Sibling rule: today's dialog (`start`, `status`, `cancel`) is unchanged, and its pending login still refuses both kinds of start. Order: the replacement runs before the expiry check, so an expired own login is replaced directly instead of answering expired to the start. State: `pending`, its timer and staging home are set by `startLogin` and cleared by `abandon()`, both inside the one guest action that `busy` serialises. The server maps an expired answer to a cancel or poll as before.

**Adversarial pass.** Tried by test: replacement with two login IDs; the old login approved but never polled; the provider's cancel failing; another database's start; a start while today's dialog is pending; a late poll and cancel for the replaced login, and another database asking about either; a completed login polled again while a new one is pending. Tried by reading: a start while the own login is past its deadline; two starts in a row; a start from a restarted guest with no pending login. Four mutants each failed a test and were restored from a copy: replacing a login today's dialog started, replacing any owner's login, the late-poll case removed, the failed cancel not caught. Found while writing: the first version left a late cancel for the replaced login refused with an error; it answers expired.

**Checks** on the staged content: `typecheck:intake`, `lint:tests`, `lint:unused`, `lint:readability`, `format:check`, `lint:markdown`, `test:known-issues`, `test:intake`, `openspec validate --strict`, and `pnpm db:intake test:files src/agents/credential-routes.integration.test.ts`. Not run: the full PostgreSQL and process tiers (CI), and no real VM: the guest image takes this change at task 11.1's refresh, which needs Mitch's go-ahead.

## 2026-12-17 — PR-D2b2 (task 17): the reload rule, and the pass before review 14

`main` at `12ecba720` (PR-D2b3 and PR-D2b4) is merged into the branch. Three plan files conflicted: `design.md` and `tasks.md` take main's side, and this file keeps both sides.

**17.1, the search.** In `frontend/src`: `grep -rnE "\bboth\b|readingInUse|ownVersions|onCredentialConflict|changedElsewhere|\.seen\b|seen:|unread|sentVersions|'conflict'|rebaseDraft|versionAfter|unreadSaves|SentVersion"`. Every match that belonged to the merge, and what became of it:

| Match                                                                                                                                                                                                        | Outcome                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `page-draft.ts`: `CredentialDraft.seen` and `.unread`, `SentVersion`, `unreadSaves`, `ownVersions`, `versionAfter`, the per-credential `changedElsewhere`, `rebaseDraft` with its `both`, `credentialDrafts` | Removed. `changedElsewhere` is now the page's one fact. `editsOnTop` keeps what `rebaseDraft` did for the page's own save only. |
| `useAgentsPage.ts`: `both`, `unrebased`, `conflictUnread`, `sentVersions`, `inUseReads`, `onCredentialConflict`, the rebase in `afterConflict`, status `conflict`                                            | Removed. New: `conflicted`, and the revision a save produced (`appliedAt`, and `revision` on a saved outcome).                  |
| `AgentsPage.tsx`, `AgentsSection.tsx`: `onCredentialConflict` wired to the status hook's `reread`                                                                                                            | Removed, with `reread`.                                                                                                         |
| `CardCredential.tsx`: `seen: seenNow(…)`                                                                                                                                                                     | Removed, with `seenNow` and the status hook's `recorded`.                                                                       |
| `PageSaveBar.tsx`: `both`, `readingInUse`, the `conflict` state and Show it                                                                                                                                  | Replaced by the changed-elsewhere bar: the message, Save changes unavailable with its reason, Reload.                           |
| `FieldMark.tsx`: "Changed in both places", `changeMark`                                                                                                                                                      | Removed; the mark is the dot.                                                                                                   |
| `ProviderCard.tsx`, `ProvidersAndSteps.tsx`: `bothPlaces`, `ownVersions`, the `inUse` prop                                                                                                                   | Removed.                                                                                                                        |

The other matches (Capture's save queue, Batch defaults, the operator's review model, media uploads, shared UI) are other features and are untouched.

**Departures from the plan as written.**

- A refused save sets the state at once and does not wait for its read. Decision 8 said the conflict "reads the settings again and reaches the same state"; a failed read would have left the page with a draft it could not save and no message. The decision and the state table now say this (`conflicted`).
- A save that can no longer be proven keeps its Reload as it was: edits made after it was sent stay on top of the read. It names no revision, so decision 8's "the read's revision is never taken as the base while the draft has unsaved changes" cannot be applied to it; the fields the operator did not edit since take the read's values, so nothing saved elsewhere is overwritten unseen. Decision 8 records it.
- The both-places behaviour of #964 no longer exists, so this PR fixes that issue: its TODO is removed and the PR says `Fixes #964`.

**Impact check of the change.**

- *Readers:* `useAgentsPage`'s result is read through `AgentsPageContext` by `PageSaveBar`, `FieldMark`, `ProviderCard`, `CardCredential`, the subsection forms and `LeavePrompt`. Each was read for `both`, `readingInUse`, `ownVersions` and the `conflict` status; the typecheck then found none left.
- *Siblings:* Batch defaults and Capture have conflict handling of their own, by design different (a batch's autosave). Not changed.
- *Order:* `afterConflict` sets the state and reports to the navigation guard before it starts its read, so a read that never answers leaves a page that still says what happened.
- *Set and cleared:* `conflicted` is set only in `afterConflict`, and cleared in `edited` when the draft has nothing unsaved, in `afterSaved`, in `discardDraft` (Discard, Reload, leaving). The page unpins (`touched` false) in the same place `edited` clears it, so a clean page follows the next read.
- *Tests and docs:* `frontend/ARCHITECTURE.md` rewritten for the rule; the six card tests and seven page tests of the merge are removed and replaced.

**Adversarial pass (mine).** Tried, by test unless said:

- a newer read with nothing unsaved (follows, no message) and with one edit (message, Save unavailable, values kept, Reload opens the newer settings);
- a refused save, then Reload; a refused save whose read fails, then a Reload that fails, then one that works;
- an edit set back after the refusal (no message, the page shows the newer settings);
- a held key under a refused save: kept until Reload, which releases it once;
- leaving and returning while the message shows;
- a lost save settled as saved with another tab's save after it, with and without an edit made meanwhile; Save pressed while the message shows sends nothing;
- the page's own confirmed save followed by its own notice (no message; the sequence test's notice step);
- by reading: a notice that arrives while a save is in flight (`frozen` is set, so nothing is said until it settles), and a read older than the one shown (the shared read never goes back).

Found and fixed while doing it: the sequence model first required the message after an unprovable save's Reload, which is the departure above; and the "Saved" announcement had to stand through the page's own notice.

The page's sequence test now checks six rules over edits, saves, lost answers, refusals, other tabs' saves and the notices of them. At `TEST_PROFILE=ci` it ran 300 seeds and required three ways to the message to be reached (a notice, a refused save, Reload out of it). The fourth, a lost save with another after it, was too rare to require, so two hand-written tests walk it.

**Checks on the working tree before the commit:** `pnpm typecheck`, `lint:frontend`, `lint:unused`, `lint:tests`, `lint:readability`: pass. `pnpm test:frontend`: 305 files, 3,273 tests passed, 1 expected failure.

## 2026-12-17 — PR-D2b2 (task 18): one view of each credential, the dialog's short close, and the card, bar and dialog styling

**18.1 search.** `grep -rnE "inPlace|\.reading\b|CredentialsInPlace|VersionInUse|values\.credentials|credentials\[|heldCredentials|credentialChanges|credentialsSaved|signInChanged|\bsaved=|removable=|inDraft"` over `frontend/src`, tests and fixtures left out. Every match, and what the task did with it:

| File                                                                 | What it reads                                                                      | Now                                                                                                                 |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `settings/agents/credential-view.ts` (new)                           | The draft's change, the applied save's change, the status, `reading`               | The one place that combines them                                                                                    |
| `settings/agents/useAgentsPage.ts`                                   | `credentialStatus`, `frozen.values.credentials`, the draft                         | Builds the view's inputs (`credential()`); `expiredNow` reads the view; `afterSaved` compares with `sameCredential` |
| `settings/agents/page-draft.ts`                                      | The draft's credentials, to build the request, name the changes and list the holds | `changesSince` compares with `sameCredential`; the rest build requests and are not readers of what is in place      |
| `settings/agents/CardCredential.tsx`                                 | Was `inPlace`, `pendingCredential` and `reading` props, each combined here         | Renders `credentialButton(view)`; Undo and Sign out read `view`                                                     |
| `settings/agents/CardCredentialDialog.tsx`                           | Was a `saved` prop and its own `removable` rule                                    | `view.inPlace`, `removable(view)`, `view.drafted`                                                                   |
| `settings/agents/ProviderCard.tsx`                                   | Was the pending change and hold, worked out from props                             | `credentialNow()` returns the view's `pending` and `hold`                                                           |
| `settings/agents/AgentsPage.tsx`                                     | The dropped keys for the leave prompt                                              | Names a held one from `page.credential(...).hold`                                                                   |
| `settings/agents/ProvidersAndSteps.tsx`                              | `credentials[provider]`                                                            | A prop pass-through of the card's credential element; no rule                                                       |
| `settings/AgentsSection.tsx`                                         | `providerStatus.inPlace`, `credentialsSaved`                                       | Passes the status and `reading` to the page as `credentialStatus`; starts the fresh read after a save               |
| `agents/useProviderStatus.ts`                                        | Owns `inPlace`, `reading`, `credentialsSaved`, `signInChanged`                     | Unchanged: it is the status input, and the pill's own source                                                        |
| `agents/CredentialCheckDialog.tsx`, `agents/ChatGPTSignInDialog.tsx` | `saved`, `removable`, `inDraft` props                                              | Unchanged props, now fed from the view by `CardCredentialDialog`                                                    |
| `agents/useCredentialCheck.ts`, `agents/useChatGPTSignIn.ts`         | `inDraft`: the hold the draft already uses                                         | Unchanged: which hold not to release                                                                                |
| `review/records/PartEditor.tsx`, `TemplateEditor.tsx`                | `saved=` props of record editors                                                   | Unrelated: not credentials                                                                                          |

**Departures from the plan.**

- The view's inputs and readers are narrower than decision 12's table said; the decision now says how (the pill stays the status read's own; the "save in flight" input is only the last applied save's change while its read is out).
- An **Undo** link beside each pending note is new. Rule 2 (every drafted change can be taken back without discarding the page's other edits) had no control for a drafted removal or sign-out once its dialog closed. It is not on the design canvas.
- The sign-in dialog's close is one cancel and nothing else, as decision 13 allows. The module-scoped queue, the final poll, the cancel retries, the lost-start clean-up and `resetCodexQueue` are removed. The `TODO(#974)` at the lost-start site went with that code; the one in `useCredentialCheck.ts` stays, and #974 stays open for it.
- `src/test/credential-vm.ts` now replaces the pending login on a start, citing `performPending` and `replaceLogin`, and answers a poll or cancel of a replaced login as the guest does.
- 18.6 needed less than the task implied: the four dialogs already carried the boards' numbered steps and notes (`CredentialSteps`, and the ChatGPT dialog's own steps) from this PR's first commit. Mitch was looking at the app from `main`, which does not have them yet. What changed: the steps' `code` words get the boards' chip style; the three shape refusals and the provider's refusal now point back to "the instructions above", as the boards do; the ChatGPT dialog's waiting line says what happens after approval. Kept from this change instead of the boards: "Use this …" after a check, and "Nothing saved has changed" in place of the boards' "The saved token is unchanged", which is wrong when none is saved. The field label keeps the shared `TextField` style and not the boards' uppercase label.
- 18.7: `StickyFooter` gained `span="window"` (fixed across the window, content on `PageContent`'s width and padding, a spacer of its height in the page). The Settings fixture page now uses the app's `Main` and `PageContent` and not a wrapper of its own, so the bar is measured against the real page margins.
- 18.5: `HelpButton` gained an `info` variant (the design's "i", no filled disc). The sign-in help moved from the sign-in row to beside the credential button, as the board has it.

**Impact check of the change.**

- *Readers:* `useAgentsPage`'s result (`credential`, replacing `pendingCredential`) is read through `AgentsPageContext`; the typecheck and `lint:unused` found no reader of the removed names. `StickyFooter`'s other users (`ReadyToAdd`, `DecisionPanel`, the component gallery) keep the default column span. `HelpButton`'s other users keep the default variant.
- *Siblings:* the token and key dialog (`useCredentialCheck`) keeps its own clean-up for a lost check (#974); it has no guest-side replacement rule to lean on, so decision 13 does not apply to it. `releaseHold`'s new `resend` argument defaults to always, so the page's and the check dialog's releases are unchanged.
- *Order:* the sign-in start now waits one microtask after mount; a close in that gap sends nothing. A close clears `starting` before it sends its cancel, so an answer that lands after it is ignored.
- *Set and cleared:* `appliedUnread` (already in the state table) is the only stored input of the view; nothing new is stored. The fixed bar publishes its height as before and removes it on unmount, so the page's spacer collapses with it.
- *Layout:* the card now clips to its rounded corners (`overflow: hidden`) for the strip; popovers are portaled and were checked in a browser at 1440 and 390 px. No ancestor of the bar has a transform, filter or containment that would capture a fixed element.
- *Tests and docs:* `frontend/ARCHITECTURE.md` and `frontend/TESTING.md` updated.

**Adversarial pass (mine).** Tried, by test unless said:

- after a confirmed save that put a key in place or removed it: the button before the fresh read lands, when the read fails, and when a second save lands first (the page sequence test's rule 7; hand-written: "after a saved sign-out, the button waits…");
- Undo of a drafted sign-out, of a drafted removal and of a checked key with other edits unsaved (the other edits stay, the hold is released once);
- the sign-in dialog closed while pending, while a start is out, while a poll is out that then finds the sign-in held, after a lost start, and while the worker says busy; reopened at once after each;
- a release that is refused or lost with the dialog open (resent, up to three times) and closed (not resent);
- a start of B while A is pending in the test model, then A's late poll and cancel;
- in a browser, measured: the bar at 1920, 1440, 900 and 390 px (spans the window; its text starts at the nav column's left edge and Save ends at the content's right edge; the last section clears it at the end of the page), and a help popover that opens past the card's edge.

Found and fixed while doing it: the test fixture page had margins of its own, so the bar did not line up there (it now uses the app's layout); a style assertion on `transparent` did not hold in jsdom (asserted as not the darker ground).

The page sequence test now checks eight rules; rules 7 and 8 are decision 12's. At `TEST_PROFILE=ci` it must also reach an Undo, a waiting button and a failed status read. The sign-in dialog's sequence test checks six rules of decision 13.

Mutants, each run once and restored from a copy: the view ignoring `reading` (killed by the sequence test and the unit table); a change the applied save carried still pending (unit table); no cancel at close (five hand-written tests); a release resent after close (the dialog's sequence test); the off strip not darker (the styling test).

**Left weak, on purpose (non-blocking):** the dialog's sequence test does not itself require the one cancel at close; the hand-written tests do. The page sequence test did not catch the second mutant. Both go in the Testing known issue filed at this PR's merge, with the route-level gap carried from #977.

**Checks on the working tree before the commit:** `pnpm typecheck`, `lint:frontend`, `lint:unused`, `lint:tests`, `lint:readability`: pass. `pnpm test:frontend`: 306 files; 3,293 passed and 10 failed on a machine at load average 36, nine of them 5-second timeouts in unrelated files; the tenth was a wording pin this task changed. After the fix the nine files passed alone (226 tests).

## 2026-12-17 — PR-D2b2: review round 14, the rule its findings share, and the pass before round 15

**Round 14** reviewed `f02aac134` and found four blocking problems.

| # | Finding                                                                                                                                     | Fix                                                                                                                                                                                                             |
| - | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Undo was offered for a credential change that a save of unknown outcome carried. Try again then applied a change the card no longer showed. | The view takes what that save carries (`sent`) and answers `undoable`. The card's Undo and the dialogs' offers to drop a drafted credential follow it. A change drafted after the save was sent keeps its Undo. |
| 2 | After settings saved elsewhere were read, the cards still acted on the credential status from before them.                                  | When the settings read moves to a revision this page did not save, `AgentsSection` asks for a fresh status read for both providers, and the buttons wait for it.                                                |
| 3 | After a confirmed save of a new sign-in, a failed status read made the button offer to sign in again.                                       | The status hook reports `unread` until a read answers. While unread, the view answers from what the page's confirmed saves last did (`confirmed`).                                                              |
| 4 | A start sent by a closed dialog could reach the guest after the reopened dialog's start and replace its login.                              | Starts go out one at a time: a new start waits for the earlier one's answer, for at most 30 seconds.                                                                                                            |

Its non-blocking points are fixed in the same commit: the page sequence test keeps its rule through a failed status read; the dialog sequence test requires the cancel at close; the test model's start replaces a run-out login as the guest does (`performPending` reaches `replaceLogin` before its expiry check); and Cancel sign-in now says "Stopped waiting for that sign-in."

**Not converging by cases, so fixed by rule.** Findings 1 to 3 are the class rounds 5, 8, 10 and 13 found: a part of the page decided from a status read older than something the page already knew. Decision 12 now states the rule (what the page's own saves established stands until a status read that answered after them says otherwise) and the view takes every input the rule needs: `applied`, `sent`, `confirmed`, `reading`, `unread`. Finding 4 is decision 13's class (two requests for one login passing each other); its rule is now a rule of the dialog's sequence test, not one more case. Mitch is told in the PR and the session report.

**Departures from the plan.**

- Finding 4's reviewer suggested an ordered attempt identity kept by the guest. That needs a guest change and another image refresh, out of proportion here. The browser sends starts one at a time instead. Two tabs can still pass each other; the replaced dialog then reads its next poll as expired and offers a new code, as decision 13 already says.
- The start out is module state of `useChatGPTSignIn`, not React or query state. The dialog that sent it has unmounted by the time the next one needs it, and the tests render the dialog without the app's providers. The module owns it, clears it when the start settles, and exports a reset for tests.
- `AgentsSection` syncs the status read with the settings revision in an Effect. The revision arrives from the live socket's refetch, not from an event in this component, so there is no handler to do it in. The Effect names the two systems, is guarded against running twice, and reads its callback through a ref.

**Impact check of the fixes.**

Searches (over `frontend/src` and `frontend/tests`, test files left out) and what each match needed:

| Search                       | Matches                                                                                                             | Follows the fix?                                                                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `credentialStatus[=:(]`      | `AgentsSection.tsx` (the one caller), `AgentsPage.tsx` and `useAgentsPage.ts` (types, one reader)                   | Yes: the caller passes `unread`; the type requires it, so a missed caller fails the typecheck.                                                       |
| `onSaved[=:]`                | `AgentsSection.tsx`, `AgentsPage.tsx`, `useAgentsPage.ts`; the Processing workspace's own `onSaved` is another prop | Yes: all three call sites in `useAgentsPage.ts` pass the revision (null when the save can't be proven).                                              |
| `\.reading\b\|\.unread\b`    | `credential-view.ts` (button), `useProviderStatus.ts`, `AgentsSection.tsx`                                          | Yes: `reading` still only makes the button wait; `unread` only chooses between the status and `confirmed`.                                           |
| `pending [!=]== 'none'`      | Four in `credential-view.ts`                                                                                        | Yes: Undo and the dialogs' drop offers moved to `undoable`; the other three are the button and `keepsCredential`, which a sent save does not change. |
| `sendStart\|action: 'start'` | `useChatGPTSignIn.ts` only (the others are inventory rounds)                                                        | Yes: one start path, and both its first send and its busy resends go through the one gate.                                                           |
| `credentialsSaved`           | `AgentsSection.tsx` (after a save, and now after a revision saved elsewhere), `useProviderStatus.ts`                | Yes.                                                                                                                                                 |

- *Readers:* `CardCredential` and `CardCredentialDialog` read `undoable`; `credentialButton` and `removable` are the only readers of `inPlace` outside tests. `providerStatus.inPlace` has one reader, `AgentsSection`.
- *Siblings:* the model lists can also be stale after a credential change elsewhere. They are keyed by credential version and are task 19's (Read again), so this fix leaves them. The token and key dialog has no start to serialize.
- *Order:* the revision a save produced is recorded (`ownRevisions`) in `onSaved`, before the published settings reach the Effect, so the page's own save is never taken for one made elsewhere. If the live notice of the page's own save is read before the save's answer, the Effect asks for one extra fresh status read; the buttons wait a moment longer and nothing else changes.
- *Set and cleared:* three new browser-side fields, each with a row in `design.md`'s state table: `ownCredentials` (hook state, gone on leaving the page), `Settling.unread` (query cache, kept across leaving, cleared by the next read that answers) and `startOut` (module state, cleared when its start settles). After leaving and returning, `confirmed` is gone; the status is read on return, and if that read fails too the card is in the same state as a page opened with no status.

**Adversarial pass (mine).** Tried, by test unless said:

- Undo and the dialogs' drop offers with a save unsettled, for a sign-out, a new sign-in and a new key; then a change drafted after the save was sent (kept its Undo);
- a failed status read after a confirmed save that put a credential in place, and one that removed it, with each last status value (the view table), and in the page with a ChatGPT sign-in (the button signs out);
- a save elsewhere between this page's save and its status read (`confirmed` dropped, since its revision is no longer the newest);
- the settings read moving to a revision saved elsewhere, with a sign-in in place (the button waits, a fresh read is sent, and it answers);
- a reopened dialog while the closed one's start is out: answered late, failed, and never answered (the new start goes after 30 seconds);
- by reading: a start refused as busy after its dialog closed ends within one retry interval, so a reopened dialog waits at most 2 seconds for it; two waiting starts cannot both be alive, since only one dialog is open.

Found and fixed while doing it: no request times out by itself, so the first version of the gate could wait for ever on a start that never answered (now bounded, with a test); the page sequence test almost never reached a failed status read after a proven key save, so that step is now offered more often while one is unread.

The page sequence test must now also reach, at `TEST_PROFILE=ci`, a failed read after a proven save and an unsettled save that carries the draft's key change. The dialog's sequence test checks eight rules: the two new ones are one start at a time and the cancel at close.

Mutants, each run once and restored from a copy, all killed: no wait for the start out (the dialog's sequence test and a hand-written test); no cancel at close (the sequence test); a sent change still undoable (the page sequence test, the view table, a page test); `confirmed` ignored (the view table, a page test); no status read after a revision saved elsewhere (a page test); a failed read not left unread (the status hook's test).

**Left for the Testing known issue filed at merge:** the page sequence test does not itself kill the `confirmed` mutant, because its rule is that the view never shows the pre-save state, and "unknown" satisfies it. The view table and the page test do.

## 2026-12-17 — PR-D2b2: review round 15

**Round 15** reviewed `d6861de51` and found four blocking problems, in the same two classes as before.

| # | Finding                                                                                                                                                                                                                                                  | Outcome                                                                                                                                                                                         |
| - | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | With a save of unknown outcome carrying key A, drafting key B and pressing Undo cleared the field, so the card hid A while Try again still sent it.                                                                                                      | Fixed: `undoCredential` puts the draft back on the change the save carries, releases only B, and takes A out of the deferred releases. The card's Undo and the dialogs' drop offer both use it. |
| 2 | A page that opens while another tab saves can pair a newer settings revision with an older status read, and nothing reads the status again.                                                                                                              | Open: needs the status read tied to a settings revision. Put to Mitch.                                                                                                                          |
| 3 | After leaving and returning while a save's status read is out, a failed read offers Sign in for a sign-in that is in use: `ownCredentials` does not outlive the page, the read does. Unknown presence is treated as absence by the button and by Remove. | Open: same design gap as 2. Put to Mitch.                                                                                                                                                       |
| 4 | The 30-second bound let a second start go while the first was still inside the client's deadline.                                                                                                                                                        | Fixed: the bound is removed. My round 14 note was wrong that no request times out; the contract client ends each request at its deadline, so waiting for the earlier start always ends.         |

Non-blocking, fixed here: the test model's cancel and poll now look at which login is named before its expiry, as the guest's `performPending` does; the page sequence test's Undo step expects the carried change back and must reach that case.

Non-blocking, left: after a receipt-confirmed save whose settings read failed, `appliedUnread` can keep the old save's credential in the view over a later change elsewhere (two independent failures). It belongs with findings 2 and 3.

**Not converging.** Rounds 14 and 15 each found four blocking problems. Findings 2 and 3 show the rule in decision 12 cannot be kept by browser bookkeeping alone: the status read and the settings read are separate requests, and nothing says which settings revision a status answer describes. The proposal put to Mitch is to have the server stamp each status answer with the agent-settings revision it was read under, so the page uses a status only when it is at least as new as the settings it shows, and shows a neutral "status unavailable" action otherwise.

**Impact check of the two fixes.** `setCredential(…, null)` call sites searched: `CardCredential.tsx` Undo and the dialog's drop (both now `undoCredential`), and `saveRest` in `useAgentsPage.ts`, which runs only for an expired hold with no save unsettled and keeps `setCredential`. `deferredReleases` is read when a save settles; a restored hold is removed from it first, so a refusal leaves the restored draft usable. The start gate has one reader, the next start.

**Adversarial pass (mine).** By test: Undo of B over an unsettled save carrying a hold, a removal, and nothing (the sequence test's Undo step, which must reach the restore; one page test); a reopened dialog whose earlier start stays unanswered for two minutes (no second start), then answers or fails. Mutant: Undo clearing the field instead of restoring; killed by the sequence test and the page test, restored from a copy.

## 2026-12-17 — PR-D2b2 (task 18.10): the status says which settings it describes, and the pass before round 16

Mitch chose option A for round 15's findings 2 and 3: fix by design in this PR. Decision 12 has the rule. What was built:

- **Server and contract.** `credentials.settings_revision` on the provider status. `credentialStatus` reads the agent-settings revision and then the credentials in use in one transaction, revision first. A save's credential change and its revision commit together, and a removal writes an explicit row, so after any save the answer for that credential comes from the server's records and never from the guest's reused read. `provider-status.service.integration.test.ts` checks the stamp before and after a save that lands during the read.
- **Browser.** `useAgentsPage` uses the status only when its stamp is at least the newest revision the page knows of. `ownCredentials`, `ownRevisions`, `confirmed`, `reading` and `unread` are removed. While presence is unknown the button names no action, waits with its reason, and the dialogs offer no Remove or Sign out. A status older than the settings has the page ask once for a plain read.
- **Departures.** `askedFor` is a ref in `useAgentsPage`, not `AgentsSection`: the page hook is what knows the revision a save produced. The read it asks for is a plain one, so the own-save case sends one fresh read (the provider check) and at most one plain read it cancels, not two fresh reads.
- **Not on the design canvas:** the neutral waiting button ("Sign-in…" or "API key…" with "The sign-in status couldn’t be read. Check again."). Its label is the host profile's existing one.
- **Visible cost:** after every page save, the credential buttons wait until the next status read lands, usually well under a second.

**Fixtures.** Every fake status answer for a VM profile now carries `credentials` with a `settings_revision`, citing the server code: the Settings fixture page (`fakeProviderStatus(saved.revision)`), `request-targets-api.ts` (only when asked with `credentials=true`, as the route does), and the section and model tests' builders. A status with VM states and no `credentials` block is not something the server sends for a read that asks for credentials, so the tests no longer build on it; a host profile's status passes `credentials: undefined`.

**Impact check of the change (before round 16).**

- Readers of the removed fields, by `grep -rn "\.reading\b|unread|confirmed|ownCredentials|ownRevisions" frontend/src` (non-test): none left outside `appliedUnread` and `savedUnread`, which are the settings read's, not the status's.
- Readers of `view.inPlace`, by `grep -rn "keepsCredential|removable(|\.inPlace\b|onSignOut" frontend/src`: `CardCredential.remove` (reached only through `removable`, now false while unknown), `CardCredentialDialog` (`saved` copy, `removable`, and the ChatGPT dialog's sign-out offer, which now also goes through `removable`), and `expiredNow` in `useAgentsPage`, which already counted unknown as missing. The dialog's "It is saved when you save the page." line still shows while presence is unknown; it claims nothing about what is in place.
- Producers of a status answer, by `grep -rln "provider-status|providerStatus" frontend/src`: the fixture page, `request-targets-api.ts`, and the section, model, visibility and step-instruction tests. The last two build no credentials and press no credential button; they are unchanged.
- Order: the page's own save calls `onSaved` in the same update that moves the needed revision, so `credentialsSaved`'s fresh read is out before the Effect runs and no plain read is sent. When the live notice moves the settings first, the Effect's plain read goes out and the save's fresh read cancels it.
- Set and cleared: the stamp arrives and leaves with each status answer. A failed read gives no stamp, so nothing old counts as current.

**Adversarial pass.** Tried: a status read sent before a save landing after it (ignored: stamp below the needed revision); the same on a page just opened (new test); a failed read after a saved sign-in (neutral button, no second sign-in offered; Check again recovers); a failed poll with good data held (the old data gives no stamp, so nothing is offered on it); a host profile (no stamp, button still says where the credential lives); a save committing between the server's two reads (credentials newer than the stamp, the safe direction; asserted in the integration test); a plain read answered from the server's reused guest read after a removal (the removal's explicit row answers, not the guest); the dialog's sign-out over a drafted sign-in while unknown (was still offered and would have dropped the draft instead of signing out: now withheld). The page sequence test's rule 8 is new: the view is unknown, the button waits and no removal is offered whenever the landed status is older than the settings the page knows of, a read for the newer settings has been asked for, and a status new enough is shown as it is. Its status model stamps each answer with the server's revision when the read was sent and lets it land late or fail.

## 2026-12-17 — PR-D2b2: review round 16 (GPT-6.2 Sol, beac7c6de), the rule made whole, and the pass before round 17

Two blocking findings, both the class of rounds 13 to 15. This is the third round running on it, so they are fixed as one rule, not two cases. The reviewer judged the stamp sound for the server's records and named what was missing: not every reader used the decision, and the decision did not include revisions learned from save outcomes.

| # | Finding                                                                                                                                                                                                                                                               | Fix                                                                                                                                                                                                                                                                                                                                         |
| - | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A save sent, the page left and opened again on the settings and status from before it: when the save answers, the reopened page has no revision to compare, and still offers Sign out. The same after a refusal for the revision, before the newer settings are read. | The revision needed is kept per scope with the status read (`settingsAt`), not in the page. `useAgentsPage` reports every save answer that names a revision before anything else runs, mounted or not, and a revision refusal as one above the revision the save expected.                                                                  |
| 2 | The pill kept saying Signed in while the button waited; and a worker answer from a read begun before the save could be paired with the new stamp, leaving Signed in beside Sign in.                                                                                   | The gate moved from `useAgentsPage` into `useProviderStatus`: a status older than the revision needed is handed out as not read, so the pill, the key's status and each credential's presence follow one decision. Where the records say a subscription was removed, the pill does not repeat a worker answer that says signed in or saved. |

**The rule, in one place:** `useProviderStatus` hands out nothing read under settings older than the newest this browser knows of. Decision 12 and the state table carry it (the "Revision needed" row is new; `askedFor` moved to the hook).

Non-blocking, from the same round:

- The waiting reason said "Reading the sign-in status" when nothing was reading (a settled answer with the worker unavailable and no record). It now says "The sign-in status isn’t known yet."
- `design.md` still listed the view's removed `reading` answer: corrected.
- The integration test commits its save before both of the server's reads, so it cannot catch the two reads in the wrong order. Weak test; it goes in the Testing known issue filed at merge.
- Not done: tying a worker answer to the version on record for a subscription that is in use. The worker's answer names no version. A record that says in use beside a worker that says signed out is also a true state (the VM lost the sign-in), and there the pill's "Not signed in" is the thing to show.

**Impact check.**

- Callers of `useProviderStatus`, by `grep -rn "useProviderStatus(" frontend/src`: `AgentsSection` only. It now passes the settings on screen, cached ones included.
- Readers of the hook's `read`: `cardStatus`, `keyStatus`, `inPlace` and `waiting` all take the gated read. Whether the profile has an agent VM takes the held one, since that does not depend on how new the status is; without that a page opened on newer settings said "Waiting for the sign-in status".
- Readers of the page's old gate (`statusBehind`, `neededRevision`, `onStatusBehind`), by grep: none left.
- Order: `onRevisionKnown` runs right after the save's answer and before the mounted check, `onSaved` and any state update, so the fresh read `credentialsSaved` starts is out when the hook's Effect runs.
- Set and cleared: the revision needed only grows and is never cleared; a reload starts from the settings read. A revision refusal raises it to one above the expected revision, which the server is at or past. A save sent before a restore is `unprovable` and raises nothing.
- Fixtures: three section tests answered the read after a save with a status stamped at the old revision; the server would stamp it with the new one, and they do now.

**Adversarial pass.** Tried: leave during a sign-out save and return before it answers (new test: Sign out goes at once, the pill says Checking…); a revision refusal with the settings read still out (new test); a save answering after the page was left for good (the revision is still reported; new page test); a lower revision reported after a higher one (ignored); a fresh read out when the revision rises (no plain read sent); a failed read (nothing handed out, `readFailed` set); a new stamp with an explicit removal and a worker answer of signed in, for both providers (pill follows the record); cached settings older than the status (status still counts). Six mutants each failed a test and were restored from copies: save outcome not reported; refusal reports nothing; no gate in the hook; the record not outranking the worker; no read asked for when behind; the learned revision ignored. The page sequence test's rule 9 now also requires a revision refusal to raise the revision needed, and its status model applies the hook's decision to what the page reported.

## 2026-12-17 — PR-D2b2: review round 17 (GPT-6.2 Sol, f66f37569) and the pass before round 18

Three blocking findings. The reviewer judged that the shared rule converges, and named what was left: when a replay's revision enters it, which decisions read it, and how the hook treats a read that already covers it. The first two are the class of rounds 13 to 16 (a source and a reader outside the rule); the third is a duplicated request.

| # | Finding                                                                                                                                                                                                                   | Fix                                                                                                                                                                                                                                 |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A lost save, then Try again: the replay proves the new revision, but it was reported only after the read of the settings it left, so the pill kept the old status while that read was out.                                | `send` reports the replay's revision as it arrives and starts the reads of what the save changed then. `settle` starts them once, not again when the settings land.                                                                 |
| 2 | A save sent, the page left and opened again on the same settings; another tab wins and the old save is refused before the live notice arrives. The cards waited, but Save stayed enabled over settings known to be stale. | `changedElsewhere` also compares the draft's revision with the revision needed (`knownRevision`), and a refusal for the revision after leaving has the settings read again (`onNewerSettings`, renamed from `onSavedAfterLeaving`). |
| 3 | Opening the section over a stale cached status sent two plain status reads: the one opening starts, and the Effect's, which replaced it.                                                                                  | Every plain read records the revision needed when it starts, and the Effect waits for a read already out and judges it when it lands.                                                                                               |

Non-blocking, done: the replay test now holds the settings read open and checks the report and the single start of the reads; the remount test counts requests; decision 12 no longer names `readAgain`, and says `appliedUnread` waits on the settings read.

**Impact check.**

- Callers of `changedElsewhere`, by `grep -rn "changedElsewhere(" frontend/src`: `useAgentsPage` and `page-draft.test.ts`. The page's own saves leave the draft's revision at or above what they reported, so only a revision learned by an earlier page, or a refusal, can exceed it.
- Callers of `onSaved` in `useAgentsPage`, by grep: the replay's answer, the after-leaving branch, `savedUnread`, and `afterSaved` (from `settle` and from Reload). The first four share one guard within a `settle`; Reload's call is a later act and still starts its own reads, as before.
- `onSavedAfterLeaving` by grep: renamed everywhere (`AgentsSection`, `AgentsPage`, two test harnesses); older notes keep the old name as history.
- Order: the replay's report runs before the awaited settings read; the after-leaving branch then finds the reads already started.
- The Effect: a failed read clears `behind`, so nothing loops on failures; a fresh read still suppresses the plain one; a read out when the revision rises is followed by one more, only if its answer is older.
- Sequence test: the harness passes what the page reported as `knownRevision`; all rules hold at the ci counts.

**Adversarial pass.** Tried: the replay with its settings read held open (reported at once, reads started once, again not started when the settings land); the replay whose settings read fails (still once); refusal after leaving (settings read again, revision raised); a page reopened with a draft under a known newer revision (asks for a reload; unit test); remount over a stale status (one request, also when its answer is older still); a poll out when the revision rises (not replaced; one more read after it lands). Six mutants each failed a test and were restored from copies: replay not reported early; reads started twice; refusal after leaving reads nothing; known revision ignored by Save; a read out not waited for; a started read not counted. The fifth first survived because the test checked too soon; it now waits 25 ms of real time before counting.

## 2026-12-17 — PR-D2b2: review round 18 (GPT-6.2 Sol, 04b599220), Mitch's choice of the pair rule, and the pass before round 19

Two blocking findings. The second was the class of rounds 13 to 17 for the sixth round, so I stopped and put three options to Mitch: make the cards wait for a consistent pair of reads; patch the two and merge; or patch and keep reviewing. **Mitch chose the pair rule (2026-12-17)**, with one more round, after which anything that needs an uncommon race becomes a known issue.

| # | Finding                                                                                                                                                                                                                                                                      | Fix                                                                                                                                                                                                               |
| - | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Two tabs: this tab's fresh status read is out under revision 8, another tab saves 9, and the section is left and opened again. The read that opening starts is discarded for the fresh read's answer, yet counted as asked for revision 9, so the cards stayed on Checking…. | A plain read counts for the revision needed when it started only once its own answer becomes the status (`readAndRecord`'s `adopted`).                                                                            |
| 2 | Lost reply, then Try again: the replay's status read can land before the settings read, so the pill said "Key saved" beside "New key · unsaved".                                                                                                                             | The pair rule, in `useProviderStatus`: nothing is handed out while the settings on screen are older than a revision a save told of. The row looks as it does while the save is in flight until the settings land. |

**The pair rule replaces a narrower behaviour.** A save known to have applied whose settings could not be read (`savedUnread`) used to show the new status at once. It now keeps the rows waiting until Reload reads the settings; the Save bar already asks for that Reload. The note line still drops "unsaved" at once, since that is the page's own knowledge.

Non-blocking, done: the wait in the read-out test uses fake timers; `frontend/ARCHITECTURE.md` names the known revision where it defines `changedElsewhere`.

**Impact check.**

- Readers of the hook's gated `read`: `cardStatus`, `keyStatus`, `inPlace`, `waiting`. The profile kind still takes the held read.
- Who brings the settings up to a revision a save told of, for each source of one: a saved answer with settings (`publish`); a replay (its own settings read, then `publish`); `savedUnread` (Reload); a refusal on an open page (its reread); any answer after leaving (`onNewerSettings`). A failed settings read leaves the rows waiting beside the banner that offers Retry.
- `readAndRecord` callers, by grep: the status query (passes `adopted`) and the fresh read (does not; fresh reads are not counted by `askedFor`).
- Tests that assumed the status alone was enough: three hook tests now also move the settings; one section test now reloads.
- Sequence test: rule 9 and the harness's status model require the settings shown to be as new as what the page reported.

**Adversarial pass.** Tried: status new and settings old (waits), then settings land (shown); settings new and status old (waits, one read); the replay with the status landing first (Checking…, never "Key saved" beside the unsaved note); `savedUnread` then Reload; the discarded mount read under a fresh read's older answer (one more read, then shown); a read out when the revision rises; remount over a stale status. Three mutants each failed a test and were restored from copies: the settings side of the pair ignored; a discarded read still counted; an adopted read never counted.

## 2026-12-17 — PR-D2b2: review round 19 (GPT-6.2 Sol, d99020751), the last planned round

One blocking finding, and two that are not.

| # | Finding                                                                                                                                                                                                                                          | Outcome                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | One tab, one lost Save reply: this tab's own live notice brings settings and status at the new revision, so the pill says "Key saved" while the note still says "New key · unsaved" and the help says sessions keep the previous key until Save. | Fixed. Not a race, so it does not fall under the last-round bar. The credential view has `unconfirmed`: a pending change carried by a save whose request has ended without an answer. The card's note says "New key · save not confirmed" (or "Sign-out" / "Removal · save not confirmed"), and its help says the change may already be in use. While the request is still out the note stays "unsaved". Undo, the hold and Try again are unchanged. |
| 2 | Two tabs: a status poll under another tab's newer revision lands before this tab's settings refresh, so the card briefly shows the old method beside the new pill.                                                                               | Known issue #1008 (Medium, S), with `TODO(#1008)` at the gate. It needs two tabs and a read order, which the last-round bar leaves for follow-up.                                                                                                                                                                                                                                                                                                    |
| 3 | The sequence test's status model compared the stamp with what the page reported, not with the settings shown; the state table's `askedFor` row did not say "adopted".                                                                            | Both corrected.                                                                                                                                                                                                                                                                                                                                                                                                                                      |

**Impact check.** `credentialView` callers, by grep: `useAgentsPage` (passes `sending`) and its unit test. Readers of the view's fields: `ProviderCard` (note and help, now `unconfirmed`), `CardCredential` and `CardCredentialDialog` (unchanged: `undoable`, `pending`, `hold`). Other places that say "unsaved": the Save bar and the leave prompt count changes and already word an unsettled save separately. Two section tests asserted the old note for a save with no answer and now assert the new one.

**Adversarial pass.** Tried: the request still out (note stays "unsaved"); a second key drafted over the carried one (the new draft is "unsaved", and Undo returns to the carried key, shown "save not confirmed"); a carried removal; the save later known applied (nothing pending); Try again answered (note goes). Two mutants each failed a test and were restored from a copy: never unconfirmed; unconfirmed while still sending.

**Confirming rounds (GPT-6.2 Sol, 86913dfde and 960d31fa5).**

- On 86913dfde: pressing Try again put the note back to "unsaved" while the retry was out, because a retry counted as a first send. The page now remembers that the unsettled save already ended once with no answer (`answerMissed`), and a retry or Reload does not undo it. Fixed in 960d31fa5; the regression also opens the help and holds the retry's answer open.
- On 960d31fa5: once the retry's receipt arrives the save is confirmed, yet the note said "save not confirmed" until the settings read finished; and `answerMissed` had no row in the state table. The receipt now sets `appliedAt` on the open page at once, so the carried change stops being pending while the page stays busy, and the state table has the row. Round 18 had suggested the same use of the receipt; the pair rule covers the pill, and this covers the note.

Mutants, each failed a test and restored from a copy: a retry treated as a first send; the receipt not marking the save applied.

- On f681d1cd1: **no blocking findings.** Two Low ones, recorded: the leave dialog says the settings "couldn't be read back" while that read is still running after a retry's receipt (#1010, `TODO(#1010)` in `LeaveDialog.tsx`); and the lost-reply regression's receipt makes the file's catalogue mock throw (in #1011, with the other weak tests of this PR and #977).

PR-D2b2 is marked ready on the commit after f681d1cd1, which changes only this note, the task ticks and the `TODO(#1010)` comment.

**The deep profile, first run on this PR (CI, 08af6ba1b).** Every round's brief said the deep profile was not run, and it should have been run before the PR was marked ready: the Deep workflow's Frontend job failed in the page sequence test. Both failures were in the test's model, at sequences only the deep seed counts reach, and the page was right in both.

- Seed 361: another tab removes the key, this page's save is refused for the missing key, and another tab then adds a key. The page still shows the server's refusal, which the model called stale because it judged by the agent VM as it is now. The model now also accepts a problem that stands on what the server read when it last answered this page (`judged`).
- Seed 2447: while a save is out the operator sets a field back to its saved value; the save is then refused for its revision, and another tab's settings hold a different value. `afterConflict` judges the draft before it reads the newer settings, finds nothing unsaved and follows them, as designed. The model still counted the set-back value as an edit; it now drops such values when the save out is refused for its revision.

The file passes at the deep profile (8 tests) and at the ci profile. Lesson recorded for the remaining PRs of this change: run the changed sequence tests at `TEST_PROFILE=deep` before marking ready.

## 2026-12-18 — PR-D2b5 (task 19): Read the model list again, and the pass before review 1

**19.1, what Try again calls.** `catalog.refresh(provider)` in `useModelCatalog`: `POST /api/v1/agents/models/refresh` with the provider, then the catalogue query is invalidated. The server (`refreshModelCatalog` in `model-catalog/api.service.ts`) takes that request at any time, with or without a failed read, and reads the list for the saved sign-in method unless the request names one. A read in progress is the catalogue's own `reading` state, which the one shared query gives the card and every open list. So no server change was needed.

**What was built.** One rule, `listRead` in `agents/model-catalog.ts`, read by the card's list help and by an open list: Try again after a failed read or over a built-in list no read has replaced, otherwise Read again; Reading… with nothing to press while the server reads or this browser's own request is out. `useModelCatalog` keeps that request per provider (`asked`, with a ref so a second press in the same turn sends nothing) and says when a first read has run 10 s, when the help offers to start it over. None of this is stored: it lasts as long as the page.

**Scope.** The action in the card's list help, on the built-in list's note and as a footer in a current list; its name, its busy state, and that it changes no choice and no draft. **Non-goals:** the server's reads, the words of a list waiting for an unsaved sign-in method (#1013), the Processing page's use of the catalogue. **Bar for a blocking finding:** a defect an operator reaches on Settings › Agents in normal use. Weak-test, speed and wording findings do not block.

**Departures from board S9.**

- The help's failure text is plain, not part bold: `HelpButton`'s explanation is also the button's tooltip, which is a string.
- In an open list Try again stays a row of its own under the note, as it was, not a link inside the note.
- The footer shows only while nothing is searched, so a search lists only what it matches and "No models match" still shows.
- While a read runs the card's button stays focusable (`aria-disabled`), as Check again does, so the open help keeps keyboard focus.
- "Taking longer than usual" follows the catalogue's settling clock, which covers both providers.

**Found on the way, fixed here.** #975 gave the provider card `overflow: hidden`, to clip the darker header strip to the card's corners. That also clipped the open model list to the card, so most of the list could not be seen. The card no longer clips, and the strip rounds its own top corners. A test holds it.

**The pass before review 1.** I did not write the tests before the code for this task, so each rule was proved by a mutant instead; all twelve were caught and the files restored from copies: the second-press guard removed; `asked` ignored by the action; the list's Reading… row left pressable; the card's button not busy; the footer shown during a search; the card clipping again; the amber tone dropped; a reread treated as overdue; Try again never named; `asked` never cleared; no Try again on the built-in note; a setup token's list treated as failed. Also tried by reading the code: a refused request (the action frees and the list is read anyway); a save that cancels the catalogue read while a request is out (the request's own read still settles, so `asked` clears); a provider that is off (its list can still be read); the keyboard (Enter on the list's action keeps the list open).

**Readers of what changed.** `catalogLine` is read only by the card's help, whose tests moved with its words. `ProviderCatalogView` gained three fields, set in the two places that build one. The picker's `onRetry` became `onReadAgain` in its four callers; `SaveBar`'s own `onRetry` is another thing and is unchanged. `HelpButton` gained an optional `tone`; its other callers pass none. The Settings fixture page stamps a landed list with its read time, as the server does.

**Checks.** Typecheck, `lint:frontend`, `lint:unused`, `lint:tests`, `lint:readability`, `format:check`, build and `test:obligations` (the gap entry for `model-catalog.ts` is gone: it has a unit test now) pass. The whole frontend suite at the ci profile: 3,347 passed and 6 failed in two files under a machine load of 12 (`AgentsStepInstructions.test.tsx`, `Settings.test.tsx`), which then passed alone, 42 tests. Looked at in a headless browser on the fixture page in each state. This change touches no seeded sequence test.

## 2026-12-18 — PR-D2b5: review round 1 (GPT-6.2 Sol, 85ea28c4e) and the pass before round 2

Two blocking findings and three that do not block.

1. **Blocking, fixed. Enter pressed twice could change the drafted model.** Choosing Read again from the keyboard rebuilt the options, the picker lost its place and put it on the first option, and a second Enter picked that. The older-models toggle had the same fault before this PR. **Shared rule:** an option that acts inside the menu keeps its identity across the rebuild it causes. Read again and the toggle now hold only what names them and say what they do when drawn (`MenuLive`), and `modelMenu` gives one object per distinct option, so a model row keeps the place too when a list lands. Tests press Enter twice on each.
2. **Blocking, fixed. A list from an earlier sign-in offered a read while its own ran.** The server answers `stale_sign_in` through the reread, so the state could not say a read ran. The answer now carries `reading` (contract, `providerCatalog` in `model-catalog/api.service.ts`), read by the one rule. A reread that failed over such a list reads Try again. This is the server change task 19.1 allowed for (task 19.5). No stored field: it is derived from the row's `refresh_requested_at` and `reading_since` at each answer.
3. Not blocking, fixed. A first read started over was offered again at once, and the shared settling clock could call a new read overdue. Each provider now has its own clock, from when its read was first seen running or last asked for.
4. Not blocking, recorded as #1015 (Low): a refused request to start the read is not said. The catch predates this PR.
5. Not blocking, fixed: task 19.2 now says the tests were written with the code and proved by mutants.

**Pass before round 2.**

- Readers of the new contract field: the server's one builder; the frontend's `providerView`, the test helper `providerCatalog` (derives `reading` from the state unless given, citing the server), the settings fixture (now keeps `stale_sign_in` through a plain refresh, as the server does, and its `stale` state has its read asked for), `markedStale` after a save. Search `builtin: (true|false)` and `cli_version` found every literal answer; the typecheck finds any other.
- Siblings: the other in-menu action, the older-models toggle, follows the same identity rule and has its own test. `catalogBusy` already treats `stale_sign_in` as settling and is unchanged.
- State: `askedAt` is page state, set in `refresh`; `readingSince` lives with the catalogue read and is cleared when a provider's answer stops saying `reading`.
- Mutants, each caught and restored from copies: options not kept as one object; the rule reading the state in place of `reading`; `askedAt` never set; a failed reread not tried again; the per-provider clock replaced by the shared one; the mark after a save without `reading` (this one survived at first, and a test was added).
- Server files run: `vm-catalog.integration.test.ts` (14) and `model-catalog.functional.test.ts` (34) pass on the test database; one equality in the second needed the new field.

## 2026-12-18 — PR-D2b5: review round 2 (GPT-6.2 Sol, 8c81ba414) and the pass before round 3

Two blocking findings and three that do not block.

1. **Blocking, fixed. The same class as round 1's first finding.** Enter on Try again over a built-in list starts a first read, whose group shows no list and, until now, no action; the picker's place fell to Default and a second Enter cleared the step's model. A search over a failed list did the same (that case predates this PR). Round 1 kept the row's identity; it did not keep the row. **Design change, since the class came twice:** a read row that was acted on stays in the open menu, whatever the list does next, until the menu closes (`readKept` in `ModelPicker`, passed to `modelMenu`). The rule is now written at the option type: a row that acts in the menu stays in it, as the same object, while the menu is open. Tests deliver the server's answer between the two presses, for the built-in list and for a search.
2. **Blocking, fixed. A tab left open across the deploy refused the catalogue.** Its schemas refuse unknown fields. The field is renamed `read_underway` (unique among the reads `forReadLevel` filters), added at read level 3 (`READ_LEVEL`, `FIELD_LEVEL`), optional in the contract, and the catalogue route answers through `forReadLevel`. The page reads an answer without it by its state, so a rollback also works. The route test reads at level 2 and at the current level.
3. Not blocking, fixed. A start-over the server refused re-armed the 10 s; the clock now starts over only once the request is taken. Left as it is: leaving the page and coming back forgets when this browser last asked, so the first read may be offered again a little early. Starting it over is harmless.
4. Not blocking, fixed. The map of kept options starts over at 500 entries.
5. Not blocking, fixed. The test helper's built-in list with a failure now carries the attempt's time, as the server only answers a failure with one.

**Pass before round 3.**

- Readers of the renamed field and the new level: `providerCatalog` (server), `forReadLevel` and its four route users (the name `read_underway` appears in no other response; searched the contracts), `readUnderway` in the frontend with its two users, the test helper, the fixture, `markedStale`. The clients send `READ_LEVEL` from one place (`client-policy.ts`); the tests that pin the header read the constant.
- Siblings: the older-models toggle cannot leave the list by its own action, so it needs no keeping. A model row can still lose the place when a list lands under it; that is react-select's own behaviour for any picker and no action of this menu causes it.
- State: `readKept` is set in `pick` and cleared in `onMenuClose`; a test holds that it does not outlive the menu.
- Mutants, each caught and restored from copies: the row not kept in a first read; not kept in a search; not cleared on close; an answer without the field read as not reading; the clock re-armed before the request is taken; the field ignored.
- Server files run on the test database: `vm-catalog.integration` (14), `model-catalog.functional` (34), `header-match-work.integration` (5), `session-continuation.integration` (16).

## 2026-12-18 — PR-D2b5: review round 3 (GPT-6.2 Sol, 9eab3159c) and the pass before round 4

One blocking finding and two that do not block, all three of the class rounds 1 and 2 found: an action's row in the menu losing its place or outliving its menu. The read-level work passed the reviewer's probes at levels 0, 2, 3 and 4.

1. **Blocking.** Picking a model closed the menu without clearing the kept read row, so the next search showed a stray Read again ahead of the typed-ID rows.
2. Not blocking. A list landing with a different count of older models replaced the toggle's object (its count was part of it), and the place fell to Default.
3. Not blocking. The option map starting over at 500 could replace a focused row's object.

**The loop was not converging on this class, so the mechanism was replaced, not patched a third time.** The shared rule: a row that acts in the menu stays in it, as the same object, while the menu is open. What now holds it:

- Each action row is one fixed object per provider (`ACTIONS` in `model-options.ts`). Nothing about a row that can change is part of it: the toggle's count is worked out when it is drawn. The map of kept options is gone, so there is nothing to evict and nothing that grows; model rows are plain objects again, as before this PR.
- Both actions, once used, stay listed (`acted` in `ModelPicker`): the read row through a first read and a search, the toggle through a list with no older models.
- One clearing rule in one place: `acted` starts over whenever the search is set. The shared picker clears the search on every close (a pick, Escape, a blur), so every close path is covered by the path typing already uses, and there is no separate close handler to miss. A new search by the operator also starts over; that is their own change to the list, not the action's.

**Pass before round 4.**

- Readers: `modelMenu` has one caller (`ModelPicker`); `MenuLive` gained `query` for the toggle's count, read by `modelOptionText` (label, accessible name) through `ModelOptionLabel`. `SearchablePicker` is unchanged in this commit.
- Siblings: the two action kinds are the only options `keepsMenuOpen` names; both follow the rule through the same `acted` record and `keep`.
- Set and cleared: `acted` is set in `pick` for either action and cleared in the picker's `onInputChange`. Tried each close path: a model picked, Escape, and a retyped search.
- Mutants, each caught and restored from copies: not cleared when the search is set; the toggle not kept (two forms); action rows built fresh instead of fixed; the read row not kept; not kept in a search; not kept in a first read.
- Accepted, not fixed: after a rollback, an older server's answer for a list from an earlier sign-in does not say whether its reread runs, so the action is offered as it was before this PR. A second request is harmless.

## 2026-12-18 — PR-D2b5: review round 4 (GPT-6.2 Sol, 8401005f4) and the pass before round 5

One blocking finding and three that do not block.

1. **Blocking, fixed. The class again, with the lifetime reversed.** With the toggle a fixed object for the whole page, typing a search after opening the older group left the picker's place on the toggle where a match was still listed, and Enter folded the group instead of picking the first match. The rule gains its other half: the row is the same object **for as long as the search stands**, and a new object once the operator sets the search. `menuRows()` makes a picker's action rows and its acted-on record together, `ModelPicker` holds them in one state, and the one place that sets the search replaces both. Two pickers no longer share objects.
2. Not blocking, fixed. A list read sent before the request to read was taken could answer after it and say nothing was being read. After the request is taken, the read in flight is dropped and the list is read again.
3. Not blocking, fixed. A kept toggle with no older models left offered "Older models (0)". It now reads "No older models" and does nothing while folded.
4. Not blocking, fixed. The test helper answers `failed` with a failure and its attempt's time, as the server does (`catalogState`).

**Pass before round 5.**

- Readers: `menuRows` and `olderCount` are used by `ModelPicker` only; `stateNotes` takes the read row from its group. `modelMenu` still has one caller.
- Set and cleared: the rows are made on mount and replaced in the picker's `onInputChange`, which `SearchablePicker` calls on each key, on a pick that closes, on Escape and on blur. An in-menu action does not set the search (`set-value` is skipped for a picker that owns its menu), so the rows stand through it.
- Order: after a taken request, the cancel runs before the invalidation and before `asked` clears.
- Mutants, each caught and restored from copies: acted-on record cleared but objects kept; objects replaced but record kept; the in-flight read not dropped; the empty toggle enabled; the empty toggle's wording; toggle not kept with none left; read row not kept in a search.

## 2026-12-18 — PR-D2b5: review round 5 (GPT-6.2 Sol, 0b98538e7) and the pass before round 6

One blocking finding, one pre-existing, one about a fixture.

1. **Blocking, fixed. The class once more, by pointer.** With the pointer at rest on Read again and the arrow keys moved to another row, a click acted on the row but react-select's place stayed where the keys left it (it ignores hover until the pointer moves), and the next Enter could choose that row. The shared picker now makes an in-menu action the keyboard's place when it acts, whatever acted on it (`placeOn` in `SearchablePicker`, through react-select's own hover handler). This is the last part of the rule: same object while the search stands, listed once used, and the keyboard's place when it acts.
2. **Pre-existing, recorded as #1018 (Medium).** With the older models open, a search that matches only older models puts the place on Hide older models, ahead of the matches. It is the same on `main`. The spec scenario added in round 4 claimed more than that ("the first match is chosen") and is reworded.
3. Not blocking, fixed. The fixture's refresh receipt now says the stale mark its list keeps, as the server's does.

**Pass before round 6.** `SearchablePicker` has five callers; only `ModelPicker` passes `keepsMenuOpen`, and `placeOn` runs only for such a pick, so the others are untouched (their tests in `src/forms` and the capture and settings pickers pass). The mutant without `placeOn` fails the new test; restored from a copy. If a later round finds another case of this class that needs an unusual input sequence, it is recorded as a known issue and not fixed in this loop.

## 2026-12-18 — PR-D2b5: review round 6 (GPT-6.2 Sol, 114c62d74): no blocking findings

The reviewer found no ordinary keyboard or pointer sequence that chooses a model the operator did not choose. Three minor findings, none blocking, each recorded as a known issue and left for follow-up:

- \#1019 (Low): Try again acted on under a failed list's note moves to the foot of the list while it is read; in a list long enough to scroll it is out of view until the next arrow key, though the place is still on it.
- \#1020 (Low): react-select's live region announces a read started from the list as a disabled option.
- \#1021 (Low, pre-existing): the settings fixture's fake catalogue keeps the first attempt time after a reread of a not-listed list.

The commit after the reviewed one adds only these notes and the `TODO(#n)` comments; `git diff 114c62d74 HEAD` shows no code change.

## 2026-12-18 — PR-D2b5: CI's frontend job and the time zone

The first full CI run (on `1ed930481`) failed four `ModelPicker` tests. Their expected footer text lowered only "Today", and the fixture's read time carries its own offset, so in CI's UTC it falls on yesterday. The test now uses the code's `inSentence`. Run locally under UTC, Australia/Sydney and America/Los_Angeles: 406 tests pass in each. Test file only; the code the reviewer read in round 6 is unchanged.

## 2026-12-18 — PR-D2b5: the frontend speed report, and main merged in

With every test passing, CI's Test / Frontend job still failed on its speed report: `AgentsPageSave.test.tsx`, which this PR does not touch, ran at 22.8 s and 26.5 s on runners 1.42 and 1.64 times slower than the reference, just over the scaled 15.9 s budget. Main's own run on `18905cb42` fails the same step on the same file (34.7 s at 1.82). It is recorded on #671, which tracks the frontend files at their budgets, and listed in `tooling/test-budgets/allow.json` under that issue, as TESTING.md says for a known slow file. `origin/main` (`18905cb42`) is merged into the branch; no conflict. One integration test, `provider-status.service.integration.test.ts`, failed once and passed on the re-run with the same code: the flake in #659.

## 2026-12-18 — PR-D2c1: the immediate credential routes and the guest's old commands removed (task 9)

PR-D2c is delivered as two pull requests. PR-D2c1 is task 9, the removal. PR-D2c2 is task 8.6, the version-bound Check again, which also removes the `refresh=true` status read and the provider-only catalogue refresh. They are separate because the removal touches the guest, the intake and the contracts but no browser behaviour, and 8.6 is a browser change with its own sequence rules (PM-7).

Removed in one commit:

- Intake routes `GET` and `POST /api/v1/agents/credentials/claude`, `POST /api/v1/agents/credentials/codex` and `POST /api/v1/agents/credentials/codex/status`, with their service functions, contract types, client methods and generated operations. The hold routes and `POST /api/v1/agents/providers/{provider}/check` stay.
- Guest commands: Claude's `read`, `save` and `remove`; Codex's `status`, `start`, `cancel` and `disconnect`; their answers (`read`, `saved`, `removed`, `stale`, `connected`); the store's `replaceDefault` and `replacedRemoval`; and promotion, both in memory and as `complete_login.promote`. A sign-in now only ever completes into a held version.
- `credential_revision_conflict` from the route layer's reload recoveries: no route answers it now.

Callers found (9.1): `rg` for the four route paths, the removed client methods (`claudeCredential`, `changeClaudeCredential`, `codexSignIn`, `codexSignInStatus`), the contract names and the guest actions across `intake-server/src`, `contracts`, `frontend/src`, `e2e`, `tooling` and `docs`. Production callers were only the routes' own service and the guest runners; the browser's calls went in PR-D2b. The rest were tests (eleven intake files ported to the hold flow) and `frontend/src/lifecycle/write-gate.dom.test.ts`, which used two of the paths as arbitrary write URLs and now uses the hold routes.

Departures from the plan:

- **#495 stays open.** The plan listed it as fixed because its commands are replaced. The hold commands that replace them have the same limit: the guest answers `unavailable` whether or not the command took effect. Its text now names them, the `TODO(#495)` in `credential-failure.ts` stays, and the proposal and task 9's outcome are corrected.
- **Recovery for `sign_out` and `remove_replaced` records stays**, though no command records one now. A guest carried across the upgrade could hold one, and the rollback conversion reads the same code. Its tests now write the record through `store.beginChange`. BI-011 owns removing it (design, "Risks and open decisions").
- **Claude's status `revision` and the contract's `signing_in` state stay.** No command compares the first and no guest from this commit reports the second, but dropping either changes `bench-provider-status/2` or the provider-status contract. A guest image from before this commit still answers `signing_in` for a pending login, and the intake still decodes it.
- **`afterSignInChange` was already gone** (PR-D2b). "No dialog marks a list itself" is held by the fake intake, which fails a test on any unrouted request, in both dialogs' scenario and sequence tests; no new assertion was needed. The close-and-reopen regression is `ChatGPTSignInDialog.test.tsx` ("reopening starts at once, under a new key, with no request for the old login").

Behaviour that changes with the removal:

- A pending sign-in no longer blocks a catalogue read or shows as signing in: the default version is read and listed as before while a hold's login waits.
- `CodexAccount.action` takes the owner and refuses any action but the three hold actions.
- A start that only cleans up an expired attempt now arises only from another database's expired login. This database's own expired login is replaced by the start.
- Claude's `check` no longer resumes a recorded change before it runs; only `delete` does, as the hold flow did before.

Limit, not fixed: a `complete_login` record an earlier build wrote with no owner is finished as a held version with no owner. Nothing names it, and no database can delete it. It needs a guest stopped between a legacy sign-in's completion and its placement, then upgraded; every guest holds test sign-ins only, so it is left to the image refresh in task 11.1.

Impact check and adversarial pass (mine), before the first review round:

- **Readers of what changed.** The guest command decoder (`credential-command.ts`): every removed action and answer is now refused as malformed, pinned by `credential-command.removed.test.ts` beside a valid control of each kind. The channel (`credential-command-channel.ts`) decodes answers with the same decoder, so a removed answer from an older guest is refused there too; the intake from this commit never sends the commands that produced them. The store decoder ignores the dropped `promote` key, so an older record still decodes.
- **Siblings.** Searched `rg -n "promote|replaceDefault|replacedRemoval|startLegacy|legacyStatus|lastStatusLogin|ENDED_EXPIRED|removeReplaced|signOut\b" intake-server/src`: the only match is `legacyStatusPeer`, a test's stand-in for an older status peer. Searched the four route paths and four client methods repo-wide: no match outside this change's notes and plan.
- **Order.** `action` now always stops a running check or catalogue read and resumes a recorded change before it performs, for every hold action, as the legacy path did; the expiry timer calls it with the login's own owner.
- **State.** `pending` is set by `startLogin` and cleared by completion, cancel, expiry and replacement; none of those can now move the default.
- **Tried to break:** an old client posting to a removed route (404, worker asked nothing); a legacy action sent straight to the account with and without a login pending (`codex_account_unavailable`, login untouched); a poll or cancel from another owner (refused as before); a start while another database's login is pending (refused) and expired (cleaned up, nothing started); a recorded `sign_out` and `remove_replaced` at start and at the next command (finished); a crash after each step of a hold's completion (same version answered on the next poll); an older guest answering `signing_in` (still decoded). Found nothing beyond the ownerless record above.

## 2026-12-18 — PR-D2c1: review round 1 (GPT-6.2 Sol, ec100f117) and the pass before round 2

Three findings marked blocking, three not.

- **A removed POST answers 403 or 409 before 404** for a tab with a stale CSRF token or an older client level. Not changed: the CSRF and client-level guards run before routing for every path, registered or not, so a removed route answers as any path the server has never had. An older tab is told `update_required`, which is the right answer for it. Task 9's "answer 404" is met for a current client, which the removal test pins with the worker asked nothing. Putting four dead paths ahead of the guards would be new code kept only for them.
- **The architecture described filesystem locks Codex sign-in and turns do not take.** Fixed: the text was from before credential versions. It now says a sign-in stages its own home, a turn keeps the version it resolved, and a version is removed only once the keeper has released it. The status check's "under the shared lock" clause went with it. Searched `rg -n "shared lock|exclusive.*lock|filesystem lock" intake-server/src/agents/ARCHITECTURE.md`: no other claim about credential locks.
- **The plan and architecture left out a start that finds another database's expired login.** Fixed in decision 13 and the architecture: the start cancels and abandons the expired login, starts nothing and is answered `codex_sign_in_expired`. The line no longer names today's dialog as an owner.
- **The expiry test passed without the background timer** (non-blocking). Fixed: it now asserts the staging home is gone and the provider's cancel was called before it polls.
- **A legacy action sent straight to the account with an expired login pending cleaned the login up** (non-blocking, no deployed caller). Fixed: `action` refuses anything but the three hold actions before it stops a check or a read, resumes a change or looks at the login.
- **`finishRecordedChange`'s comment still described promotion** (non-blocking). Fixed.

Impact check of the fixes:

- **Readers.** `CodexAccount.action` has one production caller, `codexCommandRunner`, which passes only decoded hold actions, so the earlier refusal changes nothing it sees. The expiry timer passes `cancel_sign_in_hold`.
- **Order.** The refusal now comes before `stopCheck`, `stopCatalogRead` and `resumeChange`: a refused call no longer stops a running check or model read, and no longer forgets checks, since it returns before the `try`. Nothing waited on that.
- **Siblings.** `deleteVersion`, `recheck` and the status and catalogue reads take no action name. Claude's runner switches on decoded actions only.
- **State.** `busy` is still set and cleared in one `try`/`finally`; a refused call never sets it.
- **Tried to break:** a legacy action with a live login and with none (refused, login untouched, in `codex-login.test.ts`); with an expired login the same first check refuses it, by reading, with no test of its own; a hold action while busy (refused as before).

## 2026-12-18 — PR-D2c1: review round 2 (GPT-6.2 Sol, dea07dc56): no runtime finding, four wording findings

The reviewer found no regression in the removed routes, the guest decoder, the hold flow or page-save authority. Its four findings marked blocking are all plan or architecture wording, the same class as two of round 1's, so they were fixed as one batch from a search, not one at a time, and the loop stops here under the doc-drift rule (wording-only findings do not block once the code is clean).

The shared rule: every place that states what a start does with a pending login, how a version is deleted, who marks a model list, or what the status read reports must say the same thing as the code. Search used: `rg -n "today's dialog|dialogs send|signing in|sign-in in progress|Claude revision|has released" ` over the change's specs, `tasks.md`, `design.md`, `proposal.md` and both architecture files. Every match, and what was done:

- `specs/shared-vm-execution/spec.md` requirement text and the scenario "A login today's dialog started": rewritten for the three cases (own login replaced, live foreign login refused, expired foreign login cleaned up with nothing started); the scenario now covers the expired foreign login. "Start cleans up an expired attempt" names the other database.
- The same spec's receipt example dropped "a Claude revision"; the status requirement says a pending sign-in is reported to its dialog's polls, and why `signing_in` stays in the shape.
- `tasks.md` task 16's outcome and its test list; `design.md` decision 13, the state table's pending-login row, the verification row and two passages about the immediate dialogs' invalidating refresh.
- `intake-server/src/agents/ARCHITECTURE.md`: deletion is retire, log out, remove, release, with the keeper's `in_use` refusal; the expiry answer is qualified on clean-up succeeding; `invalidate` is described as unsent.
- `design.md:141` ("a removal ends only after the keeper has released the version") is correct as written: release is the last step. `design.md:709`, `specs/app-settings/spec.md:436-448` and `frontend/ARCHITECTURE.md:259` describe the open dialog and are correct.

Not changed: the expiry test still waits on real time for the timer's clean-up (non-blocking, Low). It is a weak-test finding of #1011's kind and is recorded there.

## 2026-12-18 — PR-D2c2: Check again sends the version-bound check, and the status read loses `refresh` (task 8.6)

Check again now names the sign-in method the card shows and the version in use for it, and sends `POST /api/v1/agents/providers/{provider}/check`. The status GET's `refresh` is gone from the contract, the client, the route, the API's status source, the worker channel, the coordinator and the guest's status request.

Departures from the plan:

- **The provider-only list refresh stays.** PM-7 said task 8.6 removes "both legacy request shapes". Decision 14 (PR-D2b5) has since given `POST /api/v1/agents/models/refresh {provider}` to Read again and Try again, so only Check again stopped sending it. Its `authentication` and `invalidate` fields, which nothing sends, are task 8.7 (PR-D2c3), kept apart because the tests that reach an invalidation through them need another way in.
- **What replaced `refresh` on the server.** The flag did two things: it asked Codex for a check, and it kept a read asked for after a change from sharing a read that began before it. The check moved to the POST. The second is kept without a request parameter: a settings save and the check route already clear the API's reused read (`invalidate`), and the first read after that is now asked for alone, which the worker channel carries as `alone` and the coordinator applies to Codex as it did for `refresh`. Without this a status read after a save could join a worker read that selected the old version. Claude's read is shared as before; it was never unshared.
- **The status is also read first.** The plan has the status read follow the check's answer. The check's client timeout is the credential command's (up to 100 s for Codex), and with the session worker down the API waits its whole budget, so a card would say nothing for that long. Check again therefore reads the status, sends the check once that read has ended, and reads again when the check answers; the last read is asked for after the answer, so PM-7's rule holds. (The first commit sent the read and the check together; review round 1 showed why that is wrong, below.)
- **A refused or failed check shows nothing of its own.** PM-7's rule is that a failed check is shown only for the provider, method and version it named. No wording for one is on the design canvas, so the card only reads the status again, which shows what stands for whatever is in use. Recorded as #1023 with a `TODO` at `sendCheck`.
- **With no version known, Check again only reads the status.** Nothing is chosen for the method, or the status is unread or failed, so there is nothing to name in a check. This is the "Can’t reach the agent VM" case on a card with no credential.
- `signInChanged` is removed outright rather than losing two options: it had no caller, and `credentialsSaved` is the one way a change is marked. `Settling.state`, the confirmed pill a dialog used to hand over, and `confirmedPill` went with it.
- A browser tab from before this change that sends `?refresh=true` gets 400 until it is reloaded. The write level is not moved: no write changed meaning.

Tests: RED first for the hook (`useProviderStatus.test.tsx`): the check names the method and version shown; the read that shows its result is asked for only after the answer and is not dropped for a read already out; a check that is out is not sent again after leaving and coming back; a refusal re-reads, asks for no list and marks no other card; no version means no check. Run against the old hook, two failed (the POST and the scope guard), which is what the old hook lacked. The mutation that drops `alone = true` from `invalidate` fails the new unit test. `provider-status-channel.ts` grew past the obligation rule's nine lines, so it gains `provider-status-channel.integration.test.ts` and leaves the gap list.

Pre-review impact check:

- **Readers.** `status.checking` (now per provider): `rg -n "\.checking\b" frontend/src` finds `ProvidersAndSteps.tsx` only. `client.providerStatus(`: `useProviderStatus.ts` only. `guest(`/`guestStatus(`: the save route's host keys, `agent-readiness.service.ts` twice and `readProviderStatus`, all updated; the first of any of them after an invalidation is the read asked for alone, and the others share its answer through the API's reused read, which began after the change. `.providerStatus(` on the bridge: `session-worker-main.ts` only. `StatusReader`: the Claude and Codex readers in `credential-status.ts`, both updated; `ConnectionStatusReader` in `header/` is unrelated.
- **Siblings.** `rg -n "refresh=true|refresh: true|options\?\.refresh|request\.refresh"` over `intake-server/src`, `contracts/src`, `frontend/src`, `e2e` and `tooling`: two matches, both tests that assert the request is now refused. `CodexAccount.readVersionStatus(true)` stays for the `recheck` command, which is where a check is asked for now. The catalogue's `refresh` action is a different request and is unchanged.
- **Order.** Check again: status read, check POST, then the status read and the list read once the POST answers. A status read that lands between the POST and its answer is the early one and is overtaken. On the server, `invalidate` runs in the check route's `finally`, so the browser's read after the answer finds the reused read cleared.
- **State.** `reading` is a count per provider in the hook, raised and lowered around one Check again. The check in flight lives in the query cache under the server scope, removed when it settles (`gcTime: 0`). `alone` in the API's status source is set by `invalidate` and cleared by the next read; it is process memory, not stored, so it has no state-table row.

Adversarial pass (on the tree committed as PR-D2c2's first commit):

- Two cards checked at once: a single "which provider is reading" slot would have re-enabled the first card's button early. Found and fixed with a count per provider.
- A slow or unanswered check (worker down, 90 s budget): found, fixed by the status read at once.
- Leaving Settings during a check and returning: the button reads busy from the scope's cache and a press joins the check; tested.
- A scope-wide `cancelQueries` during a check rejects the wait while the POST runs on, so the follow-up read would start early. It needs a scope change, which clears the cache anyway; left.
- A broad `refetchQueries` re-running the check's `queryFn`: a query with no observer that has never settled counts as disabled and is skipped, and it is removed as it settles.
- The draft shows a method other than the saved one: the server compares the version per method, not against the saved method (`provider-check.service.ts`), so the key's version is checked while the settings still say Subscription.
- A Codex recheck inside the 5 s interval starts no check and still answers `checking`; the read after it shows the last result, settled. Correct, and unchanged from before.
- An older API beside a newer worker sends `refresh`, which the worker now ignores, and the reverse sends `alone` to a worker that ignores it. Both read plainly; they are one build in practice.
- The guest refuses a status request with `refresh` now. The coordinator from this build never sends it, and `bench-agent-m1-local`'s older image still accepts requests without it.
- The full frontend suite had two 5 s timeouts under load (`App.navigation.feature`, `App.settings.feature`); both pass alone.

## 2026-12-18 — PR-D2c2: review round 1 (GPT-6.2 Sol, 531582657) and the pass before round 2

Two findings marked blocking, five not. Both blocking ones were checked against the code and are real.

1. **Blocking, fixed: the early status read could make its own check fail.** A status read with `credentials=true` asks the worker for each key's status, and the worker runs one command per provider (`perform` in `credential-command-channel.ts`), so a check that arrived while that ran was refused as busy. My pass tried a slow check but not the read beside it. Check again is now one ordered operation, `checkThenRead`: read, then the check once the read has ended, then the read that shows its result.
2. **Blocking, fixed: a cached outage was replayed.** The API reused any answer with no Codex check running for 5 s, an unreachable VM or a silent worker included. `refresh` used to skip that; a status-only Check again (no version known) now hit it. An answer is reused only when both providers were read (`reusable`); a profile with no VM is still reused.
3. Not blocking, fixed with 1: the busy state could clear on return between the check's answer and its last read. The whole operation, reads included, now runs under the scope's key, so a remounted section reads it as busy and a press joins it. The busy flag is still per provider, not per method; a card switched to the other method while a check is out shows busy for that long.
4. Not blocking, recorded as #1026: a read asked for alone does not retire an older read in flight, which a third read can still join.
5. Not blocking, fixed: the list is read again with a list read already out dropped first, as `useModelCatalog.refresh` does.
6. Not blocking, part fixed, the rest #1027: the section test's default check answer follows the method (`checking` for a ChatGPT sign-in). The fixture page's fake check still leaves out the worker slot, the second version comparison, the list read and the interval.
7. Not blocking, fixed: `tooling/deployment/README.md` told L3 to poll `?refresh=true`, and described an older image by the old flag.

Shared rule behind 1 and 2: `refresh` was doing three jobs, not the two the first commit recorded. It asked for a check, it kept a read from sharing an older one, and it skipped the API's reused read. Each needs its own replacement, and a read beside a command has to respect the worker's one slot per provider.

Impact check of the fixes:

- **Readers of the API's reused read:** the status route, readiness (`agent-readiness.service.ts`, twice) and the save route's host keys. An answer that couldn't read a provider now reaches the worker each time; callers arriving together still share the one read in flight. A native profile's answer is `not_configured` for both providers and is reused as before, host keys included.
- **Siblings of the one-slot rule:** `rg -n "worker.send\(" intake-server/src/agents` — five matches: the key observation (`credential-status.service.ts`), the check (`provider-check.service.ts`) and the hold commands (`credential-commands.service.ts`, `credential-holds.service.ts` twice). In the browser only Check again sends a command beside a status read it started. A status poll during a Codex run can still land beside a check when that provider also has a key in use; the check is then refused as busy and the card reads again (#1023 covers the silence).
- **Order:** read, check, list cancel and re-read, read. The scope's query settles only after the last read, so a joiner waits for the result too.
- **State:** nothing new is stored. The hook's `reading` count now matters only for a status-only Check again.

Adversarial pass on the fixes: a first read that never ends holds the check back until the client's 10 s timeout ends it, then the check goes; a cancelled wait is caught and the operation runs on; the status key's own cancels are exact or under `provider-status`, so they can't end the operation under `provider-check`; a press on the other method's card while one is out starts its own operation, whose first read waits its turn as any fresh read does. New tests: the check waits for the read before it and stays busy to its last read across a remount; an unread provider's answer is not reused, with a known answer as the control.

## 2026-12-18 — PR-D2c2: review round 2 (GPT-6.2 Sol, 76e36fad3)

No blocking finding; four not blocking. The loop stops here.

1. Recorded as #1028: a status read Check again did not start (a dropped read whose request runs on, a poll, another tab, readiness) can still hold the worker's slot when the check arrives. One more case of round 1's rule; the place to keep it is the worker, which is a change to the command channel and out of this PR's size.
2. Recorded as #1029: the operation ignores cancellation, so a scope reset during it leaves the body running against the retired cache. An ordinary unmount does not reset the scope.
3. Accepted: the ordering test waits 20 ms before asserting no check was sent, as its neighbours in the file do.
4. Fixed in the commit after the round, not reviewed again (comments, plan and spec wording only): `design.md` named 8.6 for the catalogue `invalidate` option that 8.7 owns; the spec delta's Check again scenario now says a credential is in use and the check is accepted; `workerStatusSource`'s comment no longer promises one worker read per window.

## 2026-12-18 — PR-D2c2: the Coverage job's written-lines rule

CI's Coverage job failed on the ready PR: unit tests ran 42 of the 60 lines the change writes (70%, the rule is 80%). The lines not run were the fixture page's fake check, the hook's path for a client with no check route, and coordinator and guest lines that only the database tiers reach. Added `fixtures/fake-runner.test.ts` (the fake check's three answers, with the status it leaves) and a hook test for the client with no check route, and removed the fake runner's `unit-test` gap entry. Tests and the gap list only; not reviewed again.

Also noted: `pnpm openspec:overlap --change bi-040-save-agent-settings-together` fails on "Relays start guests only on demand", which this change's `shared-vm-execution` delta and `bi-034-catch-version-skew-early` both change. No PR-D2c2 file is involved. PR-Z settles it before the specs are synced. The impact acknowledgement recorded for the round 2 commit says the overlap check passed, which is wrong.

## 2026-12-18 — PR-D2c3: the catalogue refresh request names only its provider (task 8.7)

`AgentModelCatalogRefresh` loses `authentication` and `invalidate`. `refreshModelCatalog` reads the saved sign-in method and asks for a read; `requestCatalogRefresh` passes the stored function `false` for its mark. The settings fixture's fake refresh loses the same two inputs, and its `refused` list state, which only refused an invalidating request, is removed.

Departures from the task as written:

- **The tests do not move to a save.** The task said the tests that reached an invalidation through the request move to the save that marks a list. A save marks lists by version (`vm-catalog.service.ts`) and never sets the scope row's `stale_sign_in` or `invalidation_seq`, so no save reaches what those tests check. They now set the mark through the stored function, as the API role, with `tests/support/catalog-mark.ts`: four cases in `model-catalog.functional.test.ts`, three in `vm-catalog.integration.test.ts`, and the sequence test's invalidation event.
- **One test is removed:** "a sign-in dialog's invalidation marks the sign-in method it changed, not the one saved". It tested the `authentication` field.
- **The code that acts on a mark stays**, unreached by any route: the stored function's `p_invalidate`, the `invalidation_seq` fence and the worker's discovery for a marked scope list. Recorded in `design.md` under "Risks and open decisions" and in `bi-011-remove-unused-legacy-code`'s README, with the two limits PR-D2c1 left for BI-011.

Tests: the route test sends `{provider}` and refuses `invalidate`, `authentication` and an unknown key, each with 400; the contract test does the same against the schema. Both would fail on the schema from before, which accepted the two fields.

Pre-review impact check:

- **Readers of the request type:** `rg -n "AgentModelCatalogRefreshDto|refreshModelCatalog" contracts/src frontend/src intake-server/src` — the client (`client-agents.ts`), the route (`routes.ts`), `useModelCatalog.refresh` (sends `{provider}`), Processing's pass-through (`ProcessingWorkspace.tsx`, `processing/types.ts`), the fixture's fake and the service. None sends either field.
- **Readers of `requestCatalogRefresh`:** `refreshModelCatalog`, twice. Both passed `request.invalidate === true`, which was false for every request a client could send.
- **Siblings:** the other refresh shapes. `POST /agents/providers/{provider}/check` asks for a version's read through `requestVersionRead` and is untouched. The status read lost `refresh` in PR-D2c2.
- **Order and state:** nothing moved, and nothing new is stored. The answer for `{provider}` is computed as before.
- **A tab from before this change:** none sends the fields since PR-D2b2, so the write level stays.

Adversarial pass: sent the old shapes at the route (400, with `{provider}` as the control); checked the grants case still shows the runner role cannot call the function and the API role can only call it; checked `?models=refused` on the fixture page now opens as `current`, which shows the same lists; read both branches of `refreshModelCatalog` for a changed receipt (none: `stale_sign_in` is computed from the same rows); ran the sequence test's 24 fixed seeds (it is not registered with the run profiles, so `TEST_PROFILE=deep` changes nothing for it). Found nothing to fix.

## 2026-12-18 — PR-D2c3: review round 1 (GPT-6.2 Sol, cc5bcee68)

No blocking finding; six not blocking. The loop stops here. The fixes are tests, comments and wording, and were not reviewed again.

1. Fixed: my pass said the sequence test ran at `TEST_PROFILE=deep`. That test is not registered with the run profiles, so it ran its fixed 24 seeds. It has since also run seeds 25 to 144 (`VM_CATALOG_SEQUENCE_FIRST=25 VM_CATALOG_SEQUENCE_SEEDS=120`).
2. Fixed: "a marked list has the worker observe the changed default" could pass with no discovery. It now asserts the new version's list is asked for only after the guest stops being busy. Not proved by a mutation run.
3. Fixed: the API-key refresh test asserts the receipt names `api_key`, so a handler that always chose the subscription fails it.
4. Out of scope, added to #1027: the fixture's fake refresh takes the method from the list it holds, not the saved one.
5. Fixed: `useModelCatalog.ts`'s comment, the architecture's sentence about dialogs naming a method, and `design.md`'s line about task 9 removing the scope row's write.
6. Out of scope and from before this change, added to #726: the VM catalogue tests dispose of the fixture before closing the worker.

## 2026-12-18 — PR-D2c3: the Coverage job's written-lines rule

CI's Coverage job failed on `5c184db4d`: unit tests ran none of the six lines the change writes (five in `model-catalog/api.service.ts`, one in the fixture's `fake-model-catalog.ts`), and only the database tier ran them. Both files were on the gap list for a unit test. Added `api.service.test.ts`, which runs the refresh on a host profile over a fake pool and checks the stored function is called with the saved method and `false` for the mark, and `fake-model-catalog.test.ts` for the fixture's refresh. `pnpm test:obligations --update` removed the two gap entries. The VM branch's two lines stay run only by the database tier, which the rule's allowance of two covers.

## 2026-12-18 — PR-E: the readiness strip (task 10)

**What was built.** `AgentReadinessStrip` (`frontend/src/components/agents/`) reads `GET /api/v1/agents/readiness` when it mounts and every 60 seconds, and `App` renders it as the first child of `<main>`. `readinessLine` (`frontend/src/agents/agent-readiness.ts`) words the answer. A confirmed Settings › Agents save invalidates the read (`AgentsSection.readAfterSave`), and a live `agent_settings` frame refreshes it with the scope's other reads, so another tab's save clears it too. No stored field is added: the strip is derived from the server's answer on each read.

**Departures from the plan and the canvas.**

- The strip sits above the page's alerts, not inside the alert block as decision 9 said: the spec and board S2 put it directly under the masthead. `design.md` now says so.
- The wording follows the spec, not the canvas's two example lines: it names the provider and the reason. The canvas has "Codex is the default provider, but it's off", which the server never reports: a default provider that is off is not a `default_cannot_run` answer (`projectReadiness`).
- The canvas says both lines can stack. The server answers one state at a time, so the strip is one line.
- The strip says "credential", not "key" or "token": a readiness reason names no sign-in method. The spec's first scenario says the strip "names Claude's refused key". Filed as #1031 (Low), with `TODO(#1031)` at `cannotRun`.
- A readiness read that fails shows no strip, and the next answer restores it. The spec's "Status unreadable" scenario covers the server's unknowns; this is the same rule for the read itself. An earlier answer is not kept on show, since nothing would mark it as out of date.
- The canvas's "No working provider" banner on the Agents page is not in the tasks and is not built.
- The Settings fixture page renders the strip, answered by `fakeReadiness` (`fixtures/fake-runner.ts`), so the demo can show it clear on a save. It opens with Claude's saved token marked as refused at its last turn.
- Tasks 10.2 and 10.3 were not done strictly test-first: the strip and its tests were written together. Each test was then proved by a mutation, restored from a backup copy: no invalidation on save, data kept after a failed read, no `refetchInterval`, and the strip moved below the alerts each fail the test that names them.

**Pre-review impact check.**

- Readers: `agentReadinessKey` is read by the strip and invalidated by `AgentsSection.readAfterSave`. The search `rg -n "agentReadinessKey|agent-readiness" frontend/src` finds only those, their tests and two comments citing the server's service. `agentsClient.readiness` had no caller before.
- Siblings: every fake that answers the app's reads needs the route, or the fake fails the test on an unrouted request. `rg -ln "fakeIntake\(" frontend/src` gave `app-feature.tsx` (route added, `ready`), `App.restore-boundary.feature.test.tsx` (route added), `request-targets-api.ts` (route added, following `readReadiness` on a profile with no agent VM), and `fake-intake.ts` with its own test, which mount no `App`. The whole frontend suite passes, so no other fake is missing it.
- Order: the strip is the first child of `<main>`, before `RefreshSignal` and the alerts. It renders only once a server scope and the agents client exist, so setup and no-database pages show nothing and send no readiness read.
- State: none is stored. The query's cache is under the server scope, so a new history drops it.
- Docs: `frontend/ARCHITECTURE.md` gains the strip's paragraph; `design.md` decision 9's display lines are corrected.

**Adversarial pass (mine).**

- A read that fails after a good answer: TanStack keeps the data, so the strip checks `isError` first. Tested.
- A background tab: `refetchInterval` does not run in the background by default. (Corrected in the round 2 entry: nothing reads on focus, so the next poll is up to a minute after the tab returns.)
- The fixture against the server: `fakeReadiness` was compared line by line with `projectReadiness`. A sign-in never chosen counts for nothing in both, so the fixture's Codex ("Not signed in", never chosen) does not make the opening state "no provider can run". The fixture has no `signed_out` or `refused` reason; its comment says which three it has.
- A default provider that is off: the server does not report it, and neither do the fixture and the request-targets fake.
- Phone width: checked in a browser at 390 px. The line wraps beside the link, which stays on one line.
- The end-to-end journey audits every API read. The readiness read is new on every page there; the real server answers it on its profile, and CI's End-to-end job is the check.
- Nothing found that needed a change, beyond the two design tokens `pnpm lint:frontend` asked for.

**Checks.** `pnpm typecheck`, `pnpm lint:frontend`, `pnpm lint:readability`, `pnpm lint:tests`, `pnpm lint:unused`, `pnpm test:obligations`, `pnpm build`, the frontend `check:request-targets` and `pnpm test:frontend` (3403 passed, 311 files) pass.

**Process slip.** After a context compaction I edited two style lines and `frontend/ARCHITECTURE.md` before re-reading the guidelines. I then re-read the shared and frontend guidelines and both testing guides, and checked the change against them.

## 2026-12-18 — PR-E: review round 1 (GPT-6.2 Sol, b17412d42) and the pass before round 2

Two blocking findings and three not blocking. All five are fixed.

- **Blocking — the strip's link did nothing on the Providers route.** With the address already `#settings/agents/providers`, a click changed no hash, so nothing scrolled. The link now scrolls to the Providers heading and focuses it in that case, and tells the navigation guard the route no longer comes from scrolling (`onProvidersReopened`), as the Settings nav's own links do.
- **Blocking — a save could adopt a readiness read that looked before it.** `invalidateQueries` reuses a read already out when the query holds no data. `readReadinessAgain` (`agents/agent-readiness.ts`) cancels the key, then invalidates it.
- **Not blocking — the restore fixture answered `ready` with both providers off.** It now answers `no_provider_can_run` with both `off`, citing `projectReadiness`.
- **Not blocking — no test drove another tab's save through the socket.** `App.readiness.feature.test.tsx` now sends the `agent_settings` frame and expects one more read and no strip.
- **Not blocking — the save test made the provider ready before Save.** Its readiness answer now follows the server's committed revision, and the save is held: nothing is read while it is out.

**Impact check of the fixes.**

- Readers: `readReadinessAgain` has one caller, `AgentsSection.readAfterSave`. The strip is the key's only observer. A cancel with data on show reverts to that data until the new read answers; a cancel with none leaves the strip hidden.
- The gap between the cancel and the invalidation: a poll that starts there started after the save, so reusing it is correct.
- Siblings of the save read, by `rg -n "invalidateQueries\(" frontend/src/components/settings frontend/src/processing/start-fresh.ts frontend/src/agents`: `invalidateStartFreshReads` (`processing` and `agent-sessions` keys) has the same flaw and predates this change, filed as #1033 (Low) with a `TODO(#1033)`; `useModelCatalog` handles its own case (`signInsSaved`); `onNewerSettings` invalidates the settings read on a refusal, where no save was applied, so an earlier read is no staler than the refusal.
- Siblings of the link, by `rg -n "settings/agents" frontend/src`: the Settings nav's links already handle the same address (`handleSubsectionClick`); `NotOfferedPill` links to `#settings/agents/models` from Processing, where the address can't already name it.
- Order and state: nothing moved; no state is stored.

**Adversarial pass (mine).**

- A modified click (new tab) on the link keeps the browser's behaviour: the handler returns first.
- The link on the Providers route in the stacked layout, where the address doesn't follow scrolling: the same path, and the case the finding matters most for.
- Mutations, each restored from a backup copy: without the cancel, "a read that looked before the save is dropped" fails; without the click handler, the link test fails; without the frame, the socket test fails. The socket test first passed without its frame, because connecting already reads again; it now waits for that read before sending the frame.

## 2026-12-18 — PR-E: review round 2 (GPT-6.2 Sol, 5a18d786c), the shared rule, and the pass before round 3

Two findings called blocking and two not blocking.

- **Another tab's save could show a readiness answer from before it.** A `settings` frame arriving while a live refresh of the read was already out only queued another pass, so the read out could answer first and be shown until that pass replaced it.
- **Readiness reads add to the credential worker's contention (#1028).** On a VM, readiness asks the guest for the status of a key in use, through the one command a provider the worker takes. The strip sent that on every page each minute and on every batch update.
- **Not blocking — the save tests clear the warning on a revision change alone**, not on a replacement credential. Commented on #1011.
- **Not blocking — the fixture's `fakeReadiness` copies the server's projection with no shared vectors.** Commented on #1027.

**The class and its rule.** Round 1's second finding and round 2's first are one class: a readiness read that looked before a settings change is shown after it. The rule: *whoever learns the agent settings changed cancels the readiness read before starting another*. It now holds at both places a change is learned: the tab that saved (`readReadinessAgain`) and a tab told by a frame (`refreshSettingsReads` in `LiveUpdates`, which cancels as the frame arrives, not when its pass gets to run). A poll learns of no change and cancels nothing. Each site has a test that holds the earlier read across the change and checks its answer is never shown.

**Design change.** The readiness read is now a read with a server-side effect, like the provider status: `meta.liveReconcile` gains the value `'agent-settings'`. Live reconciliation skips such a read on a batch update, a lost connection and a return to the foreground, and refreshes it only on an `agent_settings` frame and on a new connection's `ready`, since frames may have been missed while disconnected. The strip still reads on mount, each minute and after its own tab's save. This removes the reads on unrelated batch updates; the minute poll remains a source of #1028, which stays open for the server side (readiness taking the worker's slot).

**Impact check of the fixes.**

- Readers of `meta.liveReconcile`, by `rg -n "liveReconcile" frontend/src`: `LiveUpdates.refreshRetainedReads` (now refreshes only reads with no value) and `refreshSettingsReads` (new); the three provider status reads, the Codex sign-in poll and the header's forced connection check keep `false` and are unchanged. The readiness read is the only one with the new value.
- Other callers of `reconcile()` in `LiveUpdates` (lost connection, foreground, a replaced scope): none refreshes the readiness read now. After a lost connection the minute poll goes on, and the reconnect's `ready` reads it.
- Order: on a frame, the cancel runs before the pass is scheduled. A pass already between its own cancel and its invalidation starts its read after the frame, so that read is not stale.
- State: none stored.
- Docs: `frontend/ARCHITECTURE.md` (the live paragraph and the strip's), `design.md` decisions 9 and 11.

**Adversarial pass (mine).**

- Two settings frames with the first frame's read still out: the test first passed without the cancel, because both reads answered in one render. It now holds the later read too, and fails without the cancel.
- Mutations, each restored from a backup copy: batch updates refreshing the read, `ready` not refreshing it, and no cancel on the frame each fail a test.
- A tab in the background: polling pauses there and `refetchOnWindowFocus` is off, so on return the next poll is up to a minute away. A save made meanwhile still reaches the tab as a frame while its socket is up, and as `ready` after a reconnect. The earlier note that the read "runs again on focus" was wrong and is corrected.
- I left a stray empty file outside the repository through a typo in a command, and removed it.

## 2026-12-18 — PR-E: review round 3 (GPT-6.2 Sol, 79d65fc1b)

One finding called blocking, one not blocking.

- **A `ready` on an open socket also re-reads readiness.** The server sends `ready` again when a batch joins or leaves the subscription, so creating a batch cancels and restarts the readiness read. The reviewer's failure: on a VM with a refused API key, if the cancelled request is still holding the worker's one command for that provider, the new read gets no key status, answers `ready`, and the strip is hidden until the next read. **Decision: not blocking, and not changed.** The client has to read on every `ready`: on a pass that sends `ready` the server sends no `agent_settings` frame even when the revision changed (`intake-server/src/live/routes.ts`, "A `ready` already makes the browser read everything again"), so a `ready` may be the only word of another tab's save. The failure itself is the worker contention of #1028, reached the same way by two tabs polling together; it needs a VM, a refused key and two reads overlapping, and the next read within a minute corrects it. Reading only on a connection's first `ready` would need the server to send the settings frame on a replacement pass too. Recorded on #1028 as the follow-up. The docs said a batch's live updates never start a readiness read; they now say a batch's `changed` frames don't and every `ready` does.
- **Not blocking — the failed-read feature test used an answer the server does not send, and could pass with the read still out.** It now uses the error handler's `500 internal_error`, starts from a visible warning, and waits for the failed read before checking the strip has gone. A control test shows a batch's own update starts no readiness read while its other reads run.

**Impact check.** Tests and docs only since round 2; no source file changed. The three feature tests share one helper that waits for the read a connection starts, so none can pass on that read alone.

## 2026-12-18 — PR-E: review round 4 (GPT-6.2 Sol, 756133525) and the pass before round 5

One blocking finding and two not blocking. All three are fixed.

- **Blocking — one page load could hide a refused-key warning for a minute.** The strip reads on mount, and the socket's first `ready` cancelled that read and started another. The browser's abort does not stop the server, which was still using the credential worker's one command for the provider, so the second request got no key status and answered `ready`. This is the contention of #1028 again, and round 3's finding by an everyday route, which I had judged too rare to block. **The rule for this class:** *a tab sends one readiness request at a time and aborts none*. The strip's query function waits for its earlier request to settle before sending the next. A superseded read is still cancelled in the query cache at once, so its answer is never shown (the rule from round 2); only its request is left to finish. The client's per-request deadline bounds the wait. Two tabs reading together can still collide: that is #1028, on the server.
- **Not blocking — "has no credential saved" misdescribes a credential the VM lost.** The reason `missing` also covers a saved version the guest no longer has. The strip now says "Claude’s credential is missing" and "Its credential is missing."
- **Not blocking — the batch-update control could count reads the connection queued.** It now waits for the edited title to show before checking no readiness read started.

**Impact check of the fix.**

- Readers: the query function is the strip's own. `readReadinessAgain` and `refreshSettingsReads` still cancel and invalidate the key; the cancel marks the query cancelled and the function's `signal.throwIfAborted()` ends a run that was superseded while it waited, so a queued run sends nothing.
- Siblings, by `rg -n "client.readiness|\.readiness\(" frontend/src`: the strip is the only caller of the agents client's readiness read. The provider status read has its own owner and its own single-flight (`useProviderStatus`); unchanged.
- Order: requests are now strictly one after another within a tab. The read after a save or a frame starts when the earlier request settles, not at once; the test of the save checks that.
- State: one ref holding the last request's settle promise, set when a request is sent, never cleared; it lives with the mounted strip.

**Adversarial pass (mine).**

- A request that never answers: the client aborts it at its operation deadline, so the next read is not held for ever.
- A request that fails: the ref settles either way, so the next read goes out.
- Three changes in a row while one request is out: each cancelled run stops at `throwIfAborted`, and one request follows the first.
- Mutation, restored from a backup copy: without the wait, the save test's "one request so far" check fails.

## 2026-12-18 — PR-E: review round 5 (GPT-6.2 Sol, 7063fe6ba), the fix at the server, and the pass before round 6

One blocking finding and three not blocking.

- **Blocking — a save could hide the warning for a key still refused.** After a save the tab reads provider status and readiness together, and both ask the guest for the same key's status. The worker runs one command a provider and answers the other as busy; when readiness was the one refused, it had no observation and answered `ready`. Opening Settings › Agents does the same, since the strip and the page read together. This is the third round on one class (rounds 3 and 4 were readiness against itself), so the client-side fixes were not converging.
- **The class and its cause.** Every case is one server rule: *a key observation answered busy counted as a key that can run*. Ordering requests in one tab (round 4) removed one way to collide and left the others: another read in the same tab, another tab, a check in a dialog.
- **The fix, at the cause.** `askKeyStatus` (`intake-server/src/agents/credentials/key-status-ask.ts`) asks the worker again while it answers busy, every 100 ms, within the 2 s status deadline the single ask already had. `keyObservations` uses it, so readiness and the provider status read both gain: the status read no longer shows a key as unknown for one read either. The worker still queues nothing, as the `shared-vm-execution` spec requires; the API asks again. The strip's one-request-at-a-time rule from round 4 stays: it saves the guest a command and costs nothing.
- **What is left, on #1028 (back to Low).** A command that keeps the provider's slot for the whole 2 s, such as a slow check in a dialog, still leaves readiness without that key's observation. The Check again refusal the issue was opened for is unchanged.
- **Not blocking — Reload after an unconfirmed save reads readiness again, or when nothing was saved.** Declined: it is one extra read of a route that reads on a timer anyway, and it shows nothing wrong.
- **Not blocking — the app fakes answer `ready` without modelling settings.** Commented on #1027.
- **Not blocking — no test held the first request across the socket's first `ready`.** The component test now checks that no request is given an abort signal. The feature-level case is commented on #1011.

**Impact check of the fix.**

- Callers of `keyObservations`, by `rg -n "keyObservations" intake-server/src`: `credentialStatus` (the provider status read with `credentials=true`) and `keyFailures` (readiness). Both want the retry.
- Other senders of a `status` key command, by `rg -n "action: 'status'" intake-server/src`: only `askKeyStatus` now, apart from the guest's own handler and tests.
- Time: the total wait is still bounded by `STATUS_REQUEST_TIMEOUT_MS`; each ask is given what is left of it. A read with no worker is unchanged.
- State: none stored. The command has no dispatch key, so asking again sends the guest nothing it could apply twice.
- Sibling: the provider status channel has its own single ask of the guest and no busy answer; unchanged.

**Adversarial pass (mine).**

- A worker busy for the whole deadline: 20 asks, the last with 100 ms left, then the busy answer. No wait without end.
- No reply, and `not_sent`: returned at once, not asked again, so an unreachable worker does not cost 2 s of retries.
- Mutations, each restored from a backup copy: with the retry off, two unit tests fail; with `keyObservations` back on a single ask, the new readiness integration test fails.
- Two keys in use: each provider's ask loops on its own, in parallel as before.

## 2026-12-18 — PR-E: review round 6 (GPT-6.2 Sol, a41e3efc2) and the pass before round 7

One blocking finding and two not blocking, all in round 5's new `askKeyStatus`. All three are fixed.

- **Blocking — the ask could be dropped with no contention at all.** The budget passed to the worker was what was left on the monotonic clock, which reads fractions of a millisecond; the command's expiry then was not an integer and the worker refuses such a message. My tests missed it: the unit test's manual clock read whole numbers, and the integration test stood in for `send`. A defect I introduced in round 5, caught before merge. Budgets are now whole milliseconds.
- **Not blocking — the last retry could leave the worker no time to answer.** The worker answers nothing once less than its reply margin (150 ms) is left. The loop now stops when a retry would be sent with no more than that.
- **Not blocking — retries from several reads could fill the worker's table of live requests (64).** Reads of one key that overlap now share one ask, kept in a map for each worker object while it runs. That bounds the retries to one loop a key, and it also removes the collision this class began with: a status read and a readiness read of the same key, sent together by one page, are now one command.

**Impact check of the fixes.**

- The shared ask: its two callers reach it through `keyObservations`, and both read the same answer, which carries its version, so a caller still drops an answer for a version no longer in use. The map entry is removed when the ask settles, by success or failure, so a later read asks again. It is memory of work in flight in one process, not stored state: a restart has nothing to recover.
- Other callers of the worker's `send`, by `rg -n "worker\.send\(" intake-server/src --glob '!*.test.ts'`: one in `provider-check.service.ts`, two in `credential-holds.service.ts` and one in `credential-commands.service.ts`. All four pass `budgetLeft(...)`, which floors. `askKeyStatus` was the only fractional one.
- Order and time: unchanged bound, the 2 s status deadline.

**Adversarial pass (mine).**

- A clock reading fractions, with time passing inside `send`: budgets 2000, 1899, 1799.
- The worker busy throughout: 19 asks, the last with 200 ms.
- Three reads together, two of one key: three commands, not four, and a later read asks again.
- The real client and worker over PostgreSQL, on the system clock, with another command for the provider held open: the status is answered busy, asked again and answered once the slot is free. With the floor removed this test fails, as do the unit tests for each of the three rules when that rule is removed. Each restored from a backup copy.

## 2026-12-18 — PR-E: review round 7 (GPT-6.2 Sol, 9dfde83e5) and the pass before round 8

One blocking finding and four not blocking, all in `askKeyStatus` or its tests.

- **Blocking — a read that joined an earlier read's ask inherited its deadline.** Round 6's shared ask gave a late read whatever the first had left, so a read starting 1.7 s after another could lose its observation after 100 ms.
- **Not blocking — a read could join an ask sampled before a check of the same key finished**, and show the earlier result.
- **Not blocking — a wait that ended late could still send an ask with less than the worker's reply margin left.**
- **Not blocking — the real-channel test could pass without the worker ever answering busy**, and left its held command open on failure.
- **Not blocking — the unit test's version ID was not one the command parser takes.**

**Decision: the shared ask is removed.** It was added in round 6 for a Low finding (retries from several reads filling the worker's table of 64 live requests) and caused this round's first two findings. Per-caller deadlines on a shared loop, plus a freshness generation, would be more machinery than the problem warrants. Each read now has its own deadline and asks, as in round 5. The traffic is bounded another way: the wait between asks is 250 ms, so a read sends at most 8 asks for a key in its 2 s. The table then fills only with eight reads of a provider's key overlapping while its slot stays taken; recorded on #1028.

The loop now reads the whole-millisecond budget immediately before each ask and returns the last answer when no more than the reply margin is left, so a late timer cannot send a useless ask. The real-channel test waits, bounded, until the worker has answered busy, and frees its held command in `finally`. The unit test uses a 32-character hex version.

**Impact check.** `askKeyStatus` holds no state again; its one caller, `keyObservations`, is unchanged. The page's own collision (a status read and a readiness read of one key together) is back to being settled by the retry, not by sharing: one of the two is answered busy once and asks again 250 ms later.

**Adversarial pass (mine).** A fractional clock (budgets 2000, 1749, 1499); the worker busy throughout (8 asks, the last with 250 ms); a busy answer with 400 ms left followed by a wait that overruns by 100 ms (no further ask); a read starting 1.7 s after another that is still being refused (its own 2 s: asks with 2000 and 1750 ms and gets its answer). Mutations, each restored from a backup copy: no floor, no margin check and no retry each fail a unit test.

## 2026-12-18 — PR-E: review round 8 (GPT-6.2 Sol, 47a87cbab), and where the loop stops

One finding called blocking and three not blocking, all on `askKeyStatus` and its tests.

- **Called blocking — a slot freed late in a read's 2 s is not asked for again.** With asks 250 ms apart and the worker's 150 ms reply margin, the last ask goes out about 1.6 s in. A slot freed after that is not tried. **Decision: not blocking, and the helper is not changed again.** This is the tail already on #1028 (a command holding the slot through the read's deadline), about 0.4 s wider than that entry said; the entry now says so. It needs a check running for 1.6 s or more of one read's 2 s, and the next read within a minute corrects it. Rounds 5 to 7 each changed this helper and two of those changes brought the next round's finding, so a fourth change for a narrower tail is the wrong trade. The server-side direction on #1028 (a key with no observation at the deadline must not count as able to run) closes the whole tail.
- **Not blocking — three test gaps, fixed.** The late-timer test now arms the wait and fires it late; with the guard moved to before the wait it fails. The own-deadline test uses one worker for both reads. The real-channel test bounds its wait for the guest and joins both its tasks in `finally`.

**The loop on PR-E, for the record.** Eight rounds. Rounds 1 and 2: a superseded readiness answer shown (rule: cancel in the cache before reading again). Rounds 3 to 5: a key observation answered busy counted as able to run (fix at the server: ask again). Rounds 6 to 8: defects and limits of that new helper. `47a87cbab` is the last reviewed commit of source; the commit after it changes tests and Markdown only and is not re-reviewed.

## 2026-12-19 — Qualification: a personal Claude Console key is refused by its shape

During task 11.2 on the real VM, Mitch pasted a new Claude Console API key starting `sk-ant-usr-`, and the dialog refused it before sending ("That doesn’t look like a key"). The change had taken `sk-ant-api03-` as the only key shape, and two copies of the rule enforced it: the contract's `CLAUDE_API_KEY_PATTERN` (which the dialog and the API check) and the guest's own copy in `credential-command.ts`. Anthropic's API keys page now describes personal and service-account keys beside the legacy workspace keys and does not list their prefixes; Mitch's key shows `sk-ant-usr-` is one of them.

**Fix (follow-up PR from `main`).** The contract's pattern accepts any `sk-ant-<letters><digits>-` key with a body of 10 to 2048 characters, except setup tokens (`oat…`), OAuth refresh tokens (`ort…`), session keys (`sid…`) and Admin API keys (`admin…`), which also start `sk-ant-`. The guest now builds its key patterns from the contract's, so the dialog, the API and the guest share one rule. The token dialog's guess that a pasted text is an API key is now the contract's key pattern itself. The setup steps say the key starts `sk-ant-`, and ask for a key scoped to one workspace. The guest runs this check, so the VM image needs a refresh (`pnpm vm:setup`) before the new shape is accepted end to end. Regression tests: the contract's shapes, the guest command's shapes and the dialog; each fails with the old pattern restored.

**A limit found beside it.** Anthropic answers 400 to an organisation-scoped key that sends no `anthropic-workspace-id`, and the app never sends one, so such a key cannot be used and its check reads as unavailable. Filed as #1065 (Medium, Missing Functionality), with `TODO(#1065)` at the header in `model-catalog/readers.ts`. The design artifact's copy of the setup steps is not edited; it changes only when Mitch asks.

### Key-shape fix: review round 1 (GPT-6.2 Sol, 60d2b260c)

Bar: a current Console key of an ordinary type refused, a setup token or Admin API key accepted as an API key, a token or OpenAI key regression, or the guest failing to load the contract import. Two earlier attempts at the round made no tool calls and reviewed nothing; the third ran. No blocking finding. One Low finding, fixed: an Admin API key pasted as a subscription token was told to switch to API key authentication, which refuses it. The other-method guess now leaves out `admin` as well as `oat`, and the dialog test pastes an Admin API key into the token field (it fails with the old guess). Pre-review impact check for the fix: the guess has one reader (`credentialProblem` in the same module); no sibling guess sets Admin API keys apart.

### Key-shape fix: review round 2 (e6b8e2d2e)

The GPT-6.2 Sol reviewer declined this round twice without opening a file ("exploit-oriented review", then "cannot qualify the credential-type distinctions"), as it nearly did in round 1. A fresh read-only Claude reviewer ran it with the same brief and bar. No blocking finding; four not blocking:

- **Fixed — the token dialog's API key guess was a second copy of the key rule.** It now is the contract's key pattern, so "looks like an API key" means the key field would accept it; a short `sk-ant-usr-` text in the token field now gets the plain not-a-token message (tested).
- **Fixed — other `sk-ant-` credentials were taken for API keys.** OAuth refresh tokens (`ort…`) and session keys (`sid…`) join setup tokens and Admin API keys on the refused list (contract and guest tests).
- **Fixed — notes wording.** The entry above said "three places" for two copies and described the round-1 guess.
- **Filed — an older guest image fails the new shape as a generic error.** It closes the connection on a command it cannot parse, and both sides still speak `/3`, so the host cannot say the image is outdated. Until `pnpm vm:setup` it is a retry loop with no hint. #1067 (Low, related to #476), `TODO(#1067)` at the guest's handler. The protocol is not bumped here: that would refuse every credential command to an outdated guest, wider than this fix.

Pre-review impact check: the key pattern's readers are the contract schema (dialog and API), the guest's `credentialCommand` and now the token dialog's guess; the redaction patterns match any `sk-ant-` text and are unaffected; `CLAUDE_TOKEN_PATTERN` in the guest is still its own copy, left as it was.

### Key-shape fix: review round 3 (72086557b), and where the loop stops

Same read-only Claude reviewer, same bar. No blocking finding; two nits:

- **Fixed — the guest test did not try a session key.** It now refuses `sk-ant-sid01-` too, so "contract and guest tests" above holds.
- **Kept on purpose — the key dialog's "looks like a token" guess is `/^sk-ant-oat/`, not the token pattern.** A truncated or mangled token pasted as a key is pointed at the token field, which is where it belongs; the narrower guess would call it "not a key" instead. Not a defect, so no issue.

The loop stops at round 3: no blocking finding. The commit after `72086557b` changes a test and this file only and is not re-reviewed.

## 2026-12-19 — Qualification: a Claude API-key turn on the VM is refused at start

With a personal Console key saved (after #1066 and a VM image refresh), both Claude turns Mitch ran failed at startup with `agent_tool_refused`. The raw output shows the cause: API-key Claude turns run with `--bare`, and bare mode offered only Bash, Edit and Read of the eight guest tools the session asked for, so the init check (which wants exactly the guest tools and the intake tools) refused it. A VM subscription turn on 2026-12-18 listed all eight. The session fake ignored `--bare`, so no test saw it. Reached by every Claude API-key turn on the VM; task 11.2's API-key step depends on it.

**Fix (follow-up PR from `main`).** A guest tool session no longer passes `--bare`; a host session still does. In its place, the init check now requires every API-key session to report `apiKeySource: ANTHROPIC_API_KEY`, so a turn the CLI starts on another sign-in is refused before any tool call (its opening request may already have gone out). The fake now applies `--bare` to its built-ins as the real CLI did and reports the key source; the guest-tools tests failed against it before the fix, and the new test (each place: runs on the key, refused when the CLI reports another source) fails without the new check. `intake-server/src/agents/ARCHITECTURE.md` describes the split.

**Decision (Mitch, 2026-12-19): show the model list from a check before Save.** Mitch saw the model row wait until Save after changing the sign-in (#1013). Of the two fixes offered (say why it waits; or show the list the check already read), he chose the second. A check reads the provider's list but returns only its count today. To be planned as its own decision and task in this change, with its state-table rows, and delivered in its own PR; a method switched to without a new check keeps waiting for Save, with wording that says so.

### Guest-tools fix: review round 1 (6f1890be2)

The GPT-6.2 Sol reviewer declined without opening a file; a fresh read-only Claude reviewer ran the round. No blocking finding; four not blocking, all addressed in wording:

- **The fake's key source is cited only for `--bare`.** The fixture comment now cites both real frames (API key under `--bare`, subscription) and says the non-bare API-key value is unobserved: the first VM API-key turn after merge is its check. If the CLI names another source there, that turn is refused at start, as every VM API-key turn is today, so nothing gets worse.
- **"Cannot run on another sign-in" overstated the check.** It refuses before any tool call, after the opening request may have gone out; this entry, `ARCHITECTURE.md` and the PR now say so.
- **The docs said "host" where the rule is "not a guest tool session".** A VM lane without the tool worker still uses `--bare`. `ARCHITECTURE.md` and the probe README now name the rule.
- **The new test's turns are not started through `ownedTask`,** like the file's other turns: two more cases of #726 (Low), named on the PR.

**CI on `44ad502b4`.** Two checks failed after `main` gained the documentation checker (#1089), merged into the branch. `intake-server/src/agents/ARCHITECTURE.md` is far over its word budget and may not grow: its two bare-mode passages are rewritten to net fewer words than on `main`, and the Adapters entry no longer says Claude disables built-in tools (guest tool sessions have eight). The written-lines coverage rule wanted the new adapter lines run by unit tests: the two rules move to `session/claude-auth.ts` (`claudeBareMode`, `requireClaudeKeySource`) with a unit test beside it, since `session-admission.ts` is on the functional-test gap list and may not grow.

**Pre-review impact check and adversarial pass (`6f1890be2`, and `c202d17d6` after the CI fixes).** Readers: `claudeBareMode` and `requireClaudeKeySource` are called only from `runClaudeSession` (the launch arguments and the init check). Siblings: the native-session probe's own `--bare` switch (`scripts/native-session-probe/claude.cjs`) is a separate offline tool and is left as it is; Codex sessions have no bare mode. Order: the key-source check runs after the tool check on the init frame, so a frame wrong on both reports `agent_tool_refused`; both come before any assistant frame is read. State: none stored; resume provenance is unchanged and no VM API-key conversation was ever admitted. Adversarial pass (mine): host API-key keeps `--bare`; a VM session without it still has empty setting sources, strict MCP and the skills, commands, plugin and agent checks; API-key turns get no subscription token mount; the key source refuses `none`, `apiKeyHelper`, `ANTHROPIC_AUTH_TOKEN` and a missing field; subscription turns are not checked; `Boolean(host.guestTools)` treats an unset flag as a host session, as before. Nothing found.

**Round 2 (`c202d17d6`, same Claude reviewer).** No blocking finding. Fixed after it: the Adapters entry says the agent and plugin sets are exact again; this impact record. The loop stops: the commit after `c202d17d6` changes Markdown only.

## 2026-12-21 — Qualification: a Claude API-key turn runs on the VM

After #1095 merged (`3de013f25`) Mitch restarted the dev server, with no VM image refresh, and ran API-key turns. Read-only queries on the dev database: five attempts from 03:53 to 03:56 UTC ran on key version `fa5c19e1`; four finished and were accepted. Every init frame names the eight guest tools, the intake tools and `ANTHROPIC_API_KEY` as key source, the first observation without bare mode. Step 11.2 for the Claude API key passed.

The fifth attempt, `48f9e8da`, finished its work (its proposal was accepted and the result was a success). The CLI then sent a second init frame, which the adapter refused as `agent_protocol_invalid`, so the attempt was recorded as failed. The turn had run a slow shell command tracked as a task, and the second init reports the working directory that command moved to. This is a session-adapter defect that predates this change and is not specific to API keys: #1126 (High). At Mitch's request a separate pull request fixes it.

The old Claude token `9cea410c` is still the guest's default, so clean-up keeps it by design (decision 3's clean-up never chooses the guest default).

## 2026-12-21 — Plan: a checked credential's model list before Save

Mitch chose option 2 for #1013 on 2026-12-19 and approved its design: the check returns the list it already reads, the hold keeps it, the card shows it before Save, and the save publishes it as the new version's list until the regular read replaces it. Added design decision 15, the state-table cells for the hold record, the draft hold reference and the stored model list, the app-settings and shared-vm-execution scenarios, the proposal's scope line and task 20. A check answer may now use the catalogue frame limit, since a list doesn't fit the 8 KiB command frame, and the command protocol version moves up, so the VM image needs `pnpm vm:setup`.

### Model list before Save: plan review round 1 (`816299e33`, Codex)

Codex read no files on the first run; the documented script's run reviewed (12 commands). It also confirmed that the read a save requests runs even for a fresh row, so that check left task 20.1.

| # | Severity     | Finding                                                                                                        | Fixed in the plan                                                                                                              |
| - | ------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1 | Blocking     | After Save the page marks its catalogue stale, so the earlier list would show until the next catalogue answer. | The page keeps the adopted hold's list for that version until an answer for it lands; a delayed-answer regression.             |
| 2 | Blocking     | A same-method replacement with no list kept the saved credential's list authoritative, with warnings.          | Any changed credential or method without a held list shows the saved list marked as from an earlier sign-in, with no warnings. |
| 3 | Blocking     | A Codex key check has only IDs; Codex's catalogue also needs the pinned CLI's names and efforts.               | Codex keys carry no list in this change; recorded as a deferred limit in the design's risks.                                   |
| 4 | Non-blocking | A list the normaliser refuses had no stated outcome.                                                           | The hold is kept with no list.                                                                                                 |

**Impact check before round 2.** Readers of the changed rules: the page's catalogue views and earlier-sign-in mark (`catalogViews`, `useModelCatalog`'s `signInsSaved`), the warnings on model and effort, Read again (decision 14) and the save's read request (`requestVersionRead`, `catalogReadDue`). Siblings: every way a draft changes a credential without a list (Codex key, ChatGPT sign-in, shape-only token, method switch, same-method replacement) now follows one rule. Ordering: the page's held list stands only until an answer for the adopted version, so a late answer for an older version can't bring back the earlier list and an answer for the new version always wins. Adversarial pass: Discard after a save-in-flight, a save refused for an expired hold (no adopted list is kept), two tabs, the hold list of a method the card no longer shows; nothing further found.

### Model list before Save: plan review round 2 (`aeaa428e4`, Codex)

| # | Severity     | Finding                                                                                                                                 | Fixed in the plan                                                                                                              |
| - | ------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1 | Blocking     | The catalogue answer names no version, so the page can't tell an answer for the adopted version from a late one for the version before. | The answer gains `version_id` (VM rows; null for the built-in list and on host profiles); a regression for two saves in a row. |
| 2 | Non-blocking | The page's kept list had no state-table row.                                                                                            | Row "Adopted list awaiting its read".                                                                                          |

**Impact check before round 3.** `version_id` is a new optional-to-read field: every catalogue answer reader (`useModelCatalog`, `catalogViews`, the pickers, the readiness strip) ignores it except the kept-list rule. Siblings: host profiles and the synthetic profile answer null, so they never clear or match a kept list, and they never hold one, since holds exist only on VM profiles. Ordering: a save's confirmation sets the kept list before its catalogue refetch, so no answer can arrive between them for that version.

### Model list before Save: plan review round 3 (`60b9d3f83`, Codex)

| # | Severity | Finding                                                                                                                        | Fixed in the plan                                                                                                                 |
| - | -------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 1 | Blocking | Tab A saves, tab B saves again before A's answer lands: A's kept list waits for an answer naming its version that never comes. | By design, below.                                                                                                                 |
| 2 | Blocking | The API role can't write the catalogue's list columns, so the save transaction would fail.                                     | Column grants (`models`, `source`, `read_at`) for the API role, with a restricted-role regression; later reads stay the worker's. |

**The loop wasn't converging on finding 1's class.** Rounds 1 to 3 each found a case of the same rule: how long a list kept apart from the catalogue cache stays shown. Instead of a fourth patch, the page keeps no separate list: the save's reply carries the catalogue answer read in its transaction, and the page writes it into the catalogue cache where `signInsSaved` marks lists stale today. Every later answer replaces it under the cache's existing rules, so no lifetime of its own exists to get wrong. Removed: the answer's `version_id` and the state-table row "Adopted list awaiting its read". Told Mitch.

**Impact check before round 4.** Readers of the save reply: the page's save confirmation and its replay after a lost answer (`Try again` with the same save ID), which reads the receipt; a replayed reply carries no catalogue answer, so the page marks the list stale as today and the refetch shows the published row. Siblings: providers saved without a list keep today's stale mark. Ordering: `signInsSaved` cancels reads in flight before writing, as today.

### Model list before Save: plan review round 4 (`4e85bf272`, Codex)

| # | Severity | Finding                                                                            | Fixed in the plan |
| - | -------- | ---------------------------------------------------------------------------------- | ----------------- |
| 1 | Blocking | A late save reply could overwrite a newer catalogue answer written into the cache. | By design, below. |
| 2 | Blocking | A save replayed after a lost reply carried no answer, so the gap came back.        | By design, below. |

**Same class again, so the page-side copy goes.** Rounds 1 to 4 all turned on a list the page placed in its cache or kept beside it, racing newer answers. The plan now adds nothing on the page: after Save it marks and refetches as today, and the refetch already shows the row the save published. The earlier-sign-in mark lasts one catalogue request instead of a VM read. That gives up the instant hand-over rounds 1 to 3 asked for, which the plan itself had promised; the list before Save, the point of option 2, is unchanged. The save reply carries no catalogue answer. Told Mitch.

**Impact check before round 5.** Readers: only the server changes what the refetch returns; `signInsSaved`, its cancel and refetch, replay and other tabs run as today. Sibling: a save with no list behaves as today.

### Model list before Save: plan review round 5 (`43706d211`, Codex)

| # | Severity | Finding                                                                                                                   | Fixed in the plan                                                                                                                    |
| - | -------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | Blocking | The worker replies to the API through `pg_notify`, under 8,000 bytes before sealing, so a list could never reach the API. | The worker writes the list to `agent_credential_check_list` before a small reply; a state-table row; tests through the real channel. |
| 2 | Blocking | Earlier scenarios still said an earlier list stays marked until a read lands, and that Read again is always offered.      | Those scenarios now cover saves whose check listed no models, and Read again names its exception.                                    |

**Impact check before round 6.** Readers of the check's answer: the API's hold service now reads the list row instead of the reply; the reply's validators (`credential-command.ts`, the channel) see one more field. Siblings: Codex and ChatGPT replies carry no list and write no row. Ordering: the row is written before the reply is sealed, so the API never reads a reply without its row; a reply lost after the row was written leaves a row clean-up removes with its version.

### Model list before Save: plan review round 6 (`9c87ef340`, Codex)

No blocking finding; the loop stops. One non-blocking finding, fixed in the plan: a lost reply leaves a checked-list row with no hold record, which clean-up didn't remove. Clean-up now removes it when it deletes that orphaned version, with a regression in task 20.3.

## 2026-12-21 — Task 20.1: readers of the check answer, the hold and the catalogue rows

Searches: `COMMAND_FRAME_LIMIT`, `COMMAND_PROTOCOL`, `LEGACY_COMMAND_PROTOCOLS`, `model_count`/`modelCount`, `claudeApiModels(`, `requestVersionRead(`, `agent_vm_model_catalog`, `agent_credential_in_use`, `credentialCommandServer`, `replyAnswer`, across `intake-server/src`, `contracts/src` and `frontend/src`.

- **Guest answers.** `api-key.ts` (`models()`, the `check` action) and `claude-token-check.ts` (`checkClaudeToken`) build the held answer; both have the pages in hand. The guest's catalogue reads already trim pages (`trimModelsPage`) and validate them with `claudeApiModels` before sending (`api-key.ts` `keyCatalogReader`, `credential-catalog.ts`), so a check does the same. Codex keys get no pages (`openAiModels` IDs only; decision 15).
- **Frames and protocol.** `COMMAND_FRAME_LIMIT` is used by the guest server (`credential-command.ts`, request read and answer send) and the coordinator (`coordinator.ts`, command send and answer read). Only the answer direction moves to `CATALOG_FRAME_BYTES`. `COMMAND_PROTOCOL` is read by the coordinator's greeting; `/3` joins `LEGACY_COMMAND_PROTOCOLS` so a guest still on it is refused as outdated.
- **Answer validators.** The coordinator (`commandAnswer` → `keyAnswer` and the token decoder) and the API (`replyAnswer` → `guestCommandAnswer`) share one validator, so the guest's `models_pages` and the worker's `listed` need two shapes: the worker accepts the guest's, the API the worker's.
- **Worker.** `session-worker-main.ts` passes `commandBridge.credentialCommand` as the channel's runner; the list row is written there, between the bridge's answer and the sealed reply.
- **API.** `credential-holds.service.ts` `checkedHold` builds the hold reply; `agent-page.service.ts` adopts, retires, selects and calls `requestVersionRead` in the save transaction, where the publish goes. Grants in `processing/grants.ts`.
- **Clean-up.** `credential-cleanup.repository.ts` works on hold rows only. Departure from decision 15's wording: a list row goes when its hold is `deleted`, or when no hold names it ten minutes after it was written (the API records the hold within the request's deadline, so such a row can never get one). This needs no guest call.
- **Catalogue.** `catalogReadDue` reads a requested row first, so the save's request replaces the published list (`model-catalog.service.ts`). The frontend's `signInsSaved` marks and refetches.

## 2026-12-21 — Task 20: implementation notes and pre-review impact check

- **Design reference:** the Bench Intake Redesign artifact has no model row state for a list read at check time. The nearest boards are S9 (Read again) and R5 (model list states), so the card uses S9's popover with no action and the picker uses R5's quiet note in the list. Departure recorded here and on the PR.
- **Method switch:** before this change a switch of sign-in method with no save showed "Reading…" (the #1013 marker in `agents/model-catalog.ts`). The page now asks for the saved method's lists and applies the draft on top (`draft-lists.ts`), so a switch shows the saved list marked as from an earlier sign-in with "The list for the API key is read after you save." That marker is removed.
- **Expired hold:** a hold the server said ran out is treated as no change, so its list goes away, as the spec's Discard and expiry case asks.
- **Sequence test:** `check-list.sequence.integration.test.ts` (harness `intake/check-list-sequence`, 12 seeds in CI) generates checks, unlisted checks, saves and worker reads that begin before a save and land after it. After every step no version's row moves to an earlier list or loses a list without a later read, and a save that adopts a listed hold shows that list, not as from an earlier sign-in. It stands in for the plan's extension of the catalogue sequence test, which drives the scope rows, not the version rows.
- **Impact check (readers, siblings, ordering, clearing):**
  - Readers of the held answer: `rg "outcome: 'held'"` outside tests finds only the guest (`credential-command.ts`, `api-key.ts`); every worker reply passes `storeCheckList`, and the API's `checkedHold` now requires `listed`.
  - Readers of `CredentialHold`: the hold reply, `GET` holds, the frontend `CardCredential` and `HeldCredential`; `sameCredential` and `saveRequest` read only `hold_id`.
  - Replays: a check's reply is replayed from `idempotency_record`, whose 256 KiB limit fits a 64 KiB list.
  - Ordering: the list row is written before the reply, and the publish runs after `selectCredentialVersion` and before `requestVersionRead` in the save transaction, so the read that follows always replaces it.
  - Clearing: clean-up removes a list with its deleted hold, or an orphan after 10 minutes; adoption never deletes it, and the published catalogue row is the version's own.
- **Checks:** intake typecheck; new unit, integration and sequence tests; the affected PostgreSQL and functional files; frontend typecheck, lint, build and every frontend test, with load-related timeouts rerun alone and passing. Five server mutants and two frontend mutants were caught.

## 2026-12-21 — Task 20 review round 1 (Codex, 729b6e9d3)

- Codex read no files on the first run, so it was resumed with a corrective message, after which it read the diff and the plan.
- No blocking findings. Two non-blocking ones, both fixed before merge:
  - A Codex key replaced without a list kept the saved key's "Key can't use" marks. `draftLists` now clears `usable` on an after-Save list, since it was read for the saved key.
  - A picker whose provider's first read is still running left out the after-Save note. The waiting branch now adds it, as the card line already did.
- Impact check of the fixes: `usable` is read only by `modelOption` and `chosenOption`, and a held Claude list never carries it. The waiting branch's note uses the same helper as the other notes.
- Also in this commit: the Settings fixture's Claude checks list the current models, and its save publishes an adopted hold's list (`fakeModelCatalog().published`, citing `publishCheckList`), for the demo.

## 2026-12-21 — Task 20 review round 2 (Codex, cbb9ef20c)

- Codex again read no files at first and was resumed. No blocking findings, and no regressions from the round 1 fixes. Two non-blocking findings, both fixed before merge:
  - The Settings fixture's simulated read landed a subscription list over a published API-key list. It now keeps the key's method and the API source, as the server reads a key's version.
  - A saved list whose reread failed kept its failure state under a credential change, without the earlier-sign-in mark. It is now marked, and keeps Try again.
- Impact check: the failed-list change is read by `catalogLine`, the card's list warning, `listRead` (Try again stays, since the reread failed) and the picker's earlier-sign-in note, which replaces the failure note for this case. The fixture change affects only the fixture page and its test.

## 2026-12-21 — Task 20 review round 3 (Codex, 14dc71d29)

- Codex declined its shell at first and was resumed. No blocking findings; the failed-list fix behaves as intended.
- One low, fixture-only finding: under `?models=setup_token` a saved key's read landed the setup token's built-in list. This is the same class as round 2's fixture finding (the simulated read ignored the version's method). So rather than patch the case, the fixture now decides every landed read by the method in one place (`landedList`): a key's version lands the current list from the API, a setup token's the same again, any other the current list. Tested in both fixture states.

## 2026-12-23 — Qualification record on `bench-agent-m1-local` (tasks 11, 13.4 and 20.6)

Mitch made every check, save and turn through the app with real sign-ins. Results come from read-only queries of the dev database and what Mitch saw on screen. The sessions and attempts of 18 to 21 December have since been cleared from that database, so their results are as read at the time. Times are UTC.

| Step                                      | Task       | Result                                                                                                                                                                                                                                     |
| ----------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Refresh through both entry points         | 13.4, 11.1 | Passed, 18 December. `pnpm vm:setup` finished and reopened admission; `pnpm dev` then started its four relays on the refreshed image.                                                                                                      |
| Existing sign-ins imported and still used | 11.1       | Passed, 18 December. The Claude token and ChatGPT sign-in were the defaults. Three Claude turns and the Codex turns on them were accepted.                                                                                                 |
| Claude setup token                        | 11.2       | Passed, 18 December. Checked 04:34:49, saved 04:35:13, two turns accepted. Its catalogue row held 14 models read from Anthropic's API one second after the save.                                                                           |
| Claude API key                            | 11.2       | Passed, 21 December, after #1066 and #1095. Four of five turns accepted; the fifth was #1126, since fixed.                                                                                                                                 |
| Codex API key                             | 11.2       | Passed, 21 December. OpenAI listed 95 models at the check, and five turns were accepted once the account had credit (#1131). The key's own model list is never read: #1201.                                                                |
| ChatGPT sign-in                           | 11.2       | Passed, 23 December. Checked 04:17:40, saved 04:17:44, and later turns on it were accepted.                                                                                                                                                |
| Refused key                               | 11.2       | Passed, 23 December. Anthropic and OpenAI each refused a made-up key of the right shape. The dialog said so, and no hold was stored.                                                                                                       |
| ChatGPT sign-in swapped during a turn     | 11.3       | Passed, 23 December. Turn 1 of attempt `1375bfd1` started 04:16:58 on version `c7329721`, the save landed 04:17:44, and the turn was accepted 04:21:39. Every later turn used `b2166771`.                                                  |
| Model list before Save                    | 20.6       | Partly passed, 23 December, after `pnpm vm:setup` for protocol `/4`. Two checks of a Claude API key each stored a list of 16 models, and Mitch saw it work before any save. A Claude token, the list after Save and a Codex key are #1200. |
| Token replaced during a turn              | 11.4       | Deferred: #1200.                                                                                                                                                                                                                           |

**Deferred at Mitch's request (2026-12-23):** task 11.4 and the rest of 20.6. #1200 has the steps. Their boxes stay unchecked.

**Departures**

- **An expired hold was not tried on the VM.** No setting shortens the one-hour expiry, so automated tests alone cover it (Mitch agreed on 2026-12-18).
- **Clean-up refusing to delete a token in use is unlikely to be seen on the VM.** Clean-up waits 10 minutes after a replacement, longer than the turns seen. Automated tests cover it.
- **Task 20.5 named two architecture files; #1135 updated `credentials.md` instead.** `intake-server/src/agents/ARCHITECTURE.md` links there for credential lifetime, and `frontend/ARCHITECTURE.md` doesn't describe model lists, so neither was left out of date. Found by review round 1 of the record (Codex, `e8f530c26`), its only finding.

**Also seen:** Codex attempt `99747ff0` failed with `agent_tool_refused` on the new sign-in, after its proposal was accepted. The record doesn't name the refused tool: #1199. The job's second attempt finished. Raw output is withheld on ChatGPT sign-ins by design.

## 2026-12-23 — Fix: a saved Codex API key's model list was never read (#1201)

**Cause.** A list read points `CODEX_HOME` at a new directory it never made, and Codex 0.166.0 exits at start when that directory is missing. A turn makes its own first (`turn-runtime.ts`). Reproduced with the pinned CLI in the runner image, with no network and a made-up key: no list without the directory, the full list with it. The tests missed it because the fake CLI ignored `CODEX_HOME`. A host profile had the same gap until its first Codex API-key turn.

**Fix.** `hostCodexPages`, which the VM guest and the host both use, makes the home for an API key. It does not make one for a ChatGPT sign-in: that home comes from signing in, and an empty one could list models for a signed-out CLI. The fake CLI now exits as the real one does.

**Impact check.** Search: `CODEX_HOME`, `hostCodexPages` and `readCodexCliModels` under `intake-server/src`. Turns already make the home. The guest's ChatGPT sign-in and list read use a stored version's home. `builtins` deletes its whole root after each read, including the new directory. A home that is a link, or that others can read, is refused as `unavailable`; a turn refuses it too.

**Adversarial pass.** Tried a signed-out host ChatGPT profile (still unavailable and no home made; new test), two reads at once (each guest read has its own root; making a host home twice is harmless), and an aborted read (the root is still deleted). Found nothing.

The VM's image holds the guest code, so the fix reaches the VM at the next `pnpm vm:setup`. It has not been seen there; #1200 has the check.

## 2026-12-23 — Sync and archive (PR-Z, task 12)

**Order.** `pnpm openspec:overlap` gave one error and nine warnings. Mitch chose to sync this change first. The error was `bi-034-catch-version-skew-early`, which also changes "Relays start guests only on demand"; its plan is rebased onto the synced text in the same PR, and its notes say what changed. Among the warned changes, none edits a requirement this one touches, and `load-inventory-details-on-demand` adds a requirement that does not conflict.

**Drift.** `main` had changed three of the requirements since this change was planned. Two deltas already carried the newer text. "Agent settings section" had lost the sentence that both Web research switches are available under `shared-vm-agent/4`; it is restored in the delta and kept in the main spec. After the sync, every requirement of this change matches its delta, and every other requirement is unchanged.

**Review round 1 (Codex, `d0f2289bc`).** Two blocking findings, both fixed. "Older guest image" said a save is refused on an older image; a save writes only to PostgreSQL, so the scenario now covers checks and sign-ins. BI-034's two timeout requirements disagreed on a compatible guest started for another waiter; both now count it as busy. Searched the synced specs for other claims that a save needs the VM, and BI-034 for every `busy`, `idle` and `demand`: no others.

**Review round 2 (Codex, `bc3d1a6bb`).** Two blocking findings, both in BI-034's claim design: how long an unused guest lives, and a flowchart missing the capacity check. Round 1 had found one there too, so patching stopped. That design now states only the rules it must keep, checked against `turnConnection` and `leaveLane`, and its task 6.1 does the redesign.

**Review round 3 (Codex, `9fb324594`).** Two blocking findings, one fact: when an unused guest closes. The rule from the code, now used in every live mention: when its waiter stops waiting, or 30 s after it greeted, whichever is first. "Unclaimed started guest" had kept the older "30 s after the waiter has gone" in the main spec and both deltas.

**Review round 4 (Codex, `d2bee6cb9`).** Two blocking findings. BI-034's flowchart restated the claim rules and had drifted from them; it now refers to them. "A turn can't read holds" said the manifest names the credential version, but the start line selects it at dispatch. A search of the synced specs found no other place that said so.

**Review round 5 (Codex, `00349277f`), a pass over every synced requirement.** One blocking finding: three scenarios promised that clean-up deletes a replaced or removed credential, but it never deletes the guest's shared default. All now say so. One non-blocking finding: the card's Codex pill no longer has "Signing in". A search for the same claims found one more, "Before any turn" in "Status reads never change the guest", which this change's delta had missed. It is corrected in the main spec and in BI-011's copy of that requirement.

**Review round 6 (Codex, `d98e4e2cf`).** No blocking findings. One outdated clause, about status reporting a pending sign-in, is removed.

**Departures.**

- Tasks 11.4 and the rest of 20.6 left this change for #1200 at Mitch's request, so they are no longer checkboxes here.
- Task 12.4 asked for a closing keyword for #404. The rewording is documentation only, and a docs-only PR may not close an issue, so #404 is closed by hand after the merge.

## Open items

- \#1008 — a status stamped above the settings on screen is shown beside them (two tabs). Medium.
- \#1010 — the leave dialog's "couldn't be read back" also shows while the read is still running. Low.
- \#1011 — weak tests: two sequence-test mutants, the integration test's read order, the missing route test for a replaced sign-in, one fixture, and the Codex expiry test's real-time wait. Low.
- \#1015 — a refused request to read the model list again is not said. Low.
- \#1018 — a search matching only older models puts Enter on the open older-models toggle; as on `main`. Medium.
- \#1019 — Try again moves to the foot of a scrolling list, out of view, while it keeps the keyboard's place. Low.
- \#1020 — a read started from the list is announced as a disabled option. Low.
- \#1021 — the settings fixture's fake catalogue keeps the first attempt time after a reread. Low.
- \#1023 — a refused or failed Check again says nothing on the provider card. Low.
- \#1024 — `pnpm test:tooling` can fail when the placement test's probe file is deleted under the obligations check. Low.
- \#1026 — a status read can join a worker read that began before a save or a check. Low.
- \#1027 — the settings fixture's check and the check mocks leave out server rules. Low.
- \#1028 — a check can be refused as busy while a status read looks at the same provider's key. Low.
- \#1029 — a Check again in progress runs on after its server scope resets. Low.
- \#1031 — the readiness strip says "credential", not which sign-in can't run. Low.
- \#1033 — after an agent settings save, a Start fresh or sessions read already out can answer with pre-save state. Low.
- \#1065 — an organisation-scoped Claude API key cannot be used: no request sends `anthropic-workspace-id`. Medium.
- \#1067 — an older guest image fails a credential shape it refuses as a generic error, not as an outdated guest. Low.
- \#1230 — a checked Codex API key shows no model list before Save (decision 15). Low.
- \#1131 — a provider usage limit is reported as a connection failure. High.
- \#1199 — a Codex turn refused for a tool doesn't record which tool. Medium.
- \#1200 — replacing a Claude token during a turn, and the rest of the model list check, are not yet done on the VM (tasks 11.4 and 20.6). Medium.
