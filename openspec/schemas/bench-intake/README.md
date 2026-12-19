# Bench Intake schema

This project-local OpenSpec schema supplies planning and delivery guidance to the standard OpenSpec lifecycle skills. It uses source-grounded discovery, testable behavior, proportionate design and verifiable task slices. It does not install OpenSpec Plus or replace the project's engineering and PR workflows.

## Structure and lifecycle

```text
proposal → specs → design → tasks → apply (notes) → sync and archive → merge → remove the change's worktrees and local branches
```

This schema deliberately uses specs before design, while allowing findings in later phases to revise earlier artifacts within authorized scope. `schema.yaml` defines artifact dependencies and concise instructions; `templates/` defines document shape; `guides/` holds the detailed phase-specific rules so agents only load what each phase needs:

- [guides/planning.md](guides/planning.md) — discovery, change identity, reuse research, delta specs, proportional design, task slicing, TDD, PR delivery maps and artifact review (`propose` / `update`).
- [guides/apply.md](guides/apply.md) — prerequisite verification, execution, commit-and-checkbox ordering, `notes.md`, independent review, merge holds and change-local decisions (`apply`).
- [guides/archive.md](guides/archive.md) — reconciling `tasks.md`, overlap check, spec sync, archival, and post-merge worktree and local-branch cleanup (`archive` / PR-Z).

Standard OpenSpec skills own creation, status, apply, updates, synchronization and archival; project instructions and existing project-level skills own implementation standards, source access, Git, review and CI. Schema prose guides the agent; CLI validation and artifact existence do not prove approval, correctness or execution guarantees.

The project default is `bench-intake`. Use the installed CLI from the repository root:

```bash
openspec schema which bench-intake --json
openspec schema validate bench-intake --json
openspec new change change-slug
openspec status --change change-slug --json
openspec instructions proposal --change change-slug --json
```

Resolve the actual project and artifact paths through the CLI. Keep this schema with its repository; do not silently substitute a global schema or assume a machine-specific checkout path. Standard lifecycle behavior remains authoritative for resolved output paths and native spec operations.

## Maintenance and qualification

The planning practices were informed by [OpenSpec Plus 1.6.1](https://github.com/sudokar/openspec-plus/tree/311dd818f2de99d38c1f0a144fc4946895d6aed4); these files are project-authored adaptations. There is no Plus auto-update hook or additional skill orchestrator. Standard OpenSpec integration updates and custom schema changes are reviewed separately; do not overwrite the schema while regenerating skills.

After schema changes, validate structure and template resolution with the installed CLI, then exercise instructions, prerequisite transitions, skipped specs, native checkbox progress and strict validation in temporary projects. Do not create synthetic qualification items in the real register or real change tree. Record the CLI version and any unexpected outcomes or limits in the change's `notes.md`; put routine verification in the PR description. Structural qualification does not prove that an agent will produce a good plan; independent review and realistic exercises supply separate evidence.
