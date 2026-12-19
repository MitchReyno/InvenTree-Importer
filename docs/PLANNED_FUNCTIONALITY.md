> **Retired.** This historical copy is read-only. All instructions below applied before retirement. Use [OpenSpec planning](openspec.md) and `pnpm openspec:backlog` for current work.
> [Original register and relative links](https://github.com/MitchReyno/InvenTree-Importer/blob/7f6b38fc111e293061d1e6e312513ac86e31a5fb/docs/PLANNED_FUNCTIONALITY.md)

# Planned Bench Intake functionality

This repository index tracks requested future features, fixes, improvements and maintenance for the interactive app on `main`. Each item links directly to its OpenSpec change for details. Plans are not implementation or release commitments.

Maintain the index with the project-level `planned-functionality` skill. Use the [Bench Intake OpenSpec workflow](openspec.md) for detailed planning. Capturing an item can create a change scaffold with its brief description; it does not require completing all proposal/design/tasks artifacts or authorize implementation.

## Identity and naming

Item IDs use **BI** for **Bench Intake**: `BI-001`, `BI-002`, and so on. Allocate the next unused positive number, padded to at least three digits, after checking this index and Git history. Never reuse an ID or encode type, priority or status in it. The numeric portion can grow beyond three digits.

Every OpenSpec change has one short descriptive kebab-case name, such as `add-bulk-lot-editing`. Use that exact canonical name for its active change directory (native archives may add a date prefix), all branches that deliver it, and its commit/PR subjects. For example, `feat/add-bulk-lot-editing-validation` and `feat(add-bulk-lot-editing): validate bulk edits`. Keep the name stable once referenced; it identifies the change while BI identifies an index item. Several related items may point to one cohesive change.

## Item format and grouping

Group items by type below, then by **Critical**, **High**, **Medium**, **Low**, **Unassessed** priority. Add priority subheadings only where populated. Priority expresses importance, not a delivery date.

```markdown
### High

#### BI-001 — Bulk lot editing

A two-to-five sentence description of the problem and intended outcome. Explain the relevant scope or limitation.

- Change: `add-bulk-lot-editing`
- Status: In review
- Size: Unknown
- Prerequisites: Unknown — dependencies have not been assessed.
- OpenSpec: [add-bulk-lot-editing](../openspec/changes/add-bulk-lot-editing/)
```

| Field         | Values and meaning                                                                                                                                                                                                                                                                     |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type          | Feature: new capability; Fix: incorrect behavior; Improvement: better existing behavior; Maintenance: technical upkeep. Choose one primary type.                                                                                                                                       |
| Priority      | Critical: blocks essential use or risks data integrity; High: major impact; Medium: useful standard work; Low: limited impact or polish; Unassessed: importance not yet assessed.                                                                                                      |
| Status        | Proposed: captured, not committed; Planned: accepted for future work; In progress: implementation underway; Blocked: cannot proceed, with a current blocker; In review: implementation awaiting review/checks; Done: accepted and merged with evidence; Cancelled: no longer intended. |
| Size          | XS: localized change; S: small change within one area; M: several related changes; L: substantial cross-area work; XL: broad work needing decomposition; Unknown: not assessed. These are relative estimates, not time commitments.                                                    |
| Prerequisites | Link prerequisite BI items or OpenSpec changes and describe specific external requirements. Use None only after assessment, or Unknown when unassessed. State whether known prerequisites are satisfied.                                                                               |

The index owns current item metadata; OpenSpec artifacts own detailed intent, requirements, design, tasks and PR delivery plans. Keep only current status, size, priority and prerequisites here, with no status history. Retain Done and Cancelled entries unless removal is requested. Done requires acceptance evidence and merged implementation, not merely completed task checkboxes or green CI. Update the OpenSpec link when an authorized archive moves a change.

## Features

### High

#### BI-006 — Agent-led intake

Remove manual lot entry and question-blocked processing from Capture and Processing. One Examine lead session per batch finds each item in the photos and documents, groups those observations into lots (a photo can feed several lots and a lot can span several photos) and identifies each lot; proposed lots appear live and are created as editable drafts. Native Claude and Codex sessions stream status lines, proposals and questions while they work, accept queued answers, chat and new evidence whether running or idle, and resume finished sessions. Reading, sorting and identifying combine into that one Examine stage, and Research and Images run in parallel per lot once its identity is stable.

- Change: `simplify-intake-entry`
- Status: Done — merged in #97, #107, #112 and #118. `native-agent/2` keeps the `native_unverified` label; the live qualification follow-ups are tracked as BI-010 (`harden-native-agent-sessions`).
- Size: XL — agent session protocol and tool server, observation-based lot forming, stage restructuring and live UI, delivered in phased PRs.
- Prerequisites: Native agent integration is merged; live provider qualification ran on 2026-11-07 (#118) and `native-agent/2` keeps `native_unverified`, so real-provider behavior is not claimed. No dependency on BI-007.
- OpenSpec: [simplify-intake-entry](../openspec/changes/archive/2026-11-07-simplify-intake-entry/)

#### BI-008 — Batch workspace redesign

Adopt the Bench Intake Design System (tokens, light and dark themes, components, content rules) and masthead option A, and restructure the batch into Capture, Processing, Review and Changes with a second tab row and a need-you panel. Review gains Lots, Map and Records with record-level edits; Changes combines Ready to add (By type and Tree) and Added; an app-level Agents page lists sessions. A styling uplift then moves the remaining styling onto the design system's tokens and shared components, gives each component the design system's name, and closes the visual and structural gaps against the canvas, including the corrections, region edits and data the specs still require.

- Change: `redesign-batch-workspace`
- Status: Done — PR-A to PR-G merged in #96, #100, #102, #104, #108, #109 and #110 (task 14, BI-006 sessions, observations and proposals, in PR-G), the styling uplift and component alignment (tasks 15–20) as PR-H to PR-K in #135, #139, #145 and #146, corrections and region edits (task 21) in #147, the data the specs require (task 22) in #148, and the remaining canvas detail (task 23) in #170. Re-sending a value InvenTree refused stays with executor follow-up work (design D7).
- Size: XL — design system, navigation, every batch screen and a record-edit backend, delivered in fourteen PRs (PR-A to PR-N).
- Prerequisites: None to start. Agent-backed panels (sessions, live lots, region-level Map) arrive with BI-006 and fall back to retained jobs until then.
- OpenSpec: [redesign-batch-workspace](../openspec/changes/archive/2026-11-09-redesign-batch-workspace/)

#### BI-070 — Confidence and sources on every value

Every value an agent gives carries one confidence level, High, Medium or Low, in place of today's three unrelated labels. Each value shows its sources apart from its confidence: how many and of what kind, a warning when it has none and a warning when they conflict. Examine records a lot's quantity, packaging, date code, condition and NOS signals apart from the identity Match searches, so correcting one of them no longer republishes the identity or releases the lot from its sessions. An agent can also say it could not determine a field. It is the first of four changes agreed on 2026-12-18 and changes no acceptance or hold behaviour.

- Change: `confidence-and-sources-on-every-value`
- Status: Planned — plan in review; CS-2, the display's look, awaits Mitch before the interface PR.
- Size: XL — new output kinds and their readers, replaced stage packs with a cutover that removes existing batches, a sequence test, the display in Review and Processing, and a live VM check, in four delivery PRs.
- Prerequisites: None.
- OpenSpec: [confidence-and-sources-on-every-value](../openspec/changes/confidence-and-sources-on-every-value/)

#### BI-071 — Decide fields from confidence

The app decides from each value's confidence, sources, importance and the operator's settings whether it is accepted, provisional, asked about or holding. A hold says what it holds: later stages, approval or both, so a doubtful quantity holds approval and not Research. Agents write the question's prompt, alternatives and figures; the app adds its standard options and decides whether anything waits. Provisional values are confirmed before approval.

- Change: `decide-fields-from-confidence`
- Status: Idea — brief recorded; not yet planned.
- Size: Unknown.
- Prerequisites: [BI-070](#bi-070--confidence-and-sources-on-every-value) (`confidence-and-sources-on-every-value`). [BI-050](#bi-050--match-provisional-answers) should build on this change's provisional mechanism.
- OpenSpec: [decide-fields-from-confidence](../openspec/changes/decide-fields-from-confidence/)

#### BI-072 — Notify sessions of overrides

When the operator overturns an agent's value, or an answer makes a different value the accepted one, the session that gave the value is told, and then every session that used it. Reliance is recorded per value, for identity and quantity first, so a changed quantity reaches a running session as a notice and release is left for real identity changes.

- Change: `notify-sessions-of-overrides`
- Status: Idea — brief recorded; not yet planned.
- Size: Unknown.
- Prerequisites: [BI-070](#bi-070--confidence-and-sources-on-every-value) (`confidence-and-sources-on-every-value`) and [BI-071](#bi-071--decide-fields-from-confidence) (`decide-fields-from-confidence`).
- OpenSpec: [notify-sessions-of-overrides](../openspec/changes/notify-sessions-of-overrides/)

#### BI-068 — Join ready lots to an existing session

A Research or Images lot that becomes ready after a session was formed joins an existing session of its batch and stage when the mode and step text match and the session has room, instead of starting a new one. A direct fix already groups lots that arrive seconds apart; this covers a lot that arrives minutes later, after an operator's answer. An earlier full plan (#1009) did not converge in review and is superseded by the brief, which keeps its findings.

- Change: `join-running-lot-group-sessions`
- Status: Idea — brief recorded; not yet planned.
- Size: Unknown.
- Prerequisites: [BI-072](#bi-072--notify-sessions-of-overrides) (`notify-sessions-of-overrides`), whose notice delivery it builds on.
- OpenSpec: [join-running-lot-group-sessions](../openspec/changes/join-running-lot-group-sessions/)

### Unassessed

#### BI-004 — Automatic supplier logos

Find a suitable supplier logo automatically when creating a supplier. This is a minimal future-work placeholder; the Batch settings overhaul shows a disabled Find automatically checkbox with a coming-soon explanation, and no proposal is planned yet.

- Change: `automatic-supplier-logos`
- Status: Proposed
- Size: Unknown
- Prerequisites: Unknown — discovery sources, image handling and execution support need assessment; BI-003 supplies the planned entry point as a disabled Find automatically control; automatic discovery is not implemented.
- OpenSpec: [automatic-supplier-logos](../openspec/changes/automatic-supplier-logos/)

#### BI-005 — Purchase-order support

Enable purchase-order creation from retained batch supplier and order context through explicit review, approval and supervised execution. Assess order numbering, dates, line mapping, duplicate prevention and uncertain-result recovery before enabling the currently disabled controls.

- Change: `purchase-order-support`
- Status: Proposed
- Size: Unknown
- Prerequisites: Unknown — compatibility and execution support need assessment; BI-003 prepares the planned UI, while actual PO operations remain unsupported.
- OpenSpec: [purchase-order-support](../openspec/changes/purchase-order-support/)

#### BI-007 — Antigravity agent provider

Add Google Antigravity (`agy` CLI) as a third native agent provider beside Claude and Codex. The CLI offers stream-JSON, an ACP server, conversation resume and MCP, but no confirmed way to disable its built-in tools, so a lockdown spike would have had to come first.

- Change: `antigravity-agent-provider`
- Status: Cancelled — no longer planned.
- Size: Unknown
- Prerequisites: A tool-lockdown spike (not started) and BI-006's session protocol and tool server (Done).
- OpenSpec: None — no change is registered.

#### BI-015 — Design refresh backend follow-ups

Build the backend for the design-refresh controls that BI-014 shipped disabled, each with its reason. BI-016 (`settings-debug-mode`) takes over most of the Settings rows, and BI-017 (`simplify-vm-agent-web-and-setup`) the web research settings. This item keeps the per-record "Fill descriptions for" switches, the supplier part description source and "Tag every Part with its batch name". In Records it is storing and reading manufacturer part, supplier part and agent-proposed company descriptions, and reading location types and their descriptions; descriptions for agent-proposed categories and parameter templates, which the app lists as not supported yet, belong here too. The rest is deleting written batch notes, and Inventory questions that carry the existing record's fields, for the comparison's InvenTree column and date code. BI-019 (`improve-agent-interaction`) takes over answer options for questions.

- Change: `complete-design-refresh-backend`
- Status: Proposed
- Size: Unknown
- Prerequisites: BI-014 (`apply-design-refresh`) ships the disabled controls first. BI-014 is Done (satisfied).
- OpenSpec: [complete-design-refresh-backend](../openspec/changes/complete-design-refresh-backend/)

#### BI-022 — Agent stage inputs and outputs

Give each processing agent its own job, the context earlier stages found, and an output something actually uses.

- Examine, Research and Images each get a sealed brief that weighs the operator's corrections, answers and notes first.

- Each stage publishes a typed output that the server keeps within the stage's scope, and Images proposes crop recipes the app renders.

- The Inventory agent is replaced by an app-side Match step. Match searches InvenTree after Examine, after Research identifies an item, and before approval, and asks the operator before spending research or photo work on a Part that may already exist.

- The repository's skills become per-stage instruction packs and intake MCP tools.

- Research and Images sessions each handle several lots, up to separate configurable caps per stage.

- Change: `agent-stage-inputs-outputs`

- Status: Done. The plan (#245), sealed briefs (#275), decoder ports (#274), brief view (#292), stage packs (#294), typed outputs (#299), Images review (#304), Match (#305), identity handling (#306), Records and approval effects (#316), the multi-lot session core and its settings (#320), the effects cutover (#328), the lot group views (#338), the VM stage profile (PR-G2a, #510) and Match within Examine and Research in the activity popover (PR-G2b, #600) have merged. Effects activation (#669) and the drain fence (#755) have merged. Fresh-batch routing (#793) has merged. Activation merged in #799. Mitch accepted the Claude and Codex live evidence on 2026-12-13. All-candidate Match pagination remains open.

- Size: XL — a new input version and typed outputs, an app Match step with its own questions, identity amendments, media decoder ports that extend BI-019's shared view renderer, records and approval effects, multi-lot sessions with their caps, and a new profile with a drain, fresh-batch switch-on and live requalification.

- Prerequisites: [BI-019](#bi-019--agent-interaction-improvements) (`improve-agent-interaction`) PR-B (#251), PR-D1 (#257), PR-E (#263), PR-F (#258), PR-G (#266, for multi-lot session rows) and PR-K (#272, the shared view recipe and decoder operation, before PR-E1), all satisfied. BI-017's web policy and instructions are shipped (satisfied). [BI-023](#bi-023--exact-agent-models-effort-and-step-instructions) PR-F (step instructions in multi-lot groups, #331), which PR-G2a (#510) waited for, is satisfied. The live requalification needs Mitch's go-ahead.

- OpenSpec: [agent-stage-inputs-outputs](../openspec/changes/archive/2026-12-13-agent-stage-inputs-outputs/)

#### BI-023 — Exact agent models, effort and step instructions

Each step in Settings › Agents gets optional instructions of up to 1,000 characters, sealed into each new session of that step as operator guidance, kept apart from the profile and stage instruction packs. The model pickers list each provider's models by name and exact ID, read from its own CLI (or, on a host profile, Claude's models API with an API key) and kept with the time they were read. Codex with an API key lists its built-in catalogue and marks the models the key can't use, and where no list can be read, as for a Claude setup token or an API key in the shared VM, the built-in list shows. An Effort select beside every model picker lists the levels the chosen model accepts, and the chosen level is sealed into each session and passed to the CLI; Default sends none. The list shows its loading, failed, built-in and no-longer-offered states, and a saved model the provider dropped stays selected with a warning.

- Change: `agent-model-catalog-and-step-instructions`
- Status: Done — plan merged in #278; PR-A (effort saved, sealed and sent to both CLIs) in #291, PR-B (each provider's model list read, stored and served, with the built-in fallback) in #293, PR-C (the pickers, the Effort select, the list's states and the Processing "Not offered" pill) in #295, PR-D (instructions for Examine, Research and Images) in #296, PR-F (each queued lot keeps its step text) in #331, and PR-G (Claude's setup-token list state) in #300, with the live check in #297. R3, R4 and R5 are Built in the design log. Open items, none blocking, stay in the archived notes.
- Size: L — settings and sealed-input fields, effort passed by both session adapters, a model catalogue read in the guest with its own connection, table, schedule and API, the pickers and their states, and the step instruction editor, in six PRs after the plan (PR-A to PR-D, PR-F and the setup-token fix PR-G) plus a live check (PR-E); the multi-lot part followed BI-022 PR-I1 (#320).
- Prerequisites: [BI-022](#bi-022--agent-stage-inputs-and-outputs) (`agent-stage-inputs-outputs`) PR-A (#275, sealed briefs), before the step instructions PR only (satisfied).
- OpenSpec: [agent-model-catalog-and-step-instructions](../openspec/changes/archive/2026-12-07-agent-model-catalog-and-step-instructions/)

#### BI-048 — Match with Examine

Examine advises on the match questions it owns, marking one option "Examine suggests" with its reasons and the codes it compared; the operator still answers. The app keeps running every search and checks every piece of advice. New `/7` sessions seal a second stage tool profile, which the later Match changes build on, while leads sealed earlier keep working without advice. It is the first of four changes split from one plan on 2026-12-11.

- Change: `match-with-examine`
- Status: Planned — plan in review; PM-2 and PM-6 await Mitch before delivery.
- Size: L — an advice tool, a second stage tool profile, a routing helper and inbox item, the "Examine suggests" option and the base sequence test, in one delivery PR plus a live VM check.
- Prerequisites: [BI-022](#bi-022--agent-stage-inputs-and-outputs) (`agent-stage-inputs-outputs`) through PR-G2c, and its archive before this change's sync.
- OpenSpec: [match-with-examine](../openspec/changes/match-with-examine/)

#### BI-049 — Match outcome levels

Match settles the manufacturer Part and supplier Part of an existing target from complete reads, pass 3 checks them, and the Part's stock without a batch code shows on the candidate. Review shows a level to be created as not created by this import. Apply creating a missing manufacturer or supplier Part under the existing Part is a planning task in this change, "Plan the level effects after BI-043 merges". The level effects get a new effects plan version after BI-043's `/5` (PM-9, decided by Mitch on 2026-12-11), planned here against the archived BI-042 and BI-043 code. Clear verdicts and operator-chosen Parts plan as today.

- Change: `match-outcome-levels`
- Status: Planned — plan in review; PM-3 and PM-8 await Mitch before delivery; PM-9 is decided.
- Size: L — level and uncoded stock reads, outcome levels, pass 3 findings and the not-created display in one delivery PR; then a plan PR for the level effects, which adds their delivery PRs here.
- Prerequisites: the Match part (PR-A) waits only on [BI-022](#bi-022--agent-stage-inputs-and-outputs) (`agent-stage-inputs-outputs`) PR-G2c. The level effects planning task waits on [BI-043](#bi-043--import-parity-with-the-cli)'s (`import-parity-with-cli`) archive, which follows [BI-042](#bi-042--write-approved-imports-to-a-real-inventree)'s (`write-to-real-inventree`), and this change owns the effect deltas and their delivery PRs. This change's sync waits on BI-022's archive and on the level effects merging. Independent of [BI-048](#bi-048--match-with-examine).
- OpenSpec: [match-outcome-levels](../openspec/changes/match-outcome-levels/)

#### BI-050 — Match provisional answers

Examine may answer a match question it owns provisionally, only with add stock or add stock and fill what's missing on the one exact candidate, and only when the app's own checks agree. The decision's stage modes apply at once, and the operator can change it at any time. Approval waits until the operator confirms every provisional answer in Review › Ready.

- Change: `match-provisional-answers`
- Status: Planned — plan in review; PM-4 and PM-7 await Mitch before delivery.
- Size: L — the provisional check and record, Confirm with an approval gate, a sequence test, in one delivery PR plus a live VM check.
- Prerequisites: [BI-048](#bi-048--match-with-examine) (`match-with-examine`) PR-A and [BI-049](#bi-049--match-outcome-levels) (`match-outcome-levels`) PR-A merged. BI-048's and BI-022's archives before this change's sync; not BI-049's, which waits on its level effects, which this change doesn't use.
- OpenSpec: [match-provisional-answers](../openspec/changes/match-provisional-answers/)

#### BI-051 — Match Something else follow-ups

Something else on a question Examine owns goes to the Examine lead instead of only holding the lot. The lead corrects the lot, asks the operator, or replies, which reopens the question for the operator. Something else on a question Research owns stays held as today.

- Change: `match-something-else-follow-ups`
- Status: Planned — plan in review; PM-1 and PM-5 await Mitch before delivery.
- Size: M — follow-up state and its end paths, the reply and ask, popover wording and a sequence test, in one delivery PR plus a live VM check.
- Prerequisites: [BI-048](#bi-048--match-with-examine) (`match-with-examine`) PR-A and [BI-050](#bi-050--match-provisional-answers) (`match-provisional-answers`) PR-A merged. BI-048's, BI-050's and BI-022's archives before this change's sync.
- OpenSpec: [match-something-else-follow-ups](../openspec/changes/match-something-else-follow-ups/)

#### BI-017 — Simple web access and setup for VM agents

Agents in the shared VM get provider web search (Claude WebSearch, Codex web search), Claude WebFetch, and Glob and Grep. A per-session "Allow public web pages" setting, on by default, is enforced by each turn's egress proxy. Protected hostnames are worked out automatically, so no web settings go in the environment. The `bench-web` command and the separate document reader are removed. A rerunnable `pnpm vm:setup` replaces the README's manual VM steps, and `pnpm dev` rebuilds and reloads a stale runner image. This item takes over BI-015's web research switches.

- Change: `simplify-vm-agent-web-and-setup`
- Status: Done — PR-A to PR-E merged in #229, #230, #231, #234 and #237, with fixes #235 and #236; the live requalification passed on Claude and Codex with web on and off (#237).
- Size: L — provider tool admission, the egress proxy policy, a sealed agent setting, launcher setup automation and documentation.
- Prerequisites: BI-016 (`settings-debug-mode`) for the Settings › Agents structure (#226) and agent-setting sealing (#227), both merged. Read BI-010 before changing the Codex tool surface. Requalifying needs Mitch's fresh go-ahead for a live provider run.
- OpenSpec: [simplify-vm-agent-web-and-setup](../openspec/changes/archive/2026-11-23-simplify-vm-agent-web-and-setup/)

#### BI-042 — Write approved imports to a real InvenTree

Bench Intake can apply an approved plan only to its own fake inventory: the transport, the apply runner and the launcher all refuse to write to a real server, and every write capability is `owned-fake-*`. Extend the app's executor to write to a designated InvenTree, first the local development server and then an external server Mitch designates with `pnpm apply:designate`, keeping its guarantees (one committed intent per request, at most one send, unknown outcomes stay unknown, recovery only under the original run). Real stock is attributed as the CLI does it: scan the lot's own key, create, link the key, then read it back, under a new `bench-effects-plan/4`. The fake is brought into line with InvenTree 1.5.0, and the local server is qualified before any external write.

- Change: `write-to-real-inventree`
- Status: In progress. The plan merged in #587. PR-A (InvenTree 1.5.0 recordings) merged in #596. PR-B (designated profile and designation) merged in #608. PR-C (the fake follows InvenTree 1.5.0) merged in #613. PR-D (`bench-effects-plan/4` with barcode attribution) merged in #649. PR-F (writable local profile, local media proxy and approval target labels) is in progress.
- Size: XL — a designated target profile and manifest-driven gating, a designation command with a migration and writer identity, a conformant fake, a new plan version with barcode attribution, real replies and stock attachments, a generalised cutover, launcher, readiness and UI labels, and a local qualification, in seven PRs after the plan.
- Prerequisites: [BI-009](#bi-009--local-development-inventree) (Done) supplies the local InvenTree. [BI-022](#bi-022--agent-stage-inputs-and-outputs) PR-G2c (activation, which switches on the `/3` effects deployment) before PR-E, and BI-022's archive (its PR-Z) before this change syncs, because both modify the same requirements. Any external write needs Mitch's go-ahead at the time. Related: [BI-043](#bi-043--import-parity-with-the-cli), [BI-005](#bi-005--purchase-order-support).
- OpenSpec: [write-to-real-inventree](../openspec/changes/write-to-real-inventree/)

#### BI-043 — Import parity with the CLI

The app's apply writes much less than `invimport import-stock`: a stock item gets only its Part, quantity, location and barcode, and a new Part only its name, category and tags. Bring over what the CLI records, each value confirmed in Review first: stock batch, tags, packaging, condition, notes and price; category, parameter template and manufacturer creation (in InvenTree only); datasheets on the Part and ManufacturerPart, with page extracts and fetched copies; provenance attachments; the import archive; and parameter changes on existing Parts, under a new `bench-effects-plan/5`. Purchase orders stay with BI-005, descriptions with BI-015, and automatic IPN numbering is deferred.

- Change: `import-parity-with-cli`
- Status: In progress. The plan merged in #587. PR-A (InvenTree 1.5.0 recordings for the new write kinds) merged in #611. PR-B (stock details in Capture and Review) merged in #624. PR-C (catalogue drafts in Capture and Review) is in progress.
- Size: XL — stock details and catalogue drafts through Capture, Review, preparation and the executor, a fake for the new endpoints, a PDF page extract in the media decoder, an operator-triggered datasheet fetch, provenance and archive builders, a cutover and a local qualification, in eight PRs after the plan.
- Prerequisites: [BI-042](#bi-042--write-approved-imports-to-a-real-inventree) (`write-to-real-inventree`) PR-D (`/4` and manifest gating) before this change's PR-E. BI-042 (`write-to-real-inventree`) PR-E (cutover), PR-F (local media proxy) and PR-G (local qualification) before this change's PR-H; BI-042 PR-C adds the local media proxy to BI-042's plan. This change's Capture and Review PRs (PR-B, PR-C) can start now. BI-022's and BI-042's archives before this change syncs. Related: [BI-005](#bi-005--purchase-order-support), [BI-015](#bi-015--design-refresh-backend-follow-ups).
- OpenSpec: [import-parity-with-cli](../openspec/changes/import-parity-with-cli/)

## Fixes

### High

#### BI-024 — Recover stale agent slots

`pnpm dev` refused to start with `agent_reap_confirmation_required` after a stop mid-turn left a VM turn's slot held, although nothing of the turn was still running. A stopping worker now waits for its turns' reap proofs, and the launcher keeps the relays up until the app has stopped. A starting worker checks each held slot itself and releases only those whose turn is confirmed gone, and `pnpm agents:reap` runs the same check without the app.

- Change: `recover-stale-agent-slots`
- Status: Done — merged in #281, with the migration-number note in #287. Host-native turns and a pooled write in flight at lock loss stay open in the archived notes; the pooled write is BI-025.
- Size: M — a migration recording each held slot's turn child, the startup check, the shutdown wait, launcher stop order and an operator command.
- Prerequisites: None.
- OpenSpec: [recover-stale-agent-slots](../openspec/changes/archive/2026-12-01-recover-stale-agent-slots/)

#### BI-025 — Fence held capacity writes against supervisor lock loss

A worker that lost its supervisor lock could still commit a slot claim, a turn child record or a `/1` lane claim already in flight on a pooled connection after a replacement had taken the lock and checked held capacity. Each of those writes, and a turn's settlement, now checks inside its own transaction that its worker still holds the lock (settlement: that no other worker does). A new supervisor waits, within 10 s, for such writes already past their check before it checks held capacity.

- Change: `fence-held-capacity-writes`
- Status: Done — merged in #286. A real network partition is not simulated; that limit is recorded in the archived notes.
- Size: S — a fence module, a check at the start of four transactions and a barrier in the lock; no migration.
- Prerequisites: [BI-024](#bi-024--recover-stale-agent-slots) (merged in #281).
- OpenSpec: [fence-held-capacity-writes](../openspec/changes/archive/2026-12-01-fence-held-capacity-writes/)

#### BI-026 — Run several VM turns per provider at once

With Sessions at once above 1, VM sessions for the same provider failed at startup as "configuration not accepted": each provider's relay carried one turn at a time, so a second turn found no connection within its 45 s wait. Each relay now carries several turns at once, up to the session limit, and a turn that still finds no free connection goes back to the queue instead of failing. A turn whose relay is not connected at all fails with a diagnostic that says so.

- Change: `concurrent-vm-relay-turns`
- Status: In progress — implementation merged in #298. A live run on `bench-agent-m1-local`, with a runner image refresh, is still required before this is Done.
- Size: M — relay lanes with a claimed marker from the guest, per-provider turn allowance in the coordinator, a requeue outcome in the session runner and a new failure code.
- Prerequisites: [BI-024](#bi-024--recover-stale-agent-slots) and [BI-025](#bi-025--fence-held-capacity-writes-against-supervisor-lock-loss) (merged in #281 and #286).
- OpenSpec: [concurrent-vm-relay-turns](../openspec/changes/archive/2026-12-01-concurrent-vm-relay-turns/)

#### BI-027 — Fit VM agent turns to the VM's capacity

With Sessions at once at 2 or more, a 2 GiB agent VM ran out of memory: every claimed turn cold-started at once, each relay kept an idle three-container turn ready, and Claude admissions timed out as "The provider connection or protocol failed." VM turns are now bounded by the memory the guest reports, one provider CLI starts at a time per VM, relays start guests only when a turn needs one, and an admission timeout goes back to the queue twice before failing with an accurate diagnostic. The Mac dev VM defaults to 4 CPUs / 4 GiB, `pnpm vm:setup` resizes a stopped VM, and the README documents the Pi 5 (8 GB) sizing.

- Change: `fit-vm-turns-to-capacity`
- Status: In progress — implementation merged in #303. A live run on the resized `bench-agent-m1-local` VM, and a Pi 5 run, are still required before this is Done.
- Size: M — a greeting field and capacity rule, a startup gate, a relay/coordinator lane offer, a migration for the retry count and a setup step.
- Prerequisites: [BI-026](#bi-026--run-several-vm-turns-per-provider-at-once) (merged in #298).
- OpenSpec: [fit-vm-turns-to-capacity](../openspec/changes/archive/2026-12-01-fit-vm-turns-to-capacity/)

#### BI-018 — Bound agent evidence images and record provider errors

Agent sessions could be sent evidence images a provider refuses: lot sessions got the original upload unchanged and Examine region crops were unscaled, so a 6144 × 8160 photo broke Claude's pixel limits. A failed turn kept only `agent_turn_failed`, so the operator couldn't tell why. Every `fetch_evidence` image is now bounded to 2,576 px from the decoded preview (the older single-result native prompt still sends originals). A failed turn records the provider's own error kind when the provider gives one, and a VM turn the specific code behind its failure, whenever the guest's final frame reaches the host.

- Change: `bound-agent-evidence-images`
- Status: Done — bounded agent images (#238), the provider's turn error (#239), the specific code behind a VM turn failure (#240), Claude's output limits in VM tool sessions (#241) and the live check (#242) merged. The planned live observation of a 6144 × 8160 lot fetch and a live provider error was not made; Mitch accepted the change without it, and it is an open item in the archived notes.
- Size: M — the tool server's evidence delivery, guest staging, provider adapters, the guest frame and the diagnostic panel.
- Prerequisites: None. Found during BI-017's requalification; the live check needs Mitch's go-ahead.
- OpenSpec: [bound-agent-evidence-images](../openspec/changes/archive/2026-11-23-bound-agent-evidence-images/)

#### BI-010 — Harden native agent sessions

BI-006's live qualification (#118) found that a native Codex session is not confined to the intake tools. Codex wraps them inside its `exec` JavaScript tool, also offers its collaboration, clock, `apply_patch` and `image_gen` tools, and loads the user-level skills catalogue, and neither the start-time check nor the in-run check catches this. Real models also stumble on `propose`, whose rejection does not name the failing field. A session cannot cite evidence it picks up mid-session, because no digest is delivered with it. Fix these, detect or exclude Claude's deferred `advisor` tool, and correct the qualification script's chat detection, then re-run the live qualification so `native-agent/2` can drop `native_unverified`.

- Change: `harden-native-agent-sessions`
- Status: Blocked — tool admission, actionable tool results, retained failure details and the live qualification merged in #133, #134, #137 and #141. Claude Haiku qualified apart from partial status cadence, but Codex still receives code-mode tools on subscription turns, so `native-agent/2` keeps `native_unverified`. Continuing needs a decision on how to detect or refuse that Codex surface.
- Size: M — adapter tool confinement and checks for both providers, validation messages, a digest in the evidence delivery, and a re-run of the qualification.
- Prerequisites: BI-006 is Done (satisfied). Live qualification was authorized for Claude Haiku and GPT 6 Luna on 2026-11-07; any further live run needs fresh authorization.
- OpenSpec: [harden-native-agent-sessions](../openspec/changes/archive/2026-11-19-harden-native-agent-sessions/)

## Improvements

### High

#### BI-014 — Design refresh

Carry the refined design and design system into the app: a calmer masthead and batch header (one attention count, tabs on their own row under the title, server menu holding Open InvenTree, Settings gear), short source chips with details in a popover, help buttons instead of helper text, a purple AI mark at agent touchpoints, and InvenTree descriptions where the app can show them. It adds a Settings page, a Processing › Inventory step page, Review › Records · Locations, and a slim phone header that condenses on scroll. Capture uploads start as soon as files are picked, and evidence can be deleted with undo. Controls that need new backend work ship disabled and are tracked as BI-015.

- Change: `apply-design-refresh`
- Status: Done — PR-A to PR-G merged in #191, #194, #205, #192, #204, #190 and #206. The controls it shipped disabled are BI-015.
- Size: XL — every batch screen, the header, a new Settings page and one append-only removal backend, in seven PRs (PR-A to PR-G).
- Prerequisites: BI-008 (`redesign-batch-workspace`) is Done and archived.
- OpenSpec: [apply-design-refresh](../openspec/changes/archive/2026-11-18-apply-design-refresh/)

#### BI-035 — Route the app through the intake API

Settings › Agents asks for the personal runner management key because the sign-in dialogs post straight to the guest, through a dev proxy and an SSH tunnel, instead of the intake API. That is the only programmatic request the frontend sends outside `/api/v1`. Claude token save and removal, and ChatGPT sign-in, cancel and disconnect, become intake API commands that the paired session worker carries to the guest. The dialogs stop asking for the key. The dev proxy, the credential-port tunnel and the guest's browser-facing management listener go away, and every fetch and WebSocket the frontend opens stays on the intake API. Links the operator clicks, such as InvenTree, the ChatGPT device page and agent-cited web pages, stay ordinary navigation.

- Change: `route-frontend-through-intake-api`
- Status: Done — PR-A to PR-C merged in #380, #483 and #511. Open items are #403, #475, #476, #495, #496, #500, #502, #505 and #519.
- Size: L — a paired credential-command channel, intake API commands, the Settings dialogs, and removal of the proxy, tunnel and guest management listener, in three delivery PRs and a final sync-and-archive PR.
- Prerequisites: The paired provider-status path from BI-020 (`polish-ui-styling-and-loading`) is merged. None otherwise.
- OpenSpec: [route-frontend-through-intake-api](../openspec/changes/archive/2026-12-09-route-frontend-through-intake-api/)

#### BI-040 — Save agent settings together

Settings › Agents saves each control as it changes and each credential as its dialog confirms, so the page has to refuse or quietly fix states the server still accepts. With this change, the page edits one draft and saves it with one Save and Discard, as in design S3, and Save refuses an invalid page with every problem marked. New tokens, API keys and ChatGPT sign-ins are checked on the agent VM and held until the page saves. Removals and sign-outs are held the same way, and each save chooses the credential versions in use and the settings in one transaction. A Claude subscription token is checked with Anthropic's models endpoint, which also lists Claude's models for a setup token in place of the built-in list. API keys move from the worker environment into the agent VM, and an app-wide strip warns when no provider, or the default provider, can run agents.

- Change: `save-agent-settings-together`
- Status: Planned — proposal, specs, design and tasks are drafted; no implementation yet.
- Size: XL — guest credential versions and API keys, a one-transaction save choosing the versions in use with a readiness read, the Settings page and dialogs, and an app-wide strip, in five delivery PRs (PR-A to PR-E) and a final sync-and-archive PR.
- Prerequisites: BI-035 (`route-frontend-through-intake-api`) is Done. None otherwise.
- OpenSpec: [save-agent-settings-together](../openspec/changes/save-agent-settings-together/)

### Medium

#### BI-073 — Read proposal values per lot

The Processing snapshot carries every retained proposal's value for the whole batch, and a per-batch retained-results budget keeps it under the snapshot limit, so batch size bounds how much the agents can publish. Research's outputs count toward the same budget as Examine's. BI-070 adds a facts record per lot, and its 33-lot measurement needed the limits raised as a stopgap (snapshot 240 → 512 KiB, retained results 120 → 384 KiB). This item moves proposal values out of the batch snapshot into per-lot reads with a per-lot budget, so a larger batch no longer runs out of room.

- Change: `read-proposals-per-lot`
- Status: Proposed — captured as a follow-up; planned in full when picked up.
- Size: L — the Processing read, the results budget and every frontend reader of proposal values.
- Prerequisites: [BI-070](#bi-070--confidence-and-sources-on-every-value) (`confidence-and-sources-on-every-value`) PR-B, which raises the limits this replaces.
- OpenSpec: [read-proposals-per-lot](../openspec/changes/read-proposals-per-lot/)

#### BI-044 — Frame photos by shape

Photos arrive portrait, landscape, as tall document pages and as wide strips, and each image surface sizes itself differently, so Capture's grid goes ragged, large previews waste space or need scrolling, question pictures grow very tall and thin regions are cut to slivers. Every photo is instead framed by where it is shown: tiles that fill a fixed shape, a stage that fits the whole photo over its own blurred copy, region chips whose width follows the region, and Capture in justified rows of whole photos. The evidence viewer fits by the page's shape and places a lot's observations beside portrait pages. Frontend only; padding around region crops and scrolling to a cited line are deferred.

- Change: `frame-photos-by-shape`
- Status: Done — plan merged in #602; PR-A to PR-D merged in #603, #609, #610 and #612, each with its captures on the PR. Open defects are #614 to #617; chip padding and opening at the cited line moved to BI-045 and BI-046.
- Size: L — shared frame components and geometry applied across about fifteen image surfaces, in four PRs after the plan.
- Prerequisites: None.
- OpenSpec: [frame-photos-by-shape](../openspec/changes/archive/2026-12-11-frame-photos-by-shape/)

#### BI-009 — Local development InvenTree

Developers have no real InvenTree to run Bench Intake or the importer against locally; the only options are the fake inventory or a read-only external server. Add a repository-owned Docker Compose stack, built on the pinned local InvenTree image, that starts in a ready state with generated credentials and API tokens, seeded from the importer config and a small fixture. The intake app's dev databases move onto that stack's own PostgreSQL (`inventree-db`). `pnpm dev` starts the stack when `INTAKE_USE_LOCAL_INVENTREE=true`.

- Change: `local-inventree-dev`
- Status: Done — merged in #105
- Size: L — Compose stack and bootstrap, a database move, seeding, a new dev target profile and docs.
- Prerequisites: Docker with Compose 2.24 or later, and the pinned `inventree/inventree` stable image, which is present locally. No BI item dependencies.
- OpenSpec: [local-inventree-dev](../openspec/changes/archive/2026-11-07-local-inventree-dev/)

#### BI-012 — Improve Markdown readability

[BI-074](#bi-074--keep-documentation-focused) replaces this standalone readability pass. It carries forward the cleanup of repository Markdown, including contributor guides and OpenSpec artifacts, while preserving meaning, evidence and historical links.

- Change: `improve-markdown-readability`
- Status: Cancelled
- Size: L
- Prerequisites: None.
- OpenSpec: [improve-markdown-readability](../openspec/changes/improve-markdown-readability/)

#### BI-074 — Keep documentation focused

Define guide ownership and check documentation growth locally and in CI. Retire this register in favour of OpenSpec changes while preserving existing references. Shorten required reading, make focused references easy to find and complete the wider Markdown readability work from [BI-012](#bi-012--improve-markdown-readability).

- Change: `guide-documentation`
- Status: In progress
- Size: L — shared tooling and a cross-application documentation pass.
- Prerequisites: None. The existing Markdown job and project workflow can be extended independently of product changes.
- OpenSpec: [guide-documentation](../openspec/changes/guide-documentation/)

#### BI-038 — Faster VM agent turns

VM guests used to load their TypeScript through `tsx` on every start, including database code they never used. The runner image now carries the guest's code prebuilt as bundles, and no bundle imports the database layer. On the real VM, the bundles cut guest start-up (`go` to greeting) from 2.3–4.9 s to 0.8–2.1 s, and the import split saved about 1 s more on most runs. Each guest still starts its containers from cold; keeping one ready ahead of demand is BI-036.

- Change: `faster-vm-agent-turns`
- Status: Done — prebuilt guest bundles merged in #549 and the import split in #555, each with real-VM timings in its description. Open defects: #539, #540, #546, #548 and #554.
- Size: S — a build step, then an import split in the guest: two PRs after the plan.
- Prerequisites: None. Coordinate with BI-022 (`agent-stage-inputs-outputs`) PR-G2a (merged, #510), which changed the same guest files.
- OpenSpec: [faster-vm-agent-turns](../openspec/changes/archive/2026-12-10-faster-vm-agent-turns/)

#### BI-036 — Prepared VM guests

Even with prebuilt code, a VM turn still waits for its three containers and Node to start. Keep one guest per tool route started, connected and idle, so a turn takes it instead of starting one; every turn still gets containers of its own. A draft design (the coordinator owns the prepared guest as an idle connection) came out of BI-038's planning with four open review findings: probes at relay capacity 1, refresh races on the generation check, dead worker or egress containers while idle, and memory reused before removal is confirmed. Plan it when picked up, starting from BI-038's measured timings.

- Change: `prepared-vm-guests`
- Status: Proposed — captured as a follow-up with a draft design; planned in full when picked up.
- Size: M — coordinator state, a memory reserve and VM evidence, with the open findings resolved first.
- Prerequisites: [BI-038](#bi-038--faster-vm-agent-turns) (`faster-vm-agent-turns`), for the bundles and its timings; satisfied.
- OpenSpec: [prepared-vm-guests](../openspec/changes/prepared-vm-guests/)

#### BI-037 — Automatic cleanup for VM qualification

VM qualification is run by hand, and after a failed or timed-out row the operator checks the VM for leftover containers. Automatic confirmation would let qualification run unattended: every container a row starts carries a row label, and the row is clean once a label query in the VM returns nothing. A draft design came out of BI-038's plan review with two open findings: long-lived provider services, and the label not crossing the relay's hop into the VM. Plan it when unattended qualification is wanted.

- Change: `automatic-qualification-cleanup`
- Status: Proposed — captured as a follow-up with a draft design; planned in full when picked up.
- Size: S — launcher labels, a cleanup check and its tests, once the open findings are settled.
- Prerequisites: [BI-038](#bi-038--faster-vm-agent-turns) (`faster-vm-agent-turns`), for the qualification matrix and launch commands; satisfied.
- OpenSpec: [automatic-qualification-cleanup](../openspec/changes/automatic-qualification-cleanup/)

#### BI-039 — One checkout owns the agent VM at a time

Checkouts on one machine that target the same VM and runner tag, as they all do by default (`INTAKE_VM_NAME` and `INTAKE_VM_RUNNER_IMAGE` can override them), can replace each other's image: nothing stops one from refreshing it while another's relays are using it. Since BI-038, launchers and runner must come from the same version: if the refresh puts an image without the guest bundles under a checkout whose launchers start bundles, that checkout's next guest fails before it greets. Make `pnpm vm:setup` and the managed refresh refuse to change the runner while another checkout owns the VM. Until then, operators stop the other checkout's relays first.

- Change: `vm-checkout-ownership`
- Status: Proposed — deferred limit from BI-038's plan review; planned in full when picked up.
- Size: S — an ownership record in the VM, a refusal in setup and refresh, and a two-checkout regression.
- Prerequisites: [BI-038](#bi-038--faster-vm-agent-turns) (`faster-vm-agent-turns`), which introduces the matched-version requirement; satisfied.
- OpenSpec: [vm-checkout-ownership](../openspec/changes/vm-checkout-ownership/)

#### BI-056 — Structured intake-server logging

When an intake-server process fails, its logs often can't say why: unexpected request errors answer `internal_error` with a correlation ID that matches no log line, retry loops log a bare event without the error, and about 69 hand-written writes mix JSON, bare words and prose with no time, level or process. Every process instead writes one JSON record shape (time, level, role, event) through a small typed facade, with each error's full detail (message, Postgres detail, stack and causes) and auth tokens and keys redacted. Every request gets a random ID and a completion record, every unexpected failure is logged under the ID the client receives, and absorbed failures keep their cause. `pnpm dev` keeps the last ten runs' logs per service; ready markers, the VM guest's protocol line and command results keep their exact text.

- Change: `structured-intake-logging`
- Status: Done — PR-A to PR-D merged in #737, #811, #832 and #850, and the change archived. #832 fixed #507; #441, #443 and #631 stay open, and the follow-ups are known issues listed in the change's notes.
- Size: L — a logging layer, the web API's request records, and a migration across every intake-server process and the dev launcher, in four PRs after the plan.
- Prerequisites: None. Coordinates with `name-agent-failure-causes` (BI-032) on the agent and VM events it adds.
- OpenSpec: [structured-intake-logging](../openspec/changes/archive/2026-12-14-structured-intake-logging/)

### Unassessed

#### BI-019 — Agent interaction improvements

Make working with agents smoother. Clicking the dimmed page beside the session drawer, or any dialog, closes it as Esc does, while an unsaved answer still stops the close. An agent asks one question per `ask`, with one step or up to four related steps answered one at a time and sent together. Each step is a choice among options the agent offers, a lot's quantity checked as it is typed, or text, and states the assumption the agent keeps working on. Each session's history entries expand to their details and link to the pages they concern, and every session gets a page showing it as one conversation, with the photos it viewed and the web pages it cited. The activity popover shows each stage's state, counts and status, with bars that distinguish working, waiting for you and paused. Sessions also show as one row each with their retries folded and Start fresh offered only where it can run, failures say their recorded cause in plain words, and the Agents page opens on what needs attention. An answered question folds to one line saying what was answered and whether the agent has read it, and a question can carry up to five pictures the agent chose, rendered by the app with its marks drawn over them. The drawer shows messages, replies and answers in time order, each answer once with its question quoted.

- Change: `improve-agent-interaction`
- Status: Done — plan merged in #243; PR-A to PR-L merged in #252, #251, #257, #260, #263, #258, #266, #276, #262, #269, #272 and #284, each with its acceptance evidence on the PR. Pictures that PR-K's sweep deleted before #284 stay "Picture couldn't be made".
- Size: XL — a versioned question and answer contract and answer path, a resolved and paged session history, recorded photo views and web sources, a reworked answer form, a new session page, per-stage activity counts and bar states, answered-question delivery and question pictures rendered by the media decoder, in twelve PRs after the plan.
- Prerequisites: None. Takes over BI-015's answer options; coordinate session-runner prompt edits with BI-017.
- OpenSpec: [improve-agent-interaction](../openspec/changes/archive/2026-11-25-improve-agent-interaction/)

#### BI-020 — UI polish and calm loading

Fix a selected row losing its top border in Review › Records, give every page one even spacing between sections, and remove the out-of-design Batch context disclosure and the outdated "live provider not qualified" agent profile notices. Replace the brief "Verifying current…" banners and about 20 one-off loading lines with one pattern: a skeleton on a first visit, cached data shown at once with a quiet background refresh, a progress line only when a refresh is noticeable, and commands disabled with a reason until a fresh read lands. Cached reads are kept in session storage so a reload shows the last data at once. Status reads the same everywhere: one set of state words, times that say which day, a masthead that names what failed (or says no agents are working), a Processing Needs you that agrees with the header, a per-lot stage table, and step pages that count their own step. Capture takes several files at once from any source: the phone's library with multi-select, and drag-and-drop or paste on desktop. Settings › Appearance gets a switch to stop the masthead's electronics animation while keeping the chosen masthead style. Settings › Agents saves switches and choices as they change, keeping Save only for text. A read that a live update cancelled and replaced no longer raises a false "unsaved edits" alarm: a real failure shows a calm notice, and Discard appears only for real unsaved changes. The Agents sub-nav follows the page as it scrolls, and the Settings nav lets the masthead's electronics show through, with only its words backed. Provider cards match the design, with a sign-in status read from the agent VM without the management key, switches, one searchable model picker across both providers, and sign-in in dialogs that check a token's shape and confirm the VM stored it. Dropdowns follow one guideline: the searchable picker for records and growing lists, and a segmented control or native select for short fixed lists, chosen case by case.

- Change: `polish-ui-styling-and-loading`
- Status: Done — plan merged in #247 and #248; PR-A to PR-K merged in #250, #254, #259, #255, #253, #256, #264, #267, #268 (PR-G2), #270, #271 and #289. The live VM check, PR-H's real-VM Settings check and the running-app Settings captures are in #343. Mitch accepted task 9.4 on 2026-12-07 after checking the phones on simulators (with Android's Camera / Photo library choice in #344) and drop and paste on desktop. Non-blocking follow-ups stay open in the archived notes, among them the Subscription cards' host sign-in hint on a VM profile.
- Size: XL — a page layout primitive applied to every page, small fixes, a shared freshness and persistence layer adopted by every screen, one state and time vocabulary, multi-file capture, agent settings autosave with save receipts, a read-only provider status from the agent VM, a dropdown sweep, calm handling of replaced and failed reads, and a Settings nav that follows the scroll and shows the electronics, in twelve PRs after the plan.
- Prerequisites: None. Coordinate Processing and drawer edits with `improve-agent-interaction` (BI-019).
- OpenSpec: [polish-ui-styling-and-loading](../openspec/changes/archive/2026-12-07-polish-ui-styling-and-loading/)

#### BI-021 — Trust live-confirmed reads for commands

On a return visit, let an audited set of commands become available at once when the cached read is consistent through the newest observed live-update cursor: a successful read whose request started after the newest relevant hint, within the same unbroken subscription and resource scope. Because hints can lag commits, only commands whose server-checked revision covers every fact they depend on qualify. Any new relevant hint, replacement cursor set, gap, reset, truncation, reconnect, polling fallback, scope change, manual cache write, cancelled read or failed read clears the proof, and the page waits for a read as it does today. Commands without a server-checked revision, such as batch Pause and Resume, always wait for a read started after the last hint. The server gains a replacement cursor set when a stream is removed, so a removal clears the proof too.

- Change: `trust-live-confirmed-reads`
- Status: Proposed — captured as a follow-up; planned in full when picked up.
- Size: M — a freshness rule over the live channel with tests for every way it can break.
- Prerequisites: [BI-020](#bi-020--ui-polish-and-calm-loading) (`polish-ui-styling-and-loading`), for its freshness hook (satisfied).
- OpenSpec: [trust-live-confirmed-reads](../openspec/changes/trust-live-confirmed-reads/)

#### BI-016 — Settings rows, independent providers and debug mode

Make most of the Settings rows that BI-014 shipped disabled work. These are new-batch instructions, the Part description style, a tag-suggestion default, default location and supplier for new batches, an on-demand token check, Replace token for the InvenTree read token, and the import reference shown read-only. Claude and Codex become separately configured providers, and each processing step picks its own provider and model. Settings › Agents gathers every agent-behaviour setting as subsections with sub-nav links. A device-local debug mode hides developer details unless it is on and adds a Debug panel to each screen; the Dev mode pill opens a popover of developer tools.

- Change: `settings-debug-mode`
- Status: Done — PR-A to PR-E merged in #225, #226, #227, #228 and #232.
- Size: XL — agent settings contract and sealing, a creation snapshot, a stored read credential, the Settings structure and debug gating across most screens, in five PRs (PR-A to PR-E) after the planning PR.
- Prerequisites: None. It takes over the Settings rows from BI-015 that it builds; coordinate `.env.example` and launcher edits with `default-env-settings`.
- OpenSpec: [settings-debug-mode](../openspec/changes/archive/2026-11-23-settings-debug-mode/)

#### BI-013 — Preview renditions for media

Every image in the app is served as the full-resolution decoded PNG, often several megabytes, even for 44 px thumbnails, so pages load slowly, especially on a phone over Tailscale. The decoder should also produce smaller WebP preview sizes for each page and documentary crop. Observation crops should be served at those sizes too, and each frontend surface should load the size it needs. Crops stay cut from the retained original or its full-resolution page, never from a reduced preview. Already-retained media is upgraded in the background.

- Change: `add-preview-renditions`
- Status: Done — merged in #140, #143 and #144.
- Size: L — decoder, storage, routes, a background backfill and several frontend surfaces.
- Prerequisites: None. Frontend edits landed alongside `redesign-batch-workspace`; that restyling was not a blocker.
- OpenSpec: [add-preview-renditions](../openspec/changes/archive/2026-11-09-add-preview-renditions/)

#### BI-001 — Capture tab uplift

Consolidate all settings currently reached through the Shared details buttons into one Batch settings panel and remove those buttons. Include the original mockup's elements with PO controls disabled and greyed out, and compare right-side versus above-content placement before choosing the layout. Uplift the main evidence panel with three prominent top actions for taking photos, adding documents and writing notes, and organize evidence using groups like the original mockup.

- Change: `capture-tab-uplift`
- Status: Done
- Size: L — retained settings/context and group/note contracts, UI consolidation and responsive evidence qualification.
- Prerequisites: None external identified — existing media/groups and form/revision infrastructure are available; the change includes missing context/group contracts and dependency qualification. PO controls remain disabled; no dependency on BI-002.
- OpenSpec: [capture-tab-uplift](../openspec/changes/archive/2026-11-04-capture-tab-uplift/)

#### BI-002 — Status signalling uplift

Replace the top-right Manual workflow element with a clickable connection-status indicator that reveals connection details, with an Open InvenTree link to its right as in the original mockup. Add a distinct workflow status/actions indicator on the same header row, using the mockup's Processing in progress state as the reference. Expanding it should show current work status and steps, relevant actions and active agents while keeping connection health separate from workflow progress.

- Change: `status-signalling-uplift`
- Status: Done
- Size: L — cross-layer target/work read contracts, accessible header integration and browser qualification.
- Prerequisites: None external identified — existing retained data and target transport are available; the change includes its read-contract and package-qualification foundations. No ordering dependency on BI-001.
- OpenSpec: [status-signalling-uplift](../openspec/changes/archive/2026-11-04-status-signalling-uplift/)

#### BI-003 — Batch settings overhaul

Replace technical selection modes and explicit settings saves with concise reusable inputs and safe autosave. Add optional batch/order notes, typo-tolerant searchable default-location and supplier selection with new-record drafts, reviewed evidence-derived quantities, order/date choices, shared Part tags and Custom instructions. Remove the Physical lots and Part proposals panes from Capture and default to the original mockup layout. Preserve explicit location precedence and keep PO creation and automatic logo discovery disabled for separate future work.

- Change: `batch-settings-overhaul`
- Status: Done
- Size: L — cross-layer settings, search, inheritance, inference preferences and supervised new-record support.
- Prerequisites: BI-001 and BI-002 are satisfied; existing capture, review and transport foundations are merged. New catalogue and new-record execution contracts are included in this change; future PO and logo items are not prerequisites.
- OpenSpec: [batch-settings-overhaul](../openspec/changes/archive/2026-11-05-batch-settings-overhaul/)

#### BI-028 — Push agent activity over the live channel

While agents work, the browser polls the session list, Settings session totals, header work and Processing status lines on their own timers. It also refetches every mounted read on every live hint, so one status line refetches the whole page. Hints gain coarse topics. One shared classification decides which reads a hint refetches, while display freshness and command readiness keep separate cutoffs, so status-only traffic refreshes status text without holding commands. While the channel is healthy and complete, Processing status lines, the session list and Settings totals stop polling, and header work, which shows the actor-wide lane, drops to one 45-second verification read. An agent's newest status line and a short tail of its new transcript entries are pushed to the page as display-only progress that never gates a command, so for healthy readers with complete progress a status line needs no summary read.

- Change: `push-agent-activity-live`
- Status: In progress — PR-A (tasks 1–2: typed event kinds, hint coverage, header verification interval and live safety) merged as #321. PR-B is split into PR-B1 to PR-B5 (tasks 3–7). PR-B1 (task 3: topics on `/2`, `session_status` events and a client API level) merged as #336. PR-B2 to PR-B5 (the restored-history boundary, targeted reconciliation, inbox attempt binding, and command and renderer qualification) and PR-C (display-only progress, tasks 8–9) remain.
- Size: L — typed event kinds and a hint audit, a live protocol bump with topics, relevance-scoped reconciliation and command cutoffs, and display-only progress frames with a client overlay, in seven PRs (PR-A, PR-B1 to PR-B5, PR-C).
- Prerequisites: None. Shares hint relevance with BI-021 (`trust-live-confirmed-reads`); whichever lands second adopts the other's rule as the design describes.
- OpenSpec: [push-agent-activity-live](../openspec/changes/push-agent-activity-live/)

#### BI-029 — Show raw agent output

Eligible turns keep the start and end of their stdout and the end of their stderr, with secrets and image data redacted where the CLI runs, for 14 days, so a failed or surprising turn can be explained without reproducing it by hand; some routes keep only totals, and a turn can have no record. A Raw output button opens it in a dialog: on any failed session whether or not debug mode is on, and on any session from its page's debug block in debug mode.

- Change: `capture-agent-raw-output`
- Status: In progress — PR-A to PR-F merged, with retention on since #704; real VM turns on the merged build (task 7.7) and the archive remain.
- Size: L — a bounded, redacted recorder in the agent child, storage at turn settlement with a retention sweep, a separate, negotiated, optional trailing frame carried through the VM worker, guest and coordinator, two scoped reads and a dialog, in four PRs.
- Prerequisites: None.
- OpenSpec: [capture-agent-raw-output](../openspec/changes/capture-agent-raw-output/)

#### BI-045 — Pad region chips with context

Region chips and crops show exactly the region, so a tight region loses the edges that help an operator recognise it. The approved design pads each chip by about 12 % of the region on every side, clamped to the page. This needs a padding parameter on the observation crop route and chips that keep their width rule with the padding included. Deferred from BI-044.

- Change: `pad-region-chips`
- Status: Proposed
- Size: M — a padding parameter on the crop route with its contract and cache key, and the chip's frame.
- Prerequisites: BI-044 (Done, satisfied).
- OpenSpec: [pad-region-chips](../openspec/changes/pad-region-chips/)

#### BI-046 — Open a document at the cited observation

The evidence viewer opens a tall document page at its top, so an operator inspecting an observation near the bottom has to scroll to find it. The viewer should be told which observation is being inspected and open the page scrolled to it, with the region in view. Deferred from BI-044.

- Change: `open-evidence-at-cited-observation`
- Status: Proposed
- Size: S — passing the inspected observation to the viewer and scrolling its stage.
- Prerequisites: BI-044 (Done, satisfied).
- OpenSpec: [open-evidence-at-cited-observation](../openspec/changes/open-evidence-at-cited-observation/)

#### BI-047 — Zoom previews with the wheel and pan by dragging

The evidence viewer and the question picture dialog zoom only by their buttons and pan only by scrollbars or arrow keys, which makes inspecting part markings slow. Over either preview, the scroll wheel or a trackpad pinch should zoom around the pointer and a mouse drag should pan, while the buttons, Fit, keyboard panning and image quality rules keep working. Touch gestures are out of scope.

- Change: `zoom-previews-by-wheel-and-drag`
- Status: Done — plan merged in #620; PR-A merged in #621 with its captures on the PR. Manual checks on a real trackpad, Safari, macOS overlay scrollbars and a pen are listed there.
- Size: M — a shared zoom helper and hook with wheel, pinch and drag handling, wired into two previews, with a seeded sequence test.
- Prerequisites: None.
- OpenSpec: [zoom-previews-by-wheel-and-drag](../openspec/changes/archive/2026-12-11-zoom-previews-by-wheel-and-drag/)

#### BI-057 — Zoom previews with a pan-and-zoom library

The custom wheel zoom and drag pan from BI-047 feel unpolished: zooms snap, drags stop dead, the page and the preview fight over the wheel, and there is no double-click or touch. Switch the evidence viewer and the question picture dialog to `react-zoom-pan-pinch`, so they get eased buttons and double-click, drag momentum and touch, with thin adapters of our own where the app needs exact behaviour. A plain scroll moves around a zoomed picture, and a new scroll gesture that the picture can't take goes to the page, while a pinch or ctrl+scroll zooms. The stepped sharper-image requests, the button levels and the settled announcement are kept.

- Change: `zoom-previews-with-pan-zoom-library`
- Status: Done — plan merged in #676; PR-A merged in #731 with its demo recording, review record and browser-matrix results on the PR. Manual checks on a trackpad, Safari's real pinch, a phone or tablet and a pen are listed there.
- Size: M — a library wrapper and wheel guard wired into two previews, replacing the custom gesture hook, with a proof of fit first.
- Prerequisites: BI-047 (Done, satisfied).
- OpenSpec: [zoom-previews-with-pan-zoom-library](../openspec/changes/archive/2026-12-11-zoom-previews-with-pan-zoom-library/)

#### BI-058 — Keep agent reasoning in raw output

Raw output records keep the provider's readable reasoning, since it is often what explains a surprising turn, through the same secret redaction as other text; encrypted reasoning keeps only its size. Stdout keeps a 64 KiB head and a 512 KiB tail, counted as the bytes stored, so kept reasoning is much less likely to push a turn's failure out of the record. The raw output capture and redaction requirements were audited against the recorder and corrected.

- Change: `keep-agent-reasoning-in-raw-output`
- Status: Done — plan merged in #738; PR-A (stdout budgets counted as stored bytes) in #766 and PR-B (readable reasoning kept, encrypted reasoning sized) in #770, which closed #664, #665, #666, #429 and #430. Open items, none blocking, are known issues listed in the archived notes.
- Size: M — mostly deleting the reasoning search while keeping secret redaction as it is, plus one stored-bytes measure shared by the recorder, the contract and storage, in two PRs.
- Prerequisites: BI-029 (`capture-agent-raw-output`, merged with retention on in #704, satisfied).
- OpenSpec: [keep-agent-reasoning-in-raw-output](../openspec/changes/archive/2026-12-12-keep-agent-reasoning-in-raw-output/)

## Maintenance

### High

#### BI-030 — Run test media decodes on the host

Before this change, PG and process tests that only need decoded media as setup decoded through the host-wide Docker decoder, so they slowed down, failed or hung when other test runs held it, and skipped or failed without a built decoder image. Each of these test files gets its own dispatcher that runs the real decoder program on the host, so they need no decoder container, image or shared dispatcher. Tests about the decoder, its isolation, admission or the media pipeline keep Docker.

- Change: `run-test-decodes-on-host`
- Status: Done — the plan merged in #330 and PR-A (the host decoder, the eleven moved test files and the documentation) in #342.
- Size: M — a test helper plus moving eleven test files onto it.
- Prerequisites: The technical debt register (#326), merged.
- OpenSpec: [run-test-decodes-on-host](../openspec/changes/archive/2026-12-07-run-test-decodes-on-host/)

#### BI-031 — Make agent turn lifecycle state explicit

An agent turn's lifecycle is spread across flags, timers and call sites that must agree, so recent fixes in these files took many review rounds over the order of events, and relay, admission and capacity failures were found only in real batches. The agent child gets one transition function over an explicit state, the synthetic lead one for its saved state, and the session runner one place deciding what a settled turn keeps, each refactor behind characterization tests. An operator message refused by an exiting CLI stops discarding the output the CLI completed. The opt-in real-VM smoke suite gains relay capacity, admission and cancellation scenarios.

- Change: `explicit-agent-turn-state`
- Status: Planned
- Size: L — two state machines, a settlement retention table, one behaviour fix and three real-VM smoke scenarios, in six PRs.
- Prerequisites: BI-029 (`capture-agent-raw-output`, plan merged in #329) PR-A before the agent child refactor and PR-B before the settlement refactor; not yet satisfied. No other BI item is a prerequisite; within BI-031 the child refactor and the refused-write fix follow its characterization PR.
- OpenSpec: [explicit-agent-turn-state](../openspec/changes/explicit-agent-turn-state/)

#### BI-032 — Name the cause of agent failures

Agent failures are often reported under the wrong reason or none: a VM turn that crashed reads as a provider connection problem, a turn recovered after a lost connection loses its cause, and a failed operator-message delivery can hide the error the CLI had already reported. One codec carries a VM turn's outcome, provider error and cause through every hop, the guest journals them beside the outcome, one function decides a session turn's error, failures take the category and guidance of where they came from, and the development decoder's summary names the error that stopped it.

- Change: `name-agent-failure-causes`
- Status: Planned
- Size: M — a failure-model table, a precedence function, a frame codec and a journal detail record, in five PRs.
- Prerequisites: None. Either order with BI-029 (`capture-agent-raw-output`, plan merged in #329), whose task 4 already supports the codec landing before or after its PR-C (codec first preferred), and with BI-031 (`explicit-agent-turn-state`, plan merged in #337) PR-D.
- OpenSpec: [name-agent-failure-causes](../openspec/changes/name-agent-failure-causes/)

### Medium

#### BI-033 — Provision database grants from one matrix

Each runtime database login gets its privileges from per-area grant functions that development setup, deployment provisioning and the test fixtures compose in their own order, and a retained deployment picks up a migration's grants only through hand-written refresh steps. One role-to-privilege matrix, held as data, and one provisioning function that is safe to rerun replace them, with a PG test that fails when a migration adds an object the matrix doesn't classify. Deployment provisioning covers every runtime login named in a manifest. The matrix encodes today's grants exactly, so logins provisioned by the current code keep their privileges; an operator-created deployment login enrolled in the manifest gains any privilege its kind has and it lacked; one kept hand-managed gets no grants from `provision`. Nothing is revoked: a read-only check reports extra privileges, and the operator removes them by hand.

- Change: `provision-grants-once`
- Status: Planned
- Size: M — a catalogue characterization test, the matrix and provisioning module, the development, Apply, deployment and post-restore entry points, and moving about 40 test files and two development scripts onto it, in four PRs.
- Prerequisites: None for the plan or PR-1. Coordinates with BI-029 (`capture-agent-raw-output`) PR-B and BI-028 (`push-agent-activity-live`) PR-B2 and PR-B4, which add grants; whichever merges second adapts, as the design describes. BI-029 keeps its own role-settings step until this change's PR-3 has merged.
- OpenSpec: [provision-grants-once](../openspec/changes/provision-grants-once/)

#### BI-034 — Catch version skew between components early

Separately deployed parts disagree late: a server that seals a manifest field an older agent VM image doesn't know sends the turn anyway, so it fails mid-turn as an interruption; nothing makes a browser write change bump the client level; and an agent write whose commit acknowledgement was lost is reported as having changed nothing. The guest's turn greeting gains a named capability map with a cumulative manifest revision, and the coordinator claims only a guest that can read the turn's manifest, failing with its own code before anything is sent when a fresh guest proves the image outdated. A contracts test and a CI history check tie the client level to the write contracts, and write tools report a known rollback, an unknown commit and a known commit apart, for every session, with one guard so a refreshed synthetic lead whose checkpoint is reused does not republish an uncertain lot proposal. Operation IDs with idempotent replay, which would let the lead reconcile uncertain writes, are a separate follow-up. A `/6` proposal resting on a source the `/7` checks would refuse is stored stale before any publication effect, and the client level also covers write success responses.

- Change: `catch-version-skew-early`
- Status: Planned
- Size: L — a client-level ledger with a CI history check, characterization tests, the greeting map and cumulative manifest revision with a retained-manifest corpus, the claim-time peer selection with a new failure code, outcome classification with one synthetic lead guard, and `/6` proposals stored stale, in six delivery PRs and a final sync-and-archive PR; no migration.
- Prerequisites: None for the plan, PR-A, PR-B or PR-E. PR-A should land before or with BI-028 (`push-agent-activity-live`) PR-B2. PR-C1 coordinates with BI-029 (`capture-agent-raw-output`) on `raw_output` and follows BI-022 (`agent-stage-inputs-outputs`) PR-G2a (merged, #510), which made the guest accept `/7` and `shared-vm-agent/4`; PR-C1 records the manifest revision that guest needs, as its task's risks note says. PR-C2 coordinates with BI-032 (`name-agent-failure-causes`) and BI-031 (`explicit-agent-turn-state`); PR-D with BI-031. None of these are hard prerequisites; whichever lands second adapts.
- OpenSpec: [catch-version-skew-early](../openspec/changes/catch-version-skew-early/)

#### BI-041 — Test kinds and a shared test kit

The TypeScript tests were grouped by the environment they needed, not by kind. The "fast" suites mixed unit tests with process and functional tests, and rules were mostly checked through large feature suites that every change had to edit. Seeded harnesses, fixtures and fakes were rebuilt file by file, and nothing ran the UI against the real server. The tests moved to directories and Vitest projects by kind (unit, integration, functional, system, policy), checked by lint and a placement check, with speed budgets and run profiles. A shared test kit, contract-validated builders and a contract-checked fake transport replaced the duplicates, the largest files were split, and five Playwright journeys added an end-to-end layer.

- Change: `test-kinds-and-test-kit`
- Status: Done — PR-A to PR-H merged in #619, #652, #675, #733, #761, #767, #773 and #782, with PR-A's known-issue markers in #640; the archive PR checks every task. The tests sit in directories by kind, checked by the placement check with enforced budgets; the test kit, builders and fake transport are in use; and the `End-to-end` job passed on #782. Known issues left open are listed in the archived notes.
- Size: L — about 600 files moved, a test-kit package, builders and a fake transport, five large files split, and an end-to-end package, in eight delivery PRs and a final sync-and-archive PR; no product change.
- Prerequisites: None. The move PRs rename most TypeScript test paths, so other changes' open branches pick up the renames on their next merge from `main`.
- Follow-up: moving the local screenshot and masthead proofs into Playwright is BI-059 (`move-screenshot-proofs-to-e2e`).
- OpenSpec: [test-kinds-and-test-kit](../openspec/changes/archive/2026-12-12-test-kinds-and-test-kit/)

#### BI-059 — Screenshot and masthead proofs in the end-to-end layer

Two visual proofs run only by hand, so CI never checks them. The screenshot diff (`frontend/scripts/check-screenshots.cjs`) compares every fixture page, in both themes at desktop and phone width, against a baseline kept in gitignored `frontend/.screenshots/`. The masthead check (`check-masthead-mask.cjs`) samples six masthead frames per scenario on each run, with no stored baseline. At 1440 and 1100 px it fails when the electronics drawing shows inside a text box. With reduced motion at 1440 px, it fails when the first and last frames differ by more than its pixel threshold, or when no parts are drawn. Once Mitch decides it, this item first makes BI-041's `End-to-end` check required, then moves both proofs into Playwright, with committed baselines for the screenshot diff and the masthead's assertions kept, and retires the scripts with a mapped list of their assertions.

- Change: `move-screenshot-proofs-to-e2e`
- Status: Blocked — waiting on Mitch's decision to make `End-to-end` a required check, due once it has run for two weeks without a flaky failure, the earliest being 2026-12-26.
- Size: M — making the check required, Playwright screenshot assertions with committed baselines and a fixed render setup, and retiring two scripts.
- Prerequisites: BI-041 (`test-kinds-and-test-kit`) is Done (satisfied). Mitch's decision to make `End-to-end` required (not yet made).
- OpenSpec: [move-screenshot-proofs-to-e2e](../openspec/changes/move-screenshot-proofs-to-e2e/)

#### BI-060 — Intake tests named by kind, next to their code

Intake server tests use filename suffixes to select unit, policy, integration and functional tests independently. Tests sit next to the code they cover or in `tests/<area>/` when they span areas. Each file groups its cases under one outer suite. CI reports results by type, and the optional deep profile expands seeded coverage.

- Change: `intake-tests-by-name`
- Status: Done — the plan merged in #794, the placement rules in #801, the moves and type jobs in #802 and suite enforcement in #804.
- Size: M — 358 files across three delivery PRs and a separate archive PR.
- Prerequisites: BI-041 (`test-kinds-and-test-kit`) is Done. BI-052 follows this work.
- OpenSpec: [intake-tests-by-name](../openspec/changes/archive/2026-12-13-intake-tests-by-name/)

#### BI-061 — Intake tests placed by the code they test

BI-060 left 202 of the intake server's 363 test files under `tests/`, because it placed each test by every module it imports. This item places a test by its subject, the module whose behaviour its cases assert on, so 285 test files now sit beside their code and 92 stay under `tests/`. A register lists each test that stays there with its reason, and the placement check refuses an unlisted one. A test that assembles the HTTP app is an integration test, and four files that covered several subjects were split. CI reports the intake checks by kind under Intake Tests.

- Change: `intake-tests-by-subject`
- Status: Done — the plan merged in #831, the rules and table in #848, the move in #864, the splits in #865 and the CI checks by kind in #863. Tier-baseline comparisons showed every case still runs with the same outcome.
- Size: M — a reviewed table of all 363 files, a rename-only move, a few hand splits and two placement rules.
- Prerequisites: BI-060 (`intake-tests-by-name`) is Done (satisfied). Coordinates with BI-052 (`intake-services-and-repositories`), whose owner moves carry colocated tests: whichever has a PR open when the other merges takes a merge of `main`.
- OpenSpec: [intake-tests-by-subject](../openspec/changes/archive/2026-12-15-intake-tests-by-subject/)

#### BI-052 — Intake services and repositories

The intake server's SQL sat inside its logic files, and modules read and wrote each other's tables directly, although the architecture said they should not; `agents` alone wrote eleven `processing` tables. Each module moved the SQL for its own tables into `*.repository.ts` files and its use cases into `*.service.ts` files, and other modules now reach its data only through its services. A policy test fails when SQL for a table appears outside its owner's repositories or a listed exception, and ESLint flags the import rules. Statements, locks and transactions were moved unchanged apart from the changes each PR declared, such as literals that became parameters. Each PR compared every PostgreSQL and process test's outcome with its base, and review read the diff as a move.

- Change: `intake-services-and-repositories`
- Status: Done — delivered in PR-A to PR-I (#813, #842, #868, #871, #872, #873, #877, #894 with #897, and #905); the ownership map has no statements left to move.
- Size: L — about 186 source files across every module that touches a table, in nine delivery PRs (rules and check, then one per table owner) and a final sync-and-archive PR; no product change.
- Prerequisites: BI-041 (`test-kinds-and-test-kit`) PR-B and PR-D before PR-A, and its PR-F before PR-C, so tests move once into the new layout (satisfied: BI-041 is Done). Coordinates with BI-033 (`provision-grants-once`), whose privilege and ownership commands the check exempts command by command. BI-060 (`intake-tests-by-name`) is Done. Its move PR updated this plan’s test paths, so each owner move carries its colocated tests.
- OpenSpec: [intake-services-and-repositories](../openspec/changes/archive/2026-12-15-intake-services-and-repositories/)

#### BI-011 — Remove unused legacy code

Sweep the backend, frontend, contracts, scripts and skills for unused legacy code and remove it. Candidates include superseded components, compatibility shims, fallback adapters and dead configuration; old-link redirects that a current spec requires stay unless that spec changes. Until real batches exist, [database contents](../AGENTS.md#database-contents) need not stay readable, so a path kept only to load pre-change rows is removed and those rows are dropped. Once real batches exist, keep a legacy path only where a migration cannot preserve records continuing functionality needs, and otherwise migrate the data and delete the old path. Code kept for a planned item is not legacy and stays.

- Change: `remove-unused-legacy-code`
- Status: Proposed
- Size: Unknown
- Prerequisites: Unknown — not assessed. Running it after BI-008's styling uplift (PR-K), which retires the legacy UI primitives itself, would avoid overlapping that work.
- OpenSpec: [remove-unused-legacy-code](../openspec/changes/remove-unused-legacy-code/)

#### BI-063 — Large source folders grouped into subfolders

Several source folders hold 50 to 125 files directly, which makes one feature's files hard to find. This change groups them into subfolders by responsibility, starting with the frontend's processing components and the agents' shared-vm folder, then the intake server's agents, media and processing modules. Each move is a rename with import rewrites, and every test still runs with the same outcome.

- Change: `group-source-folders`
- Status: Done — the frontend move (#907), the shared-vm move (#914) and the intake module move (#927) merged on 2026-12-15, each with its before-and-after test comparison. The `agents/raw-output` and `media/decoder` groups were left in place; the change's final notes say why. `agents/raw-output` and `agents/session/synthetic-lead` have since moved into those folders, as have review's media, preparation, runner and match groups, the session's group and turn groups, and the child lifecycle. `media/decoder` stays until smoke stops loading `decoder-runner.ts` from an older app image.
- Size: M — three move PRs, each a mapping, an import rewrite and a before-and-after test comparison.
- Prerequisites: None for the frontend move. The shared-vm move follows #903 of [BI-055](../openspec/changes/archive/2026-12-15-inject-the-clock/); the intake modules follow the archive of [BI-052](../openspec/changes/archive/2026-12-15-intake-services-and-repositories/).
- OpenSpec: [group-source-folders](../openspec/changes/archive/2026-12-15-group-source-folders/)

#### BI-064 — Node packages' tests on Vitest

The intake server, contracts, media decoder and test kit ran their tests on Node's built-in runner, while the frontend used Vitest, so mocking, fake timers, the placement guard and the CI reports existed twice. This change moves those four packages to Vitest with assertions unchanged. A trial on 2026-12-15 converted 153 files, all passing, and ran the intake unit files in 31–39 s against 48–65 s. The nine tests that run inside app images stay on the built-in runner.

- Change: `node-tests-on-vitest`
- Status: Done — the plan merged in #909. PR-A (#921) added the shared runner, guard, launcher and codemod and moved the test kit and the media decoder; PR-B (#936) moved contracts; PR-C (#944), PR-D (#950) and PR-E (#955) moved the intake server's unit and policy, integration and functional tests, each with its case list equal to the base's (compared locally for PR-C and from CI reports for PR-D and PR-E); PR-F (#959) removed the codemod and the leftover built-in-runner tooling. The nine tests that run inside app images and one test-kit file stay on the built-in runner.
- Size: L — about 450 test files by codemod, 11 by hand, and the CI shard, report, budget and coverage tooling.
- Prerequisites: None for the shared pieces and small packages. The intake-server work follows the archive of [BI-052](../openspec/changes/archive/2026-12-15-intake-services-and-repositories/), the intake moves of [BI-063](../openspec/changes/archive/2026-12-15-group-source-folders/) and the test changes of [BI-055](../openspec/changes/archive/2026-12-15-inject-the-clock/).
- OpenSpec: [node-tests-on-vitest](../openspec/changes/archive/2026-12-16-node-tests-on-vitest/)

#### BI-066 — Test and coverage obligations

The testing guides say where a test goes, but nothing says which tests a change must ship, and the measured coverage decides nothing. Each source file with logic gets a unit test beside it, files that run SQL, serve routes or start processes also owe an integration or functional test, and a register lists each core flow with the tests that prove it. A checker holds the rules for the five TypeScript packages: today's gaps sit on a list that a file joins only when untested code is moved or renamed into it, and the lines a pull request writes must be run by unit-level tests. Plans name the core flows they touch, and `contracts`, `test-kit` and `media-decoder` move their tests beside the source. Writing the missing tests for existing files is BI-067.

- Change: `test-coverage-obligations`
- Status: In progress
- Size: L — a checker about the size of the placement check, about 67 test files moved, a flow register mapped to the existing tests, planning-guide changes, and a staged move to two required checks, in eight PRs after the plan.
- Prerequisites: None to start. Its last delivery task needs task 4 of [add-test-coverage](../openspec/changes/add-test-coverage/), which is not done.
- OpenSpec: [test-coverage-obligations](../openspec/changes/test-coverage-obligations/)

#### BI-067 — Cover existing source files

BI-066 lists the source files and core flows that lack a required test, reports the files that are under-covered, and writes none of the missing tests. This item works both down: functional tests for core flows that have none, integration tests for data-layer files, and unit tests by area. Its scope is the list as BI-066 leaves it, which is expected to hold several hundred entries, most of them in the intake server.

- Change: `cover-existing-source-files`
- Status: Proposed
- Size: XL — several hundred files across five packages, to be split by area and kind of gap when planned.
- Prerequisites: [BI-066](../openspec/changes/test-coverage-obligations/) through its PR-C and PR-D, so that the gap list holds every kind and the flow register exists. Not satisfied.
- OpenSpec: [cover-existing-source-files](../openspec/changes/cover-existing-source-files/)

### Unassessed

#### BI-069 — Sessions are the only processing mode

Bench Intake built and tested an older one-shot Processing pipeline beside agent sessions, although no instance depended on it. This change removes that pipeline with its worker, runner contracts and research broker, the read paths for stored shapes nothing writes any more, and the `shared-vm-agent/3` cutover drain with the `/2` and `/3` profiles. No fallback is kept: batches holding those rows are cleared with `pnpm dev:wipe-batches` before the app runs, as [database contents](../AGENTS.md#database-contents) allows until real batches exist. It takes over the three leftovers BI-011 listed from BI-040; the effects cutover, the `/6` pipeline and the old-link and old-image guards stay with BI-011.

- Change: `remove-retired-processing-paths`
- Status: Done — plan merged in #1037; tasks 1 to 9 merged in #1045, #1050, #1052, #1055, #1057, #1059, #1060 and #1063, with real-VM qualification of the offline rows and the live-tools rows run on PR-I (the L1 and L3 live rows were left out); specs synced and the change archived in its final PR.
- Size: L — mostly deletion across the intake server, contracts, launcher and frontend, with about 30 test files moved to a session profile, in nine PRs after the plan.
- Prerequisites: None. Coordinates with BI-040 (`save-agent-settings-together`), BI-029 (`capture-agent-raw-output`), BI-042 (`write-to-real-inventree`) and BI-033 (`provision-grants-once`), which touch the same files or requirements: whichever merges second adapts.
- OpenSpec: [remove-retired-processing-paths](../openspec/changes/archive/2026-12-19-remove-retired-processing-paths/)

#### BI-053 — Module public surfaces

On 2026-12-11, intake-server code imported 175 distinct files from other modules, counting static and dynamic imports. `agents` alone imported `processing` internals in 150 places, and no module declares which of its files others may use. After BI-052 puts each module's data behind its services, this extends the same rule to all code: a module's public surface is its `*.service.ts` files and named type and contract files, other modules import nothing else, and the plan decides where BI-052's channel adapters and shared SQL fragments fit. ESLint `no-restricted-imports`, with a legacy list that can only shrink, enforces it, reusing BI-052's per-module setup. BI-052's design lists it as a follow-up under [Risks and open decisions](../openspec/changes/archive/2026-12-15-intake-services-and-repositories/design.md#risks-and-open-decisions).

- Change: `module-public-surfaces`
- Status: Proposed
- Size: Unknown — 175 cross-module import targets on 2026-12-11; many clear as BI-052's owner PRs move code behind services.
- Prerequisites: [BI-052](../openspec/changes/archive/2026-12-15-intake-services-and-repositories/) PR-I (satisfied: merged in #905). It finished moving every module that reaches the database behind services and extended BI-052's per-module ESLint setup to every module, which this item builds on.
- OpenSpec: [module-public-surfaces](../openspec/changes/module-public-surfaces/)

#### BI-054 — Read configuration only at the edges

Fifteen intake-server files read `process.env` although they are neither `config.ts` nor a `main.ts` or `*-main.ts` entry point, for example `agents/shared-vm/tool-client.ts`, `media/decoder-runner.ts` and `execution/supervisor.ts`. This hides settings from tests and from the configuration that `config.ts` validates. The shared guidelines already require dependencies and configuration to be passed explicitly. The goal is to read `process.env` only in `config.ts` and process entry points, pass settings to other code as arguments, and keep it that way with an ESLint `no-restricted-properties` rule. The count goes by file name, so it includes a few entry points with other names, such as `dev/setup.ts`; the plan settles the list.

- Change: `read-config-at-the-edges`
- Status: Proposed
- Size: Unknown — 15 files on 2026-12-11, four of them development tooling under `src/dev/`.
- Prerequisites: None. Coordinates with [BI-052](../openspec/changes/archive/2026-12-15-intake-services-and-repositories/), whose owner PRs move some of the same files: whichever touches a file second adapts.
- OpenSpec: [read-config-at-the-edges](../openspec/changes/read-config-at-the-edges/)

#### BI-055 — Inject the clock

Fifty-three intake-server files, 27 of them in `agents`, read the time directly with `Date.now()`, `new Date()` or `performance.now()` (153 calls), and 19 already take time as an argument in four different shapes, nearly all falling back to the real clock inside the library. BI-041 makes fake timers the rule in unit tests, but enabling them there does not affect a child process or worker, and seeded sequence tests need time they control to replay a seed. Services and domain code read one process-wide `Clock` that has no default, only entry points install the real one, and an ESLint rule refuses direct reads elsewhere. Every read keeps the clock it uses today, so no behaviour changes; the raw-output slicer, which must measure real work, keeps a documented exception. The change extends the `Clock` in `intake-server/src/time/clock.ts` that `isolate-match-sweep` added.

- Change: `inject-the-clock`
- Status: Done — PR-A (#870) and PR-B (#895) built the clock, the rule and the first conversions with the clock passed as an argument. On 2026-12-15 Mitch replaced the argument with a process-wide clock that throws when none is installed: PR-G1 (#903) added it and converted media, PR-G2 (#919) removed the arguments, PR-E (#924) and PR-D (#930) converted the agent and session files, and PR-F (#934) removed the emptied list. Its closing search found direct reads only in the clock module and the slicer's two counted ones. Mitch narrowed the change to the reads on 2026-12-14; deadlines and timers are BI-062's.
- Size: L — 54 source files, their callers and 25 entry points on 2026-12-14, delivered in seven PRs (rule and list, two conversions with the clock as an argument, the process-wide clock, removing the arguments, two more conversions, list removal) and a final archive PR; no product change.
- Prerequisites: None. Coordinates with [BI-041](../openspec/changes/archive/2026-12-12-test-kinds-and-test-kit/), whose test kit and fake-timer rule it complements, with [BI-052](../openspec/changes/archive/2026-12-15-intake-services-and-repositories/), whose owner PRs move some of the same files and whose services take the clock, and with BI-054 (`read-config-at-the-edges`), which names the same entry points.
- OpenSpec: [inject-the-clock](../openspec/changes/archive/2026-12-15-inject-the-clock/)

#### BI-062 — Monotonic deadlines and timers on the clock

Fifty-five intake-server deadlines are measured on the wall clock, so a clock step can stretch or cut a wait; #481 is one of them. BI-055 injects every time read but leaves each on the clock it uses, and leaves timers on the real timer functions, so a manual clock controls readings and not when timers fire. This item extends `Clock.after` with `{ unref }` and `sleep`/`every`/`timeoutSignal` helpers, adds an ESLint timer rule with an independent shrinking `legacyTimers` list, moves deadlines to the monotonic reading and timers onto `clock` one budget at a time, and accelerates the five slowest timer-bound tests (three `allow.json` unit files plus `concurrent-relay-turns` and `stale-slots`).

- Change: `monotonic-deadlines-and-clock-timers`
- Status: Done — plan merged in #942; PR-A to PR-G merged in #943, #981, #980, #990, #997, #992 and #1004, fixing #481. Deadlines are on the monotonic reading, timers are on `clock`, and the `legacyTimers` list is gone. The change is archived (no spec deltas). Open known issues from it: #993, #996, #998, #999, #1000, #1001, #1002 and #1003 (Low).
- Size: L — 60 `legacyTimers` files on `main` (re-scanned after BI-063) plus 9 audited socket/server `.setTimeout` calls across 4 files and \~55 wall-clock deadline reads across `intake-server/src`, in seven delivery PRs (PR-A to PR-G) and an archive PR (PR-Z).
- Prerequisites: [BI-055](../openspec/changes/archive/2026-12-15-inject-the-clock/), satisfied (archived in #935).
- OpenSpec: [monotonic-deadlines-and-clock-timers](../openspec/changes/archive/2026-12-17-monotonic-deadlines-and-clock-timers/)

#### BI-065 — Intake-server logging through Pino

Writing a log line in the intake server means being handed a logger, which is a parameter in 68 source files, and declaring the event in a 115-entry catalogue first. About 15 functions default that parameter to a discard logger, so a forgotten argument loses the record silently. Any file instead imports one Pino logger and calls `log.warn({ …fields }, 'message')`, and each record written during a request carries its ID without anything being passed down. Redaction of auth tokens and keys by value, and bounded error records, stay. The custom logger, the catalogue and the Fastify adapter are removed.

- Change: `log-through-pino`
- Status: Done — plan merged in #923; PR-A to PR-E merged in #947, #951, #953, #954 and #958. The specs are synced and the change is archived. Open known issues from it: #945, #946, #948, #949 and #961 (Low).
- Size: L — one logger module, then a codemod over about 68 source files and the tests that build or pass a logger, in five PRs after the plan.
- Prerequisites: The archive of [BI-055](../openspec/changes/archive/2026-12-15-inject-the-clock/) and the intake moves of [BI-063](../openspec/changes/archive/2026-12-15-group-source-folders/). Coordinates test wiring with [BI-064](../openspec/changes/archive/2026-12-16-node-tests-on-vitest/).
- OpenSpec: [log-through-pino](../openspec/changes/archive/2026-12-16-log-through-pino/)
