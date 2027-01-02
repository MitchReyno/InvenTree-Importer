# processing-match Specification

## Purpose

The Match step decides, before research or photo work is spent, whether each lot is already in InvenTree or in another unapproved batch, asks the operator when it might be, and sets what Research and Images do. It searches deterministically and records why each candidate matched.

## Requirements

### Requirement: Deterministic search by strong keys

Match SHALL search InvenTree (Parts, manufacturer Parts, supplier Parts and stock) through the Match search reads (see inventory-target-protection), and this app's unapproved lots in other batches, within the configured actor, target and target context, using every strong key of the lot's current identity: an MPN or type with a manufacturer, an NSN, an IPN or SKU read from a label, or a candidate Part's stock with the label's batch code. Each candidate SHALL record the keys that matched.

#### Scenario: Exact match

- **GIVEN** a lot identified as RC0603FR-0710KL by Yageo, and InvenTree Part RES-0144 with that manufacturer Part
- **WHEN** Match searches
- **THEN** it records RES-0144 as an exact candidate matched by MPN and manufacturer.

#### Scenario: Stock known only by NSN

- **GIVEN** a lot with NSN 5961-01-123-4567 and InvenTree stock tagged `nsn:5961-01-123-4567`, the importer's canonical form, whose Part has no matching MPN
- **WHEN** Match searches
- **THEN** it finds the stock by its tag, resolves its Part, and records that Part as a candidate matched by NSN.

#### Scenario: InvenTree unavailable

- **GIVEN** the InvenTree read fails
- **WHEN** Match searches
- **THEN** the lot's match state says the search couldn't run, Research and Images do not start, and the step offers Check again.

### Requirement: Import reference lookup

When a lot's identity becomes stable, before any identify-mode Research, Match SHALL look up its generated import reference (`bi1:<source>:<contribution>`) in this app's approvals of that contribution. One whose run holds a live claim on the lot SHALL be a hit, whatever became of its stock. A stock read by PK SHALL report the status of any known output. The reference SHALL detect duplicates only, never as a strong identity key. A hit SHALL open the match question and hold Research and Images.

#### Scenario: Stock this app created

- **GIVEN** a house-numbered lot whose import reference an earlier approval already created as stock
- **WHEN** its identity becomes stable
- **THEN** Match records an original-contribution hit and opens its question, and identify-mode Research doesn't start.

#### Scenario: Approved but no stock now

- **GIVEN** a lot whose original contribution was approved in a run the operator may read, and whose stock can still be sent, is uncertain, or was later deleted
- **WHEN** Match looks it up
- **THEN** it is still an original-contribution hit that links the earlier run and reports its stock status, and no stage runs for the lot.

#### Scenario: Stock an earlier run never made

- **GIVEN** a lot whose earlier run has settled, with its stock refused by InvenTree
- **WHEN** Match looks it up
- **THEN** it is no hit, because that run's claim is released, and the lot is searched as any other.

### Requirement: Original-contribution hits

An import reference hit SHALL be an original-contribution hit, not an identity candidate. Its question SHALL offer only already imported (leave the lot out) and, when the operator may read the earlier run, inspecting or recovering it, never new Part or add stock, and no Research or Images SHALL run for the lot. The lot SHALL stay ineligible for another stock approval while that claim is live, as preparation's contribution history requires.

#### Scenario: Hit on an approved contribution

- **GIVEN** a lot whose original contribution an earlier round the operator may read approved, and still claims
- **WHEN** Match's question for it opens
- **THEN** it links the earlier run and offers already imported, and no stage is queued for the lot.

### Requirement: Earlier-run details follow run access

An original-contribution hit SHALL block the lot across the whole target. Its question and any pass-3 finding SHALL link the earlier run and report its stock status only when the operator may read that run; otherwise it SHALL say only that the contribution was already approved.

#### Scenario: Hit from another actor

- **GIVEN** a lot whose original contribution was approved by another actor, or under a target context since rotated
- **WHEN** its question opens
- **THEN** the lot is blocked and the question says the contribution was already approved, with no run link or stock status.

### Requirement: Already imported is a Match decision

Already imported on an original-contribution hit SHALL be recorded on the Match decision, not as a Capture exclusion, and Review and Changes SHALL show the contribution as already approved.

#### Scenario: Answered already imported with no stock

- **GIVEN** that question, where the earlier approval created no stock
- **WHEN** the operator answers already imported
- **THEN** the answer is recorded on the Match decision, Review shows the contribution as already approved, and the Capture exclusion guard and approval history are unchanged.

### Requirement: When Match searches

Match SHALL search after Examine's stable identity when it has a strong key (a lot without one is identified first, as the pipeline's "Identify first when nothing can be searched" requires), after each identity amendment the app applies that yields searchable keys, when a session adds an alias as a match note in a proposal that isn't an amendment, and when the operator asks to check again.

