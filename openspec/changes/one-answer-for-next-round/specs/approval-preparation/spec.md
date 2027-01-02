# Capability delta

## MODIFIED Requirements

### Requirement: Preparation warning and blocking-issue gate

Blocking issues SHALL prevent preparation and approval and SHALL NOT be dismissible. Review SHALL be prevented only by those about the lot's own facts or its linked photos and files, by its exclusion, by a round that has it or isn't settled, and while the app can't add stock. Warnings (`no_supporting_evidence`, `possible_duplicate_part`) SHALL also block until dismissed with a reason, and a dismissal SHALL apply only while the subject's fact digest is unchanged.

#### Scenario: Dismissal survives restart, not an edit

- **GIVEN** a lot with no supporting evidence
- **WHEN** the warning is dismissed with a reason, the server restarts, and the lot is then edited
- **THEN** the dismissal still applies after restart, and after the edit the warning blocks review again.

#### Scenario: Dismissal refusals

- **GIVEN** a lot with a `no_supporting_evidence` warning
- **WHEN** review is requested before dismissal, or a dismissal names an old fact digest or a blocking code such as `quantity_required`
- **THEN** they are refused with `warning_unresolved`, `stale_issue` and `issue_not_dismissible` respectively.

#### Scenario: Older preparation after the gate

- **GIVEN** an unapproved preparation made before the warning gate for a lot with no supporting evidence
- **WHEN** it is approved
- **THEN** approval is refused until the warning is resolved.

#### Scenario: Stock image still to be chosen

- **GIVEN** a lot whose only problem is that no stock image is chosen
- **WHEN** the operator marks it reviewed and then prepares it
- **THEN** the review is saved, and the preparation is refused with `stock_image_required`.
