# Implementation notes

Departures from the plan, surprises and decisions the design left open, recorded as the work happens. Routine verification and review outcomes are in each PR's description.

## Before implementation: where the plan was still moving

The plan was merged after 21 review rounds. The last 17 found nothing critical, but every one of them still found one or two important issues, and the later ones all concerned the same area: the order of steps around a turn's outcome, mostly on the VM path. Each fix exposed a finer timing question rather than closing the area, so the plan stopped converging there and was merged on the judgement that implementation and its tests would settle it better than more planning.

Treat these parts of the design as the least settled, and expect to find further cases while building them (PR-A for the host side, PR-C for the VM side):

- the outcome is latched before any capture work or wait, and capture finalization runs after the latch as optional pending work that shutdown discards;
- the separate trailing `{ raw_output }` frame, the 500 ms wait for it at each hop, and dropping only the capture when it is late, malformed or cut off;
- who owns the socket after the terminal result is returned, so that routine cleanup and `turnControl.abort()` don't discard a valid trailer, while worker shutdown still can;
- stderr that ends early (a refusal, cancellation or reap), where an unresolved partial secret has to be masked.

The tests that pin these are 2.2.11 and 2.2.15 in Task 2 and the trailer, ownership and shutdown cases in Task 4. Write them first and keep them; they are the safety net the plan relies on. If the code suggests a simpler shape that keeps the same guarantee (a known outcome is never changed by capture, and capture never leaks text), prefer it, and record the departure here. If BI-032's turn-end codec has landed, building the trailer into it once is likely simpler than handling it at each hop.

## PR-A: recorder, redaction and adapter capture

- **Fixtures are synthetic, checked against real shapes.** No provider usage was authorized, so no live Claude or Codex turn was run for 1.1. The fixtures follow the Codex app-server bindings generated from 0.173.0 (the app pins 0.166.0), the Claude stream-json shapes the adapters already parse, and the shapes (types and key sets, never values) of this machine's recent Claude 2.1.337 transcripts and Codex rollouts. That check found two shapes the first allowlist lacked: `tool_use` blocks carry a `caller` key, which needed no change because keys are walked rather than allowlisted, and tool results contain `tool_reference` parts, now recognized. Re-check the allowlists against a real turn when provider usage is next authorized; until then an unknown shape costs only visibility, since it becomes a size marker.
- **Dormant until PR-B.** The runner creates a `RawOutputSink` only when `SessionRunnerDeps.onRawOutput` is set, and nothing in production sets it yet. PR-B stores the record through that hook.
- **`api_key` is a text route on any host.** The key is in the turn's own environment, so it is a known value wherever the CLI runs. Only subscriptions depend on where the CLI runs.
- **The start-of-turn store read is the token already in the environment.** `native-turn` reads `claude-store` to build the turn's environment, so the recorder takes that token from the environment instead of reading the store a second time. Only the final read runs at finalization, in a worker thread given at most 200 ms.
- **Tool text with unparsed reasoning-shaped JSON is withheld whole.** Reasoning is replaced in every embedded value that parses. If text that no parse covered still matches a reasoning `type`, the whole tool string becomes a size marker rather than keeping something partly scrubbed.
- **Integer-like keys are reordered.** Re-serializing goes through JavaScript objects, which put integer-like keys first. Other keys keep their order, as the tests pin. This affects display only.
- **Module split.** The recorder is split across `agents/raw-output/raw-output.ts` (recorder and sink), `redaction.ts`, `frames.ts` and `shared-vm/claude-store-reader.ts`, which keeps each file to one concern.
- **A line cut to fit the head or tail is not counted as omitted.** Its kept prefix and `[cut]` marker account for it, so the gap marker appears only when whole lines are left out.
- **Tests were written alongside the code** for Task 1, not strictly before it. Every planned case has a test; not every test was first seen failing against an empty recorder.
- **The heap bound in 2.2.6.1 is measured after the turn,** as extra `heapUsed` against a fixed 256 MiB bound, not as a sampled peak.
- **Embedded JSON is found by its brackets, and withheld past its inspection budget.** Tool text is searched in one linear pass for balanced top-level bracket spans, wherever they sit among prose and across lines; each span is parsed and scanned on its own. A bracket that never closes restarts the search just after it, at most eight times, each pass charged first. When that limit, the 1,000-attempt cap, the step limit, the work budget or the walk-limit preflight leaves a span uninspected, the whole tool string becomes `[tool output: N bytes, too much embedded JSON to inspect]`, so a long JSON-lines file printed by a tool shows as its size. Parsed values are redacted key by key and value by value like a frame, a Codex reasoning notification has its `delta` replaced at any depth, and `\uXXXX` and `\/` escapes in the prose between spans are decoded so redaction sees the characters they spell.
- **Stopping a running child counts as ending early.** `AgentChild.close()` marks the output ended early whenever the child had not ended on its own, and so does any stderr chunk capture refuses. The cut runs back over the last unbroken token, a `Bearer` prefix and any partial known value, and then over any complete known value or credential pattern the cut would split, so no secret keeps a prefix. The scan is linear; the earlier suffix regex was quadratic on a long token that did not end the text.
- **The capture wait starts at classification.** The runner starts `take()` before awaiting the attempt watcher, so the 500 ms wait and the watcher's shutdown overlap, and `take()` rechecks the cutoff and the discard after a record arrives. The final store read is cancelled by a discard and given no longer than the cutoff allows. An `onRawOutput` that throws loses only the record.
- **Home redaction covers the runtime home too.** Session recorders redact both the CLI's `HOME` and the runtime's own home directory, each also in its JSON-escaped `\/` form.
- **Redaction merges overlapping matches.** Known values, credential patterns and base64 runs are all found in the original text and overlapping matches are replaced as one span, ranked known value, then pattern, then base64, so replacing one never leaves part of a larger credential. The early-output cut uses the same spans, which keeps it linear. Any signal exit also counts as an early end, without changing how the exit is classified.
- **Codex tool-output deltas keep only their size.** A streaming `outputDelta` is a fragment that can split any JSON inside it, so no per-delta scan can be trusted. Each delta is kept as `[tool output: N bytes]`, and the completed item's whole output is the one that is scanned and kept.
- **Any unsuccessful exit counts as an early end**, a nonzero code as well as a signal, without changing how the exit is classified.
- **Known values are searched one by one**, so a value that starts inside another is found and merged with it; base64 runs are found by a single-pass scanner rather than a backtracking pattern. The head is rescanned only when the final store read learned a new token, and that pass is charged first.

## PR-A review: scope, bar and convergence

Three review rounds of PR-A each found new cases of one class: provider text reaching the record by a path that redaction or reasoning replacement didn't cover (escapes, embedded JSON among prose, splits across chunks or deltas, overlapping matches, output that ended early). The loop was not converging case by case. The shared rule is now enforced and tested directly: no text from the provider reaches the record if, once its JSON escapes are decoded, it still holds a known value, any 10-character run of one, or a credential pattern. A fail-closed check runs on the finished record and withholds any line that breaks the rule, whatever path produced it, and a seeded randomised test generates mixed output to test the rule itself.

Scope for later rounds: the recorder, redaction, frame recognition, the `AgentChild` taps, both adapters, the sink and the runner hand-off, as Tasks 1 and 2 describe. The behaviours in scope are text kept or withheld, the outcome and error code of a turn, bounded work and waits, and shutdown.

Non-goals: storage, retention and reads (PR-B to PR-D); the VM hand-off (PR-C); reasoning written as plain text inside tool output, which the design accepts as a documented limit.

Blocking bar: capture is dormant until PR-B sets `onRawOutput`, but this code decides what PR-B stores. A finding blocks when output a real Claude or Codex turn can produce puts a known value or any 10-character run of one, a credential, or structured reasoning text into the record, changes a turn's outcome, or holds the worker past the capture wait. Synthetic inputs a real CLI can't produce, and display-only differences, are recorded as follow-ups rather than blocking.

The rule is enforced in two layers. Redaction now decodes `\uXXXX` and `\/` escapes before matching, in every string it redacts and in stderr, so a value spelled with escapes is found wherever it appears; kept text shows those characters decoded. The record's last check then reads each kept line as written, unescaped, and as the strings and keys it parses to, and replaces a line holding any 10-character piece of a known value (outside a credential's public `sk-…-` prefix) or a credential pattern with `[raw-output: line withheld, N bytes]`. The check's work is bounded by the record's own size and runs outside the work budget. `src/agents/raw-output/property.test.ts` builds 400 seeded turns mixing the shapes every earlier finding came from, and asserts both that the rule holds and that the redaction steps hold it without the last check withholding a line. Disabling the early-output cut fails the second assertion.

Check of what these fixes could break, before round 4:

- Readers of `Redactor.redact`: frame strings and keys, embedded strings and keys, tool text and stderr all now see decoded text. A decoded property name can collide with another after redaction; that already refuses the frame to a size marker. `redactValues`, used to rescan the head for a token learned late, doesn't decode; head lines are serialized frames, which never escape ASCII or other printable characters.
- The early-output cut runs on stderr after decoding, so its cut marker counts decoded bytes.
- The last check runs after the head, tail and stderr tail are built and before the totals are computed, so `bytes_kept` counts the withheld markers. A withheld marker can be longer than a short line it replaces; if enough short lines in one record were withheld to pass the contract's byte limit, the record would fail its own validation and the turn would keep no record, which is the safe outcome.
- Nothing moved relative to the outcome latch, the sink or the runner; no stored state changed.

Round 4 (on `58538e60`) found three more blocking cases and one follow-up:

- An embedded property name holding a serialized reasoning block was redacted but never checked for reasoning, and parsing the span exempted it from the residue check. The same class as earlier rounds. Fixed in one place for both walkers: a property name that holds reasoning refuses the frame to a size marker, as a property collision already does.
- The JSON Web Token pattern backtracked from every `eyJ` start in a long run with no dot, which is quadratic and could hold the worker past the capture wait (a 240 KB run took 42 s). A new class. Tokens are now found by `jwtSpans`, which reads each run of token characters once; a seeded test checks it matches the old pattern exactly, and a timing test through `take()` fails with the old pattern.
- A known value printed in pieces shorter than 10 characters can't be matched. The round-3 bar promised "any part of a known secret", which no value matcher can keep; the spec requires matching by exact value. The bar above now names what is enforced, and the gap is an accepted risk in the design. Follow-up #431.
- Out of scope: an invalid stdout line followed by complete lines in the same chunk counts the line without its newline, and labels the rest as a partial line. Totals and markers only; the error code is right. Follow-up #427, fixed in #1302.

Two rounds in a row have found cases of the same class, and the loop is not converging case by case. The class shares one rule: a value is either fully inspected or not kept. What remains open after round 4 falls into the documented limits (plain-text reasoning, reformatted secrets), so the rule is enforced as the design states it rather than widened again.

Check of what the round-4 fixes could break, before round 5:

- Readers of the key check: both walkers' property names, at every depth, in frames and embedded values. A real frame's own keys are fixed schema words; a tool's input keys are model-chosen and only refuse when they hold reasoning-shaped JSON. The check is charged before it runs.
- Siblings: string values with reasoning-shaped JSON already go through the embedded scan; keys now follow the same rule. `EmbeddedScrub` and `FrameWalk.object` share the one `key` helper.
- `jwtSpans` replaces the regex in both `spans` and `patternRemains`, so the redaction pass, the per-frame check and the record's last check all use the same finder. Its spans keep rank 1, as the pattern's did, so merging is unchanged.
- Nothing moved relative to the sink, runner or outcome latch, and no stored state changed.

Follow-ups are known issues: #431 (a known value printed in short pieces, an accepted risk) and #427 (invalid-line accounting). The register reached `interactive-app` before this change merged, so these took IDs reserved for this branch instead of the #394 and #395 first noted.

Round 5 (on `bfd30530`) found two more blocking cases and one follow-up, all fixed:

- An object whose `type`, `method` or reasoning key was written with `\uXXXX` escapes was classified before decoding, but redaction decodes, so its copy read as reasoning with the text kept. The same class as rounds 1 to 4. Classification now reads `type`, `method` and every property name with escapes undone, through one `reasoningKeys` helper and one name check both walkers use; a Codex notification's `params` is walked with `delta` held as reasoning, whatever its spelling.
- Finalization yielded every 16 lines, so a run of dense frames could hold the worker 3 to 10 ms past the capture wait. The same class as round 4's slow token scan: work on the worker's event loop that the wait's timer can't interrupt. Moving finalization to another thread would need the redactor, frames and budget to cross a thread boundary; instead every finalization pass (the tail, the head rescan and the last check) yields after 4 ms of work and stops once the capture is lost. The design now states the bound: one 4 ms slice plus one line's walk, which the frame and step limits cap. A test through `take()` with dense valid frames checks that finalization sees a 30 ms wait end and stops rather than finishing its record; it fails with a 1 s slice. It checks that order rather than wall-clock overrun, which a loaded test run stretches.
- Out of scope, fixed with the first: a `type` naming an inherited property such as `constructor` read the plain-object table's prototype and detached capture. The table is a `Map`.

Check of what the round-5 fixes could break, before round 6:

- Readers of `reasoningKeys`: both walkers' objects at every depth. A real frame's own `type` and `method` are unescaped words, so they classify as before. Non-string discriminators classify as no reasoning; `String(value)` used to turn a one-item array into its word, but such an array is kept as an array and isn't reasoning-shaped either.
- The notification's `params` is now walked as an object with `delta` held, instead of being rebuilt with `delta` emptied, so its other keys go through the same key check and collision rule as every object.
- The slicer: the tail, head rescan and last check all return no record once the capture is lost, at each slice, so a discard or cutoff during the last check now drops the record where it used to finish building it; the sink would have dropped it anyway. The first yield now comes after 4 ms rather than before the first line, so a short finalization runs without yielding.
- `stderrText` stays one pass over at most 128 KiB, so it runs between slices without a yield of its own.

Round 6 (on `ab7d2bb3`; a first run reviewed the planning commits by mistake and was repeated) found three blocking cases and one follow-up:

- A property name written with an escape, such as `t\u0079pe`, was looked up under its literal spelling, while the key writer decoded it, so a thinking block was kept. The same class as round 5.
- A value written with two layers of escapes was decoded one layer by redaction and one by the last check, so the kept text still decoded to the token. The same class.
- The last check built its 10-character windows after removing a credential's public prefix, so a preview crossing the prefix, such as `01-` and nine private characters, was missed.
- Out of scope, fixed: a name decoding to `__proto__` set the walked object's prototype instead of a property.

Two rounds in a row found escape cases, so the design changed instead of the cases: one decoder, `decodedFully`, undoes escapes to a fixed point at most four layers deep, and classification, redaction, the residue check and the last check all read its result. Text deeper than that keeps only its size; a property name or discriminator that deep refuses its frame. The last check's windows now cover the whole value and exempt only those wholly inside the public prefix. The seeded property test decodes without a limit, so it is stricter than the recorder, and now generates nested escapes, escaped property names and discriminators, and previews that cross a prefix; it fails if the decoder undoes one layer, if windows skip the prefix, or if classification reads raw names.

Check of what the round-6 fixes could break, before round 7:

- Readers of `decodedFully`: `redact` (frame and embedded strings and keys, tool text, stderr), `reasoningKeys`, `named`, `key`, the residue check and the last check. Stderr was decoded once before `redact` and once inside it; now only inside, so its kept form is the same fixed point as every other text.
- A real CLI frame has no literal `\u` sequences in its strings, so its classification and kept text are unchanged. Text a tool prints with literal `\u` sequences is now kept decoded to the fixed point rather than one layer.
- `reasoningKeys` now reads every property name and throws on one too deeply escaped, before the per-key loop's collision check; either way the frame keeps only its size.
- The windows change adds pieces that start inside a public prefix; a kept line holding only the prefix itself is still exempt, so `sk-ant-oat01-` in prose is not withheld.

Round 7 (on `4736b1ae`; the first run was refused by the reviewing provider partway through, and the output file then read was a stale plan review, as was the first round-6 file; reviews now write to fresh, uniquely named files) found two blocking cases and two follow-ups, all fixed:

- A reasoning block serialized as a JSON string with an escaped tab after a colon passed the residue check, which dropped the backslash and read `t`. The residue check now reads text both ways, backslashes dropped and whitespace escapes as whitespace; a doubly escaped discriminator needs the first reading and the escaped tab the second.
- A block quoted in an assistant's text or the turn's result was kept, because only tool-output fields were scanned. The rule shared with rounds 5 and 6: what is withheld depends on the kept text, not the field that carried it. Every string the walker keeps now gets the same scan and the same 256 KiB size limit.
- The early-stderr cut tested shorter prefixes of each known value in turn, quadratic in the value's length. `partialEnding` finds the same length with the prefix function, linearly; a seeded test checks it against the old loop. The cut now also runs on the decoded stderr, so a partial value written with escapes is cut, which the one-form rule of round 6 required.
- A withheld line's marker wasn't itself checked; a marker that would match now keeps nothing.

Scanning every string reached a path that kept working after a refused charge: the span search's refusal was treated like its restart cap. A refused charge there now ends the walk, as every other charge does.

Check of what the round-7 fixes could break, before round 8:

- Readers of `string()`: every string in a recognized frame, at every depth. Frame words such as `type` values and tool names are short and hold no brackets, so the scan finds no spans and keeps them as before; each scan is charged. Assistant text or a result over 256 KiB now keeps only its size, as tool output already did.
- Text in any field that looks like a reasoning block, or holds residue the scan can't separate, is now withheld with the tool-output marker; that marker's wording names tool output wherever it appears, a display-only difference.
- The residue check's second reading can only add matches, so nothing withheld before is kept now.
- `stderrText` decodes before the cut; a stderr too deeply escaped to decode keeps only its size and marks the record incomplete.

Round 8 (on `eada6dba`) found three blocking cases and two follow-ups. The loop paused here; Mitch chose to fix the three, run one confirming round, and leave the full PostgreSQL and process tiers to CI. The branch was rebased onto the latest `interactive-app` first.

- Codex `item/agentMessage/delta` notifications are kept as text, so a quoted reasoning block split between its discriminator and its text passes each fragment's scan. Proposed fix: keep message deltas as size markers, as command-output deltas already are, and rely on the completed item.
- An unconfigured `sk-` key directly after an escaped tab (`\tsk-…` in kept spelling) misses the `\b` in the API-key pattern, and the last check doesn't decode a JSON-quoted scalar inside a string. Proposed fix: drop the leading word boundary from the `sk-` rule, as the `sk-ant-` rule has none, and decode quoted scalars in the last check.
- Awaiting the capture before the settlement transaction widens the window in which an operator cancellation commits first, so capture can change a finished turn into a cancelled one. A new class: an outcome change. Proposed fix: settle at the existing point without awaiting the capture, and hand the observer the committed state.
- Follow-up #428, Medium: the known-value search restarts at `at + 1` after each hit, so a long self-overlapping value in repetitive output recompares the same text.
- Follow-up #429, Medium: reasoning placeholders for a large array of empty strings can expand a span past the 1 MiB step before serialization is charged.

Round 8 fixes:

