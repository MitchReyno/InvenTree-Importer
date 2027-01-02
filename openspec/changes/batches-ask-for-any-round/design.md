# Design assessment

## Context and grounding

See [the proposal](proposal.md). This is a small change to one read and one pill. Nothing is stored, so there is no state table.

## Goals and constraints

- The list never says a batch is complete while a round of it needs somebody.
- It agrees with the header and attention, which read the same rounds with the same rule.

## Decisions and alternatives

### One need for the batch

The workflow gets one `round_need`, the most pressing of its rounds. The latest round keeps only how it went. A list of each round's need was rejected, since the pill says one thing.

### What is most pressing

`mostPressingNeed` in the contracts says it, in this order: `recover`, `check`, `not_made`, `queue`. A doubt about what InvenTree has comes first. A round to queue comes last, because the list says agents' work and questions before it. Putting it before left-out changes was tried and dropped: the list could then keep no single order, and a stopped round went unsaid while agents worked.

### One order for the row

The row says the first thing that holds from one numbered list in the spec, and a test goes through every mix against that list.

What a stopped round needs is said before Processing, since agents can work on the batch's other lots for a long time. The row's stage line still says what they do. A round that only waits to be queued stays after Processing, as the main spec has it.

### Reading every round

Each round is read in full, as the batch's own pages do, because what a round needs depends on later rounds and on what its lots want now. A cheaper query could tell most finished rounds apart, but it would be a second version of that rule.

## State, authority and failure behavior

The rounds are the signed-in operator's, as before. They share one read-only snapshot with the rest of the list. A batch with a round that can't be read is listed as "Can't be read", as it already was for its latest round.

## Verification strategy

- Contracts: the order, and that no need is hidden.
- Intake server, PostgreSQL: two rounds where the first still asks. In the round outcome tests, the list must agree with the header wherever they compare the pages.
- Frontend: the pill and the bar for a complete latest round with an earlier need.

Core flows touched: None. It changes what one list says, and no durable result.

## Migration, rollout and recovery

Nothing to migrate.

## Risks and open decisions

- The list costs more for a batch with many rounds. Each further round adds about 100 queries to the 200 that a batch with one round takes. The header already reads up to 100 rounds of all batches in the same way, and the list shows ten batches at a time, so this is accepted.
