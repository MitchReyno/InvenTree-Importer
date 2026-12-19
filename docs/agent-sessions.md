# How agent sessions work

**Purpose** — Trace a batch from observations to proposals an operator can review.

**Include** — Stage responsibilities, what a session can see and publish, and what happens when the operator changes the evidence or stops a turn.

**Exclude** — Use [runtime architecture](../intake-server/src/agents/ARCHITECTURE.md) for supervision and [execution](../intake-server/src/execution/ARCHITECTURE.md) for inventory writes.

## Follow a lot

For a `bench-intake-input/7` batch, Examine works across the batch. Match is application logic. It checks a stable identity against the target and gates follow-up work for each lot.

```mermaid
flowchart TD
  E[Examine] --> I[Stable lot identity]
  I --> M[Match]
  M -->|When a decision is needed| D[Operator decision]
  D --> M
  M -->|When allowed| R[Research]
  M -->|When allowed| P[Images]
  R -->|Identity amendment| M
  R --> V[Review current proposals]
  P --> V
  M --> V
```

Read the arrows as possible paths. A lot need not run both stages. The [Processing rules](../intake-server/src/processing/ARCHITECTURE.md) keep the version of the batch’s lead input across successors and replacements.
A retained `/6` lineage follows its own rules. A `/7` batch has no Inventory session.

- **Examine** reads observations and their evidence, notes markings verbatim and proposes ranked candidates and quantity estimates. Operator corrections remain distinguishable from agent revisions.
- **Research** works from the identity Match searched. It can amend identity, propose a full Part or fill named gaps according to its mode. In identify mode it cannot publish Part values.
- **Images** sees the lot’s observations and neighbouring items to keep out of frame. It publishes crop recipes through its image tool. Match can limit it to stock images.

## Check what a proposal relied on

The [stage contracts](../intake-server/src/agents/stages.md) define the sealed brief, instruction digest, evidence references, page limits and typed outputs. A session starts from that bounded view.
Reading a current page after an edit does not rewrite the original input. Check the revision, subject, sources and dependencies when deciding whether a proposal still applies.

A web citation is an agent report. It cannot establish that the app delivered or verified the page. Check the batch web policy before research and inspect claims before accepting them.

## Handle operator changes

- Answer the exact question against its attempt, input and capture revision. The app locks capture before jobs, attempts and questions and commits the answer with its edit, inbox item and events. A reply cannot grant a native tool permission.
- On an identity or evidence change, check currentness again. A changed Match outcome can hold a queued session without occupying a slot. A running session must acknowledge a current mode change before using it.
- A group shares a session slot. Check membership and per-lot eligibility before interpreting a waiting lot as a failed turn. A retired lot leaves cancelled.
- Cancellation or replacement cannot revive an earlier attempt. Check [continuation and diagnostics](../intake-server/src/agents/diagnostics.md) before retrying. Raw output can be retained separately after settlement and may contain sensitive material.

## Keep authority separate

A [shared guest](../tooling/deployment/README.md) is one trust domain. Review [credential handling](../intake-server/src/agents/credentials.md) before using real accounts.
An agent proposal never authorises an inventory write. Review current dependencies, obtain manual approval and check the designated or owned target before dispatch.

For design evidence see the [stage contract change](../openspec/changes/archive/2026-12-13-agent-stage-inputs-outputs/) and its [input and output comparison](https://github.com/MitchReyno/InvenTree-Importer/blob/38cc74f30/docs/agent-sessions.md).
