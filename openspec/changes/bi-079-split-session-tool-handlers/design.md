# Design assessment

## Context and grounding

The [proposal](proposal.md) maps the file's function groups. The guarantees the split must keep are the [tool exchange rules](../../../intake-server/src/agents/tools/README.md): capability scope, inbox acknowledgement, question replacement, removal rechecked on every read, and publication order.
This is nontrivial because the helpers call each other across those groups (traced below), and the publication path runs validation, reads, locks and writes in one transaction whose order must stay visible.

## Goals and constraints

- `sessionTools(context)` keeps its signature, tool names and inline per-tool orchestration; `tools/server.ts` changes only its imports.
- Each tool's transaction keeps its steps in today's order. The lock order is capture, then job and attempt, then the session row, as the [agent runtime](../../../intake-server/src/agents/ARCHITECTURE.md#resumable-sessions-native-agent2-synthetic-session1) describes.
- Every refusal keeps its `ToolRefusal` code, message and issue list, because agents act on them.
- Every check keeps throwing at the point it throws today: no check is turned into a returned value.
- Open TODOs move with their code; for example `TODO(#386)` moves with `requireCurrentReliance` until BI-011 PR-G removes the `/6` branch it marks.

## Decisions and alternatives

### Moving reliance checks into Processing: dropped

The first plan moved the proposal currentness checks into a Processing service returning `{ code, message, path? }`. Review round 1 showed that this does not earn its cost:

- **Lost issue data.** The checks throw `ToolRefusal` with structured issues (`handlers.service.ts:1435`, `relianceRefusal` at `:1803`). `refusalOutput` returns these after rollback, and `examine-facts.integration.test.ts` and `stage-outputs-stale-identities.integration.test.ts` assert them. A returned value either loses those issues or rebuilds `ToolRefusal` in Processing's terms.
- **Callers outside publication.** `refuseRemovedVersions` is called from evidence fetching (`:390`), the final image checks (`:668`, `:2631`) and question evidence (`:2149`). Turning it into a returned value would need a mandatory adapter at each of those sites, and a missed site would let removed evidence through.
- **Import direction.** Processing cannot throw the tool layer's `ToolRefusal` without importing `agents/tools/refusal.ts`.

The checks therefore stay in the tool layer, throwing as today. The module boundary between agents and Processing stays with BI-053.

### Registry stays orchestration

`sessionTools` keeps each tool's orchestration inline, so one place shows the order of checks, locks and writes for that tool. This covers every tool, including `read_batch`, `read_lot`, `read_guide`, `read_vocabulary`, `status`, `reply` and `read_inbox` (`:3098–3333`).
The split moves the helper functions it calls. Moving each tool's body into a named handler was dropped: the bodies close over `context` and would be rewritten, not moved, which adds risk without separating any responsibility.

### Target modules, lowest layer first

All files live in `agents/tools/`. Each module imports only modules above it in this table.

| Layer | Module | Owns |
| --- | --- | --- |
| 0 | `session-tool-context.ts` | `SessionToolContext` (type) and the constants several modules share: `SESSION_IMAGE_BUDGET_BYTES`, `AGENT_IMAGE_LONG_EDGE`, `AGENT_IMAGE_MAX_BYTES`, `LEAD_PREVIEW_LONG_EDGE`, `JPEG_QUALITIES` and `SCALE_DECIMALS` |
| 1 | `evidence-scope.service.ts` | What a session may see and whether it is still there: `deliverableVersions`, `refuseRemovedVersions`, `refuseRemovedSources`, `requireLiveMediaLot`, `deliveredPages`, `deliveredSourcePredicate` |
| 2 | `session-envelope.service.ts` | The transaction wrappers and results: `validated`, `ok`, `principalPending`, `groupLotCurrent`, `requireRunningSession`, `refusalOutput`, `batchStream`, `shareBatchStream`, `withSession`, `withMediaSession`, `lotForEvidence`, `withBriefRead`, `hasBrief`, `withLeadSession`, `queueSuccessors`, `publicationLot`, `subjectIdPattern` |
| 2 | `session-messages.service.ts` | Retained session messages: `sealSessionEnvelope`, `retainSessionMessage`, `requireRoom`, `requireReplaceable` and `MAX_SESSION_ENVELOPE_BYTES` |
| 3 | `image-delivery.service.ts` | Handing images to the session: `evidenceImageMode`, `boundedImage`, the per-run budget (`imageBudgetApplies`, `reserveImageBudget`, `releaseImageBudget`), `recordMediaDelivery`, `fetchEvidenceImage`, `finishEvidenceFetch` and `finishImageTool` |
| 4 | `image-stage-tools.service.ts` | `inspect_region`, `match_logo` and `preview_images`: `IMAGE_TOOLS_AT_ONCE`, `IMAGE_TOOL_STAGES`, `DEFAULT_GRID_PREVIEW_WIDTH`, `DEFAULT_LOGO_CANDIDATES`, `requireImageToolStage`, `runImageTool`, `readPages`, `renderAndDeliver` and the three plans |
| 4 | `question-tools.service.ts` | `ask`: `askOf`, `withConflictShown`, `requireNamedEvidence`, `replaceQuestion`, `requireFigures`, `requirePreviewRelay`, previews (`queuePreviews`, `storeQuestionFigures`, `settledPreviews`, `previewState`, `previewOutput`), `beforeDeadline`, `LATE`, `QUESTION_REASON_MAX_CHARACTERS` and the `FIGURE_PREVIEW_*` constants |
| 4 | `publication.service.ts` | Every proposal check and write helper: `publishedProposal`, `imagesProposal`, `recordPublishedUnder`, `currentMatch`, `refuseHeldLot`, `requireLotScope`, `refuseUncitedRecipeSources`, `refuseRepeatedRecipes`, `refuseUnstorableText`, `storeProposalImages`, `refuseRelyingOnRetired`, `proposalStale`, `leadEstimate`, `refuseStageEstimate`, `refuseUnacceptedWebPages`, `requireDeliveredSources`, `requireCurrentReliance`, `carriesIdentity`, `reliesOnOwnSet`, `relianceRefusal`, `requireOwnObservationSet`, `refuseExamineReliance`, `refuseUnreliedReferences`, `valuePages`, `refuseUnlistedValuePages`, `markedObservations` and `requireOwnMarkings` |
| 5 | `handlers.service.ts` | `sessionTools`: the registry and each tool's orchestration |

`requireLiveMediaLot` and `deliveredPages`/`deliveredSourcePredicate` sit in layer 1 because the envelope, image delivery, questions and publication all use them. `sealSessionEnvelope`, `requireRoom` and `retainSessionMessage` sit in layer 2 because both `ask` and `propose` use them.

### Moved-code contracts

These were traced from the code at `765e9c8a`. Each PR re-traces its rows first.

**A. Inputs and shared state.**
- **Worker-wide context.** `SessionToolContext` is created once per worker and passed to `sessionTools`. It holds `deliveredMedia`, `imageBudget` and `imageToolsRunning`.
  - `deliveredMedia` is written by `recordMediaDelivery` and read by `deliveredPages`.
  - `imageBudget` is reserved and released only by the budget functions.
  - `imageToolsRunning` is the worker-wide concurrency counter. `runImageTool` increments it and releases it in its `finally` (`:2709–2719`).
  - Each moved function keeps receiving `context` as its argument. No module keeps a copy of any of it.
- **Per-call values.** Values local to a tool call are passed as arguments, as today: the principal, the client, the transaction's `refused` callback and the stream.
- **Module constants** move with their one user, or to layer 0 when several modules use them.

**B. Failure contract.**
- Every check keeps throwing `ToolRefusal` (through `refuse`, `relianceRefusal` or `new ToolRefusal(code, message, issues)`) inside the same transaction, at the same point.
- `withSession`, `withMediaSession`, `withLeadSession` and `withBriefRead` keep catching it and returning `refusalOutput`, with the issue list and the rollback. `withBriefRead` reads under repeatable read without row locks and retains its result after commit. `withLeadSession` takes its locks in the order at `:1029–1103`. The two are moved, not merged.
- Image tools' `refused(...)` results (for example `capacity_reached`) stay as returned outputs, as today.

**C. Dependency direction.** The layers above have no upward call. Each PR moves a whole layer, or more, before anything that depends on it, so no PR leaves a moved module importing from `handlers.service.ts`:

| After | Moved | Still in `handlers.service.ts` |
| --- | --- | --- |
| PR-A | Layers 0 to 4 for images: context, evidence scope, envelope, messages, image delivery, image stage tools | Questions, publication, registry |
| PR-B | Questions | Publication, registry |
| PR-C | Publication | Registry |

Messages move in PR-A because both later layers use them. The call graph was checked by script over every top-level declaration's body, comments excluded: no module calls one in a higher layer or a sibling in its own layer 4; the layer 4 modules share only layer 0 constants. Comment mentions of other names (for example `IMAGE_TOOLS_AT_ONCE` in the context interface's comment) are not calls.

