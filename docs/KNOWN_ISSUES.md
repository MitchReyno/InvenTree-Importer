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

## Closed

None yet.
