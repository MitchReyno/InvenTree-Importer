# Testing the test kit

**Purpose** — Help contributors select and run tests for the shared test helpers.

**Include** — Package conventions for runner behaviour, resource cleanup and helper verification.

**Exclude** — Follow [shared testing policy](../TESTING.md) for common obligations and [package setup](README.md) for installation and usage.

## Layout and commands

A test sits beside its subject in `src`, named for it, and its suffix names its kind, as the [root guide](../TESTING.md#kinds-of-test) describes. Unit tests (`x.test.ts`) cover the pure exports. `io.integration.test.ts` covers `freePort` and `until`, which open sockets and wait on time, and `owned.integration.test.ts` covers `killedGroup`, which kills a real process group. The tests run on Vitest, in the `unit` and `integration` projects of [`node-projects.cjs`](../tooling/test-placement/node-projects.cjs). Every other file in `src` is support for other packages' tests, and the placement check treats it so. One file, `src/owned.test.ts`, stays on Node's built-in runner, because it tests `ownedResources` against that runner's own test context. A source file with logic has a unit test beside it; [What a change ships](../TESTING.md#what-a-change-ships) says which kinds count as unit tests here.

- `pnpm --filter @invimport/test-kit test` runs every test: the Vitest projects, then the kept file. `pnpm test:intake` runs it with the other intake packages.
- `pnpm --filter @invimport/test-kit test:unit` runs the unit tests, then the kept file, and `test:other` the integration tests. CI runs these two in place of `test`, so that each level's [coverage](../TESTING.md#coverage) is its own.
- `pnpm --filter @invimport/test-kit exec vitest run --project unit src/profile.test.ts` runs one file. Name the file's own project.
- `pnpm --filter @invimport/test-kit typecheck` type-checks the sources and tests. `scripts/executed-summary.cjs` is plain CommonJS: `pnpm lint:tooling` lints it, and nothing type-checks it.

## Rules

- A test of `ownedResources`' order under the built-in runner registers its hooks inside a subtest, so the order is checked when that subtest ends. Under Vitest it is two cases in one `describe`: the first acquires, and the second asserts on what the first's end released.
- A test of `check` asserts on the line `check` returns. Do not mock `process.stdout.write`: the test runner reports through it.
