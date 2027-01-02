# Implementation notes

PR-A delivers task 1. Tasks 2 to 4 remain.

## Changes to the plan

None.

## Decisions made during implementation

- **2027-01-02T16:35+11:00, task 1:** A question doesn't end a group, although the audit first proposed that it should. An agent can ask one question for each lot, which would leave the history as long as before.

## Pre-review impact check

- **2027-01-02T16:40+11:00, PR-A:** Readers of history summaries are the history rows, the drawer and recent activity, which takes an answer's text from its summary and nothing from a proposal's. Links that move to an entry now open the group around it. A group of several lots hid that some were provisional, so it now counts them. An unread message shows Delivered only while its session can still read it.

## Open items

None.
