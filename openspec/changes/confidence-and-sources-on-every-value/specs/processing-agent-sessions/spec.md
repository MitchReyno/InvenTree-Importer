## ADDED Requirements

### Requirement: Every agent value carries a confidence level

Every value an agent gives SHALL carry one confidence level, High, Medium or Low: an observation's readings, each candidate, the maker and the NSN of Examine's identity, each of Examine's facts that has a value, each catalogue value of a Research proposal, and each identity value of Research's identity amendment. The server SHALL refuse an agent's value with no level or with any other uncertainty label.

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

### Requirement: Values name their own sources

Each value of an Examine output MAY name its own sources from among the sources its proposal relies on: observations of its lot, evidence versions, notes and answers. Each value of Examine's identity, and a quantity that has a value, SHALL name at least one. The server SHALL refuse a value naming a source its proposal does not rely on, and an identity or facts record relying on an observation of another lot.

#### Scenario: Quantity with no source

- **GIVEN** an Examine session with a lot of one bag
- **WHEN** it publishes the lot's facts with a quantity naming no source, and then again with the quantity naming a photo and a condition naming none
- **THEN** the first is refused with a correctable validation result naming the quantity's sources, and the second is accepted.

#### Scenario: A source the record does not rely on

- **GIVEN** an Examine session publishing a lot's facts
- **WHEN** the date code names an observation that the record does not list among its relied-on sources, and then again with the observation listed
- **THEN** the first is refused with a correctable validation result naming the source, and the second is accepted.

#### Scenario: Another lot's observation

- **GIVEN** an Examine session with lots A and B
- **WHEN** it publishes lot A's facts relying on an observation of lot B
- **THEN** the record is refused naming the observation.

### Requirement: A Research value may cite a listed web page

A Research value MAY cite a web page that its proposal lists among its own sources. The server SHALL refuse a value citing a web page the proposal does not list. A web page SHALL stay a source the agent reported and SHALL NOT be a relied-on source.

#### Scenario: A web page behind one value

- **GIVEN** a Research session that read a manufacturer's datasheet page and lists it among its proposal's sources
- **WHEN** it proposes a frequency citing that page, and a tolerance citing a page the proposal does not list
- **THEN** the frequency's source is accepted and shown as reported by the agent, and the proposal is refused naming the tolerance's source.

### Requirement: A field an agent could not determine

Examine's facts SHALL be able to say that a field could not be determined, with why and with no value or confidence level.

#### Scenario: Illegible date code

- **GIVEN** a lot whose date code is scratched off
- **WHEN** Examine publishes the lot's facts with the date code not determined, saying the code is scratched off
- **THEN** the record is stored with the reason and no date code value, and a later facts record for the lot that gives a date code supersedes it.

## MODIFIED Requirements

### Requirement: Typed stage outputs

For `/7` sessions, each agent stage SHALL publish only its own output kind: `examine-identity/2` and `examine-facts/1` for Examine, `research-identity/1` and `research/1` (each with match notes) for Research, and `images/1` for Images. Research MAY publish `research-identity/1` in identify mode and in any later mode. An `examine-facts/1` SHALL hold any of quantity, packaging, date code, condition and NOS signals, and a quantity with a value SHALL state its basis; a field the identity holds SHALL be refused in it. Earlier profiles keep publishing their existing proposal versions. The server SHALL refuse a proposal of another kind, or carrying fields the stage or its mode may not propose.

#### Scenario: Images can't research

- **GIVEN** an Images session
- **WHEN** it proposes a category or description
- **THEN** the proposal is refused with a correctable validation result naming the disallowed fields.

#### Scenario: An identity field among the facts

- **GIVEN** an Examine session with a lot whose maker it read from a logo
- **WHEN** it publishes the lot's facts with a maker, and then again with only a date code
- **THEN** the first is refused with a correctable validation result naming the field, and the second is accepted.
