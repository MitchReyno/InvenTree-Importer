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

| Function                                              | Rule                                                                                                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pageShape(width, height)`                            | `document` below 0.6, `portrait` below 0.9, `landscape` up to 2, `strip` above 2                                                                                               |
| `clampRatio(ratio, min, max)`, `stripTile(page, min)` | Capture clamps to 0.75–2.4, figure thumbnails to 0.6–2.4; `stripTile` also says which end was clamped (`tall`, `wide` or none)                                                 |
| `tileFit(region, tile)`                               | Fill when the region's ratio is within half to twice the tile's ratio; otherwise fit                                                                                           |
| `chipFrame(region, height)`                           | `height × ratio`, kept between 0.75 and 3 times the height; reports whether the region fits whole                                                                              |
| `fitBox(box, image)`                                  | The largest size of `image` inside `box`, keeping its ratio                                                                                                                    |
| `viewerFit(stage, page)`                              | `stage` is the fillable area D5 measures. `fitBox` for portrait and landscape; full width for a document (scrolling) and for a strip, with the shortened stage height it needs |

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

### D4. Capture rows with flexbox growth on the grid's own children

The grid's direct children are `EvidenceDragHandle`'s card (wrapping `EvidenceFileTile` → `EvidenceTile`) and `UploadTile`, so the row rule lives on them, not on `EvidenceTile`. `EvidenceGrid` styles every direct child as `flex: var(--tile-ratio, 1.3333) 1 calc(var(--tile-ratio, 1.3333) * var(--row-height))`. `EvidenceGroupPanel` computes each file's ratio with `stripTile(page, CAPTURE_MIN_RATIO)` from the shown version's first page and passes it to `EvidenceDragHandle`, which sets `--tile-ratio` on its card. Custom properties inherit, so `EvidenceTile`'s preview reads the same variable for `aspect-ratio: var(--tile-ratio, 4 / 3)`; `UploadTile` and tiles without a ready page keep 4:3 through the fallbacks. Tiles in a row share free space in proportion to their ratios, so they grow by the same factor and keep one height, and each full row ends at the grid's edge. A trailing spacer with a very large `flex-grow`, rendered by `EvidenceGrid` itself so every caller gets it, absorbs the last row's free space so it keeps the target height. A tile's 1 px border makes rows differ by a pixel or two at most; accepted.

The preview's height now comes from the tile's width and `aspect-ratio`, with the image absolutely positioned inside it, so the image can no longer grow the box (today's bug). The image fills its preview (`object-fit: cover`); only clamped pages crop, anchored at the top when clamped tall and the centre when clamped wide. The corner keeps only the drag handle and checkbox; the "Document" kind tag moves to the caption's second line, which reads e.g. "Document · Tall · 1 lot". `stripTile` returns `{ ratio, clamped: 'tall' | 'wide' | null }`, and both the caption word and the crop anchor come from `clamped`, never from `pageShape`, so an A4 page clamped to 0.75 reads "Tall" and an unclamped 2.2:1 page reads nothing. The file name truncates with an ellipsis and keeps its full text in the tile's accessible name; the actions button keeps its size.

Capture clamps to 0.75–2.4 (figure thumbnails keep 0.6–2.4). Row height is 160 px at desktop widths and 150 px below `bp-compact`, so the narrowest tile is 120 px on desktop and about 112 px on a phone: room for the handle and checkbox in opposite corners (44 px each on compact screens) with a gap, and for the caption's 44 px actions button beside a shortened name; a 390 px row holds two portrait tiles. A lone 2.4 tile wider than the grid shrinks with it, below the row height; accepted, since its whole page still shows. The trailing spacer is excluded from the children's flex rule (`> :not([data-row-spacer])`). `EvidenceFileTile`'s `sizes` becomes the tile's width at the row height (`ratio × row height`, plus the stretch a row allows), so wide tiles load a large enough rendition.

A tile grows to at most 1.5 times its width at the row height (`max-width`), so a tile left alone on a row by a wide one after it stays near the row height instead of growing about three times taller on a phone; that row ends short of the edge. Tile `sizes` rely on the same cap.

`EvidenceTile` keeps working without a ratio (the component gallery, any other caller): the fallbacks give today's 4:3.

Alternatives: the packages assessed in the proposal (rejected there), and CSS grid with `grid-auto-flow: dense`, which keeps one column width and so cannot make landscape tiles wider.

### D5. The evidence viewer fits by shape and offers a rail slot

`EvidenceViewer` already observes the stage's `clientWidth`. It will observe the viewer's root, whose width decides the rail's place, and the area `viewerFit` reads as its `stage`. Outcome: that area is what the image can fill at Fit when the stage is not shortened, excluding any border and scrollbar, so no page scrolls at Fit except a document, which scrolls only vertically, and a strip's shortened stage never feeds back into the next fit. PR-C reads the scroller's width, with a stable scrollbar gutter, and a hidden sizer's height, and draws the stage's border over the image so it takes no area. The viewer tests (with stubbed sizes) check that the fit uses the measured area; the browser check checks what that area excludes. Deciding the rail from the root avoids a loop where the rail's own placement changes the stage width it was decided from. The image is sized `viewerFit` × zoom; `sizes` and `needsFullResolution` receive the fitted width, not the stage width. Fit (zoom 1) shows the whole page for portrait and landscape; a document fits the width and scrolls; a strip shows at full width and the stage's fillable height shrinks to it, `min(normal, max(160 px, width / ratio))`, fitting by height when even that is too tall; the strip is the one shape whose stage height differs. Zoom steps and limits are unchanged. The stage keeps its height rule, `clamp(240px, 40vw, 460px)`, 280 px on compact screens. A strip's fillable height becomes `viewerFit`'s `stageHeight`.

Inside the zoom scroller the image is centred with `margin: auto` in a grid cell, not `place-items: center`, so zoomed overflow stays reachable at the top and left. The blurred copy is a sibling of the scroller, filling the stage behind it, so it does not scroll. This is a viewer-specific composition of D2's parts, not `PhotoStage` itself.

The viewer gains an optional `rail` prop. It renders the stage and rail side by side when the page is portrait or a document and the root is at least 560 px wide; otherwise the rail follows the stage controls. `LotEvidence` passes `LotObservations` as the rail when media is present, and keeps rendering it on its own when media is missing or still loading, as today. The rail also renders when the viewer shows its empty or failed state. Within the viewer the rail keeps one place in the React tree and grid areas move it, so a page change that moves it does not remount `LotObservations` or lose its state and focus. It remounts once when media first arrives and it moves into the viewer; accepted, since nothing in it is in use before then.

Processing › Images stops embedding a viewer per file. Each file becomes a card with a 4:3 `PhotoStage` of its shown version's first page, its name, its counts and the per-version "Open exact original/crop preview" links, in a grid of equal cards. The stage is a button that opens a `Dialog` holding `EvidenceViewer` with `evidence={[source]}` and an initial version, the card's shown version, so the dialog opens on the picture the card showed; it keeps the version and page choices and zoom it has today. A file whose shown version has no ready page shows a 4:3 placeholder with its name and state, and its button still opens the dialog, where the viewer explains the state.

Existing viewer tests stub only `clientWidth`; they gain height stubs, and the 3× density test moves to a page whose fitted width still exceeds the `view` width (see the `capture-media` delta).

Alternative rejected: making the stage's height follow the page, which is what moves the lot details today.

### D6. Bounded surfaces: region editor, file viewer, figures, history crops

- `RegionStage`'s surface keeps the page's `aspect-ratio`, so outlines keep their scale, and gains `width: min(100%, 720px, calc(min(70vh, 640px) * ratio))`. Outline scale already comes from the measured surface width, so narrowing the surface keeps outlines aligned. It sits centred on a blurred copy for the side bands.
- `MediaEvidenceCard` (Capture's file viewer) shows its page on a `PhotoStage` 280 px high, replacing the height that followed the image.
- The card cap lives in `FigureTile`, not `FigurePicture`, because `FigurePicture` is shared with the thumbnails and the dialog's canvas. `FigureTile` centres the frame at `width: min(100%, calc(320px * ratio))` on a blurred copy; the frame keeps the figure's `aspect-ratio` and `FigureMarks`' SVG keeps `preserveAspectRatio="none"` over it, so marks stay on their features. No `object-fit` is added, because it would let the image drift from the marks when a rendition's ratio differs slightly.
- `FigureThumbnails` give every thumbnail one height (56 px, 72 px large) and a width from the figure ratio clamped to 0.6–2.4, and 74 px high on compact screens, so even a 0.6 thumbnail keeps the 44 px touch width. A clamped thumbnail centres the figure's whole frame, marks included, at the figure's own ratio inside the thumbnail box, so marks stay aligned.
- `EntryCrop` (session history) becomes a constant box, 240 × 160 px (narrower only when its column is), holding a `PhotoStage` with `contain`. The box needs no dimensions, so `PhotoStage` accepts an image without them: it then fits the image with `object-fit: contain` across the whole box, over the same blurred copy, and lays no overlays. Both callers (`ObservationReading`, `PhotoViewDetails`) pass only the crop URL.

Not changed, listed so they are not mistaken for gaps: Images review's `CropPicture` (square crop previews on a flat ground, already a fixed box), the question dialog's main picture and its `FigureWholePage` (both already fitted on the dialog's stage), and the crop dialog's output preview. All three already fit a fixed box.

### D7. Tiles with extreme regions fit instead of crop

The lot queue, Changes rows and the Capture glance render their first crop through `PhotoStage` with `tileFit`. Examine (56 px) and Review's observation lists (64 px) use `RegionChip`. Batch thumbnails, the delete dialog and Deleted files show whole pages, not regions, and keep `cover`. `lotCrops` takes the tile's box and decides with `tileFit`: a crop that fills its tile gets `coverSizes`, and a fitted crop gets the tile's own width, since it is drawn no wider (a 9:1 slip in a 48 px tile would otherwise ask for about 436 px). The tile boxes are named constants shared by `lotCrops`' callers and the tiles' CSS. A region chip's `sizes` is the chip's own width, for the same reason.

### D8. Documentation

`frontend/ARCHITECTURE.md` describes question pictures ("One picture fills the card") and the evidence viewer; each PR updates the lines its surface changes.

## State, authority and failure behavior

No persisted or server state is added or changed; no command, revision or authority path is touched. Local UI state:

| State                                | Owner                       | Set by           | Cleared by                                  | Read by                     | Invariant                                                 |
| ------------------------------------ | --------------------------- | ---------------- | ------------------------------------------- | --------------------------- | --------------------------------------------------------- |
| Viewer zoom                          | `EvidenceViewer` (existing) | Zoom buttons     | Fit; remount on lot change (existing `key`) | `viewerFit` × zoom          | Zoom 1 always shows the fitted size                       |
| Measured fillable area and root size | `EvidenceViewer`            | `ResizeObserver` | Unmount                                     | `viewerFit`, rail placement | Null until first measure; the image waits for it as today |

Failure behaviour stays per surface: a failed preview keeps its frame (D2) and shows the existing name or "couldn't be loaded" text on the stage; the blurred copy is hidden when its image fails, so no broken-image icon appears behind the text.

Accessibility: the copy is `aria-hidden` and `alt=""`; the foreground keeps each surface's existing `alt`. Focus rings drawn over photos keep their `photoFg` treatment.

## Verification strategy

- **Geometry (unit):** `media/photo-frame.test.ts` covers each shape boundary (0.6, 0.9, 2), clamps, `tileFit` at exactly half and twice, `chipFrame` limits, `fitBox` both ways and `viewerFit` for all four shapes, with the spec's numbers (96 px label chip, 192 px slip chip, a receipt at 0.75 in Capture and 0.6 in thumbnails).
- **Components (jsdom, Testing Library):** `PhotoStage` renders one foreground with the given `alt` and an `aria-hidden` copy with the same `src`; overlays position over the fitted rectangle. `EvidenceDragHandle` sets the ratio variable on the grid child; `EvidenceTile` shows the "Tall"/"Wide" caption and the kind in the caption and keeps 4:3 without a ratio. `EvidenceViewer` places the rail beside a portrait page at ≥ 560 px and below otherwise (by stubbing the measured sizes), keeps zoom from fit, and its existing tests gain height stubs. Figure thumbnails share a height.
- **Existing suites:** media workspace, drag, selection, crop, removal, Review, Processing and question figure tests stay green, changed only where they assert an old box size or the viewer's density case the `capture-media` delta rewrites.
- **Browser:** layout cannot be proven in jsdom. Each PR runs `pnpm screenshots:frontend` against a baseline recorded on its base commit; every changed shot is inspected and the relevant ones are attached to the PR. The running app (a dev batch with portrait, landscape, PDF and strip evidence) is checked at 1440 and 390 px in light and dark, with captures attached to the PR.
- **Checks:** `pnpm typecheck`, `pnpm lint:frontend`, `pnpm test:frontend`, `pnpm build`, `pnpm format:check`, `pnpm lint:unused`.

## Migration, rollout and recovery

Nothing persists, so there is no migration. Each PR is independently revertible. Rollout is by merge; the dev server needs a page reload to pick up the change (no hot reload).

## Risks and open decisions

- **Deferred limit: chip padding** (D3). The canvas pads chips by 12 %; chips show exactly the region. A later change can add a padding parameter to the crop route. Recorded in `notes.md` and the PR body.
- **Deferred limit: open at the cited line.** The document case opens at the page's top, not scrolled to the cited observation, because the viewer is not told which observation is inspected. Recorded the same way.
- **Risk: Processing › Images per-file controls** (D5). Mitigated by checking tests and keeping a compact picker if needed.
- **Risk: Capture row breaks at awkward widths** leave a row of one very wide tile. Clamping to 2.4 bounds a tile's width to 2.4 × row height; checked at 1440, 1024, 720 and 390 px in the browser.
- **Deferred limit: the observation list remounts once on the first media read** (D5). While media loads, `LotObservations` shows on its own; when the read lands it moves into the viewer's rail, so a half-chosen move target or focus inside it is lost. It needs an interaction during the first load and loses nothing saved.
- **Deferred limit: the image area remounts when the rail changes side** (D5). A resize across 560 px while the image area has focus, or is zoomed and scrolled, loses its focus and scroll position, as the remount is what measures the narrowed stage before paint.
- None of these needs a decision from Mitch.
