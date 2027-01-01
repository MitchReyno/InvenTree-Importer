# capture-batch-settings Specification

## Purpose

Make batch settings and human capture context visible together without compromising retained defaults, overrides or safe editing.

## Requirements

### Requirement: One visible Batch settings panel

Capture SHALL expose one Batch settings panel with title, optional batch notes, a single Default location, supplier, prepared order context, Shared part tags and Custom instructions. It SHALL remove Quantity mode, Note relates to, Batch human note and Capture tags mode from this panel. Per-lot reviewed quantity correction SHALL remain available outside the panel. Settings SHALL use concise reusable inputs without separate settings navigation buttons.

#### Scenario: Open Capture

- **GIVEN** a retained batch with defaults and a lot-specific override
- **WHEN** Capture opens
- **THEN** one Batch settings panel exposes the simplified settings, labels inherited locations and identifies overrides without merging lots; Quantity mode is absent from the panel and per-lot reviewed quantities remain accessible.

#### Scenario: Optional batch and order notes

- **GIVEN** an editable batch with no current batch note
- **WHEN** Add batch notes is activated below the title, text is entered and then hidden
- **THEN** the multiline text autosaves and remains available on reopening; Remove retires the current text through a revision without deleting history. The prepared Add order notes control refers to separate order-scoped text, never a Part or lot note.

#### Scenario: Custom instructions label

- **GIVEN** retained Batch instructions
- **WHEN** the panel opens after upgrade
- **THEN** the same instructions and scope appear as Custom instructions, retaining their provenance and existing processing-consumption limitations.

### Requirement: Explicit retained settings and context

Valid editable settings SHALL autosave to retained application state with loaded-revision comparison and truthful acknowledgement, replacing the panel's normal Save/Discard controls. Supplier, date, tags, notes and default intent SHALL retain provenance and per-lot overrides. Human context and inferred values MUST NOT silently become approved effects. Calendar dates and exact quantities/PKs SHALL retain their existing string representations. Invalid drafts, conflicts and uncertain saves SHALL remain recoverable without silent rebasing or automatic command replay.

#### Scenario: Reload after acknowledged save

- **GIVEN** settings with a supplier observation, date, tags, retained exact quantities and explicit lot overrides
- **WHEN** valid edits receive autosave acknowledgement and the page reloads
- **THEN** the same values, identities and inheritance appear, saved status corresponds to the acknowledged revision, and Review distinguishes context and proposals from approved effects.

#### Scenario: Conflict or unconfirmed save

- **GIVEN** a dirty settings panel and a newer server revision or a lost acknowledgement
- **WHEN** autosave is refused or cannot be confirmed
- **THEN** local inputs remain intact and dirty navigation remains guarded; the UI exposes conflict or uncertainty and explicit reconciliation/exact retry, without automatic rebase, partial-success claim or newly keyed retry.

#### Scenario: Change a default with existing explicit overrides

- **GIVEN** an inheriting lot and an explicitly located lot or Part/group
- **WHEN** the batch default changes
- **THEN** only fallback effective locations change, overrides remain visible and affected review/processing freshness is reconciled before use.

#### Scenario: Fast edits while a save is in flight

- **GIVEN** one immutable settings request is in flight
- **WHEN** further valid edits occur before it is acknowledged
- **THEN** newer edits remain visible and unsaved until a later serialized request uses the acknowledged revision; an older response or socket refresh cannot overwrite them or mark them saved.

#### Scenario: Invalid or interrupted input

- **GIVEN** a blank required title, incomplete date or ongoing text composition
- **WHEN** the debounce or blur boundary is reached
- **THEN** invalid/incomplete input is retained with validation feedback and no invalid command is sent; composed text is not truncated by autosave.

### Requirement: Evidence-based responsive placement