#### Scenario: Alias found during research

- **GIVEN** a lot decided as new, with Research running in full mode
- **WHEN** Research's match note adds the cross-reference 1N914
- **THEN** Match searches with it, and a new candidate pauses Research and opens a match question.

### Requirement: Lots the operator adds

In a batch with a `/7` lead, or with no lead under a configuration that seals `/7`, a lot the operator adds without evidence for Examine SHALL enter Match from its operator-entered identifiers once they are confirmed: after the import reference lookup, with a strong key Match searches, and without one it asks the operator as for an unresolved identification, without identify-mode Research. Pass 3 SHALL gate it like any other `/7` lot.

#### Scenario: Note-only lot after the lead finishes

- **GIVEN** a `/7` batch whose lead has finished, and an operator-added lot with only a note, a confirmed MPN and a confirmed manufacturer
- **WHEN** they are confirmed
- **THEN** the confirmed identifiers become the lot's revisioned operator identity, Match searches with them, Research and Images can then be claimed after a clear verdict or a decision that runs them, and preparation runs pass 3 for the lot.

### Requirement: When Match doesn't search

A lot still awaiting its first identify-mode amendment SHALL NOT be searched remotely for a match-note alias. Unresolved and replacing amendments, including any match notes they carry, SHALL open app-owned match questions, under the lot's Match lock, instead of a key search.

#### Scenario: Replacing amendment

- **GIVEN** a lot whose Research amendment says the markings decode to a different part
- **WHEN** it is published
- **THEN** a question opens and no remote key search runs until the question is resolved.

### Requirement: Verdicts and sufficiency

