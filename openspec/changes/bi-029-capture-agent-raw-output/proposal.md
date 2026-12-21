# Change proposal

## Problem and intended outcome

When an agent session fails, the operator sees a category, a summary and recovery advice, and in debug mode a diagnostic with a code and up to four causes. That is often not enough to tell what the agent was doing when it failed, or why a session that finished did something unexpected. Today the only way to see what the provider CLI printed is to reproduce the turn by hand.

The app should keep a limited, redacted copy of what the provider CLI printed for each turn, and let the operator open it from a **Raw output** button. The button shows on every session page while debug mode is on, and on a failed session whether or not debug mode is on.

## Change identity and linked items

Change name: `bi-029-capture-agent-raw-output`.

Linked BI item: BI-029 (Show raw agent output).

## Current behavior and evidence

- `AgentChild` (`intake-server/src/agents/child/child.ts`) splits the CLI's stdout into JSON lines, hands the parsed frames to the adapter and keeps nothing. It counts stderr against a 128 KiB cap (`MAX_STDERR_BYTES`) without reading it. Its class comment says raw stdout and stderr never reach logs or public errors.
- The adapters (`session/session-adapters.ts`) keep only the session ID, model, tool calls and a structured `providerError` (kind, result subtype, HTTP status).
- A failed turn is recorded once in `agent_session_failure` (migration `0020`) as a diagnostic of at most 16 KiB, built from fixed lists (`agents/failures.ts`, `contracts/src/session-failures.ts`).
- In a VM, the CLI runs in a tool worker. The worker reports its outcome to the supervisor (`shared-vm/worker-outcome.ts`). The guest sends a final frame with the outcome, provider error and cause (`shared-vm/guest-turn.ts` `finalFrame`). The coordinator re-checks those fields (`shared-vm/coordinator.ts`) before the runner records them. VM frames may be up to 4 MiB (`shared-vm/frames.ts`).
- Rules that forbid keeping raw output:
  - `openspec/specs/provider-runtime/spec.md` "Provider bounded supervision and reap";
  - `intake-server/src/agents/ARCHITECTURE.md` (raw provider streams, stderr and private reasoning are not retained or published).
- Rules that keep diagnostics hidden while debug mode is off:
  - `openspec/specs/debug-mode/spec.md` "Developer details hidden when debug mode is off";
  - `openspec/specs/ui-design-system/spec.md` "Provenance on demand".
- In the UI, `SessionFailureDetails.tsx` renders the failure section on the Agents page rows, the session drawer and the Processing rows. Its Show details button appears only in debug mode. `SessionPageHeader.tsx` has a debug block for the session page.
- Claude Code writes its own conversation transcript under the provider home so it can resume. That file includes prompts and reasoning, is not the CLI's stdout, and lives in the VM for VM sessions. The app does not read it.

## Scope and non-goals

Included:

- A capture that keeps, for each turn:
  - stdout: the first 32 KiB and the last 224 KiB, in whole lines;
  - stderr: the last 64 KiB;
  - the total bytes and lines seen, and the number omitted or refused, with markers where output was cut.
- Redaction before anything leaves the process that ran the CLI:
  - the session capability and secret-named environment values, by exact value in plain and JSON-escaped form;
  - common credential patterns;
  - long base64 strings such as image echoes;
  - structured reasoning (Claude `thinking` blocks, Codex reasoning items, and the same shapes inside tool output); plain-text transcript excerpts in tool output are a stated limit.
- Text is kept only on the Claude VM subscription route (best effort: the stored token is read at start and at the end, and every `sk-ant-` token is matched by pattern) and on host API-key routes. Codex VM subscription, host subscription and unknown routes keep only totals (withheld), because their credentials can change in ways the app can't see, or aren't visible to it at all.
- Transport on the VM path, handed off at every return and error boundary from the adapter through the tool worker, supervisor and guest to the coordinator. Each receiver checks the record again. VM turns recovered from the journal or cancelled after a disconnect have no record.
- A new table holding one row per attempt and turn:
  - written in its own transaction just after the runner settles the turn;
  - unreadable after 14 days, and deleted by a sweep in the agent worker;
  - left out of application archives.
- Two scoped reads: a list of an attempt's turns with whether output is available, and one turn's text. A missing record reads as unavailable, with no reason.
- A Raw output dialog. It lists the turns newest first, has stdout and stderr views, a copy action, a download action and notes saying what was omitted, redacted or withheld.
- Where the button shows:
  - on every failed session's rows, drawer and page, apart from Failure details so it also shows collapsed;
  - on every session's page, in debug mode.
- Spec and architecture updates that replace "no retained raw output" with this limited record, and that make the failed-session button an explicit exception to debug-only disclosure.

Not included:

- Capturing what the app sends to the CLI (stdin), which holds the brief and is already readable through the brief endpoint.
- Reading the provider's own transcript files.
- Live streaming of raw output while a turn runs.
- Searching or filtering inside the output.
- Capture for `synthetic-session/1` turns, which run no CLI.
- Model-catalog and login probes.
- Keeping output for VM turns recovered from the guest journal or cancelled after a disconnect, which would need a separate delivery path.
- A setting to turn capture off or change the retention period.

## Reuse and dependency assessment

No new package. The capture sits on top of the existing `AgentChild` line splitter, the VM frame protocol, Postgres and the existing interval-sweep pattern (`processing/match/sweep.ts`).

