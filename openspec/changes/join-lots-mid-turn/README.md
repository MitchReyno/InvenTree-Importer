# join-lots-mid-turn

Status: brief only. No proposal, design or tasks yet.

## Intended outcome

A Research or Images lot that becomes ready while a session with room is in the middle of a turn is handed to that turn, instead of waiting for it to end.

## Where this came from

[`bi-068-join-running-lot-group-sessions`](../bi-068-join-running-lot-group-sessions/) adds late lots to existing sessions between turns, so a lot can wait up to 15 minutes, a turn's limit. Mitch chose that on 2026-12-29 (JL-1) and asked for joining mid-turn as a follow-up change.

## What it has to solve

BI-068 gives a lot's brief in the prompt that starts a turn. A running turn has no such prompt, so this change needs:

- **The brief and its instruction in the delivery.** The lot must arrive with what it needs, not with a pointer the agent may ignore.
- **Proof that the turn saw it.** Accepting a message is not proof. Claude shows one accepted after the turn's last tool call; Codex hasn't been checked ([#1574](https://github.com/MitchReyno/InvenTree-Importer/issues/1574)).
- **No lot marked ready with no work done.** A lot told late in a turn must stay owed one.

BI-068's `introduced_turn` may cover the last two: a mid-turn lot stays not introduced unless the session published or asked something for it in that turn, and otherwise the next turn introduces it as usual.

## Before planning

Measure how long lots really wait once BI-068 is in use. If turns are mostly a few minutes, this may not be worth its complexity.
