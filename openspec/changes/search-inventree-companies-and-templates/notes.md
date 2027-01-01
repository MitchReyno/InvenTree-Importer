# Notes

## Scope and review bar

- **Scope:** the nine pickers that choose an existing manufacturer, supplier or parameter template; the two list reads behind them; reading a choice into the batch.
- **Non-goals:** ordering and tie rules (#1516), the mapping picker, and Research.
- **Blocking:** a problem a real operator can reach in normal use, and any issue of Medium or above that this introduces.

## Departures and open items

- The shared part of the pickers is a component, `CataloguePicker`, not the hook first planned. Both pickers render the same control, so a hook would have left that copied.

- The batch lists a company or template it has read twice only once, as categories already are: the latest read, or the one chosen.

- Capture's template picker lists only the batch's templates a Part can use. It listed every one before, and the server refused the rest on save.

- **#1849** (pre-existing, Medium): the category parameter mapping pickers are empty in a new batch until a mapping is read by its ID.

- **#1850** (pre-existing, Low): a lot's own Part, location and supplier pickers in Capture list only records read by ID.

## Self-review before round 1

- Searched for every picker over companies or templates: `companyChoices`, `companiesFor`, `partTemplates`, `templateChoices` and each `<ChoicePicker`. Nine are converted. `useIdentityAnswer`'s "Which manufacturer" chooses between companies of one name the batch already read, so it stays. Capture's lot fields are #1850.
- Tried: text typed in the form while a read runs (kept); a second pick while the first is read (the later wins); a parameter row removed mid-read (its lock ends); two pickers reading at once (the form unlocks after the last); a company read twice, or read in an earlier target; the replaced record offered back (excluded); a template disabled or a role removed since the list was read (refused, with the earlier choice kept).
- Found and fixed: the fake's own front door test refused the new manufacturer list, and now covers both lists. Saves and the "take the newer value" controls stayed enabled during a read, which would then have replaced what they set.

## Round 1 (Codex, on df1c3816d)

Three blocking, three not. All fixed.

- Controls that act during a read: the self-review had fixed two forms, and four more had the same gap (`CompanyEditor`, `ProposedCompanyEditor`, `TemplateEditor`, `NewParameter`). Design D2 now states the rule. Checked against every form with `onReading`: `PartEditor`'s category move and `CatalogueDraftEditor`'s parent had it too, before this change, and follow it now. `DraftOffers`, `PartDecision`, `useIdentityAnswer` and Capture's form already did.
- A record InvenTree no longer offers could still be picked from the list loaded earlier, when searched by its ID.
- After a failed search the picker said only the batch's records were listed, when those loaded earlier were too. The category picker said so before this change.
- Two fixtures: a batch the server would refuse, and a typed ID answered `not_requested` in place of `not_found`.