Match SHALL give each lot a verdict: no match, exact (a strong key and the manufacturer agree), possible (a weak key or partial agreement) or duplicate (the same generated import reference, or the candidate Part's stock with the same batch code). For a candidate Part it SHALL list what InvenTree is missing: datasheet, the category's key parameters, Part image, manufacturer Part, and supplier Part for this supplier. InvenTree refuses to list the manufacturer and supplier Parts of a Part it doesn't mark purchaseable. For such a Part Match SHALL NOT ask for them, SHALL still search and give its verdict, and the question SHALL say they weren't checked, showing them neither as missing nor as present.

#### Scenario: What the Part is missing

- **GIVEN** an exact candidate Part with an image and manufacturer Part but no datasheet and two key parameters empty
- **WHEN** Match records it
- **THEN** it lists "datasheet" and the two parameters as missing.

#### Scenario: A Part that isn't purchaseable

- **GIVEN** a candidate Part made in-house, which InvenTree doesn't mark purchaseable
- **WHEN** Match searches for a lot that has it as a candidate
- **THEN** the question offers the Part with its other gaps, and says its manufacturer and supplier Parts weren't checked.

### Requirement: Fillable gaps

Only a missing datasheet, key parameters and Part image SHALL be fillable on an existing Part. A missing manufacturer or supplier Part SHALL be shown in the match question, but SHALL NOT by itself offer fill what's missing or produce an effect.

#### Scenario: Only a supplier Part missing

- **GIVEN** an exact candidate Part that lacks only a supplier Part for this supplier
- **WHEN** the match question is asked
- **THEN** it shows the missing supplier Part and offers add stock, but not add stock and fill what's missing.

### Requirement: The match question

A lot with candidates SHALL get one app-owned question, listed in Needs you, quoting the candidates, the keys that matched, the agents' match notes and what the Part is missing. Its options SHALL be add stock, add stock and fill what's missing (only when a fillable field is missing), new Part, already imported (leave the lot out) and something else. Research and Images for the lot SHALL NOT start while it is open. Several lots with exact matches MAY be offered as one batch question listing each.

#### Scenario: Waiting for the decision

- **GIVEN** a lot with an exact candidate
- **WHEN** the match question is open
- **THEN** Research and Images for that lot stay unstarted, and other lots continue.

### Requirement: Match questions are pinned

A match question SHALL be pinned to the lot's match revision and the candidates it quotes. While a newer search for the lot is requested and not yet settled, or after it has replaced the question, an answer SHALL be refused and nothing queued from it. Match questions are app questions; the non-blocking rule for agent questions doesn't stop them holding Research and Images.

#### Scenario: Candidates changed before the answer

- **GIVEN** an open match question quoting RES-0144
- **WHEN** a new search adds RES-0201 and replaces the question, and the operator then answers the old one
- **THEN** the answer is refused and Needs you shows the new question.

### Requirement: Match waits are recorded

The stages a lot's match state holds SHALL be recorded with it and checked whenever a stage is claimed, resumed, started or replaced. An inbox item other than the `match` item that delivers a mode SHALL NOT resume a waiting stage. A search SHALL run outside the transaction that requested it and settle only if it is the lot's latest search request; a committed request SHALL still run after a restart.

#### Scenario: Unrelated message while waiting

- **GIVEN** a Research session paused in identify mode while its match question is open
- **WHEN** the operator sends it a chat message
- **THEN** the message stays pending, the session stays parked, and it resumes when the decision's mode arrives.

#### Scenario: Identity changed during a search

- **GIVEN** a search running on a lot's identity revision 3
- **WHEN** Examine republishes the identity as revision 4 before the search settles
- **THEN** the revision 3 result is discarded and Match searches again on revision 4.

#### Scenario: Search result after a replacing question

- **GIVEN** a Check again in flight on a lot
- **WHEN** a replacing amendment opens its question, and the search result then arrives
- **THEN** the result is discarded, the question stays open, and Check again waits until it is resolved.

#### Scenario: Searches settle out of order

- **GIVEN** two searches on the same identity, the second requested by Check again
- **WHEN** the second settles before the first
- **THEN** the first result is discarded when it arrives.

### Requirement: Add stock needs an InvenTree Part

The match question SHALL offer add stock, and add stock and fill what's missing, only for a candidate with an InvenTree Part. A candidate that is only another unapproved lot SHALL be shown as a competing lot, with the other options.

#### Scenario: Candidate only in another batch

- **GIVEN** a lot whose only candidate is an unapproved lot in another batch, with no InvenTree Part
- **WHEN** the match question is asked
- **THEN** it shows the other lot as competing and offers new Part, already imported and something else, but not add stock.

### Requirement: Decisions set stage modes

The operator's decision SHALL set the lot's target and its stages' modes: new Part (Research full, Images full); fill what's missing (Research for the missing fields only, or skipped when only the Part image is missing; Images stock, with a Part image only if the Part has none); add stock (Research skipped; Images as for fill); already imported (the lot left out).

#### Scenario: Only the Part image missing

- **GIVEN** an exact candidate whose only gap is its Part image
- **WHEN** the operator chooses add stock and fill what's missing
- **THEN** Research is skipped, and Images runs for the stock images and the Part image.

#### Scenario: Add stock

- **GIVEN** the decision "add stock to RES-0144", whose Part already has an image
- **WHEN** it is recorded
- **THEN** no Research session runs for the lot, Images runs for stock images only, and the lot targets RES-0144.

### Requirement: Decisions reach a paused identify lot

A paused identify-mode Research lot SHALL receive its decision's mode, or have its membership closed when Research is skipped, keeping its identity amendment. The session SHALL close only when no member needs it.

#### Scenario: One lot skipped

- **GIVEN** a Research session identifying lots A and B
- **WHEN** lot A is decided as add stock
- **THEN** lot A's membership closes with its amendment kept, and the session keeps identifying lot B.

### Requirement: A decision binds only its lot

When lots share a draft Part and one is decided as add stock to an existing Part, the decision SHALL relink only that lot, in the same commit, to the batch's Part subject for that existing Part (reused when one exists), and SHALL leave the other lots on the draft. A later new Part decision SHALL relink that lot back to a draft Part of its own, leaving its peers' bindings unchanged.

#### Scenario: Shared draft, one switch

- **GIVEN** lots A and B sharing a draft Part
- **WHEN** lot A is decided as add stock to RES-0144
- **THEN** A targets RES-0144 and B stays on the draft Part.

#### Scenario: Back to a new Part

- **GIVEN** lot A decided as add stock to RES-0144 while lot C also targets RES-0144
- **WHEN** lot A is decided again as new Part
- **THEN** A moves to a draft Part of its own, and C keeps RES-0144.

### Requirement: A clear search doesn't drop a confirmed target

A clear search that would change a lot's confirmed existing-Part target SHALL open a match question instead of settling silently.

#### Scenario: Clear search after add stock

- **GIVEN** lot A decided as add stock to RES-0144, whose identity is then corrected so the new search finds no candidates, while lot C keeps RES-0144
- **WHEN** the search settles
- **THEN** a match question opens for A; answering new Part moves A to its own draft, and C keeps RES-0144.

### Requirement: Validation before approval

Preparation SHALL rerun Match's search for each selected lot with its final identifiers and import references, against its settled Match outcome (a clear verdict or a decision). The Part an earlier run made for the lot's draft SHALL be covered, but not its stock. The lot SHALL block until the operator decides again when the outcome didn't cover another candidate Part, or a covered Part's stock with its batch code; when an earlier run holds a live claim on it; or when its identity no longer fits.

#### Scenario: Existing Part newly matching

- **GIVEN** a lot with a clear verdict, and an existing Part that then gains the lot's MPN as a manufacturer Part
- **WHEN** preparation runs
- **THEN** pass 3 reports that Part as a candidate the outcome didn't cover, and the lot is blocked.

#### Scenario: Stock the decision already covered

- **GIVEN** a lot decided as add stock to RES-0144 after the question showed stock with its batch code
- **WHEN** pass 3 finds that same stock unchanged
- **THEN** it is not a finding, while stock with the batch code that appeared after the decision blocks the lot.

#### Scenario: Part appears after a clear verdict

- **GIVEN** a lot whose search found no match, so Research and Images ran in full mode without a question
- **WHEN** a Part with its MPN is added to InvenTree before preparation
- **THEN** pass 3 reports the new Part as a finding against the clear verdict, and approval waits for the operator's decision.

#### Scenario: Part created meanwhile

- **GIVEN** a lot decided as a new Part 1N4148W-7-F
- **WHEN** a Part with that MPN is added to InvenTree before preparation
- **THEN** the Ready view shows a blocking item for the lot, and approval waits until the operator decides again.

#### Scenario: The lot's own Part from an earlier round

- **GIVEN** lots A and B on one draft with clear verdicts, and a round that created their Part and was refused A's stock
- **WHEN** A is corrected, and A and B are prepared
- **THEN** neither is blocked by that Part, and each adds its stock to it.

#### Scenario: Another Part beside the lot's own

- **GIVEN** the same lots, and a second Part that then gains their MPN
- **WHEN** A is prepared
- **THEN** it is blocked by the second Part only.

### Requirement: Validation without a searchable key

For a selected `/7` lot the operator decided as new Part with no strong key, pass 3 SHALL record a no-searchable-key validation that checks the retained contribution history and binds that decision. If the lot later gains a strong key, approval SHALL need the normal validation search.

#### Scenario: Unidentified lot imported as new

- **GIVEN** a lot whose identification was unresolved and that the operator decided as new Part
- **WHEN** preparation runs
- **THEN** pass 3 records a no-searchable-key validation bound to that decision, and approval accepts it.

#### Scenario: Strong key after preparation

- **GIVEN** that preparation, not yet approved
- **WHEN** Research adds an MPN and its manufacturer before approval
- **THEN** the identity revision changes, approval refuses the old preparation, and a new preparation runs the normal validation search.

### Requirement: Validation searches are preparation reads

Match's validation searches SHALL be preparation target reads, each with its committed intent and retained result, and an unavailable read SHALL block. Unselected lots SHALL be neither searched nor blocked by this gate.

#### Scenario: Partial selection with retained work

- **GIVEN** a batch with lots A and B, where only A is selected
- **WHEN** the preparation runs
- **THEN** only lot A is searched, and lot B's open match question doesn't block A's preparation.

### Requirement: Validation compares the resolved target

Preparation and approval SHALL compare a lot's Match outcome with the Part its stock would actually go to: the existing Part Capture chose, else the Part an earlier run created for the lot's draft, else a Part the run creates. A decided existing Part SHALL be that Part; a clear verdict and an explicit New Part SHALL each take a new Part or the earlier run's Part for the same draft, but not one the New Part's question showed. Records SHALL apply the same rule.

#### Scenario: New Part against an earlier run's Part

- **GIVEN** lots A and B on one draft, A approved so its run created Part 144, and B then decided New Part with 144 among its candidates
- **WHEN** B is prepared
- **THEN** it is blocked until the operator gives B a draft of its own, while B with a clear verdict would add its stock to 144.

#### Scenario: New Part decided before its Part was made

- **GIVEN** a lot decided New Part with 144 among its candidates, and a round that created Part 200 from its draft and was refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** its stock is added to 200, and no second Part is created.

### Requirement: Unknown validation facts block

Every fact pass 3 records about a lot's target (its image, its datasheet and the key parameters it lacks, with each one's row) SHALL be present, absent or unknown. A plan that depends on an unknown fact SHALL be blocked; unknown SHALL never be read as absent.

