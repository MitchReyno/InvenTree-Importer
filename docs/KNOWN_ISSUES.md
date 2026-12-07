# Known issues

This register lists known defects and unhandled cases that a change found and deliberately left for follow-up, so none is lost when a review loop is scoped. Design and maintenance cost belongs in the [technical debt register](tech-debt.md), and planned features in the [planned functionality index](PLANNED_FUNCTIONALITY.md); entries cross-link where they overlap.

## Format

Each entry has a stable `KI-###` ID, allocated as the next unused number and never reused. An entry records its status, priority, area, how it is reached, its impact and the change or PR that found it. The area names the code and, where one applies, the [spec capability](../openspec/specs/) whose behavior the issue falls short of. Group open entries by priority; move closed ones to [Closed](#closed) with the change that closed them.

| Field    | Values                                                                                                                                                                                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status   | Open: not yet planned. Planned: an OpenSpec change or PR is linked. Fixed: the closing change is merged. Won't fix: the reason is given.                                                                                                                                    |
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

### Low

#### KI-008 — The synthetic lead keeps an identity made stale without a notice

- **Status:** Open
- **Area:** `intake-server/src/agents/session/synthetic-lead.ts`
- **Reached by:** something other than a removal notice makes the lead's stated identity stale, such as a server-side cascade the lead is not told of.
- **Impact:** the lead states nothing new for that lot until a new reading arrives, so the lot can be left without a current identity.
- **Direction:** read whether the lead's own proposals are current, rather than tracking it from notices.
- **Found in:** `synthetic-lead-removal-and-notes`.

## Closed

None yet.
