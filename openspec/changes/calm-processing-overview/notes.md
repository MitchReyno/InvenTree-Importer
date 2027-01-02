# Implementation notes

PR-A (#2005) delivered task 1, and PR-B delivers task 2. Task 3 remains.

## Changes to the plan

None.

## Reviews

- **2027-01-03T14:00+11:00, PR-A, round 1 (GPT-6.2 Sol on 445c46842):** Two blocking, one not, all fixed. A cut-off list gave partial counts for other tabs as totals. The progress card's "waiting for you" tally counted sessions whose question can no longer be answered, so it is gone; Needs you lists the questions that can be. Two links' touch areas overlapped. Impact: everything the card says from the list's length was checked against a cut-off list, which also stops it saying nothing here needs the operator.

- **2027-01-03T14:40+11:00, PR-A, round 2 (GPT-6.2 Sol on 512c4afd1):** Two blocking, one not, all fixed. The renamed work picker promised one step and can queue two, so it names both. A cut-off list said "Showing the first 200" on a card that shows fewer. This is round 1's class again: text taken from a batch-wide response for a card that shows part of it. The rule is now that the card says a number only for a complete list, and only for rows it counts itself; each of its five texts was checked against that. On a phone, "Full session" overlapped the row above it.

- **2027-01-03T15:30+11:00, PR-A, round 3 (GPT-6.2 Sol on d98dc05a1):** Two blocking, one not, all fixed. The card said nothing here needs the operator from a list still being refreshed. The work picker named both steps, but Match can allow only one, so it is now "Queue work for chosen lots" and its help says what decides. The all-sessions link overlapped the one above it on a phone. The first is the third case of one class, so the card now has one rule: only a current and whole list says that nothing waits. A test runs it over every mix of standing, truncation and rows.

- **2027-01-03T16:20+11:00, PR-A, round 4 (GPT-6.2 Sol on fa72e355b):** One blocking, pre-existing, one not, both fixed. Two current reads taken either side of a new question could hide it. `projectAttention` and `retainedJobsSource` both take every open question of the batch's jobs, so they can't differ for long, and the card now shows a question that either holds. Such a question also came after failed work; questions now lead.

- **2027-01-03T17:10+11:00, PR-A, round 5 (GPT-6.2 Sol on 2526bc3ea):** One blocking, pre-existing, fixed. If Capture's refresh failed just after such a question arrived, the card dropped it again. It now lists every question the page knows, whatever its read's standing, and shows that standing. One not blocking: a new question can sit below others for a moment even if it holds approval. Kept, and written into the spec, because its place comes from the Needs you read.

- **2027-01-03T18:00+11:00, PR-A, round 6 (GPT-6.2 Sol on b258c82d9):** No blocking findings. Fixed: Discard removed the button that held the keyboard focus, which now returns to the field. Filed: #2008, pre-existing.

- **2027-01-03T18:40+11:00, PR-A, round 7 (GPT-6.2 Sol on 9f6ba8fc7):** No blocking findings. Filed: #2010, pre-existing. Saving reloads the batch and remounts the field, so focus is still lost after Save.

- **2027-01-03T20:10+11:00, PR-B, round 1 (GPT-6.2 Sol on 68bd9c4fc):** Two blocking, two not, all fixed. Enter held on the menu's button opened it and then chose its first item, so every actions menu now ignores a held key. Research was said to have found Part details when it only reported a gap in the catalogue; the words now come from the fields it gives, and a new field must be placed to compile. Focus is handed over only after the operator used the control, and once its replacement is enabled. The naming test gives each candidate a confidence. Impact: the two other menus gain the held-key rule and lose nothing.

- **2027-01-03T21:00+11:00, PR-B, round 2 (GPT-6.2 Sol on 7e5a6b6ce):** Three blocking, one not, all fixed. Each blocking one was round 1's class again: words that claim more than was recorded. An MPN is now confirmed only at high confidence, identified at medium and suggested at low, output kept from before says so, and a conflict is "conflicting values". Every other phrase was then checked against all that its fields can hold. That changed one more: an identity settled without an MPN is "checked", not "confirmed". Session titles share the rule, so they change the same way. Enter still held after choosing Archive could press Resume, which now refuses a held key.

- **2027-01-03T22:10+11:00, PR-B, round 3 (GPT-6.2 Sol on a6ce27460):** Two blocking, two not, all fixed. Both blocking ones were the same class a third time, so the rule changed instead of the phrases: every verb must hold for any proposal of its kind. Only a value read plainly is identified or confirmed; the rest are proposed or suggested, and Research proposes Part details. Kept output is now worded in the shared rule, so the session page says it too, which it didn't before this change. A refused archive no longer leaves a focus move waiting.

- **2027-01-03T23:10+11:00, PR-B, round 4 (GPT-6.2 Sol on fb45e9ef1):** One blocking, three not. The blocking one was the same class: "confirmed" was said of an MPN that Match disputes. The history can't tell a settled proposal from a disputed one, so "confirmed" is gone and Research only proposes. This departs from the approved board's "Research confirmed BC547B". A patch that changes nothing was called an update, so kept output is now "reused" either way. A held Enter no longer opens the menu when focus returns to it. Not changed: the session page's short rows for Research and Images, whose words are true and match their groups; the design said otherwise and is corrected.

- **2027-01-04T00:20+11:00, PR-B, round 5 (GPT-6.2 Sol on f4cb59319):** None blocking, three not, all fixed. Focus is now handed over on the command's own answer, which replaces the tracking added in rounds 1 and 3, so a refusal of any kind leaves nothing waiting. An Examine group says "Identified" only when each of its rows does, through the shared rule. An unresolved identity that carries an MPN names it as proposed.

- **2027-01-04T01:00+11:00, PR-B, round 6 (GPT-6.2 Sol on 8cb18ebf1):** None blocking. One test gave an MPN without the evidence the contract requires with it; it now has some.

## Open items

- Pre-existing: #2008, a failed attention read drops a Match question from Needs you.

- Pre-existing: #2010, saving batch instructions with the keyboard loses the focus.
