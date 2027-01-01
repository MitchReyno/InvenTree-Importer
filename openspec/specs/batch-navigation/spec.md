# batch-navigation Specification

## Purpose

A batch has four tabs, each with one job: Capture gives, Processing works, Review checks, Changes commits. Their sub-views are visible enough that nobody misses a screen that needs them, and existing links keep working.

## Requirements

### Requirement: Four batch tabs

The batch header SHALL show the tabs Capture, Processing, Review and Changes on their own row under the batch title, each with at most one count from retained reads: the thing to act on in its attention tone when there is one, otherwise the total. Two exceptions: Processing shows no count when it has no open questions, and Review always shows lots to check as a plain count, because its sub-tabs carry the record decisions. Approve and Results SHALL no longer be tabs.

#### Scenario: Header on any tab

- **GIVEN** a batch with 3 open questions, 8 lots to check, 3 record decisions and 6 lots ready to add
- **WHEN** any batch tab is open
- **THEN** the tabs read Capture with no count, Processing "3" in the warning tone, Review "8" as a plain count (its sub-tabs carry the decisions) and Changes "6" in the ready tone, and no tab shows a phrase or two badges.

### Requirement: Second tab row

Processing, Review and Changes SHALL each show their sub-views as a second row of tabs inside the header band, left-aligned with the batch title. Each main tab and sub-tab SHALL show one count at most: usually the thing to act on in its attention tone when there is one, otherwise the total or progress ("8", "7/12"). Capture and Overview SHALL show none; Processing, Review › Map and Changes › Added SHALL show none when they have nothing to act on; Review keeps the plain lots-to-check count; step sub-tabs show lots done of total ("7/12") or their questions; Lots and Records fall back to all lots or records; and Ready to add always shows lots ready. Step sub-tabs SHALL show their status as an icon (spinner while running, ✓ when done):

- **Processing:** Overview · Examine · Research · Images · Inventory.
- **Review:** Lots · Map · Records.
- **Changes:** Ready to add · Added.

Segmented controls SHALL be used only for different views of the same list (Workspace | Table, By type | Tree), never for separate screens.

#### Scenario: Hidden screen is noticed

- **GIVEN** Review with 3 record decisions pending
- **WHEN** the operator is on Review › Lots
- **THEN** the second row shows Records with a "3" warning count without opening it.

#### Scenario: One count per tab

- **GIVEN** Review has 8 lots to check and 3 record decisions
- **WHEN** the batch header renders
- **THEN** the Review tab shows one count, and no tab shows two badges or a phrase such as "8 to check"

### Requirement: Need-you panel

The batch header SHALL show a "N need you" pill that opens a panel listing every open item in the batch, grouped by the owning tab:

- questions;
- problems agents flagged;
- lots changed since review;
- record decisions;
- failed or uncertain results.

Each item SHALL link to its owning screen. The panel SHALL be keyboard operable and dismiss with Escape, returning focus to the pill.

#### Scenario: Open an item

- **GIVEN** the panel lists a failed attachment
- **WHEN** the operator selects it
- **THEN** Changes › Added opens with that record focused.

### Requirement: Legacy approval and results links redirect

Old approval and results links SHALL redirect through the navigation guard, without losing dirty drafts: `#<batch>/approve[/<preparation>]` to `#<batch>/changes/ready[/<preparation>]`, and `#<batch>/results[/<run>]` to `#<batch>/changes/added[/<run>]`. A pinned preparation or run identity SHALL be preserved exactly.

#### Scenario: Old approval link

- **GIVEN** a bookmarked approval link pinned to preparation P
- **WHEN** it is opened
- **THEN** Changes › Ready to add opens pinned to P, and a stale P stays disabled exactly as before.

### Requirement: Legacy review links redirect

Old review links SHALL redirect through the navigation guard: `#<batch>/review` to `#<batch>/review/lots`, and `#<batch>/review/<lot>` (where `<lot>` is not `lots`, `map` or `records`) to `#<batch>/review/lots/<lot>`.

#### Scenario: Old lot link

- **GIVEN** a bookmarked link to lot L in Review
- **WHEN** it is opened
- **THEN** Review › Lots opens with L selected.

### Requirement: Legacy processing links redirect

Old processing links SHALL redirect through the navigation guard: `#<batch>/processing` to `#<batch>/processing/overview`, and `#<batch>/processing/reading[/<question>]` or `#<batch>/processing/identifying[/<question>]` to `#<batch>/processing/examine[/<question>]`.

#### Scenario: Old question link

- **GIVEN** a link to question Q under `processing/identifying`
- **WHEN** it is opened
- **THEN** Processing › Examine opens with Q selected.

### Requirement: Redirects keep the query string

Every legacy redirect SHALL carry the query string over unchanged, including filters, the open editor and pinned evidence parameters.

#### Scenario: Old review link with pinned evidence

- **GIVEN** a link `#<batch>/review/<lot>?source=S&version=V&page=2`
- **WHEN** it is opened
- **THEN** Review › Lots opens on that lot with the same source, version and page pinned.

### Requirement: Calm batch header

The batch tabs SHALL sit on their own row under the batch title, left-aligned with it. The summary beside the title SHALL be short ("12 lots · 6 ready to add"). The need-you total SHALL appear once, on the batch header's "N need you" pill; the owning tab badges remain, and the masthead activity chip and the Processing › Overview sub-tab SHALL NOT repeat counts. Inside a batch, the masthead breadcrumb SHALL read "Batches" only, and the activity chip SHALL NOT repeat the batch title. Outside a batch it names the batch it shows. On app pages the breadcrumb names the page ("Batches / Agents"). The activity details SHALL link to the Agents page.

#### Scenario: Batch title appears once

- **GIVEN** the operator is on any tab of a batch
- **WHEN** the page renders
- **THEN** the batch title appears only as the batch header's heading, and "need you" counts appear only on the pill and the owning tab badges

### Requirement: Phone header

At phone width the masthead SHALL hold the brand, the Dev mode badge in development-key mode, an agents status button and a menu button carrying a connection status dot, each with at least a 40px target. The agents status button shows the AI mark, a spinner while work runs and one segment per step, and opens the activity details. The menu holds Agents, Settings, the server details with Open InvenTree, theme and, in sign-in mode, the account. When the page scrolls, the batch title SHALL condense to one sticky row (back, title, need-you count, compact status button, menu), with the sub-tabs kept below it.

#### Scenario: Status stays reachable while scrolled

- **GIVEN** a 390px viewport on Processing with agents running
- **WHEN** the operator scrolls down the page
- **THEN** the condensed row shows the status button and need-you count, both operable, with no horizontal page scroll
