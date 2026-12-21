# Design assessment

## Context and grounding

Raw output records are built by `RawOutputRecorder` (`intake-server/src/agents/raw-output.ts`). Each stdout frame is walked by `FrameWalk` (`raw-output-frames.ts`), every kept string goes through the redactor (`raw-output-redaction.ts`), and the record is checked against `@invimport/contracts` (`assertRawOutputCapture`) before it is stored, sent as a VM trailer or read. The pieces this change touches:

| Piece | Today | Evidence |
| --- | --- | --- |
| Reasoning in provider frames | `REASONING_FIELDS` replaces each reasoning type's text fields with `[reasoning: N bytes]`; `FrameWalk.object` holds a Codex reasoning notification's `params.delta` | `raw-output-frames.ts` `REASONING_FIELDS`, `reasoningKeys`, `object`, `reasoningValue` |
| Reasoning in tool output | Every tool string is searched for embedded JSON (`toolText`, `embedded`, `EmbeddedScrub`), reasoning residue (`hasReasoningResidue`) and cut reasoning JSON (`hasCutReasoningJson`, `leavesBracketUnclosed`); an inseparable string becomes `[tool output: N bytes, reasoning not separable]`; `key()` refuses a frame whose property name holds reasoning | same file; open #664, #665, #666, #429, #430 |
| Streamed fragments | Kept as their size only (`fragmentMarker`); the completed item carries the whole text | `fragmentField`, `fragmentMarker` |
| Secret redaction | Runs on every kept string and undoes escapes itself | `Redactor.redact`, `decodedFully` |
| Budgets | Head 32 KiB, tail 224 KiB, stderr 64 KiB, counted as UTF-8 bytes of the rendered text; contract limits 256 KiB and 64 KiB in UTF-8; stored `capture` at most 768 KiB serialized; VM trailing frame at most 4 MiB | `RAW_OUTPUT_LIMITS`, `RAW_OUTPUT_STDOUT_MAX_BYTES`, `CAPTURE_MAX_BYTES`, `trailerBytes` |

Complexity: moderate. Most of the reasoning work is deletion. The budget change touches one measure (stored bytes) used in four places: the head, the tail, stderr and the contract.

## Goals and constraints

From the [proposal](proposal.md) and the `processing-agent-sessions` delta:

- Keep readable reasoning wherever it appears, through the redaction all other text gets.
- Keep encrypted reasoning only as a size marker, in the provider's own frames.
- Bound stdout at a 64 KiB head and a 512 KiB tail, and stderr at 64 KiB, all counted as stored bytes. A VM record then always fits its 4 MiB frame, whatever its text.
- Leave routes, credentials, storage, retention and reads as they are, apart from the larger size limits.
- Make the capture and redaction requirements state only what the recorder guarantees.

## Decisions and alternatives

### Reasoning is ordinary text

The registry of reasoning fields becomes a registry of opaque fields only:

| Type | Opaque field |
| --- | --- |
| Claude `thinking` | `signature` |
| Claude `redacted_thinking` | `data` |
| Claude `signature_delta` | `signature` |

Codex has no entry. In the pinned 0.166.0 app-server protocol, a reasoning item is `{ type, id, summary: string[], content: string[] }`; `encrypted_content` exists only on the raw `ResponseItem`, sent in `rawResponseItem/completed`, which is opt-in and which the adapter does not request, so the recorder treats it as an unrecognized layout (size only). A quoted response item in tool output is ordinary text, and a long `encrypted_content` there is caught by the base64 rule.

An opaque field's string becomes `[encrypted reasoning: N bytes]`. A `null` or absent value stays as it is. Every other reasoning field (Claude `thinking`, Codex item `summary` and `content`, and in quoted rollouts `text`, `summary_text`, `raw_content`, `encrypted_content` and `agent_reasoning*`) is a string like any other and goes through the redactor. Claude `thinking_delta` and the Codex reasoning notification deltas (`item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`) join the other streamed fragments and keep only their size, as `[reasoning: N bytes]`. The completed item carries the whole text, and a fragment can split a known secret across two frames, where per-fragment matching would miss it. The opaque registry and the fragment rule (Claude's fragment fields, `thinking_delta` included) apply only at the protocol positions that carry reasoning: an `assistant` frame's `message.content[]`, and a `stream_event`'s `event.content_block` (on `content_block_start`) and `event.delta` (on `content_block_delta`). The Codex reasoning deltas are recognized by notification method, as today. The walker's `plain`/`tool` context is not enough, because a tool call's `input` is walked as `plain`. The walk passes a position flag down from the frame's root to those children only; an object with the same shape anywhere else (a tool result, a tool call's input, embedded JSON) is ordinary text. Today both rules match by shape anywhere; that narrows. Strings, including tool output, are not searched for it.

