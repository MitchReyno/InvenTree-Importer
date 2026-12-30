# Changes to an existing Part

**Purpose** — Check what a `/5` plan may change on a Part InvenTree already has, and what stops each change.

**Include** — New parameter values, added company parts, the reads before each write and how each settles.

**Exclude** — Use [effect rules](effects.md) for what every effect shares, gaps fills included.

## Steps

A `/5` plan's `existingPartChanges` holds what its lots change on Parts InvenTree already has (`effects/existing-part-changes.ts`). There are three kinds, all admitted as `existing_part_change`:

- `parameter_change` gives a parameter that has a value a new one. It expects the row and the exact value the operator was shown.
- `add_manufacturer_part` and `add_supplier_part` expect the Part to have none of that company. The company may be a draft of that role, and a supplier part may name a manufacturer part the same run adds.

Each change is planned once, however many lots ask for it, and needs a stock line on the Part. They run after the creates and gaps fills, and before stock.

## The re-read

Just before each write the executor checks what the change expects. Preparation uses the same functions (`effects/parameter-change.ts`, `effects/company-part-target.ts`, `effects/company-part-absence.service.ts`), so the two can't disagree.

| Read                              | Conflict                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------- |
| The Part, before a parameter      | `part_locked`: InvenTree refuses a locked Part's parameters                   |
| The template                      | `parameter_value_refused`: it would refuse the value, or store it differently |
| The Part's parameters             | `existing_value_changed`, or `parameter_missing` once the row is gone         |
| The company, before its part      | `company_role_missing`: it is no longer a manufacturer, or supplier           |
| The Part, before a company part   | `part_not_purchaseable`: InvenTree refuses its company parts                  |
| The Part's parts from the company | `manufacturer_part_present` or `supplier_part_present`, whatever its number   |

A conflict is final for its run and sends nothing; the run goes on. The result's `existing_record` names what InvenTree holds instead, unless that read was over the 64 KiB the journal keeps. A supplier part whose manufacturer part conflicted is ruled out with it (`not_sent_because`).
A lock doesn't stop company parts, which InvenTree lets a locked Part have. `/5` gaps fills make the lock and template checks too.

A list is read up to 512 KiB, as in preparation (`performListRead`), so a Part that passed there can be read again. It proves something is there from any page, and that nothing is there only when it is complete. InvenTree answers 400, not an empty list, for a deleted Part, a company without the role or a Part that isn't purchaseable. The company and the Part are read first, so the last two are named. Any reply but a 200 stops the run and leaves the step to resume.

## Settling

All three follow [the rules every effect does](effects.md#a-refused-write-and-a-create-with-no-retained-record). A refused change is over, and the stock is still added. A lost parameter change is checked by its row, and a value that differs can be kept. A lost company part takes the operator's answer, and naming a lost manufacturer part lets its supplier part go on.

What a round changed counts as done in the lot's next one ([claims](claims.md#what-an-earlier-round-changed-on-an-existing-part)).

InvenTree has no conditional update, so an edit or addition made between the re-read and the write is overwritten, or added beside. The window is one request long.
