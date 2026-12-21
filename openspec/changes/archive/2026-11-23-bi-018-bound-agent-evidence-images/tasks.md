# Implementation and delivery tasks

## Plan context

- Change: `bi-018-bound-agent-evidence-images`, BI-018. See the [proposal](proposal.md), the [design](design.md), and the spec deltas for `processing-agent-sessions` and `shared-vm-execution`.
- Reuse: the existing `sharp` 0.35.5, with no new dependency.
- Every branch and commit/PR subject includes `bi-018-bound-agent-evidence-images`.

## Completion and commit ordering

Check an action off only after it is done and verified, in the same commit as the work. Review, CI and merge actions stay unchecked until they happen.

## Task map and dependencies

| Task                                     | Type          | Prerequisites                | Acceptance                                                                  |
| ---------------------------------------- | ------------- | ---------------------------- | --------------------------------------------------------------------------- |
| 1. Plan and BI entry                     | Planning      | None                         | Proposal, design, specs and tasks validate; BI-018 is in the index          |
| 2. Bounded deliveries in the tool server | Behavior      | None                         | processing-agent-sessions › Bounded agent evidence images                   |
| 3. Guest staging of the delivered image  | Behavior      | 2 (contract field)           | shared-vm-execution › Guest-staged evidence matches the delivered image     |
| 4. Provider error capture and record     | Behavior      | None                         | processing-agent-sessions › Categorized failures with diagnostic disclosure |
| 5. Guest frame and panel                 | Behavior      | 4                            | shared-vm-execution › Guest-reported provider error; the panel scenarios    |
| 6. Live check                            | Qualification | 2–5 merged; Mitch's go-ahead | The live row of the design's verification table                             |

## PR delivery map

