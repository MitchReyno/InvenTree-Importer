# Implementation and delivery tasks

## Plan context

Proposal and design in this change. Spec delta: `processing-agent-sessions`. Change name: `report-agent-memory-exhaustion`. Linked BI items: None.

## Completion and commit ordering

Check a completed action before committing the work it describes, in the same commit. Leave review, publication, CI and merge unchecked until they happen.

## Task map and dependencies

Two tasks: reporting an out-of-memory kill as its own failure, and steering the agent away from scripts in the file-delivery text. Neither depends on the other. They ship together because they answer one incident and touch the same guest turn.

## PR delivery map

| Bundle | Outcome and included work | Task/checklist coverage | Why this boundary is sensible | Prerequisites and merge order | Base, branch and subject | Verification and merge gates |
| --- | --- | --- | --- | --- | --- | --- |
| PR-A | Out-of-memory kills are reported as memory exhaustion, and file-delivered images steer the agent to the app's image tools | Tasks 1 and 2 | One incident, one guest build, small changes | None. Base is `interactive-app` | Branch `fix/report-agent-memory-exhaustion`. Subject `fix(report-agent-memory-exhaustion): report out-of-memory kills and steer agents off photo scripts` | Contracts and intake unit tests, typecheck, readability lint and format. Independent review before merge. |

## 1. Report an out-of-memory kill as memory exhaustion

- PR delivery: PR-A.

- Outcome: a VM tool worker's CLI killed for memory is stored as a failed turn caused by `agent_memory_exhausted`, category `resources`; after journal recovery, as a generic failed turn.

- Scope and approach: the contracts' failure code, category and sentence; a cgroup counter reader; `AgentChild` sampling the counter at the CLI's own `exit` (not at `close`, which can wait on a descendant), reading drained output before the memory failure, and keeping earlier failures; the Claude session adapter's single teardown and `memoryKillOr`; the failure model's category, description and promotion of this cause; the agent architecture document.

- Prerequisites: None.

- Acceptance: the "Memory exhaustion is its own failure" requirement in this change's delta.

- TDD approach: `AgentChild` tests with a child that kills itself and a fixture counter, failing until the counter is sampled at the CLI's exit; failure-model tests failing until a failed turn caused by memory exhaustion takes the cause's category.

- Verification: the changed intake unit tests, contracts tests, intake typecheck, readability lint and format.

- Risks and decisions: an unrelated OOM kill before the CLI's own `SIGKILL` is attributed to memory; see the design.

- [x] 1.1 Confirm on the agent VM that the worker reads `memory.events` and that both failures match kernel OOM kills.

- [x] 1.2 RED: add the `AgentChild`, failure-model and outcome tests and run them.

- [x] 1.3 GREEN: add the code, category, reader, exit-time sampling, the adapter's promotion and the cause's category for a failed turn.

- [x] 1.4 Update the agent architecture to match the code.

## 2. Steer file-delivered images to the app's image tools

- PR delivery: PR-A.

- Outcome: the file-delivery text for evidence, image-tool pictures and ask previews tells the agent to view the file, not script it, and how to zoom or crop with the app's tools.

- Scope and approach: the guidance strings in `shared-vm/stage-evidence.ts` and the architecture's description of them.

- Prerequisites: None.

- Acceptance: the "File-delivered images steer the agent to the app's image tools" requirement in this change's delta.

- TDD approach: a staged-evidence test asserting the guidance, failing before the text changes.

- Verification: the staged-evidence tests and the readability lint.

- Risks and decisions: the sealed stage instructions still mention scripts; changing them needs a new profile and is out of scope.

- [x] 2.1 RED: assert the new guidance in the staged-evidence tests.

- [x] 2.2 GREEN: change the guidance strings.

- [x] 2.3 Run the owning checks and record the results in the PR description.
