# Capability delta

## MODIFIED Requirements

### Requirement: Fillable gaps

Only a missing datasheet, key parameters and Part image SHALL be fillable on an existing Part. A missing manufacturer or supplier Part SHALL be shown in the match question, but SHALL NOT by itself offer fill what's missing. When a decision adds stock to a Part candidate the question showed, the level has a company resolved by its InvenTree key and a code, and a complete read within the Part and that company finds no manufacturer or supplier Part with that code, the outcome SHALL name it as to be created. A lot that names the company only by name, with no confirmed key, SHALL leave the level unresolved, not to be created. Until apply can create it, preparation SHALL plan the lot as before, SHALL NOT block it for that level, and SHALL show the level as not created by this import, as unsupported record changes are shown.

#### Scenario: Only a supplier Part missing

- **GIVEN** an exact candidate Part that lacks only a supplier Part for this supplier
- **WHEN** the match question is asked
- **THEN** it shows the missing supplier Part and offers add stock, but not add stock and fill what's missing.

### Requirement: The match question

A lot with candidates SHALL get one app-owned question, listed in Needs you, quoting the candidates, the keys that matched, the agents' match notes, what the Part is missing and the Part's stock without a batch code, or that it has more stock than Match can list. Its options SHALL be add stock, add stock and fill what's missing (only when a fillable field is missing), new Part, already imported (leave the lot out) and something else. Research and Images for the lot SHALL NOT start while it is open. Several lots with exact matches MAY be offered as one batch question listing each.

#### Scenario: Waiting for the decision

- **GIVEN** a lot with an exact candidate
- **WHEN** the match question is open
- **THEN** Research and Images for that lot stay unstarted, and other lots continue.

#### Scenario: A reel without a batch code

- **GIVEN** a reel matched to CAP-0210, which has stock #1712 with no batch code, and no batch code on the label
- **WHEN** the match question is asked
- **THEN** CAP-0210's candidate shows #1712 as stock without a code, and the operator can choose Add as new stock of CAP-0210 or Already imported

### Requirement: Validation compares the resolved target

Preparation and approval SHALL compare a lot's Match outcome with the Part its stock would actually go to: the existing Part Capture chose, else the Part an earlier run created for the lot's draft, else a Part the run creates. A decided existing Part SHALL be that Part; a clear verdict and an explicit New Part SHALL each take a new Part or the earlier run's Part for the same draft, but not one the New Part's question showed. Records SHALL apply the same rule. For an outcome that recorded manufacturer and supplier Part levels, pass 3 SHALL also read them again, with the company and code the outcome pinned, and SHALL block the lot when an existing one is gone, one to be created now exists, more than one matches, or the read fails. A level recorded as ambiguous SHALL block the lot whatever the read finds, until Match decides the lot again. A level recorded as not applicable or unresolved, and an outcome without levels, such as an operator-chosen Part or a clear verdict, SHALL get no level reads or level findings.

#### Scenario: New Part against an earlier run's Part

- **GIVEN** lots A and B on one draft, A approved so its run created Part 144, and B then decided New Part with 144 among its candidates
- **WHEN** B is prepared
- **THEN** it is blocked until the operator gives B a draft of its own, while B with a clear verdict would add its stock to 144.

#### Scenario: New Part decided before its Part was made

- **GIVEN** a lot decided New Part with 144 among its candidates, and a round that created Part 200 from its draft and was refused its stock
- **WHEN** the lot is corrected and prepared again
- **THEN** its stock is added to 200, and no second Part is created.

#### Scenario: Supplier Part created meanwhile

- **GIVEN** packet B's outcome names its Mouser supplier Part as to be created under RES-0144
- **WHEN** someone adds that supplier Part in InvenTree before preparation
- **THEN** pass 3 blocks packet B as changed, and Check again asks packet B's question again with the supplier Part as existing

#### Scenario: An ambiguous supplier Part becomes one

- **GIVEN** packet B's outcome records its supplier Part as ambiguous, with two Mouser supplier Parts of RES-0144 under its SKU
- **WHEN** someone deletes one of them, or both, in InvenTree and packet B is prepared
- **THEN** pass 3 blocks packet B, and it stays blocked until Match decides packet B again

#### Scenario: A Part the operator chose

- **GIVEN** packet D bound to RES-0144, which the operator chose by its key, and RES-0144 has no Mouser supplier Part
- **WHEN** packet D is prepared
- **THEN** pass 3 reads RES-0144 by its key only, as before, and finds nothing about its manufacturer or supplier Part

#### Scenario: A clear verdict on an earlier run's Part

