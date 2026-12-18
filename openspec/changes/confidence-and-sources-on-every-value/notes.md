# Notes: confidence and sources on every value

## Decisions

### CS-2: the look of the display (2026-12-19)

Three options were drawn on the design canvas (Proposals page, board "Confidence and sources on every value"): A, two separate chips; B, one joined chip; C, a meter and a count. Mitch chose B and added the compact form.

- **The chip.** One chip in two halves. The left half is the confidence: a three-bar meter and the word High, Medium or Low. The mark and the word are green for High, amber for Medium and red for Low, and the mark's bars differ too, so the level does not rely on colour. The half keeps the chip's plain background. The right half is the sources: "2 sources", "No sources" with a `!` glyph in the warning colour, or "Sources conflict" with a `×` glyph in the error colour. A warning fills only the sources half, so a filled half always means a sources warning.
- **The compact form**, for tables and other tight rows. The confidence half is unchanged. The sources half is an icon and the number. A warning's glyph takes the icon's place: `! 0` for no sources, and `×` with the number of differing values for a conflict. The tooltip gives the words.
- **Operator values** keep the "You" chip and show no confidence.
- **Source kinds** are listed in the popover, not beside the count on the chip. This replaces the earlier wording "kinds shown beside the count" of 2026-12-18.
- **The popover** is the same for both forms: the field and value, the confidence with the agent's one-line reason, then the sources by kind, or the no-sources warning, or the conflict warning followed by each stage's value with its own sources. "Open evidence" and "Edit value" stay.

Departures from the plan as first written, now folded into [design D9](design.md#d9-the-display-extends-the-source-chip) and the `ui-design-system` delta: an agent's value no longer names its source on the chip, since the sources half gives their number and the popover lists them; and Medium or Low confidence shows on the level mark, not as a `?` glyph. The chip is still a button that opens the popover, and no state relies on colour alone.

## Open items

- Still to draw before PR-C (task 6.3): the could-not-determine state, the Examine field list, observation readings and session history, in both themes. The board shows the light theme, Review › Records and the parameter table only.
- Before this change syncs (PR-Z): `pnpm openspec:overlap` reports that `remove-retired-processing-paths` also modifies the `processing-stage-pipeline` requirement "Examine stage and parallel successors" (it rewrites the "Legacy batch display" scenario; this change edits the requirement's first paragraph). Whichever change syncs second takes the other's text into its delta first. That change is further along, so this one is expected to rebase its delta once the other has synced.
