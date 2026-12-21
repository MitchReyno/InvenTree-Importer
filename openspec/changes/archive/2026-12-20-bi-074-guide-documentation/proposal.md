# Keep documentation focused and easy to navigate

## Problem and intended outcome

A contributor changing a single frontend control is directed to an architecture guide of more than
31,000 words. Give readers a short route to the rules they need, make each guide explain what
belongs there and catch renewed growth during review.

## Change identity and linked items

- Canonical change name: `bi-074-guide-documentation`.
- [BI-074](.openspec.yaml) absorbs
  [BI-012](.openspec.yaml), including
  its wider readability pass. Preserve the replacement relationship through retirement.

## Current behavior and evidence

[AGENTS.md](../../../../AGENTS.md#project-map) requires application guides.
[Frontend guidance](../../../../frontend/CODE_GUIDELINES.md) asks for architecture or README updates on
behaviour changes. [Shared guidance](../../../../CODE_GUIDELINES.md#documentation-and-review) already
covers readable prose and PR evidence. Yet
[provider card styling](https://github.com/MitchReyno/InvenTree-Importer/blob/39eb84174/frontend/ARCHITECTURE.md#agent-settings-and-sessions) sits in
architecture and
[past experiments](https://github.com/MitchReyno/InvenTree-Importer/blob/39eb84174/intake-server/TESTING.md#t01-self-assessment-and-applied-improvements)
sit in testing policy. The existing Remark job checks syntax and style. Neither following every link
nor counting whitespace alone measures mandatory reading.

The [index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md) duplicates change descriptions and requires
manual status and archive updates. The CLI reports task progress, but a cancelled stub and a new
idea can both show zero tasks. [Unused-code checks](../../../../tooling/unused-code/check.mjs) also
recognise BI references.

[Shared source guidance](../../../../CODE_GUIDELINES.md#preserve-source-and-meaning) requires each
paragraph and list item on one line. The
[formatting test](../../../../tooling/tests/formatting.test.mjs) checks that the hook leaves long prose
alone. Contributors need readable source in terminals and diffs as well as readable rendered pages.

## Scope and non-goals

Make OpenSpec changes the sole home of planned work. Retire the manual register and new BI
allocation, preserve existing references and provide an on-demand view. Keep GitHub known issues
separate.

Encourage a README at any source or test directory level where a module needs local guidance. Agents
follow the applicable ancestor READMEs before editing or reviewing code. Measure that cumulative
reading so moving prose into subdirectories does not disguise growth.

Keep maintained guides focused on current behaviour and enduring rationale. Remove obsolete
chronology during cleanup, preserve history that still changes a reader’s action and warn reviewers
about likely historical narration.

Prefer clear prose and wrap where it helps the reader. Clarify which sources answer which questions and protect
critical instructions during cuts. Remove stale guidance, combine fragmented references and prefer
live sources for facts that change often. Keep examples verifiable and diagrams purposeful. Provide
an on-demand documentation health report.

Set document responsibilities, require visible scope statements, integrate decisions into agent and
reviewer workflows, add local and CI checks, then shorten guides and reconcile remaining authored
Markdown. Preserve meaning, active references, required safeguards and historical permalinks. Leave
generated output, preserved evidence, archived records, personal instructions and application
behaviour unchanged. Planning grants no implementation or release authority.

## Reuse and dependency assessment

Checked 2026-12-19 against the [manifest](../../../../package.json),
[lockfile](../../../../pnpm-lock.yaml) and [Markdown job](../../../../.github/workflows/lint.yml).

| Option                                                                               | Fit and cost                                                                                                                          | Proof still needed                                                                               |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Existing Remark CLI 12.0.1 with GFM 4.0.1, frontmatter 5.0.0 and a repository plugin | Reuse parsed trees. Local rules must interpret ownership, reading routes and Git comparisons. No production dependency.               | Test complete corpus collection and staged snapshots on pinned Node.                             |
| [remark-validate-links 13](https://github.com/remarkjs/remark-validate-links)        | MIT, ESM, Node 16+ support. CLI checks cross-file headings, standalone Node API has narrower coverage. Adds development dependencies. | Verify directory links, duplicate headings, path confinement and advisory status before pinning. |

Prefer the existing parser and local policy with the link plugin if fixtures pass. A separate
Markdown parser duplicates configuration. A bespoke heading algorithm risks divergent anchors.
Resolve plugin gaps before enabling enforcement.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true` covers contributor documentation and internal tooling only.

## Impact and dependencies

Affects repository readers, OpenSpec guidance, impact reporting and CI selection. Update the
planning schema and mirrored capture skill. No application runtime, database or deployment changes.
Use the existing Node and pnpm workspace.

## Open decisions and assumptions

Treat budgets as initial calibration values. Preserve medium priority from BI-012. Use the local summary of change files. Keep the historical snapshot read-only.
