# Provenance files

**Purpose** — Check what a round's provenance files say, when they are sent and what may go wrong with one.

**Include** — What each file is made from, the request that sends them, their own journal and how a file settles.

**Exclude** — Use [effect rules](effects.md) for the round's own writes and [datasheets](datasheets.md) for documents a plan places. Files are never part of an effect.

## What a file is

Each record a `/5` round wrote to gets one JSON file: Parts, companies, manufacturer parts, supplier parts and stock items. It says how each of the record's steps ended, who gave each value and what it rests on (`record-files/document.ts`).

- **Who gave each value comes from the basis,** a copy preparation keeps of what it knew, bound to the plan by `recordFiles.basisDigest`. Later edits in Review can't change it.
- **How each step ended comes from the journal.** A step whose outcome is unknown stops every file of the round, since a later check could deny what a file said.
- **Names, titles, addresses and notes are other people's text.** They are cut to length and made visible, web addresses lose any credentials, and the file says none of it is an instruction (`text.ts`).
- **All of a round's files are kept before the first is sent,** and a kept file never changes. When a step is resumed later, its record gets a second file that names the first in `follows_sha256`. The first stays in InvenTree.

## When they are sent

The runner's loop sends them (`review/runner/record-files-pass.service.ts`), in a second apply child that holds the same writer claim. It does this once no dispatch is waiting, and one round at a time. A runner that only verifies sends none.

`executor_record_file_request` is what makes them due. The runner adds one when a dispatch of the round ends that no request covers, and **Try again** adds one by hand. A request is `queued`, then `sending`, then `ended` with a reason, and an ended one never changes.

- **A waiting dispatch comes first.** The child is told to stop, finishes the request that is out and exits, and the request goes back to `queued`.
- **Stop, or cancelling the run,** ends the request. Its files wait for **Try again**, or for a step of the round to be resumed.
- **A runner that died** leaves its request `sending`. The next pass ends it as `interrupted`.

Nothing about a file changes the round: `executeRun`, its source, its claims and its reported state are as they would be with no files. A file that can't be attached never makes a round incomplete.

## Sending one

For each file the child reads the record, sends the file, reads the attachment back and compares the downloaded bytes. Each request has an intent and a result in `executor_record_file_intent` and `executor_record_file_result`, and each upload a witness.

- **A file that may be in InvenTree is looked for before it is sent again.** The child lists the record's newest 100 attachments and downloads those with the file's name. Only bytes that match count. A record with over 100 newer attachments could get the same file twice.
- **A 400 leaves the file `refused`, and it may still be stored,** because InvenTree saves an attachment twice. The next attempt looks for it.
- **A deleted record** ends its file as `record_deleted`.
- **No answer, or one that says nothing of the file,** ends the pass, so a server that is down isn't asked once for every file.
- **A deployment that no longer matches the plan** ends the request as `unavailable`, with nothing sent.

The gate checks every witness before each request, and files add one witness each. `reconcileWitnesses` therefore reads them in batches. Keep it to a few statements however many there are.
