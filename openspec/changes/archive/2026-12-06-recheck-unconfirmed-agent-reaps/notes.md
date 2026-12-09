# Implementation notes

The removal probe retries until its budget ends, and a session worker that stays up rechecks slots it is no longer driving. Published as <https://github.com/MitchReyno/InvenTree-Importer/pull/308>, merged on 2026-12-01 and archived on 2026-12-06.

## Changes to the plan

- **2026-12-01T13:10+11:00, task 1:** A cancelled turn that then hears `worker_removed` is diagnosed as `agent_cancelled`, because the runner already prefers the cancellation over the process-failure code. The spec scenario and the process test say that. The slot is still released by the turn.

## Unexpected challenges

- **2026-12-01T13:10+11:00, task 1:** The dropped-probe test was first run with the fix already in place. It released the slot and recorded `agent_cancelled`, so the assertion that expected `agent_process_failed` failed. There was no separate run against the old probe. The later-confirmation test passed on that same run: the worker stayed up, recorded `agent_reap_pending`, then released the slot after the guest answered.

- **2026-12-01T13:30+11:00, review:** A duplicate run of an attempt removed it from the driving set while the other run still held the slot, and the check copied that set before it read the slots. The driving set now counts runs, and each slot is skipped when its attempt was driving at the start or is driving when the slot is considered. The two scenarios that had no test, no receipt and an in-flight turn, now have process tests. A removal ask that does not confirm waits 1 second before the next relay. A 12 second gap was considered and not taken: the guest already polls that long on a relay that is still writing the receipt, and a receipt that is already written has to be seen on the next ask without that wait.

- **2026-12-01T14:57+11:00, review:** A second local review of the merged trunk and these fixes found nothing further. The in-flight process test's first run failed while stopping the worker, after it had already shown that the idle relay was not asked. The stop now uses a new relay, and that test then passed.

## Decisions made during implementation

None. The 15 second interval and the shared 45 second probe bound are the ones the design already chose.

## Archive

2026-12-06T19:15+1100 — Synced to the main specs and archived. Merged as #308. Added "A running worker confirms a settled reap" to processing-agent-sessions.
