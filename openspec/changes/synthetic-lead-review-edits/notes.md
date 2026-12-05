# Implementation notes

In progress: PR-A re-plans the synthetic lead after a `stale` `propose_lot` and makes its identities cite only active lot members.

## Changes to the plan

- **2026-12-06T09:40+11:00, task 2 (PR-A):** The design recorded a suggested placement on each observation (`suggestedFor`). Intersecting each lot's unpublished observations with the members of the fresh read already covers a full or partial suggestion, so no checkpoint field was added. The design and tasks were updated to match.

## Unexpected challenges

- **2026-12-06T09:40+11:00, task 2:** The fast tests' scripted batch reads listed lots without members, so once identities cited only members, ten existing tests stopped publishing. The scripted server now reports as members the observations its accepting `propose_lot` replies placed, unless a scripted read lists members of its own.

## Decisions made during implementation

- **2026-12-06T10:30+11:00, review round 1:** Publication now checks, in order:
  - a lot missing from the read, which still fails a lot formed this turn;
  - a retired lot;
  - observations eligible to cite;
  - the set version, required only when something is cited.

  Under `/7`, the lead cites an observation only at the revision it recorded, from the brief's observation entries. It does not attach a newer revision to its old reading. A `/6` `propose_lot` retry leaves out the estimate when the fresh read shows the counted observation operator-edited. The design wrongly said a stale group's notices "come again": a failed session is not woken by its inbox (`WOKEN` in `intake-server/src/agents/instructions.ts`), so a replacement attempt plans the group again. The fast tests' scripted server now tracks members per lot and reports each recorded observation's revision.

- **2026-12-06T11:05+11:00, review round 2:** Checking the count only after a `stale` reply missed a replacement attempt whose opening read already showed the operator's edit; the opening read is now checked too. `/6` publication now also leaves out operator-edited observations, so a pending estimate is not published from a count Review corrected. The test stub passes `exact` pages through as scripted, for multi-page and expired-view cases.

- **2026-12-06T11:40+11:00, review round 3:** Checking the count against the opening read still missed a correction made before a later recording moved `base_revision` past it, so a `/6` lot proposed with a count is now planned from a read just before the call. A `stale` reply to a carried lot's publication was treated as final and dropped the lot; it now keeps the lot pending, as `tool_failed` does. The paging test now orders observations before lots, as the server does.

## Open items

- Operation IDs for agent write tools remain open in `openspec/changes/harden-validation-follow-ups/notes.md`. They are outside this change's scope.
