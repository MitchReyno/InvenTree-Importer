# Notes

## 2026-12-04T16:10+11:00

Only the Claude adapter passes the cgroup reader. The plan named Codex too, but the Codex guest runs its CLI under `flock -s -n -F`, so an out-of-memory kill of Codex reaches `AgentChild` as `flock`'s exit code, not as `SIGKILL`. Codex keeps `agent_process_failed`; the incident was Claude.

`refusalOutcome` and `REFUSAL_OUTCOMES` in `shared-vm/journal.ts` became `keptFailureOutcome` and `KEPT_FAILURE_OUTCOMES`, since the list now holds more than refusals. The turn journal accepts the new outcome through the same list.

The operator recovery text first pointed at the session history for scripts that loaded photos. The history shows inbox and outbox items, not the agent's shell commands, so the recovery now suggests a step instruction asking the agent to use the app's image tools.

RED ran before the change: seven failures, all for the missing behaviour, with the 30 existing tests in those files passing. The contracts' cause-sentence test lists every code, and failed until the new sentence was added to it.

`pnpm format` also rewrote five unrelated files that are already unformatted on `interactive-app`. Those edits were reverted, and `format:check` reports only those five.
