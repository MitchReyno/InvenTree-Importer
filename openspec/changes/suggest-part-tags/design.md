# Design assessment

## Context and grounding

Three existing patterns cover this: the catalogue lookup between the session worker and the web process, Research's values with their own sources, and Records' proposed values. Complexity: moderate, with no new process or table and no new kind of write.

## Goals and constraints

See [proposal.md](proposal.md). Two rules shape the design: with Auto off a session sees and can do nothing about tags, and a tag reaches a Part only through the operator's own edit.

## Decisions and alternatives

### D1. Tags are part of `research/1`

`research/1` gains optional `tags`, up to 8, each `{name, sources, confidence}` with an optional source kind and reason. They are published, staled and linked with the rest of that output: `researchValueSources` lists their sources, so `proposalCitations` and `proposalLinks` do too.

A name is up to 100 characters, InvenTree's own limit, with no comma, control character or space at either end. Two names InvenTree would take as one tag are refused, compared in upper case as InvenTree does. That comparison moves from `inventory/tags.ts` to contracts, so the publish check, Records and the writer share it.

Rejected: an output kind of its own. It would need its own staleness, history and stage rules to say one more thing about the same Part.

### D2. Auto decides what a session sees and what it may publish

The input already seals a note when Auto is on. A Research session whose input holds it gets the `read_tags` tool, a `propose` whose schema and description include `tags`, and one line in its opening. Every other session gets a schema without the field and none of the text. The instruction packs and guides are the same for every batch, so they don't mention tags.

The server refuses `tags` in an output, and a `read_tags` call, unless the sealed input asks for them and Auto is still on in Capture. Publishing reads the setting under the batch's lock. So turning Auto off stops a running session's suggestions, and the refusal tells it to publish without them. Turning Auto on doesn't change a session already sealed.

Gaps and identify mode refuse `tags`, as they refuse any other Part value they don't name. An existing Part is therefore never suggested tags.

### D3. `read_tags` uses the catalogue lookup

`read_tags` takes an optional `search`. Its request is a row of `agent_catalogue_lookup` with `model` `tag`, answered by the web process from `GET /api/tag/`, with the names and InvenTree's total. With no search it gives the first 100 by name, which for most instances is every tag there is, so one call can settle all of a session's suggestions. The limits are the lookup's: 60 per attempt over all kinds, a 15 second wait and two at once.

It is a tool of its own rather than another `read_vocabulary` kind because a tag has no reference to cite, is never saved to the batch, and must not appear in a tool's schema when Auto is off.

A search that couldn't be made says `not_searched` with why, never that there is no such tag.

### D4. The server says which tags are new

When an output is published, the server compares each tag with what the attempt's own answered searches showed, as it does for a new category: `name_exists`, `checked` (none has it) or `unchecked`. The agent doesn't say so itself. The result is kept with the output in `tag_checks`, in the order of its tags. Records says "New tag", or that InvenTree wasn't checked.

An unchecked tag is still published. Refusing it would lose the suggestion whenever InvenTree can't be read, and the operator sees the mark.

### D5. Records offers each tag on its own

Each suggested tag is a proposed value of the Part's record, in the `suggestion` state, which Confirm all leaves out. Accepting one sends the existing `set_tags` edit with the tags the Part had as its base. **Add all** sends one edit with every suggested tag. A Part whose tags changed since the read is refused, as for any record edit.

Tags come from one output for each Part: the first current one, the Part's before its lots', that suggests any. Two lots sharing a Part can't give duplicates or two rival lists. Lots' outputs that disagree are still not compared (#1609).

None is offered once a round has made the Part, or may have: a changed Part can't be planned with that round's, and its tags are InvenTree's by then. A tag the Part has in any case isn't offered. One the operator removes is offered again and not planned, as with stock tags. With Auto off no tag is offered, but tags already accepted stay, with their origin. A Part's Tags field shows Research as the origin when an output still in the Processing read suggested every tag it holds, current or stale, and the operator otherwise. That read keeps only the current attempt's outputs, so after Start fresh a tag reads as the operator's until it is suggested again. Every other value Research gives does the same (#1682), and BI-028's recorded source is the fix for them all.

BI-028 will have an applied suggestion name its proposal, attempt and subject. Accepting a tag is a record edit like confirming a name, and none of those carry a source yet. Each proposed value already gives its `proposal_id`, so BI-028 can add the source to all of them at once. A proposal that goes stale before the browser hears of it can be accepted until then, as with every other proposed value.

### D6. Nothing depends on order beyond the lookup and the setting

The lookup's seeded sequence test gains tag searches, and changes of Auto between a session's calls. Its invariants: a call or output about tags succeeds only with Auto on at that moment, and `tag_checks` matches the searches answered before the publish.

## State, authority and failure behavior

| Field                                      | Meaning                                                                 | Set by                       | Cleared by | Read by                                   | Invariant                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------- | ---------------------------- | ---------- | ----------------------------------------- | ------------------------------------------------------------------------ |
| `agent_catalogue_lookup.model` = `tag`     | The request is for tags                                                 | The worker, on insert        | Never      | The web loop; the tag checks              | `pk` and `category` are null; no observation is kept                     |
| `agent_catalogue_lookup.query` (for a tag) | The words searched, or null for every tag                               | The worker, on insert        | Never      | The web loop; the tag checks              | Null only for a tag                                                      |
| `agent_catalogue_lookup.matches`, `total`  | For a tag, up to 100 of `{pk, name}` and InvenTree's count              | The web process, once        | Never      | The worker; the tag checks                | Set only when `answered`                                                 |
| `processing_proposal.tag_checks`           | What the attempt's searches showed about each tag when it was published | The publish, with the output | Never      | The Processing, history and Records reads | As many as the output's tags, in their order; null for an output without |

A failed read of InvenTree ends the lookup as `unavailable`. No tag write is added: a chosen tag reaches InvenTree with its Part, by the existing Part create.

## Verification strategy

- **Unit:** the contract's bounds; which principal sees which tools and schema; each refusal; the checks; the citations; Records' candidates for a shared Part, a held tag in another case, Auto off, a full tag list and an existing Part; the UI's rows and **Add all**.
- **Integration (PostgreSQL):** a session reading tags, publishing and being refused after Auto is turned off; grants and constraints; the fake's tag list.
- **Sequence test:** D6.

The fake's `/api/tag/` is read from InvenTree's source, not recorded. A test instance wasn't available to record from, so the fixture says so.

Core flows touched: `processing-stages`, whose flow test `serve.service.integration.test.ts` gains a tag search and output; and `capture-proposed-values`, which gains `reader.service.suggested-tags.integration.test.ts`: a tag published, listed, added and read back. No flow is added.

## Migration, rollout and recovery

One migration widens the lookup's checks and adds `tag_checks`. Existing rows meet the new checks and no session needs a fresh start. No row is incompatible.

## Risks and open decisions

- **A near-duplicate can still be suggested as new**, such as "Through-hole" beside "through hole". The agent is told to prefer an existing tag that means the same, and the operator sees "New tag".
- **Auto turned on after Research finishes suggests nothing** until Start fresh. The Auto checkbox's help text says so, where the operator turns it on.
- **More than 100 tags in InvenTree** means one call doesn't show them all. The agent then searches for each idea.
- Open decisions: none.
