# Notes

## 2026-12-04T16:10+11:00

Only the Claude adapter passes the cgroup reader; the plan named Codex too. (The reason first given here, that `flock` hides the kill, was wrong; see review round 1.)

The operator recovery text first pointed at the session history for scripts that loaded photos. The history shows inbox and outbox items, not the agent's shell commands, so the recovery now suggests a step instruction asking the agent to use the app's image tools.

RED ran before the change: seven failures, all for the missing behaviour, with the 30 existing tests in those files passing. The contracts' cause-sentence test lists every code, and failed until the new sentence was added to it.

`pnpm format` also rewrote five unrelated files that are already unformatted on `interactive-app`. Those edits were reverted, and `format:check` reports only those five.

## 2026-12-04T17:05+11:00, review round 1 (GPT-6.2 Sol on 9988f13f)

Three important findings changed the design.

- **Mixed versions.** The first build sent `agent_memory_exhausted` as a bridge outcome of its own. An older coordinator does not recognize that outcome as settled and can keep the slot as an unconfirmed reap. The guest now reports `agent_turn_failed` with the code as its cause, which an older coordinator stores as a generic failed turn. The failure model takes the category and guidance from this cause. The journal-outcome changes were reverted.
- **A broken pipe hid the kill.** A write to a CLI the kernel had just killed recorded `agent_input_closed` first, so the exit check never ran, and the adapter could report `agent_delivery_failed`. `AgentChild` now marks a memory exit apart from earlier failures and lets it replace `agent_input_closed`. The Claude adapter closes the child before deciding the turn's error.
- **Rollback.** The design claimed an older build would show the code as unknown. In fact its contract validation refuses the stored failure, and that breaks the reads that include it. The design now says so.

Also from that round: the operator text now names the container rather than the CLI, because the count is the container's. `flock -F` runs Codex without forking, so the earlier reason for leaving Codex out was wrong. Codex is left out as a scope decision. The stop test now waits for a ready frame and asserts the exact code, and cancellation has a test.

## 2026-12-04T17:55+11:00, review round 2 (GPT-6.2 Sol on e0b384e5)

The round-1 adapter fix closed the child in the catch block and promoted any marked exit. That caused three problems. It ran before delivery had stopped, so a write during teardown could turn a login failure into a delivery failure. It closed twice, so a failed first reap could be reported even after the second confirmed it. And it overwrote earlier failures such as `agent_frame_capacity`. The adapter is back to one teardown (stop delivery, then close). It decides the error afterwards and promotes only `agent_input_closed` and `agent_delivery_failed`.

The mark was read at `close`, after the stdio pipes close. A descendant that held the CLI's output open could be reaped by the app's `SIGKILL` first, and that hid the kernel's earlier kill. The mark is now taken at the CLI's own `exit`. The reader moved onto the host (`containerOomKills`), which lets the adapter tests supply a rising count through the fake CLI.

The existing test "a reader that falls behind fails the turn before the queue outgrows its limit" waits a fixed 1.5 s. It failed once while four test files ran together, then passed four times alone and in the full suite. It is timing-sensitive under load, and this change does not touch it.

## 2026-12-04T18:40+11:00, review round 3 (GPT-6.2 Sol on 3feba2e2)

The memory mark was taken at `exit`, but a waiting read was only failed at `close`. A descendant holding the CLI's output open could therefore stall the turn until its deadline. A marked exit now records the failure and wakes the reader at once, and the test checks that the read fails before `close()` is called. The adapter tests now count the reads of the out-of-memory count, which proves the oversize case reached the kernel-kill path. The oversize fixture also ignores the app's `SIGTERM`.

Not changed: the adapter's `deliveryFailure` flag can still replace an earlier error, as it did before this change, and a failed inbox poll sets the same flag as a failed write. This is the existing delivery handling, and this change only narrows which delivery failures become memory kills. Recorded as an open item.

## 2026-12-05T09:30+11:00, review round 4 (GPT-6.2 Sol on 50560182)

- A marked exit set the failure at once, and `next()` throws a failure before reading queued frames. Frames the CLI completed before the kill, such as an authentication error, were therefore lost. The mark is now its own read result, which `next()` reaches only after the queue is drained.
- A failed inbox poll set the same flag as a failed write, so a memory kill could replace it. The Claude adapter now records whether the delivery failure was a refused write (`agent_input_closed`), and promotes only that. A fake-CLI test fails the poll while the CLI is killed for memory, and the turn keeps `agent_delivery_failed`. (A second test, which handed an item over after the CLI had closed its input, was replaced in round 5.)
- The cgroup count also rises when a VM-wide OOM kill takes a process in the container. The operator text now says the session ran out of memory and names both limits, rather than the container's alone.

## 2026-12-05T10:15+11:00, review round 5 (GPT-6.2 Sol on 05900b37)

