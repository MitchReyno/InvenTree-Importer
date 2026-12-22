## MODIFIED Requirements

### Requirement: Stage sessions get only live groups' instructions

For sessions whose input is `/7`, the batch's saved instructions SHALL reach the session, in its brief and through its inbox, only for the batch and for evidence groups that are not retired. A sealed brief keeps what it sealed; a later ungroup reaches the session through its current view.

#### Scenario: Group ungrouped before a session starts

- **GIVEN** a batch with an instruction saved for an evidence group that the operator then ungroups
- **WHEN** a `/7` Research session is queued or replaced for one of its lots
- **THEN** neither its brief nor its inbox holds the group's instruction, and the batch's own instruction reaches it.

#### Scenario: Earlier attempt's pending instruction

- **GIVEN** an earlier attempt with an unacknowledged instruction for a group the operator has since ungrouped
- **WHEN** a `/7` attempt is queued on the same lineage
- **THEN** that instruction is withdrawn and never given to the `/7` session, and stays in the history if the earlier attempt was given it.

#### Scenario: Pending instruction withdrawn

- **GIVEN** a `/7` session that has not yet read an instruction for an evidence group
- **WHEN** the operator ungroups the group
- **THEN** the session is never given the instruction, isn't woken for it and doesn't show it in its history, while instructions it was already given stay there.

### Requirement: Configurable VM evidence delivery

Tool-capable VM sessions SHALL support `INTAKE_VM_EVIDENCE_DELIVERY` with values `inline` and `file`. Unset or empty SHALL select `file`; any other value SHALL be refused before launching a turn. The development launcher and standalone relay SHALL forward the selected mode to the tool worker. The development launcher SHALL also forward the selected mode to the session coordinator. When that coordinator's mode is `file`, the 8 MiB run image budget SHALL NOT count or withhold images the guest stages as files. When the mode is `inline`, that budget SHALL still apply. A coordinator without a VM bridge SHALL keep the budget. Routes without VM file tools SHALL retain their existing delivery.

#### Scenario: File delivery

- **GIVEN** a tool-capable Claude or Codex VM session configured for file delivery or with an unset or empty setting
- **WHEN** an authorized image fetch succeeds
- **THEN** the guest applies the digest rules in [Guest-staged evidence matches the delivered image](../shared-vm-execution/spec.md#requirement-guest-staged-evidence-matches-the-delivered-image) and saves the delivered bytes in an owner-only temporary file and returns its path, source and rendition metadata, and instructions to open it with the provider's image/file tool, with no inline image bytes.
- **AND** the file is removed when the turn ends, and the response instructs the agent to fetch again on later turns and cite source metadata rather than the temporary path.
- **AND** the image is delivered even when the run's 8 MiB image budget is already spent.

#### Scenario: Inline compatibility

- **GIVEN** a tool-capable VM session with the setting explicitly set to inline
- **WHEN** an image fetch succeeds
- **THEN** its existing inline image and staged-file metadata are returned.
- **AND** an image that would pass the remaining 8 MiB run budget is withheld.

#### Scenario: Refused or unavailable image

- **GIVEN** either delivery mode
- **WHEN** the fetch is refused or returns metadata only
- **THEN** no file is created and the result is unchanged.
- **AND** a digest mismatch or failed file write returns no successful file result.

#### Scenario: Oversized inline image becomes a bounded file result

- **GIVEN** a delivered image whose base64 representation exceeds the Codex frame limit
- **WHEN** file mode stages it
- **THEN** the returned metadata and path fit the existing transport limit without losing the delivered bytes or citation metadata, including across repeated fetches.

#### Scenario: Staging cannot establish a new citation after a failed delivery

- **GIVEN** a tool-capable VM worker fetching a version outside the manifest for the first time, in either delivery mode
- **WHEN** the file write, digest check, provider-facing response write or confirmation of that write fails
- **THEN** a subsequent proposal citing that version is refused even if the prepared photo appears in history.
- **AND** a later confirmed delivery can authorize that version under the existing citation rules; a failed repeat fetch does not revoke an earlier valid delivery.

#### Scenario: Staging a legacy-format preview

- **GIVEN** a pairing that negotiated evidence release confirmation
- **WHEN** a reply's envelope labels its image format `legacy`, or carries a preview without a delivered digest
- **THEN** the guest refuses it before exposing the image or confirming release, and stages nothing.

### Requirement: Typed stage outputs

Each agent stage SHALL publish only its own output kind: `examine-identity/2` and `examine-facts/1` for Examine, `research-identity/1` and `research/1` (each with match notes) for Research, and `images/1` for Images. Research MAY publish `research-identity/1` in identify mode and in any later mode. An `examine-facts/1` SHALL hold any of quantity, packaging, date code, condition and NOS signals, and a quantity with a value SHALL state its basis; a field the identity holds SHALL be refused in it. The server SHALL refuse a proposal of another kind, or carrying fields the stage or its mode may not propose.

#### Scenario: Images can't research

- **GIVEN** an Images session
- **WHEN** it proposes a category or description
- **THEN** the proposal is refused with a correctable validation result naming the disallowed fields.

#### Scenario: An identity field among the facts

- **GIVEN** an Examine session with a lot whose maker it read from a logo
- **WHEN** it publishes the lot's facts with a maker, and then again with only a date code
- **THEN** the first is refused with a correctable validation result naming the field, and the second is accepted.
