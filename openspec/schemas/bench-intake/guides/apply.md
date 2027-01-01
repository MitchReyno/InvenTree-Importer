# Implementation, commits and delivery

**Purpose** — Deliver an approved change in reviewable increments.

**Include** — How to select and verify tasks, record implementation decisions, check impact and take each pull request through review and merge.

**Exclude** — Use [planning](planning.md) for authoring the change and [archive](archive.md) for final sync and cleanup.

Read this guide before implementing tasks from a `bench-intake` OpenSpec change (`openspec-apply-change`). For planning and artifact authoring rules, see [planning.md](planning.md). When reaching the final sync-and-archive task (`PR-Z`), read and follow [archive.md](archive.md).

## Before starting implementation

Confirm current source, artifacts, working tree and real prerequisites before each affected slice.

Verify the complete non-skipped artifact dependency set and refresh stale inputs. An existing `tasks.md` file does not prove its prerequisites are present or current, and native status can report `tasks` done even after a prerequisite file is removed.
Repair missing required artifacts within authorized scope before executing implementation tasks.

Honor existing user authorization and scope. Planning-only requests do not authorize implementation; a plan-and-implement request may continue after planning without repeating permission.
Batch unresolved material questions, and make and record reasonable routine choices within authorized scope.

Use targeted source reads and select an execution mode proportional to the work and available authorization. Do not automatically spawn implementers or parallelize work; follow the repository's ownership and delegation rules.
Independent reviewers inspect read-only. No skill or schema grants provider usage, live inventory access or write authority.

## Execution and verification

Implement pending checkboxes in dependency order without unrelated scope growth.

Use regression-first tests and real-boundary verification as planned; existing coverage and characterization tests can establish behavior-preserving changes. Do not delete work to manufacture a red test, disable tests, suppress failures or introduce skips to pass a gate.

Add a functional test the plan did not name when it would catch something no lower test can. It needs no plan update: say in the pull request body what was added and why.
A new [core flow](../../../../TESTING.md#core-flows), or a new side of one, arrives with its flow test and its entry in `tooling/test-obligations/register.json`.

Distinguish pre-existing or environment-gated skips from a changed-boundary gap. Report unavailable environments, synthetic evidence and untested boundaries honestly, and never label an unverified acceptance criterion as passed.
A synthetic child process, fake inventory target or schema check proves only its exercised boundary. Use the owning project's declared commands and required checks rather than appending generic language-agnostic flags blindly.

Reconcile material discoveries into the plan within authorized scope before continuing. A meaningful scope, compatibility or product decision requires the user; a routine correction does not require another permission round.
Reassess repeated failures and report the actual blocker without a fixed three-attempt rule that abandons recoverable work.

Correct affected guidance in place. Review [scope and safeguards](../../../../DOCUMENTATION.md) alongside the change. Accurate guidance can stay unchanged.

## Completion and commit ordering

Before committing a completed checkbox item's work:

1. Verify its deliverable and required evidence.
2. Mark that checkbox complete (`- [x]`) in `tasks.md`.
3. Stage the `tasks.md` update in the same commit as its corresponding work.

Do not postpone completed-item updates to a later bookkeeping commit. Native task progress counts nested checkbox items independently; keep a parent action unchecked while any required child action remains incomplete.

Leave genuinely incomplete items unchecked. Review, publication, CI and merge outcomes may be recorded only after the actual event occurs, before committing any corresponding evidence update; never pre-check future events for convenience.

The one later correction allowed is in the final sync-and-archive PR, which checks off lines whose actions were already completed in an earlier bundle but left unticked. See [archive.md](archive.md#reconciling-tasksmd).

## Implementation notes (`notes.md`)

Create `notes.md` when implementation starts, not during planning, and add entries as they happen. It replaces handover documents; do not write a handover under `docs/handovers/` or anywhere else.

Record only what the other artifacts and the code cannot tell a later reader:

- Departures from the proposal, specs, design or tasks and why. When a departure changes the plan, update the affected artifact as well so the plan stays current while the note keeps the history.
- Unexpected challenges and how they were resolved.
- Decisions the design left open, including rejected alternatives and reasons.
- Remaining limitations, open items and follow-ups, with where each is tracked. Mark each known issue `Introduced` or `Pre-existing` ([origin](../../../../docs/KNOWN_ISSUES.md#stating-the-origin)).

Start each entry with its full local timestamp in ISO 8601 with the UTC offset (for example `2026-11-07T14:32+11:00`), never a bare date, and tie it to its task or PR.
Keep each entry to a few sentences and write plain facts rather than a session narrative. Aim for well under 150 lines even for a large change.

Do not log routine test output, command transcripts or CI results in `notes.md`; put routine verification in the PR description and attach evidence there rather than committing it ([evidence goes on the PR](../../../../CODE_GUIDELINES.md#evidence-goes-on-the-pr)).
During review loops, record each round's findings, decisions and pre-review impact check as required by [AGENTS.md](../../../../AGENTS.md#project-map).

## PR delivery, review and decisions

Keep every top-level task wholly within its owning PR, including all subtasks and checklist work. Follow the task plan's PR delivery map, scope and real dependencies, revising the map within authorized scope when discoveries change a bundle boundary.
Use the canonical change name in every delivering branch and commit or PR subject.

Before raising or updating a PR:

- Update affected documentation and the change's `notes.md`.
- Attach evidence to the PR description rather than committing it (collapsed in a `<details>` block when there are three or more items).
- Obtain independent read-only review of the exact candidate commit, fix findings and re-review until clear (or establish unchanged reviewed patches using the governing process).
- List introduced and pre-existing issues separately in the PR description. For a change whose main goal is fixing issues, apply the [higher review bar](../../../../docs/KNOWN_ISSUES.md#changes-that-fix-issues).
- Use the repository's conventional branches, existing Git and PR skills, and selected green CI.

Merge requires applicable user authorization; obey any hold. Keep publication and merge tasks pending while held. If follow-up repository work is needed after merge, describe its delivery boundary rather than silently writing to trunk.

Record changes to assessed decisions in [change-local planning](../../../../docs/openspec.md#capture-and-change-identity). Distinguish implementation, review, merge and archival. Record delivery only after acceptance and merge evidence.

Once every other task is complete and its PRs have merged, finish with the plan's final sync-and-archive task (`PR-Z`) by reading and following [archive.md](archive.md).
