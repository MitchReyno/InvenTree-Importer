# Capability delta

## ADDED Requirements

### Requirement: An answer form goes with its question

In the panel of the lot open in Review, an answer form SHALL stay while it holds an unsaved answer. With none, it SHALL go once Processing reads that its question is no longer open, and the focus, if it was in the form, SHALL go to the lot's heading.

This holds until Review takes a newer batch, which waits while an answer is unsaved. The lot is then opened again, without the form.

#### Scenario: Discarding an answer to a closed question

- **GIVEN** an answer typed for a question that has since closed, and no newer batch waiting
- **WHEN** the operator discards it
- **THEN** the form goes, and the focus is on the lot's heading

#### Scenario: Discarding an answer to an open question

- **GIVEN** an answer typed for a question that is still open, and no newer batch waiting
- **WHEN** the operator discards it
- **THEN** the form stays, empty and ready for another answer

#### Scenario: Processing can't be read

- **GIVEN** an answer form with nothing typed
- **WHEN** no Processing read is available
- **THEN** the form stays
