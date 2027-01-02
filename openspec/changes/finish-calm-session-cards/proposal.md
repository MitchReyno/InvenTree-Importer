# Change proposal

## Problem and intended outcome

Three parts of the approved session design were left when `calm-agent-sessions` closed. The side panel lists photos by raw file names, which say nothing about what is in them. On a phone a question's picture pushes its answer off screen. Every question card repeats two full sentences about what the agent and the answer do.

The operator should recognise a photo at a glance and reach the answer sooner.

## Change identity and linked items

- Canonical change name: `finish-calm-session-cards`.
- Related changes: [calm-agent-sessions](../archive/2027-01-02-calm-agent-sessions/proposal.md) delivered the rest of the design.

## Current behavior and evidence

- `frontend/src/components/processing/session/SessionPagePanels.tsx` links each photo by its label, which is its file name.
- `frontend/src/components/processing/figures/FigureTile.tsx` caps a picture at 320 px on every screen.
- `frontend/src/components/processing/questions/QuestionAnswer.tsx` gives every question the same line about what sending does.

## Scope and non-goals

Included: photo tiles in the session page's panels, a lower picture on a phone, and shorter question text.

Excluded: marking the option the agent assumes, as the design draws it. An assumption is a sentence that names no option, so agents must first say which one they mean. That belongs with the planned change to how agents ask.

## Reuse and dependency assessment

The batch's media read and its thumbnail route already serve these pictures. No package is needed, so external research does not apply.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-workspace`

## Impact and dependencies

Frontend only. The session page now reads the batch's media, which Examine's step page already does.

## Open decisions and assumptions

None.
