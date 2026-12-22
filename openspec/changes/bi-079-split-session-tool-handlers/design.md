# Design assessment

## Context and grounding

The [proposal](proposal.md) maps the file's function groups. The [tool exchange rules](../../../intake-server/src/agents/tools/README.md) (capability scope, inbox acknowledgement, question replacement, evidence checks, publication order) and [Processing authority](../../../intake-server/src/processing/ARCHITECTURE.md) (currentness, provenance, the lot's facts) are the guarantees the split must keep.
Nontrivial: the publication path runs validation, Processing and Capture reads, row locks and writes inside one transaction, in an order the guidelines require to stay visible.

## Goals and constraints

- `sessionTools(context)` keeps its signature and returns the same tool names with the same handlers' behaviour; `tools/server.ts` is untouched apart from imports.
- Each tool's transaction keeps its steps in today's order: capability and session checks, lock order (capture, then job and attempt, then the session row, per the [agent runtime](../../../intake-server/src/agents/ARCHITECTURE.md#resumable-sessions-native-agent2-synthetic-session1)), validation, reads, writes, outbox and events.
- Every refusal keeps its `SessionToolErrorDto` code and message text, because agents act on them.
- No new import from processing into agents. The Processing service built here imports nothing from `agents/`.
- Open TODOs move with their code (for example `TODO(#386)` in `requireCurrentReliance`, until BI-011 PR-G removes the `/6` branch it marks).

## Decisions and alternatives

### Target modules

| Module                                         | Owns                                                                                                                                                                       |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agents/tools/session-envelope.service.ts`     | Resolving a capability to a running session and running a tool's work in its transaction: `withSession`, `withMediaSession`, `withBriefRead`, `withLeadSession`, `requireRunningSession`, `refusalOutput`, `ok`, `validated` |
| `agents/tools/evidence-delivery.service.ts`    | `fetch_evidence`: deliverable versions, bounded images, the per-run image budget, delivery records, `evidenceImageMode`                                                     |
| `agents/tools/image-stage-tools.service.ts`    | `inspect_region`, `match_logo`, `preview_images`: stage checks, plans, rendering and delivery                                                                              |
| `agents/tools/question-tools.service.ts`       | `ask`: building the question, room and replacement checks, envelope sealing and retention, figures and previews                                                           |
| `agents/tools/publication.service.ts`          | `propose`, `propose_images`, `record_observation`, `propose_lot`, `regroup`: the publication transaction, Match holds, stored images, and calls to the reliance service   |
| `processing/proposals/reliance.service.ts`     | Whether what a proposal relies on and cites is still current and admissible for its input: `requireCurrentReliance`, `requireOwnObservationSet`, `refuseExamineReliance`, `refuseRelyingOnRetired`, `refuseRemovedSources`, `refuseRemovedVersions` |
| `agents/tools/handlers.service.ts`             | `sessionTools`: the registry, each entry naming its module's handler                                                                                                       |

**The rule for what moves to Processing:** a check moves when it decides, from retained Processing, Capture or media facts, whether something a proposal relies on or cites is still current or admissible for the lot and input. Two kinds stay with the tool:

- Checks of the call's own arguments (shape, storable text, repeated recipes, uncited recipe sources, accepted web pages, room for another question): `refuseUnreliedReferences`, `refuseUnlistedValuePages`, `refuseUnacceptedWebPages`, `requireOwnMarkings`.
- Checks of what the session was given: `requireDeliveredSources` with `deliveredSourcePredicate` and `deliveredPages` read the worker's in-memory record of delivered media (`SessionToolContext.deliveredMedia`) and the session's inbox, which agents own. They stay in `publication.service.ts`.

The implementer confirms each check against the rule in task 3.1 and records any departure in `notes.md`.

### Refusals cross the boundary as values

The reliance service does not throw `ToolRefusal`. It returns `RelianceRefusal | null`, where `RelianceRefusal` is `{ code, message, path? }` with `code` drawn from the same contract type the tool refusal uses (`SessionToolErrorDto` in `@invimport/contracts`). `publication.service.ts` calls it and, on a refusal, calls `refuse(code, message)` at the same point in the transaction the old throw happened.
Rejected: throwing a Processing error type and catching it in the tool layer. A catch-and-rethrow would sit around SQL and could swallow an infrastructure failure as a refusal, which the [patterns to avoid](../../../CODE_GUIDELINES.md#patterns-to-avoid) forbid.

### SQL the reliance service runs

The service reads through existing services where they exist (`notCurrent` in `processing/identity-basis.service.ts`, the Capture reads in `capture/reads.service.ts`). `selectReplacedNote` and `selectRemovedSources` in `agents/tools/evidence-reads.repository.ts` read Processing, Capture and media tables; they move to a repository the [ownership rules](../../../intake-server/CODE_GUIDELINES.md#services-and-repositories) allow (a joined read in the module that runs it, so a Processing repository) and `table-ownership.json`'s `joined` entries are updated with them. The statements' text does not change.

### Move code verbatim

As in [`bi-078-split-session-bridge-by-service`](../bi-078-split-session-bridge-by-service/design.md#move-code-verbatim-pass-state-explicitly), function bodies move unchanged so review can use `git diff --color-moved` and the [written-lines rule](../../../TESTING.md#written-lines-are-covered) counts them as moved. The written lines are the new signatures, the refusal mapping and the registry entries; their unit tests are listed below.

### Rejected alternatives

- **One file per tool.** Seventeen files, many sharing the publication or session envelope helpers, which would then need a shared module anyway. Grouping by responsibility keeps shared helpers with their one owner.
- **Moving publication itself to Processing.** Publication also writes the outbox and answers the tool, which are agents' responsibilities; only the currentness decision is Processing's.

## State, authority and failure behavior

No persisted state is added or changed, so no field lifecycle table is needed. `SessionToolContext` (pool, config, image budget map, delivered-media record, status interval) is passed to each module's handlers as today; the image budget stays a per-worker in-memory `Map` owned by the context and is reserved and released only by `evidence-delivery.service.ts`.

Authority is unchanged: a capability resolves only for a running session; each tool rechecks it under the locks; a session cannot approve or dispatch inventory effects. Failure classification is unchanged: refusals are typed, infrastructure failures propagate as today (`session_tool_failed`).

## Verification strategy

Existing tests pin each module and run unchanged:

| Module                   | Tests                                                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Session envelope         | `tools/server.refusal.integration.test.ts`, `tools/activity.service.integration.test.ts`, every handler suite                                                                                                             |
| Evidence delivery        | `handlers.service.evidence-bounds.integration.test.ts`, `session-photo-views.integration.test.ts`, `media/session-photo-view-crops.integration.test.ts`, `shared-vm/shared-vm-tool-images.functional.test.ts`         |
| Image stage tools        | `image-tools.service.functional.test.ts`, `tests/agents/image-tools.dispatcher.functional.test.ts`                                                                                                                       |
| Questions                | `handlers.service.asks.integration.test.ts`, `tests/agents/question-figures.integration.test.ts`                                                                                                                         |
| Publication and reliance | `handlers.service.evidence-citations.integration.test.ts`, `tests/processing/identify.integration.test.ts`, `tests/processing/stage-outputs-publication.integration.test.ts`, `tests/media/media-removal-processing.integration.test.ts`, `tests/records/records-proposed.integration.test.ts`, `review/match/match-gate.service.identity-work.integration.test.ts`, `synthetic-lead.sequence.test.ts` |

New tests:

- Unit tests beside each new module for its pure parts, with expected values written out by hand: `evidenceImageMode` and the budget reserve/release arithmetic; the image tool plans (`inspectRegionPlan`, `matchLogoPlan`, `previewImagesPlan`); `askOf` and `withConflictShown`; the argument and delivery checks that stay in publication; the reliance service's pure helpers (such as `carriesIdentity`, `reliesOnOwnSet` and the source partitioning in `requireCurrentReliance`) and its mapping to `RelianceRefusal`, each refusal next to an accepted control.
- An integration test of `processing/proposals/reliance.service.ts` against PostgreSQL for each refusal reason it can return (stale proposal, moved Match outcome, changed observation, replaced note, retired lot, moved observation set, removed evidence), plus a current proposal that passes.
- A unit test of the registry: `sessionTools` returns exactly today's tool names, written out by hand.

These fill `handlers.service.ts`'s unit-test gap. Locally each PR runs the fast suite, typecheck, `pnpm lint:readability`, `pnpm format:check`, `pnpm test:obligations`, the ownership policy test (`tests/db/table-ownership.policy.test.ts`), and the integration and functional files in its rows through `pnpm db:intake test:files`. Full tiers run in CI.

Core flows touched: none in behaviour; their flow tests are the evidence, unchanged:

- `processing-images`: `src/agents/tools/image-tools.service.functional.test.ts`, `tests/agents/image-tools.dispatcher.functional.test.ts`.
- `processing-rework` (reliance and staleness): `src/agents/tools/image-tools.service.functional.test.ts`, `tests/processing/facts-identity-sequence.integration.test.ts`.
- `agent-question-answer` (questions): `src/agents/session/sessions.service.functional.test.ts`, `tests/agents/session-worker.functional.test.ts`.
- `processing-examine` (lead tools): `src/agents/session/examine-lead.integration.test.ts`, `tests/processing/stage-briefs.functional.test.ts`.

## Migration, rollout and recovery

No migration, data change or runner image refresh. `table-ownership.json` changes only where a statement moves repository. Rollback is reverting the PR.

## Risks and open decisions

- **Ordering.** The split must not move code that pending changes delete or rewrite:
  - BI-077 changes photo delivery and release for the synthetic bridge on `/7` (evidence delivery), and BI-011 PR-G removes the `/6` branches. PR-A starts after BI-077 merges and moves its four `/6` comparisons unchanged; PR-B and PR-C start after BI-011 PR-G.
  - BI-071 PR-B changes `publish` and the ask dedupe; BI-072 adds a `flag` tool and per-value reliance; `revalidate-stale-lots-in-session` adds `close_question`, keeping an earlier output, and changes `publish`'s refusal and `requireDeliveredSources`. PR-B (questions) waits for BI-071 PR-B and `revalidate-stale-lots-in-session` PR-C; PR-C (publication and reliance) waits for BI-072 PR-E and `revalidate-stale-lots-in-session` PR-D.
  - BI-034 task 7 changes write tools' outcome reports; whichever lands second rebases.
- **Hidden order inside a transaction.** Moving a check to another module could move it before or after a lock. The verbatim move keeps each call at its site; review checks the order of calls in each publication transaction against the old file.
- **Ownership map churn.** Moving `evidence-reads.repository.ts` statements changes `joined` entries, a design change the policy test enforces; the PR lists each moved entry.
- **Decided (Mitch, 2026-12-22):** keep the planned order after the three feature changes; priority Medium.
