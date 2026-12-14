# Implementation notes

## Open items

None yet. This change fixes no known issue. Related: #634, #635 and #643.

## Plan review

### Scope and bar

- **Scope:** the plan in `proposal.md`, `design.md` and `tasks.md` for placing intake tests by subject, listing what stays under `tests/`, and making app-assembling tests integration tests.
- **Non-goals:** other packages, the meaning of the other kinds, assertions and speed.
- **Blocking bar:** a step that cannot be carried out as written, a case that would be lost or run twice, a reader left on an old path that the plan's gates would miss, or a claim about the current tree that is false and changes a decision. This is test tooling, so wording and speed findings do not block.

### Adversarial pass before round 1 (2026-12-14, on the first draft)

What the plan does, and what I tried against each part:

- **Subject rules.** Tried the shapes the 202 files take: one module called with built inputs; route tests through the server; a functional test of one area through the running app; a journey; a test with no `src` import. Each has a row in the design's shapes table. Found that a test of a support module or a recording had no rule, and added the outside-`src` reason.
- **The register.** Tried to pass a single-area test as `cross-area` by naming a second area that does not exist, and to pass a `src` subject as `outside-src`. Both are `invalid-placement-entry`. A true-looking but wrong reason still passes; the design says so.
- **VM smoke files.** Tried moving one through the table. The consistency test and the move script both refuse it, and `unmounted-vm-entry` stops the reason being used for other files.
- **App assembly.** Counted the files by run-time import instead of by a text search for `createServer(`, because the text search also matched Node's own HTTP server in fakes. Eight files, not the seventeen first estimated. Tried a helper that builds the server on the test's behalf; that is why the rule follows a named support list.
- **Kind change and the case comparison.** A file that leaves `test:unit` for `test:pg` would fail a per-script comparison, so the comparison is over all scripts together with files mapped through the table. The existing `wrong-tier-script` finding covers the script each file runs in.
- **Integration without a database.** Checked that `test:pg`'s global setup needs the admin URL, so these files cannot run without the test server. Recorded as a cost, not hidden.
- **Readers.** Searched non-archived files for `tests/<area>/<name>.test.ts`. Matches: `run-media-pg.cjs`, `deep.yml`, `test_ci_paths.py`, `allow.json`, `smoke.sh`, `live-tools.sh`, five tooling tests (fixture paths only), the intake testing guide, the native-session qualification README and fourteen active changes. `host-decoder-contention.ts` finds files by stem. Each is in the design's reader table.
- **Open work.** #813 is BI-052's first PR and moves no code. #576, #822 and #828 touch files under `tests/`.
