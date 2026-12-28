# ui-design-system Specification

## Purpose

The app looks and reads as one calm, dense, bench-practical tool in light and dark themes. It uses the Bench Intake Design System's tokens, components and content rules, so that every screen states things in bench language and shows provenance only on demand.

## Requirements

### Requirement: Token-driven themes

Every colour, radius, spacing and shadow used by the UI SHALL come from design-system tokens exposed as CSS custom properties, with a light and a dark value for each colour. The app SHALL follow the operating-system colour scheme by default and offer an explicit Light, Dark or System choice that is remembered in the browser. Component styles MUST NOT contain literal colours outside the token definitions, except inside photo and evidence content.

#### Scenario: Switch to dark

- **GIVEN** the app open with the System choice and an OS in light mode
- **WHEN** the operator chooses Dark
- **THEN** every screen redraws with the dark token values without reload, the choice persists across reloads in that browser, and form controls and scrollbars use the dark scheme.

#### Scenario: Storage unavailable

- **GIVEN** browser storage that throws or is empty
- **WHEN** the app loads
- **THEN** it follows the OS scheme and the theme control still works for the session.

### Requirement: Legible in both themes

Text tokens SHALL meet 4.5:1 contrast against the surfaces they are used on in both themes (3:1 for text 24px or larger). Focus SHALL be a 2px solid accent outline with an offset, visible on every interactive element. Status SHALL always pair colour with a glyph and a word.

#### Scenario: Automated contrast check

- **GIVEN** the token set
- **WHEN** the contrast check runs over each text token and its documented grounds in light and dark
- **THEN** every pair passes its threshold, or the build fails naming the pair.

### Requirement: Typography and self-hosted fonts

The UI SHALL use Public Sans for text and IBM Plex Mono for part numbers, IPNs, SKUs, date codes and keyboard keys. Both are served from the app itself, with system fallbacks. The type scale SHALL follow the design-system styles (h1 20, h2 16, h3 14, body 14/20, small 12.5, label 11 uppercase, mono 12.5).

#### Scenario: Offline load

- **GIVEN** no internet access from the browser
- **WHEN** the app loads from the local server
- **THEN** both fonts render from local assets and no request is made to a third-party font host.

### Requirement: Provenance on demand

Screens SHALL use bench language and InvenTree nouns. These internal values SHALL appear only when debug mode is on, in a marked debug block or the screen's Debug panel, and never inline in normal content: IDs, digests, revisions, versions, actor identities and raw state codes. The one exception is an agent session's raw output, opened on purpose through its Raw output button, for a failed attempt, including an earlier one of a session that has run again, or for any session's current attempt while debug mode is on, and shown in a dialog marked as raw output; it is never shown inline. InvenTree record numbers and links are operator-facing and are not internal values. Uncertainty SHALL be described in words ("Medium confidence", "2 values conflict", "No sources"), never as a percentage.

#### Scenario: No internal identifiers inline

- **GIVEN** a Capture evidence tile and a Review lot with debug mode off
- **WHEN** they render normally, and when the evidence viewer is opened
- **THEN** no evidence ID, original digest, revision number or actor UUID is shown

#### Scenario: Identifiers in debug mode

- **GIVEN** the same tile and lot with debug mode on
- **WHEN** they render
- **THEN** the evidence ID, digest, revision and actor appear in marked debug blocks, set apart from the operator content

#### Scenario: Raw output opened from a failed session

- **GIVEN** a failed agent session and debug mode off
- **WHEN** the operator activates its Raw output button
- **THEN** the output opens in a dialog titled and marked as raw output, and the rest of the screen still shows no internal identifiers

### Requirement: Limits stated once

Each limit (test InvenTree target, unverified agents, unavailable feature) SHALL be stated once, in its owning place: the connection details, Agent settings, a disabled-feature box or the Changes footer.

#### Scenario: Test target stated once

- **GIVEN** the connected target is the owned fake
- **WHEN** the operator moves through Capture, Review and Changes
- **THEN** only the connection status and the Changes footer and outcome strip name the test target; no page repeats a disclaimer footer.

### Requirement: Masthead and electronics current in both themes

