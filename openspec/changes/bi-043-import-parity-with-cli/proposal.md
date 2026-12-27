# Change proposal

## Problem and intended outcome

An import made in Bench Intake records much less in InvenTree than one made with the Python CLI's `invimport import-stock`.

**Stock.** The app creates a stock item with only its Part, quantity, location and barcode. A CLI import also records the item's:

- batch (the date code);
- tags, such as `NOS` and `nsn:` numbers;
- packaging and seal;
- condition as a stock status;
- notes;
- purchase price.

**Catalogue.** The CLI creates missing categories, parameter templates and manufacturers. It attaches datasheets to the Part and the ManufacturerPart, and can keep a copy of a datasheet that is only a web address. It attaches a provenance record to every record it creates or changes, and an archive of the import's evidence.

In the app, most of these are either not captured as approved values or are shown in Review as "Not supported yet". The operator then has to finish the record by hand in InvenTree, and the evidence behind each value stays in the app.

This change brings those writes into the app's approved plan and executor, so an approved batch leaves the same record in InvenTree that a CLI import would. Every value written is one the operator confirmed in Review, and the executor's guarantees hold for every new write. Category and template creation writes to InvenTree only, not to the CLI's `categories.yaml`; Mitch decided this on 2026-12-11.

## Change identity and linked items

The canonical change name is `bi-043-import-parity-with-cli`. Every delivering branch and every commit or PR subject carries it, as in `feat(bi-043-import-parity-with-cli): write stock batch and tags`.

This change delivers [BI-043](.openspec.yaml). It builds on [BI-042](../archive/2026-12-23-bi-042-write-to-real-inventree/) (`bi-042-write-to-real-inventree`) and coordinates with:

- BI-005 (`bi-005-purchase-order-support`): orders and invoice scans;
- BI-015 (`bi-015-complete-design-refresh-backend`): descriptions;
- BI-022 (`bi-022-agent-stage-inputs-outputs`): gaps fills and agent proposals.

`.openspec.yaml` owns current metadata.

## Current behavior and evidence

What the app already holds, and where it stops:

| CLI writes                                                                             | App holds today                                                                                                                                                          | In Review                                                                                                                  | In the plan                                                                                                                                                                        |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stock batch (date code)                                                                | Examine `date_code` in `examine-identity/1` (`contracts/src/processing.ts`). Match uses a batch code only to narrow stock.                                               | No. Review's "D/C" reads a Part parameter (`frontend/src/operator/part-facts.ts`).                                         | No                                                                                                                                                                                 |
| Stock tags (`NOS`, `nsn:`)                                                             | Lot context `tags` (migration 0012), batch `shared_tags`, Examine `nos_signals` and `nsn`                                                                                | Only as Part tags                                                                                                          | No. Part tags at create only (`effects-body.service.ts`).                                                                                                                          |
| Packaging and seal; condition; notes                                                   | Examine `packaging {kind, seal}` and free-text `condition`; human lot notes (`capture_note`); Research notes                                                             | Packaging and condition: no. Notes: in Capture only.                                                                       | No                                                                                                                                                                                 |
| Purchase price and currency                                                            | Catalogue `supplier.price` in proposal `/5` only                                                                                                                         | "Supplier prices are not supported yet" (`contracts/src/records-projection.ts`)                                            | No                                                                                                                                                                                 |
| Part IPN, keywords, link                                                               | Research `datasheet.url`; `ipn` only as a Match identifier                                                                                                               | No                                                                                                                         | No (`InventoryPartSpec` has none)                                                                                                                                                  |
| Category, parameter template and category-template link creation                       | Agent `proposed_new` categories, `config_gaps`, unmapped templates                                                                                                       | "Creating a category is not supported yet" with a nearest choice (`contracts/src/catalogue-assessment.ts`)                 | No. The manifest says `categoryTemplateCompanyCreation: false`.                                                                                                                    |
| Manufacturer company creation                                                          | Proposals naming a new manufacturer                                                                                                                                      | "Not supported yet" (spec `review-records` "Records by type")                                                              | No. `/2` creates suppliers only.                                                                                                                                                   |
| Datasheet on Part and ManufacturerPart; URL copy; page range                           | A retained PDF selected as a Part attachment; Research `datasheet.url` and `pages`. Web pages keep no saved copy.                                                        | A fill or a "needs file" note                                                                                              | Existing Part: `datasheet_fill` commented "Datasheet". New Part: a plain attachment commented `Bench Intake artifact <key>`. No ManufacturerPart attachment, URL copy or page cut. |
| Supplier part link and packaging; ManufacturerPart or SupplierPart on an existing Part | `spec.supplier {company, sku}` for new Parts only                                                                                                                        | New Parts only                                                                                                             | `supplier` effect for new Parts only                                                                                                                                               |
| Changing an existing Part's populated parameter                                        | Research values for an existing Part                                                                                                                                     | "Changing fields of an existing Part is not supported yet" (`contracts/src/records-proposed.ts` `existingPartUnsupported`) | Only `/3` fills of empty fields                                                                                                                                                    |
| Provenance per record                                                                  | Proposal `sources` and `relies_on`, per-value `source_kind`, operator edit history (`capture_revision`), fill confirmations, evidence observations, the executor journal | Source chips                                                                                                               | No                                                                                                                                                                                 |
| Import archive                                                                         | Retained originals, crops, notes, observations, proposals, approval bytes                                                                                                | –                                                                                                                          | No                                                                                                                                                                                 |

