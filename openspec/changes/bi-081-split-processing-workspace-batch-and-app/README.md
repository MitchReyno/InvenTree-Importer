# bi-081-split-processing-workspace-batch-and-app

Split the three most-changed frontend files, `ProcessingWorkspace.tsx`, `Batch.tsx` and `App.tsx`, by moving plain decisions into tested functions and App's two contiguous hook runs into hooks, without changing behaviour or hook order.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). It waits for the frontend work still open in [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/).
