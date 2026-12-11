# Testing the contracts

The [root testing guide](../TESTING.md) owns the kinds of test, where a test goes, the placement checks and the speed budgets. This file covers what is particular to `@invimport/contracts`.

## Layout and commands

The tests are in the `local` tier, with no area folders:

- `tests/contract/local/` for schema, generated-artifact and validator tests;
- `tests/unit/local/` for pure logic, and `tests/policy/local/` for checks that read source or generated files as text, which hold none yet;
- `tests/integration/local/` for the client tests that bind real loopback HTTP listeners: `client.test.ts`, `client-effects.test.ts`, `client-media.test.ts` and `client-processing.test.ts`. They are in the normal `test` command, so their wire coverage runs in CI; only `test:unit` leaves them out.

One slow case has a file of its own: `tests/contract/local/validation-equivalence.deep.test.ts` compares `validate` with validators compiled from the inlined schemas over every contract's generated corpus, and `validationIssues` for the contracts in its `ISSUE_CONTRACTS` list. `test` and `test:unit` leave it out. `test:deep` runs it, and the required `Test / Intake contracts and HTTP` job runs both commands. The corpus helpers it shares with `validation-schemas.test.ts` are in `tests/support/schema-corpus.ts`.

- `pnpm --filter @invimport/contracts test` runs every test but the deep one. `pnpm test:intake` runs it with the media decoder and the intake server's fast tier.
- `pnpm --filter @invimport/contracts test:deep` runs the deep test, which takes a few minutes.
- `pnpm contracts:check` checks that the generated files in `generated/` match the schemas. `pnpm --filter @invimport/contracts generate` regenerates them after a schema change.
- `pnpm typecheck:intake` type-checks `src`, `tests` and `scripts`, which includes the compile-only cases below.

## What the tests check

- **Validators.** Each schema's validator accepts a valid value and refuses each way it can be wrong. Keep a valid control beside every refusal.
- **Bytes and digests.** Canonical JSON, attribution and digest tests compare with independent expected bytes and SHA-256 values, never with the output of the serializer under test.
- **Generated clients.** `tests/client-types.ts`, `client-media-types.ts` and `client-processing-types.ts` are compile-only cases: a changed API must stop an incompatible caller from type-checking.
- **Fixtures.** `tests/fixtures/` holds recorded documents, such as a capture snapshot in an older form, that a reader must still accept.

Builders that produce valid contract values for other packages' tests arrive with the test kit; they will validate every value they build against its schema.