| Bundle     | Outcome                                  | Tasks   | Why this boundary                                                                                   | Order                                              | Branch and subject                                                                                                       | Gates                                                      |
| ---------- | ---------------------------------------- | ------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| PR-A       | Agents only ever receive bounded images  | 1, 2, 3 | One contract field (`delivered`) and its two consumers ship together; the fix for the image failure | First                                              | `feat/bound-agent-evidence-images`, `fix(bound-agent-evidence-images): bound every image sent to agents`                 | Fast, PostgreSQL and process tiers; GPT-6.2 Sol review; CI |
| PR-B       | A failed turn names the provider's error | 4, 5    | Independent of image bounding; frame and contract change together; includes the visible panel row   | After PR-A                                         | `feat/bound-agent-evidence-images-provider-error`, `feat(bound-agent-evidence-images): record the provider's turn error` | As PR-A, plus a demo recording of the panel                |
| Follow-ups | The live check's failures are fixed      | 7       | Found by the live check after PR-B merged; each is a separate small PR                              | After PR-B                                         | #240 `fix/bound-agent-evidence-images-failure-cause`, #241 `fix/bound-agent-evidence-images-tool-frames`                 | Review rounds; CI                                          |
| PR-C       | The live check is recorded               | 6       | Needs a runner image built from merged PR-A and PR-B, so it runs after both                         | After PR-B, and after the follow-ups #240 and #241 | `docs/bound-agent-evidence-images-live-check`, `docs(bound-agent-evidence-images): record the live check`                | Exact-head review; CI                                      |

## 1. Plan and BI entry

- **Outcome:** the change is planned, and BI-018 links to it.

- **Verification:** `openspec validate bi-018-bound-agent-evidence-images`; `pnpm format:check` on the changed Markdown.

- [x] 1.1 Write the proposal, specs, design and tasks, and validate them.

- [x] 1.2 Add BI-018 to `docs/PLANNED_FUNCTIONALITY.md` under Fixes › High.

## 2. Bounded deliveries in the tool server

- **Outcome:** every `fetch_evidence` image comes from the decoded preview, is at most 2,576 px on its long edge, and is described by `delivered`. No original upload bytes are sent.

- **Scope:** `contracts/src/sessions.ts` (`delivered`); `intake-server/src/agents/tools/handlers.ts` (remove the original branch, bound whole pages and regions); `intake-server/src/agents/ARCHITECTURE.md` where it describes evidence delivery.

- **Approach (TDD):** write the handler tests below against the current code and see them fail, then implement.

- **Verification:**
  - the intake-server fast tier, and the contracts tests;
  - the PostgreSQL-tier handler tests (`tests/pg/session-*.test.ts` that fetch evidence);
  - `tests/process/sessions.test.ts`.

- **Risks:** lot sessions now need a decoded preview, which is covered by a refusal test.

- [x] 2.1 Add `delivered` to `SessionToolResult`, with contract tests.

- [x] 2.2 RED: write handler tests for:
  - [x] 2.2.1 a whole page larger than the bound in a lot session (3000 × 4000 in the test), which gets 1932 × 2576 JPEG with scale and digest, and `source` naming the original;
  - [x] 2.2.2 a region larger than the bound, which is scaled to fit; and a small region, which stays PNG at scale 1;
  - [x] 2.2.3 the Examine overview, which stays at 768 px with `delivered`;
  - [x] 2.2.4 a requested page with no preview (page 2 of a one-page photo), which is refused as `validation_failed` with no delivery grant;
  - [x] 2.2.5 the delivery being re-encoded from the decoded preview, never the original upload;
  - [x] 2.2.6 a detailed region too large as PNG, which comes back as JPEG within 1.25 MiB, and every delivery within that cap;
  - [x] 2.2.7 evidence removed while its preview is read, which is refused with no budget charge or grant.

- [x] 2.3 Bound region crops: the handler bounds the cached full-resolution crop, so `regionCropCache` and its cache keys are unchanged.

- [x] 2.4 Merge the original branch into the preview path, and bound and encode as the design says; GREEN.

- [x] 2.5 Update the agents architecture text on evidence delivery.

## 3. Guest staging of the delivered image

- **Outcome:** the guest stages exactly the delivered image and checks it against `delivered.sha256`.

- **Scope:** `intake-server/src/agents/shared-vm/stage-evidence.ts` and its tests.

- **Verification:** `stage-evidence` unit tests; the fast tier.

- [x] 3.1 RED: write tests for a match that stages with `local_file` describing the delivered image, and a mismatch that throws `invalid_evidence_file`.

- [x] 3.2 Check against `delivered.sha256`, keeping the old rule for a reply without `delivered` so a guest updated before its host still works; GREEN.

## 4. Provider error capture and record

- **Outcome:** a failed Claude or Codex turn retains `provider_error` with an allowlisted kind, result type and HTTP status.

- **Scope:**
  - `contracts/src/session-failures.ts` (`provider_error`);
  - `intake-server/src/agents/failure-model.ts` (the lists, and the copy into `SessionFailure`);
  - `intake-server/src/agents/session/session-adapters.ts` (capture);
  - the fake CLIs in `intake-server/tests/support`.

- **Verification:** contract tests; the adapter tests in the fast and process tiers.

- [x] 4.1 Add the optional `provider_error` to `SessionFailure`, with contract tests for its presence and absence.

- [x] 4.2 RED: write adapter tests in which:
  - [x] 4.2.1 Claude has `error: 'invalid_request'` and result `error_during_execution`;
  - [x] 4.2.2 Codex has `codexErrorInfo: 'contextWindowExceeded'`, and `{ httpConnectionFailed: { httpStatusCode: 503 } }`;
  - [x] 4.2.3 unlisted values become `unknown` or `null`.

- [x] 4.3 Capture the kinds in both adapters, carry them on `NativeSessionError`, and validate and copy them in `sessionFailure`; GREEN.

## 5. Guest frame and panel

- **Outcome:** VM turns report `provider_error` to the host, and the diagnostic panel shows it.

- **Scope:** `native-outcome.ts`, `guest-turn.ts`, `coordinator.ts`; `frontend/src/components/agents/SessionFailureDetails.tsx` and its test; the frontend fixtures.

- **Verification:** the shared-VM unit and process tests; frontend typecheck, lint, tests and build; a demo recording of the panel.

- [x] 5.1 RED: write tests for the guest final frame carrying `provider_error`, for host validation turning unlisted values into `unknown`, and for a journal settle having none.

- [x] 5.2 Carry the field through `nativeTurnOutcome`, the final frame and the coordinator; GREEN.

- [x] 5.3 Show the provider error in `SessionFailureDetails`, with tests for its presence and absence.

## 6. Live check

- **Outcome:** a VM lot session fetching a 6144 × 8160 original succeeds, and a failing turn shows its provider error.

- **Prerequisites:** PR-A and the code from tasks 4 and 5 are on a runner image, and Mitch gives the go-ahead for provider use.

- **Verification:** a summary of the session outcomes on PR-C.

- [x] 6.1 Ask Mitch for the go-ahead.

- [x] 6.2 Rerun Mitch's failing Examine session on the VM after #241, and record the outcome in `notes.md`.
  6.3 (observing a lot session fetching a 6144 × 8160 original, and a failed turn showing a live provider error) was not done. Mitch accepted the change without it on 2026-11-23; it is recorded under Open items in `notes.md`.

## 7. Follow-ups found by the live check

- **Outcome:** a VM turn failure names its specific code, and Claude in a VM tool session can read image tool results.

- **Scope:** the guest and tool-worker failure frames (#240); `AgentChild`'s output limits for VM tool sessions (#241). See `notes.md`.

- [x] 7.1 Keep the specific code behind a VM turn failure (#240).

- [x] 7.2 Let VM tool sessions read image tool results (#241).

## Delivery

Each PR's review stopped at the agreed three-round limit, with the last round's fixes not reviewed again, so none is recorded as review clean.

- [x] PR-A merged (#238), CI green.
- [x] PR-B merged (#239), CI green.
- [x] Follow-ups merged (#240, #241), CI green.
- [x] PR-C merged (#242), CI green.
