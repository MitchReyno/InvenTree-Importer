# Notes

## 2026-12-10T13:34+11:00 — Plan review: scope and bar

**Decision folded in before review.** On 2026-12-10, Mitch decided to use a Claude subscription token against Anthropic's `GET /v1/models`. It serves both as the token check and as the source of the shared VM's Claude subscription model list, in this change. He confirmed that a `claude setup-token` token gets the full list. His fallbacks apply only when Anthropic refuses OAuth on that endpoint: the list falls back to the CLI `initialize` read, and the check to a shape-only hold. Task 1 became a confirmation probe. #404 and #405 are now claimed fixed.

**Scope.** The plan artifacts: proposal, design, tasks, the three delta specs, and the BI-040 index entry. It covers:

- the page save, with validation and outcome states;
- held credentials and the ordered save with undo and resume;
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

| Check | Result |
| --- | --- |
| `openspec validate save-agent-settings-together --strict` | Passed |
| `pnpm openspec:overlap --change save-agent-settings-together` | Passed. It warns only that four active changes touch the same capabilities |
| `npx remark docs/PLANNED_FUNCTIONALITY.md openspec/changes/save-agent-settings-together --frail --no-stdout` | Passed |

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

| Area | Searched for | Matches and result |
| --- | --- | --- |
| Hold clearing | `newer hold`, `one hold per`, `at most one per` | Only the rejected-alternative line remains. The state table, guest spec and server hold record are updated. The dialog's Use releases the replaced hold (app-settings body). |
| Restore points | `one-hour expiry` | None left. The state table merges restore point and journal. Codex generation retirement now waits for finish and the last turn's exit. |
| Ownership | `scope lock`, `under the existing per-scope` | Decision 4 and the state table use the lease. The failure table and app-settings gain "Another save in progress"; task 7's outcome lists it. |
| Mounts | `gains an api_key`, `gains columns`, `private /run` | Task 2's stale store line is fixed. The catalogue container gains `claude-key` read-only for Claude's API-key list (task 3). Status and catalogue still read only credentials in place. |
| Catalogue | `source` readers | `guestReader`, the publisher and the stored row are covered by task 2.2.6. The frame trim applies to Claude's subscription and both API-key guest reads. |
| Readiness | Who reads the failure | The readiness read only. The card line stays historical; task 6 tests the replacement case. |

## 2026-12-10T14:55+11:00 — Plan review round 2 (946feb6e)

GPT-6.2 Sol found 10 important issues and no critical ones. It confirmed that round 1's other fixes hold. Nothing is fixed yet: the loop paused for Mitch's decision.

**The class that isn't converging: recovery and ownership of the cross-system save.** Round 1 found 2, 3 and 11 in it; round 2 found five more:

| # | Finding |
| --- | --- |
| 1 | A lost Postgres `COMMIT` reply is treated as failure, which undoes credentials whose settings did save. |
| 2 | A guest crash between the live write and the journal write is unrecoverable. |
| 3 | The finish work is lost once the intent is deleted, and a confirmed undo drops its own replay fence. |
| 4 | The lease fences the settings scope, but the guest credential is shared across scopes and legacy commands. |
| 10 | Codex rollback can delete the only restore point. |

The shared rule: the save is a distributed transaction with no durable decision record. Each case is a crash or lost reply at a boundary where neither side can work out the outcome.

**Other findings, outside the class:**

| # | Finding |
| --- | --- |
| 5 | A confirmed undo leaves the draft naming a consumed hold. |
| 6 | PR-B doesn't own the coordinator, relay and launcher route contract for VM API-key turns. Codex subscription egress must deny `api.openai.com`, even on the public branch. |
| 7 | The versioned catalogue request must name the authentication method; PR-D must own catalogue invalidation on page save. |
| 8 | Readiness needs a projection keyed by route and credential generation, plus status-cache invalidation on save. |
| 9 | PR-C changes the live validator before its client exists. PR-D removes guest commands an app-only rollback needs. |