The masthead SHALL be one bar with the electronics current placed by the operator's masthead style: in the bar (option A, the default), behind the whole window (option B), or in a band at the top of the page that fades down (option C). Every style SHALL follow the theme setting. The current SHALL keep its existing behaviour in every style: WebGL 2 detection, lazy loading, reduced-motion still frame, pointer stir, LED pulse and display cycling. While the device's "Animate the electronics" switch is off, the current SHALL show a still frame in the chosen style, with no pointer stir, LED pulse or display cycling, and SHALL resume from that frame when the switch is turned on. It SHALL have a dark finish (outline, crease and fill tints) used under the dark theme, with outlines at least 3:1 against the masthead ground.

- In the bar (A), the bar carries the dotted masthead ground and parts show only in the gap between the bar's text; at compact width, where the gap is small, parts under the text dim to a quarter strength instead of disappearing, as today.
- Behind the whole window (B), the dotted masthead ground covers the window and the current stays fixed to the viewport. The bar is a translucent, blurred surface with a bottom rule. Cards are raised with the elevated shadow. Each heading, and any other text, that sits directly on the field has a patch of the masthead ground behind it, so parts pass behind the patch rather than the text.
- Fading down (C), the dotted ground and the current fill a band at the top of the page that is fully visible to 140px and fades to the page background by 420px, scrolling away with the page. The bar has no ground or rule of its own. Within the bar's height, parts follow the same text-gap rule as In the bar; below the bar, parts stay out of the main content column, so page headings, navigation and leads in the band never have parts behind them.
- Part density SHALL follow the area the current covers, so a whole-window field is no denser than the bar, within a fixed upper limit on parts.

#### Scenario: Dark masthead

- **GIVEN** the dark theme, the In the bar style and a window wider than the compact breakpoint
- **WHEN** the masthead renders with WebGL 2 available
- **THEN** the parts use the dark finish on the dark masthead ground, remain visible, and never overlap header text.

#### Scenario: Default style is unchanged

- **GIVEN** a device with no stored masthead style
- **WHEN** any screen renders
- **THEN** the masthead uses the In the bar style, exactly as before this change.

#### Scenario: Behind the whole window

- **GIVEN** the Behind the whole window style on a 1440 × 900 window with WebGL 2 available
- **WHEN** the Batches screen renders and the operator scrolls
- **THEN** the dotted ground and parts fill the window behind the content and stay in place while content scrolls; the bar is translucent; cards show the elevated shadow; and the "Batches" heading sits on a ground patch, so it keeps at least 4.5:1 contrast whatever part passes behind it.

#### Scenario: Behind the whole window in the dark theme

- **GIVEN** the Behind the whole window style and the theme setting Dark
- **WHEN** any screen renders with WebGL 2 available
- **THEN** the dark masthead ground fills the window, the parts use the dark finish with LEDs and displays still glowing, and the heading patches use the dark ground.

#### Scenario: Headings inside surfaces get no patch

- **GIVEN** the Behind the whole window style
- **WHEN** a card heading or the batch header's title renders
- **THEN** it shows no ground patch, because it already sits on a surface.

#### Scenario: Compact width keeps its dimming

- **GIVEN** a 390px-wide window, the In the bar or Fading down style, and either theme
- **WHEN** the masthead renders with WebGL 2 available
- **THEN** parts in the bar's gap show at full strength and parts under the bar's text show at a quarter strength, as In the bar does before this change, and Fading down draws no parts behind page text below the bar.

#### Scenario: Fading down

- **GIVEN** the Fading down style on Settings, in a window wider than the compact breakpoint, where the title, nav and section lead sit within the band
- **WHEN** the screen renders and then scrolls down past 420px
- **THEN** the band shows the dotted ground and parts behind the bar and in the side margins, fades to the page background by 420px, no part is drawn behind the bar's text or the page's text, and the band scrolls away with the page.

#### Scenario: No WebGL 2 or reduced motion

- **GIVEN** any style, in a browser without WebGL 2, or with reduced motion requested
- **WHEN** the screen renders
- **THEN** the style's ground, bar and card treatment still apply; without WebGL 2 no parts are drawn and three.js is not downloaded; with reduced motion the parts show as a still frame.

#### Scenario: Style changes in place

- **GIVEN** the current running in one style
- **WHEN** the operator picks another style
- **THEN** the new style applies without a page reload, the previous canvas and its parts are released, and no second animation loop keeps running.

#### Scenario: Animation switched off

