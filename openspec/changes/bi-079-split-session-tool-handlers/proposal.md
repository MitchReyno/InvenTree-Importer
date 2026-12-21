# Change proposal

## Problem and intended outcome

`intake-server/src/agents/tools/handlers.service.ts` is 3,532 lines with 82 top-level function declarations (measured on `main` at `894db3ed`, 2026-12-22). `sessionTools` alone runs from line 2925 to the end, about 608 lines, and builds every tool's handler inline.
The file mixes five responsibilities: the tool transport and session envelope, evidence image delivery with its per-run byte budget, the image tools, question publication with replacement and previews, and proposal publication with the checks that decide whether a proposal's sources and reliance are current.
The last group belongs to Processing: [Processing authority](../../../intake-server/src/processing/ARCHITECTURE.md#stable-identity-and-per-lot-successors) names `requireOwnObservationSet` and `refuseExamineReliance` as the rules for the lot's facts, and its [provenance section](../../../intake-server/src/processing/ARCHITECTURE.md#media-locking-and-retained-provenance) owns what a proposal's sources must bind. Today those rules live in the agents tool layer.
The file had 42 commits in the three months to 2026-12-22 (following its rename from `handlers.ts` on 2026-12-15), and three planned features (BI-071, BI-072, `revalidate-stale-lots-in-session`) each change it again.

The outcome is a tool registry that maps each tool name to a short handler, modules for each responsibility under `agents/tools/`, and a Processing service that decides whether what a proposal relies on is still current, which the publication path calls. Checks of what the session was given stay in agents. Behaviour does not change: the same tool names, arguments, results, refusal reasons and messages, transaction boundaries, lock order and events.

## Change identity and linked items

- Canonical change name: `bi-079-split-session-tool-handlers`, used in the directory, every delivering branch and every commit and PR subject.
- Related changes:
  - [`bi-053-module-public-surfaces`](../bi-053-module-public-surfaces/) (BI-053, a brief) owns the agents↔processing import cycle and the rule that modules import only each other's services and named types. This change removes some agents→processing internal imports and adds no processing→agents import; it does not add the lint rule. Kept separate because BI-053 covers every module's 175 cross-module import targets and is unplanned, while this change is one file's decomposition; folding it in would hold this work behind that plan.
  - [`bi-077-move-agent-profiles-to-stage-inputs`](../bi-077-move-agent-profiles-to-stage-inputs/) (BI-077) changes photo delivery and release for the synthetic bridge on `/7` through this file; [`bi-011-remove-unused-legacy-code`](../bi-011-remove-unused-legacy-code/) (BI-011) then removes the `/6` branches (23 comparisons with `'bench-intake-input/7'` today).
  - [`bi-071-decide-fields-from-confidence`](../bi-071-decide-fields-from-confidence/) PR-B (`publish` and the ask dedupe), [`bi-072-notify-sessions-of-overrides`](../bi-072-notify-sessions-of-overrides/) (a `flag` tool, publication reliance per value) and [`revalidate-stale-lots-in-session`](../revalidate-stale-lots-in-session/) (`close_question`, keeping an earlier output, `publish`'s refusal and `requireDeliveredSources`) all change this file.
  - [`bi-034-catch-version-skew-early`](../bi-034-catch-version-skew-early/) task 7 changes what write tools report about uncertain outcomes.
  - Siblings: [`bi-078-split-session-bridge-by-service`](../bi-078-split-session-bridge-by-service/), [`bi-080-split-session-turn-and-worker-start`](../bi-080-split-session-turn-and-worker-start/), [`bi-081-split-processing-workspace-batch-and-app`](../bi-081-split-processing-workspace-batch-and-app/).

## Current behavior and evidence

Function groups in `handlers.service.ts` at `894db3ed`:

| Lines       | Responsibility                    | Functions (examples)                                                                                                                                                                 |
| ----------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 197–702     | Evidence image delivery           | `evidenceImageMode`, `deliverableVersions`, `boundedImage`, `fetchEvidenceImage`, `recordMediaDelivery`, `reserveImageBudget`, `releaseImageBudget`, `finishEvidenceFetch`          |
| 703–1112    | Session envelope                  | `validated`, `withMediaSession`, `withSession`, `requireRunningSession`, `withBriefRead`, `withLeadSession`, `refusalOutput`, `ok`                                                   |
| 1113–2083   | Publication and its checks        | `publishedProposal`, `currentMatch`, `refuseHeldLot`, `storeProposalImages`, `requireDeliveredSources`, `requireCurrentReliance`, `requireOwnObservationSet`, `refuseExamineReliance`, `requireOwnMarkings`, `requireRoom`, `requireReplaceable` |
| 2084–2568   | Questions and previews            | `askOf`, `replaceQuestion`, `sealSessionEnvelope`, `retainSessionMessage`, `queuePreviews`, `storeQuestionFigures`, `previewState`, `previewOutput`                                   |
| 2569–2924   | Image tools                       | `requireImageToolStage`, `runImageTool`, `renderAndDeliver`, `inspectRegionPlan`, `matchLogoPlan`, `previewImagesPlan`                                                               |
| 2925–3532   | Registry                          | `sessionTools`: `read_batch`, `read_lot`, `read_guide`, `read_vocabulary`, `record_observation`, `propose_lot`, `regroup`, `status`, `reply`, `read_inbox`, `propose`, `ask`, `fetch_evidence`, `inspect_region`, `match_logo`, `preview_images`, `propose_images` |

- `requireCurrentReliance` (line 1681) reads Processing (`notCurrent` in `processing/identity-basis.service.ts`) and Capture (`changedObservation`, `movedLot`, `anyLotRetired`, `reliesOnMovedOutcome` through `capture/reads.service.ts`) and the agents repository `evidence-reads.repository.ts` (`selectReplacedNote`), then refuses through `refuse()` from `agents/tools/refusal.ts`. Processing in turn imports `agents/tools/refusal.ts`.
- **The cycle, counted over non-test source files:** 55 agents files import 38 distinct processing files; 20 processing files import 16 distinct agents files, including `agents/resolve-selection.ts` (5 importers), `agents/session/session-list.repository.ts` (`processing/jobs/jobs.repository.ts`), `agents/settings.service.ts`, `agents/instructions.service.ts` and `agents/tools/refusal.ts`.
- **Importers of the file:** `tools/server.ts` (`sessionTools`) and `session/session-worker-main.ts` (`evidenceImageMode`), plus 26 test and support files.
- **Tests that pin behaviour:** `handlers.service.asks`, `.evidence-bounds` and `.evidence-citations` integration tests; `session-photo-views`, `history.service`, `history.service.briefs`, `activity.service` integration tests; `image-tools.service` functional test; `synthetic-lead.sequence.test.ts`; and under `tests/`: `agents/question-figures`, `agents/image-tools.dispatcher`, `processing/identify`, `processing/stage-outputs-publication`, `media/media-removal-processing`, `records/records-proposed`. `handlers.service.ts` is on the unit-test gap list.

## Scope and non-goals

In scope:

- Split the file into modules by responsibility under `agents/tools/`, with `handlers.service.ts` keeping `sessionTools` as a registry whose entries call named handlers.
- Move the checks that decide whether what a proposal relies on and cites is still current and admissible for its input into `processing/proposals/reliance.service.ts`, returning a typed refusal that the tool layer turns into today's tool refusal, so the moved rules import nothing from agents. (`processing/match/identity-work.service.ts` still imports `ToolRefusal`; that edge stays with BI-053.)
- Colocated unit tests for each new module's pure logic, and integration tests through the existing suites for the SQL paths.
- Update `agents/tools/README.md`, `processing/ARCHITECTURE.md`, `agents/stages.md` and `docs/tech-debt.md` where they name moved functions.

Non-goals:

- Any behaviour change, including refusal messages agents read.
- Breaking the rest of the agents↔processing cycle (`resolve-selection.ts`, `session-list.repository.ts`, settings and instructions services): BI-053.
- Removing `/6` branches (BI-011) or changing reliance rules (BI-071, BI-072, `revalidate-stale-lots-in-session`).

Behaviour preserving: `skip_specs: true`.

## Reuse and dependency assessment

| Option and relevant version                                             | Goal fit and strengths                                                               | Limitations, risks and total adoption cost                                                       | Primary evidence and date checked                                                         | Unknowns / proof of fit                                       |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Split by responsibility, rules into a Processing service (recommended) | Matches the documented owners; each new feature touches one module                  | Moves many lines while three features plan edits to the same file                               | `processing/ARCHITECTURE.md`, `agents/tools/README.md`, the plans of BI-071, BI-072 and `revalidate-stale-lots-in-session`, 2026-12-22 | How cleanly the reliance checks separate from tool transport  |
| Fold the whole hot spot into BI-053                                     | One owner for every cross-module import                                              | BI-053 is an unplanned brief over every module; the decomposition would wait for it             | `openspec/changes/bi-053-module-public-surfaces/.openspec.yaml`                          | Not applicable                                                |
| Split the file only, leave the rules in agents                          | Smaller change                                                                       | Keeps Processing-owned rules in the tool layer                                                   | `processing/ARCHITECTURE.md`                                                              | Not applicable                                                |

No external package is relevant; MCP transport stays on the existing SDK through `tools/server.ts`.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: a behaviour-preserving refactor.

## Impact and dependencies

- **Code:** `agents/tools/handlers.service.ts` and new modules beside it; a new `processing/proposals/reliance.service.ts` with whatever repository reads it needs moving into Processing's or Capture's repositories by the [ownership rules](../../../intake-server/CODE_GUIDELINES.md#services-and-repositories); `agents/session/session-worker-main.ts` imports `evidenceImageMode` from its new module.
- **Docs:** as listed in scope.
- **State:** none persisted. `SessionToolContext.imageBudget` (in-memory, per worker) keeps its meaning and owner.
- **Ordering:** see the design.

## Open decisions and assumptions

- **Open (for Mitch): land before or after the three feature changes.** BI-071 PR-B, BI-072 and `revalidate-stale-lots-in-session` each plan edits by line in this file. The plan sequences the split after the parts they touch (design, "Ordering"). The alternative is to land PR-A and PR-B first so they add to smaller files, at the cost of rebasing their plans' line references. Recommendation: keep the plan's order for publication and questions; land PR-A (evidence and image tools), which they do not touch, as soon as BI-077 and BI-011's `/6` removal allow.
- **Open (for Mitch):** priority, proposed Medium.
- **Assumption:** BI-011 removes the `/6` branches before PR-C; if not, PR-C moves them unchanged.
