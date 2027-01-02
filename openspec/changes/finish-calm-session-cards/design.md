# Design assessment

## Context and grounding

A photo view and a citation both link a file's version and page. The media read lists each version's pages with the ID of its picture. Nothing stored or sent changes.

## Decisions and alternatives

### Picture the whole page, from the media read

The tile uses the page's thumbnail. The recut of each view was rejected: it is served at the size the agent was sent, so a long session would load many large images for small tiles.

Capture's link names a version but not a page, so a later page of a document shows its name. Picturing it would show one page and open another. Adding a page to that link was left out, because agents mostly view photos.

A page's picture never changes, so an older read still serves. A photo missing from the read, or whose picture fails to load, shows its name.

### Keep what Match says about sending

Match's answer steers later steps and changes nothing in InvenTree, which its question does not make plain. Its line stays.

## Risks

An agent's assumption can't be marked on its option yet. See [the proposal](proposal.md#scope-and-non-goals).
