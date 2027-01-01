# Bench Intake OpenSpec planning

**Purpose** — Find the repository workflow for planning a change and tracking its delivery.

**Include** — Entry points for contributors, project conventions and when to read each phase guide.

**Exclude** — Keep phase instructions in the [Bench Intake schema](../openspec/schemas/bench-intake/README.md) and change decisions in the individual plan.

The project uses the custom [`bench-intake` schema](../openspec/schemas/bench-intake/README.md) with standard OpenSpec lifecycle skills. Planning is repository-owned: each change owns its intent and decisions. No external ticket-service integration is required.

## Authoritative phase guides

Detailed workflow rules live once in the schema's static guides rather than being repeated across templates and active changes. Read the guide for the phase you are in:

- **Planning and artifact authoring** (`propose`, `update`): [planning.md](../openspec/schemas/bench-intake/guides/planning.md) — discovery, change identity, reuse and dependency research, delta specs (`skip_specs: true`), proportional design, task slicing, TDD defaults, PR delivery maps and artifact review.
- **Implementation, commits and delivery** (`apply`): [apply.md](../openspec/schemas/bench-intake/guides/apply.md) — prerequisite checks, execution, checkbox-in-same-commit ordering, `notes.md` discipline, independent exact-head review, merge holds and change-local decisions.
- **Sync, archive and post-merge checkout cleanup** (`archive`, PR-Z): [archive.md](../openspec/schemas/bench-intake/guides/archive.md) — reconciling `tasks.md`, overlap check, syncing delta specs, archiving, repairing active links, and removing safe belonging worktrees and local branches after PR-Z merges into `main`.

## Capture and change identity

Search active changes and archives by meaning with the `planned-functionality` skill. Reuse a matching owner. Otherwise create a short kebab-case change and write its intent in `README.md`. A brief grants no implementation authority.
Once a proposal takes over, leave a short pointer in the brief. Use the exact change name in branches and conventional commit and PR scopes.

- `pnpm openspec:backlog` lists active work by priority and name. Use `--history` to include archived and cancelled records. Add `--json` for structured output.
- Use `--priority High` to filter the list. Look up a full name, former name or ID with `pnpm openspec:backlog BI-012`. Follow any successor or replacement. Use the full current name in native commands.
- Show the proposed slug and numbering choice before creation. For numbered work run `pnpm openspec:new some-example-change` from the repository root with GitHub CLI Actions write and read access.
  Use the returned name (for example `bi-099-some-example-change`) and keep its uppercase `id` and `allocation` receipt unchanged. Never choose numbers locally. Numbers have at least three digits. Gaps are expected.
- For unnumbered work use `pnpm openspec:new some-example-change --no-bi` or native creation. This works offline. Use native creation for other stores. Updates, lookup and archive never request numbers.
- After a timeout find the exact `BI <uuid> <slug>` title and resume with the original arguments plus `--request <uuid> --run-id <id>`. A fresh dispatch consumes another number. Never silently change modes or repeat an uncertain request.
  See [verification and recovery](../tooling/openspec/README.md) before merging or reconciling branches.

Keep optional planning fields under `x-planning` in the change’s `.openspec.yaml`. Omit unknowns. Preserve CLI fields, extensions and comments with a YAML document editor.
The OpenSpec 1.16.0 typed writer drops extensions. Keep sizing rationale and human-only notes as YAML comments near their fields. Text and JSON output omit those comments and the former estimate field.
Keep scope, constraints, decisions and acceptance evidence structured. The output derives `legacyIds` from the optional ID.

- Use `type` (Feature, Fix, Improvement or Maintenance), `priority` (Critical, High, Medium, Low or Unassessed), `size` (XS, S, M, L, XL or Unknown).
- List canonical names in `prerequisites`. An empty array means assessed and independent. Record external conditions, partial ordering and unresolved dependencies in `conditions`.
- Record an explicit `decision` when known (Idea, Proposed, Planned, In progress, Blocked, In review, Done or Cancelled). Only Blocked requires a `blocker`. Clear it when work resumes.
- For Done only, set `delivery.mergedImplementation` to the implementing PR (such as `#123`) or commit SHA and describe verified acceptance in `delivery.acceptance`.
  Check both against the actual delivery. Keep other evidence in `evidence`. Task counts, approval of a plan and archival alone cannot establish delivery.
- For cancellation preserve the decision and any `replacement` change name. Reconcile dependents. Preserve migration aliases in `previousName`. Use `priorChange` only to identify the archived implementation behind unfinished work. Preserve unique intent with its owner. A transferred prerequisite requires verified delivery at the end of the chain. Cancellation never satisfies it.

## Agent and CLI entry points

Use project-level `openspec-explore`, `openspec-propose`, `openspec-apply-change`, `openspec-update-change`, `openspec-sync-specs` and `openspec-archive-change` skills.
Codex uses skill invocation such as `$openspec-propose`; native Claude commands include `/opsx:propose`, `/opsx:apply` and `/opsx:archive`.
The CLI is installed separately from the repository; the integration was qualified with OpenSpec 1.16.0.

```bash
openspec schema validate bench-intake --json
openspec new change change-name --description "Brief intent"
openspec status --change change-name --json
openspec instructions proposal --change change-name --json
```

Before syncing or archiving a change, run `pnpm openspec:overlap --change change-name`. It parses specs and deltas with the installed CLI's own parser (found from `openspec` on `PATH`, or `OPENSPEC_CLI_DIR`), mirrors the CLI's pre-validation (duplicate names, contradictory sections, unpaired renames), and simulates each delta in the CLI's apply order.
Operations whose result is already in the main specs are reported as applied, comparing blocks exactly apart from line endings.
It fails when an added requirement's name exists with different text, when a modified or renamed requirement is missing, when a rename's destination already exists, or when another active change has a pending operation on the same requirement.
It warns when another active change has pending operations in the same capability, because the sync order then decides which change wins.
Add `--new-capabilities-only` for a change that must not touch existing capabilities, such as `baseline-specs`.

Use the correct repository root and preserve CLI-resolved output paths and artifact scope. Structural validation does not establish artifact quality, approval, provider behavior or inventory-write authority.

## Maintenance and qualification

Custom instructions, guides and templates live under `openspec/schemas/bench-intake/`; keep them separate from standard integration regeneration.
After updating the CLI, inspect the output of `openspec update`, reapply the existing invocation/authorization adaptations to standard skills and native commands, and mirror skill copies exactly.
The root generator target marker remains excluded from authored-resource comparisons; same-name files inside skills remain compared.

After changes, run applicable schema/instruction/progress checks in disposable projects, Markdown/link/reference checks and `pnpm workflow-sync` for skill edits.
Record unexpected outcomes and limits in the change's `notes.md`, and routine verification in the PR description. Attach evidence to the PR, never to the change directory ([evidence goes on the PR](../CODE_GUIDELINES.md#evidence-goes-on-the-pr)).
Follow independent exact-head review and selected CI before any authorized merge into `main`.
