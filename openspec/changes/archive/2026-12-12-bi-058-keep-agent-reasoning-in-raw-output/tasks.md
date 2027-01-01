# Implementation and delivery tasks

## Plan context

- Proposal: [proposal.md](proposal.md).
- Design: [design.md](design.md).
- Delta: [specs/processing-agent-sessions/spec.md](specs/processing-agent-sessions/spec.md).
- Reuse: no external package applies; the change removes custom code and moves one existing helper (`jsonStringBytes`) into `@invimport/contracts`.
- Change name: `bi-058-keep-agent-reasoning-in-raw-output`. Every delivering branch and commit or PR subject includes it.
- Linked item: BI-058, a follow-up of BI-029 (`bi-029-capture-agent-raw-output`).

## Completion and commit ordering

Complete and verify a checkbox action, then check it in the same commit as its work. Review, publication, CI and merge actions stay unchecked until they happen. The final sync-and-archive PR may check lines whose actions were done but left unticked.

## Task map and dependencies

| Task                               | Type          | Prerequisites                                                                      | Acceptance                                                                                                                                                                         |
| ---------------------------------- | ------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Budgets counted as stored bytes | behaviour     | plan merged                                                                        | "Raw provider output is captured per turn" (budget sentences and "A long turn keeps its start and end"); "VM turns carry their raw output" ("A record that would break the frame") |
| 2. Readable reasoning kept         | behaviour     | plan merged; independent of task 1 in code, merged after it (see the delivery map) | "Raw output is redacted where the CLI runs" and its reasoning and encrypted-reasoning scenarios                                                                                    |
| 3. Docs                            | documentation | tasks 1 and 2                                                                      | consistency with the delta                                                                                                                                                         |
| 4. Sync and archive                | closing       | every other PR merged                                                              | the delta synced; change archived                                                                                                                                                  |

## PR delivery map

| Bundle | Outcome and included work                                                                                   | Task coverage | Why this boundary                                                                                                                      | Prerequisites and merge order                                 | Base, branch and subject                                                                                                                        | Verification and merge gates                                                                                                                                                              |
| ------ | ----------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PR-A   | Stdout, stderr and the contract limits counted as stored bytes, with a 64 KiB head and a 512 KiB tail       | Task 1        | One measure used by the recorder, the contract, storage and the VM trailer, reviewed together; it makes room before reasoning takes it | Plan merged                                                   | `main`; `feat/keep-agent-reasoning-in-raw-output-budgets`; `feat(keep-agent-reasoning-in-raw-output): count raw output budgets as stored bytes` | intake unit, contract and changed PG/process files; `contracts:generate` then `contracts:check`; the budget docs; `Fixes #713` and `Fixes #714`; independent review until clean; CI green |
| PR-B   | Readable reasoning kept; encrypted reasoning marked; the tool-output reasoning search removed; docs updated | Tasks 2 and 3 | The behaviour change, its deletions, its tests and the docs that describe it belong in one review                                      | PR-A merged, so reasoning never lands without the larger tail | `main`; `feat/keep-agent-reasoning-in-raw-output-reasoning`; `feat(keep-agent-reasoning-in-raw-output): keep readable reasoning in raw output`  | as PR-A, plus the seeded property test; `Fixes #664, #665, #666, #429, #430`, with their `TODO`s removed; review until clean; CI green                                                    |
| PR-Z   | Sync the delta into the main specs and archive the change                                                   | Task 4        | Closes the change once its delivered work has merged                                                                                   | PR-A and PR-B merged                                          | `main`; `docs/keep-agent-reasoning-in-raw-output-archive`; `docs(keep-agent-reasoning-in-raw-output): sync specs and archive`                   | overlap check, strict validation, no unchecked box in the archived `tasks.md`, review, CI green                                                                                           |

## 1. Budgets counted as stored bytes

- PR delivery: PR-A.

- Outcome: stdout keeps at most 64 KiB of opening lines and 512 KiB of newest, and stderr at most 64 KiB, each counted as the bytes it adds to the stored JSON string, so a record's serialized size is bounded whatever its text and always fits the VM frame.

