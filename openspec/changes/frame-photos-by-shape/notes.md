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

## Open items

- Chip padding is deferred (design D3).
- Documents open at the page's top, not at the cited line (design risks).
