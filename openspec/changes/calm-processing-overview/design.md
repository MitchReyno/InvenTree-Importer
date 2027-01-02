# Design assessment

## Context and grounding

The Overview draws the Processing, attention and session reads. None of them changes.

## Decisions and alternatives

### List Processing's items and count the rest

The design lists only Processing's items. An earlier Overview did that and said there were no questions while the header said two things needed the operator. So each other tab with items gets a line with its count, and together they make the header's number. Listing every item was rejected, because it repeats the header's own list and pushes the page down.

The attention read and the Processing read apply the same rule to the same questions, but arrive separately. The card shows a question that either read holds, and when only Processing has it, how that read stands. One just answered elsewhere can show for a moment too long, which was preferred to hiding one that waits.

### Keep the lot table

The design leaves it out. It is the only place that shows each lot's state in every step, so it stays, below Needs you.

### Leave Match out of the progress bar

Match is an app step with no progress to draw. Its tab is one row above, and its questions are in Needs you.

### One rule for what a proposal did

`proposalAction` in `contracts` names it from the proposal's values. The server makes the session page's row titles from it, and the page makes Recent activity's sentences. The entry's own title was not reused there, because it can already name the lot that the sentence links.

Its verbs hold for any proposal of their kind, so no reader has to check what became of one. Research only ever "proposed" an MPN, because Match can keep another identity and ask the operator. Examine "identified" a marking it read plainly and "suggested" the rest. Output kept from before is "reused", changed or not.

The session page's rows for Research and Images keep their shorter words, "Researched" and "Chose images for", which match the groups they fold into.

### Only Archive goes in the menu

An archived batch keeps its Resume button in view, because it is the one thing to do there and several messages say to press it.

### Drop the start time and the lots-formed line

They say nothing about what to do next. Each session still shows its own times.

### Let the field grow with its text

The field is one line while empty and as tall as its text up to a limit. Growing it on focus was rejected: shrinking it again would move a button while it is being pressed.

## Risks

A browser without `field-sizing` keeps the field one line tall, where it scrolls and can be dragged taller.
