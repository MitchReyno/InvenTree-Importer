# Notes

## Plan review

**Round 1**, at `54f4a2968`: two blocking findings, both fixed in the plan.

- Nothing kept that a category holds only subcategories, so one picked as a parent would be offered for a Part from then on. The observation keeps it (D3).
- Review's "name taken" scenario needed a search that covers the name, which a search with the parent's name doesn't. Any search that returned the name now counts (D6).

The same round settled the lookup row's missing foreign key, a settled row after a crash, the tool's argument rules, the four places the mark shows, and searches with quotes.

**Impact of those fixes.** `structural` follows the path's rule in every reader of an observation: preparation, runs and catalogue reads compare the label and `mapping` only. Research's refusal of a held parent-only category is checked before the batch's own entry is returned. The name-taken rule needs only the retained matches, so a partial answer is enough for it.

**Round 2**, at `8c8cf57ed`: nothing blocks, and the plan merged at that commit (#1508). PR-A carries its smaller points into the plan:

- Research gets no citable reference to a held parent-only category by any route (D4).
- A fresh InvenTree answer corrects a held category's kind (D2).
- Batch-only wording stays for templates, mappings and companies (D7).
- The quote exception is in the spec, and the design records the brief's `newer` pages and the read allowlist at sync.

## Task 1

**1.1, call sites.** `git grep noun="categories"` gave the six pickers design D2 names. Readers of an observation's row are `batchObservations` alone; preparation, runs and catalogue reads use its label and `mapping`. Session inputs keep only Part and location observations. `CatalogueModel` is read by the routes, `catalogueReader`, `useCatalogue` and Batch defaults, which passes only `location` and `supplier`.

**Departures.**

- Starting a Part in Review also offers the batch's category drafts, as the other Part pickers do, because all six share one component.
- Capture's options no longer carry `(#81)` after each name. A path tells categories apart, and the ID shows only when two have the same text.
- InvenTree's fake answered 501 to a category list with no parent. It now lists the whole tree for the picker's query, read from `CategoryFilter` in the source, and its detail read gives the path a real one has.

**Impact check before review.** Each reader of `CatalogueModel` was followed: routes, reader, client, `useCatalogue`, Batch defaults and three fixtures. Mutating each `use` prop, the late-read guard and the latest-form reference fails a test. Two things came of it: `ExamineView`'s test needed the app's providers, since an identity answer now reads the catalogue, and a category moved in InvenTree has a preparation regression.

A browsed list is cached for five minutes, so a category whose kind changed twice in that time can show its older kind until the operator types. The search then corrects it.
