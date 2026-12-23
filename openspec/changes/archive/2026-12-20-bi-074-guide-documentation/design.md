# Design assessment

## Context and grounding

The [audit](README.md) identifies two sources of repeated maintenance. Guides accumulate
implementation detail and the register repeats information about OpenSpec changes. The
[proposal](proposal.md) addresses both. Complexity lies in preserving meaning, historical links and
workflow behaviour across a staged migration.

## Goals and constraints

A contributor can find the applicable rule without reading every specialist guide. A reviewer can
see which reading obligations changed. An idea can become a proposal and later an archived change
without anyone copying it into a second list.

## Decisions and alternatives

### A document answers one reader's question

Put the following ownership rules in a short root `DOCUMENTATION.md`. Require it when editing or
reviewing documentation. Each maintained guide starts after its H1 with three visible bold labels,
Purpose, Include and Exclude, each with specific prose. Aim for 40–80 words total. Link to the owner
of excluded topics when useful. For example, a testing guide explains where a regression goes and
sends CI maintainers to coverage tooling.

| Owner                     | Keep                                                                                            | Send elsewhere                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Agent instructions        | Required reads, prohibitions, workflow triggers                                                 | Detailed procedures to owning guides                   |
| README                    | Orientation, setup, common actions                                                              | Exhaustive commands to references                      |
| Architecture              | Boundaries, rationale, state, invariants                                                        | UI details to feature specs, routine mechanics to code |
| Coding and testing guides | Durable rules, test choice and commands                                                         | Tool internals to specialist guides                    |
| Focused reference         | One subject and when it applies                                                                 | Unrelated subjects to their owners                     |
| OpenSpec                  | Observable requirements in specs, rationale in design, departures and review decisions in notes | Routine evidence to the PR                             |

Replace blanket update instructions across applications. During planning identify stale guidance and
its owner. During implementation correct it in place and remove superseded prose. If everything
remains accurate and no durable fact needs recording, leave docs alone. Review for scope, omissions,
duplication and accessible navigation. Reconcile again before archive. Keep review and state-table
obligations intact. Give long active notes a concise current summary where useful.

### Resolve conflicting information

Use the current main specs for required behaviour, source and tests for implementation evidence,
architecture and module guides for rationale, coding guidelines for conventions and operational
guides for procedures. Active changes describe plans. GitHub issues track outstanding defects.

If sources disagree, reproduce or trace the difference and check the applicable revision. Correct
stale guidance. Record a confirmed implementation gap through the known-issue process if it remains
open. Resolve uncertain intent with the owner before changing requirements. Never turn an observed
deviation into permission to perform an external action.

### Make prose easy to scan and edit

Lead with the action or answer. Put prerequisites and warnings before the step they govern. Use
familiar terms consistently, descriptive headings and short paragraphs with one point each. Cut
introductions that repeat the heading. Use numbered steps for sequences, bullets for parallel
choices and compact tables for comparisons.

Replace the single-line instruction in CODE_GUIDELINES.md and reconcile the root README.
Aim for fewer than 300 characters per source line in ordinary prose when it helps readability.
Keep a longer line whenever it reads better or preserves meaning, structure or a useful example.
Never cut a qualification, split a coherent thought awkwardly or churn clear text to meet the target.
Line length alone warrants no warning, failed check, review finding or exception request.

Prefer natural breaks between sentences or clauses. Use Markdown soft breaks and align list
continuations. Preserve syntax, links, tables, code, intentional hard breaks, semantic whitespace
and machine-read lines. Leave generated content, archives and exact-match spec blocks alone.

Keep Remark as the Markdown formatter. Authors wrap prose. The hook must preserve intentional soft
wraps without automatically reflowing untouched paragraphs. Check the rendered structure and parser
consumers before moving text. Avoid a repository-wide formatting diff.

### Keep guidance useful as code changes

- Link to the live schema, CLI help, manifests, source or generated reference for discoverable
  fields, defaults, versions, commands, endpoints, file lists and test counts. Explain how to obtain
  the answer and what decisions depend on it.
- On removal, replacement or rename, use impact analysis to find readers. Repair inbound references
  and delete obsolete sections, diagrams, workarounds and whole guides when appropriate. Combine
  thin or overlapping pages. Prefer a direct link to the owning rule over a sequence of index pages.
