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
