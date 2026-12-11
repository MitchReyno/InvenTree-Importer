# Implementation notes

Planned; no implementation PR has merged yet.

## Changes to the plan

None.

## Unexpected challenges

None yet.

## Decisions made during implementation

None yet.

## Review loop

- **Scope:** the plan's artifacts and the BI-057 index entry.
- **Bar for a blocking finding:**
  - an incorrect claim about the current code or the library's 4.4.0 source;
  - a requirement or scenario that is wrong, untestable or contradicts the design;
  - a decision that would cause a defect an operator reaches in normal use;
  - a missing surface;
  - a planning rule broken.

- **2026-12-11T15:35+11:00, adversarial pass before plan round 1.** Each claim was checked against the 4.4.0 source.
  - **Wheel easing:** the library sets the scale per wheel event (`handleWheelZoom` calls `setState`) and animates only its imperative calls and double-click. The "Zoom eases" scenario and the requirement no longer claim a ctrl+scroll eases; a pinch follows the gesture through `smooth`.
  - **Double-click step:** how `doubleClick.step` maps to a scale is unverified, so proof-of-fit item 1.2.8 checks it, with a fallback in D5.
  - **Drag across a page change:** the library follows a drag with window `mousemove`, so a reset alone could carry a drag onto the next page. A `contentKey` change remounts the wrapper (D1, the state table, proof-of-fit item 1.2.9).
  - **Confirmed:**
    - a capture listener on the stage's outer element that stops propagation keeps events from the wrapper's own listeners;
    - with `wheelDisabled`, a plain wheel fails `isWheelAllowed` and goes to `onWheelPanning`;
    - both handlers call `preventDefault`, so an edge mid-gesture never scrolls the page;
    - `sizes` describes the requested display width regardless of the transformed layout width;
    - the dialog's arrow keys at Fit don't reach the library while its keyboard is off.

## Open items

- Pen input follows the library's mouse handling; manual check only (design risks).
