# Provenance files and the import archive

**Purpose** — Check what a round's files say and hold, when they are sent and what may go wrong with one.

**Include** — What each file is made from, the request that sends them, their own journal and how a file settles.

**Exclude** — Use [effect rules](effects.md) for the round's own writes and [datasheets](datasheets.md) for documents a plan places. Files are never part of an effect.

## What a file is

Each record a round wrote to gets one JSON file: Parts, companies, manufacturer parts, supplier parts, stock items and purchase orders. It says how each of the record's steps ended, who gave each value and what it rests on (`record-files/document.ts`).

- **Who gave each value comes from the basis,** a copy preparation keeps of what it knew, bound to the plan by `recordFiles.basisDigest`. Later edits in Review can't change it.
- **`review/record-basis-givers.ts` names the giver of each value a step sends.** Add an entry for a new kind or value. Its test builds real Records, so a name Records doesn't use fails.
- **Ready to add tells the operator what a file holds.** Give a new field its fact in `tests/support/record-file-facts.ts`, or the document's test fails. That test sees only the fields its fixtures have, so give a new optional one to its "every fact" case too. A new fact goes in `contracts/src/provenance-file-facts.ts` and in the page's words.
- **It says no more than is stored.** `agrees_with` lists proposals with the same value, and is absent when Records compares none. A location, photo, document or new company says the operator gave it, not which stage suggested it. `left_out` means the basis was too large to say.
- **How each step ended comes from the journal.** A step whose outcome is unknown stops every file of the round, since a later check could deny what a file said.
- **Names, titles, addresses and notes are other people's text.** They are cut to length and made visible, web addresses lose their user, their fragment and any query that may hold a credential (one in the path is kept), and the file says none of it is an instruction (`text.ts`).
- **A stock item's notes are told by its `stock_note` step,** as the title and the text the lot had. InvenTree holds that text as HTML. The create lists every other detail and no notes, since InvenTree 1.7 drops them there.
- **An order's file tells of its lines,** note, issue and completion, since InvenTree takes no attachment on a line. Each round that wrote to the order gives it a file. A step InvenTree already had done is `already_done`, with no `sent_at`.
- **`created_with` names the new categories, templates, links and locations a record uses,** since InvenTree takes no attachment on them. One an earlier round made has its `run_id`: that round may have made the category and then failed to make the Part.
- **A lot prepared again is told of by the round that made it.** Each round's files come from its own plan and journal, so a step an earlier round never made is in that round's files only beside something else it wrote to the same record.
- **All of a round's files are kept before the first is sent,** and a kept file never changes. When a step is resumed later, its record gets a second file that names the first in `follows_sha256`. The first stays in InvenTree.

## The import archive

A round that writes to a purchase order can also give it one zip of the batch's evidence. It is a file of the same round, sent by the same request, with the purpose `archive` in `executor_record_file`. A record's latest file and what is due are found for each purpose.

- **Its list comes from preparation** (`evidence-archive.ts`), kept in `manual_preparation_archive` and bound to the plan by `recordFiles.archiveDigest`. It holds each photo and document as it was uploaded or fetched, and no crops. The largest are left out until the zip fits InvenTree's upload limit, and `Files left out.txt` in the zip names them.
- **One list always gives the same bytes** (`stored-zip.ts`), so they aren't kept. They are built once for each pass and checked against the row's digest. A test pins a zip's digest. Anything that changes the bytes needs a new `EVIDENCE_ARCHIVE_VERSION`.
- **It is looked for before every send,** the first included. It is named by its own bytes, so one an earlier round sent and lost the reply to is found.
- **It isn't sent when any archive confirmed on the order has the same list,** whichever round sent that one. `orderArchive` in `due-files.service.ts` is the one place that asks. The sender and every round's page use it, also for a round whose own archive was refused or lost, so no two rounds can say different things of one order. The check uses the journal alone, so an archive someone deletes in InvenTree isn't sent again until the batch's evidence changes.
- **It holds what was approved.** Approval refuses when a file it holds or leaves out was removed since preparing. One removed after approval is still sent, as every approved file is.
- **A stored file, or a whole media store, that can't be read** holds up only the archive. The store is opened only to build one. The log says `evidence_archive_not_built`, the request ends as `failed`, and **Try again** builds it again.
- **It says nothing of the round's steps,** so a step resumed later gives its order a second provenance file and no second archive.

