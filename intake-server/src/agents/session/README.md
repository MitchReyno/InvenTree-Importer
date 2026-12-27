# Session admission

**Purpose** — Bind each resumed conversation to the authority that started it.

**Include** — Adapter preflight, conversation provenance, turn endings and cancellation order across providers.

**Exclude** — Read [runtime recovery](../ARCHITECTURE.md) before changing claims or releasing capacity and [worker setup](../worker.md) for deployment.

Before changing settlement, follow the [held-slot and fence rules](../ARCHITECTURE.md#held-capacity-at-startup). A cancellation never proves process exit.

- **Adapters** (`session/session-adapters.ts`, `session/session-admission.ts`): `/2` admits Codex 0.166.0 and Claude 2.1.319 under the maintained offline policy.
  Codex uses strict parsing, disabled code mode and skill instructions, read-only/never policy and per-turn effective-configuration/MCP checks before turn/start.
  Admission also requires the intake server to be the only MCP server, with no resources capability, resources or templates. That is why [the item policy](codex-items.ts) allows Codex's own two resource listings, which no configuration removes, when they name no server or only the intake server, whose error reply doesn't end the turn. A reported `read_mcp_resource` call, any other listing that names a server and every request Codex sends still end the turn.
  Claude checks the executable version and offers built-in tools only to guest tool sessions. Disable slash commands and advisor, use strict MCP configuration and empty setting sources, then verify settings, exact built-in agents and connected tools through initialize/mcp_status before input.
  At init require empty skills, commands and additional directories, default modes and exactly the qualified plugins. Subscription sessions may also report the `web-fetch` agent and `cc-plugin-telemetry` plugin only on 2.1.319.
  [Claude authentication](claude-auth.ts) uses bare mode only for API-key turns outside guest tool sessions. Reject any other key source than `ANTHROPIC_API_KEY` before tool calls on **all** API-key turns. Both providers retain runtime tool refusal and child reap ordering.
- **Turn error** (`session/turn/turn-error.ts`): a turn's result is whichever of the provider, the CLI process, the body or the delivery decided first.
  Each adapter records into a first-wins `TurnEnding` where it observes the result: the provider's failure where its body interprets the output (Claude's frame loop; for Codex, after the `turn/start` reply is validated), the child's failure where a read or write reports it, and a delivery failure where the delivery loop catches it, reading the child's failure through `AgentChild.failure` first so a CLI that failed while an inbox read was in flight keeps its own code.
  A success is provisional: it outranks only a later delivery failure, which no longer aborts the turn, so Claude still drains its output and a refusal or child failure after the success still fails it.
  Claude may begin another turn after its result for input queued during the last one; [its turns](claude-turns.ts) require it to repeat the admitted init apart from `cwd` and `uuid` and reach its own successful result.
  A write the CLI refused is a separate fact, recorded at the write even after delivery has stopped, and turns a child's `agent_input_closed` into `agent_delivery_failed`.
  On Claude a refused operator item doesn't fail the turn: the item stays pending, delivery stops and the CLI's output and exit decide the result, unless it is still running after 1 s (`INPUT_REFUSED_EXIT_WAIT_MS`). A refused opening, and any refused Codex write, still fails the child at once.
  Both adapters call `turnError` once after teardown, which also maps a resumed Claude CLI that ended before its init to an unavailable resume and applies the memory kill (below).
  External cancellation, deadlines and worker stops stay with the runner.
- **Effort** (`session/session-adapters.ts`): when the sealed selection has an effort, Claude runs every fresh and resumed turn with `--effort <level>` after `--model`, and Codex sends `effort` on every `turn/start`, a resumed thread's included, because Codex otherwise keeps the thread's last override or the user's `model_reasoning_effort`.
  `thread/start` and `turn/steer` carry none. With no effort (Default), nothing is sent. The adapter reports the effort through `onEffortSent` only once it has reached the CLI: for Claude when the opening is written to a process started with the flag, for Codex when a `turn/start` carrying it is written; the runner records it on the session row, and a turn that fails before then records none.
  A host `/7` turn on Codex writes its `turn/start` through the runner's `sendGate`, then reports the effort and then `onStarted`, so a turn the gate puts back leaves no empty thread to resume. Any other Codex turn calls `onStarted` first. Claude calls it only when a valid init frame arrives, which follows its opening. Once a gated opening is written, Claude's effort report and both of Codex's are made even if the gate's commit or another report fails.
  In the shared VM the guest forwards the report as a `sentEffort` frame, and the coordinator accepts only the effort the turn's input sealed.
  Neither pinned CLI reports the effort it applied, so the effective effort stays the provider's to honour. Admission and its identity are unchanged by the effort.
  The offline policy does not attest the tool surface of every actual subscription request. Live Codex subscription turns were observed receiving code-mode tools despite the disabled configuration, and the runtime guard cannot see code run inside `exec`, so Codex is not confined there; the profile remains native_unverified.
- **Conversation provenance:** a private marker in the per-job session directory binds the admission policy to provider, authentication and conversation ID.
  A missing marker refuses resume without consuming pending input. The revision-checked Processing replacement command starts a fresh attempt on the same lineage only on explicit operator action, refuses a held agent slot, moves chat that named the old session and was never given to it, and preserves inbox/cursor, history, accepted effects and the prior sealed identity pins.
  Stale identity pins refuse replacement and remain subject to claim-time checks. Losing local provenance requires replacement rather than an inferred upgrade.
