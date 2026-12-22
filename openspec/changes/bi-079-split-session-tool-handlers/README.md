# bi-079-split-session-tool-handlers

Split `intake-server/src/agents/tools/handlers.service.ts` into layered modules (evidence scope, session envelope, messages, image delivery, image tools, questions, publication), keeping each tool's orchestration in the registry, without changing behaviour.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). The agents↔processing import cycle stays with [`bi-053-module-public-surfaces`](../bi-053-module-public-surfaces/).
