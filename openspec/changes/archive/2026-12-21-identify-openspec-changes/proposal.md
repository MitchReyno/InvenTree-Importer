# Support optional BI identifiers in OpenSpec

## Problem and intended outcome

People should be able to ask for BI-074, find its plan and see its number in the directory name. Two agents starting independent work must be able to obtain different numbers without editing a central register. Reading a checkout must work offline.

## Change identity and linked items

`identify-openspec-changes` succeeds [bi-074-guide-documentation](../2026-12-20-bi-074-guide-documentation/README.md).
That change froze the register and stopped assigning numbers. This proposal replaces that decision. This proposal has no BI identifier and keeps its name throughout delivery.

## Current behavior and evidence

[Backlog tooling](../../../../tooling/openspec/backlog.cjs) combines directories, CLI progress, planning JSON, Markdown rows and special cases. [CI](../../../../.github/workflows/lint.yml) enforces the [frozen register check](https://github.com/MitchReyno/InvenTree-Importer/blob/467fbfaea/tooling/openspec/retirement.cjs).
Removing the file alone breaks historical lookup and CI. At `467fbfaea`, 104 change directories and two register-only cancellations yield 106 records, 74 with identifiers. Some IDs belong to follow-ups of archived implementations.

## Scope and non-goals

- Use `BI-099` in metadata and `bi-099-some-example-change` as the canonical CLI name. Prefix every numbered active and archived change, preserving archive dates. Leave unnumbered changes in place. Migrate repository references, including those in archives.
- Keep structured decisions under `x-planning` and human-only notes as comments in `.openspec.yaml`. Remove the register, marker, sidecars and their production readers. Keep the generated backlog, history and legacy lookup.
- Offer new IDs through a dedicated GitHub Actions workflow. Keep unnumbered creation available offline. Preserve existing numbers. Accept gaps, never recycle numbers and keep three-digit minimum padding. No four-digit migration, second tracker, application changes or edits to past Git commits.
- Keep historical evidence and exact external citations intact. Provide a path from old names to current owners.

## Reuse and dependency assessment

Checked 2026-12-21. Versions and dependencies come from [the workspace](../../../../package.json) and [lockfile](../../../../pnpm-lock.yaml).

| Option                                                    | Fit and costs                                                                                                                                            | Evidence and remaining checks                                                                                                                                                                                                            |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenSpec 1.16.0 plus the existing Node 24 backlog         | Reuse discovery, status and archive. Read extensions separately because the typed writer drops them.                                                     | Local scratch test with the project schema. Repeat on upgrades.                                                                                                                                                                          |
| Direct root dependency on the already locked `yaml` 2.9.1 | ISC, Node ≥14.6. Document edits preserve unrelated keys and comments better than converting through plain objects. Pin directly and review lock changes. | [Document API](https://eemeli.org/yaml/#documents), [security advisories](https://github.com/eemeli/yaml/security/advisories). Exercise limits and round trips before cutover.                                                           |
| GitHub Actions and `gh api`                               | Unique per-workflow counter without a mutable variable or extra service. Consumes runner time and needs network and Actions permissions.                 | [Run semantics](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#github-context), [dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event). Live qualification pending. |
| Repository variable or Git ledger                         | Variables need a serial writer and write credentials. Conditional Git pushes can coordinate writers but add a branch and retry protocol.                 | [Variable update](https://docs.github.com/en/rest/actions/variables#update-a-repository-variable) has no documented atomic increment. Neither option is needed when gaps are acceptable.                                                 |

Reuse GitHub’s counter and the existing CLI. Keep custom work to allocation, metadata validation, migration and lookup. A local maximum alone fails across worktrees. A separate tracker would duplicate ownership.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. This changes repository tooling and planning conventions only. Use `skip_specs: true`.

## Impact and dependencies

Affects contributors, CI, agent instructions, backlog consumers, local links, planned-code annotations and in-flight branches. No product data, provider calls or inventory operations. The allocator must land on the default branch before use.

## Open decisions and assumptions

Never assign IDs merely to complete the migration. Keep ID allocation optional for new work. Keep old names searchable. Fixed Git links preserve external historical access, but existing third-party bookmarks to moving paths may break.