## When they are sent

The runner's loop sends a round's files (`review/runner/record-files-pass.service.ts`), in a second apply child that holds the same writer claim. It does this once no dispatch is waiting, and one round at a time. A runner that only verifies sends none.

`executor_record_file_request` is what makes them due. The runner adds one when a dispatch of the round ends that no request covers, and **Try again** adds one by hand. A request is `queued`, then `sending`, then `ended` with a reason, and an ended one never changes.

- **A waiting dispatch comes first.** The child is told to stop, finishes the request that is out and exits, and the request goes back to `queued`.
- **An archived batch keeps Try again.** Attaching files reviews and approves nothing.
- **Stop, or cancelling the run,** ends the request, and covers the round's dispatches up to the latest one. Stopped files wait for **Try again**, or for a step of the round to be resumed afterwards. A cancelled round's wait for **Try again** alone, and the run's read offers it at once (`review/record-files-read.service.ts`): a cancelled round with no request since its latest dispatch reads as `ended`, `cancelled`, before the runner has said so.
- **Try again before a stopped request has ended** takes the stop back and makes the request the operator's. The runner ends its own request for a cancelled round, so without an actor it would end this one too.
- **The runner makes a dispatch's writer check first** (`requireDesignatedWriter`): the server runs a supported version, and the token is still the designated writer's. While it doesn't pass, nothing is sent and the request stays `queued` with the reason in `wait_code`, which the run returns as `record_files.waiting_on`. The runner tries again after two seconds, doubling to a minute, or at once when a dispatch passes the check. Only the round whose files are next has the reason.
- **A dead runner's host claim** keeps them queued too, until the operator clears it. Only the log says so.
- **A lost database** changes nothing, and is tried again in the same way. It can't be recorded there.
- **A runner that died** leaves its request `sending`. The next runner ends it as `interrupted`, once that runner's child can send nothing more.
- **Each change to a request moves the run's revision.** An answer or Resume opened just as the runner takes up or ends one can be refused with 412, and works when pressed again on the page as it is then.

Nothing about a file changes the round: `executeRun`, its source, its claims and its reported state are as they would be with no files. A file that can't be attached never makes a round incomplete.

## Sending one

For each file the child reads the record, sends the file, reads the attachment back and compares the downloaded bytes. Each request has an intent and a result in `executor_record_file_intent` and `executor_record_file_result`, and each upload a witness.

- **The record is read first, and anything but a 200 ends the pass or the file.** Keep that order: InvenTree 1.7.8 answers an empty attachment list, not a 403, for a record type the writer may not view.
- **A file that may be in InvenTree is looked for before it is sent again.** The child lists the record's newest 100 attachments and downloads those with the file's name. Only bytes that match count. A record with over 100 newer attachments could get the same file twice.
- **A download that answers 404, or an attachment at another server's address,** says nothing about the file, since the media server may be answering 404 for every one. Before a send, the pass ends and nothing is sent. After one, the pass goes on to the next file. An attachment whose stored file is really gone stays `not_known` until someone deletes it in InvenTree.
- **A 400 leaves the file `refused`, and it may still be stored,** because InvenTree saves an attachment twice. The next attempt looks for it.
- **A deleted record** ends its file as `record_deleted`.
- **No answer, or one that says nothing of the file,** ends the pass, so a server that is down isn't asked once for every file. Files are tried in the order they were last tried, those never tried first, so one that always fails is behind the others the next time.
- **A deployment that no longer matches the plan** ends the request as `unavailable`, with nothing sent. When the app itself uses another deployment, the read says `unavailable` first, whatever request is open, since only the runner of the deployment that left it takes it up.

The gate checks every witness before each request, and files add one witness each. `reconcileWitnesses` therefore reads them in batches. Keep it to a few statements however many there are.
