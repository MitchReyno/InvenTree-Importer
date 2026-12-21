# Implementation notes

The plan merged in #738. PR-A (budgets) merged in #766. PR-B (readable reasoning) merged in #770, closing #664, #665, #666, #429 and #430. PR-Z syncs the delta and archives the change.

## Changes to the plan

- **Tail 512 KiB, not 1 MiB (Mitch, 2026-12-12).** Task 1.2 found a 1 MiB tail over the timing gate (below). Mitch chose a 512 KiB tail over lengthening the backstop and waits. The ring's line cap becomes 8,192, which still reaches the tail at 64-byte lines. A new record's stored stdout is at most 576 KiB. The contract limits (1,536 KiB and 384 KiB stored) and `CAPTURE_MAX_BYTES` (2 MiB) don't change: they come from older builds' escaped worst case, not from the new tail. The proposal, design, delta, tasks and BI-058 were updated.
- **Two last-check speed-ups join PR-A.** `jwtSpans` returns no spans for text without `eyJ`. `Redactor.leaks` finds pieces with a rolling hash, confirmed by the set lookup. Neither changes what a check finds; a seeded test compares each with the code it replaces.
- **The timing gate is relative to today's build.** Today's build already takes 263 ms median on the VM path, over the 250 ms the plan set. Mitch chose the option measured at today's level. The gate for tasks 1.6 and 2.6 is that no case comes back incomplete or lost, and that the VM path's median is no slower than today's build on the same harness.

## Unexpected challenges

### Task 1.2: a full 1 MiB tail is over the timing gate (2026-12-11)

Measured on main at `a71a6fdd1`, on Mitch's development Mac, with scratch files that are not committed. Each stdout input is 6 MiB of frames, plus 5 KiB of stderr. "Small" is one-line text deltas (Claude `stream_event` text deltas, Codex `item/agentMessage/delta`). "Mixed" is a third each of 4 KiB JSON tool replies (MCP text, or Codex `commandExecution` output), assistant text with a `tool_use`, and 1.3 KiB plain tool output. Finalize is the median and max of 6 runs, under `tsx --test`. The three-hop path is a real tool worker (`toolWorkerListening`, handshake on), the guest's `serveGuestTurn` with `isolated: true` and `isolatedToolTurnAt`, and the coordinator's `awaitTrailer` over paired TLS. It is timed from the worker's terminal frame write to the coordinator's accepted record, over 6 runs, Claude subscription route with a file-backed store read.

| Build                                                       | Finalize, median (max) ms                                                                | Three-hop, median (max) ms                                                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Today: 32 KiB head, 224 KiB tail, 4,096 lines               | 176–219 (186–238)                                                                        | 263 (370)                                                                                                   |
| 64 KiB head, 1 MiB tail, 16,384 lines                       | 775–1,537 (1,066–1,848); 3 of 4 cases hit the 500 ms backstop and come back `incomplete` | record lost: the worker's `RawOutputSink.take` stops waiting at 500 ms, so it sends no trailer              |
| As above, with two speed-ups                                | 295–557 (320–826)                                                                        | lost at today's 500 ms waits; 483 (570) with `finalizeMs`, `waitMs` and `RAW_OUTPUT_TRAILER_WAIT_MS` raised |
| 64 KiB head, 512 KiB tail, 16,384 lines, with the speed-ups | 159–315 (164–381)                                                                        | 250 (264) at today's waits                                                                                  |

A CPU profile of the 1 MiB case put two thirds of finalization in the record's last check (`checked` → `leaksIn` → `Redactor.leaks`), mostly `jwtSpans` and the piece window loop, run on every view of every line. The two speed-ups don't change what any check finds. `jwtSpans` returns no spans at once for text without `eyJ`, which every span must contain. `leaks` finds pieces with a rolling hash, confirmed by the same set lookup, rather than a substring at every position. Together they cut one standalone run from 761 ms to about 220 ms.

Today's build already reaches 263 ms on the three-hop path, over the 250 ms gate. Raised with Mitch, who chose the 512 KiB tail with the speed-ups (see Changes to the plan).

### Task 1.4: checking each kept line needs the speed-ups (2026-12-12)

