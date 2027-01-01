# Testing the contracts

**Purpose** — Help contributors select and run tests for the runtime contracts.

**Include** — Package conventions for schema fixtures, generated clients and loopback transport.

**Exclude** — Follow [shared testing policy](../TESTING.md) for common obligations and [package setup](README.md) for installation and usage.

## Layout and commands

A test sits beside its subject in `src`, named for it, and its suffix names its kind, as the [root guide](../TESTING.md#kinds-of-test) describes.
All of them run in the `local` tier. A source file with logic has a unit test beside it; [What a change ships](../TESTING.md#what-a-change-ships) says which kinds count as unit tests here.

- `x.contract.test.ts` is a schema, generated-artifact or validator test. A file that covers one behaviour of a module adds it after the stem: `capture.exclusion.contract.test.ts` is beside `capture.ts`. A test of several modules keeps its own name, such as `forward-fields.contract.test.ts`.
- `x.test.ts` is pure logic, and `x.policy.test.ts` a check that reads source or generated files as text. The package has no policy test yet.
- `x.integration.test.ts` is a client test that binds real loopback HTTP listeners: `client.integration.test.ts`, `client.effects.integration.test.ts`, `client-media.integration.test.ts` and `client-processing.integration.test.ts`.
  They are in the normal `test` command and in `test:other`, so their wire coverage runs in CI. `test:unit` leaves them out.
- A test whose subject is outside `src` sits in `tests/<area>/` and is listed in `tests/placement.json`. `tests/generate/client-policy-generation.contract.test.ts` tests `scripts/generate.cjs`, and `schema-references.contract.test.ts` beside it tests `scripts/schema-references.cjs`.
- Fixtures, support modules and the compile-only cases stay under `tests/`.

The tests run on Vitest, in one project per kind: `unit`, `policy`, `contract` and `integration`, listed in `tooling/test-placement/node-projects.cjs`. The placement guard is on in `unit` and `policy`.

The slow cases have a file of their own: `src/validation-equivalence.deep.test.ts` compares `validate` with validators compiled from the inlined schemas over every contract's generated corpus, and `validationIssues`, on a sample of the values, for the contracts in its `ISSUE_CONTRACTS` list. Each contract is a case of its own.
The `deep` [profile](../docs/test-runners.md#run-profiles-and-the-test-kit) compares the whole corpus. The others, CI's pull request run included, compare every sample, so every union branch, every edit of a contract's first sample and one in 101 of the other edits.
Run it with `TEST_PROFILE=deep` after changing the schema rewriter. CI's `Test / Contracts deep` job does so nightly, and on a ready pull request that changes the rewriter, the corpus or the contracts' `package.json`. `Packages and tooling` then leaves the sample out.
A last case there compiles the validators that list every fault, for every contract.
It is the `deep` project, which has an 18-minute deadline in place of the others' two minutes and runs its worker with `--max-opt=1`.
`test` and `test:unit` leave it out. `test:deep` runs it, and the required `Test / Packages and tooling` job runs it after the two level commands, except when `Test / Contracts deep` runs it instead.
A `*.deep.test.ts` file is a contract test: the suffix takes the place of `.contract`, so no other kind can be deep. The corpus helpers it shares with `validation-schemas.contract.test.ts` are in `tests/support/schema-corpus.ts`.

- `pnpm --filter @invimport/contracts test` runs every test but the deep one. `pnpm test:intake` runs it with the media decoder and the intake server's unit and policy tests.
- `pnpm --filter @invimport/contracts test:unit` runs the unit level, the `unit` and `contract` projects, and `test:other` the other level, `policy` and `integration`. CI runs these two in place of `test`, so that each level's [coverage](../TESTING.md#coverage) is its own.
- `pnpm --filter @invimport/contracts test:deep` runs the deep tests, which take about a minute and a half, or about 11 minutes with `TEST_PROFILE=deep`.
- `pnpm --filter @invimport/contracts test:policy` passes with no file, since the package has no policy test yet.
- `pnpm contracts:check` checks that the generated files in `generated/` match the schemas. `pnpm --filter @invimport/contracts generate` regenerates them after a schema change.
- `pnpm typecheck:intake` type-checks `src`, `tests` and `scripts`, which includes the compile-only cases below.

## What the tests check

- **Validators.** Each schema's validator accepts a valid value and refuses each way it can be wrong. Keep a valid control beside every refusal.
- **Bytes and digests.** Canonical JSON, attribution and digest tests compare with independent expected bytes and SHA-256 values, never with the output of the serializer under test.
- **Generated clients.** `tests/client-types.ts`, `client-media-types.ts` and `client-processing-types.ts` are compile-only cases: a changed API must stop an incompatible caller from type-checking.
- **The client level.** `src/client-level.contract.test.ts` compares `CLIENT_LEVEL` and a digest of what every browser write accepts and answers, `ErrorDto` included, with the last entry of `tests/fixtures/client-write-levels.json`.
  It also compares the inbox request and receipt with their frozen copies. When either fails, follow [Changing a browser write](#changing-a-browser-write).
- **Fixtures.** `tests/fixtures/` holds recorded documents, such as a capture snapshot in an older form, that a reader must still accept.

## Changing a browser write

Any change to what a write accepts or answers needs a new client level, an added response field included. Rewording a description or registering a nested schema doesn't.
Follow these steps in order, whichever check failed:

1. Fetch and merge `main`, then take its copies of the recorded history, dropping any entry this branch added:
   `git checkout origin/main -- contracts/tests/fixtures/client-write-levels.json contracts/tests/fixtures/inbox-replay-request.json contracts/tests/fixtures/inbox-receipt-response.json`.
   Run `pnpm contracts:generate`.
2. Run `pnpm exec vitest run --project contract src/client-level.contract.test.ts` in `contracts`. If the frozen inbox case fails, undo that change to the inbox and return to step 1.
   If every case passes and no write changed its meaning, stop.
   A committed receipt is replayed to tabs of every level, so a new level can't protect it. A change there needs a versioned replay first, designed in a change of its own.
3. Set `CLIENT_LEVEL` to one above the last entry's level, and say in its comment what the new level sends or reads.
   If the actual digest is the last entry's and no write changed its meaning, set `CLIENT_LEVEL` to that entry's level instead and stop.
4. Run the test again and append `{ "level": <CLIENT_LEVEL>, "digest": "<the actual digest>" }` to `client-write-levels.json`, on a line of its own. The digest may equal the one before.
5. Run the test once more. It passes. Commit, then run `node tooling/ci/check-ledgers.cjs` from the root, which refuses a change to an entry or a frozen file that `main` has.

A new level doesn't protect the routes the server exempts from it, such as signing in and out under `/api/v1/session/`: older tabs still use them, so keep those shapes readable to them.

## Builders and vectors

`@invimport/contracts/testing` (`src/testing/`) builds fixture values for other packages' tests. Production code does not import it. Each module's tests are beside it, and `src/testing/testing-builders.test.ts` holds the cases that cross builders.

- **Every builder checks its result** against the contract (`checked`), or against the TypeBox schema for a part of one (`checkedPart`), and throws with the refused field's path, as the named contracts report it.
  Every input a builder takes (overrides, the reads it is given, a step's description and any options object) is checked whole against its schema before anything is derived from it, so the error names the caller's field, and `null` for an optional field, a raise keyed by anything but an ID, or a stray key is refused; `processingSnapshot` also refuses overrides that set the batch, revision or cursor it takes from Capture, such as a previous read.
  `liveReady` takes one read per batch and per stream, as the server sends one head per batch. `batchRecords` takes only the options `projectRecords` reads, with `lotGroups` as a `Map` from lot ID to an array of evidence group IDs.
  An overrides or options argument that is not a plain object (any input checked against an object schema), or a `Map`, `Date`, array subclass, cycle, explicit `undefined` (omit the field instead) or other non-JSON value at any depth of a checked input, such as `null`, an array or a `Date`, is refused, every builder given a Capture read (a step's starting read, `processingSnapshot`, `batchRecords` and a Processing step's `capture`) applies every Capture rule to it, and every builder given a Processing read (a step's starting read, `batchRecords`' `processing`) applies the job shape, and the Processing rules against its Capture read when it has one, rather than read as no overrides.
  Parts are validated with the same AJV rules as named contracts, so string lengths count code points. It also refuses values no server sends: lots or Parts at a batch's creation revision, a repeated contribution key, and a bootstrap whose token, status, media and history disagree (`bootstrapProblem`, which the frontend fake applies to handler replies too).
  `bootstrapReply(overrides, { database: false })` also refuses a history from its overrides.
- **`captureSnapshot()` is a new batch's read**: revision 1, the creation event and a note dated with the batch, and unset defaults.
  Later states come from steps, as the server reaches them; `create` and `add_lot` each write a note (`captureNote`), and a note a one-event step adds carries the step's `updated_at`; over several events each note falls between the two reads, and every time field (`at` or `*_at`, at any depth of a snapshot or step) is an ISO string as the repository writes it.
- **Revisions and the cursor are separate counters.** `nextCapture` and `nextProcessing` take a step: the events it commits and how far each revision rises.
  One event raises the stream head by one, whatever it raises, and no counter passes the int64 maximum; an observation raises the head and no revision.
  A step names lot and Part raises by ID. Its `change` callback edits everything else; setting a revision or the cursor in it throws.
  A Processing step that also edits Capture, as an answer does, takes the Capture read after the same events (`capture`), and the Processing read takes its revision.
  A Processing read built with its Capture read (`processingSnapshot`, or a step given `capture`) passes `processingProblem` against it: the same batch, revision, archive and cursor, jobs on the batch's own subjects, every job with a `can_cancel`, no subject exactly on the Examine job, a claimed job naming its attempt in full, and an unclaimed job only on Research or Images with only its own fields, including the input `blocked_code`s only it can have (`jobsProblem`, which `processingJob` and every step also run; `processingJob({ state: 'unclaimed' })` builds one with no attempt) and `can_cancel` true exactly while the batch is live, and, once archived, nothing cancellable or taking messages and every attempt superseded.
  A step given no Capture read checks only the job shape and the counters, and leaves subjects and archiving to the caller.
  A read lists each note and observation once, and a Capture step keeps every earlier one unchanged, as the database never updates or deletes them.
  A Capture step that edits the batch's content raises its revision; content is compared without key order. Each new inventory observation needs its own event and raises no revision, and an edit in the same step needs one more; an evidence observation, its own revision included, is content and needs a batch raise.
  A new attempt on an existing job needs that job's raise and an event. A step that queues a job commits an event, and a Capture read it takes cannot rewind the revision or raise it without one.
  A Processing step keeps its batch. The builders check only the rules listed here, each cited beside the code that models it; a fixture still has to get any other server fact right itself, and task 7 adds the rules its migrated tests need.
  Each modelled server behaviour is cited beside it, and `intake-server/src/capture/capture.service.builder-parity.integration.test.ts` checks the default read and the Capture model against the repository.
- **Records** come from `batchRecords`, which runs `projectRecords`.
- **Continuation vectors** (`vectors/continuation.ts`) list the continuation the server sends for each view a frontend fixture uses.
  `continuationFor` throws on a view with no row; add the row, and `intake-server/src/agents/session/continuation.service.vectors.test.ts` checks it against `decideContinuation`.
  Lot-group cases stay hand-set in the frontend.
- **Refused proposals** (`refused-proposals.ts`) are the four `propose` calls one live Examine turn made without seeing the field shapes. `followRefusal` does only what a refusal says, so a test can show that following each reply reaches an accepted proposal.
- **`clientOperation`** gives the contracts the generated client checks for a route, and **`successStatus`** its declared success status; a unit test checks the status table against `generated/openapi.json`. The frontend's fake transport uses both.
