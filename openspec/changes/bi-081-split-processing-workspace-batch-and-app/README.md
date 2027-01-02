# bi-081-split-processing-workspace-batch-and-app

Split the three most-changed frontend files, `ProcessingWorkspace.tsx`, `Batch.tsx` and `App.tsx`, by moving plain decisions into tested functions and App's two contiguous hook runs into hooks, without changing behaviour or hook order.
In progress: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). The frontend work still open in [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/) changes the same files, and whichever lands second takes the other in.
