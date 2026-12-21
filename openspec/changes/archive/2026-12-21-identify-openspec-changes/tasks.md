# Implementation and delivery tasks

## Plan context

Follow the [proposal](proposal.md) and [design](design.md). This is repository tooling with no application capability delta. Leave unnumbered changes unnumbered. Preserve existing BI numbers and use a minimum of three digits.

## Completion and commit ordering

Follow the [apply guide](../../../schemas/bench-intake/guides/apply.md#completion-and-commit-ordering). Verify each action before checking it. Commit the task update with its implementation. Record decisions in notes and evidence on the PR.

## Task map and dependencies

Tasks 1 and 2 can proceed independently in A. Repair R follows A. Task 3 requires the repaired verifier on main. Task 4 follows the cutover merge.

## PR delivery map

Target `main` in order. Each row covers all checklist work of the named tasks and includes documentation and verification. Use a draft, independent exact-head review, green selected CI and explicit merge approval for each PR.

| PR | Tasks and boundary                                                                    | Branch                                       | Subject                                                                      |
| -- | ------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------- |
| A  | 1–2. Land the workflow and testable tools without switching current readers.          | `feat/identify-openspec-changes-tooling`     | `feat(identify-openspec-changes): prepare allocation and metadata migration` |
| R  | Repair #1125 before the cutover.                                                      | `fix/identify-openspec-changes-verifier`     | `fix(identify-openspec-changes): verify live merge refs from trusted CI`     |
| B  | 3. Verify the workflow, migrate all numbered paths and replace readers in one switch. | `refactor/identify-openspec-changes-cutover` | `refactor(identify-openspec-changes): move BI planning into OpenSpec`        |
| Z  | 4. Close only after A and B merge.                                                    | `docs/identify-openspec-changes-archive`     | `docs(identify-openspec-changes): sync specs and archive`                    |

## 1. Allocate an optional ID

PR A. Prove the creation and recovery rules in isolated worktrees before enabling dispatch.

- [x] 1.1 RED — exercise a shared local maximum in two independent checkouts, then require distinct workflow-backed IDs. Show that an uppercase CLI name fails and that plain native creation still works without network or assessment.
- [x] 1.2 GREEN — add the stable manual workflow, disabled-until-configured client, explicit unnumbered mode, CLI scaffolding and non-overwriting publication. Keep the number out of the caller’s inputs. Verify secondary stores cannot allocate against this repository.
- [x] 1.3 Cover lost dispatch responses, concurrent attempts for one slug, explicit resume, reruns, cancelled and failed jobs, wrong repository, workflow, branch, request or definition, absent permissions, expiry and counter resets. Exercise gaps, 999 and 1000. Never silently allocate twice on retry.
- [x] 1.4 Refactor common validation and run `pnpm test:tooling`, `pnpm lint:tooling`, `pnpm test:obligations` and workflow syntax checks. Document what the simulated responses cannot prove.

## 2. Prepare the migration and reader

PR A. Use disposable copies. Keep the live register check and existing planning workflow intact.

- [x] 2.1 RED — use the current inventory and small fixtures. Show the reader needs the old register and cannot resolve YAML-only owners. Reproduce extension loss through a typed rewrite. Test both numbered and unnumbered paths, with and without prior metadata.
- [x] 2.2 GREEN — implement bounded YAML editing, field validation, backlog output and old-name, ID and canonical lookup. Classify each sidecar value. Test mixed notes, comments with punctuation or newlines, operative conditions, unknown extensions, invalid YAML, duplicate keys and comment preservation on repeated edits.
- [x] 2.3 Build a deterministic dry run that lists moves, field and comment destinations, affected links and unresolved records. Preserve cancellation, acceptance, historical evidence, redirects and prior ownership. Reject collisions, missing owners, false completion and edits since the input snapshot.
- [x] 2.4 Exercise native creation, list, status, instructions, validation and archive under the pinned CLI. Rehearse twice, including interrupted recovery. Compare a normalized inventory and every reference, including historical links the ordinary checker excludes.
- [x] 2.4a Install the read-only verifier in A. Load it from the trusted target parent on PRs and the before revision on pushes. Test the transition on fixtures and leave enforcement of new ownership dormant until B.
  Exercise a missing or altered verification workflow, a skipped job, a same-named result and a stale merge tree. Verify the independent main invocation and manual refresh.
  Test consecutive transfers through numbered and unnumbered successors, including lookup, completion, cancellation, missing links and competing successors.
- [x] 2.5 Run `node --test tooling/tests/openspec-backlog.test.mjs tooling/tests/openspec-overlap.test.mjs tooling/tests/unused-code.test.mjs`, `pnpm test:tooling`, `pnpm lint:tooling`, `pnpm docs:check` and `pnpm test:obligations`. Review the lockfile and new dependency.

## R. Repair trusted verification

- [x] R.1 Reproduce the missing merge SHA with the pinned API and test stale parents, wrong CI heads and ref changes.
- [x] R.2 Check the live Git ref before and after analysis, trigger on completion of PR CI and preserve manual refresh and push diagnostics. Test the trusted path against real Git objects without executing PR code.

## 3. Switch existing work and future creation

PR B. Refresh against main after A. Coordinate active branches with a short planning merge pause. Abort on unexplained differences.

- [x] 3.1 After R merges, refresh against main and confirm the trusted run on #1124. Verify the actual workflow ID and highest historical ID. With authorization, qualify concurrent dispatch, run-title correlation, successful rerun and recovery on the approved main workflow. Record consumed gaps. Block enabling allocation if live proof fails.
- [x] 3.2 RED — test the transition on a stale branch, missing or counterfeit proof, moves into archive, deleted then reused IDs, damaged parents, lost sidecars, register restoration and old path resurrection. Check merge-parent and push comparisons against full history.
- [x] 3.3 GREEN — migrate the refreshed inventory including the two cancellations, special BI-073 origin and three prior-owner chains. Preserve all existing IDs. Move only numbered paths. Compare structured values and notes before deleting sidecars. Preserve names of every unnumbered change, including this one.
- [x] 3.4 Rewrite references across archives, current work, instructions, specs, docs, scripts, tests, branch examples and planned-code annotations. Verify every moved target, fragment, redirect and historical citation. Publish the map and branch reconciliation instructions on the PR.
- [x] 3.5 Switch the backlog, allocation command and CI checks. Remove the frozen file, marker, retirement code, runtime Markdown parsing and obsolete special cases. Keep independent import verification. Check trusted-base ownership, new allocation proof and offline reads. Refuse stale writers. Revalidate historical introductions since the last reviewed checkpoint and refuse unavailable proof. Test checkpoint advancement and repair of a failed push.
- [x] 3.6 Update `docs/openspec.md`, project configuration, schema, templates, phase guides and both copies of affected skills, including planned functionality, propose and explore. Explain optional numbering, canonical names, YAML comments, changed output and recovery. Verify mirror parity.
  Replace the archive guide’s legacy ID transfer rule and document the trusted run check in the merge instructions. Qualify the check on B before merge.
- [x] 3.7 Re-run A’s checks plus `pnpm workflow-sync`, `pnpm test:openspec`, `pnpm lint:unused`, `pnpm lint:markdown`, `pnpm lint:backend`, `pnpm test`, `openspec schema validate bench-intake --json` and `python3 -m unittest discover -s .github/scripts -p 'test_*.py'`.
  Compare history and active lists before and after. Check BI-007, BI-012, BI-073 and BI-074, each prior owner and a new unnumbered brief. Rehearse restoration and run fresh CI if the target moves.

## 4. Sync specs and archive

PR Z. Follow the [archive guide](../../../schemas/bench-intake/guides/archive.md).

- [x] 4.1 Reconcile tasks with merged delivery, confirm issue coverage and check the new backlog against main. Run `openspec validate identify-openspec-changes --strict`.
- [x] 4.2 Run `pnpm openspec:overlap --change identify-openspec-changes` and confirm no outstanding deltas.
- [x] 4.3 Record final open items, archive without assigning this plan a BI number, repair active links and verify history, comment preservation and task completion.

After PR Z merges, follow [post-merge cleanup](../../../schemas/bench-intake/guides/archive.md#post-merge-checkout-cleanup). Report unsafe or ambiguous checkouts.

## Delivery evidence and lifecycle follow-up

Update the affected guides and record impact before each review. Attach evidence to the PR. Record review, approval, CI and merge outcomes only once observed. Follow the [delivery rules](../../../schemas/bench-intake/guides/apply.md#pr-delivery-review-and-decisions).
