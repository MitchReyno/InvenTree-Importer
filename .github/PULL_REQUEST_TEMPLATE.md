## Summary

What this changes. Name the OpenSpec change and task when it belongs to one. Add a subsection for each part, such as server, frontend, cause or fix, when there is more than one.

## Review

The bar agreed before the first round. Then each round: who reviewed, what was fixed, what was accepted, and what was left for follow-up. Name anything that landed after the last round and was not reviewed again. Say when there was no review round.

## Verification

Commands run, their results, and the commit they were run on when it is not this head. Say what was not run locally and is left to CI, including the full PostgreSQL and functional tiers when they apply.

- [ ] The checks named above were run

## Known issues

Only a PR that delivers the fix uses a closing keyword (`Fixes #n`, `Closes #n`, `Resolves #n` and their forms), here or in a commit message. Plan, docs and partial PRs write `Planned fix for #n` or `Related: #n`; CI fails a docs-only PR that closes an issue, and a fix that leaves the issue's `TODO(#n)`.

Left in merged code (an open issue labelled `known-issue`, with `TODO(#n)` at the site):

- None.

Fixed here (`Fixes #n`, and the `TODO(#n)` removed):

- None.

## Not covered

Limits of this change that are not defects: behaviour another change owns, a case that was not run, or a follow-up that is not a known issue.

- None.

## Evidence

A recording of the running app, or none. Say the viewport, the fixture, and whether the film was read-only. Screenshots go here too. Trimmed command output goes under Verification. None of it belongs in the repository. See `CODE_GUIDELINES.md`.
