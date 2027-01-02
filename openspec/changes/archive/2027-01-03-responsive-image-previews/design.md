# Design assessment

## Context and grounding

The server makes the image sizes, and the client chooses between them. The change crosses `contracts`, `intake-server` and `frontend`, but adds no stored state, so the risk is in wide, shallow edits. Complexity: moderate.

## Goals and constraints

See the [proposal](proposal.md). Reads stay bounded, image routes stay authorised on every request, and no image changes its box when it loads.

## Decisions and alternatives

### DA-1: The server lists each image's sizes

Reads carry `sizes`, a list of `{ size, width, height }`, smallest first. `size` is the value the image's route takes, and `full` is the unscaled image. The client builds `srcset` from the list and no longer needs the sizing rule.

The list holds the sizes the image should have, not the rows stored. Backfill adds a missing rendition without moving the media revision, so a stored list could go stale in an open tab. Until then the route answers a missing size with the full page, as it does today.

| Read                      | Where                                                      | Sizes                                             |
| ------------------------- | ---------------------------------------------------------- | ------------------------------------------------- |
| Media pages               | `MediaVersion.pages[]`                                     | `thumb`, `card`, `view` below the page's, `full`  |
| Batch thumbnail           | `InboxWorkflow.thumbnail`, with `width` and `height`       | The same                                          |
| History photo             | `crop` of a `photo_view` entry, never the recorded view    | The same, from the delivered size                 |
| Question and field figure | `ProcessingQuestionFigure`, and the figures that extend it | `thumb` and `view`; empty if it can't be laid out |
| Proposed crop             | `ProcessingImageCrop`                                      | The same                                          |

An observation's crop is the exception: its region is already in every read, and the capture snapshot holds one for each observation. The client calls the same contract function on the region instead of each snapshot repeating it.

### DA-2: Photo views are cached by what they show

The route takes `?size=`. A sized answer is a WebP resized once from the cut, and no size, or one the image is no larger than, keeps today's PNG. Results go in the region-crop cache directory under the version, page, region, page size, delivered size and requested size, so a changed input is a new file. Authorisation and the removal check still run first on every request.

### DA-3: One component renders every image

`LoadingImage` is an `<img>` that shows the skeleton as its own background until `load` or `error`. It adds no element, so layouts and selectors stay as they are. It is keyed by the picture, which is the URL without `size` or `retry`: another picture starts as a skeleton rather than leaving the old one up, while a sharper size of the same picture keeps the one shown. If that size then fails, the picture stays on the file that loaded, and the surface hears of a failure only when nothing can be shown. A lint rule refuses a bare `<img>` or `styled.img` elsewhere.

Rejected: a wrapper with an overlay, which would need positioning in some twenty layouts.

### DA-4: One larger view for plain images

`EnlargeButton` wraps an image in a button that opens `ImagePreviewDialog`: the image on a `PanZoomStage` with the question dialog's zoom buttons, which both now share. It offers every size including `full`, and asks for the settled zoom's step as the evidence viewer does.

An image already inside a link, button or checkbox row keeps that control's action. Pages and crops with a richer viewer keep it.

## State, authority and failure behavior

No persisted state is added. The cache holds files that can be deleted at any time. A failed image leaves the skeleton and shows its surface's fallback. An image that fails can't be enlarged into anything better, so the larger view says it couldn't be loaded.

## Verification strategy

- Contract tests: the size list for each shape, and the client-level ledger.
- Unit tests: `srcset` from the list; skeleton through load, error, another picture and a sharper size; the dialog's open, close, focus and zoom requests.
- PostgreSQL tests: the photo-view route's sizes, caching, refusals and removal; thumbnail dimensions; figure sizes.
- Browser: the history photo in its box, and a throttled load.

The core flow is viewing evidence, which the `capture-media-pipeline` register entry already covers.

## Risks

- A remounted image forgets the size that loaded. It matters only if the next request also fails. The viewer's rail move (#615) and the Capture lots glance crossing the compact width both remount one that is showing a picture.
- A wide `sizes` field makes media reads larger: at most four small entries a page.
- A dialog opened inside a source popover must not close with it. A component test covers it.
