# Change proposal

## Problem and intended outcome

An audit of the batch page with live agents found the agent session page hard to read. Proposal rows used the agent's whole summary as their title. A batch of many photos filled the history with near-identical rows, because only neighbouring entries about one photo or lot were grouped. Messages said only when they were unread. Questions repeated themselves and pushed their answer below the fold.

The operator should see at a glance what an agent did, what it needs from them and whether it has read what they sent. The owner approved the design on 2 January 2027.

## Change identity and linked items

- Canonical change name: `calm-agent-sessions`.
- Related changes: [bi-028-push-agent-activity-live](../../bi-028-push-agent-activity-live/proposal.md) changes how the same history is read and refreshed. This change alters only how it is titled, grouped and shown.
- The Records, Review, Processing, Capture and Changes designs from the same audit are separate changes.

## Current behavior and evidence

- `intake-server/src/agents/tools/history-entries.service.ts` built a proposal's title from its free-text summary, up to 300 characters.
- `frontend/src/processing/session-history.ts` grouped only consecutive entries about one photo or lot, so a session that alternates between photos, observations and proposals got one row for each.
- `intake-server/src/agents/tools/handover.repository.ts` already reads whether a session was given a message, but the history said so only after the session ended.

## Scope and non-goals

Included: history titles and grouping, message times and delivery marks, the session page's layout, and the question card with fixed answers for a quantity.

Excluded: how the history is read or refreshed, and what agents publish.

## Reuse and dependency assessment

The existing history read, native `<details>` rows and bubbles cover this. No package is needed, so external research does not apply.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-workspace`
- `processing-agent-sessions`

## Impact and dependencies

`contracts` gains one optional field on a history entry and one on a number step, which moves the client level to 30. The server and frontend ship together. No migration is needed.

## Open decisions and assumptions

None.
