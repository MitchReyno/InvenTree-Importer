# Notes

## Plan review

**Round 1**, at `54f4a2968`: two blocking findings, both fixed in the plan.

- Nothing kept that a category holds only subcategories, so one picked as a parent would be offered for a Part from then on. The observation keeps it (D3).
- Review's "name taken" scenario needed a search that covers the name, which a search with the parent's name doesn't. Any search that returned the name now counts (D6).

The same round settled the lookup row's missing foreign key, a settled row after a crash, the tool's argument rules, the four places the mark shows, and searches with quotes.

**Impact of those fixes.** `structural` follows the path's rule in every reader of an observation: preparation, runs and catalogue reads compare the label and `mapping` only. Research's refusal of a held parent-only category is checked before the batch's own entry is returned. The name-taken rule needs only the retained matches, so a partial answer is enough for it.
