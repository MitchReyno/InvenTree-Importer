# Change proposal

## Problem and intended outcome

A lot in Match can be left with a question no answer is accepted for, and with nothing that will ask it afresh. A lot the operator identified can also lose those identifiers, or gain ones they never gave.

No lot in Match should be stuck on a question that can't be answered, and each lot's identifiers should keep their right owner.

## Change identity and linked items

- Canonical change name: `keep-match-lots-answerable`.
- Fixes [#1584](https://github.com/MitchReyno/InvenTree-Importer/issues/1584), [#1605](https://github.com/MitchReyno/InvenTree-Importer/issues/1605), [#1324](https://github.com/MitchReyno/InvenTree-Importer/issues/1324), [#1325](https://github.com/MitchReyno/InvenTree-Importer/issues/1325), [#1828](https://github.com/MitchReyno/InvenTree-Importer/issues/1828), [#1829](https://github.com/MitchReyno/InvenTree-Importer/issues/1829), [#1830](https://github.com/MitchReyno/InvenTree-Importer/issues/1830), [#1810](https://github.com/MitchReyno/InvenTree-Importer/issues/1810), [#1831](https://github.com/MitchReyno/InvenTree-Importer/issues/1831), [#1856](https://github.com/MitchReyno/InvenTree-Importer/issues/1856), [#1861](https://github.com/MitchReyno/InvenTree-Importer/issues/1861), [#1880](https://github.com/MitchReyno/InvenTree-Importer/issues/1880), [#1899](https://github.com/MitchReyno/InvenTree-Importer/issues/1899), [#1909](https://github.com/MitchReyno/InvenTree-Importer/issues/1909), [#1910](https://github.com/MitchReyno/InvenTree-Importer/issues/1910), [#1936](https://github.com/MitchReyno/InvenTree-Importer/issues/1936), [#1764](https://github.com/MitchReyno/InvenTree-Importer/issues/1764), [#1817](https://github.com/MitchReyno/InvenTree-Importer/issues/1817), [#1962](https://github.com/MitchReyno/InvenTree-Importer/issues/1962), [#1963](https://github.com/MitchReyno/InvenTree-Importer/issues/1963), [#1972](https://github.com/MitchReyno/InvenTree-Importer/issues/1972) and [#1973](https://github.com/MitchReyno/InvenTree-Importer/issues/1973).
- Planned, once its design is agreed: [#1948](https://github.com/MitchReyno/InvenTree-Importer/issues/1948).
- Related changes: [`drop-stale-amendments`](../archive/2026-12-30-drop-stale-amendments/) dropped stale amendments merged into an identity, and this change extends its rule to the one that opened a question.

## Current behavior and evidence

- An amendment that conflicts with a lot's identity opens a question without joining the identity. When it goes stale, answers are refused (`questionAmendmentCurrent`), but Match's sweep looks only at amendments in the identity (`driftedLots`), so nothing asks again until someone uses Check again (#1584).
- Check again is refused while an amendment's question holds. It asks only about the amendment that opened it, so it also refuses while another amendment is stale, though answers are refused too (#1605).
- A New Part decision moves an operator's lot off an existing Part onto an empty draft, and Match then reads the operator's identifiers from that draft (#1324).
- A lot that loses all its photos counts as the operator's, and `operatorKeysNow` then takes every key of its latest search as theirs, Examine's and a note's included (#1325).
- An operator's correction of a lot Examine identified is lost in the same way (#1830). One the operator withdraws can leave its lot stuck, drop what Research found since, or stay in force (#1828). An MPN they take back stays theirs when Research read the same (#1829).
- Research can replace an MPN the operator gave with a closer one, with no question, when they drafted its manufacturer or the lot is on an existing Part (#1831). It can replace their manufacturer with one whose name only agrees (#1856), also one only on the draft of a lot Examine identified (#1861). When Examine reads such a lot again, or the amendment the draft agreed with goes stale, Match drops what the draft confirmed until the next edit (#1880). When only an alias of Examine's still gives a confirmed MPN, the lot's MPN is lost (#1909). Match's read leaves out an MPN whose manufacturer they drafted (#1810).
- A question about a lot on an existing Part offers add stock only for Parts the search found, so the operator can't keep the Part they chose (#1936). A lot they decided is asked about again when it first gets photos (#1948).
- A lot left out as already imported stays so when the round that claimed it ends without adding it (#1764), or when the photos it was answered for leave (#1817).
- Match offers an inactive Part without saying so (#1962). A lot moved off its Part and back during a search isn't offered it (#1963). Images doesn't follow the image of a Part the operator chose (#1972). A lot's Result and its question name its Part differently (#1973).
- Found while tracing these: a lot asked about as already added is searched again on every sweep once its round is over, for as long as InvenTree can't be read. No issue recorded it.

## Scope and non-goals

In scope: which amendments must be current for a lot's question, in answers, Check again, the sweep and settlement; telling sessions of a drop; the sweep's loop above; where an operator lot's identifiers come from; when an operator's correction stands; what a question offers a lot on an existing Part, and says of an inactive one; and how long Already imported holds.

Out of scope: which outputs Match's reads treat as current; a stale base identity, which Examine publishes again; retrying a search by itself once InvenTree can be read again, which Check again does today.

## Reuse and dependency assessment

This changes rules inside Match, so external packages don't apply. It reuses the sweep, `staleAmendments`, `requestSearch`, the drop notice and the brief entry of `drop-stale-amendments`, and Match's stored requests.

## Capabilities

### New capabilities

None.

### Modified capabilities

- `processing-match`: a question goes with the amendment that opened it, an operator's identifiers survive a New Part decision, a question offers the Part the lot is on, and an inactive Part is offered as one.
- `processing-agent-sessions`: the notice of a dropped amendment covers one that only opened a question.

## Impact and dependencies

Intake server (Match, and the preparation's tree) and the words of Match's Result. Review's messages about a Part that was lost, and how the page words an answer, follow it. No migration or contract change.

## Open decisions and assumptions

Whether a decision outlives new photos until Examine's reading contradicts it (DA-8), which takes some questions away.