Capture SHALL default to evidence on the left and settings on the right. It SHALL remove the editable Physical lots and Part proposals panes and the persistent subject-editor chrome. It MAY show a read-only Proposed lots glance in the settings column, giving each lot's name and state, and its agent's latest status line when agent sessions exist, with a link to Review. It SHALL use the design-system tokens in both themes, and keep the three evidence actions, the groups and a compact stage hierarchy. Narrow layouts SHALL reflow without horizontal overflow of the page or loss of drafts. Current requested field behaviour overrides obsolete earlier layout controls.

#### Scenario: Select a layout after comparison

- **GIVEN** the original Capture composition and representative synthetic content
- **WHEN** the revised view is checked at desktop, 360px/390px and native 200% zoom
- **THEN** it follows the two-column hierarchy by default, stacks accessibly on narrow screens, preserves draft/focus continuity and records any necessary deviation; no new right-versus-top layout experiment is required.

#### Scenario: Capture no longer exposes subject panes

- **GIVEN** a batch containing retained physical lots and shared Part proposals
- **WHEN** Capture opens
- **THEN** neither editable Physical lots nor Part proposals panes nor their persistent editor chrome appear, while all retained subjects and evidence links remain intact.

#### Scenario: Access editing after removing panes

- **GIVEN** a retained subject or legacy subject deep link
- **WHEN** the operator needs manual creation/editing, exact quantity correction or existing-Part choice
- **THEN** Review provides the existing scoped actions and pinned subject context; navigation honours dirty drafts and Capture evidence actions do not depend on a removed queue selection.

#### Scenario: Read-only lots glance