Deleted, with the tests that pin them:

- `REASONING_RESIDUE`, `readings` and `hasReasoningResidue`;
- `REASONING_FIELD_KEY`, `hasCutReasoningJson` and `leavesBracketUnclosed`;
- in `toolText`, the cut-JSON and residue checks and the `uncovered` text they read, and in `EmbeddedScrub`, its reasoning branches; the rest of the embedded-JSON walk stays (below);
- the `reasoning not separable` reason of `withheldToolText`, keeping `too much embedded JSON to inspect`. At the four-level depth limit, `toolText` today returns the text after a residue check; with the check gone it returns the text, which the redactor then reads as text;
- the reasoning test in `key()` and the held-notification branch of `object`;
- the array and object paths of `reasoningValue` and `measured`.

The embedded-JSON walk stays, for secret redaction only. It parses JSON printed inside a string (up to four levels deep), redacts each string inside it as its own string, and re-serializes JSON it changed. That catches a known value whose spelling exists only at an intermediate layer of escaping, keeps a `Bearer` reach inside its JSON string, and finds a base64 run whose `/` is escaped. Plan review rounds 1 to 3 tried to replace it with a flatter matching view, and each round found another redaction the walk does and the view did not. Keeping the walk removes that class: redaction stays exactly as reviewed and merged, and only reasoning handling changes.

Layout recognition stays: `CLAUDE_BLOCKS`, `CLAUDE_DELTAS`, `CODEX_METHODS` and `CODEX_ITEMS` keep their reasoning entries, because an unrecognized frame keeps only its size. The walk limits, `escape_depth`, the `__proto__` refusal, `patternRemains` and all of the redactor stay.

Rejected:

- **Keeping a slim tool-output search for opaque fields.** Mitch chose against it. Opaque values are ciphertext with no credential in them, and the base64 rule still marks blobs of 2 KiB or more.
- **Keeping reasoning deltas' text.** Secrets split across fragments would escape known-value matching.

Accepted trade-off: an agent that prints its own transcript shows its earlier reasoning in the record, and a short signature quoted in tool output is kept. Both are visible only to operators, for 14 days.

Resolves #664, #665, #666 and #430 (their code is deleted), and #429 (opaque markers apply to strings only).

### Budgets counted as stored bytes

