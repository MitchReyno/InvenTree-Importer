# Design assessment

## Context and grounding

See [the proposal](proposal.md). Every page that says whether a round needs somebody reads `roundNeed`, so the answer has one place to take effect. The risk is in hiding work that is still to be done, so the rules below say when an answer may be given and when it stops counting.

## Goals and constraints

- An answer is never offered for a step whose result isn't known, and is never read as something the app sent.
- It never silences another change.
- A step that still needs doing never goes quiet without the operator saying so.

## The rule

An answer is about **one step of one round**. An approved plan never changes, so the round and the step's key name exactly what was to be written and where. Another value, or the same value in a later round, is another step with its own answer.

**It can be given** while all of these hold, worked out by the server when it reads the round and again when it takes the answer:

1. The round is over (`settled_complete` or `settled_incomplete`).
2. The step was certainly never made (`neverMade`), was never sent because its stock line wasn't made, or is an issue or completion of an order that the operator left as it was.
3. No later round took it up (`prepared_again`), and no lot that isn't excluded can take it into one. `may_prepare_again` counts excluded lots too, so the page can say to include one again. The answer is then offered beside that.
4. It still asks: the server hasn't worked out that nobody is needed (`needs_nobody`).
5. The record it goes on is known (`goes_on`), or no lot that wants the step can still go into a round. Such a lot needs what the step was to make, so the way on is its next round.

"Nothing to do" can always be given then. "Done in InvenTree" needs a known record that wasn't found deleted. It isn't offered for an order line or issuing an order either, because Added has no advice for doing those two by hand, whatever stopped them.

So every step that a finished round certainly never made, and still asks for, has a way to end: a lot that can go in, or an answer. The random-order test checks that after every step. Two kinds of step aren't covered: one sent and then stopped, and one held behind a stopped barcode link ([#2009](https://github.com/MitchReyno/InvenTree-Importer/issues/2009)).

An answer already given isn't taken away by 4. One for a step with no known record doesn't count while 5 fails. It shows until one of the next list happens.

**It counts** until the first of these:

- the operator takes it back;
- a later round takes the step up. That round answers for it from then on, and asks itself if it fails;
- a round can send the step again, for example because its lot was released, or included again. Preparing again is then the way on, and an answer would hide it. If no round can any more, the same answer counts again;
- a lot that wants the step confirms the value or company part again after the answer was given. That is a new wish, and the answer was about the old one.

While it counts, `roundNeed` leaves the step out. Nothing else does: the step is still said and counted as not made, and an unknown result or something to recover asks as before, since those are decided first.

An answer that doesn't count isn't sent to the page, so the step is offered again if the rule above allows it.

## Decisions and alternatives

### DR-1 A table in Review, not the executor's journal

The journal says what became of the app's own requests. Claims, later rounds and recovery read it. An answer there could release a claim or be taken for a result. A separate table that only the round's page reads can't.

### DR-2 Named by round and step, not by what was written

Naming the change itself (`plannedWrite`) would let one answer cover the same change in several rounds. But that name moves as drafts become records, and a wrong match would hide work. By round and key, the worst case is that the operator answers twice.

`change_key` is text, and the rule for which keys may be answered is apart from the storage. PR G can store an answer for a late file under its lot's last round, with a key made of the file's bytes and its Part or lot, and no new migration.

### DR-3 Append-only, latest row first

Each answer and each "take back" is a row, so who said what and when is kept. Deleting a row would lose that.

### DR-4 Choosing again makes the answer old

Without this, an operator who undid the change in InvenTree and then confirmed the value again would hear nothing, because the lot is held and no round can send it. Values and company parts have a time of confirmation. Nothing says when a file was chosen, so a file's answer stands until it is taken back. That is the same file on the same record, so it still says something true.

## State, authority and failure behavior

Table `manual_hand_record`, owned by `review`. Rows are never changed or deleted.

