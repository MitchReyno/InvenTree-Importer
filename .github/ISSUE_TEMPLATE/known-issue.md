---
name: Known issue
about: A defect or technical debt in merged code, or arriving with your pull request, left for follow-up
title: ''
labels: known-issue
assignees: ''

---

<!--
Set these on the issue, not only in the text below:
- Type: Bug, or change it to Performance, Missing Functionality, Testing or Tech Debt. Required.
- Labels: for every type, add a GitHub label for each module most relevant to the issue: backend, contracts, e2e, frontend, intake-server, media-decoder, test-kit or tooling, or documentation for guides and plans. Usually one or two; none when nothing fits.
- Links: for Tech Debt, link related debt issues, and make this a sub-issue when it is part of a larger piece of debt.
- Priority: one of Critical, High, Medium, Low. Required. Set the Priority field to the same value. Do not add a priority label.
- Effort: XS, S, M, L or XL. Set the Effort field when the size is clear from what you already know. Leave it unset when sizing would need investigation. docs/KNOWN_ISSUES.md gives the scale.
- Start date and Target date: set those fields only when a real date applies. Leave both empty on most issues.
- Status: leave it as Backlog. Set it to In progress when a change starts whose outcome is fixing the issue.

The headings below are the description. Area, Reached by, Impact, Found in, and Origin are required. Direction is optional; delete that heading when the fix is not known.
-->

### Priority

<!-- The same value as the Priority field: Critical, High, Medium, or Low. For Tech Debt, use the ranking in docs/tech-debt.md. -->

### Area

<!-- The code and, where one applies, the spec capability this falls short of. -->

### Reached by

<!-- The sequence of events that reaches it. For Tech Debt, the work that runs into it. -->

### Impact

<!-- What goes wrong, and how likely it is in normal use. For Tech Debt, what it costs that work. -->

### Direction

<!-- The likely fix, when known. Delete this heading otherwise. -->

### Found in

<!-- The change or pull request that found it, or how it was found outside one, such as in normal use of a given commit. -->

### Origin

<!-- Start with Introduced (the change that found it, in any of its pull requests, causes it or makes it worse or newly reachable) or Pre-existing (the change does neither, or it was found outside any change). When unsure, use Introduced and say what is uncertain. Then say how you know, and name the pull request that introduced it when that is easy to determine. See docs/KNOWN_ISSUES.md. -->
