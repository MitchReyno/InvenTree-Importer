# Notes

- Started from the work taken out of #1709. That PR's eighth review found that the page worked out the record in three places, which this change replaces with one answer from the server.
- Two things the plan hadn't named came up while checking the readers. An order the operator left as it is was sent, so `neverMade` leaves it out, though it is completed by hand. And a file's row had two links to one record, so its name is plain text while the link to do it by hand is there.
- Pre-review pass. Every reader of a step's result was checked: the advice, the links, the strip and Records, which keeps its own words. Each kind of step was tried with its record there, deleted, lost and never made. So were a Part deleted from under an item or a manufacturer part, an earlier round's order, a deleted template and an archived batch.
- Review round 1 (`cdc5b1d03`, Codex gpt-6.3-astra): two blocking findings, both introduced here.
  - Fixed: a manufacturer's datasheet was still advised after its company was found deleted, which takes the manufacturer part along. The company is now followed wherever the plan names it. The other records a step goes on were checked against what InvenTree deletes them with: an item and a manufacturer part always go with their Part. A category or a location takes what is in it only when asked to, and an order only loses its supplier.
  - Not fixed, and recorded as a limit in the design: a record moved to another Part before its old Part was deleted reads as deleted. It needs an edit and a deletion in InvenTree and then a look, and it withholds advice rather than sending anyone to a record that is gone. Filed as #1803: pre-existing for the row of a file a round uploaded, introduced here for steps to do by hand.
- `main` no longer has read levels, so `goes_on` has none.
- The Changes proof's count of rounds to queue was always 0, though approving there leaves one to queue. The last review of #1780 found it, and it is fixed here. It is introduced by that PR and only affects the proof.
- Review round 2 (`777c6a2db`, Codex gpt-6.3-astra): no findings. After it, the one commit moved onto `main`, where #1780 had been squashed, and gained this line.
- After #1811 merged, #1803 was fixed in its own PR, for a round's own row, Records and steps to do by hand alike. DR-4 and the open item say what is left. A row also names the Part its record had been moved to, when it went with that one. Its third review found a round’s Part line still read the round’s own marks, so everything its page shows of a deletion now comes from one look.
- Before the archive, each sentence of the delta was read against the code. The rule for a step to do by hand was wider than what Added does: it now lists the steps and reasons that get no advice. The code didn't change.
- Archive review round 1 (`733e8af34`, Codex gpt-6.3-astra): three places where the spec said more than the code does, all fixed in the wording. A link needs InvenTree's address. A shared value is done by hand only once no lot of its Part can go again. And a refused template names its units only when InvenTree did; that one was there before.
- Archive review round 2 (`30315c1db`): two more of the same class, both there before: where a refused value is set isn't always the page the spec named, and a retired draft has no link. The shared rule is that a fix or a link is offered only while it can be used. The requirement now says that once, and every sentence of it was read against the code again.
- Archive review round 3 (`de17d3bbf`): two sentences of the new rule were too wide. Only the link of a step to do by hand goes once its record is found deleted, as DR-2 says. And a step nobody needs gets no advice only when the server has worked that out, which #1505 still limits.

## Final open items

All pre-existing:

- \#1459: the company of a manufacturer part InvenTree already had isn't followed, as the plan doesn't name it.
- \#1505: a change that was cleared or that a later round left out still asks, as does a step for a lot split or merged since, and an order left as it is. Owner: the follow-up `same-change-per-step`.
- \#1717: a later round with another value for the same parameter silences a change nobody made. Same owner.
- \#1702: nothing records that a step was done by hand in InvenTree, or settles one whose record was deleted there, so its round keeps asking.

A record moved to another Part, and not read since, still reads as deleted once the Part it was last seen on is. Checking the record's own step again reads it. The design keeps this as a limit, since the advice errs towards not sending anyone to a record that is gone.
