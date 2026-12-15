# Implementation notes

## Open items

- Open for Mitch, not blocking: whether app images should carry Vitest so the nine VM-mounted tests can move off the built-in runner.
- The trial did not run sharded CI, the serial functional files, Docker decoder tests, coverage or `contracts`. Task 1.8 and each tier's PR cover them.

## Plan review

### Adversarial pass before round 1 (2026-12-15)

Tried the plan against the tree at `8270c6df7` and the trial branch:

- The guard. `intake-server/TESTING.md` applies it to all six scripts, including the functional rule; the first draft wired it for unit and policy only. Fixed in the design.
- Concurrency. The shared runner fails a file with a concurrent case, and 27 files set `concurrency`. The conversion table now removes the option instead of leaving it open.
- App images. The image installs with `--prod`, so the nine mounted tests cannot run Vitest; they stay, and support modules import nothing from `vitest`.
- A mixed-runner period. Kinds are selected by suffix in both runners, so task 3.3's collection check can show each file runs once.
- Other changes in flight. Prerequisites name BI-052, BI-055 and BI-063.

Nothing else found.