Sources: the investigation of 2026-12-11 over `intake-server/src`, `contracts/src`, `frontend/src` and `backend/README.md` "import-stock". The CLI's write payloads are in `backend/src/invimport/inventree/stock.py`, `parts.py`, `stockimport.py`, `datasheets.py` and `archive.py`.

Real-server facts this plan relies on come from `docs/InvenTree API.yaml` (version 530), the CLI's code and upstream source:

- stock tags are an optional field enabled by `?tags=true`, and the CLI sets them with a separate `PATCH` after create;
- stock `status` codes are 10, 50, 55 and 75 for the CLI's conditions;
- attachments accept `model_type` `part`, `stockitem`, `manufacturerpart`, `supplierpart` and `company`, but **not** stock locations or categories;
- the Part create default `copy_category_parameters` is true, and the app sends `false`.

BI-042's first task records the stock and tags behaviour on the local stack; this plan's tasks reuse that evidence.

## Scope and non-goals

In scope, each value confirmed by the operator in Review before it is planned:

- **Stock details per lot:**

  - batch, with Examine's date code proposed;
  - stock tags, with lot and batch context tags, `NOS` and a normalised `nsn:` tag proposed;
  - packaging with seal state;
  - condition mapped to a stock status;
  - notes, from lot notes, markings and Research stock notes, rendered as the CLI does;
  - unit purchase price and currency;
  - an "approximate quantity" mark kept after an estimate is accepted.

  The CLI's new-old-stock rule applies: a lot tagged `NOS` must give packaging and seal.
- **New Part fields:** IPN when the operator gives one, keywords, and link.
- **Catalogue creation:**

  - categories, under an existing category or one created in the same batch;
  - parameter templates, with name, units, choices and checkbox;
  - linking a template to a category;
  - manufacturer companies.

  Each is a draft the operator confirms, created before the Parts that use it.
- **Existing Parts:**

  - add a ManufacturerPart or SupplierPart the Part doesn't have;
  - change a populated parameter value, checked against the value Review showed just before the write.

  The name, description and category of an existing Part stay unchanged, as in the CLI.
- **Supplier part:** link and packaging.
- **Datasheets:**
  - attach "Datasheet" to new Parts and to the ManufacturerPart; existing Parts keep BI-022's gaps fill, whose file may now be an extract;
  - cut a confirmed page range with the full document attached beside it ("Datasheet (full document)");
  - an operator action that fetches a Research datasheet URL as a retained PDF, under the research fetch policy.
