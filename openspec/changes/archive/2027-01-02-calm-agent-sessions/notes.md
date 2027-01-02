# Implementation notes

Every task is delivered: #1950 (history), #1969 (page layout) and #1986 (questions). This archive closes the change.

## Changes to the plan

None.

## Decisions made during implementation

- **2027-01-02T16:35+11:00, task 1:** A question doesn't end a group, although the audit first proposed that it should. An agent can ask one question for each lot, which would leave the history as long as before.

## Pre-review impact check

- **2027-01-02T16:40+11:00, PR-A:** Readers of history summaries are the history rows, the drawer and recent activity, which takes an answer's text from its summary and nothing from a proposal's. Links that move to an entry now open the group around it. A group of several lots hid that some were provisional, so it now counts them. An unread message shows Delivered only while its session can still read it.

- **2027-01-02T20:10+11:00, PR-B:** The drawer shares the history rows, bubbles and dividers, so days and clock-only times apply only where the page asks for them. Hiding a lone attempt's divider applies to both; a failed one keeps it, since it holds the failure, raw output and Start fresh. `attemptFailed` is now the one rule for that. Briefs and a group's own entries follow the same times. Links in the side panels drop their verb, and the agent-reported mark moved out of every web link.

- **2027-01-03T04:00+11:00, PR-C:** A number answer is the same value picked or typed, so what applies, summarises and delivers answers is unchanged. Every reader of a number step's answer kind was listed: the attention projection, briefs, answer summaries and dedupe read only its kind or the answer. Match's form shares the stepped form and has no number steps. A quantity field question now always takes a typed number, and the field answer already checked that `other` allows one. `QuestionCard` is shared with Match and the gallery; Match's candidates take the whole width, so its card keeps its layout.

## Review rounds

- **2027-01-02T17:00+11:00, PR-A, round 1 (GPT-6.2 Sol on 2b3966d6f):** One blocking and two non-blocking findings, all from this change. An answer was said to stay Delivered after its session ended. Answers get no release row, so it could not happen, but the query behind it served no purpose and was removed, and the spec now says answers go from Sent to Read. Grouped lots now say what became of them, and grouped photos say they were prepared, not viewed. Impact: both are words made from the group's own entries; the drawer's folded line keeps its specified wording.

- **2027-01-02T17:25+11:00, PR-A, round 2 (GPT-6.2 Sol on d931388d3):** One blocking and one non-blocking finding, both from this change. Nothing told an open page that a message had been given to its session, so a live page could go from Sent to Read. The first release of a message now sends `session_changed` in the same transaction. A group of identities said Identified when some lots had only markings, so it now says Examined, and grouped facts say Checked for the same reason. Impact: all four callers of `releaseInboxItems` hold the batch's share lock and already append this event for acknowledgements; a repeated release returns no row, so it sends nothing.

- **2027-01-02T18:20+11:00, PR-A, round 3 (GPT-6.2 Sol on 55530e3ed):** One finding marked blocking and three not. A message taken as a turn ends shows Delivered although its agent hasn't seen it. Kept, and defined in the spec and design: the session holds it, it is unread, and the app already words that row so. Sending the event from inside the release could deadlock two reads of one group, and its query crossed module ownership. The event now goes once, last, from each delivery's own transaction. Rule for both rounds: the mark says what the release row says, and the transaction that writes it announces it last. All four releases were checked against it.

- **2027-01-02T18:55+11:00, PR-A, round 4 (GPT-6.2 Sol on bd6d79983):** No blocking findings. Two on wording that claimed more than the agent did: a low-confidence guess now reads Suggested, a group holding one reads Examined, and recent activity says an Examine facts record checked details.

- **2027-01-02T21:05+11:00, PR-B, round 1 (GPT-6.2 Sol on a2650bd92):** Two blocking findings and one not, all from this change. The waiting line led to the step, not the question, and was missing when a filter hid the card. It now names the question from Processing, or shows the hidden card. A page of one retry lost why it started, since its list holds one attempt; only attempt 1 now goes without a divider. The rail stopped short at a day heading and now breaks there. Impact: the waiting rule is one function read only by the page; the drawer uses the same divider rule and names no days, so its rail is unchanged.

- **2027-01-02T21:40+11:00, PR-B, round 2 (GPT-6.2 Sol on 095c1fef6):** One blocking finding and one not, both from this change. The waiting line read only the page's own lot, so another lot's question of a shared session went unnamed, and a kept draft could hide the line. It now reads every lot's open questions of the session, less those answered in this tab. A photo viewed at one page and cited at another was in both panels and is now matched by version. Rule for both rounds: which questions are open comes from Processing for the whole session, and the history only says whether a card shows. `questionsInSessions` is now the source for the page's line and its answered group.

- **2027-01-02T22:15+11:00, PR-B, round 3 (GPT-6.2 Sol on 3812ecae9):** One blocking finding and one not, both from this change. The waiting line was missing while the history was unavailable. This was the third case of one class, so the line is no longer worked out inside the loaded page: one rule, read by the page's frame, covers every state of the history. Processing says whether the session waits and on what, and the history only says whether a card shows. It stays out of a first load, where the card may be about to appear. An older-read status that showed nothing still kept the toolbar's row; both now share one condition. Impact: `UnreadSessionState` and the line share `unreadSession`, so pinned and parked lots follow one rule; the drawer's header keeps its behaviour.

- **2027-01-02T22:45+11:00, PR-B, round 4 (GPT-6.2 Sol on 08f55d3bf):** One blocking finding and one not, both from this change. Processing can report an end before the history refresh lands, so an empty page could say nothing was recorded. It now says so only when the history itself lists the attempt as ended, and otherwise that the history is still updating. Groups worked out their days once per entry, and now once per group and only where days show. Impact: the page joins two reads, so each claim was checked against the read it needs: working, waiting to start and the waiting line need only Processing, and nothing recorded needs the history.

