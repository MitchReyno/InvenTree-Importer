# Design

## DR-1: The apply carries the impact the operator saw

The apply of a command requires `previewed`, the impact its preview answered. The server makes the change, measures its impact as before, and refuses with 409 `impact_changed` when that differs. The transaction then rolls back. A preview can't carry `previewed`, so neither form can be mistaken for the other.

A digest would be smaller, but it would be another value to define and keep stable, and the impact is bounded already.

Raising the batch's revision when a lot is marked reviewed was rejected. Every open edit in every window would then be refused for a change to nothing they hold.

## DR-2: What is compared

Everything in the impact. IDs of lots and Parts the change makes are left out, since a preview has none. Lists are sorted, so order never counts.

The same change on the same data must always have the same impact, or it could be refused for ever. Capture reads lots in ID order, and a Part takes values from its first lot, so random IDs for the lots a split or merge makes could change it. Those IDs are now worked out from the batch, the revision being made and the lot's place in the command, so a preview and its apply make the same ones. What InvenTree keeps is the contribution key, which stays random.

Both are measured under the batch's lock, which marking reviewed and preparing also take, so nothing can land between the check and the write.

## DR-3: Retries

An idempotency key answers before anything is measured. An exact retry of an applied change therefore gives its first answer, whatever was reviewed since. The retry sends the same `previewed`, as part of the same payload.

## DR-4: What the operator sees

Review treats the refusal as it does a newer batch. It says that nothing was applied and previews the change again, which now names the review it would undo.

No state is stored, so there is no lifecycle to record.