| Option                                                                                                      | Goal fit and strengths                                                                                                                                                                   | Limitations, risks and total adoption cost                                                                                                                                                                                                                        | Primary evidence and date checked                                                                                                       | Unknowns / proof of fit                                                                             |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Capture head and tail lines in `AgentChild`, redact them in the same process, and store them in a new table | It covers stdout and stderr for both providers on host and VM paths. The bounds are known before anything is stored. Redaction happens where the secret values are known. No dependency. | Custom redaction and bounding code. One optional trailing frame after the unchanged VM terminal frames. Up to about 320 KiB per turn in Postgres until the 14-day sweep.                                                                                          | `child.ts`, `worker-outcome.ts`, `guest-turn.ts`, `coordinator.ts` and `frames.ts` on `interactive-app` at `e922f90c`, read 2026-12-06. | Typical turn sizes are unmeasured. The tail bound assumes the end of a turn is where failures show. |
| Read the CLI's own session transcript after the turn                                                        | Full fidelity of the conversation.                                                                                                                                                       | Claude only (Codex uses a different rollout format). It includes prompts and reasoning, not stderr. Its format is undocumented and changes between CLI versions (2.1.337 installed). For VM turns the file is inside the VM, so another transfer is still needed. | Claude Code 2.1.337 local install, 2026-12-06.                                                                                          | Rejected: wrong content and no stderr.                                                              |
| Write raw output to the server log (Fastify's pino) with rotation                                           | Little code.                                                                                                                                                                             | It breaks the rule that raw output never reaches application logs. It can't be read per session or with session read scope, and redaction would still be needed.                                                                                                  | `intake-server/src/agents/child/child.ts:46`, `ARCHITECTURE.md:11`.                                                                     | Rejected.                                                                                           |
| A generic secret-scanning library                                                                           | Wide pattern coverage.                                                                                                                                                                   | The values that matter (session capability, environment secrets, the route's credential file) are known exactly at capture time. A scanner adds a dependency and false positives on part numbers and hashes without covering them better.                         | No such dependency in `intake-server/package.json`, 2026-12-06.                                                                         | Rejected. Revisit if pattern redaction grows.                                                       |

Recommended direction: the first option. The capture has to run where the CLI's pipes and the session's secrets are, so the bounding and redaction code stays custom. Everything after the capture reuses existing transport, storage and UI parts.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `provider-runtime`: "Provider bounded supervision and reap" keeps the limited, redacted raw output record instead of none.
- `processing-agent-sessions`: adds the capture, redaction, credential, transport, retention and read rules and the Raw output button and dialog. "Categorized failures with diagnostic disclosure" sets the button apart from Show details.
- `debug-mode`: Raw output is an exception to both rules: a failed session offers it while debug mode is off, and with debug mode on it shows in its own dialog rather than an inline Debug block.
- `ui-design-system`: "Provenance on demand" names the same exception.
- `agents-overview`: failed rows offer Raw output.
- `operations-backup-restore`: "Operations coherent archive" leaves raw output rows out of the dump.

## Impact and dependencies

- **Contracts:** raw-output read types, plus the optional trailing raw-output frame on the VM connections.
- **Intake server:**
  - `AgentChild` and both adapters;
  - `nativeTurn`, `nativeTurnOutcome`, the tool worker, `isolatedToolTurnAt`, the guest and the coordinator;
  - session runner settlement;
  - a migration and grants;
  - an agent-worker sweep;
  - the archive dump;
  - routes and the agents architecture document.
- **Frontend:** a Raw output button and dialog in `AgentSessionCell`, `SessionRowItem`, `SessionPanel` and `SessionPageHeader`, and the API client.
- **Database rollout:** every process refuses a database whose migrations differ from its own. The raw-output migration therefore follows the documented order: drain, stop, back up, migrate, regrant, start the matching build. Rolling back across it needs the pre-migration backup.
- **Runner image:** the image must be rebuilt for VM turns to carry output. The trailing frame is negotiated and optional in both directions, so the guest and the coordinator may be upgraded in either order.

## Open decisions and assumptions

**Decision (2026-12-06): best effort on the Claude VM route.** Every Claude tool worker mounts `claude-store` read-only, and the management process can save a new token during a turn, so a tool could print a token the recorder didn't learn at the start. The recorder reads `claude-store` when the turn starts and again when the record is finalized, and redacts every token it has seen. Every token the app accepts matches `sk-ant-oat01-[A-Za-z0-9_-]{10,2048}` (`credential-http.ts`), and the `sk-ant-` pattern rule replaces any such string, so a token saved and replaced within one turn is caught by the pattern even if neither read saw it. The record is readable only within the session's own read scope. Rejected: withholding all VM subscription text (VM sessions are the main path), and isolating `claude-store` from tool workers (a credential-delivery change outside this one).

Assumptions, each easy to revisit:

- **Retention is 14 days** for every turn. It is long enough to look into a recent failure and short enough to keep the table small.
- **Reasoning text is dropped** and replaced with a placeholder. The rule against keeping private reasoning stays. It covers the provider's own reasoning blocks, and reasoning-shaped blocks inside tool output, because a tool can read the agent's own transcript and the recorder can't tell the difference. It does not cover transcript excerpts a tool prints as plain text, which can't be recognized; that limit is stated in the design.
- **Codex VM subscription turns keep only totals.** Their account file can be refreshed during a turn, so its tokens can't be known in full. Showing their text is follow-up work that needs an authoritative credential source.
- **The button shows on a failed session with debug mode off**, as requested. The dialog is marked as raw technical output. The rest of the failure details stay debug-only.
- **The list endpoint returns turn metadata only**, so opening the dialog does not move several megabytes before a turn is chosen.
- **A missing record is not explained**: no per-turn history survives the sweep, so expired and never captured both read as "no saved output".
