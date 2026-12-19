# File imports

**Purpose** — Prepare and check local stock files before changing inventory.

**Include** — Input identity, examples, validation, optional media, provenance and archive behaviour for the ordinary CLI.

**Exclude** — Use [supplier commands](commands.md) for order downloads and [durable execution](../docs/import-run.md) for reviewed resumable writes.

Run from the repository root after [setting up credentials](README.md#credentials). Confirm the target and authority before making changes. Commands can contact external services and write local files even during planning. Inspect each command’s `--help` first.

## Usage

Use `--validate` offline. The dry run reads the target. Review every proposed change before `--write`. After interruption, reconcile uncertain effects against the target before repeating a command.

### import-stock

Everything DigiKey cannot tell us about: parts from Rockby, Tayda, Jaycar and eBay sellers, parts out of a drawer with no paperwork, and parts transcribed from a photographed receipt or a hand-written list.

```bash
# check the file against the config - no API calls, nothing written
uv run --project backend invimport import-stock .local_imports/drawer-a/drawer-a.json --validate

# dry run: ask the server what would happen
uv run --project backend invimport import-stock .local_imports/drawer-a/drawer-a.json

# create the records
uv run --project backend invimport import-stock .local_imports/drawer-a/drawer-a.json --write
```

Each import lives in **its own folder** under `.local_imports/` (gitignored), named for the import and holding the file and everything it was made from:

```
.local_imports/
    macservice-2026-10-12/
        macservice-2026-10-12.json          the import file
        macservice-2026-10-12.sources.json  which photo each line was read from
        photos/                             crops; originals under photos/source/
        snapshots/                          source pages (source-snapshots skill)
        datasheets/                         PDFs the lines attach
.temp/                                      scratch: previews, montages, scripts
```

Paths in the file are relative to its folder. Anything that is not part of an import's record - working crops, review montages, throwaway scripts, intermediate output - goes in `.temp/` at the repo root, also gitignored, so it never ends up in an import's archive (below).

| Flag                  | Effect                                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--write`             | Create the records (default is a dry run)                                                                                                                                                        |
| `--validate`          | Check only, reporting as JSON with `did_you_mean` hints                                                                                                                                          |
| `--schema`            | Print the input format as JSON Schema                                                                                                                                                            |
| `--vocabulary`        | Print the category and parameter names this config defines                                                                                                                                       |
| `--location PATH`     | Where stock with no location of its own goes                                                                                                                                                     |
| `--on-partial MODE`   | `ask` (default), `new` or `skip` for a partial spec                                                                                                                                              |
| `--min-confidence N`  | Hold any line the file rates below this, 0-1                                                                                                                                                     |
| `--no-orders`         | Import the stock without creating purchase orders                                                                                                                                                |
| `--mirror-datasheets` | Download each datasheet URL and attach a copy to the part; also on when `INVIMPORT_MIRROR_DATASHEETS` is set (e.g. in `.env`)                                                                    |
| `--no-archive`        | Do not zip the import's folder onto its orders or suppliers                                                                                                                                      |
| `--no-provenance`     | Do not record provenance JSON on the records or in the folder                                                                                                                                    |
| `--plan FILE`         | Also write each line's relation to the server as JSON (new or existing part, location, stock already there), with existing parts' images in `FILE`'s folder - read by the interpretation montage |
| `--yes`               | Do not prompt; report anything ambiguous instead                                                                                                                                                 |

#### The file

JSON is canonical; YAML and CSV read into the same shape. Everything except `id`, `quantity` and `category` is optional, and that is the point — **half of real stock has no manufacturer part number**, a third has no order, and an eighth has no supplier at all.

```json
{
  "version": 1,
  "source": {"kind": "handwritten", "reference": "drawer-notes.jpg"},
  "defaults": {"supplier": "Rockby Electronics", "currency": "AUD",
               "location": "Workshop/Drawer A"},
  "lines": [
    {"id": "l01", "quantity": 40, "sku": "R-4K7",
     "category": "Resistors/Through Hole Resistors",
     "parameters": {"Resistance": "4k7", "Tolerance": "1%",
                    "Power Rating": "0.25 W", "Composition": "Metal Film",
                    "Package": "Axial", "Mounting": "Through Hole"}},

    {"id": "l02", "quantity": 300, "category": "Diodes/Signal Diodes",
     "type": "1N4007", "condition": "unopened", "approximate": true,
     "supplier": "salash (eBay)", "sku": "1N4007", "tags": ["NOS", "new old stock"],
     "packaging": "Ammo pack, sealed", "notes": "original packaging"}
  ]
}
```

`defaults` are merged into every line and a line always wins. `order` merges key by key, so a file-wide date with a per-line reference works.

CSV is the same shape flattened, with dotted columns for the nested parts:

```csv
id,quantity,category,type,supplier,sku,order.reference,param.Package
l02,300,Diodes/Signal Diodes,1N4007,Rockby Electronics,1N4007,R-99213,DO-41
```

A `spec` category needs *all* of its key parameters on one row, which makes for a wide CSV; a `type` category like this one needs only the designator.

##### Version 2: each part described once

Version 1 repeats a part's category, parameters, datasheet and notes on every line, so six lots of one part carry six copies.
Version 2 (JSON or YAML) lifts them out: `parts` describe each part once, `manufacturer_parts` give each maker's number for it, and a line holds only the stock and names the `manufacturer_part` its lot is marked with (or the `part`, when no maker's number is printed).
Lines naming the same part are one part; no `part_of` is needed. A part may carry a `name` - the part number alone, such as `CD4073BF`, never a description; without one it is named by its category's template where that builds a name from parameters, else by its bare type or MPN, which the validator warns about.
A name only names a part the import creates. When it differs from the printed type or MPN (a commercial number for a lot marked with a drawing number), the printed number is kept in the part's keywords so later lots still find it.

```json
{
  "version": 2,
  "source": {"kind": "photo", "reference": "bench-lots.jpg"},
  "defaults": {"supplier": "MacService Group", "currency": "AUD",
               "tags": ["NOS", "new old stock"]},
  "parts": [
    {"id": "1n4007", "category": "Diodes/Signal Diodes", "type": "1N4007",
     "name": "1N4007",
     "notes": {"summary": ["1 A, 1000 V general-purpose rectifier"]}}],
  "manufacturer_parts": [
    {"id": "1n4007/mot", "part": "1n4007", "manufacturer": "Motorola",
     "mpn": "1N4007", "notes": {"identification": ["Motorola logo on the body"]}}],
  "lines": [
    {"id": "l01", "manufacturer_part": "1n4007/mot", "quantity": 100,
     "sku": "1N4007", "packaging": "Ammo pack, sealed",
     "notes": {"stock": ["One ammo pack, count from the label"],
               "markings": ["1N4007", "8427"]}},
    {"id": "l02", "part": "1n4007", "quantity": 12, "sku": "1N4007",
     "packaging": "Bag, opened"}]
}
```

Notes go on the record they are true of, as named sections the importer renders as Markdown: a part's (`summary`, `specifications`, `cross_references`, `cautions`, `references`) are about the part whoever made it; a manufacturer part's (`summary`, `identification`, `references`) about that maker's number; a line's (`stock`, `markings`, `other`) about that quantity only, with `markings` copied verbatim into a code block.
Each section is a list of short facts or a Markdown string. Part and manufacturer part notes are written only to a record with none, so a re-run fills in notes for parts imported before the file had any, and never overwrites notes already there.
Every stock item gets a Source section (seller, import file) from the importer itself.

A line may also carry `link` (a product or listing page), `datasheet` (a PDF URL, or a PDF next to the file) and `image` (a photo URL, or a path next to the file).
They land on the part the same way DigiKey's do: the datasheet on the Part and ManufacturerPart, the product page on the SupplierPart, the first photo as the part image when it has none.
A missing or unreadable image is skipped, not a reason to stop.

`stock_images` (URLs or paths) are photos of that quantity rather than of the part - the packet a batch came in, its label - attached to the stock item the line creates, so two batches of one part can each carry their own.
A re-run attaches any added since to the existing item, skipping names it already has.

A `location` path that does not exist yet is created, parents included, on `--write`; the dry run marks the line `(new location)` first. Giving several lines the same new path files them together - one bag for several batches of one part - and creates it once.

`attachments` lists files kept on the part - typically snapshots of the pages the part was identified from (see [Source snapshots](#source-snapshots)).
Each is a path relative to the stock file, or `{"file": ..., "comment": ...}`; a bare path is commented `imported from <file>`.
They are attached when the line is imported, and to an already-imported line's part on a re-run, skipping names the part already has.

#### Datasheets kept on the server

A datasheet URL is stored as a link, and links die - vintage datasheets especially live on mirrors and scanned data books that come and go. So a datasheet can also be a file *attached* to the Part and its ManufacturerPart, with the comment `Datasheet`:

```json
{"datasheet": "datasheets/82S137.pdf"}
{"datasheet": "https://bitsavers.org/.../1981_Fairchild_MOS_Memory_Data_Book.pdf",
 "datasheet_pages": "140-142"}
```

- A **local path** (relative to the stock file) is always attached.
- A **URL** is linked as before, and with `--mirror-datasheets` also downloaded and attached. The download has to be a real PDF: a viewer page, a login wall or a search result is reported and skipped rather than attached as "the datasheet".
- **`datasheet_pages`** (1-based, `140-142` or `3, 5-6`) cuts those pages out as the datasheet - one device's three pages rather than a 190-page data book - and attaches the whole document beside it, commented `Datasheet (full document)`, since the pages around a device (the family's timing diagrams, package outlines, ordering codes) are often needed too.
  If the pages cannot be cut out, the whole document is attached as the datasheet and the dry run says why.

The dry run resolves every datasheet - downloading when mirroring - so a missing file or a non-PDF link is reported before anything is written.
Downloads are cached under `.cache/datasheets/`. Re-running a file attaches a datasheet added since to lines already imported, and a file the part already holds by that name is not uploaded twice.
InvenTree serves attachments only to logged-in users, so these are for people using the server, not for linking from elsewhere.

For parts imported before any of this, see [`datasheets`](#datasheets).

#### Company logos

A file may give a logo for the manufacturers and suppliers its lines name, in a top-level `companies` section keyed by the name the lines use:

```json
"companies": {"Signetics": {"image": "logos/signetics.png"}}
```

`image` is a URL or a path relative to the stock file. It is for companies the import creates: logos are uploaded after the lines, and a company already on the server is left alone - with a logo or without (give those one with [`company-logos`](#company-logos)). A company no line names is refused, and a local file that is not there is a validation warning. The report lists each logo as `would set` or `set`, `on the server - left alone`, `not on the server` (a company whose lines were skipped, so it was never created) or `failed`.

Run `uv run --project backend invimport import-stock --schema` for the full field reference.

#### Repeating an import

The importer checks the barcode `invimport:<file id>:<line id>` to recognise stock already present. The file ID uses `source.reference` when supplied and otherwise a hash of the contents.
**Keep both IDs stable.** Renumbering lines or changing a hash-based file ID can create duplicate stock. After an interruption, verify the stock item and its barcode on the target before retrying. A missing barcode alone cannot establish that no write occurred.

#### The import archive

`.local_imports/` is the only record of what was imported and why, and it is on one disk. So `--write` zips the import's folder - the file, its `.sources.json`, photos, snapshots, datasheets, everything in it except hidden files - and attaches the zip in InvenTree:

- to **every purchase order** the import created or used (each gets the whole zip; the file is one record and its sources are not split by order);
- for lines on **no order**, to their **supplier** company instead;
- a line with **neither** gets nothing, and the report lists it - no order or supplier is invented to hold a file.

The zip is named `import-<folder>-<digest>.zip`, the digest taken from the folder's contents (paths and bytes), and unpacks to `<folder>/...` - the layout it came from.
A record already carrying that zip is left alone, so a re-run attaches nothing twice. If the folder has changed since, the digest changes and the new zip is attached **beside** the old one; earlier versions are never replaced or deleted, since each is what was on file when that run wrote.
A re-run of stock imported before archiving existed attaches the zip to the order its stock is on.

The dry run reports the zip's name, size and where it would go, and writes nothing. A file not in its own folder (named for the file or its `source.reference`) is not archived - zipping its neighbours would attach other imports' evidence - and the report says to move it.

#### Provenance

Every fact an import writes came from somewhere - a datasheet page, a photo of a tube label, a distributor's listing, an NSN record, something said in chat.
A file can say where, per entry, with a `provenance` list. Each row is **one source**, and lists every fact it supports, so a datasheet behind ten parameters is one row:

```json
"provenance": [
  {"id": "ds", "kind": "datasheet", "file": "datasheets/82s137.pdf",
   "pages": "3-4", "facts": ["parameters.Organization", "parameters.Access Time",
                             {"field": "description", "note": "page 1 summary"}]},
  {"kind": "photo", "file": "photos/source/12-tube.png", "where": "tube label",
   "quote": "N82S137F 8231", "facts": ["mpn", "batch"]},
  {"kind": "inference", "because": "8231 is the date code: 1982, week 31",
   "derived_from": ["ds"], "facts": [{"claim": "made in 1982"}]}
]
```

- `kind` is one of `photo`, `datasheet`, `databook`, `web`, `record` (NSN, CAGE, an existing InvenTree record), `document` (invoice, packing slip), `standard` (MIL/JEDEC specs, decoding rules), `message` (chat, email, a hand-written list), `measurement`, `inference` (needs `because`; may name the rows it rests on in `derived_from`) or `other`.
- A source is named by any of `file`, `url`, `snapshot`, `quote`, `title`; `pages`, `where`, `by`, `date`, `retrieved` and `note` say more.
- A fact is a field of the entry the row is on - `mpn`, `parameters.Resistance`, `order.reference`, `notes.summary` - or `{"claim": "..."}` for one that is not a field.
  The reader refuses a field the entry does not have (a misspelt parameter is caught), and `--validate` warns about a cited field that is not set, or a local file that is missing.
- Rows go on a version 2 part, manufacturer part or line, on a version 1 line, on a `companies` entry, or at the top level for sources that speak for every line (the invoice).

On `--write`, invimport records what the run did - every record created, parameter added or changed, file attached, image set, notes written - and joins it with the rows:

- **Each record the run created or changed** gets a JSON attachment, `provenance-<import>-<model>-<pk>-<digest>.json`, commented `Import provenance`: the import and archive it came from, the lines that touched it, every change with its time (and each file's sha256), the values the file gave it, the source rows with only the facts about *this* record (each with the value it supports), the photos each line was read from, and the records it is related to.
  A fact goes to the record that owns its field: parameters to the part, `mpn` to the manufacturer part, `sku` to the supplier part, `order.reference` to the purchase order, `batch` to the stock item, the price to the stock item and the order; `manufacturer` and `supplier` go to that company as well.
- **The import** keeps `<import>.provenance.json` in its folder: every source row in the file, the photo map, and one entry per run that wrote something - its lines, records and every event. It is written before the folder is zipped, so the archive carries it.

A re-run that changes nothing records nothing, and leaves the archive as it was. A dry run records nothing; `--no-provenance` turns it off.

#### What it will not guess

Two situations stop and ask, with the usual interactive prompt:

- **An unknown category.** Existing near-matches are offered first, because writing `Resistors/SMD` when `Resistors/Surface Mount Resistors` exists is the common failure. Creating one writes to both `categories.yaml` and the server, or neither.
- **A partial specification.** A `spec` category identifies its parts by their key parameters, so a line giving only some of them can neither be matched — a subset match may be a different part — nor safely created, which may duplicate one already there.
  The parts that agree with what *was* given are offered instead.

Both refuse rather than guess because **InvenTree has no part merge**: undoing either mistake means moving stock and deleting a part by hand.

Without a terminal, or with `--yes`, these are reported as `needs review` and the line is left alone. Nothing is created unattended.

#### Identity, and what is optional

A line finds its part by, in order: an explicit `ipn`, an `mpn`, a `type` designator (only where the category says `identity: type`), then the key parameters of a `spec` category.

`type` is for designators that identify a part regardless of who made it — `1N4007`, `2N3904`, `XR-2206`. A 1N4007 from Diotec and one from an unmarked bag are the same part; the maker is a property of the stock.

Where the manufacturer is unknown, **no ManufacturerPart is created** — there is no placeholder company. When you later learn who made it, adding a manufacturer part to the existing part costs nothing: the IPN, the parameters and the stock all stay put.

#### Conditions

`condition` may be `ok`, `unopened`, `attention`, `damaged` or `quarantined`. `unopened` maps to InvenTree's `ATTENTION` status, which **is** in its available-stock codes — so a sealed packet still counts toward what you have, carrying a flag that says "not verified" rather than "unusable".
Pair it with `"approximate": true` when you are trusting a number printed on the bag.

#### Order details, and the invoice scan

A line's `order` object records the purchase it arrived on. Lines sharing a supplier and a `reference` share one purchase order, and a reference already on the server is reused, so re-importing never books a second one.

```json
"order": {
  "reference": "INV-88213",
  "date": "2026-03-14",
  "target_date": "2026-03-28",
  "description": "March restock",
  "link": "https://rockby.example/invoice/88213",
  "notes": "paid on collection",
  "tags": ["surplus"],
  "invoice": "scans/inv-88213.pdf"
}
```

`reference` is the seller's own number and is the only required one — without it **no order is created at all**, which is deliberate: 29% of real rows never had one, and inventing a reference records a purchase that did not happen that way.
The commercial detail stays on the line itself (`supplier`, `sku`, `unit_price`, `currency`), because it describes what *this line* cost, not the order as a whole.

`date` is stored as the order's **`start_date`**, not its creation date. InvenTree's `creation_date` is read-only — it records when the row was written, which for an import is always today — so a purchase date sent there is silently discarded.
`start_date` is writable and is the nearest thing the model has to "ordered on".

`invoice` attaches a scan to the purchase order: a path relative to the stock file, or an absolute one. It uploads **once per order** however many lines share it, and an order already carrying a file of that name is left alone, so re-running an import does not stack up copies.
A scan that is not there warns and the import continues — losing the stock over a missing PDF is the worse outcome.

The order's `reference` in InvenTree is not yours to choose: the server validates it against the instance's `PURCHASEORDER_REFERENCE_PATTERN`, so the importer asks for the next one in the sequence and stores your number as `supplier_reference`.

#### Tags, the batch code and packaging

`tags` is a list of free-text labels, and `batch` is the lot the quantity came out of. Both are written to the **stock item**, not the part, and that is the whole point of them: the same component can arrive as new old stock from a surplus dealer in one delivery and as current production in the next.
A part attribute would be claimed by every quantity you ever hold; a stock attribute can differ per lot, which is what provenance actually does.

So **new old stock is tags plus a batch code**, not a part flag:

```json
{"id": "ic-03", "quantity": 5, "category": "Integrated Circuits/Memory",
 "mpn": "X2864AP", "condition": "unopened",
 "tags": ["NOS", "new old stock"], "batch": "8231",
 "packaging": "Tube, sealed", "notes": "bought as surplus"}
```

The date code in `batch` is the evidence — `8231` says week 31 of 1982 far more usefully than any boolean, and it is what you will want if a chip later turns out to be counterfeit or remarked.

`packaging` is what the quantity is held in — `Cut Tape`, `Tape & Reel`, `Tube`, `Tray`, `Bag`, `Loose` — and is also written to the stock item, up to InvenTree's 50 characters.
For new old stock it is **required** and must give both the kind of packaging and its seal state: `Tube, sealed`, `Anti-static bag, opened`, `Tray, resealed`.
The recognised states are `sealed`, `unsealed`, `resealed`, `opened`/`open`, `partially opened` and `damaged`. A sealed factory tube is evidence about the parts inside that an opened bag cannot offer, so validation refuses an NOS line that leaves either half out.

A NATO Stock Number is recorded as a tag, `nsn:5961-00-123-4567`, when the label or invoice shows one. Any spacing is accepted (`NSN: 5961 00 123 4567`, `nsn:5961001234567`) and normalised to the hyphenated form so one number is always one searchable tag; anything that is not 13 digits is refused.

Packaging belongs in `packaging`, not in `tags`: a file should not carry a `sealed tube`, `tube` or `sealed` tag beside `"packaging": "Tube, sealed"`. The importer writes tags exactly as given, so keeping them apart is up to whoever writes the file.

All three may be set in `defaults` for the whole file, which is the normal case for a single delivery. `tags` **merge** rather than replace, so a file-wide `NOS` and a per-line `surplus` both survive; duplicates are dropped case-insensitively, so repeating a file-wide tag on a line is harmless.
In CSV, where there is no way to write a list, `tags` is a comma-separated cell.

What *does* belong on the part is obsolescence — "no longer manufactured" is true of the component for everyone, forever, and is a parameter rather than a tag.

#### Generating one with an LLM

`--vocabulary` emits the category paths, parameter names, units and choices **from this config**, so an agent handed a photo produces values that land in your schema instead of near it.
Paired with `--validate`, whose errors carry `did_you_mean`, an agent can iterate to a clean file without touching InvenTree at all.

A Claude skill wrapping that loop lives in `.claude/skills/inventree-stock-import/`. It delegates part research and image cropping to the `component-researcher` and `component-image-cropper` agents in `.claude/agents/`; `COMPONENT_RESEARCH.md` is a concise reference for research methods, useful sources and recurring traps, updated only when likely to help future sessions.
Part-specific findings and source evidence stay with each import. The subagents use the `source-snapshots` and `component-photo-crops` skills.

### Source snapshots

Snapshots of the pages a part was identified from - an NSN listing, a distributor page - are made by a standalone script in the `source-snapshots` Claude skill, not by `invimport`:

```bash
uv run --project backend python .claude/skills/source-snapshots/scripts/snapshot.py URL -o .local_imports/<import>/snapshots/l03-nsn.html
```

It writes one self-contained HTML file (styles, images and fonts inlined, scripts removed) with a banner recording when and from where it was captured; `--render`, `--from-html` and `--pdf` cover JavaScript-built, bot-protected and print-to-PDF cases.
See `.claude/skills/source-snapshots/SKILL.md`. List the file in a stock line's `attachments`.

### datasheets

Attach a copy of each part's linked datasheet, for parts already on the server.

```bash
# dry run: downloads (to the cache) and reports, uploads nothing
uv run --project backend invimport datasheets

# one category and everything under it
uv run --project backend invimport datasheets --category "Integrated Circuits/Memory"

# apply
uv run --project backend invimport datasheets --write
```

For each part without a `Datasheet` attachment, the links on its manufacturer parts are tried first (they are only ever set from a datasheet), then the part's own link (which may be a product page).
The first that downloads as a PDF is attached to the part and to every manufacturer part carrying the same link. Anything that is not a PDF, or will not download, is listed with the reason.
Parts that already have one, or have no link at all, are counted but only listed with `--all`.

Downloads run eight at a time, and a link several parts share is fetched once. Uploads and the report stay in part order, so the output reads the same whatever `--jobs` is. `import-stock --mirror-datasheets` likewise fetches a file's datasheets together before it works through the lines.

| Flag              | Effect                                                      |
| ----------------- | ----------------------------------------------------------- |
| `--write`         | Upload the attachments (default is a dry run)               |
| `--category PATH` | Only parts in this category and below                       |
| `--all`           | Also list parts that already have one or have no link       |
| `--refresh`       | Download again even when the datasheet is cached            |
| `--jobs N`        | Downloads to run at once (default 8; `1` for one at a time) |

A link ending `#page=N` points a viewer at one page of a larger document; the whole document is mirrored. To add an extract of just the device's pages, give the datasheet with `datasheet_pages` in a stock file and re-run that import with `--mirror-datasheets` - lines already imported still get their datasheet.

### company-logos

List the companies on the server that have no logo, or give them one from a logos file.

```bash
# who has none (and, for an agent, the same as JSON)
uv run --project backend invimport company-logos
uv run --project backend invimport company-logos --json missing.json

# dry run: what the file would set
uv run --project backend invimport company-logos .local_imports/company-logos-2026-10-17/company-logos.json

# apply
uv run --project backend invimport company-logos .local_imports/company-logos-2026-10-17/company-logos.json --write
```

The logos file is a stock file's `companies` section on its own, JSON or YAML, with paths relative to it. Names match as manufacturers and suppliers do everywhere else - normalised - and are never fuzzy-matched.
A company that already has a logo is left alone; nothing is replaced or deleted. Each entry may carry `provenance` rows (see [Provenance](#provenance)); on `--write` they are attached to the company as JSON, with the image's digest and when it was set.

| Flag          | Effect                                                  |
| ------------- | ------------------------------------------------------- |
| `--write`     | Upload the logos (default is a dry run)                 |
| `--json PATH` | Also write the list of companies with no logo as JSON   |
| `--show NAME` | What the server knows about one company, to identify it |

The `company-logo-finder` agent (`.claude/agents/`) does the finding: the company's own logo from its site, Wikimedia Commons or its printed material, a transparent logo put on the colour it is normally shown on, as an opaque square PNG. The rules are in `.claude/skills/company-logos/SKILL.md`.

### Global flags

| Flag              | Effect                                              |
| ----------------- | --------------------------------------------------- |
| `--env-file PATH` | Read credentials from somewhere other than `./.env` |
| `-v`, `--verbose` | Include debug-level log output                      |
