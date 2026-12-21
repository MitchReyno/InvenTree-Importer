---
name: planned-functionality
description: Capture, find and maintain planned work in repository OpenSpec changes. Use for briefs, priorities, dependencies, decisions and historical BI lookups. Capture does not authorize implementation.
---

# Planned functionality

Read [the workflow](../../../docs/openspec.md#capture-and-change-identity) and the applicable schema guide.

1. Search by meaning, title and old names. Use `pnpm openspec:backlog --history` and inspect related proposals, briefs and archived decisions. Check known issues separately.
2. Reuse a matching change. For independent work, check for name collisions and announce the slug and numbering choice. For numbered work run `pnpm openspec:new change-name --description "Brief intent"`. Keep its full returned name. Native `openspec new change` remains valid offline for unnumbered work. Record the requested outcome, limits and open questions in its README. A brief is sufficient until planning is requested.
3. Keep optional assessments and decisions under `x-planning` in that change’s `.openspec.yaml`. Keep human rationale in YAML comments. Preserve unknowns and evidence. Check dependents when decisions change. A replacement must identify its successor and leave no dependency cycle.
4. Run `pnpm openspec:backlog` and look up the change by name. For existing IDs verify the lookup still resolves. Never invent or reassign IDs. Use the linked recovery instructions after uncertain dispatch.
5. For a full plan use the project OpenSpec lifecycle. Keep the canonical change name in delivering branches, commit and PR scopes. Link related owners directly and replace a superseded brief with a short pointer.

Keep capture local to the repository. Do not authorize implementation, live access, deployment or external messages from a planning decision.