- Use one focused Mermaid diagram for a complex lifecycle, interaction, ownership boundary or
  recovery path when it clarifies the decision. Keep it with its owner, describe the key takeaway,
  and update it with behaviour. Prefer a sentence for simple relationships.
- Keep commands current and portable. Check example configuration and API payloads against current
  schemas. Label pseudocode. Use synthetic inputs and dedicated offline fixtures for runnable
  examples where practical. Never execute arbitrary Markdown, require credentials or contact live
  systems.
- During editing and review ask who needs this, what it enables, where it belongs, whether a better
  source exists, what repeats, what can go and what will still matter later. No written
  questionnaire.

Before cutting, locate each authority boundary, irreversible precondition, credential constraint,
data ownership rule, consistency invariant, retry or idempotency guarantee, recovery step and
applicable limitation. Trace each to its resulting owner and check that a reader encounters it
before acting. Reject a shorter route that obscures a safeguard.

### Put module knowledge beside the code

Consider a README at any level of a source or test tree, including shared packages and colocated
tests. Choose the narrowest common directory for guidance shared by several files. Move existing
specialist material first. A simple grouping, a file inventory, repeated parent rules or a fact
clear from one short code comment needs no README. Prefer one local guide. Keep a subsystem
ARCHITECTURE.md alongside it only when the two answer distinct questions and link to each other.

After the scope statement, use only relevant sections. Explain responsibilities, design choices,
invariants, ordering or concurrency constraints, interactions and local verification. Test guides
own fixture assumptions, simulation limits and specialised techniques. Shared test policy stays in
TESTING.md. Aim for 300–1,000 words without a minimum. Review above 1,500 words instead of applying
the general README size gate to module guides. Scope and link checks still apply.

Before editing or reviewing code, read each existing README from its application or package root
down to the containing directory. Take the union for multiple paths. Read each once per session and
reread changed guides. Include sibling guidance only when the work affects that responsibility. For
a session worker, this picks up agent and session guidance without loading every provider. On moves,
check both paths and move, merge or retire guidance with its responsibility.

### Describe the current system

For maintained guides outside OpenSpec, keep a fact about the past only when it changes what someone
must decide or do today. Explain why a constraint holds. For example, “Recovery must establish that
the previous worker cannot execute before taking ownership” preserves the rule without recounting
the incidents that led to it.

Keep supported migration and compatibility requirements, deployment recovery steps, active
workarounds linked to open issues and required attribution or legal notices. Remove superseded
approaches, completed tasks, resolved defect stories, PR chronology and old verification results.
Leave alternatives in OpenSpec designs, implementation surprises and review decisions in change
notes, routine evidence on PRs and superseded implementations in archives or Git. Main specs still
describe required behaviour. Do not create retrospective logs or rewrite preserved records.

### Count what a reader actually needs

Use an explicit policy file under `tooling/docs/` to classify tracked Markdown by path and declare
starting guides per work area. Represent required edges with visible labelled Markdown lists under a
consistent “Required reading” heading, grouped by trigger (always, application, tests,
documentation). Automatically include the ancestor READMEs for each source and test path as required
edges. Treat these guides as reachable by location. Report cumulative words per distinct path and
the largest totals per area, deduplicating shared guides. Recompute descendant costs when an
ancestor changes. Use ordinary links with descriptive triggers for specialist lookups. Validate
start paths and edges. Traverse applicable edges once per file, including cycles, and report code,
code-with-tests and documentation routes separately. Include shared packages and their applicable
guidance. Compare the initial routes against the existing prose instructions manually before
replacing them. Review changes to triggers against actual instructions so relabelling a required
guide cannot hide an obligation.