#### Scenario: Key parameters can't be established

- **GIVEN** a lot decided fill what's missing for RES-0144 with a confirmed value for its missing template 201
- **WHEN** at preparation RES-0144's category can no longer be read
- **THEN** the lot is blocked, and its confirmed fill is never silently dropped.

### Requirement: Approval checks the latest search

A preparation SHALL record each selected `/7` lot's validation search generation. Approval SHALL refuse it when a newer search for a lot has been requested, settled or not, when the validation read failed, or when a selected lot has no recorded successful validation. An approval that already committed SHALL replay unchanged.

#### Scenario: Check again before approval

- **GIVEN** a prepared batch whose lot passed validation
- **WHEN** the operator asks Match to check that lot again and approves before the search settles
- **THEN** approval is refused until a new validation passes.

#### Scenario: Evidence-free batch prepared before activation

- **GIVEN** a preparation of an evidence-free batch whose selected lot has no recorded successful validation
- **WHEN** the operator approves that preparation
- **THEN** approval is refused, and a fresh preparation after Match is accepted.

### Requirement: Approval checks the lot's Match state

Under the lot's Match lock, approval SHALL refuse a preparation whose `/7` lot has an open match question, a pending amendment, or an identity or outcome revision different from the one pass 3 pinned.

#### Scenario: Amendment published but not yet applied

