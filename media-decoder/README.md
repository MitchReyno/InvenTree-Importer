# Media decoder

**Purpose** — Help maintainers use the media decoder within its intended boundaries.

**Include** — Local guidance on container boundaries, inputs and resource limits and how to interpret the results.

**Exclude** — Read [testing policy](../TESTING.md) for general test selection and [architecture](../ARCHITECTURE.md) for application ownership.

The program that runs inside the pinned, network-less media container. It decodes one retained original (image or PDF) into normalized pages, crops and WebP renditions, and writes a framed result to stdout. It never touches the database, the blob store or the network.

- `src/decoder-main.ts` is the container entry point; it reads one request from stdin.
- `src/decode.ts` and `src/rotated-region.ts` do the decoding with `sharp`, `pdfjs-dist` and `@napi-rs/canvas`.
- `src/view.ts` is `render_view`, the `media-view/1` operation behind question pictures. It renders one view of a retained page PNG (a photo or a decoded PDF page) from a `bench-intake-view/1` recipe: it cuts the region, straightens it with the corner guard, applies quarter turns and resizes to the sizes `viewLayout()` in `@invimport/contracts/media` gives.
  It returns a WebP view and a WebP thumbnail. When marks are sent, `src/view-marks.ts` also draws them onto a copy as a PNG preview for the agent; the view itself never carries marks.
  Labels use `LiberationSans-Bold.ttf` from `pdfjs-dist`'s standard fonts, registered at runtime, because the image has no system fonts.
- `src/view-pixels.ts` is the one geometry path every view and every recipe `/2` crop takes (the `documentary-rotated-region/1` derivations keep theirs in `src/rotated-region.ts`): it cuts the straightened window with the affine sampler in `src/rotated-region.ts`, applies quarter turns and resizes to the layout.
  `viewLayout(recipe, 'full')` keeps a region's full resolution, as derived crops and their previews need.
- `src/lit-crop.ts` renders recipe `/2` (`bench-intake-view/2`), the view recipe with light adjustments, at full resolution, and `src/light.ts` applies them.
  White balance uses grey-world gains bounded to ±15%; a hue guard scales them back towards 1 in eighths until no saturated pixel (HSV saturation of at least ½, with brightest channel and channel spread both at least 16 levels) turns more than 5° (2.5° when luminance adjustments follow), and refuses the recipe when even an eighth would.
  When luminance adjustments follow, the final pixels are checked against the source too, and white balance is held back a further eighth while any saturated pixel turns more than 5°.
  Contrast (autocontrast), gamma and sharpening change only luminance, scaling each pixel's channels together, so only rounding can turn a hue.
  Contrast, gamma and sharpening protect any pixel whose brightest channel and channel spread are both at least 16 levels, where hue is meaningful in 8 bits: they keep its spread at 12 levels or more and rebuild its middle channel from the rounded ends, so rounding turns its hue at most 2.5°.
  Below that floor a hue isn't protected, and darkening may turn or erase it. When they follow white balance, the guard allows white balance the remaining 2.5°, so the light step as a whole turns no saturated pixel more than 5° from its source.
  A `media-decode/1` request with a recipe `/2` derives the crop as a lossless PNG; one that doesn't fit its page, or whose white balance is refused, is `malformed`.
  `render_view` (`media-view/1`) also takes a recipe `/2`, without marks: it lights the crop at full resolution and then sizes it to the view.
