# Design assessment

## Context and grounding

The [proposal](proposal.md) lists the evidence. In short:

- The intake server has 16 process entrypoints and two Fastify apps, both with `logger: false`.
- About 69 log writes in 36 files call `process.stdout/stderr.write` directly, and each site decides its own shape, stream and error detail.
- Unexpected request errors are not logged at all, and about 40 sites absorb a failure without its cause.
- `tooling/dev/process.cjs` and `log-format.cjs` already render each service's lines with clock, level and label.

**Complexity: medium.** The writer and envelope are small. The work is in three places, each a plan-wide rule below:

- keeping auth tokens and keys out of every line;
- seeing every way a request can end;
- saving and pruning dev logs safely.

Two review rounds found new cases in each, so each is stated once as a rule that makes the class impossible, rather than as a list of cases.

**Decision by Mitch (2026-12-11).** Logs are read only by Mitch, so they carry each error's full detail (message, Postgres `detail`, stack). Only auth tokens and keys are redacted. This replaces the earlier rule that kept every free-text value out of error records.

## Goals and constraints

The goals are the [`server-logging` requirements](specs/server-logging/spec.md):

- one envelope;
- declared fields only;
- full error records, with auth tokens and keys redacted;
- web API request IDs and records;
- `request_failed` under the client's ID;
- the tool server's failure boundary;
- kept causes;
- unchanged interface lines;
- saved dev logs.

Constraints:

- **Shared [code guidelines](../../../../CODE_GUIDELINES.md):** pass dependencies explicitly, avoid hidden globals, use typed errors and never classify by message, and name the units of every limit.
- **Intake guidelines:** wrap listener-ignoring callbacks with `settled`.
- **Existing rules:**
  - `access-identity`: no credential in logs.
  - `operations-backup-restore`: fixed startup, drain and refusal codes.
  - The "Never echoed" token rule.
- **Portable paths:** roots are found from the module's own location or the resolved state directory at runtime, never from a configured checkout path.

## Plan-wide rules

### Rule 1: nothing reaches a line or a saved file without passing the redactor, and every credential is known before it can fail

Rule 1 has three parts.

**Values, not lines.** `log.ts` builds the record tree, unclipped, and passes every dynamic string value in it through the redactor: fields, error messages, `detail`, stacks and causes. Only then does it apply the size caps and serialize, so neither a clip nor JSON syntax can cut a credential before the redactor sees it whole. Every line stays valid JSON.

**Fixed text is never redacted.** Event codes, field names and the fixed text of interface lines (`web_ready`, `DEV_*_READY`, `bench-turn-claimed`, the ready prose) are literals from the code. The redactor runs only on dynamic values, so a short registered key that happens to equal a literal (a development key `ready`, say) cannot change a marker the launcher waits for. The dynamic fields of command results are redacted as values.

**Registered where they enter.** Every credential is registered with the process's redactor at the point it enters the process, before any call that can fail with it. The table is the end state: task 3 (PR-A) registers the web process's sources and the environment scan, and the worker, dev-setup, runner, agent and launcher rows land with the tasks that own those directories (tasks 4 to 6, PR-B to PR-D):

| Credential                              | Registered at                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Credential environment values           | Process start, by explicit name (`INTAKE_DEV_API_KEY` and each provider key variable) whatever their length, plus the existing heuristic scan (`environmentSecrets`) for other names                                                                                               |
| Connection-string passwords             | Process start, from every `*_URL` variable                                                                                                                                                                                                                                         |
| Saved replacement read token            | When the web process loads its file at startup (`loadSavedCredential`)                                                                                                                                                                                                             |
| Candidate read token                    | When Settings admits a validated replacement (after the request is admitted, before the token is used for the probe), `inventory/credential-routes.ts`                                                                                                                             |
| Session capability                      | When the worker mints it, and when the tool server parses a `Bearer` header, before its lookup (`agents/tools/server.ts:257`)                                                                                                                                                      |
| Provider keys                           | When the model-catalogue and credential code read them                                                                                                                                                                                                                             |
| The apply runner's credentials          | When the runner's private JSON config is parsed (`review/runner-config.ts:34–63, 114–139`: three database URLs and an inventory credential), and when the apply child receives its IPC input, before it opens its database (`execution/worker-main.ts:28–36`)                      |
| Development worker credentials          | When the dev state file is loaded (`dev/state.ts:123–139`): its media, processing and scheduler URLs, with each URL's password registered on its own, before the media and processing workers open them (`dev/media-main.ts:9–15`, `dev/processing-main.ts:9–28`)                  |
| First-run development setup             | Role passwords generated by fake and read-only setup (`dev/setup.ts:65–70, 105–125`, `dev/readonly-setup.ts:34–39, 56–70`), through `generatePassword()` before the SQL that uses them; setup's stdio is inherited, so the launcher can't redact it                                |
| The dev state file's `channelSecret`    | When the state file is loaded, before the synthetic worker uses it as an HMAC key (`dev/processing-main.ts:9–17`)                                                                                                                                                                  |
| Generated or mounted database passwords | When generated or read, before the statement that uses them: the agent-writer password (`dev/agent-writer.ts:88`), the local writer's runner and apply role passwords (`dev/local-writer.ts:78`) and the deployment API password (`operations/deployment-provision.service.ts:12`) |

