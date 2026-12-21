# bi-059-move-screenshot-proofs-to-e2e

Once Mitch decides to make the `End-to-end` check required, first make it a required check, then move the two local visual proofs into Playwright and retire their scripts, with a mapped list of their assertions:

- `frontend/scripts/check-screenshots.cjs`: a pixel diff of every fixture page, in both themes at desktop and phone width, against a gitignored local baseline. The move commits the baselines.
- `frontend/scripts/check-masthead-mask.cjs`: samples six masthead frames per scenario, waiting 350 ms before each, in light and dark at 1440, 1100 and 390 px, with no stored baseline. A pixel counts when an RGB channel differs by more than 8. Its assertions:

  - the page rendered the requested theme;
  - at 1440 and 1100 px, no electronics-current pixel falls inside a masthead text box in any frame;
  - with reduced motion (1440 px only), the first and last frames do not differ, and some part is drawn.

  The move keeps each of these assertions.
