# Change proposal

## Problem and intended outcome

Media integration and functional tests each open the same world: an isolated database, a seeded capture binding, a temporary blob store, and often a restricted login. That preamble is a dozen imports and about twenty lines, copied into each file.

The outcome is that those tests import `mediaWorld` (and the subject they assert on) instead of repeating that setup. Product behavior does not change.

## Change identity and linked items

- Canonical change name: `share-media-test-world`.
- Linked BI items: None. This is a test-only refactor, requested directly, with no index item.

## Current behavior and evidence

Observed on `main` at `fcdd32ef2`:

- `media-backfill.functional.test.ts`, `media-busy-decoder.functional.test.ts`, `media-renditions.functional.test.ts`, `media-image-selection.functional.test.ts`, `media-admission.functional.test.ts`, `operator-media-retirement.integration.test.ts` and `media.functional.test.ts` each call `isolatedDatabase`, `seedAuthority`, `mkdtemp`, `BlobStore.initialize` and `readMediaStoreIdentity`, then build a binding and usually `captureService` and `mediaService`.
- Restricted logins repeat the same `CREATE ROLE` statement and a short list of grants (`grantMedia`, and sometimes projection, capture read, foundation or capture).
- `mediaScopeFixture` (`tests/support/media-input-scopes.ts`) already hides this cluster for the input-scope tests. `manualFixture` also opens a store, and it stands up the HTTP app and an inventory fake.
- Intake tests import support through `#test/support/`. The code guidelines forbid a barrel of server modules.

## Scope and non-goals

In scope:

- One support helper, `mediaWorld`, that opens that world and closes it.
- Moving the seven files above onto it, including an extra decoder login created on an existing image-selection world.
- One sentence in `intake-server/TESTING.md`.

Non-goals:

- Tests that do not open a blob store, such as `edit.groups.integration.test.ts`.
- `figure-renders.functional.test.ts`, which uses `isolatedDatabase({ retainedDev: true })` and a different directory layout.
- `manualFixture` and `processingFixture`. Those worlds include HTTP, workers or inventory.
- No change to grants, revision handling, role connection limits or what a test asserts.

## Reuse and dependency assessment

No external package applies. The helper calls this server's services, grants and test database, and a published package cannot own that.

| Option                                                                    | Goal fit and strengths                                                                  | Limitations                                                                                                 | Evidence                                                      | Unknowns |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| New `mediaWorld` in `tests/support/`, same pattern as `mediaScopeFixture` | One import replaces the preamble. Callers keep the grants and limits they already used. | A test with a different database shape does not use it.                                                     | `mediaScopeFixture` and `manualFixture` on `main`, 2026-12-15 | None     |
| Extend `mediaScopeFixture`                                                | Reuses a fixture that already opens a database and a binding                            | That fixture also seeds lots and scope evidence the other tests do not want                                 | `tests/support/media-input-scopes.ts`                         | —        |
| A barrel that re-exports the production modules                           | Fewer import lines, no shared setup                                                     | The code guidelines forbid a barrel of server modules. A unit test that imported it would reach PostgreSQL. | `CODE_GUIDELINES.md` import paths                             | —        |

Recommended: `mediaWorld`. It matches the existing support fixtures and removes the setup rather than hiding the imports.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. `skip_specs: true`: the change preserves behavior and adds no product requirement.

## Impact and dependencies

Intake-server tests only. No schema, contract, dependency or runtime change. A caller that opens a pool on a role must end that pool before `close()`, which then drops the role.

## Open decisions and assumptions

Resolved: grants are listed by the caller, before and after `grantMedia`, with no hidden default for a decoder role. The empty-handle case in `media.functional.test.ts` now also opens a blob store so that file has one setup; the case does not read the store.
