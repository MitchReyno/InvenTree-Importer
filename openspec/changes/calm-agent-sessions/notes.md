# Implementation notes

PR-A delivers task 1. Tasks 2 to 4 remain.

## Changes to the plan

None.

## Decisions made during implementation

- **2027-01-02T16:35+11:00, task 1:** A question doesn't end a group, although the audit first proposed that it should. An agent can ask one question for each lot, which would leave the history as long as before.

## Pre-review impact check

- **2027-01-02T16:40+11:00, PR-A:** Readers of history summaries are the history rows, the drawer and recent activity, which takes an answer's text from its summary and nothing from a proposal's. Links that move to an entry now open the group around it. A group of several lots hid that some were provisional, so it now counts them. An unread message shows Delivered only while its session can still read it.

## Review rounds

- **2027-01-02T17:00+11:00, PR-A, round 1 (GPT-6.2 Sol on 2b3966d6f):** One blocking and two non-blocking findings, all from this change. An answer was said to stay Delivered after its session ended. Answers get no release row, so it could not happen, but the query behind it served no purpose and was removed, and the spec now says answers go from Sent to Read. Grouped lots now say what became of them, and grouped photos say they were prepared, not viewed. Impact: both are words made from the group's own entries; the drawer's folded line keeps its specified wording.

- **2027-01-02T17:25+11:00, PR-A, round 2 (GPT-6.2 Sol on d931388d3):** One blocking and one non-blocking finding, both from this change. Nothing told an open page that a message had been given to its session, so a live page could go from Sent to Read. The first release of a message now sends `session_changed` in the same transaction. A group of identities said Identified when some lots had only markings, so it now says Examined, and grouped facts say Checked for the same reason. Impact: all four callers of `releaseInboxItems` hold the batch's share lock and already append this event for acknowledgements; a repeated release returns no row, so it sends nothing.

## Open items

None.
