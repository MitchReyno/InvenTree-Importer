# Guide documentation — planning decisions and open items

## 2026-12-19T16:58+11:00 — Planning record for tasks 1–6

Mitch requested this record during planning so the investigation and the reasons behind the proposal survive a session change.
The timestamp records when the discussion was captured. Implementation has not started. Creating this file early is a deliberate exception to the usual notes timing.

The [README](README.md) gives the short version. The [proposal](proposal.md), [design](design.md) and [tasks](tasks.md) define the current plan.
The [six recommendations](#open-items-from-the-final-assessment) at the end include refinements that have not yet been adopted in those artifacts.

**Guiding principle.** Minimise what someone must absorb to work correctly. Make specialist knowledge easy to find when needed. Every addition has an ongoing reading and maintenance cost. A shorter guide that hides a critical constraint is a regression.

## How the scope evolved

1. Mitch asked which Markdown documents were overly detailed, starting at AGENTS.md and following references recursively. The largest avoidable cost was in routinely required architecture and testing guides.
2. He wanted agents to avoid recreating the problem. Put prevention before cleanup. Change the instructions that encourage accumulation, then measure whether everyday reading gets easier.
3. He suggested that each document state what belongs there. Put visible, tailored scope guidance where an editor will encounter it.
4. The work became the OpenSpec change `bi-074-guide-documentation`. BI-012 was an unimplemented readability placeholder. Mitch agreed to supersede it and carry its wider remit forward.
5. Mitch questioned the separate planned-functionality register and chose to retire it **within this proposal**. The register migration gets its own delivery boundary. GitHub known issues remain separate.
6. Mitch asked for a durable README before further planning. Later discussion added local source and test READMEs, guidance against historical narration, nine further quality practices and a preference for readable Markdown source.
7. Mitch rejected the initial 100-character aim and 120-character warning as too restrictive. The final preference is fewer than 300 characters where useful, with quality taking precedence.
8. The final assessment identified six remaining refinements. Mitch then requested a full record of the discussion here. Recording suggestions does not authorise implementation.

## Audit findings and limits

The initial checkout was at `ec8df3e22`. The isolated planning branch `docs/guide-documentation` started from `origin/main` at `db12f6684`, three commits ahead.
The original checkout had an unrelated edit to `intake-server/src/time/clock.ts`. It was left alone.

Of 770 tracked Markdown files, local inline file links from AGENTS.md reached 58 unique files including the root. The four successive depths added 18, 30, 7 and 2 files.
They contained 325,099 whitespace-delimited words. Including recognisable plain-text paths heuristically reached 68 files and 406,277 words.

The scan counted structure and sampled content. It did not read every sentence, expand every directory link or establish that every linked file is required.
For example, AGENTS.md links to known issues, then technical debt, then a 74,378-word archived review record. That last document is a lookup.

For a change with tests, the original estimate summed AGENTS.md, shared architecture, code and testing guidance, the application README, architecture and code guidance, plus its testing guide where present.
It excludes personal instructions, source, feature specs and plans. Token estimates were approximate.

| Application   | Original words | Rough tokens | Early estimate after cleanup | Later suggested review target |
| ------------- | -------------: | -----------: | ---------------------------: | ----------------------------: |
| Frontend      |         51,946 |       70–85k |            17,500 (66% less) |                       ≤20,000 |
| Intake server |         45,285 |       60–75k |            20,500 (55% less) |                       ≤22,000 |
| Backend       |         30,875 |       40–50k |            16,000 (48% less) |                       ≤18,000 |

The two target columns have different purposes. The first estimates potential savings. The second is a proposed acceptance benchmark with room for necessary detail.
Recalculate both revisions with the same parser and equivalent reading obligations before claiming an improvement.

### Highest-value edits

Line references below describe the original audit revision. The first five guides totalled about 85,500 words.

- **Frontend architecture, 31,342 words.** Agent settings and sessions occupied 7,319 words, Processing and Agents 5,494, Current application 3,889, Review Records 2,106 and retained read coordination 1,942. There were 57 lines over 150 words.
  Lines 23 and 25 alone contained 1,173 and 1,122 words. Look at theme and lint mechanics, masthead menu inventories, session drawer interactions near line 75 and provider-card styling near line 261.
  Keep routing, write gates, ownership, dirty drafts, freshness and API boundaries. Aim for 3,000–5,000 words.
- **Agent subsystem architecture, 21,633 words.** At line 199, “Correctable tool results and citation references” governed 10,517 words including diagnostics, raw output, VM completion, drivers, credentials, readiness, model lists, native tools and evidence.
  Resumable sessions occupied another 5,306.
  Separate lifecycle and recovery, providers, VM execution, diagnostics and tools. Reconcile provider status, authentication and model selection with frontend and deployment owners. Aim for a 3,000–4,000-word overview.
- **Intake architecture, 16,778 words.** Retained media and attachment execution at line 130 occupied 2,517 words, record edits and reads at 332 took 2,085, and header observations at 346 took 2,231.
  Move specialist mechanics closer to their owners. Keep authority, credential and recovery constraints visible. Aim for 3,000–5,000 words.
- **Shared testing, 8,456 words.** Keep placement, test selection, obligations, fixtures, restrictions and commands. Move CI aggregation, reporting and coverage switches such as the section at line 290 to tooling references.
- **Intake testing, 7,284 words.** T01, T02 and T04 at lines 172, 180 and 190 recount past weaknesses, temporary mutations, negative controls and earlier layouts.
  Extract lasting test rules. Keep the prohibition on running full local PostgreSQL and functional tiers. Aim for 2,000–3,000 words per testing guide.

### Other candidates and documents to protect

- The backend README had 9,808 words, 7,042 under Usage. The import-stock manual begins at line 399 and covers file formats, provenance, datasheets, identity, packaging and invoices.
  Keep installation and first use in 1,500–2,500 words and link to the detailed manual.
- The deployment README had 13,968 words. Separate operator instructions from runtime internals. The 6,128-word development guide could separate daily work from specialist recovery.
- The 11,314-word agent sessions guide labelled behaviour from `9db1921e` on the former integration branch as current alongside a proposed target. Reconcile it against current owners before retaining claims.
- AGENTS.md had 2,427 words. Lines 36, 44, 54 and 66 repeat known issues, impact, testing and layout procedures.
  Keep triggers and prohibitions, including the personal impact pass, exact staged acknowledgement and no bypass without permission. Link to procedures. Aim for 1,000–1,500 words.
- Root architecture (2,188), shared guidelines (2,277), application coding guides (2,013–2,541), frontend README (781), frontend testing (2,462) and backend architecture (3,574) were broadly proportionate.
  Change them where responsibilities or instructions need correction.
- Large notes included bi-040-save-agent-settings-together (82,567), archived bi-022-agent-stage-inputs-outputs (74,378), bi-031-explicit-agent-turn-state (29,392), bi-029-capture-agent-raw-output (27,770) and bi-032-name-agent-failure-causes (23,104).
  Preserve review history. A short current summary can point to outstanding decisions and the latest evidence.
- Preserve normative requirements, generated material, third-party notices, data tables, historical permalinks and archived evidence. Length alone does not establish excess. Keep personal instructions outside this repository.

## Decisions for authors and reviewers — tasks 1, 4 and 5

### Route readers to the right owner

Use four levels of reading. Agent instructions give essential rules and navigation. Application overviews explain ownership and constraints. Focused references answer specialist questions.
Historical records support investigation. A link should say when it applies, for example “When changing session recovery, worker leases or restart behaviour, read Session lifecycle and recovery.”

Put the shared decision process in a concise DOCUMENTATION.md, ideally within 1,500 words. Make it required when editing or reviewing docs.
Replace blanket requirements to update architecture for every behaviour change. Correct inaccurate text in place, remove superseded explanations and add a durable fact once. Accurate existing guidance can stay unchanged.

Immediately below each maintained guide’s title, use visible **Purpose**, **Include** and **Exclude** labels. Aim for 40–80 words total, tailored to the file.
Point excluded topics to their owner. Avoid hidden comments, boilerplate and copying the general policy everywhere.

| Guide                 | What it should answer                              | Where other material belongs                                       |
| --------------------- | -------------------------------------------------- | ------------------------------------------------------------------ |
| AGENTS.md             | What must I read, do or avoid?                     | Detailed procedures in owning guides                               |
| README                | What is this and how do I get started?             | Full command references and architecture elsewhere                 |
| Frontend architecture | Who owns routing, state, data flow and invariants? | UI behaviour in specs, styling in the design system                |
| Testing               | Which test, where and how do I run it?             | Package specifics locally, CI mechanics in tooling, results on PRs |
| Coding guidance       | What conventions should future edits follow?       | Individual fixes in issues and change history                      |
| Specialist reference  | What do I need for this particular operation?      | Other responsibilities with their owners                           |

### Local documentation and discovery

Consider a README at any source or test directory level. Create one for a shared lifecycle, subtle ordering, concurrency, non-obvious interactions, design rationale, invariants or specialised verification.
Choose the narrowest common owner. Start by relocating useful existing material.

A simple grouping, file inventory, repeated parent rule or detail worth one code comment needs no new file.
Keep a subsystem README and ARCHITECTURE.md together only for distinct, cross-linked purposes. Aim for 300–1,000 words with no minimum and review above 1,500.

For a session worker, read existing READMEs from package root through src, agents and session. Read each once per session and reread it after changes. Combine paths for multiple files.
Consult siblings only when affected. Check old and new paths on moves. Test READMEs explain fixture assumptions, simulation limits and specialised techniques.

Examples discussed included session recovery, provider constraints, execution guarantees and agent fixture rules.
They illustrate possible owners, not a requirement to create each file. Check cumulative reading along actual paths so splitting a large guide cannot conceal the same cost.

### Current behaviour, rationale and history

Write maintained guides in the present tense. Preserve the reason a constraint matters. Replace a story about past concurrency fixes with “Each actor has an exclusive supervisor lock.
Recovery must establish that the previous worker can no longer execute before acquiring ownership.”

Another useful rationale is that the server revalidates the entire approved plan immediately before dispatch because checking selected fields can miss changes that invalidate approval. Keep the constraint and its consequence.

Retain past context that changes a reader’s action today, including supported upgrades, active compatibility requirements, recovery for deployed systems, workarounds linked to outstanding issues and mandatory notices.
Remove resolved defects, PR timelines, completed phases and old verification narratives from maintained guides.

Keep observable requirements in main specs, alternatives and trade-offs in change designs, departures and review decisions in notes, and routine results and evidence on PRs.
Use Git and archives for superseded implementations. Keep outstanding defects in GitHub issues. No retrospective logs are needed.

### Nine further practices accepted into the plan

1. **Resolve conflicting sources.** Main specs define required behaviour. Source and tests show implementation evidence.
   Architecture and module READMEs explain rationale. Use coding rules for conventions, operational guides for procedures, active changes for plans and issues for defects.
   Trace the discrepancy at the relevant revision. Correct stale guidance, record remaining implementation gaps and clarify uncertain intent. An observed deviation grants no external authority.
2. **Prefer facts readers can retrieve.** Point to CLI help, schemas, manifests, OpenAPI and generated references.
   Avoid maintaining exhaustive trees, components, services, endpoints, configuration defaults, dependency versions, commands, test counts and coverage figures by hand.
3. **Delete deliberately.** On removal, rename or replacement, check readers and remove stale sections, diagrams, migration instructions, resolved workarounds, commands, options and whole documents where appropriate. Repair inbound links.
4. **Use diagrams selectively.** Prefer one Mermaid concept per diagram for state, sequence, ownership, retry, recovery or domain relationships.
   Keep it with its owner, explain the takeaway and update it with behaviour. Use a sentence for simple relationships.
5. **Consolidate fragmented guidance.** Avoid thin link-only pages, chains of mandatory lookups and overlapping descriptions. Merge guides when responsibilities simplify.
6. **Maintain examples.** Use portable paths, current commands, contract-valid payloads and synthetic data. Label pseudocode.
   Verify practical examples with dedicated offline fixtures. Never execute arbitrary Markdown or rely on real credentials or inventory.
7. **Generate health information on demand.** Share analysis between local checks, impact reporting and a read-only report. Avoid a new manually maintained register.
8. **Use a silent editing checklist.** Who needs this? What decision does it enable? Is this the owner? Is there a more reliable source? What repeats? What can go? Will it matter later? No written questionnaire or dedicated reviewer on every change.
9. **Protect important constraints.** Trace authority, irreversible preconditions, credential handling, data ownership, consistency, retry, idempotency, failure, recovery and applicable limitations to the resulting owner.
   Verify the reader encounters each safeguard before acting.

### Raw Markdown and efficient reading

The original CODE_GUIDELINES.md at lines 110 and 124 favoured one source line per paragraph or list item. The root README described unwrapped prose.
The Remark hook and `tooling/tests/formatting.test.mjs` preserve an unwrapped probe. Align the advice while keeping the formatter from unnecessarily rewriting prose.

**The 300-character preference is editorial.** No automatic warning, failure, exception request or review finding solely for length.
Keep a longer line when it reads better. Never drop a qualification, break an example or churn clear text for the number. The earlier 100/120 proposal is discarded.

Lead with the answer. Put prerequisites and warnings before actions. Use familiar terms, descriptive headings and one connected point per paragraph.
Prefer numbered steps for sequences, bullets for parallel options and compact tables for comparisons. Remove throat-clearing and repeated headings in prose.

Wrap at natural clauses or sentences using ordinary Markdown soft breaks. Preserve list indentation, intentional hard breaks, links, tables, HTML, code, frontmatter, machine-read lines and semantic whitespace.
Check source and rendered order. Retain Remark ownership and verify two-pass stability, nested task discovery and unwrapped examples.

## Tooling and enforcement — tasks 1, 2 and 5

**Initial word budgets.** Agent instructions and documentation guidance 1,500 each, root architecture and general READMEs 2,500, application architecture and specialist guides 5,000, subsystem architecture 4,000, coding and testing guides 3,000.
Module READMEs have a separate advisory threshold. Calibrate against real reading.

- Classify files explicitly. Read visible required lists by trigger, include ancestor guides and deduplicate cycles and shared paths.
  Measure code, code with tests and documentation separately. Cover shared packages. Flag unclassified material and review changes that could hide a required edge.
- Count visible words once, including headings, lists, table contents and inline code. Exclude destinations, frontmatter and fenced examples. Report example size separately. Retain link checks on active material exempt from prose budgets.
- `pnpm docs:check` compares the working tree to HEAD. Impact uses the staged snapshot against HEAD.
  CI compares the tested merge tree with its target parent, or a push with the pre-push tip. Missing history needs an actionable error. Use an empty baseline only for a genuine first commit.
- Read repository snapshots as data. Never execute the base revision or fetch external links.
  Handle directories, images, encoded fragments, duplicate headings, explicit anchors and unchanged inbound links to moved or deleted targets. Include non-Markdown target changes in CI selection.
- Fail malformed policy, missing required targets, broken active local references and missing scope fields after rollout. Initially prevent new violations and worsening old ones.
  For hard budgets, prevent new overruns and further excess. A reduction becomes the next baseline. A rename must not reset it.
- Require reviewed path-specific exceptions with a maximum, explanation and review trigger. Reject stale paths and wildcard waivers. Make policy, trigger and exemption changes visible in review.
- Suggested review signals include paragraphs of 150 words, sections of 1,000 words, repeated normalised paragraphs of at least 80 words, inaccessible new guides and any growth in required reading. These are distinct from source-line length.
- Flag boilerplate, parent duplication, orphan candidates after moves and possible chronology such as “originally”, “previously”, “as of”, “was introduced”, completed task references and past verification headings.
  Exclude quoted examples, code and protected history. Review context before deleting anything.
- `pnpm docs:report` should rank guide sizes, application and path totals, duplication, orphan candidates, history, broken references and exceptions.
  Compare revisions using consistent counting rules. Show changed policy and unavailable history. Findings are informational. Incomplete analysis is an error.
- Integrate with `pnpm impact report` without changing acknowledgement semantics. Review scope and omissions during normal review.
  Reconcile permanent guidance again before archival. Keep existing state tables, review records, independent review and evidence rules.

The existing stack includes Remark CLI 12.0.1, GFM 4.0.1 and frontmatter 5.0.0. The [proposal](proposal.md#reuse-and-dependency-assessment) compares local policy with remark-validate-links 13.
Prove cross-file heading support at the actual CLI or API boundary, plus isolation and dependency suitability, before adoption.

Relevant integration points include .remarkrc.json, .pre-commit-config.yaml, package.json, the formatting and impact fixtures, .github/scripts/ci_paths.py and the Markdown job in .github/workflows/lint.yml.
Keep ordinary Markdown lint. Measure full-corpus cost before enforcing.

## Retiring the register — task 3

The register contained about 14,487 words and repeated information from change directories. At the point of scaffolding, 19 of 38 active changes had no tasks.
The CLI could not distinguish a cancelled stub from an early idea on that signal alone. A task count, accepted plan, merged implementation and archive location answer different questions.

- BI-012 had only a placeholder. Its original scope covered uneven paragraphs, heading structure, architecture, contributor docs and OpenSpec material while preserving meaning and historical links.
  Its earlier partial readability pass had already merged. Retain that wider remit.
- The local index marks BI-012 Cancelled with an explicit replacement, never Done. BI-074 is Proposed under medium-priority Improvements, size L, with no prerequisite.
  Those choices carried forward the earlier item while the existing index workflow still applies.
- BI-073 appeared in history at `9336506bd` but was absent from the active index. The local update counted 73 unique current IDs through BI-074.
  Do not reuse an ID. BI-007 was cancelled without a change directory. A later migration must refresh all counts and check concurrent changes.
- The superseded README now points to the replacement. Verify the scaffold still has no independent work before retiring it from active discovery. Preserve cancellation and lookup without pretending that an implementation merged.
- New work after cutover uses the canonical change name. Search for existing work by meaning.
  Capture a short brief in a change directory and let a proposal take over when warranted. Stop allocating BI numbers. Keep earlier names, evidence and links resolvable.
- The design proposes optional change-local `planning.json` for legacy IDs, type, priority, size, prerequisites, explicit decisions, blockers, evidence and replacement. Keep CLI schema metadata independent. Include unregistered work as unassessed.
- A read-only `pnpm openspec:backlog` should show title, path, dependencies, blockers, estimates and progress, ordered by priority then name.
  Support legacy and name lookup and an explicit history view. Preserve unknowns, multi-item changes, external prerequisites and archive identity.
- Rehearse the migration on disposable data. Compare every row and every unregistered change, including unique descriptions and evidence.
  Reject missing owners, ambiguous IDs, cycles and contradictory evidence. Repeat against the final base. Switch all writers together. Reconcile later edits before any reversal.
- Update both real copies of the planned-functionality skill, OpenSpec config, schema, templates, phase guides, AGENTS, current references, technical debt and known-issue links, CI tests and pending instructions in active plans, including this plan.
- The unused-code checker accepts BI and task markers. Add support for validated change names while preserving existing references.
  Check both skill trees byte for byte and run workflow sync. Never turn the known-issue tracker into a second feature register.

## Delivery and verification — tasks 1–6

The three initial stages were prevention, cleanup and reconciliation. The agreed expansion adds a dedicated register cutover.
The [delivery map](tasks.md#pr-delivery-map) assigns A to guidance and checks, B to retirement, C to required reading, D to wider cleanup and enforcement, and Z to final sync and archive.

Each bundle targets main and retains the canonical change name. Keep whole tasks together.
Verify before checking actions, stage task updates with their work and keep publication and merge outcomes distinct. Observe independent exact-head review, selected green CI and merge holds.

This is internal tooling and documentation. The bench-intake schema permits `skip_specs: true`.
No product deltas, application core flows, database migrations, provider operations or inventory writes are planned. No implementation has been approved by this record.

**Planning checks observed.** Strict change validation and overlap checks passed. Markdown lint passed. The initial local reference pass checked 45 targets.
The source reflow retained parsed Markdown structure and task discovery. The plan grew from 32 to 39 unchecked actions after the additional practices. Independent artifact review remains outstanding.

The isolated worktree used pinned Node 24.22.2 explicitly because the default shell selected another version. A pnpm invocation attempted a dependency install and failed on registry DNS.
The overlap script ran directly with Node and Remark used the existing workspace installation. No full implementation suite was claimed.

## Open items from the final assessment

These are **recommendations for review**, including details that go beyond the current tasks. They do not supersede the design without an explicit revision.

1. **Lifecycle and history.** Specify transitions for ideas, accepted, deferred, blocked, cancelled and delivered work. Define dependency behaviour when the owner is cancelled or archived.
   Rehearse cancellation without a false delivery. The design retains a frozen register. Consider a smaller retirement notice only if a stable permalink and old anchors still resolve.
2. **Warning noise.** Default everyday checks to new or worsened findings. Group repetitive CI output, limit examples and expose the full inventory in the report.
   Let resolved warnings fall out of the baseline automatically. Preserve hard enforcement where required.
3. **Meaningful savings.** The current acceptance condition permits a one-word reduction per application. Consider the later review targets in the audit table.
   Explain material departures and protect quality. Compare the same task, applicable instructions and parser on both revisions.
4. **Upstream causes.** Inspect the prompts that produce documentation, including OpenSpec authoring rules, project skills, custom agent definitions, review prompts, PR templates and progress instructions.
   Remove pressure for exhaustive narration or duplicate reports. Mirror any shared skills and agent counterparts.
5. **Exception retirement.** The design already requires a reason, path, ceiling and review trigger. Define what happens when the trigger fires.
   Reassess on responsibility changes or renewed growth, remove obsolete exceptions and show unresolved reviews in the health report.
6. **Fresh-reader qualification.** Existing tasks include manual walkthroughs. Consider giving a fresh agent representative assignments without telling it which files to open.
   Observe what it discovers, unrelated reading cost and missed mandatory constraints. This exercise has not been run.

| Suggested assignment               | What a fresh reader should find                           |
| ---------------------------------- | --------------------------------------------------------- |
| Change a frontend settings control | Frontend conventions and the applicable local guide       |
| Modify session recovery            | Ownership, concurrency, fencing and recovery constraints  |
| Add an integration test            | Test tier, fixture limits and permitted commands          |
| Change an import command           | Backend guidance and relevant CLI reference               |
| Capture a future enhancement       | OpenSpec brief workflow without register edits            |
| Edit a guide                       | Correct owner, scope, style and verification requirements |

The closing recommendation was to resolve these points proportionately, obtain an independent read-only review and avoid further expansion without a concrete need. The governance system itself should remain easy to read and inexpensive to maintain.

## 2026-12-19T17:02+11:00 — Plan review, round 1

Review covers the plan and BI-012 replacement. Block on a concrete contradiction, lost scope or identity, a missing safety constraint or an acceptance gap that prevents reliable delivery. Editorial preferences and speculative implementation choices are advisory. No application implementation is under review.

The pre-review pass checked the live base, index history and references to BI-012, BI-074 and both change names. It traced active and cancelled lookups, distinguished task counts from acceptance, and checked how moving guidance could hide required reading. No additional active dependents or ID collision appeared.

## 2026-12-19T17:06+11:00 — Plan review findings and round 2 impact check

GPT-6.2 Sol requested two changes on `14d45cb09`. Both were accepted. A stale branch could edit the frozen register after cutover or conceal growth by comparing with an older, larger guide. The design and tasks now specify target-side checks and divergent-history regressions.

The follow-up pass traced PR and push comparisons, refreshed merges, cutover ordering and old-ID recovery. Searches for “merge base”, “push predecessor”, “frozen” and “cutover” covered the design, notes and tasks. A clean text merge or earlier green run cannot establish that a later candidate preserves the snapshot.

## 2026-12-19T17:08+11:00 — Plan review, round 2 and round 3 impact check

GPT-6.2 Sol accepted the guide comparison on `fbf4601c4` and found that a damaged parent could become the reference for the frozen register. Accepted. Both rounds involved choosing the right comparison revision. The design now separates moving guide budgets from the fixed historical record.

The pre-review pass searched for “snapshot”, “notice”, “freeze” and “recovery” across the plan. It traced initial retirement, stale edits, intervening pushes, marker loss and exact restoration. Task 3.5.2 tests the shared invariant across sequences instead of adding a repair bypass.

## 2026-12-19T17:42+11:00 — Tasks 1–2 (PR-A)

Implementation began after the plan merged. The user reserved each subsequent merge for approval. The local checkout uses an isolated implementation branch.

The standalone Node API of [remark-validate-links](https://github.com/remarkjs/remark-validate-links) does not validate headings across documents. Use the existing unified and Remark parser versions directly with [github-slugger 2.0.0](https://github.com/Flet/github-slugger) for heading identities. This keeps both sides of a comparison in memory and avoids reading linked files from a different checkout. The slugger is ISC-licensed with no runtime dependencies.

## 2026-12-19T17:52+11:00 — PR-A impact and review scope

Block on reproducible failures of tasks 1–2, including lost instructions, misleading counts, unsafe reads, regressions escaping CI or broken impact acknowledgement. Register migration, shortening and strict enforcement have later owners.

Traced the reading lists, parser dependencies, both CLI consumers, CI events and the hook. Counting nested READMEs on the old tree hid new obligations, so the initial comparison now follows the original package-level rule.
Knip needed the parser as an entry. Tried divergent histories, missing objects, stale exceptions, moved code, unstaged fixes, deleted images, duplicate headings, cycles and symlinks. The fixture now counts the title text without the Markdown heading marker.

## 2026-12-19T17:57+11:00 — PR-A review 1 and second impact check

Sol found four issues on 36008f447. Accepted all four. Separate hard breaks and preserve inline word boundaries in cells. Count embedded HTML with the already locked MIT parser parse5. Combine documentation and area triggers, and include the frontend root README obligation on both sides of the transition.
Layout references stay conditional. An invalid previous policy now produces a recovery warning while the repaired policy measures the original tree without historical exceptions.

Rechecked parser and report consumers, dependency pins and the frontend reading list. Tried both hard-break forms, nested inline markup, HTML anchors and images, overlapping reading lists, malformed JSON and stale exceptions. A repair still rejects growth against actual base text.

## 2026-12-19T18:35+11:00 — PR-B inventory and ownership

At 7f6b38fc1 the 73 rows exclude the fenced example. BI-073 belongs to open #1092. The archived BI-022 proposal explicitly resolves the abandoned lot-session-handoff use of BI-020 in favour of the UI work. Four active changes have no row.
BI-010, BI-026 and BI-027 have archived implementations with outstanding decisions or qualifications. No live work is authorised. BI-012 contains only its schema file and redirect.

## 2026-12-19T18:44+11:00 — PR-B ownership decisions before cutover

The migration rejects missing owners for BI-010, BI-026 and BI-027 together. Proposed separate follow-up briefs preserve the decision blocker and the outstanding hardware qualifications independently. The rehearsal used disposable owners only.
The register remains live until the ownership choice and handling of the concurrent BI-073 writer in #1092 are resolved. Recheck main and open writers before freezing.

## 2026-12-19T18:51+11:00 — PR-B migration and impact before review

Separate briefs carry BI-010, BI-026 and BI-027 because the provider decision and two hardware checks have different completion criteria. Each names the archived implementation in `priorChange`. No archive was edited.
BI-073 remains with #1092 and its existing brief. If it follows this cutover, refresh the branch, keep its brief, transfer the planning facts there and restore the frozen files. If it lands first, regenerate the snapshot and reconcile the added row before merging this PR.

Block on lost ownership, changed intent or authority, broken lookup, validation or CI, and any surviving instruction to write the register. Checked all three CLI consumers, both skill trees, schema output, active tasks, historical links and the planned-code filter.
Tried inherited register damage, partial repairs, stale additions, missing history, false delivery, overlapping identities and cancelled dependencies. Replaced a loose text match with an exact prior change name and archive check.

## 2026-12-19T18:56+11:00 — PR-B round 1 and second impact check

Sol found three gaps at 7825d41cb. Accepted all three. Reserve BI-073 for bi-073-read-proposals-per-lot using its original branch commit as historical evidence until the actual owner arrives. Reject an unfinished migrated record disappearing into archive.
Require an explicit delivery record with merged implementation reference and acceptance. Narrative evidence about a plan merge cannot set Done.

Rechecked lookup, CI validation, archive guidance and dependencies. Tried both merge orders, a different claimant, a real directory move with missing approval, cancellation, and narrative plan acceptance without implementation. Only an explicit terminal decision closes migrated work.

## 2026-12-19T18:58+11:00 — PR-B round 2 and third impact check

Sol confirmed the original fixes at d8c376bcd and identified two further instances of unfinished work losing its owner. Accepted both. The rule now covers every archived decision, independent of legacy IDs. Each transfer points to its immediate archived predecessor and legacy ownership must trace back to the original name.
Checked archive instructions, both report modes, validation and CLI discovery. Tried multiple transfers, a missing or active predecessor, cycles, a moved blocked brief without an ID and an archive retaining evidence only.

## 2026-12-19T19:29+11:00 — PR-C scope and impact before review

The backend tests extracted examples by README headings. Move the stock reader with the reference, preserving both config validations and the parser flag check. Keep the public library surface with the README reader.
Point historical examples in the proposal to the audited revision. The active guides now route directly to the moved sections.

Trace a control from draft to command, a stopped turn to held capacity, an interrupted import to barcode reconciliation and an intake fixture to test-server isolation.
Check the required reading graph, sibling and ancestor selection, headings, rendered lists, fenced examples and linked policy readers. Keep Processing responsible for group membership and Match, agents for worker authority and admission, and the executor for designation and effect certainty.

Tried stale cache receipts, late acknowledgements after restore, a lost guest, a credential check without a page save, an ambiguous stock write and running full database tiers from quick starts.
Remove unsafe shortcuts, distinguish designated writes from owned fixtures and require explicit authority before any external effect.
Block review on lost safeguards, misleading current commands or ownership, broken readers, or a route that hides a requirement. Wider specialist cleanup and enforcement stay with PR-D.

## 2026-12-19T19:35+11:00 — PR-C round 1 and second impact check

Accepted all four findings on 34fbba350. Restore the sole transport and socket owners, Capture command exclusion and revision handoff, and the distinction between agent-reported URLs and delivered evidence. Reject credentials even in a well-shaped URL.
The earlier root guides disagreed on required checks. The live main rules differ from both descriptions. Replace the frozen list with a direct lookup and retain the independent project merge gate.

Checked source, policy readers and sibling actions for foreign targets, redirects, a late refresh after evidence changes, pending answer drafts, newer image revisions, credential-bearing citations and an optional failed job. Preserve explicit reconciliation and block merge on any selected failure.

## 2026-12-19T19:37+11:00 — PR-C round 2 and integration impact

Sol cleared all four corrections on 0805e17ad. Concurrent #1095 changed the Claude admission rules in the original architecture. Reconcile both paragraphs with the new session README and runtime guide.
Check the guest tool exception to bare mode against host and subscription turns. A wrong key source still refuses every API-key turn before tool use. Keep upstream runtime and fixture changes unchanged.

## 2026-12-19T23:00+11:00 — PR-C round 3 and integration impact

Sol approved ee40ca38b. Before merge, #1094 split the frontend test jobs. Keep the updated runner and coverage owners in both guides. Link to the current budgets and live branch rules.
Checked the failed-child and skipped-draft paths, request-target checks, artifact names and per-test versus scaled file limits. A workflow rollup does not establish branch protection. Keep upstream code and workflows unchanged.

## PR-D scope and pre-review impact

PR-C merged as #1098. Enforce scope, link and anchor checks across all maintained guides. Keep the word ratchet and advisory signals separate. Block review on lost safeguards, changed implementation obligations, misleading authority, broken commands, unreachable instructions or CI regressions.

- Check the same old guide on either side of an unrelated push. Require each diagnostic until repaired. Leave the transition reader intact for comparisons with old policies. No runtime state or workflow selection changes.
- Keep the active agent walkthrough aligned with the sealed input, Match and proposal owners. Preserve design evidence through a pinned comparison. Separate deployment and execution detail by decision, including target designation, lost acknowledgements and recovery before any retry.
- Follow links from sibling guides, smoke output and active plans. Two plans need the migration heading and the reason concurrent branches can both pass. Retain that constraint and keep a direct route to manual smoke instructions. Keep PO creation checks visible to operators as well as implementers.
- Review history warnings in context. Upgrade boundaries, issue references, restart behaviour and legal obligations still affect decisions. Remove delivery chronology. Keep long tables, commands and precise examples readable without enforcing a character limit.
- Protect the frozen register and marker for lookup, archived decisions and evidence for provenance, main requirements and active plans for their owners, and generated or third-party material for regeneration and licensing. Phase guides retain their instructions and triggers.
- Repository-wide strict validation includes unrelated incomplete plans and long requirements. Compare each diagnostic against the merged parent and keep those owners unchanged. Provider, VM and inventory procedures receive static review only.

## PR-D round 1 and second impact check

Accepted Sol’s findings on 74eb39189. Manual setup implied one turn per provider and subscription-only tools. Check the managed launch matrix against the relay parser, worker admission and credential management sockets.
Document bounded concurrency and a separate relay per provider and authentication method. Keep the subscription relays for management. A key lane with a subscription flag is invalid and a missing key cannot fall back to another login.
Check both entry points and the credential links for an operator starting only one route. These edits change no runtime settings or qualification claims.

## PR-D round 2 and integration impact

Sol approved b232a5a29. Integrating #1092 required reconciling the agent session walkthrough with the split between identity and facts. Keep the comparison available at the integrated main revision.
Check the diagram against Research brief assembly and distinguish a quantity correction from a regroup. Facts alone cannot trigger Match or queue successors. Check per-value source restrictions without implying that web claims were verified.
Keep all upstream code, tests and other change records intact.

## PR-D round 3 and citation impact

Accepted Sol’s finding on 80c38ba96. The walkthrough and its stage reference could be read as requiring a web citation for Research. Checked both against `researchValueSources` and the publication checks.
Allow delivered evidence and require any cited web page to appear in the proposal’s top-level sources. A listed page remains an agent report. No change to the Examine restrictions or publication order.

## Final open items and archive impact

Sol approved the citation correction on 51eca74f2. The implementation merged in #1089, #1096, #1098 and #1102. No unfinished decision, deferred implementation limit or new merged defect remains with this change.
The six audit suggestions above were review options. A separate fresh-reader exercise was outside the agreed tasks. The intermittent provider-status replay failure is tracked in [#426](https://github.com/MitchReyno/InvenTree-Importer/issues/426).

For archive review, block on lost records, broken lookup, premature completion, changes to the frozen register or unintended spec changes. Check the active list, history, cancellation redirect, legacy ID and canonical name separately.
The frozen register preserves its original link. Use `pnpm openspec:backlog BI-074` for the current path. Adjust relative links inside the moved artifacts for the extra directory level.
