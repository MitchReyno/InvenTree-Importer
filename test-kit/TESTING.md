# Testing the test kit

The [root testing guide](../TESTING.md) owns the kinds of test, where a test goes, the placement checks and the speed budgets. This file covers what is particular to `@invimport/test-kit`.

## Layout and commands

Unit tests are in `tests/unit/local/` and cover the pure exports. `tests/integration/local/` covers `freePort` and `until`, which open sockets and wait on time. The tests run on Vitest, in the `unit` and `integration` projects of [`node-projects.cjs`](../tooling/test-placement/node-projects.cjs). One file, `tests/unit/local/owned.test.ts`, stays on Node's built-in runner, because it tests `ownedResources` against that runner's own test context.

- `pnpm --filter @invimport/test-kit test` runs every test: the Vitest projects, then the kept file. `pnpm test:intake` runs it with the other intake packages.
- `pnpm --filter @invimport/test-kit test:unit` runs the unit tests alone.
- `pnpm --filter @invimport/test-kit exec vitest run --project unit tests/unit/local/profile.test.ts` runs one file. Name the file's own project.
- `pnpm --filter @invimport/test-kit typecheck` type-checks the sources and tests. `scripts/executed-summary.cjs` is plain CommonJS: `pnpm lint:tooling` lints it, and nothing type-checks it.

## Rules

- A test of `ownedResources`' order under the built-in runner registers its hooks inside a subtest, so the order is checked when that subtest ends. Under Vitest it is two cases in one `describe`: the first acquires, and the second asserts on what the first's end released.
- A test of `check` asserts on the line `check` returns. Do not mock `process.stdout.write`: the test runner reports through it.
