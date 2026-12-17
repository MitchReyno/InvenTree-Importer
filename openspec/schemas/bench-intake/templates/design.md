# Design assessment

<!-- Authoring rules: `openspec/schemas/bench-intake/guides/planning.md#proportional-design-assessment`. Keep this brief when existing patterns suffice; do not fabricate alternatives. -->

## Context and grounding

Summarize affected boundaries, existing patterns and repository evidence. State the complexity assessment.

## Goals and constraints

Link `proposal.md` and relevant requirements. State design outcomes and constraints without restating the full proposal.

## Decisions and alternatives

For each material decision, add a titled subsection with choice, rationale, rejected alternatives and accepted trade-offs. Carry forward the proposal's reuse evidence and refresh it if assumptions changed. State briefly if no new architectural decision is needed.

## State, authority and failure behavior

Document applicable data flow, state ownership, revisions/identity, authorization, effects, uncertainty, recovery and compatibility. Include a state table (field, meaning, set by, cleared by, read by, invariant) whenever persisted state is added or altered.

## Verification strategy

Map outcomes and material risks to unit, contract, integration, process, UI or manual checks, naming the boundary each establishes and any synthetic or unavailable limits.

Core flows touched: for each flow the change touches or makes, give its ID in `tooling/test-obligations/register.json`, what the change does to it, and the flow test that is the evidence for each side it touches: an existing one that already exercises the changed behaviour, or the one the change adds or extends. A new flow also gets its register entry in the pull request that builds it. State `None` with the reason when no flow is touched.

## Migration, rollout and recovery

Describe applicable migration, deployment, observability, rollback and retained-effect handling, or state why they do not apply. Follow `AGENTS.md` (`Database contents`) for pre-change rows until real batches exist.

## Risks and open decisions

Record remaining risks, mitigations, deferred limits (with owning follow-up) and unresolved decisions requiring the user. State `None` when resolved.
