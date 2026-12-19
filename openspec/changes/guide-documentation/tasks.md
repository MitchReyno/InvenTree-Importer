# Implementation and delivery tasks

## Plan context

`guide-documentation` covers
[BI-074](../../../docs/PLANNED_FUNCTIONALITY.md#bi-074--keep-documentation-focused) and superseded
[BI-012](../../../docs/PLANNED_FUNCTIONALITY.md#bi-012--improve-markdown-readability). Follow the
[proposal](proposal.md), [design](design.md) and [audit](README.md). Reuse Remark, Git and the
OpenSpec CLI. Internal tooling and editorial changes use `skip_specs: true`.

## Completion and commit ordering

Follow [apply](../../schemas/bench-intake/guides/apply.md#completion-and-commit-ordering). Check
verified actions and stage this file in the same commit as the work. Keep publication, review, CI
and merge outcomes pending until observed. Maintain the canonical name in all branches and subjects.

## Task map and dependencies

| Task | Type         | Outcome                                         | Needs                    |
| ---- | ------------ | ----------------------------------------------- | ------------------------ |
| 1    | Guidance     | Ownership and reading routes                    | None                     |
| 2    | Tooling      | Measure and prevent regressions                 | 1                        |
| 3    | Migration    | OpenSpec owns planning                          | 2                        |
| 4    | Editing      | Shorter required guides                         | 3                        |
| 5    | Verification | Remaining documents reconciled and gates active | 4                        |
| 6    | Archive      | Close the change                                | All prior bundles merged |

## PR delivery map

All target `main` in order. Each row owns every action of its tasks. Each requires the checks below,
independent review of the exact head, selected green CI and an authorised merge decision. Hold when
needed.

| PR | Tasks and rationale                                          | Branch and subject                                                                                     | Gate                                               |
| -- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| A  | 1–2 couple policy to measurable behaviour                    | `feat/guide-documentation-checks` · `feat(guide-documentation): check document scope and reading cost` | Baseline, fixture and CI selection checks          |
| B  | 3 switches all planning readers and writers together after A | `refactor/guide-documentation-planning` · `refactor(guide-documentation): retire the manual register`  | Complete mapping and lifecycle rehearsal           |
| C  | 4 shortens common routes against stable policy after B       | `docs/guide-documentation-guides` · `docs(guide-documentation): shorten required reading`              | Equivalent reader journeys and preserved rules     |
| D  | 5 completes the wider pass before enforcement after C        | `chore/guide-documentation-enforce` · `chore(guide-documentation): enforce documentation policy`       | Full scan and adverse fixtures                     |
| Z  | 6 closes only after A–D merge                                | `docs/guide-documentation-archive` · `docs(guide-documentation): sync specs and archive`               | Strict validation, overlap and completed task file |

## 1. Define the editing decision and required routes

PR-A. Editorial work uses source comparisons and reader walkthroughs. A shorter guide must preserve
every applicable constraint.

- [x] 1.1 Capture the pre-change routes and triggered instructions from the original tree, including
  package READMEs and test guides. Compare the audit estimates with parsed counts.
- [x] 1.2 Write DOCUMENTATION.md with the ownership matrix, visible scope example, exclusions and
  when to leave accurate guidance unchanged. Align agent, shared and application rules without
  copying procedures.
  - [x] 1.2.1 Define when a module README earns its place, ancestor reading for authors and
    reviewers, and which rationale or operational history to preserve. Demonstrate a useful test
    fixture guide and a simple directory that needs none.
  - [x] 1.2.2 Add the source hierarchy, conflict handling, editing questions, deletion and
    consolidation rules, example and diagram guidance and safeguard review. Test the advice
    against conflicting spec and implementation evidence.
  - [x] 1.2.3 Replace the one-line rule in shared guidelines and update the root README. Demonstrate
    readable prose and nested steps in raw and rendered views. Keep author wrapping distinct
    from hook behaviour.
- [x] 1.3 Add concise prompts to OpenSpec planning, apply, review and archive guidance. Declare
  required edges and optional triggers. Verify that a cosmetic edit needs no architecture
  narration and an ownership change updates its callers.
- [x] 1.4 Check links, rendered scope and instruction consistency. Run `pnpm lint:markdown` and
  `openspec schema validate bench-intake --json`.

## 2. Detect growth and broken navigation

PR-A after 1. Exercise the [checker design](design.md#one-checker-for-local-work-impact-and-ci) on
disposable snapshots. Avoid accidental reads of working files during staged checks.

- [x] 2.1 Prove Remark collection and cross-file anchors on the pinned toolchain. Check candidate
  licence, advisories and lockfile cost before adoption. Capture the original baseline in the
  PR.
- [x] 2.2 RED — add adjacent unit tests and `tooling/tests/docs-check.test.mjs` fixtures.
  Demonstrate missing diagnostics for empty scope labels, oversized additions, growth after
  shrinkage, renamed files, broken inbound anchors, changed images and invalid exceptions.
  - [x] 2.2.1 RED — exercise missing intermediate READMEs, unrelated siblings, shared ancestors,
    changed parents, colocated tests and moved modules. Show that the existing route count
    misses nested guidance.
  - [x] 2.2.2 RED — exercise the 1,500-word boundary, boilerplate, parent duplication and historical
    prose. Include legitimate upgrade advice, quoted examples, code and archived records to test
    warning severity and exclusions.
  - [x] 2.2.3 RED — exercise report ordering, missing history, policy changes and a removed guide
    with surviving callers. Verify that clear prose over 300 characters on one line produces
    no diagnostic or failure solely because of its length.
- [x] 2.3 GREEN — implement classification, budgets, scope, local links, route traversal, warnings
  and staged comparisons. Cover cycles, duplicate links, escaped paths, repeated headings, code
  samples, optional splits, unclassified guides and missing bases.
  - [x] 2.3.1 GREEN — calculate path totals, detect likely stranded guides and implement advisory
    module and history checks. Assert that absent optional files and advisory findings alone
    leave the exit status successful.
  - [x] 2.3.2 GREEN — share diagnostics with `pnpm docs:report`. Compare two local revisions,
    confirm counts agree with the checker, and verify that the report writes nothing.
  - [x] 2.3.3 Extend the formatting fixture to prove the hook preserves wrapped paragraphs, nested
    tasks, code, links and intentional hard breaks across two passes. Retain the unwrapped
    probe. Run `pnpm test:formatting` and compare OpenSpec task discovery before and after
    reflow.
- [x] 2.4 Integrate impact reporting, CI revision selection and path filters. Prove staged and
  unstaged changes differ, existing violations can shrink and new violations fail. Test push,
  PR, checker-only edits and deleted link targets.
  - [x] 2.4.1 In a divergent Git fixture, reduce a guide on the target from 5,000 to 4,000 words against a 3,000-word budget.
    Merge a stale branch adding 100 words elsewhere in the guide. Prove the 4,100-word result fails against the target parent, an unchanged guide passes and missing history fails clearly.
- [x] 2.5 Refactor shared parsing and run
  `node --test tooling/tests/docs-check.test.mjs tooling/tests/impact-analysis.test.cjs`,
  adjacent tests, `python3 -m unittest discover -s .github/scripts -p test_ci_paths.py`,
  `pnpm lint:backend`, `pnpm lint:tooling`, `pnpm test:obligations` and `pnpm docs:check`.
  Verify expected warnings with full-corpus timing.

## 3. Retire the register without losing planned work

PR-B after A. Apply [OpenSpec ownership](design.md#openspec-owns-planned-work) in one cutover.
Preserve all historical identities and explicit acceptance evidence.

- [ ] 3.1 Inventory the current base including all register rows, history-only IDs, active and
  archived changes, pending tasks, known-issue links, workflow consumers and planned-code
  markers. Detect additions since the audit.
- [ ] 3.2 RED — add adjacent unit tests and `tooling/tests/openspec-backlog.test.mjs`. Demonstrate
  loss of brief-only ideas, ambiguous IDs, missing prerequisites, cycles and false completion
  from checked tasks. Cover unregistered work, multiple IDs, archived lookups, blocked decisions
  and both cancellations.
  - [ ] 3.2.1 Start a branch before retirement. Show that a clean merge can add a row or edit a status after cutover.
    Cover a history-only ID, a removed notice, a renamed snapshot and a previously green check on an older target.
- [ ] 3.3 GREEN — implement change-local metadata validation, deterministic read-only summary and
  lookup. Dry-run the mapping in a disposable tree. Preserve descriptions unique to the index in
  the active owner. Verify every row and unregistered change, including evidence and unknown
  values. Stop on conflicts.
- [ ] 3.4 Replace index instructions across OpenSpec config, schema, templates, guides, mirrored
  capture skills, AGENTS, active plans including this one, and live references. Preserve task
  and BI markers and test change-name support in the unused-code check. Keep known issues
  independent.
- [ ] 3.5 Reconcile the latest base again. Freeze historical lookup at the old path, preserve
  anchors and redirect BI-012 to this change. Retire only the verified empty placeholder and
  retain BI-007's historical cancellation. Verify a new brief, proposal, review, cancellation
  and archive in disposable projects without index writes or new IDs.
  - [ ] 3.5.1 Verify the initial transition, then enforce the original cutover pair on every merge candidate and main push. Check open register writers and require refreshed checks after cutover.
    Verify a concurrent pre-cutover addition is reconciled and a post-cutover write fails. Transfer valid changes to their owners and prove the restored snapshot passes without reviving cancelled work.
  - [ ] 3.5.2 Test sequences against the same fixed reference. Vary stale edits, damaged main pushes, notice or marker removal, replacement markers, unrelated commits, and repairs.
    Reject inherited damage and partial repairs. Accept exact restoration and subsequent clean changes. Confirm incomplete history or an invalid initial transition cannot silently establish a baseline.
- [ ] 3.6 Run `pnpm openspec:backlog`, `openspec list --json`,
  `openspec schema validate bench-intake --json`, `pnpm test:openspec`,
  `node --test tooling/tests/openspec-backlog.test.mjs tooling/tests/unused-code.test.mjs`,
  adjacent tests, `pnpm workflow-sync`, `pnpm test:known-issues`, `pnpm lint:unused` and
  `pnpm docs:check`. Compare both skill directories byte for byte and check CI selection tests.

## 4. Shorten required reading

PR-C after B. Verify meaning manually against source and owning specs. Prose edits use rendered
comparisons in place of application test changes.

- [ ] 4.1 Consolidate AGENTS, root and package guides. Keep mandatory triggers, testing
  restrictions, data protections and pre-commit obligations. Link to detailed procedures.
- [ ] 4.2 Shorten frontend, intake and agent architecture. Separate VM operations, diagnostics and
  feature details. Preserve freshness, credentials, state ownership and external-effect
  constraints.
- [ ] 4.3 Separate testing policy from coverage internals and prior experiments. Extract backend CLI
  reference material. Add tailored scope statements and repair active links in the same moves.
  - [ ] 4.3.1 Move durable local knowledge into appropriate source and test READMEs. Reconcile
    overlapping subsystem architecture files and repair links. Walk a nested source edit and
    fixture review, verifying ancestor discovery, rereads after changes, sibling selection and
    total reading cost.
  - [ ] 4.3.2 Replace drift-prone inventories with direct lookups. Consolidate fragmented pages,
    remove obsolete diagrams and steps, and trace every affected high-stakes instruction through
    the resulting reader journey.
- [ ] 4.4 Run `pnpm lint:markdown` and `pnpm docs:check`. Walk all four design examples, compare
  required words on equivalent routes against the original baseline and demonstrate a reduction
  for every application. Check all changed anchors and policy readers.

## 5. Reconcile remaining guidance and enforce

PR-D after C. Complete the inherited readability work before removing transitional allowances.

- [ ] 5.1 Review remaining authored Markdown by class, including deployment, development, agent
  sessions, contributor guides and OpenSpec artifacts. Resolve misplaced prose and heading
  structure while preserving requirements, implementation records and historical references.
  Coordinate concurrent edits and record justification for protected exclusions.
  - [ ] 5.1.1 Remove obsolete chronology across maintained guides, including module READMEs. Review
    warnings against current owners. Verify that enduring rationale, migration and recovery
    instructions, active issue links and legal obligations survive.
  - [ ] 5.1.2 Wrap prose only where readability improves. Compare rendered output, anchors and
    machine readers. Check Mermaid diagrams against current flows and verify portable examples
    with offline fixtures or record the manual verification limit.
- [ ] 5.2 Reconcile every maintained scope statement and optional navigation route. Run
  `pnpm docs:report` against the original baseline. Review growth, size exceptions and warnings.
  Verify excluded generated files, archives and evidence remain unchanged.
- [ ] 5.3 RED — prove the transition still admits an old missing statement or active broken link in
  fixtures. GREEN — enforce full coverage, retain the size ratchet and demonstrate ordinary
  unrelated changes pass.
- [ ] 5.4 Run the task 2 checks, `pnpm lint:markdown`, `pnpm workflow-sync`,
  `openspec validate --all --strict` and `pnpm test`. Verify CI failure messages, final reading
  totals and representative rendered pages. Review any overlapping spec edits before delivery.

## 6. Sync specs and archive

PR-Z after every other bundle merges. Follow the
[archive guide](../../schemas/bench-intake/guides/archive.md).

- [ ] 6.1 Reconcile every preceding box with actual delivery. Resolve open items, check known-issue
  coverage and run `openspec validate guide-documentation --strict`.
- [ ] 6.2 Run `pnpm openspec:overlap --change guide-documentation` and verify there are no deltas to
  sync.
- [ ] 6.3 Record final open items in notes.md, archive, reconcile active pointers and verify
  historical lookup without updating the retired register. Check the archive PR head has no
  unchecked tasks.

After PR-Z merges, follow
[post-merge checkout cleanup](../../schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup)
and report any unsafe or ambiguous checkout.

## Delivery evidence and lifecycle follow-up

For each bundle update affected docs, record departures and review decisions in notes.md and attach
evidence to the PR. Verify impact and adversarial checks before review. Record review, CI and merge
state only after observed. Respect holds and keep acceptance distinct from archive status.