- **GIVEN** a prepared lot whose Research has just published an amendment that the app hasn't applied yet
- **WHEN** the operator approves
- **THEN** approval is refused until the amendment is applied or its question opens.

#### Scenario: Question opened after preparation

- **GIVEN** a prepared lot whose validation passed
- **WHEN** a replacing amendment opens a question without a search, and the operator approves the original preparation
- **THEN** approval is refused for the open question.

### Requirement: Match state follows the lot's Capture binding

Match SHALL record the lot's Capture binding with each search and each binding decision: its Part subject, the Part it selects, whether the operator added it without evidence, and that lot's draft identifiers. While Capture's binding differs, however it changed, the lot's stages and answers SHALL wait and Match SHALL search the lot again.

#### Scenario: Relinked after a decision

- **GIVEN** a lot decided as add stock to Part A, with Images queued
- **WHEN** Capture binds it to another Part or moves it off every Part
- **THEN** Images waits, Match searches and asks again, and an answer of new Part gives the lot a draft of its own.

### Requirement: Confirming a proposed Part keeps the binding

Confirming a lot's own proposed Part with the identifiers Match searched SHALL preserve its Capture binding for the stage gate, queue scans, drift checks, proposal currentness and answers. Changing identifiers or Parts, or moving a lot onto another lot's draft, SHALL rebind it and request a search. Confirming an identifier absent from the last search or searched with weaker evidence SHALL correct the identity and request a search.

#### Scenario: Confirm all with the searched identifiers

- **GIVEN** an Examine lot cleared by Match on its merged MPN and maker, with Research's proposal published
- **WHEN** the operator confirms its proposed Part with that MPN and maker
- **THEN** Match requests no search, its stages aren't queued again, and Research's proposal stays current.

#### Scenario: A maker added to a weak MPN

- **GIVEN** an Examine lot cleared on its NSN, whose MPN Match searched without a maker
- **WHEN** the operator confirms its proposed Part with that MPN and a manufacturer
- **THEN** the lot's identity becomes the operator's at a new revision and Match searches the MPN with that maker, so pass 3 validates the new keys.

#### Scenario: A correction's last identifier removed

- **GIVEN** an Examine lot whose identity the operator's draft corrected to another MPN, cleared by Match
- **WHEN** the operator removes the draft's manufacturer, so the draft confirms nothing
- **THEN** the correction lapses: the lot's identity moves to a new revision without that MPN and is searched again, and preparation waits for that search.

#### Scenario: Confirmed with another MPN, or another Part

- **GIVEN** that lot on its confirmed draft
- **WHEN** the operator changes the draft's MPN, or sets it to an existing InvenTree Part, or another lot is moved onto that draft
- **THEN** the lot whose binding changed is rebound and searched again.

### Requirement: Choosing an existing Part for an operator lot is a Match decision

For an evidence-free operator lot, the Capture edit selecting an existing Part SHALL record an add-stock decision pinned to its identity revision and key digest in the same transaction, without a remote read. After commit, Match SHALL check contribution history and, if clear, read the selected Part by PK before Images starts. Pass 3 SHALL record an operator-choice validation against retained contributions and the chosen Part by PK without an identity search.

#### Scenario: A selected Part changes before Images

- **WHEN** the operator changes the selected Part while the earlier Part read is in flight
- **THEN** the earlier response cannot start Images. Match reads the newly selected Part. Images requests stock photos and requests a Part photo only if that Part lacks an image.

#### Scenario: Selected Part unavailable at validation

- **WHEN** pass 3 cannot read the chosen Part or finds that it is gone
- **THEN** preparation blocks.

#### Scenario: Selected Part has no image

- **WHEN** the operator selects an existing Part that has no image
- **THEN** the add-stock decision is saved immediately, Research is skipped, and after reading the selected Part, Images requests both a Part photo and stock photos.

#### Scenario: Operator lot on an existing Part

- **GIVEN** an operator lot with no evidence
- **WHEN** the operator sets its Part to RES-0144
- **THEN** Match records add stock to RES-0144 for the lot's identity, nothing is searched, pass 3 makes no list read for it and approval accepts its preparation.

### Requirement: Stage work is sealed with the binding

Each queued `/7` Research or Images attempt SHALL seal the lot's Capture binding with its Match outcome. An attempt works under the binding and outcome of the latest `match` item it applied, or else those it was sealed with. One that works under no Match outcome SHALL NOT start or resume and SHALL NOT hold a place in the slot queue. The same holds for one that works under another binding or outcome revision than the lot's, unless its binding can continue and its session has a `match` item waiting that gives it the lot's current outcome. When Match's search settles, each stage that the outcome runs, and whose current work, finished or not, is under a binding that cannot continue, SHALL be queued again under that outcome. Cancelled or failed work SHALL stay as it is when the search keeps the outcome.