- **Provenance:** one JSON attachment per created or changed Part, ManufacturerPart, SupplierPart, stock item and company, written once the round has settled. It names the batch, the approval, each value written and who gave it, the sources known for it, and what wasn't written. It never holds up a round (design D7).
- **The import archive, if the maintainer wants it here:** a deterministic zip of the batch's evidence, attached to the lots' suppliers. Design D8 recommends leaving it to BI-005.
- **Plan version:** `bench-effects-plan/5` under `owned-fake-effects/5` and `inventree-effects/2`. Designation grants it to a new target. A target already designated on `/4` is not moved: as BI-042's D8 decides, its intake database is wiped and it is designated again, with no cutover.

Non-goals:

- **Purchase orders and invoice scans (BI-005).** Once orders exist, the archive also attaches to them; that link belongs to BI-005.
- **Descriptions** for manufacturer and supplier parts and for new categories and templates (BI-015). New categories and templates are created without a description.
- **IPN numbering.** The CLI numbers IPNs from prefixes in `categories.yaml`, which the app doesn't read. Automatic IPN numbering is deferred; see Open decisions.
- **Writing `categories.yaml`**, or reading it.
- **Supplier price breaks.** The CLI doesn't write them either.
- **Changing an existing Part's name, description or category.**
- **Provenance on locations and categories,** which InvenTree's attachment endpoint can't hold.
- **Automatic URL fetching** without an operator action.

Compatibility: retained `/1`–`/4` approvals keep their bytes and builds. The capture context rule "Human context and inferred values MUST NOT silently become approved effects" (`capture-batch-settings`) holds: context becomes a proposed value, and only a confirmed value is planned.

## Reuse and dependency assessment

The relevant code already exists:

- **Executor and transport:** the effects executor and plan versioning (`intake-server/src/execution/`); BI-042's manifest-driven gating and `/4` real reply decoders.
- **Records and capture:** capture edits and selections (`intake-server/src/capture/`); the records read and proposed values (`records/`, `contracts/src/records-proposed.ts`); `/3` fills with expected-value re-reads (`effects/stage-effects-*`).
- **Media and fetching:** retained media, derivations and the bounded media decoder (`media-decoder/`, migration 0005); the research source fetch policy (`intake-server/src/research/`).
- **CLI reference:** the CLI's payload choices (`backend/src/invimport/inventree/`).