- `src/preview.ts` is `preview_images` (`media-preview/1`): up to eight recipe `/2` crops on up to four retained page PNGs, each page naming the evidence version, digest and page it was decoded from, which every recipe on it must match.
  Each crop is rendered as its derivation would be, on one labelled montage (montage.py's 360 px cells, four across). It reports each crop's size, its flags (`corner_guard`, `white_balance_held_back`) and gains, or that the hue guard refused its white balance.
  Only that refusal is per crop: a page that isn't a whole PNG of its declared size (signature and size; four-letter chunk names, each CRC matching; a valid IHDR first, at most one PLTE that fits the header before the data, one run of IDAT, no other critical chunk, and an empty IEND last), whether or not a crop uses it, a missing or conflicting page, a recipe naming another page, or a region outside its page makes the whole preview `malformed`.
  Three budgets apply to the request as a whole. The whole input frame, the header line and its newline included, may be at most 64 MiB plus 8 KiB; past that the decoder stops reading (`decoder_input_limit`).
  Within it, the pages' bytes, each and together, may be at most 64 MiB; past that the input is refused. Either way the process exits with an error and writes no result header.
  The crops' full-resolution sizes together may total at most 104 MP; past that the preview is `limit_exceeded`.
- `src/grid.ts` is `inspect_region` (`media-grid/1`), ported from image-grid-overlay's grid.py: a grid labelled in page pixels over a page or region, with proposed boxes, their centre crosshairs and their margins to the object, flagged as clipping or off-centre as the script flags them.
  Each line and its label sit on the same preview pixel, kept inside the preview. Labels go on every line, or on every 2nd, 5th, 10th … line when they would otherwise crowd; axis labels and box names are laid out together and drawn over the lines and outlines.
  Each box name goes at the first of its box's inner corners, or just outside its top or bottom, where all its ink (measured glyph bounds, accents included) fits the preview and covers no other name; failing that, or when the name draws no ink, its number in the request is drawn instead, and each box reports the `drawn_label` it got (null if neither fitted).
  An axis label that won't fit the preview or whose chip would intersect another is left out, and the result lists only the labels drawn.
- `src/logo-match.ts` is `match_logo` (`media-logo-match/1`), ported from chip-logo-identification's match.py: a view of a page, turned upright with the shared geometry, shrunk to at most 1024 px on its long edge, and ranked against the bundled logo set in `src/chip-logos/` (a byte-for-byte copy of the skill's `data/index.json` and `data/logos/`, checked by a test), with a candidate sheet.
- `src/extract.ts` is `media-extract/1`: it copies one run of up to 30 pages out of a retained PDF into a PDF of its own. `src/qpdf.ts` runs `qpdf` for it, in the container's scratch space and under its limits.
  `qpdf` never renders. It is told to drop annotations, actions, forms and everything else a page doesn't need to draw, so no script or link comes along. It keeps which layers are off by default, since a layer the source hides would otherwise show. The result is then opened with `pdfjs-dist`, its pages counted and rendered as previews.
  It refuses an encrypted source, even one that opens without a password, one `qpdf` can't read, one over 5,000 pages, a range past the last page, and a result over 20 MiB or the preview limits. Each has its own reason in the result.
  The image pins `qpdf`'s official release by digest (`Dockerfile`), because Debian's is older and has known faults.
- `src/decoder-protocol.ts` holds the request and result types and the limits. Production intake-server code imports only `@invimport/media-decoder/protocol`; tests may also import `@invimport/media-decoder/decode` for in-process stand-ins.

The intake server builds the image (`intake-server/scripts/build-media-image.cjs`), runs it (`intake-server/src/media/decoder-runner.ts`) and parses its output (`intake-server/src/media/decoder-output.ts`).
See the [retained media boundary](../intake-server/ARCHITECTURE.md#retained-media-and-additive-attachment-execution) for the container limits and the worker.

Run `pnpm --filter @invimport/media-decoder test` for the decoding tests. The container itself is qualified by the intake server's functional tier.

The ports are tested against the skills' own scripts on fixtures in `tests/fixtures/parity/`, which `tests/fixtures/parity/generate.py` regenerates (run it from the repository root as its docstring shows).
Crops and quarter turns match the scripts pixel for pixel, and so does white balance wherever neither the ±15% bound nor the hue guard changes crop.py's gains (crop.py allows 0.8–1.25).
Straightened crops are judged against ground truth instead: the generator renders the bench scene with exact geometry at 8× supersampling, once upright as a source and once turned directly onto each straightened crop's grid, and a crop of that source must land within a stated bound of the truth and at least as close as crop.py's.
Against crop.py they only have to be free of gross geometry errors, since its resampler differs. Every straightening resamples with bicubic, the view geometry and retained `documentary-rotated-region/1` derivations alike.
