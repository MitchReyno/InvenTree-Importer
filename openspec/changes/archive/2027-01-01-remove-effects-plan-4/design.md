# Design assessment

## Context and grounding

Low complexity, wide reach. Each module already had a `/5` branch and a `/4` branch, and only the first stays. The risk is a guard that quietly stops guarding, or `/5`'s sealed bytes changing.

## Goals and constraints

[proposal.md](proposal.md) has the scope. Two constraints shape the work:

- `/5` plans, and both manifests, keep their exact bytes.
- A write is still refused without a capability that the kind of profile sending it holds.

## Decisions and alternatives

### D1. One holder table replaces the gating table

`CAPABILITY_GATES` said which kinds each capability admits. With `/4` gone, both capabilities admit every kind, so the table and the helpers that read it go. `CAPABILITY_HOLDERS` keeps who may hold each one. The transport asks one question before every effects send, and before the reads it already gated: does this profile's kind hold this capability? Reads of an order and of an uploaded file check only the target, as before.

One difference between the two remains. InvenTree 1.7 takes a new parameter template only from staff, which a designated writer isn't, so `templateCreationAdmitted` stays.

Rejected: keeping the table with one row per capability and every kind in it. Nothing could ever fail it.

### D2. Optional plan fields become required

`details`, `tags`, `catalogue`, `existingPartChanges`, `manufacturerDatasheets`, `recordFiles` and a Part file's `comment` were optional in the types only because `/4` lacked them. The decoder already required them of `/5`. They are required in the types too, so a reader can't treat an absent field as an empty one.

### D3. The bytes are pinned

A unit test holds the SHA-256 of a sample `/5` plan and of both manifests, measured on `main` at `0de1a6d7` before any edit. It replaces the test that pinned `/4`'s bytes when `/5` was added.

### D4. The migration deletes the mock's deployments and refuses a designated one

`0133` deletes `owned-fake-effects/4` deployments and narrows the capability check to the two that stay. A row on `inventree-effects/1` makes the new check fail, so the migration rolls back and nothing is lost. Deleting a designation would forget which real server an intake database writes to. The maintainer confirmed none exists.

The trigger functions that name `inventree-effects/1` stay as they are. The check refuses the value before they could matter, and rewriting three functions to drop an unreachable name adds risk for nothing.

### D5. Tests keep their claim, not their version

A case that ran on `/4` because its fixture did moves to `/5`. A case about the boundary either checks the rule that remains (no capability, or one of the wrong profile kind) or is removed as unreachable. The PR lists each removed case.

### D6. The `/5` mock can hold a reply

Three cases hold a request open while something else changes. Only the `/4` mock could do that, because the `/5` mock answers requests one at a time and a held one would block the rest. It now works the request out in its turn and keeps back only the reply, which is what a slow network does.

### D7. The mock's 1.5.0 behaviour goes in a second PR

It is test-only and large, and PR-A is easier to review when the mock's answers don't change under the tests that moved.

### D8. The behaviour that stays is named for InvenTree 1.7.8 and built from its recordings

`FakeBehaviour` is `owned-fake` or `inventree-1.7.8`. Every reply the mock builds from a recording now takes it from `inventree-1.7.8/`. Most came from `inventree-1.5.0/`, which only the removed behaviour had to match.

`owned-fake` answers reads alone. It could also take writes, but no run uses it, so the handlers for them go. With both gone, every behaviour that holds a run's records also lists them, which fixes #1357.

Files keep `1.5.0` in their names, except the one named for the fifth plan. #1220 rebuilds them, and renaming them twice helps nobody.

## State, authority and failure behavior

No persisted field is added. `executor_deployment.capability` keeps its meaning, and its allowed values shrink to two.

| Field                            | Meaning                    | Set by                           | Cleared by                                                          | Read by                                                     | Invariant                                                                     |
| -------------------------------- | -------------------------- | -------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `executor_deployment.capability` | What a deployment may send | Designation; the mock's start-up | Never, except by `0133`, which deletes the row of an owned `/4` one | Preparation, approval, the runner's start and each dispatch | One of `owned-fake-effects/5` and `inventree-effects/2`, on `bench-effects/5` |

A retained `/4` plan can't be read: the decoder refuses it with `unsupported_effects_plan`, as it does `/1` to `/3`.

## Verification strategy

- Unit: the pinned bytes; the holder table; every effects send and gated read refused without the right capability, with nothing sent.
- Integration on PostgreSQL: the migration (a `/4` row goes, `/5` rows stay, a designated `/4` row refuses it, and a row an approval names refuses it), and every executor, preparation and review file that ran on `/4`.
- Seeded sequence tests keep their seeds and counts. Two of them ran each seed on both versions and now run it on one.
- Not established here: behaviour against a real InvenTree. The [qualification run](../../../../intake-server/src/dev/qualification/README.md) on 1.7.8 covers `/5`, whose requests don't change.

Core flows touched: None. No flow's behaviour or boundary changes, and the register's tests keep their claims. Two entries name a renamed file.

## Migration, rollout and recovery

The migration runs with the release that removes the code. A database that refuses it still works with the previous release. To recover, wipe the development batches that name the `/4` deployment, as [development](../../../../docs/development.md) describes.

An open browser tab from before the release can't write until it reloads, because the client level changed.

## Risks and open decisions

- `bi-005-purchase-order-support` holds deltas on "Target effect capability gating", "Stock item notes are created and read back only" and some `apply-execution` requirements, written against text that names `/4`. Whichever change archives second rebases its deltas on the merged text. `pnpm openspec:overlap` lists them.
- Removing a version check could let a send through that was refused before. The one that changed, a send on a `/4` capability, can no longer be configured: the runner's configuration, the transport and the database each refuse the value.
