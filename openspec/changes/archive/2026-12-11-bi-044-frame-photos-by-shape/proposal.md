# Change proposal

## Problem and intended outcome

Evidence photos arrive portrait, landscape, as tall document pages and as wide strips, and regions inside them can be any shape. Each image surface in the app sizes itself differently, and several size themselves from the image, so the layout changes with the photo's orientation. Capture's evidence grid goes ragged, large previews leave much of their area empty or need scrolling at 100 %, question pictures grow very tall, and narrow regions are cut to slivers in square thumbnails.

The outcome is that every photo is framed by where it is shown, never by its own shape. Four frames cover every surface: a tile that fills a fixed shape, a stage that fits the whole photo in a box the layout sets, a region chip whose width follows the region, and a strip of whole photos at one height. The page width and height the app already has set each frame's size before the image loads, so nothing moves when it arrives.

The requested design is the "Photos of any shape" section on the Proposals page of the [Bench Intake Redesign canvas](https://claude.ai/artifact/TFjujLEMdBcqdRUBbvJKRf) (boards `PhotoFramingRules`, `PhotoFramingCapture`, `PhotoFramingStage` and `PhotoFramingCrops`). Mitch asked for it to be built on 2026-12-11.

## Change identity and linked items

- Change: `bi-044-frame-photos-by-shape`
- Item: BI-044 — Frame photos by shape, in [the functionality index](https://github.com/MitchReyno/InvenTree-Importer/blob/40142e3c56c71979c13ca30a4faa0a2cd71f01b1/docs/PLANNED_FUNCTIONALITY.md).

## Current behavior and evidence

Observed in the running app on 2026-12-11 against a batch of 13 phone photos, and in source:

- **Capture.** `ui/EvidenceTile.tsx` gives the preview button `aspect-ratio: 4 / 3` and the image `height: 100%`. The percentage height cannot resolve against an aspect-ratio box with automatic height, so the image takes its natural ratio and the box grows to it: portrait tiles are about 1.8 times taller than landscape ones and rows open gaps under short tiles.
- **Evidence viewer** (`operator/EvidenceViewer.tsx`, used by Review › Lots and Processing › Images). The stage is `clamp(240px, 40vw, 460px)` high and the image is `width: zoom × 100%`, so a portrait photo overflows and must be scrolled at 100 %, and a landscape photo leaves empty stage below it. Processing › Images shows one viewer per file in a 360 px grid, so each card is a tall box with a band under landscape photos.
- **Region editor** (`review/RegionStage.tsx`, Examine "Adjust regions" and Review › Map). The surface takes the page's ratio at up to 720 px wide with no height cap, despite its comment, so a portrait photo renders about 720 × 960.
- **Question pictures** (`processing/FigurePicture.tsx`, `FigureThumbnails.tsx`). Tiles take the figure's ratio at full width with no height cap, the image has no `object-fit`, and thumbnails share a width so their heights differ.
- **Region crops.** Examine (`processing/ExamineView.tsx`, 56 px), Review observations (`operator/LotObservations.tsx`, `UnassignedObservations.tsx`, 64 px), the lot queue (`ui/ItemRow.tsx` via `processing/proposed-lots.ts` `lotCrops`, 48 px), Changes rows (`changes/ReadyToAdd.tsx`, 34 px) and the Capture glance (`capture/ProposedLotsGlance.tsx`, 44 × 34) all show the observation's region crop with `object-fit: cover` in a fixed box. A region far from the box's shape, such as a 1:7 glass tube or a 9:1 slip line, shows only its middle.
- **Session history crops** (`processing/history-styles.ts` `EntryCrop`) size from the image and carry no `width`/`height` attributes, so the layout shifts when they load.
- **Known dimensions.** Every ready page carries `width` and `height` after EXIF orientation (`contracts/src/media.ts` `MediaVersion.pages`, `media-decoder/src/decode.ts` `.autoOrient()`); pixel regions carry `width`, `height`, `source_width` and `source_height` (`contracts/src/evidence-observations.ts`); question figures carry their view region and page size. Batch thumbnails get no dimensions (`capture.ts` inbox summary).

## Scope and non-goals

In scope, frontend only:

- Shared frame geometry and two display components: a photo stage (fit, centred, the spare area showing a blurred and dimmed copy of the same image) and a region chip (fixed height, width from the region's ratio within limits, fitted on the mat beyond them).
- Capture's evidence grid as justified rows of whole photos, with extreme ratios clamped and labelled.
- The evidence viewer fitting the whole photo by default, choosing its fit and the observation rail's place by the page's shape, with Review › Lots placing the lot's observations beside a portrait page.
- Processing › Images cards on a fixed 4:3 stage; the region editor and the Capture file viewer capped in height.
- Question pictures capped in height and fitted, with thumbnails sharing one height.
- Region crops in Examine, Review, the lot queue, Changes and the Capture glance kept whole when their region is far from the tile's shape; session history crops sized before load.

Non-goals:

- No server, contract or decoder change. Batch thumbnails keep `cover` without dimensions; adding inbox dimensions is not needed for a fixed square.
- No padding around region crops. Crops are served exactly to the region; padding would need a new crop route parameter or the full page loaded per chip (see design D3).
- The document case opens at fit-width at the top of the page. Scrolling to the line an observation cites needs the viewer to know which observation is being inspected, which it does not today; recorded as a limit.
- No change to rendition sizes, zoom limits, crop editing or the masthead and batch thumbnails. Images review's crop previews, the question dialog's whole-page view and the crop dialog's output preview already fit fixed boxes and are left as they are.

## Reuse and dependency assessment

The frontend already has what most of this needs: styled-components, the generated design tokens (`photoStage`, `photoFg`, `photoScrim`), `media/images.ts` for `srcSet`/`sizes` from known dimensions, and `ui/useMediaQuery.ts`. Fit, fill and the blurred mat are plain CSS (`object-fit`, `filter: blur()`), supported by every browser the app targets.

Justified rows are the one piece a package could own.

| Option and relevant version                       | Goal fit and strengths                                                                                                                                                                                                                     | Limitations, risks and total adoption cost                                                                                                                                                                                                  | Primary evidence and date checked                                                                        | Unknowns / proof of fit                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| `react-photo-album` 3.6.2 (MIT, React 18/19 peer) | Mature justified/rows layout component with responsive breakpoints and server-side sizing                                                                                                                                                  | Owns the tile markup and its own CSS; our tiles carry a drag handle, selection, actions menu, note link, upload and failure states, and group drop zones. Adapting through its render props adds a dependency for a layout CSS can express. | npm registry metadata, checked 2026-12-11 (`npm view react-photo-album`)                                 | Not trialled; render-prop fit with drag-and-drop untested  |
| `justified-layout` 4.1.0 (ISC)                    | Small pure function computing box geometry from ratios                                                                                                                                                                                     | Last published 2022; needs a measured container width and absolute positioning, so we would add resize observation and position bookkeeping                                                                                                 | npm registry metadata, checked 2026-12-11                                                                | Not trialled                                               |
| CSS flexbox, custom (existing stack)              | Each tile gets `flex: <ratio> 1 <ratio × row height>` and `aspect-ratio: <ratio>`; every tile in a row grows by the same factor, so rows keep one height and end flush. No JavaScript layout, no measurement, keeps today's tile component | A final row needs a spacer so it keeps the target height; rows are greedy, not globally optimal                                                                                                                                             | CSS Flexible Box Layout (`flex-grow` distribution) and `aspect-ratio`, both baseline in current browsers | Exact row break behaviour checked in a browser during PR-B |

Recommendation: custom CSS on the existing stack. It meets the goal with no dependency and keeps the tile component and its drag, selection and upload behaviour untouched. The packages solve harder problems (globally balanced rows, server-side layout) that this grid of a few dozen tiles does not have.

## Capabilities

### New capabilities

- `photo-framing`: how each image surface frames photos and regions of any shape — frames sized before load, fill and fit rules, the blurred mat, region chip widths, Capture's justified rows, the evidence viewer's fit and rail by shape, and capped question pictures.

### Modified capabilities

- `capture-media` — "Media previews fit their surface": the narrow-region scenario now describes a fitted region chip, and the high-density viewer scenario is stated against the fitted width, with a portrait case added.
- `processing-workspace` — "Questions show the agent's pictures": one picture shows across the card within a height cap, not at full width.

## Impact and dependencies

Frontend only: `components/ui` (new frame components, `EvidenceTile`), `components/media`, `components/operator`, `components/processing`, `components/review`, `components/capture`, `components/changes`, and `media/` geometry helpers, with their tests and fixture pages. Pixel-diff screenshots (`pnpm screenshots:frontend`) will change on every page with images; that is expected and is reviewed as evidence on each PR.

No prerequisites. Coordinate with any open change touching `EvidenceViewer` or `QuestionFigures`; none is active on 2026-12-11.

## Open decisions and assumptions

- Assumed: the canvas boards are approved as the target; the board's region padding and cited-line scrolling are deferred as above.
- Assumed: the rail beside a portrait page needs at least 560 px of column; narrower columns, and phones, keep the rail below.
- Mitch authorised merging each PR once it is ready with no blocking findings, on 2026-12-11.