Every budget counts a line as the bytes it adds to the stored JSON string: its JSON-escaped UTF-8 length plus two for the `\n` that joins it. Each line is measured after the last check (`checked`), so a withholding marker that replaces a short line counts against the budget instead of pushing the part past it (#714). Every string the recorder adds after choosing lines (the cut, gap, closing, discarded and stderr omission markers) is checked too and its final form charged, through the same helper, so no emitted text skips either rule. Today the check runs after the trim, and a part filled to its budget can exceed its contract limit and lose the record. The helper that counts escaped bytes without building the string (`jsonStringBytes`, today in `raw-output-storage.ts`) moves to `@invimport/contracts`, so the recorder, the contract check and storage share one count. Cutting a line to a budget cuts at a code-point boundary by the same count.

| Budget | Value | Counted as |
| --- | --- | --- |
| stdout head | 64 KiB | stored bytes |
| stdout tail | 512 KiB | stored bytes, markers included |
| stderr | 64 KiB | stored bytes |
| contract `RAW_OUTPUT_STDOUT_MAX_BYTES` | 1,536 KiB | stored bytes |
| contract `RAW_OUTPUT_STDERR_MAX_BYTES` | 384 KiB | stored bytes |
| `CAPTURE_MAX_BYTES` | 2 MiB | serialized `capture` (both strings, their quotes and keys) |

The recorder's budgets bound a new record's stored stdout at 576 KiB and stderr at 64 KiB, so its serialized size is at most about 640 KiB, whatever the text. The contract limits are wider: each is the larger of the new budget and the escaped worst case (six bytes per byte) of the old UTF-8 limit, 256 KiB and 64 KiB. Every record an older build made, sent by an older guest or already stored, therefore passes the new check whatever its text. Ordinary stderr needs this: its newlines escape to two bytes each, so a full 64 KiB of stderr from an older build is more than 64 KiB stored. A record at the contract limits serializes to under 2 MiB, within the 4 MiB VM frame. The recorder tests pin the budgets; the contract pins the outer bound. The head is chosen in two steps, as today. While the CLI runs, the tap admits opening entries while their sizes as captured fit 64 KiB together; a line over the 1 MiB step limit is already a size-only entry and counts as its marker; the tap neither parses nor escapes. At close, the admitted lines are walked, and those that fit 64 KiB stored stay in the head; the first is cut with a marker if it alone does not, and the rest become tail candidates. A large opening image echo that the tap does not admit can be evicted from the ring by later output even though its placeholder would have fitted the head; the spec states the two steps rather than a single stored-size rule.

The ring's line cap rises from 4,096 to 8,192 lines. At 4,096 it would stop the tail at about 128 bytes a line, and Claude stream events are often shorter; 8,192 reaches 512 KiB at 64-byte lines, and its entries cost about 0.8 MB of bookkeeping beside the ring's bytes. The work budget (16 MiB), ring bytes (8 MiB), close walk (8 MiB) and step limit (1 MiB) stay as they are; each is well above the new tail.

The 500 ms finalize backstop, the recorder's 500 ms wait and the receivers' 500 ms wait for a VM trailer were set with a 224 KiB tail, and they stay. PR-A measured a full 1 MiB tail first (notes, task 1.2). Finalization took 0.8 to 1.5 s and hit the backstop, and the VM record was lost because the worker's own wait ran out. About two thirds of the time was the record's last check. Two speed-ups that leave every check's result unchanged ship in PR-A. `jwtSpans` returns at once for text without `eyJ`, which every span contains. `Redactor.leaks` finds pieces of known values with a rolling hash over the window, confirmed by the same set lookup, instead of taking a substring at every position. With them a 512 KiB tail finalizes in 159 to 315 ms. From the worker's terminal frame to the coordinator's acceptance it takes 250 ms median, against 263 ms for today's build on the same harness, so Mitch chose the 512 KiB tail over longer waits. The merge gate is the same measurement on PR-A's final head: no case comes back incomplete or lost, and the VM path's median is no slower than today's build measured the same way. The spec makes retention of a full record conditional on arriving within the wait, as today.

Stderr is charged to the work budget before the stdout head and tail are walked. Today it is charged last, so stdout lines that cost much work and keep little text (large image echoes) can spend the budget and leave stderr with no text and no marker (#713). Stderr's charge is at most 1 MiB (`min(2 × stderr, step limit)`), so stdout keeps at least 15 MiB of work. A larger tail walks more lines, which would make #713 more likely, so the fix ships with the budgets in PR-A. The comment on `learnFinalToken` is corrected in the same PR (audit finding C1). `TOOL_STRING_MAX_BYTES` (256 KiB) stays: a single tool string larger than that is still kept as its size.

Rejected:

- **A separate budget for reasoning.** It would guarantee the failure stays, but needs two queues merged back in order and a dialog that shows both. Mitch chose the larger tail.
- **Raising the limits while still counting UTF-8.** A 512 KiB tail of control characters escapes to about 3 MiB, over storage's bound, and with the head and stderr it would come close to the 4 MiB VM frame.
- **A 1 MiB tail with longer waits.** Measured, it needed about three times today's backstop and trailer waits. Each VM turn would hold its connection longer, and an older coordinator would drop large records. Mitch chose the smaller tail.

Worst-case storage at the 5,000-row cap stays about 3.7 GiB: new records are at most about 640 KiB, and older rows at most 768 KiB each. `CAPTURE_MAX_BYTES` is an outer bound that no record the app makes reaches. The sweep keeps it far lower in practice, and the cap and period stay in one module.

### The audit's corrections go in the same delta

The audit compares every sentence of "Raw provider output is captured per turn", "Raw output is redacted where the CLI runs", "Provider credentials never enter raw output" and "VM turns carry their raw output" with the code, before any code changes. Each mismatch is corrected to state what the code guarantees, preferring bounds and outcomes over mechanism. A mismatch that is a defect rather than loose wording becomes a known issue, and the requirement states the current behaviour. The audit ran on `main` at `d3de0628`. Its findings and their dispositions:

| ID | Requirement | Finding | Disposition |
| --- | --- | --- | --- |
| F1 | Captured per turn | Both adapters pass `providerIsChild: true`, so every spawned CLI confirms its start; the "Codex launch wrapper" case can't happen. Only a CLI that fails to spawn has no record for that reason. | Wording; scenario rewritten, plus "A CLI that starts but prints nothing". |
| F2 | Captured per turn | Stderr is dropped with no marker when stdout spends the work budget. | Defect, #713 (Medium); fixed in PR-A; scenario "Stdout that spends the work budget". |
| F3 | Captured per turn | A capture failure keeps nothing read after it and turns kept lines into size markers. | Wording. |
| F4 | Captured per turn | The head stops at the first line that doesn't fit; a first line larger than the head leaves no head. | Wording; scenario "A first line larger than the head". |
| F5 | Captured per turn | "Refused stderr" also covers stderr after any failure and after the capture cutoff. | Wording. |
| F6 | Captured per turn | Omitted lines share one marker; markers aren't one per omission. | Wording. |
| R1 | Redacted | The code also undoes escapes, shows home directories as `~`, sizes strings over 256 KiB and streamed fragments, and cuts control replies. | Wording. |
| R2 | Redacted | The `sk-` pattern has no word boundary, so a word containing one is redacted; the code comment says this is deliberate. | Wording. |
| R3 | Redacted | Base64 is only unbroken runs of 2,048 or more characters. | Wording. |
| R4 | Redacted | The last check withholds a whole line that still holds a known-value piece or a pattern. | Wording. |
| R5 | Redacted | Past four escape layers a string keeps only its size; past 32 quoting layers everything from `Bearer` on is dropped. | Wording. |
| R6 | Redacted | The reasoning search withholds ordinary tool output (#666, #430). | Moot: the search is deleted. |
| R7 | Redacted | Some quoted rollout reasoning is kept (#664, #665). | Moot: reasoning is kept. |
| C1 | Credentials | Both store reads return the turn's mounted token version, so a token saved during the turn is caught only by the `sk-ant-` pattern. | Wording, and the `learnFinalToken` comment in PR-A. |
| V1 | VM | Receivers also drop an unreadable trailer and one with text on a route that keeps none. | Wording. |
| V2 | VM | A turn either side closes before the final frame, including one the coordinator fails after dispatch, has no record. | Wording. |

The audit confirmed the rest of the four requirements against the code, including the record's decision point, capture units, the refusal markers, the withheld route, exact-value and pattern matching, the size-only markers and the trailer's timing and checks.

## State, authority and failure behavior

No persisted state is added or changed: the table, its columns, retention, the row cap and the reads stay the same. Authority is unchanged: the same routes keep text, and the same roles read and write.

Compatibility at each boundary:

| Boundary | Older side | Outcome |
| --- | --- | --- |
| VM trailer, new guest → older coordinator | checks 256 KiB UTF-8 | A larger record fails its check and is dropped; the turn settles from its terminal frame, as the "Mixed versions" scenario allows. |
| VM trailer, older guest → new coordinator | records at most 256 KiB UTF-8 | Accepted, whatever its text, since the contract limits cover the old limits' escaped worst case. |
| Stored rows from before this change | placeholders, at most 768 KiB | Read as before, whatever its text, for the same reason. |

Failure behaviour is unchanged: a record that fails its check is dropped, and the turn's outcome never depends on it.

## Verification strategy

| Outcome | Check | Boundary established |
| --- | --- | --- |
| Reasoning kept in provider frames, secrets inside it redacted | unit tests in `tests/unit/local/agents/raw-output.test.ts`, flipped from today's removal tests: Claude `thinking`, Codex reasoning items, rollout reasoning, a known value and a `Bearer` token inside reasoning | the recorder |
| Encrypted reasoning marked at Claude's positions, kept or base64-marked elsewhere | unit tests on `signature`, `redacted_thinking`, `signature_delta`; a quoted Codex response item's `encrypted_content` in tool output kept, or base64-marked at 2,048 characters or more | the recorder |
| Reasoning in tool output kept; #664, #665, #666 shapes no longer withheld | the existing cut, sorted and coloured cases, flipped to "kept" | the recorder |
| No known secret reaches a record | the seeded property test in `raw-output-property.test.ts`, with its reasoning half removed and reasoning-shaped carriers kept as secret carriers | the recorder, across seeds |
| Budgets in stored bytes | unit tests with escape-heavy lines at the head, tail and stderr edges; contract tests at the new limits; storage size test | recorder, contract, storage |
| A worst-case record fits the VM frame | `shared-vm-raw-output.test.ts`: a record of control characters at every limit serializes under 4 MiB and is accepted | trailer send and read |
| Audit wording corrections describe current behaviour | the audit's reproductions and code references (table above); no new test, except where a scenario is new and not yet pinned ("A first line larger than the head", "A CLI that starts but prints nothing"), which PR-A adds | the recorder |
| Redaction inside nested JSON unchanged | the existing embedded-JSON redaction tests stay and pass unchanged; one added case per round-3 probe (a known value spelled only at an intermediate layer, and a `Bearer` value with a sibling field that must be kept) | the embedded walk |
| Head selection | unit tests both ways: an opening image echo over the head that would fit as a placeholder, a quote-heavy opening frame that fits printed but not stored, and an opening frame over the step limit admitted as its marker | the recorder |
| Protocol-position opaque and fragment rules | unit tests: the same reasoning-shaped object, and the same `thinking_delta` object, at its protocol position, inside a structured tool result and inside a Claude tool call's input | the recorder |
| Mixed versions | process and integration tests: an older-limit guest record to a new coordinator; a new record to a coordinator checking the old limits, either side of them, with the terminal outcome intact; a stored row the old writer could persist (within 768 KiB serialized) heavy in newlines and control characters, read through the real read path | trailer, contract, reads |
| End to end | the API-key capture test and the VM process tests, flipped from "canary reasoning absent" to "kept, with the canary secret redacted" | host and VM routes, with fake CLIs |

Real provider turns are not part of this plan's verification. `bi-029-capture-agent-raw-output` task 7.7 covers real turns on its own merged build, and real turns need Mitch's go-ahead.

### Acceptance matrix

Plan review rounds 4 and 5 found the same two kinds of slip twice: a scenario whose premise doesn't force its outcome once frames are rendered, and a sentence broader or narrower than the code. The rule for both: every scenario names the property of its fixture that forces the result, the code that decides it, and one expected result, and each implementing PR checks its scenarios against this table before review. Scenarios not listed keep their merged wording and tests.

| Scenario | What the fixture must have | Decided by | Expected | Test (PR) |
| --- | --- | --- | --- | --- |
| A long turn keeps its start and end | 4,000 lines of plain tool output text, 3 MiB, nothing a rule shortens; fewer lines than the ring's 8,192 | `keep`, `buildHead`, `buildTail` | head ≤ 64 KiB, tail ≤ 512 KiB stored, one gap marker, totals 3 MiB / 4,000 | "a long turn keeps its start and end…" in `raw-output.test.ts`, resized (A) |
| A first line larger than the head | first line 70 KiB of text; later text lines whose rendered size passes 512 KiB | `buildHead` trim, `tailCandidates` | no head, gap marker first, then the newest lines | "a first line longer than the head…", resized (A) |
| An oversized frame at the start | first line a 1.5 MiB image echo (over the 1 MiB step limit) | `keep` counts it as its marker | head opens with the size marker, then short lines | "a large head frame that becomes a short marker…" (A) |
| Escaped text is counted as stored | numbered valid frames whose tool output is mostly `\u0000` escapes (6 bytes rendered, 7 stored); rendered bytes, measured independently, fit 512 KiB and stored bytes overflow it | stored-bytes measure in `buildTail` | exactly the newest lines whose stored form fits 512 KiB, by number; fails on today's UTF-8 measure | new (A) |
| Stdout that spends the work budget | twelve 900 KiB image echoes (each under the step limit; the nine the 8 MiB ring holds are walked and spend the budget); stderr of numbered plain-text lines with spaces, no base64 runs, over 64 KiB after redaction | stderr charged before the stdout walk (#713) | newest stderr lines plus an omission marker, together ≤ 64 KiB; fails today with no stderr text or marker | new, the #713 reproduction (A) |
| A record at every limit | head, tail and stderr each filled with control characters | stored-bytes budgets, `serialize` | serialized under 4 MiB; retained within the wait | new control (A) |
| Guest and coordinator with different budgets | a plain 512 KiB stdout record (old UTF-8 limit rejects it) and an old-limit record | contract `maxLength`, trailer checks | first dropped by an old coordinator, retained by a new one; second retained | new (A) |
| Mixed versions | guest or coordinator built before raw output capture | handshake | settles as before, no record | existing (unchanged) |
| Claude reasoning | `thinking` with signature, `redacted_thinking`, stream `thinking_delta` and `signature_delta`, at Claude's positions | opaque registry and fragment rule, position-gated | thinking text kept; signature, data and signature delta sized; thinking deltas sized | "Claude thinking and redacted thinking…", flipped (B) |
| Codex reasoning | `item/started`/`item/completed` reasoning items with `summary` and `content` strings; both delta methods | `CODEX_REASONING_DELTAS`; items walked as text | summary and content kept; deltas sized; type and ID kept | "Codex reasoning items and deltas…", flipped (B) |
| Secrets inside reasoning | a known value and a `Bearer` token inside `thinking` and inside a Codex `summary` string | redactor | each replaced; the rest kept | new (B) |
| A secret inside nested JSON | known value with `"` and `\` two and three levels deep beside an ordinary field; `Bearer` value with a sibling field; base64 with `\/` | embedded walk (unchanged) | replaced, sibling kept | existing "embedded JSON with escaped secrets…" plus two round-3 probes as controls (B) |
| A reasoning-shaped tool result | Codex MCP structured result with `type: reasoning` and `encrypted_content`; Claude `tool_use.input` with a `redacted_thinking` shape; a `thinking_delta` shape in a tool result; one real `redacted_thinking` block | position flag | only the real block's data sized | new (B) |
| A quoted Codex rollout | rollout lines quoted in a reply or tool output, whole and cut | residue and cut-JSON checks deleted | kept as reply or tool output, redacted | "a Codex rollout quoted…", flipped (B) |
| Reasoning inside tool output | transcript lines with `thinking`, and a file with a reasoning-shaped object | `toolText` without reasoning checks | kept; signature kept unless a base64 run of 2,048 or more | "transcript lines and reasoning-shaped files…", flipped (B) |
| Plain-text transcript excerpt | reasoning passage as plain text in tool output | nothing reasoning-specific | kept | existing (unchanged) |
| Claude token saved during a turn | two `sk-ant-` tokens saved mid-turn; a tool prints each with its prefix | `sk-ant-` pattern | none of the three tokens appears | `shared-vm-raw-output-vm.test.ts`, body canary dropped with `TODO(#720)` (B) |
| Bearer, Secrets and images, Secret-named env | as merged | redactor (unchanged) | as merged, with the thinking text kept | existing; the thinking assertion flipped (B) |

## Migration, rollout and recovery

No migration. The new limits ship in one build. A guest and coordinator from different builds behave as the compatibility table says. Rolling back restores the old limits. The turn list reads only row metadata, so a record stored meanwhile that exceeds the old limits still shows as saved there, and opening it reads as unavailable, and nothing else changes. `contracts:generate` regenerates the published schema for the new `maxLength` values, and `contracts:check` confirms it.

## Risks and open decisions

- **Finalization and trailer time sit near today's.** Measured at 512 KiB with the speed-ups, the VM path matches today's build, which is already about half the 500 ms waits. A slower machine has less room, as it does today; a record past a wait is lost, never the turn's outcome.
- **The 512 KiB tail's size is a judgement,** like the old budgets. Records stored since retention went on will show real sizes, and the constants stay in one module.
- **Kept reasoning can quote evidence or prompts.** Tool output and replies could already do so, the same redaction applies, and only operators read records.
- **Audit corrections may reveal defects,** not only loose wording. Each becomes a known issue under the project's rules, and the requirement states current behaviour.

No open decisions: Mitch settled the reasoning rule, the budget approach and the tool-output search on 2026-12-11, and the 512 KiB tail on 2026-12-12.
