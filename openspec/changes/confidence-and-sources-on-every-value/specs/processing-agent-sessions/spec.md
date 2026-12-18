## ADDED Requirements

### Requirement: Every agent value carries a confidence level

Every value an agent gives SHALL carry one confidence level, High, Medium or Low: an observation's readings, each candidate, the maker and the NSN of Examine's identity, each Examine fact that has a value, each catalogue value of a Research proposal, and each identity value of Research's identity amendment. The server SHALL refuse an agent's value with no level or with any other uncertainty label.

#### Scenario: A reading without a level

- **GIVEN** an Examine session recording an observation
- **WHEN** it gives the markings with no confidence level, and then again with Medium
- **THEN** the first call is refused with a correctable validation result naming the missing level, and the second is recorded.

### Requirement: Confidence says nothing about sources

Whether a value's sources conflict SHALL NOT be a confidence level, and a reading the operator entered or corrected SHALL carry no level.

#### Scenario: Sure of a value whose sources conflict

- **GIVEN** a Research session with a datasheet giving 16 MHz and a distributor page giving 12 MHz
- **WHEN** it proposes 16 MHz at High with the distributor's value as an alternative
- **THEN** the proposal is accepted, the value is High, and its sources are reported as conflicting.

### Requirement: Values cite their own sources

Each Examine value MAY cite its own sources: observations of its lot at their current revision, evidence versions, notes and answers the session was given. Each value of Examine's identity, and a quantity fact that has a value, SHALL cite at least one. A value's sources SHALL pass the checks a proposal's sources pass: delivered to the session, current, and not removed. A value an agent derived from other values SHALL cite what those values cite.

#### Scenario: Quantity with no source

- **GIVEN** an Examine session with a lot of one bag
- **WHEN** it publishes a quantity fact with no source, and a condition fact with no source
- **THEN** the quantity fact is refused with a correctable validation result naming its sources, and the condition fact is accepted.

#### Scenario: Another lot's observation

- **GIVEN** an Examine session with lots A and B
- **WHEN** it publishes lot A's date code citing an observation of lot B
- **THEN** the fact is refused naming the observation.

### Requirement: A Research value may cite a listed web page

A Research value MAY cite a web page that its proposal lists among its own sources. The server SHALL refuse a value citing a web page the proposal does not list.

#### Scenario: A web page behind one value

- **GIVEN** a Research session that read a manufacturer's datasheet page and lists it among its proposal's sources
- **WHEN** it proposes a frequency citing that page, and a tolerance citing a page the proposal does not list
- **THEN** the frequency's source is accepted, and the proposal is refused naming the tolerance's source.

### Requirement: Value sources are relied on

Every source a value cites SHALL also be among its proposal's relied-on sources, so it is checked and kept current as they are. The server SHALL refuse a proposal with a value source it does not rely on.

#### Scenario: A source cited but not relied on

- **GIVEN** an Examine session publishing a lot's date code
- **WHEN** the fact's value cites an observation that the fact does not list among its relied-on sources, and then again with the observation listed
- **THEN** the first is refused with a correctable validation result naming the source, and the second is accepted.

#### Scenario: An outdated observation revision

- **GIVEN** an observation the operator has edited since the session read it
- **WHEN** the session publishes a fact citing the observation at its earlier revision
- **THEN** the fact is refused as stale and nothing is stored.

### Requirement: Examine's facts fit a batch

The limit on a lead session's proposals SHALL be counted for each lot, over proposals that are not superseded. A superseded fact or retired identity SHALL NOT count and SHALL NOT appear in the job's proposal list.

#### Scenario: Thirty-three lots

- **GIVEN** a batch of 33 lots whose lead has published an identity and five facts for each
- **WHEN** it publishes each fact once more with a corrected value
- **THEN** every publish is accepted, and the batch's processing snapshot is read within its size limit and lists one fact for each lot and field.

### Requirement: A field an agent could not determine

An Examine session SHALL be able to publish a fact that says it could not determine the field, with why and with no value or confidence level. It SHALL be stored and superseded as any fact is.

#### Scenario: Illegible date code

- **GIVEN** a lot whose date code is scratched off
- **WHEN** Examine publishes the date code as not determined, saying the code is scratched off
- **THEN** the fact is stored with its reason and no value, and a later date code fact for the lot supersedes it.

## MODIFIED Requirements

### Requirement: Typed stage outputs

For `/7` sessions, each agent stage SHALL publish only its own output kind: `examine-identity/2` and `examine-fact/1` for Examine, `research-identity/1` and `research/1` (each with match notes) for Research, and `images/1` for Images. Research MAY publish `research-identity/1` in identify mode and in any later mode. An `examine-fact/1` SHALL name one of quantity, packaging, date code, condition or NOS signals; a field the identity holds SHALL be refused as a fact. Earlier profiles keep publishing their existing proposal versions. The server SHALL refuse a proposal of another kind, or carrying fields the stage or its mode may not propose.

#### Scenario: Images can't research

- **GIVEN** an Images session
- **WHEN** it proposes a category or description
- **THEN** the proposal is refused with a correctable validation result naming the disallowed fields.

#### Scenario: A fact for an identity field

- **GIVEN** an Examine session with a lot whose maker it read from a logo
- **WHEN** it publishes an `examine-fact/1` naming the maker, and then one naming the date code
- **THEN** the first is refused with a correctable validation result naming the field, and the second is accepted.
