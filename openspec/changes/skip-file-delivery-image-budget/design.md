# Design assessment

## Context and grounding

The 8 MiB run budget is enforced in the session coordinator, in `reserveImageBudget`, before a tool reply is sent. The guest then, in file mode, writes one image to an owner-only file and replaces the image block with `local_file.path`. The model reads that path with its own tool. Inline mode leaves the image block in the reply the model sees, so the budget still applies there.

The coordinator previously did not receive `INTAKE_VM_EVIDENCE_DELIVERY`. The guest parser in `stage-evidence.ts` already maps unset and `file` to file, and `inline` to inline, and refuses anything else. The development launcher already resolves the same value for the relay.

This is a small change to an existing decision. No new component is needed.

## Goals and constraints

File delivery must not withhold an image because the run's 8 MiB budget is spent, and must not count the image against that budget. Inline delivery and sessions with no VM bridge keep today's behavior. Per-image bounds (`AGENT_IMAGE_MAX_BYTES`, long-edge limits) and `FIGURE_PREVIEW_MAX_BYTES` stay, because they size one reply for the 12 MiB evidence frame. The host-native prompt cap in `prompt.ts` is a different path and stays.

## Decisions and alternatives

### The coordinator learns the delivery mode and skips the reservation for file

The session worker, when it has a VM bridge, parses `INTAKE_VM_EVIDENCE_DELIVERY` with the guest's parser and passes the result into the tool context. `reserveImageBudget` and `releaseImageBudget` do nothing when the mode is `file`, and the image-tool check that refuses a spent budget does the same. Unset on that worker means file, matching the guest.

Rejected: skipping the budget in the guest after the coordinator has already omitted the image. The bytes are gone by then. Rejected: treating an unset mode as file on a worker with no VM bridge. That worker inlines images into the provider request and must keep the budget.

Accepted trade-off: a coordinator and a relay that disagree will disagree about the budget. The launcher sends one resolved value to both. A deployed coordinator must be given the same value as its relays. Unset on a VM coordinator means file.

### No new per-image cap

Original whole JPEG and PNG bytes are already allowed to exceed the 1.25 MiB preview cap, and a single reply already has to fit `evidenceReplyLimit` (12 MiB). Phone JPEGs of a few megabytes fit. An original whose base64 reply exceeds that frame still fails at the relay. This change does not add another cap in front of that frame.

## State, authority and failure behavior

The budget map stays per provider run. File delivery does not write to it, and a failed fetch in file mode does not subtract from it. A withheld inline image still releases its reservation when the final transaction is refused or rolls back. Photo views are recorded only when an image is actually returned, so a file-delivery fetch that would have been over budget now records a view, and an inline fetch that is over budget still does not.

Authorization, citation release and the evidence frame are unchanged. A session without a VM bridge never sets the delivery field, so its budget behavior is unchanged even if the variable is present in the environment.

## Verification strategy

A Postgres test fetches evidence with the run budget already full. Inline delivery returns no image. File delivery returns the image and leaves the budget map unchanged. An image-tool test does the same for `inspect_region`, which is the early spent-budget refusal. Development settings tests expect the session worker environment to carry the resolved mode, `file` by default and `inline` when set.

These tests use the fixture database and a child decoder. They do not start the guest or a provider.

## Migration, rollout and recovery

No migration. Restart `pnpm dev`, or the deployed coordinator and relays together, so the worker receives the mode. An existing turn keeps the mode it started with. Rollback is the previous coordinator build: file delivery counts against the budget again.

## Risks and open decisions

A single image whose tool reply exceeds the 12 MiB evidence frame still cannot be delivered. That is the existing frame, not the run budget. None otherwise.
