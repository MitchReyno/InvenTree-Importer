# Local write qualification

**Purpose** — Prove, on the local development InvenTree, what the app's `/5` writes rely on, and record it.

**Include** — What the run needs, what it does to the local stack, what each result means and where it goes.

**Exclude** — What is qualified is in the [execution module](../../execution/ARCHITECTURE.md#qualification-on-a-real-server). Starting the stack is in the [development guide](../../../../docs/development.md).

`pnpm dev:qualify` drives the `pnpm dev` that is running through its own API, then reads InvenTree directly and compares.

## Running it

The local InvenTree must already be on 1.7.8 or a later 1.7, and seeded. **Auto Complete Purchase Orders** must be off in its settings, as seeding leaves it. This neither makes nor resets a stack. The app must be writing to it, with mock agents:

```sh
INTAKE_USE_LOCAL_INVENTREE=true INTAKE_INVENTREE_READ_ONLY=false \
  INTAKE_USE_MOCK_AI_AGENTS=true INTAKE_ACCESS_MODE=development-key pnpm dev
pnpm dev:qualify | tee qualification.txt   # in a second terminal
```

The second command looks for the local stack's app by itself. If you set `INTAKE_APP_STATE` or `INTAKE_DEV_STATE` for the first, set it for both.

The app must be in development-key mode. The program can't sign in, so it stops with `qualification_needs_development_key` in sign-in mode.

It refuses anything but the local development stack, before it sends anything:

- the app's private state must name the local stack, with a runner writing to it as `inventree-effects/2`;
- the running app must say its approvals write to the local InvenTree;
- its own requests to InvenTree can go only to the stack's fixed address, and follow no redirect.

It exits 0 only when every check was made and passed. Tokens and passwords never reach the output. Attach the output to the pull request, and don't commit it.

## What it does to the stack

- It adds batches to the app, and to InvenTree companies, Parts, manufacturer and supplier parts, stock, a category and files. The records are named or numbered with a code of that run. Stock, files and one supplier part with a placeholder number aren't, but each is on one of those records, or on their stock or supplier parts. It also adds six purchase orders, whose supplier reference starts with `Q-` and that code. Five of them carry the app's own tag. Nothing removes any of this but what the next lines name.
- It makes an InvenTree user and group to try missing permissions, then deletes both. A line says so if either may be left. If the program is killed then, delete the user and the group named `qualification-` and the run's code.
- It deletes one manufacturer part and one supplier part it made.
- It stops the stack's proxy container for the unsupported version, and listens on its port meanwhile. It starts the container again even when the check fails. If the program itself is killed then, run the `docker start` command it printed.
- It does the same for the lost replies, and starts a second proxy container to reach InvenTree meanwhile. It removes that one afterwards. If someone else makes an order on the stack then, they can lose a reply too. If the program is killed then, run the `docker start` and `docker stop` commands it printed.
- It turns on InvenTree's **Auto Complete Purchase Orders** for one check, then puts it back as it was. An order someone else finishes receiving then completes too. A line says so if it may still be on. If the program is killed then, the line it printed says how it was.
- It kills the runner's apply child once, while it sends provenance files.

## What it checks

- **Files on each kind of record.** A JSON file on a Part, company, manufacturer part, supplier part and stock item comes first in its list, before one sent earlier, and downloads with the bytes sent, as the writer and as the reader.
- **A file name that is taken.** The second file on a manufacturer part keeps its whole name and gets a suffix. A new stack has short IDs, so a longer file name makes the path as long as a seven-digit ID would.
- **Records the writer may not view.** The list is empty with a 200 while the record's own read is a 403. Each is first shown with the permission, so an answer that is empty for another reason fails.
- **Deleted company parts.** Their read is the 404 the apply child takes for a deletion.
- **A drafted template** is blocked with `template_needs_staff`, and none is made.
- **A new Part, then a change to it.** Every `/5` kind the writer may send is confirmed and read back, stock notes and provenance files included.
- **An unsupported version.** An approved run waits, says why and sends nothing, then starts by itself once the server is right again.
- **A crash while files are sent.** **Try again** completes them, and each record ends with one file. If the files were all sent before the crash, the check says it wasn't made. Run it again.
- **Two rounds of one purchase order.** The first makes, places and receives, and leaves the order open. The second adds to the same order and completes it. The order gets its note, one provenance file from each round, and one zip of the batch's photos, which the second round doesn't send again. InvenTree also takes a zip of its upload limit, and the time that took is noted.
- **Lots with no supplier part number.** **Ask** stops the round, **link** adds stock that names the order without a line, and **placeholder** adds a supplier part and a line. These link their stock and don't place the order, and the other orders receive it.
- **An order InvenTree completes by itself.** The app warns first, and the round is complete.
- **A purchase order whose replies are lost.** InvenTree gets each write and answers, and the app loses the first answer. The app finds the order, line, receipt and statuses by itself. It asks which note was made, and the program names it and resumes the rest. Nothing is there twice.

An edit by Match or the media worker that lands between a read and a send is refused, and the program reads and sends again. It does the same when it names a record. It never does so for an approval, or to start or resume a run, so an edit just then fails the section. Run it again.

A failed check is a finding, not a fault in the run. Say what InvenTree did in the change's notes, and fix the app or its recordings before calling that behaviour qualified.

## Not covered

- A permission missing from the writer's role (`WRITE_ROLES`). The local writer holds every ruleset but `admin`, so nothing here would be refused for one.
- A new location or supplier company, a company with a logo, a new Part's description and filling an existing Part's gaps, which the earlier effects versions also write.
- A stock item's condition.
- Creating a parameter template, which needs a staff writer.
- A lost reply to anything but a purchase order's writes, and the recoveries an operator can choose besides naming a record and resuming. The mock covers those.
- A price on an order's line, an order in more than one currency, or a supplier part sold in packs.
- Cutting a datasheet to pages, and fetching one from the web.
- A server other than the local stack.
