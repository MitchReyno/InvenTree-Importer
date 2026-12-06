# Change proposal

## Problem and intended outcome

When an agent session fails, the operator sees a category, a summary and recovery advice, and in debug mode a diagnostic with a code and up to four causes. That is often not enough to tell what the agent was doing when it failed, or why a session that finished did something unexpected. Today the only way to see what the provider CLI printed is to reproduce the turn by hand.

The app should keep a limited, redacted copy of what the provider CLI printed for each turn, and let the operator open it from a **Raw output** button. The button shows on any session with captured output while debug mode is on, and on a failed session whether or not debug mode is on.

## Change identity and linked items

Change name: `capture-agent-raw-output`.

Linked BI item: BI-029 (Show raw agent output).

## Current behavior and evidence

- `AgentChild` (`intake-server/src/agents/child.ts`) splits the CLI's stdout into JSON lines, hands the parsed frames to the adapter and keeps nothing. It counts stderr against a 128 KiB cap (`MAX_STDERR_BYTES`) without reading it. Its class comment says raw stdout and stderr never reach logs or public errors.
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
  - the total bytes and lines seen, and the number omitted.
- Redaction before anything leaves the process that ran the CLI:
  - the session capability and secret-named environment values, by exact value;
  - common credential patterns;
  - long base64 strings such as image echoes;
  - reasoning text (Claude `thinking`, Codex reasoning items).
- Transport of the captured output on the VM path. It goes from the worker to the supervisor, then in the guest's final frame to the coordinator, and each receiver checks it again.
- A new table holding one row per attempt and turn, written when the runner settles the turn. Rows are deleted 14 days after capture.
- Two scoped reads: a list of an attempt's turns with captured output, and one turn's text.
- A Raw output dialog. It lists the turns newest first, has stdout and stderr views, a copy action, a download action and notes saying what was omitted or redacted.
- Where the button shows:
  - the failure section, whenever the session failed;
  - the session page's debug block, in debug mode, for any session with captured output.
- Spec and architecture updates that replace "no retained raw output" with this limited record, and that make the failed-session button an explicit exception to debug-only disclosure.

Not included:

- Capturing what the app sends to the CLI (stdin), which holds the brief and is already readable through the brief endpoint.
- Reading the provider's own transcript files.
- Live streaming of raw output while a turn runs.
- Searching or filtering inside the output.
- Capture for `synthetic-session/1` turns, which run no CLI.
- Model-catalog and login probes.
- Keeping output for turns replayed from the guest journal after a restart.
- A setting to turn capture off or change the retention period.

## Reuse and dependency assessment

No new package. The capture sits on top of the existing `AgentChild` line splitter, the VM frame protocol, Postgres and the existing interval-sweep pattern (`processing/match/sweep.ts`).

| Option | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Capture head and tail lines in `AgentChild`, redact them in the same process, and store them in a new table | It covers stdout and stderr for both providers on host and VM paths. The bounds are known before anything is stored. Redaction happens where the secret values are known. No dependency. | Custom redaction and bounding code. One more field on three VM frames. Up to about 320 KiB per turn in Postgres until the 14-day sweep. | `child.ts`, `worker-outcome.ts`, `guest-turn.ts`, `coordinator.ts` and `frames.ts` on `interactive-app` at `e922f90c`, read 2026-12-06. | Typical turn sizes are unmeasured. The tail bound assumes the end of a turn is where failures show. |
| Read the CLI's own session transcript after the turn | Full fidelity of the conversation. | Claude only (Codex uses a different rollout format). It includes prompts and reasoning, not stderr. Its format is undocumented and changes between CLI versions (2.1.337 installed). For VM turns the file is inside the VM, so another transfer is still needed. | Claude Code 2.1.337 local install, 2026-12-06. | Rejected: wrong content and no stderr. |
| Write raw output to the server log (Fastify's pino) with rotation | Little code. | It breaks the rule that raw output never reaches application logs. It can't be read per session or with session read scope, and redaction would still be needed. | `intake-server/src/agents/child.ts:46`, `ARCHITECTURE.md:11`. | Rejected. |
| A generic secret-scanning library | Wide pattern coverage. | The values that matter (session capability, environment secrets) are known exactly at capture time. A scanner adds a dependency and false positives on part numbers and hashes without covering them better. | No such dependency in `intake-server/package.json`, 2026-12-06. | Rejected. Revisit if pattern redaction grows. |

Recommended direction: the first option. The capture has to run where the CLI's pipes and the session's secrets are, so the bounding and redaction code stays custom. Everything after the capture reuses existing transport, storage and UI parts.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `provider-runtime`: "Provider bounded supervision and reap" keeps the limited, redacted raw output record instead of none.
- `processing-agent-sessions`: adds the capture, retention and read rules and the Raw output disclosure.
- `debug-mode`: a failed session's Raw output button is an exception to the rule that hides developer details while debug mode is off.
- `ui-design-system`: "Provenance on demand" names the same exception.

## Impact and dependencies

- **Contracts:** raw-output read types, plus the raw-output field on the VM frames.
- **Intake server:**
  - `AgentChild` and both adapters;
  - the tool worker, supervisor, guest and coordinator;
  - session runner settlement;
  - a migration and grants;
  - a sweep;
  - routes and the agents architecture document.
- **Frontend:** a Raw output dialog, buttons in `SessionFailureDetails` and `SessionPageHeader`, and the API client.
- **Runner image:** the image must be rebuilt for VM turns to carry output. The fields are optional on every frame, so either side may be upgraded first. A turn run by an older guest stores nothing and shows as "No output was captured for this turn".
- **Rollback:** the table has no foreign rows pointing at it, so rolling back leaves it unread until the next migration drops or keeps it.

## Open decisions and assumptions

Assumptions, each easy to revisit:

- **Retention is 14 days** for every turn. It is long enough to look into a recent failure and short enough to keep the table small.
- **Reasoning text is dropped** and replaced with a placeholder. The rule against keeping private reasoning stays.
- **The button shows on a failed session with debug mode off**, as requested. The dialog is marked as raw technical output. The rest of the failure details stay debug-only.
- **The list endpoint returns turn metadata only**, so opening the dialog does not move several megabytes before a turn is chosen.
