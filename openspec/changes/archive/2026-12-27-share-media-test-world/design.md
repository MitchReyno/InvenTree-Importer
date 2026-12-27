# Design assessment

## Context and grounding

This is a behavior-preserving test refactor. `tests/support/` already owns shared fixtures (`mediaScopeFixture`, `manualFixture`, `processingFixture`). The media files listed in the proposal copy the same database, store and role preamble instead of calling one.

No new architectural decision, dependency or migration. The helper follows that fixture pattern.

## Goals and constraints

See `proposal.md`. The helper stays in `#test/support/` and imports production modules directly. It does not become a barrel. Unit and policy tests must not import it: it reaches PostgreSQL, and the placement check follows that import.

## Decisions and alternatives

### Grants stay explicit

`mediaWorld` takes each role's purpose, connection limit, and the grants applied before and after `grantMedia`. A decoder login lists `before: ['projection', 'capture-read']` at the call site, which is the order those tests used. A hidden "decoder means these grants" default would make a later grant change invisible to the test that depends on it.

An extra login on a world that already exists uses `openMediaRole` and `dropMediaRoles`. `mediaWorld` uses the same functions.

### `close()` drops roles, then the database, then the directory

The caller ends pools it opened on a role first. `close()` then runs `DROP OWNED BY` and `DROP ROLE`, disposes the database, and removes the directory. If one of those steps fails, the later steps still run, and `close()` throws the first error. A failed role drop must not leave the isolated database behind. Failures after the directory is made drop any roles already created, dispose the database and remove the directory, then rethrow the original error. A failure to make the directory leaves the database behind (#1460).

Rejected: leaving each test to drop its own role. That is the duplication this change removes, and a missed `DROP ROLE` leaks a cluster-wide role after the database is gone.

## State, authority and failure behavior

No persisted product state. The helper's resources live for one test:

| Resource             | Set by                          | Cleared by                    | Read by                              |
| -------------------- | ------------------------------- | ----------------------------- | ------------------------------------ |
| Isolated database    | `mediaWorld`                    | `close()`                     | The test, through `db`               |
| Blob store directory | `mediaWorld`                    | `close()`                     | The test, through `store` and `root` |
| Restricted role      | `mediaWorld` or `openMediaRole` | `close()` or `dropMediaRoles` | The test, through the role url       |

`close()` does not end pools the caller opened. A pool left open on a role makes `DROP ROLE` fail; the database and directory are still removed, and the error surfaces.

The empty-handle case in `media.functional.test.ts` previously had no blob store. It now gets one, which that case does not read. The assertions are unchanged.

## Verification strategy

Existing integration and functional tests are the characterization. There is no new unit test: importing the helper from a unit file would fail the placement check.

Run the intake typecheck and the readability lint, then the seven affected files against the disposable test PostgreSQL. Cases that need `INTAKE_MEDIA_DECODER_IMAGE` skip without it. The full PostgreSQL and process tiers stay on CI.

## Migration, rollout and recovery

No migration, rollout or retained product data. The change does not alter stored rows.

## Risks and open decisions

A test that ends its role pool after `close()` will fail on `DROP ROLE` while the pool is still connected. Each moved finally ends those pools first.

None remaining as an open decision.