- Every streamed fragment keeps only its size: Codex message and plan deltas join command-output deltas, and a Claude `text_delta` or `input_json_delta` keeps its fragment as `[text: N bytes]`. The completed item or message carries the whole text, which is scanned. The fake Codex agent now sends the completed `agentMessage`, as the real CLI does, so the capture test still checks its redaction.
- Credential patterns and the token scanner run on a same-length view of the text in which each JSON whitespace escape reads as two spaces, so a key written just after `\t` starts at a word boundary and its match keeps its position in the kept text.
- Settlement no longer waits on the capture. The capture's wait starts where it did and runs alongside the watcher's shutdown and settlement; once settlement commits, the observer gets the capture and the state settlement committed, rather than the classified one. A settlement that throws discards the capture. For PR-B, which stores the record inside settlement: insert a capture only if it is already ready when the insert runs, and drop one that isn't, so storage can't move settlement either.

Check of what the round-8 fixes could break, before round 9:

- Readers of `onRawOutput`'s `next`: only the PG runner tests in PR-A; it now carries the committed state. Readers of the settlement order: the watcher's shutdown still comes first; the capture's own wait is unchanged, so a capture still ready within its wait is kept, and the observer runs after settlement instead of before.
- Settlement's thrown paths (fence refusal past its bound, a database error) now discard the capture before rethrowing, where before the capture had already been handed over.
- The boundary view is used by `spans` and `patternRemains`, and so by the per-frame check and the record's last check; known values and base64 still match the text itself.
- Fragment markers apply to the main frame walk only; a delta-shaped object printed inside tool output is scanned as tool output.

Round 9, the confirming round (on `1d51b31f`), found two more blocking cases, both of classes already seen, and two follow-ups. Mitch had chosen one confirming round before opening the PR, so these were fixed without a further round:

- An unconfigured `sk-` key written just after an ANSI colour code, which ends in `m`, missed the word boundary. The boundary view now also reads each ANSI control sequence as spaces of the same length. The leading boundary stays, so a word such as `risk-` followed by a long hyphenated tail isn't redacted as a key.
- `collect()` scheduled finalization on the next tick, so a dense tail walk could run during the watcher's hand-off and delay settlement by a slice. `collect()` now only holds the recorder; `take()` starts finalization, and the runner takes the record only after settlement commits. No capture work runs before settlement.
- Fixed with it: the runner added its shutdown listener on every turn but removed it only when capture was on, so with capture off the worker's long-lived shutdown signal gathered one listener per turn. It is now added only with a capture, and removed on the settlement error path too.
- Follow-up #430, Low: a Codex reasoning notification's own `method` is replaced by the residue check, since the bare `item/reasoning/` substring counts as residue. Display only.

Check of what the round-9 fixes could break:

- Readers of `RawOutputSink`: the two session adapters call `collect()`, and the runner calls `take()` once, after settlement. A record now costs up to the 500 ms wait after settlement rather than overlapping it, so the worker's turn function returns that much later when capture is on; the slot is already released by settlement. The VM hand-off in PR-C must take the record the same way.
- `take()` with no recorder, past the cutoff or after a discard returns no record without starting work, as before.
- The boundary view's ANSI rule changes only pattern matching; kept text keeps its colour codes, as before.

