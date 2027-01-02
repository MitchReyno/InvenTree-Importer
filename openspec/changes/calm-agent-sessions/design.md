# Design assessment

## Context and grounding

The history read resolves stored rows into entries. The frontend groups and renders them. Both are projections, so nothing stored changes.

## Goals and constraints

See [the proposal](proposal.md). No entry may be lost, and nothing may appear to happen on the other side of a message that it did not.

## Decisions and alternatives

### Titles come from structured values on the server

`proposalTitle` names each kind of proposal from its values. The agent's summary stays in the expanded details. Shortening the summary was rejected: a cut sentence still doesn't say what was done.

### Group by action between messages

Entries between two messages are gathered by what the agent did. A row sits at its latest entry, which is the time it shows, so rows stay in time order and the latest action stays last. Grouping only neighbours was rejected because agents alternate between actions. Questions and status lines don't end a group, or a batch with a question for each lot would stay as long as before. A regroup ends one because it changes earlier lots.

### Delivery is worked out, not stored

`delivered` is set on an unread message when `agent_session_inbox_release` holds it and its session can still read it. Only messages that name their session, and group instructions, get a release row, so an answer goes from Sent to Read. The first release of a message sends `session_changed`, or an open page would not learn of it until the message was read. The release row is the existing record of an item given to a session.

## State, authority and failure behavior

No persisted state is added. A message whose session ended keeps its existing outcomes, not delivered or not confirmed, and never shows Delivered.

## Verification strategy

- Unit: titles for each proposal kind; grouping over 200 seeded sequences, checking that every entry appears once, in order and never across a message.
- PostgreSQL: the history read's titles, and the existing seeded handover sequence test, extended to check `delivered`.
- Component: delivery marks, and moving to an entry inside a closed group.

Core flows touched: None. No flow's steps or outcomes change.

## Migration, rollout and recovery

Not applicable: the changes are projections.

## Risks and open decisions

- A group mixes times, so a photo viewed before a question can be listed in a row below it. The expanded row shows each entry's own time.
