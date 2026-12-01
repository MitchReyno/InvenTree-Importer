# Implementation notes

The removal probe retries until its budget ends, and a session worker that stays up rechecks slots it is no longer driving. Published as https://github.com/MitchReyno/InvenTree-Importer/pull/308. Not merged.

## Changes to the plan

- **2026-12-01T13:10+11:00, task 1:** A cancelled turn that then hears `worker_removed` is diagnosed as `agent_cancelled`, because the runner already prefers the cancellation over the process-failure code. The spec scenario and the process test say that. The slot is still released by the turn.

## Unexpected challenges

- **2026-12-01T13:10+11:00, task 1:** The dropped-probe test was first run with the fix already in place. It released the slot and recorded `agent_cancelled`, so the assertion that expected `agent_process_failed` failed. There was no separate run against the old probe. The later-confirmation test passed on that same run: the worker stayed up, recorded `agent_reap_pending`, then released the slot after the guest answered.

## Decisions made during implementation

None. The 15 second interval and the shared 45 second probe bound are the ones the design already chose.