**D. Order.** Function bodies move verbatim, so the call order inside each transaction does not change. The registry is untouched, so the order between checks does not change either.

**E. Registries.**
- `table-ownership.json` names `evidence-reads.repository.ts` and the other repositories, not this file. No SQL moves, so no entry changes.
- `gaps.txt` lists `handlers.service.ts` as a unit-test gap. The entry stays while the registry has no unit test; the new modules ship their own.
- New modules that run SQL owe integration coverage. Each gets a `testedBy` entry in `tooling/test-obligations/register.json` naming the existing suite that reaches it (rows below). `pnpm test:obligations` checks each entry.
- `session-worker-main.ts` imports `evidenceImageMode` from its new module (PR-A). BI-080's worker PR touches the same import; whichever lands second rebases.

### Move code verbatim

As in [`bi-078-split-session-bridge-by-service`](../bi-078-split-session-bridge-by-service/design.md#move-code-verbatim-pass-state-explicitly), bodies move unchanged so review can use `git diff --color-moved` and the [written-lines rule](../../../TESTING.md#written-lines-are-covered) counts them as moved.

### Rejected alternatives

- **One file per tool.** Seventeen files sharing the envelope and evidence helpers; the layers above already give each shared helper one owner.
- **Reliance checks in Processing.** Dropped (above).

## State, authority and failure behavior

No persisted state is added or changed, so no field lifecycle table is needed. Authority is unchanged: a capability resolves only for a running session; each tool rechecks it under its locks; removal is rechecked on every read and before every image leaves.

## Verification strategy

Existing tests pin each module and run unchanged:

| Module | Tests (also the `testedBy` suite for SQL-running modules) |
| --- | --- |
| Evidence scope, envelope | `handlers.service.evidence-bounds`, `tools/server.refusal`, `tools/activity.service` integration tests |
| Messages and questions | `handlers.service.asks.integration.test.ts`, `tests/agents/question-figures.integration.test.ts` |
| Image delivery | `handlers.service.evidence-bounds`, `session-photo-views`, `media/session-photo-view-crops` integration tests; `shared-vm/shared-vm-tool-images.functional.test.ts` |
| Image stage tools | `image-tools.service.functional.test.ts`, `tests/agents/image-tools.dispatcher.functional.test.ts` |
| Publication | `handlers.service.evidence-citations` integration test; `tests/processing/examine-facts`, `stage-outputs-stale-identities`, `identify`, `stage-outputs-publication`, `tests/media/media-removal-processing`, `tests/records/records-proposed` integration tests; `review/match/match-gate.service.identity-work.integration.test.ts`; `synthetic-lead.sequence.test.ts` |

New unit tests go beside each module and cover its pure parts, with expected values written out by hand:

- `evidenceImageMode` and the budget arithmetic;
- the three image tool plans;
- `askOf` and `withConflictShown`;
- the argument checks in publication, and the pure reliance helpers (`carriesIdentity`, `reliesOnOwnSet`, `valuePages`), each refusal next to an accepted control and asserting the full issue list.

Locally each PR runs:

- the fast suite and typecheck;
- `pnpm lint:readability`, `pnpm format:check` and `pnpm test:obligations`;
- the integration and functional files in its rows, through `pnpm db:intake test:files`.

Full tiers run in CI.

Core flows touched: none in behaviour. Their flow tests are the evidence, unchanged:

- `processing-images`: `src/agents/tools/image-tools.service.functional.test.ts`, `tests/agents/image-tools.dispatcher.functional.test.ts`.
- `processing-rework`: `src/agents/tools/image-tools.service.functional.test.ts`, `tests/processing/facts-identity-sequence.integration.test.ts`.
- `agent-question-answer`: `src/agents/session/sessions.service.functional.test.ts`, `tests/agents/session-worker.functional.test.ts`.
- `processing-examine`: `src/agents/session/examine-lead.integration.test.ts`, `tests/processing/stage-briefs.functional.test.ts`.

## Migration, rollout and recovery

No migration, data change or runner image refresh. Rollback is reverting the PR.

## Risks and open decisions

- **Ordering.**
  - BI-077's host profile PR adds a web-source refusal for host sessions to the publication checks here, which only PR-C moves; PR-C re-traces them and moves the rule with them. BI-077 keeps `requirePreviewRelay` and adds its release helper in `tools/server.ts`. PR-A therefore waits for nothing.
  - BI-011 PR-G removes the `/6` branches. PR-A moves its four `/6` comparisons unchanged, and PR-B and PR-C start after PR-G.
  - BI-071 PR-B changes `publish` and the ask dedupe. BI-072 adds a `flag` tool and per-value reliance. `revalidate-stale-lots-in-session` adds `close_question` and changes `publish`'s refusal and `requireDeliveredSources`.
  - Because of those three, PR-B waits for BI-071 PR-B and `revalidate-stale-lots-in-session` PR-C, and PR-C waits for BI-072 PR-E and `revalidate-stale-lots-in-session` PR-D. A new helper those changes add goes into its layer's module when the matching PR re-traces.
  - BI-034 task 7 changes the write tools' outcome reports; whichever lands second rebases.
- **Hidden order inside a transaction.** The verbatim move keeps each call at its site. Review compares each tool's orchestration in the registry, which does not change.
- **Decided (Mitch, 2026-12-22):** keep the planned order after the three feature changes; priority Medium.