Checking each line before measuring it (#714) runs the last check once per candidate line, during the head and tail walks. Without the speed-ups, a 64 KiB head and a tail of about 800 one-KiB tool results took 504 ms to finalize and came back `incomplete` at the backstop, with the newest lines sized rather than kept. With them, 70 ms and complete. The speed-ups went in with the measure change rather than after it.

The first version of `checkedLines` took a line from the iterator before asking the slicer, so one line was scanned ahead of its capture unit. The existing test "the leak check finds no line before its slicer lets it run" caught it; the slicer is asked first again.

## Decisions made during implementation

- `docs/agent-sessions.md` and `tooling/deployment/README.md` give no raw output budget figures, so task 1.4's doc update changes only `intake-server/src/agents/ARCHITECTURE.md` (the serialized `capture` limit, now 2 MiB).
- The contract and storage tests that use 256 KiB and 64 KiB of text keep those sizes on purpose: they stand for an older build's records.
- PR-B finds Claude's protocol positions by object identity: `claudePositions` collects the recognized frame's own content blocks, start block or delta, and the walk sizes encrypted reasoning and fragments only in those objects. A copy of the same shape anywhere else is a different object, so it stays ordinary text.
- PR-B charges every sized string before measuring it, Codex text and tool-output deltas included, which were measured uncharged before.
- `toolText`'s two up-front charges paid for the reasoning reads (the whole-text cut check and the residue readings), so they went with them. The bracket scan and each candidate parse are still charged before they run. JSON nested past four levels is redacted as text, with nothing withheld.
- The property test's quoted-reasoning case checks that the reasoning and the text around it survive in some view of the record, not byte equality: the redactor already writes nested `\uXXXX` escapes in the one form the record keeps, as merged.

## PR-A verification

- Task 1.1 baseline on `a71a6fdd1`: `tests/unit/local/agents/raw-output.test.ts` and `tests/integration/local/agents/shared-vm-raw-output.test.ts` 135/135 passed; `contracts/tests/contract/local/raw-output.test.ts` 8/8 passed.
- Task 1.3 RED on `1692b4a19` (today's source):
  - `raw-output.test.ts`: 10 new or resized tests fail, each on the old budgets: the 64 KiB head (32 lines kept, not 64; 32 not 63), the long turn's head and 512 KiB tail, the 70 KiB first line's tail, the escaped tail (kept by printed size), the step-limit marker's head, #713 (stderr text empty), #714 (the record fails `assertRawOutputCapture`) and escape-heavy stderr (104,555 bytes stored), and the escape-heavy opening line (60 KiB printed, 100 KiB stored), which today's 32 KiB live head leaves out, so nothing is cut. The opening image echo passes today, as a control.
  - Contract: the 1,536 KiB and 384 KiB stored limits for each of `a`, `€`, a quote and U+0001, and the 512 KiB plain tail, fail; 8 existing tests pass.
  - `shared-vm-raw-output.test.ts`: the 512 KiB plain record fails (`trailerBytes` drops it); the control-character record at every limit passes, under 4 MiB and read within the 500 ms wait (it is also an older build's worst case).
  - Commit `66611cb87` (the RED tests) was made without the impact hook, which is not installed in this worktree. The pass was made by hand afterwards: test placement check ok; eslint clean on the unit test file; `raw-output.test.ts` is already on the test budget allow list (#643); nothing outside tests reads the new helpers.
  - PG files, run alone with the handover's `run-pg-file.sh`: the control-character record at every limit is refused by today's 768 KiB `CAPTURE_MAX_BYTES` (it replaces the old 200 KiB "too large when escaped" case, which the new limits store); the older writer's newline and control-character row reads whole; 53 others pass.
- Task 1.6 on `b1409722b` (the final measure and check order), same harness and machine as task 1.2, 6 runs each:

  | Case          | Finalize, median (max) ms |
  | ------------- | ------------------------- |
  | Claude, small | 227.6 (242.8)             |
  | Claude, mixed | 145.2 (151.4)             |
  | Codex, small  | 263.7 (271.2)             |
  | Codex, mixed  | 155.4 (157.4)             |

  No case came back `incomplete`. The three-hop Claude VM path: 239.8 (250.2) ms from the worker's terminal frame to the coordinator's acceptance, with the full record (512 KiB stored in the tail) accepted and complete, against 263 ms for today's build. The gate is met. The harness's own check moved from `bytes_kept` to the stored size, since escaped JSON now keeps fewer UTF-8 bytes than the stored budget.
- Task 1.7: on `b1409722b`, `pnpm test:intake` passed (contracts 349, media-decoder 114, intake 1,627); `pnpm lint:readability` and `pnpm typecheck:intake` clean. Run alone: `raw-output-reads.test.ts` and `raw-output-storage.test.ts` (54 passed, then 17 with the case below), `tests/system/process/agents/shared-vm-raw-output.test.ts` (1 passed). `shared-vm-raw-output-vm.test.ts` needs real VM turns and was not run (bi-029-capture-agent-raw-output task 7.7 waits for Mitch). `pnpm test:known-issues` passed.
- Task 1.8, PR-A's matrix rows against the tests as written:
  - "A long turn", "A first line larger than the head", "Escaped text is counted as stored" (asserts its own premise: printed fits, stored overflows), "Stdout that spends the work budget" and "A record at every limit": fixture and single expected result as the row says.
  - "An oversized frame at the start": the fixture is 1.5 MiB of plain bytes rather than an image echo. What decides the row is only that the line is over the step limit, which the live head counts as its marker without parsing it, so the kind doesn't matter.
  - "Guest and coordinator with different budgets": the test asserts the new coordinator keeps both records. That an older coordinator drops the 512 KiB one is the merged invalid-trailer behaviour, already tested, so it is not repeated.
  - Round 7 item 2: the limits are on the escaped text without quotes (`storedTextBytes`); `jsonStringBytes` adds the 2 for storage's serialized size. An older guest's full 64 KiB of NUL stderr now reads whole through the real read path (new PG case); the control-character trailer case covers receipt.
  - Round 7 item 3: `awaitTrailer` checked the deadline before validating the record but not after, so a check that ended past the wait kept the record. It now checks again after validation and drops the record as late; new controlled-clock case "a record whose check ends after the wait is late", which failed before the fix.

## Plan review

Scope: the four raw output requirements in the delta, the budget measure and limits, the reasoning rule, compatibility with older guests, coordinators and stored rows, and the delivery map. Non-goals: the proposal's. A blocking finding is one where the plan, as written, would ship a defect a real operator or turn reaches in normal use, a requirement sentence that says more or less than the code will do, or a task that can't deliver its acceptance.

### Adversarial pass (2026-12-11, before round 1)

Tried the spec audit's 16 findings against the draft delta, older builds' records against the new contract, the tail against the ring and the backstop, and each scenario's numbers against the limits. Found and fixed:

- The contract's stderr limit, counted as stored bytes at 64 KiB, would reject an older build's full 64 KiB of stderr, whose newlines escape to two bytes each: a dropped VM trailer or an unreadable stored row in ordinary use. The contract limits are now the larger of the new budget and the old limit's escaped worst case (stdout 1,536 KiB, stderr 384 KiB, `CAPTURE_MAX_BYTES` 2 MiB).
- The ring's 4,096-line cap would stop a 1 MiB tail at about 256 bytes a line; raised to 16,384 lines.
- The 500 ms finalize backstop and trailer wait were sized for a 224 KiB tail; PR-A measures first and stops for a decision if finalization takes more than half the backstop.
- "A first line larger than the head" needed enough later lines to fill the tail; "Escaped text is counted as stored" now states the 1,088 KiB bound.
- The audit's defect F2 is #713, fixed in PR-A; R2 is deliberate (code comment), so only its wording changes.

### Round 1 (2026-12-11, gpt-6.2-sol on 880029c7)

Five blocking findings and two non-blocking ones, all fixed in the plan:

1. Deleting the embedded-JSON walk also removed the only redaction of a known value escaped two or more layers deep. Known values are now matched inside up to four layers of JSON string escaping, and the last check decodes as deep; new scenario "A secret inside nested JSON".
2. The head was specified as one stored-size rule, but it is chosen live by printed size and trimmed at close. The spec states both steps; PR-A tests both directions.
3. The last check runs after the trim, so a withholding marker can push a part past its budget and lose the record: a merged defect, filed as #714 and fixed in PR-A by checking each line before measuring it.
4. A record that fits the frame can still miss the receivers' wait. Retention of a full record is conditional on the wait, and PR-A measures the two-hop Claude VM path along with finalization.
5. Several sentences promised more than the code: the record is built, and stored as the storage requirement says; no record at the capture cutoff, including when the final store read stalls; the unterminated-line marker is for a turn that has not failed.
6. (non-blocking) Mixed-version tests added to PR-A.
7. (non-blocking) `contracts:generate` before `contracts:check`; the budget docs move to PR-A; BI-029's description is in the present tense, and BI-058 no longer claims the failure can't be pushed out.

**Pre-review impact check.** Readers of known forms: `printedForms`, `knownForms` (also `learnFinalToken`'s change test, unaffected by more forms), `cutStart` (more endings to check, still bounded) and `leakPieces`, which stays on the plain and one-layer forms (design). Checking before measuring: `buildHead`, `buildTail` and `stderrText` all measure, `bytes_kept` already reads the checked text, and the gap and omission counts follow what is dropped after the check. Siblings searched with `grep -n "checked(\|knownForms()\|leakPieces\|bytes_kept" raw-output*.ts`: every match is one of those above.

### Round 2 (2026-12-11, gpt-6.2-sol on 4014f4b4)

Six blocking findings and one non-blocking one, all fixed in the plan:

1. Deleting the embedded walk also lost base64 redaction inside nested JSON (escaped `/` splits a run). This is round 1's finding 1 again, so the shared rule is written down and tested directly: every redaction kind is found in one matching view with up to four layers of JSON string escaping undone, mapped back to the raw text, and a generated test covers each kind at depths one to four.
2. The opaque registry would have marked a reasoning-shaped object inside a structured tool result. It now applies only in the walker's provider context; new scenario "A reasoning-shaped tool result".
3. Markers added after choosing lines (cut, gap, closing, discarded, stderr omission) must also be checked and charged; one helper does both.
4. The live head counts a line over the step limit as its size marker; the spec says so, with the scenario "An oversized frame at the start".
5. The timing measurement repeats on PR-A's final head as a merge gate, and "retained" in the VM scenarios means arrived within the wait and accepted by storage.
6. PR-A's RED step separates tests that must fail today from mixed-version controls that pass today, and the old stored row is one the old writer could persist.
7. (non-blocking) The proposal says "much less likely", like BI-058.

**Pre-review impact check.** Readers of the matching view: `Redactor.redact` (frames and stderr), `leaks` (the last check), `cutStart` (stderr of an early-ended turn, which must map its cut through the same view) and `knownForms`. Searched with `grep -n "cutStart\|leaks(\|redact(" raw-output*.ts`: every match is one of these. The `Bearer` reach keeps its own quoting rule; finding the word in the deeper view adds matches, never removes them. The view's work is charged to the work budget like today's decoding. Leak pieces stay on the plain and one-layer forms. The provider-context rule reads the walker's existing `Context`, which `toolOutputKey` already sets.

### Round 3 (2026-12-11, gpt-6.2-sol on 52d2263c)

Five blocking findings and one non-blocking one:

1. and 2. The flat matching view missed a known value spelled only at an intermediate escape layer, and let a `Bearer` reach run past its JSON string into sibling fields. This was the third round in a row to find a redaction that the deleted embedded-JSON walk did. Rather than patch the view again, the design now keeps the walk for secret redaction and deletes only its reasoning parts, so redaction stays as reviewed and merged and the class can't recur. Rounds 1 and 2's view and leak-piece changes are withdrawn; the round-3 probes are added as tests that pass today and must still pass.
2. The Claude fragment rule ran inside tool results too, and would have sized a `thinking_delta`-shaped tool result. The fragment rule, like the opaque registry, now applies only in the provider's own context.
3. The stored-byte rule now covers only the kept head, tail and stderr; the live head and working limits count bytes as captured. The record is built only when settlement finalizes the capture.
4. Task 1.2 measures with the new constants applied in the working tree only, since today's constants can't hold a 1 MiB tail.
5. (non-blocking) PR-B repeats the timing measurement on its final head (task 2.6).

**Pre-review impact check.** Keeping the walk restores every reader rounds 1 and 2 changed (`printedForms`, `leakPieces`, `cutStart` and `leaks` stay as merged). What PR-B deletes in `toolText`: the cut-JSON check, the residue checks and the `uncovered` text that only they read; `jsonSpans`, `embedded`, the attempt and level limits and the `uninspected` withholding stay. The provider-context gate reads `Context`, which `toolOutputKey` sets and embedded JSON never resets to `plain`. Searched with `grep -n "withheldToolText\|hasReasoningResidue\|hasCutReasoningJson\|fragmentField" raw-output-frames.ts`: each match is in the deletion list or gated by the context.

### Round 4 (2026-12-11, gpt-6.2-sol on ad9a2d09)

Five blocking findings and one non-blocking one, all plan precision:

1. The `plain` context also covers a Claude tool call's `input`, so the opaque and fragment rules now apply only at the protocol positions that carry reasoning, passed down as a position flag; tests add a lookalike in a tool call's input.
2. The embedded-JSON sentence now says deeper JSON is redacted as text, the size-only case is parse attempts or work budget, and stderr isn't walked.
3. "A first line larger than the head" now needs text lines that fill the tail once rendered, not lines that shrink.
4. Only the live head counts bytes as captured; the working-limits clause is dropped.
5. PR-A's RED compatibility case is a 512 KiB plain record (today's limit rejects it); the control-character worst case is a control.
6. (non-blocking) The rollout section names `contracts:generate`.

**Pre-review impact check.** The position flag is new state in `FrameWalk.value`/`object`, set only on the named children of a recognized frame and never inside `toolOutputKey` subtrees or `EmbeddedScrub`; every reader of `REASONING_FIELDS` (`reasoningKeys`) and `fragmentField` now takes the flag. Searched with `grep -n "reasoningKeys(\|fragmentField(" raw-output-frames.ts`: `object` (gated) and `EmbeddedScrub.value` (its reasoning branch is deleted).

### Round 5 (2026-12-11, gpt-6.2-sol on ec4dfc22)

Five blocking findings and one non-blocking one:

1. The Codex scenario mixed two wire formats: pinned 0.166.0 app-server reasoning items are `{ type, id, summary: string[], content: string[] }`, and `encrypted_content` exists only on raw response items, whose notification is opt-in and not requested. Codex leaves the opaque registry; Claude's positions are named exactly (`message.content[]`, `event.content_block`, `event.delta`).
2. The real-VM test asserts the final store read redacts a token saved during the turn, but that read sees only the mounted version. Filed as #720 (Medium); task 2.5 drops that assertion with `TODO(#720)` and moves a known canary inside the reasoning text.
3. The embedded-JSON sentence now names the bounded candidate scan and separates a withheld string from a whole frame refused for budget.
4. "A long turn keeps its start and end" now uses plain tool output text that no rule shortens.
5. Task 1.3 lists RED cases and controls separately.
6. (non-blocking) The proposal says the 256 KiB tool-string limit stays.

**Pre-review impact check.** Removing the Codex registry row: readers are the walker's opaque check (now Claude positions only) and the verification row and task 2.2, both updated; searched `grep -n "encrypted_content" openspec/changes/bi-058-keep-agent-reasoning-in-raw-output/*.md` and the delta, and each match now says quoted, tool-output or raw-notification. The #720 test change touches only `shared-vm-raw-output-vm.test.ts`, which runs only on real VM turns (bi-029-capture-agent-raw-output task 7.7), and the fixture's `thinking` text, read by the three tests task 2.5 lists.

**Convergence.** Rounds 4 and 5 found the same two classes twice: a scenario premise that doesn't force its outcome once frames are rendered, and a sentence broader or narrower than the code. The shared rule is now written down and checked directly: the design's acceptance matrix gives each added or changed scenario the fixture property that forces its result, the deciding code, one expected result and its test, and tasks 1.8 and 2.8 check each PR's rows against the code as written. All of round 5's scenarios were re-read against their outcomes while building it; none was found wrong beyond those fixed above.

### Round 6 (2026-12-11, gpt-6.2-sol on 54dab881)

Five blocking findings and two non-blocking ones:

1. The escaped-text fixture could pass on today's tail: it now uses numbered valid frames whose rendered bytes fit 1 MiB and stored bytes don't, and asserts exactly which lines are kept.
2. The #713 fixture's stderr could shrink under 64 KiB after redaction: it now uses numbered plain-text lines that stay over 64 KiB, and asserts the kept lines and marker fit together.
3. The timing gate named the direct-route test: task 1.2 now extends `guest-turn.ts` with `isolated: true` (the tool-worker hop) and names the measured interval.
4. The stderr cutoff is the child's refusal, not any turn failure: stderr printed while a reaped child exits is still kept, with the early-end cut.
5. A candidate the remaining work budget can't parse or re-serialize replaces only its string; only a refused walk sizes the whole frame.
6. (non-blocking) Rollback: the list still shows a row over the old limits as saved; opening it reads as unavailable.
7. (non-blocking) Task 1.4 corrects every comment that says the final read sees the current token, with `TODO(#720)`.

**Pre-review impact check.** Findings 1, 2 and 3 change fixtures and a task, not behaviour; the matrix rows and scenarios were updated together. Findings 4 and 5 change only spec wording to match the merged code (`child-lifecycle.ts` reap and failure paths; `toolText`'s `skipped` and `WalkRefused`). Searched the delta for every "fails" and "work budget" sentence (`grep -n "fails\|work budget" spec.md`): the capture body and the redaction body were the only ones stating a stderr or budget boundary.

**Convergence, again.** Round 6 found fixture-premise and wording slips again (1, 2, 4, 5), despite the matrix. Raised with Mitch before round 7.

**Bar narrowed (Mitch, 2026-12-11).** From round 7, a plan finding blocks only when it is a design, scope or safety problem: the plan would ship a secret, credential or unbounded record on an ordinary path, lose a turn's outcome, break an older guest, coordinator or stored row, or leave a task unable to deliver its requirement by any reasonable test. A fixture that may not force its outcome, or a sentence slightly broader or narrower than the code, is non-blocking: it goes on the delivery PR's checklist (tasks 1.8 and 2.8), where each RED test must fail first, which catches a weak fixture.

### Round 7 (2026-12-11, gpt-6.2-sol on 9d1e0e6e, narrowed bar)

No blocking findings. Three non-blocking items:

1. (High) Task 1.2's example supplied `runNative`, which bypasses the tool worker. Fixed in the plan: task 1.2 now runs a real worker with `toolWorkerListening` and `isolatedToolTurnAt`.
2. (Medium, PR-A checklist) `jsonStringBytes` counts the two enclosing quotes; the contract limits are on the escaped payload. Make the subtraction explicit and test an older guest's exact 64 KiB NUL stderr through trailer receipt and the stored-row read.
3. (Medium, PR-A checklist) The trailer receiver checks the deadline before validation but not after it, so a record whose check ends just past the cutoff can be kept. Add a controlled-clock case and either check again after validation or narrow the spec wording.

## PR-A review

Scope: task 1's outcome and acceptance. That covers the stored-byte measure of the head, tail and stderr budgets; the new constants, contract limits and `CAPTURE_MAX_BYTES`; stderr charged before the stdout walk (#713); each kept line and marker checked before it is measured (#714); the two last-check speed-ups; the trailer's late check after validation; the token-read comments; and compatibility with older guests, coordinators and stored rows. Non-goals: readable reasoning and the audit's other corrections (PR-B), fixing #720, and the open known issues the plan names. Bar: a blocking finding is one a real turn or operator reaches in normal use on a deployed path: a record lost, refused or over its budget, a secret kept on an ordinary path, an outcome changed, or a timing gate missed. Edge-case redaction, speed, weak-test and wording findings are recorded, not blocking, unless they are a real defect on an ordinary path now.

The merge of `origin/main` (`beb9a54cd`) moved the redaction module to `src/redaction/`. The speed-ups were applied there unchanged, and `main`'s new `log-redaction.ts` reads `jwtSpans`, whose early return is exact (its 33 tests pass). The impact pass on the merge was made, but `pnpm impact ack` failed after the commit and could not be recorded; the hook is not installed in this worktree.

### Adversarial pass (2026-12-12, on `beb9a54cd`, before round 1)

What the change does: budgets in stored bytes (`storedTextBytes`, `storedPrefixEnd`, `storedSuffixStart` in contracts); stderr built first, on its own slicer; `checkedLine` before every size in `buildHead`, `buildTail`, `cutLine`, the gap, discarded and stderr markers; stderr's tail cut by stored bytes with its first line checked again; the contract, storage and trailer at the new limits; `jwtSpans` and `leaks` sped up; a late check after trailer validation.

Tried, and what was found:

- Stored size against `JSON.stringify` for DEL, U+2028 and U+2029, NUL, lone and reversed surrogates, a pair, `<`, `&` and `é`: all equal. The seeded test covers mixes of the escaping classes; a seeded cut test checks that each cut is the longest that fits and never splits a pair.
- A cut that creates a match the whole line didn't have (a `\b`-less pattern or a JWT left by a prefix): `cutLine` checks the kept start again, and stderr checks the partial first line of its tail again and drops it if it now matches. A withheld marker longer than the start it replaces: `cutLine` keeps the marker alone. A marker that itself leaks becomes an empty line counted as 2 bytes.
- Head overflow lines are checked in `buildHead` and again in `buildTail`. The check is idempotent (a withheld marker passes), so the second check costs time but changes nothing.
- Order: `learnFinalToken` still runs first, so a token it learns resets the pieces and hashes before any line is checked. Nothing else adds to the redactor during finalize. Stderr now takes its slicer and work-budget charge before stdout's, so the image-echo case keeps stderr (#713 test). A backstop hit during stderr returns no record, as before.
- Sizes: the largest new record is 64 KiB + 512 KiB + 64 KiB stored, under the contract's 1,536 KiB and 384 KiB, under `CAPTURE_MAX_BYTES` (1,920 KiB of text plus keys < 2 MiB) and under the 4 MiB frame. The contract's worst case (control characters at every limit) passes the trailer, storage and reads.
- Older and newer peers: an older guest's record (256 KiB / 64 KiB UTF-8, escaped up to six times) passes the new contract; a new 576 KiB record to an older coordinator is dropped as invalid with the outcome intact, the merged behaviour.
- Rolling hash: windows before the tenth character are skipped; the leaving character's weight is 31^10; a hash hit is confirmed by the set. The seeded equivalence test fails if the cache reset in `add()` is removed or the `eyJ` test is weakened (both mutations tried, file restored from a backup).
- Trailer: a check ending past the wait kept the record; now dropped as late (controlled-clock test). The read and parse units already checked before starting.

Fixed during the pass: nothing new beyond the trailer late check and the `checkedLines` slicer order, both recorded above.

Tests and checks on `beb9a54cd`: typecheck, `lint:readability`, `contracts:check`, test placement ok; 16 local raw-output and redaction files 343/343; contract raw output 11/11; PG `raw-output-storage` and `raw-output-reads` 55/55; log-redaction files 33/33. On `b1409722b`, before the merge: `pnpm test:intake` (contracts 349, media-decoder 114, intake 1,627); process `shared-vm-raw-output.test.ts` 1/1 on `4cb1e77d0`. Not run locally: the full PG and process tiers (CI), and `shared-vm-raw-output-vm.test.ts`, which needs real VM turns.

### Round 1 (gpt-6.2-sol on `9a3741fc6`)

1. BLOCKING: the timing gate (task 1.6) was measured on `b1409722b`, before the trailer's late check. Rerun on the final tree, same harness: finalize medians 224, 144.7, 259.2 and 149.1 ms (Claude small, Claude mixed, Codex small, Codex mixed), none incomplete; three-hop VM path median 241.5 ms, max 250, against 263 ms for today's build. Gate met.
2. NON-BLOCKING: the tail reserves 256 bytes for its markers, so it can leave out a line that would have fitted beside the marker actually written. The scenario said "exactly the newest lines whose stored form fits 512 KiB". The reserve is the design (one fixed charge, checked before the marker is known), so the scenario now says "fits 512 KiB less the 256 bytes it keeps for its markers".
3. NON-BLOCKING: the trailer tests build their records by hand at the contract's outer limits and don't send a recorder-built record, or a new record to an old receiver. Filed as #763 (Testing, Medium).
4. NON-BLOCKING: the read-path paragraph in `intake-server/src/agents/ARCHITECTURE.md` still gave `capture` 768 KiB. Now 2 MiB.

Impact check of the fixes: the scenario sentence is read by `openspec validate` and the overlap check only; no code reads it, and the code's 256-byte reserve (`TAIL_MARKER_RESERVE_BYTES`) and its test already match. The doc line has no readers. Search `grep -rn "768 KiB\|768\*1024\|786432" intake-server/src docs openspec/specs contracts/src`: no other match. Nothing moved or changed order.

Open items: #720 (token saved during the turn not learned), #763 (trailer test fixtures).

### Round 2 (gpt-6.2-sol on `059f0237f`)

No blocking finding.

1. NON-BLOCKING: stderr's omitted count is measured over the checked text, so withheld markers and placeholders longer than what they replace can make it exceed the bytes read. Mapping kept lines back to raw bytes is beyond a review fix; filed as #764 (Bug, Low) with a `TODO(#764)` in `stderrText`.
2. NON-BLOCKING: the "opening frame over the step limit" test fed 1.5 MiB of bare `a` bytes, which the child's parser rejects before the recorder sees them. It now sends a valid image-echo tool result of exactly 1.5 MiB; the same marker is asserted.

Impact check of the fixes: a comment and a test fixture; no reader of either. The fixture's frame is `line()`'s usual path (`stdoutChunk`, then `stdoutLine` with the parsed frame), as every other frame in the file.

Open items: #720, #763, #764.

### Round 3 (gpt-6.2-sol on `e8178b83a`)

No blocking finding; the loop stops here.

1. NON-BLOCKING: every stderr line is checked before stderr is cut to 64 KiB, so up to 64 KiB of lines are checked and discarded (61 ms against 34 ms on a 128 KiB stderr probe, all records kept), and `checkedLine`'s comment said the check was bounded by the record's size. Filed as #765 (Performance, Low) with a `TODO(#765)` in `stderrText`; the comment now says it is bounded by the output the recorder keeps.

Since `e8178b83a`: one comment reworded and one TODO added in `raw-output.ts`; no code change.

Open items: #720, #763, #764, #765.

### CI on `e2829c2ff`

- Closing references failed: task 1.4's text in `tasks.md` spelled the two removed TODO markers, which the check reads as TODOs still open. Reworded.
- Intake contracts and HTTP: every test passed; the speed report failed on `log-redaction-property.test.ts` (from `main`) at 2.67 s against the 2.6 s unit budget. It ran 1.8–2.3 s on `main`'s last three CI runs; locally it takes 1.53 s on this branch and 1.63 s with `main`'s redaction module, so the change doesn't slow it. Runner variance on a file near its budget; noted on #643, not blocking.
- All PostgreSQL and process tiers passed.

## PR-B verification

On the working tree over `e6e3c45ed`, before the first commit:

- Task 2.1 baseline on `e6e3c45ed`: `raw-output.test.ts`, `raw-output-property.test.ts` and `raw-output-capture.test.ts`, 158/158 passed.
- Task 2.2 RED: the seven new or flipped tests in `raw-output.test.ts` failed on today's code (reasoning replaced, opaque fields marked `[reasoning: …]`, quoted reasoning withheld); the nested-JSON control passed.
- Task 2.3 GREEN: the three files, 148/148 passed. Intake typecheck passed; `eslint` on the changed source and readability lint clean.
- Task 2.6, same harness and machine as tasks 1.2 and 1.6, 6 runs each: finalize medians (max) 159.6 (172.2), 100.5 (101.2), 174.1 (225.1) and 112.2 (114.7) ms for Claude small, Claude mixed, Codex small and Codex mixed, none incomplete; the three-hop Claude VM path 158.8 (177.1) ms with the full record (512,459 bytes in the tail) accepted, against 263 ms for today's build. The gate is met.
- Task 2.7: `pnpm test:intake` passed (2,242 tests); `pnpm lint:readability` clean; `pnpm test:known-issues` 19 passed; the changed process files: `shared-vm-raw-output.test.ts` passed, and `shared-vm-raw-output-vm.test.ts` skips off the VM (smoke mode `raw-output`), so its edits run only on a real VM turn.
- Task 2.8: every PR-B row of the acceptance matrix has its test: "Claude thinking is kept…", "Codex reasoning items are kept…", "a known value or a Bearer token inside reasoning…", the nested-JSON probes beside "embedded JSON with escaped secrets…", "reasoning shapes outside the provider protocol positions…", "reasoning in tool output and replies is kept…" (rollout lines whole and cut, transcript lines, a reasoning-shaped file), "encrypted reasoning quoted in tool output…", the `TODO(#720)` change in the VM test, and the capture test's kept thinking beside its sized signature. The plan review left no other non-blocking item for PR-B.
- Task 3.2: searched `docs/**/*.md`, every `ARCHITECTURE.md` and `README.md` for `reasoning`, `224 KiB`, `256 KiB` and `768 KiB`. Matches: BI-058's entry (current); the raw output section of `intake-server/src/agents/ARCHITECTURE.md` (now matches the code); `intake-server/src/research/ARCHITECTURE.md`'s 256 KiB research frame and `contracts/README.md`'s 256 KiB strict JSON limit (other limits, unchanged); effort settings (unrelated). The main spec's old sentences change in PR-Z's sync.

## PR-B review

Scope: task 2's outcome and acceptance and task 3's docs: readable reasoning kept through the same redaction; encrypted reasoning and fragments sized only at Claude's protocol positions; Codex reasoning deltas sized; the reasoning search deleted with the embedded-JSON walk kept for redaction; the property test's secret half; the fake CLI and capture tests. Non-goals: the proposal's, and the budgets PR-A merged. Bar (Mitch's narrowed bar): a finding blocks only when a real turn on an ordinary path would keep a secret or credential, lose its record or outcome, or break an older guest, coordinator or stored row; redaction edge cases, wording and test weakness that misses no real defect are non-blocking.

### Adversarial pass (2026-12-12, before round 1)

What the change does: sizes `signature`, `redacted_thinking` `data` and `signature_delta` strings only in the frame's own content blocks, start block and delta (by identity); sizes Claude `thinking_delta` and the two Codex reasoning deltas; keeps every other reasoning string as text through the redactor; deletes the residue, cut-JSON and key checks and the held-notification branch; charges every sized string first.

Tried:

- Shapes off position: a `redacted_thinking` or `thinking` object in a tool input, a `thinking_delta` and `signature_delta` in `tool_use_result`, Codex structured results with `encrypted_content` and a reasoning notification: kept as text (tests).
- Positions: a `content_block_start` thinking block with an empty text and a signature; a `null` signature; `message.content` as a string (no positions); a `user` frame (no positions). Each behaves as the delta says.
- Text the deleted checks withheld: cut JSON, sorted keys, escaped names, quoted JSON strings, a key holding a reasoning block, a stray bracket. All kept; secrets in them still redacted (property test, both halves of the secret rule).
- Text escaped too deeply to read, which the cut-JSON check used to withhold as reasoning: the redactor keeps it as `too deeply escaped` with its size, so no secret depends on the deleted check.
- JSON past four levels: redacted as text by the caller.
- Budget: a refused charge on a sized string or delta ends the walk as a size marker ("work stops at the first refused charge" and the attempts test still pass).
- Names nothing else reads: `WalkRefused`'s `reasoning_key` reason and the `reasoning not separable` text have no readers outside the module (`git grep`).

Found and fixed: the VM tool-turn test allows the printed line to be withheld whole, and the fake CLI's thinking block shares that line, so "reasoning is kept" now holds only when the line wasn't withheld.

### Round 1 (gpt-6.2-sol on `417e0b0ba`)

No blocking finding; the loop stops here. Three non-blocking test-coverage findings, none missing a defect in today's code, filed together as #769 (Testing, Medium):

1. The VM tool-turn test accepts a withheld marker anywhere as proof of the kept reasoning.
2. No unit test pins the size marker of a Claude `input_json_delta` or the Codex plan and file-change deltas, or an off-position `input_json_delta`'s kept text.
3. The quoted-reasoning property applies one threshold across four routes, so one route could regress to withholding.

Open items: #720, #763, #764, #765, #769.

CI on `33ca84762`: the Closing references check first failed because `tasks.md` spelled the five removed TODO markers literally; the task now names the issues without the marker syntax. Merged in #770.

## Sync and archive (PR-Z)

- `pnpm openspec:overlap --change bi-058-keep-agent-reasoning-in-raw-output`: no conflicts. Six other active changes touch `processing-agent-sessions` (`bi-022-agent-stage-inputs-outputs`, `bi-034-catch-version-skew-early`, `bi-031-explicit-agent-turn-state`, `bi-048-match-with-examine`, `bi-032-name-agent-failure-causes`, `bi-028-push-agent-activity-live`); none modifies any of this delta's four requirements, so the sync order does not matter.

- The four MODIFIED requirements replace the main spec's whole; none drops a scenario the main spec had. `openspec validate --specs`: 38 passed. Its two "very long requirement" warnings are this delta's capture and redaction requirements, as the plan wrote them; four other requirements on main already exceed the same length.

- `bi-029-capture-agent-raw-output` is still active (its real-VM task waits on a go-ahead), and its delta had carried the four requirements this change modifies. After the sync its overlap check reported its ADDED "VM turns carry their raw output" as differing from the main spec, so its delta now carries the synced text of all four, and its notes say why. Its overlap check reads 15 operations already applied, with no conflicts.

- Task 4.6's box is checked in the PR's last commit, after review and CI on the commit before it, since the archive's acceptance allows no unchecked box.

## Open items

All in merged code, as known issues:

- \#720: raw output's final Claude token read never sees a token saved during the turn.
- \#763: the VM trailer tests don't send a recorder-built record, or a new record to an old receiver.
- \#764: the stderr marker can count more bytes omitted than the CLI printed.
- \#765: raw output checks stderr lines it then discards.
- \#769: some fragment markers and per-route kept reasoning are not pinned by tests.

## PR-Z review

Scope: the sync of the four MODIFIED requirements into `openspec/specs/processing-agent-sessions/spec.md`, the archive, BI-058's entry, and the `bi-029-capture-agent-raw-output` delta alignment. Bar: a finding blocks when the main spec no longer says what the merged code does, a scenario is lost, a check fails, or the archive leaves a reader pointing at a missing path. Wording is non-blocking.

### Adversarial pass (2026-12-12, on `762a8579c`, before round 1)

- Each synced requirement equals the archived delta's block, and keeps every scenario the main spec had (checked by script).
- No old sentence is left in `openspec/specs` (searched for the old budgets, the reasoning placeholders and the withholding reason); the only reasoning text is the synced redaction requirement.
- No path outside the archive names the change's old directory (`git grep`).
- The overlap check: this change before archiving and `bi-029-capture-agent-raw-output` after alignment report no conflicts; the remaining errors on `bi-022-agent-stage-inputs-outputs` and `bi-032-name-agent-failure-causes` are the same on `origin/main`.
- `openspec validate --specs`: 38 passed; `openspec validate bi-029-capture-agent-raw-output`: passed.

Found and fixed: the `bi-029-capture-agent-raw-output` delta's stale copy of the four requirements, and BI-058's description, still in the old tense.

### Round 1 (gpt-6.2-sol on `27ea85f1f`)

1. Blocking, fixed: the capture requirement said the tail keeps exactly the newest lines that fit 512 KiB, but while the CLI runs only the newest 8,192 lines after the head are held (`RAW_OUTPUT_LIMITS.ringLines`, as the design set it), so a tail of short lines stops at that count. The requirement now says so and the stored-bytes scenario is limited to turns under the count, in all three copies.
2. Blocking, fixed: `bi-029-capture-agent-raw-output/notes.md` ended with an extra blank line (`git diff --check`).
3. Non-blocking, fixed: the VM compatibility scenario called the older guest's limit a 256 KiB tail; it was a 256 KiB stdout limit (32 KiB head and 224 KiB tail).

Pre-review impact check: the three copies of the requirement are the only readers of these sentences (`git grep` for "candidates for the newest lines" and "256 KiB tail"); the overlap check still reads `bi-029-capture-agent-raw-output` as already applied; `openspec validate --specs` 38 passed.

### Round 2 (gpt-6.2-sol on `54196afa9`)

1. Blocking, fixed: the stored-bytes scenario still allowed a single frame whose stored form exceeds the whole tail, which the recorder cuts with a marker. This is the second round to find an unstated precondition in that scenario, so its GIVEN now states each one the code depends on: every line fits the tail on its own, and the lines that fit number fewer than 8,192. The other exact claims in the four requirements were checked the same way; the scenario's other limits (8 MiB raw ring, 8 MiB close walk, 16 MiB work) sit far above a 512 KiB tail.
2. Non-blocking, fixed: the older guest's and coordinator's 256 KiB limits now say they count UTF-8 stdout text, the old validator's measure.

### Round 3 (gpt-6.2-sol on `df605816e`)

1. Blocking, fixed: a line that fits 512 KiB but not 512 KiB less the 256-byte marker reserve is cut. Three rounds in a row found an unstated precondition in this one scenario. The shared cause: it claims an exact result while the recorder's other limits went unstated. The GIVEN now says only the stored-byte budget limits the tail, and lists each condition that makes that true (each line with its separator fits the reserve-adjusted budget, fewer than 8,192 lines, work and walk limits not reached). The loop is stopped here under the rule for wording-only findings; the fix was not reviewed again, and CI checks the specs.