| Option and relevant version                                                        | Goal fit and strengths                                                                          | Limitations, risks and total adoption cost                                                                                                 | Primary evidence and date checked                                                                               | Unknowns / proof of fit                                                         |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Extend the effects plan, capture edits and records read, as `/3` did               | Same authority, review gate and recovery for every new write. `/3` is a worked template (#316). | Many surfaces per kind (contract, capture, records, preparation, plan, executor, fake, UI).                                                | `intake-server/src/execution/ARCHITECTURE.md` "Part images and gaps fills"; commit `88385191`                   | –                                                                               |
| Run the CLI for the extra records after the app's apply                            | Reuses CLI payloads.                                                                            | Two writers on one target, no shared journal or approval, and the CLI needs its own import file. Contradicts BI-042's chosen architecture. | `docs/import-run.md`                                                                                            | Rejected                                                                        |
| PDF page extraction: `pdf-lib` (npm, MIT) in the media decoder                     | Pure-JS page copy into a new document, no native binary.                                        | A new dependency in the decoder's sandbox; must not render or run PDF scripts.                                                             | <https://github.com/Hopding/pdf-lib> (2026-12-11; check the latest release and maintenance status at task time) | Fit for page copy of scanned data-book PDFs; encrypted PDFs                     |
| PDF page extraction: `qpdf` or `pdfseparate` binary in the decoder container       | Mature and fast.                                                                                | A native binary in the decoder image, plus an extra process boundary and license review.                                                   | <https://qpdf.readthedocs.io> (2026-12-11)                                                                      | Image size and license                                                          |
| PDF page extraction with the decoder's existing `pdfjs-dist` 6.4.299               | No new dependency.                                                                              | `pdfjs-dist` parses and renders PDFs; it has no API to write a new document, so it can't cut pages.                                        | `media-decoder/package.json`; <https://mozilla.github.io/pdf.js/api/> (2026-12-11)                              | Rejected for writing; still used to check page count and that the extract opens |
| Zip archive: `yazl` (npm, MIT) or Node's `zlib` with a hand-written store-only zip | Deterministic output is possible with fixed timestamps and order.                               | Another dependency, or custom container code.                                                                                              | <https://github.com/thejoshwolfe/yazl> (2026-12-11)                                                             | Byte determinism across Node versions                                           |

**Recommendation.** Extend the effects plan as `/3` did; it is the only option that keeps one approval and one journal.

- **Page extraction:** the `qpdf` binary in the decoder image, because `pdfjs-dist` can't write. It copies pages into a new document without rendering or running scripts, and the decoder's existing `pdfjs-dist` then checks that the result opens with the expected page count. `pdf-lib` was the first choice, but task 6 found its last release was in 2021 (`notes.md`, PR-F).
- **Archive:** a store-only zip with fixed timestamps. The files are already compressed images and PDFs, so compression gains little, and a small writer guarantees byte determinism. Adopt `yazl` only if the custom writer would exceed a short, testable module.

Record the versions at adoption time.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-records`: lot stock details, catalogue drafts.
- `review-records`:
  - new supported edits;
  - manufacturer creation;
  - narrower "Not supported yet";
  - stock details on stock records.
- `approval-preparation`:
  - stock details and the NOS gate;
  - catalogue creation order;
  - existing-Part changes;
  - datasheet placement;
  - the provenance basis, and the archive's list of files.
- `apply-execution`:
  - stock tags after create;
  - provenance files, and the archive, beside the run;
  - catalogue creates;
  - expected-value parameter changes.
- `capture-media`: datasheet page extracts and fetched datasheet copies.
- `inventory-target-protection`:
  - capability gating for the new kinds;
  - the reads their confirmations need (tagged stock, manufacturer and supplier parts, Part parameters, and attachments on Parts, stock items, manufacturer parts, supplier parts and companies).

## Impact and dependencies

- **contracts:** capture edits, records DTOs, proposed-value fields, plan `/5`, manifests, preview rows, issue codes.
- **intake-server:**
  - capture repository and migrations;
  - records read and projections;
  - catalogue assessment;
  - preparation (`review/stage-plan.service.ts`, `effects-plan.ts`, `preparation-tree.ts`);
  - executor kinds and bodies;
  - provenance and archive builders;
  - media derivation for page extracts;
  - an operator-triggered datasheet fetch;
  - the fake for every new endpoint.
- **media-decoder:** a page-extract operation.
- **frontend:**
  - Review stock record fields;
  - catalogue draft editors;
  - Part fields;
  - the datasheet page range and Fetch PDF action;
  - Changes previews.
- **Prerequisites:**
  - BI-042 PR-D: `/4` and manifest gating, since `/5` extends `/4`.
  - BI-042 PR-E: `pnpm dev`'s mock provisioned on a new namespace, where an earlier build fails normal validation, which task 8 follows for `/5`.
  - BI-022 archived before this change syncs, because both modify `review-records` "Unsupported record changes are honest".
  - BI-015 is not a prerequisite; descriptions are left to it.
- **Evidence:** the fake proves modelled behaviour only. The local qualification adds the new kinds to BI-042's qualification script.

## Open decisions and assumptions

- **IPN (deferred limit).** The app sets an IPN only when the operator gives one. Automatic numbering needs per-category prefixes, which live in the CLI's `categories.yaml`. A follow-up item should decide whether those prefixes become InvenTree data or an app setting. Recorded in the design's risks and the plan PR body.
- **Archive size (assumption).** An archive larger than the server's upload limit (10 MiB on InvenTree 1.5.0, recorded by BI-042 task 1) leaves out its largest photos, and Changes lists them (design D8). Three typical photos exceed it. Splitting archives is not planned.
- **Notes (assumption).** Written only on the stock items the plan creates, as the CLI does. The app never adds notes to existing records.
- **Condition mapping (assumption).** Follows the CLI: `ok` → 10, `unopened` and `attention` → 50, `damaged` → 55, `quarantined` → 75. Examine's free-text condition is only proposed; the operator chooses one of the five.
