# Implementation notes

Not started: the plan is under review.

## Changes to the plan

None yet.

## Unexpected challenges

None yet.

## Decisions made during implementation

- **2026-12-11T15:00+11:00, review scope and bar:** agreed before the first plan review round.
  - **Scope.** Every image surface listed in the proposal is framed by the four frames; frames are sized from dimensions already on the client; Capture drag, selection and upload, viewer zoom and full-resolution loading, region editing and figure marks keep working.
  - **Non-goals.** Server, contract and decoder changes; padding around region crops; scrolling to a cited line.
  - **Blocking bar.** A real operator reaches it in normal use on a deployed surface: an image cut that must be seen whole, a layout that shifts on load or between lots, an overlay out of place, a lost interaction, or an accessibility regression. Cosmetic spacing differences from the canvas are non-blocking.

- **2026-12-11T16:10+11:00, plan review round 1:** an independent read-only reviewer found seven blocking findings, all fixed in the plan:
  - BI-042 had been taken on `main` (#587), so the item is now BI-044;
  - Capture's row rule moved to the grid's own children (`EvidenceDragHandle`, `UploadTile`) with a numeric fallback;
  - Capture clamps to 0.75 with 132/150 px rows, so tiles keep room for their controls, and the "Page"/"Wide" label moved to the caption;
  - the viewer's one-height rule now excepts strips;
  - MODIFIED deltas cover `capture-media` and `processing-workspace` requirements the change alters;
  - session history crops are a fixed box, not chips, with both callers' dimension sources named;
  - Processing › Images cards open the viewer in a dialog and keep their preview links.
  - Non-blocking points folded in: measuring the viewer root separately from the stage, the zoom scroller's composition, observations without media, the figure cap living in `FigureTile`, chip heights per surface, surfaces left unchanged, `frontend/ARCHITECTURE.md` updates, and reverting stray index blank lines.
- **2026-12-11T16:40+11:00, pre-review impact check for round 2:** the fixes touch only planning text. Searched the change for every renamed rule and updated each match: `fitsTile`/`chipWidth` (design D1 table, D7, verification; tasks 1.2, 2.3), `0.6` (spec Capture requirement and receipt scenario, design D1 and D4; thumbnails stay at 0.6), `BI-042` (proposal, tasks, index), `session history` (spec chip and stage requirements, design D6), `full width` (processing-workspace delta).
- **2026-12-11T17:05+11:00, plan review round 2:** five blocking findings, all fixed:
  - the narrowest Capture tile had no room for the "Document" tag and the actions button, so the tag moves to the caption, desktop rows grow to 160 px, and the clamp word is "Tall" or "Wide" by `pageShape`;
  - thumbnail limits now read 0.6–2.4 in the requirement;
  - the stage requirement excepts a document in the viewer, and history crops always use the blurred copy in a constant box;
  - the archive task names all three deltas;
  - every entry here carries a timestamp.
  - Non-blocking points folded in: the strip stage height formula, the row spacer's exclusion, Capture `sizes`, Images placeholders and the "Open on its own" wording, the rail in empty states, the `processing-workspace` delta's owning task, a thumbnail touch minimum, BI-044 status Planned, and small text fixes.

## Open items

- Chip padding is deferred (design D3).
- Documents open at the page's top, not at the cited line (design risks).
