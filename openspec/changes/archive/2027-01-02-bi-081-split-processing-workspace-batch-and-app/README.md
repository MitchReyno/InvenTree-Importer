# bi-081-split-processing-workspace-batch-and-app

Split the three most-changed frontend files, `ProcessingWorkspace.tsx`, `Batch.tsx` and `App.tsx`, by moving plain decisions into tested functions and App's two contiguous hook runs into hooks, without changing behaviour or hook order.
Done: #1787, #1794 and #1797. See the [proposal](proposal.md), [design](design.md), [tasks](tasks.md) and [notes](notes.md).