- **GIVEN** any style, with WebGL 2 available and "Animate the electronics" off
- **WHEN** the screen renders and the operator moves the pointer over the masthead
- **THEN** the style's ground and parts show as a still frame, nothing stirs, pulses or cycles, and turning the switch on resumes the same parts from where they stopped, unless the operating system asks for reduced motion.

### Requirement: Vacuum tubes in the electronics current

The electronics current SHALL include an octal vacuum tube, a 5U4 rectifier and a Nixie tube among its drifting parts, re-tinted with the theme like the existing parts.

- The glass tubes SHALL show their internal structure through translucent glass, with a warm heater glow.
- The Nixie tube SHALL count 0–9 on stacked numerals, with the lit numeral drawn thicker and never hidden by the unlit ones.

#### Scenario: Nixie numeral stays readable

- **GIVEN** a Nixie tube in the current
- **WHEN** its count moves to the next numeral
- **THEN** exactly that numeral is lit and drawn thick, and every other numeral stays thin and unlit.

#### Scenario: Tubes in the dark theme

- **GIVEN** the dark theme
- **WHEN** a tube is in the current
- **THEN** it uses the dark finish like the existing parts.

### Requirement: Solder wick with a hanging loose end

The electronics current SHALL include a solder wick dispenser. Its loose end SHALL hang under gravity from the rim, follow the dispenser as it moves and turns, react to the pointer, and be released with its dispenser.

#### Scenario: Loose end hangs and follows the dispenser

- **GIVEN** a solder wick dispenser in the current
- **WHEN** it drifts and turns, or the pointer passes over its loose end
- **THEN** the end stays attached to the rim at its fixed length, swings and settles under gravity, and keeps finite positions.

#### Scenario: Loose end leaves with its dispenser

- **GIVEN** a dispenser leaving the masthead, or the masthead unmounting
- **WHEN** the dispenser is recycled or the current is disposed
- **THEN** its loose end is removed from the scene and its geometry is released.

#### Scenario: Still frame

- **GIVEN** reduced motion
- **WHEN** the masthead renders its still frame
- **THEN** the loose end hangs straight down from the rim.

### Requirement: Token-driven layout and type

Every spacing, radius, shadow, type, motion, layer, breakpoint, opacity and fixed-size value used by a component SHALL come from a design-system token where one exists. Component styles MUST NOT contain a literal equal to a token meant for that property. The exceptions in design D11 stay local: values with no token, `calc()` of a token, grid track widths, annotated allows, the scene palette and photo masks.

#### Scenario: Literal value refused

- **GIVEN** a component style containing a raw spacing, radius, z-index or duration value that a token covers
- **WHEN** the frontend lint runs
- **THEN** it fails, naming the file, line and the token to use.

### Requirement: Motion and layers follow the design system

Motion SHALL use the design system's duration and easing tokens: hover backgrounds change over 80ms, popovers and menus open over 120ms and close over 90ms, and toasts rise 8px over 150ms. All animation SHALL stop under reduced motion. Toasts SHALL stack above popovers and menus.

#### Scenario: Reduced motion

- **GIVEN** an operating system set to reduce motion
- **WHEN** a popover opens, a toast appears and a step runs
- **THEN** nothing animates, and every state is still shown.

#### Scenario: Toast above an open menu

- **GIVEN** an open masthead menu
- **WHEN** a toast appears
- **THEN** the toast is fully visible above the menu.

### Requirement: Screens use the shared components

Where the design system has a component for a control, a status, a table, a notice, a dialog or a popover, every screen SHALL use that component rather than a local copy. A status SHALL show the design's glyph and colour for its state on every screen.

#### Scenario: One status vocabulary

- **GIVEN** a record that is new in Records and new in Changes, and a running step in Processing
- **WHEN** each screen renders
- **THEN** both "New" statuses use the same pill colour and glyph, and the running step uses the running state's accent colour and glyph.

### Requirement: Components carry the design system's names

Each shared component SHALL have its design-system name, in a file named after its main export, and there SHALL be one component per name. A screen SHALL NOT keep its own copy of a library component under another name. Where the app's name for a screen or tab is established in these specs, such as Changes, the design system SHALL use it.

#### Scenario: One component per name