Use the [initial budgets](README.md#preventing-recurrence) and calibration targets from the audit.
Count visible whitespace-separated words in headings, paragraphs, tables, lists and inline code
once, excluding destinations, frontmatter and fenced examples. Recognise reference links and
repeated headings. Report example size separately. Scope and budget checks cover maintained guides
including specialist READMEs. Explicitly classify specs, change records, skills, templates,
generated, historical and third-party material separately. Keep active links in scope even where
size rules do not apply. Flag unclassified files for review.

### One checker for local work, impact and CI

`pnpm docs:check` compares the working tree against HEAD by default. Impact reporting compares the
Git index against HEAD and describes affected readers. For PRs, CI compares the tested merge tree with its first parent, the target tip included in that merge.
Follow the [comparison commit rule](../../../../TESTING.md#what-a-change-ships). The feature branch’s fork point can conceal changes already made on the target.
For pushes compare with the pre-push tip. Fetch the required history explicitly. Use a documented empty baseline only for a
genuine initial commit. Missing comparison data fails with a remedy. Read Git objects as data and
never execute base-revision code. Limit traversal to tracked repository content plus explicitly
selected local additions. Never follow paths outside the checkout, fetch remote URLs or read
secrets.

Reuse Remark as assessed in the proposal. Prove link handling on an isolated snapshot before
adoption. If the plugin cannot handle both snapshots, use the same parsed trees with a tested
GitHub-compatible slug library after dependency review. Resolve relative files, directories, images,
encoded fragments, explicit anchors and same-page links. Check unchanged inbound links when
destinations change. Run the full active link scan on deletions and renames even for non-Markdown
targets.

- Fail on malformed policy, missing required targets, broken active local links or missing scope
  fields after rollout. For classes with hard budgets, fail new over-budget files and any increase
  above budget for existing files, comparing with the actual base so reductions stick. A rename
  cannot reset an allowance. A split creates new files.
- Allow only reviewed, path-specific size exceptions with a maximum, reason and review trigger.
  Display changes to exemptions, budgets and required edges prominently. Reject stale paths and
  wildcard waivers. Existing excess can shrink without a waiver.
- Warn initially at 150 prose words per paragraph, 1,000 per section, repeated normalised paragraphs
  of at least 80 words across guides, unreachable new guides and any route growth. Show path, line,
  reason, before/after and remediation. Keep editorial judgments with reviewers. Warn on unexpected
  changes to excluded classes.
- Warn on module guides over 1,500 words, empty or template-only bodies, substantial parent/child
  repetition and possible orphaned guides after moves. Check for directory renames or loss of the
  last code file. Reviewers decide whether a guide should move or remain with other files. Never
  flag a directory merely for lacking a README.
- In maintained prose outside OpenSpec, flag likely chronology for review. Signals include
  “previously”, “originally”, “was introduced”, “as of”, completed PR or task references, archived
  change explanations and headings about past phases or verification exercises. Ignore code
  examples, quoted samples, historical snapshots and excluded material. Match visible prose and
  relevant link targets. A match alone never fails CI or triggers automatic deletion.
- Wire the check into the Markdown job and path selection including checker, policy, parser
  configuration and link-target changes. Keep normal Markdown lint. Report size and route changes in
  impact output without changing its acknowledgement semantics.

### Report documentation health on demand

Build `pnpm docs:report` from the same read-only analysis as `docs:check`. Show largest maintained
guides, required totals by area, costliest directory paths, duplicate text, orphan candidates,
historical wording, broken links and budget exceptions. Rank results with paths and
locations. Offer revision comparisons for growth over time using the same counting rules and
explicitly identify missing history or changed policy. Use local Git data without a committed
report, database or network call. Findings are informational in report mode. Invalid input or
incomplete analysis returns an error.

### OpenSpec owns planned work

Use the canonical change directory name for new work. Adapt the existing mirrored capture skill to
search active and archived changes by meaning, then reuse or scaffold a change with a short README.
A brief carries the intent until a proposal takes over. Keep a short pointer afterwards. Never
require full planning for an idea. No new BI IDs or central status updates after cutover.

Keep optional planning fields in a change-local `planning.json` when needed, independent of
CLI-owned schema metadata. Avoid editing archived changes. A read-only `pnpm openspec:backlog` joins
these fields with CLI task counts and actual artifact presence, ordered by priority then name. Show
title, path, dependencies, blockers, estimates and progress. Include changes without metadata as
unassessed. Allow lookup by old ID or name and an explicit history view. Derive titles from the
brief or proposal, falling back to the name. Do not infer delivery from task counts.

| Field                       | Meaning and writer                                       | Cleared or changed by                                          | Reader and invariant                                                     |
| --------------------------- | -------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| legacyIds                   | Migration records existing identities                    | Only a verified mapping correction                             | Lookup preserves all old IDs without reassignment                        |
| type, priority, size        | Migration or explicit planning decision                  | Reassessment or removal to unknown                             | Summary preserves unknown values                                         |
| prerequisites               | Owner records change names and external conditions       | Owner revises when dependencies change                         | Validate known names and cycles, distinguish unresolved external work    |
| decision, blocker, evidence | Owner records acceptance, hold, review or delivery facts | Explicit transition removes stale blocker and retains evidence | Blocked requires a reason, delivered requires merged acceptance evidence |
| replacement                 | Cancellation records a successor when present            | Corrected only with provenance                                 | Lookup follows a valid acyclic relationship                              |

Keep the old register path as a frozen historical snapshot with a retirement notice and usage link.
Preserve original headings, IDs, historical descriptions, evidence and anchors. Remove all live
write instructions from the workflow. Use the snapshot only for historical lookup of pre-cutover
records, never to compute current status. Point active references directly to change owners. Keep a
stable permalink to the pre-cutover revision for old relative links that later move. No new snapshot
rows. For BI-007 preserve the cancellation without creating work. For BI-012 preserve the redirect
and remove the superseded empty scaffold from active discovery after confirming it remains empty. Do
not run the delivery archive process on a cancelled brief.

Use one invariant after retirement. Every candidate tree must contain the exact regular file frozen at cutover.
Budget comparisons use a moving target parent. Historical integrity uses a fixed reference.

PR-B introduces a dedicated retirement marker and snapshot in the same commit. On the first transition, verify the mapping against the current target and require the snapshot to equal that parent’s register plus the prescribed retirement notice and historical link.
Verify the result again on main. Bind the freeze to that first verified transition in the integration branch’s first-parent history.
Fetch complete history and locate the original marker introduction from the trusted target lineage, including pushes through the tested main tip.
Never select a new baseline from a later edit, a feature branch or the current presence of the notice.
If history is incomplete or the first transition cannot be verified, stop and reconcile against the reviewed cutover and its parent before proceeding.

For every subsequent PR merge tree and main push, compare the register and marker paths, file types and bytes directly with that original pair.
Missing or altered content fails even when unchanged from a damaged parent. Restoring exactly the verified pair passes.
Keep historical reference repairs outside the frozen file. Reversing retirement requires an explicit reviewed workflow change after reconciling any new work.

At cutover, identify open branches touching the register. Require a fresh check against the post-cutover target before merging them, even if earlier checks passed.
If the target advances, refresh the merge result and rerun the check. Transfer still-valid intent and evidence into the owning change, restore the verified cutover pair and recheck.
Resolve uncertain or history-only IDs with the owner before creating work. A push-time failure requires restoring the verified pair and reconciling any missing facts.

Update config, schema, templates, phase guides, skills, live references and pending task
instructions together. Accept `@planned change-name reason` against known changes while preserving
existing BI and task references. Keep known issues separate. Test existing registered, unregistered,
multi-item and cancelled cases. No central service or second mutable index.

## State, authority and failure behavior

Git owns policy and planning facts. The checker and summary are read-only. Invalid records,
ambiguous IDs, missing owners and contradictory evidence block cutover with actionable diagnostics.
Compare every source row against its destination at the final base revision, including concurrent
additions. Never overwrite an active plan's unrelated edits. No database, providers, runtime
permissions or inventory effects change.

## Verification strategy

Core flows touched — None. The registered application journeys do not consume contributor guidance
or planning metadata. Use isolated Git fixtures for revision comparisons, CLI discovery, redirects
and failures. Validate rendered Markdown and sample reader journeys for a frontend control, session
recovery, CLI import and test selection. Show that each reaches its owner and preserves safeguards.
Compare route totals on equivalent inputs, explain departures from targets and require a reduction
in each original application route.

## Migration, rollout and recovery

Introduce rules and reporting first. Migrate planning in one independently reversible change,
dry-running on a disposable copy and reconciling every ID before switching writers. Then clean
required guides, reconcile specialist material and enforce. During transition block new violations
and regressions only, inventory existing gaps and clear them before full enforcement. Revert checker
configuration independently if it blocks valid work. If migration must be reversed, reconcile
post-cutover edits into the restored workflow first. Never operate two writers.

## Risks and open decisions

A size check cannot prove accuracy. Review source constraints and high-stakes guidance before and
after moves. Preserve inbound anchors or update active callers atomically. Do not rewrite archived
review logs or change normative behaviour for readability. Coordinate with owners of active changes
and recheck overlap before editing OpenSpec prose. Confirm any policy exceptions during calibration.
No outstanding scope decision.
