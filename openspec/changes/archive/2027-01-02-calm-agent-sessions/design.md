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

`delivered` is set on an unread message when `agent_session_inbox_release` holds it and its session can still read it. Only messages that name their session, and group instructions, get a release row, so an answer goes from Sent to Read. Delivered means its session has taken the message, as that row already means for Start fresh and for a message left unconfirmed. A turn that is ending can take one it never shows its agent; the message stays unread with that session, which gets it again when it resumes. A separate record of what the provider accepted was rejected: it would be a second account of the same handover for a wait of seconds.

The transaction that first gives a message sends `session_changed` once, after its last release, because stream rows are locked last. The release row is the existing record of an item given to a session.

### A number step suggests quantities

A number step carries optional suggestions, and picking one gives the same answer as typing it. Asking agents to use a choice step instead was rejected: a choice is saved as a note and leaves the lot's quantity alone. A suggestion gives no basis, because only the operator knows whether they counted. Agents are told in one clause of the `ask` tool, since a wider change to their instructions needs measuring first.

### The form decides whether its question shows

On the session page the form asks the question, so the entry's row is redundant while it shows. Only `DrawerAnswers` knows when that is: before a verified read, or after the answer, there is no form. It takes the row and shows it in those cases, so a question is never missing.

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
