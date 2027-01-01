## MODIFIED Requirements

### Requirement: Step page pattern

Each step page SHALL show the step's outputs: readings, sources, crops or matches. Corrections on the page apply to every lot that used that output. Each page SHALL show its questions. Match is an app step and SHALL have no session drawer. Each agent step SHALL show its sessions, with a session drawer that holds the status timeline, the open questions and chat. Step pages SHALL link values to Review and evidence to Capture rather than editing lots themselves.

#### Scenario: Correct a reading

- **GIVEN** Examine shows a handwriting reading used by one lot
- **WHEN** the operator corrects it
- **THEN** the correction shows as “Your edit”, the affected lot is marked for re-examination, and other lots are unchanged.

#### Scenario: Session drawer

- **GIVEN** a running session on a step page or the Overview
- **WHEN** the operator opens it
- **THEN** a drawer shows its status timeline, its open questions and a chat, and closing it with Close, Esc or a click on the dimmed page returns to the page.

### Requirement: Inventory step page

Processing › Inventory SHALL follow the step page pattern. Its main column lists each lot's Part match and why, a side-by-side comparison for each open Inventory clarification about a lot (such as possible duplicate stock), built from the retained question and Review's records, and location and company matches linking to Review › Records. Fields the retained data doesn't hold SHALL read "Not known" rather than being invented.

A batch whose Examine lead input is `bench-intake-input/7` SHALL show Processing › Match in place of the Inventory step. A batch whose lead input is earlier than `/7`, or that has no lead under a configuration that doesn't seal `/7`, SHALL keep the Inventory step, as its pipeline does; a batch with no lead under a configuration that seals `/7` SHALL show Match.

#### Scenario: Duplicate stock question

- **GIVEN** Inventory asked whether a tube is existing stock #1712
- **WHEN** the operator opens Processing › Inventory
- **THEN** the comparison shows this batch's Part, location and quantity, and the InvenTree record's fields read "Not known" until questions carry the existing record (BI-015)

#### Scenario: Retained batch keeps Inventory

- **GIVEN** a batch whose lead input is `/6`, with an Inventory question open, a batch with no Examine lead under a configuration that doesn't seal `/7`, and a `/7` batch
- **WHEN** the operator opens Processing for each
- **THEN** the `/6` batch shows the Inventory step with its question answerable, the batch with no lead shows the Inventory step, and the `/7` batch shows Match instead.

## ADDED Requirements

### Requirement: Processing › Match

For a batch whose effective pipeline version is `/7` (its lead's input, or its configuration when it has no lead), Processing SHALL have a Match step listing each lot with what it matched by, its result (exact, possible, already imported, identifying, decided, new) and what runs in which mode, with an Answer for open match questions and Check InvenTree again. Match has no sessions, so its step page SHALL show the match question and candidates where other steps show a session drawer.

#### Scenario: A batch mid-way

- **GIVEN** a batch with one exact match awaiting an answer, one reel identifying and one lot decided as add stock
- **WHEN** the operator opens Processing › Match
- **THEN** the three rows read "Research and Images wait for you", "Research identifying · Images waits" and "Research skipped · stock photo".

### Requirement: Images step shows proposed crops

Processing › Images SHALL show each lot's proposed crops as the app's renderings of the Images recipes, each with its role (Part image, stock image, extra), source, region, adjustments and flags, and SHALL offer confirming them, asking Images to redo one, and cropping in Capture. Nothing SHALL be attached until confirmed.

#### Scenario: Confirm images

- **GIVEN** an Images proposal with a Part image, a stock image and an extra flagged soft
- **WHEN** the operator confirms the Part image and the stock image
- **THEN** both become derived versions selected for the Part and the stock, and the extra stays unselected.

### Requirement: Sessions show the lots they serve

Session rows and session pages SHALL name the lots a session serves, such as "Research · 3 lots: …", and each lot's status SHALL come from its lot job.

#### Scenario: A three-lot session

- **GIVEN** a Research session serving three lots, one of them waiting on Match
- **WHEN** the operator opens the Agents list
- **THEN** the row reads "Research · 3 lots" with their labels, and the waiting lot shows as waiting.

### Requirement: The brief on the session page

A `/7` session's page SHALL show the brief it started from as the first, collapsible item of its conversation, with the operator's corrections marked as theirs. Sessions from earlier inputs, which had no brief, SHALL keep showing their opening as today.

#### Scenario: See what Research started from

- **GIVEN** a `/7` Research session that started after a reading correction and an answered question
- **WHEN** the operator opens its page
- **THEN** the first item summarises Examine's findings, the operator's facts and the questions already asked, and expanding it shows the correction.
