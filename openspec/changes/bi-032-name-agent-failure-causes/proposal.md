# Change proposal

## Problem and intended outcome

When an agent turn fails, the operator sees a cause sentence and recovery advice, and in debug mode a category and a diagnostic. Today that information is often generic or wrong: a VM turn that crashed is reported as a provider connection problem, a turn recovered after a lost connection loses its cause, and a failed operator-message delivery can hide the error the CLI had already reported. Failures then have to be reproduced by hand. The development decoder has a related gap: every crash ends with the same plain summary line.

The intended outcome, from ranked item 3 of the [technical debt register](../../../docs/tech-debt.md#3-failure-causes-are-lost-or-reported-generically):

- One codec owns the fields a VM turn's outcome carries (outcome, provider error, cause) at every hop, so a field one hop misses can't be dropped silently, and BI-029's raw-output trailer joins it as a separate frame type after the terminal frame.
- The guest journals a failed turn's cause and provider error beside its outcome, so a turn recovered by the journal probe keeps its cause.
- A session adapter decides its turn's error in one place, where a delivery failure no longer replaces a result the provider or the CLI process reached first.
- A failed VM turn takes its category and guidance from its cause, as a host turn does; a handful of causes move to the category that matches where they come from; and the two untyped "no VM connection" errors get the existing `agent_vm_unavailable` code.
- The development decoder's summary line names the cause it already logs.

## Change identity and linked items

Change name: `bi-032-name-agent-failure-causes`. Branches use a bundle suffix, for example `fix/bi-032-name-agent-failure-causes-categories`; subjects follow `fix(bi-032-name-agent-failure-causes): …` or `refactor(bi-032-name-agent-failure-causes): …`.

Linked item: [BI-032](.openspec.yaml), planned here.

Related items:

- BI-029 (`bi-029-capture-agent-raw-output`, plan merged at `58f07a32`) sends a VM turn's raw output as a separately negotiated, bounded `{ raw_output }` trailer after the unchanged terminal frame, with its own checks at each receiver. This change's codec is where that trailer should live, as its own frame type; see [Impact and dependencies](#impact-and-dependencies).
- BI-031 (`bi-031-explicit-agent-turn-state`, plan merged in #337) owns `AgentChild`'s state machine, the settlement path list and retention table, and the refused-write fix. It assigns two gaps to this change: the `deliveryFailure` precedence and the cause lost in journal recovery.

## Current behavior and evidence

**Three hops, three copies.** A VM turn's result crosses up to three boundaries, each with its own encoder and decoder of the same fields:

| Hop                                | Encoder                                                                                                                                                                                                          | Decoder                                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Tool worker → guest supervisor     | `workerFailure` (`shared-vm/worker-outcome.ts:14–34`), frame `{ outcome, provider_error?, cause? }`                                                                                                              | `workerOutcomeError` (`worker-outcome.ts:40–55`), called from `tool-client.ts:28`               |
| Guest → coordinator, final frame   | `nativeTurnOutcome` reports provider error and cause through two callbacks (`native-outcome.ts:26–48`); `finalFrame` (`guest-turn.ts:272–283`), frame `{ done: true }` or `{ failure, provider_error?, cause? }` | inline in `runTurn` (`coordinator.ts:892–906`) with `settledFailure` (`coordinator.ts:166–171`) |
| Guest → coordinator, journal probe | `recordedOutcome` (`journal.ts:24–36`), frame `{ terminalOutcome }` (`guest-turn.ts:155–156`)                                                                                                                    | `probeTerminal` (`coordinator.ts:1220`) and the probe branch (`coordinator.ts:1061–1070`)       |

The gating rules ("provider error only on `agent_turn_failed` or `agent_login_required`", "cause only when it differs from the outcome") are written twice (`worker-outcome.ts:25–32`, `guest-turn.ts:276–281`), and the outcome mapping three times (`worker-outcome.ts:15–23`, `native-outcome.ts:31–55`, `coordinator.ts:166–171`). Nothing reports a field a decoder dropped.

**The journal keeps only the outcome.** The guest's turn journal is a file in the session directory holding `digest\n` then `outcome\n` (`journal.ts:43–76`); the provider error and cause live only in `serveGuestTurn`'s locals (`guest-turn.ts:164–166`), which a replayed record doesn't have. A turn whose connection dropped is settled from a probe that reads only the outcome, and the coordinator throws `new NativeSessionError(failure)` with no cause (`coordinator.ts:1067–1069`). The memory-exhaustion spec records the consequence ("The final report is lost": stored as a generic failed turn).

**A delivery failure replaces any error.** In the Claude adapter, any failure of the operator-message delivery loop sets `deliveryFailure` and aborts the turn (`session-adapters.ts:176–183`). The `catch` then replaces whatever the turn threw with `agent_delivery_failed` (`session-adapters.ts:316–321`) whenever the delivery's failure was handled first, even when the CLI had failed on its own before it, such as a frame-limit failure the body hadn't read yet, or had already written a success the drain was still checking. A provider failure the body has already raised is selected before teardown and keeps winning. The Codex adapter does the same (`session-adapters.ts:411–417, 614–617`). The memory-exhaustion change left this open (archived notes, round 3). The rules that follow are spread across `AgentChild` (first failure wins, `child.ts:200`; a memory exit replaces only `agent_input_closed`, `child.ts:184–196`), the Claude adapter's `catch` (resume mapping, `session-adapters.ts:322–326`) and `memoryKillOr` (`session-adapters.ts:342–353`).

**Categories.** Every code maps to a category (`failure-model.ts:12–46`), which picks the summary and the recovery advice, unless the code has its own description (`failure-model.ts:169–189`). The operator always sees the recovery advice, as the "What to do" help (`frontend/src/components/agents/FailureSummary.tsx:24–26`), and the category in debug mode (`SessionFailureDetails.tsx:30–43`). Three problems, detailed with evidence in the [design](design.md#category-mapping):

- A VM turn's guest reports `agent_turn_failed` with the specific code as its cause (`native-outcome.ts:40–44`), and only `agent_memory_exhausted` may describe the turn (`DESCRIBING_CAUSES`, `failure-model.ts:204–215`). Every other failure the guest wraps as `agent_turn_failed` is `provider_network`, "The provider connection or protocol failed", whatever its cause: an unsupported CLI version (`configuration` on a host), an output limit, a crash. Logins and tool-policy refusals travel as their own outcomes and keep their categories.
- The app's own output limits (`agent_output_capacity`, `agent_frame_capacity`, `child.ts:128,229,241,250,262`) and a local CLI that stopped (`agent_process_failed`, `agent_input_closed`, `agent_delivery_failed`) are `provider_network` too.
- Two "no VM connection" paths throw an untyped `paired_guest_unavailable` (`coordinator.ts:885,1138`), which becomes `agent_unknown` in the `internal` category.

The two earlier fixes the register names stay as they are: a relay capacity miss is `SessionCapacityUnavailable`, requeued with no failure, and a route with no relay is `agent_vm_unavailable` with its own description (`coordinator.ts:1126–1134`, `failure-model.ts:184–188`, #298); an admission timeout is requeued up to `MAX_STARTUP_RETRIES` times, detected through the cause (`session-runner.ts:1470–1474`), and then fails as `agent_admission_timeout` with its own description (`failure-model.ts:174–178`, #303).

**The decoder summary.** `media-main.ts:46–50` writes the stop report as one JSON line (`stop-report.ts:52–54`), then always `Development decoder stopped; inspect retained commands.`

## Scope and non-goals

Included:

- A turn-end codec for the VM frames and the journal record, replacing the per-hop encoders and decoders, with a fixed log event for a dropped field. Behaviour-preserving apart from that event.
- A journal detail record beside the turn journal, and the probe answer carrying it, so a recovered turn keeps its cause and provider error.
- One record of which terminal decision came first (the provider's output, the CLI process or the delivery), kept when it happens, and one turn-error function shared by both session adapters that maps it, with the unavailable resume and the memory promotion.
- The category review: a VM failed turn described by its cause, five remaps to existing categories with one new code description, and `agent_vm_unavailable` for the two untyped no-connection errors.
- The decoder summary naming the stopped error's code and message.
- Regression tests that pin the relay capacity miss and the admission timeout as they are.
- Documentation: `agents/ARCHITECTURE.md`, `intake-server/ARCHITECTURE.md` (decoder), the deployment README (journal), the debt register and `.openspec.yaml`.

Not included:

- **`AgentChild`'s own failure precedence.** First failure wins and the memory exit replacing only `agent_input_closed` stay in `child.ts`, and BI-031 moves them into its transition function. This change reads the child's result and never re-decides it.
- **Settlement.** The runner's timeout, worker-restart and cancellation overrides (`session-runner.ts:1476–1484`) and what a settled turn retains belong to BI-031's `classifyTurnEnd` and retention table.
- **Raw output.** Capture, redaction, transport and storage are BI-029's. This change gives its trailer a place in the codec, unchanged, and keeps BI-029's rule that a journal-recovered turn has no raw output.
- **The settled state for a VM failure.** A host `agent_process_failed` or `agent_delivery_failed` settles `interrupted` and the same cause on a VM settles `failed` (`session-runner.ts:1494–1500`). Changing which states resume is a separate decision; see [open decisions](#open-decisions-and-assumptions).
- **New categories or codes.** Every remap uses an existing category, so an older build still validates stored failures (the memory change's rollback problem, archived design "Migration, rollout and recovery").
- **Rewriting stored failures.** Failures already retained keep the category they were stored with.

Compatibility: no database migration. A first report's final frame is unchanged; the probe answer and the journal gain optional data that older versions ignore. A command replayed to a journalled entry now carries its recorded detail in the final frame, which an older coordinator already reads, so it settles there as the first report would have. The [design](design.md#wire-and-journal-compatibility) covers each mix of host and guest versions and a rollback.

## Reuse and dependency assessment

Everything needed exists: the frame transport (`shared-vm/frames.ts`), the allowlist normalizers `retainedProviderError` and `retainedCause` (`failure-model.ts:130–143, 281–286`), the journal's write and fsync pattern, and the stop report. The contracts package already depends on TypeBox 0.34.52 (`contracts/package.json`, `pnpm-lock.yaml`) for validated schemas.

| Option and relevant version                                                          | Goal fit and strengths                                                                   | Limitations, risks and total adoption cost                                                                                                                                                                                                                         | Primary evidence and date checked                                    | Unknowns / proof of fit                                                          |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Keep a codec per hop, fix each copy                                                  | Smallest diff                                                                            | The copies are what drift; BI-029 would add its trailer at each hop                                                                                                                                                                                                | Current code, read 2026-12-07                                        | None                                                                             |
| A TypeBox schema for the turn-end fields in `contracts`, checked with `validate()`   | One schema, already a dependency, the pattern BI-029 uses for its record                 | `validate()` refuses a whole value; these fields must be normalized one by one (an unlisted provider kind becomes `unknown`, an unregistered cause is dropped while the outcome stands), which the normalizers already do. A refused frame would change settlement | `contracts/src/index.ts:375`, `failure-model.ts:104–143`, 2026-12-07 | None; rejected on fit                                                            |
| A schema-driven serialization library (protocol buffers or similar)                  | Typed messages, field numbering                                                          | A wire format change on a JSON length-prefixed protocol shared by mixed versions (`frames.ts`), with a new dependency on both sides                                                                                                                                | `frames.ts:1–60`, 2026-12-07                                         | Rejected                                                                         |
| A custom codec module in `shared-vm/` reusing the existing normalizers (recommended) | One encoder and decoder per field, the same bytes on the wire, the normalizers unchanged | Our code; the envelope key differs per hop (`outcome`, `failure`/`done`, `terminalOutcome`) and must stay, for mixed versions                                                                                                                                      | Current code, 2026-12-07                                             | Frames equal, field for field, to today's encoders' output are checked in task 4 |

Recommendation: the custom codec. The job is mapping and allowlisting, which the existing normalizers already own; a library would add a dependency without owning either. The precedence function, the category table and the decoder summary are small pure functions over existing types and need no package.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`:
  - added: a failed VM turn is described by its cause; categories follow where a failure came from; resume advice is offered only where a session can resume; the session page says what continues a stopped session (added for #490); a delivery failure doesn't replace an earlier result; a turn recovered from the guest's journal keeps its cause;
  - modified: "Memory exhaustion is its own failure" (a lost final report keeps the memory cause) and "A turn without a free VM connection goes back to the queue" (`agent_vm_unavailable` for every route without a relay except a subscription route without tools, which still needs a sign-in, and for a claimed connection lost before sending on any route).
- `shared-vm-execution`:
  - modified: "Guest-reported provider error" (a turn settled from the journal keeps the provider error journalled beside its outcome when that record is present and valid at read time, and settles from the outcome alone otherwise).

The codec and the decoder summary change no requirement: the codec is behaviour-preserving, and the decoder summary is development tooling output.

## Impact and dependencies

- **Intake server:** `agents/failure-model.ts`; `agents/session/session-adapters.ts` and a new `session/turn-error.ts`; `agents/shared-vm/` `worker-outcome.ts`, `native-outcome.ts`, `guest-turn.ts`, `journal.ts`, `tool-worker.ts`, `tool-client.ts`, `coordinator.ts` and a new `turn-end.ts`; `dev/media-main.ts` and `media/stop-report.ts`. Tests beside each.
- **Contracts and frontend:** no schema change. The frontend shows the new categories and guidance through the existing fields; its tests are unaffected unless a fixture asserts one of the remapped categories.
- **Runner image:** the adapters, guest and tool worker run in the guest, so the precedence, codec and journal PRs each need the runner image rebuilt (`pnpm dev` does this when its stages change). Mixed versions keep working.
- **BI-029 order:** either order; BI-029's task 4 already supports both. Codec first is preferred, so the trailer is added in one place; if BI-029 PR-C merges first, the codec PR moves its trailer and checks into the codec. The precedence PR and BI-029 PR-A both edit the adapters, textually only. See the [design](design.md#order-against-bi-029-and-bi-031).
- **BI-031 order:** none of this change's PRs waits for BI-031, and none blocks it. The precedence PR and BI-031 PR-D can merge in either order: PR-D's non-aborting refusal is a separate fact in the turn-error mapping, and its expired wait is one row; whichever merges second runs the refused-write cases. BI-031 PR-D and this change's journal PR both modify "Memory exhaustion is its own failure"; whichever syncs second merges the two blocks.

## Open decisions and assumptions

- **The settled state of a VM crash.** A host crash is resumable (`interrupted`) and a VM crash is not (`failed`). Recommendation: leave it out of this change and record it as a separate item, because it changes what resumes. Needs the user if wanted here.
- **Priority.** BI-032 is filed under Maintenance, High, beside BI-030 and BI-031. Assumption.
- **Code description wording.** The plan fixes which codes get their own summary and recovery; the exact sentences are written and reviewed in the PR. Assumption.
