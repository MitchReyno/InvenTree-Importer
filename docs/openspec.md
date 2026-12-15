# Bench Intake OpenSpec planning

The project uses the custom [`bench-intake` schema](../openspec/schemas/bench-intake/README.md) with standard OpenSpec lifecycle skills. Planning is repository-owned: the [functionality index](PLANNED_FUNCTIONALITY.md) owns current item metadata and links directly to OpenSpec changes for detail. No external ticket-service integration is required.

## Authoritative phase guides

Detailed workflow rules live once in the schema's static guides rather than being repeated across templates and active changes. Read the guide for the phase you are in:

- **Planning and artifact authoring** (`propose`, `update`): [planning.md](../openspec/schemas/bench-intake/guides/planning.md) — discovery, change identity, reuse and dependency research, delta specs (`skip_specs: true`), proportional design, task slicing, TDD defaults, PR delivery maps and artifact review.
- **Implementation, commits and delivery** (`apply`): [apply.md](../openspec/schemas/bench-intake/guides/apply.md) — prerequisite checks, execution, checkbox-in-same-commit ordering, `notes.md` discipline, independent exact-head review, merge holds and BI index updates.
- **Sync, archive and post-merge checkout cleanup** (`archive`, PR-Z): [archive.md](../openspec/schemas/bench-intake/guides/archive.md) — reconciling `tasks.md`, overlap check, syncing delta specs, archiving, updating index links, and removing safe belonging worktrees and local branches after PR-Z merges into `main`.

## Capture and change identity

BI item identifiers such as `BI-001` identify index entries. Each OpenSpec change has a separate canonical short descriptive kebab-case name, such as `add-bulk-lot-editing`. Use that exact change name in its directory, every delivering Git branch (`feat/add-bulk-lot-editing-validation`) and every commit/PR subject (`feat(add-bulk-lot-editing): validate bulk edits`).

The `planned-functionality` project-level skill maintains the index, allocates BI IDs from repository history and creates or reuses change scaffolds when capture is requested. A brief capture does not require completing all planning artifacts or authorize implementation. Several related index items may link to one cohesive change; unregistered work can state `None` with a reason.

## Agent and CLI entry points

Use project-level `openspec-explore`, `openspec-propose`, `openspec-apply-change`, `openspec-update-change`, `openspec-sync-specs` and `openspec-archive-change` skills. Codex uses skill invocation such as `$openspec-propose`; native Claude commands include `/opsx:propose`, `/opsx:apply` and `/opsx:archive`. The CLI is installed separately from the repository; the integration was qualified with OpenSpec 1.16.0.

```bash
openspec schema validate bench-intake --json
openspec new change change-name --description "Brief intent"
openspec status --change change-name --json
openspec instructions proposal --change change-name --json
```

Before syncing or archiving a change, run `pnpm openspec:overlap --change change-name`. It parses specs and deltas with the installed CLI's own parser (found from `openspec` on `PATH`, or `OPENSPEC_CLI_DIR`), mirrors the CLI's pre-validation (duplicate names, contradictory sections, unpaired renames), and simulates each delta in the CLI's apply order. Operations whose result is already in the main specs are reported as applied, comparing blocks exactly apart from line endings. It fails when an added requirement's name exists with different text, when a modified or renamed requirement is missing, when a rename's destination already exists, or when another active change has a pending operation on the same requirement. It warns when another active change has pending operations in the same capability, because the sync order then decides which change wins. Add `--new-capabilities-only` for a change that must not touch existing capabilities, such as `baseline-specs`.

Use the correct repository root and preserve CLI-resolved output paths and artifact scope. Structural validation does not establish artifact quality, approval, provider behavior or inventory-write authority.

## Maintenance and qualification

Custom instructions, guides and templates live under `openspec/schemas/bench-intake/`; keep them separate from standard integration regeneration. After updating the CLI, inspect the output of `openspec update`, reapply the existing invocation/authorization adaptations to standard skills and native commands, and mirror skill copies exactly. The root generator target marker remains excluded from authored-resource comparisons; same-name files inside skills remain compared.

After changes, run applicable schema/instruction/progress checks in disposable projects, Markdown/link/reference checks and `pnpm workflow-sync` for skill edits. Record unexpected outcomes and limits in the change's `notes.md`, and routine verification in the PR description. Attach evidence to the PR, never to the change directory ([evidence goes on the PR](../CODE_GUIDELINES.md#evidence-goes-on-the-pr)). Follow independent exact-head review and selected CI before any authorized merge into `main`.
