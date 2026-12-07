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
- **Module split.** The recorder is split across `agents/raw-output.ts` (recorder and sink), `raw-output-redaction.ts`, `raw-output-frames.ts` and `shared-vm/claude-store-reader.ts`, which keeps each file to one concern.
- **A line cut to fit the head or tail is not counted as omitted.** Its kept prefix and `[cut]` marker account for it, so the gap marker appears only when whole lines are left out.
- **Tests were written alongside the code** for Task 1, not strictly before it. Every planned case has a test; not every test was first seen failing against an empty recorder.
- **The heap bound in 2.2.6.1 is measured after the turn,** as extra `heapUsed` against a fixed 256 MiB bound, not as a sampled peak.
- **Embedded JSON past its inspection budget is withheld.** When the 1,000-attempt cap, the step limit, the work budget or the walk-limit preflight leaves a JSON-looking span in tool output uninspected, the whole tool string becomes `[tool output: N bytes, too much embedded JSON to inspect]` rather than being kept unscanned. A long JSON-lines file printed by a tool is therefore shown as its size. Embedded values that do parse are redacted key by key and value by value like a frame, and a Codex reasoning notification printed by a tool has its `delta` replaced.
- **Stopping a running child counts as ending early.** `AgentChild.close()` marks the output ended early whenever the child had not ended on its own, and so does any stderr chunk capture refuses. The cut runs back over the last unbroken token, a `Bearer` prefix and any partial known value, and then over any complete known value or credential pattern the cut would split, so no secret keeps a prefix. The scan is linear; the earlier suffix regex was quadratic on a long token that did not end the text.
- **The capture wait starts at classification.** The runner starts `take()` before awaiting the attempt watcher, so the 500 ms wait and the watcher's shutdown overlap, and `take()` rechecks the cutoff and the discard after a record arrives. The final store read is cancelled by a discard and given no longer than the cutoff allows. An `onRawOutput` that throws loses only the record.
- **Home redaction covers the runtime home too.** Session recorders redact both the CLI's `HOME` and the runtime's own home directory, each also in its JSON-escaped `\/` form.
