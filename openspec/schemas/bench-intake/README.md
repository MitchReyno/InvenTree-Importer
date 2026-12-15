# Bench Intake schema

This project-local OpenSpec schema supplies planning and delivery guidance to the standard OpenSpec lifecycle skills. It uses source-grounded discovery, testable behavior, proportionate design and verifiable task slices. It does not install OpenSpec Plus or replace the project's engineering and PR workflows.

## Structure and lifecycle

```text
proposal → specs → design → tasks → apply (notes) → sync and archive → merge → remove the change's worktrees and local branches
```

Every change ends with a sync-and-archive task in its own final PR, after every other task is complete and its PRs have merged. That PR syncs the delta specs into the main specs and archives the change. Before it syncs or archives, every box in `tasks.md` outside the final task must be checked. An unchecked line whose action has already been done is checked in that same PR; this corrects the record and does not move the work into that PR. Work that has not been done is never checked to clear the list: finish it, or stop and ask the user. The final task's own boxes are checked as its steps complete. The pull request head has no unchecked box. Removing worktrees and local branches is not a checkbox.

After that pull request has merged into `main`, remove the worktrees and local branches used by the change. Do not remove them before that merge, and do not delete remote branches. The change is fully archived only once those removals are done.

A local branch belongs to the change when the longest canonical change name whose kebab-case segments appear in order in the branch name is this change. `feat/match-outcome-levels-validation` belongs to `match-outcome-levels`, not to `match`, and `catalog` does not belong to a change named `log`. A worktree checked out on a branch belongs to that branch's change, and its directory name does not count. A detached worktree belongs by its own directory name, using the same rule. If two names of the same length both match, the checkout belongs to neither. Leave it and report it. The other names are the active change directories and the archived directory names with the leading `YYYY-MM-DD-` removed. Do not judge the rest of the path.

A worktree is safe to remove when it is unlocked and `git status --porcelain` is empty. A local branch is safe to remove when every commit reachable from its tip and absent from an up-to-date `origin/<base>` is in the commit list of a merged pull request for that branch, and `<base>` is that pull request's base branch. A tip already contained in `origin/<base>` has nothing ahead of its base. Fetch that base before judging. This covers a squash, a rebase, and a merge commit, because that commit list is the set that landed and it stays fixed after the merge.

Remove a safe worktree with `git worktree remove` and no `--force`, then delete its safe local branch with `git branch -d`. Use `git branch -D` only after that proof, and only when `-d` refuses because a squash did not put those commits on the base. Leave remote branches, the repository's integration branch, and another change's checkout.

Leave a checkout that has uncommitted or untracked files, commits outside that merged pull request, no merged pull request, a locked worktree, or a base that cannot be fetched. Report its path, its branch, and which of those it is. Remove it only after the user says to. The change is not fully archived while such a checkout remains, until the user says to leave it. If `gh` or the base cannot be checked, remove nothing.

Run the removals from a checkout that is not being removed. After the pull request has merged, remove every safe belonging worktree and local branch from the main checkout. If you are in one of those checkouts and it is safe, remove the others first, then from the main checkout remove that last worktree and its local branch. A belonging checkout that remains, or one left because its name is ambiguous, means the change is not fully archived until the user says to leave it. A plan written before this rule still removes only the safe checkouts after the merge, and reports the others to the user.

`notes.md` is written during and after implementation, not during planning. It is the change's historical record: departures from the plan, unexpected challenges, decisions the design left open and remaining limitations. It replaces handover documents; do not write one under `docs/handovers/` or elsewhere. Each entry starts with a full timestamp in ISO 8601 with the UTC offset, such as `2026-11-07T14:32+11:00`, not a bare date. Keep it short, and keep review logs, test output, CI results and evidence in the PR description; evidence is attached there, not committed ([evidence goes on the PR](../../../CODE_GUIDELINES.md#evidence-goes-on-the-pr)). When a departure changes the plan, update the affected artifact as well, so the plan stays current and the note keeps the history. `openspec archive` warns when a change has no `notes.md`.

This schema deliberately uses specs before design, while allowing findings in later phases to revise earlier artifacts within authorized scope. `schema.yaml` defines artifact instructions and dependencies. `templates/` defines document shape. Standard OpenSpec skills own creation, status, apply, updates, synchronization and archival; project instructions and existing project-level skills own implementation standards, source access, Git, review and CI. Schema prose guides the agent; CLI validation and artifact existence do not prove approval, correctness or execution guarantees.

The project default is `bench-intake`. Use the installed CLI from the repository root:

```bash
openspec schema which bench-intake --json
openspec schema validate bench-intake --json
openspec new change change-slug
openspec status --change change-slug --json
openspec instructions proposal --change change-slug --json
```

Resolve the actual project and artifact paths through the CLI. Keep this schema with its repository; do not silently substitute a global schema or assume a machine-specific checkout path. Standard lifecycle behavior remains authoritative for resolved output paths and native spec operations.

## Capture and change identity

The [functionality index](../../../docs/PLANNED_FUNCTIONALITY.md) owns current BI item metadata and links directly to OpenSpec changes for detail. Use the `planned-functionality` project-level skill to capture brief requests and maintain the index. A scaffold with a brief description can be created during capture without completing all planning artifacts or authorizing implementation.

