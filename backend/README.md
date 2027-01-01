# InvenTree-Importer

**Purpose** — Set up the Python importer and choose a safe workflow.

**Include** — Installation, credential handling, offline validation, library entry points and operating limits.

**Exclude** — See [CLI commands](commands.md) and [stock files](stock-import.md) for detailed examples, and [architecture](ARCHITECTURE.md) for recovery invariants.

**Command cwd:** examples below run from the repository root unless explicitly stated otherwise. `uv run --project backend` selects Python without changing cwd; explicit `.local_imports/...`, script and output paths keep root-relative meaning.
From a shell already in `backend/`, use `uv run` and adjust explicit input/output paths yourself. Backticked `backend/...`, `docs/...` and `.claude/...` paths below are repository-relative; Markdown links navigate from this document.

## Overview

A DigiKey SKU identifies one packaging variation. A stock file can also describe parts without a manufacturer number, supplier or order. Leave unknowns empty.
Read the [shared](../CODE_GUIDELINES.md) and [backend](CODE_GUIDELINES.md) guidelines before editing.

### What Bench Intake writes too

Bench Intake, the web app in this repository, writes most of what a [stock file](stock-import.md) describes, through its own review and approval:

- stock with its batch, tags, packaging, seal, condition, notes and unit price;
- new Parts with their tags, parameters, image, manufacturer part, supplier part and datasheets;
- new categories, parameter templates, a category's parameter links, and manufacturers. InvenTree 1.7 lets only staff create a template, so a writer that isn't staff leaves those to an administrator;
- changed parameters, and an added manufacturer or supplier part, on a Part InvenTree already has;
- datasheets on the Part and on its manufacturer part, as fetched, uploaded or cut to a range of pages;
- a provenance file on each record a round wrote to.

These need this importer or InvenTree itself: purchase orders and scans of invoices, the import archive, descriptions for a new category, template or company part, automatic IPN numbers, and `categories.yaml`.

Most of Bench Intake's writes are [qualified on a local InvenTree 1.7.8](../intake-server/src/execution/ARCHITECTURE.md#qualification-on-a-real-server), and none on any other server.

## Getting started

### Requirements

