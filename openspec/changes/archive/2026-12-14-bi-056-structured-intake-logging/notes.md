# Notes

## 2026-12-11T11:55+11:00 — Review scope and bar

**Scope.** The plan for intake-server logging:

- the record envelope, levels and lifecycle bypass;
- the catalogue allowlist;
- error summaries (trusted values only);
- source frames;
- web API request IDs and records, including upgrades, aborts and drain;
- `request_failed` under the response's `correlation_id`;
- the session tool server's failure boundary;
- kept causes and the catch audit;
- unchanged interface lines (ready markers, `bench-turn-claimed`, command results);
- the dev launcher's renderer and saved logs.

**Non-goals.** Log shipping or tracing; `AsyncLocalStorage` context; showing `correlation_id` in the UI; DBOS's own output; the media stop report's specified fields; provider raw output (`bi-029-capture-agent-raw-output`); agent turn failure classification (`bi-032-name-agent-failure-causes`).

**Blocking bar.** A plan defect that, implemented as written, would:

- contradict an existing spec or the code;
- rest on a false claim about the code, tests, Fastify 5.12.7 or pino 10.4.0;
- let a secret or token reach a log or a served file;
- break an interface line without saying so;
- leave work without an owning task, or split a task across PRs;
- or state a scenario that cannot be verified as written.

**Adversarial pass before round 1** (at 989f225ac):

- Can pino's `err` serializer be reached through Fastify? Thought covered by a `logMethod` hook. Round 1 showed it wasn't (finding 3).
- `request_failed` written twice? No: one completion and one failure record.
- Route patterns carrying IDs? No: they are fixed strings.
- Refused WebSocket upgrades? Recorded.
- Ready markers routed through the logger by mistake? Covered by `writeMarker`.
- Sync writes blocking the guest's stderr pipe? Recorded as a risk.
- Retention racing a second launcher? A one-hour age guard was added. Round 1 showed it was insufficient (finding 8).

## 2026-12-11T12:00+11:00 — Review round 1 (GPT-6.2 Sol, at 989f225ac plus the retention edit)

One Critical and seven Important findings. All held against the code; none was rejected.

| #            | Finding                                                                                                                                                                                                                                  | Decision                                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 (Critical) | Saved logs under `.temp/dev-logs/` sit inside the checkout, which the Vite dev server can serve. `frontend/vite.config.ts` has no `.temp` entry in its `fs.deny` list. The media stop report's messages and stacks would be saved there. | Logs move to `<state>/dev-logs/` (the existing dev state directory, outside the checkout), owner-only. Saving is refused for a directory inside the repository.                                                                                                 |
| 2            | Code-shaped messages, `error.name` and regex-matched codes can carry a credential, because the credential contract accepts printable ASCII.                                                                                              | Summaries take `type` only from registered or built-in classes, and `code` only from the registered `CODES` list or Node's and `pg`'s own error shapes. Frames must name existing files. Sentinel tests cover allowed fields, a forged frame and nested causes. |
| 3            | pino's `child()` ignores `hooks`, and Fastify wraps `loggerInstance` with its own serializers.                                                                                                                                           | A non-pino `fastifyLogger` adapter implements Fastify's seven methods and drops messages and objects. A proof-of-fit test uses a real Fastify instance.                                                                                                         |
| 4            | The tool server hijacks its replies, so `setErrorHandler` never sees a capability-lookup rejection.                                                                                                                                      | A separate requirement and design section: its own `try`/`catch`, `tool_request_failed`, and a 500 when nothing has been sent.                                                                                                                                  |
| 5            | `requestCompleted` misses accepted upgrades, abandoned requests and Fastify's drain-time 503.                                                                                                                                            | Explicit lifecycle points: an `onRequestAbort` hook, a 101 record on the accepted live upgrade, and the drain 503 deliberately unrecorded. Each is a spec scenario.                                                                                             |
| 6            | The catch audit missed language `catch` blocks and event listeners (`header/binding.ts:75–90`, `live/routes.ts:156–161`), and web-area sites had no owning PR.                                                                           | The audit covers all four kinds, with four classes (absorbed, propagated, refusal, cleanup). Ownership is by directory, with a table in the design; task 3 owns the web directories.                                                                            |
| 7            | The level filter could suppress `web_draining`.                                                                                                                                                                                          | Lifecycle events are `always` and bypass the filter, with a test at `INTAKE_LOG_LEVEL=error`.                                                                                                                                                                   |
| 8            | Directory mtime does not show a run is still alive, and the spec named `session-worker.log` where the launcher uses `agents`.                                                                                                            | Each run gets a random suffix and an `owner` file (PID and start time). Retention keeps runs with a live owner. The scenario uses `agents.log`.                                                                                                                 |

### Impact check of the round 1 fixes

- **Registered codes.** Readers: the summary, the catalogue's `code` kind, the tool server's `session_tool_failed`, and a new test tying the startup allowlists to `CODES`. Sibling sites that let a message through as a code were found by `rg -n "\^\[a-z_\]" intake-server/src`:
  - `dev/retained-grants.ts:40`, `dev/setup.ts:210` and `operations/retained-apply-main.ts:23`: added to task 4, with codes registered so command output is unchanged.
  - `agents/tools/server.ts:288`: in task 5.
  - `agents/provider-status-channel.ts:424`: validates channel names, not error codes, so it does not apply.
- **The adapter.** `rg -n "request\.log|req\.log|reply\.log|\.log\.(info|warn|error|debug)" intake-server/src` finds no app code calling Fastify's logger, so only Fastify's own calls reach the adapter.
- **Saved logs moved.** `tooling/dev.cjs:204–208` resolves the state directory before any child launches, so the writer has its root in time. The state directory already holds private dev state, so permissions match its use.
- **Lifecycle points.** `onRequestAbort` exists in Fastify 5.12.7 (`lib/hooks.js:21`). The accepted-upgrade record sits in the live route's own handler, which already owns that socket.

## 2026-12-11T12:40+11:00 — Review round 2 (GPT-6.2 Sol, at 6f4c29df6)

One Critical and six Important findings. All held against the code.

| #            | Finding                                                                                                                                                                                                                                                                     | Decision                                                                                                                                                        |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 (Critical) | Summaries still trusted shapes: system-error fields, `FST_ERR_*` codes, and file existence as proof a frame is safe.                                                                                                                                                        | Rule 1 (below).                                                                                                                                                 |
| 2            | The MCP Node adapter hands requests to Hono's listener with no error handler (`@modelcontextprotocol/node` `dist/index.mjs:237–244`). Hono answers 500 or prints the raw error itself (`@hono/node-server` `dist/index.mjs:876–889, 993`), so the outer catch sees neither. | The Rule 2 recorder records every tool request's status. The boundary covers only what precedes the transport. Hono's raw print is pre-existing, filed as #631. |
| 3            | `onRequestAbort` misses a fully received request whose client closes mid-handler. Fastify's `serviceUnavailable` logs during drain.                                                                                                                                         | Rule 2 (below).                                                                                                                                                 |
| 4            | A pre-existing or symlinked log root is not shown to be private. The media stop report's message and stack exception was only in the design.                                                                                                                                | Rule 3 (below); the exception is now a spec requirement.                                                                                                        |
| 5            | Removing the owner file on clean exit defeats retention for quick runs.                                                                                                                                                                                                     | Rule 3: the owner record is kept with `ended_at`.                                                                                                               |
| 6            | No task forwards `INTAKE_LOG_LEVEL` through `pnpm dev`'s restricted environment (`tooling/dev/environment.cjs`, `stack.cjs:93–96`).                                                                                                                                         | Task 3 adds it to the launcher allowlist, with a test.                                                                                                          |
| 7            | PR-C changes the deployed guest bundle (`scripts/build-guest.cjs`, linked source maps) without a bundle or runner gate.                                                                                                                                                     | Task 5.4 and PR-C's gate: the bundle build, a bundled-guest relay check, and deployed-runner qualification or an explicit unverified note.                      |

### Not converging: three classes, now rules

