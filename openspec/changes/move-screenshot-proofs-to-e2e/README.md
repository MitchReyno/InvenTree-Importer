# move-screenshot-proofs-to-e2e

Once Mitch decides to make the `End-to-end` check required, first make it a required check, then move the two local visual proofs into Playwright and retire their scripts, with a mapped list of their assertions:

- `frontend/scripts/check-screenshots.cjs`: a pixel diff of every fixture page, in both themes at desktop and phone width, against a gitignored local baseline. The move commits the baselines.
- `frontend/scripts/check-masthead-mask.cjs`: samples masthead frames in light and dark at 1440, 1100 and 390 px, with no stored baseline. It fails when a page's rendered theme is not the one requested, when an electronics-current pixel shows inside a masthead text box (checked at 1440 and 1100 px), when a reduced-motion frame changes between samples, or when reduced motion draws no parts. The move keeps each of these assertions.