- Python 3.12
- [uv](https://docs.astral.sh/uv/) for dependency management
- A DigiKey developer account with API access
- An InvenTree instance running API version 530 or later

### Install

```bash
git clone https://github.com/MitchReyno/InvenTree-Importer.git
cd InvenTree-Importer
uv sync --project backend
```

`uv sync --project backend` creates `backend/.venv`, installs dependencies from `backend/uv.lock`, and installs the project itself so the `invimport` command is available. There is no venv to activate — prefix commands with `uv run --project backend`.

#### Optional: install the CLI as a tool

To type `invimport` on its own, in any shell, install it as a uv tool:

```bash
uv tool install --editable ./backend
```

`--editable` points the tool at this checkout, so edits to the code take effect straight away, and root `.env` and `backend/config/` are still read from this checkout wherever you run it.
Relative paths you pass — an import file under `.local_imports/` — are relative to the folder you run from, so run imports from the repo root.

- If the shell cannot find `invimport` afterwards, `uv tool update-shell` adds uv's tool directory to your `PATH`; open a new terminal.
- After a change to the dependencies in `backend/pyproject.toml`, reinstall with `uv tool install --editable ./backend --reinstall`.
- Remove it with `uv tool uninstall inventree-importer`.

The tool only provides `invimport`. Tests and lint still go through `pnpm test` and `pnpm lint:backend`.

### Credentials

Copy the example file, then fill in the missing values in `.env`. With the InvenTree settings left empty, the importer uses the local development InvenTree once `pnpm dev:inventree up` has run, and prints which server it uses; set them to work against another server.

```bash
test -e .env || cp .env.example .env
```

```ini
# DigiKey — https://developer.digikey.com/
DIGIKEY_CLIENT_ID=...
DIGIKEY_CLIENT_SECRET=...
DIGIKEY_ACCOUNT_ID=...        # required by the orders command only

# InvenTree
INVENTREE_URL=http://localhost
INVENTREE_TOKEN=...           # preferred
# or, if you have not generated a token:
INVENTREE_USER=...
INVENTREE_PASSWORD=...
```

Optional locale settings, which default to US:

```ini
DIGIKEY_LOCALE_SITE=US
DIGIKEY_LOCALE_CURRENCY=USD
DIGIKEY_LOCALE_LANGUAGE=en
```

`.env` is gitignored and should stay that way. Real environment variables take precedence over the file, so you can override one for a single run:

```bash
DIGIKEY_LOCALE_CURRENCY=AUD uv run --project backend invimport product 296-1234-1-ND --pricing
```

### Two things that will bite you first

- **The DigiKey app needs a separate subscription per API product.** Access to Product Information does *not* grant OrderStatus. A `403` on your first `orders` run almost certainly means the missing subscription, not bad credentials.
- **`DIGIKEY_ACCOUNT_ID` is mandatory for orders.** Under two-legged OAuth there is no signed-in user, so DigiKey has to be told whose orders to return. It is on the "My Account" page of the developer portal.

### Check it works

```bash
uv run --project backend invimport --help
uv run --project backend pytest backend/tests
```

## Usage

Use `uv run --project backend invimport --help` from the root, then the command’s own `--help`. Check the target and obtain permission before any write. A dry run may contact the configured server.

- For supplier lookup, order imports and taxonomy changes, read [commands](commands.md).
- For JSON, YAML or CSV, start with [stock import](stock-import.md#import-stock). Use `--validate` for offline checks and review the dry run before `--write`.
- For resumable work, read the [operator workflow](../docs/import-run.md) before preparing a plan. Resolve uncertain writes there before any retry.
- Before destructive cleanup, read the [wipe procedure](commands.md#starting-over).

### Durable stock imports (opt-in)

Use `uv run --project backend invimport import-run prepare FILE --output PLAN.json`, review the resolved hierarchy, then `uv run --project backend invimport import-run execute PLAN.json --write`.
Local `status`, explicit `resume`/`retry-operation`, JSON/events and blocking `abandon` are described in the [operator workflow](../docs/import-run.md).
`import-stock` remains the legacy default with its existing flags and `--plan` schema while remaining parity/rollout gates are reviewed.

For DigiKey, the explicit opt-in is `import-run prepare-digikey order.json --supplier PK --location PK --output approved-order.json`, followed by the same reviewed execute/recovery commands.
It accepts one complete sales order exported with `orders --order ID --json order.json`; optional supplied product rows create missing models through shared policies.
See the [DigiKey operator scope](../docs/import-run.md#digikey-order-opt-in) for partial/remaining choices, required target capabilities, media exclusions and recovery limits.
Ordinary command defaults remain legacy; execution remains serial.

### Try import execution with synthetic data

Run `uv run --project backend invimport demo serve --workspace demo-partial --scenario partial`, then follow the [loopback demo guide](../docs/import-demo.md) in a second terminal.
It uses the real CLI/SDK and a persistent fake HTTP server to show plan hierarchy, request progress, partial evidence outcomes and targeted recovery without any real inventory or vendor credentials.

## Using it as a library

Every command's logic is importable. The library returns data, logs rather than prints, and raises rather than exiting — so it composes.

DigiKey lookups preserve missing-resource handling for HTTP 404, but service, transport and invalid-response failures raise `DigiKeyError` rather than being reported as missing products or empty order history.
Transient failures use bounded retries for GET requests and read-only keyword searches; arbitrary `Client.post()` calls are not replayed unless `retry_safe=True` is explicit.

Import-plan record reads raise `InvenTreeError` on request failure rather than publishing empty-looking records. Optional image failures remain warnings. A failed plan does not roll back an import that already wrote records.

```python
from invimport import load_env, digikey_connect, fetch_orders, fetch_products, line_items

load_env()
client = digikey_connect(need_account=True)     # one token, reused across calls

orders = fetch_orders(client, start_date="2026-01-01")
skus = sorted({line["digikey_part"] for line in line_items(orders)})
products = fetch_products(skus, client)

for product in products:
    print(product["SKU"], product["datasheet"])
```

That example — "find every part I have ordered this year and collect its datasheet" — is the motivating case for the split.

The order import is importable too. It takes its answers as arguments, so nothing prompts and nothing prints; only the CLI does that.

```python
from invimport import fetch_orders, find_supplier, import_orders, inventree_connect

api = inventree_connect()
supplier = find_supplier(api)                   # None if there is not one yet

result = import_orders(fetch_orders(start_date="2026-01-01"), api,
                       supplier=supplier, write=True)
print(result.counts())
for order in result.orders:
    for line in order.unmatched:
        print(order.sales_order_id, line.sku, line.reason)
```

With `write=False` nothing is created and the same result describes what a real run would do.

Log output is opt-in:

```python
import logging
logging.getLogger("invimport").addHandler(logging.StreamHandler())
```

The public surface is re-exported from `invimport`: `fetch_products`, `fetch_product`, `fetch_orders`, `fetch_sales_orders`, `line_items`, `import_orders`, `find_supplier`, `list_suppliers`, `create_supplier`, `sync_templates`, `sync_config`, `sync_units`, `sync_categories`, `sync_tree`, `from_supplier`, `import_supplier_parts`, `match_path`, `match_name`, `load_config`, `read_stock_file`, `validate_stock`, `import_stock`, `digikey_connect`, `inventree_connect`, `load_env`, `load_env_file`, `Client`, `SyncResult`, `ImportResult`, `ImportOptions`, `ConfigError`, `DigiKeyError`, `InvenTreeError`, `StockFileError`.

Importing stock from a file, end to end:

```python
from invimport import ImportOptions, import_stock, read_stock_file, validate_stock
from invimport import load_config

document = read_stock_file("stock.json")
report = validate_stock(document, *load_config())
if not report.ok:
    raise SystemExit(report.text())

result = import_stock(document, options=ImportOptions(write=True))
print(result.counts())
```

`validate_stock` makes no API calls, so it is the cheap check to run first.

Note that `fetch_orders` and `fetch_products` write to the cache like the CLI does, relative to the working directory. Pass `cache_dir=` if you need them somewhere else.

## Caching

DigiKey responses are cached to disk so re-runs do not burn API quota:

```
.cache/.digikey/products/     productdetails payloads
.cache/.digikey/orders/       order history pages and sales orders
.cache/.digikey/images/       product photos, keyed by PhotoUrl
.cache/datasheets/            downloaded datasheet PDFs, and page extracts
```

One JSON file per request, named so a cache directory can be skimmed by eye. Order cache keys include the date window and `--shared` scope, so a different query can never be served a stale page from another one.

To force a refetch, pass `--refresh` or delete the directory. The cache is relative to the working directory. Omitted cache defaults from `backend/` share the repository root cache; explicit relative paths and other working directories keep their existing meaning.
See [repository layout](../docs/repository-layout.md).

The package remains a [src layout](https://packaging.python.org/en/latest/discussions/src-layout-vs-flat-layout/): `backend/src/` is the container, `invimport` is the installed package.
Keep reusable logic there; commands and scripts adapt invocation/presentation. Adding a command means a module in `commands/` exposing `NAME`, `HELP`, `add_arguments(parser)` and `run(args)`, registered in `commands/__init__.py`.

The [backend architecture](ARCHITECTURE.md) maps implemented modules and contracts. [Repository layout and paths](../docs/repository-layout.md) owns the shared map, root tooling, skill/agent placement, data identity and installed-wheel limits.

## Development

Read the [shared code guidelines](../CODE_GUIDELINES.md) and [backend guidelines](CODE_GUIDELINES.md) before writing or reviewing code. They cover shared engineering rules and Python practices; [AGENTS.md](../AGENTS.md) contains the project-specific workflow and required checks.

```bash
pnpm test                     # everything but the scanner TUI tests
pnpm test:scanner             # just the scanner TUI tests
pnpm test:all                 # everything, TUI included
uv run --project backend pytest backend/tests/digikey   # one package's suite
uv run --project backend pytest backend/tests -k cache        # by name
```

`backend/tests/` mirrors the package, so the tests for `invimport.digikey.orders` are in `backend/tests/digikey/test_orders.py`.
Fixtures are in `backend/tests/conftest.py`, and the fakes they wrap are in `backend/tests/support.py` — importable directly if you want a `FakeDigiKey` or an `InvenTreeStub` outside of a fixture.
Nothing test-related ships in the built wheel.

No test touches the network or your real cache: DigiKey requests are faked, and anything that writes a cache runs in a temporary directory.

The InvenTree suite runs against a stub server that serves **only** routes present in `docs/InvenTree API.yaml` and 404s everything else, so a call to a route that no longer exists fails loudly rather than silently passing against a permissive mock.

The interactive prompts are tested the same way as everything else. The `answers` fixture scripts what a user would type and forces the numbered fallback (`INVIMPORT_PLAIN_PROMPT`), so the supplier menu and the selection flow run end to end without a tty.
InquirerPy itself is not driven in tests; the façade is checked by swapping in a fake when the terminal would allow it.
The category folder browser is still a custom cursor widget, split into a state machine (`Menu`), a renderer (`menu_frame`) and a loop with injected I/O (`run_menu_cursor`).
The terminal handling underneath is exercised against a real `pty`, including that raw mode is always restored.

### Notes for maintainers

- **`inventree` is pinned to `>=0.13.5,<0.14` deliberately.** InvenTree API 530 moved parameters to `/api/parameter/` and replaced the `part` field with `model_type` + `model_id`, but the client library still ships the pre-530 routes.
  `backend/src/invimport/inventree/api.py` overrides them. If a later release fixes this upstream, the override becomes the bug — hence the ceiling.
- **`.env` interpolation is disabled.** python-dotenv expands `${VAR}` by default, and there is no way to escape it — every quoting style expands, and an unset name collapses to empty. In a file full of secrets that is silent corruption, surfacing later as a puzzling `401`.
- **The project is intentionally not distributable as a wheel.** `.env` is located relative to the package and the cache relative to the working directory; both assume a repo checkout. Installing it elsewhere would need that path resolution reworked first.

## Licence and third-party materials

This project is licensed under the GNU General Public License v3.0 — see [LICENSE](../LICENSE). Third-party materials are listed in [THIRD-PARTY-NOTICES.md](../THIRD-PARTY-NOTICES.md).

### Using the DigiKey API

You need your own DigiKey developer account and API credentials. Access is granted under the [DigiKey API User Agreement](https://developer.digikey.com/api-user-agreement), which you accept when registering, and rights under it cannot be transferred (§20) — so credentials are never shared or bundled with this tool.
That is why `.env` is yours to fill in and is gitignored.

Three obligations the agreement places on you, which this project is built to respect:

- **Attribute DigiKey as the source of its data** (§3.1.4, §5.1(c)). Where you publish or display anything retrieved through this tool, say where it came from. The `source` column in the parameter values CSV exists partly for this.
- **Do not redistribute DigiKey data or documentation** (§3.2(iii), §3.2(iv), §4). The API specifications and the response cache are gitignored for this reason; see [API specifications](../docs/digikey-api/README.md).
- **Do not imply endorsement or affiliation** (§5.1(f)).

Worth reading §5.1(e) — which restricts using the API to create or update your own database of information — against §1(iii), which permits an internal application automating your own purchasing.
Whether a given deployment sits inside the permitted purpose is a question for DigiKey (<api.contact@digikey.com>), not for this README.

### Trademarks

DigiKey is a trademark of Digi-Key Corporation. InvenTree is a trademark of its respective owners. This project is an independent tool and is **not affiliated with, endorsed by, or sponsored by** either.