**One ingress for credentials.** `src/redaction/secrets.ts` holds the credential helpers: `generatePassword()`, `readSecretFile(path)`, `secretFromUrl(url)` and `registerSecret(value)` each register what they handle before returning, and return a branded `Secret` type (`secretFromUrl` registers the URL's passwords). SQL that sets a role password goes through one helper in the same file, `rolePasswordSql(role, secret: Secret)`. A guard test, like the `extends Error` one, fails on the literal text `PASSWORD '` or `/run/secrets` in any `.ts` file under `intake-server/src` other than `redaction/secrets.ts` and the existing sites it names as pending, which task 4 (PR-B) moves onto it. The guard flags those two spellings only; it cannot prove that a new credential reader registers its value; review still enforces that rule. The table below lists today's sources the migration moves onto it.

Each migration task still searches its directories for other credential sources (`rg -n "password|secret|token|randomBytes"`) and records every match in `notes.md`. A source outside the helpers, in a form no rule matches, is the rule's residual risk.

**The launcher too (task 6, PR-D).** Until then the launcher formats child output but does not redact it. `pnpm dev` will import the same redactor (as it already imports `src/dev/pg-identity.ts` through tsx). It registers every credential it reads from the env file or passes to a child, and redacts every child line before printing or saving it.

- **Whole lines only.** Since task 2, the launcher's line writer (`createLineWriter` in `tooling/dev/log-format.cjs`) emits each nonempty complete line in a chunk, then flushes the unfinished remainder only if it is longer than 65,536 UTF-16 code units, and flushes any nonempty remainder when the stream ends. That check runs after each chunk, so it is a threshold, not a hard limit: a long line whose newline arrives in the same chunk is emitted whole, and non-ASCII output can exceed the server's byte cap before it flushes; a redactor given that flushed part could see half a credential. Full error records make long lines ordinary. In task 6 (PR-D), the writer instead holds a line up to `MAX_CHILD_LINE_BYTES` (1 MiB). A longer line is discarded whole and replaced by one fixed marker, `[dev] line over 1 MiB discarded (N bytes)`, so no cut can split a credential. The server's own records are capped well below this; only raw library output can reach it.
- **JSON lines as values, fixed text kept.** A line that parses as a JSON object is redacted value by value and reserialized, so it stays valid JSON (redacting serialized text can unescape `\u0001` into a raw control character). Keys and the envelope's fixed values (`event`, `level`, `role`, `time`) are not redacted. A line exactly matching a known interface line (the ready markers and prose the launcher already waits for, from `tooling/dev/profile.cjs` and `dev.cjs`) passes unchanged. Any other line is redacted as text. The same policy applies to the terminal and to saved files. Lines no service controls, such as Hono's raw prints (#631), DBOS output and Node warnings, are therefore redacted for every credential the launcher knows and every credential form, before they reach a saved file.

The capture redactor (`Redactor`, from `agents/raw-output-redaction.ts`) moves to `src/redaction/`, with a re-export at the old path, and keeps its own policy unchanged. Logging gets a separate redactor, `LogRedactor` in `src/redaction/log-redaction.ts`, which reuses the capture redactor's helpers (`quotingUndone`, `jwtSpans`) under its own policy: known values and credential forms only. It does not remove long base64 runs, and after `Bearer` or `Token` it removes the token-shaped run that follows (across escaped separators, per the #534 fix), not the capture policy's fixed 64-character reach. Unknown credentials are recognised by context, not by token shape alone, because a word like `authentication` fits the token alphabet:

- **Anywhere:** registered values, and shapes that identify themselves: `sk-` keys, InvenTree's `inv-…-YYYYMMDD`, JWTs, and a database URL's password, whether in the userinfo or a `password` query parameter (which `pg-connection-string` reads too, `index.js:39–45`). `secretFromUrl` registers both.
- **Only after a credential context:** a `Bearer` or `Token` scheme, an `Authorization:` header, or a JSON key named `authorization`, `token`, `api_key`, `password` or `secret`. There, the following run is removed only when it is credential-like: at least 16 characters from the token alphabet, with at least one digit. That shape test applies only to these context matches; registered values are removed whatever characters they hold.

Matching runs on the value as written and on its view with every layer of JSON quoting undone, up to a fixed number of layers; past that the whole value becomes `[redacted: too deeply escaped]`. A registered value is also searched for in the original text as written, URL-encoded, and JSON-escaped up to four layers deep. Replacements are made on the original text's spans, so non-secret escapes such as `\u00e9` or `\/` are left as written. Prose such as "Bearer authentication failed because the header was empty" survives whole. It gains rules for an `Authorization: Token …` value, InvenTree's `inv-…-YYYYMMDD` token shape (`dev/local-inventree.ts:8`) and a URL's userinfo password. Markers read `[redacted: <kind>]`, named by what matched: a registered value's kind, or the shape or context (so an unregistered `Authorization: Token …` value reads `[redacted: bearer token]`).

**#534.** A message holding JSON text is ordinary here, so the double-escape gap in [#534](https://github.com/MitchReyno/InvenTree-Importer/issues/534) had to be closed. [#601](https://github.com/MitchReyno/InvenTree-Importer/pull/601) closed it in the capture redactor before delivery started. The logging policy reads every layer of JSON quoting through the same engine (`quotingUndone`), and the generator's double-escaped plants cover it.

**Test.** The checks are separate. A seeded generator (`log-redaction-property.test.ts`) registers synthetic values directly, including short ones and one equal to `ready` (registered, never planted). It plants registered values raw, JSON-escaped, double-escaped, Unicode-escaped or URL-encoded, and every credential form raw, JSON-escaped or double-escaped, into random fields, messages, `detail`, stacks and nested causes, including around the string and stack caps. It parses every output line as JSON, checks every decoded string for each planted secret, and prints its seed and inputs on failure. Focused tests cover each registration source this PR wires (the saved and candidate read tokens, the environment scan, a database URL's passwords), the exact `web_ready` stdout line in a process test whose API key, `local`, occurs in that line's text, and the record cap's reduction steps. A launcher variant that feeds plants as unstructured child lines and checks the saved file belongs to task 6 (PR-D).

### Rule 2: one recorder per request owns its record

Every request that reaches Fastify's `onRequest` gets a once-only recorder. The recorder decides exactly one terminal classification, written subject to its level (so a health request at `info` is classified but not written), and is fed by every way a request ends. A request Fastify answers before `onRequest`, such as the drain-time 503, has no recorder:

- the raw response's `finish` and `close` (a response `error` and a request abort both end in the response's `close`, before it has finished);
- while a request is an upgrade candidate, its socket's end of stream, read through a `readable` listener;
- after handoff, the socket's `close`, and the live route's accepted upgrade.

One classifier decides the record. The recorder is the first root `onRequest` hook, ahead of the root guards (`api/server.ts:107–135`), so a request the guards refuse is still recorded. A request is in upgrade mode only when the live route says so. `@fastify/websocket` is registered inside the live route's scope (`live/routes.ts:37–42`), so its marker (`request.ws`) and its hijack exist only there; an upgrade sent to any other route is ordinary HTTP and gets that route's ordinary answer. The live scope adds an `onRequest` hook after the plugin's, and when `request.ws` is set on a GET it calls `requestRecorder(request)?.markUpgradeCandidate()`. Close ownership moves to the socket only at handoff: the live scope's `preHandler` calls `requestRecorder(request)?.handedOff()` just before the plugin's route handler hijacks the reply (`@fastify/websocket/index.js:203–207`), again only for a GET. The WebSocket plugin answers an upgrade-shaped HEAD as plain HTTP, so it is never marked or handed off. Until then the request is ordinary HTTP, so an early 403 from the live route's own checks (`live/routes.ts:43–55`) is status 403, and a client that leaves before handoff is `request_aborted`. The MCP tool server hijacks every reply but is never marked, and it answers ordinary HTTP (`agents/tools/server.ts:250–264, 305–319`), so for it the response's `finish`, `error` and `close` stay in charge. The response's `close` stops deciding only at handoff, not at marking: until then the request is ordinary HTTP. The plugin attaches the `ServerResponse` to the upgrade socket before routing (`@fastify/websocket/index.js:112–124, 203–207`), and that response can close first, which is why it stops deciding at handoff. Node leaves an upgrade socket unread until a reader takes it, so a client that leaves before handoff would otherwise be seen only after `ws` reads it. While a request is marked, the recorder therefore keeps a `readable` listener on the socket, which buffers without consuming, and writes `request_aborted` when the socket ends with nothing buffered; the listener is removed at handoff. Before handoff, the response's first ending decides:

- `request_completed`, with the response's status;
- `request_aborted`, with no status, when the response closed before finishing (or a marked socket ended first).

After handoff, two signals decide: the live handler's `accepted()` when it receives the socket (`request_completed` with status 101), or the upgrade socket's `close` first (`request_completed` with no status and `upgrade_refused: true`). That covers a malformed key: `ws` writes its HTTP refusal straight to the socket (`ws/lib/websocket-server.js:546–561`), where the recorder cannot see the status.

Later endings are ignored. Fastify's own request log lines are switched off entirely: every `LogController` method writes nothing, including `serviceUnavailable` (`fastify/lib/log-controller.js:157–165`). The recorder therefore has no competitor.

A request Fastify answers before `onRequest`, such as the drain-time 503 (`fastify/lib/route.js:484–506`), has no recorder and no record; `web_draining` marks the period.

**Test.** A seeded sequence test, per the implementation standards, drives a real server through random endings:

- normal finish;
- a handler throw;
- a client close before, during and after the handler;
- a partial upload;
- an application-level upgrade refusal (403), a handshake-level refusal (malformed key) and an accepted upgrade;
- drain.

After each run it checks the invariant at `debug` level: exactly one terminal record per request that reached `onRequest`, none for one that did not, and a `request_failed` exactly when the error handler attempted a 500. At higher levels, a record below the minimum is filtered after classification, never reclassified.

### Rule 3: the log root is canonically outside the checkout, and retention only removes finished runs it created

The launcher saves logs under `<state>/dev-logs`. It creates the root (`0700`) if missing, then compares `realpath(root)` with `realpath(repository)`. If the root is the repository or inside it, by any route including a symlinked ancestor of `INTAKE_DEV_STATE`, saving is refused with one warning. `stateDirectory()` resolves only lexically (`dev/pg-identity.ts:48–51`), so the check uses real paths. Run directories are created inside the verified root with `mkdtemp`.

Retention runs twice: at launcher start, and at a clean stop just after the run's `owner` record gets its `ended_at`. It touches only entries that:

- match the run-name pattern;
- are directories, not symlinks (`lstat`);
- are finished by the rule below.

It removes them without following links.

**Finished.** Each run directory holds an `owner` record, written first. It holds the launcher's PID and start time, and on clean exit its `ended_at`. A run is finished when:

- `ended_at` is set; or
- the owner PID is gone.

The `owner` record must be a regular file, checked with `lstat` and opened with `O_NOFOLLOW`; a symlinked owner counts as no record. A matching directory with no valid owner record is never pruned, because nothing proves the launcher made it. It is left for manual cleanup and named in a launcher warning. The owner record is written straight after `mkdtemp`, so only a crash between the two leaves one.

The record is kept after exit, so eleven quick clean runs still prune to ten. PID reuse can only keep a run longer, never delete a live one.

**Why outside the checkout.** The Vite dev server, and the tailnet serve `pnpm dev` can start, serve files in the checkout that `frontend/vite.config.ts` doesn't deny.

**Limit.** Vite checks a requested path lexically, then follows links when opening it. A symlink placed inside the checkout and pointing out to the log root would make saved logs servable. Nothing in the repository or its tooling creates such a link, so this is recorded as a plan limit rather than guarded. Saved lines are redacted under Rule 1 either way.

**Test.** Under a temporary state directory:

- a state directory reached through a symlinked ancestor that points into a temporary "repository";
- eleven recent clean exits alongside a live run and an ownerless run, which is kept with a warning;
- a symlinked run entry pointing at another directory;
- an unwritable root.

Each is refused, kept or pruned as the rule says.

## Decisions and alternatives

### An in-house writer behind a typed facade

**Choice.** `src/events/log.ts` exports:

- the `EventLog` interface;
- `processLog({ role, level, fd })`, which builds the root logger;
- `recordingLog()`, a test double.

It writes each record with synchronous `fs.writeSync` calls, looping until the whole line is written (see "Writing a whole line"): JSON, one line. A write error (`EPIPE` on a closed stderr) disables writing for the process and never escapes into the caller. Levels are a fixed order (`debug` < `info` < `warn` < `error`). `child(bindings)` returns a logger whose records also carry those bindings, each checked against the catalogue's binding list. There is no dependency.

**Rationale.** The proposal first recommended pino as the engine, for its Fastify integration and maintained output plumbing. Review round 1 showed Fastify's integration must go through our own adapter (below), because Fastify wraps any logger it is given with its own serializers. That left pino supplying only a sync JSON writer and a level filter. Those are about 40 lines, which the facade's tests already cover. pino would also have to be bundled into the VM guest (`intake-server/scripts/build-guest.cjs`), a new risk for no remaining gain.

**Rejected:**

- **pino 10.4.0 behind the same facade.** As above. It remains a drop-in engine if throughput ever matters, since only `log.ts` would change.
- **LogTape, winston, consola, OpenTelemetry and pino-pretty.** See the proposal.

**Accepted trade-off.** We own about 150 lines of writer and child logic, with their tests.

### A catalogue declares every event, its level and its fields

**Choice.** `src/events/catalogue.ts` holds one `as const` table that maps each event code to:

- its level;
- whether it is `always` written (lifecycle events: startup refusals, `web_draining`, the `*_stopped` events);
- its field kinds: `string`, `number`, `boolean` or `error`.

Writers call `log.write('lot_claim_retrying', { error })`, and TypeScript derives each event's field types from the table. At runtime the facade:

- drops undeclared fields and counts them in `dropped_fields`;
- clips strings to 4096 characters;
- passes `error` values through `errorRecord`.

`always` events bypass the level filter, so `INTAKE_LOG_LEVEL=error` cannot suppress the drain record `operations-backup-restore` requires.

**Rationale.** Levels and fields can be reviewed in one place, and an event code can be traced from the terminal to its declaration. Typed fields keep records consistent, so the dev renderer and `jq` see the same shape every time.

**Rejected:** free-form `log.info(fields, msg)`. Records drift in shape, and the renderer can't rely on them.

**Accepted trade-off.** Adding an event means editing the catalogue.

### Error records with full detail

**Choice.** `errorRecord(value)` in `src/events/error-record.ts` returns:

- `type`, from the error's class (its constructor's name, so a `pg` error reads `DatabaseError`), and `name` too when it differs (`pg` sets `name` to `'error'`, `pg-protocol/dist/messages.js:37–40`); `message`, `code` and `stack`;
- the `pg` fields `detail`, `hint`, `constraint`, `table`, `column`, `schema` and `where`, when present;
- the system-error fields `syscall`, `errno`, `address` and `port`, and SQLite's `errcode`, when present;
- `cause`, recorded the same way, at most 5 deep, with a visited set against cycles;
- for an `IntakeError`, its declared `context` fields; for a foreign error caught at a logging point, the `UnexpectedError` wrapper described in the next decision;
- for an `AggregateError`, its first five `errors`, recorded the same way.

`errorRecord` does not clip: `log.ts` applies the caps after redaction, under Rule 1. A string keeps 4096 UTF-16 code units and a stack 16384, and each clipped value then gains a `…[N more]` marker on top. A whole serialized record is capped at `MAX_RECORD_BYTES` (65,536 bytes of UTF-8). If it would exceed that, these steps apply in order until it fits:

1. Every cause's stack is cut (all errors below the leading one, at once).
2. Every cause is reduced to its `type`, `name` and `code`.
3. The leading error keeps `type`, `name`, `code`, its message clipped to 1,024 characters and its stack clipped to 4,096.
4. The event's other fields are dropped and counted in `dropped_fields`; bindings stay.
5. If it still doesn't fit, a fixed small record is written instead, the one case where causes are not kept: `time`, `level`, `role`, the event, the leading error's `type` and `code` (when it has one) and `record_omitted: { bytes, errors }`, without the child's bindings. The spec's cap requirement does not name this exception; it is a design limit.

Before these steps, the tree itself is bounded: at most 20 error nodes in all (causes and aggregate children counted together, with `more_errors: N` for the rest), and identity strings (`type`, `name`, `code`) clipped to 256 characters. Step 5 fits whenever the role and event are the short fixed names callers pass, so the cap holds for every intake-server process. The launcher holds a JSON line whole up to that bound; the VM relay does not yet frame every envelope line to it, which is task 5 (PR-C).

**Writing a whole line.** A single `fs.writeSync` to a pipe can write only part of a long line: a Node 24 probe in review round 7 wrote 65,536 of 123,033 bytes with no error. `log.ts` therefore loops until every byte of the line, newline included, is written. On `EAGAIN` it waits (`Atomics.wait`, 5 ms) and retries without a deadline, so while the sink stays writable a started line is always finished and interface markers are written whole. Another write error after a short write leaves the prefix in the stream: the logger then disables its sink, and the marker helper rethrows. A reader can still receive a long line across several chunks, so readers frame lines on the newline (the dev launcher buffers split chunks). A reader that stops reading therefore blocks the writing process, just as a blocked terminal does today; that is accepted, since the readers are the launcher, the relay and the deployment's log collector, all of which read continuously. One logger's records are never interleaved, because its writes are synchronous; this does not order writes by unrelated writers sharing the fd. A thrown non-error is recorded as `{ type: "non_error", message }`, its message the value's string form or `[unprintable value]` when that conversion throws; at a logging point that wraps foreign errors it becomes the cause of an `UnexpectedError`. `errorRecord` never throws: any getter that throws is treated as missing (#693 records one exception).

Redaction is not this function's job. `log.ts` redacts each string value of the built record before capping and serializing it, and redacts the fixed small record's strings too (Rule 1). Redacting whole lines is the launcher's separate job, in the later task that saves dev logs.

**Rationale.** The full message, `detail` and stack are what a developer needs to diagnose a failure without reproducing it. Mitch is the only reader of these logs. An earlier draft kept only codes and source locations, which lost the explanation for most failures.

**Rejected:**

- **Codes and frames only** (the earlier draft). Too little to diagnose with.
- **pino's `err` serializer.** It copies every enumerable property, including large or binary ones, with no depth or size bound.

**Accepted trade-off.** Records can hold user and agent text (a check violation's `Failing row contains (…)`), so a record can be a few kilobytes. The clipping bounds bound it.

**Media stop report.** `media/stop-report.ts`'s fields are redacted, then clipped, as the general rule does. The development decoder's stop is a `development_decoder_stopped` record through `errorRecord`. A decoder owner's failure no longer writes its own line: it reaches the elector as `LocalDecoderOwnerFailed` with the owner's report as its cause, and the caller that waited for a decoder records it under its own event.

### Our own errors lead; library errors are their causes

**Choice.**

- **One base class.** `src/errors/intake-error.ts` defines `IntakeError extends Error`, with a `code` and optional declared `context` fields (such as `batch_id` and `lot_id`). Every error class in `intake-server/src` extends it; the plan counted 32 (`extends Error`), delivery found 34, and later tasks add their own subclasses. `code` is an abstract string property, so TypeScript refuses a concrete subclass that doesn't declare one; that the value is a fixed snake_case literal is a convention, not a type guarantee. A class that has none today gets a stable code named after it (`ProjectionAborted` gets `projection_aborted`, and its `reason` becomes a context field). Each keeps its constructor, so its throwers and `instanceof` checks are unchanged. A test fails on any direct `class … extends Error` declaration left in `src` other than `IntakeError` itself, TypeScript's abstract `code` guarantees every concrete subclass declares one; a unit test also logs a listed sample of real instances and checks each emitted `code` value.
- **Wrap where no caller still decides on the raw error.** A module wraps a foreign error (library, database, runtime) in its own `IntakeError` subclass, with `{ cause }`, where the error crosses its boundary. The new error names what the module was doing. A caller up the chain may decide on the raw code, as `session-runner.ts:1476–1486` does for the `55P03` from `requireTurnOwned`'s `FOR SHARE NOWAIT` (`agents/session/slots.ts:274–287`). There the callee throws a typed error instead (such as `SlotLockBusy`, with the raw error as its cause), and the caller checks that type. Before wrapping in a function, each task searches that function's callers for raw-code and foreign-type checks and records the result. Today's raw-code decisions include:

  - `ENOENT` in `media/blob-store.ts`, `media/*-main.ts`, `media/local-launcher.ts` and `dev/pg-identity.ts:59`;
  - `ESRCH` in `agents/child.ts:302`;
  - `55P03` in `agents/session/session-runner.ts:1483`, raised in `slots.ts`.

  Wrapping happens at the boundaries each migration task already touches, not across every `await`.
- **Logging points never drop an error.** The 500 handler, worker stop handlers, `settled` escapes and absorbed-work records log whatever they catch. If it isn't an `IntakeError`, `errorRecord` presents it as `{ type: "UnexpectedError", code: "unexpected_error", caught_by: <event> }` with the original as its cause, so every record still leads with our error.
- **Depth.** The cause chain is recorded five deep (up from three), since wrapping adds a level.

**Rationale.**

- The top line says what our code was doing, in our words and codes; the cause keeps the library's full detail. A reader sees both what failed and why.
- It applies the code guidelines' "typed/tagged domain errors" and "preserve causes". [#441](https://github.com/MitchReyno/InvenTree-Importer/issues/441) is this rule broken: a wrapping error without its cause.

**Rejected:**

- **Logging only errors that were wrapped.** The unexpected, unwrapped errors are the ones most needed; they would vanish.
- **Wrapping where an error is first caught.** It would hide the raw codes the modules above decide on.
- **A registry of "our" classes instead of a base.** It is two mechanisms where one suffices, and a new class could be forgotten.

**Accepted trade-off.** A one-line change to each existing class declaration (34 at delivery), spread across directories later PRs own. It goes in task 1 so later PRs start from it. Classes inside `agents/` are touched there too; the change is one line each, so conflicts with active agent-area plans stay trivial.

**Choice.** Each entrypoint builds one root logger with its role and passes it down. Modules receive an `EventLog`:

- through their existing options or dependency objects, such as `SessionRunnerDeps`, `ResearchBrokerDependencies` and the register functions' options;
- or as a new named parameter where none exists.

**Rationale.** The shared guidelines say "Pass dependencies/configuration explicitly… avoid hidden globals". Tests use `recordingLog()` instead of replacing `process.stderr.write`.

**Rejected:**

- **A module-level singleton.** A hidden global with import-order state.
- **`AsyncLocalStorage`.** Hidden context, unproven across DBOS workflows.

**Accepted trade-off.** Signature changes in about 36 files.

**Callers in another PR's area.** When a task adds a required `EventLog` parameter to a function whose runtime caller lies in a later task's directories, the earlier task also updates that call site with the caller process's root logger. Example: PR-B's `triggerExamine`, `applyPendingIdentityWork` and `claimLotGroups` are called from `agents/session/session-worker-main.ts`. PR-B creates that process's root logger there and passes it in: `triggerExamine` takes the log in its options, and the other two take keyed runs built from it, and PR-C migrates the rest of the file. The apply child gets no environment beyond `PATH` (`execution/supervisor.ts:24–31`), so its validated level travels in a typed field of its IPC input.

### Fastify: an adapter, a silent log controller and the Rule 2 recorder

**Choice.**

- **Fastify options:**
  - `loggerInstance`: `fastifyLogger(log)` in `src/events/fastify-logger.ts`. It implements the seven methods Fastify requires (`fastify/lib/logger-factory.js:67–80`). Fastify wraps it with `child({}, { serializers })` (`fastify/lib/logger-pino.js:28–36`); the adapter ignores the options, so Fastify's `err` and `req` serializers never run. Each call writes `framework_<level>` with Fastify's message (redacted as a dynamic value) and, when it passes an error, its `errorRecord`. Fastify's `trace` maps to `debug` and `fatal` to `error`, so Fastify's default client-error line (at `trace`, `fastify/fastify.js:963–992`) is a `framework_debug` record. Malformed request bodies are not framework records: Fastify sends them through `reply.send(error)` (`fastify/lib/content-type-parser.js:230–238`), the app's error handler answers 400, and the recorder writes `request_completed` with status 400. It drops `req` and `res` objects, because they carry headers that the request record already summarises.
  - `genReqId: () => randomUUID()`.
  - `requestIdHeader: false`, the default.
  - `logController`: a subclass whose every method writes nothing. Fastify 5.12 replaces `disableRequestLogging` with this option (`fastify.d.ts:135`).
- **Hooks:** an `onRequest` hook creates the Rule 2 recorder and subscribes it to `reply.raw`'s `finish` and `close`. For an upgrade candidate it also watches the socket until handoff, then records the socket's close. The live route's WebSocket handler tells the recorder it accepted the upgrade.
- **Record fields:** `request_id`, `method`, `route` (`request.routeOptions.url`, or null when unmatched), `duration_ms`, and `status` only when an HTTP status is known: `request_aborted` and a handshake refused after handoff have none. Health, readiness and static assets log at `debug`.
- **Errors:** `setErrorHandler` writes `request_failed` with the request ID and error record whenever it attempts a 500 answer, whether or not the client is still there to receive it. The recorder's terminal record shows what the response did.
- **Listen address:** `listen` uses `listenTextResolver: () => 'listening'` (`fastify/lib/server.js:376–394`).

**Rationale.** pino's `child()` ignores `hooks` (`pino/lib/proto.js:85–176`), so only a non-pino adapter keeps Fastify's serializers, and the raw headers they log, out. Route patterns keep path IDs and queries out. Random IDs make `correlation_id` unique across restarts.

**Rejected:**

- **Fastify's `requestCompleted` and `onRequestAbort` as the record source.** They miss a fully received request whose client closes mid-handler, and log on their own during drain (round 2).
- **Honouring a client `x-request-id`.** It would let a client choose log identities.

### Session tool server: a recorder and a pre-transport boundary

**Choice.** The MCP tool server (`agents/tools/server.ts`) gets:

- the same adapter, `genReqId` and silent controller;
- the Rule 2 recorder, so every request, including one answered inside the transport, gets one `tool_request_completed` or `tool_request_aborted` record with its status;
- a `try`/`catch` around everything before `transport.handleRequest` (capability lookup and `server.connect`). A failure there writes `tool_request_failed` with the error record and answers 500 `{"error":"tool_request_failed"}` if nothing has been sent, or destroys the socket.

The tool-call catch keeps `session_tool_failed` and gains the error record.

**Not owned.** Inside `transport.handleRequest`, `@modelcontextprotocol/node` 2.1.2 calls `@hono/node-server`'s request listener with no error handler (`dist/index.mjs:237–244`). Hono answers fetch failures with 500 (`:876`), and on a response failure prints the raw error and writes its message (`:877–889`). The recorder sees the status, but not the cause. Hono's raw print bypasses the redactor; it is a pre-existing defect, filed as [#631](https://github.com/MitchReyno/InvenTree-Importer/issues/631).

**Rationale.** Owning Hono's boundary means replacing the MCP Node adapter, which is out of proportion here. The recorder still gives every tool request a record.

**Rejected:** putting the tool server under the web API's error handler. A hijacked reply never reaches it.

### Absorbed failures: a failure-run helper and a catch audit

**Choice.** `failureRun(log, { failed, recovered })` writes the `failed` event once when a run of failures starts and `recovered` once when it ends. Its state is one in-memory boolean per loop, as `processing/match/sweep.ts` hand-codes today. `succeeded()` is called only on evidence that the failed kind of work has now succeeded. For the scan, a pass whose reads all succeed is that evidence, even with an empty queue; for settle, an idle pass never is. Match's sweep resolves every second even when failed requests are waiting out their backoff (`processing/match/settle.ts:716–745, 777–800`). So the sweep keeps two runs, one per kind of work:

- **Scan** (`match_scan_failed` / `match_scan_recovered`): the drift scan, the read of departed failed requests (while any are remembered) and the pending-list query. Any later pass where all of them succeed recovers it, even with an empty queue, unless that pass then fails to save a request's backoff (`MatchDeferFailed`), which is a database failure and keeps the run failed.
- **Settle** (`match_settle_failed` / `match_settle_recovered`): it remembers the IDs of the requests whose settlement failed. It recovers once every one of them has left that set by settling successfully or by being superseded. The recovery record counts each.

Another request settling while a failed one waits out its backoff is not settle recovery.

**Per-item runs for the other keyed sweeps.** The lot-claim, failed-group, rendition backfill, figure render and identity work sweeps use `keyedFailureRun(log, { failed, recovered })` instead: a run per piece of work, keyed by (batch, stage) pair, failed attempt, preview, render or identity proposal, plus a key for the sweep's own read (`scan`; `pending` for identity work, cleared by the next pending read that works). A proposal's key is cleared when its own transaction commits. The backfill keeps three runs: the pass's reads (`rendition_backfill_failed`/`_resumed`), decoder admission (`rendition_backfill_admission_failed`/`_recovered`, recovered only by a granted admission, never by a busy decoder), and each chosen preview. A read failure, a render failure or a skip ends through one helper that settles first, then writes at most one failure record with every cause, and logs a skip only once committed. A failed publication transaction rolls back, records the interruption once, and leaves the claim held until it expires. A key writes `failed` when it starts failing and `recovered`, naming that work, when the same key's work next goes through. A claim goes through when it creates a group or ends a lot. Work that only waits (a pair another sweep holds, an archived batch, no configured provider) keeps its key failing. Work that ends for good, or a pair with nothing left to claim, is forgotten without a record. There is no sweep-wide recovery, so one item cannot hide or fake another's. Mitch chose this over reconciling each remembered key against PostgreSQL on every pass, which Match's settle run does, after two review rounds found sweep-wide recovery wrong in both directions.

**The settle loop's outcome contract.** Task 3 adds an `onOutcome` observer to `settlePendingSearches`, called for each request the pass attempts with its key (`lotId` and `generation`; the log records write `lot_id`) and outcome, even on a mixed pass: `settled` or `superseded` once committed, or `failed` with the original error. `failed` is reported before the backoff is saved, so it does not prove the backoff was saved; the key enters the failure set either way. The existing array return is kept, so its callers and the PG test's empty-array check (`tests/header/header-match-work.integration.test.ts:87–98`) are unchanged. If `deferRequest` itself then fails, the pass throws `MatchDeferFailed` whose cause is an `AggregateError` of the original failure and the defer failure; the rest of that pass's requests are not attempted, and the sweep records it on the scan run. Keys leave the set only on persisted evidence: a later `settled` or `superseded` outcome for the key, or a check at the start of each pass that reads the generation's stored state, which catches one another sweep settled before this pass's pending scan. A remembered key whose row is no longer stored counts as settled, though no outcome was recorded for it.

Every place in `intake-server/src` that catches a failure is classified. That covers `.catch(` handlers, `settled()` escapes, language `catch` blocks and `'error'` listeners. Each is one of:

- **absorbed work**: it gets a `warn` record with its error record. Examples: the target-health scope read (`header/binding.ts:75–90`), a live-update socket closed on a projection fault (`live/routes.ts:156–161`), and the operator-review delivery (`operator-review/routes.ts:77–86`).
- **propagated**: rethrown, or turned into a typed result its caller reports, keeping the original as its cause.
- **converted to a public refusal**: turned into a typed refusal whose response drops the original, such as Settings' probe failure becoming `target_unavailable` (`inventory/credential-routes.ts:54–60`). It gets a `warn` record naming the refusal code with the original error's record, since the refusal response carries none of it. A refusal can also be kept as an issue inside a successful answer, as Preparation does with a target read refusal.
- **deliberately silent**: an expected end that is not a failure, such as the projection catch when a socket's close aborts it; it gets a one-line comment.
- **deliberate refusal**: an expected domain outcome answered to the user.
- **cleanup**: silent, with a one-line comment naming why.

Ownership is by directory:

| Task (PR) | Directories                                                                                                                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3 (PR-A)  | `main.ts`, `config.ts`, `api/`, `attention/`, `capture/`, `header/`, `inbox/`, `inventory/`, `live/`, `operator-review/`, `records/`, `review/` except `review/runner-main.ts`, `processing/match/` |
| 4 (PR-B)  | `db/`, `dev/`, `digest.ts`, `events/`, `execution/`, `media/`, `operations/`, the rest of `processing/`, `research/`, `review/runner-main.ts`, `workers/`                                           |
| 5 (PR-C)  | `agents/`                                                                                                                                                                                           |

Each task records its search and every match's class in `notes.md`.

**Rejected:** a lint rule banning empty catch handlers. It is too blunt for cleanup; the comment markers give the review signal.

### Streams and interface lines

**Choice.**

- Every log record goes to stderr.
- These keep their exact bytes and stream through `writeMarker` and `writeResult` in `src/events/interface-lines.ts`, which bypass the logger:
  - ready markers (`web_ready`, `DEV_*_READY`, the supervisor and runner ready prose, `FIGURE_RENDER_READY`, `SYNTHETIC_PROCESSING_READY`);
  - `bench-turn-claimed`;
  - command results (`designation_*`, `operations_complete`, `operations_refused`, `retained_apply_*`, `held_capacity_checked`, `Intake migrations verified.`, the media worker outcome messages, the GC result).
- `web_draining` and `web_startup_refused` stay fixed-code `always` records and move to stderr. `web_startup_refused` also carries the refusing error's record (the `operations-backup-restore` delta allows it), except when `INTAKE_LOG_LEVEL` is empty or names no level: no logger exists yet, so that refusal is code-only. The startup catch around the guarded block (`main.ts:174`) rethrows a failure as `WebStartupRefused`, with its code and the original error as its cause, so the record has the real failure. A failure before that block, in configuration or pool construction, reaches the top-level catch without a `WebStartupRefused` wrapper; the logger then records it as a foreign error, an `UnexpectedError` with the original as its cause. Either way the record is the error record under the usual caps, not an unbounded copy. On an incompatible-migration restart, `operations-recovery.functional.test.ts` checks the web child's bounded stderr capture holds the `web_startup_refused` event name and neither the API key nor the fixture's full database URL; it does not inspect the error payload. `web-process-logging.functional.test.ts` covers a real startup refusal and checks the password is absent from both streams.

**Rationale.** Diagnostics on stderr and results on stdout. The launcher merges both, so a developer sees no difference.

**Accepted trade-off.** Tests that read `figure_render` and `held_capacity_released` from stdout switch to stderr.

### Dev launcher: renderer, configuration and saved runs

**Choice.**

- **Renderer.** `log-format.cjs`:
  - frames lines across split chunks (`createLineWriter`) and assembles each record's output lines;
  - uses a record's `time` for the clock column when it parses;
  - hides `role`, because the service label already shows it;
  - renders an `error` record as its type and message on the line, followed by indented context and `detail`, each aggregate child and cause one step deeper, omission counts, and the stack of the deepest error on the main `cause` chain that has one (not necessarily where the failure began, for an aggregate).
- **Configuration.** `INTAKE_LOG_LEVEL` is added to the launcher's environment allowlist (`tooling/dev/environment.cjs`) and forwarded to the services it starts (`tooling/dev/stack.cjs:93–96`). It is read from the shell or the selected env file like the other `INTAKE_*` settings, and nothing else is widened. `pnpm dev:intake` builds its own allowlist (`tooling/dev/api.cjs:12–39`), which also gains it. Task 3 owns this. Its tests check the pieces separately: env-file loading, the launcher's service environment, `pnpm dev:intake`'s allowlist, and a real web child given a bad level directly; no single test launches a service with the level read from the selected file. Both launchers detect readiness by the `"web_ready"` substring in combined child output; the exact stdout line is the interface the process test protects.
- **Refusing a bad level.** An invalid `INTAKE_LOG_LEVEL` is found before any logger exists. Startup writes one fixed `web_startup_refused` record with code `invalid_log_level` through a minimal writer that needs no level, and exits non-zero. `startupFailureCode` (`main.ts:80–94`) maps that error, and the outer catch keeps the code it was given.
- **Saved runs.** Under Rule 3, `process.cjs`'s `launch` appends each child's lines unchanged to `<state>/dev-logs/<run>/<service>.log`:
  - `<state>` is the state directory `dev.cjs` already resolves (`stateDirectory` in `intake-server/src/dev/pg-identity.ts`: `INTAKE_DEV_STATE` or `~/.local/state/bench-intake`).
  - Service names are the launcher's own (`api`, `apply`, `media`, `agents`, `processing`, `inventory`, `ui`, …).
  - A writer that reaches `MAX_SERVICE_LOG_BYTES` (20 MiB) writes one `{"event":"dev_log_truncated"}` line and stops. Any file error prints one launcher warning and disables saving for that service.
- **The apply worker's output.** The supervisor forks the apply worker with all output discarded (`execution/supervisor.ts:24–31`), so its records would go nowhere. The fork pipes the child's stderr instead, and the supervisor relays each line to its own stderr unchanged. The child's lines are already redacted records. Its environment (`PATH` only) and its IPC results are unchanged. Task 4 owns this.
- **Not saved.** Setup and migration steps run through `run()` with inherited stdio and are not saved.

**Rationale.** It reuses the formatter the team already reads, and raw lines stay greppable. Saved lines are what the services wrote. Until each migration lands, legacy lines haven't passed the redactor, which is one more reason they stay outside the served checkout.

**Rejected:**

- **pino-pretty.** It would duplicate the renderer.
- **Saving rendered lines.** They lose structure.
- **`.temp/dev-logs/` in the checkout.** Servable by the dev server.

## State, authority and failure behavior

| State                               | Meaning                                                      | Set by                                     | Cleared by                             | Read by                    | Invariant                                                                                                 |
| ----------------------------------- | ------------------------------------------------------------ | ------------------------------------------ | -------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------- |
| Failure-run flag (memory)           | A run of failures is in progress for one loop                | `failed()`                                 | `succeeded()`; restart                 | `failureRun`               | One `failed` record per run, one `recovered` after it                                                     |
| Keyed failure set (memory)          | The pieces of work whose last attempt in this process failed | `failed(key)`                              | `succeeded(key)`, `gone(key)`; restart | `keyedFailureRun`          | One `failed` record when a key starts failing; one `recovered` only when that key's own work goes through |
| Request recorder (memory)           | Whether this request's record is written                     | `onRequest`                                | First ending                           | The recorder               | Exactly one terminal classification per request that reached `onRequest`, written subject to its level    |
| Run `owner` record (developer file) | Launcher PID, start time, `ended_at`                         | Launcher start; clean exit sets `ended_at` | Retention, with its run                | Later launchers' retention | A run whose launcher is alive is never removed                                                            |

Further points:

- **No app state.** The change persists nothing in the app.
- **Authority.** No new capability. Logs gain error detail. Auth tokens and keys are removed by Rule 1, and Fastify's header-carrying serializers are dropped.
- **Request ID format.** `correlation_id` stays an opaque string (`api/errors.ts:15`); the frontend does not read it.
- **Coordination with `bi-032-name-agent-failure-causes`.** That plan adds fixed events (`turn_end_field_dropped`, `journal_detail_unavailable`) in `shared-vm/turn-end.ts` and the guest. Whichever change merges second declares them in the catalogue and moves their writes onto `EventLog`, keeping the names. The coordinator cause of [#441](https://github.com/MitchReyno/InvenTree-Importer/issues/441)/[#443](https://github.com/MitchReyno/InvenTree-Importer/issues/443) stays with that plan.

## Verification strategy

| Outcome or risk                                 | Check                                                                                                                                                                                                                                                                                                       | Boundary it establishes                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Envelope, levels, `always`, `invalid_log_level` | Fast unit tests of `processLog` writing to a temporary fd                                                                                                                                                                                                                                                   | The facade's output                                                       |
| Allowlist and clipping                          | Unit tests and a `@ts-expect-error` type test                                                                                                                                                                                                                                                               | Compile-time and runtime field control                                    |
| Wrapping                                        | A guard test for `extends Error` in `src`; the 500 handler, a worker stop and an absorbed-work record each given a raw library error lead with `unexpected_error`; the `ESRCH` and `ENOENT` paths' existing tests pass unchanged; a held slot still takes the existing capacity path through `SlotLockBusy` | Our error leads; raw-code decisions still work                            |
| Rule 1                                          | The seeded redaction generator above (every line parsed as JSON, including the #534 double-escape and short-key cases), the focused registration, marker and cap tests, and (task 6) its launcher variant; a rejected Settings candidate whose probe error quotes it                                        | No token or key survives in a line or a saved file; lines stay valid JSON |
| Error records                                   | A PG-tier test: a real duplicate key through the database layer (which unwraps Drizzle to the `pg` error, `db/database.ts:11–20`), wrapped in a test `IntakeError`; the record leads with the wrapper, and its cause holds `code: "23505"`, `detail` and `constraint`                                       | Full detail kept under our error                                          |
| Sync flush                                      | Process test: a tsx child logs then calls `process.exit(1)`, and another throws uncaught after logging; both records arrive                                                                                                                                                                                 | No loss at exit                                                           |
| Rule 2 (web)                                    | The seeded real-socket sequence test above, plus a 500 under the response's ID, a 409, a client `x-request-id` ignored, health at debug, and Fastify's own client-error and malformed-body emissions                                                                                                        | One record per request; Fastify's text dropped                            |
| Tool server                                     | Process test over a real connection: a rejected capability lookup gives `tool_request_failed` and a 500; a fault injected inside the transport gives a `tool_request_completed` with status 500                                                                                                             | The pre-transport boundary and the recorder                               |
| Lifecycle bypass                                | Process test: web at `INTAKE_LOG_LEVEL=error` receives SIGTERM, writes `web_draining`, exits 0                                                                                                                                                                                                              | The drain record                                                          |
| Level forwarding                                | Separate tooling tests: the env file's `INTAKE_LOG_LEVEL` is loaded, it is in the launcher's service environment and `pnpm dev:intake`'s allowlist, and an unrelated variable is not; a real web child refuses a bad level                                                                                  | Configuration path                                                        |
| No secret in logs                               | Process test extending `operations-recovery.functional.test.ts`: saved replacement token, target read failure and forced 500; all stderr is scanned for the raw and JSON-escaped token, API key and DB URL                                                                                                  | `access-identity` on the real web process                                 |
| Kept causes                                     | `failureRun` unit tests; the sweep, lot-claim and coordinator tests on `recordingLog`, including the #507 release-write rejection                                                                                                                                                                           | Per-site behavior                                                         |
| Interface lines                                 | The launcher, relay and process tests that read them (`dev-log-format`, `relay-turns`, `startup`, `stale-slots`, `figure-renders`, designation) pass with only stream changes                                                                                                                               | No consumer broke                                                         |
| Guest bundle                                    | `intake-server/scripts/build-guest.cjs` builds; the relay test and a bundled-guest run show the exact `bench-turn-claimed` line and envelope records; deployed-runner qualification per `tooling/deployment/README.md` when a VM is available, otherwise recorded as unverified                             | The deployed guest                                                        |
| Rule 3                                          | The temporary-state tests above                                                                                                                                                                                                                                                                             | Safe retention                                                            |
| Catch audit                                     | Each task's recorded search and classification                                                                                                                                                                                                                                                              | Coverage of absorbed failures                                             |

The full PostgreSQL and process tiers run in CI. Locally, only the files covering each PR run, per `AGENTS.md`.

## Migration, rollout and recovery

- **No data migration and no deployed log consumers.**
- **Order:** the renderer reads both shapes before any service emits the new envelope (PR-A). Services then move one group per PR. Each PR updates the tests and docs that name its lines: `intake-server/ARCHITECTURE.md` "Never echoed", and `tooling/deployment/README.md` for `vm_*` timing and `vm_turn_capacity`, which become stderr records with the same names and fields.
- **Relay framing.** The VM relay forwards any unfinished line longer than 4,096 characters as a line of its own (`tooling/deployment/bridge/relay.mjs:314–350`), which would split a guest's error record. It already holds the `guest_launch` record whole up to 65,536 characters. PR-C extends that to every line starting with `{`, bounded by `MAX_RECORD_CHARS`, and keeps the 4,096 rule for prose and the exact `bench-turn-claimed` handling.
- **Guest rollout.** PR-C changes the guest bundle, so it follows the deployment guide's rebuilt-runner qualification before merge.
- **Rollback.** Reverting a PR restores that group's direct writes; the renderer keeps reading the old shape.

## Risks and open decisions

**Risks:**

- **Signature churn could conflict with active agent-area changes.** PR-C is rebased last and coordinates with `bi-032-name-agent-failure-causes`.
- **A secret the redactor doesn't know.** A token the process never registers, in a form no rule matches, would be logged. Each migration task registers the secrets its process obtains; the generator test covers every registered kind and form.
- **Moving the shared redactor.** `bi-029-capture-agent-raw-output` owns the redactor's current use. The move keeps a re-export at the old path, and its tests run unchanged.
- **Fastify's `logController` is newer API.** It is used only to silence Fastify; if it misbehaves, the adapter's methods drop the same lines.

**Review bar for redaction.** Following Mitch's standing rule for guards, a Rule 1 or Rule 3 escape blocks only when it is reached on an ordinary path: the server's own records, the credentials the app handles in normal use, the launcher's normal output. A rarer route is recorded as a plan limit here, or as a Low known issue once merged code has it.

**Delivery review bar (decided by Mitch after round 10).** Plan review stopped at round 10. In each delivery PR, a Rule 1 or Rule 2 edge case blocks only if it is reached in ordinary use of this single-user app. Rarer cases are fixed in the delivery PR that builds the behaviour when that is cheap, or recorded as Low known issues once the code is merged. The real-socket, real-pipe and real-fork tests in tasks 1–6 are where such cases are expected to surface.

**Plan limits:**

- A symlink placed inside the checkout pointing at the log root (Rule 3).
- A credential that enters from a source the per-task search misses, in a form no rule matches (Rule 1).
- A directory someone creates by hand under the log root with a matching name and a valid-looking, finished `owner` file is treated as a launcher run and can be pruned (Rule 3).

**Open decisions:** error detail is decided (full detail, tokens and keys redacted). Streams and saved dev logs are resolved here as recommended, pending Mitch's confirmation.