- Scope and approach: charge stderr to the work budget before the stdout walk (#713); measure each line after the last check, so markers count against the budget (#714); correct the `learnFinalToken` comment (audit C1). Move `jsonStringBytes` from `raw-output-storage.ts` into `@invimport/contracts`, beside the limits. `assertRawOutputCapture` checks stored bytes against `RAW_OUTPUT_STDOUT_MAX_BYTES` (1,536 KiB) and `RAW_OUTPUT_STDERR_MAX_BYTES` (384 KiB), which also admit every record an older build made. `RAW_OUTPUT_LIMITS` in `raw-output.ts` becomes head 64 KiB and tail 512 KiB; the record's last check gets the two speed-ups in the design, which leave every check's result unchanged; `buildHead`, `buildTail`, `cutLine` and stderr's finalize count stored bytes. `CAPTURE_MAX_BYTES` becomes 2 MiB. Design, "Budgets counted as stored bytes".

- Prerequisites: the plan merged.

- Acceptance: the delta's budget sentences, "A long turn keeps its start and end", "A first line larger than the head", "An oversized frame at the start", "Escaped text is counted as stored", "Stdout that spends the work budget", "A record at every limit" and "Guest and coordinator with different budgets". The compatibility table in the design.

- TDD approach: first, tests at the new limits that fail on today's code — an escape-heavy head and tail whose stored size, not UTF-8 size, decides what is kept; contract tests that reject stdout over 1,536 KiB and stderr over 384 KiB stored, and accept 512 KiB of plain stdout, which today's 256 KiB UTF-8 limit rejects; the same 512 KiB record through the trailer send and read checks. Controls that pass today and must still pass: an older build's 256 KiB of stdout and 64 KiB of stderr made of newlines and control characters, and a worst-case record (control characters at every new budget) that serializes under 4 MiB. Then change the measure and constants.

- [x] 1.1 Baseline: run `tests/unit/local/agents/raw-output.test.ts`, `contracts/tests/contract/local/raw-output.test.ts` and `tests/integration/local/agents/shared-vm-raw-output.test.ts`, and record the results.

- [x] 1.2 With the new constants applied in the working tree only (not committed), measure finalization of a full 1 MiB tail of representative Claude and Codex frames, with the ring at 16,384 lines, and the Claude VM trailer path end to end in the tool-worker route: run a real tool worker with `toolWorkerListening` and `isolatedToolTurnAt`, as `tests/integration/local/agents/shared-vm-turn-end.test.ts` does, with no `runNative` override (which `serveGuestTurn` would use instead of the worker), assert that a full-size trailer reaches the coordinator, and measure from the tool worker's terminal frame to the coordinator's acceptance of the trailer (worker finalization, guest check and forward, coordinator check), with the worker's and the coordinator's timestamps; run only that file. If the tool worker can't run locally, stop and ask Mitch; record the times in `notes.md`. If either is more than 250 ms, stop and ask Mitch whether to lengthen the backstop and the trailer wait or shrink the tail. Outcome: the 1 MiB tail missed the waits; Mitch chose a 512 KiB tail with the two speed-ups (notes, design).

- [x] 1.3 RED: the #713 reproduction (a dozen 900 KiB image echoes and 100 KB of stderr), the #714 reproduction (short withheld stderr lines at the cap), the head-selection tests (design, verification), the escape-heavy head, tail and stderr tests, and the 512 KiB plain record through the contract and the trailer send and read checks; confirm each fails for the stated reason. Controls, which pass today and must still pass: the contract's rejection of stdout over 1,536 KiB and stderr over 384 KiB stored, the worst-case record under 4 MiB, an older build's control-character record, and an old row the old writer could persist (design, verification).

- [x] 1.4 GREEN: charge stderr before the stdout walk and remove the TODO for #713; check each line before measuring it and remove the TODO for #714; correct the comments that say the final read sees the store's current token (`learnFinalToken` and the `readStore` route type in `raw-output.ts`, `shared-vm/claude-token-reader.ts`, `shared-vm/native-turn.ts`) to say it reads the version mounted for the turn, with a TODO for #720 at `learnFinalToken`; move `jsonStringBytes` into contracts and use it in the contract check, the recorder and storage; set the new constants, including the ring's 8,192-line cap; add the two last-check speed-ups (`jwtSpans` returns at once without `eyJ`; `Redactor.leaks` uses a rolling hash confirmed by the set lookup), with a seeded test that compares each with the implementation it replaces on random text built from secret pieces, `eyJ` runs, dots and escapes; update the limit comments; regenerate the contract artifacts with `pnpm contracts:generate` and confirm with `pnpm contracts:check`; update the budget figures in `docs/agent-sessions.md`, `tooling/deployment/README.md` and `intake-server/src/agents/ARCHITECTURE.md`, so they are right before PR-B.

- [x] 1.5 Update the tests that pin the old sizes (`256 * KIB` and the head and tail edges in `raw-output.test.ts`, `raw-output-reads.test.ts`, the contract tests).

- [x] 1.6 Repeat task 1.2's measurements on the final head, with the new limits and check order; record them in `notes.md`. The gate (design): no case comes back incomplete or lost, and the VM path's median is no slower than today's build on the same harness; missing it stops the PR for Mitch's decision.

- [x] 1.7 Run intake typecheck, `pnpm test:intake`, the contract tests, `pnpm lint:readability`, and the PG and process files that cover the stored size and the trailer (`tests/functional/pg/agents/raw-output-reads.test.ts`, `tests/integration/pg/agents/raw-output-storage.test.ts`, `tests/system/process/agents/shared-vm-raw-output*.test.ts`).

- [x] 1.8 Check PR-A's rows of the design's acceptance matrix against the tests and code as written: each fixture has the property its row names, and each test asserts the one expected result. Work through the non-blocking plan-review items in `notes.md` that touch PR-A, and fix or record each.

- [x] 1.9 Independent review of the exact PR head until a round finds nothing blocking; CI green; merge.

## 2. Readable reasoning kept

- PR delivery: PR-B.

- Outcome: records keep the provider's readable reasoning wherever it appears, through the same redaction as other text. Encrypted reasoning in the provider's own frames is a size marker. Tool output is no longer searched for reasoning.

- Scope and approach: in `raw-output-frames.ts`, reduce `REASONING_FIELDS` to the opaque registry in the design. Render opaque strings as `[encrypted reasoning: N bytes]`. Move Claude `thinking_delta` and the Codex reasoning deltas to the fragment rule, as `[reasoning: N bytes]`. Apply the opaque registry and the fragment rule only at their protocol positions. Delete the residue and cut-JSON checks, the embedded walk's reasoning branches, the `reasoning not separable` withholding, the reasoning test in `key()` and the held-notification branch, keeping the embedded-JSON walk for redaction, layout recognition and the walk limits. Remove the TODO markers for #664, #665, #666, #429 and #430. Design, "Reasoning is ordinary text".

- Prerequisites: the plan merged; PR-A merged before this PR.

- Acceptance: the delta's "Raw output is redacted where the CLI runs" and its scenarios "Secrets and images are redacted", "A secret inside nested JSON", "A reasoning-shaped tool result", "Claude reasoning", "Codex reasoning", "Secrets inside reasoning", "A quoted Codex rollout", "Tool output is kept as tool output", "Reasoning inside tool output" and "Plain-text transcript excerpt in tool output".

- TDD approach: flip the tests that pin removal (the design's verification table names their files) to assert that reasoning is kept, and add the encrypted-reasoning and secrets-inside-reasoning tests. They fail on today's code, which replaces reasoning. Then delete the search code. The seeded property test keeps its secret half, with reasoning shapes kept as carriers of secrets.

- [x] 2.1 Baseline: run `raw-output.test.ts`, `raw-output-property.test.ts`, `raw-output-capture.test.ts` and record the results.

- [x] 2.2 RED: flip the removal tests to "kept"; add the reasoning-shaped and delta-shaped tool result and tool input tests, the opaque-field tests for `signature`, `redacted_thinking` and `signature_delta`, the quoted `encrypted_content` in tool output test (kept, or base64-marked at 2,048 characters or more), and the known-value and `Bearer` inside `thinking` and Codex `summary` tests; confirm each fails as stated. Add the two nested-JSON redaction probes from plan review round 3 as controls (they pass today and must still pass; design, verification).

- [x] 2.3 GREEN: reduce the registry and apply it and the fragment rule only at their protocol positions (design); keep the embedded-JSON walk for redaction, deleting only its reasoning parts (design); add the encrypted-reasoning marker, move reasoning deltas to the fragment rule, and delete the reasoning search code and its now-unused helpers.

- [x] 2.4 Update the seeded property test: remove the "no reasoning text reaches the record" half and the `reasoning not separable` allowance; keep reasoning shapes as secret carriers.

- [x] 2.5 Flip the integration and process tests that assert "canary reasoning" is absent (`raw-output-capture.test.ts`, `shared-vm-raw-output.test.ts`, `shared-vm-raw-output-vm.test.ts`) to assert it is kept. Move a known canary inside the fake CLI's `thinking` text (`session-agent.cjs`) and assert it is redacted there. In `shared-vm-raw-output-vm.test.ts`, drop the unprefixed saved-token body from the redaction assertions, with a TODO for #720, since the final store read never sees a token saved during the turn; the prefixed saved tokens stay covered by the `sk-ant-` pattern.

- [x] 2.6 Repeat task 1.2's two measurements on PR-B's final head and record them in `notes.md`; the gate is task 1.6's, and missing it stops the PR for Mitch's decision.

- [x] 2.7 Run intake typecheck, `pnpm test:intake`, `pnpm lint:readability`, `pnpm test:known-issues`, and the changed process files.

- [x] 2.8 Check PR-B's rows of the design's acceptance matrix the same way, and work through the non-blocking plan-review items in `notes.md` that touch PR-B.

- [x] 2.9 Independent review of the exact PR head until a round finds nothing blocking; CI green; merge with `Fixes #664`, `Fixes #665`, `Fixes #666`, `Fixes #429` and `Fixes #430`.

## 3. Docs

- PR delivery: PR-B.

- Outcome: no document says reasoning is removed from raw output.

- Scope and approach: `intake-server/src/agents/ARCHITECTURE.md` (the "private reasoning are not published" sentence and the raw output section's reasoning text), `docs/PLANNED_FUNCTIONALITY.md` (BI-029's description and BI-058), and the reasoning and tool-output sentences in `docs/agent-sessions.md`. The budget figures change in PR-A.

- Prerequisites: task 2's behaviour.

- Acceptance: each sentence matches the delta and the code.

- TDD approach: not applicable to prose. Verification is a search for `reasoning`, `224 KiB`, `256 KiB` and `768 KiB` over the docs and ARCHITECTURE files, with every match checked against the code.

- [x] 3.1 Update the documents above.

- [x] 3.2 Search and check every match; record the search and its results in `notes.md`.

## 4. Sync and archive

- PR delivery: PR-Z.

- Outcome: the delta is in the main specs and the change is archived.

- Prerequisites: PR-A and PR-B merged.

- Acceptance: `openspec validate --specs` passes, and the archived `tasks.md` has no unchecked box.

- [x] 4.1 Reconcile `tasks.md`: check each line whose action was done; finish or ask about any that was not.

- [x] 4.2 Run `pnpm openspec:overlap --change bi-058-keep-agent-reasoning-in-raw-output`.

- [x] 4.3 Sync the delta into the main specs and run `openspec validate --specs`.

- [x] 4.4 Record the final open items in `notes.md`.

- [x] 4.5 Archive the change and update BI-058's link to the archive.

- [x] 4.6 Review, CI green, merge.
