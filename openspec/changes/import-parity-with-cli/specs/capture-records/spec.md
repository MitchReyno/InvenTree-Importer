## ADDED Requirements

### Requirement: Capture lot stock details

Each lot SHALL hold its own stock details:

- batch, up to 100 characters;
- stock tags;
- packaging kind and seal state (`sealed`, `unsealed`, `resealed`, `opened`, `partially opened`, `damaged`);
- condition (`ok`, `unopened`, `attention`, `damaged`, `quarantined`);
- notes;
- unit price, an exact decimal with an ISO 4217 currency;
- an approximate-quantity mark.

Each SHALL keep selection modes and immutable history as quantity does. Tags, packaging and batch MAY have batch defaults.

#### Scenario: Set a lot's batch and packaging

- **GIVEN** a lot with no stock details
- **WHEN** the operator sets batch `8231` and packaging `Tube` with seal `sealed`
- **THEN** both are retained as new selections with the operator as actor, and the lot reads them back exactly.

#### Scenario: Price without currency

- **GIVEN** a lot
- **WHEN** a unit price `0.35` is set with no currency and no batch default currency
- **THEN** the edit is refused with `price_currency_required`, and nothing is retained.

#### Scenario: Price finer than InvenTree stores

- **GIVEN** a lot
- **WHEN** a unit price `0.1234567` AUD is set
- **THEN** the edit is refused with `price_too_precise`, because InvenTree keeps six decimal places and would round it, and nothing is retained.

#### Scenario: Trailing zeros in a price

- **GIVEN** a lot
- **WHEN** a unit price `1.50` AUD is set
- **THEN** it is retained as `1.5` AUD.

### Requirement: Stock edits keep values saved meanwhile

Each field a stock edit sends SHALL carry the value it was edited from, its base. An accepted edit SHALL NOT change a field, or a default, away from a value other than its base: the server SHALL refuse the whole edit with `stock_field_changed`, naming the fields, and retain nothing. A field already holding the value sent SHALL write nothing. Added tags SHALL merge with the tags as they stand only while tags were only added since their base.

#### Scenario: A value saved since the edit began

- **GIVEN** a lot whose tags were read as inherited, and a Confirm that then saves tags `NOS`
- **WHEN** an edit setting tags `spares` arrives with its base the inherited tags
- **THEN** it is refused with `stock_field_changed` naming `tags`, and the lot keeps `NOS`.

#### Scenario: A Confirm after a tag was removed

- **GIVEN** a tag Confirm shown while the lot's tags were `NOS`, `x1`, and the operator then sets the tags to `NOS`
- **WHEN** the Confirm adds `surplus`
- **THEN** it is refused with `stock_field_changed`, and `x1` does not come back.

### Requirement: Stock details follow a split or merge

A split SHALL give each child the lot's own stock details. A merge SHALL keep each stock detail every merged lot agrees on, and mark the others unknown for the operator to choose. Neither SHALL carry the approximate-quantity mark, since the counts the operator types are exact.

#### Scenario: Split a priced lot

- **GIVEN** a lot with batch `8231` and a unit price of `0.35` AUD
- **WHEN** the operator splits it in two
- **THEN** each child has batch `8231` and a unit price of `0.35` AUD.

#### Scenario: Split a lot marked approximate

- **GIVEN** a lot whose quantity is marked approximate
- **WHEN** the operator splits it, typing each child's count
- **THEN** no child is marked approximate.

#### Scenario: Merge lots that disagree on a price

- **GIVEN** two lots with batch `8231`, one priced at `0.35` AUD and one without a price
- **WHEN** the operator merges them
- **THEN** the merged lot has batch `8231` and an unknown price.

### Requirement: Capture stock tags

A lot's stock tags SHALL merge with the batch default tags, dropping case-insensitive duplicates. An NSN tag SHALL be stored as `nsn:dddd-dd-ddd-dddd` from any spacing or prefix spelling of 13 digits, and any other NSN SHALL be refused.

#### Scenario: NSN normalised

- **GIVEN** a lot
- **WHEN** the operator adds the tag `NSN: 5961 00 123 4567`
- **THEN** it is stored as `nsn:5961-00-123-4567`, and a 12-digit NSN is refused with `nsn_invalid`.

#### Scenario: Default and lot tags merge

- **GIVEN** batch default tags `NOS` and lot tags `nos, surplus`
- **WHEN** the lot's effective tags are read
- **THEN** they are `NOS` and `surplus`.

### Requirement: Capture catalogue drafts

A batch SHALL hold drafts for new catalogue records, as it holds new locations and suppliers:

- a category, under an existing category or another category draft;
- a parameter template with name, units, choices and checkbox, and no units on a checkbox;
- a link from a template, existing or drafted, to a category, existing or drafted;
- a manufacturer company.

Drafts SHALL be retained with revision checks and immutable history. A draft no lot uses SHALL be left out of preparation, not deleted.

#### Scenario: Category under a drafted parent

- **GIVEN** a draft category "Memory" under existing category "Integrated Circuits"
- **WHEN** the operator drafts "EPROM" under "Memory"
- **THEN** both drafts are retained, and "EPROM" names "Memory" by its draft identity.

#### Scenario: Draft cycle refused

- **GIVEN** draft categories A under B
- **WHEN** the operator sets B's parent to A
- **THEN** the edit is refused with `category_draft_cycle`.
