## Summary

What this changes. Name the OpenSpec change and task when it belongs to one. Add a subsection for each part, such as server, frontend, cause or fix, when there is more than one.

## Review

The bar agreed before the first round. It is somewhat higher when the main goal is to fix issues; see `docs/KNOWN_ISSUES.md`. Then each round: who reviewed, what was fixed, what was accepted, and what was left for follow-up. Name anything that landed after the last round and was not reviewed again. Say when there was no review round.

## Verification

Commands run, their results, and the commit they were run on when it is not this head. Say what was not run locally and is left to CI, including the full PostgreSQL and functional tiers when they apply.

- [ ] The checks named above were run

## Known issues

Only a PR that delivers the fix uses a closing keyword (`Fixes #n`, `Closes #n`, `Resolves #n` and their forms), here or in a commit message. Plan, docs and partial PRs write `Planned fix for #n` or `Related: #n`; CI fails a docs-only PR that closes an issue, and a fix that leaves the issue's `TODO(#n)`.

List every issue left in merged code under its origin. Each is an open issue labelled `known-issue`. Add `TODO(#n)` in the code only when the problem sits at one site.

Introduced by this PR, or an earlier PR of the same change (it causes the problem, or makes it worse or newly reachable, or the origin is uncertain). Say why each was left:

- None.

Pre-existing, and found or only partly fixed by this PR (the change neither causes it nor makes it worse):

- None.

Fixed here (`Fixes #n`, and the `TODO(#n)` removed):

- None.

## Not covered

Limits of this change that are not defects: behaviour another change owns, a case that was not run, or a follow-up that is not a known issue.

- None.

## Evidence

A recording of the running app, or none. Say the viewport, the fixture, and whether the film was read-only. Screenshots go here too. Trimmed command output goes under Verification. None of it belongs in the repository. See `CODE_GUIDELINES.md`.
