# Search InvenTree's companies and parameter templates from their pickers

## Problem and intended outcome

In a new batch the manufacturer, supplier and parameter template pickers in Records and in Capture's Part form are empty. The operator has to know a record's InvenTree ID and read it under "Read another existing record" first. This is known issue #1531 (Medium).

Afterwards the pickers for one Part search InvenTree as the category pickers do. A record the batch doesn't hold is read into it when it is chosen.

## Change identity and linked items

- Canonical change name: `search-inventree-companies-and-templates`, unnumbered.
- Part of #1531, which stays open for the two forms that change several Parts.
- Related changes:
  - [`bi-087-search-inventree-categories`](../archive/2026-12-28-bi-087-search-inventree-categories/) did this for categories and left companies and templates out on purpose. This is its follow-up.
  - \#1516 (which option leads when a moved category ties) is separate. Nothing here changes how options are ranked.

## Current behavior and evidence

- The batch's read companies and templates, and its drafts, are all these pickers list (`frontend/src/records/company-choices.ts`, `partTemplates` in `records/model.ts`, `components/capture/PartCreationFields.tsx`).
- Capture's batch settings already search suppliers, and every category picker searches categories, through the same routes (`intake-server/src/capture/catalogue.ts`, `capture/routes.ts`) and the same hook (`frontend/src/catalogue/useCatalogue.ts`).
- Choosing an InvenTree category calls `observe`, which reads the record into the batch (`components/capture/CategoryPicker.tsx`). `observe` already reads companies and templates.
- InvenTree, read at tags 1.5.0 and 1.7.8:
  - `/api/company/` filters on `is_manufacturer` and `is_supplier`, and searches name, description, website and tax ID (`CompanyFilter`, `CompanyList`, `company/api.py`).
  - `/api/parameter/template/` filters on `enabled` and `for_model`, and searches name and description (`ParameterTemplateFilter`, `ParameterTemplateList`, `common/api.py`). `for_model` keeps a template with no model type, which applies to every model.

## Scope and non-goals

Included: every picker that chooses an existing manufacturer, supplier or parameter template for one Part, in Records and in Capture's Part form; the two list reads they need; the hints that tell the operator to read a record by its ID first.

Not included:

- "Use another" company or template, which changes every Part using one (`CompanyEditor`, `TemplateEditor`). The Parts can change while a record is read, so these need their own design. #1531 stays open for them.
- New rules for ordering or ties. The lists are ranked as the category picker on `main` ranks its own.
- Category parameter mappings. A parameter also needs one, and that picker still lists only what the batch has read. That is #1849.
- A lot's own Part, location and supplier pickers in Capture, which have an ID control beside them. That is #1850.
- Research looking companies or templates up, any write to InvenTree, and the "Read another existing record" form, which mappings and links still need.

## Reuse and dependency assessment

No package is relevant, and no second route is built.

| Option                                                                                      | Goal fit and strengths                                        | Limitations and cost                                             | Evidence (2027-01-02)                        |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| **Two more catalogue models, and one record picker that shares the category picker's read** | Same bounds, failure wording, ranking and read into the batch | The category picker's read has to move into a component both use | `capture/catalogue.ts`, `CategoryPicker.tsx` |
| Widen `CategoryPicker` to every kind                                                        | One component                                                 | Its parent-only and path rules mean nothing for a company        | `records/category-options.ts`                |
| Read every company and template into a new batch                                            | The pickers stay as they are                                  | A batch holds at most 100 observations                           | `observe`, `capture/capture.service.ts`      |

## Capabilities

### New capabilities

None.

### Modified capabilities

- `capture-reference-selection`: company and template pickers search InvenTree.
- `inventory-target-protection`: the two bounded list reads.

## Impact and dependencies

- `contracts`: the catalogue model and record gain `manufacturer` and `parameter_template`. No write changes, so the client level stays.
- `intake-server`: two list reads and their decoding.
- `frontend`: one record picker in seven places.

No external prerequisite and no stored state.

## Open decisions and assumptions

None open.