- **2027-01-02T23:10+11:00, PR-B, round 5 (GPT-6.2 Sol on 5eb464ad3):** One blocking finding and one not, both from this change. The line for a history behind Processing said it was still updating, which is untrue once its refresh fails. It now says what the session did hasn't loaded yet, which holds either way, and the header says when a refresh failed. A clock-only time no longer formats its date first. Impact: the other empty lines claim nothing about the history's refresh.

- **2027-01-02T23:40+11:00, PR-B, round 6 (GPT-6.2 Sol on 3ab1f612e):** One blocking finding, from this change. With Processing unavailable, an empty page could keep saying the session was waiting to start. Rounds 4 to 6 were one class: a line claiming something live that one of the page's two reads can't back. Rule: each claim needs the reads behind it, and without them the page says only that nothing has loaded. `emptySession` holds the rule, and a test crosses every state and standing of both reads. Impact: the waiting line makes the same kind of claim, so it now reads as last known while Processing is unavailable; the now dot already needs a current read.

- **2027-01-03T00:10+11:00, PR-B, round 7 (GPT-6.2 Sol on 5f4eb3896):** One blocking finding, from this change and the same class. "Recorded nothing" was left out of round 6's rule, so it showed from an old empty read while the history was unavailable. Availability is now checked before every claim. A cancelled session can also record while it winds down, so that line needs an up-to-date history listing a stopped session. The test now crosses session states too. Impact: no other line on the page is exempt from the check.

- **2027-01-03T00:45+11:00, PR-B, round 8 (GPT-6.2 Sol on 78617129f):** One blocking finding, the fifth of its class: an empty page could say the agent was working after its history showed it stopped. The design was the cause, since the conversation repeated what the header already says from the right read with its standing. The lines for working, waiting to start and ended are gone, with `emptySession`. An empty conversation now says only that there is nothing to show, which depends on no state. This departs from the Calm session board, which had a line for each.

- **2027-01-03T01:20+11:00, PR-B, round 9 (GPT-6.2 Sol on dc6489f79):** No blocking findings. Two not, both from this change and both fixed: the side panels went while a check for older history could still find entries, and a message on its way could sit under an earlier day. Impact: the panels and the Load older button now follow the same two cursors, and the drawer names no days, so its pending messages are unchanged.

- **2027-01-03T02:00+11:00, PR-B, round 10 (GPT-6.2 Sol on fb0aa6c4b):** One blocking finding and one not, both from this change. Round 9's fix dated a message on its way by the clock now, so one sent near midnight could move to the wrong day. The store now keeps when each send started, set on start and retry, kept when it settles and dropped with the send, and the row's day comes from it. The header's Details was too small to tap on a phone and now has the touch size. Impact: sends are kept in memory only, so none lacks the time; the other readers of a send ignore it.

- **2027-01-03T02:30+11:00, PR-B, round 11 (GPT-6.2 Sol on b5ab8b73c):** Two findings marked blocking, both from this change and both needing a message in flight or unconfirmed across midnight: it can sit below the new day under a repeated heading, and a retry after midnight takes the retry's day. Below the agreed bar of normal use, since only a heading is wrong and only until the history returns the message, so both went to #1984.

- **2027-01-03T05:30+11:00, PR-C, round 1 (GPT-6.2 Sol on 4bb3e5545):** One blocking finding and three not, all from this change. Picking a suggestion overwrote a typed number. The pick is now its own field and the quantity is worked out from both, so neither loses the other. An asked question no longer links to itself, the field for another number sits beside its radio's label instead of inside it, and the fixture's question comes from one source with the links the server sends. Impact: `quantityOf` is the only reader of the two fields, used by the check, the fix message and the answer; `OptionRow`'s other users pass no field.

- **2027-01-03T06:10+11:00, PR-C, round 2 (GPT-6.2 Sol on d72480be0):** One blocking finding and one not, both from this change. In Records a listed answer saves when chosen, so choosing one dropped a typed quantity, which more questions now take. The listed answers wait while something is typed, and the form says why. The fixture's question now has one time in both reads. Impact: the same form asks about packaging, condition and date code, which had the same loss before this change and follow the same rule now; the MPN question has its own form, which only fills in fields.

- **2027-01-03T06:50+11:00, PR-C, round 3 (GPT-6.2 Sol on d797adad7):** No blocking findings. Two not, both from this change and both fixed. Match passed its candidates as pictures, so they were squeezed into half of a wide card; they now have a slot of their own across it. The fixture's question lacked the map link the server adds. Impact: every `QuestionCard` and `SteppedAnswerForm` was listed: session questions pass pictures, the two Match forms pass candidates or nothing, and the gallery passes close-ups.

- **2027-01-03T07:20+11:00, PR-C, round 4 (GPT-6.2 Sol on 05b045170):** No blocking findings. One not, from this change: no test would catch Match's candidates going back beside the answer. Match's form test now checks they aren't in the pictures column. The width itself is one grid rule and has no browser check.

## Open items

- Introduced by PR-B: #1984, a session message in flight across midnight can sit under the wrong day. Left because it is rare and corrects itself.

- Pre-existing: an older page already loaded keeps a message's earlier mark after the session reads it. PR 1945 of [bi-028-push-agent-activity-live](../../bi-028-push-agent-activity-live/proposal.md) has since made the page read older entries again, so the mark catches up.

- Not measured: how often agents suggest quantities. The `ask` tool tells them to, and the plain number field shows when they don't.
