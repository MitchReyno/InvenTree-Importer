# Suggest Part tags when Auto is on

## Problem and intended outcome

A batch's Shared part tags have an **Auto** checkbox, and Settings › Agents can turn it on for every new batch. It does nothing: no session tool can publish a tag (known issue #1042). The operator asks for suggestions and never gets one.

Afterwards Research suggests tags for a new Part when Auto is on, preferring tags InvenTree already has. Records shows each suggestion beside the Part, says which would be new tags, and adds only those the operator chooses. The owner chose to build this rather than remove the setting.

## Change identity and linked items

- Canonical change name: `suggest-part-tags`.
- Fixes #1042. Related: #1447, whose list of fields no output fills includes tags. This change removes tags from that list and leaves the other three.
- Related changes, checked on 2026-12-30:
  - [`research-finds-companies-and-templates`](../archive/2026-12-30-research-finds-companies-and-templates/) built the lookup this extends.
  - [`link-proposal-sources`](../archive/2026-12-30-link-proposal-sources/) records what each output rests on, which covers tags once their sources are among its citations.
  - [`bi-028-push-agent-activity-live`](../bi-028-push-agent-activity-live/) plans for a suggestion to name its source when applied (design D5 here).

## Current behavior and evidence

- `automationIntentNotes` (`intake-server/src/capture/context-input.ts`) seals a note into each session's input when Auto is on. Nothing reads it except the checks that keep it from being cited as evidence.
- `research/1` has no field for tags, and no tool shows a session the tags InvenTree has.
- Review's old "Add suggested tags" (`ProcessingSuggestions.tsx`) was deleted in #1055, so accepting a suggestion needs a control. `contracts/src/records-projection.ts` still reads a tags field from proposals, which no output fills.
- InvenTree's tag list is `GET /api/tag/`, with `search` over the name, in 1.5.0 and 1.7.8 (`TagList`, `InvenTree/api.py` and `common/api.py`, read from the source). Any signed-in user may read it. No recording of it exists yet.
- InvenTree takes a name in another case as the tag it already has (`sequence_stock_tags_replace.json`, 1.7.8). Its own tag filter splits at commas, and so does Records' Tags field (#1421).

## Scope and non-goals

Included: Research's suggestions, a read-only search of InvenTree's tags, the server's refusals, and Records' suggested tags.

Not included:

- adding a tag without the operator choosing it;
- any change to an existing Part's tags;
- stock tags, which Examine's readings already propose;
- suggestions for a Part Research has already finished, when Auto is turned on afterwards. Start fresh on its Research gets them;
- the comma an operator can still type inside a tag (#1421).

## Reuse and dependency assessment

No package is relevant. The options were to extend the catalogue lookup to tags, or to put InvenTree's tags in the session's brief. Extending keeps one table, one web loop and one limit. A brief would hold a copy that goes stale, and would need InvenTree to be readable before a session could start.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-agent-sessions`: Research has a tool for InvenTree's tags and can suggest tags, only when Auto is on.
- `capture-inference-preferences`: what Auto on and off mean for suggestions.
- `review-records`: a Part's suggested tags.

## Impact and dependencies

- `contracts`: `research/1` gains optional `tags`; a `read_tags` tool; a proposal's `tag_checks`; a proposed value for a tag. Older browser tabs get reads without them, by a new read level. Accepting uses the existing `set_tags` edit, so writes don't change.
- `intake-server`: one migration, for the lookup's kinds and the stored checks. No stage pack or guide changes, so running sessions are unaffected.
- `frontend`: Records' proposed values, and Research's output in Processing.

No external prerequisite.

## Open decisions and assumptions

None open. The assumptions agreed for the plan hold: Research suggests, once per Part, only with Auto on; it prefers existing tags and marks new ones; nothing applies until accepted.
