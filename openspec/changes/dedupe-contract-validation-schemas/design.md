# Design assessment

## Context and grounding

`contracts/src/index.ts` owns contract validation. It has one `Ajv2020` instance (strict, first error only, no coercion, defaults or property removal) with the `int64` format, and a per-name cache that compiles `schemas[name]` on first use in `validatorFor`. That is the only compile site in the package. `validate` throws `invalid_contract`. `validationIssues` copies bounded issues through `copyValidationIssues`, which reads `instancePath`, `keyword` and `params` and walks the original schema. The intake server, the browser and the client policy all reach validation through these two functions.

The proposal's measurements and evidence apply: the inlined schemas total 4.4 MB, slow first compiles land inside agent tool-call transactions, and no schema uses reference or `unevaluated*` keywords.

Complexity: small. One module changes, a pure helper is added, and the public API is untouched. No new architecture, dependency or migration is involved.

## Goals and constraints

- Compiling a contract's validator for the first time stays far below the 10 s idle-in-transaction limit under load (see the proposal's problem statement).
- Every contract accepts and rejects exactly the same values, with the same first error (`instancePath`, `keyword`, `params`) and therefore the same issues.
- Importing the contracts stays cheap: no rewriting or compiling at import.
- `schemas` stays exactly as exported today, because OpenAPI generation, Fastify route lookup and `copyValidationIssues` use it.

## Decisions and alternatives

### Deduplicate at runtime, before compiling

A pure function, `sharedValidationSchemas(schemas)` in a new `contracts/src/validation-schemas.ts`, returns two things: the registered schemas with repeated sub-schemas replaced by `{ $ref }`, and the list of shared sub-schemas, each with an `$id` (see the next decision).

- **Schema positions only.** It walks JSON Schema keywords: the members of `properties`, `patternProperties`, `$defs` and `dependentSchemas`; the elements of `anyOf`, `oneOf`, `allOf` and `prefixItems`; and the values of `items`, `not`, `if`, `then`, `else`, `contains`, `propertyNames`, `additionalProperties`, `unevaluatedProperties`, `unevaluatedItems` and `additionalItems`. Keyword values that are data, such as `enum`, `const`, `required` and a `properties` map itself, are never replaced. The prototype proved this matters: replacing a `properties` map produces an invalid schema.
- **What counts as shared.** A sub-schema that appears at least twice across all contracts, identified by its serialised form, and at least 200 bytes long. Outermost matches are replaced first, and each shared schema's own children are rewritten the same way, so shared schemas reference each other.
- **When it runs.** `validatorFor` computes the rewrite once per process, on the first compile, registers the shared schemas with `ajv.addSchema`, and then compiles the rewritten contract. ajv compiles a shared schema once and reuses it for every validator that references it.

Rejected alternatives and their measurements (79 MB precompiled standalone code, hand-written `Type.Ref` restructuring, raising the timeout) are recorded in the proposal.

Accepted trade-offs:
- About 239 ms per process for the rewrite, on the first validation. In a fresh process that is far less than one large inlined compile.
- `schemaPath` in ajv errors now points into shared schemas. Nothing reads it.

### Number shared schemas in discovery order

Each shared schema's `$id` is `urn:bench-intake:schema:<n>`, numbered in the order the rewrite first meets it, and keyed internally by serialised form. Numbering needs no source changes. It is deterministic for a given registry, can never collide, and needs no hashing, so the module runs unchanged in the browser, which bundles `@invimport/contracts`. Ids only have to be unique within one process's ajv instance; they are never persisted or sent anywhere.

Rejected: an id derived from a SHA-256 of the content. `node:crypto` is unavailable in the browser, and its only advantage, ids that stay the same when other contracts change, has no consumer.

## State, authority and failure behavior

State is process-local and in memory: the shared schema registration happens once and validators are cached per name, as today. If the rewrite or a compile throws (a malformed schema would already throw today), the error propagates from `validate` exactly as a compile error does now. No validator is cached for a failed compile, so a later call retries.

Authority, persistence, revisions and effects are not involved. Validation outcomes are the security boundary here, and the differential test exists to prove they do not change.

## Verification strategy

| Outcome or risk | Check | Boundary established |
| --- | --- | --- |
| Rewritten validators behave identically | New differential test in `contracts/tests/validation-schemas.test.ts`. For every registered contract it builds a sample with TypeBox `Value.Create` and derives mutations: each required property removed, an unknown property added, the value replaced by wrong types (`null`, a number, a string, an array). It also includes the repository's contract fixtures. Each value goes through an inlined validator and a rewritten validator, and the test asserts the same boolean and the same first error (`instancePath`, `keyword`, `params`). | Validation equivalence over generated and fixture data for all contracts; it does not prove every possible value |
| The rewrite only touches schema positions | Unit cases in the same file: an `enum`/`const` value and a `properties` map that repeat are not replaced; repeated sub-schemas are replaced by references; shared schemas reference each other | The pure helper's contract |
| The test can tell plausible implementations apart | Negative control during implementation: also replace `const` values, and expect the differential test to fail | The test's discriminating power |
| No caller regresses | `pnpm --filter @invimport/contracts test`, `pnpm test:intake`, the frontend tests, both typechecks, `pnpm lint:readability`, Prettier | Existing contract, HTTP and UI behaviour |
| Compile speed | Re-measure first-compile times and compile-all in a fresh process against the inlined baseline; record in the PR | Performance claim, on this machine |
| The flaky PG tests stop failing for this reason | Rerun the five affected PG files under load on the test server; count `tool_failed`/`agent_unknown` failures, then run the full PG tier | Removal of the compile-in-transaction cause; other flakiness causes are out of scope |

## Migration, rollout and recovery

Nothing to migrate. Nothing persisted or sent over the wire changes. Rolling back means reverting the commit. The browser bundle gains only the small helper.

## Risks and open decisions

- **A keyword the walk misses.** A sub-schema under a keyword the walker doesn't know would stay inline, which is safe and only slower. A keyword wrongly treated as a schema is the dangerous direction; the keyword list is explicit and the differential test checks it.
- **Generated samples may not reach deep branches.** `Value.Create` builds one default per union, so some branches go unsampled. The equivalence argument rests on JSON Schema semantics (no `unevaluated*` or reference keywords exist); the test is strong supporting evidence, not exhaustive proof.

No open decisions.
