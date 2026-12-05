# Implementation notes

In progress: PR-A re-plans the synthetic lead after a `stale` `propose_lot` and makes its identities cite only active lot members.

## Changes to the plan

- **2026-12-06T09:40+11:00, task 2 (PR-A):** The design recorded a suggested placement on each observation (`suggestedFor`). Intersecting each lot's unpublished observations with the members of the fresh read already covers a full or partial suggestion, so no checkpoint field was added. The design and tasks were updated to match.

## Unexpected challenges

- **2026-12-06T09:40+11:00, task 2:** The fast tests' scripted batch reads listed lots without members, so once identities cited only members, ten existing tests stopped publishing. The scripted server now reports as members the observations its accepting `propose_lot` replies placed, unless a scripted read lists members of its own.

## Decisions made during implementation

None.

## Open items

- Operation IDs for agent write tools remain open in `openspec/changes/harden-validation-follow-ups/notes.md`. They are outside this change's scope.
