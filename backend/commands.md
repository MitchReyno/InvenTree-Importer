# Importer commands

**Purpose** — Choose a supplier, order or configuration command and anticipate its effects.

**Include** — DigiKey queries, order and catalogue operations, global flags and intentional inventory cleanup.

**Exclude** — See [file imports](stock-import.md) for stock, logos and datasheets and [durable execution](../docs/import-run.md) for resumable plans.

Run from the repository root after [setting up credentials](README.md#credentials). Confirm the target and authority before making changes. Commands can contact external services and write local files even during planning. Inspect each command’s `--help` first.

## Usage

Run any command with `--help` for its full options. The examples use `uv run --project backend invimport`; if you installed the tool (see [Optional: install the CLI as a tool](README.md#optional-install-the-cli-as-a-tool)), leave out the `uv run --project backend`.

### product

Look up one or more DigiKey SKUs.

```bash
uv run --project backend invimport product 296-1234-1-ND
uv run --project backend invimport product 296-1234-1-ND 311-1.00KHRCT-ND --pricing
uv run --project backend invimport product 296-1234-1-ND --json results.json

# read SKUs from stdin, one per line
printf '296-1234-1-ND\n311-1.00KHRCT-ND\n' | uv run --project backend invimport product -
```

| Flag              | Effect                                                  |
| ----------------- | ------------------------------------------------------- |
| `--pricing`       | Also report the unit price at the lowest break quantity |
| `--json PATH`     | Write results as JSON                                   |
| `--raw`           | Dump the raw API payload for each SKU                   |
| `--refresh`       | Ignore the cache and refetch                            |
| `--cache-dir DIR` | Override the cache location                             |
| `--sandbox`       | Use DigiKey's sandbox (returns fabricated data)         |

If a SKU matches no `ProductVariation`, it is reported with a warning and `packaging`/`pack_quantity` left empty rather than guessed at.

### orders

Fetch order history, or one specific sales order.

```bash
uv run --project backend invimport orders                                    # last 30 days
uv run --project backend invimport orders --start-date 2026-01-01 --end-date 2026-06-30
uv run --project backend invimport orders --shared                           # whole account, not just you
uv run --project backend invimport orders --order 87654321                   # one sales order
uv run --project backend invimport orders --json orders.json --refresh
```

| Flag                          | Effect                                                          |
| ----------------------------- | --------------------------------------------------------------- |
| `--start-date` / `--end-date` | `YYYY-MM-DD` window (defaults to the last 30 days)              |
| `--shared`                    | Include all orders on the account, not just your own            |
| `--order ID`                  | Fetch a single sales order; repeatable, skips the history sweep |
| `--refresh`                   | Ignore the cache and refetch                                    |

**Use `--refresh` when the answer has to be current.** Order data is live — statuses, shipments and tracking numbers change after an order is placed, and a cached history page will not show orders placed since it was written.

### import-orders

Fetch orders, choose which ones you want from a checklist, and book each one into InvenTree as a purchase order.

```bash
uv run --project backend invimport import-orders                             # dry run, last 30 days
uv run --project backend invimport import-orders --start-date 2026-01-01 --write
uv run --project backend invimport import-orders --order 87654321 --write    # one sales order
uv run --project backend invimport import-orders --all --supplier 1 --write  # no prompts
```

It takes the same date and scope flags as `orders`, plus:

| Flag                  | Effect                                                               |
| --------------------- | -------------------------------------------------------------------- |
| `--write`             | Apply changes. Without it you get a dry run                          |
| `--all`               | Import everything found, skipping the checklist                      |
| `--supplier NAME\|PK` | Use this supplier and skip the supplier prompt                       |
| `--partial`           | Import an order even when some lines have no matching supplier part  |
| `--location NAME\|PK` | Stock location to receive into (default: the only / first top-level) |
| `--no-products`       | Skip the product lookup for the selected orders                      |
| `--plain`             | Use the numbered checklist instead of the interactive one            |

The checklist starts with everything selected. Move with the arrow keys (or `j`/`k`), toggle with `SPACE`, `a` for all, `n` for none, and `ENTER` to submit. `q` or `ESC` cancels.

```
? Orders found (3):
  ❯ ◉  12345678      2026-07-01      41.50 AUD  1 line  [Shipped]
    ◉  12345679      2026-07-14      12.05 AUD  1 line  [Shipped]
    ○  12345680      2026-08-02       8.20 AUD  1 line  [Shipped]
  SPACE toggle   a all   n none   ENTER import   q cancel
```

Long lists scroll to fit the terminal. Choosing from a long vocabulary (parameters, choice spellings, category paths) is a type-to-filter search rather than a scrolling menu.
If the terminal cannot support that — piped output, a `dumb` terminal — it falls back automatically to a numbered list where you type numbers or ranges (`1 3-5`) to toggle.
`--plain` forces that version, as does setting `INVIMPORT_PLAIN_PROMPT=1`.

**Product details are fetched once you submit.** Every SKU across the selected orders is looked up against the Product Information API, which is what lets an unmatched SKU be reported as a real part rather than a bare number:

```
  ! skipped DigiKey 12345680 / sales order 87654323: no line item matched a supplier part
      - NOT-STOCKED: no supplier part with this SKU
          NE555P  IC OSC SINGLE TIMER
```

Running it after the selection means only the orders you are actually importing cost API calls. Results land in the same product cache `invimport product` uses, so a second run over the same orders is free. `--no-products` skips the step.

Progress is printed as it happens — each product lookup, each part record (manufacturer, part, manufacturer part, supplier part), and each purchase-order line item — rather than buffering until the run finishes.

**The supplier.** Orders are booked against a company named `DigiKey` flagged as a supplier. The usual spellings (`Digi-Key`, `DigiKey Electronics` and so on) are recognised, so an instance set up by hand does not end up with a second near-duplicate company.
If there is no match you are offered the choice of creating one or picking an existing supplier under a different name:

```
No supplier named 'DigiKey' in InvenTree.

DigiKey orders need a supplier to book against:
  1) create a new supplier named 'DigiKey'
  2) use existing: Digi-Key AU Pty (pk=7)
  3) use existing: Tayda (pk=2)
  q) cancel
```

**Missing parts are asked about, not just reported.** An InvenTree purchase order line points at a `SupplierPart`, which in turn needs an internal `Part`, so a DigiKey line can only be booked if its SKU is already a supplier part under the chosen supplier.
When a selected order has SKUs that are not, the run stops **before booking anything** and asks:

```
  3 SKU(s) in these orders are not supplier parts yet:
    296-1411-1-ND   NE555P  IC OSC SINGLE TIMER
    13-MFR-25FTE52-1RCT-ND   MFR-25FTE52-1R  RES 1 OHM 1% 1/4W AXIAL

  These lines cannot be booked without a supplier part.
  > create 3 part(s), then import the orders
    import only the line items that already match
    import nothing that has an unmatched line
```

Creating runs the same path as `invimport supplier-parts`, reusing the product data already fetched for the selection — so it costs no extra API calls.

`--create-parts` and `--partial` answer that question up front, which is how a non-interactive run says what it wants. Without a terminal and without either, unmatched lines are reported with the flags that would have fixed it, and their orders are skipped whole rather than creating a purchase order quietly missing half of what was bought.

**Re-running is safe.** Each purchase order records its DigiKey sales order id in `supplier_reference`, and an order already imported is recognised rather than booked twice.
Missing stock is still filled in: each line is received as a stock item if that order does not already have one. One purchase order is created per *sales* order, so a DigiKey order split across two shipments produces two — that is where the line items live.

Orders are issued and received as they are imported. Stock lands in `--location` if you name one, otherwise the only stock location on the server (or the first top-level one, if there are several). Without a location the purchase order is still created and stock is skipped.

### parameters

Create and update the InvenTree parameter templates defined in `backend/config/parameters.yaml`. Templates are the vocabulary parts are described with: a category names the parameters its parts carry, and each of those has to exist as a template with the right units before any value can be stored.

```bash
# dry run: reports what it would do, changes nothing
uv run --project backend invimport parameters

# apply
uv run --project backend invimport parameters --write
```

**Dry run is the default.** Nothing is written without `--write`, and nothing is ever deleted — a template on the server the config does not mention is reported and left alone, since parts may be using it. Re-running is safe.

The config is a mapping of template name to its properties:

```yaml
Resistance:
  units: ohm                     # pint unit; InvenTree derives data_numeric
  description: Nominal resistance value
  aliases: [Resistance, Resistance (Ohms)]   # names suppliers use
  parse: quantity                # how to read a supplier value

Composition:
  choices: [Metal Film, Carbon Film, Thick Film]

Mounting:
  choices: [Through Hole, Surface Mount]
  values:                        # canonical value -> supplier spellings
    Through Hole: [Thru Hole, Axial, Radial]
```

`units` matters twice over. InvenTree computes `data_numeric` by parsing the stored value against the template's unit, which is what makes a parameter sortable and filterable.
The stored string is the number plus any SI prefix that is not the base unit — the template already carries V, Ω, F, °C:

| Magnitude | Unit  | Stored as |
| --------- | ----- | --------- |
| 100000    | `ohm` | `100 k`   |
| 0.25      | `W`   | `250 m`   |
| 2.2e-7    | `F`   | `220 n`   |
| 16        | `V`   | `16`      |
| -55       | `°C`  | `-55`     |

InvenTree concatenates that with the template unit (`100 k` + `ohm` → `100kohm`) so prefixes still sort. Every formatted value is round-trip checked before it is stored — a form that cannot be parsed back falls through to a plainer one rather than being written wrongly.

**Custom units are created first.** A template names its unit, and InvenTree rejects one it cannot resolve, so anything pint does not already know has to exist before the template that uses it. Declare those in `backend/config/units.yaml`:

```yaml
ppm_per_delta_degC:
  definition: ppm / delta_degC     # a pint expression, evaluated by InvenTree
  symbol: ppm/°C                   # display only, 10 characters maximum
```

The command does units then templates in one pass, so the ordering is not something you have to remember. Common units — `ohm`, `V`, `W`, `F`, `°C`, `%` — need no entry. A template declaring a unit the server cannot resolve is reported by name rather than failing as a bare HTTP 400.

`aliases`, `parse` and `values` are not sent to InvenTree. They tell the part import how to recognise a parameter in supplier data and how to read its value.

Parameter *values* are not set by this command. They come from supplier data as parts are imported. `from_supplier()` in `invimport.inventree.values` is how a DigiKey parameters dict becomes the stored strings — `100 kOhms` is `100 k`, `±1%` is `1`, `-55°C ~ 155°C` splits into two temperatures.
`-` means absent and is not written.

### categories

Create and update the InvenTree part category tree defined in `backend/config/categories.yaml`. Templates are ensured first, because a category names the parameters its parts carry.

```bash
# dry run: reports what it would do, changes nothing on the server
uv run --project backend invimport categories

# apply
uv run --project backend invimport categories --write

# map unmapped DigiKey paths from the product cache (writes the YAML)
uv run --project backend invimport categories --learn
```

**Dry run is the default** for the server. Nothing is created or renamed without `--write`, and nothing is deleted. `--learn` writes aliases back into the YAML so the same DigiKey path is never asked about twice.
The menu starts at the top-level categories, marks which are structural and how many subcategories they have, and drills down with the arrow keys (or numbered choices over a pipe).
Create is offered at the current level; a slash in the name nests children. An unmapped path is never guessed — a part in the wrong category is worse than a part not imported.

### supplier-parts

Create the InvenTree records a DigiKey SKU needs: a `Part` (matched by MPN or by the category's parameter signature), a manufacturer `Company` if needed, a `ManufacturerPart`, and a `SupplierPart` with the variation's packaging, pack quantity, and the DigiKey product page as its link.
Product photos (`PhotoUrl`) are downloaded into `.cache/.digikey/images/` and set as the part image when the part has none.

```bash
# dry run
uv run --project backend invimport supplier-parts 296-1411-1-ND

# apply
uv run --project backend invimport supplier-parts 296-1411-1-ND --write

# every SKU on recent orders
uv run --project backend invimport supplier-parts --from-orders --start-date 2026-01-01 --write

# from a file
uv run --project backend invimport supplier-parts - < skus.txt --write
```

**Dry run is the default.** Re-running is a no-op: a SKU that is already a supplier part is reported and left alone. Existing parts are matched, never renamed.
`--update-parameters` fills missing parameter values (and overwrites drifted ones) on a Part / ManufacturerPart / SupplierPart that already exist.

An unmapped DigiKey category skips the SKU. An unknown manufacturer does the same, unless you are at a terminal (fuzzy matches are offered and remembered for the run) or you pass `--create-manufacturers`.
Unmapped supplier parameter names, and choice values that are not in a parameter's allowed set, are asked about the same way: map as an alias, or create a new parameter / choice.

`identity: spec` categories generate a name from the category's `name:` template and a meaningless IPN (`R-000001`). `identity: mpn` categories use the manufacturer part number as the name (`IC-000001`).

**Where parameter values land.** All three records carry parameters, but not the same ones:

| Record             | Carries                              |
| ------------------ | ------------------------------------ |
| `Part`             | the category's `key_parameters` only |
| `ManufacturerPart` | every parameter the category maps    |
| `SupplierPart`     | every parameter the category maps    |

Only the key parameters identify a part, so only those belong on it. Everything else — packaging, temperature range, tolerance grade — may legitimately differ between manufacturers of the same specification, and pinning one manufacturer's figures to the shared part would make them look authoritative.
Under `identity: mpn` there is one part per MPN, so there is no variation to keep out and the part carries the lot.

This is why parameter templates are created with a **blank `model_type`**: InvenTree reads that as "all models", which is what lets one `Package` template carry a value on a part, a manufacturer part and a supplier part at once.

### discover

A new category starts with no parameters, and DigiKey sends far more than are worth keeping — 264 distinct parameter names across the products in a modest cache. This reports what each category is receiving and not importing, then asks what to do with each one.

```bash
# report only
uv run --project backend invimport discover

# decide, and record the answers
uv run --project backend invimport discover --write

# one category at a time
uv run --project backend invimport discover --write --category Resistors
```

| Flag              | Effect                                                |
| ----------------- | ----------------------------------------------------- |
| `--write`         | Ask about each parameter and record the answers       |
| `--category NAME` | Only this category, by full path or leaf name         |
| `--limit N`       | Stop after N parameters                               |
| `--sku SKU`       | Fetch these SKUs instead of reading the product cache |

Products come from the DigiKey product cache by default, so a report costs no API calls.

Each parameter offers four answers, chosen with the arrow keys:

```
Resistors
  Composition  (on 38 products)
  values: Metal Film, Carbon Film, Wirewound
  looks like: 3 choices
  > key parameter    identifies the part - changes how parts are matched
    parameter        recorded on the part, not identifying
    ignore           never import this one for this category
    skip             leave undecided, ask again next time
```

Answers are written straight to `backend/config/parameters.yaml` and `backend/config/categories.yaml`, so nothing is asked twice — including `ignore`, which is recorded per category and inherited by subcategories.
Units, parse mode and choices are **suggested** from the observed values (`300 V` → `units: V`, `±1%` → `parse: percent`), never applied on their own: filing a key parameter changes what makes two parts the same part.

A value like `-55°C ~ 155°C` is flagged as a range, which needs two parameters (a min and a max). Filing it records the low end; add the high one by hand.

### Global flags

| Flag              | Effect                                              |
| ----------------- | --------------------------------------------------- |
| `--env-file PATH` | Read credentials from somewhere other than `./.env` |
| `-v`, `--verbose` | Include debug-level log output                      |

## Starting over

`backend/scripts/wipe-inventory.py` deletes everything the importers load, and keeps everything that describes it.

```bash
uv run --project backend backend/scripts/wipe-inventory.py                # dry run: what would go
uv run --project backend backend/scripts/wipe-inventory.py --write        # do it, backing up first
```

| Deleted                               | Kept                |
| ------------------------------------- | ------------------- |
| stock items                           | part categories     |
| purchase orders, and their line items | companies           |
| supplier parts                        | parameter templates |
| manufacturer parts                    | custom units        |
| parts                                 | stock locations     |

The kept column is the configuration you built up; the deleted column is the data you loaded with it. So a wipe leaves you ready to import again rather than back at an empty instance.

Three safeguards, because there is no undo through the API:

- **Dry run by default.** `--write` is required to delete anything.
- **A backup first**, via `docker exec … pg_dump`, into `backups/` (gitignored, since a dump contains your whole inventory). `--no-backup` skips it.
- **It refuses to start** if any build order, BOM item or sales order exists. Those reference parts and are not deleted here, so the wipe would fail half-way through — worse than not running at all.

Interactively it also asks you to type `delete`; `--yes` skips that, and without a terminal it refuses to run unattended unless you pass it.

Assigned barcodes go with their stock item, so a wipe does not leave keys behind that would make the next `import-stock` report `already there` and create nothing.
