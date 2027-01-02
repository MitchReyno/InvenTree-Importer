# Change notes

- 2027-01-02T15:45:02+11:00 Review round 1 of the plan (Claude Opus 5.6, `87a0dea33`): eight blocking, nine not. All fixed in the plan.
  - Three were in the rules for events: a pick still being read had no state, **Keep mine** could be undone by an earlier save's late answer, and typing could pass through an equal value and change the field.
  - Three were holders or senders left out: answers and messages in Records, a file's note, and the two ways to save that don't go through `commit`.
  - Batch defaults doesn't fit, because it isn't on a batch's page and its server can't answer a save twice. #1404 gets its own fix.
  - \#1933 was wrong and is closed. A typed group name holds newer files back, so the save is refused.
- 2027-01-02T15:54:48+11:00 Review round 2 of the plan (Claude Opus 5.6, `459ef7cf5`): five blocking, seven not. All fixed in the plan.
  - Both rounds found holders the search had missed. A list kept by hand also stopped `forms-keep-their-revision`. So the contract's own kinds of change are now the list, in one table that must answer for each to compile.
  - Files and instructions answer a repeated request with the state as it is by then. An answer is now taken as a read, and never as proof of what is saved.
  - A save whose values have no base is no longer sent again by itself. An attachment would have been replaced unseen that way.
- 2027-01-02T16:09:29+11:00 Review round 3 of the plan (Claude Opus 5.6, `027d9f6fa`): three blocking, eight not. All fixed in the plan.
  - Two were again a form or a page left out: a group's instructions hold newer files back after PR-G, and the field questions are also on Examine.
  - The plan had one table of forms and another of what stops waiting, and nothing compared them. There is now one table of every page, made by following its imports. It also moved `ObservationMove` to PR-E and `TellExamine` to PR-F, which the review hadn't found.
  - The owner was told most forms already save again by themselves. Records, files and instructions don't.
- 2027-01-02T16:27:12+11:00 Review round 4 of the plan (Claude Opus 5.6, `cb12ed775`): two blocking, eight not. All fixed in the plan. It found no missing form.
  - Between PR-D and PR-E, **Save again to replace** would have been refused for ever, because the form would name what it began from and not what it was last told.
  - "Newest by revision" missed changes that raise no revision, such as a deleted photo.
  - \#1946 joined the fixes. A review of #1907 found it.
- 2027-01-02T16:30:09+11:00 The owner approved PR-A to PR-C and the first answer to each choice. PR-D on waits for the measurements after PR-C.
