# Testing the contracts

The [root testing guide](../TESTING.md) owns the kinds of test, where a test goes, the placement checks and the speed budgets. This file covers what is particular to `@invimport/contracts`.

## Layout and commands

The tests are in `tests/*.test.ts`. A later pull request of [`test-kinds-and-test-kit`](../openspec/changes/test-kinds-and-test-kit/) moves them into `tests/contract/local/` and `tests/unit/local/`, and puts slow property cases in the `deep` profile. Until then the placement guard loads with them but acts on nothing.

- `pnpm --filter @invimport/contracts test` runs every test. `pnpm test:intake` runs it with the media decoder and the intake server's fast tier.
- `pnpm contracts:check` checks that the generated files in `generated/` match the schemas. `pnpm --filter @invimport/contracts generate` regenerates them after a schema change.
- `pnpm typecheck:intake` type-checks `src`, `tests` and `scripts`, which includes the compile-only cases below.

## What the tests check

- **Validators.** Each schema's validator accepts a valid value and refuses each way it can be wrong. Keep a valid control beside every refusal.
- **Bytes and digests.** Canonical JSON, attribution and digest tests compare with independent expected bytes and SHA-256 values, never with the output of the serializer under test.
- **Generated clients.** `tests/client-types.ts`, `client-media-types.ts` and `client-processing-types.ts` are compile-only cases: a changed API must stop an incompatible caller from type-checking.
- **Fixtures.** `tests/fixtures/` holds recorded documents, such as a capture snapshot in an older form, that a reader must still accept.

Builders that produce valid contract values for other packages' tests arrive with the test kit; they will validate every value they build against its schema.