- **GIVEN** packet E with a clear verdict, on a draft for which an earlier run created Part 144
- **WHEN** packet E is prepared
- **THEN** its stock goes to Part 144 as before, with no level reads and no level findings

## ADDED Requirements

### Requirement: Match settles the manufacturer and supplier Part

A decision that adds stock to a Part candidate the question showed SHALL name the lot's manufacturer Part and supplier Part, each as existing (with its InvenTree key), to be created, not applicable, unresolved, or ambiguous, from complete reads of all that Part's manufacturer Parts and supplier Parts. A read that fails or can't be proved complete SHALL make the search unavailable. A change in either SHALL ask the question again.

#### Scenario: A missing supplier Part under an existing Part

- **GIVEN** packet B, whose draft names Mouser by its InvenTree key with SKU 603-RC0603FR-0710KL, decided as new stock of RES-0144, whose manufacturer Part exists and which has no Mouser supplier Part
- **WHEN** the outcome is recorded and packet B is prepared
- **THEN** the outcome names the manufacturer Part as existing and the supplier Part 603-RC0603FR-0710KL as to be created, the preparation tree says this import doesn't create that supplier Part, and packet B's stock is planned under RES-0144 as before

### Requirement: Each level settles one company and one code

Each level SHALL settle one company and one code: the operator's confirmed identifiers first, then a key a row of the candidate Part confirms. A level SHALL be to be created only when its company is confirmed by its InvenTree key. A level whose keys name no confirmed company, or give competing codes or companies, SHALL be unresolved, SHALL NOT be read as to be created, and SHALL be shown as not settled. The settled company and code SHALL be pinned with the level.

#### Scenario: A part number with no maker

- **GIVEN** packet F, whose only part number is a name with no manufacturer, decided as new stock of RES-0144
- **WHEN** the outcome is recorded and packet F is prepared
- **THEN** the manufacturer Part is unresolved, not to be created, pass 3 reads nothing for it, and the preparation tree says Match couldn't tell which manufacturer Part the lot means

#### Scenario: Two part numbers that both match

- **GIVEN** packet G, whose two ranked part numbers each match a different Yageo manufacturer Part of RES-0144
- **WHEN** packet G is decided as new stock of RES-0144
- **THEN** the manufacturer Part is unresolved as competing, and neither manufacturer Part is chosen

#### Scenario: A supplier named only on the label

- **GIVEN** packet H, photographed with SKU 603-RC0603FR-0710KL and a label naming Mouser, with no supplier chosen by key, decided as new stock of RES-0144, which has no Mouser supplier Part
- **WHEN** the outcome is recorded
- **THEN** the supplier Part is unresolved, not to be created, and the preparation tree says Match couldn't tell which supplier Part the lot means

### Requirement: A preparation shows the levels it validated

The preparation tree SHALL show each lot's manufacturer and supplier Part levels as pass 3 validated them for that preparation, never as Match holds them later. A level finding SHALL block the preparation and SHALL show on that preparation command's issues, since no tree exists for it. A level to be created or unresolved SHALL show as not created by this import and SHALL NOT count as a record the preparation creates.

#### Scenario: Match changes after preparation

- **GIVEN** packet B prepared with its Mouser supplier Part to be created
- **WHEN** someone adds that supplier Part in InvenTree and Check again asks packet B's question again
- **THEN** the earlier preparation's tree still shows the supplier Part as not created by this import

### Requirement: One rule for equal MPNs and SKUs

An MPN or SKU SHALL equal another when the two are the same after Unicode compatibility normalisation, upper-casing and removing whitespace. Match and validation SHALL use that one rule. A read that shows no manufacturer or supplier Part matches SHALL read all the Part's rows, not filter them by one spelling, and SHALL treat a response holding a row of another Part, or of another supplier, as a failed read, even when the response is complete.

#### Scenario: A supplier Part under another spelling

- **GIVEN** packet B, whose draft names Mouser by its InvenTree key with SKU 603-RC0603FR-0710KL, and RES-0144 has a Mouser supplier Part stored as `603-rc0603fr-07 10kl`
- **WHEN** packet B is decided as new stock of RES-0144
- **THEN** the outcome names that supplier Part as existing, and the preparation tree shows no supplier Part to be created

#### Scenario: A complete response with another Part's row

- **GIVEN** packet B decided as new stock of RES-0144, and InvenTree answers the read of RES-0144's Mouser supplier Parts with one complete page holding only a supplier Part of RES-0201
- **WHEN** Match or pass 3 reads the level
- **THEN** the read fails, the search is unavailable or pass 3 blocks the lot as unknown, and the supplier Part is never named as existing or to be created
