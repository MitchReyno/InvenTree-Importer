# Planning and artifact authoring

**Purpose** — Turn an agreed scope into a proposal that can be reviewed and implemented.

**Include** — What belongs in each artifact, how to describe requirements and design choices and how to order delivery and verification.

**Exclude** — Follow [implementation](apply.md) when executing the approved tasks.

Read this guide when proposing or updating a `bench-intake` OpenSpec change (`proposal.md`, delta `specs/`, `design.md` and `tasks.md`). For implementation and commit rules, see [apply.md](apply.md). For final spec sync, archival and post-merge cleanup, see [archive.md](archive.md).

## Discovery, questions and authority

Establish the problem, intended outcome, scope, non-goals and impact before selecting solutions. Reuse answers from the request and conversation, and inspect relevant source, tests, architecture and existing specs before asking.
Batch genuinely unresolved material questions with recommendations and trade-offs. Record minor assumptions explicitly instead of asking for routine implementation choices.

Separate observed behavior from desired behavior and untested claims. Record useful evidence paths, and investigate actual integration boundaries before promising their behavior. Preserve relevant findings across phases and refresh them when material inputs change.

Honor the user's existing scope and authorization. A planning-only request stops with a reviewable plan. A request that already authorizes implementation can continue through apply after planning without repeating permission.
Recording a future item grants no implementation authority, and no schema grants provider usage, live inventory operations, deployment or external messaging permission.

Identify the [owner of any durable guidance](../../../../DOCUMENTATION.md) that will become inaccurate, what to replace and what to remove.

## Change identity and linked items

Use one short descriptive kebab-case change name, read from the CLI change identity (for example `add-bulk-lot-editing`). Check active and archived changes for collisions, and keep the chosen name stable once referenced.

Every delivering Git branch and every conventional commit and PR subject retains that exact canonical change name:

- Branches may add a meaningful PR bundle suffix, for example `feat/add-bulk-lot-editing-validation`.
- Commit and PR subjects use `type(change-name): description`, for example `feat(add-bulk-lot-editing): validate bulk edits`.
- Additional BI references may appear in bodies when useful.