BI item IDs such as `BI-001` remain stable index references, allocated from the repository index/history and never reused. They do not replace the canonical OpenSpec change name. Each change uses a short descriptive kebab-case name such as `add-bulk-lot-editing`; check active and archived names for collisions and keep the chosen name stable once referenced.

Every delivering branch and every commit/PR subject includes that exact change name. Use branches such as `feat/add-bulk-lot-editing-validation` and subjects such as `feat(add-bulk-lot-editing): validate bulk edits`. Several branches/PRs can deliver one change; a meaningful bundle suffix distinguishes them without changing its identity. Additional BI references may appear in bodies.

The index provides the required short descriptions, current status, priority, relative size and prerequisites. Detailed scope, requirements, decisions, checklists and PR boundaries live in the linked OpenSpec change. One cohesive change can address several related items. Work without an indexed item can state None with a reason. Do not create a second per-item detail directory or require an external ticket service.

## Shared working practices

### Discovery and questions

Establish the problem, outcome, scope, non-goals and impact. Reuse recent answers and inspect discoverable facts before asking. Batch related unresolved questions and include recommendations with trade-offs. Ask when a decision materially affects product behavior, scope, compatibility or authority; record reasonable minor assumptions. Do not invent alternatives to force a choice or seek approval section by section.

Inspect relevant source, tests, architecture and existing specs proportionately in any phase. Separate observed behavior from desired behavior and untested claims. Record useful evidence paths, and investigate actual integration boundaries before promising their behavior. Preserve relevant findings across phases and refresh them when material inputs change.

### Reuse research before custom implementation

Every proposal includes a reuse and dependency assessment. Inspect relevant existing code, declared dependencies and locked versions first. For goals plausibly served by external packages, dependencies or frameworks, investigate credible maintained candidates using current primary sources such as official documentation, release notes, source repositories, license terms and advisories. Search results or familiarity alone are not evidence of fit.

Compare viable candidates with extending the current stack and custom implementation. Weigh requirement coverage, strengths, limitations, maintenance, runtime/version compatibility, licensing/security, adoption effort, ongoing operational/dependency cost and relevant migration or lock-in risks. Record source links, versions/date checked, unknowns and unexecuted proof-of-fit tests. Make an evidence-backed recommendation and explain why rejected options or custom work are appropriate. There is no fixed number of candidates and no rule requiring a new dependency. For trivial or non-runtime work, explain why further ecosystem research is not relevant rather than adding busywork.

Keep the proposal focused on goal fit and feasibility, then carry its evidence into design. Refresh the investigation when constraints materially change. An assessment is not proof that an integration works and grants no additional installation, provider or live-operation authority; any evaluation stays within the existing task authorization. Ask for genuinely consequential unresolved choices, not repeated approval for routine choices already within scope.

### Authority and scope

Honor the user's existing scope and authorization. A request for planning only ends with a reviewable plan. A request that already authorizes implementation can continue through apply after planning; do not demand the same permission again. Recording a future item grants no implementation authority.

Use existing repository ownership and delegation rules. Independent reviewers inspect read-only; implementation delegation or parallelism requires the applicable authorization and isolated ownership. This schema grants no provider usage, inventory operations, deployment or external messaging permission. Respect explicit holds on merging or publication.

### Proportional artifacts

Every schema-driven change has a proposal, design assessment and task plan. Design is a required assessment, not an optional missing prerequisite: simple changes can state briefly that existing patterns suffice, with the relevant evidence and checks. Expand decisions, alternatives, accepted downsides, failure handling and migration only where justified. Consolidate repetition; do not preserve a discovery transcript or enforce document density quotas.

For a genuine nonbehavioral change, set `skip_specs: true` in its `.openspec.yaml`, retain the schema metadata, declare no capability changes and create no delta specs. Native OpenSpec marks specs skipped and satisfies that dependency. This is appropriate for pure documentation, tooling and behavior-preserving refactors, never for avoiding a behavioral contract. Existing changes retain the schema declared in their metadata; changing the project default does not migrate them.

When behavior changes, use native delta specs under the exact capability paths and preserve complete modified requirement blocks. New-capability Purpose and scenario headings must remain compatible with native validation and archive. Planning artifacts describe intended behavior; main specs should not claim unimplemented behavior merely because a proposal exists.

### Design, slicing and verification

Capture selected decisions, meaningful rejected alternatives and reasons. Prefer suitable existing libraries and research new ones when needed. Keep important state, authority, effects, compatibility and recovery reasoning explicit. A synthetic child process, fake inventory target or schema check proves only its exercised boundary.