#### Scenario: Operator lot moved between drafts

- **GIVEN** an operator lot on draft A confirming MPN A, cleared by Match, with Research queued
- **WHEN** it is moved to draft B confirming MPN B with its maker, by Review or any other path
- **THEN** Research does not start from the old outcome; Match searches MPN B, and the stages are queued again under the result, sealed with draft B.

#### Scenario: Moved to a draft with the same identifiers

- **GIVEN** an operator lot on a draft, cleared by Match, with Research queued
- **WHEN** it is moved to another draft confirming the same identifiers
- **THEN** the search keeps the outcome and its revision, and Research is queued again sealed with the new draft; the attempt sealed with the old one never resumes.

#### Scenario: New Part that could not be queued

- **GIVEN** a lot decided as add stock, with Images queued, in a batch at its job limit
- **WHEN** the operator answers New Part, whose new Research job doesn't fit
- **THEN** the decision is recorded, the Images attempt sealed under add stock neither starts nor holds a place ahead of other lots' sessions, and the operator can Start the stages once the batch has room.

### Requirement: Outcomes are pinned to their identity

Each Match outcome SHALL record the lot's identity revision and the digest of the key set it was decided for, the keys of the identity's core with match notes' keys left out. A lot stage's claim, resume, Start and replacement, the slot and wake scans, and answers SHALL treat an outcome as in force only while both match the lot's current identity revision and its latest settled search's key set; otherwise the lot SHALL wait for a fresh search.

#### Scenario: Identity changed after a decision

- **GIVEN** a lot decided as New Part, with Images queued
- **WHEN** Examine publishes a new identity for the lot, and before its search settles the Images attempt is claimed
- **THEN** Images waits, and starts only from the outcome the new identity's search records.

#### Scenario: Match note added

- **GIVEN** a cleared lot whose Research publishes a match note adding a key that finds nothing
- **WHEN** Match's search with the note settles
- **THEN** the lot keeps its identity revision and outcome, and the outputs published under it stay current.

### Requirement: No outcome carries across identities

When the identity core changes, settlement SHALL decide afresh among identify, unresolved, clear and a candidates question. A decision SHALL carry forward only within the same identity revision. Research match notes SHALL expire when the identity revision changes, or when Capture rebinds the lot other than by an answer to its match question. The next search SHALL use the new core keys. Decisions, answers and stage starts SHALL use only notes that haven't expired.

#### Scenario: New Part, then a new weak identity

- **GIVEN** a lot decided as New Part
- **WHEN** Examine publishes a new identity for it with no strong key
- **THEN** Research starts in identify mode and Images waits, rather than both running in full under the earlier decision.

#### Scenario: A note from an earlier identity

- **GIVEN** a cleared lot whose full-mode Research note named the cross-reference TK-OLD, and whose search on it found nothing
- **WHEN** an amendment that doesn't cite the note refines the MPN, and InvenTree now has a Part found only by TK-OLD
- **THEN** the new identity's search leaves TK-OLD out, and no question about that Part is asked.

#### Scenario: New operator identifiers

- **GIVEN** an operator lot decided as add stock on its confirmed MPN
- **WHEN** the operator confirms another MPN that finds the same Part
- **THEN** Match asks again rather than recording the earlier decision for the new identifiers.

#### Scenario: Accepting the Part a note found

- **GIVEN** a match question on a Part found only by a Research note's key
- **WHEN** the operator answers add stock, or add stock and fill what's missing
- **THEN** the note stands, the stages that answer runs may start, and Check again searches the note's key and keeps the decision.

#### Scenario: Unlinked after accepting

- **GIVEN** that decision
- **WHEN** the operator moves the lot to another Part, or off every Part
- **THEN** the lot's stages wait, and its next search leaves the note's key out.

### Requirement: One key derivation

