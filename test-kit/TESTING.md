# Testing the test kit

The [root testing guide](../TESTING.md) owns the kinds of test, where a test goes, the placement checks and the speed budgets. This file covers what is particular to `@invimport/test-kit`.

## Layout and commands

Unit tests are in `tests/unit/local/` and cover the pure exports. `tests/integration/local/` covers `freePort` and `until`, which open sockets and wait on time.

- `pnpm --filter @invimport/test-kit test` runs every test. `pnpm test:intake` runs it with the other intake packages.
- `pnpm --filter @invimport/test-kit test:unit` runs the unit tests alone.
- `pnpm --filter @invimport/test-kit typecheck` type-checks the sources and tests. `scripts/executed-summary.cjs` is plain CommonJS: `pnpm lint:tooling` lints it, and nothing type-checks it.

## Rules

- A test of `ownedResources`' order registers its hooks inside a subtest, so the order is checked when that subtest ends.
- A test of `check` asserts on the line `check` returns. Do not mock `process.stdout.write`: the test runner reports through it.
