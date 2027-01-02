# Change proposal

## Problem and intended outcome

Some images ignore the sizes the app already makes. The photo in a session's history loads one fixed PNG and is cut off in its box. The Continue card stretches a 320 px thumbnail. Question pictures load one size whatever their width. Many small images can't be enlarged, and an image that is still loading looks like an empty or broken box.

Every image should load a size that suits its box and screen, show that it is loading, and open larger where a closer look helps.

## Change identity and linked items

- Canonical change name: `responsive-image-previews`.
- Related changes: none. No open issue covers this.

## Current behavior and evidence

- `PhotoViewDetails`, `ObservationReading` and `ObservationSource` pass only a URL to `PhotoStage`. Without a size it fills the box's width, so a tall image runs past the bottom and is clipped.
- The photo-view crop route ignores `?size=`, and resizes and encodes the image again on every request.
- `InboxWorkflow.thumbnail` holds only an ID and label, so `BatchThumbnail` always asks for `thumb`.
- `FigurePicture` and `CropPicture` take one URL, although the server keeps a `view` and a `thumb` of each.
- The frontend works out which sizes exist by repeating the server's rule (`renditionDimensions`).
- Evidence tiles, Processing › Images cards and question pictures open larger. Region chips, history photos, crops and file pages don't.
- No image shows that it is loading.

## Scope and non-goals

In scope: preview sizes in the API for pages, batch thumbnails, history photos, question pictures and proposed crops; a sized, cached photo-view route; `srcset` on every image that has sizes; one larger-view dialog; a loading skeleton on every image.

Out of scope: a rendition smaller than 320 px; image formats other than today's; images inside another link or button, which keep that control's action; the crop and region editors; deleted files, which keep only their thumbnail.

## Reuse and dependency assessment

Existing code covers this. The sizes come from `renditionDimensions` and `viewLayout`, caching from the region-crop cache, and the dialog from `ModalFrame` and `PanZoomStage`. The browser's own `srcset` picks the size. A lightbox or image package would add a second zoom, focus and theming system beside these, so none was evaluated further.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-media`: reads carry preview sizes, photo views have sizes, and every surface offers them.
- `photo-framing`: history photos fit their box, images show a skeleton while loading, and small images open larger.

## Impact and dependencies

`contracts`, `intake-server` and `frontend`. Media edits answer with a media snapshot, so the added field needs a new client level. No migration, stored data or agent input changes: agent manifests pick their own fields from the snapshot, and none is a size.

## Open decisions and assumptions

None.