Every source of identifiers (Examine's match notes, Research's amendment aliases and match notes, and the operator's confirmed identifiers) SHALL map an identifier kind to Match's key by one rule, and admission of identity work and the search SHALL use the same key builder and the same bound. A house or distributor number SHALL be searched as a SKU alongside a strong key, but SHALL NOT make a lot searchable alone.

#### Scenario: House number in a full-mode note

- **GIVEN** a cleared lot whose InvenTree Part holds the supplier SKU TK-1N4148
- **WHEN** Research publishes a full-mode match note naming TK-1N4148 as a house number
- **THEN** Match searches with it, finds the Part and asks, and Images waits.

#### Scenario: House number alone

- **GIVEN** a reel whose label carries only the house number TK-1N4148
- **WHEN** Examine publishes its identity with that number
- **THEN** Research identifies the lot first, since the house number alone can't find a Part.

### Requirement: Operator-confirmed identifiers stand

A Research amendment SHALL NOT change an identifier the operator confirmed. An amendment whose MPN or manufacturer differs from the operator's, even a more specific MPN, SHALL open a conflict question instead of being merged.

#### Scenario: More specific MPN on an operator lot

- **GIVEN** an operator lot with the confirmed MPN 1N4148 and its manufacturer
- **WHEN** Research's amendment names 1N4148W-7-F
- **THEN** a conflict question opens and the merged identity keeps 1N4148.

### Requirement: A stale match note leaves the lot in Match

A Research output whose match note gave the lot a search key SHALL still go stale when what it relies on changes, and its session SHALL be told. While its note is valid for the lot's identity revision and Capture binding, its being stale SHALL NOT hold the lot's stages, refuse an answer to the lot's match question or block validation, and its keys SHALL still be searched.

#### Scenario: Quantity edited after a note

- **GIVEN** a cleared lot whose Research output added the cross-reference 1N914 and relies on the quantity
- **WHEN** the operator changes the lot's quantity
- **THEN** the output is stale and its session is told, Research and Images may still run, Check again still searches 1N914, and Research can publish again.

#### Scenario: Quantity edited while the note's question is open

- **GIVEN** a match question on a Part found only by that note's key
- **WHEN** the operator changes the quantity and then answers new Part
- **THEN** the answer is accepted and the lot's stages may run.

### Requirement: What a lot is doesn't rely on its quantity

A Research identity amendment SHALL NOT rely on the lot's quantity. The server SHALL refuse one that names it, as correctable, naming the field to remove.

#### Scenario: Amendment naming the quantity

- **WHEN** Research publishes an amendment whose relied-on fields include `quantity`
- **THEN** it is refused, naming that field, and the same amendment without it is accepted and stays current when the quantity changes.

### Requirement: Research match notes only add keys

A new `research/1` SHALL add its match notes' keys to its lot's search and SHALL remove none. A key the lot already has at the same strength, however it is spelled, SHALL record no identity work and request no search. A key the output leaves out SHALL still be searched until the notes expire. An output going stale before its note is applied SHALL NOT lose its keys. A new key past what the lot can hold SHALL be refused as correctable, naming the limit.

#### Scenario: A name left out

- **GIVEN** a lot decided as new Part after Research's note 1N914 found a Part
- **WHEN** Research publishes again naming only 1N4448, which finds nothing
- **THEN** Match searches both names, keeps the decision and asks nothing.

#### Scenario: The same names again

- **GIVEN** a cleared lot whose note named 1N914
- **WHEN** Research publishes again naming 1n914
- **THEN** the output is stored, nothing is searched, and Research can publish again at once.

#### Scenario: A house number that is a supplier's SKU

- **GIVEN** a lot searched with TK-1N4148 as a house number
- **WHEN** Research publishes a note naming TK-1N4148 as a SKU
- **THEN** Match searches again with it as a SKU, which can find a Part alone.

#### Scenario: A new name that finds a Part

- **WHEN** Research publishes again with a new name that finds another InvenTree Part
- **THEN** Match searches it and asks the operator about that Part.

#### Scenario: Stale before it is applied

- **GIVEN** an output with a new name, relying on the quantity, waiting to be applied
- **WHEN** the operator changes the quantity
- **THEN** the output is stale and its session is told, and the name is still searched.

### Requirement: An operator's identifiers stay their own

On a lot the operator added, Match SHALL keep the identifiers they confirmed apart from the keys Research adds. Once a decision puts the lot on an existing Part, those identifiers SHALL stay the lot's core keys, and a note's key SHALL NOT become the operator's.

#### Scenario: A note while filling what's missing

- **GIVEN** an operator's lot decided as add stock and fill what's missing on the Part its MPN found
- **WHEN** Research publishes a note with a cross-reference that finds nothing
- **THEN** the decision stays in force, and Check again keeps it.

### Requirement: A stale amendment leaves the identity

When an amendment merged into a lot's identity goes stale while the identity it was merged into is current, Match SHALL drop it from the identity and search again without it, with no action from the operator. Check again, and a correction by the operator that still stands, SHALL also leave it out. Amendments that are current SHALL stay. When the identity it was merged into is stale too, the identity published next SHALL start without it, and Match SHALL NOT start a search on its own before then.

#### Scenario: Evidence behind an amendment deleted

- **GIVEN** a cleared lot whose merged amendment cites a document that Examine's identity doesn't
- **WHEN** the operator deletes that document
- **THEN** the lot is matched again on Examine's identity alone, and its stages then follow that match.

#### Scenario: One of two amendments goes stale

- **GIVEN** a lot whose identity has two amendments, neither relying on the other
- **WHEN** the first alone goes stale
- **THEN** the lot is matched again with the second still merged.

#### Scenario: Stale during a search

- **GIVEN** a Check again in flight on a lot
- **WHEN** its amendment alone goes stale before the search settles
- **THEN** the lot is matched again without the amendment.

### Requirement: A lot waits until it is matched without its stale amendment

From when a merged amendment goes stale until the lot has been matched again without it, the lot's Research and Images SHALL wait, its match question SHALL NOT be answered and validation SHALL refuse it. Where the new match lets Research run, it SHALL then be able to amend the identity again.

#### Scenario: An amendment waiting to be applied

- **GIVEN** a lot whose amendment gave an MPN that Examine's identity didn't, and a second amendment from its Research that isn't applied yet
- **WHEN** the first goes stale and is dropped, which changes what the identity says
- **THEN** the second is superseded, and Research can publish it again on the new identity.

#### Scenario: An amendment waiting while what the identity says stays the same

- **GIVEN** a lot with two merged amendments giving the same identifiers, and a third that isn't applied yet
- **WHEN** the first alone goes stale, and is dropped before the third is reached
- **THEN** the third is still applied, because the identity it was built on says the same.

#### Scenario: A waiting amendment reached before the drop

- **GIVEN** that lot, with the first stale but not dropped yet
- **WHEN** the server comes to apply the third
- **THEN** the third is superseded, and Research is told in a turn that it wasn't applied, even when its work had finished
- **AND** the first is still dropped, and Research can publish the third again.

#### Scenario: Research that began with the dropped amendment had finished

- **GIVEN** a lot with two merged amendments giving the same identifiers, whose Research began with both and has finished
- **WHEN** the first goes stale and is dropped
- **THEN** Research stays finished with its output, in the same session, and is told of the drop there
- **AND** when its group had failed after it finished, its output still counts, whichever of the drop and the recovery comes first.

### Requirement: Placeholder part numbers identify nothing

Match SHALL NOT use a placeholder supplier part number as a key, whether a lot, a proposal or InvenTree holds it, and SHALL NOT count two equal ones as agreement.

#### Scenario: Placeholder in InvenTree

- **GIVEN** a Part in InvenTree whose supplier part number is a placeholder, and a lot whose label was read as the same text
- **WHEN** Match searches
- **THEN** the number finds nothing, and the lot is searched by its other keys

### Requirement: The identity revision follows what the identity says

A lot's identity revision SHALL advance only when what its identity says changes: its MPN, manufacturer, aliases with their kinds, or which of them could not be determined, an operator's SKU counting as an alias. Which proposal, stage or operator gave a value, and match notes other than aliases, SHALL NOT count. A lot that keeps its revision SHALL keep Research's match notes.

#### Scenario: The same identifiers from a new identity

- **GIVEN** a lot at identity revision 3 whose identity gives MPN 74HC00 by Texas Instruments
- **WHEN** Examine's identity replaces a stale one with the same MPN, manufacturer and aliases
- **THEN** the lot stays at revision 3, and its outcome stays in force

#### Scenario: The same identifiers after a note's Part was accepted

- **GIVEN** a lot decided as add stock on a Part only Research's match note found
- **WHEN** Examine publishes the same MPN, manufacturer and aliases again
- **THEN** Match still searches the note's key, the decision stays in force, and nothing is asked

#### Scenario: The same identifiers at a higher confidence

- **GIVEN** a lot at identity revision 3 whose current identity gives MPN 74HC00 at Low
- **WHEN** Examine publishes the same MPN, manufacturer and aliases with the MPN at High
- **THEN** the new identity is stored, the lot stays at revision 3, and its outcome stays in force

#### Scenario: The operator confirms Examine's identifiers

- **GIVEN** a lot at identity revision 3 from Examine's identity
- **WHEN** the operator confirms the same MPN and manufacturer
- **THEN** the lot stays at revision 3

#### Scenario: The operator corrects the MPN

- **GIVEN** a lot at identity revision 3 whose operator identity gives MPN 74HC00
- **WHEN** the operator corrects the MPN to 74HCT00
- **THEN** the lot moves to revision 4, and outputs published under revision 3 are no longer current

#### Scenario: The operator changes only a SKU

- **GIVEN** a lot at identity revision 3 whose operator identity gives MPN 74HC00 and supplier SKU 296-1563-5-ND
- **WHEN** the operator changes the SKU to 296-1564-5-ND
- **THEN** the lot moves to revision 4

#### Scenario: A new alias

- **GIVEN** a lot at identity revision 3
- **WHEN** an amendment merged by the app adds the alias SN74HC00N
- **THEN** the lot moves to revision 4, and Match searches again

#### Scenario: Changed and changed back

- **GIVEN** a lot at identity revision 3 giving MPN 74HC00
- **WHEN** its identity changes to 74HCT00 and later back to 74HC00
- **THEN** the lot moves to revision 4 and then 5, and outputs published under revision 3 stay not current
