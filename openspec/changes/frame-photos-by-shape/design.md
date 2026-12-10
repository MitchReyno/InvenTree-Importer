# Design assessment

## Context and grounding

This is a frontend presentation change across about fifteen image surfaces (listed in the [proposal](proposal.md#current-behavior-and-evidence)). It adds no server state, contract, route or command. The data each frame needs is already on the client: page `width`/`height` after EXIF orientation on every ready `MediaVersion` page, `width`/`height` on every pixel region, and the view region and page size on every question figure. `media/images.ts` already turns those dimensions into `src`, `srcSet`, `sizes`, `width` and `height`, and `coverSizes` widens `sizes` for cover-fitted boxes.

Complexity: moderate. The geometry is small and pure. The risk is in the surfaces that overlay positioned marks on an image (the region editor's outlines and the question figures' SVG marks) and in Capture's grid, whose tiles carry drag, selection, upload and failure states. Both keep their existing components; only their boxes change.

## Goals and constraints

- Meet the `photo-framing` requirements in [the delta spec](specs/photo-framing/spec.md).
- Size every frame from known dimensions so nothing shifts on load.
- Keep today's interactions: Capture drag and selection, viewer zoom and pinned selection, region editing, figure marks and their dialog.
- Follow the frontend guidelines: styled-components colocated with their component, tokens for colours and spacing (a literal size carries a `literal-allowed` comment, as today), no Effects for derived values, and pure geometry tested on its own.
- No new dependency (proposal's reuse assessment).

## Decisions and alternatives

### D1. One geometry module, four frames

`media/photo-frame.ts` holds the pure rules:

| Function                      | Rule                                                                                                                        |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `pageShape(width, height)`    | `document` below 0.6, `portrait` below 0.9, `landscape` up to 2, `strip` above 2                                            |
| `clampRatio(ratio, min, max)` | Capture strips and figure thumbnails clamp to 0.6–2.4                                                                       |
| `fitsTile(region, tile)`      | Fill when the region's ratio is within half to twice the tile's ratio; otherwise fit                                        |
| `chipWidth(region, height)`   | `height × ratio`, kept between 0.75 and 3 times the height; reports whether the region fits whole                           |
| `fitBox(box, image)`          | The largest size of `image` inside `box`, keeping its ratio                                                                 |
| `viewerFit(box, page, shape)` | `fitBox` for portrait and landscape; full width for a document (scrolling) and for a strip (with the stage shortened to it) |

Thresholds are named constants with their reasons. Alternative rejected: computing these inside each component, which is what produced fifteen different behaviours today.

### D2. A `PhotoStage` display component with a blurred copy of the same image

`components/ui/PhotoStage.tsx` renders a box of the given size (or filling its parent), the image centred with `object-fit: contain`, and behind it an `aria-hidden` copy of the same `<img>` attributes with `object-fit: cover`, `filter: blur(16px) brightness(.55)` and a slight scale so the blur's soft edge is outside the box. Using the same `src`/`srcSet`/`sizes` means the browser fetches one image for both. Children (outlines, marks, labels) are laid over the image's fitted rectangle, not the whole box, so positioned overlays keep using the image's own coordinate space.

`RegionChip` (`components/ui/RegionChip.tsx`) composes `PhotoStage` at the chip size from D1: when the region fits its chip it fills (the stage's spare area is zero), otherwise it fits on the blurred copy.

Alternatives rejected:

- A flat `photoStage` colour for spare area. It is what today's letterboxes do; the canvas proposal specifically replaces them because flat bars read as missing content.
- CSS `background-image` for the blurred copy. It cannot use `srcSet`, so it would fetch a second, fixed-size image.
- A sampled average colour. It needs canvas readback of a cross-origin-safe image and a decode step for no visible gain over blur.

Accepted trade-off: `filter: blur()` costs GPU time. The copy is static (never animated) and the largest stage on a page is one viewer, so the cost is small; tiles of 34–64 px blur cheaply.

### D3. Region crops stay exactly the region

The canvas pads each chip by 12 % so the part's edges show. Crops are served exactly to the region (`media/observations/:id/crop`), so padding would need either a padding parameter on the crop route (server, contract and cache key change) or loading the page preview per chip and cropping with CSS (a 960–2048 px image per 64 px chip). Neither is proportionate to this change, which is frontend only. Chips show the region as cropped; padding is recorded as a deferred limit.

### D4. Capture rows with flexbox growth

Each `EvidenceTile` in `EvidenceGrid` gets a ratio custom property: the shown version's first page ratio clamped to 0.6–2.4, or 4:3 when no page is ready. The tile is `flex: var(--ratio) 1 calc(var(--ratio) * var(--row-height))`; its preview keeps `aspect-ratio: var(--ratio)`. Tiles in a row share free space in proportion to their ratios, so they grow by the same factor and keep one height, and each full row ends at the grid's edge. A trailing spacer with a very large `flex-grow` absorbs the last row's free space so it keeps the target height. The image inside fills its tile (`object-fit: cover`); only clamped pages crop, anchored at the top for a page and the centre for a strip, with a "Page" or "Wide" label. Row height is 132 px at desktop widths and 96 px below `bp-compact`, so a phone row holds at least two portrait tiles.

`EvidenceTile` gains optional `ratio` and `clamp` props; the component gallery and any other caller without a ratio keep the current 4:3 tile, because the grid's tile CSS falls back to `4 / 3`. The fix to today's growing box is that the preview's height now comes from the tile's width and `aspect-ratio` with the image positioned absolutely inside it, so the image cannot grow the box.

Alternatives: the packages assessed in the proposal (rejected there), and CSS grid with `grid-auto-flow: dense`, which keeps one column width and so cannot make landscape tiles wider.

### D5. The evidence viewer fits by shape and offers a rail slot

`EvidenceViewer` measures the stage's width and height (it already measures the width with a `ResizeObserver`) and sizes the image with `viewerFit` × zoom. Fit (zoom 1) shows the whole page for portrait and landscape; a document fits the width and scrolls; a strip shows at full width and the stage's height shrinks to it (min 160 px). Zoom steps and limits are unchanged and enlarge from the fitted size, so `needsFullResolution` receives the fitted rendered width. The stage keeps its current height rule, `clamp(240px, 40vw, 460px)`, 280 px on compact screens.

The viewer gains an optional `rail` prop. It renders a two-column grid, stage and rail, when the page is portrait or a document and the viewer is at least 560 px wide; otherwise the rail renders after the stage controls. Width comes from the same `ResizeObserver` on the viewer, so no media query guesses the column width. `LotEvidence` passes `LotObservations` as the rail; Processing › Images passes none.

Processing › Images stops embedding a full viewer per file. Each file becomes a card with a 4:3 `PhotoStage` and its name, linked subjects and "Open exact original preview" link, in a grid of equal cards. Source, version and page controls stay in the viewer the card opens, matching how Capture opens a file. *To verify during implementation:* whether any test or behaviour depends on the per-file version picker there; if so, the card keeps a compact version picker under the stage.

Alternative rejected: making the stage's height follow the page, which is what moves the lot details today.

### D6. Bounded surfaces: region editor, file viewer, figures

- `RegionStage`'s surface keeps the page's `aspect-ratio`, so outlines keep their scale, and gains `width: min(100%, 720px, calc(var(--cap) * ratio))` with the cap `min(70vh, 640px)`. Outline scale already comes from the measured surface width, so narrowing the surface keeps outlines aligned. It sits on a `PhotoStage` ground for the side bands.
- `MediaEvidenceCard` (Capture's file viewer) shows its page on a `PhotoStage` 280 px high, replacing the height that followed the image.
- `FigurePicture`'s frame keeps the figure's `aspect-ratio` (its marks' SVG uses the figure's own `viewBox`) and gains the same width cap with a 320 px height cap in cards; the dialog's stage already fits. The image gains `object-fit: contain` so a rendition whose ratio is slightly off cannot stretch. The frame sits centred on a `PhotoStage` ground.
- `FigureThumbnails` give every thumbnail one height (56 px, 72 px large), width from the figure ratio clamped like Capture.
- `EntryCrop` (session history) sets `width`/`height` from the delivered region size so it reserves its box.

### D7. Tiles with extreme regions fit instead of crop

`lotCrops` callers (lot queue, Changes rows, Capture glance), Examine's crop and Review's observation lists read `fitsTile`/`chipWidth` and render a `PhotoStage`. Batch thumbnails, the delete dialog and Deleted files show whole pages, not regions, and keep `cover`.

## State, authority and failure behavior

No persisted or server state is added or changed; no command, revision or authority path is touched. Local UI state:

| State                          | Owner                       | Set by           | Cleared by                                  | Read by                     | Invariant                                                 |
| ------------------------------ | --------------------------- | ---------------- | ------------------------------------------- | --------------------------- | --------------------------------------------------------- |
| Viewer zoom                    | `EvidenceViewer` (existing) | Zoom buttons     | Fit; remount on lot change (existing `key`) | `viewerFit` × zoom          | Zoom 1 always shows the fitted size                       |
| Measured stage and viewer size | `EvidenceViewer`            | `ResizeObserver` | Unmount                                     | `viewerFit`, rail placement | Null until first measure; the image waits for it as today |

Failure behaviour stays per surface: a failed preview keeps its frame (D2) and shows the existing name or "couldn't be loaded" text on the stage; the blurred copy is hidden when its image fails, so no broken-image icon appears behind the text.

Accessibility: the copy is `aria-hidden` and `alt=""`; the foreground keeps each surface's existing `alt`. Focus rings drawn over photos keep their `photoFg` treatment.

## Verification strategy

- **Geometry (unit):** `media/photo-frame.test.ts` covers each shape boundary (0.6, 0.9, 2), clamps, `fitsTile` at exactly half and twice, `chipWidth` limits, `fitBox` both ways and `viewerFit` for all four shapes, with the spec's numbers (96 px label chip, 192 px slip chip, receipt at 0.6).
- **Components (jsdom, Testing Library):** `PhotoStage` renders one foreground with the given `alt` and an `aria-hidden` copy with the same `src`; overlays position over the fitted rectangle. `EvidenceTile` sets the ratio variable, the "Page"/"Wide" labels, and keeps 4:3 without a ratio. `EvidenceViewer` places the rail beside a portrait page at ≥ 560 px and below otherwise (by stubbing the observer's measurements), keeps zoom from fit, and keeps its existing tests. Figure thumbnails share a height.
- **Existing suites:** media workspace, drag, selection, crop, removal, Review, Processing and question figure tests stay green unchanged except where they assert an old box size.
- **Browser:** layout cannot be proven in jsdom. Each PR runs `pnpm screenshots:frontend` against a baseline recorded on its base commit; every changed shot is inspected and the relevant ones are attached to the PR. The running app (a dev batch with portrait, landscape, PDF and strip evidence) is checked at 1440 and 390 px in light and dark, with captures attached to the PR.
- **Checks:** `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, `pnpm format:check`, `pnpm lint:unused`.

## Migration, rollout and recovery

Nothing persists, so there is no migration. Each PR is independently revertible. Rollout is by merge; the dev server needs a page reload to pick up the change (no hot reload).

## Risks and open decisions

- **Deferred limit: chip padding** (D3). The canvas pads chips by 12 %; chips show exactly the region. A later change can add a padding parameter to the crop route. Recorded in `notes.md` and the PR body.
- **Deferred limit: open at the cited line.** The document case opens at the page's top, not scrolled to the cited observation, because the viewer is not told which observation is inspected. Recorded the same way.
- **Risk: Processing › Images per-file controls** (D5). Mitigated by checking tests and keeping a compact picker if needed.
- **Risk: Capture row breaks at awkward widths** leave a row of one very wide tile. Clamping to 2.4 bounds a tile's width to 2.4 × row height; checked at 1440, 1024, 720 and 390 px in the browser.
- None of these needs a decision from Mitch.
