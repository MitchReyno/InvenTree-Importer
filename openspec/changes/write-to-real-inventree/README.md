# write-to-real-inventree

Let Bench Intake apply an approved plan to a real InvenTree server. Today the app only writes to its own fake inventory: the transport refuses any write that is not to an owned literal-loopback target (`inventory-target-protection`), the apply runner refuses other profiles with `owned_fake_manual_runner_required`, and the launcher refuses a writable local or external server with `inventree_writes_not_supported`. Every write capability (`owned-fake-stock/1`, `owned-fake-media/1`, `owned-fake-effects/1` to `/3`) is fake-only. This is BI-042.

Not planned yet. Plan it in full when it is picked up.

## What the plan must settle

- **A real write profile.** A capability for a real target, the endpoints and effects it allows, and how a deployment is provisioned and activated for it, keeping the executor's guarantees: one committed intent per request, at most one send, unknown outcomes stay unknown, recovery only under the original run.
- **Attribution on the real API.** The executor's `bi1:<source>:<contribution>` stock barcode is only honoured by the fake: InvenTree's stock-create serializer has no writable `barcode` (see the [executor architecture](../../../intake-server/src/execution/ARCHITECTURE.md#scope-and-capability)). The Python CLI attaches its `invimport:<file>:<line>` barcode another way, and InvenTree's uniqueness then refuses a duplicate. The plan must choose how a real create is attributed and how a lost acknowledgement is verified.
- **Qualification.** Compatibility with the pinned InvenTree version, the token's identity and permissions, and evidence from the local development InvenTree (BI-009) before any external server.
- **Target safety.** Which origins may be written, how the protected set and the read-only web transport carry over, and how a mistaken target is refused before any request.
- **The fake.** Checking `intake-server/tests/fixtures/inventory-fake.ts` against the real server's behaviour for each endpoint the executor uses, with citations, so passing tests stay meaningful.

## Related

- BI-043 (`import-parity-with-cli`): the record details the CLI writes and the app does not.
- BI-005 (`purchase-order-support`) and BI-015 (`complete-design-refresh-backend`): purchase orders and descriptions.
- BI-022 (`agent-stage-inputs-outputs`): switches on `owned-fake-effects/3` (Part images, datasheet and parameter fills).
