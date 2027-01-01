# Design assessment

## Context and grounding

The [proposal](proposal.md) maps the file's function groups. The guarantees the split must keep are the [tool exchange rules](../../../intake-server/src/agents/tools/README.md): capability scope, inbox acknowledgement, question replacement, removal rechecked on every read, and publication order.
This is nontrivial because the helpers call each other across those groups (traced below), and the publication path runs validation, reads, locks and writes in one transaction whose order must stay visible.

## Goals and constraints

- `sessionTools(context)` keeps its signature, tool names and inline per-tool orchestration; `tools/server.ts` changes only its imports.
- Each tool's transaction keeps its steps in today's order. The lock order is capture, then job and attempt, then the session row, as the [agent runtime](../../../intake-server/src/agents/ARCHITECTURE.md#resumable-sessions) describes.
- Every refusal keeps its `ToolRefusal` code, message and issue list, because agents act on them.
- Every check keeps throwing at the point it throws today: no check is turned into a returned value.
- Open TODOs move with their code; for example the #386 marker moves with `requireCurrentReliance` until BI-011 PR-G removes the `/6` branch it marks.

## Decisions and alternatives

### Moving reliance checks into Processing: dropped

The first plan moved the proposal currentness checks into a Processing service returning `{ code, message, path? }`. Review round 1 showed that this does not earn its cost:

- **Lost issue data.** The checks throw `ToolRefusal` with structured issues (`handlers.service.ts:1435`, `relianceRefusal` at `:1803`). `refusalOutput` returns these after rollback, and `handlers.service.facts.integration.test.ts` and `currentness.service.stale-identities.integration.test.ts` assert them. A returned value either loses those issues or rebuilds `ToolRefusal` in Processing's terms.
- **Callers outside publication.** `refuseRemovedVersions` is called from evidence fetching (`:390`), the final image checks (`:668`, `:2631`) and question evidence (`:2149`). Turning it into a returned value would need a mandatory adapter at each of those sites, and a missed site would let removed evidence through.
- **Import direction.** Processing cannot throw the tool layer's `ToolRefusal` without importing `agents/tools/refusal.ts`.

The checks therefore stay in the tool layer, throwing as today. The module boundary between agents and Processing stays with BI-053.

### Registry stays orchestration

`sessionTools` keeps each tool's orchestration inline, so one place shows the order of checks, locks and writes for that tool. This covers every tool, including `read_batch`, `read_lot`, `read_guide`, `read_vocabulary`, `status`, `reply` and `read_inbox` (`:3098–3333`).
The split moves the helper functions it calls. Moving each tool's body into a named handler was dropped: the bodies close over `context` and would be rewritten, not moved, which adds risk without separating any responsibility.

### Target modules, lowest layer first

All files live in `agents/tools/`. Each module imports only modules in lower layers. The table gives each module's responsibility, with anchor functions for orientation; it is not a full list.

| Layer | Module                         | Owns                                                                                                                                           |
| ----- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `session-tool-context.ts`      | Types and constants shared across modules: `SessionToolContext`, `SessionToolOutput`, the delivered-media types and the image limits           |
| 1     | `evidence-scope.service.ts`    | What a session may see and whether it is still there (`deliverableVersions`, `refuseRemovedVersions`, `requireLiveMediaLot`, `deliveredPages`) |
| 2     | `session-envelope.service.ts`  | Transaction wrappers and results (`withSession`, `withMediaSession`, `withBriefRead`, `withLeadSession`, `refusalOutput`)                      |
| 2     | `session-messages.service.ts`  | Retained session messages (`sealSessionEnvelope`, `retainSessionMessage`, `requireRoom`, `requireReplaceable`)                                 |
| 3     | `image-delivery.service.ts`    | Handing images to the session and the per-run budget (`evidenceImageMode`, `fetchEvidenceImage`, `finishEvidenceFetch`, `finishImageTool`)     |
| 4     | `image-stage-tools.service.ts` | `inspect_region`, `match_logo` and `preview_images` (`runImageTool` and the plans)                                                             |
| 4     | `question-tools.service.ts`    | `ask`, question replacement and previews                                                                                                       |
| 4     | `publication.service.ts`       | Every proposal check and write helper                                                                                                          |
| 5     | `handlers.service.ts`          | `sessionTools`: the registry and each tool's orchestration                                                                                     |

**Placement rule.** Each declaration goes to the module whose responsibility it serves. A declaration used by more than one module goes to the lowest layer below all of its users; types and constants usually land in layer 0. No module imports a sibling in its own layer, and none imports `handlers.service.ts`. Each PR's first task derives the placement of every declaration it moves from the code (below).

### Invariants the split must keep

- **Each tool's orchestration stays in `sessionTools`,** including the read tools, so one place shows each tool's checks, locks and writes in order.
- **Each refusal and result keeps its place and form.** A check that throws `ToolRefusal` today (through `refuse`, `relianceRefusal` or `new ToolRefusal(code, message, issues)`) throws it from the same point. Most points are inside a transaction; some are not, such as `withLeadSession`'s capability, principal and writer-pool refusals, which come before its transaction opens. The wrappers keep catching the refusal and returning `refusalOutput` with the issue list and the rollback. Outcomes returned rather than thrown stay returned, with their fields:
  - image tools' `capacity_reached`;
  - `withLeadSession`'s `stale` result from inside its transaction, which carries the pending inbox, the revision and the conflicts.
- **Evidence fetch: an uncertain commit stays uncertain.** When it records a photo view, evidence fetch tells a known rollback from a lost commit acknowledgement. A refusal, or a failure `finishEvidenceFetch` throws, releases the inline reservation before returning or rethrowing. An `uncertain` outcome withholds the image as `outcome_uncertain` and keeps the reservation. Pinned by `session-photo-views.integration.test.ts` and the `processing-agent-sessions` spec's "Commit outcome unknown".
- **Image tools: only a refusal releases the reservation.** `finishImageTool` returns a refusal for a `ToolRefusal`, and its caller then releases the image reservation. It rethrows any other failure, which keeps the reservation, whether the failure came before the commit or was a lost acknowledgement.
- **Preview outcomes stay distinct.** An expired or late preview, removed evidence and a failed render give different answers. The deadline path also cancels an outstanding statement and discards its connection. Pinned by `src/agents/tools/handlers.service.figure-previews.integration.test.ts`.
- **Two transaction shapes stay separate.** `withBriefRead` reads under repeatable read without row locks and keeps its result after commit. `withLeadSession` takes its row locks in its own order. They move, not merge.
- **Worker-wide state stays in `context`.** `deliveredMedia`, `imageBudget` and the `imageToolsRunning` counter, released in `runImageTool`'s `finally`, are created once by `startSessionToolServer` in `tools/server.ts` and, in the handler modules, reached only through the `context` argument. No handler module keeps a copy.
- **No re-exports.** External importers change their import path in the PR that moves a name.
- **No SQL moves.** Repositories and `table-ownership.json` are unchanged. Transaction control moves with the wrappers, including the repeatable-read statement.

### Derived, not planned

The design does not list each module's functions, types, constants, importers or tests: two review rounds showed such lists miss entries. Each PR's first task derives them from the code at its base, with tools, and records them in `notes.md` before any code moves:

- every top-level declaration the PR moves, with its callers and callees, by a script over the declaration bodies (comments excluded), placed by the rule above;
- the runtime import graph after a trial move, and `pnpm typecheck:intake`, to show no upward, sibling or cyclic import;
- external importers of each moved export (`import … from '…handlers.service'` in `src` and `tests`), including dynamic imports;
- test obligations from `pnpm test:obligations`. Register `testedBy` only for an obligation a new file owes; a module that runs queries owes integration coverage.
- the `/7` comparisons each PR moves, so BI-011 PR-G can find them. At `765e9c8a` PR-A's code holds six (lines 430, 984, 1537, 2060, 2571 and 2596).

A PR stops and returns to design when the derivation finds a declaration with no layer that keeps the import direction, a cycle, a check that would change where it throws, or a change to an invariant above.

### Move code verbatim

As in [`bi-078-split-session-bridge-by-service`](../archive/2026-12-23-bi-078-split-session-bridge-by-service/design.md#alternatives-considered), bodies move unchanged so review can use `git diff --color-moved` and the [written-lines rule](../../../TESTING.md#written-lines-are-covered) counts them as moved.

### Rejected alternatives

- **One file per tool.** Seventeen files sharing the envelope and evidence helpers; the layers above already give each shared helper one owner.
- **Reliance checks in Processing.** Dropped (above).

## State, authority and failure behavior

No persisted state is added or changed, so no field lifecycle table is needed. Authority is unchanged: a capability resolves only for a running session; each tool rechecks it under its locks; removal is rechecked on every read and before every image leaves.

## Verification strategy

The suites that reach each moved file run unchanged; each PR's derivation lists them from the closure of the runtime import graph over test entry points, plus a search for tests that launch the moved code in a process. The obligations checker decides registrations only. These suites pin the invariants and must be among them:

- `session-photo-views.integration.test.ts`, for uncertain commits and the budget;
- `src/agents/tools/handlers.service.figure-previews.integration.test.ts`, for preview outcomes;
- `src/agents/tools/handlers.service.facts.integration.test.ts` and `currentness.service.stale-identities.integration.test.ts`, for refusal issue lists;
- `image-tools.service.functional.test.ts`, for the image tool counter.

Each new module with pure logic gets colocated unit tests, with expected values written out by hand and each refusal beside an accepted control asserting its full issue list. The derivation names which modules have pure logic and what each test covers. A module that only wraps transactions is covered by the suites above.

Locally each PR runs:

- the fast suite and typecheck;
- `pnpm lint:readability`, `pnpm format:check` and `pnpm test:obligations`;
- the integration and functional files its derivation lists, through `pnpm db:intake test:files`.

Full tiers run in CI.

Core flows touched: none in behaviour. Their flow tests are the evidence, unchanged. Each PR's derivation confirms the paths at its base:

- `processing-images`: `src/agents/tools/image-tools.service.functional.test.ts`, `tests/agents/image-tools.dispatcher.functional.test.ts`.
- `processing-rework`: `src/agents/tools/image-tools.service.functional.test.ts`, `src/processing/facts-identity-sequence.integration.test.ts`.
- `agent-question-answer`: `src/agents/session/sessions.service.functional.test.ts` and the session worker's functional suite. BI-077's bridge retirement PR moves it from `tests/agents/session-worker.functional.test.ts` to `src/agents/session/session-worker-main.functional.test.ts`. PR-A has no BI-077 prerequisite, so it runs whichever path its base has. PR-B and PR-C follow that PR, so they run the new path.
- `processing-examine`: `src/agents/session/examine-lead.integration.test.ts`, `tests/processing/stage-briefs.functional.test.ts`.

## Migration, rollout and recovery

No migration, data change or runner image refresh. Rollback is reverting the PR.

## Risks and open decisions

- **Ordering.**
  - BI-077's host profile PR adds a web-source refusal for host sessions to the publication checks here, which only PR-C moves; PR-C re-traces them and moves the rule with them. BI-077 keeps `requirePreviewRelay` and adds its release helper in `tools/server.ts`. PR-A therefore waits for nothing.
  - BI-011 PR-F removes `requirePreviewRelay`, and PR-G removes the `/6` branches and the #386 marker. PR-A moves the `/7` comparisons in its code unchanged; PR-B and PR-C start after PR-G, which follows PR-F. BI-011's plan names BI-079 as rebasing on PR-G, which matches.
  - BI-071 PR-B changes `publish` and the ask dedupe. BI-072 adds a `flag` tool and per-value reliance. `revalidate-stale-lots-in-session` adds `close_question` and changes `publish`'s refusal and `requireDeliveredSources`.
  - Because of those three, PR-B waits for BI-071 PR-B and `revalidate-stale-lots-in-session` PR-C, and PR-C waits for BI-072 PR-E and `revalidate-stale-lots-in-session` PR-D. A new helper those changes add goes into its layer's module when the matching PR re-traces.
  - BI-034 task 7 changes the write tools' outcome reports; whichever lands second rebases.
- **Hidden order inside a transaction.** The verbatim move keeps each call at its site. Review compares each tool's orchestration in the registry, which does not change.
- **Decided (Mitch, 2026-12-22):** keep the planned order after the three feature changes; priority Medium.
