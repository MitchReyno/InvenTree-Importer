# Change notes

- 2027-01-02T15:45:02+11:00 Review round 1 of the plan (Claude Opus 5.6, `87a0dea33`): eight blocking, nine not. All fixed in the plan.
  - Three were in the rules for events: a pick still being read had no state, **Keep mine** could be undone by an earlier save's late answer, and typing could pass through an equal value and change the field.
  - Three were holders or senders left out: answers and messages in Records, a file's note, and the two ways to save that don't go through `commit`.
  - Batch defaults doesn't fit, because it isn't on a batch's page and its server can't answer a save twice. #1404 gets its own fix.
  - \#1933 was wrong and is closed. A typed group name holds newer files back, so the save is refused.
