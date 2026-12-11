# Testing the contracts

The [root testing guide](../TESTING.md) owns the kinds of test, where a test goes, the placement checks and the speed budgets. This file covers what is particular to `@invimport/contracts`.

## Layout and commands

The tests are in the `local` tier, with no area folders:

- `tests/contract/local/` for schema, generated-artifact and validator tests;
- `tests/unit/local/` for pure logic, and `tests/policy/local/` for checks that read source or generated files as text, which hold none yet;
- `tests/integration/local/` for the client tests that bind real loopback HTTP listeners: `client.test.ts`, `client-effects.test.ts`, `client-media.test.ts` and `client-processing.test.ts`. They are in the normal `test` command, so their wire coverage runs in CI. `test:unit` leaves them out.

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

## Builders and vectors

`@invimport/contracts/testing` (`src/testing/`) builds fixture values for other packages' tests. Production code does not import it. Its own tests are in `tests/unit/local/testing-builders.test.ts`.

- **Every builder checks its result** against the contract (`checked`), or against the TypeBox schema for a part of one (`checkedPart`), and throws with the refused field's path, as the named contracts report it. Each value a caller supplies (an override, a step's earlier read, a step's `capture`, the reads given to `processingSnapshot` and `batchRecords`) is checked before anything is derived from it, so the error names the caller's field. Parts are validated with the same AJV rules as named contracts, so string lengths count code points. It also refuses values no server sends: lots or Parts at a batch's creation revision, a repeated contribution key, and a bootstrap whose token, status, media and history disagree (`bootstrapProblem`, which the frontend fake applies to handler replies too). `bootstrapReply(overrides, { database: false })` also refuses a history from its overrides.
- **`captureSnapshot()` is a new batch's read**: revision 1, the creation event and a note dated with the batch, and unset defaults. Later states come from steps, as the server reaches them; `create` and `add_lot` each write a note (`captureNote`), and a note a one-event step adds carries the step's `updated_at`; over several events each note falls between the two reads, and every time field (`at` or `*_at`, at any depth of a snapshot or step) is an ISO string as the repository writes it.
- **Revisions and the cursor are separate counters.** `nextCapture` and `nextProcessing` take a step: the events it commits and how far each revision rises. One event raises the stream head by one, whatever it raises, and no counter passes the int64 maximum; an observation raises the head and no revision. A step names lot and Part raises by ID. Its `change` callback edits everything else; setting a revision or the cursor in it throws. A Processing step that also edits Capture, as an answer does, takes the Capture read after the same events (`capture`), and the Processing read takes its revision. A Processing read built with its Capture read (`processingSnapshot`, or a step given `capture`) passes `processingProblem` against it: the same batch, revision and cursor, jobs on the batch's own subjects, every job with a `can_cancel`, a claimed job naming its attempt in full, and an unclaimed job with only its own fields (`jobsProblem`, which `processingJob` and every step also run) and `can_cancel` true exactly while the batch is live, and, once archived, nothing cancellable and every attempt superseded. A step given no Capture read checks only the job shape and the counters, and leaves subjects and archiving to the caller. A read lists each note and observation once, and a Capture step keeps every earlier one unchanged, as the database never updates or deletes them. A Capture step that edits the batch's content raises its revision; content is compared without key order. Each new inventory observation needs its own event and raises no revision, and an edit in the same step needs one more; an evidence observation is content and needs a batch raise. A new attempt on an existing job needs that job's raise and an event. A step that queues a job commits an event, and a Capture read it takes cannot rewind the revision or raise it without one. A Processing step keeps its batch. The builders check only the rules listed here, each cited beside the code that models it; a fixture still has to get any other server fact right itself, and task 7 adds the rules its migrated tests need. Each modelled server behaviour is cited beside it, and `intake-server/tests/integration/pg/capture/builder-parity.test.ts` checks the default read and the Capture model against the repository.
- **Records** come from `batchRecords`, which runs `projectRecords`.
- **Continuation vectors** (`vectors/continuation.ts`) list the continuation the server sends for each view a frontend fixture uses. `continuationFor` throws on a view with no row; add the row, and `intake-server/tests/unit/local/agents/continuation-vectors.test.ts` checks it against `decideContinuation`. Lot-group cases stay hand-set in the frontend.
- **`clientOperation`** gives the contracts the generated client checks for a route, and **`successStatus`** its declared success status; a unit test checks the status table against `generated/openapi.json`. The frontend's fake transport uses both.