- **GIVEN** the design system's ActivityIndicator, QuestionCard and SessionChat
- **WHEN** a reader looks for each in `frontend/src/components`
- **THEN** each is one component of that name, in a file of that name, used by every screen that shows it, and no other component has the same name.

### Requirement: Layout follows the design's widths and breakpoints

Main content SHALL be at most 1240px wide (1500px for Review and Records), centred. Layouts SHALL change only at the design system's named breakpoints. At phone width the masthead SHALL stay one row, and below `bp-compact` (760px) every interactive control SHALL have a hit area of at least 44px.

#### Scenario: Wide screen

- **GIVEN** a 1920px-wide window
- **WHEN** Capture and then Review render
- **THEN** Capture's content is 1240px wide and Review's 1500px, both centred.

#### Scenario: Phone width

- **GIVEN** a 390px-wide window with the connection status shown
- **WHEN** the masthead and the Capture actions render
- **THEN** the masthead is one row, nothing scrolls horizontally, and each control's hit area is at least 44px.

### Requirement: AI mark at agent touchpoints

The AI sparkle (`AiMark`, `ai` on `ai-weak`) SHALL mark the places where the operator meets an agent: the activity chip, the Agents page and Agent settings, session drawer headers, live agent lists (Proposed lots, Agent sessions) and every free-text Ask, Tell or Instructions box. Per-field Ask buttons don't carry it. It SHALL NOT mark proposed values, source chips, pills, counts or table rows. It SHALL centre on its label and be hidden from assistive technology, since the label names the agent. Pills SHALL NOT use a sparkle glyph; New uses ＋.

#### Scenario: Marked once per touchpoint

- **GIVEN** Review › Map with the Tell Examine box, and a Part record screen with per-field Ask buttons
- **WHEN** they render
- **THEN** the Tell Examine box carries the mark, and none of the Part's values, source chips or per-field Ask buttons do

### Requirement: Short source chips with details on demand

An agent's value SHALL show one chip in two halves: its confidence (High, Medium or Low, each with a level mark that differs in shape) and its sources (a sources icon and their number, `!` No sources, or `×` and the number of values in conflict, as in "2 values conflict"), then an info indicator. A warning SHALL mark only the sources half. Where space is tight the sources half SHALL shorten to an icon and the number, with the warning glyph in the icon's place; for a conflict the number SHALL be the count of different values in conflict, the shown one included, and a value two steps both gave SHALL count once. Any other value's chip SHALL stay as it is: the source and an info indicator, plus a leading glyph when the certainty needs attention (`?` for an Estimate, `×` for Sources conflict, `✎` for the operator's edit). A chip SHALL be a button whose accessible name and tooltip give, for an agent's value, the confidence level and the state of the sources, including how many values conflict when they do, and for any other value its source and certainty. Activating it SHALL open a popover with the field and value, the confidence level (the certainty, for any other value), why, in the agent's own words where it gave a reason, each source with its kind and its crop where it has one, where else the value appears, and Open evidence and Edit value actions.

#### Scenario: Read why a value is trusted

- **GIVEN** a Resistance value read from a packet label and the packing slip, given with High confidence
- **WHEN** the operator activates its chip, which reads "High" and "2 sources"
- **THEN** the popover says High confidence with the reason, lists both sources by kind, shows the label crop, and offers Open evidence

#### Scenario: Two versions of one photo

- **GIVEN** a value citing a photo's original and a crop of it
- **WHEN** the operator opens its popover
- **THEN** each source is named by its own version, such as "packet.jpg · original" and "packet.jpg · crop 1", and opens Capture's viewer at that version

#### Scenario: A deleted photo

- **GIVEN** a value citing a photo the operator has since deleted
- **WHEN** the operator opens its popover
- **THEN** the source still reads as a photo, by its name, and says it is deleted

#### Scenario: Attention survives without colour

- **GIVEN** an agent's value whose sources conflict
- **WHEN** it renders in either theme
- **THEN** the sources half of its full chip shows `×` and how many values conflict, such as "2 values conflict", so the warning doesn't rely on colour

#### Scenario: No sources

- **GIVEN** an agent's value with no sources
- **WHEN** it renders in either theme
- **THEN** the sources half of its full chip shows `!` and "No sources", and its accessible name says the value has no sources

#### Scenario: A compact chip in a table

