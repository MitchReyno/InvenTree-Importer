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

**Non-goals.** Log shipping or tracing; `AsyncLocalStorage` context; showing `correlation_id` in the UI; DBOS's own output; the media stop report's specified fields; provider raw output (`capture-agent-raw-output`); agent turn failure classification (`name-agent-failure-causes`).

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

| # | Finding | Decision |
| --- | --- | --- |
| 1 (Critical) | Saved logs under `.temp/dev-logs/` sit inside the checkout, which the Vite dev server can serve. `frontend/vite.config.ts` has no `.temp` entry in its `fs.deny` list. The media stop report's messages and stacks would be saved there. | Logs move to `<state>/dev-logs/` (the existing dev state directory, outside the checkout), owner-only. Saving is refused for a directory inside the repository. |
| 2 | Code-shaped messages, `error.name` and regex-matched codes can carry a credential, because the credential contract accepts printable ASCII. | Summaries take `type` only from registered or built-in classes, and `code` only from the registered `CODES` list or Node's and `pg`'s own error shapes. Frames must name existing files. Sentinel tests cover allowed fields, a forged frame and nested causes. |
| 3 | pino's `child()` ignores `hooks`, and Fastify wraps `loggerInstance` with its own serializers. | A non-pino `fastifyLogger` adapter implements Fastify's seven methods and drops messages and objects. A proof-of-fit test uses a real Fastify instance. |
| 4 | The tool server hijacks its replies, so `setErrorHandler` never sees a capability-lookup rejection. | A separate requirement and design section: its own `try`/`catch`, `tool_request_failed`, and a 500 when nothing has been sent. |
| 5 | `requestCompleted` misses accepted upgrades, abandoned requests and Fastify's drain-time 503. | Explicit lifecycle points: an `onRequestAbort` hook, a 101 record on the accepted live upgrade, and the drain 503 deliberately unrecorded. Each is a spec scenario. |
| 6 | The catch audit missed language `catch` blocks and event listeners (`header/binding.ts:75–90`, `live/routes.ts:156–161`), and web-area sites had no owning PR. | The audit covers all four kinds, with four classes (absorbed, propagated, refusal, cleanup). Ownership is by directory, with a table in the design; task 3 owns the web directories. |
| 7 | The level filter could suppress `web_draining`. | Lifecycle events are `always` and bypass the filter, with a test at `INTAKE_LOG_LEVEL=error`. |
| 8 | Directory mtime does not show a run is still alive, and the spec named `session-worker.log` where the launcher uses `agents`. | Each run gets a random suffix and an `owner` file (PID and start time). Retention keeps runs with a live owner. The scenario uses `agents.log`. |

### Impact check of the round 1 fixes

- **Registered codes.** Readers: the summary, the catalogue's `code` kind, the tool server's `session_tool_failed`, and a new test tying the startup allowlists to `CODES`. Sibling sites that let a message through as a code were found by `rg -n "\^\[a-z_\]" intake-server/src`:
  - `dev/retained-grants.ts:43`, `dev/setup.ts:210` and `operations/retained-apply-main.ts:23`: added to task 4, with codes registered so command output is unchanged.
  - `agents/tools/server.ts:288`: in task 5.
  - `agents/provider-status-channel.ts:424`: validates channel names, not error codes, so it does not apply.
- **The adapter.** `rg -n "request\.log|req\.log|reply\.log|\.log\.(info|warn|error|debug)" intake-server/src` finds no app code calling Fastify's logger, so only Fastify's own calls reach the adapter.
- **Saved logs moved.** `tooling/dev.cjs:204–208` resolves the state directory before any child launches, so the writer has its root in time. The state directory already holds private dev state, so permissions match its use.
- **Lifecycle points.** `onRequestAbort` exists in Fastify 5.12.7 (`lib/hooks.js:21`). The accepted-upgrade record sits in the live route's own handler, which already owns that socket.
