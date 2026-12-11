# Implementation notes

Planning only so far: the plan PR is in review. PR-A, PR-B and PR-Z remain.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Plan review

Scope: the four raw output requirements in the delta, the budget measure and limits, the reasoning rule, compatibility with older guests, coordinators and stored rows, and the delivery map. Non-goals: the proposal's. A blocking finding is one where the plan, as written, would ship a defect a real operator or turn reaches in normal use, a requirement sentence that says more or less than the code will do, or a task that can't deliver its acceptance.

### Adversarial pass (2026-12-11, before round 1)

Tried the spec audit's 16 findings against the draft delta, older builds' records against the new contract, the tail against the ring and the backstop, and each scenario's numbers against the limits. Found and fixed:

- The contract's stderr limit, counted as stored bytes at 64 KiB, would reject an older build's full 64 KiB of stderr, whose newlines escape to two bytes each: a dropped VM trailer or an unreadable stored row in ordinary use. The contract limits are now the larger of the new budget and the old limit's escaped worst case (stdout 1,536 KiB, stderr 384 KiB, `CAPTURE_MAX_BYTES` 2 MiB).
- The ring's 4,096-line cap would stop a 1 MiB tail at about 256 bytes a line; raised to 16,384 lines.
- The 500 ms finalize backstop and trailer wait were sized for a 224 KiB tail; PR-A measures first and stops for a decision if finalization takes more than half the backstop.
- "A first line larger than the head" needed enough later lines to fill the tail; "Escaped text is counted as stored" now states the 1,088 KiB bound.
- The audit's defect F2 is #713, fixed in PR-A; R2 is deliberate (code comment), so only its wording changes.

### Round 1 (2026-12-11, gpt-6.2-sol on 880029c7)

Five blocking findings and two non-blocking ones, all fixed in the plan:

1. Deleting the embedded-JSON walk also removed the only redaction of a known value escaped two or more layers deep. Known values are now matched inside up to four layers of JSON string escaping, and the last check decodes as deep; new scenario "A secret inside nested JSON".
2. The head was specified as one stored-size rule, but it is chosen live by printed size and trimmed at close. The spec states both steps; PR-A tests both directions.
3. The last check runs after the trim, so a withholding marker can push a part past its budget and lose the record: a merged defect, filed as #714 and fixed in PR-A by checking each line before measuring it.
4. A record that fits the frame can still miss the receivers' wait. Retention of a full record is conditional on the wait, and PR-A measures the two-hop Claude VM path along with finalization.
5. Several sentences promised more than the code: the record is built, and stored as the storage requirement says; no record at the capture cutoff, including when the final store read stalls; the unterminated-line marker is for a turn that has not failed.
6. (non-blocking) Mixed-version tests added to PR-A.
7. (non-blocking) `contracts:generate` before `contracts:check`; the budget docs move to PR-A; BI-029's description is in the present tense, and BI-058 no longer claims the failure can't be pushed out.

**Pre-review impact check.** Readers of known forms: `printedForms`, `knownForms` (also `learnFinalToken`'s change test, unaffected by more forms), `cutStart` (more endings to check, still bounded) and `leakPieces`, which stays on the plain and one-layer forms (design). Checking before measuring: `buildHead`, `buildTail` and `stderrText` all measure, `bytes_kept` already reads the checked text, and the gap and omission counts follow what is dropped after the check. Siblings searched with `grep -n "checked(\|knownForms()\|leakPieces\|bytes_kept" raw-output*.ts`: every match is one of those above.

### Round 2 (2026-12-11, gpt-6.2-sol on 4014f4b4)

Six blocking findings and one non-blocking one, all fixed in the plan:

1. Deleting the embedded walk also lost base64 redaction inside nested JSON (escaped `/` splits a run). This is round 1's finding 1 again, so the shared rule is written down and tested directly: every redaction kind is found in one matching view with up to four layers of JSON string escaping undone, mapped back to the raw text, and a generated test covers each kind at depths one to four.
2. The opaque registry would have marked a reasoning-shaped object inside a structured tool result. It now applies only in the walker's provider context; new scenario "A reasoning-shaped tool result".
3. Markers added after choosing lines (cut, gap, closing, discarded, stderr omission) must also be checked and charged; one helper does both.
4. The live head counts a line over the step limit as its size marker; the spec says so, with the scenario "An oversized frame at the start".
5. The timing measurement repeats on PR-A's final head as a merge gate, and "retained" in the VM scenarios means arrived within the wait and accepted by storage.
6. PR-A's RED step separates tests that must fail today from mixed-version controls that pass today, and the old stored row is one the old writer could persist.
7. (non-blocking) The proposal says "much less likely", like BI-058.

**Pre-review impact check.** Readers of the matching view: `Redactor.redact` (frames and stderr), `leaks` (the last check), `cutStart` (stderr of an early-ended turn, which must map its cut through the same view) and `knownForms`. Searched with `grep -n "cutStart\|leaks(\|redact(" raw-output*.ts`: every match is one of these. The `Bearer` reach keeps its own quoting rule; finding the word in the deeper view adds matches, never removes them. The view's work is charged to the work budget like today's decoding. Leak pieces stay on the plain and one-layer forms. The provider-context rule reads the walker's existing `Context`, which `toolOutputKey` already sets.
