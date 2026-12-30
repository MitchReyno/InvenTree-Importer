# Change proposal

## Problem and intended outcome

Three limits meant for one thing stop work on a whole batch:

- One Part or lot with more than 64 media versions keeps Review from opening for the batch ([#1262](https://github.com/MitchReyno/InvenTree-Importer/issues/1262)).
- Once a batch's media snapshot passes 256 KiB, no media edit can be saved, including one that would shrink it ([#1268](https://github.com/MitchReyno/InvenTree-Importer/issues/1268)).
- Review doesn't open for a batch with very many lots ([#1487](https://github.com/MitchReyno/InvenTree-Importer/issues/1487)).

A limit one subject passes must not block the rest, and the way back under a limit must stay open.

## Change identity and linked items

- Canonical change name: `large-batch-limits`.
- Related changes: None.

## Current behavior and evidence

- `materialOf` (`intake-server/src/review/media/media-material.service.ts`) rethrows the media limit of one subject, which fails every read built on it.
- `editMedia` (`intake-server/src/media/edit.service.ts`) retains the whole media snapshot as its idempotent answer, and `idempotency_record.response_bytes` holds at most 262,144 bytes. A test with 33 photos and 8,192-character notes reproduces it.
- `operatorReview` refuses a review over 245,760 bytes. `shared_lot_ids` alone passes that at about 80 lots of one Part. Dismissing a warning and saving an instruction also retain the whole review.

## Scope and non-goals

In scope: Review's read, media edits, dismissals and instructions. Out of scope: what a session's input may hold, the capture snapshot's own limit, paging, and answers retained in the old form, which are test data.

## Reuse and dependency assessment

External packages don't apply. It reuses the idempotency record, the read transaction and Review's blocking issues.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `review-workspace`: a limit blocks only what passes it, and Review opens at any size a batch allows.
- `capture-batch-settings`: a draft waiting behind a retried save keeps that save's revision.
- `capture-grouped-evidence`: media edits are saved at any size, and what a replay returns.

## Impact and dependencies

Intake server (media, review, operator review), and the frontend's evidence selection, settings queue and problem links. No migration. No request or answer changes shape, but a retried write's answer changes meaning, so the client level moves to 16 and a tab opened before the change must reload before it can save.

## Open decisions and assumptions

None.
