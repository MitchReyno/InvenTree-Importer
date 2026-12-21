# Keep documentation focused

**Purpose** — Explain why this change combines shorter documentation, prevention and retirement of the planned-functionality register.

**Include** — Decisions, baseline observations and examples that explain the scope.

**Exclude** — Implementation history, verification logs and mutable backlog fields. The [proposal](proposal.md) defines scope. The design and tasks own the detailed choices and delivery plan.

## What we agreed

- Reduce the amount contributors and agents have to read for ordinary work. Keep specialist knowledge discoverable through links that say when to follow them. Following every link is unnecessary.
- Put prevention in place before rewriting the large guides. Change the instructions that encourage accumulation and verify both document growth and the total reading required for representative tasks.
- Give each maintained guide a visible, tailored Purpose, Include and Exclude statement immediately below its title. Aim for 40–80 words and direct excluded topics to their owner.
- Supersede the standalone BI-012 readability placeholder with this change, including its wider pass over authored Markdown and OpenSpec material. Preserve meaning, evidence, generated files and historical permalinks. Cancellation of the placeholder does not mean the cleanup shipped.
- Retire the manually maintained planned-functionality register **in this change**. OpenSpec changes become the source of planned work. Keep the known-issue tracker for defects.
- This is a planning request. It authorises no implementation, product behaviour changes or inventory operations.

## What makes reading expensive

The initial audit on main at `ec8df3e22` counted 770 tracked Markdown files. Starting at AGENTS.md and resolving local inline Markdown file links reached 58 unique files including the root, with 18, 30, 7 and 2 first discoveries at successive depths. That was about 325,000 whitespace-delimited words. A heuristic including plain file references reached 68 files and 406,000 words. Directories, arbitrary text and external links make this an estimate. A link to a 74,378-word historical review log is an optional lookup.

For a change with tests, adding AGENTS.md, root architecture, guidelines and testing to the application README, architecture, guidelines and available testing guide gave these approximate baselines. They exclude personal instructions, source code, plans and feature-specific specs. Recalculate using the same measurement on both revisions before claiming savings.

| Area          | Initial words | Indicative target |
| ------------- | ------------: | ----------------: |
| Frontend      |        51,946 |            17,500 |
| Intake server |        45,285 |            20,500 |
| Backend       |        30,875 |            16,000 |

The audit sampled content and measured structure. It did not establish that every long document needs cutting. Prioritise frequent reading and misplaced detail.

## Where to start

- [Frontend architecture](../../../../frontend/ARCHITECTURE.md) had 31,342 words. Agent settings and sessions accounted for about 7,300 and Processing and Agents another 5,500. Two opening paragraphs exceeded 1,100 words each. Retain ownership, write gates, dirty drafts and freshness. Move or remove individual card styles, menu inventories and layout narration.
- [Intake architecture](../../../../intake-server/ARCHITECTURE.md) had 16,778 words. Record projections, credential storage and media execution warrant focused references. Preserve authority and recovery constraints.
- [Agent architecture](../../../../intake-server/src/agents/ARCHITECTURE.md) had 21,633 words. Roughly 10,500 words under correctable tool results included diagnostics, raw output, VM turns, credentials and provider status. Separate those responsibilities and reconcile overlap with the 13,968-word [deployment guide](../../../../tooling/deployment/README.md).
- [Testing](../../../../TESTING.md) and [intake testing](../../../../intake-server/TESTING.md) had 8,456 and 7,284 words. Move CI internals to tooling guidance. Extract durable lessons from T01, T02 and T04 self-assessments and leave historical experiments to existing records. Keep local tier restrictions explicit.
- The [backend README](../../../../backend/README.md) spent about 7,000 of 9,808 words on command usage. Retain getting started and link to a CLI manual. Reconcile the historical and proposed parts of [agent sessions](../../../../docs/agent-sessions.md) with current owners. Separate everyday development from specialised recovery.
- [AGENTS.md](../../../../AGENTS.md) repeated known-issue and impact procedures. Keep triggers and hard restrictions visible. Root architecture and most coding guides were already proportionate. Avoid mechanical rewrites.
- Some OpenSpec notes exceed 80,000 words. Keep required review history and allow selective lookup. Avoid imposing narrative budgets on specifications, archives, generated references or datasets.

## Preventing recurrence

[Shared guidance](../../../../CODE_GUIDELINES.md#documentation-and-review) already addresses readability, evidence and history. [Frontend guidance](../../../../frontend/CODE_GUIDELINES.md) encourages an architecture or README update with behaviour changes. Clarify that agents correct inaccurate material in place, remove superseded explanations and add only durable knowledge a reader needs. One owner per fact. An accurate existing guide can stay unchanged.

The proposed DOCUMENTATION.md should distinguish instructions, getting started, architecture, engineering rules, test strategy, specialist references, required behaviour, design rationale, notes and PR evidence. Integrate the decision into planning, implementation, impact analysis, review and archive. Avoid per-task reports or a new reviewer role.

Discussed starting word budgets are 1,500 for instructions and documentation guidance, 2,500 for root architecture and READMEs, 5,000 for application architecture and specialist guides, 4,000 for subsystem architecture and 3,000 for coding and testing guides. Calibrate against real work. Flag long paragraphs, outsized sections, repeated prose, missing navigation and growth across required routes. Catch broken local references, missing scope statements and unjustified budget overruns. Prevent splitting one large required document into several equally expensive required reads.

The existing Remark lint job uses GFM and frontmatter. Reuse its parse tree, check local references offline and verify changes against staged content in impact analysis. CI selection lives in `.github/scripts/ci_paths.py` and the Markdown job in `.github/workflows/lint.yml`. The [proposal](proposal.md) records the dependency assessment.

## Why retirement belongs here

The [register](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md) was about 14,500 words. The planning checkout at `db12f6684` had 38 listed changes after scaffolding this one, 19 without tasks. The CLI reports the same no-tasks state for a superseded placeholder and a fresh idea. A checked task, an accepted plan, merged implementation and archival represent different facts.

The existing workflow allocates IDs from history. BI-073 had already appeared in history, so BI-074 identifies this change during the transition. BI-012 points here. BI-007 was cancelled without a change directory. Account for unregistered changes, archive links, dependencies, blockers, priorities, sizes, evidence and legacy references. Refresh the inventory at cutover.

The proposed direction is capture by change name, a brief in the change directory for an idea, no new BI allocation after cutover and an on-demand summary without another maintained register. Preserve existing BI lookups, including `@planned` markers in the unused-code check. Handle cancelled placeholders explicitly without claiming delivery or archiving unfinished implementation.

Update both copies of the planned-functionality skill, OpenSpec config, bench-intake schema, guides and templates, agent instructions, known-issue and technical debt links, active plans and checks that assume the register exists. Keep historical records stable. Resolve the old path and anchors for historical readers. The original three delivery stages were prevention, cleanup and reconciliation. Give the register migration a coherent review boundary and retain the repository's separate final archive PR.