Until real batches exist, database rows written before a change are test data. When the change cannot read some of them, [AGENTS.md](../../../AGENTS.md#database-contents) requires the plan to drop the affected rows, usually the batches and related data, and to leave configuration and other unaffected rows in place. Design no backfill, dual-read or stored-shape shim for the affected rows. A migration for the new shape, the schema compatibility gate, and any external effect or witness still belong in the design when the change has them.

Decompose nontrivial changes into multiple substantive tasks with explicit outcomes, scope, approach, prerequisites, acceptance references, verification and risks. Every task has a checklist; nested subtasks can capture meaningful substeps or cases. Prefer cohesive outcome slices while allowing necessary technical, investigation, migration, configuration, test-only and documentation work. A truly trivial change can justify a single implementation task. Native task progress counts nested checkbox items independently; do not check a parent action complete while its required subtasks remain incomplete. Keep acceptance traceability without forcing one PR per checkbox or serializing independent slices artificially.

Choose verification for the kind of work. Behavioral tasks default to explicit TDD-oriented checklist steps: establish baseline, write/run a regression that fails for the intended reason (RED), implement/verify the intended behavior (GREEN), then refactor as useful and recheck surrounding contracts. Record the expected failure and actual verification. A task that cannot reasonably use test-first work explains why and supplies an equivalent verification strategy; do not silently omit testing discipline. Existing and characterization tests can support refactors. Documentation needs consistency and reference checks. Tests may be parameterized or cover several scenarios; manual checks need recorded evidence. Do not test prose wording or require a test for each production line. Do not delete existing work to restart a test ceremony.

Never suppress failures or introduce skips to pass a gate. Report existing skips, unavailable environments, synthetic evidence and untested boundaries honestly. An environment limitation does not establish a passed criterion; retain the limitation or blocker while continuing unaffected work. Use the owning project's declared commands and required checks rather than generic language-agnostic test flags.

### PR delivery planning

A single OpenSpec change is delivered through one or several delivery PRs, followed by its sync-and-archive PR. Its task document defines a concrete delivery map before implementation: for each bundle, record the outcome/scope, covered task IDs and checklist work, why those changes belong together, real prerequisites and merge order, base/branch name, conventional subject and verification/merge gates. Every branch and subject retains the canonical change name. Keep coverage complete and ownership unambiguous when the plan changes.

PR boundaries are a reasoned review/delivery decision. Consider coherence, compatibility, rollout/migration order, risk, independent verification and reviewer context; do not derive a fixed one-task/one-PR mapping or arbitrary line-count quota. A PR may bundle several tasks. Delivery planning does not grant publication or merge authority beyond the actual request.

Each top-level task belongs wholly to exactly one PR; never split its subtasks or checklist work across PRs. A PR may include one or several whole top-level tasks. If a task is too broad for a sensible PR, refine it into meaningful top-level tasks before assigning bundles.

### Review, corrections and completion

Self-check every artifact for coverage, consistency, evidence and scope. Substantial plans should receive an independent read-only artifact review where available and authorized; record a missing independent review as a limitation. Fix findings, verify corrections and repeat review after material revisions until no new issues remain. Do not impose a single-shot review rule. Reconcile discovered conflicts rather than treating an earlier artifact as infallible.

Before apply, verify the complete non-skipped artifact dependency set and refresh stale inputs. An existing tasks file can be reported done even after a prerequisite file is removed; that is not permission to implement from an incomplete plan.

Before committing completed checklist work, verify the result, mark its checkbox complete in `tasks.md`, and stage that task-file update in the same commit as the work. Do not postpone completed-item updates to a later bookkeeping commit. Leave genuinely incomplete actions and pending child actions unchecked. Record review/publication/CI/merge outcomes only after they occur, before committing any corresponding evidence update; do not pre-check future events to satisfy the rule.

Before raising or updating a PR, follow the repository's required independent review of the exact candidate commit. Re-review a changed candidate or establish unchanged reviewed patches using the governing process. Use the existing Git/PR skills, conventional branches, current implementation notes and selected CI. Schema instructions do not replace branch protection or the user's merge decision.

Keep these facts distinct: a task implemented and verified, a plan ready, a PR under review, an implementation merged, a change moved to the archive, and a change fully archived. Check a task only for its own completed deliverable. The final sync-and-archive task checks off lines whose actions were done but left unticked; it never checks work that was not done. The change is fully archived only after that pull request has merged into `main` and each belonging worktree and local branch has been removed, or the user has said to leave one that is not safe, as the lifecycle section describes. Keep publication or merge tasks pending while held. Mark a linked BI item Done only after acceptance and merged implementation are evidenced. Update current metadata in the repository index and update its OpenSpec links when archival moves a change. Keep only current item status.

## Maintenance and qualification

The planning practices were informed by [OpenSpec Plus 1.6.1](https://github.com/sudokar/openspec-plus/tree/311dd818f2de99d38c1f0a144fc4946895d6aed4); these files are project-authored adaptations. There is no Plus auto-update hook or additional skill orchestrator. Standard OpenSpec integration updates and custom schema changes are reviewed separately; do not overwrite the schema while regenerating skills.

After schema changes, validate structure and template resolution with the installed CLI, then exercise instructions, prerequisite transitions, skipped specs, native checkbox progress and strict validation in temporary projects. Do not create synthetic qualification items in the real register or real change tree. Record the CLI version and any unexpected outcomes or limits in the change's `notes.md`; put routine verification in the PR description. Structural qualification does not prove that an agent will produce a good plan; independent review and realistic exercises supply separate evidence.
