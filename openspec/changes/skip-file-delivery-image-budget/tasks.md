# Implementation and delivery tasks

## Plan context

Proposal and design in this change. Spec delta: `processing-agent-sessions`. Change name: `skip-file-delivery-image-budget`. Linked BI items: None.

## Completion and commit ordering

Check a completed action before committing the work it describes, in the same commit. Leave review, publication, CI and merge unchecked until they happen.

## Task map and dependencies

One behavior change: the coordinator skips the run image budget for file delivery, and the launcher tells it the mode. The tests, the spec delta and the docs belong with that change. One task is enough.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | File delivery no longer applies the 8 MiB run image budget | Task 1 | The coordinator, the launcher and the docs describe one decision | None. Base is `interactive-app` | Branch `feat/skip-file-delivery-image-budget`. Subject `feat(skip-file-delivery-image-budget): do not budget images delivered as paths`. Published as <https://github.com/MitchReyno/InvenTree-Importer/pull/312> | Intake PG tests for the budget, dev settings tests, typecheck and lint. Independent review before merge. Do not merge from this change. |

## 1. Skip the run image budget for file delivery

- PR delivery: PR-A.

- Outcome: images the guest will stage as files are not counted or withheld by the 8 MiB run budget. Inline delivery and sessions without a VM bridge keep it.

- Scope and approach: `reserveImageBudget` in the session tool handlers, the session worker's tool server, and the development launcher's worker environment. Update the agent architecture, the development settings table and the deployment README.

- Prerequisites: None.

- Acceptance: the modified requirements in this change's `processing-agent-sessions` delta. A full budget still withholds an inline image. The same full budget does not withhold a file-delivery image or an image tool, and does not change the recorded usage.

- TDD approach: extend the existing citation and image-tool Postgres tests with a file-delivery case that fails while the budget still applies, then make it pass. The launcher assertion fails until the worker environment includes the mode.

- Verification: the two Postgres files, `tooling/tests/dev-settings.test.cjs`, `tooling/tests/dev-stack.test.cjs`, intake typecheck and the readability lint on the changed TypeScript.

- Risks and decisions: None. A reply larger than the evidence frame is out of scope.

- [x] 1.1 Confirm the budget is reserved in the coordinator and that file staging happens later in the guest.

- [x] 1.2 RED: add the file-delivery assertions and run them.

- [x] 1.3 GREEN: skip the budget for file delivery and forward the mode to the session worker.

- [x] 1.4 Update the architecture and the operator docs to match the code.

- [x] 1.5 Run the owning checks and record the results in the PR description.