- **GIVEN** the parameter table, with a High value that has two sources, a Medium value with none, and a Medium value that two steps give differently
- **WHEN** the table renders
- **THEN** the first chip reads "High" with the sources icon and 2, the second reads "Medium" with `!` and 0, the third reads "Medium" with `×` and 2, and each tooltip gives the words in full

### Requirement: Help instead of helper text

Headings, legends and shortcut lists SHALL NOT carry grey explanatory sentences. Where an explanation is needed, a `HelpButton` (a help icon on an `accent-weak` disc, with an accessible name saying what it explains) SHALL open it as a popover, with a tooltip on hover.

#### Scenario: Explain groups on demand

- **GIVEN** Capture's evidence heading
- **WHEN** the operator activates "About groups"
- **THEN** the explanation of groups opens beside it, and Escape closes it with focus returned

### Requirement: Disabled controls explain themselves

`DisabledFeature` SHALL wrap any deferred control (checkbox, select, stepper, text field or button) and render it with `aria-disabled="true"` so it stays focusable. It SHALL ignore activation and input, send no request, and link a one-line explanation through `aria-describedby`.

#### Scenario: A disabled select can be focused

- **GIVEN** a disabled select wrapped in `DisabledFeature`
- **WHEN** the operator tabs to it and presses Enter
- **THEN** it takes focus, the explanation is announced, nothing opens and no request is sent

### Requirement: Descriptions with InvenTree's limits

Wherever a record has an InvenTree description (Part, category, company, manufacturer part, supplier part, parameter template, stock location, location type), screens SHALL show it with its source and a character count against InvenTree's limit: 500 for companies, 250 for the rest. Stock items SHALL show no description. A description over its limit SHALL show the count in the bad tone. A proposed description over its limit SHALL NOT be written and SHALL show the existing "Not supported yet" state; an existing InvenTree description is shown but doesn't block, because the app doesn't write it. Descriptions the app can't yet store or read SHALL render as disabled fields with an explanation.

#### Scenario: Count against the limit

- **GIVEN** a company description of 71 characters
- **WHEN** it renders
- **THEN** it shows "71 / 500" with its source chip

### Requirement: Dialogs close from their backdrop

A modal dialog, centred or docked as a drawer, SHALL close when the operator clicks its dimmed backdrop, through the dialog owner's close handling, so a guard against losing unsaved work applies. Where Esc closes the dialog, the backdrop click SHALL behave exactly as Esc does. A dialog whose close is disabled SHALL stay open. A press that starts inside the dialog and ends on the backdrop, such as selecting text, SHALL NOT close it.

#### Scenario: Click beside the session drawer

- **GIVEN** a session drawer open over Processing with no unsaved answer
- **WHEN** the operator clicks the dimmed page beside it
- **THEN** the drawer closes and focus returns to the session row that opened it.

#### Scenario: Unsaved answer

- **GIVEN** a session drawer holding an unsaved answer draft
- **WHEN** the operator clicks the backdrop
- **THEN** the drawer stays open and shows "Save or discard your answer before closing this session", as Close does.

#### Scenario: Close disabled or a drag out of the dialog

- **GIVEN** a dialog whose close is disabled while its work is pending, or an operator selecting text who releases the pointer over the backdrop
- **WHEN** the click reaches the backdrop
- **THEN** the dialog stays open.

#### Scenario: Unresolved crop request

- **GIVEN** the crop editor, which ignores Esc, while its crop request is still sending or after its outcome was not confirmed
- **WHEN** the operator clicks the backdrop
- **THEN** the editor stays open: a sending request shows its progress, and an unconfirmed one keeps its retry and discard controls. Once the request is confirmed, or if the crop was never sent, a backdrop click closes the editor.

### Requirement: Page sections are evenly spaced

Every page SHALL lay out its top-level sections (banners, scope bars, toolbars, filters, grids and cards) with the design system's page gap from one shared layout rule, so no two sections touch and no section adds its own outer margin. A section that is absent SHALL leave no gap behind.

#### Scenario: Banner and filters on Review › Lots

- **GIVEN** Review › Lots on a target that can't add stock
- **WHEN** the page renders
- **THEN** the "Adding stock isn't available…" banner, the Workspace/Table toolbar, the filter chips and the lot columns are each separated by the page gap.

#### Scenario: Every page at two widths