Round 10 (on `c7e35869`, that commit only, at Mitch's request before merging) found one blocking case and one follow-up, both fixed:

- A key just after a colon-form true-colour code (`ESC[38:2::255:0:0m`) still missed the word boundary, since the ANSI pattern allowed only digits, `;` and `?`. It now matches ECMA-48's full parameter, intermediate and final byte ranges.
- `RawOutputSink` is now single-use: a second `take` returns nothing and leaves the first one's wait alone, a `collect` after a take is ignored, and `discard` releases the held recorder.

Check of what the round-10 fixes could break: the ANSI pattern is read only by the boundary view, which keeps lengths, so match positions are unchanged. `take` is called once by the runner; the adapters call `collect` once per turn, before any take.

CI's first full run on Linux failed two frame-limit capture tests that had passed on macOS. The 300 KiB write reached the child in several pipe chunks, so the bytes after the refusal were reported as "read after the failure, not kept". That is the specified behaviour; the tests assumed a single chunk, and one also matched the word "after" in that marker. The tests now accept the later chunks' count, and a new test writes the line in pieces so both platforms take that path.

Rounds 8, 9 and 10 each found a credential hidden by the character before it: an escaped tab, a colour code, a colon-form colour code. The shared cause was the leading word boundary on the `sk-` and `Bearer` patterns, so the boundary is gone: no preceding character can hide a credential now. A rare word that ends in `sk-` followed by 16 or more key characters is redacted too, which errs on the safe side. The boundary view stays, so `Bearer` still matches across an escaped tab.

Round 11 (on `1f41863f..db9d5272`) found the same class once more: the wider ANSI pattern could take the `B` of `Bearer` as a damaged sequence's final byte, so the token survived. The design now stops rewriting text to find credentials. The boundary view is gone; credential patterns and the JSON Web Token scanner match the text as it is, and none needs a word start. `Bearer` accepts whitespace, JSON whitespace escapes and ANSI sequences, raw or JSON-escaped, between the word and its token. Nothing before a credential can change what is matched. Also from round 11: the split-write capture test now has the child write once more when stopped, so it proves that a later chunk is counted.

Round 12 (on `b58d5e16`) found the same class a fifth time: a damaged colour code and a tab between `Bearer` and an unconfigured token hid the token, since the separator still had to be parsed. Mitch approved changing the rule instead: each `Bearer` word, in any case, is redacted with the next 64 characters and the rest of any token begun in them, the word included, and the last check refuses any `bearer` left in a kept frame. This departs from the plan, which kept the word and the rest of its line; the spec delta and `design.md` now say so. A side effect: a stderr line ending within reach of the word loses its newline, joining the next line's start into the placeholder. Round 12's display-only follow-up (a truncated escape at a field's end) no longer applies, since separators aren't parsed.

Round 13 (on `f450abf2`) found that padding defeats any fixed reach: 40 tabs, printed as `\t` in a JSON-quoted scalar, carried an unconfigured key past the 64 characters. The reach is now read one formatting unit at a time, so it never ends inside an escape or a colour code, and past the 64 characters it runs on through whitespace, escapes and colour codes to the end of the next token. What is left can't be closed by any rule: a token the app doesn't know, with no credential shape, more than 64 characters after the word and behind ordinary text. It is recorded as the accepted risk #445, like #431.

## PR-B

Task 3.1 findings (on `13440e72`):

- The session worker (`session-worker-main.ts`) connects through `INTAKE_AGENT_DATABASE_URL`, which the dev stack points at a login role granted `grantProcessing(..., 'runner')`; the optional writer pool is `agent_writer`. Deployment provisions only `intake_api`. The runner role's connection limit leaves no spare connection, so the sweep shares the worker's pool.
- `turn_count` is incremented at the claim. Every path in the design's table matches the code: normal settlement and the startup-timeout requeue keep the claimed turn; `requeueUnstartedTurn` resets it, so its observer call names a turn the row no longer has (no record is stored there); the retired profile, reap pending and `interruptSessionState` don't reach the observer; a stale settlement writes nothing.
- The archive dump is `pg_dump --format=custom --no-owner --no-acl --snapshot=…` in `operations/pg-tools.ts`, with no `--exclude-table-data` yet.
- The next migration number is `0067`. There is no periodic row sweep in the worker; `startSettledRecheck` in `session-worker-main.ts` is the pattern for a gated background pass awaited at shutdown.

Conflict with PR-A, found at 3.1: the design stores the record in a savepoint inside settlement, but PR-A (rounds 9 and 10) starts finalization only after settlement commits, so no record exists while settlement's transaction is open. Decision (2026-12-09, Mitch: option 1): the runner stores the record in a transaction of its own right after settlement commits, on the paths that store one, guarded by the turn still being current. The rejected alternative (savepoint inside settlement) would need the record finalized before settlement again. Accepted cost: a worker that stops between the two commits leaves that turn without a record. `design.md`, the spec delta, the proposal and tasks 3.2.3 and 3.2.5 now say this, and `design.md` has the record's state table.

Post-merge review of PR-A (`13440e72^..13440e72`, no clean final round before the merge): three findings, all in capture code that production doesn't run yet (`onRawOutput` isn't wired and `RAW_OUTPUT_RETENTION` is off), so none is a production defect today. Registered in PR-B, each with a `TODO` at its code site:

- \#532 (High): Codex rollout reasoning (`agent_reasoning`, `agent_reasoning_raw_content`, persisted `Reasoning` items) quoted inside a captured reply isn't replaced.
- \#533 (Medium): the live head walk runs before a frame is queued, so a success that arrives near the deadline can be pushed into `agent_timeout`.
- \#534 (High, raised from Medium in PR-B review round 1): doubly JSON-escaped padding ends the `Bearer` span before the token.

\#532, #533 and #534 must be fixed before raw output capture is turned on in production.

Task 3.2/3.3 decisions and departures:

- The sink keeps the collected recorder's `provider`, since the record itself carries none and the synthetic profile has no agent selection.
- `settle` returns `{ state, stores }`: `false` for a stale settlement and for `requeueUnstartedTurn`, `true` for normal settlement and the startup-timeout requeue.
- `retainRawOutput` refuses a turn below 1 and any state outside the design's path table, before the database. The design gives `meta` a 4 KiB limit but no number for `capture`; it is 768 KiB serialized, the "about 770 KiB" row the cap's arithmetic assumes.
- A store that inserts nothing tells why in the same transaction (duplicate, not current, or the cap), and only the cap logs an event.
- `RAW_OUTPUT_RETENTION` stays `false`; tests pass `rawOutputRetention: true`. The sweep runs in production regardless, on an empty table.
- `pg_dump`'s arguments are shared with the PG tier's `ownedPgTools` (`dumpArguments`), so the dump/restore test runs the real exclusion.
- `supervisorFenceName` and `SUPERVISOR_FENCE_SEED` are exported so 3.2.4 holds the real fence to force a refusal and replay.
- Covered by construction rather than a test (3.2.3): the retired profile and `interruptSessionState` take no capture at all, since neither runs a driver with a sink. The "parameter check cancelled" case of 3.2.5 is the same code path as any other failed statement (`unavailable`, connection destroyed); the slow-check case is tested as a store that starts with 300 ms left and gives up within it.

## PR-B review

Scope: storing the record after settlement (`retainRawOutput`, the runner's `settle` result and store call), migration `0067`, the Drizzle table, grants and the runner role's log settings, the sweep and its wiring in the worker, the dump exclusion, the docs and the #532 to #534 entries. Non-goals: PR-A's capture internals (already registered), the VM hand-off (PR-C), the reads and UI (PR-D, PR-E). Bar for a blocking finding: retention is off, but the migration, grants, sweep, dump exclusion and the `settle` change run in production now, so any defect there a real worker or operator can reach is blocking; in the store itself, anything that would make turning retention on unsafe (a value reaching a log, a changed or delayed settlement, an unbounded wait) is blocking, and the rest is recorded.

Pre-review impact check (before round 1, on `1e4731c2`):

- Readers of changed state: `settle` now returns `{ state, stores }`; its only reader is the block after `retryFenceRefusal` in `runSessionTurn` (search `settle` and `retryFenceRefusal(` in `session-runner.ts`: one call each). `RawOutputSink.provider` is read only there. The table's rows are read by nothing yet but the sweep and tests.
- Siblings: every settlement path searched by `rawOutput` in `src` (`session-runner.ts` 1417-1690 and the two adapters). The reap-pending path discards; the stale and unstarted paths now return `stores: false`; the retired profile and `interruptSessionState` have no sink. The capture's discard on a thrown settlement is unchanged.
- What moved: the observer (`onRawOutput`, tests only) now runs after the store, so up to 2 s later; the store itself runs after `take()`, which already ran after settlement. Nothing moved before settlement.
- Set and cleared: a row is set only by the store, once, after its turn's settlement committed, and cleared only by the sweep. A replayed settlement stores once, after the replay. A claim that moves the turn on before the insert leaves no row; one after the insert leaves the row for the turn that ran.

Adversarial pass, the calls after settlement: `take` (up to 500 ms), connect, `BEGIN`, timeouts, parameter check, timeouts, insert, (reason query), end. Events between them: a new claim (the guard drops the record; accepted), worker shutdown (the store isn't abort-aware but is bounded at 2 s, inside the 30 s settle bound), the sweep deleting rows (no conflict), the table locked (tested: gives up by its deadline), a pool with no free connection (the connect is inside the deadline), a lost connection (the client is destroyed, not reused), parameter-logging limits changed for the session (tested: skipped).

Checks run on `1e4731c2` (code identical to the tested tree; the last edits were a `@planned` tag and task ticks):

- `src/agents/raw-output-storage.functional.test.ts` and `src/agents/session/session-runner.raw-output.integration.test.ts`: 29 passed.
- `src/agents/supervisor-fence.integration.test.ts`, `src/agents/session/startup-timeouts.integration.test.ts`, `tests/agents/session-schema.integration.test.ts`: 30 passed.
- `src/operations/pg-tools.functional.test.ts`, `src/operations/migration-files.policy.test.ts`, `tests/raw-output*.test.ts`: 127 passed.
- `tsc --noEmit`, eslint (root and intake-server configs) on changed files, prettier, `pnpm lint:unused`, `pnpm test:known-issues`, remark on changed Markdown: clean.
- Not run locally: the full PG and process tiers (CI), and task 3.5's dev-database migration (waits for Mitch).

Round 1 (GPT-6.2 Sol, on `ca1deff1`): six blocking findings and two minor ones, all in scope and all fixed.

1. The sweep could hold shutdown on a queued or stalled `DELETE`. Each batch now runs on a connection with its own 30 s app-side deadline, and shutdown's abort destroys the connection; a test holds a batch on a table lock and checks `close()` returns within 1 s.
2. `ALTER ROLE ... SET log_parameter_max_length` in the runner's grant batch would stop a provisioner without that superuser right from granting the rest. It is now a separate last step that logs `raw_output_parameter_logging_unset` on 42501 and rethrows anything else; unit tests cover both.
3. Verbose `auto_explain` could print bound values in a custom plan. The store now refuses while `auto_explain.log_min_duration` is set in the session, and forces generic plans for its transaction; a PG test turns `auto_explain` on for the role.
4. A socket error while the store held its client was unhandled. 5. The 2 s deadline stopped at checkout and didn't cover `COMMIT` or an unanswered statement. Both fixed by one helper, `boundedClient`, shared by store and sweep: an `error` listener while the client is held, one app-side deadline from checkout to the end, the connection destroyed (never reused, never a retried commit) when it passes.
5. The `EXISTS` turn guard could pass just before a claim committed the next turn. The store now share-locks the session row with `FOR SHARE NOWAIT` while it still holds the turn, then inserts; a claim already holding the row drops the record, a later claim waits for the store. A seeded test (24 rounds, `RAW_OUTPUT_STORE_SEED`) lands a claim, a cancellation or a sweep between the store's statements.
6. Tests not exercising what they claimed: the capacity refusal now prints nothing, the unknown-session test is named for what it checks, a serialized-size refusal is added, and the slow check is made slow through the store's test hook.
7. \#534 raised to High and named, with #532 and #533, as a blocker for turning capture on.

Shared rule behind 1, 4 and 5: every wait on the database after settlement must end by the app's own clock and release its connection deliberately. `boundedClient` is now the one place that does it.

Impact check before round 2:

- Readers of the changed code: `retainRawOutput` (runner only), `sweepRawOutput` and `startRawOutputSweep` (worker and tests), `grantProcessing` (deployment provision (api only, unaffected), dev setup, read-only setup, retained-dev upgrade, PG fixtures).
- Siblings: searched `pool.connect(` in `src/agents` for other post-settlement waits without an app deadline; the settlement and claim paths use `transaction`, which runs under the pool's server-side timeout, and are outside this change.
- What moved: the log-limit settings now run after the runner's grants instead of inside them. The session-row share lock adds a wait of at most the store's 2 s to a claim or other `agent_session` row update that lands during a store; a settlement never overlaps its own turn's store.
- Set and cleared: unchanged; a row is still set only by the store and cleared only by the sweep.

Checks on the fixed tree: both raw-output PG files 32 passed; `src/processing/grants.test.ts` 2 passed; tsc, eslint, prettier, `lint:unused`, `test:known-issues`, remark clean.

Round 2 (GPT-6.2 Sol, on `07001f5b`): four blocking findings and one minor one.

- Fixed (same rule as round 1's waits: no SQL after abort or deadline, and the server's work stops too): a sweep queued for a connection now gives up on abort and returns a late connection without running anything; a cut batch sends a protocol cancel (`cancelRunningStatement`) before the connection is destroyed, and the sweep's lock waits are capped at 5 s. New tests: abort while checkout is queued (no delete runs), and the blocked backend gone before the lock is released.
- Fixed in part (minor): the seeded store test's generator alternated parity, so its default seed never drew a claim or a sweep. It now runs every event at every step twice, in a seeded order. Its claim still updates `turn_count` directly rather than through the real claim.
- Open, waiting on a design decision (the loop is not converging on these two classes):
  - Logging: the check-then-bind gap still lets a config reload, `auto_explain`'s own parameter logging, or pgAudit's `log_parameter` log the bound record. Round 1 found the first case of this class.
  - The session-row share lock added in round 1 can make a claim, holding the actor-wide slot lock, wait on the store, and so delay an unrelated settlement on a busy pool.

Task 3.5 (2026-12-09, Mitch approved): Mitch's `pnpm dev` was running from the main checkout on the `local-inventree` namespace, and code without `0067` refuses a database that has it, so no namespace in use was migrated in place. Instead, this branch's migrations and grants, as dev setup applies them on upgrade (migrate, then the API, runner and decoder grants; not the namespace-file steps), were applied to a template copy of the idle `app-65f93d…` namespace's database and to a fresh database, then both were dropped. Both: `0067` applied, table empty with its `captured_at` index, the runner role may insert, delete and read the key columns but not `capture`, the API may read but not delete, and the runner role has both log limits at `0`. The copy kept its existing session row. Side effect: `app-65f93d…`'s runner role now has the two log-limit defaults set server-wide, as its own upgrade will set them anyway.

Round-2 decisions (Mitch, 2026-12-09): take both recommendations.

- Logging: the per-store check now holds for the session's whole life rather than at one moment. Both limits must be `0` and come from the role or database (`pg_settings.source` of `user`, `database` or `database user`), which a configuration reload doesn't override in a running session; and neither `auto_explain` nor pgAudit may be loaded in the session at all, whatever its settings. The worker runs the same check once at startup (`rawOutputRetentionAllowed`) and stores nothing if it fails, logging `raw_output_logging_unsafe`. A superuser changing the role's settings is outside the design.
- Row lock: removed. The insert is guarded by `turn_count >= turn`, so a claim never waits on the store, and a turn a later claim moved past keeps its record. The spec scenario "A later claim moves past the turn first" now says the record is stored under the turn that ran. Paths that could store for a turn that never ran (stale settlement, requeue without starting) already don't store.

Round-3 impact check:

- Readers of the changed state: `deps.rawOutputRetention` (`session-runner.ts`, read once per turn) now gets `RAW_OUTPUT_RETENTION && rawOutputRetentionAllowed(db.pool)`; with the constant `false` the check never runs. `not_current` now means only "no session, or the session hasn't reached the turn"; nothing branches on it besides the fixed event. The PR-D API read takes turn numbers from `1..turn_count`, so a record for a moved-past turn is within that range.
- Siblings: search `grep -rn "not_current\|'locked'\|parametersLogged\|rawOutputRetention\b\|RAW_OUTPUT_RETENTION\|FOR SHARE"` over `intake-server/src`, `intake-server/tests`, `docs`, this change and `frontend/src`. Matches: `raw-output-storage.ts` (changed), `session-worker-main.ts` and `session-runner.ts` (above), the new unit test, the docs updated here; the other `FOR SHARE` and `'locked'` matches (`capture/repository.ts`, `instructions.ts`, `inbox.ts`, `lot-delivery.ts`, `cutover.ts`, settlement's batch lock) are unrelated to the store.
- Moved: the session-row check moved from a separate statement into the insert's `WHERE`; the `'locked'` test hook step is gone. The startup check runs before DBOS launches, on the same pool the runner stores through.
- Set and cleared: nothing new is stored; the startup result lives in the worker's deps for its lifetime, so a server whose logging changes needs a worker restart to be re-checked, and the per-store check still catches a change for each new session.

Round 3 (GPT-6.2 Sol, on `f4b3d806`): four blocking findings, each one more case of a class already found. Each is closed with a rule that holds for the whole class rather than the case:

- Waits after a deadline or abort (the third round with this class). Rule: `boundedClient` gives its work only a guarded `query`, which refuses just before sending once the deadline has passed or the signal has aborted, whatever timers have run. The store now takes the worker's shutdown signal. New test: the event loop held past the deadline right before the insert, and an abort at the same point, each send no `INSERT` (recorded on the connection).
- Settlement waiting on the store (the second round). Rule: the store takes no lock on `agent_session` at all. The foreign key is dropped (its key-share lock blocked the next settlement's `FOR UPDATE`); the insert's `EXISTS` guard checks the session, sessions are never deleted, and the sweep removes rows after 14 days. New test: a store held open at commit while `FOR UPDATE NOWAIT` on the session row succeeds.
- Captured bytes in a log (the third round). Rule: the check also requires both encodings to be `UTF8`, since a failed conversion quotes the character's bytes whatever the parameter limits say. Unit cases cover a LATIN1 server and a SQL_ASCII client.
- Startup check unbounded. It now runs through `boundedClient` with the 2-second deadline and the worker's shutdown signal, failing closed. New test: a held pool and an aborted signal both give `false` quickly.

Round-4 impact check:

- Readers of the changed state: `boundedClient`'s callers are the store, the sweep and now the startup check; each sends only through the guarded `query`. `parametersLogged` is called with the guarded statements in all three. `retainRawOutput`'s new `signal` comes from `runSessionTurn`'s worker signal, which the turn already reads; an abort after settlement now drops the record (settlement is already committed).
- Siblings: search `grep -rn "client.query\|pool.query" intake-server/src/agents/raw-output-storage.ts` finds no query outside the guarded statements. Search `grep -rn "REFERENCES agent_session\|references(() => agentSessions" intake-server/migrations intake-server/src` for other tables a store writes: only earlier migrations' tables, which the store doesn't write.
- Moved: the foreign key's existence check is now only the insert's `EXISTS`; a new `'bound'` test step sits between the insert's bounds and the insert.
- Set and cleared: migration `0067` changed before merge; no database outside tests has it (task 3.5's copies were dropped), so no checksum conflict.

Round 4 (GPT-6.2 Sol, on `933175c7`): one blocking finding, one minor.

- Minor, fixed: the `onRawOutput` comment said capture needs the observer (storage alone now turns it on), and two test comments still described the dropped foreign key's lock.
- Blocking, waiting on Mitch's decision: stores and the sweep take connections from the agent worker's 4-connection runner pool, of which the supervisor lock and the status listener hold two for the worker's life. Two slow stores, or a stalled sweep batch (up to 30 s) alongside ordinary work, can make a turn wait for a connection before its settlement begins, and a dispatch that can't check out within 3 s stops the worker. Same class as round 3's lock finding: diagnostic work must not make claims or settlements wait. The runner role's connection limit is 4 in dev setup, so a separate pool needs a higher limit or a share of the existing one.

Merge of `main` (2026-12-10): `main` had taken `0067` for `0067_history_identity.sql`, so the raw-output migration is now `0068_agent_session_raw_output.sql`; earlier notes that say `0067` mean it. `main`'s refactor of `AgentChild` into one transition function (#385) already carries PR-A's recorder taps, so this branch keeps only its class-comment sentence there, and #533's marker moved to the `recordAccepted` effect in `child-lifecycle.ts`.

Round-4 decision (Mitch, 2026-12-10): option 1 of three (a separate connection; staying in the shared pool but never waiting; or registering a known issue). The store, the startup check and the sweep now share one connection (`RAW_OUTPUT_CONNECTIONS`) in a pool of their own in the worker, and the processing role's connection limit is five: dev setup creates it so and raises an existing role at its next start (never lowering a higher one, such as the read-only setup's six), the PG fixture's runner role matches, and the deployment guide asks the same of a provisioned coordinator role. The runner's `rawOutputRetention` switch became `rawOutputPool`: records are stored only through that pool, which the worker sets only while `RAW_OUTPUT_RETENTION` is on and the startup check passed, so no caller can fall back to the turns' pool. The three uses take turns on the one connection, each within its own deadline, so a store behind a slow sweep batch or another store can lose its record; accepted in `design.md`. The limit raise lives in `dev/connection-limit.ts`, as `setup.ts` runs when imported; `src/dev/connection-limit.integration.test.ts` checks it raises four to five and keeps six and unlimited. New test: a store waiting on a locked table holds the raw output connection while another turn claims and settles on a one-connection turns' pool; with the store moved back to the turns' pool it fails.

Round-5 impact check:

- Readers of the changed state: `SessionRunnerDeps.rawOutputPool` is read once per turn in `runSessionTurn` (capture on, and the store's pool); its only setters are the worker and the PG tests' `runTurn`. Search `grep -rn "rawOutputRetention\b\|rawOutputPool\|RAW_OUTPUT_CONNECTIONS\|rawOutputDb"` over `intake-server`, `docs`, `tooling` and this change: the worker, runner, storage module, dev setup, the two test files and the docs updated here; the remaining `rawOutputRetention` matches are earlier notes, kept as history.
- Siblings: the worker's other `db.pool` users (`grep -n "db\.pool" session-worker-main.ts`): the schema check, supervisor lock, catalogue, credential commands, status listener, recovery, media identity, tool server, runner deps and the dispatch loop. They are turn or control work that belongs on the turns' pool; none is diagnostic background work like the store and sweep, so none moves.
- What moved: the startup check and the sweep now run on the raw output pool; the startup check still runs before DBOS launches. The pool is closed after the sweep and the writer pool, before the turns' pool.
- Set and cleared: no stored field changed. The role's connection limit is set at role creation and raised on each dev start; nothing lowers it.

Task 3.5 re-run (2026-12-10, on `1514e3e6`), since `0068` changed after the first run: the same copy-and-drop method, on a template copy of the idle `app-65f93d…` namespace and a fresh database, both dropped afterwards. Same result as before under the new number; the copy kept its session row. The processing role's connection limit was not changed by this check: the copied namespace's real role is raised at its own next dev start.

Round 5 (GPT-6.2 Sol, on `82618308`, the whole PR against `main`): two blocking findings and two minor ones.

- Blocking, waiting on Mitch: a role still at the old limit of four lets the sweep, which starts before the first dispatch, take the connection the turns' pool needs; a refused dispatch stops the worker.
- Blocking once retention is on, waiting on Mitch: `runSessionTurn` awaits the store, and both DBOS workflows await the turn under the queue's concurrency of eight, so a store behind a sweep batch or a locked table still holds a workflow slot the next claim needs.
- Minor, open: the seeded store test models the next claim with a direct `turn_count` update rather than the real claim (also noted in round 2).
- Minor, fixed: `docs/agent-sessions.md` now tells a stale settlement (no record) apart from a settled turn whose store runs after the next claim (keeps its record).

Both blocking findings are the class rounds 3 and 4 found: raw output work making a claim, settlement or dispatch wait. Three rounds in a row, so the loop is not converging case by case.

Round-5 decision (Mitch, 2026-12-10): change the design rather than the case, under one rule: raw output work after settlement never runs on a turn's path and never competes for anything a turn needs, and drops the record rather than wait. Two changes follow it:

- The runner hands the pending record (its capture still being finalized) to a bounded writer in the worker, `startRawOutputWriter`, and returns once settlement commits. The writer stores one record at a time on the raw output connection, holds at most 8 and drops the rest with `raw_output_queue_full`; shutdown drops what is queued. `SessionRunnerDeps.rawOutputPool` became `rawOutputWriter`. The test-only observer `onRawOutput` still waits for the finalized record, as no production path sets it.
- At start the worker reads its role's connection limit (`rawOutputConnectionAvailable`); unless it is unlimited or at least five, it logs `raw_output_connection_unavailable` and starts neither the writer nor the sweep. `PROCESSING_CONNECTION_LIMIT` moved to `raw-output-storage.ts`, the one place dev setup, the fixture and the worker read it from.

New tests: a turn returns while its store waits on a locked table, and another turn claims and settles on a one-connection turns' pool meanwhile (fails if the runner waits for the writer); a full writer drops a record and a closed one takes none; the connection-limit check at four, five and unlimited.

Round-6 impact check:

- Readers of the changed state: `rawOutputWriter` is read once per turn in `runSessionTurn`; its setters are the worker and the PG tests' `runTurn`, which now waits for its writer to go idle before returning so the existing row assertions still hold. Search `grep -rn "rawOutputPool\|rawOutputWriter\|PROCESSING_CONNECTION_LIMIT\|rawOutputConnectionAvailable"` over `intake-server`, `docs`, `tooling` and this change: the worker, runner, storage module, dev setup and `connection-limit.ts`, the fixture, the two PG test files and the docs updated here; the `rawOutputPool` matches left are earlier notes.
- Siblings: other awaits after settlement in `runSessionTurn` (`grep -n "await" session-runner.ts` from the settlement to `return settled`): only the observer's, tests only. The DBOS workflows (`session-worker-main.ts`, `sessionCommandTurn`, `sessionResumeTurn`) await `runSessionTurn` and so no longer wait on storage.
- What moved: the capture's `take()` now runs after the turn returns, alongside the next turns; its 500 ms wait and 4 ms slices are unchanged, and the shutdown listener that discards it is removed when it resolves. The sweep starts only when the role has room.
- Set and cleared: a row is still set only by `retainRawOutput` and cleared only by the sweep. A record queued at shutdown is lost, as one in flight already was.

Open from round 5, not fixed in PR-B: the seeded store test models the next claim with a direct `turn_count` update rather than the real claim (Minor; a test-fidelity gap, filed as a Low known issue when PR-B merges).

Round 6 (GPT-6.2 Sol, on `06702205`): three blocking findings and one minor one.

- Fixed: the connection-limit probe ran before the supervisor lock with an unbounded query, so a stalled database could hold startup and recover-only mode. It now runs after the recover-only exit, within the store's deadline and the shutdown signal (`rawOutputConnectionAvailable(pool, signal)`); the bounded startup-check test covers it.
- Partly fixed: a turn started finalizing its record before knowing whether it would be kept. The writer now has `accepts()`, and the runner finalizes a record only if it stores (writer has room, settlement keeps it, provider known) or the test observer is set; otherwise it discards the capture. Still open: an admitted record's parsing and redaction run on the worker's event loop, where a synchronous frame walk can't yield (the class #533 tracks).
- Open, waiting on Mitch: the role-limit check can't see the database's or server's connection limits, so on a connection-capped deployment the sweep can take the last server slot a dispatch needs, even with retention off.
- Fixed (Minor): the spec's storage requirement now allows a lost record when the writer is full, blocked or stopping, with a scenario for it.

Round 6 is the fourth round in a row on the class "raw output work competes with turns", after the round-5 design change. Stopped to ask Mitch rather than patch further.

Round-6 decision (Mitch, 2026-12-10): gate all raw output work on retention. With `RAW_OUTPUT_RETENTION` off, as it is for all of PR-B, the worker runs no connection-limit check, writer or sweep and never opens the raw output connection, so PR-B adds no runtime load. The two open round-6 cases (database and server connection limits; finalization on the event loop) are limits of retention being on, recorded in design.md's "Risks and open decisions" and in task 6.4.1, which must settle them before PR-D switches retention on.

Round-7 impact check: `rawOutputRoom` now requires `RAW_OUTPUT_RETENTION`; its readers are `storesRawOutput` (already required it) and the sweep start (now off with retention). Search `grep -rn "rawOutputConnectionAvailable\|startRawOutputSweep\|rawOutputDb" intake-server/src`: the worker only; `rawOutputDb` is still created and closed, but a `pg.Pool` connects only on first query, so with retention off it opens nothing. The PG tests call the check, writer and sweep directly, so they still cover them. Docs updated: design.md, ARCHITECTURE.md, deployment guide.

Round 7 (GPT-6.2 Sol, on `fa84f055`): one finding blocking before retention is on, two minor.

- Fixed: the connection-limit check read the effective role (`current_user`); PostgreSQL counts connections against the login role, so a capped login that sets an unlimited role passed. It now reads `session_user`; a PG test with a capped login setting an unlimited role fails on the old query.
- Fixed (Minor): a full writer refused through `accepts()` dropped the record without the documented `raw_output_queue_full` event; `accepts()` now logs it.
- Open (Minor, Low known issue at merge): no process test shows that a worker with retention off runs no probe or sweep; the PG tests call those directly.

Round-8 impact check: `rawOutputConnectionAvailable`'s only caller is the worker, behind retention; `accepts()`'s only production caller is the runner, once per settled turn with a capture, so the event fires once per dropped record, as `enqueue`'s does.

Round 8 (GPT-6.2 Sol, on `2dafce75`): nothing reachable with retention off; two retention-on blockers and two minor.

- Deferred to PR-D (plan limit, design.md "Risks and open decisions", task 6.4.1): a store cut at its deadline discards its client, and a replacement can be counted against the login limit before the old backend goes.
- Fixed: a refusal no longer writes to stderr on the turn's path; drops are counted and reported once per event-loop turn with their count (`raw_output_queue_full`, `dropped`).
- Fixed (Minor): the runner checks a record's eligibility before asking the writer, so only a capacity refusal counts as a drop.
- Fixed (Minor): the record being stored counts toward the writer's capacity of 8; the writer test now uses a capacity of two with one in flight.

Round-9 impact check: `accepts()` and `enqueue()` share `held()` and `drop()`; `storing` is set and cleared inside the one store loop, in a `finally`. The only reader of the drop event is the log.

Round 9 (GPT-6.2 Sol, on `aef8a37d`): no finding blocks PR-B.

- Deferred to PR-D (plan limit, out of scope here): raw output events, including the deferred drop report, write to stderr on the worker's event loop, which a slow sink can block.
- Fixed (Minor): the sweep-shutdown test polled `pg_stat_activity` inside the locking transaction, whose activity view is fixed at its first read; it now polls from another connection and asserts the delete was seen waiting before the abort.

Round 10 (narrow, on `70263a0e`): the sweep-shutdown test could still pass on the delete's own 5-second lock wait if the poll came back late. It now times from before the sweep starts and requires the delete gone within `SWEEP_LOCK_WAIT_MS` less a second; with the server-side cancel removed it fails. Fixed the "two"/"neither" wording for the four PR-D limits.

Round 11 (narrow, on `42b48f12`): no findings. Review loop clean.

Open items filed at PR-B: #536 (Low, the seeded test's bare `turn_count` claim) and #537 (Low, no process test of retention off). The four retention-on limits stay with task 6.4.1 (design.md "Risks and open decisions").

CI on PR-B (`1080118e`): `tests/agents/question-figures.integration.test.ts` "a preview whose checkout or state read is slower…" failed. It filled the runner pool (4) and asserted the role was at its connection limit, which the fixture now sets to five. The test now also holds direct connections up to the role's limit; it passes locally (34). Search `grep -rln "rolconnlimit\|connection limit\|53300" intake-server/tests`: only this test, the raw output tests and the dev limit test depend on the limit.
Round 12 (narrow, on `396e7693`): the direct connections were closed without waiting, so the fixture could drop its database while one was still open. They are now awaited before `stop()`, which runs even if closing fails.

## PR-C (task 4), from 2026-12-10

Branch `feat/bi-029-capture-agent-raw-output-vm` from `main` at `f716186c` (PR-B merged as #538). Baseline (4.1): `tests/shared-vm-*.test.ts` and `src/live/frames.test.ts`, 161 passed.

Grounding found at the start:

- BI-032's shared codec `shared-vm/turn-end.ts` has landed, so the trailing `{ raw_output }` frame is a frame type of that codec.
- BI-034 has not landed: no `capabilities` object exists in any greeting, so negotiation uses the flat `raw_output` alias.
- No capture cutoff crosses any VM hop yet.
- The guest digests the whole command packet (`journal.ts` `commandDigest`), and recovery probes resend the command the coordinator recorded through `recordChild`. So the cutoff travels in a `raw_output` field beside the command, sent only to a guest whose greeting advertised `raw_output`, and the guest strips it before digesting. An old guest never sees it.

Build order:

1. `RawOutputSink.collect` takes a small source interface (`provider`, `finalize(signal, cutoff)`), so a VM route collects a remote source whose `finalize` resolves the checked trailer. The runner's take-after-settlement path stays as it is.
2. Codec: the sender's check (schema, serialized once, 4 MiB) and the receiver's check (schema; text on a withheld route; a journal-recovered turn), each logging `raw_output_dropped` with a reason code.
3. A bounded trailer reader that owns the socket after the terminal frame, never throws, and closes the stream.
4. Hops: `nativeTurn` takes its sink in `finally`, after `proxy.close()`; the tool worker sends the trailer under `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=1` when the supervisor offers; `isolatedToolTurnAt` hands its socket to the reader; the guest relays the trailer; the coordinator hands its socket to the reader and collects a remote source into the turn's sink.
5. The image label `io.bench-intake.raw-output-handshake` and `tool-turn.sh`.
6. Process-tier and canary tests.

Task 4.4 needs real Claude and Codex VM turns, which the PR-B handover's rules forbid (no real provider turns), so it waits on Mitch.

PR-C progress (2026-12-10), branch `feat/bi-029-capture-agent-raw-output-vm`, not pushed:

- Built: `RawOutputSink.collect` takes a `RawOutputSource`; `shared-vm/raw-output-trailer.ts` (sender check and single serialization, receiver check with the withheld-route rule, `awaitTrailer` that owns the socket, never rejects and closes it, the cutoff as milliseconds left); the coordinator, guest, tool client and tool worker wiring; `tool-turn.sh` launching every container by the inspected image ID with `INTAKE_VM_RAW_OUTPUT_HANDSHAKE` from the `io.bench-intake.raw-output-handshake` label (`1` on `runner`, `0` on `controlled-lifecycle`).
- Departure: no `onRawOutput` step in `nativeTurnOutcome`. Each process's sink is passed in the driver context instead, so the record reaches settlement however the error is classified, `resume_unavailable` included; `nativeTurn` itself is unchanged, as its caller takes the sink only after `proxy.close()` has run in `nativeTurn`'s `finally`.
- Departure: the frame limit check before sending can't fail for a record within its field limits (escaped, the stdout and stderr caps come to about 2 MiB of the 4 MiB limit). It stays as a guard; its test uses a smaller limit.
- Tests so far: `src/agents/shared-vm/shared-vm-raw-output.functional.test.ts` (13; codec checks, reader drop cases, tool worker under and without the handshake, the tool client with an older worker, the guest asked and not asked, a probe matching the journaled command, the coordinator asking only an offering guest, settling at once, a trailer after the runner's abort, the cutoff stamped after a slow `recordChild`, a journal-settled turn with no record); `tooling/deployment/tests/test_tool_turn.py` (image ID and label); `src/agents/shared-vm-raw-output.functional.test.ts` (a direct API-key VM turn's canary record stored, redacted). Mutations checked: no digest strip, socket destroyed after hand-off, guest trailer not sent, handshake forced on.
- Shared harness moved to `tests/support/vm-hops.ts`.
- VM smoke mode `raw-output` (`smoke.sh`, `tests/agents/shared-vm-raw-output-vm.functional.test.ts`), run on `bench-agent-m1-local` with this branch's `controlled-provider` image: a Claude subscription tool turn with two tokens saved mid-turn stores text with none of the three tokens and the capability redacted; a Codex subscription tool turn stores a withheld record. Its first run found a real defect: `nativeTurn` never set `claudeStoreDirectory`, so every Claude VM subscription record was withheld (fixed in this PR). Getting the Codex step to run needed the fake CLI to answer `account/read` and to report the sandbox and `-c` config it was started with in `guest-tools` mode, as the real app-server does (`session-adapters.ts` `account/read` and the thread policy check, `session-admission.ts` `requireCodexSessionConfig`); no Codex subscription turn had run on the fake before.
- Also added: Codex subscription text dropped at both receivers, shutdown during the guest's finalization and during the coordinator's wait, and `resume_unavailable` keeping its record.
- Departure: no separate `proxy.close()` rejection test for the VM path. The adapter puts its record in the sink while the CLI runs, before `nativeTurn`'s `finally` closes the proxy, so a close rejection can't reach the sink; PR-B's adapter test of a callback rejection after output covers that order. `nativeTurn` would need module mocking to test directly.
- Departure: a label forced to `1` on `controlled-lifecycle` no longer needs to fail qualification. With the handshake on and a legacy worker, the tool client waits at most 500 ms for a trailer that never comes and finishes the turn with no record (the "older worker sends none" case); it can't hang.
- Departure: the direct route's stalled final store read isn't run on the VM. The guest sends its final frame before finalizing (tested), and the read is bounded by `storeReadMs` and the finalize limit (PR-B's stalled-store tests), so the guest ends and its lane is freed within that bound.
- 4.4 (real turns on a test build with retention on) waits on Mitch: it needs the personal installation's sign-ins, which only the dev stack reaches.

PR-C pre-review impact check (round 1, 2026-12-10):

- `nativeTurn` now sets `host.claudeStoreDirectory` to `/run/claude-store` whenever it read a token there. Readers, found with `grep -rn claudeStoreDirectory src`: `rawOutputRoute` (`session-raw-output.ts`) only, which now gives `claude_vm_subscription` with a store reader on that mount. Both launchers mount it read-only, so the final read finds it: the tool worker (`tool-turn.sh`) and the direct guest (`relay.mjs`). Set and cleared once per turn on a fresh `host`, so no later turn inherits it.
- The fake CLI's new behaviour applies only where it is asked for: `settings.canary`, `printFiles`, `-c` overrides in `guest-tools` mode only, and the sandbox following `sandbox_mode="danger-full-access"`, which only guest-tools Codex turns pass. `account/read` is answered for every mode, and only subscription turns send it. `grep -rln guest-tools tests`: `sessions.test.ts` (Claude only) and `shared-vm-admission.test.ts` (Claude only). Tests run after the change: `raw-output-capture`, `shared-vm-raw-output` and `shared-vm-codex-login` (57 passed), plus process `shared-vm-tools`, `sessions` and `shared-vm-raw-output` (47 passed).
- Adversarial pass over a VM turn's calls: coordinator send (cutoff stamped) → guest read → run → journal → final frame → finalize → trailer → end, and the same at the tool worker. Between the final frame and the trailer: a closed socket (dropped, tested), the worker's shutdown (discarded, tested), the runner's abort (kept, tested), the cutoff passing (`late`, tested), a malformed, oversized or truncated trailer (tested). Before the send: a slow `recordChild` (the cutoff is stamped after it, tested). During finalization: shutdown at the guest (final frame first, tested).

PR-C review round 1 (GPT-6.2 Sol, at `cb1c50bb`), three findings, all fixed:

1. Important: the VM smoke could pass without its credential paths. Both saved tokens matched the `sk-ant-` pattern, so the final store read went untested; an unreadable `printFiles` entry was skipped silently; the fake always reported a Codex sign-in. Fixed: the fake fails a turn whose `printFiles` it can't read, keeps what it printed in `printed` (the test checks every canary is in it), and reports a ChatGPT account only when `CODEX_HOME` holds `auth.json`. The Claude turn also prints the last saved token's prefix-free body, which no pattern matches. With the final read, the leak check withholds that line (`[raw-output: line withheld, …]`); built with the read disabled, the smoke failed (`rawOutputSavedSecond… leaked`).
2. Minor: a trailer read after the 500 ms wait could still be accepted if it beat an overdue timer, and the guest computed its received cutoff after setup. Fixed: `awaitTrailer` checks its own deadline (the earlier of the wait and the cutoff) before accepting, and the guest anchors the cutoff at the command's arrival. A test with an injected clock covers the late read; reverting the check fails it.
3. Minor: the worker's shutdown discarded the sink but left the trailer reader holding the socket until its wait ended. Fixed: `RawOutputSink.discarded` is passed to the reader at both hand-offs, so a discard closes the connection at once. The shutdown test now sends no trailer and requires the close within 200 ms; removing the signal fails it.

Impact check for round 2: `discarded` is read only by the two hand-offs (`grep -rn "trailer.discarded" src`); the sink's other `stop` readers (`take`, `collect`) are unchanged. The runner's routine `turnControl.abort()` does not discard, so a trailer after it is still kept (tested). `receivedCutoff` callers (`grep -rn receivedCutoff src`): the guest (now anchored) and the tool worker (already computed right after its read).

PR-C review round 2 (GPT-6.2 Sol, at `abb3cf33`): round 1's fixes confirmed; three findings, all fixed:

1. Important (smoke only): the VM test could print the credential it was looking for, through capture excerpts in its progress lines and assertions that dump their input, and it never checked the capability itself was absent. Fixed: every assertion has a fixed message; the fake keeps the capability it was given beside what it printed (`printed`, as JSON), and the test checks the capability, the three tokens and the last token's body are each printed and each absent from the row.
2. Minor (smoke only): the fake took any `auth.json` as a ChatGPT sign-in. Fixed: it requires the access and refresh tokens, as the CLI does; `smoke.sh` writes an inert, correctly shaped account with the canary as its access token. `tests/agents/fake-codex-account.functional.test.ts` covers no file, no tokens, malformed JSON, a missing refresh token and a shaped file.
3. Minor: each hop added the command's transit time back to its cutoff. Fixed as the design says for the guest, which counts from its greeting. Departure: the tool worker sends no ready message; it counts from accepting the connection, since its supervisor stamps the cutoff only after connecting. That can trail the stamp by the local accept latency on the unix socket, and the coordinator's own cutoff still bounds the record. A test delays the command at each hop past most of a 400 ms budget and expects no trailer; reverting either anchor fails it.

Impact check for round 3: `receivedCutoff` callers (`grep -rn receivedCutoff src`): the guest (greeting) and the worker (accept), both changed. `workerTurn` callers (`grep -rn "workerTurn(" src tests`): `runToolWorker` only. The fake's `printed` format: read only by `shared-vm-raw-output-vm.test.ts`. `account/read` is sent only by subscription turns (`session-adapters.ts`).

PR-C review round 3 (GPT-6.2 Sol, at `d0dbacb8`): earlier fixes confirmed, no production finding; one minor smoke-fixture finding, fixed. The seeded Codex account's `id_token` was `"inert"`, which the pinned CLI would refuse to load because it parses the ID token as a JWT. Rounds 2 and 3 both found the fake's account check accepting files the CLI can't load, so the check now follows the pinned loader as a whole (`codex-rs/login` `storage.rs` and `token_data.rs`, rust-v0.166.0) instead of one more field: an `id_token` that is a JWT with a JSON object payload, and string access and refresh tokens. `smoke.sh` seeds an unsigned JWT with a placeholder subject, and `fake-codex-account.test.ts` adds no ID token, a non-JWT, a non-JSON payload and a non-object payload. The VM smoke passed again.

PR-C review round 4 (GPT-6.2 Sol, at `3512892c`): no production finding; one minor smoke-fixture finding, fixed. The seeded ID token's signature segment was empty, which the pinned CLI refuses. This was the third round in a row to find the fake accepting an account the CLI can't load, so the seed is now checked against the real loader rather than only against the fake: the exact `auth.json` that `smoke.sh` writes, run through `codex login status` offline in a throwaway `CODEX_HOME` with the local CLI (0.173.0), reports "Logged in using ChatGPT", and the empty-signature version fails with "invalid credential JSON". The fake now requires three nonempty JWT segments, and `fake-codex-account.test.ts` adds the empty-signature case. The VM smoke passed again.

PR-C review round 5 (GPT-6.2 Sol, at `7ea290ee`): no production finding; one minor smoke-fixture finding. The seed's synthetic `account_id` would make the pinned app-server try workspace discovery during `account/read`, which the fake skips. Fixed by omitting it; the seed still loads (`codex login status`: "Logged in using ChatGPT") and the VM smoke passed. This is the fourth round in a row about the fake's model of the Codex sign-in, each at a deeper boundary. The loop is not converging on this class: the fake can't reproduce the real app-server's account check, which reaches the network, offline. Proposed to Mitch: record that as the controlled-provider fixture's stated limit and stop the review loop on it, since the class touches only smoke fixtures and no production path.

Review loop ended after round 5 (Mitch, 2026-12-10). Known limit of the `controlled-provider` fixture: the fake CLI's `account/read` stands in for the real app-server's ChatGPT account check, which loads `auth.json` and may reach the network (workspace discovery), so it can't be reproduced offline. The seeded account is checked against the real loader instead (`codex login status`), and the Codex smoke turn proves only that a Codex subscription record is withheld across the hops, not the CLI's sign-in.

Task 4.4 (2026-12-10, with Mitch's go-ahead): real Claude and Codex VM turns on a test build with retention on. Departure from "an isolated dev build": instead of `pnpm dev`, a local harness that was never committed ran the smoke world against a throwaway Postgres, with the worker's raw output writer passed in (the effect of `RAW_OUTPUT_RETENTION` on), and started the two personal relays as `pnpm dev` does (`tooling/dev/vm.cjs`), with this branch's `personal` runner image under its own tag and status forwarding off. Mitch's dev namespace, `personal-dev` image and personal services were untouched; the image was removed from the VM afterwards. Results, with each stored row searched for a 64-hex run (the guest-local capability's form, `mcp-proxy.ts`):

| Turn                                              | Outcome                        | Stored record                          | 64-hex runs |
| ------------------------------------------------- | ------------------------------ | -------------------------------------- | ----------- |
| Claude subscription, `haiku`                      | `waiting_input`                | text kept, 17,028 bytes                | 0           |
| Claude subscription, a model the provider rejects | `failed` (`agent_turn_failed`) | text kept, 6,133 bytes                 | 0           |
| Codex subscription, `gpt-6.1-sol`                 | `waiting_input`                | withheld (`credentials_unestablished`) | 0           |
| Codex subscription, a model the provider rejects  | `failed` (`agent_turn_failed`) | withheld                               | 0           |

No Claude record held a capability redaction marker either, so neither turn printed its capability. The canary tests, not this run, are the proof that nothing leaks. The four turns' session directories stay in the personal guest directory, as a `pnpm dev` turn's would.

PR-C post-round review (GPT-6.2 Sol, at `6697b1be`: the merge of `main` with #549, the CI flake fix and `d6e60ed1`): no launch regression; one low test finding, fixed. The flake fix ignored every sender error, so a failed fixture write could let a framing case pass as a timeout. The sender now ignores only `ECONNRESET` and `EPIPE` (anything else fails the test), each fixture write is awaited, and each case asserts its drop reason; expecting the wrong reason for one case fails the test.

## PR-D

Plan change (Mitch, 2026-12-11): task 6.4.1 moves to a new PR-E (task 7.1). #532, #533 and #534 are still open, and fixing them with the four retention-on limits is about as large as the reads and UI together. PR-D ships the reads, button and dialog with `RAW_OUTPUT_RETENTION` still off, so a deployed build shows every turn as unavailable until PR-E turns retention on and syncs the main specs. PR-D's demo runs on `pnpm dev` with a local, uncommitted override (Mitch's go-ahead, same date).

Task 5 (reads):

- Turn numbers in the read contracts are int64 strings (`Revision`, `turn_count` as `CursorSequence`), as `SessionFailure.turn` is, so a `bigint` turn count never passes through a JS number.
- The route takes a turn as any well-formed int64, so turn 0 reads as not found rather than invalid, as task 5 asks; a number past int64 is a 400 before any query.
- A row whose `meta`, provider or state doesn't validate reads as unavailable in both reads, and the turn read also treats a malformed `capture` that way, so a bad row is never a 500.
- Grants (5.3): the API role already has `SELECT` on `agent_session_raw_output` (PR-B); the PG tests read through the routes as that role. Both reads run in `READ ONLY` transactions and the routes are `GET`s calling only them, so no write path is reachable from the routes.
- The list's "never selects `capture`" is checked on the SQL each statement sends (a spied pool), matching the column as a whole word, since `captured_at` contains it.

Task 6 (button and dialog):

- The dialog always defaults to the newest turn. The design's "the failure's own turn, else the newest" is the same rule: the list gives `failure_turn` only for the current turn, which is always the newest listed, so a separate `fromFailure` branch was dead code (its mutant survived) and was removed. `failure_turn` stays in the contract as designed.
- The cache test holds the query client and checks no raw output query survives closing; the app's `refetchOnMount: 'always'` meant "reads afresh on reopen" alone couldn't show the cache was dropped (that mutant survived first).
- The reader travels as a prop beside `loadFailure` (the `client.failure` pattern), as `rawOutput` on the Agents table and cell, `RowRecovery`, the session page, its conversation rows and dividers, and the drawer's client.
- Departure: tests and code were written together per component rather than all tests first; each placement and dialog rule has a test, and the dialog's cache and default-turn rules were checked by mutation.
- "Provider message text in raw output" is checked at the server boundary by `raw-output-reads.test.ts`: the real recorder redacts a rate-limit assistant frame, `retainRawOutput` stores it and the route reads back the message with the known value replaced. Its test's secret must share no 10-character piece with the message, or the leak check withholds the whole line (the first version did). Departure: the controlled Claude VM turn for that scenario is not added here. PR-C's `raw-output` smoke proves VM records cross the hops, and the scenario's end-to-end check moves to PR-E's real-turn verification with retention on.

PR-D pre-review impact check (at `d0b35e6c`):

- Persisted state: none added or changed. The reads only select; `RAW_OUTPUT_RETENTION` changed only in its comment.
- Sibling sites, found with `grep -rn "loadFailure=\|load={client.failure}\|loadFailure: client.failure\|failure: client.failure"` over `frontend/src` (tests excluded): `SessionPanel.tsx:98` (drawer, via its client), `ProcessingWorkspace.tsx:772` (row recovery), `:1052` (session page), `:1582` (drawer client), `SessionPage.tsx:197` (conversation), `ConversationRow.tsx:50` (divider), `AgentSessionTable.tsx:79` (row cell), `AgentSessions.tsx:368` (table). Each now also passes the raw output reader. `components/processing/fixtures/ProcessingProof.tsx` builds a client without the reads, so it offers no button.
- Adversarial pass over the dialog's two reads: a sweep between the list and the turn read leaves the turn read `available: false`, which the dialog shows as no output saved; a new turn after the list was read isn't listed until the dialog reopens; a scope change gives new query keys; debug mode off unmounts the debug entry's dialog; the dialog is bound to the attempt it opened for, so a session moving to a new attempt doesn't change it.

PR-D review round 1 (GPT-6.2 Sol, at `e0778ef7`): eight findings, all fixed.

1. High: a stored `captured_at` of `infinity` (the column takes it; `pg` returns a number) made both reads 500. Both now read a non-date as unavailable.
2. High: the turn read validated only the reply's schema, which allows text beside `withheld` and multibyte text over the byte limit. It now applies `assertRawOutputCapture` to what was stored. PG regression covers 1 and 2; reverting both fixes fails it.
3. High: closing during a read didn't cancel it, so a late reply could fill the cache and a quick reopen joined the old read. Both client methods take an `AbortSignal`, and the queries pass theirs, so TanStack cancels an unobserved read.
4. Medium: a live refresh could mark a turn unavailable while its earlier text stayed shown and exportable. Text and export now follow the latest list's availability.
5. Medium: the header hid its debug entry on failed sessions, and a retained diagnostic on a running turn (a pending reap) showed the ordinary entry with debug off. The debug block now offers it for every session; the ordinary entry, the drawer's and the dividers' follow the attempt's session state alone, as the rows' `needsRecovery` and `NEEDS_RECOVERY` already did.
6. Medium: an open dialog followed its row to a new attempt. The button now keeps the attempt it was clicked for.
7. Low: a refused copy was silent; it now shows a status, as `DevToolActions` does.
8. Low: the stream tabs declared ARIA tabs without their keyboard behaviour. The stream switch is now `SegmentedControl` (roving focus, pressed state), with Copy and Download outside it.

Each UI fix has a test that fails when the fix is reverted (signal pass-through, the availability gate, the attempt pin, the header's state rule).

Pre-round-2 impact check: the clients' new `signal` parameter is optional, and `rawOutputReader` passes the methods through, as the drawer's client does. The raw output button's failed rule now matches across all five sites (rows by `needsRecovery`/`NEEDS_RECOVERY`, drawer, header and dividers by `FAILED_SESSION_STATES` on the session state); the failure details' own rule is unchanged. The server's new checks only turn more rows unavailable; no read path changed authority or cutoff.

PR-D review round 2 (GPT-6.2 Sol, at `a78a1e94`): round 1's fixes confirmed; one High and two smaller findings fixed, one out of scope documented.

1. High: both reads fetched whole `meta` and `capture` columns before checking them, so a huge malformed row cost API memory, and the turn read passed a `capture` with extra keys. The selects now return a column only within the writer's limits (`META_MAX_BYTES`, `CAPTURE_MAX_BYTES`, now exported), and the turn read requires exactly `stdout` and `stderr`. The PG regression adds whitespace-padded `meta` and `capture` and an extra key; loosening the limits and dropping the shape check fails it.
2. Medium: a chosen turn that a refreshed list no longer held left the picker showing another turn and the output blank. The choice now falls back to the newest listed turn; a test refreshes the list past the chosen turn.
3. Low: the Copy/Download test's list skipped turns 1–3, which the real list always returns; fixed.
4. Out of scope (the router's existing limit): an argument over 128 characters gets 414 before the route's 400 check. Documented in the agents architecture; no issue filed, as nothing is wrong.

Rounds 1 and 2 both found malformed-row handling in the reads (timestamps and constraint rules, then sizes and shape). The shared rule is now in one place: a read returns a row only if it passes the writer's own size, shape and `assertRawOutputCapture` checks, and anything else is unavailable.

Pre-round-3 impact check: the size limits are read from the writer's constants, so the two can't drift; the list still never selects `capture`; the picker's fallback changes only what is shown, and its reads stay keyed by turn.

PR-D review round 3 (GPT-6.2 Sol, at `0e777348`): two blocking and two low findings, all fixed.

1. High: `provider` and `settled_state` were selected unbounded, and a state the writer never stores (`running`) read as available. This was the third round in a row to find malformed-row handling in the reads, so the fix closes the class rather than one more column (the loop was not converging on it; reported to Mitch). The rule: a read sends a row to the API only if every column it returns is within the writer's own size limits (a shared `WHERE` clause, `STORED_ROW`, used by both reads), and treats it as available only if it passes the writer's own checks, through one predicate the writer now uses too (`storedKind`, for provider and state), the contract for `meta`, and `assertRawOutputCapture` for the text. The PG regression has a row for each bound and check; removing the shared predicate fails it.
2. Medium: the 14-day cutoff was calendar days in the session's time zone, so across a fall-back it could admit a record an hour past 14 elapsed days. Reads and the sweep (PR-B's code, the same rule) now use `RAW_OUTPUT_RETENTION_HOURS` (336). A regression checks one minute either side of 336 hours; a clock-change case isn't run, as the test can't place a DST transition in the last 14 days, and an hours interval is elapsed time by definition in PostgreSQL.
3. Low: the generated OpenAPI described the turn parameter as invalid for 0. It was in fact a UUID pattern: the generator overwrites every path parameter with `Id` unless its name is in `PATH_PARAMETER_SCHEMAS`, so the inline declarations had no effect. `turn` is now mapped there to `CursorSequence`, and the redundant declarations are gone.
4. Low: the picker regression used a list the server can't return; it now uses the 50-turn window, with turn 51 pushing turn 1 out.

Pre-round-4 impact check: the writer now also refuses an unknown provider (`storedKind`), which its typed callers never pass, so no stored path changes; PR-B's storage PG tests pass with the sweep's hour cutoff (`raw-output-storage.test.ts` and `raw-output-reads.test.ts`, 50 passed). The list's SQL still never names `capture`. `STORED_ROW`'s parameters are shared by position from `$2` to `$4` in both reads, so each read's own parameters start at `$5`.

PR-D review round 4 (GPT-6.2 Sol, at `ec06e459`): one blocking and two low findings, all fixed.

1. Medium: a row dated in the future passed the cutoff and read as available. Part of round 3's rule was missing: "within the retention period" needs both ends. `STORED_ROW` now also requires `captured_at <= now()`; a regression reads a row dated a day ahead through both routes, and removing the bound fails it.
2. Low: the elapsed-time regression seeded rows with day intervals, so it couldn't tell days from hours. The fixture now seeds by elapsed hours, and the cutoff expression is one helper, `retainedSince(clock, hours)`, used by the sweep and both reads. A PG test evaluates it at a fixed clock in `America/New_York` across its 1 November fall-back, where 14 calendar days and 336 hours differ by an hour; a day-based helper fails it.
3. Low: the design's note that redaction is best effort for values the app didn't issue was missing. The dialog now shows it under every turn's text.

A test fixture deadlock found on the way: `t.after` hooks run in registration order, so a test that released a checked-out client in a later hook than the fixture's `dispose` hung the file until the runner cut it. The clock-change test releases its client in `finally`.

Pre-round-5 impact check: the sweep's delete now builds its cutoff through `retainedSince('now()', '$1')`, the same SQL as before; PR-B's storage tests pass (37). The upper bound only removes rows from the reads.

PR-D review round 5 (GPT-6.2 Sol, at `74062482`): no blocking finding. The malformed-row rule held as a whole, in both reads and the sweep. Two low findings, fixed after the round:

1. Two dialog notes named causes the recorder doesn't establish: `bytes_refused` covers invalid, partial and unterminated stdout and refused stderr, not only long lines, and `incomplete` can be set by the final token read after the turn ended. They now report what was left out without a cause; the text's markers say where.
2. The dialog tests used attempt IDs the routes refuse and a notes fixture the recorder can't produce (12 lines omitted of 2 read). They now use valid IDs and consistent counts.

The review loop ends here: five rounds, the last with nothing blocking. These two low fixes (wording and test fixtures) landed after round 5 and were not reviewed again.

Tasks 6.4 and 6.5 (2026-12-11, on `pnpm dev` from this branch with a local, uncommitted `RAW_OUTPUT_RETENTION = true`, Mitch's go-ahead; the override was reverted afterwards):

- Real turn: one message to the only session of a paused one-session batch, after resuming that batch's agents and pausing them again once the turn settled. The turn settled `resume_unavailable` (the provider couldn't resume the older conversation), which the app shows as failed, and its record was kept: 800 bytes of Claude's error result frame, with no 64-hex capability and no `sk-ant` token in it. An earlier message sent to a session in another paused batch stays queued until that batch is resumed.
- 6.4: in light and dark themes, Enter on a row's Raw output button opens the dialog with focus inside it, and Escape closes it with focus back on the button. A 256 KiB stdout, served for the real turn through a browser route override, took 855 ms from the click to the whole text drawn in the dialog's `<pre>` (both reads included), so no virtualization is needed.
- 6.5: a 35-second demo and screenshots of the Agents row, the drawer, the session page header and an earlier failed attempt's divider are on PR #572. The headless browser blocks the app's live WebSocket as local-network access, so the film's header shows "Updating…" and a stale InvenTree status; nothing else is staged.

## PR-E

Plan (2026-12-11), with Mitch's two decisions: close the connection limits with runtime checks on the one runner role (no new login role), and move all parsing and redaction after settlement, in yielding slices (no worker thread). #533 is set to In progress. #532 and #534 are being fixed in their own PRs by another agent and are prerequisites for task 7.6.

A constraint that shaped the plan: a check needs a connection, and opening one is the very thing that can take the last slot. So every check borrows an idle connection from the worker's turn pool and never opens one; with none idle, raw output work waits.

PR-E plan review round 1 (GPT-6.2 Sol, at `f49bfb61`): six blocking findings.

- Three showed that runtime headroom checks can't meet their guarantee, whatever the patch:

  1. a check observes a spare slot but can't reserve it;
  2. a backend leaves `pg_stat_activity` before its slot is freed, and a sweep queued behind a cut store can dial a replacement before any check runs;
  3. node-postgres has no idle-only checkout.

  The loop wouldn't converge on these, so the design changed: Mitch chose a fixed budget opened once at startup, with raw output off for the process after any cut.

- VM capture and trailer reads still ran before settlement: the order is now fixed at each hop, and the coordinator waits on settlement.

- Writes to stderr on a file or terminal are synchronous in Node: the sink writes with asynchronous `fs.write`.

- The live tap kept bytes after the cutoff: it now stops at the cutoff.

PR-E plan review round 2 (at `bc1ec74a`): five blockers, in the same two classes as round 1.

- Connections that must reopen at full capacity, and a sweep that dials before the pool ends.
- Event-loop and ordering windows: one parse delaying another turn, a VM socket write that isn't a settlement barrier, and an uncancellable stderr write at shutdown.

The loop wasn't converging, because the guarantee "raw output never affects a turn" isn't reachable while capture shares the worker's process and database. Mitch chose a bounded bar (2026-12-11): stated, tested bounds (one-line work units, one connection opened at startup and never replaced, a bounded event sink), with the remaining windows recorded as accepted limits in `design.md`.

Round 2's Medium (the head is chosen by raw size while its budget counted redacted text) is now part of the plan: the head is chosen by raw size, with a boundary test in 7.1.

PR-E plan review round 3 (at `c0bdbd7b`, under the bounded bar): six findings, folded into the plan.

1. Startup counted pools that weren't open yet: every other connection now opens and is held first, counted after DBOS launch.
2. Ending a node-postgres pool doesn't fail checkouts already queued: raw output now uses one `pg.Client` behind its own queue.
3. A per-recorder unit cap isn't a worker-wide bound: one capture queue runs one unit per event-loop turn, and the trailer parse and the serialization are units with caps too.
4. Line-by-line stderr redaction would reopen a leak across a `Bearer` line break: stderr stays one 64 KiB unit, with a split-token test.
5. A blocked event write ties up a libuv thread that turn file I/O shares: now an accepted limit, with a process test that turn I/O still completes.
6. The delta specs contradicted the plan: amended (no record when raw output is off, units after settlement, storage and sweep stop when the connection is lost).

Out of scope: #428's self-overlapping known-secret scan (existing issue).

PR-E plan review round 4 (at `a8209497`): eight blockers, all wiring and test details under a design the reviewer now accepts:

1. the guest's early read of the tool worker's trailer;
2. DBOS's lazy pools;
3. a cut backend's slot;
4. stderr's 128 KiB redaction input;
5. the copy bound per completed line;
6. serialization caps;
7. per-turn capture admission;
8. a test-only cutoff for the #533 regression.

Mitch chose (2026-12-11) to fold them into tasks.md as requirements and start building, with code review rounds checking each against the code, rather than run a fifth plan round. Also reconciled: the older pool description in the design, section 7's outcome, and the delta spec's settlement wording.

Out of scope: #428's self-overlapping known-secret scan (existing issue).

PR-E task 7.1 (#533):

- **Live tap:** it only copies and counts. The head holds raw entries chosen by raw size, with a first line of any size kept and cut at close. Nothing is kept once the turn's capture cutoff has passed: lines are counted as omitted, stderr as refused. The session recorder gets the cutoff from the turn's sink when the adapter creates it.

- **`finalize`:** it learns the final token first, then walks the head in order. Head lines whose redacted text doesn't fit go to the tail, ahead of the ring, as already-walked entries. `liveWalkBytes`, the live `frameText` call and the head rescan are gone.

- **Units:** finalization yields through one worker-wide queue (`nextCaptureUnit`, one `setImmediate` turn at a time), so recorders finalizing at once take turns with each other and with other callbacks. A unit processes whole lines for up to 1 ms (`UNIT_MS`) before yielding, so it is bounded by 1 ms plus one line.
  - Departure: one line per unit made 4,000 small lines take 343 ms, close to the 500 ms capture wait. Batching within 1 ms brought that to 248 ms, which is mostly the walk itself.

- **Measured** on the dev machine (M-series, Node 24), as the longest gap between event-loop turns while a recorder finalizes:

  | Input                                         | Longest gap |
  | --------------------------------------------- | ----------- |
  | a stdout line near the 1 MiB step limit       | 15.0 ms     |
  | stderr at its 128 KiB input cap, Bearer-dense | 12.0 ms     |
  | 4,000 small lines                             | 2.2 ms      |

- **Tests:**

  - the old "exception partway" test relied on the tap reading the parsed frame; it now checks that the tap never reads the frame;
  - new: the cutoff stop (fails with the stop disabled), the head edge case (a large frame that becomes a short placeholder, then small lines), units taking turns across recorders, and `Bearer` tokens split across a stderr line and chunks and across the retained-tail cut;
  - new: the redactor has made no replacements before close, and a session recorder honours its cutoff.

  Departure: the adapter-level near-deadline regression is shown deterministically by these, not by a timing race in a real child.

PR-E tasks 7.2 and 7.3 (startup budget, one connection):

- **Inventory of the worker's connections:**

  - the turn pool (4), the writer pool (4, a different role), DBOS's system database pool (3) and its client's pool (1);
  - raw output's one connection.

  DBOS 5.4.0 accepts a caller-owned `systemDatabasePool` in both `DBOS.setConfig` and `DBOSClient.create`, and takes its LISTEN connection from that pool, so the worker now owns both DBOS pools.
- **Startup:** with retention on, every pool is kept open (no idle timeout) and opened in full (`prewarm`) before raw output's connection, and before `DBOS.launch()`, so recovery turns also capture.
  - The check (`rawOutputConnectionAvailable`) now reads the spare connections at the role (the limit must still allow five, and one must be spare), the database (`datconnlimit`) and the server (`max_connections` less the reserved slots and client backends).
  - With retention off nothing changes: pools keep their idle timeout and nothing is prewarmed.
- **The connection:** `RawOutputConnection` replaces the raw output pool. It is one `pg.Client`, labelled `bench-raw-output`, with its own queue of waiters.
  - A broken release, a socket error or the connection ending loses it: `raw_output_disabled` is logged once, every waiter fails with `RawOutputUnavailable`, and the writer and the sweep stop.
  - Nothing reopens it. A cut still sends one protocol cancel (a socket, no session).
- **Per-turn admission:** the runner creates a turn's sink only while the writer is running (`running()`, which has no side effect, unlike `accepts()`), decided before the driver starts.
- **Tests (`src/agents/raw-output-storage.connection.integration.test.ts`):**

  - role and database headroom: the database case uses a database of its own, so other fixture pools can't change its count;
  - an idle disconnect: a waiting checkout fails, raw output never reconnects, and the loss is reported once;
  - a store cut at its deadline: a sweep queued before the cut fails without dialing, and raw output never has more than one backend.

  The related PG files pass (57).
- **Departures:**
  - the server limit isn't lowered in a test, since `max_connections` needs a server restart; its arithmetic is the same query;
  - the worker's startup order is exercised by the process tests once 7.6 switches retention on;
  - found on the way: `t.after` hooks run in registration order, so a test holding a fixture client must release it in `finally`; otherwise `dispose` waits for it forever.

PR-E task 7.4 (VM ordering):

- **`trailerSource` is lazy:** it takes a function that starts the trailer read, which runs only when the sink is taken. A sink discarded first closes the socket unread.
  - On the host, the coordinator's sink is taken only after the runner's settlement commits, so no trailer is parsed or checked in the worker before the turn has settled.
  - In the guest, the tool worker's trailer is read only when the guest takes its own record.
- **Guest and tool worker:** each now sends its terminal frame before taking its record, and the guest discards the record if that send fails. The guest's take therefore comes after its final frame, so the tool worker's trailer is read only after the guest's own terminal send, as round 4 required.
- **Tests:**

  - an arrived trailer is unread until the sink is taken (fails with an eager read);
  - a discarded source closes its socket unread;
  - the tool worker takes its record only once its terminal write completes (fails with the old order).

  The shared-VM unit suite passes (23 in the raw output file; 185 across `shared-vm-*`), and so does the direct VM process test.
- **Departure:** the guest's order (send, then take) has no test of its own. It shares the lazy source with the tool worker's test, and the direct VM process test runs it.

PR-E task 7.5 (the event sink):

- **The sink:** `events.ts` holds raw output's events: the storage reports, `raw_output_queue_full`, `raw_output_dropped` and the worker's `raw_output_connection_unavailable`.
  - It writes them one at a time with asynchronous `fs.write` on fd 2, on libuv's thread pool, because `process.stderr.write` can be synchronous for a terminal or a file.
  - At most 64 wait. Later ones are counted and reported as `raw_output_events_dropped` once there's room.
  - The worker's shutdown drops what is still queued; a write in flight finishes on its own (an accepted limit).
  - The provisioning event in `processing/grants.ts` isn't a worker event and stays as it was.
- **Tests:** they read events through a writer swap (`useWriter`) that passes each line to the patched `process.stderr.write`. New unit tests cover the order, the bound and the dropped count, and dropping at close. A test with a write blocked on a FIFO nobody reads shows file I/O and the event loop still run. The raw output unit (165) and PG (44) suites pass.

PR-E pre-review impact check (at `3a5faa88`, tasks 7.1–7.5; 7.6 waits for #532 and #534):

- **Readers of the changed state.**
  - The recorder's raw head and cutoff: read only by `finalize` and the live tap.
  - The lazy trailer source: read only when its sink is taken or discarded.
  - `RawOutputConnection`: used by the writer, the sweep and `rawOutputRetentionAllowed`; the startup check runs on the turns' pool.
  - `running()`: read by the runner's per-turn admission only.
- **Sibling sites,** found with `grep -rn "\.take()\|trailerSource(\|\.discard()" intake-server/src` (outside `raw-output.ts`):

  - guest-turn 178, 272, 277 and 280: discard on abort, on a replayed turn, and on a failed send; take after the final frame;
  - worker-turn 69, 121, 124 and 127: discard on abort and on a pending reap; take after the terminal frame on both paths;
  - tool-client 39 and coordinator 1090: lazy sources;
  - session-runner 1372, 1515, 1702, 1719 and 1825: discard on shutdown, a pending reap, a settlement error and an unkept record; take after settlement.

  Every path ends in a take or a discard, so a lazy source never holds its socket.
- **What moved:**
  - the recorder's walk moved from the live tap to `finalize`;
  - the guest's and the worker's take moved after their terminal send;
  - the trailer read moved from hand-off to take;
  - the raw output check moved after every pool is open;
  - event writes moved off `process.stderr`.
- **Set and cleared:** the connection's `lost` is set once, by a loss or `close()`, and never cleared; the writer stops on loss; admission is read once per turn, before its driver.

PR-E code review round 1 (GPT-6.2 Sol, at `13c4fdc9`): seven findings. All but the remaining test gaps are fixed.

1. **P1:** retention could never start. The supervisor lock holds a client from the turns' pool, and `prewarm` waited for four more from that four-client pool. `prewarm` now counts clients already checked out toward its target.
2. **P1:** capture work outside the queue, and serialization before the size check.
   - The slicer's first call now waits for a unit.
   - Stderr's redaction, the trailer's parse and its check are each a unit of their own.
   - The writer takes a unit before each record's serialization.
   - The store counts the JSON-escaped size (`jsonStringBytes`, exact against `JSON.stringify` over seeded random text) before building anything.
   - node-postgres's own encode of the bound text is a unit listed in the design.
3. **P1:** dial deadlines. The worker's DBOS pools keep the SDK's 10 s connection timeout, and a raw output dial that times out has its socket destroyed.
4. **P2:** a lazy trailer source held its socket past the cutoff while settlement ran. It now arms a timer at the cutoff that closes the socket unread. New test.
5. **P2:** ring eviction used `Array.shift()`. The ring is now an indexed deque, compacted when its dead front passes its live part. New test: the array stays bounded with six times the ring's lines.
6. **P2:** the event sink held 65. The write in flight now counts toward the 64.
7. **P2:** the regressions don't exercise every boundary they claim.
   - **Still open:** a near-deadline adapter test, a held settlement commit with an early trailer, and telling a cancel apart from a refused login in the PG test.
   - **Fixed in the design:** the cut backend's slot is now an accepted limit.

Same classes as the plan rounds (startup budget, unit bounds, ownership while waiting); no new class.

PR-E code review round 2 (at `d7396924`): four findings, each an extension of a round-1 class, all fixed.

1. **P1:** the trailer's JSON parse and node-postgres's bind encoding still ran outside a unit. The rule: gate the expensive operation itself, not an earlier step.
   - `Frames` now has `readBytes` and `parseFrame`. The trailer reads the bytes, then parses and checks them each in a unit of its own.
   - The store takes a unit immediately before the insert that encodes the text.
2. **P1:** evicted ring buffers stayed referenced until compaction. The ring is now 4,096 fixed slots, and eviction clears its slot. The test counts the bytes still referenced after streaming lines near 1 MiB.
3. **P2:** once a trailer read started, a wait for a unit could outlast the cutoff or shutdown with the socket open. The socket now closes at the deadline or on abort, independent of the queue, and every unit rechecks both.
4. **P2:** the worker's own DBOS pools dropped the SDK's 60 s `idle_in_transaction_session_timeout`, even with retention off. The worker now supplies its own pools only with retention on, and then with that timeout and the 10 s dial bound.

Suites at the fix: unit 334, PG and process 60.

PR-E code review round 3 (at `8616edc5`): four findings, again in the same classes (startup budget, gating, ownership while waiting). Asked whether to stop, Mitch chose to keep looping (2026-12-11). All fixed:

1. **P1:** the startup check counted only sessions this role can see, since `pg_stat_activity` hides other roles' backend type. It now counts the database's and server's backends from `pg_stat_database.numbackends`. Test: another role's session in the room database leaves no room.
2. **P2:** assembling a trailer's bytes copied up to the frame limit outside a unit. `Frames.readBytes` now takes a pacing step that runs before each chunk is copied, and the trailer waits for a capture unit there, stopping once its wait has ended.
3. **P2:** a write the full nonblocking pipe refused (`EAGAIN`), or a partial one, was lost uncounted. The writer reports whether all of the line was written. A failed line counts as dropped, and a failed drop report gives its count back. Test added.
4. **P2:** on a writer close or connection loss, records already queued still finished their capture work. Each pending record now carries its sink's `discard`. Closing discards every queued record and the one in progress, and the writer rechecks after each unit wait. Test added.

Suites at the fix: unit 336, PG and process 60.

PR-E code review round 4 (at `154c8f4a`): four findings, in the same three classes, all fixed (Mitch: keep looping).

1. **P1:** a failed drop report retried itself at once, without end. After a refused write, the sink now writes again only when another event is queued; the count waits for a write that succeeds. Tests: two attempts at most with every write failing, and the report following once a write succeeds.
2. **P2:** turns recovered during `DBOS.launch()` could capture, since the writer existed before launch. Pools are still prewarmed before launch. Raw output's check, connection, writer and sweep now start after launch and the scheduler client, and the writer is set on the runner's dependencies only then.
3. **P2:** the trailer's frame header copy, and the record's final join, encoding and check, ran outside their own unit. The header read is paced too, and finalize takes a unit before joining stdout and before building the record.
4. **P2:** the tool worker took its record after a terminal send failed. It now sends exactly one terminal frame and takes the record only if that send succeeds, otherwise discarding it. A pending reap still sends no frame. Test added.

Also fixed: the connection test's queued checkout could reject before the test attached its check (an unhandled rejection), so it's now handled at creation.

Suites: unit 339, PG and process 60 (the connection file three times).

PR-E code review round 5 (at `b5111a80`): four findings, all fixed.

1. **P1:** the startup check ran after launch, when a pool might have lost a client or have a dial still in flight that it counted as held. Raw output's check and connection now come right after the pools are prewarmed and before `DBOS.launch()`, while nothing else uses the pools. Turns are admitted to capture (`deps.rawOutputWriter`) only after launch, so recovered turns still keep no record.
2. **P2:** round 4 made the sweep depend on the logging-safety check, so a refusal stopped expiry deletion. The sweep binds no text and runs again whenever the connection is open; only the writer needs the check.
3. **P2:** the frame reader copied each whole incoming chunk, which could include a trailer's bytes, before hand-off. It now keeps a view of the chunk and copies only the bytes each frame takes.
4. **P2:** a turn that rejects with `undefined` was reported as done. Success is now tracked by a flag of its own. Test added; it fails with the old check.

Suites: unit 340, PG and process 60.

PR-E code review round 6 (at `737d8a00`): three findings, all fixed.

1. **P1:** the provider-status listener began its connection checkout before prewarming, so its dial could be in flight while the budget was counted. It now starts only after raw output's connection is settled, and takes one of the pool's open connections.
2. **P2:** Node's stream async iterator joins buffered chunks into a new buffer before the frame reader sees them, so a terminal read could copy a buffered trailer. `Frames` now takes bytes with length-limited `socket.read(n)`, at most what the frame still needs, and waits for `readable` between reads. A terminal read leaves a buffered trailer in the socket. Test added; it fails with the old reader. The shared-VM suites (192) and the sessions process test pass on the new reader.
3. **P2:** the tail's bookkeeping (gathering the ring, counting omissions, reversing) ran thousands of entries without a slicer check. It now checks every 256 entries (`BOOKKEEPING_STRIDE`) and before the reverse.

Suites: unit 341; PG and process 106, including `sessions.test.ts`.

PR-E code review round 7 (at `361d3d19`): two findings, both fixed.

1. **P1, a regression from round 6's reader:** `Frames` removed its `error` listener between reads, which the old async iterator kept. A socket reset while the guest journals, relays a tool request or holds a lazy trailer could end the process with an uncaught `ECONNRESET`, even with retention off. The reader now keeps one `error` listener for the socket's whole life and the next read rejects with the error. Test added; it fails without the listener.
2. **P2:** an early pool that lost an idle client while a later pool warmed would leave a slot the check counts as spare. Raw output now checks that every budgeted pool still holds all its connections before the check and again after its dial, and closes its connection if one doesn't.

Suites: unit 342; PG and process 106.

PR-E code review round 8 (at `6d83e65b`): three findings and a low item, all fixed.

1. **P1:** a client that dropped while `prewarm` held it, with other dials still pending, raised an unhandled `error`, since pg-pool removes its idle listener at checkout. `prewarm` now watches each client from checkout to release, and a lost client fails the warmup, which leaves raw output off. Test with a stand-in pool.
2. **P2:** stderr's final leak scan used stdout's slicer, so it could run in the same turn as the whole-stderr redaction. It now has a slicer of its own, whose first check waits for a unit.
3. **P2:** the dropped count was reported only when the queue emptied, so a busy, healthy stderr could hold it back indefinitely. After a write that succeeded, a pending count goes ahead of the queue. After a failure it still waits, so round 4's retry loop stays closed. Tests updated and added.
4. **Low:** the pre-dial refusal when a pool is short now logs `raw_output_connection_unavailable`.

Suites: unit 344; PG and process 106.

PR-E code review round 9 (at `d3e0e0a1`): two findings, both fixed.

1. **P1:** a prewarm that failed partway left the earlier pools holding their connections, with no idle timeout, so DBOS could be starved of the connections it needs (for its LISTEN self-test) even though raw output stayed off. When raw output stays off for any reason, the worker now returns every budgeted pool to ordinary use (`relax`): its idle timeout is restored (5 s for the app pools, 10 s as the SDK's own) and its idle connections are closed, so the worker holds what it would have held with retention off. Test with a stand-in pool.
2. **P2:** after an overflow, drop reports could take every write while new events kept being dropped, starving events already queued. Two reports never go out in a row now. A test feeds one dropped event per write and checks queued events keep moving.

Suites: unit 346; PG and process 106.

PR-E code review round 10 (at `814db7ea`): one finding, fixed.

1. **P1:** `relax` released each idle client as broken but didn't wait for its socket to end. pg-pool drops it from its count at once, so startup could open new connections while PostgreSQL still counted the old ones. `relax` now waits for each client's `end` event, at most 2 s each, before releasing the next.
   - Tests: the stand-in pool's clients end after release, and `relax` must finish well inside the fallback wait. A real-PG test (`src/db/database.integration.test.ts`) fills a role's limit of four, relaxes the pool and logs in again at once; it passed three times.
   - Departure: on loopback that test also passes without the wait, since PostgreSQL frees the slot faster than a new login completes, so it checks the boundary but can't catch the race. The fix rests on waiting for `end`.

Suites: unit 346; PG and process 107.

PR-E code review round 11 (at `1c0c4dc4`): one finding, fixed.

1. **P1:** `relax` treated its 2 s timeout as a confirmed close, and a `prewarm` that failed partway released its other clients without waiting for them to end. One helper, `closeClient`, now does both closes: it releases the client as broken and waits for its `end`. Past 10 s it destroys the socket and goes on, which `design.md` now lists as an accepted limit.
   - Tests: the stand-in pools hold `end` until the test sends it. `relax` doesn't go on, or touch the next connection, until each has ended, and a failed warmup doesn't reject until its clients have ended. Both tests fail with the wait removed, unlike round 10's.

Suites: unit 346; PG and process 107.

PR-E code review round 12 (at `d16284ec2`): two findings, both fixed.

1. **P1:** `events.once(client, 'end')` rejected on an `error` first, which skipped the destroy fallback and stopped the drain. `closeConnection` now ignores errors while it waits, and ends its wait only on `end` or the 10 s deadline, then destroys the socket.
2. **P2:** `relax` checked clients out to close them, so a client that dropped in the meantime could make the checkout dial a new one. `relax` now closes only the clients in pg-pool's own idle list (`_idle`, removed with `_remove`, as `pool.end()` does), without checking any out.

Tests: the stand-in pool holds its `_idle` clients and fails any checkout. `relax` waits for each `end` and never calls `connect`, and an `error` during a close doesn't end the wait.

Suites: unit 347; PG and process 107.

PR-E code review round 13 (at `1bcb7654c`): two findings, both fixed.

1. **P2:** the startup headroom check borrows a prewarmed turn connection. When its query hit the 2 s deadline, `boundedClient` released that connection as broken without waiting for its end, so `relax` couldn't see it. `boundedClient` now takes `confirmClose`, and the startup check sets it: a broken connection is closed through `closeClient`, which waits for its end, up to the 10 s fallback. New test with a query that never answers; it fails with `confirmClose` off.
2. **P2:** whether to relax the pools was decided before the logging check. A connection lost during that check left every pool pinned for the worker's life. The pools are now relaxed after the check, whenever raw output's connection isn't available.

Suites: unit 348; PG and process 107.

PR-E code review round 14 (at `9b3f0b5a3`): two findings, both fixed.

1. **P2:** a cut startup check closed its borrowed turn connection and took the local socket's `end` as proof the server's slot was free; it isn't, while the cancel may not have landed. The check no longer gives up the connection.
   - With `confirmClose`, a statement cut at the deadline is cancelled and waited for, up to 10 s. A `ROLLBACK` then confirms the connection is usable, and it goes back to its pool healthy, so its slot never moves.
   - Only a connection whose socket failed, or one that doesn't recover in time, is closed, through `closeClient`.
   - Tests: a cut check returns its connection unbroken once the statement stops and the rollback completes; a socket error closes the connection and waits for its end.
2. **P2:** a raw output connection lost during `DBOS.launch()`, after the post-check decision, left the pools pinned. Losing the connection at any time now relaxes the pools. `relaxPools` runs once, so a loss before the handler is registered can't relax them twice.

Suites: unit 349; PG and process 107.

PR-E code review round 15 (at `7efe7a843`): one finding, fixed.

1. **P1, a regression from round 14:** relaxing the pools when raw output is lost mid-run took a snapshot of the idle clients and then closed each in turn. A turn could check out a later client while an earlier close was held open, and the drain would close it under the turn. `relax` now checks each client is still in the pool's idle list right before closing it, and skips one that has been checked out. Regression test: the first close is held while the second client is checked out, and only the first is removed. It fails without the check.

Suites: unit 350; PG and process 107.

PR-E code review round 16 (at `dc8f46f9b`): one finding, fixed.

1. **P1, a regression from round 14:** draining live pools when raw output was lost mid-run made an idle client unavailable before its backend freed its slot. A settlement could then dial a replacement and be refused at the five-connection role limit. The eager drain (`relaxPools`) now runs only at startup, before any turn uses the pools. A loss later restores each pool's idle timeout only, so clients close once they sit idle and none is taken from a turn that needs it.
   - Departure: the loss handler is in the worker's entrypoint, which has no unit tests. The behaviour rests on `relax` (tested) running only on the startup path, and on the handler only setting `idleTimeoutMillis`.

Suites: unit 350; PG and process 107.

PR-E code review round 17 (at `292a07684`): one finding, fixed.

1. **P2:** after a later loss, setting `idleTimeoutMillis` didn't expire clients already idle, since pg-pool arms a client's idle timer only on release. `restoreIdleExpiry` now sets the option and gives each client idle now the timer pg-pool would have given it: `_remove` with `_pulseQueue` when it fires while the client is still idle. A checkout clears it as it clears any idle timer, and nothing is closed at once.
   - Tests: a stand-in pool where the checked-out client is never removed and the idle one is, after the timeout; a real pg-pool on PostgreSQL whose three prewarmed idle clients close after a restored 50 ms expiry.

Suites: unit 351; PG and process 108.

PR-E code review round 18 (at `2501b3d5a`): one finding, fixed.

1. **P2:** a first stdout line over the head's 32 KiB budget was still admitted to the head, which held up to 1 MiB of raw bytes beyond its budget while the turn ran. The head now admits only lines that fit. A longer first line goes to the ring, whose 8 MiB budget counts it, and the tail keeps it whole if it fits in 224 KiB and cuts it if not. That still meets the spec ("the last 224 KiB of stdout in whole lines").
   - The record changes for such a turn: a 40 KiB first line is now kept whole rather than cut to 32 KiB. The old test asserted the cut and was replaced by two that check the live head stays empty and the record's bound; both fail with the old admission.

Suites: unit 352; PG and process 108.

PR-E code review round 19 (at `e4bb8e497`): one finding, fixed.

1. **P2:** `RawOutputConnection.open` returned a connection whose dial completed after its deadline but before the overdue timer ran. It now checks the deadline and the abort signal again once the dial completes; a late dial is destroyed and refused. Test: `pg.Client`'s `connect` is stubbed to stall past the deadline and then resolve, and the open must reject and end the client. It fails without the recheck.

Also: round 18's change to `design.md` hadn't applied (its anchor had moved); the design now says that a line not fitting the head, the first included, goes to the ring.

Suites: unit 353; PG and process 108.

PR-E code review round 20 (at `93d649b6a`): two findings, both fixed.

1. **P2:** the startup check's answer was accepted if it beat the timer callback, even past its deadline. `rawOutputConnectionAvailable` now finds no room when the answer comes after the deadline or the abort. The check is there rather than in `boundedClient`, which a first version changed: that would have turned a store or sweep finishing just after its deadline into a broken connection, ending raw output for the process. Test with a query that answers after the deadline; it fails without the check.
2. **P2:** `design.md`'s PR-E section still gave superseded rules. It now says:
   - a unit is 1 ms plus one line;
   - stderr's redaction input is up to 128 KiB;
   - all the unit kinds are listed;
   - the budget is counted before `DBOS.launch()`, with admission after;
   - the pools are returned at startup, and only the idle timeout is restored after a later loss.

Suites: unit 354; PG and process 108.

PR-E code review round 21 (at `bdbda4495`): three findings, all fixed.

1. **P2:** the pools' fullness was last checked after raw output's dial, before the logging probe. A pool that lost a client during the probe went unnoticed. The worker now checks again after the last startup probe. If a pool is short, it closes raw output's connection (logged as `raw_output_connection_unavailable`), and the pools are then relaxed before launch.
2. **P2:** `tailCandidates` copied the head's whole overflow before its first slicer check. The overflow now goes through the same 256-entry stride as the ring.
3. **P2:** the accepted limit on recovered turns contradicted the startup order. It now says a turn DBOS recovers during launch keeps no record even when raw output's connection is open, since turns are admitted only after launch.

Departure: the worker's startup sequence has no unit tests; finding 1 rests on `poolsFull` and the `close` path, which existing tests cover.

Suites: unit 354; PG and process 108.

PR-E code review round 22 (at `71f2fe57c`): two findings, both fixed.

1. **P2:** a pool could lose a client during the room probe and raw output would still dial. Fullness is now checked again right before the dial, besides before the probe and after the dial.
2. **P2:** `buildTail` reversed its kept lines and added the gap marker with `unshift` in one step, and finalize copied head and tail into one array for the leak check. The tail is now put in order into a new array with the same 256-entry stride, the marker first. `checked` takes several arrays and walks them in place, one line per slicer check.

Suites: unit 354; PG and process 108.

PR-E code review round 23 (at `02955f133`): two findings, both fixed.

1. **P2:** stderr's leak check split the whole retained text into lines in the redaction's unit, before its first slicer check. `checked` now also takes a text and finds its lines one at a time as it reaches them.
2. **P2:** the tail's omission pass checked the slicer only at indexes that were multiples of 256, so after a unit's last line it could count up to 255 entries more. It now checks on entry and then every 256 entries counted. The other stride loops already start their count at 0.

Suites: unit 354; PG and process 108.

PR-E code review round 24 (at `47c175022`): one finding, fixed.

1. **P2:** `for…of` advanced the line iterator, and so scanned the next stderr line, before `await slice()`. The first line was thus found in the redaction's unit. `checked` now waits for the slicer first and only then takes the next line. Regression test: with a slicer that refuses at once, the text is never scanned (`indexOf` is counted); it fails with the old order.

Suites: unit 355; PG and process 108.

PR-E code review round 25 (at `bb97b92fd`): one finding and one cleanup.

1. **P2, accepted as a limit, not changed:** `pg_stat_database.numbackends` counts parallel workers, which don't use login slots, so a parallel query at startup can make the check find no room when one is free. Telling them apart needs `backend_type` or `leader_pid` on other roles' rows. The runner role sees both as NULL there; checked on the PostgreSQL 17 test container with an unprivileged role. Seeing them would need `pg_monitor`, a provisioning change. The error only ever refuses: raw output stays off until restart, and logs why. `design.md` lists it under the accepted limits.
2. **P3:** the stale #533 TODO marker at `child-lifecycle.ts`'s `recordAccepted` effect is replaced by a comment saying the recorder only copies and counts there. #533 is closed by this PR (`Fixes #533`).

PR-E review loop: 26 code rounds; round 26 found nothing at `93f415ddd`. Plan change (Mitch, 2026-12-11): PR-E ships tasks 7.1–7.5 with retention still off, and a new PR-F switches retention on and syncs the specs (7.6–7.7) once #532 and #534 merge.

## Redaction fixes before retention: #534 and #532, from 2026-12-11

These two known issues block turning retention on (task 6.4.1). Each gets its own PR outside the change's PR sequence, `#534` first.

**Scope and bar (both PRs).** In scope: the class each issue belongs to, on every route the recorder serves (stdout frames, tool output and embedded JSON, stderr including its early-end cut). Blocking: a known value, reasoning text or credential reaching a record on a supported route, or a change that over-redacts ordinary output so much the record loses its use. Out of scope: #533 and the four retention-on limits (task 6.4.1 and PR-E), the record's shape, the reads, and `RAW_OUTPUT_RETENTION`. Findings outside the scope or bar are filed as known issues, not fixed in the loop.

### #534: Bearer padding behind more than one escape layer

The separator matcher knew one layer of JSON escaping, so padding quoted twice ended the span before an opaque token. The fix reads the reach and the padding in a view of the kept text with every JSON string escape undone, layer after layer, and maps each span back to the kept text. Kept text has no `\uXXXX` left (`decodedFully`), so each layer can only halve a backslash run, and the layers stop after the logarithm of the longest run. The backslashes left over after the last layer are dropped from the view (round 1).

- Departure: the 64-character reach is now counted in the unescaped view. A view character stands for one or more kept characters, so the span can only grow. The hand-written regression's three-layer case needed 70 units of padding instead of 30 to put the token past the reach.
- Work bound: the view adds up to log₂(longest backslash run) passes to a string that holds a `Bearer` word, which the work budget, charging one pass per redaction, does not count. Measured on inputs above the recorder's limits: a 256 Ki backslash run 34 ms (7 on `main`), 610 K characters of `Bearer` and escaped tabs 327 ms (220 on `main`).
- Tests: a hand-written regression with the issue's case (a JSON-quoted log string quoted again) and the same class at three layers, as a twice-escaped `\\u0009` and as twice-escaped colour codes; a seeded test (400 seeds) over word case, padding length, per-unit escape depth 0–4 written as short or `\uXXXX` escapes, colour codes, quoting of the whole line 0–3 times, and stderr or a stdout tool result. It checks no 10-character piece of the token and no `bearer` survives in any view of the record, and that the text after the token survives once the token is past the reach. Both fail with the fix reverted.
- Found while writing the seeded test: tool output whose colour codes leave more than eight brackets unclosed is kept only as its size (`jsonSpans`' restart limit). That is the walker's existing, safe refusal, so the seeded test skips its tail check there and counts the seeds that do check it.

Impact check for round 1. Readers of `bearerSpans` (`grep -rn "bearerSpans\|bearerEnd\|BEARER_SEPARATOR\|BEARER_REACH" src tests`): only `Redactor.spans`, which serves `redact` (stdout strings during the walk, embedded JSON strings, and stderr at close) and `cutStart` (stderr's early-end cut); both pass the `decodedFully` form, so both read the new spans. Sibling rules that read escaped whitespace: `cutStart`'s `BEARER_BEFORE` reads only raw whitespace, but a token cut after escaped padding sits inside a span `cutStart` moves back to; `patternRemains` and `leaks` look for the word and known values, not separators, so they are unchanged; the residue check's `readings` matches the last backslash before a whitespace letter, so it already reads any depth. Nothing moved in order; no state is stored.

\#534 review round 1 (GPT-6.2 Sol, at `82c28a3a`), three findings, all fixed:

1. High: a colour code written fully as `\uXXXX` escapes and quoted again (`\\u001b\\u005b0m`) still ended the span, since `decodedFully` undoes `\uXXXX` before the quoting around it and leaves a backslash before both the escape character and its bracket. The same class as #534, so the rule changed rather than the case: the view drops every backslash left after the last layer. A leftover backslash is either such a remnant or text, and dropping it can only join characters into a longer token, redacted whole. The separator no longer needs a backslash case. Regression added with the reviewer's input, on stdout and stderr; the seeded generator now escapes each character of a colour code on its own, and fails on `82c28a3a`.
2. Low: the seeded oracle could miss a 1–9 character token suffix and pass on a line the final check withheld. It now also checks that no token character follows a placeholder in any view, that the final check never withheld a line, and that each record shows the placeholder (or a cut marker on an early end) unless the walker kept the tool output as its size. Early-ending stderr is a third route.
3. Low: the cost comments understated the passes, and each word's view position was a binary search. The comment now counts the confirming pass, and a forward cursor finds the positions, so span finding is linear once the view is built.

Departure: dropping leftover backslashes shortens the view, so one hand-written case (twice-escaped `\u0009`) needed 70 units of padding instead of 20 to put its token past the reach.

Impact check for round 2. The view's readers are `bearerEnd` and the span mapping in `bearerSpans` only (`grep -rn "unescapedView\|withoutBackslashes" src`). Dropping a character from the view changes `starts`: a dropped backslash before the word's end is skipped by the cursor (which looks for the first view character starting at or after it), and one before a span's end lies before `starts[reached]`, so it is inside the span. `BEARER_SEPARATOR` is used only by `bearerEnd`. Timing unchanged: 256 Ki backslash run 33 ms, 610 K characters of escaped tabs 311 ms.

\#534 review round 2 (GPT-6.2 Sol, at `d663e4d9`): round 1's fixes confirmed; one new High finding. `ESC [ 6 n` written as `\uXXXX` escapes and quoted once more keeps as `\` ESC `\[` `\6` `\n`: the decoder leaves `\n`, which the view read as an escaped newline, so the sequence broke and the token stayed. Reached through `redact` and through `cutStart` then `redact`.

**The loop was not converging.** Rounds 1 and 2 found the same class, and round 1's fix had patched one case of it. The rule both broke: JSON quoting must not change whether formatting is recognised as padding. The kept form can't hold that rule, because `decodedFully` undoes `\uXXXX` without regard to the backslashes around it, so once it has run a quoted escape can't be told from text. So the design changed rather than the case:

- The `Bearer` padding is read from the text as written: `quotingUndone` undoes one layer of JSON quoting at a time as a parser does, `\uXXXX` included, with parity respected, until nothing changes (at most 32 layers; deeper, each span runs to the end). The word and the replaced span stay in the kept form; each span's end is mapped through the raw text to the first kept character at or after it. Round 1's dropping of leftover backslashes is gone: no remnant is left to drop.
- `decodedFully` is now one mapped implementation (`decodedWithStarts`), which also gives each kept character's raw start. A 200,000-input comparison against `main`'s implementation, including 4,308 inputs both refuse as too deep, found them byte-identical (a one-off probe, not kept: the old implementation no longer exists to pin against).
- `redact` takes raw text, as both stdout callers already passed. Stderr's early-end cut is found in the kept form, and redaction is given the raw text before it, which decodes to the kept text before it; a seeded test now pins that prefix property.
- The seeded test checks the rule rather than cases: each padding unit is quoted layer by layer by a serializer chosen at random (`JSON.stringify`; one writing control characters as `\u00XX`; innermost only, one writing every character as `\uXXXX`), and colour codes use the CSI grammar with any final byte except `\`, which as raw text pairs with the quoting after it and has no faithful reading; no real sequence ends in it. Three existing refusals keep text only as its size before redaction (unclosed brackets, and the decoder's four-layer limit, which tool output reports as "reasoning not separable"); the test accepts them but fails if more than a quarter of seeds end that way (75 of 400 do).
- Mutations, each caught: building the view from the kept text, not decoding `\uXXXX` in the view, and redacting the kept prefix after a cut.

Departure: `redact` now requires text as written, never a kept form. The two callers already complied except the stderr cut, which changed.

Impact check for round 3. Readers of the changed functions (`grep -rn "decodedFully\|decodedWithStarts\|startOf\|cutStart\|\.redact(\|unescapeJson" src tests`): `decodedFully` keeps its output, so the walker's names, residue readings, `collectStrings` and `leaksIn` are unchanged; `redact` is called by the walker's `redacted` (parsed strings, or tool text re-serialized with `JSON.stringify`, both as written) and by `stderrText`; `cutStart` only by `stderrText`; `unescapeJson` only by the property test's own decoder. `redactValues` reads known values only and never reached the bearer rule. Order in `stderrText`: decode, charge, cut, redact, as before; the cut now slices the raw text. Timing against `main`: 256 Ki backslash run 36 ms (9), 610 K characters of escaped tabs 274 ms (224), 256 Ki of `\uXXXX` escapes 22 ms (16) without `Bearer` and 33 ms (17) with it.

\#534 review round 3 (GPT-6.2 Sol, at `b0d8f0f9`): one High finding, a third case of the same class. A control sequence may end in `\`; the parser-order reading pairs that final byte with the token's first letter (`\t`), the sequence is left incomplete and the span ends at its escape character. The round-3 generator had excluded `\` as a final byte, wrongly: it is valid CSI grammar.

The design held, but its separator didn't follow from it. Undoing quoting can only take a sequence's final backslash, never a token character, since `\` is not one. So the padding scanner now counts an escape character with a control sequence cut short (or none) as formatting. I also tried reading the padding in every reading a parser could give (raw, and each further layer undone), keeping the farthest end. A 300,000-input comparison found its spans identical to the single reading with the new separator, and a mutation reading only the final layer was not caught, so the extra readings were dropped as redundant.

- Tests: the generator restores `\` as a final byte; a regression covers a `\`-final sequence before a `t`-initial token, raw and quoted once, on stdout, stderr and early stderr, each with a diagnostic tail. Both fail on `b0d8f0f9`'s module, which differs from this one only in the separator.

Impact check for round 4: only `BEARER_SEPARATOR` changed, and only `bearerEnd` reads it. A lone escape character or cut-short sequence now extends a span only past the 64-character reach and only after a `Bearer` word, so over-redaction is bounded to formatting that was already padding-like.

\#534 review round 4 (GPT-6.2 Sol, at `27173584`): one High finding, a fourth case of the same class, and it disproved round 3's reasoning. A `\`-final sequence followed by a token starting `u00e9` reads as `é`, which takes five token characters, not one; the span stopped at `é` and kept the rest of the token. Reading every quoting layer and keeping the farthest end fixes text quoted to one depth but not padding quoted to mixed depths (a probe showed every reading ending inside the token).

**Decision (Mitch, 2026-12-11):** four rounds on one rule, so the rule changed instead of the case. Of the options put to him (run to whitespace, every reading with the mixed-depth residue filed, withhold when unsure, keep and file), he chose **run to whitespace**: a span that ends anywhere but at whitespace or the end of the text runs on to the next whitespace. Undoing quoting changes only characters at a backslash and a token holds none, so the rest of a token never reads as whitespace, whatever reading cut it short.

Departure: the whitespace is read in the unquoted view, not the kept text as first proposed. The seeded test showed the kept form over-redacting: a tab quoted three times keeps as a literal `\\\\t`, so the span ate the tail after the token. In the view that tab is whitespace. Cost: punctuation glued to a token now goes with it (`token, tail` keeps `tail` but not the comma), only past the reach and only after a `Bearer` word.

- Tests: a regression for a `u00e9…` token after a `\`-final sequence, raw, quoted once and at mixed depth, on stdout, stderr and early stderr, with a diagnostic tail. The seeded generator now starts a third of its tokens with an escape-like lead (`u00e9`, `u0009`, `u005c`, `u0041`, `n`, `t`, `b`, `f`, `r`) and puts a `\`-final sequence right before the token a third of the time. Both fail on `27173584`'s module (seed 5).
- Timing: 256 Ki backslash run 19 ms, 610 K escaped tabs 179 ms, 480 K four-layer 130 ms, a 256 Ki word after `Bearer` 15 ms.

Impact check for round 5: only `bearerSpansIn` changed. The extension moves `reached` forward only, inside the branch that already reads past an earlier span, so the forward cursors and linear cost hold and a later word inside an extended span takes its end. `cutStart` uses the same spans, so stderr's early cut sees the longer span too and may hold back more of an unfinished line, which is the safe direction. No other reader of `BEARER_SEPARATOR`, `bearerEnd` or the spans.

\#534 review round 5 (GPT-6.2 Sol, at `30943fe7`): no retained token; the reviewer tried synthetic values against the whitespace rule on stdout, tool output, embedded JSON, stderr and early stderr. One Medium over-redaction: a `\`-final sequence followed by a digit-only token starting `u0031` reads the token as the sequence's parameters, so the span runs on through the next word. Judged below the bar (one word after a rare input; the rest of the line kept, nothing secret retained). In the unquoted view this is the same text as round 3's case, a cut-short sequence, whitespace, then a word, so redacting less there would bring that leak back. Filed as #599 (Medium), related to #534, with `TODO(#599)` at `BEARER_SEPARATOR`. The loop ends here. Round 5's brief was first refused by the reviewer's safety filter for asking it to "construct a token" that survives; it was reworded as a defensive check with synthetic values.

Open items from #534: #599.

### #532: Codex reasoning shapes

Merged #534 first, as [#601](https://github.com/MitchReyno/InvenTree-Importer/pull/601). #532 is on `fix/raw-output-codex-reasoning-shapes`, from `main` at `1d1c62b9`. Scope and bar as above.

The shapes come from the pinned CLI, `@openai/codex` 0.166.0 (`tooling/deployment/guest/package.json`, the only pin). `codex app-server generate-ts`, with and without `--experimental`, gives the app-server `reasoning` item with its `summary_text` and `reasoning_text` parts, the v2 thread item and the three reasoning notifications. The rollout shapes aren't in the app-server protocol, so they come from `openai/codex` at `rust-v0.166.0`: `EventMsg` in `codex-rs/protocol/src/protocol.rs` (`agent_reasoning`, `agent_reasoning_raw_content`, `reasoning_content_delta`, `reasoning_raw_content_delta`, all tagged by snake_case `type`), `TurnItem::Reasoning` in `items.rs` (tagged `Reasoning`, with `summary_text` and `raw_content`), and the rollout line's `timestamp`, `type` and `payload` in `codex-rs/history` (`RolloutLine`, `RolloutItemWire`). The pinned binary's own variant table names the same events. The host's newer CLI (0.174.0) generates the same app-server reasoning shapes.

The fix: `REASONING_FIELDS` is the one registry of reasoning types and their text fields, now holding every pinned shape, and `REASONING_RESIDUE` is built from its keys instead of a second hand-written list. Both walkers already classify through `reasoningKeys`, so the registry serves all three.

Departures and findings:

- `agent_reasoning_section_break` holds no text (`item_id`, `summary_index`), so it isn't registered.
- The fixture header cited Codex 0.173.0, which nothing in the repository pins; it now cites the pinned 0.166.0.
- The seeded test showed that reasoning JSON quoted inside a string often doesn't parse, so the residue check withholds the whole tool text as its size. That is how `main` already treats a quoted Claude `thinking` block, not a change here, and it never keeps reasoning. The test asserts separation only for whole, unquoted lines, and requires every one of them to keep the rest of its output.

Tests: a regression quoting every rollout shape in a Claude tool result, a Codex reply and Codex command output (no reasoning kept, the rest kept, nothing withheld), and one cutting each line inside its reasoning text (withheld as reasoning not separable). The seeded test (400 seeds) picks one of eleven pinned shapes, bare, as a rollout line or as a turn-item event, with property names spelled with escapes, cut a quarter of the time and quoted up to twice, through four routes; it prints the seed and input on failure. On `main`'s module all three fail; with the new registry but the old hand-written residue list, the cut-line regression fails.

Impact check for round 1. Readers of the changed state (`grep -rn "REASONING_FIELDS\|REASONING_RESIDUE\|reasoningKeys\|hasReasoningResidue" intake-server/src`): `reasoningKeys` in `FrameWalk.object` and `EmbeddedScrub.value`, both applying the registry's fields, so both gain the new shapes; `hasReasoningResidue` in `toolText` (whole text and uncovered remainder) and in `key`, where a property name holding a reasoning type refuses its frame, so a property name quoting one of the new types now refuses its frame too, the safe direction. No new type is a top-level Claude frame type or a Codex app-server item or notification type, so no frame the recorder recognizes is reclassified. Over-redaction: unrelated JSON whose `type` is one of the new names loses those fields, the accepted cost the design states for reasoning-shaped files.

\#532 review round 1 (GPT-6.2 Sol, at `a60ccc23`; it checked the event fields, turn item and rollout envelope against `rust-v0.166.0`):

- High: a rollout line with sorted keys (`jq -cS`), cut inside its reasoning text, kept the text: the cut came before `type`, so the residue check had nothing to match. Main has the same gap for Claude `thinking` (`signature`, `thinking`, `type` sort that way), so it's a class of its own, key order against cut lines, not a missing shape. **Decision (Mitch, 2026-12-11):** of withholding cut JSON on any registered reasoning field name, on reasoning-only names (leaving a sorted `agent_reasoning` cut in `text` open), or filing it, he chose the first. `cutBeforeType` scans each residue reading once, tracking open objects, and withholds text that ends inside an object that held a registered reasoning field (or a notification's `delta`) before any `type`. An object that closed printed its type, which `REASONING_RESIDUE` already reads.
- Low: the persisted `response_item` fixture held a `reasoning_text` part, but the pinned serializer (`models.rs`, `should_serialize_reasoning_content`) drops `content` holding one. The fixture and the seeded generator now use the `text` part; `reasoning_text` stays registered because the generated types allow it.

Tests: a regression cutting each rollout shape and a Claude `thinking` block, with keys sorted, at the end of its reasoning text; one showing cut JSON that read its type first, and whole sorted JSON, keep their text. The seeded generator sorts keys for a third of its lines. Mutations, each caught: the scanner disabled (the sorted regression and the seeded test fail), and a reasoning field flagged even after `type` (the keep-its-text regression fails). Timing on 200–265 K-character adversarial cut JSON: 3–21 ms.

Impact check for round 2. `cutBeforeType` runs wherever `hasReasoningResidue` does: `toolText` on the uncovered remainder (text no parse covered) and on whole text past `EMBEDDED_MAX_LEVELS`, and `key`, where a property name ending inside such an object now refuses its frame. Text a parse covered is never scanned, so whole JSON is unaffected; the full raw output suites (151, now 153) pass unchanged. The past-the-levels path reads the whole text, parsed JSON included, but only an object still open at the end counts, which a whole value never is.

\#532 review round 2 (GPT-6.2 Sol, at `d79cf9c2`):

- High: the order-aware scanner read the backslash-dropped readings, so a sorted line whose reasoning held an escaped `"}"` closed its object early there, and the reasoning after it was kept.
- High: a reasoning notification reordered with `params` first and cut just after `params` kept its `delta`: the inner object parsed on its own, without `method`, and left the unparsed remainder.
- Medium (over-withholding): complete output quoting malformed JSON could be withheld whole.
- Low: round 1's fixture change was wrong. `skip_serializing_if = "should_serialize_reasoning_content"` skips `content` when it holds *no* `reasoning_text` part, so the original fixture was right; it is restored, in the seeded generator too. I misread the predicate in round 1.

**The loop was not converging on this class**, cut JSON hiding its discriminator: two rounds in a row. The order-aware rule needed the true structure behind any number of quoting layers, the readings problem #534 took five rounds over. **Decision (Mitch, 2026-12-11):** of a simpler rule, patching the scanner, or filing the rest, he chose the simpler rule. `hasCutReasoningJson` withholds a string when the text as written or decoded leaves a JSON bracket open, and any reading uses a registered reasoning field name (or `delta`) as a key. It reads the whole string before any part is parsed, so a part that parses alone can't hide its parent. `cutBeforeType` is gone.

Departures: openness is read only in the text as written and as decoded, where an escaped quote stays escaped. Reading it in the backslash-dropped readings too withheld whole, unquoted JSON whose strings quote a brace (a mutation the seeded test catches). The cost goes slightly beyond the decision's wording: JSON quoted inside a string reads as open, so a complete quoted object with a `text`-like key keeps only its size too. A test pins this, and the PR names it.

Tests: regressions for the escaped `"}"` and the `params`-first cut, and for the costs (cut JSON with `text` is withheld even when typed first, quoted JSON with `text` is withheld, cut or quoted JSON without such a key is kept, whole sorted JSON is kept). The seeded generator adds the app-server reasoning notifications, reverses key order as well as sorting it, and puts quotes and braces in the reasoning text. Its whole-line check now asks that the text around the quote is kept, since one string may still keep only its size (a notification's method, #430). Mutations, each caught: the whole-text check disabled; openness read only in the dropped readings; openness read in every reading. The seeded test and the round 2 regressions fail on `d79cf9c2`'s module. Timing on 200–260 K-character inputs: 9–86 ms.

Impact check for round 3. `hasCutReasoningJson` runs in `toolText` on every string the walkers keep (each embedded string included, as `embeddedString` calls `toolText`), charged first, and in `key`, where it refuses the frame. `hasReasoningResidue` is unchanged from `a60ccc23`. A string that parses whole still has its brackets balanced in the escape-keeping readings, so it reaches the walkers as before; the full raw output suites pass (154).

\#532 review round 3 (GPT-6.2 Sol, at `528bed99`; Codex's filter refused the first brief, reworded as a defensive check with synthetic values):

- High: a cut line closed by a preview's `]` read as balanced, as the span search resets on a wrong closer. Fixed: `leavesBracketUnclosed` counts a bracket that does not close in order as open. A regression adds the case, and the seeded generator now cuts just after the reasoning string too and appends a stray closer; both fail with the old span search.
- Medium (over-withholding): a stray bracket anywhere plus a complete object with a `text`-like key withholds the whole string. Third round on the cut-JSON class, so I asked Mitch. **Decision (2026-12-11):** accept it as a cost of judging the string whole, pin it in a test, name it in design.md and the PR, and file a Low known issue after merge.
- Low: the two reasoning deltas were fixtured as rollout lines, but `rollout/src/policy.rs` at `rust-v0.166.0` never persists `ReasoningContentDelta` or `ReasoningRawContentDelta`. Fixed: they are bare `EventMsg` values in `codexEventDeltas`, and the seeded generator ties each shape to the envelopes its writer uses (a Claude thinking block is no longer wrapped as a rollout line).

Impact check for round 4: `leavesBracketUnclosed` is read only by `hasCutReasoningJson`; `bracketSpans` and `jsonSpans` are unchanged, so where embedded values are found is unchanged. Strictness only adds withheld strings, never kept ones. The fixture rename touched only the raw output tests. Raw output suites pass (154; the cost case is an assertion in an existing test).

\#532 review round 4 (GPT-6.2 Sol, at `fb5e5e78`, leaks only):

- High: sorted, cut reasoning that a preview closes, as in `{"payload":{"text":"…" …}}`, is balanced and invalid and holds no type, so it is kept. Fourth round on the cut-JSON class. The reviewer named the shared rule: punctuation doesn't prove a fragment kept its type.
- High: `jq -C` colour codes break parsing and the residue pattern, so even a complete reasoning line is kept. The gap predates this change.

**Decision (Mitch, 2026-12-11):** file both and merge. The choices were widening the rule to any reasoning key outside JSON that parsed whole plus stripping colour codes, fixing colour only, or filing both. Filed #664 (preview leak, Medium), #665 (colour codes, Medium) and #666 (round 3's stray-bracket cost, Low), each related to #532, with `TODO(#n)` at their sites.

Open items: #664, #665 and #666.

## PR-F

Started 2026-12-11, once #532 (#670) and #534 (#601) merged. `RAW_OUTPUT_RETENTION` is now `true`, and the change's deltas are synced into the main specs.

- Delta check against PR-E's bounds and accepted limits: the deltas already state capture in bounded units after settlement, one raw output connection opened at startup when there is room, storage and the sweep stopping until restart once it is lost, and records that may be lost when the writer is full, behind a lock or shutting down. "A turn recovered during launch keeps no record" is covered by "decided once, before its CLI starts" with "raw output is off for the worker", as the writer is set only after launch. No delta changed.
- Sync: all six capabilities, with every main-spec scenario kept. `pnpm openspec:overlap --change bi-029-capture-agent-raw-output` reports no conflicts, before and after the sync. Its warnings name other active changes that touch the same capabilities but not the same requirements, so sync order doesn't change the result.
- Open items carried into retention: #664 and #665 (reasoning text that reaches a record on two narrow routes) and #666 (over-withholding), filed when #532 merged by Mitch's decision. With retention on, the two leaks now reach stored records, which only operators can read, for 14 days.

PR-F review round 1 (GPT-6.2 Sol, at `563354112`): three findings, all fixed.

1. P2: the deployment guide still said this build opens no raw output connection. It now gives the rollout for the build that keeps raw output: the role limit of five, and what `raw_output_connection_unavailable` and `raw_output_logging_unsafe` mean.
2. P2: the storage requirement left out the startup logging check, which leaves the sweep running and storage off (`session-worker-main.ts`). The requirement now says so, with a scenario.
3. P3: "capture work SHALL run after settlement" held only on the host. The capture requirement now separates the live copy-and-count from finalization, which runs after settlement on the host and after the terminal frame on a VM.

Impact check: the delta and the main spec got the same text. Search `git grep "after settlement\|after the turn's settlement commits"` over docs, ARCHITECTURE files and main specs found two more claims in `agents/ARCHITECTURE.md`, both fixed the same way. No code changed.

PR-F review round 2 (GPT-6.2 Sol, at `f0b3008c4`): one P2 and three P3, all fixed.

1. P2: the rollout refreshed only the coordinator's grants; the API role needs its read grant too, or the dialog can't open. The guide now names both roles.
2. P3: "still sweeps" held only while the raw output connection stays open (a timed-out check can lose it). The guide, the requirement and its scenario now say so.
3. P3: the debug-off exception in debug-mode and ui-design-system named failed sessions; Raw output is offered on failed attempts, earlier ones included. Both now say attempts.
4. P3: "deleted by a sweep 14 days after capture" merged the read cutoff and deletion. The requirement now states each.

Impact check: delta and main specs got the same text (`openspec validate --specs` passes). Search for other "failed session" raw output wording: `git grep -n "failed session" openspec/specs/{debug-mode,ui-design-system,agents-overview}` — the remaining matches are scenarios about a failed session's current attempt, which stay true. No code changed.

PR-F review round 3 (GPT-6.2 Sol, at `ffadfa3ba`): three P3 and one non-blocking item, all fixed.

1. The guide said the dialog fails to open without the API grant; it opens and says raw output is unavailable right now.
2. `docs/agent-sessions.md` and the guide said records are kept 14 days; reads hide them at 14 days and the hourly sweep deletes them later.
3. The capture requirement promised whole lines; a first or last line longer than its part is kept cut, with a marker (`buildHead`, `buildTail`).
4. Non-blocking: the delivery checklist in `tasks.md` still had PR-E turning retention on. It now lists PR-E and PR-F apart, and task 7.6 and the overlap check are ticked.

Rounds 2 and 3 both found wording that said more or less than the code does. The shared rule: each sentence PR-F adds states only what the code does, conditions included. Audit against it of every sentence PR-F adds (the constant's comment, `agents/ARCHITECTURE.md`, `docs/agent-sessions.md`, the guide, the spec additions): two more fixed. The constant's comment named only a lack of room, though a failed logging check also stops storage. The guide implied the two limits were the whole logging check, which also refuses `auto_explain`, pgAudit and non-UTF-8 encodings.

Decision (Mitch, 2026-12-11, during PR-F's review): raw output records will keep the provider's readable reasoning, still through secret, known-value and base64 redaction, with encrypted reasoning kept only as a size marker. The rule against keeping reasoning was carried over from the agent-led intake plan's default ("private reasoning stay unretained, as today") with no reason of its own, and reasoning is often what explains a turn when debugging. A follow-up change after PR-F makes the switch and settles the stdout budgets, so that reasoning can't crowd the failure out of the tail. It supersedes #664 and #665, and likely #666, #429 and #430.

PR-F review round 4 (GPT-6.2 Sol, at `16030cb76`): two P3 and one non-blocking item, all fixed.

1. The capture requirement promised that an oversized first line is kept cut. The head takes lines by raw size, so an opening line too big for it goes to the tail ring and can be left out with the gap (`keep`, `buildTail`). The requirement now says how the two parts are chosen.
2. "A capture failure SHALL only mark the record incomplete" held only for the live tap. A finalization that fails or misses its wait leaves no record (`take`). The requirement now says both.
3. Non-blocking: section 7's delivery lines in `tasks.md` still gave PR-E the switch and the sync.

Rounds 2 to 4 were all wording; each round found fewer and smaller cases (4, 3, 2). The follow-up change above rewrites the capture requirement's budget sentence anyway.

PR-F review round 5 (GPT-6.2 Sol, at `4a3aa6ef6`): one P3 and two Low.

1. P3, fixed: the credentials requirement named host API keys only; a direct VM guest on an API key keeps text too (`rawOutputRoute`, `keepsText` in the trailer). The requirement now says any API key from the CLI's environment, on the host or a direct VM guest.
2. Low, fixed: the "Capture fails" scenario said the record keeps what was captured before the error. After a tap exception the recorder detaches, and stdout lines captured before it are kept only as size markers (`closeEntryText`). The scenario now says so.
3. Low, filed as #685 (Medium by the register's definitions, as it needs a rare combination of events): concurrent stores from several workers sharing a database can pass the row cap. Marked `TODO(#685)` at the insert.

Impact check: the delta and the main spec got the same text, and `openspec validate --specs` passes. The TODO is a comment only.

PR-F review round 6 (GPT-6.2 Sol, at `8625195f0`): one P3, fixed. The guide and `docs/agent-sessions.md` didn't say that a worker which loses its raw output connection while running stops sweeping until it restarts, so expired rows stay in the database though reads hide them. Both now say so, and the guide tells operators to restart the session worker after `raw_output_disabled`.

PR-F review round 7 (GPT-6.2 Sol, at `3c733f4bf`): one P3, fixed, and one filed.

1. P3, fixed: the guide said the worker opens one connection more than before, which is its maximum but not what it holds. With retention on it holds every pool full from startup: the coordinator role's four plus raw output's one, the writer's four when configured, and the scheduler's four (thirteen, or nine without the writer). The guide now gives those counts and says the startup check doesn't reserve room for the API.
2. Filed as #688 (Medium): a backup's `SHARE` lock on every table makes a store or sweep that overlaps it fail its lock wait. Store and sweep failures release the connection as broken, so raw output stops until restart. Turns are unaffected, and the guide already says to restart after `raw_output_disabled`. Fixed since; see the last section.

PR-F review round 8 (GPT-6.2 Sol, at `ee8bef21f`): two P3, fixed, and one filed.

1. P3: round 4's rewording put an opening line too long for the head among the lines left out, but it goes to the tail and is kept whole when it fits there (the 40 KiB opening-frame regression in `raw-output.test.ts`). The requirement now says a line that doesn't fit the head is offered to the tail. A repeat of round 4's case: I described the head without reading `keep` through to `buildTail`.
2. P3: the guide sized only `max_connections`. The startup check also counts the database's `CONNECTION LIMIT`, and the server's reserved slots. The guide now names both limits.
3. Filed as #690 (High by the register's definitions, though visual only): a failed session's page shows two Raw output buttons in debug mode, a PR-D defect. Fixed in #1302.

PR-F review round 9 (GPT-6.2 Sol, at `a08188c59`): one P3 and one Low, fixed.

1. P3: the stdout sentence said a newest line over 224 KiB is kept cut, but a line over the step limit (a 1.7 MB image echo) is kept only as a size marker. This was the third finding on that sentence (rounds 4, 8, 9), each from describing how lines are chosen. The shared rule: the requirement should state the bounds and the markers, which hold on every path, and leave the mechanism to `design.md`. It now says "at most 32 KiB of stdout's opening lines and 224 KiB of its newest, with a marker wherever a line is left out, cut or kept only as its size". The scenarios keep the specific cases.
2. Low: task 1's note on `RAW_OUTPUT_RETENTION` still gave the switch to PR-E.

PR-F review round 10 (GPT-6.2 Sol, at `e0984277b`): one P3, fixed. The redaction scenarios didn't say they apply only on routes that keep text; a Codex subscription turn keeps totals only. The redaction requirement now says so once, and the Codex reasoning scenario names an API-key turn. Task 7.7's Codex check reads text only on an API-key route.

PR-F review round 11 (GPT-6.2 Sol, at `d8205a767`): one P3 and one Low, fixed. The same class as round 10: the capture scenarios asserted markers without restricting them to routes that keep text, and two said the record "ends with" a marker, where a later discard marker can follow. The capture requirement now says text and markers appear only on routes that keep text, and those scenarios say the record "holds" the marker. Task 7.7 now checks a Codex subscription row as withheld instead of searching text it doesn't have. Class search: every other scenario asserting text (a failed VM tool turn, provider message text, raw output out of logs) is on a Claude subscription or API-key route, so the class is closed.

PR-F review round 12 (GPT-6.2 Sol, at `170e849ab`): one P3, fixed, and one filed.

1. P3: the capture requirement promised a marker for every refusal; refused stderr is counted only (`stderrChunk`). It now says so.
2. Filed as #701 (High): the dialog's pane says "Nothing was printed" for a withheld turn that printed output, a PR-D defect. Fixed in #1302.

Rounds 5 to 12 have each found one or two new places where the synced spec's capture and redaction text (written and reviewed in PR-A to PR-E, synced here) says slightly more or less than the recorder does. Each is a P3 with no runtime effect. Raised with Mitch whether to stop the loop here.

Decision (Mitch, 2026-12-11): stop PR-F's review loop after round 12 and ship. Every blocking finding since round 5 was a P3 mismatch in the capture and redaction text written in PR-A to PR-E, never a runtime problem. The follow-up change that keeps reasoning rewrites those requirements, and starts with a full audit of them against the recorder.

## Requirements superseded by bi-058-keep-agent-reasoning-in-raw-output (2026-12-12)

`bi-058-keep-agent-reasoning-in-raw-output` modified four of this change's synced requirements ("Raw provider output is captured per turn", "Raw output is redacted where the CLI runs", "Provider credentials never enter raw output", "VM turns carry their raw output") and synced them when it archived. This change's delta now carries the same text, so the overlap check still reads it as already applied and its archive changes nothing in the main spec.

## A failed statement no longer loses the connection (2026-12-23, #688)

The storage requirement and design here said a store or sweep that fails or is cut loses the raw output connection until the worker restarts. A backup's lock reached that in normal use, so the connection is now rolled back and kept while it still answers. The main spec, this change's delta and the design's rule on losing the client were amended together.

Left open: #1264 (Low), the startup logging check can accept an answer handled after its deadline. Marked at the check.

Review rounds 3 to 6 of that change also found older statements in the design's trailer and storage sections that the code had since outgrown. They are corrected against the code.

## The final Claude token read is removed (2026-12-24, #720)

Mitch approved removing the second read of the Claude token at finalization. The turn keeper mounts only the turn's own token version, and a version never changes, so the read could return only the value the CLI's environment had already given the recorder.

The credentials requirement, its scenarios, the design and the proposal now say that the token the turn started with is redacted by value and one saved during the turn by the `sk-ant-` pattern. The scenario for a store that can't be read at the end is gone. Tasks 1.2, 2.2 and 4 still describe the read as it was built.

Limit: a part of a saved token printed without its `sk-ant-` prefix matches no pattern. The read never covered that either.

**Pre-review impact check.** Readers of the removed names (`claudeTokenDirectory`, `readStore`, `storeReadMs`, `knownForms`, `redactValues` and the reader module) were searched by name and none are left. `nativeTurn` is the only place that sets `guestClaudeToken`, and both launches mount one version. Removing the environment registration, then the patterns, made the new tests fail each time. An unregistered token was tried in each printed form, cut early at each length, across both cuts and in seeded turns, and none was kept.

**Round 1** (Claude Opus 5.6, 5b6c005e) found no path where the read could return another token. Fixed after it:

- The two tool-launch capture tests did not ask the fake CLI to list its built-in tools, so the turn would have been refused before any redaction.
- `diagnostics.md` still described the final read.
- The archived bi-058 change still held the issue's TODO markers in its text, which the closing check counts as open.
- This section had no pre-review check.

## Task 7.7: live turns on the merged build (2027-01-01)

Run with Mitch's go-ahead through `pnpm dev` on `bench-agent-m1-local`, with the runner image refreshed from `main`. Each record was read through the API and in the Raw output dialog.

| Turn     | Provider and model                                   | Record                                                                |
| -------- | ---------------------------------------------------- | --------------------------------------------------------------------- |
| Finished | Codex subscription, `gpt-6.2-sol`                    | Withheld (`credentials_unestablished`): 234,294 bytes read, none kept |
| Failed   | Codex subscription, a model name that doesn't exist  | Withheld in the same way: 186,806 bytes read, none kept               |
| Finished | Claude subscription, `claude-haiku-5-5`              | 77,099 of 218,864 bytes kept                                          |
| Failed   | Claude subscription, a model name that doesn't exist | 6,021 of 11,089 bytes of stdout kept                                  |

- **Capability search:** the two Claude records hold no token-shaped text. Every 64-character hex value, the capability's shape, sits in a `sha256` or `text_sha256` field. The real capability wasn't compared, because nothing outside the guest holds it. The controlled run below compares it.
- **Failed Claude turn:** the failure panel shows `model_not_found` and HTTP 404. Claude's sentence about the model is only in the raw output.
- **"Provider message text in raw output":**
  - A controlled Claude subscription turn on the VM failed with `rate_limit` and a message holding the capability and the token. The stored record keeps "quota canary-7f3a exceeded for token" with both values replaced by named placeholders. The diagnostics hold `rate_limit` and 429, and not the message.
  - That turn's stored record and diagnostics were then shown in the running app, in debug mode. Show details gives `rate_limit`, `error_during_execution` and HTTP 429, and not the message. Raw output shows the error frame with both placeholders.
  - The controlled run has a database of its own, so the browser was given its record in place of the real failed turn's. The app's own reads of a stored record were exercised by the four turns above.
- **Departure, acceptance:** the task asked for that scenario end to end. It was verified in two halves joined by one record: the VM turn up to the stored row, then the app's display of it. The app's API never read that row from its own database.
- **Departure:** the controlled provider had no rate-limited mode, so this run added one, and a case for it, in a temporary checkout. Neither was merged. The shipped `raw-output` smoke mode's two cases passed in the same run.
- **Found:** the dialog counts image placeholders as replaced credentials (#1783).

**Archive review round 1** (GPT-6.2 Sol, `90e71657e`): two blocking and one Low, all introduced here and fixed. The scenario had been checked on two different turns, so the rate-limited record was then shown in the app as above. The delivery checklist overstated the reviews of PR-A and PR-F. The list below left out open issues. The fixes change plan text only.

**Archive review round 2** (GPT-6.2 Sol, `ad1628e36`): two blocking, both about checked lines claiming more than happened, and fixed as it suggested. The PR-A, PR-F and 7.7 lines now state the real outcome, and the split check is recorded as a departure. Wording only, so there is no third round.

## Open items at archive

Introduced by this change, each a known issue:

- [#1783](https://github.com/MitchReyno/InvenTree-Importer/issues/1783), Medium: Raw output says credentials were replaced when only images were.
- [#1789](https://github.com/MitchReyno/InvenTree-Importer/issues/1789), Low: the raw output table is still tagged `@planned` for reads that shipped without it.
- [#428](https://github.com/MitchReyno/InvenTree-Importer/issues/428): the known-value search recompares a self-overlapping value.
- [#536](https://github.com/MitchReyno/InvenTree-Importer/issues/536): the store's seeded test models the next claim as a bare `turn_count` update.
- [#537](https://github.com/MitchReyno/InvenTree-Importer/issues/537): no process test shows a worker with retention off running no raw output work.
- [#685](https://github.com/MitchReyno/InvenTree-Importer/issues/685): concurrent stores from several workers can pass the row cap.
- [#599](https://github.com/MitchReyno/InvenTree-Importer/issues/599): a control sequence before an escape-like token can redact the word after it.
- [#1264](https://github.com/MitchReyno/InvenTree-Importer/issues/1264): the startup logging check can accept an answer that arrives after its deadline.

The design's accepted limits stand: redaction is best effort for values the app didn't issue, and Codex VM subscription turns keep no text.