- The `close` handler still copied the memory mark into the child's failure, which `next()` throws before reading the queue. If the CLI's output closed before the adapter read again, its last frames were lost. A memory exit now sets the failure only to replace `agent_input_closed`; otherwise `next()` reports it after the queue. A test reads the last frame after the output has closed.
- The fake CLI in the poll-failure test now dies on the app's `SIGTERM`, which the aborted turn sends, so the kill depends on that path. Without the `SIGTERM` it exits after 5 s with another code, and the test fails. Making it die on `SIGTERM` showed that the round-4 test with an operator write never refused that write: in the fake, `process.stdin.destroy()` leaves fd 0 open, and the test had passed through the read path. In practice the CLI's exit wakes the read before any write, so the adapter can't force this ordering. That test was replaced with a unit test of the promotion rule (`memoryKillOr`).
- The spec, design and task outcome now say what is stored: a failed turn with the memory cause, or a generic failed turn after journal recovery.

## 2026-12-05T11:20+11:00, review round 6 (GPT-6.2 Sol on 720e9475)

- `send()` reported `agent_input_closed` even when it refused the send because the turn had already failed, for example on frame capacity. `memoryKillOr` could then promote it to a memory kill. `send()` now rethrows the recorded failure, and reports `agent_input_closed` only for input that is actually closed.
- `exit` doesn't mean stdout has drained. A frame written just before the kill could arrive after the read had already reported the memory kill. After a marked exit, a read now waits up to 200 ms, or until the output closes, and takes what arrives first. In the test, a descendant writes the last frame 60 ms after the CLI dies. Setting the drain to 0 made that test fail, and the 200 ms drain was restored from a backup copy.
- The task text said the close handler reads the counter. It now says the counter is sampled at the CLI's exit.

## 2026-12-05T12:20+11:00, review round 7 (GPT-6.2 Sol on dfd71ca0)

- An inbox item polled after the CLI's memory exit was sent, refused and turned into a delivery failure. That aborted the turn, discarded the output still draining, and could lose a final provider error. The adapter no longer delivers once the CLI has exited (`AgentChild.exited`), and the item stays pending.
- Left as a limitation, recorded in the design: a write already in flight when the kernel kills the CLI still aborts the turn through the existing delivery-failure path, and that drops output still draining. Fixing it means reworking the delivery abort and the input-failure handling.
- The late-frame test now writes its last frame only after the test has seen the memory exit, and closes the child in `finally`. The send test's kill now follows the app's `SIGTERM`, not a timer. The timer version had reported the memory kill before the oversized line was read once, under load.
- The deployment README now says the memory cause needs an upgraded guest and coordinator and the final frame, and names the generic fallback.

## 2026-12-05T13:05+11:00, review round 8 (GPT-6.2 Sol on 3c976271)

- After the exit, the delivery loop skipped the write but kept polling. Each poll could hand the coordinator another item, released though Claude never got it, and a failed poll could interrupt the drain. `deliveryLoop` now takes a `finished` check before every poll, and the Claude adapter passes `child.exited`. A unit test shows no second poll starts after the provider finishes during a poll.
- The late-frame test now has a 3 s deadline for the exit mark, and the pending read's rejection is handled, so a broken detector fails the test and still reaches cleanup.
- The deployment README now also names the readable, rising cgroup count as a condition, and the process-failure fallback when it is missing.

## 2026-12-05T14:00+11:00, review round 9 (GPT-6.2 Sol on 0875b671)

- Output that arrived after the drain time still went through `receive()` and the error-output limit. Malformed JSON or excess stderr from a descendant could then replace the memory kill and clear the queued frames. Output and error output after the drain time are now discarded. A test pauses the reader past the deadline while a descendant writes bad output. Without the guard the test fails; the guard was restored from a backup.
- Every read in the late-frame test now has a deadline, so a broken drain fails the test and reaches cleanup.

## 2026-12-06T09:30+11:00, review round 10 (GPT-6.2 Sol on 0a91d08f), the last of the agreed 10

- The drain cut-off was a flag set by its timer, so on a busy worker, output dispatched before an overdue timer still got through. The child now records a monotonic deadline at the exit and checks it before stdout, stderr and the read; the timer only wakes the reader. A test moves the mocked clock past the deadline before the timer runs. It fails under the old timer flag; the code was restored from a backup.
- The late-frame test's first read now has a deadline too. Under parallel load it once failed when the descendant took longer than the real 200 ms to write, so the test now holds the mocked clock once the exit is seen.
- The spec's "kill that is not for memory" scenario now says the CLI's failure is `agent_process_failed` and the adapter and bridge map it as before, rather than promising that code is what's retained.
- The zoom sentence now says it crops the underlying evidence photo, since for a `match_logo` sheet or preview `fetch_evidence` crops the photo, not the generated image.
- Round 10 is the last round agreed. These fixes have not had an independent review round of their own.

## Archive

2026-12-06T19:15+1100 — Synced to the main specs and archived. Merged as #322. Added its two requirements to processing-agent-sessions.
