# bi-079-split-session-tool-handlers

Split `intake-server/src/agents/tools/handlers.service.ts` by responsibility (evidence delivery, image tools, questions, publication, the tool registry) and move the reliance and provenance checks Processing owns into a Processing service, without changing behaviour.
Planned in full: see the [proposal](proposal.md), [design](design.md) and [tasks](tasks.md). The agents↔processing import cycle stays with [`bi-053-module-public-surfaces`](../bi-053-module-public-surfaces/), which this change makes smaller.