- **GIVEN** each batch tab and step page, Batches, Agents and every Settings section
- **WHEN** they are captured at 1440 px and 390 px wide
- **THEN** no adjacent sections touch, and the spacing between sections matches the page gap.

### Requirement: Selected rows show their whole border

A selected or current row SHALL show its full border on every side, including the first row of a list whose rows share dividers.

#### Scenario: First record selected

- **GIVEN** Review › Records listing Parts, with the first Part selected
- **WHEN** the list renders
- **THEN** the selected row's accent border shows on all four sides, and the unselected rows keep their dividers.

### Requirement: Reads load without shifting the page

A page SHALL show a skeleton in its layout when nothing is cached, and SHALL show cached data at once when it has some, refreshing it in the background. No loading or verifying message SHALL appear and disappear in the page's flow; failures keep the existing "Status unavailable" banners.

#### Scenario: Returning to Review

- **GIVEN** Review was opened earlier in the session
- **WHEN** the operator returns to it and the refresh takes 200 ms
- **THEN** the cached page shows at once, no banner appears, nothing moves, and commands become available when the refresh lands.

#### Scenario: First visit

- **GIVEN** a batch's Processing has never been read in this session
- **WHEN** it opens
- **THEN** a skeleton of the Processing layout shows until the read lands, rather than "Reading retained processing state…".

### Requirement: Refresh progress takes no space

A refresh SHALL show nothing until it has taken 400 ms, then a thin progress line under the masthead that takes no layout space. A refresh taking over 3 s SHALL add a short "Updating…" status in the page header without moving the content below it.

#### Scenario: Slow refresh

- **GIVEN** a refresh that takes 5 s
- **WHEN** the operator waits
- **THEN** the progress line appears after 400 ms and the page header says "Updating…" after 3 s, without moving the content below it.

#### Scenario: Reduced motion

- **GIVEN** an operating system set to reduce motion
- **WHEN** a skeleton or the progress line shows
- **THEN** it is still, and the loading state is still announced to assistive technology.

### Requirement: Times say which day

Every time shown for an event SHALL say which day it was: "Today 13:35", "Yesterday 23:56", or a weekday and date such as "Fri 20 Nov · 21:09" for older events, with the year added outside the current year. Times SHALL follow the device's 12- or 24-hour setting, in one format across the app, with the full date and seconds on hover and to assistive technology.

#### Scenario: A failure from days ago

- **GIVEN** a session that failed on Friday 20 November at 21:09, viewed on Monday 23 November
- **WHEN** the Agents page lists it
- **THEN** it reads "Fri 20 Nov · 21:09", and hovering shows the full date and seconds.

#### Scenario: Same format everywhere

- **GIVEN** a session step at 13:34:15 today
- **WHEN** it appears in the drawer's timeline and on the Agents page
- **THEN** both read "Today 13:34" in the device's clock format.

### Requirement: One set of state words

Agent sessions, Processing steps and the masthead SHALL describe work with one set of states, each with its own glyph so colour is not the only cue: Working, Waiting for you, Queued, Paused, Done, Failed and Not started. A lot's own review state SHALL stay separate from these.

#### Scenario: A finished session and its step

- **GIVEN** a Research session that finished and its step with no work left
- **WHEN** the session list, the step tab, the overview and the activity popover show them
- **THEN** each says Done with the same glyph, and none says Finished, Ready or Retained work.

### Requirement: Explanations behind help buttons

Explanations of how the app works SHALL sit behind a help button beside the heading or control they explain, in plain words, rather than as standing text under it. Text that only matters to developers SHALL show only in debug mode.

#### Scenario: Research lanes

- **GIVEN** the Research step page
- **WHEN** it renders
- **THEN** "One research lane per account…" is not shown under the heading, and the help button beside "Research" explains in plain words how many lots research at once.

### Requirement: Popovers open at their control

A popover SHALL open aligned to the control that opened it and stay within the window. A row that leads with a pill or glyph SHALL keep it in its own column, so its text wraps beside it.

#### Scenario: Needs you from the batch header

- **GIVEN** a batch header with "2 need you"
- **WHEN** the operator opens it
- **THEN** the popover opens under that button, and "Choose an existing Part or start a new one" wraps beside its pill rather than under it.

### Requirement: Searchable picker for records and growing lists

