# bi-053-module-public-surfaces

Each intake-server module exposes a public surface, its `*.service.ts` files plus named type and contract files, and other modules import nothing else. It extends BI-052's rule for data access to all code. Placeholder only, no proposal or implementation planned yet.

The agents and processing modules import each other. On `main` at `894db3ed` (2026-12-22), counting non-test sources: 55 agents files import 38 distinct processing files, and 20 processing files import 16 distinct agents files (for example `agents/resolve-selection.ts`, `agents/session/session-list.repository.ts` and `agents/tools/refusal.ts`). This change owns breaking that cycle. [`bi-079-split-session-tool-handlers`](../bi-079-split-session-tool-handlers/) splits the session tool handlers inside agents and changes no edge; moving the reliance checks into Processing was considered there and left here.
