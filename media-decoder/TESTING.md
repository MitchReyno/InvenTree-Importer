# Testing the media decoder

**Purpose** — Help contributors select and run tests for the isolated decoder.

**Include** — Package conventions for media fixtures, test placement and decoder checks.

**Exclude** — Follow [shared testing policy](../TESTING.md) for common obligations and [package setup](README.md) for installation and usage.

## Layout and commands

A test sits beside its subject in `src`, named for it, and its suffix names its kind, as the [root guide](../TESTING.md#kinds-of-test) describes: `grid.test.ts` is beside `grid.ts`, and `decode.renditions.test.ts` covers one behaviour of `decode.ts`. `decoder-main.functional.test.ts` drives the decoder's own entry point through its stdin and stdout protocol. `logo-match.policy.test.ts` is the policy test; `test`, `test:other` and `test:policy` all run it. A test of one real seam, such as the filesystem, is `x.integration.test.ts`; the package has none yet. The tests run on Vitest, in the `unit`, `policy` and `functional` projects of [`node-projects.cjs`](../tooling/test-placement/node-projects.cjs); a first integration test needs a project added there. Fixtures and support modules stay under `tests/`. A source file with logic has a unit test beside it; [What a change ships](../TESTING.md#what-a-change-ships) says which kinds count as unit tests here.

- `pnpm --filter @invimport/media-decoder test` runs every test. `pnpm test:intake` runs it with the contracts and the intake server's fast tier.
- `pnpm --filter @invimport/media-decoder test:unit` runs the unit tests alone, and `test:other` the policy and functional tests. CI runs these two in place of `test`, so that each level's [coverage](../TESTING.md#coverage) is its own.
- `pnpm --filter @invimport/media-decoder exec vitest run --project unit src/grid.test.ts` runs one file. Name the file's own project.
- `pnpm typecheck:intake` type-checks it with the contracts and the intake server.

The decoder's container, its resource limits and its dispatch are tested in the intake server's PostgreSQL and functional tiers, as [its testing guide](../intake-server/TESTING.md#which-decoder-a-test-uses) describes.

## Parity fixtures

The crop, grid, montage, logo-match and lit-view code ports the Python scripts of the image skills. `tests/fixtures/parity/` holds what those scripts produce, and the TypeScript ports are tested against it:

- `generate.py` draws a synthetic bench photo and runs the skills' own scripts on it. It writes the inputs, the scripts' outputs, ground-truth renders and `expected.json`. Its docstring gives the command, run from the repository root.
- `tests/support/parity.ts` loads `expected.json` and the fixture images and turns any image into an 8-bit RGB raster for pixel comparison. Tests hash bytes with `sha256Hex` from [`@invimport/test-kit`](../test-kit/README.md).

The fixtures come from the Python scripts, never from the code under test. Regenerate them only when a skill script changes, and review the changed images before committing them.