A choice from InvenTree records, from a list that grows with the batch, or one that allows a typed exact value SHALL use the searchable picker, the same component as Capture's batch settings, not a native menu.

#### Scenario: A record choice

- **GIVEN** a field choosing a category, location, company, Part, parameter template or another lot
- **WHEN** it renders
- **THEN** it is the searchable picker, with search.

### Requirement: Short fixed choices follow a guideline

For a short fixed list, the control SHOULD be chosen case by case and the design system SHALL document the guideline with examples: a segmented control usually suits two to four short options that fit on one line at phone width; a styled native select usually suits longer fixed lists or tight spaces.

#### Scenario: A short fixed choice

- **GIVEN** a choice between "Counted" and "Estimated"
- **WHEN** it renders
- **THEN** it may be a segmented control or a native select, as its screen suits; the guideline suggests the segmented control.

### Requirement: Settings nav lets the electronics show through

Behind the whole window, the Settings nav and its idle links SHALL have no background, so the parts show around them; each link's words SHALL have a snug backing of the masthead ground. Hover and the current section or subsection SHALL keep their full fill. Nav text SHALL keep at least 4.5:1 contrast in both themes whatever passes behind, and touch targets SHALL be unchanged.

#### Scenario: Idle, hover and current

- **GIVEN** the Behind the whole window style and Settings › Agents open
- **WHEN** the operator hovers "InvenTree"
- **THEN** the nav column has no background, idle links show only a backing behind their words, "InvenTree" shows the full hover fill and "Agents" the current fill.

#### Scenario: Dark theme

- **GIVEN** the same style with the theme setting Dark
- **WHEN** Settings opens
- **THEN** the word backings use the dark masthead ground, and every nav state keeps at least 4.5:1 contrast.

#### Scenario: Other masthead styles

- **GIVEN** the In the bar style
- **WHEN** Settings opens
- **THEN** the nav looks as it does today, on the plain page.

### Requirement: A value's outcome shows on the value

An agent's value SHALL keep its chip as it is and show its outcome on the value itself. A provisional value SHALL be italic with a dashed underline and a trailing `?` that is not part of the copied text, and a full row SHALL add "Unconfirmed" after it. A held value SHALL be muted, without the underline. No outcome SHALL rely on colour alone, and the reason a value is provisional SHALL be read in its chip's popover.

#### Scenario: A provisional value

- **GIVEN** a condition "new, unused" at Medium
- **WHEN** the lot's row renders
- **THEN** the condition is italic with a dashed underline and a trailing `?`, copying it gives "new, unused", and its chip's popover gives the reason it is unconfirmed

#### Scenario: A provisional value that does not block

- **GIVEN** a started Part with Research's parameter "Package SOD-123" at Medium
- **WHEN** the operator opens its chip's popover
- **THEN** the popover gives the reason it is unconfirmed and says it is not imported unless confirmed

### Requirement: Questions and holds show under the row

A field that is asked about or holds work SHALL have a line under its row with an icon, a label naming what waits ("Question", "Holds Research and Images", "Holds approval"), the question on one line with the full text in its tooltip, and an Answer button. A question that holds work SHALL show only as the hold. In a compact table the line SHALL be a sub-row with an "Answer ›" pill, and the whole sub-row SHALL open the question.

#### Scenario: A provisional value with a question

- **GIVEN** a quantity of 50 at Low, while Low values are provisional
- **WHEN** the lot's row renders
- **THEN** 50 is italic with a dashed underline and a trailing `?`, "Unconfirmed" follows it, and a question line under the row reads "Question" with the prompt and an Answer button

#### Scenario: A hold in a table

- **GIVEN** a lot whose MPN is Low while Low values hold
- **WHEN** the records table renders
- **THEN** the MPN cell is muted and a sub-row under it reads "Holds Research and Images" with the prompt and an "Answer ›" pill

### Requirement: Questions and holds have their own colours

A question's line SHALL use the accent colour and a hold's the hold colour, a status colour used only for what holds work or approval, in both themes. Their text SHALL meet a contrast of 4.5:1 on its ground.

#### Scenario: A question and a hold in one lot

- **GIVEN** a lot with a question on its quantity and a hold on its MPN
- **WHEN** the lot's rows render
- **THEN** the question's line is blue and the hold's orange, each with its own icon and label