| Field        | Meaning                                                     | Set by              | Cleared by                               | Read by              | Invariant                                                                     |
| ------------ | ----------------------------------------------------------- | ------------------- | ---------------------------------------- | -------------------- | ----------------------------------------------------------------------------- |
| `run_id`     | The round whose step it is                                  | The command         | Never                                    | The round's snapshot | A round of the actor's own                                                    |
| `change_key` | The step, by its operation key in that round's plan         | The command         | Never                                    | The round's snapshot | Names a step the server offered when the row was written                      |
| `sequence`   | Order of the answers to one step                            | The command, from 1 | Never                                    | The repository       | Unique with the two above, so two windows can't both write the next one       |
| `answer`     | `done` or `nothing_to_do`, or null for an answer taken back | The command         | A later row with null, or another answer | The round's snapshot | Only the latest row is current. It is never read by preparation or by a claim |
| `actor_id`   | Who gave it                                                 | The command         | Never                                    | The round's snapshot | The operator who owns the round                                               |
| `created_at` | When it was given, by the statement's own clock             | The database        | Never                                    | The round's snapshot | An answer older than the wanting lot's last confirmation doesn't count        |

What the round's page is told is derived on each read and never stored: `hand_record` (the answer that counts) and `hand_answers` (what can be answered now). At most one of them is sent for a step, and neither with `prepared_again`.

The command names the round's revision, as every command on a round does, and takes the round's decision lock. It reads the round again and refuses an answer that isn't offered (`hand_answer_not_offered`), or taking back where nothing counts (`hand_record_not_found`). It writes the row and publishes the change in one transaction. An archived batch's round takes it too, since archiving doesn't change what is left to do. It asks InvenTree nothing, so it needs no fresh permission check.

An answer doesn't raise the round's revision, since nothing the round did changed. Two windows that answer the same step are told apart by the offer, which is worked out again under the lock: the second finds the step answered and is refused.

If a later round is approved between the check and the write, the step has `prepared_again` from then on and the answer doesn't count.

## Verification strategy

- Unit: the offer, when an answer counts, `roundNeed` and Added's words.
- PostgreSQL: the repository, the grants, and the command over HTTP with a stale revision, a replay, two windows and a step that isn't offered.
- Random order: `prepare-selection.service.released-sequence.integration.test.ts` gets giving an answer and taking it back among its events, between turns and between the calls of a dispatch. After every step it checks that each answer shown is the last one given to that step, that none is offered or shown on an unknown, taken-up or sendable step, and that the round asks exactly when it would without the answered steps.

Core flows touched: `apply-run`, whose page after a round changes. Its evidence stays as it is, since the flow's writes and results don't change. Giving the answer is a rule of one page with one row, covered by the PostgreSQL and component tests.

## Migration, rollout and recovery

`0136_hand_record.sql` adds the table. No row is removed or rewritten.

## Risks and open decisions

- A stock item's tags, note and photo that wait on a link stopped by another barcode can't be answered, so their round goes on asking, as before ([#2009](https://github.com/MitchReyno/InvenTree-Importer/issues/2009)). The executor doesn't count them as over, and claims read the same rule.
- In an archived batch, a step that a lot could still take into a round gets no answer. Nothing can be prepared there, but the batch can be brought back and the lot added or excluded.
- Issuing an order the operator left as it was takes "Nothing to do" although the round's lot can still go into a round that issues it, and the answer goes on counting then ([#1951](https://github.com/MitchReyno/InvenTree-Importer/issues/1951)). The round still asks for that lot's stock. Holding the answer back could leave the round asking for ever.
- After a split, a half may still send a step on a known record that is offered an answer, because the server doesn't say so yet ([#1874](https://github.com/MitchReyno/InvenTree-Importer/issues/1874)). If a later round does send it, the answer stops counting.
- An answer about a file stands if the file is cleared and chosen again (DR-4).
- A step stopped after it was sent can't be answered and goes on asking, as now. An order left as it was is the exception ([proposal](proposal.md#scope-and-non-goals)).
- A value confirmed again in one window within milliseconds of an answer in another can be ordered wrongly, because a confirmation keeps the time its transaction began. The operator would have to do both at once, and can take the answer back.