Rounds 1 and 2 found new cases in the same three classes. Following the review standards, each is now one rule in the design ([Plan-wide rules](design.md#plan-wide-rules)), and each has a direct test instead of a case list:

- **Rule 1, trusted values.** Round 1 #2 and round 2 #1. Every string in a summary is a member of a set fixed in advance (codes, types, SQLSTATEs, system calls, source files, packages). Nothing is accepted for its shape. Tested by a seeded generator.
- **Rule 2, one recorder per request.** Round 1 #5 and round 2 #3. One once-only recorder per request, fed by every ending, with Fastify's own request lines silenced. Tested by a seeded real-socket sequence test.
- **Rule 3, verified private root.** Round 1 #1 and #8, round 2 #4 and #5. No file effect before the root is verified non-symlink, owned, `0700` and outside the repository. Finished runs are decided by a kept owner record.

### Package decision changed

Round 1's finding 3 meant Fastify must go through our own adapter, which removed pino's main advantage. Round 2's finding 7 added the cost of bundling pino into the VM guest. The proposal and design now recommend an in-house writer behind the same facade. pino stays a drop-in engine if throughput ever matters.

### Impact check of the round 2 fixes

- **Rule 1 sets.**
  - `SOURCE_FILES` and `PACKAGES` are read from the repository at first use. In the VM guest bundle there is no repository, so both are empty and frames read `<external>`; the design states this.
  - Readers of `CODES`: the summary, the catalogue's `code` kind, the Fastify adapter and `session_tool_failed`. The startup allowlist test covers `startupFailureCode` and the worker `safeCodes`.
- **Rule 2 recorder.**
  - It replaces `requestCompleted` and `onRequestAbort` as the record source. The silent controller now covers `serviceUnavailable`.
  - The tool server shares the recorder (task 5 depends on PR-A, as the map already says).
  - No app code reads Fastify's logger (round 1 search).
- **Rule 3 root.**
  - Verification runs before the first `launch`, since `dev.cjs:204–208` resolves the state directory first.
  - Retention's only reader of the owner record is the launcher itself.
- **Level forwarding.** Only `INTAKE_LOG_LEVEL` is added to the allowlist; `environment.cjs`'s other entries are unchanged.

## 2026-12-11T13:10+11:00 — Mitch: log full error detail, redact only auth tokens and keys

Mitch decided that logs should carry each error's full detail (message, Postgres `detail`, stack, causes), because only he reads them. Only auth tokens and keys are redacted.

The plan changed to match:

- **Rule 1** is now one redactor at the single write point. It reuses `agents/raw-output-redaction.ts`'s `Redactor`, moved to `src/redaction/`, with known secrets registered by each process and new `Token`, InvenTree-token and URL-password forms. It replaces the trusted-values rule.
- **Error records** carry the full detail, bounded at 4096 characters per string and 16384 per stack.
- **`operations-backup-restore`** gets a MODIFIED delta so a startup refusal can carry its redacted error record.
- **Rule 3** drops the privacy checks on the log root. Logs stay outside the checkout so the dev server can't serve them, and retention keeps its no-symlink and owner rules.

\#534 (double escaping ends a `Bearer` redaction early) applies to the shared redactor. Task 1 either fixes it or records the limit.

## 2026-12-11T13:25+11:00 — Mitch: our errors lead, library errors are causes

Mitch suggested logging library errors as the causes of our own errors, and confirmed the plan's two limits:

- a logging point never drops an error it didn't wrap, and presents it as `unexpected_error`;
- modules wrap where an error leaves them, after their own decisions on raw codes (`ENOENT`, `ESRCH`, `55P03`).

Every error class in `intake-server/src` (32 today) extends a new `IntakeError` base, with a guard test against `extends Error`. The cause chain is recorded five deep. Spec: "Logged failures lead with the server's own error". Design: "Our own errors lead; library errors are their causes".

### Impact check of the wrapping rule

- **Changing 32 classes to extend `IntakeError`.**
  - `instanceof Error` stays true.
  - `rg -n "constructor\.name ===|=== Error\b|getPrototypeOf\(\w*rror" intake-server/src` finds no code that compares an error's constructor to `Error` itself.
  - The base takes `Error`'s own `(message, options)` constructor and does not set `name`, so each class's existing `super(...)` call and any `this.name` assignment are unchanged.
  - Only `intake-server/src` is in scope; `contracts` and `media-decoder` keep their classes.
- **Logging points wrap foreign errors.** Fastify's `FST_ERR_*` errors reach the adapter as foreign, so they read as `UnexpectedError` caught by `framework_error`, with Fastify's error as the cause. That is consistent with the rule.
- **Raw-code decisions.** The three listed sites are the ones `rg -n "\.code === '"` finds that decide on a foreign code. `agents/prompt.ts:86` and `session-runner.ts:1563–1567` check our own errors' codes, which wrapping does not hide.

## 2026-12-11T13:55+11:00 — Review round 3 (GPT-6.2 Sol, at 5ec36efc5)

Three Critical and five Important findings. All held against the code; finding 8 was accepted in part.

| #            | Finding                                                                                                                                      | Decision                                                                                                                                                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 (Critical) | Redacting the serialized line can consume JSON syntax; a probe showed a message ending in `Bearer …` producing invalid JSON.                 | Rule 1: redaction runs on every value before clipping and serialization. The test parses every line. Fixing #534 is now a gate (PR-A, `Fixes #534`).                                                                          |
| 2 (Critical) | Credentials are registered after their first fallible use (the Settings candidate is probed before it is saved), and short keys are skipped. | Rule 1: a registration table names where each credential enters the process. Named variables are registered whatever their length. Tests cover a rejected candidate and a short key.                                          |
| 3 (Critical) | Saved dev logs persist child lines that never passed the redactor (Hono's raw print, DBOS, legacy lines).                                    | Rule 1: the launcher redacts every child line with the same redactor and the credentials it knows, before printing or saving. PR-D now depends on PR-A.                                                                       |
| 4            | `ws` refuses a malformed handshake straight to the socket, so the recorder misses it.                                                        | Rule 2: the recorder watches the upgrade socket's `close`, and an unaccepted upgrade records `upgrade_refused: true` with no status. A 403 and a handshake refusal are both in the sequence test.                             |
| 5            | A symlinked ancestor of `INTAKE_DEV_STATE` can put the log root inside the checkout.                                                         | Rule 3: the root and the repository are compared by `realpath`, with a symlinked-ancestor test.                                                                                                                               |
| 6            | Wrapping in `slots.ts` would hide the `55P03` its caller decides on.                                                                         | The wrapping rule now means: wrap where no caller still decides on the raw error. `requireTurnOwned` throws a typed `SlotLockBusy` instead, and each task searches callers before wrapping.                                   |
| 7            | Task 1's Postgres proof of fit still tested the retired rule.                                                                                | Rewritten: a real duplicate key, wrapped, whose record leads with the wrapper and keeps `code`, `detail` and `constraint` in its cause.                                                                                       |
| 8            | PR-A emits startup detail before the `operations-backup-restore` delta is synced, and PR-Z named one delta.                                  | Accepted in part. Deltas sync at archive, as `docs/openspec.md` sets for every change, so code ahead of the main spec during delivery is the normal state. Task 7.2 now syncs both deltas and checks neither is left pending. |

**Still converging on the rules.** Findings 1–5 are new cases of Rules 1–3. Each rule is now stated as an invariant at a single point (the value redaction point, the one recorder, the canonical root), each with a generated or real-socket test. The next round should be checked for whether any new case escapes those single points.

### Impact check of the round 3 fixes

- **Value-level redaction.** Readers of the old line-level step: only `log.ts` and the interface-line helpers. Interface lines are plain text, so they still pass as text, and `bench-turn-claimed` holds no credential form.
- **Launcher redaction.** The launcher already imports intake TypeScript through tsx (`tooling/dev.cjs:204–208`), so importing the redactor needs no new loader. Ready-marker checks read `text` before redaction (`process.cjs:42`), so readiness is unaffected.
- **`SlotLockBusy`.** `rg -n "requireTurnOwned" intake-server/src` must list every caller when task 5 starts; the `55P03` check at `session-runner.ts:1483` is the only one known today.
- **The PR order change.** PR-D now waits for PR-A. Nothing else depended on PR-D.

## 2026-12-11T14:30+11:00 — Review round 4 (GPT-6.2 Sol, at 010830f04)

Two Critical and five Important findings. Six were fixed; one is recorded as a plan limit under the review bar below.

| #            | Finding                                                                                                                                                                                       | Decision                                                                                                                                                                                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 (Critical) | The launcher's line writer flushes a partial line past 8,192 characters (`log-format.cjs:338–357`), splitting credentials. Redacting serialized JSON can unescape `\u0001` into invalid JSON. | The launcher holds whole lines up to 1 MiB, cuts longer ones before the last unbroken token, and redacts JSON lines value by value. Tests cover a split credential, an over-long line and an escaped control character. Task 1's leftover "serialize first" wording is fixed. |
| 2 (Critical) | Generated or mounted database passwords (`dev/agent-writer.ts:88`, `operations/deployment-provision.service.ts:12`) are built into SQL before any registration.                               | Both are registered when generated or read, with a test. Each migration task now also searches its directories for credential sources and records them.                                                                                                                       |
| 3            | `request_failed` was tied to the client receiving `internal_error`, which a disconnect breaks. "Exactly one record" conflicted with level filtering.                                          | `request_failed` means an attempted 500. The recorder's invariant is one terminal classification, checked at `debug`, with emission filtered by level afterwards. A disconnect-then-throw test was added.                                                                     |
| 4            | A symlink placed inside the checkout pointing at the log root would make saved logs servable through Vite.                                                                                    | Plan limit, under the review bar: nothing creates such a link, and saved lines are redacted anyway.                                                                                                                                                                           |
| 5            | The startup scenario expected a marker that a real refusal need not produce, and the startup catch drops the original error (`main.ts:305–316`).                                              | The scenario is split: a real refusal carries its cause, and an injected error quoting the URL has its password redacted. The catch keeps the original as the cause.                                                                                                          |
| 6            | `review/runner-main.ts` was owned by both task 3 and task 4.                                                                                                                                  | Assigned to task 4 only.                                                                                                                                                                                                                                                      |
| 7            | The Postgres scenario put `DatabaseError` at the top, contradicting the wrapping rule.                                                                                                        | The scenario now describes the `pg` error's record under the leading capture error, and task 3 tests the real capture boundary.                                                                                                                                               |

### Review bar for redaction

Rule 1 had a Critical finding in every round, each on a rarer path than the last. Mitch's standing rule for guards is that escapes block only on ordinary paths, with rarer routes recorded. That rule is applied to the redaction and saved-log rules from round 5 on. The design's "Risks and open decisions" lists the plan limits.

### Impact check of the round 4 fixes

- **Launcher line handling.**
  - `createLineWriter` is also used by `commandLogger` (`log-format.cjs:369`) for launcher commands. The new 1 MiB limit applies there too, which only raises today's bound.
  - Ready checks read the raw `text` buffer, not the writer, so readiness is unaffected.
- **`request_failed` as an attempted 500.** Its only reader is the spec's own scenario and the sequence test; both were updated.
- **Startup cause kept.** `startupFailureCode` still maps the outer error to its fixed code, so the record's `code` field is unchanged; only the error record is added.
- **Ownership move.** `review/runner-main.ts` now appears in task 4's directory list and nowhere in task 3's.

## 2026-12-11T15:05+11:00 — Review round 5 (GPT-6.2 Sol, at d5b69f3bf): no Critical findings

Six Important findings and one Minor. All held against the code and all were fixed in the plan. No round 6 was run: rounds stop finding Critical problems here, at the fifth round, which is the plan-review stopping point.

| #         | Finding                                                                                                                                                                  | Decision                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | `errorRecord` clipped strings before the writer redacted them, so a credential straddling a cap becomes a fragment.                                                      | `errorRecord` no longer clips. `log.ts` redacts, then applies the caps. The generator straddles both caps.                                                      |
| 2         | The apply runner's config (`review/runner-config.ts`: three database URLs and an inventory credential) and the apply child's IPC input were not registration points.     | Both added to the registration table and task 4, with tests.                                                                                                    |
| 3         | The apply worker is forked with all output discarded (`execution/supervisor.ts:24–31`), so its new records go nowhere.                                                   | The supervisor pipes and relays the child's stderr, keeping its environment and IPC results. Verified through the real fork in task 4.                          |
| 4         | `@fastify/websocket` attaches the response to the upgrade socket, so the response's `close` can classify a refused handshake as aborted.                                 | One classifier tracks hijack state; after a hijack only the accept signal or the socket's `close` decides.                                                      |
| 5         | A short registered key equal to a literal such as `ready` would redact a fixed marker the launcher waits for.                                                            | Fixed text (event codes, field names, marker text) is never redacted; only dynamic values are. Tested with a key equal to `ready`.                              |
| 6         | `pg` sets `name` to `'error'`, so taking `type` from `error.name` contradicts the `DatabaseError` scenario. The public `CaptureError` is consumed by the scoped handler. | `type` comes from the class and `name` is kept when it differs. Task 3's real-boundary test uses an internal capture-failure error the scoped handler rethrows. |
| 7 (Minor) | Pruning ownerless directories by age could delete a directory the launcher didn't make.                                                                                  | Ownerless directories are never pruned; they are left with a warning.                                                                                           |

### Impact check of the round 5 fixes

- **Caps moved to the writer.** `errorRecord`'s only consumer is `log.ts`, and the launcher handles line length separately, so nothing else relied on pre-clipped records.
- **Apply stderr relay.** `startApply`'s result handling reads only IPC (`supervisor.ts:32–49`). Piping stderr adds a stream that must be drained, or a chatty child could block; the relay reads it continuously.
- **Literal exemption.** The redactor runs on record values and on command results' dynamic fields. Ready checks in `dev.cjs` match the unchanged literals.
- **Ownerless runs kept.** Retention can now leave directories behind after a crash between `mkdtemp` and the owner write. They are named in a warning and do not count towards the ten.

## 2026-12-11T15:40+11:00 — Review round 6 (GPT-6.2 Sol, at f809327e4)

Mitch asked for reviews to continue until a round has no blocking finding. Round 6 had no Critical findings: five Important and one Minor. All held against the code and all were fixed.

| #         | Finding                                                                                                                              | Decision                                                                                                                                                                                  |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | The MCP server hijacks ordinary HTTP replies, so treating every hijack as an upgrade loses keep-alive responses.                     | Rule 2 tracks whether a request is a WebSocket upgrade, not whether it was hijacked. MCP keeps the response events. Tested with two requests on one connection.                           |
| 2         | The fixed-text exemption stopped at the process writer, so the launcher could rewrite `web_ready` in saved files.                    | The launcher applies the same policy: JSON keys and envelope fields are kept, known interface lines pass unchanged, and other text is redacted.                                           |
| 3         | The VM relay splits unfinished lines over 4,096 characters (`relay.mjs:314–350`), breaking long guest error records.                 | A 65,536-character whole-record cap is enforced in `log.ts`. The relay holds every `{` line whole up to it, as it already does for `guest_launch`. PR-C owns this.                        |
| 4         | The Fastify test expected `framework_*` records for cases the wiring answers as requests, and Fastify logs client errors at `trace`. | Expectations separated: `listen` is `framework_info`, client errors are `framework_debug` (`trace` maps to `debug`, `fatal` to `error`), and malformed JSON is a 400 `request_completed`. |
| 5         | The shared redactor removes long base64 runs and a fixed 64-character reach after `Bearer`, which would strip ordinary detail.       | A separate logging policy on the shared engine matches known values and credential forms only. The capture policy is unchanged. A test checks the detail survives.                        |
| 6 (Minor) | A symlinked `owner` file could pass as proof of provenance.                                                                          | It must be a regular file (`lstat`, `O_NOFOLLOW`); otherwise the run counts as ownerless and is kept.                                                                                     |

### Impact check of the round 6 fixes

- **Upgrade detection.** The live route is the only WebSocket route (`live/routes.ts`), and the MCP routes are the only other hijackers (`agents/tools/server.ts`). `rg -n "reply.hijack" intake-server/src` shows nothing else.
- **Record cap.** Its readers are `log.ts`, the launcher's 1 MiB line bound (larger, so unaffected) and the relay. Truncating causes deepest-first keeps the leading `IntakeError`.
- **Relay.** The claim marker is matched only as a whole line. Holding `{` lines longer does not change how `bench-turn-claimed` is found, and the two-lane test checks it.
- **Logging policy.** The capture policy and `bi-029-capture-agent-raw-output`'s tests are untouched. Only the logging path uses the new policy object.

## 2026-12-11T16:20+11:00 — Review round 7 (GPT-6.2 Sol, at 133933f2a)

Six Important findings and one Minor; no Critical. All held against the code. Six were fixed; the Minor one is recorded as a plan limit.

| #         | Finding                                                                                                                                                           | Decision                                                                                                                                                                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | `@fastify/websocket` hijacks an upgrade on any route and calls `noHandle` when the route has no WebSocket handler, so classifying by route declaration misses it. | Upgrade mode is entered by the upgrade header plus the plugin's hijack. An unhandled upgrade reads `upgrade_refused`, added to the real-socket sequence and the spec scenario.                                                                            |
| 2         | One `fs.writeSync` to a slow pipe wrote 65,536 of 123,033 bytes with no error, and the cap had no fallback for an oversized leading error.                        | The cap is in UTF-8 bytes with an ordered fallback that keeps every cause's identity. `log.ts` loops until the whole line is written, waiting on `EAGAIN` up to 2 s, and flags an incomplete write on the next record. Tested through a real slowed pipe. |
| 3         | Token shape alone matches `authentication`, and reusing `redact()` rewrites non-secret escapes.                                                                   | Unknown credentials are matched only after a credential context and only when credential-like (16+ characters with a digit). Matching uses decoded forms but replaces spans in the original text. Tests cover the prose and escaped JSON.                 |
| 4         | Settings' probe catch discards the error, so the redaction test could pass without the candidate reaching the redactor.                                           | A new catch class, "converted to a public refusal", logs the original at `warn`. The Settings test asserts a marker and non-secret text both appear.                                                                                                      |
| 5         | Match's sweep resolves every second during backoff, so calling `succeeded()` on any resolved pass reports false recovery.                                         | `succeeded()` needs evidence: the settle step reports attempts, and recovery needs a pass that attempted at least one and failed none. A scenario and a test cover failure, idle passes, failed retry, then success.                                      |
| 6         | PR-B adds a logger parameter to functions only the session worker (PR-C's area) calls, and the apply child gets no environment for its level.                     | PR-B updates those three call sites with the session worker's root logger. The apply child's level travels in typed IPC.                                                                                                                                  |
| 7 (Minor) | A hand-made directory with a valid-looking `owner` file and a dead PID would be pruned.                                                                           | Plan limit: nothing but the launcher creates such directories.                                                                                                                                                                                            |

### Impact check of the round 7 fixes

- **Write loop.** `log.ts` is the only writer. Interface lines go through the same loop, so `web_ready` is also written whole. A blocked stderr can now delay a process by up to 2 s per line, which is the accepted cost.
- **Logging policy.** The raw-output capture keeps its own policy, and the launcher uses the logging policy, so both halves of Rule 1 use the same credential context.
- **`failureRun` evidence.** `rg -n "failing = " intake-server/src` must list every hand-coded run flag when tasks 3 and 4 start. Each one is checked for whether an idle pass can reach its reset.
- **PR-B touching `session-worker-main.ts`.** PR-C rebases on PR-B, and only three call lines overlap.

## 2026-12-11T17:05+11:00 — Review round 8 (GPT-6.2 Sol, at ebb8a48a4)

Six Important findings and one Minor; no Critical. All held against the code and all were fixed. Three of them replace a patched mechanism with a simpler one, so the class can't recur.

| #         | Finding                                                                                                                                                | Decision                                                                                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1         | Dev media and processing workers read credential URLs from the dev state file, not `*_URL` variables, so a password quoted alone was never registered. | Registered when the state file is loaded (`dev/state.ts:123–139`), each password on its own. Tested with the password alone.                                                                                                                                             |
| 2         | The plugin marks upgrades by `request.ws`, not the header, and an upgrade to an ordinary route gets a wire 101 before `noHandle` closes it.            | **Simplified:** the wire decides. `ws` emits `headers` just before writing 101; seen means status 101 (`closed_by_server` for `noHandle`), not seen means `upgrade_refused`. Upgrade mode follows the plugin's marker.                                                   |
| 3         | The round 7 deadline ended a partly written line with a newline, emitting a broken record.                                                             | **Simplified:** a started line is always finished, however long the reader stalls. No deadline, no fragment. Tested with a reader paused for several seconds.                                                                                                            |
| 4         | Another request settling during backoff satisfied "attempted at least one and failed none", and scan failures were mixed with settle failures.         | **Simplified:** two runs. Scan recovers on any good scan. Settle remembers the failed request IDs and recovers only when each has settled or been superseded. `match_sweep_failed` has no reader beyond its emitter (`rg` over the repository), so splitting it is safe. |
| 5         | Moving to `IntakeError` gives code-less classes such as `ProjectionAborted` no `code`.                                                                 | `code` is abstract, so TypeScript enforces it. Code-less classes get a stable code. A test throws each class and checks the logged code.                                                                                                                                 |
| 6         | Retention ran only at launch, so a clean stop left eleven runs.                                                                                        | Retention also runs at a clean stop, after `ended_at` is written. Tested.                                                                                                                                                                                                |
| 7 (Minor) | `partialEnding` isn't a safe cut point for lines over 1 MiB.                                                                                           | **Simplified:** such lines are discarded whole and replaced by a fixed marker.                                                                                                                                                                                           |

**Convergence.** Rule 2 (upgrade classification) has now had a finding in four rounds, and Rule 1 in every round. Round 8's fixes replace each patched mechanism with one that removes the case rather than adds to it: the wire's own `headers` event, a write that never stops partway, per-request recovery evidence, and discarding over-long lines. If round 9 still finds new cases in the same rules, the loop is reported to Mitch as not converging.

### Impact check of the round 8 fixes

- **Endless write wait.** Readers: the launcher's pipe reader, the relay and deployment logging all read continuously. The VM relay's stall handling doesn't depend on guest write timing.
- **`headers` signal.** Only the live route has a WebSocket handler. The 403 refusal goes through the reply before any handshake, so it keeps its status.
- **Abstract `code`.** Every class gets a code; the 32 classes are listed in task 1's migration, and `startupFailureCode` reads its own mapping, not `code`.
- **Retention at stop.** It runs after children are drained (`tooling/dev.cjs:689–715`), so no file of the stopping run is still open.

## 2026-12-11T17:50+11:00 — Review round 9 (GPT-6.2 Sol, at 94e6ede45)

Six Important findings; no Critical. All held against the code and all were fixed. Rules 1 and 2 had new cases again, so, as round 8's note said, the loop is reported to Mitch as not converging. Two design changes in this round remove those classes instead of adding cases.

| # | Finding                                                                                                                                                                                                                   | Decision                                                                                                                                                                                                                                                                                       |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | `@fastify/websocket` is registered inside the live route's scope, so its marker and hijack exist only there; an upgrade to another route gets ordinary HTTP. `headers` fires before the write, so it doesn't prove a 101. | **Design change:** the live scope marks its upgrades through `recorder.markUpgrade`. Every other request is HTTP. A marked upgrade is 101 when the live handler receives the socket, and `upgrade_refused` otherwise. The ordinary-route scenario asserts its real HTTP answer.                |
| 2 | First-run fake and read-only setup put generated passwords into SQL before any registration, with stdio the launcher doesn't see. The state file's `channelSecret` wasn't registered.                                     | **Design change:** one credential ingress, `src/redaction/secrets.ts`, whose helpers register before returning a branded `Secret`. Role password SQL goes through one helper. A guard test fails on `PASSWORD '` or `/run/secrets` anywhere else. Setup and `channelSecret` are moved onto it. |
| 3 | The settle loop returns anonymous outcomes, so per-request recovery had no data, and a failing `deferRequest` lost the original error.                                                                                    | An `onOutcome` observer reports keyed outcomes while keeping the array return. A failed defer keeps the original as its cause. A generation another sweep settled counts as settled.                                                                                                           |
| 4 | Keeping every cause's identity could still exceed the record cap.                                                                                                                                                         | The tree is bounded first (20 error nodes; identities clipped to 256 characters), and a final fixed small record always fits. Tested with nested multibyte aggregates.                                                                                                                         |
| 5 | The media decoder's IPC failure report and operator summary had no owner, and SQLite `errcode` was dropped.                                                                                                               | Task 4 owns both hops: they're kept, redacted before clipping, keep `errcode`, and are verified through the real-fork test.                                                                                                                                                                    |
| 6 | An invalid level would surface as a generic startup code, and `pnpm dev:intake` drops the variable.                                                                                                                       | A minimal writer emits `web_startup_refused` with `invalid_log_level`, and `startupFailureCode` maps it. `dev:intake`'s allowlist gains it. Tested through the real child.                                                                                                                     |

### Impact check of the round 9 fixes

- **`markUpgrade`.** Only the live scope calls it, and the recorder's HTTP path is now the default for every other request, the MCP server included.
- **Secrets module.** `rg -n "PASSWORD '|/run/secrets" intake-server/src` lists `dev/setup.ts`, `dev/readonly-setup.ts`, `dev/agent-writer.ts` and `operations/deployment-provision.service.ts` today. Each is moved by task 4, so the guard lands with task 4's migration. Task 1 adds the module and the guard, with those four files on an allowlist that task 4 empties.
- **`onOutcome`.** Optional, so the PG test and other callers are unchanged.

## 2026-12-11T18:35+11:00 — Review round 10 (GPT-6.2 Sol, at e8e02435f)

Six Important findings and one Minor; no Critical. All held against the code and all were fixed.

| #         | Finding                                                                                                                                                                                          | Decision                                                                                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1         | `pg-connection-string` reads a `password` query parameter, which the URL matcher missed.                                                                                                         | `secretFromUrl` registers both forms, and the matcher covers both. The generator includes both and the effective password alone.                                                                                                                      |
| 2         | The plugin marks a request in `onRequest` but hijacks only at handler entry, so an early 403 or a pre-handoff disconnect would read as a refused handshake. Root guards ran before the recorder. | The recorder is the first root hook. The live scope marks an upgrade candidate, and socket ownership switches only at handoff. Real-socket cases cover root-guard and live-route 403s and pre-handoff disconnect.                                     |
| 3         | A settlement failure followed by a failed `deferRequest` produced no keyed outcome, and another sweep's settlement could go unseen.                                                              | A keyed `failed` outcome is reported before backoff is saved. Keys clear only on persisted evidence, including a per-pass check of stored state.                                                                                                      |
| 4         | PR-A would emit startup detail the main operations spec still forbids.                                                                                                                           | PR-A syncs the `operations-backup-restore` delta itself (task 3.7); PR-Z syncs only `server-logging`. This departs from the archive-time sync of round 3's finding 8, because here the code would break a main-spec rule, not merely run ahead of it. |
| 5         | The decoder test never crossed the launcher's stderr boundary.                                                                                                                                   | Added a test through the real launcher's election path.                                                                                                                                                                                               |
| 6         | The final fallback dropped causes, contradicting the spec and the task.                                                                                                                          | The spec names the fallback as the one exception. The task splits into a fits-after-reduction case and an exact-fallback case.                                                                                                                        |
| 7 (Minor) | Hono uses 504 for timeouts and keeps a status already sent.                                                                                                                                      | The MCP test names its injected fault and records the observed status.                                                                                                                                                                                |

### Impact check of the round 10 fixes

- **Recorder first.** The root guards send replies through Fastify, so the recorder's response events see them. Nothing ran before the guards that the recorder depends on.
- **Candidate then handoff.** Only the live scope calls either method; the MCP server never does.
- **PR-A syncing a delta.** `openspec:overlap` must show no other active change touching the operations drain requirement; task 3.7 runs it first.

## 2026-12-11T18:50+11:00 — Plan review stopped (decision by Mitch)

After round 10 the loop was reported as not converging: every round from 6 to 10 found about six Important findings and none Critical, each a narrower case of Rules 1 or 2. Mitch chose to stop plan review and apply the delivery review bar now in the design's "Risks and open decisions": in delivery PRs, a Rule 1 or 2 edge case blocks only on an ordinary path, and rarer cases are fixed where cheap or recorded as Low known issues once merged. No round 11 was run, so the round 10 fixes in `3cd905d51` have not been reviewed again.

## 2026-12-11 — PR-A, task 1: the logging layer

Built on `feat/structured-intake-logging-core`. Departures from the plan:

- **#534 was already fixed.** [#601](https://github.com/MitchReyno/InvenTree-Importer/pull/601) closed it in the capture redactor before delivery began, so PR-A does not say `Fixes #534`. Setting the issue's status to In progress reopened it; it was set back to Done.
- **34 error classes, not 32.** Two were added on `main` after the plan. The per-class unit test logs a listed sample of 24 instances (classes private to their module are not in it), each with a code its constructor admits. The abstract `code` makes TypeScript refuse any concrete class, private or not, that has none.
- **`SyntheticRefusal`** kept its optional tool error under a new name, `toolError`, and its `code` is its refusal name. Its two checks in `synthetic-turn.ts` read `toolError`.
- **A separate logging redactor.** The capture `Redactor` returns the decoded form, but the logging policy must replace spans in the original text. So `src/redaction/log-redaction.ts` is its own class, reusing the moved engine's `quotingUndone` (now exported), `startOf` and `jwtSpans`. The capture policy is unchanged.
- **The secret registry is process-wide.** The design says helpers such as `generatePassword()` register with "the process's redactor" and take no redactor argument. So `src/redaction/secrets.ts` holds one module-level redactor, documented as deliberate: a credential is a fact about the process, as its environment is. Tests pass their own `LogRedactor`.
- **Record cap steps 1 and 2** act on every cause at once rather than deepest first: step 1 drops all their stacks, step 2 reduces all of them to identities. `design.md` now says so.
- **The URL-password pattern** first restarted at every letter of a long run, so one 16 KB value took minutes. The scheme is now anchored to the start of a word and at most 32 characters, and a 65 KB value redacts in under 20 ms.

Checks:

| Check                                                                                                                                                                              | Result                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `tests/event-log.test.ts` (26 tests)                                                                                                                                               | Passed                                                              |
| `tests/log-redaction-property.test.ts` (300 seeds)                                                                                                                                 | Passed; with redaction switched off in `log.ts`, it fails at seed 1 |
| `tests/process/log-writing.test.ts`: whole lines through a 3-second stalled pipe (1.8 MB), with and without a non-blocking fd; records before `process.exit` and an uncaught throw | Passed; with `EAGAIN` treated as fatal, the non-blocking case fails |
| `tests/pg/log-error-record.test.ts` against the test server                                                                                                                        | Passed                                                              |
| Raw-output, guest-bundle and build-guest tests after the move                                                                                                                      | 115 passed                                                          |
| `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm format`                                                                                                                    | Passed                                                              |

A Node detail found while testing: a child that exits while its paused stdio stream has no reader has that data discarded by Node. The process test therefore writes far more than a pipe holds, so the child must wait for its reader.

## 2026-12-11 — PR-A, task 2: the renderer reads the envelope

`log-format.cjs` uses a record's `time`, hides `role` on envelope records, and renders an error record as `Type code: message` on the line. Under it go the error's context and detail, each cause one step deeper, and the stack of the deepest error that has one. Only envelope error records span lines; every legacy shape renders as before (the 10 existing cases pass unchanged).

`pnpm test:dev`: 441 passed, 1 failed. The failure was `turn-keeper-install`'s "first install fences through Docker" with exit 142, an alarm-clock timeout under load; the file passes alone (8 of 8), and this change does not touch the keeper.

## 2026-12-11 — PR-A, task 3: the web process

Departures and findings:

- **The baseline (3.1) was not run before the changes.** The web API's HTTP tests and `startup.test.ts` were run only on the changed code, in the fast suite, so 3.1 stays unticked.
- **The tests were written alongside the code, not all RED first.** The Rule 2 sequence test was RED, and found the defect below. Negative controls stand in elsewhere. Without the Settings candidate's registration, the probe-quote test fails. Recovering the settle run after any pass fails the sweep test.
- **A client that left an upgrade before handoff was recorded as a refused handshake.** Node leaves an upgrade socket unread until a reader takes it, so the client's FIN surfaced only after `ws` read the socket. While a request is an upgrade candidate, the recorder now keeps a `readable` listener on the socket. It buffers without consuming, so `ws` still reads every byte. An empty buffer at end of stream writes `request_aborted` and destroys the socket, since Node's HTTP server allows half-open sockets. The listener is removed at handoff.
- **The drain 503 needs a request on a busy connection.** Node parses pipelined requests at once and queues only their responses, so the drain test sends its second request from a `preClose` hook. Fastify marks itself closing just before those hooks run.
- **The sweep gained `matchSweepRuns`**, a single-pass factory that `startMatchSweep` drives on its timer, so the run tests step one pass at a time. `settlePendingSearches` reports each request's outcome to `onOutcome` with its `{lotId, generation}`. A failed backoff save throws `MatchDeferFailed`, whose cause is an `AggregateError` of the settle failure and the save failure. The sweep also reads `departedRequests`, so a failed request another sweep settled clears the run.
- **Target health's scope-read failure** is a failure run (`target_health_scope_failed` / `target_health_scope_recovered`), since the poll runs every few seconds. The poll's `report` callback gained the error as a third argument.
- **Converted refusals have no request ID.** `catalogue_read_failed`, `inventory_read_failed`, `prepare_target_read_failed`, `credential_store_failed` and `credential_probe_failed` are written where the refusal is made, which has no request in hand. The design rejected `AsyncLocalStorage`, so these records join their request only by time. The request's own record carries the refusal's status.
- **Foreign errors are wrapped where a module's routes rethrow them.** Each of this task's scoped route modules wraps an error that is not ours in its own error, after its own code decisions: `CaptureFailed`, `ReviewFailed`, `OperatorReviewFailed`, `RecordsReadFailed`, `AttentionReadFailed`, `HeaderReadFailed` and `CredentialChangeFailed`. Those with an `:id` route add its context, named for its entity by `routeIdContext` (round 8 and 9 fixes). `wrapForeign` passes our errors and any 4xx Fastify error through unchanged, so a validation error still answers 400. The inventory transport and the live projection stay raw. Their callers decide on the raw error (`header/connection.ts:83` checks for timeouts and aborts), and each failure is now recorded with its full error where it is converted or absorbed.
- **Fixture changes.** `manualFixture` takes a `log` option. The process fixture's `startWeb` takes extra environment and keeps all of stderr (`webStderr`). The inventory fake's `close()` can be called twice.

### Catch audit (3.4)

The listing below is as of the task 3 commit (b0f4ff2ca); later review rounds moved some lines, so its anchors are from that commit. Search, from `intake-server/`:

```
rg -n "\.catch\(|catch \(|catch \{|settled\(|on\('error'" src/main.ts src/config.ts src/api src/attention src/capture src/header src/inbox src/inventory src/live src/operator-review src/records src/review src/processing/match --glob '!src/review/runner-main.ts'
```

86 matches; 84 are catch sites (`review/match-gate.ts:293` and `:452` are a method named `settled` and a call to it).

| Class                         | Sites                                                                                                                                                                                                                                                                                                                                                                                                                                              | What changed                                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Absorbed work                 | `live/routes.ts` projection catch, `header/binding.ts` scope read, `operator-review/routes.ts` delivery, `processing/match/sweep.ts`                                                                                                                                                                                                                                                                                                               | Each writes a `warn` record with the error (the scope read and the sweep as failure runs).                                    |
| Converted to a public refusal | `inventory/credential-routes.ts` `storing`, probe throw and `answersPartList`; `capture/catalogue.ts` `bounded`; `capture/read.ts`; `review/prepare-selection.ts`                                                                                                                                                                                                                                                                                  | Each writes a `warn` record naming the refusal or issue code, with the error.                                                 |
| Propagated                    | `main.ts` startup catch and last-resort handler; `config.ts:125`; `review/runner.ts:232`; `inventory/credential-store.ts` (13 sites); `inventory/transport.ts:443`, `:449`; `processing/match/settle.ts` loop and backoff; `processing/match/identity-work.ts:773`                                                                                                                                                                                 | The startup catch keeps its error as `WebStartupRefused`'s cause; `config.ts:125` and `review/runner.ts:232` now keep theirs. |
| Converted to a typed result   | `records/existing.ts:117`, `header/connection.ts:83`, `capture/catalogue.ts:265`, `inventory/match-reads.ts:398`, `:406`, `:454`, `:501`, `:525`, `review/part-attachments.ts:264`, `processing/match/search.ts:291`, `:669`                                                                                                                                                                                                                       | None. They run on every read, and their callers report the outcome. See the open item below.                                  |
| Deliberate refusal            | `api/server.ts:63`, `:74`; `live/routes.ts:225`; `records/reader.ts:152`; `header/connection.ts:53`, `:125`; `inventory/credential-store.ts` (9 sites); `inventory/transport.ts:1029`; `capture/repository.ts:492`, `:1050`, `:1059`, `:1372`; `capture/stock-details.ts:94`; `capture/operator-commands.ts:302`; `review/part-attachments.ts:76`; `review/media-material.ts:142`; `review/model.ts:514`; `processing/match/settle.ts:397`, `:454` | None.                                                                                                                         |
| Cleanup                       | `main.ts` teardown pair; `live/projection-gate.ts:125`; `live/routes.ts` socket error listener (cleanup only: `@fastify/websocket` logs the error as a `framework_error`); `header/connection.ts:69`; `inventory/credential-store.ts:634`, `:640`, `:664`; `inventory/credential-routes.ts` two body cancels; `inventory/match-reads.ts:376`; `records/existing.ts:60`; `review/match-gate.ts:241`                                                 | A one-line comment where one was missing.                                                                                     |

Open items from the audit, left for follow-up:

- The typed "unavailable" results drop their original error. A record per read would be noisy, and a failure run per reader is a design question for the follow-up.
- `inventory/match-reads.ts:501` and `:525` count any unexpected error, a programming fault included, as `transport`.
- `capture/repository.ts:1372` decides on the error message `invalid_contract`.
- `inventory/credential-store.ts:162` treats any `lstat` error, not only `ENOENT`, as an ancestor not yet made.
- `processing/match/identity-work.ts:773` rethrows only the first failure. Its only caller, `agents/session/session-worker-main.ts:491`, swallows the rejection. That caller is in PR-C's catch audit (task 5), which owns it.

### Checks

| Check                                                                                         | Result                                                                     |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `tests/web-logging.test.ts` (3.2.1–3.2.5, 3.2.7, 3.2.8)                                       | 7 passed                                                                   |
| `tests/request-recorder-sequence.test.ts` (3.2.6, 25 seeds, plus the drain 503)               | Passed. Before the upgrade fix, seed 2 failed on `leavesBeforeHandoff`.    |
| `tests/web-process-logging.test.ts` (3.2.9, 3.2.11's web child, startup cause, URL redaction) | 4 passed                                                                   |
| `tooling/tests/dev-environment.test.cjs`, `dev-stack.test.cjs` (3.2.11 launcher)              | 29 passed                                                                  |
| `tests/inventory-credential.test.ts` (3.3 probe-quote redaction)                              | 46 passed; fails without the candidate's registration                      |
| `tests/pg/match.test.ts`, the five sweep tests (3.2.10) and the restart test                  | Passed against the test server. Recovering after any pass fails the first. |
| `tests/pg/log-error-record.test.ts` (3.4 capture boundary)                                    | 2 passed                                                                   |
| `tests/process/operations.test.ts`, the new secret-scan test (3.5)                            | Passed                                                                     |
| `pnpm openspec:overlap --change bi-056-structured-intake-logging` (3.7)                       | No sync conflicts                                                          |
| `openspec validate --specs` after syncing `operations-backup-restore`                         | 38 passed                                                                  |

### Adversarial pass before review round 1

What PR-A does: one envelope logger with redaction and record caps (task 1); the launcher renders envelope records (task 2); the web process writes one record per request, a `request_failed` for each attempted 500, Fastify's own lines as `framework_*`, and failure runs for the Match sweep and target health; it logs every converted refusal with its cause; it registers credentials where they enter (task 3).

What was tried and found:

- **Upgrade endings, through the sequence test's generator.** Found a client leaving before handoff recorded as `upgrade_refused`; fixed (above). A client leaving between handoff and `ws` taking the socket is accepted by `ws`, so the record reads 101. That is the server's view, and is kept.
- **The watcher's `destroy` while a later hook still answers.** The answer goes to a dead socket, and the once-only guard keeps the first record.
- **Keep-alive `close` after `finish`.** The once-only guard holds.
- **Converted refusals.** Found `captureRead` turning its own non-OK `fail(...)` into the logged cause: the record named our `CaptureError` and lost the HTTP status. A non-OK answer now throws `InventoryAnswerUnusable` with `{status}` as context. The catch still answers `inventory_read_unavailable`.
- **The sweep pass's three calls** (drift scan, `departedRequests`, settlement). A failed request that another sweep settles between `departedRequests` and settlement is seen one pass later, so recovery is late by a pass, never missed. Found a failed backoff save dropped: it is thrown after an outcome, so the pass counted the scan as working. `MatchDeferFailed` now goes to the scan run, as the database failure it is; the test asserts both runs fail and recover.
- **Wrapping at route boundaries.** A Fastify validation error passes through with its 400. A 5xx library error is wrapped, and still answers 500, as before.
- **Framework records.** The adapter drops `req` and `res`, so no header reaches a record. Request IDs are UUIDs, so `reqId` bindings survive.

Fast suites on the task 3 tree: `pnpm test:intake` 2084 tests, 2083 passed. The one failure, `tests/agent-child.test.ts` "a reader that falls behind…", is a timing test in code PR-A does not touch; it passed alone three times (16 of 16). `pnpm test:frontend` (run first by `pnpm test`) had load timeouts in 10 tests while lint ran alongside; the failing files passed alone, and this branch changes no frontend file.

## 2026-12-11 — PR-A review round 1 (GPT-6.2 Sol, at b0f4ff2ca): 6 blocking

Bar: the delivery bar in the review brief (a real user or caller reaches it in normal use; rarer routes become known issues).

1. **Critical: a registered value holding an escape survived redaction.** Known values were matched only in the fully unquoted view, where a literal `\t` in a password becomes a tab. Every detector now also runs on the original text, and known values are searched with up to four JSON-escape layers. Regression: a password with `\t` in a URL, and a key with a backslash and a newline in an escaped header error, raw and JSON-escaped. It fails against the previous redactor.
2. **Important: redaction changed `web_ready`.** With the key `local`, `restricted_local` became `restricted_[redacted: api key]`. `web_ready`'s values are all fixed text, so it is now a `writeMarker` line. The process test starts with the key `local` and asserts the whole stdout line; it fails with `writeResult`.
3. **Important: unusable upstream answers were refused without a cause.** A 502 or a wrong-shaped check answer now throws `ProbeAnswerUnusable` with `{status, json, body}` or `{status, list}` context, logged as `credential_probe_failed`. A catalogue answer's failure status is in `InvalidCatalogueResponse`'s context; the shape checks are named by its stack. No body text is logged; the public answers are unchanged.
4. **Important: the saved-token test couldn't see load-time registration.** The process test now restarts the web process after saving, so its failures run with the token loaded from disk. No real error path in the web process quotes the token (the transport refuses echoes), so a fast test checks the wiring directly: a loaded token is redacted from a diagnostic that quotes it, and the test fails without the registration in `parseSaved`.
5. **Minor: legacy JSON entered the envelope renderer.** One `isEnvelope` check (an event, a known level and a role) now gates the record's own clock, the hidden role and multi-line errors. Regression: a legacy line with `time` and a typed object keeps the launcher clock and one line; it fails against the previous renderer.
6. **Minor: Rule 2 named inputs the recorder doesn't use.** The design now lists `finish` and `close` (a response error and a request abort both end in `close`), the upgrade candidate's `readable` watch, and close ownership moving at handoff, not marking.
7. **Minor, non-blocking: a generation superseded during settlement counted as settled.** Fixed: the observer reports what the settlement transaction committed (`discarded` is superseded). A request another sweep settled is still counted as settled when read back from storage, since storage keeps no reason; the count is informational.

Found while fixing 4: the `sk-` key shape matched inside words (`disk-0123…`). The three self-identifying shapes are now anchored to the start of a word, with a regression.

### Impact check of the round 1 fixes

- Redactor: its only users are the logging layer (`events/log.ts`, `interface-lines.ts`); the capture redactor is separate. Searched `rg "new LogRedactor|processRedactor\(\)" src`: `secrets.ts`, `log.ts` (3), `interface-lines.ts`. Running detectors on the original text adds spans only where the original text holds a secret form; the keeps-detail test and the 300-seed property test pass.
- Anchoring: all three self-identifying shapes take the same anchor; JWT spans come from the shared engine, which bounds them already.
- `web_ready`: `rg "writeResult\(|writeMarker\(" src` finds no other `writeResult` caller in PR-A.
- `requirePartList` is called only from `answersPartList`; `invalid()`'s 16 call sites keep their behaviour, with context only on the status and deadline branches.
- Renderer: role hiding had the same condition before; error rendering and the record clock now need it too.
- Settle outcome: the sweep's `leave` takes `settled` or `superseded` as before.

Rerun after the fixes: the seven fast files (101 passed), the operations secret-scan test with the restart, and four sweep tests against the test server, all passed.

### Adversarial pass on the round 1 fixes (done by hand, while round 2 ran)

Mitch asked that this pass is always done by the author, not a subagent; both earlier passes were. Tried against each fix:

- **Credential check answers:** a `content-type: application/json` answer whose body is not JSON. Found: `JSON.parse`'s message quotes the start of the body (`"<html>bad "...`), so body text reached `credential_probe_failed`, against round 1's "no body text is logged". The parse failure is now `ProbeAnswerUnusable('probe_answer_not_json', {status})` without the parser's error. The test adds this answer and checks no `<html>` reaches the record; it fails with the parser's error kept. The catalogue is not affected: `strictJson` throws a fixed `invalid_json` before parsing.
- **Redactor on the original text:** a span can end on a backslash and leave half an escape in the redacted string. The logger serialises the string again, so the record stays valid JSON. The URL-password pattern on JSON-escaped text refuses `"` and matches nothing; the unescaped view finds it.
- **Escaped forms:** four layers grow a value with many backslashes about sixteenfold; registered values are short credentials.
- **`web_ready`:** `writeMarker` writes the same fd with `writeWhole`, as `writeResult` did; `webAccess` returns only `available` or `unavailable`.
- **Renderer gate:** every server envelope carries `role`; a line from a child that is not ours keeps its legacy rendering.
- **Settle outcome:** an `unavailable` settlement leaves the pending set too, so counting it as settled is right; only `discarded` is superseded.
- **Restart in the operations test:** the web process restarts on the same port after `stopWeb` waits for exit.

### Review bar change (decision by Mitch)

From review round 3 on, edge-case redaction findings are non-blocking: each is filed as a `known-issue` GitHub issue with a priority, not fixed in the loop. Only a token or key reaching a log line on an ordinary path, as written in a common error, still blocks. Round 2 was already running under the earlier bar, so its redaction edge cases are sorted the same way when it returns.

## 2026-12-11 — PR-A review round 2 (GPT-6.2 Sol, at 6de54f6a7): 6 blocking

The first attempt at round 2 hung: `codex exec` waited on an open stdin. It was stopped and rerun with stdin closed, at 6de54f6a7. Round 2 confirmed all round 1 fixes.

1. **Important: the launcher split records past 8,192 characters.** `createLineWriter` now holds a line up to the server's 64 KB record cap. Regression: a 9 KB `request_failed` split across two chunks renders as one line with its cause.
2. **Important: the renderer dropped an AggregateError's errors.** Each aggregate error now renders one step deeper, with its own context, detail and causes, plus "and N more errors" when the record capped them. Regression: a `MatchDeferFailed` whose aggregate holds the search failure and a save failure with a database cause.
3. **Important: the fixed small record kept every binding, and its tests never forced it.** Steps 1–4 always fit unless the bindings are oversized, since `identityOf` keeps only short identities for at most 20 nodes. So only oversized child bindings reach step 5. Step 5 now writes only time, level, role and event. Both tests force it with five bindings at the string cap, in a character JSON writes as six bytes, and assert `record_omitted` and the exact keys unconditionally. Both fail against the previous logger.
4. **Minor: the web process test could leave its child running.** The spawn helper registers a cleanup that kills and reaps the child, waiting at most 5 s, as soon as it spawns.
5. **Minor: departures read from storage all counted as settled.** `departedRequests` now reads each key's stored settlement: `discarded` is superseded, any other settlement is settled. Regressions: another sweep settling counts 2 settled and 0 superseded; a newer check replacing one failed request counts 1 and 1. The second fails when every departure is counted as settled.
6. **Minor: ARCHITECTURE overstated what a request record carries.** It now says one terminal record per request that reaches `onRequest`, subject to level, plus a separate `request_failed` for an attempted 500.

Non-blocking, filed:

- [#692](https://github.com/MitchReyno/InvenTree-Importer/issues/692) (Medium): a malformed saved-token file's parser error can quote part of the token before it is registered. This is a redaction edge case, filed rather than fixed, by Mitch's decision.
- [#693](https://github.com/MitchReyno/InvenTree-Importer/issues/693) (Low): an `AggregateError` entry getter that throws escapes the serializer.

The task 3 audit's open items are now filed too: [#694](https://github.com/MitchReyno/InvenTree-Importer/issues/694) (typed unavailable results drop their cause), [#695](https://github.com/MitchReyno/InvenTree-Importer/issues/695) (match reads count any error as transport), [#696](https://github.com/MitchReyno/InvenTree-Importer/issues/696) (message comparison in Capture), [#697](https://github.com/MitchReyno/InvenTree-Importer/issues/697) (any `lstat` error taken as a missing ancestor) and [#698](https://github.com/MitchReyno/InvenTree-Importer/issues/698) (identity work keeps only its first failure; planned fix in task 5). Each single-site defect has its `TODO(#n)`.

### Adversarial pass on the round 2 fixes (by hand)

- Line writer: the cap counts characters, and a 64 KB record has at most that many; a line past it without a newline is still released, so memory stays bounded.
- Aggregate rendering: the error record bounds the recursion (depth 5, 20 nodes), JSON can't be cyclic, and entries that aren't error records are filtered out.
- The fixed small record now loses its bindings, but only an oversized-binding record reaches it; steps 1–4 keep them.
- Test cleanup kills only a child still running, so it cannot race the test's own SIGTERM.
- `departedRequests` now returns every stored generation for the failed lots, a few rows each; a key whose row has gone counts as settled.

## 2026-12-11 — PR-A review round 3 (GPT-6.2 Sol, at 0c6e1f3a2): 5 blocking, all in tests and docs

Round 3 found no product defect: no secret leak, response change or missing terminal record.

1. **Important: the 8 KB split test passed with the old limit.** The old writer checks its limit only on what remains after a newline, so sending the rest with the newline proved nothing. The test now sends 8,500 characters before any newline, asserts nothing is emitted, then sends the rest. It fails with `maxPending` 8192.
2. **Important: the live-route refusal never reached the live route.** A foreign `Origin` is refused by the root guard first. The scenario now sends no `Origin`, which the root guard lets through for a GET, and asserts the wire answer is 403 `live_unavailable`. Control: when the response decides only for plain HTTP, so a refusal after marking is misread, seeds 1–3 pass and seed 4 fails. Seed 4 is the first sequence that includes this scenario.
3. **Important: the cap test never reached identity reduction.** Removing stacks already made it fit. The causes' messages are now 4,096 characters JSON writes as six bytes, and the test asserts the leading message survives whole (step 3 would clip it) and each cause keeps only its code. It fails with step 2 skipped.
   **Correction to round 2's note:** steps 1–4 do not always fit without oversized bindings. An error tree whose identities are JSON-expensive (names of escaped characters, at most 20 nodes) can reach the fixed small record on its own; dropping the bindings there is still right, since the record must fit.
4. **Minor: logger tests left temporary files.** `fileLog` and the closed-stream test register a cleanup that closes the descriptor and removes the directory. A run now leaves no `event-log-*` directory (30 before and after), and the 30 left by earlier runs were removed.
5. **Minor: README promised refusal records without errors.** It now says a startup refusal carries the refusing error's full record, with tokens, keys and connection-string passwords redacted. `rg` finds no other doc with the old claim.

Non-blocking, filed: [#702](https://github.com/MitchReyno/InvenTree-Importer/issues/702) (Low, a generation another sweep settles mid-pass counts as superseded) and [#703](https://github.com/MitchReyno/InvenTree-Importer/issues/703) (Low, a redaction edge case: a query-string password is decoded twice). Both have their `TODO(#n)`.

### The class, and the rule

Rounds 2 and 3 both found regressions that could not fail against the bug they name. The rule they share: a regression test is not done until it has been run against the bug and failed. Rounds 1 and 2 had controls for most fixes; the ones without (the split, the live refusal, the forced fallback before round 2) were exactly the ones found. Every fix from round 3 on records its control here before review.

### Adversarial pass on the round 3 fixes (by hand)

The fixes change tests, a README paragraph and two TODO comments; no product code. Each changed test was run against the bug it names and failed, as listed above. The sequence test passed all 25 seeds after the change to the live scenario, and the new no-`Origin` request is a GET, which the root guard has always let through without a CSRF token.

## 2026-12-11 — PR-A review round 4 (GPT-6.2 Sol, at 110211ace): 6 blocking

1. **Important: an empty `INTAKE_LOG_LEVEL` started the server at `info`.** The spec refuses any value that names no level, and `INTAKE_LOG_LEVEL=` in an env file is a value. Only an unset variable now defaults. The unit test asserts `''` throws, and the startup test runs the web process with `'loud'` and with `''`, expecting exit 1 and one `invalid_log_level` record each. Control: the old parser fails the startup test. The launcher forwards an empty setting as `''`, so `pnpm dev` refuses it the same way.
2. **Important: the real-Fastify test never logged.** The route now has `logSerializers` for `req` and `err` and logs through `request.log` with both bindings and an `authorization` header on the request. The test asserts no serializer ran, the framework record keeps the error as its cause, and neither the header value nor any serializer output appears. Control: a `child` that calls the serializer it is given, as pino does, fails the test. Fastify's types omit `logSerializers` on route options though `fastify/lib/route.js` reads it, so the options are a variable.
3. **Important: the stalled-pipe process test could hang.** Each child is killed and reaped when its test ends, and its exit must come within 30 s of the reader starting; the deadline timer is cancelled once the child exits. Control: a 1 ms deadline fails the test with "did not exit" instead of hanging, and leaves no child running.
4. **Important: nothing tested the target-health scope failure run.** The reporter moved out of `main.ts` into `targetHealthReport` in `header/binding.ts`, unchanged, so it can be tested directly. The new test fails the scope read twice, then succeeds twice, and asserts one warning carrying the original error and code, one recovery after the first success, and every poll's `target_health`. Controls: dropping the error, and recovering after each failed poll, each fail it.
5. **Minor: the design's Match observer contract was out of date.** It now says `failed` is reported before the backoff is saved, so it does not prove the save, and a failed save throws `MatchDeferFailed` with an `AggregateError` of both failures, recorded on the scan run.
6. **Minor: two doc claims overstated.** The README names the invalid-level refusal as code-only, and ARCHITECTURE says the error handler *attempts* a 500, which still records `request_failed` when the client has gone.

### Adversarial pass on the round 4 fixes (by hand)

- Empty level: `processLogFromEnvironment` has one caller (`main.ts`, web); no test, fixture or tooling sets the variable to `''`. Later PRs that add roles reuse the same parser and inherit the rule.
- `targetHealthReport` is the same code moved: it is still built once per `main()` and passed to `scopedConnectionStatus`, so its failure state lives as long as the web process, as before. `main.ts` no longer imports `failureRun`.
- Process-test cleanup only kills a child that has not exited, and the deadline rejection only fires while the child is still running, so a passing run is unaffected (4 tests, 6.4 s).
- The serializer test logs at `error` through the request's child; the adapter keeps the cause, so the record matches what a real route failure writes.

## 2026-12-11 — PR-A review round 5 (GPT-6.2 Sol, at 922abed48): 11 blocking, loop not converging

Round 5 confirmed the round 4 fixes and found no ordinary-path credential leak. Its 11 blocking findings:

- **Findings 1–8: tests that stay green under a mutation of the behaviour they name.** This is the same class as rounds 2, 3 and 4. They cover:
  - the redaction property test, which shares the redactor's own decoder;
  - per-request record identity in the request tests;
  - the target-health poll-to-reporter wiring;
  - keyed Match recovery and its causes;
  - the process secret scan;
  - writer cap steps and payloads;
  - launcher spawn forwarding and the full record limit;
  - several error-record and refusal assertions.
- **Finding 9: status.** A malformed upgrade's record has `status: null`, where the spec and design say it has no status.
- **Finding 10: design text.** It says Rule 1 applies to the whole line, but the code redacts each value; it also cites a fallback exception the spec doesn't name.
- **Finding 11: fixture cleanup.** The env-file launcher test leaves its fixture behind.

Non-blocking:

- The renderer treats a legacy `lvl: "warning"` line as an envelope (Low).
- A static file stream that fails after its headers loses its cause (Medium).

Rounds 2–5 each found new cases of the test-strength class, so patching one case at a time is not converging. Mitch was asked how to proceed before more fixes.

### Decision and round 5 fixes

Mitch chose to narrow the bar: a test that misses a mutation blocks only if the code has that defect now. The remaining weak tests are filed together as [#705](https://github.com/MitchReyno/InvenTree-Importer/issues/705) (Testing, Medium), a checklist of findings 1, 2 and 4–8. Fixed in this PR:

- **Finding 9:** a refused upgrade's `request_completed` now leaves `status` out, matching the spec and design, and the sequence test asserts its absence. All 25 seeds pass.
- **Finding 3** (the production-path half): a PG test drives the real poll through a pool whose scope read fails, then recovers. It asserts the warning carries the original error, and that recovery comes with the next reachable poll. Control: the poll not passing its scope error fails it.
- **Finding 10:** the design now says the fixed small record leaves out the bindings, that the spec doesn't name that exception, and that `log.ts` redacts each value while whole-line redaction belongs to the saved-logs task.
- **Finding 11:** the env-file launcher test removes its fixture.

Non-blocking, filed: [#706](https://github.com/MitchReyno/InvenTree-Importer/issues/706) (Low, a legacy line renders as an envelope) and [#707](https://github.com/MitchReyno/InvenTree-Importer/issues/707) (Medium, a static stream error after headers loses its cause), each with its `TODO(#n)`.

Adversarial pass (by hand): omitting `status` changes only the refused-upgrade record. The catalogue fields are optional (`upgrade_refused` is already left out the same way), and the launcher renders fields generically, so it simply shows no status. The new PG test owns its database and stops the poll in `t.after`. The poll's first run happens on `start()`, and the second about 4 s later, inside the 10 s wait.

## 2026-12-11 — PR-A review round 6 (GPT-6.2 Sol, at 9e64fdfb2, narrowed bar): 4 blocking

All round 5 fixes confirmed.

1. **Important: Review's target-read record lost the read's cause.** `captureRead` logged the transport error, then threw a fresh `CaptureError` without it, so `prepare_target_read_failed` could not say why. `CaptureError` now takes `{ cause }`, and the read's refusal keeps the error as its cause; the public answer still carries only the code. `manualFixture` passes its `log` to `captureRead` and `registerManual`, and the PG preparation test asserts Review's record has the refusal code with a cause. Control: the refusal without a cause fails it.
2. **Minor: design's cap steps 1–2 said "deepest causes".** They act on every cause at once; design and notes now say so.
3. **Minor: task 3.4 named wrapping sites the code doesn't use.** It now names the scoped route handlers and the deliberate raw-error exceptions.
4. **Minor: TESTING.md said migration refusals carry only codes.** It now says the refusal carries the redacted error, and only the invalid-level refusal is code-only.

Adversarial pass (by hand): the cause on the read refusal reaches only logs. Capture's error handler answers a `CaptureError` with its status and code, and `wrapForeign` passes it through. Research's `captureRead` has no log and is otherwise unchanged. `rg "fail\('inventory_read_unavailable'"` finds one other site, `capture/routes.ts:197`, which refuses when no reader is configured; nothing failed there, so there is no cause to keep.

## 2026-12-11 — PR-A review round 7 (GPT-6.2 Sol, at 65ad1d243, narrowed bar): 1 blocking

All round 6 fixes confirmed.

1. **Minor: the recorder docs overstated `status` and named the wrong listener.** ARCHITECTURE and the design now say `status` is present only when an HTTP status is known, so an aborted request and a handshake refused after handoff have none. The design names the real listeners: `reply.raw`'s `finish` and `close`, plus the socket for an upgrade candidate.

Non-blocking, fixed anyway (two lines): a `HEAD /api/v1/live` with upgrade headers was marked and handed off, though Fastify answers a HEAD itself with a 404. This made its record `upgrade_refused` with no status. Marking and handoff now require a GET. A new sequence scenario sends the HEAD and asserts the 404 on the wire and a `request_completed` with status 404. Control: without the GET check, the scenario fails.

Adversarial pass (by hand): the live route is GET-only, so a GET with upgrade headers still takes the same path. A non-GET upgrade now stays plain HTTP, as every other route's request does. All 25 seeds pass with the new scenario in the generator.

## 2026-12-11 — PR-A review round 8 (GPT-6.2 Sol, at a423eec77, narrowed bar): 3 blocking

1. **Important: Review recorded preparation, issue-page and run IDs as `batch_id`.** The Review scope serves all four kinds of `:id`, and `batchContext` named every one a batch. `routeIdContext` now names the `:id` from the route pattern's segment (`batch_id`, `preparation_id`, `preparation_issue_page_id`, `run_id`). A pattern it doesn't list gets no context, never a wrong name. Capture uses the same helper; all its `:id` routes are batches. `tests/route-id-context.test.ts` reads every `:id` pattern from the Capture and Review route sources and asserts each is named for its segment, so a new route can't be misnamed silently. Control: always naming `batch_id` fails both tests. `tests/pg/log-error-record.test.ts` still passes.
2. **Minor: Rule 2 in the design described upgrade marking before the GET check.** It now gives the GET predicate for both marking and handoff, splits the endings into before and after handoff, and the task 3 outcome says every request writes one terminal record, completed or aborted.
3. **Minor: the docs said the Settings candidate is registered when its body is parsed.** It is registered once the validated replacement is admitted, before the probe. A second overlapping replacement refused with 409 is never registered, and never used. ARCHITECTURE, the design's registration table and task 3.3 now say so.

Adversarial pass (by hand): `routeIdContext` reads `routeOptions.url`, which Fastify sets for every matched route. The scoped error handlers only run for matched routes in their scope. The context is only for logs: the public answer still carries only the code.

## 2026-12-11 — PR-A review round 9 (GPT-6.2 Sol, at 0460299b6, narrowed bar): 4 blocking

1. **Important: Operator Review rethrew foreign errors raw.** A database failure there was recorded as `UnexpectedError` with no batch context. A search for every scoped `setErrorHandler` (`rg -n setErrorHandler src`) found 10 handlers plus the root one. Five are in task 3's directories and rethrew foreign errors raw: `operator-review/`, `attention/`, `header/` and `inventory/credential-routes.ts`; `records/` wrapped but without context. `media/`, `processing/routes.ts` and `agents/` belong to tasks 4 and 5, whose catch audits cover them. The fix:
   - Every task 3 scope now wraps in its own error: `OperatorReviewFailed`, `AttentionReadFailed`, `HeaderReadFailed` and `CredentialChangeFailed`.
   - `readModelError`'s wrapper now receives the request, so attention and records add `routeIdContext`.
   - Two `web-logging` regressions check that a foreign failure leads with the module's error, the named `batch_id` and the original cause: attention (a failing read) and Operator Review (a pool that refuses every connection). Each fails when its wrapper is removed. The header and Settings wrappers use the same `readModelError` path as attention.
2. **Minor: round 8's note overstated the route-ID test.** That test read only single-quoted patterns. It now reads template patterns too (Review's `start`, `cancel` and `recover`), and covers every module that adds `routeIdContext`.
3. **Minor: the task 3 outcome said every request *writes* a record.** It now says each gets one terminal classification, written subject to the level.
4. **Minor: the spec's Settings scenario said the candidate is registered when the request is read.** It now says it is registered once the validated replacement is admitted, before the probe.

Non-blocking, filed: [#719](https://github.com/MitchReyno/InvenTree-Importer/issues/719) (Low). The launcher writes decoded control characters from error text to the terminal; the site is marked `TODO(#719)`.

Adversarial pass (by hand): `wrapForeign` passes our own errors and any 4xx through, so validation 400s, Operator Review's `payload_conflict` 409 and `CaptureError` answers are unchanged. A wrapped error has no `statusCode`, so the root handler still answers `500 internal_error`, as before. The error-class codes are new log values only; no public answer carries them.

## 2026-12-11 — PR-A review round 10 (GPT-6.2 Sol, at bea498dbf, narrowed bar): 2 blocking

1. **Important: unknown API GETs vanished at `info` when the built frontend is served.** The static plugin's `/*` route also catches `/api/...` paths, so a stale client's 404 was recorded as a quiet static request (`debug`, route `/*`). The recorder takes an `unmatched` predicate. The server passes one for a request only `/*` answered under `/api/`, which is recorded at the normal level with a null route; the answer is unchanged. A new `web-logging` test uses the real static plugin: a served asset logs at `debug` under `/*`, an unknown API path logs a 404 at `info` with no route, and neither the path nor its query appears in any record. Control: without the predicate the test fails.
2. **Minor: the scan recovery summary and task 3.2.10 described the cause shape before round 1.** The design now says a pass whose backoff save fails keeps the scan run failed. The task says the defer failure throws `MatchDeferFailed` with an `AggregateError` of both failures.

Non-blocking, fixed anyway (small): a probe answer labelled JSON that isn't valid UTF-8 lost its decoder error. Decoding is now separate from parsing, and the decoder error, which does not quote the body, is kept as the cause; the parser's excerpt is still dropped. Regression: a `{ 0xff }` body gives `probe_answer_not_json` with cause `ERR_ENCODING_INVALID_ENCODED_DATA`. Control: without the cause, it fails.

Adversarial pass (by hand): `/*` is the only catch-all (`rg "'/\*'" src`). Unknown non-API paths still log quietly as static, as the spec allows. A matched API route never has `routeOptions.url === '/*'`, so it is unaffected. `loggedServer` now awaits its `extend` callback; existing callers return nothing, so they behave as before.

## 2026-12-11 — PR-A review round 11 (GPT-6.2 Sol, at 6df6f2e35, narrowed bar): 3 blocking, all documentation

1. **Minor: the scan run's reads were listed incompletely.** The design and `sweep.ts`'s comment now name the departed-request read (made only while failed requests are remembered) and the backoff-save exception.
2. **Minor: `web_startup_refused` was said always to carry the error.** An empty or invalid `INTAKE_LOG_LEVEL` refusal is code-only, because no logger exists yet; the design now says so.
3. **Minor: the class-code test was said to cover every `IntakeError` subclass.** It throws a listed set of exported classes; the design and task 1.2.5 now say so, and that TypeScript's abstract `code` covers the rest.

Non-blocking, filed: [#724](https://github.com/MitchReyno/InvenTree-Importer/issues/724) (Low). An API miss with a percent-encoded prefix is still recorded as a quiet static request; the site is marked `TODO(#724)`.

Adversarial pass (by hand): documentation and one comment only; `departedRequests` returns early with no keys, so "while any are remembered" matches the code. No code paths changed.

## 2026-12-11 — PR-A review round 12 (GPT-6.2 Sol, at 0fb1ad4e4, narrowed bar): 2 blocking, both documentation

1. **Minor: the class-code coverage still overstated the test.** It logs a listed sample of 24 instances; it does not throw them, and `MatchDeferFailed` is exported, not private. The design, task 1.2.5 and the round 1 note now say TypeScript's abstract `code` is the guarantee and the unit test checks a sample's emitted values.
2. **Minor: the startup paragraph described the migration test wrongly.** It now says what `operations.test.ts` checks on an incompatible-migration restart: the web child's bounded stderr, the API key, and the fixture's database URL. It also points to `web-process-logging.test.ts` for the real startup refusal and the password check on both streams.

Non-blocking, fixed (test only): three class-code fixtures used codes their constructors don't admit, cast with `as never`. They now use admitted codes (`research_source_unavailable`, `designation_target_unknown`, `timeout`).

Adversarial pass (by hand): documentation, plus three test fixture values; typecheck now holds without the casts, and the class-code test passes.

## 2026-12-11 — PR-A review round 13 (GPT-6.2 Sol, at 14b87861c, narrowed bar): 2 blocking, both comments

1. **Minor: the live socket's error comment said the close writes the record.** The upgrade's `request_completed` (101) is already written, and `@fastify/websocket` logs a socket error itself as a `framework_error`; the listener only cleans up. The comment and the catch audit's cleanup row now say so.
2. **Minor: new error classes separated comments from their declarations.** Round 9's script placed each class before the first `export function`, under that function's comment, in `attention/`, `records/`, `operator-review/` and `inventory/credential-routes.ts`; round 1's `CaptureFailed` sat between `CaptureError`'s comment and the class. Each comment is back on its declaration, and `errors/foreign.ts` loses a stale batch-only comment. A search of every `IntakeError` class this change touches for a comment directly above another comment found no other case.

Non-blocking, left: `log.write` drops an explicit `error: undefined` (a caught `throw undefined`) before serializing it. No path in this change throws `undefined`; filed as [#725](https://github.com/MitchReyno/InvenTree-Importer/issues/725) (Low), marked `TODO(#725)`.

Adversarial pass (by hand): comments and notes only; no code paths changed.

## 2026-12-11 — PR-A review round 14 (GPT-6.2 Sol, at 44054ce73, narrowed bar): 2 blocking, both wording

1. **Minor: the whole-line guarantee implied a reader never receives a partial line.** The writer never leaves a fragment in the stream, but a reader can receive a long line across chunks. The design and `writeWhole`'s comment now say readers frame lines on the newline, as the launcher does.
2. **Minor: `secretFromUrl`'s comment said it registers the URL.** It registers the passwords and returns the URL unchanged; the comment now says so.

**Loop convergence.** Rounds 11 to 14 found no runtime blocker. Each found one to three comment or doc claims that no longer match the code (one class: documentation drift). Instead of patching one or two per round, round 15's brief asks for a single sweep of every comment and doc claim this change adds or edits, with every mismatch listed in that round. All of them are fixed together, then the change goes to a PR.

Adversarial pass (by hand): comments and design text only; no code paths changed.

## 2026-12-11 — PR-A review round 15 (GPT-6.2 Sol, at ed84981ce): full documentation sweep, 15 blocking

The sweep checked every comment and doc claim the change adds or edits, as round 14's convergence note asked. It found no runtime blocker. It found 15 documentation mismatches, all fixed together:

1. Request records: "every request gets a record" now says one terminal classification per request that reaches `onRequest`, written subject to level, with the drain-time 503 named (proposal, design, the spec requirement, the recorder and log-controller comments).
2. `request_failed` follows an *attempted* `internal_error` answer and uses the ID that response would carry (spec, task 3).
3. WebSocket boundaries: handoff is marked just before the plugin hijacks the reply; a malformed handshake's refusal is written by `ws` to the socket, unseen by the recorder; the plugin answers a HEAD. The post-handoff text (round 16) is one statement naming `accepted()` and the socket's `close`, and the hooks' calls are written as the code makes them.
4. Whole-line writing holds while the sink stays writable, retrying `EAGAIN` without a deadline; one logger's records are not interleaved, not unrelated writers' (design, `writeWhole`).
5. The field allowlist: TypeScript refuses an undeclared field only in an inline literal; undefined fields are omitted uncounted; `level` is an override (spec, catalogue, `WriteOptions`).
6. Record caps: clipped values keep their limit plus the marker; step 4 keeps bindings; the fallback keeps `type` and `code`; the cap assumes short role and event names; VM relay framing is task 5 (PR-C); non-error values and `[unprintable value]` are described.
7. Redaction: `LogRedactor` is a separate policy reusing the capture helpers; the quoting limit and bounded escaped forms are named; the token-shape test applies only to context matches; markers name what matched; the spec scenario's token is the registered inventory token.
8. Present versus planned: the registration table is the end state with PR-B to PR-D rows; the SQL guard's allowlist; the launcher does not redact until task 6; the launcher's framing today; the catalogue covers events written through it.
9. The redaction test description lists the generator, focused registration, marker and cap tests separately; the launcher variant is task 6.
10. The renderer description covers framing and output assembly, time when it parses, aggregate children, omission counts, and the deepest stack on the main `cause` chain. Two garbled task 3.1 phrases are fixed.
11. Level forwarding is tested in separate pieces; readiness matches the `"web_ready"` substring in both launchers.
12. Match: scan recovery can come from an empty pass; drift searches are enqueued; the observer reports each attempted request (`lotId`, logged as `lot_id`); a failed backoff save ends the pass; a missing row counts as settled with no outcome.
13. Catch audit: the header probe reads status and content type; Capture's answer is the refusal envelope; the Settings wrapper covers removal; a refusal can be an issue in a successful answer; a deliberately silent class; the audit listing is pinned to b0f4ff2ca.
14. Startup: the guarded block's catch wraps in `WebStartupRefused`, earlier failures reach the logger without it (which records them as `UnexpectedError` with the original as cause, round 16), within the record caps; the migration test checks the event name and absence of the key and full URL; task 3.5 scans the restarted child's stderr and the password alone; task 3.6 names the record's fields.
15. Error classes: 34 at delivery, not 32; the guard checks direct `class … extends Error` other than `IntakeError`; the abstract `code` guarantees a string, and the snake_case literal is a convention.

Non-blocking, fixed (small): a non-OK capture or catalogue answer whose body had already failed let the cancel rejection replace the HTTP refusal. The three cancels are now best-effort, as the probe's are. Regression in `capture-read.test.ts`: an errored 502 body keeps `context.status: 502` in `inventory_read_failed`. Control: an awaited cancel fails it.

Adversarial pass (by hand): every change is text, except the three best-effort cancels. A cancel cannot change an answer already refused, and the same pattern is in `credential-routes.ts` and `header/connection.ts`. A search (`rg -n "await response\.body\??\.cancel\(\)$" src`) found ten more. Seven in task 3's directories had the same defect and are now best-effort too: `header/connection.ts` (two), `inventory/transport.ts` (the redirect refusal), `records/existing.ts` (three) and `capture/catalogue.ts` (`exactId`'s 404). `inventory/match-reads.ts` already wraps its cancel in a catch. The two in `agents/model-catalog/readers.ts` belong to task 5 (PR-C), whose catch audit covers them. Capture, catalogue, records-existing, transport and header-route tests pass (58 and the header file).

## 2026-12-11 — PR-A review round 16 (GPT-6.2 Sol, at 46780c960): 7 blocking, all documentation

Round 15's other fixes and the best-effort cancels were confirmed. The seven remaining mismatches, all fixed:

1. The proposal and `SilentLogController`'s comment now use the spec's wording: requests that reach `onRequest`, written subject to level, and `request_failed` per attempted 500 under the ID that response would carry.
2. The post-handoff lists were duplicated; there is now one paragraph. The hooks' calls are written as the code makes them (`requestRecorder(request)?.markUpgradeCandidate()`, `?.handedOff()`).
3. The field-allowlist scenario and catalogue comment say the runtime allowlist is authoritative. The catalogue comment names TypeScript's excess-property check; the spec says only that typechecking refuses many such calls (round 17: a variable with no matching property is also refused).
4. The credential guard is described as a literal-text check with its exact exclusions (`redaction/secrets.ts` and four named files); registration of a new credential reader is still a review rule.
5. The launcher's current framing check is a threshold of 65,536 UTF-16 code units, tested after each chunk (round 17), not bytes; the 1 MiB byte cap and discard are task 6 (PR-D).
6. The generator's populations are stated separately: registered values in five encodings, shape plants in three, and `ready` registered but never planted.
7. An early startup failure reaches the logger without `WebStartupRefused`, and the logger records it as `UnexpectedError` with the original as its cause.

Adversarial pass (by hand): text only; each claim was rechecked against the cited code (the hooks' calls, `SECRET_SITES_PENDING`, `ENCODINGS` and the plant cases, `createLineWriter`'s `pending.length`).

## 2026-12-11 — PR-A review round 17 (GPT-6.2 Sol, at da2501226): 5 blocking, all documentation

1. Typechecking refuses more undeclared-field calls than "object literals only" (a variable with no matching property is refused too). The spec now says typechecking refuses many such calls, not every one; the runtime allowlist is authoritative.
2. The credential guard scans `.ts` files under `src` and flags two literal spellings; the design says so.
3. The launcher's 65,536-unit check is a threshold applied after each chunk, not a hard limit; a long line whose newline arrives in the same chunk is emitted whole.
4. No focused test checks fixed markers against a key equal to `ready`. The real check is the process test whose API key `local` occurs in the `web_ready` line; the design and task 1.2.6 name it. (`ready` is registered in the generator and one unit test, but no marker is checked against it.)
5. The startup paragraph still said the guarded catch replaces the error with `new Error(code)`; it now says the catch rethrows `WebStartupRefused` with the original as its cause.

Adversarial pass (by hand): text only; checked against `sourceFiles`, `createLineWriter`, `web-process-logging.test.ts`'s `local` key and `main.ts`'s guarded catch.

## 2026-12-11 — PR-A review round 18 (GPT-6.2 Sol, at fd1e4f645): 1 wording nit, no runtime defect

The launcher paragraph now says the writer emits nonempty complete lines and flushes a nonempty remainder at stream end.

**Loop closed.** Rounds 11 to 18 found no runtime blocker, only wording drift that each rewrite partly renewed. Mitch decided that wording mismatches in plan text and comments are non-blocking from round 18. This round's one nit is fixed in the same batch, and the change goes to a PR.

## 2026-12-11 — Merge of `main` into PR-A

PR #737 conflicted with `main`, so CI could not start. Merging `origin/main` (15 commits) brought:

- **#652, the test layout by kind.** My new test files sat at `tests/` and in `tests/pg/` and `tests/process/`, which `main`'s scripts no longer run. They now live at `integration/local/events/event-log`, `unit/local/redaction/log-redaction-property`, `policy/local/errors/route-id-context`, `functional/local/events/request-recorder-sequence`, `functional/local/api/web-logging` and `web-process-logging`, `integration/pg/events/log-error-record` and `integration/process/events/log-writing`. Git's directory-rename detection had put the last two under `agents/`. Their relative paths are fixed, as are two `../support/logs.ts` imports in auto-merged files. The plan's and TESTING.md's test paths are updated; earlier round notes keep the paths they had.
- **#687's `dev/local-writer.ts`.** It writes generated runner and apply role passwords into `CREATE`/`ALTER ROLE` SQL, which the credential guard refused. `dev/` is task 4's, so the file joins the guard's pending list, and task 4.3 and the design's registration table now name it.
- **#712's impact analysis hook.** It is now required before each commit, and this merge records a pass.
- `capture/part-spec.ts`: `main`'s draft imports are kept alongside `IntakeError`.

## 2026-12-11 — PR-A review round 19 (GPT-6.2 Sol, merge commit bc2d42002): 0 blocking

The moved tests run under their tiers, and their paths resolve. Four Low findings:

1. `PartSpecError` drops the contract `CatalogueDraftError` it translates (`capture/part-spec.ts`). Filed as #739.
2. `integration/pg/events/log-error-record` has one HTTP case (functional), and `integration/local/events/event-log` holds two source-text guards (policy). Filed as #740.
3. The process test's migration-refusal check looks for the fixture owner's database URL, not the web child's API URL. Filed as #741.
4. The design said the guard exempts four sites; it now names the pending list without a count. Fixed.

## 2026-12-11 — Second merge of `main`; CI's unused-export check

CI's new `lint:unused` check (from `main`) flagged five exports that this change adds for task 4 to use: `writeResult`, `secretFromUrl`, `generatePassword`, `readSecretFile` and `rolePasswordSql`. Each now carries `@planned task 4.3` or `task 4.4`. PR-B removes those tags as it starts calling the functions. A second merge of `main` brought #733's test kit, and the operations process test now imports `until` from `@invimport/test-kit/io`. Checked at this merge: every lint step of CI's TypeScript job, typecheck, the fast suite (2,172 pass) and the operations process file (3/3).

## 2026-12-11 — PR-B (task 4): workers, media, execution, operations and dev entrypoints

### 4.1 Catch and credential-source searches

The catch search is `grep -rn "catch" intake-server/src` over task 4's directories (`db`, `dev`, `events`, `execution`, `media`, `operations`, `research`, `workers`, `processing` without `processing/match`, `review`): 227 sites, each classed in the appendix below. Outcomes:

- Absorbed work now writes a record with its error: media decode interruption (`media_decode_interrupted`), backfill read or render failure (`rendition_backfill_interrupted`, `rendition_backfill_failed`), figure render infrastructure failure (`figure_render_attempt_failed`), the lot claim, failed-group, Examine and identity-work sweeps (first PR-B commit, fixes #698), the apply child's run failure (`apply_run_failed`), the deployed dispatcher's drain failure at shutdown and the dev decoder's secondary close failure (`media_database_close_failed`).
- Stop points move to `runEntrypoint`, which writes `process_stopped` (or `development_decoder_stopped`) with the error and then the process's own fixed stop line: dev setup, fake inventory, processing, media, media worker, figure render worker, deployed dispatcher, GC, runner and deployment provisioning.
- Wrappers that dropped a foreign error now keep it as the cause: `dev/agent-writer.ts` (state read, login), `dev/target.ts`, `dev/pg-identity.ts` (non-`ENOENT` read), `dev/effects-migration.ts`, `dev/local-writer.ts` (`55P03`), `execution/ownership.service.ts` (`SELECT 1`), `execution/cutover.service.ts`, `execution/designation.service.ts`, `media/decoder-cleanup.ts`, `media/docker-decoder.ts`, `operations/pg-tools.ts` and `operations/effects-activation.service.ts:276`. The `ENOENT` decisions are unchanged.
- Deliberately unchanged: JSON-parse wrappers of state files (`dev/agent-writer.ts:43`, `dev/pg-identity.ts:98`, `dev/local-inventree.ts:21,46`), because Node's `SyntaxError` quotes part of the unparsed text and those files hold credentials not yet registered; untrusted remote bodies (`execution/server-identity.ts:39`, `execution/effects/effects-sent-body.service.ts:37`); the operator commands' refusals (`operations/effects-activation.service.ts` gate checks, `operations/designate.service.ts`), whose output is one fixed code line by contract and whose tests pin it.
- Left for follow-up as Low known issues: #743 (apply and verification outcomes drop the transport error), #744 (the local decoder owner's output is discarded), #745 (the drain drops the second lane's error), #746 (`.catch(() => null)` reads treat any failure as absence), #747 (refusals that drop their original), #748 (`reapDecoder` retries without recording). Single-site ones carry `TODO(#n)`.

Credential sources and their registration points: generated role passwords through `generatePassword()` before the statement (`dev/setup.ts`, `dev/readonly-setup.ts`, `dev/local-writer.ts`, `dev/agent-writer.ts`); the stored agent-writer URL through `secretFromUrl` when read; the deployment API password through `readMountedSecret` when read; the dev state file and the runner config through `registerConfigSecrets` right after parsing; the apply child's IPC input through `registerConfigSecrets` before it opens its database; channel secrets and local inventory tokens through `registerSecret` when made or read. No source file but `redaction/secrets.ts` writes `PASSWORD '` or reads `/run/secrets`, and the event-log guard test now has no allowlist.

### Departures from the plan

- `applyPendingIdentityWork` takes no `EventLog`. It now throws `IdentityWorkFailed` with the failures as its cause (an `AggregateError` for more than one), and the session worker's sweep logs that, so the function needs no log of its own.
- The media `EventLog` is an optional field of the existing option bags (`MediaCommandOptions.log`, `BackfillOptions.log`, `RenderConsumerOptions.log`, `renderFigureStep`'s last parameter), defaulting to `discardLog()`. `drainMedia` takes it as a required parameter. This keeps about 80 test callers unchanged; every production caller passes its process's log.
- The decoder owner's startup failure is no longer a `local_decoder_owner_failed` line. The elector rejects with `LocalDecoderOwnerFailed` (code `local_decoder_owner_failed`), whose cause is rebuilt from the owner's bounded report, so whoever logs the rejection keeps the report. `stopReport` redacts each field before clipping it, and `stopEventLine` is gone: the dev decoder writes a `development_decoder_stopped` record, then its one-line summary.
- `raw_output_parameter_logging_unset` carries `database_role`, because `role` is the envelope's field.
- `runEntrypoint` and `process_stopped` are new: one helper gives every migrated entrypoint the same order (record, then fixed stop line, then exit code), including the refusal of an invalid `INTAKE_LOG_LEVEL`.
- `registerConfigSecrets` walks parsed config by key (`…Url` through `secretFromUrl`; keys naming a secret, token, credential or password through `registerSecret`), so the dev state, runner config and apply IPC input share one rule. `readMountedSecret` is the one reader of `/run/secrets`.
- The operations commands (`designate`, `effects-activation`, `operations`, `retained-apply`) keep their own catch and write no stop record: their stderr is one fixed refusal line by contract. Their lines move to `writeResult` and `writeMarker` with identical bytes. `writeResult` now takes any result object, redacting every value except `event`, so the GC result (no `event`) keeps its bytes too.
- The figure render outcomes (`figure_render`, `renditions_backfilled`, `renditions_skipped_mismatch`) move from stdout JSON to stderr records. `tests/media/figure-renders.functional.test.ts` merges both streams into one buffer, so it passes unchanged; it does not check which stream a record is on. `tooling/tests/dev-log-format.test.cjs` still feeds the formatter a flat stop line; the formatter is PR-D's (task 6), which updates that fixture.
- 4.3's provisioning tests: `tests/redaction/credential-sources.test.ts` covers the generated password through `ensureAgentWriter` with a pool that refuses quoting it, and the dev state and runner config registrations. Setup, read-only setup and the local writer use the same `generatePassword()` and `rolePasswordSql`, and provisioning's `readMountedSecret` reads a fixed path, so those are covered through the shared helpers rather than each entrypoint. The apply child's level travels in `WorkerInput.logLevel`; `src/execution/apply-child-log.functional.test.ts` covers the exit-cause record and credential registration through the real fork, and that an invalid level stops the supervisor before it claims the writer. No apply event is level-dependent yet, so the level's effect in the child has no output to assert.
- 4.5: no deployment or development doc names the stream of a moved line, so `tooling/deployment/README.md` needs no change.

### Adversarial pass before review round 1 (by hand)

What the change does: the parts listed under 4.1 and the departures above. What was tried, and what it found:

- Every place a decoder owner's failure can surface. The report now lives only in `LocalDecoderOwnerFailed`'s cause, so each caller of `withDecoderAdmission` must log the rejection: the media worker and drain (lane failure → stop record), backfill (`rendition_backfill_failed`) does, and a figure render's admission rejection reaches the drain's or the consumer's stop record (`figure_render_attempt_failed` is only for failures after a render is claimed). Agents' image tools (`withWaitingAdmission`) are task 5's: **open item for PR-C**, log the rejection's cause there.
- The owner fork's `'error'` rejected with the raw foreign error; it is now `LocalDecoderOwnerFailed` with the error as its cause.
- A stop on an error whose `message` is `null` or `undefined` (#488): `stopReport` now reads only string fields, a non-string message becomes `unreadable message` in both the summary and the owner's IPC report (which the elector would otherwise refuse, losing the report), and a non-string stack is skipped. With `stopEventLine` gone, the record goes through `errorRecord`. Fixes #488; regression test added.
- The render failure record was named `figure_render_retrying` but is also written on the attempt that exhausts the retries and settles `failed`; renamed `figure_render_attempt_failed`.
- Outcome records at idle: `figure_render` is written only for non-idle outcomes in both the drain and the consumer.
- Key walk of `registerConfigSecrets` over the dev state, runner config and apply IPC input: every URL key ends in `Url`; the claim token, profile credential and channel secret match the credential key rule; the dev state holds no nested tokens.
- Event order on stop: each entrypoint writes the record, then its fixed line, then sets the exit code; the apply child writes synchronously before `process.exit(1)`. The supervisor may relay the child's last record after the runner has seen the child exit; only the order of two stderr lines differs.
- Consumers of the fixed stop lines and results: no script or test reads the stop lines' exact bytes; the operations commands' refusal lines are byte-identical and pinned by their tests; `runnerReadyLine` lost its newline, which `writeMarker` adds.

### Verification at the PR-B working tree

- `pnpm typecheck:intake`, `pnpm lint:readability`, `pnpm lint:unused`, `pnpm lint:tests`, `pnpm test:known-issues`: pass.
- `pnpm test` (intake fast suite): 1687 pass, 0 fail.
- Individual PG files with the decoder image built from this tree: `media.test.ts`, `media-backfill.test.ts`, `question-figures.test.ts`, `designation.test.ts`, `executor.test.ts` (PG), `effects-activation.test.ts` (PG), `operations.test.ts` (PG), `media-startup-authority.test.ts`, `dev-local-writer.test.ts`: all pass.
- Individual process files: `executor.test.ts`, `figure-renders.test.ts`, `effects-activation.test.ts`, `operations.test.ts`, `dbos.test.ts`, `processing.test.ts`: 49 pass. The serial dev tiers (`dev-stack`, `dev-environment`) are left to CI.
- Mutation checks: dropping the cause in a sweep, clipping before redacting in `stopReport` (unit and real election path), and removing each registration point (apply IPC, dev state, runner config, `generatePassword`) each fail their test.

### Appendix: PR-B catch audit

Source list: `b-catches.txt` (227 sites; paths relative to `intake-server/src`). Worktree read at `feat/structured-intake-logging-workers` HEAD 9968f8ff7. One primary class per row; flags follow in the reason:
**RAW** = decides on a raw error code/message or foreign type; **drops cause** = a wrapper discards the original error.

Conventions used:

- A catch that turns an *untrusted remote reply or stored byte* that fails validation into a domain outcome (`unavailable`, `unreadable`, `false`, `null`) is **deliberately silent**: the bytes are retained as evidence, so nothing is lost. (These are the bulk of `execution/`.)
- A catch that turns a *transport/health failure* into a durable checkpoint outcome (`transport_loss`, `proven_not_sent`, verification `unavailable`) is **propagated (drops cause)**: the outcome is recorded and reported, but the underlying error (network code, lock-loss reason) is gone. These are good candidates for a `warn` record even though they are not strictly "absorbed".
- `main().catch` handlers that write a line to stderr are **logging point** (stderr), whether or not they print the error.

#### db/

##### db/database.ts

| line | class                                         | reason                                                                                                                                                                                             |
| ---- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 16   | propagated                                    | unwraps `DrizzleQueryError` to its pg cause and rethrows; **RAW** (`instanceof DrizzleQueryError`) — deliberately drops Drizzle's SQL-bearing wrapper                                              |
| 45   | unsure (absorbed work vs deliberately silent) | pool `'error'` listener swallows idle-client errors (connection drop) with no record; comment says apply owns lock loss. A dropped idle connection is something a developer would want to see once |
| 69   | propagated                                    | prewarm `'error'` listener stores first lost-client error; rethrown after closing                                                                                                                  |
| 165  | cleanup                                       | ignores errors while closing a connection; waits for `end` or deadline                                                                                                                             |
| 220  | cleanup                                       | protocol-cancel socket errors ignored (best effort)                                                                                                                                                |
| 236  | deliberately silent                           | `'error'` listener only marks client broken; the in-flight query rejects with the error and propagates via line 242                                                                                |
| 242  | propagated                                    | ROLLBACK then rethrow                                                                                                                                                                              |
| 244  | cleanup                                       | ROLLBACK failure ignored after another failure                                                                                                                                                     |

#### dev/

##### dev/agent-writer.ts

| line | class                    | reason                                                                                                                             |
| ---- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| 24   | propagated (drops cause) | ENOENT → `undefined` (absent); anything else → `private_agent_writer_required` without cause; **RAW** `code === 'ENOENT'`          |
| 42   | propagated (drops cause) | JSON parse/read failure → `invalid_agent_writer_state`                                                                             |
| 119  | propagated (drops cause) | login/binding check failure → `agent_writer_login_failed`; also swallows the `agent_writer_binding_mismatch` thrown inside the try |

##### dev/target.ts

| line | class                    | reason                                                            |
| ---- | ------------------------ | ----------------------------------------------------------------- |
| 61   | propagated (drops cause) | bad URL → `invalid_development_target_origin` (config validation) |

##### dev/docker-cli.ts

| line | class               | reason                                                                                                                                               |
| ---- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 24   | deliberately silent | `access` miss on one app bundle → try next; final failure throws `docker_not_found_set_DOCKER_BIN`                                                   |
| 148  | propagated          | daemon-down → typed `dockerNotRunning` (drops cause); else rethrow; **RAW** decides on docker stderr text (`dockerDaemonDown(commandOutput(error))`) |

##### dev/pg-identity.ts

| line | class                    | reason                                                                                                  |
| ---- | ------------------------ | ------------------------------------------------------------------------------------------------------- |
| 58   | propagated (drops cause) | ENOENT → undefined; else `private_owned_state_required` without cause; **RAW** ENOENT (named in design) |
| 98   | propagated (drops cause) | JSON parse → `invalid_owned_service_state`                                                              |

##### dev/setup.ts

| line | class               | reason                                                                                               |
| ---- | ------------------- | ---------------------------------------------------------------------------------------------------- |
| 184  | deliberately silent | ENOENT on `app.json` means no state yet → create; else rethrow; **RAW** ENOENT                       |
| 246  | logging point       | `main().catch` writes `setupRefusal(error)` to stderr (snake_case message only; stack/cause dropped) |

##### dev/fake-main.ts

| line | class         | reason                                                                           |
| ---- | ------------- | -------------------------------------------------------------------------------- |
| 22   | logging point | stderr fixed line "Owned development inventory stopped."; error dropped entirely |

##### dev/media-main.ts

| line | class         | reason                                                                                                                   |
| ---- | ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| 31   | propagated    | drain failure kept, rethrown after close                                                                                 |
| 36   | propagated    | close failure rethrown only if drain didn't fail; otherwise the close error is silently dropped (secondary failure lost) |
| 46   | logging point | stderr `stopEventLine('development_decoder_stopped', stopReport)` + summary                                              |

##### dev/local-inventree.ts

| line | class                    | reason                                       |
| ---- | ------------------------ | -------------------------------------------- |
| 21   | propagated (drops cause) | JSON parse → `invalid_local_inventree_state` |
| 46   | propagated (drops cause) | JSON parse → `invalid_local_inventree_state` |

##### dev/retained-grants.ts

| line | class                       | reason                                                                                                                                           |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 38   | converted to public refusal | bind failure → returned refusal code string (message if snake_case, else `claim_location_bind_refused`) printed by setup; original error dropped |

##### dev/processing-main.ts

| line | class               | reason                                                                  |
| ---- | ------------------- | ----------------------------------------------------------------------- |
| 62   | deliberately silent | `delay` abort on stop signal                                            |
| 71   | logging point       | stderr fixed "Synthetic development processing stopped."; error dropped |

##### dev/effects-migration.ts

| line | class                    | reason                                                 |
| ---- | ------------------------ | ------------------------------------------------------ |
| 41   | propagated (drops cause) | `access` W_OK failure → `development_state_unwritable` |

##### dev/local-writer.ts

| line | class                    | reason                                                                                       |
| ---- | ------------------------ | -------------------------------------------------------------------------------------------- |
| 34   | deliberately silent      | `exists()` — any `access` error → false (also maps EACCES etc. to "absent"; no ENOENT check) |
| 53   | cleanup                  | `readdir` failure → no temporaries to remove                                                 |
| 205  | propagated (drops cause) | `55P03` → `local_writer_setup_busy` without cause; else rethrow; **RAW** `code === '55P03'`  |
| 221  | cleanup                  | advisory-unlock failure kept only to destroy the client via `release(err)`; never reported   |
| 227  | cleanup                  | `RESET lock_timeout` failure ignored                                                         |

#### events/

##### events/error-record.ts

| line | class               | reason                                                                   |
| ---- | ------------------- | ------------------------------------------------------------------------ |
| 53   | deliberately silent | throwing getter on a logged error → field omitted (serializer hardening) |
| 71   | deliberately silent | hostile prototype → no class name                                        |
| 162  | deliberately silent | unprintable value → placeholder string                                   |

##### events/settled.ts

| line | class      | reason                                                                                                          |
| ---- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| 11   | propagated | the `settled` mechanism itself: routes escapes to the caller's `onEscape` (each use site classified separately) |

##### events/log.ts

| line | class               | reason                                                                                                                                                    |
| ---- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 338  | deliberately silent | EAGAIN on a full pipe → wait and retry; else rethrow; **RAW** `code !== 'EAGAIN'`                                                                         |
| 376  | deliberately silent | sink write failure marks the logger broken and drops later lines; the logger cannot log its own failure (unsure whether a one-time stderr note is wanted) |

(`digest.ts` had no matches in the list.)

#### execution/

##### execution/apply.service.ts

| line | class                    | reason                                                                                                                                  |
| ---- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| 182  | propagated (drops cause) | `health()` failure → checkpoint `proven_not_sent`, return null; the health error (lock/connection loss reason) is lost — warn candidate |
| 195  | propagated (drops cause) | send/body failure → checkpoint `transport_loss`; transport error lost — warn candidate                                                  |
| 218  | deliberately silent      | create reply fails output contract → certainty stays `unknown`; reply bytes retained                                                    |
| 305  | deliberately silent      | precondition reply unparsable → preconditions false, stop; reply retained                                                               |

##### execution/server-identity.ts

| line | class                    | reason                                            |
| ---- | ------------------------ | ------------------------------------------------- |
| 39   | propagated (drops cause) | parse failure → `IdentityReadError` without cause |

##### execution/response.ts

| line | class               | reason                         |
| ---- | ------------------- | ------------------------------ |
| 24   | cleanup             | reader cancel on timeout       |
| 44   | cleanup             | reader cancel in finally       |
| 71   | deliberately silent | non-JSON 404 body → not "gone" |

##### execution/cutover-bind.service.ts

| line | class                    | reason                                                                                            |
| ---- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| 100  | propagated (drops cause) | any witness read error → null → `earlier_gate_witness_missing`; conflates EACCES/EIO with absence |

##### execution/cutover.service.ts

| line | class                    | reason                                                            |
| ---- | ------------------------ | ----------------------------------------------------------------- |
| 201  | propagated (drops cause) | `reconcileWitnesses` failure → `claim_location_witnesses_refused` |

##### execution/supervisor.ts

| line | class               | reason                                                                            |
| ---- | ------------------- | --------------------------------------------------------------------------------- |
| 67   | deliberately silent | early no-op handler so `completed` is never unhandled; the caller still awaits it |

##### execution/worker-main.ts

| line | class                    | reason                                                                                                                                                                                        |
| ---- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20   | logging point            | `settled` escape → `console.error(error)` then `process.exit(1)`                                                                                                                              |
| 62   | propagated (drops cause) | apply-child failure → `exitCode = 1` only; supervisor turns it into `apply_interrupted_inspect_original_run`; the child's error is never written anywhere — must convert (worker stop record) |

##### execution/cutover-policy.service.ts

| line | class               | reason                                                          |
| ---- | ------------------- | --------------------------------------------------------------- |
| 138  | deliberately silent | ENOENT → gate not visible (false); else rethrow; **RAW** ENOENT |
| 150  | deliberately silent | ENOENT → no writer claim (false); else rethrow; **RAW** ENOENT  |

##### execution/ownership.service.ts

| line | class                    | reason                                                                                               |
| ---- | ------------------------ | ---------------------------------------------------------------------------------------------------- |
| 94   | propagated               | unlink temp then rethrow; if `unlink` itself throws, it replaces the rename error (original lost)    |
| 281  | propagated (drops cause) | client `'error'` → `alive = false`; next `check()` throws `writer_connection_lost` without the error |
| 304  | propagated (drops cause) | `SELECT 1` failure → `writer_connection_lost`                                                        |
| 315  | cleanup                  | `client.end()` on close                                                                              |

##### execution/verification.service.ts

| line | class                    | reason                                                                                              |
| ---- | ------------------------ | --------------------------------------------------------------------------------------------------- |
| 92   | propagated (drops cause) | read/transport failure → recorded verification `unavailable`; transport error lost — warn candidate |
| 115  | deliberately silent      | malformed reply kept as evidence                                                                    |

##### execution/designation.service.ts

| line | class                    | reason                                                   |
| ---- | ------------------------ | -------------------------------------------------------- |
| 67   | propagated (drops cause) | `readCurrentUser` failure → `writer_identity_unreadable` |

##### execution/attachments/part-attachment-apply.service.ts

| line | class               | reason                                                                                       |
| ---- | ------------------- | -------------------------------------------------------------------------------------------- |
| 75   | deliberately silent | metadata reply fails validation → `missing_or_changed`/`unavailable` outcome; reply retained |
| 274  | deliberately silent | destination reply invalid → `'stop'`                                                         |

##### execution/attachments/stock-attachment-apply.service.ts

| line | class               | reason                               |
| ---- | ------------------- | ------------------------------------ |
| 126  | deliberately silent | destination reply invalid → `'stop'` |

##### execution/attachments/attachment-apply.service.ts

| line | class                    | reason                                                             |
| ---- | ------------------------ | ------------------------------------------------------------------ |
| 48   | propagated (drops cause) | `health()` failure → checkpoint `proven_not_sent` — warn candidate |
| 79   | propagated (drops cause) | send failure → checkpoint `transport_loss` — warn candidate        |
| 100  | deliberately silent      | incomplete receipt → certainty unknown                             |
| 147  | deliberately silent      | lookup reply not attributable → recorded verification outcome      |
| 175  | deliberately silent      | downloaded file fails identity check → unverified                  |
| 281  | deliberately silent      | stock reply mismatch/invalid → skip that attachment (`continue`)   |

##### execution/effects/stock-scan.ts

| line | class               | reason                               |
| ---- | ------------------- | ------------------------------------ |
| 41   | deliberately silent | unparsable scan reply → `unreadable` |
| 60   | deliberately silent | bad pk → `unreadable`                |
| 73   | deliberately silent | bad journalled spec → null           |
| 86   | deliberately silent | conflict body unparsable → null      |
| 104  | deliberately silent | bad journalled spec → null           |
| 124  | deliberately silent | item read unparsable → null          |

##### execution/effects/effects-index.service.ts

| line | class  | reason                                                                                                                                                                                                 |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 199  | unsure | `requirePriorRecord` → false on any throw: intended for `prior_record_unconfirmed` (domain), but it also turns database read failures into "reuse not usable" with no record — candidate absorbed work |

##### execution/effects/effects-apply.service.ts

| line | class               | reason                                                   |
| ---- | ------------------- | -------------------------------------------------------- |
| 263  | deliberately silent | reply invalid → assessment `unavailable`; reply retained |

##### execution/effects/effects-preconditions.service.ts

| line | class               | reason                             |
| ---- | ------------------- | ---------------------------------- |
| 52   | deliberately silent | precondition reply invalid → false |
| 62   | deliberately silent | `validatePartSpec` refusal → false |

##### execution/effects/effects-evidence.ts

| line | class               | reason                            |
| ---- | ------------------- | --------------------------------- |
| 15   | deliberately silent | invalid pk skipped among siblings |
| 111  | deliberately silent | loose evidence → not confirmed    |

##### execution/effects/effects-request.service.ts

| line | class                    | reason                                                           |
| ---- | ------------------------ | ---------------------------------------------------------------- |
| 72   | propagated (drops cause) | `health()` failure → retained `proven_not_sent` — warn candidate |
| 89   | propagated (drops cause) | send failure → retained `transport_loss` — warn candidate        |
| 117  | deliberately silent      | reply output validation fails → uncertainty retained             |

##### execution/effects/stage-effects-apply.service.ts

| line | class               | reason                                          |
| ---- | ------------------- | ----------------------------------------------- |
| 173  | deliberately silent | destination reply invalid → `unavailable` state |
| 479  | deliberately silent | reply invalid → assessment `unavailable`        |
| 496  | deliberately silent | `samePk` parse → false                          |
| 573  | deliberately silent | image read invalid → recorded assessment        |

##### execution/effects/effects-sent-body.service.ts

| line | class                    | reason                                                               |
| ---- | ------------------------ | -------------------------------------------------------------------- |
| 37   | propagated (drops cause) | stored request bytes unparsable → `verification_binding_unavailable` |

#### media/

##### media/routes.ts

| line | class              | reason                                            |
| ---- | ------------------ | ------------------------------------------------- |
| 146  | deliberate refusal | bad percent-encoding → 400 `invalid_upload_label` |

##### media/drain.ts

| line | class               | reason                            |
| ---- | ------------------- | --------------------------------- |
| 56   | deliberately silent | `delay` abort on stop             |
| 59   | propagated          | aborts the sibling lane, rethrows |

##### media/dispatcher-main.ts

| line | class               | reason                                                                                       |
| ---- | ------------------- | -------------------------------------------------------------------------------------------- |
| 20   | deliberately silent | ENOENT → no stale socket; else rethrow; **RAW** ENOENT                                       |
| 39   | cleanup             | drain failure on SIGTERM/SIGINT → `exitCode = 1` only; error dropped — candidate stop record |

##### media/inputs.ts

| line | class              | reason                                                                                                         |
| ---- | ------------------ | -------------------------------------------------------------------------------------------------------------- |
| 91   | deliberate refusal | `MediaInputUnavailableError` → typed `blocked` result (`media_not_ready`/`media_input_capacity`); else rethrow |
| 152  | deliberate refusal | same as 91                                                                                                     |

##### media/blob-store.ts

| line | class               | reason                                                                       |
| ---- | ------------------- | ---------------------------------------------------------------------------- |
| 80   | deliberately silent | EEXIST on mkdir → existing dir is checked next; **RAW** EEXIST               |
| 162  | deliberately silent | EEXIST on link → dedupe against existing bytes; else rethrow; **RAW** EEXIST |
| 174  | cleanup             | staging unlink, ENOENT ignored; else rethrow; **RAW** ENOENT                 |
| 190  | deliberately silent | ENOENT → `has()` false; **RAW** ENOENT                                       |
| 238  | propagated          | close fd then rethrow                                                        |
| 300  | deliberately silent | ENOENT → already collected; **RAW** ENOENT                                   |

##### media/dispatcher-client.ts

| line | class               | reason                                                                                    |
| ---- | ------------------- | ----------------------------------------------------------------------------------------- |
| 39   | deliberately silent | `DecoderDispatcherBusyError` → retry until deadline (expected backpressure); else rethrow |
| 69   | propagated          | `settled` escape → `res.destroy()`, `reject(error)`                                       |
| 88   | propagated          | destroy response, reject                                                                  |
| 99   | propagated          | request `'error'` → reject                                                                |
| 125  | propagated          | response `'error'` → reject                                                               |
| 143  | propagated          | request `'error'` → reject                                                                |
| 165  | propagated          | response `'error'` → reject                                                               |
| 172  | propagated          | request `'error'` → reject                                                                |
| 179  | propagated          | destroy agent, rethrow                                                                    |

##### media/decoder-cleanup.ts

| line | class                    | reason                                                                               |
| ---- | ------------------------ | ------------------------------------------------------------------------------------ |
| 24   | absorbed work            | `docker rm` failure → check/ retry forever every 1s; the error is never recorded     |
| 31   | absorbed work            | engine unreachable while confirming → retry; error dropped                           |
| 56   | propagated (drops cause) | rm failure → `decoder_owner_cleanup_unconfirmed` if still listed, else silently fine |

##### media/local-dispatcher-main.ts

| line | class               | reason                                                                                                                  |
| ---- | ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| 22   | deliberately silent | SQLite `errcode 5` (SQLITE_BUSY) → another owner holds the lock; else rethrow; **RAW** `errcode !== 5`                  |
| 31   | deliberately silent | ENOENT → no stale socket; **RAW** ENOENT                                                                                |
| 74   | logging point       | sends `ownerFailureMessage(error)` over IPC; launcher writes `ownerFailureLine` to its stderr (local-launcher.ts:76–78) |
| 82   | cleanup             | IPC send failure ignored; electing process records the exit                                                             |

##### media/local-launcher.ts

| line | class               | reason                                                                                                                                                 |
| ---- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 27   | deliberately silent | ENOENT → default 1 slot; **RAW** ENOENT                                                                                                                |
| 69   | propagated          | child `'error'` → reject                                                                                                                               |
| 107  | deliberately silent | ENOENT/ECONNREFUSED → no owner yet, elect one; ECONNRESET → retry; else rethrow; ends in `null` at deadline with the last error dropped; **RAW** codes |

##### media/edit.ts

| line | class              | reason                                             |
| ---- | ------------------ | -------------------------------------------------- |
| 143  | deliberate refusal | recipe out of bounds → 409 `invalid_recipe_source` |

##### media/store-binding.ts

| line | class               | reason                                                          |
| ---- | ------------------- | --------------------------------------------------------------- |
| 52   | deliberately silent | EEXIST → marker exists, verify it; else rethrow; **RAW** EEXIST |

##### media/render-worker-main.ts

| line | class         | reason                                                        |
| ---- | ------------- | ------------------------------------------------------------- |
| 67   | logging point | stderr fixed "Figure render consumer stopped…"; error dropped |

##### media/figure-render-consumer.ts

| line | class               | reason                                                    |
| ---- | ------------------- | --------------------------------------------------------- |
| 66   | propagated          | listener `'error'` stored as `lost`, wakes loop, rethrown |
| 72   | propagated          | LISTEN failure → discard client, throw `lost ?? error`    |
| 98   | deliberately silent | `delay` abort                                             |
| 106  | deliberately silent | `delay` abort                                             |
| 116  | cleanup             | UNLISTEN failure ignored                                  |

##### media/worker-main.ts

| line | class         | reason                                              |
| ---- | ------------- | --------------------------------------------------- |
| 44   | logging point | stderr fixed "Media worker stopped…"; error dropped |

##### media/decoder-dispatcher.ts

| line | class                       | reason                                                                                    |
| ---- | --------------------------- | ----------------------------------------------------------------------------------------- |
| 73   | absorbed work               | `settled` escape → `res.destroy()` only; error dropped (design: settled escapes must log) |
| 165  | converted to public refusal | decode failure → HTTP 502 to the dispatcher client; error dropped                         |

##### media/region-crops.ts

| line | class               | reason                                                    |
| ---- | ------------------- | --------------------------------------------------------- |
| 36   | deliberately silent | ENOENT → cache miss, render; else rethrow; **RAW** ENOENT |

##### media/image-selection-edit.ts

| line | class              | reason                                   |
| ---- | ------------------ | ---------------------------------------- |
| 115  | deliberate refusal | bad layout → 409 `invalid_recipe_source` |

##### media/gc-main.ts

| line | class         | reason                                                                 |
| ---- | ------------- | ---------------------------------------------------------------------- |
| 34   | logging point | stderr fixed "Media collection refused or interrupted…"; error dropped |

##### media/backfill.ts

| line | class         | reason                                                                                                   |
| ---- | ------------- | -------------------------------------------------------------------------------------------------------- |
| 219  | absorbed work | blob read failure → `BlobCorruptError` ⇒ `skipped_mismatch`, else `interrupted` (retried); error dropped |
| 234  | absorbed work | render failure → `interrupted`, retried; error dropped                                                   |
| 294  | absorbed work | any backfill failure → `'interrupted'`, decoding continues; error dropped                                |

##### media/docker-decoder.ts

| line | class                    | reason                                                    |
| ---- | ------------------------ | --------------------------------------------------------- |
| 45   | propagated (drops cause) | `docker create` failure → reap, `decoder_interrupted`     |
| 74   | deliberately silent      | stdin EPIPE when the child exits early; exit code decides |
| 77   | propagated               | child `'error'` → reject                                  |
| 80   | propagated               | reap, rethrow                                             |

##### media/worker.ts

| line | class         | reason                                                                                                              |
| ---- | ------------- | ------------------------------------------------------------------------------------------------------------------- |
| 300  | absorbed work | busy → defer (expected); any other failure → published as decode `interrupted`; the infrastructure error is dropped |

##### media/figure-renders.ts

| line | class               | reason                                                                                       |
| ---- | ------------------- | -------------------------------------------------------------------------------------------- |
| 518  | absorbed work       | busy → defer (expected); other render failure → `settleAttemptFailed` (retry); error dropped |
| 634  | deliberately silent | `RequeueDeferred` (blob lock taken) → 0; else rethrow                                        |

#### operations/

##### operations/readiness.ts

| line | class                       | reason                                                                                                |
| ---- | --------------------------- | ----------------------------------------------------------------------------------------------------- |
| 33   | converted to public refusal | any DB/config error → 503 `readiness_unavailable`; error dropped (comment: never publishes DB errors) |

##### operations/effects-activation.service.ts

| line | class                    | reason                                                                                                    |
| ---- | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| 164  | propagated               | fence failure → unlink written configs, rethrow                                                           |
| 167  | cleanup                  | unlink failure ignored                                                                                    |
| 220  | propagated               | destroy client, rethrow                                                                                   |
| 233  | cleanup                  | unlock failure → end session                                                                              |
| 239  | propagated               | release, rethrow                                                                                          |
| 276  | propagated (drops cause) | non-refusal probe error → `effects_runner_database_unreachable`                                           |
| 283  | cleanup                  | `client.end()` ignored                                                                                    |
| 388  | propagated (drops cause) | realpath failure → null → `effects_runner_configuration_directory_refused`                                |
| 551  | propagated (drops cause) | → `effects_gate_volume_mismatch`                                                                          |
| 569  | propagated (drops cause) | → `effects_gate_activation_changed`                                                                       |
| 576  | propagated (drops cause) | → `effects_gate_volume_mismatch`                                                                          |
| 583  | propagated (drops cause) | → `effects_gate_not_writable`                                                                             |
| 596  | propagated (drops cause) | realpath failure → null → `effects_gate_volume_mismatch`                                                  |
| 635  | propagated (drops cause) | → `effects_runner_configuration_invalid`                                                                  |
| 660  | propagated               | EROFS/EACCES/EPERM → `effects_runner_configuration_unwritable` (drops cause); else rethrow; **RAW** codes |
| 663  | cleanup                  | unlink of the other config ignored                                                                        |
| 744  | deliberately silent      | ENOENT → absent; else rethrow; **RAW** ENOENT                                                             |
| 806  | propagated               | EEXIST → `changed` (drops cause); else restore and rethrow; **RAW** EEXIST                                |
| 812  | cleanup                  | restore link ignored                                                                                      |
| 851  | deliberately silent      | unparsable activation → not the same                                                                      |

##### operations/quiescence.ts

| line | class               | reason                                   |
| ---- | ------------------- | ---------------------------------------- |
| 34   | deliberately silent | ENOENT → no writer claim; **RAW** ENOENT |

##### operations/archive.service.ts

| line | class      | reason                                                                                                                           |
| ---- | ---------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 77   | propagated | ENOENT + referenced → `archive_blob_missing` with `{ cause }`; unreferenced → null; else rethrow; **RAW** ENOENT on `store.read` |
| 204  | propagated | ROLLBACK, rethrow                                                                                                                |
| 205  | cleanup    | ROLLBACK ignored                                                                                                                 |
| 289  | propagated | ROLLBACK, rethrow                                                                                                                |
| 290  | cleanup    | ROLLBACK ignored                                                                                                                 |

##### operations/designate-input.ts

| line | class                    | reason                                                                                        |
| ---- | ------------------------ | --------------------------------------------------------------------------------------------- |
| 44   | propagated (drops cause) | token file read failure → `designation_token_file_refused`; deliberate (cause names the path) |

##### operations/retained-apply-main.ts

| line | class         | reason                                                     |
| ---- | ------------- | ---------------------------------------------------------- |
| 23   | logging point | stderr `retained_apply_upgrade_refused <code>` (code only) |

##### operations/deployment-provision.service.ts

| line | class         | reason                                              |
| ---- | ------------- | --------------------------------------------------- |
| 35   | logging point | stderr `deployment_provision_failed`; error dropped |

##### operations/effects-activation-main.ts

| line | class         | reason                                                        |
| ---- | ------------- | ------------------------------------------------------------- |
| 83   | logging point | stderr JSON `effects_activation_refused` with code / blockers |

##### operations/designate-main.ts

| line | class         | reason                                      |
| ---- | ------------- | ------------------------------------------- |
| 62   | logging point | stderr `designationRefusalLine` (code only) |

##### operations/main.ts

| line | class         | reason                                          |
| ---- | ------------- | ----------------------------------------------- |
| 40   | logging point | stderr JSON `operations_refused`; error dropped |

##### operations/designate.service.ts

| line | class                       | reason                                                                                                                                                                                             |
| ---- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200  | converted to public refusal | ENOENT → false; else `DesignationRefusal('designation_gate_refused')` (drops cause); **RAW** ENOENT                                                                                                |
| 248  | converted to public refusal | `TokenEchoError` → `designation_token_echoed`; else `designation_server_unreadable` (drops cause, deliberately)                                                                                    |
| 278  | converted to public refusal | gateLocation failure → null → `designation_exists`; conflates I/O failure with mismatch                                                                                                            |
| 315  | converted to public refusal | DB trigger message (`deployment_origin_bound_to_another_target`, `claim_root_bound_to_another_target`, migration 0069) → `DesignationRefusal`; else rethrow; **RAW** decides on pg error `message` |
| 380  | deliberately silent         | ENOENT → null; **RAW** ENOENT                                                                                                                                                                      |
| 422  | converted to public refusal | any gate check failure → `designation_gate_refused` (drops cause)                                                                                                                                  |
| 431  | deliberately silent         | EEXIST → existing dir checked next; **RAW** EEXIST                                                                                                                                                 |
| 449  | converted to public refusal | → `designation_gate_refused` (drops cause)                                                                                                                                                         |
| 482  | converted to public refusal | activation publish failure → `designation_gate_refused` (drops cause)                                                                                                                              |

##### operations/pg-tools.ts

| line | class                    | reason                                  |
| ---- | ------------------------ | --------------------------------------- |
| 71   | propagated (drops cause) | terminate child, `postgres_tool_failed` |
| 73   | cleanup                  | await exit, ignore                      |

#### research/

##### research/broker.ts

| line | class      | reason                                                            |
| ---- | ---------- | ----------------------------------------------------------------- |
| 72   | propagated | non-`ResearchError` → `research_request_invalid` with `{ cause }` |

##### research/child-transport.ts

| line | class                    | reason                                                                |
| ---- | ------------------------ | --------------------------------------------------------------------- |
| 129  | cleanup                  | `close()` after a protocol stop                                       |
| 158  | propagated (drops cause) | bad frame → `research_protocol_invalid` via `frames.finish`           |
| 171  | propagated (drops cause) | stdin `'error'` → `research_protocol_interrupted`                     |
| 172  | propagated (drops cause) | child `'error'` (e.g. spawn ENOENT) → `research_protocol_interrupted` |
| 245  | propagated (drops cause) | `JSON.stringify` failure → `research_protocol_invalid`                |

##### research/source-policy.ts

| line | class              | reason                                           |
| ---- | ------------------ | ------------------------------------------------ |
| 37   | deliberate refusal | bad URL → `research_source_refused`              |
| 97   | deliberate refusal | bad protected origin → `research_source_refused` |

##### research/protocol.ts

| line | class                    | reason                                           |
| ---- | ------------------------ | ------------------------------------------------ |
| 160  | propagated (drops cause) | non-canonical args → `research_protocol_invalid` |

##### research/adapter.ts

| line | class                    | reason                                                                              |
| ---- | ------------------------ | ----------------------------------------------------------------------------------- |
| 366  | propagated (drops cause) | close failure or timeout → `ResearchReapPendingError`                               |
| 418  | deliberately silent      | duplicate observer on `pending`; its rejection is reported by `awaitResearchResult` |
| 432  | cleanup                  | late session close after abort                                                      |
| 435  | deliberately silent      | duplicate observer, as 418                                                          |
| 437  | propagated (drops cause) | factory/await failure → `ResearchReapPendingError`                                  |
| 485  | propagated               | non-`ResearchError` → `research_protocol_invalid` with `{ cause }`                  |

##### research/source-fetch.ts

| line | class      | reason                                                                                                          |
| ---- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| 80   | propagated | request `'error'` → reject                                                                                      |
| 130  | propagated | cancel/deadline → `research_cancelled`/`research_source_unavailable` (drops cause); else wraps with `{ cause }` |

##### research/receipts.ts

| line | class      | reason                                        |
| ---- | ---------- | --------------------------------------------- |
| 123  | propagated | → `research_receipt_corrupt` with `{ cause }` |

##### research/inventory.ts

| line | class      | reason                                                                                             |
| ---- | ---------- | -------------------------------------------------------------------------------------------------- |
| 31   | propagated | abort → `research_cancelled` (drops cause); else `research_inventory_unavailable` with `{ cause }` |

#### workers/

##### workers/delivery.ts

| line | class               | reason                                                                                                               |
| ---- | ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 52   | deliberately silent | enqueue failure while the workflow exists → collision, treated as delivered and compared next; no workflow → rethrow |
| 86   | deliberately silent | non-canonical retained input → durable `payload_conflict`                                                            |

#### processing/ (excluding processing/match/)

##### processing/brief-pages.ts

| line | class              | reason                                                  |
| ---- | ------------------ | ------------------------------------------------------- |
| 223  | deliberate refusal | unparsable page token → null (caller refuses the token) |

##### processing/authority.ts

| line | class               | reason                                                                    |
| ---- | ------------------- | ------------------------------------------------------------------------- |
| 205  | deliberately silent | listed closed `ProcessingError` codes → input stale (false); else rethrow |

##### processing/examine-trigger.ts

| line | class         | reason                                                                                                                                                                                                                                                                                         |
| ---- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 220  | logging point | `23505` → silent (concurrent sweep); otherwise absorbed (skip or retry next sweep) and logged to stderr as JSON `examine_trigger_skipped`/`examine_trigger_retrying` with `batch_id` and code only (foreign errors become `examine_trigger_failed`, error dropped); **RAW** `code === '23505'` |

##### processing/delivery.ts

| line | class                       | reason                                                                                                                                |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 114  | converted to public refusal | `ResearchReapPendingError` → 503 `research_reap_unconfirmed`; else interrupt attempt and `research_runner_interrupted`; error dropped |

##### processing/lot-claim.ts

| line | class                    | reason                                                                                                                                                                                         |
| ---- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 96   | deliberate refusal       | `UnsealableLot` → fail the entry (`ended`), a domain outcome; else rethrow to line 109                                                                                                         |
| 109  | logging point            | stderr JSON `lot_claim_retrying`; absorbed (pair retried next pass); error dropped                                                                                                             |
| 213  | deliberately silent      | `MediaInputUnavailableError` → group falls back to one lot; else rethrow                                                                                                                       |
| 329  | unsure                   | over-limit media → `'failed'` (domain); `not_ready` media or **any** `ProcessingError` → `undefined` (skip, retried later) with no record; the ProcessingError branch may absorb real failures |
| 398  | logging point            | stderr JSON `failed_group_retrying`; absorbed (retried next pass); error dropped                                                                                                               |
| 420  | propagated (drops cause) | `processing_input_capacity` → `UnsealableLot` without cause; else rethrow                                                                                                                      |

##### processing/media.ts

| line | class              | reason                                                                           |
| ---- | ------------------ | -------------------------------------------------------------------------------- |
| 72   | deliberate refusal | `MediaInputUnavailableError` → `{ available: false, blockedCode }`; else rethrow |

##### processing/grants.ts

| line | class         | reason                                                                                                                                                |
| ---- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 135  | logging point | `42501` (insufficient privilege) → stderr JSON `raw_output_parameter_logging_unset`, provisioning continues; else rethrow; **RAW** `code !== '42501'` |

##### processing/model.ts

| line | class                       | reason                                                                          |
| ---- | --------------------------- | ------------------------------------------------------------------------------- |
| 114  | deliberately silent         | unsafe number → null → `noncanonical_retained_input`                            |
| 332  | converted to public refusal | bad source URL → `fail('processing_source_policy_invalid', 503)`; cause dropped |

##### processing/start-fresh-eligibility.ts

| line | class              | reason                                                             |
| ---- | ------------------ | ------------------------------------------------------------------ |
| 381  | deliberate refusal | listed `ProcessingError` codes → Start fresh refusal; else rethrow |

#### review/

##### review/runner-main.ts

| line | class         | reason                                               |
| ---- | ------------- | ---------------------------------------------------- |
| 91   | logging point | stderr fixed "Manual runner stopped…"; error dropped |

#### Totals

| class                       | count                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| propagated                  | 82 (45 of them drop the cause)                                                                                                      |
| deliberately silent         | 69                                                                                                                                  |
| cleanup                     | 23                                                                                                                                  |
| logging point               | 19                                                                                                                                  |
| converted to public refusal | 12                                                                                                                                  |
| deliberate refusal          | 11                                                                                                                                  |
| absorbed work               | 8                                                                                                                                   |
| unsure                      | 3 (`db/database.ts:45`, `execution/effects/effects-index.service.ts:199`, `processing/lot-claim.ts:329`; each likely absorbed work) |
| not a catch                 | 0                                                                                                                                   |
| **total**                   | **227** (matches `b-catches.txt` line for line)                                                                                     |

Raw-code decisions flagged: 32 rows.

#### Sites the implementation must convert

##### Absorbed work (needs a `warn` record with the error)

- `media/decoder-cleanup.ts:24`, `:31` — docker rm / confirm retried forever, errors never recorded (a failureRun fits).
- `media/decoder-dispatcher.ts:73` — `settled` escape destroys the response, error dropped.
- `media/backfill.ts:219`, `:234`, `:294` — backfill read/render failures become `interrupted`/`skipped_mismatch`.
- `media/worker.ts:300` — non-busy decode failure published as `interrupted`.
- `media/figure-renders.ts:518` — non-busy render failure → `settleAttemptFailed`.
- Unsure, likely absorbed: `db/database.ts:45` (pool idle-client errors), `execution/effects/effects-index.service.ts:199` (DB failure read as "reuse unusable"), `processing/lot-claim.ts:329` (any `ProcessingError` → skip).
- Not strictly absorbed but lose the error while recording an outcome (warn candidates): `execution/apply.service.ts:182`, `:195`; `execution/attachments/attachment-apply.service.ts:48`, `:79`; `execution/effects/effects-request.service.ts:72`, `:89`; `execution/verification.service.ts:92`; `execution/worker-main.ts:62` (child error never written — the supervisor only sees exit code 1).

##### Converted to public refusal (needs a `warn` naming the refusal code with the original)

`dev/retained-grants.ts:38`, `media/decoder-dispatcher.ts:165`, `operations/readiness.ts:33`, `operations/designate.service.ts:200, 248, 278, 315, 422, 449, 482`, `processing/delivery.ts:114`, `processing/model.ts:332`.

##### Logging points (write the error somewhere today)

| site                                            | where                                                          |
| ----------------------------------------------- | -------------------------------------------------------------- |
| `dev/setup.ts:246`                              | stderr, `setupRefusal` (code only)                             |
| `dev/fake-main.ts:22`                           | stderr, fixed line, error dropped                              |
| `dev/media-main.ts:46`                          | stderr, `stopEventLine` + `stopSummary` (media stop report)    |
| `dev/processing-main.ts:71`                     | stderr, fixed line, error dropped                              |
| `execution/worker-main.ts:20`                   | `console.error(error)` then exit                               |
| `media/local-dispatcher-main.ts:74`             | IPC `ownerFailureMessage` → launcher stderr `ownerFailureLine` |
| `media/render-worker-main.ts:67`                | stderr, fixed line, error dropped                              |
| `media/worker-main.ts:44`                       | stderr, fixed line, error dropped                              |
| `media/gc-main.ts:34`                           | stderr, fixed line, error dropped                              |
| `operations/retained-apply-main.ts:23`          | stderr, `retained_apply_upgrade_refused <code>`                |
| `operations/deployment-provision.service.ts:35` | stderr, `deployment_provision_failed`                          |
| `operations/effects-activation-main.ts:83`      | stderr JSON `effects_activation_refused`                       |
| `operations/designate-main.ts:62`               | stderr JSON `designation_refused`                              |
| `operations/main.ts:40`                         | stderr JSON `operations_refused`                               |
| `processing/examine-trigger.ts:220`             | stderr JSON `examine_trigger_skipped/retrying` (code only)     |
| `processing/lot-claim.ts:109`                   | stderr JSON `lot_claim_retrying` (no error)                    |
| `processing/lot-claim.ts:398`                   | stderr JSON `failed_group_retrying` (no error)                 |
| `processing/grants.ts:135`                      | stderr JSON `raw_output_parameter_logging_unset`               |
| `review/runner-main.ts:91`                      | stderr, fixed line, error dropped                              |

Also: `media/dispatcher-main.ts:39` (drain failure at shutdown sets exitCode only) is classed cleanup but drops the error; consider a stop record.

##### Raw-code decisions

- ENOENT: `dev/agent-writer.ts:24`, `dev/pg-identity.ts:58`, `dev/setup.ts:184`, `execution/cutover-policy.service.ts:138`, `:150`, `media/dispatcher-main.ts:20`, `media/blob-store.ts:174`, `:190`, `:300`, `media/local-dispatcher-main.ts:31`, `media/local-launcher.ts:27`, `:107` (+ECONNREFUSED, ECONNRESET), `media/region-crops.ts:36`, `operations/effects-activation.service.ts:744`, `operations/quiescence.ts:34`, `operations/archive.service.ts:77`, `operations/designate.service.ts:200`, `:380`.
- EEXIST: `media/blob-store.ts:80`, `:162`, `media/store-binding.ts:52`, `operations/effects-activation.service.ts:806`, `operations/designate.service.ts:431`.
- EROFS/EACCES/EPERM: `operations/effects-activation.service.ts:660`.
- EAGAIN: `events/log.ts:338`.
- PostgreSQL SQLSTATE: `55P03` `dev/local-writer.ts:205`; `23505` `processing/examine-trigger.ts:220`; `42501` `processing/grants.ts:135`.
- PostgreSQL trigger message text: `operations/designate.service.ts:315`.
- SQLite errcode 5: `media/local-dispatcher-main.ts:22`.
- Foreign type: `instanceof DrizzleQueryError` `db/database.ts:16`.
- Tool output text: docker stderr in `dev/docker-cli.ts:148`.

Observations:

- `execution/ownership.service.ts:94`: if the `unlink` in the catch throws, it replaces the rename error.
- `dev/media-main.ts:36`: a close failure after a drain failure is dropped.
- Several `.catch(() => null)` reads conflate I/O failure with absence (`execution/cutover-bind.service.ts:100`, `operations/effects-activation.service.ts:388, 596`, `operations/designate.service.ts:278`), and `dev/local-writer.ts:34`'s `catch` returns `false` the same way.

### PR-B review round 1 (GPT-6.2 Sol, on `77d3f3abb`)

The first launch waited on stdin for twelve hours without reviewing; it was rerun with stdin closed. Eight findings, six marked blocking.

| # | Finding                                                                                                                                                                                                                         | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | The deployed dispatcher answers a failed decoder launch with a bare 502, and its `settled` escape destroys the response, both dropping the error. The audit listed both sites to convert.                                       | Fixed. `createDecoderDispatcher` takes the process log. A launch failure writes `decoder_decode_failed` with its cause before the same 502, and an escape writes `decoder_request_escaped`. The local owner keeps discarding its output (#744). A test covers the 502 and its record.                                                                                                                                                                                                                              |
| 2 | `writeResult` redacts machine values, so a config path like `/srv/bench/secret-20261212-stage` or a timestamp holding a short registered password prints altered.                                                               | A redaction false positive, so it is filed under Mitch's rule rather than fixed: [#780](https://github.com/MitchReyno/InvenTree-Importer/issues/780), Low, `TODO(#780)`.                                                                                                                                                                                                                                                                                                                                           |
| 3 | The lot-claim and failed-group runs recovered on any pass without a failure, including one where the failed batch was only left out (paused, archived). Examine recovered when a retried batch returned early with no provider. | Fixed. `keyedFailureRun` (`events/failure-run.ts`) keeps each failed key, which leaves on its own success, or as `gone` once a fresh read shows it no longer waits. Paused and archived work still waits. Recovery is written when the last key leaves, and only if one succeeded. Examine counts a pass as recovery only when the lead job was created or notified. Covered by the unit tests in `sweep-failures.test.ts`, a seeded sequence test of the helper, and a PG test of Examine waiting for a provider. |
| 4 | A corrupt retained preview was skipped for good with no record of the `BlobCorruptError`. The audit listed it.                                                                                                                  | Fixed: `rendition_backfill_skipped` (`warn`) carries the preview and the error. Asserted in `media-backfill.test.ts`.                                                                                                                                                                                                                                                                                                                                                                                              |
| 5 | Media retries warned on every pass: `rendition_backfill_failed` once per paused pass, `rendition_backfill_interrupted` per attempt, and `figure_render_attempt_failed` per attempt. None had a recovery record.                 | Fixed. The drain keeps `backfillRuns` (a pass run, and a keyed run of previews) and `figureRenderRuns` (keyed by render) across passes, and so does the render consumer. They add `rendition_backfill_resumed`, `rendition_backfill_recovered` and `figure_render_recovered`. A render that fails for good leaves as `gone`.                                                                                                                                                                                       |
| 6 | `migrate-main.ts` had no stop path: a failure reached Node's uncaught output.                                                                                                                                                   | Fixed: it runs under `runEntrypoint('migrate', …)`, keeping its success marker and exit status. The departure note that listed `migrate` among the commands with their own catch is corrected.                                                                                                                                                                                                                                                                                                                     |
| 7 | `stopReport` clips a string `code` without redacting it (out of scope).                                                                                                                                                         | Filed: [#781](https://github.com/MitchReyno/InvenTree-Importer/issues/781), Low, `TODO(#781)`. The JSDoc no longer claims `code` is redacted.                                                                                                                                                                                                                                                                                                                                                                      |
| 8 | `design.md` still said the owner's records keep their event names.                                                                                                                                                              | Fixed: it now describes `LocalDecoderOwnerFailed` and the caller-owned record.                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Pre-review impact check of these fixes:

- **Readers of changed state:** `LotClaimRuns` is built only by `session-worker-main.ts` and the test supports, through `lotClaimRuns(log)`, which is unchanged. `BackfillOptions.runs` is optional, and callers passing only `log` get fresh runs per call. The only `src` caller of `mediaWorkerStep` is the drain, which passes its runs. `renderFigureStep`'s sixth parameter is now the runs. Its `src` callers are the drain and the consumer; among tests, only `question-figures.test.ts` passed a sixth argument.
- **Siblings:** a search for `failureRun(` found the Match scan, identity work and the header scope read. The Match scan's and the header's work is the read itself. Identity work's scan returns every unsettled proposal, failed ones included, so a clean pass covers them. None has the left-out case.
- **Order:** a key leaves before `endOfPass`. The still-owed read runs after the pass's own work, and a failed read leaves every key failing.
- **State:** each run lives in one process loop (drain, consumer, session worker). Only the persisted state read through `departMissing` decides `gone`.

### Adversarial pass before review round 2 (by hand, on `9b805a3ab`)

What changed since round 1: the six fixes above. What was tried, and what it found:

- **Dispatcher.** `decode()` throws for the client's input (`decoder_input_limit`, `incomplete_request`, a dropped body) as well as for a failed launch, so the record is renamed `decoder_decode_failed`. The 502 and the escape path are unchanged.
- **Lot claims.**
  - A pair that claims in one round and fails in a later one stays failing, which is right.
  - The settle scan's `LIMIT 500` can leave a failed attempt out. The still-owed read finds it still failed, so it stays and is not departed.
  - A failed scan returns before `endOfPass`, so the run stays open.
  - Only the session worker's single loop calls with shared runs.
- **Examine.** A batch that waits forever (archived) stays in the per-batch retry set. It holds back no other batch's record, and the set is small.
- **Backfill and renders, accepted limits.** A preview or render that failed here and was finished by another process keeps its key in this process. Its run then never writes a recovery, though a newly failing key still warns, because each key is recorded on its own. A render that runs out of attempts through an expired lease, not a failed settle, keeps its key the same way. These only lose an `info` record, and one media worker per deployment is the normal case.
- **Migrate.** Under `runEntrypoint`, an invalid `INTAKE_LOG_LEVEL` now stops it before migrating, as it does every other entrypoint.

### PR-B review round 2 (GPT-6.2 Sol, on `a3f2fc876`)

Five findings, four marked blocking.

| # | Finding                                                                                                                                                   | Decision                                                                                                                                                              |
| - | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A claim that only waited (advisory lock taken, batch archived, no provider) returned `false`, which the sweep counted as the pair's success and recovery. | Fixed by the per-item redesign below. `claimGroup` returns `created`, `ended`, `idle` (nothing waits) or `waiting`. Only `created` or `ended` is the pair's recovery. |
| 2 | Terminal media work (a preview out of attempts, a render whose source was removed) kept its key, so the sweep never wrote a recovery again.               | Fixed by the redesign: a stale key now affects only itself.                                                                                                           |
| 3 | `departMissing` dropped the error of a failed still-owed read.                                                                                            | Gone with the redesign, which removes the still-owed reads.                                                                                                           |
| 4 | The deployed dispatcher kept listening after a failed `chmod` of its socket, so the process stayed up after `process_stopped`.                            | Fixed: a failure after binding closes the listener and removes the socket before rethrowing.                                                                          |
| 5 | `ARCHITECTURE.md` still said the media process logs the owner's report.                                                                                   | Fixed: it describes the IPC report, `LocalDecoderOwnerFailed` and the caller's record.                                                                                |

**The loop was not converging.** Findings 1 and 2 were the same class as round 1's findings 3 and 5. The shared rule is that a recovery is written only when the same work goes through. Mitch chose per-item records over reconciling every pass or dropping recovery: `keyedFailureRun` now has `failed(key)`, `succeeded(key)` and `gone(key)`, with no pass-wide recovery and no `endOfPass`. Recovery records name their work (`batch_id` and `stage`, `attempt_id`, `preview_id` or `render_id`).

Accepted limit: a key whose work finishes in another process, or ends without passing back through this one, stays in the set for the process's life. It loses only its own recovery record. If the same item later fails again before any success here, that failure writes no second warning. The set is bounded by the distinct items that failed in the process.

Pre-review impact check of these fixes:

- **Readers:** the only `claimGroup` caller is `claimLotGroups`, and the only callers of `keyedFailureRun` are lot-claim, backfill and figure renders. A search for `.left(`, `endOfPass` and `.keys()` on the keyed runs found nothing left. Match's `settleFailures` has its own `endOfPass`; it is a separate helper that reconciles every remembered key each pass, so it is unchanged.
- **Siblings:** the four `*_recovered` events gained optional identifying fields; no reader parses them.
- **Order:** within a pair's rounds, a failure after earlier progress leaves the key failing; progress followed by `idle` recovers it.
- **State:** `gone` runs only for `idle` before progress, a corrupt or unready preview, and a render's terminal failure.
- **Dispatcher:** the `chmod` catch closes the server, then removes the socket, then rethrows into `runEntrypoint`.

### Adversarial pass before review round 3 (by hand, on `a617cfadf`)

- **Claim rounds:** `ended` then `waiting` recovers, because progress was committed. `created` then a throw leaves the key failing with no recovery. `idle` on the first round forgets the key without a record. A failing pair later found `waiting` keeps its key.
- **Scan keys:** the `scan` key recovers on the next readable scan and writes a recovery with no ids. That record means the read itself recovered.
- **Settle:** an archived failed group keeps its key. Resumed and settled here, it recovers with its `attempt_id`. Settled elsewhere, it stays silent (the accepted limit).
- **Backfill:** `ownedClaim` false (recovered as abandoned meanwhile) returns `interrupted` with no record and keeps the key. A later completion here recovers it.
- **Dispatcher:** nothing is connected when `chmod` fails right after `listening`, so `close` returns at once. `rm` with `force` tolerates a socket already gone, and the original error still reaches `runEntrypoint`.

Nothing found needing a change.

### PR-B review round 3 (GPT-6.2 Sol, on `718d67fbd`)

Six findings, four marked blocking. The reviewer named one cause: the caller updated a failure run from a transaction or pass that returned normally, before it knew what happened to the failed work.

| #  | Finding                                                                                                                                                             | Decision                                                                                                                                                                                                                                             |
| -- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | A claim retry whose `UnsealableLot` handling updates no row (a cancel won the race) still counts as `ended` and recovers the pair.                                  | Needs a race with a Review action. Low known issue [#808](https://github.com/MitchReyno/InvenTree-Importer/issues/808), `TODO(#808)` at the site.                                                                                                    |
| 2a | A batch archived since the scan throws `batch_archived` from `lockCaptureForInputs`, which warns instead of waiting.                                                | Needs a race. Low known issue [#809](https://github.com/MitchReyno/InvenTree-Importer/issues/809), `TODO(#809)`.                                                                                                                                     |
| 2b | When every unclaimed job is held by an earlier session's slot, `claimGroup` returned `idle`, which forgot the pair's failure while its work still waited.           | Fixed: an empty eligible list is `waiting` when an unclaimed job remains, and `idle` only when none does. Test: `lot-groups.functional.test.ts` "a failed claim whose only lot waits on an earlier slot…", which fails without the fix.              |
| 3  | A failed group whose members all left before this worker's lock settles nothing, yet recovers.                                                                      | Needs a race. Low known issue [#810](https://github.com/MitchReyno/InvenTree-Importer/issues/810), `TODO(#810)`.                                                                                                                                     |
| 4  | A backfill write failure after the claim was a pass failure, so the next idle pass logged `rendition_backfill_resumed` while the claim still waited out its expiry. | Fixed: a failure once the preview is held is that preview's (`rendition_backfill_interrupted`), recovered only when that preview completes. Test: `media-backfill.functional.test.ts` "a held page whose write fails…", which fails without the fix. |
| 5  | (Non-blocking) A failed `rm` in the dispatcher's `chmod` cleanup replaced the `chmod` error.                                                                        | Fixed: the cleanup's `rm` failure is ignored, because the next start removes a stale socket.                                                                                                                                                         |
| 6  | (Non-blocking) This file said the figure-render test reads both streams, but it merges them.                                                                        | Fixed: the note now says the test checks the merged output, not the stream.                                                                                                                                                                          |

Mitch's decision: fix the two cases ordinary use reaches (2b and 4), and file record mistakes that need a race with a concurrent Review action or another sweep as Low known issues.

### Merge of `main` (`4e82f0b47`)

`main` moved the intake tests next to their code (#802), wrapped each file in `describe` (#804), split `stage-outputs.test.ts` (#767) and added the VM agent drain. This branch's test changes were ported to the new paths. The three test files this branch added now live at `src/execution/apply-child-log.functional.test.ts`, `tests/redaction/credential-sources.test.ts` and `src/processing/sweep-failures.test.ts`. The drain's new callers of `triggerExamine` pass a log, and `drainFenced` is `waiting`. The drain's `vm_agent_drain_pass_retrying` is a raw stderr line like the session worker's others; it moves with them in PR-C (task 5).

### Pre-review impact check of the round 3 fixes

- **Readers:** `claimGroup`'s only caller is `claimLotGroups`. `backfillRenditions`' only production caller is `mediaWorkerStep`, whose only caller is `drain.ts`. `drain.ts` handles `interrupted` as before: it pauses.
- **Siblings:** a search for `'idle' as const` in `src/processing` found only `claimGroup`. A search for callers of `run(` in `backfill.ts` found only `backfillRenditions`. Figure renders already key a failure after the claim to its render.
- **Order:** the held check runs in the claim transaction, under the advisory and capture locks, after the eligible-jobs read, so it sees the same queue.
- **State:** the pair's key is now kept while its jobs are held. It is cleared when a claim makes progress (recovered) or when the queue is empty (`gone`). A held job that is cancelled meanwhile leaves its key, which is the accepted limit.

### Adversarial pass before review round 4 (by hand, on the round 3 fixes)

- **Held queue:** a pair that claims one group, then finds the rest held, is `waiting` after progress and recovers, as `idle` did before. A held job requeued between the eligible read and the held check is impossible under the capture lock. A paused batch is left out by the scan, not by `claimGroup`, so it is unchanged.
- **Backfill:** a claim failure (nothing held yet) still throws to the pass, which is right. A `settleAlone` failure after an interruption already recorded is a second `failed` on the same key and writes nothing. A commit that fails ambiguously after it committed leaves the key failing with no recovery, the accepted limit. A recovered-as-abandoned claim still returns `interrupted` with no record.
- **Dispatcher:** with `rm` failing, `close` has already resolved, and the `chmod` error reaches `runEntrypoint` unchanged.

Nothing found needing a change.

### PR-B review round 4 (GPT-6.2 Sol, on `53ea35f02`)

The reviewer found nothing lost or doubled in the moves from the merge.

- **Blocking, fixed:** a backfill claim whose transaction failed went to the pass's run, so the next pass, if decoder admission was busy, logged `rendition_backfill_resumed` with no retry. A claim failure is now the chosen preview's: `previews.failed(candidate.id)` and `interrupted`. The pass run covers only the reads and admission. New functional test, which fails on the round-3 code.
- **Blocking, fixed:** identity work had one failure run for the whole sweep, so proposal B failing in the pass that settled proposal A was silent and could later be "recovered". `applyPendingIdentityWork` takes `identityWorkRuns(log)`, a keyed run: each proposal is keyed by its ID, and the pending read by a key of its own. `identity_work_recovered` now carries `proposal_id`. Callers without runs keep the aggregate throw. New unit tests; with one shared key, the window test fails.
- **Blocking, fixed:** if `chmod` failed after bind, the local decoder owner released its election lock while still listening. It now closes every connection and the listener, and removes the socket, before the lock is released and the failure report sent. The deployed dispatcher now also closes the connections opened before `chmod`, so its close cannot wait on them.
- **Non-blocking, filed #812 (Low):** a retried render whose lease is taken before it publishes still logs `figure_render_recovered`. This needs a race. `TODO(#812)` at the site.
- **Docs, fixed:** the round-1 note now says a figure render's admission rejection reaches the stop record, not `figure_render_attempt_failed`.

### Pre-review impact check of the round 4 fixes

- **Readers of `applyPendingIdentityWork`** (search `applyPendingIdentityWork`): the session worker passes runs. Five integration tests and the aggregate unit test pass none and are unchanged, except that a failed pending read is now wrapped in `IdentityWorkFailed`. No test expects the raw error (search: rejects or `assert.fail` around the call; one match, the aggregate test, which is unaffected).
- **The worker without its catch:** with runs, the sweep cannot reject, because every query and transaction error is caught. A logging fault is the only thing left that could throw.
- **Siblings, every `failureRun(` and `keyedFailureRun(` in `src`:**
  - `lot-claim` is already keyed.
  - `match/sweep` scan and `header/binding` scope read each cover a single read, so the rule doesn't apply.
  - `backfill` pass is now reads and admission only.
  - `figure-renders` is keyed.
  - Session worker identity work is fixed here.
- **Siblings of the `chmod` handling:** `dispatcher-main.ts` and `local-dispatcher-main.ts`, the only `chmod` callers. Both now close connections and the listener, then remove the socket.
- **Moved:** a claim failure no longer reaches `runs.pass.failed`. The step still returns `interrupted`, and `pauseAfter` still waits 500 ms, as before.
- **Set and cleared:**
  - A proposal key is set on its failure and cleared when its own transaction succeeds.
  - A proposal that disappears (its batch deleted) keeps a silent key until the worker restarts. No record is wrong.
  - Likewise a preview that failed its claim and then became ineligible.

### Adversarial pass before review round 5 (by hand, on the round 4 fixes)

- **Identity:**
  - A failing pending read leaves the proposal keys untouched; the next read recovers the read key alone.
  - B ahead of A in the window, with B failing and A going through, gives A's recovery and B's warning (the test).
  - Eleven failing proposals give one warning each for the ten in the window. The per-item decision accepts that.
  - A proposal settled elsewhere is impossible, because only `applyIdentityWork` inserts a settlement.
- **Backfill:**
  - Claim fails, then the next pass is busy: the preview stays failing, and no resume is recorded (the test covers the claim-then-complete path; with busy admission nothing is written).
  - A claim failure after an earlier scan failure records the pass recovered. The read did work, so that is right under the narrowed pass run.
- **Dispatchers:**
  - A caller connecting between `listening` and `chmod` is cut off by `closeAllConnections`, so `close` resolves.
  - If `rm` then fails, the `chmod` error still reaches the boundary, and the lock closes in the outer `finally` after the listener is closed.

### PR-B review round 5 (GPT-6.2 Sol, on `1826d16a0`)

- **Blocking, fixed:** a corrupt preview wrote `rendition_backfill_skipped`, and a preview the decoder rejected as malformed (the drain's `renditions_skipped_mismatch`) cleared its key, both before the settlement committed. When the settlement failed, the log showed a skip and then an interruption on a cleared key. Both skip branches now settle first, then log and forget the key. New functional test, where the corrupt read arms a refusing pool. It fails on `1826d16a0`.
- **Non-blocking, filed #814 (Low, needs overlapping sweeps):** identity work recovers a proposal that another sweep settled first. `TODO(#814)` at the site.
- **Out of scope, filed #815 (Low, redaction edge case):** a malformed `app.json` parse error can quote credential text. `TODO(#815)` at the site.
- **Docs, fixed:** the design's per-item runs paragraph now covers identity work's proposal and `pending` keys, and the backfill's narrowed pass run.

### Pre-review impact check of the round 5 fixes

- **Moved:** in both skip branches, `settleAlone` now runs before the log record and `gone`.
  - If it throws, the error reaches `backfillRenditions`' catch, which writes `previews.failed` and returns `interrupted`; no skip is recorded.
  - If it succeeds, the records are unchanged; the existing corrupt-page test still passes.
- **Siblings, every `settleAlone(` call in `backfill.ts`:**
  - The two interruption branches already record the failure before settling. A settlement failure there is a second `failed` on the same key and writes nothing.
  - The completed path records success after its transaction.
- No other state changed.

### Adversarial pass before review round 6 (by hand, on the round 5 fixes)

- **A settlement whose owner lost the claim:** `settleAlone` writes nothing and does not throw, so the skip is still logged. That is not a wrong record: the page is corrupt, and the next owner skips it again.
- **A failed skip settlement, then a retry after the lease expires:** recovery reclaims the page, the read is corrupt again, the settlement succeeds, and `gone` forgets the failing key without a recovery record. The page ended for good, which matches the per-item rule.

### PR-B review round 6 (GPT-6.2 Sol, on `1ca563b74`)

- **Blocking, fixed:** when the corrupt read's skip settlement failed, the interruption kept only the database error. That branch now records an `AggregateError` with both the `BlobCorruptError` and the settlement failure. The regression asserts both causes; on `1ca563b74` it fails.
- **Non-blocking, fixed (it fell out of the same change):** a skip whose claim was lost was still logged. `settleAlone` now returns whether it settled. In both skip branches, a lost claim returns `interrupted` with no record and leaves the key as it was, the same as the completion path's lost claim.
- **Docs, fixed:** the round 5 entry now tells the corrupt-read record (`rendition_backfill_skipped`) apart from the malformed-decode path (the drain's `renditions_skipped_mismatch`).

### Pre-review impact check of the round 6 fixes

- **`settleAlone` now returns `settle`'s boolean.** Search `settleAlone(` gives four calls:
  - the two skip branches, which now read it;
  - the two interruption branches, which ignore it. They have already recorded the failure, and a lost claim there changes no record.
- **Readers of `interrupted` from a skip branch:** `pauseAfter` waits 500 ms as for any interruption. The drain writes no `renditions_skipped_mismatch` for it.

### Adversarial pass before review round 7 (by hand, on the round 6 fixes)

- **Settlement fails, then a lease-expiry retry:** the key stays failing with the aggregate cause. The retry's clean skip forgets it with no recovery (the work ended for good).
- **Claim lost in the malformed branch:** no record, so the preview's earlier failure, if any, stays failing until the new owner's worker settles it. In a separate worker that is a different run, so no wrong record is written.
- **Error records:** an `AggregateError` inside the interruption's error record renders each member through `errorRecord`, which the round-3 aggregate test in `sweep-failures` already covers.

### PR-B review round 7 (GPT-6.2 Sol, on `90efc258f`): the backfill loop was not converging

Rounds 4 to 7 each found one more backfill case of the same class: a failure record written for the wrong work, or before its outcome was known. Examples: a claim failure in the pass run, a skip logged before it settled, a lost settlement cause, a busy decoder recovering admission. Under the "two rounds of one class" rule, these were not patched one at a time. The backfill was restructured so the class cannot occur, around one rule: **each backfill attempt writes at most one failure record, carrying every cause, to the run of the work that failed, and only committed work of that same kind clears it.**

- **Blocking, fixed by the restructure:** an interruption whose settlement failed lost the settlement error, because the record was already written. Every attempt that publishes nothing now ends through one helper, `end(outcome, cause)`. It settles first, then writes one failure record: the cause, or an `AggregateError` of the cause and the settlement failure. A skip is logged and its key forgotten only once committed. A lost claim on a skip gives `interrupted` with no record. New regression: a transient read failure with a refused settlement gives one record holding both causes.
- **Blocking, fixed by the restructure:** a busy decoder recovered an admission failure, because admission shared the pass run. Admission now has its own run (`rendition_backfill_admission_failed` / `_recovered`), recovered only inside a granted admission. Failures after admission still go to the pass. Admission is injectable (`admit`) for the test. New regression, admission error → busy → error → admitted: one failure and one recovery.
- Both regressions fail on `90efc258f`.
- **Docs, fixed:** task 4.3 and the design's caller example now name what the session worker actually passes: the log to Examine, and keyed runs to lot claims and identity work. The design's per-item paragraph describes the three backfill runs and the single ending helper.

### Pre-review impact check of the round 7 restructure

- **Readers of `BackfillRuns`** (search `backfillRuns\|BackfillRuns`): `drain.ts` builds it once per worker, and the backfill functional test uses it. Both get the new `admission` run through `backfillRuns`.
- **Every failure exit in `backfill.ts`:**
  - Claim failure → the preview's run, once.
  - Read, render and skip failures → `end`, once.
  - Completion transaction failure → the outer catch, once.
  - Admission failure → the admission run.
  - Recovery or candidate read failure → the pass run.
  - No exit writes twice for one attempt.
- **Moved:** the interruption branches now settle before recording. A settlement that throws is folded into the record instead of escaping to the outer catch.
- **Siblings:** figure renders take admission in the drain, and an admission failure there stops the drain (a stop record, not a retry run). The class doesn't apply.
- **Checks:** fast suite 1234 pass; backfill and figure-render functional files 22 pass; the stop-report functional file 29 pass.

### Adversarial pass before review round 8 (by hand, on the restructure)

- **The action throws after admission was granted** (only `offer.release` can, since the claim and run catch everything): the error goes to the pass, as before.
- **The dispatcher fails before admission:** the admission failure is recorded, and the pass returns `interrupted` without trying later candidates, as before.
- **An admission failure while the pass run is failing:** the reads worked, so the pass recovers. That is correct for a run that covers only reads.
- **`end('interrupted')` with the claim lost:** the attempt's failure is still recorded, because the work did fail.
- **`end('skipped_mismatch')` with no cause and a failed settlement:** the settlement error alone is recorded.

### PR-B review round 8 (GPT-6.2 Sol, on `4710fa21b`): no blocking findings

- **Non-blocking, filed #819 (Low, needs overlapping sweeps):** an Examine retry that finds another sweep already did the work still logs `examine_trigger_recovered`. `TODO(#819)` at the site.
- **Docs, fixed:** the design now says the settle-first helper covers read failures, render failures and skips. A failed publication transaction rolls back, records once, and leaves the claim for expiry.

The follow-up commit changes only a TODO comment, the design wording and these notes. Its pre-review check: none of them is read by code. The adversarial pass is not applicable, since no behaviour changed.

## 2026-12-14 — PR-C (task 5): agents, the VM and the session tool server

### 5.1 Catch and credential-source searches

- Catch search: `rg -n "catch|settled\(|'error'" intake-server/src/agents -g '!*.test.ts'`, each hit read and classed (read-only subagent sweep, checked by hand at the sites this change touches). 252 sites: absorbed work 56, propagated 39, converted to a public refusal 43, deliberately silent 38, deliberate refusal 49, cleanup 27. 78 of them drop a foreign error with no record and no cause.
  - Fixed here: `coordinator.ts`'s release-commit `.catch` (#507, now `vm_view_release_failed` with the error), `guest-main.ts`'s refusal (#443's guest half, now `guest_turn_refused` with the error), the tool server's capability lookup and `server.connect` (now `tool_request_failed`), `session_tool_failed` (now the error record, not a message-as-code), the five pairing failures and two replaced-removal catches in the VM credential services (now records with the error), the session diagnostic and settlement-fence catches (`session_diagnostic_unavailable`, `settlement_fence_refused`), the raw-output stores' catches (now `{error}` or `{sqlstate}` records) and the eight retry lines (failure runs with causes).
  - `coordinator.ts`'s `ResearchReapPendingError` now keeps the caught error as its cause, as task 5.3 asks while `bi-032-name-agent-failure-causes` is unmerged, and the runner logs it once as `session_reap_pending` with the attempt ID. #441's other half (the session's failure names the cause and known transport errors map to codes) stays open; its TODO now says so.
  - Left for follow-up: the other unbound handlers. `rg -n "catch \{|\.catch\(\(\) =>" intake-server/src/agents -g '!*.test.ts'` finds 111, most of them cleanup or a deliberate refusal. Filed as #829 (Low), listing the files.
  - Raw-code decisions: `ENOENT` at many file reads, `ESRCH` in `child.ts`'s `groupAlive`, `EEXIST` (`journal.ts`), `EXDEV` (`credential-import.ts`), `42501` in both supervisor mains' stop codes, `55P03` in `supervisor-fence.ts` and `session-runner.ts`'s match-row lock. Message matching: both mains' `safeCodes`, `runner.ts`, `session-adapters.ts`, `guest-turn.ts`, `coordinator.ts` and `cli-readers.ts`.
- `ESRCH` decision: `groupAlive` reads `process.kill`'s own error where it is thrown and returns a boolean; nothing leaves the module, so it stays as it is and `child.ts`'s tests run unchanged.
- `requireTurnOwned` callers: `session-runner.ts` only. It now throws `SlotLockBusy` with the `55P03` error as its cause, and the runner checks the type. `requireSupervisorFence` handles its own lock errors, so the slot query was the only `55P03` the runner saw there. `lockMatchRows`' own `55P03` check stays: it rolls back to a savepoint and reports busy, and nothing else reads the error.
- Credential sources and where each is registered:
  - The session capability: when `issueSessionCapability` mints it, and when the tool server parses a `Bearer` header shaped like one, before its lookup; any other value is refused unregistered.
  - The guest MCP proxy's per-turn capability: when `startMcpProxy` makes it.
  - Provider keys, tokens and sign-ins: registered where the host reads them (PR-A, `redaction/credential-sources`). The VM's `VersionStore.readSecret` is not: the Claude catalogue reader sends a mounted token unregistered, left to the context matcher (#838, Low, found in round 3).
  - Registration keeps every capability for the process's life (`LogRedactor` has no removal), so a long-running worker's list grows by one per turn. Context redaction already catches a `Bearer` value, so this only widens coverage; the growth is #830 (Low).
- `bi-032-name-agent-failure-causes` has not merged, so it adopts the layer; nothing of its is declared here.

### Departures from the plan

- Raw-output events are formatted by the attached process log (`EventLog.redirect`), so they carry the envelope and a line below the level is never queued. `rawOutputEvents.emit` takes a catalogue event and its fields.
- Drain progress (`vm_agent_drain_waiting`, `vm_agent_drain_complete`) is a record on standard error, not a stdout line; `held_capacity_checked` and the ready markers stay stdout interface lines (`writeResult`, `writeMarker`).
- `requireDrainComplete` throws `DrainIncomplete` with the counts and the setting as its context, instead of writing them to stderr first.
- The relay holds every line starting with `{` whole up to 65,536 characters, the intake log's record limit.
- The PR-B open item (log `LocalDecoderOwnerFailed`'s cause from the agents' image tools) needs no new site: the rejection reaches the tool server's tool-call catch, which writes `session_tool_failed` with the whole error record.
- 5.2.2 is two tests: a process test that writes `bench-turn-claimed` between two records and checks it is its own exact line (`log-writing.functional`), and a guest process test for the refusal record (`guest-main.functional`). The relay tests check the marker is consumed once.
- 5.4 ran the bundled guest on its own, not under the relay test: the relay test drives a fake lane that writes the marker and records, and the bundled guest needs a coordinator to get past its refusal. Its refusal record and the claimed-marker line are covered by the process tests above.
- 5.2.3 (retry lines recover once) is `failureRun`'s behaviour, tested with PR-B; this change only wires the session worker's loops to it.

### Verification at the PR-C working tree

- `npx tsc --noEmit -p .` (intake-server): clean.
- New or changed unit and process files: `raw-output-events.functional` (11 passed), `shared-vm-turn-end-codec`, `shared-vm-worker-outcome`, `tools/server` (2 passed), `shared-vm/guest-main.functional` (1 passed).
- `node --test tooling/tests/relay-turns.test.cjs`: 22 passed, the new long-record case failing first.
- Bundled guest (`scripts/build-guest.cjs`): `guest-main.mjs` and `rollback-main.mjs` write enveloped refusal records with their causes.
- Deployed-VM qualification: not run; unverified.
- PostgreSQL and process files for the change, run file by file, not the full tiers. The first runs found tests that still read records from stderr which now go through an injected log: raw-output events (no log attached, so nothing was queued), `settlement_fence_refused` and `turn_end_field_dropped`. Fixed in the tests: `rawOutputEvents.attach` now returns a restore function, and those tests attach or pass a recording log. The new busy-slot test hung its file's teardown by disposing the fixture while it still held two connections; it releases them first now. Every one of those files then passed.

### Open items from PR-C

- \#829 (Low): agent catch handlers that bind no error keep no record of an unexpected failure.
- \#830 (Low): per-turn session capabilities registered for redaction are never removed.
- \#441: the session's failure still has no causes for an unconfirmed reap; the log now keeps the cause (`Related: #441`).
- \#443: the guest half is fixed here; the coordinator half remains.
- \#631: Hono's own output at the tool server's transport boundary, left by the plan.

### Adversarial pass before review round 1 (by hand, on the PR-C working tree)

What the change does: moves `agents/` onto the record layer (entrypoints, the VM services, the coordinator, the session runner and worker, raw-output events), gives the tool server the PR-A adapter, request recorder and a failure boundary before `handleRequest`, registers session capabilities for redaction, types the slot lock's `55P03` as `SlotLockBusy`, gives `ResearchReapPendingError` its cause, and holds the relay's `{` lines whole up to 65,536 characters.

What was tried, and what was found:

- A client sending its own `Bearer` value. **Found:** the tool server registered every parsed value before the lookup, so `Bearer error` would have masked the word `error` in every later record of that worker, and the list grew by one per request. Fixed: only a value shaped like a minted capability (43 base64url characters) is registered or looked up; anything else is refused 401 at once. New unit test: `Bearer request_failed` is refused, the failing lookup is not called, and the text is not redacted afterwards.
- A capability lookup that rejects quoting the token, and a fault inside the transport after a good lookup, on a kept-alive connection: one `tool_request_failed` for the first, one `tool_request_completed` with the client's status for both; the token is redacted (unit and integration tests).
- A slot row another transaction holds: `requireTurnOwned` throws `SlotLockBusy` with the `55P03` error as its cause, and the runner takes the capacity path by type; no other caller checked the raw code (new integration test).
- A reap left pending by a frame over its limit: the error keeps the frame error as its cause, and the runner writes one `session_reap_pending` with the attempt ID. Every other `instanceof ResearchReapPendingError` reader (`runner.ts`, `worker-turn.ts`, `native-outcome.ts`, `provider-status.ts`, `model-catalog.ts`, `model-catalog/worker.ts`, `codex-login.ts`, `delivery.ts`) branches on the type only; none serializes the cause. `child.ts`'s own throw has no foreign error and keeps none.
- A prose line starting with `{` on the relay: held whole up to 65,536 characters instead of 4,096, then cut as before; the marker line is unaffected.
- The claimed marker between two records: its own exact line (new process test).
- Raw-output records below the level: never queued (unit test); a stalled reader with 40 records in flight: one write at a time.

### PR-C review round 1 (GPT-6.2 Sol, on `75ea4b3f2`)

| # | Finding                                                                                                                                                                                                                                                | Decision                                                                                                                                                                                                                                                                                       |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | A credential, catalogue or tool-worker start that fails after its provider proxy listens stays alive: `runEntrypoint` only set the exit code, so Docker never restarts it (a keeper unavailable past the start's retries after an interrupted change). | Blocking, fixed. `runEntrypoint` makes a stopped process exit after `STOP_EXIT_GRACE_MS` (2 s, unref'd), so every entrypoint, not only these three, ends when something still holds it open. New process test: a `main` that fails after its listener opened exits with 1 and its stop record. |
| 2 | `pnpm apply:activate-effects` refused with `vm_agent_drain_incomplete` but dropped the counts and the setting `DrainIncomplete` carries.                                                                                                               | Blocking, fixed. The refusal line carries the error's context (running, queued, held slots and lanes, `INTAKE_VM_AGENT_DRAIN`); the command's process test checks them.                                                                                                                        |
| 3 | A catalogue read that failed was stored as a code and returned, so `model_catalog_read_retrying` never had the error; recovery was written for any pass that returned, keyed by provider only.                                                         | Blocking, fixed. The run is keyed by provider and sign-in method, starts where the read or its publication fails (with the error), and ends only on a published read. Test: one warn with the error, none on the idle pass, one recovery after the next read.                                  |
| 4 | A start's Codex sign-out whose logout failed was given up with no error, and `credential_removal_recovered` was written first when an earlier attempt had failed.                                                                                      | Blocking, fixed. The Codex account's removal effects write `codex_logout_failed` with the error; `finishAtStart` ends its retry run only for a finished change, and a held or given-up one is written as itself. Tests on both start paths.                                                    |
| 5 | No test drives the bundled guest's real claimed marker through the relay.                                                                                                                                                                              | Weak test, not a defect now: #833 (Low, Testing).                                                                                                                                                                                                                                              |

### Pre-review impact check of the round 1 fixes

- Readers of the grace exit: the 19 `runEntrypoint` callers (search `runEntrypoint(` over `src`). Every `onStop` writes synchronously; the session and native supervisors' `main` settle their turns and close pools in `finally` before rejecting, so the 2 s grace only ends a process that is already stuck. `effects-activation-main.ts` and `execution/worker-main.ts` have their own exits and are unchanged.
- Siblings of the activation refusal: `CutoverBlockedError` keeps its blockers; no other error the command can throw carries context.
- Catalogue runs: the outer catch in `pass` now records only failures outside `readKey` (clearing a request, a failed poll promise); `readKey`'s own failures are recorded once by the keyed run. The poll's silent catch stays deliberate (the next read sees an unreachable guest).
- Codex logout: `removalEffects` serves the start, `resumeChange` and `signOut`; each writes one record per failed logout. `remove` calls `logOut` directly and its error reaches the command as before.

### Adversarial pass before review round 2 (by hand, on the round 1 fixes)

- A stopped process whose stderr pipe is slow: the stop record is written before the timer, and the held-open test reads it after the forced exit.
- A provider never signed in: each read fails with `CatalogReadError`; one warn per key until a published read, not one per pass.
- Switching sign-in method while a key is failing: the new key starts its own run; the old one stays open until it publishes again.
- A keeper that fails, then answers `in_use`: no recovery is written; `credential_removal_in_use` ends the start.

### PR-C review round 2 (GPT-6.2 Sol, on `efa62ada0`)

| # | Finding                                                                                                                        | Decision                                                                                                                                                                                                                                                                                                                                         |
| - | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | A credential or catalogue container whose pairing identity is unreadable logs the error and keeps running with only its proxy. | Predates this change (the starters returned `undefined` on `main`), and provisioning's ready wait shows it: #834 (Low), `TODO(#834)` in `credential-process.ts`.                                                                                                                                                                                 |
| 2 | A catalogue read failure followed by a failed store sends the database error into the read's run, which writes nothing.        | Needs two failures together, and the next pass's `model_catalog_pass_retrying` records a real outage: #835 (Low), `TODO(#835)`. Same rule as round 1's finding 3 (a run tracks only the work it names); the outer catch is the one remaining case.                                                                                               |
| 3 | The guest's status and catalogue endpoints turned an unexpected reader failure into `unavailable` with no record.              | Blocking, fixed. Each endpoint takes the service's log and keeps a failure run (`provider_status_read_retrying`/`_recovered`, `guest_catalog_read_retrying`/`_recovered`): an unexpected error starts it, a good read ends it; an aborted read and a provider's own code (`CatalogReadError`) write nothing. Tests through the paired endpoints. |
| 4 | A long raw-output record partly written under stderr backpressure can corrupt the next line.                                   | Needs a long record and a backed-up pipe: #836 (Low), `TODO(#836)`.                                                                                                                                                                                                                                                                              |
| 5 | The `session_reap_pending` sentence sat in the native runner's supervision section.                                            | Fixed: moved to the session supervision list.                                                                                                                                                                                                                                                                                                    |

### Pre-review impact check of the round 2 fixes

- Readers of the new `log` options: `startStatusService` and `startCatalogService` pass theirs (`credential-process.ts`, `catalog-main.ts`); the test starters omit it and keep `discardLog`.
- Siblings: the command endpoint (`credential-command.ts`) answers each failure with its own outcome codes and already logs the replaced-removal failures; the coordinator's own status catch maps a lost peer to `service_unavailable`, which is the transport, not a reader error.
- Order: the run is per endpoint, shared by its connections; a failure on one connection and a good read on another end the run, which is the intended "the reads work again" evidence.

### Adversarial pass before review round 3 (by hand, on the round 2 fixes)

- A Codex status read abandoned at its deadline: the reader rejects with the abort, `signal.aborted` is set, nothing is written.
- An unconfirmed reap (`ResearchReapPendingError`) on the status endpoint: recorded once as an unexpected failure, then the connection closes as before; on the catalogue endpoint it is rethrown before the record, as before.
- A signed-out catalogue answer between two failures: not recorded and does not end the run.

### PR-C review round 3 (GPT-6.2 Sol, on `06ca6d6e2`): the reader class was not converging

| # | Finding                                                                                                                                                                                                                     | Decision                                                                                                       |
| - | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1 | `vm_agent_drain_waiting` and `vm_agent_drain_complete` were `info` records that a `warn` or `error` minimum dropped, though the cutover waits on `vm_agent_drain_complete` and the spec keeps drain records at any minimum. | Blocking, fixed: both are `always`. Unit test at `error`.                                                      |
| 2 | The Codex account's background check turned an app-server failure into a cached or `unavailable` status, with no record.                                                                                                    | Blocking; fixed under the rule below.                                                                          |
| 3 | The Claude catalogue reader turned a body-read failure into `CatalogReadError('unavailable')` without its cause, which the guest endpoint then treated as a provider's answer.                                              | Blocking; fixed under the rule below.                                                                          |
| 4 | The VM Claude catalogue sends a mounted token without registering it; the notes said VM stores were registered.                                                                                                             | Redaction edge case (the context matcher covers the token's shape): #838 (Low); the notes' claim is corrected. |
| 5 | A full raw-output queue counts below-minimum events as dropped.                                                                                                                                                             | #839 (Low), `TODO(#839)`.                                                                                      |

Rounds 2 and 3 found the same class twice: a reader turns an unexpected failure into a code or status and keeps no record. Patching one site per round was not converging, so this round applies one rule to every reader on the VM credential, status and catalogue paths, and tests it at each boundary:

- **The rule.** A reader that turns a caught error or an unexpected answer into a code keeps it: `CatalogReadError` takes the error as its `cause`, or an unexpected HTTP status or CLI refusal as `context`, and `unexpected` is true when either is set. A provider's own answer (`signed_out`, `not_listed`, a shape refusal, a busy account) carries neither. The boundary that answers the code logs every unexpected failure with its error, once per run where the work repeats, and recovers on the next success of the same work.
- **Search.** `rg -n "catch \((\w+)\)|\(\s*(error|e|err|reason)(: unknown)?\s*\) =>" src/agents/shared-vm src/agents/model-catalog` (47 sites), plus `rg -n "new CatalogReadError\(" src` (49) for unbound conversions. Converting sites now keep the cause: `readers.ts` (fetch, body, non-200, Codex customisation check), `cli-readers.ts` (`unavailableCli`, both CLIs' own error replies), `codex-login.ts` (`initialize` and `model/list`), `credential-catalog.ts` (the token read). Not changed, as a provider's own answer or a deliberate refusal: the `signed_out`, `not_listed`, `malformed`-from-shape and busy codes, and `readers.ts`'s guest relay mapping (the coordinator's codes, which the host worker logs). The other bound sites propagate, clean up or already log.
- **Boundaries.** The guest catalogue endpoint logs `guest_catalog_read_retrying` for an unexpected `CatalogReadError` as for any other error; the host worker already logs every failed read (round 1). `checkClaudeToken` logs `claude_token_check_unavailable` with the error for an unexpected failure; refusals stay silent. The Codex account's background check keeps its own run (`codex_account_check_retrying`/`_recovered`); a check stopped by a sign-in change is not a failure, and a timed-out or unreaped one is.
- **Tests.** The token check (four failures kept with cause or HTTP status, refusals silent), the paired catalogue endpoint with the real Claude reader (a body reset kept with `ECONNRESET`, a 401 silent), and the Codex status check through `codexStatusReader`'s account (one record while failing, a recovery after a good check).

### Pre-review impact check of the round 3 fixes

- Readers of `CatalogReadError`: `failureCode` and every `instanceof` branch read `code` only; the error's message is unchanged, so existing `assert.rejects` checks hold. The host worker's record now carries the cause.
- Order: the account check's run is written from its settle handlers; `lastFailure` and the cached result are unchanged.
- Run on the fix commit's tree: 13 reader test files, 290 tests, 0 failures.

### Adversarial pass before review round 4 (by hand, on the round 3 fixes)

- A sign-in change stopping a running check: `stop.abort()` with no reason, so no record; the next check starts a fresh run state only if it fails.
- A token check past its deadline: the abort becomes `CatalogReadError('timeout', { cause })` and is kept, which is the intended record of a check with no answer.
- A Codex catalogue read refused while the account is busy: `unavailable` without a cause, so not logged, as a deliberate refusal.
- A Claude CLI refusal reply of any size: kept in context, cut to 2,000 characters.

### PR-C review round 4 (GPT-6.2 Sol, on `6fff373eb`): the bar is narrowed for the reader class

Round 4 found three more cases of the reader class, so the loop was still not converging. I asked Mitch, who chose to put the rule in one helper and narrow the bar: a failure that is logged but loses detail is a Low known issue; only an ordinary failure with no record at all blocks.

| # | Finding                                                                                                                              | Decision                                                                                                                                                                                                           |
| - | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | The host catalogue worker opened its failure run on an expected `signed_out`, so the first real failure after sign-in wrote nothing. | Blocking (no record), fixed by the helper below. Regression in `model-catalog.functional`: `signed_out`, an `ECONNRESET` failure, then a published list, which writes one warning with the cause and one recovery. |
| 2 | Guest catalogue and status reads that hit the endpoint's deadline, or an unconfirmed reap, lose their cause.                         | The host still logs the code, so this is lost detail under the new bar: #841 (Low), `TODO(#841)` at both endpoints.                                                                                                |
| 3 | The VM Codex RPC client replaced the app-server's error reply with a generic error.                                                  | Fixed: the reply is kept as a `CodexRpcError` cause, with the method and the reply. A test runs the real RPC client against a fake `codex` that refuses `account/read`.                                            |
| 4 | CLI reply text was clipped before redaction; a `success` reply with no body was given refusal context.                               | Fixed: the reader no longer clips, so the logger redacts and then caps. A body-less `success` is `malformed`.                                                                                                      |
| 5 | The tool-server architecture left out `tool_request_aborted` and the level.                                                          | Fixed.                                                                                                                                                                                                             |
| 6 | More unbound sites of the rule (the credential `list` store read, the worker's generation poll, the coordinator's relay I/O).        | Inside #829's exclusion; the sites are added to #829.                                                                                                                                                              |

**The helper.** `isProviderAnswer(error)` in `model-catalog/normalise.ts` holds the one rule. A failed read is the provider's own answer only when it is a `CatalogReadError` with no cause and no context, and its code is `signed_out`, `not_listed` or `unavailable` (a busy account, or no usable models). Every other failure is logged, `timeout` and `malformed` included. Four places ask it: the host worker, the guest catalogue endpoint, the token check and, through the error's shape, the host's relay mapping. The relay mapping gives every guest-reported failure except `signed_out`, and every coordinator outcome of the credential `list`, a context, so the host logs them.

### Pre-review impact check of the round 4 fixes

- Readers of `isProviderAnswer`: `worker.ts`, `shared-vm/model-catalog.ts` and `claude-token-check.ts`. Search: `rg -n "error.unexpected|isProviderAnswer" src`, which now matches only the helper and those three sites.
- What changed for readers of `CatalogReadError`: guest failures now carry context, and `fetchJson`'s JSON failure carries its cause. The codes are unchanged. The one wire change is a body-less Claude CLI `success`, now `malformed` instead of `unavailable`. `model-catalog-cli.functional` passes.
- The worker's run: an expected answer neither opens nor closes it, and a published read still closes it.
- Codex: the `codex_account_unavailable` message is unchanged, so its readers still match it.
- Run: the 13 reader test files (293 tests) and the new tests; all pass.

### Adversarial pass before review round 5 (by hand)

- `signed_out` after an open run: the run stays open until a list is published, which is correct, since nothing has worked yet.
- A guest that answers `unavailable` because it is busy: the host now logs it, as `guest_failure` context. That is a warning while a sign-in change runs, which is acceptable, because the guest's busy refusal is rare and short.
- A relay `timeout` on the credential `list`: now logged with `credential_list`. Before this fix it was a context-free `timeout` that the round 3 rule would also have logged.
- A JSON parse failure: the cause is kept.
- An empty `msg.error` object: still truthy, so it is kept as `{}`.

### PR-C review round 5 (GPT-6.2 Sol, on `371d996b9`)

| # | Finding                                                                                                                                                       | Decision                                                                                                                                                                                               |
| - | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 | The host Claude CLI's offline alias-only list became a context-free `unavailable`, which `isProviderAnswer` treated as expected, so an outage left no record. | Blocking (no record), fixed: the normaliser's `unavailable` carries `claude_cli_models` (`aliases_only` or `none`). The VM setup token's `not_listed` is unchanged. Test in `model-catalog-normalise`. |
| 2 | A token check whose 200 page has no `data` list answered `unavailable` with no record.                                                                        | Blocking (no record), fixed: it writes `claude_token_check_unavailable` with a `malformed` error. Test beside the invalid-JSON case.                                                                   |
| 3 | A `busy` credential `list` gained context and opened the worker's failure run.                                                                                | Low, fixed: `busy` is the guest's own deferral, with no context.                                                                                                                                       |
| 4 | A host CLI deadline dropped the child's `agent_cancelled`.                                                                                                    | Low, fixed: kept as the cause.                                                                                                                                                                         |

Impact check: `isProviderAnswer`'s callers are unchanged. The only code-free `unavailable` errors left are the Codex busy refusals and the `busy` list. Search: `rg -n "new CatalogReadError\('unavailable'\)" src`. The 13 reader files pass (292 tests). Adversarial pass (by hand): a host CLI with no entries at all reads as `none` and is logged; a page list where one page lacks `data` makes `countModels` undefined, so it is logged; a `busy` answer followed by a failure gets a warning from the failure.

### PR-C review round 6 (GPT-6.2 Sol, on `1f1bfadc8`): no blocking finding

The loop stops here. Four Low findings are filed with `TODO`s at their sites:

- \#843: a busy Codex guest answer opens the host's failure run.
- \#844: the guest catalogue logs recovery before an oversized reply is answered `malformed`.
- \#845: tool-call failure records don't carry the request ID.
- \#846: the keep-alive test tears down the fixture before its server and agent.

The commit after this round adds only these comments and the notes, so the code reviewed is unchanged. Task 5.4: the bundle is built and checked; the deployed-VM qualification is recorded on the PR as unverified.

## 2026-12-14 — PR-D (task 6): saved dev logs

### 6.1 Baseline

`pnpm test:dev` on `901435c2d` passed 476 of 476.

### Credential-source search

`rg -n -i "password|secret|token|randomBytes" tooling/dev.cjs tooling/dev/*.cjs` matched 44 lines. Each source and where the launcher now registers it:

| Source                                                                                                                                             | Registered                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Env-file and shell values (`INTAKE_INVENTREE_TOKEN`, `INTAKE_DEV_API_KEY`, provider keys, `*_URL` passwords), `settings.cjs` and `environment.cjs` | `registerEnvironmentSecrets(loaded)` straight after `developmentEnvironment`       |
| The local InvenTree read token (`stack.cjs:20`, `prepared.key`)                                                                                    | `registerSecret` when supervision returns it, and again from the child environment |
| `app.json` (`channelSecret`, database URLs, the fake's `credential`)                                                                               | `registerConfigSecrets(state)` straight after it is parsed                         |
| Every value passed in a child's environment (`INTAKE_PROCESSING_CHANNEL_SECRET`, the writer URL, `INTAKE_DEV_API_KEY`)                             | `launch` registers `environmentSecrets(env)` before it spawns                      |

The other matches are names, paths or comments: `INTAKE_SECRETS_DIR` and `secretsDir`, the allowlists in `environment.cjs`, `settings.cjs`'s refusal tables, the relay flags in `vm.cjs`, and `vm-provision.cjs`'s `randomBytes` image tag.

### Departures from the plan

- **Child environments are registered at `launch`.** Rather than one registration per source, `launch` adds the credentials in each child's environment to its redactor before the child starts. Anything the launcher passes to a child is then known by construction. The env file, `app.json` and the read token are also registered where they enter.
- **`pnpm dev:intake` redacts too.** It uses the same `launch`, so its API child's lines pass the process redactor. It saves nothing.
- **Interface lines.** The exact list is the ready markers and both supervisors' ready prose. Two anchored patterns add the runner's ready line, for each profile kind, and the `web_ready` marker with its two `web` values. Tests check each against the source that writes it.
- **Unchanged JSON stays byte for byte.** A JSON line is reserialized only when a value was redacted.
- **The log root is checked before it is created.** The real path of its deepest existing ancestor is compared with the checkout first, so a refused root leaves nothing in the checkout. It is checked again after `mkdir`.
- **Runs and files.** Run directories are `run-<UTC start>-<6 characters>`. The `owner` record is rewritten through `owner.next` and a rename. A service restarted by a reload appends to its file, and the 20 MiB cap is per file per run.
- **The discard marker** is fixed text, so it is printed and saved without passing the redactor.
- **Runs without an owner record** are named in a warning at launcher start only, not again at stop.
- **A seeded sequence test** covers retention: clean stops, crashes, live and ending launchers, ownerless directories and symlinked entries, with invariants checked after every step. A low-bits generator first hid a mutation that kept every run's PID alive; it now uses the high bits, and both mutations below fail it.
- **The formatter's stop-record fixture** now uses the envelope shape, as PR-B's note left for this PR.

### Limits

- Setup, migration and image-build output runs with inherited stdio. It is neither saved nor redacted by the launcher.
- Lines a child writes after the run's `finish()` are dropped.
- A launcher killed outright leaves no `ended_at`; its run counts as finished once its PID is gone.
- A raw JSON line's keys, and its top-level `event`, `level`, `role` and `time` strings, are not redacted, as Rule 1 sets out for the envelope.
- 6.4, the manual `pnpm dev` start and stop, waits: a `pnpm dev` is already running in the shared development namespace, and a second launcher with its own state directory would claim the same development PostgreSQL with different credentials.

### Adversarial pass before review round 1 (by hand, on the PR-D working tree)

What the change does: `launch` registers each child's environment credentials and redacts every line under the fixed-versus-dynamic policy before printing or saving it. The line writer holds a line up to 1 MiB and replaces a longer one with a fixed marker. Saved runs verify the root, write an `owner` record, cap each file, and prune finished runs at start and stop.

Tried:

- **Redaction**
  - A credential across the old 8,192-character cut: redacted whole.
  - A 1 MiB + 5 byte line: replaced by the marker, and no part of it reaches the terminal.
  - A multi-byte line within the character count but over the byte cap: discarded.
  - A JSON line with `\u0001` beside a token: stays valid JSON.
  - A `__proto__` key: kept as a plain key, since the record is rebuilt with `Object.fromEntries`.
  - A registered key `ready`: the interface lines are unchanged and dynamic values are redacted.
  - A spoofed interface line: it can only be one of the fixed texts, so it carries no dynamic value.
- **Saved runs**
  - Writes after `finish()`: ignored.
  - A relaunch: appends, sharing the cap.
  - A service name with `..`: saves nothing.
  - A symlinked root ancestor into the checkout: refused before anything is created.
  - An unwritable root or state directory: one warning, and the child still runs.
  - A symlinked run entry, and a symlinked `owner`: never followed.
  - Two launchers pruning at once: `rm` with `force`, and a vanished entry is skipped.
- **Ordering**
  - The run is opened before the session is bound, so a failure there cannot skip `session.close()`.
  - A settings refusal exits before any run exists.
  - `finish()` runs after the children and the VM have stopped.
- **Credentials:** the default mock key `owned-fake-token` is long and distinctive. The `INTAKE_CREDENTIAL_REF` value `owned_development` is redacted wherever it appears, as the server's own environment scan already does.

Found and fixed:

- The ownerless warning was printed again at stop.
- The sequence generator's low bits.
- Symlink targets with no owner record, which made a link-following mutation undetectable.
- The session-binding order.

Left as limits above: the raw JSON envelope values. Left as non-blocking: redaction cost on a 1 MiB line with many registered values; a local process swapping the root for a symlink between the check and `mkdtemp`.

Mutations:

| Mutation                                   | Result                                            |
| ------------------------------------------ | ------------------------------------------------- |
| Every run's launcher treated as finished   | The retention scenario and the sequence test fail |
| `stat` in place of `lstat` for run entries | The retention scenario and the sequence test fail |

Both were restored from a copy made beforehand.

### Review round 1 (Codex GPT-6.2 Sol, on `54ee3d4c3`)

No blocking findings. The seven findings sit outside the bar and are filed as known issues, each with a `TODO(#n)` at its site. After PR-Z's review, #854, #857 and #858 were raised to Medium, as `docs/KNOWN_ISSUES.md` ranks development-only defects reachable in ordinary use; the rest stay Low.

| Issue | Finding                                                                                                |
| ----- | ------------------------------------------------------------------------------------------------------ |
| #852  | JSON values are redacted without their field name, so an unregistered token in a `token` field is kept |
| #853  | A deeply nested JSON line overflows the recursive walk and crashes the launcher                        |
| #854  | Managed Lima diagnostics through `commandLogger` skip redaction and saving                             |
| #855  | Any string `ended_at` counts as finished, even an empty one                                            |
| #856  | A log root under `<checkout>/..logs` passes the checkout check                                         |
| #857  | The truncation line takes a file past its cap                                                          |
| #858  | The saved-log tests leave temporary directories behind                                                 |

Pre-round-2 impact check: the follow-up commit adds only comments, so it has no readers, siblings, ordering or state to check.

## 2026-12-14 — PR-Z (task 7): reconcile, sync and archive

### 7.1 Reconciling `tasks.md`

Two boxes outside task 7 were open:

- **3.1, the web baseline.** PR-A never ran it before its changes (see its notes), so it was run here on `3241b2985`, the commit before PR-A merged, in a throwaway worktree. `npx tsx --test tests/functional/local/api/api.test.ts tests/functional/local/app/startup.test.ts` passed 11 of 11. The command ran from `intake-server/`.
- **6.4, the manual `pnpm dev` run.** It was run on `abeae536c`, after PR-D merged, while another `pnpm dev` kept running. The second launcher used its own `INTAKE_APP_STATE` and port, the disposable test PostgreSQL through `INTAKE_DEV_ADMIN_URL`, and the default mock agents, so it managed no VM. It was ready in 27 seconds and stopped on `SIGTERM` with exit 0.
  - The run directory was `0700`, with seven `0600` service files (`agents`, `api`, `apply`, `apply-verify`, `inventory`, `media`, `ui`) and an owner record carrying `ended_at`.
  - `DEV_UI_READY`, `DEV_MEDIA_READY` and the `web_ready` marker were saved unchanged, and the database password appeared in no output or file.
  - The saved runs live under `INTAKE_DEV_STATE`, which defaulted to the shared state directory. The run was removed from there afterwards. The listing is on the PR.

### 7.2 Spec sync

`pnpm openspec:overlap --change bi-056-structured-intake-logging` reported no sync conflicts. It found one delta operation already applied: the `operations-backup-restore` web drain modification that PR-A synced (task 3.7). The main spec's requirement matched the delta word for word, so `openspec archive` rewrote it with identical text, and `operations-backup-restore/spec.md` is unchanged. The archive created `openspec/specs/server-logging/spec.md` with the 12 added requirements. Neither delta is left pending.

### 7.3 Final open items

- **Delivered:** PR-A [#737](https://github.com/MitchReyno/InvenTree-Importer/pull/737), PR-B [#811](https://github.com/MitchReyno/InvenTree-Importer/pull/811), PR-C [#832](https://github.com/MitchReyno/InvenTree-Importer/pull/832) (which fixed #507) and PR-D [#850](https://github.com/MitchReyno/InvenTree-Importer/pull/850), then this archive PR.
- **Related issues still open**, outside this change's fix: #441, #443 and #631.
- **Open known issues** found by this change's audits and reviews, each with its priority on the issue and a `TODO(#n)` where it sits at one site: #631, #692, #693, #694, #695, #696, #697, #702, #703, #705, #706, #707, #719, #724, #725, #739, #741, #743, #744, #745, #746, #747, #748, #780, #781, #808, #809, #810, #812, #814, #815, #819, #829, #830, #833, #834, #835, #836, #838, #839, #841, #843, #844, #845, #846, #852, #853, #854, #855, #856, #857, #858.
- **Plan limit left unbuilt:** setup, migration and image-build output in `pnpm dev` still runs with inherited stdio, unsaved and unredacted by the launcher. Medium known issue #860 owns it, with `TODO(#860)` at `run()`; #854 covers the Lima part.

### PR-Z review round 1 (Codex GPT-6.2 Sol, on `44d05540c`)

The synced spec matched the delta byte for byte, and the drain requirement stayed single. Four blocking record problems were found and fixed:

- Six relative links broke when the change moved into `archive/`. They now reach the repository root and the active `bi-032-name-agent-failure-causes` change.
- The index called every follow-up Low, but #692, #705 and #707 are Medium. The priority claim is dropped.
- The 3.1 record said PR-A's other test files were all new. The claim is removed, and the task names the startup test's path and where it ran.
- The setup-output limit had no owner. It is now known issue #860, with `TODO(#860)` at `run()`.

Pre-round-2 impact check:

- The link fixes touch only the archived plan files. A search found no other broken relative link in the archive.
- `run()` gains a comment only.
- The index entry is the only reader of the priority wording.

### PR-Z review round 2 (Codex GPT-6.2 Sol, on `02cf1189d`)

There were no blocking findings in the diff. The PR body did not name #860, and it now does.

The non-blocking finding said the known issues should use `docs/KNOWN_ISSUES.md`'s heading format and its priorities. All eight issues filed here (#852–#858 and #860) were rewritten with the template headings. #854, #857, #858 and #860, which ordinary development use reaches, were set to Medium.
