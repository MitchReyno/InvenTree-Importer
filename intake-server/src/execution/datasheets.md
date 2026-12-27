# Datasheets

**Purpose** — Check where a `/5` plan puts a lot's datasheet, and what stops or settles each file.

**Include** — Files on a new Part and on a manufacturer part, the list read before an upload and how each upload settles.

**Exclude** — Use [effect rules](effects.md) for what every effect shares, gaps fills included, and [intake media](../../media.md) for how a datasheet is cut or fetched.

## Files

A `/5` plan attaches a lot's datasheet as the importer does, to a new Part and to the lot's manufacturer part. Pages cut from a longer PDF are `Datasheet`, with the whole PDF beside them as `Datasheet (full document)`, unless it is over 10 MiB (`wholeDocument`).

**On a new Part** they are `part_attachment` transfers, which `/5` gives a `comment`, null for any other file. The transfer's key leaves it out, so an upload an earlier run made is used again and checked against the comment that run gave it (`priorTransferComment`).

**On a manufacturer part** each is a `manufacturer_datasheet` step (`effects/manufacturer-datasheets.ts`). Preparation (`review/datasheet-placement.ts`) plans one datasheet for each manufacturer part:

- one made with a new Part, or added to an existing Part by the same plan;
- one InvenTree has, when a lot chose its company and its attachments show no datasheet. A list that isn't read whole blocks the lot.

A Part an earlier run made gets none there, and nor does a manufacturer part this lot's earlier round already gave the same file, even if someone has since deleted it. An existing Part itself gets one only as a gaps fill.

## The re-read

Before each upload the executor reads the manufacturer part, then lists its attachments, by the rule preparation and `datasheet_fill` use (`datasheetFinding`). A datasheet this run didn't add is a `datasheet_present` conflict, which sends nothing.

The manufacturer part is read first because its attachments can't show that it is gone. InvenTree filters them by a plain number, so a deleted one's list answers 200. The list is then empty, or still holds its files if a deleted Part took it, since a cascade leaves them. An upload to a deleted record is stored too. Someone who deletes it between the read and the upload therefore leaves a file on nothing, and the run confirms that file as sent.

## Settling

Uploads follow [the rules every effect does](effects.md#a-refused-write-and-a-create-with-no-retained-record):

- **A 400 doesn't settle one.** InvenTree saves an attachment and its file, then may save it again, so a refusal can leave both. It stays unknown, as a lost reply does.
- **An unknown one takes the operator's answer**: the attachment's ID, "nothing was made", or keeping one that differs. The named attachment is compared with this step's file, comment and manufacturer part. Its own read needs no list, so an answer still settles it once the manufacturer part is gone.
- **A file is ruled out** (`not_sent_because`) when its manufacturer part, or the pages it goes beside, was never made or was kept as found. One of those deleted since marks it `target_deleted`. A lost manufacturer part the operator names gets its files.
- **A confirmed file says when it may be on nothing** (`parent_deleted`): once any step proves its manufacturer part deleted, or the Part that takes the manufacturer part with it.

InvenTree returns the comment and file name as sent, and both are compared exactly. Its storage adds a suffix only when that record has a file of the same name. Each name here holds its step's key, which repeats only when one batch sends the same file to the same manufacturer part again.
