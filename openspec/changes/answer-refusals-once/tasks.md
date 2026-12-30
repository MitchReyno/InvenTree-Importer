# Implementation and delivery tasks

## Plan context

- Change name: `answer-refusals-once`.
- Related changes: see [proposal.md](proposal.md#change-identity-and-linked-items).
- Artifacts: [proposal.md](proposal.md), [design.md](design.md), and the deltas for [command-refusals](specs/command-refusals/spec.md) and [server-logging](specs/server-logging/spec.md).
- Reuse decision: extend `IntakeError` and the existing handlers. No new package.

## Completion and commit ordering

Follow `openspec/schemas/bench-intake/guides/apply.md#completion-and-commit-ordering`: verify each checkbox action, mark it complete and stage the `tasks.md` update in the same commit as its work. Never pre-check review, publication, CI or merge outcomes.

## Task map and dependencies

| Task | Type             | Outcome                                                         | Prerequisites         |
| ---- | ---------------- | --------------------------------------------------------------- | --------------------- |
| 1    | Improvement      | One class says "refused" and one function answers it            | None                  |
| 2    | Improvement      | Damaged data is logged, and refused only when nothing was saved | 1                     |
| 3    | Sync and archive | Specs synced and change archived                                | Every other PR merged |

## PR delivery map

| Bundle | Outcome and included work                                  | Task/checklist coverage | Why this boundary is sensible                                                     | Prerequisites and merge order | Base, branch and subject                                                                                     | Verification and merge gates                                         |
| ------ | ---------------------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| PR-A   | `Refusal`, `answerRefusals`, and every handler moved to it | Task 1                  | Mostly a move: only refusals raised on another module's route change their answer | None                          | Base `main`; subject `refactor(answer-refusals-once): answer every refusal in one place`                     | Owning checks, independent review, CI green                          |
| PR-B   | The damage mark, `unsaved()`, and the log record           | Task 2                  | Changes what an operator is told about an outcome, so it is reviewed on its own   | PR-A                          | Base `main`; subject `fix(answer-refusals-once): log damaged data and refuse it only when nothing was saved` | Owning checks, independent review, CI green                          |
| PR-Z   | Sync the delta specs and archive the change                | Task 3                  | Closes the change                                                                 | PR-A and PR-B                 | Base `main`; subject `docs(answer-refusals-once): sync specs and archive`                                    | Overlap check, strict validation, no unchecked box, review, CI green |

Branch names follow the repository convention, or the branch a hosted session is assigned.

## 1. Answer every refusal in one place

- PR delivery: PR-A.

- Outcome: a refusal raised by any module is answered with its own status and code on any route.

- Scope and approach: `errors/refusal.ts`, `api/errors.ts`, the four existing classes, the ten route modules, and the five `execution/` refusals ([design.md](design.md#decisions-and-alternatives)).

- Prerequisites: None.

- Acceptance: "A refusal is answered the same way on every route". Review still answers the damaged-data codes as it does now, until task 2.

- TDD approach: characterization tests of each module's known refusals pass on the old code first. RED with a Processing refusal on a Capture route, which answers `invalid_request` today.

- Verification: `pnpm test`, `pnpm test:obligations`, `pnpm lint:readability`, and the routes' integration files one at a time. CI runs the full tiers.

- Risks and decisions: code that compares `error.message` with one of the five codes. Search for each before typing it.

- [ ] 1.1 List the handlers, the classes and every reader of the five codes again on current `main`.

- [ ] 1.2 Add the characterization tests, and run them on the old code.

- [ ] 1.3 RED: add the case of a refusal on another module's route.

- [ ] 1.4 GREEN: add `Refusal` and `answerRefusals`, and move the classes and handlers.

- [ ] 1.5 Type the five `execution/` refusals, and reduce `safeCodes` to the damaged-data codes.

- [ ] 1.6 Add the policy test for `setErrorHandler`, and describe the rule in `intake-server/CODE_GUIDELINES.md` and `ARCHITECTURE.md`.

- [ ] 1.7 Run the owning checks.

## 2. Log damaged data, and refuse it only when nothing was saved

- PR delivery: PR-B.

- Outcome: every fault in stored data reaches the log, and "nothing was saved" is said only where it is certain.

- Scope and approach: `errors/stored-data-fault.ts`, `idempotent` and its callers, the throw sites in `execution/`, `review/`, `processing/` and `capture/`, `answerRefusals`, `unreadable-batches.ts`, `InvalidContract` in `contracts/`, and the message in the three frontend files that [proposal.md](proposal.md#impact-and-dependencies) names.

- Prerequisites: PR-A merged.

- Acceptance: "Damaged stored data is refused only when nothing was saved" and the amended logging requirement.

- TDD approach: RED with the resend whose receipt is damaged, which answers 409 today, and the first approval of a damaged plan, which isn't logged today.

- Verification: as task 1, with `manual.integration.test.ts`, `server.web-logging.integration.test.ts` and the frontend's checks.

- Risks and decisions: a command that calls `unsaved()` too early ([design.md](design.md#risks-and-open-decisions)).

- [ ] 2.1 List every caller of `idempotent` in `notes.md`: what commits or acts before it, how its page makes keys, whether its work looks for an earlier acceptance, and its row in the design's table.

- [ ] 2.2 RED: add the unit and integration cases of both tables in [design.md](design.md#a-command-says-when-nothing-can-have-been-saved), with a second send under a new key for each command that has a check of its own.

- [ ] 2.3 GREEN: add the mark, the predicate, `InvalidContract`, `unsaved()` and the log record. Move Approve's lookup ahead of reading the preparation.

- [ ] 2.4 Check every `instanceof ProcessingError`, `CaptureError` and `DecodeError` in `src` against the mark, then mark the throw sites. Remove `safeCodes`, add the policy test for `error.message`, and use the predicate in `unreadable-batches.ts`.

- [ ] 2.5 Add the browser's message on all three paths, and check how each page shows a read that answers 500.

- [ ] 2.6 Update the guidelines and architecture where they describe failures.

- [ ] 2.7 Run the owning checks.

## 3. Sync specs and archive

- PR delivery: PR-Z, the change's final PR.

- Outcome: the delta specs are merged into the main specs, every `tasks.md` box is checked, and the change is moved to `openspec/changes/archive/`.

- Prerequisites: every other task is complete and every other PR bundle has merged.

- Verification: `pnpm openspec:overlap --change answer-refusals-once`, strict validation, `node tooling/openspec/backlog.cjs --validate-only`, no unchecked box in the PR head's `tasks.md`, then post-merge checkout cleanup.

- [ ] 3.1 Reconcile `tasks.md` so every box outside this task is checked.

- [ ] 3.2 Run `pnpm openspec:overlap --change answer-refusals-once`, then sync the delta specs. Add `command-refusals` to the `apply-cancel-recover` flow in `tooling/test-obligations/register.json`.

- [ ] 3.3 Record final open items and the delivery in `notes.md` and `.openspec.yaml`, archive the change and repair active links to its new path.

After PR-Z merges into `main`, read and follow `openspec/schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup`. The change is fully archived only once every belonging checkout is removed or the user says to leave it.

## Delivery evidence and lifecycle follow-up

Follow `openspec/schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions` and `openspec/schemas/bench-intake/guides/archive.md`. Record each bundle's reviewed commit, checks and merge state only after they occur.