Search [active and archived changes](../../../../docs/openspec.md#capture-and-change-identity) before creating a brief. Link related changes directly. Keep optional assessments in the owning change’s `.openspec.yaml` under `x-planning`. Use YAML comments for human-only rationale.
Use `pnpm openspec:new <slug>` for a numbered change and keep the returned lowercase prefix. Use native creation for unnumbered work.

## Proposal and reuse research

Every proposal identifies affected application boundaries, compatibility constraints and evidence limits. Decompose unrelated outcomes without splitting a cohesive end-to-end change into artificial subsystems.

Until real batches exist, keeping pre-change database rows readable is not a compatibility constraint; [AGENTS.md](../../../../AGENTS.md#database-contents) states when affected rows are dropped.

Include an explicit reuse and dependency assessment before recommending custom implementation:

- Inspect relevant existing code, manifests and lockfiles first.
- Investigate credible maintained external packages, dependencies or frameworks using current primary sources (official documentation, release notes, source repositories, license terms and advisories) when they could materially achieve the goal.
  Search results or familiarity alone are not evidence of fit.
- Compare meaningful candidates with reusing or extending the existing stack and custom implementation. Do not invent weak alternatives or impose a fixed candidate quota.
- For each option, weigh requirement coverage, strengths, limitations, maintenance, runtime and version compatibility, license and security constraints, integration effort, ongoing operational and dependency cost, and migration or lock-in risks.
- Record source links, versions, the date evidence was checked, unknowns and any unexecuted proof-of-fit work.
- Recommend the best supported approach with reasons and rejected-option trade-offs. For trivial or non-runtime work, explain concisely why external investigation is not relevant rather than adding busywork or introducing a package to fill the section.

Keep detailed architecture in `design.md`; the proposal still explains why reuse, adoption or custom work is justified. Research does not prove integration works or grant installation, provider or live-operation authority.

## Behavioral delta specs

Inspect the existing capability inventory and relevant main specs in full before declaring new or modified capability paths. Preserve existing paths and write one delta per capability.

For genuine nonbehavioral changes (pure documentation, tooling or behavior-preserving refactors), set `skip_specs: true` in the change's `.openspec.yaml`, retain the schema metadata, declare no capability changes and create no delta files.
Never invent behavioral requirements to populate a spec, and never use `skip_specs: true` to avoid a behavioral contract.

When behavior changes:

- Preserve native delta headings: `## ADDED Requirements`, `## MODIFIED Requirements`, `## REMOVED Requirements` and `## RENAMED Requirements`. Keep only applicable sections.
- Use `### Requirement:` and `#### Scenario:` headings. Requirements use SHALL or MUST and describe observable behavior rather than internal implementation.
- Give each requirement at least one concrete GIVEN/WHEN/THEN scenario, adding distinct failure or edge cases where relevant. Express measurable nonfunctional requirements as criteria with a scenario showing how they are verified.
- Assess applicable concerns grounded in the change's real boundary: missing or invalid inputs, permissions, exact IDs and quantities, stale revisions, duplicate submissions, concurrency, cancellation, uncertain effects, retry and recovery, provenance and compatibility.
  Do not add speculative scope merely to populate a checklist.
- For new capabilities only, include a meaningful `## Purpose` of at least 50 characters. Remove `## Purpose` for existing-capability deltas.
- Keep new requirement descriptions concise and put examples and branches in scenarios.
- For `MODIFIED` requirements, copy the complete existing requirement and all of its scenarios before editing, preserving unaffected details.
- `REMOVED` requirements need Reason and Migration. `RENAMED` uses native FROM/TO entries.
- Map acceptance scenarios to appropriate verification; several scenarios may share parameterized tests, and some outcomes need explicit manual evidence. Mock or synthetic evidence does not establish live provider or inventory guarantees.

Planning artifacts describe intended behavior; main specs must not claim unimplemented behavior merely because a proposal exists.

## Proportional design assessment

Always produce `design.md` so downstream dependencies are explicit. For simple changes, explain briefly why existing patterns suffice and why no new architectural decision, dependency or migration is needed.
Do not fabricate alternatives or expand a simple change to fill the template. Specs skipped with `skip_specs: true` do not need replacement requirements.

For nontrivial changes:

- Inspect relevant source, tests, architecture and existing patterns. Document affected owners, interfaces, state and effects with repository evidence, distinguishing implemented facts from proposals.
- For material decisions, compare viable alternatives, recommend one, preserve rejected alternatives and reasons, and record accepted trade-offs. Do not invent weak alternatives or ask for approval section by section within authorized scope.
- Carry forward the proposal's reuse assessment and evidence. Confirm compatibility at the actual integration boundary, refresh research when assumptions change, and resolve proof-of-fit gaps before relying on them. Do not repeat the full proposal comparison unless a material decision changed.
- Cover applicable data flow, authority, revision and identity rules, failure and recovery behavior, compatibility, security, observability and operational limits. Define tests at the boundaries that establish the claimed guarantees.
- Address migration, rollout, rollback and retained effects when applicable, or explain why they do not apply. Until real batches exist, a change that cannot read some pre-change rows drops the affected rows (usually batches and related data) and leaves configuration and unaffected rows in place, per [AGENTS.md](../../../../AGENTS.md#database-contents).
  Design no backfill, dual-read or rollback that keeps the affected rows readable. A migration for the new shape, the schema compatibility gate and any external effect or witness still belong in the design when applicable.
- Name, under "Verification strategy", each [core flow](../../../../TESTING.md#core-flows) the change touches: the flow's ID from `tooling/test-obligations/register.json`, what the change does to it, and the evidence for each side it touches.
  The evidence is a named flow test that already exercises the changed behaviour, or the flow test the change adds or extends.
  Write `None` with the reason when the change touches no flow. A change that makes a new flow plans its register entry and its flow test in the pull request that builds it.
- When a change adds or alters persisted state (checkpoints, session `memory` fields, outbox or retry records), keep a state table in `design.md` recording each field's meaning, what sets, clears and reads it, and the invariant it keeps.
- Resolve conflicts with the proposal or specs rather than silently weakening either. Consolidate repetition and write for a reviewer rather than preserving a discovery transcript verbatim.

## Task slicing, TDD and PR delivery map

Slice `tasks.md` by cohesive verifiable outcomes across the layers required. Allow justified investigation, maintenance, migration, configuration, test-only and documentation work without inventing a user-facing behavior. Do not force independent work into an artificial linear dependency chain.

Break a nontrivial change into multiple coherent numbered tasks, each with:

- PR delivery bundle, outcome, scope and affected areas, prerequisites, acceptance references, TDD or verification approach, concrete owning verification commands and risks or decisions.
- A substantive list of native `- [ ]` numbered checkbox actions. Use nested numbered checkbox subtasks only for real substeps or cases; do not split every function or test mechanically.
- Enough context to execute without duplicating the design or prescribing line-by-line edits.

A genuinely trivial change may use one explained implementation task rather than padding the plan.

Choose verification for the kind of work:

- Behavioral tasks default to explicit TDD-oriented checklist steps: establish the baseline, write and run a regression that fails for the intended reason (RED), implement and verify the intended behavior (GREEN), then refactor within scope and verify surrounding contracts.
  State the expected failure and concrete checks before implementation.
- If test-first work is not appropriate, explain why and specify an equivalent verification strategy; do not silently omit verification discipline.
- Do not require a separate RED/GREEN cycle for each checkbox or test case, a test for every production line, a one-test-per-scenario mapping, deletion of existing work to restart a test ceremony, or ceremonial per-test logs.
- Refactors may rely on existing and characterization coverage; documentation needs reference and consistency checks; migrations need validation and recovery evidence (with no backfill or old-row recovery path until real batches exist, per [AGENTS.md](../../../../AGENTS.md#database-contents)).
- Include required owning project checks, meaningful failure cases and honest manual or unavailable verification limits.
- A task that builds or changes a core flow names the flow test in its verification, and a task that makes a new flow also adds the flow's register entry. Implementation may add a functional test the plan did not name; the plan does not have to list every one.

Define an explicit PR delivery map before implementation:

- For each bundle, state its outcome and scope, covered task IDs and checklist work, boundary rationale, real prerequisites and merge order, intended base and branch, conventional subject and verification and merge gates.
- Every branch and subject includes the exact canonical change name.
- Assign each whole top-level task to exactly one PR; never split its subtasks or checklist work across PRs. A PR may include one or several whole top-level tasks. If a task is too broad for a sensible PR, refine it into meaningful top-level tasks before assigning bundles.
- Choose boundaries for coherent review and delivery, compatibility, rollout and migration order, risk and independent verification rather than fixed task counts or line quotas.
- Cover all planned work without unexplained gaps or duplicate ownership, and keep the map current when discoveries change a bundle boundary.
- Separate implemented-and-verified task completion from publication, merge and accepted delivery. Include explicit final work for independent exact-head review, selected green CI, documentation and evidence updates, and the merge decision. A merge hold is a valid delivery boundary.
- End every change with a final sync-and-archive task, delivered as the last PR bundle (`PR-Z`) once every other bundle has merged.
  Keep that task and its post-merge cleanup pointer to `openspec/schemas/bench-intake/guides/archive.md` in every plan, and never add a checkbox for removing worktrees or local branches.

## Artifact review before implementation

Self-check every artifact for coverage, consistency, evidence and scope before treating the plan as ready. Substantial plans should receive an independent read-only artifact review where available and authorized; record a missing independent review as a limitation.
Fix findings, verify corrections and repeat review after material revisions until no new issues remain. Reconcile discovered conflicts across artifacts rather than treating an earlier artifact as infallible.
