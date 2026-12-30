# How agent sessions work

**Purpose** — Trace a batch from observations to proposals an operator can review.

**Include** — Stage responsibilities, what a session can see and publish, and what happens when the operator changes the evidence or stops a turn.

**Exclude** — Use [runtime architecture](../intake-server/src/agents/ARCHITECTURE.md) for supervision and [execution](../intake-server/src/execution/ARCHITECTURE.md) for inventory writes.

## Follow a lot

For a `bench-intake-input/7` batch, Examine works across the batch. Match is application logic. It checks a stable identity against the target and gates follow-up work for each lot.

```mermaid
flowchart TD
  E[Examine] --> I[Stable lot identity]
  E --> F[Lot facts]
  I --> M[Match]
  M -->|When a decision is needed| D[Operator decision]
  D --> M
  M -->|When allowed| R[Research]
  M -->|When allowed| P[Images]
  F -.->|Included in brief| R
  R -->|Identity amendment| M
  R --> V[Review current proposals]
  F --> V
  P --> V
  M --> V
```

Read the arrows as possible paths. A lot need not run both stages. The [Processing rules](../intake-server/src/processing/ARCHITECTURE.md) say when each starts.

- **Examine** reads observations and their evidence, records markings and ranks candidates in `examine-identity/2`. It publishes quantity and its basis, packaging, date code, condition and new old stock signals separately in `examine-facts/1`. Operator corrections remain distinguishable from agent revisions.
- **Research** works from the identity Match searched. It can amend identity, propose a full Part or fill named gaps according to its mode. In identify mode it cannot publish Part values.
- **Images** sees the lot’s observations and neighbouring items to keep out of frame. It publishes crop recipes through its image tool. Match can limit it to stock images.

A current facts record can supply the estimate for an unedited, agent-made lot. Accept or replace it in Review. Research receives current facts in its brief. Publishing facts alone starts no search or follow-up session.

## Check what a proposal relied on

The [stage contracts](../intake-server/src/agents/stages.md) define the sealed brief, instruction digest, evidence references, page limits and typed outputs. A session starts from that bounded view.
Reading a current page after an edit does not rewrite the original input. Check the revision, subject, sources and dependencies when deciding whether a proposal still applies.

Check confidence and sources on the individual value where the contract provides them. Markings and notes have no confidence level. Examine facts must rely on the lot’s own observation set and evidence.
Research values can cite delivered evidence. Any web page they cite must also appear in the proposal’s top-level sources.

A web citation is an agent report. It cannot establish that the app delivered or verified the page. Check the batch web policy before research and inspect claims before accepting them.

## Handle operator changes

- Answer the exact question against its attempt, input and capture revision. The app locks capture before jobs, attempts and questions and commits the answer with its edit, inbox item and events. A reply cannot grant a native tool permission.
- Setting the quantity takes precedence over the facts and leaves them current, with identity and Match. A quantity question answered without setting one makes the facts stale. Regrouping observations invalidates both the facts and identities that relied on the changed observation set.
- Correcting an observation’s count or same-item mark leaves Examine’s identity and Research’s amendments current. The facts and other outputs that cite the observation become stale, and only their sessions and the lead are told. The lot carries on. Correcting its reading or region makes the identity stale too.
- A lot stays in its Research and Images sessions when its identity changes. Each is told to stop work on it, and is refused if it publishes, asks or flags about it. Once Match settles, it is told what the lot is now and which outputs, questions and flags to decide on. The group’s other lots carry on. A held lot is not a failed one.
- A session told to decide on an output can keep it whole or patched with `keep_output`, or publish a new one.
- An identity change closes no question. The session closes its own with `close_question`, giving a reason. An answer to a question asked under an earlier identity still counts, and the session is told both revisions.
- Publishing a lot’s current identity again unchanged stores nothing. One that says the same with other evidence or confidence is stored, keeping the identity revision and Match notes. Outputs citing the replaced one become stale.
- On an identity or evidence change, check currentness again. A changed Match outcome can hold a queued session without occupying a slot. A running session must acknowledge a current mode change before using it.
- A group shares a session slot. Check membership and per-lot eligibility before interpreting a waiting lot as a failed turn. A retired lot leaves cancelled.
- Cancellation or replacement cannot revive an earlier attempt. Check [continuation and diagnostics](../intake-server/src/agents/diagnostics.md) before retrying. Raw output can be retained separately after settlement and may contain sensitive material.

## Keep authority separate

A [shared guest](../tooling/deployment/README.md) is one trust domain. Review [credential handling](../intake-server/src/agents/credentials.md) before using real accounts.
An agent proposal never authorises an inventory write. Review current dependencies, obtain manual approval and check the designated or owned target before dispatch.

For design evidence see the [stage contract change](../openspec/changes/archive/2026-12-13-bi-022-agent-stage-inputs-outputs/) and its [input and output comparison](https://github.com/MitchReyno/InvenTree-Importer/blob/7c7fcb3aeadb8afde883ef940aeef6a8cf099040/docs/agent-sessions.md).
