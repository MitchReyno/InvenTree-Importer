# Change proposal

## Problem and intended outcome

The executor still supports two effects plan versions, `/4` and `/5`. Designation and `pnpm dev` deploy only `/5`. `/4` runs only where a test asks for it, yet every change to the executor, its plan or the InvenTree mock has to keep both versions right ([#1756](https://github.com/MitchReyno/InvenTree-Importer/issues/1756)).

The outcome is one effects plan version. Nothing an operator sees changes. A contributor reads one manifest, one decoder path and one mock behaviour, and the tests that ran on `/4` prove the same rules on the version the app runs.

## Change identity and linked items

- Canonical change name: `remove-effects-plan-4`.
- Related changes: `bi-011-remove-unused-legacy-code` (archived) removed `/1` to `/3` the same way. `bi-005-purchase-order-support` is active and holds deltas on five requirements this change also edits (see design's risks).
- Related issues: #1756 is fixed by PR-B. #1220, the mock's two stores for one record, is easier once the mock has one InvenTree behaviour, and isn't part of this change.

## Current behavior and evidence

On `main` at `022a248d`:

- `intake-server/src/operations/designate.service.ts` and `src/dev/` name only `owned-fake-effects/5` and `inventree-effects/2`.
- `/4` is reached through `manualFixture({ fourth: true })`, the effects and executor fixtures, and literals in unit tests.
- Migration `0092` admits all four capabilities. Migration `0130` removed the deployments of `/1` to `/3`.
- With the executor and effects fixtures pointed at `/5` and nothing else changed, 68 of 70 cases in nine integration files passed. The two that failed needed templates the `/5` mock asks for.
- The maintainer confirmed on 2027-01-01 that no database is designated on `inventree-effects/1`.

## Scope and non-goals

In scope:

- Remove `/4`'s version, build, capabilities, manifests and every branch on the plan's version from `intake-server`, `contracts` and `frontend`.
- A migration that deletes `owned-fake-effects/4` deployments and stops admitting both `/4` capabilities.
- Move the tests that ran on `/4` to `/5`. Remove only the cases whose claim was the boundary between the two.
- Remove the mock's `inventree-1.5.0` behaviour, once no test needs it.

Non-goals:

- No change to a `/5` plan's or manifest's bytes. Retained approvals seal them.
- No renumbering of `/5`, its capabilities or its build.
- No reader for a retained `/4` plan, as [AGENTS.md](../../../AGENTS.md#database-contents) directs until real batches exist.
- The recordings of InvenTree 1.5.0 stay where a `/5` rule or its mock cites them.
- The mock's duplicate record stores (#1220, #1357).

Rows that must be removed first: any `owned-fake-effects/4` deployment an approval or a prepare command still names. Only a test ever made one, so no development database should hold any. The migration refuses, and changes nothing, if one does.

## Reuse and dependency assessment

External research doesn't apply: the change only deletes code. The migration follows `0130_drop_earlier_plans.sql`, and its test follows `earlier-plans-migration.integration.test.ts`.

The alternative is to keep `/4` as a second version so a later `/6` finds the version switch in place. Rejected: BI-011 already showed that an unused version costs more to keep right than a switch costs to add back.

## Capabilities

### New capabilities

None.

### Modified capabilities

`apply-execution`, `approval-preparation`, `changes-commit` and `inventory-target-protection`. The deltas drop the version each rule named. Rules that held only under one version now hold for every plan. Scenario names stay as they are, because the archive step refuses to drop one.

## Impact and dependencies

- `contracts`: a run's and a preparation's `capability` lose two values, so the client level rises to 25.
- Database: migration `0133_drop_fourth_effects_plan.sql`.
- Open PRs that touch the same files: #1721 (purchase orders) and #1827 (effect lines). Whichever merges second resolves the conflicts.

## Open decisions and assumptions

None.