- **GIVEN** a batch with proposed lots
- **WHEN** Capture shows the Proposed lots glance
- **THEN** each lot shows its name and state (and its agent's latest status line when sessions exist) without any edit control, and selecting a lot opens it in Review.

### Requirement: Connected editing and independent transport health

Settings SHALL disable and grey editable fields when the scoped application connection is unavailable, preserving drafts and uncertain requests until explicit reconciliation. Fresh authenticated HTTP fallback SHALL permit editing despite a socket failure. Target unavailability SHALL independently disable remote catalogue operations. Availability and recovery SHALL be explained beyond colour.

#### Scenario: API disconnect during a save

- **GIVEN** an edited panel with a pending or unconfirmed command
- **WHEN** the application connection becomes unavailable
- **THEN** fields are disabled, the pending state is explained and local text/request identity remain retained in the mounted session; reconnection does not blindly replay or declare success.

#### Scenario: Socket-only failure

- **GIVEN** a fresh scoped HTTP connection and unavailable live updates
- **WHEN** the app uses fallback polling
- **THEN** settings remain editable and autosave still requires HTTP acknowledgement; no second socket or socket mutation protocol is introduced.

#### Scenario: Target failure with a healthy application

- **GIVEN** the application API is healthy but the configured target is unavailable
- **WHEN** the operator edits a batch title or searches locations
- **THEN** title autosave remains available while remote search shows unavailable, preserving prior selections rather than reporting an empty catalogue.

### Requirement: New batches start from app-level defaults

Creating a batch SHALL copy the app-level default location, default supplier, Auto tags value and new-batch instructions saved at that moment into its first settings revision, in the same transaction as the creation. The instructions SHALL become its first whole-batch Custom instructions, attributed to the creating actor. Later changes to the app-level values SHALL NOT change existing batches.

#### Scenario: Defaults applied at creation

- **GIVEN** a saved default location, no default supplier, Auto tags on and new-batch instructions
- **WHEN** a batch is created
- **THEN** its Batch settings show that location as inherited, no supplier, Auto tags on and the instructions as Custom instructions, all at its first revision

#### Scenario: Settings changed after creation

- **GIVEN** a batch created with default location A
- **WHEN** the app-level default changes to B
- **THEN** the existing batch still inherits A, and only newer batches start with B

### Requirement: Unresolvable defaults are left out

A default location or supplier that no longer exists in InvenTree SHALL be left out of a new batch, and the batch SHALL record why, so Capture can say so.

#### Scenario: Missing default location

- **GIVEN** a saved default location that no longer exists in InvenTree
- **WHEN** a batch is created
- **THEN** the batch has no default location, and Capture says the saved default wasn't found

### Requirement: A waiting settings draft stays at its own save's revision

When a save in the settings panel is confirmed by an exact retry, a draft waiting behind it SHALL be sent at the revision that save made, not at any later revision the answer shows, so it never overwrites a change made in between.

#### Scenario: Another change between a save and its retry

- **GIVEN** instructions whose save was applied but not confirmed, a changed title waiting behind them, and a change saved elsewhere since
- **WHEN** the operator retries the instructions
- **THEN** the title is sent at the revision the instructions made, and is refused as a conflict instead of overwriting the other change

### Requirement: Purchase order settings

Batch settings SHALL offer **Create a purchase order** directly below the supplier, off in a new batch. On, it SHALL show the order number, purchase date and order notes, and two choices: **Receiving** (receive the lots, or only link their stock) and **Lots without a supplier part number** (link without a line, ask for a number, or use a placeholder). A new choice SHALL start as receive and link without a line. Turning it off SHALL keep every value. While no order is on, an app that can't make orders SHALL keep the setting disabled, say that it isn't set up to make them, and offer a disabled preview of the order number, date and notes kept with the batch. An order that is already on SHALL show there as it does elsewhere, so that it can be turned off, and preparation SHALL block with `order_unavailable` while it is on.

#### Scenario: Turn it on

- **GIVEN** a batch with a supplier
- **WHEN** the operator turns on Create a purchase order
- **THEN** the order fields and both choices show, set to receive and link without a line, and the save is kept

#### Scenario: No supplier

- **GIVEN** a batch marked No supplier, or with none chosen
- **WHEN** the operator turns it on
- **THEN** the setting is saved, and the panel says that the order needs a supplier

#### Scenario: Turned off and on

- **GIVEN** an order set to link only, with a number and notes
- **WHEN** the operator turns the setting off and on again before any round
- **THEN** the same number, notes and choices show

#### Scenario: App that can't make orders

- **GIVEN** an app that only reads InvenTree
- **WHEN** the panel shows a batch with no order on
- **THEN** the setting can't be turned on, and the panel says that the app isn't set up to make purchase orders

### Requirement: Order number and date choices

The order number and purchase date SHALL each offer Auto, None and Manual, Auto first. Auto and None SHALL send no value, and the panel SHALL say so for Auto. A manual number longer than the 64 characters InvenTree keeps SHALL be refused beside the field.

#### Scenario: Auto sends nothing

- **GIVEN** an order whose number is Auto
- **WHEN** the panel shows it
- **THEN** it says that no number will be sent unless one is entered

#### Scenario: Number too long

- **GIVEN** a manual order number of 65 characters
- **WHEN** the operator leaves the field
- **THEN** it is not saved, and the field says that InvenTree keeps 64

### Requirement: Settings of an order already made

Once a round has made the order, Batch settings SHALL show its InvenTree number as a link, and its supplier, order number and date as text that can't be edited. **Create a purchase order** SHALL NOT be turned off while the order exists and isn't cancelled, lost or returned, by a read made for that save. An order the operator kept as found, though it differs, SHALL NOT hold any of these. Receiving and Lots without a supplier part number SHALL stay editable, for later rounds.

#### Scenario: Order made

- **GIVEN** a batch whose first round made PO-0012
- **WHEN** Batch settings opens
- **THEN** PO-0012 links to InvenTree, and its supplier, number and date can't be edited

#### Scenario: Order cancelled or deleted in InvenTree

- **GIVEN** a made order that someone cancelled or deleted in InvenTree, as a later read showed
- **WHEN** the operator turns the setting off and on
- **THEN** the batch plans a new order, and the earlier round is unchanged

#### Scenario: InvenTree can't be read

- **GIVEN** a made order, and an InvenTree that doesn't answer
- **WHEN** the operator turns the setting off
- **THEN** the save is refused, saying the order couldn't be read, and nothing changes

#### Scenario: Saved from an older page

- **GIVEN** a page opened before the order was made
- **WHEN** it saves a different supplier
- **THEN** the save is refused, naming the order, and nothing changes
