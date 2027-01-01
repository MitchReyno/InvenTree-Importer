# Change proposal

## Problem and intended outcome

Raw output records (`bi-029-capture-agent-raw-output`, BI-029) exist to explain a failed or surprising agent turn without reproducing it. They replace the provider's own reasoning with a placeholder: Claude `thinking`, Codex reasoning items and their deltas, and anything shaped like reasoning that a tool prints. Reasoning is often the best explanation of why an agent did something, so the operator debugging a turn loses the part they most need.

The rule was not chosen for raw output. It was carried over from the agent-led intake plan's default ("Provider streams, stderr and private reasoning stay unretained, as today", from #92), written when the app kept nothing from the provider. `bi-029-capture-agent-raw-output` reversed that default for stdout and stderr but kept reasoning out without a reason of its own. Detecting reasoning inside arbitrary tool output also proved fragile: #532 took four review rounds without converging, and left #664 and #665 (reasoning that still reaches a record) and #666 (ordinary tool output withheld by mistake).

Mitch decided on 2026-12-11, during PR-F of `bi-029-capture-agent-raw-output` (#704), that records keep readable reasoning. Outcome:

- **Readable reasoning is kept,** through the same secret, known-value, `Bearer`, JSON Web Token and base64 redaction as all other text.
- **Encrypted reasoning stays a size marker,** in Claude's own frames only: thinking `signature`, `redacted_thinking` `data` and `signature_delta`. Codex's app-server reasoning items carry no encrypted reasoning. Nothing searches tool output for reasoning any more (Mitch's choice).
- **Stdout gets a larger budget,** so kept reasoning is much less likely to push a turn's failure out of the saved tail: a 64 KiB head and a 512 KiB tail, counted as the bytes stored, so a VM record always fits its 4 MiB trailing frame. Mitch first chose a 1 MiB tail. He settled on 512 KiB once PR-A measured finalization: a 1 MiB tail missed the 500 ms waits on the VM path.
- **The capture and redaction requirements state only what the recorder does.** PR-F's review loop kept finding one or two sentences per round that said more or less than the code. This change starts with a full audit of those requirements and corrects them in its delta.

## Change identity and linked items

Change: `bi-058-keep-agent-reasoning-in-raw-output`. Linked item: BI-058 (new), a follow-up of BI-029 (`bi-029-capture-agent-raw-output`), which is merged with retention on.

## Current behavior and evidence

- `intake-server/src/agents/raw-output-frames.ts` holds the reasoning logic. `REASONING_FIELDS` maps each reasoning type to the fields replaced with `[reasoning: N bytes]`. Tool output strings go through an embedded-JSON search (`toolText`, `embedded`, `EmbeddedScrub`), a residue check (`hasReasoningResidue`, `REASONING_RESIDUE`) and a cut-JSON check (`hasCutReasoningJson`, `leavesBracketUnclosed`). These withhold a whole tool string as `[tool output: N bytes, reasoning not separable]` when it can't be separated. `key()` refuses a frame whose property name holds reasoning.
- Streamed fragments (Claude `thinking_delta` and other deltas, Codex agent-message, plan and reasoning deltas) keep only their size (`fragmentMarker`). The completed item carries the whole text.
- Secret redaction (`raw-output-redaction.ts`) runs on every kept string, undoing escapes itself (`decodedFully`), independently of the reasoning search.
- Budgets: `RAW_OUTPUT_LIMITS` in `raw-output.ts` (head 32 KiB, tail 224 KiB, stderr 64 KiB, measured as UTF-8 bytes of the rendered text). In `@invimport/contracts`, `RAW_OUTPUT_STDOUT_MAX_BYTES` is 256 KiB. In `raw-output-storage.ts`, `CAPTURE_MAX_BYTES` is 768 KiB serialized. `TOOL_STRING_MAX_BYTES` is 256 KiB. The VM trailing frame limit is 4 MiB (`shared-vm/frames.ts`, `trailerBytes`). Worst-case escaping (six bytes per control character) of today's 320 KiB of text is about 1.9 MiB.
- Main spec `processing-agent-sessions`, requirement "Raw output is redacted where the CLI runs": scenarios "Secrets and images are redacted", "Codex reasoning", "A quoted Codex rollout", "Reasoning inside tool output" and "Plain-text transcript excerpt in tool output" require reasoning to be replaced. `intake-server/src/agents/ARCHITECTURE.md` says "private reasoning are not published". No other main spec mentions reasoning.
- Open known issues in the reasoning code: #664, #665, #666, #429 and #430, each with a `TODO` in `raw-output-frames.ts`.

## Scope and non-goals

In scope:

- keeping readable reasoning in the provider's own frames and in tool output;
- markers for encrypted reasoning in the provider's own frames;
- removing the tool-output reasoning search and the code only it uses;
- the new stdout budgets and the limits that follow them (contracts and the stored size check); the 256 KiB tool-string limit stays;
- correcting the four raw output requirements from the audit;
- the docs that describe reasoning redaction.

Non-goals:

- Streamed fragments stay size-only. They can split a known secret across two frames, so per-fragment matching can't redact them safely, and the completed item carries the whole text.
- Stderr keeps its 64 KiB budget, now counted as stored bytes like stdout's. No change to which routes keep text, to the credential rules, to the row cap, retention period or connection arrangements, or to the dialog beyond what larger records need.
- Records stored before this change keep their placeholders; nothing rewrites them.
- The known issues outside reasoning (#685, #688, #690, #701) stay with their own fixes. Two defects found while planning are fixed here, because the larger tail would make them more likely: #713 (stderr lost when stdout spends the work budget) and #714 (the last check pushing a part past its budget, so the record is dropped).

## Reuse and dependency assessment

Not applicable for external packages. The work removes custom code and changes constants in the existing recorder, and no package detects provider reasoning or bounds a JSON-escaped log. The existing pieces it reuses are `jsonStringBytes` (`raw-output-storage.ts`) to count stored bytes before building a string, and the redactor and frame walker as they are. No dependency is added or removed.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: "Raw provider output is captured per turn" (budgets, plus audit corrections), "Raw output is redacted where the CLI runs" (reasoning kept, encrypted reasoning marked, plus audit corrections), and "Provider credentials never enter raw output" and "VM turns carry their raw output" (audit corrections, and the frame bound).

## Impact and dependencies

- Intake server: `raw-output-frames.ts` (mostly deletions), `raw-output.ts` (budgets counted as stored bytes), `raw-output-storage.ts` (stored size check), and the docs.
- Contracts: `@invimport/contracts` raw output limits and schema. Records are read and written by the same build, and a larger limit accepts every older record, so a mixed-version VM coordinator still drops an over-limit record as it does today. The design checks this.
- Frontend: none expected. The dialog shows text as it is; a larger record is still one turn's text.
- Prerequisites: `bi-029-capture-agent-raw-output` PR-F merged (#704, `d3de0628`). Its task 7.7 (real VM turns) is independent.

## Open decisions and assumptions

None. Mitch decided the reasoning rule, the budget approach and the tool-output search on 2026-12-11. Assumptions:

- A 512 KiB tail is enough for a turn's end with reasoning in it. Its size is a judgement, like the old budgets; its timing is measured, and the constants stay in one module.
- Opaque reasoning quoted in tool output is ciphertext with no credential in it. Long blobs still meet the base64 rule.
