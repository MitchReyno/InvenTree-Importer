# Design assessment

## Context and grounding

`contracts/src/index.ts` owns contract validation. Before this change it had one `Ajv2020` instance (strict, first error only, no coercion, defaults or property removal) with the `int64` format, and a per-name cache that compiled `schemas[name]` on first use in `validatorFor`, the only compile site in the package. `validate` throws `invalid_contract`. `validationIssues` copies bounded issues through `copyValidationIssues`, which reads every error's `instancePath`, `keyword` and `params` and walks the original schema. The intake server, the browser and the client policy reach validation through these two functions. `validationIssues` runs on every agent tool call's arguments, and on failure its list is returned to the agent.

The proposal's measurements apply: the inlined schemas total 4.4 MB, slow first compiles land inside agent tool-call transactions, and no schema uses reference or `unevaluated*` keywords.

Complexity: small. One module changes, a pure helper is added, and the public API is untouched. No new architecture, dependency or migration is involved.

## Goals and constraints

- Compiling a contract's validator for the first time stays far below the 10 s idle-in-transaction limit under load (see the proposal's problem statement).
- Every contract accepts and rejects exactly the same values, and `validationIssues` returns exactly the same ordered issues.
- Accepting a value is never slower than before, apart from the first validation in a process, which pays the one-off rewrite. Rejecting a value runs a second, inlined validator, as described below.
- Importing the contracts stays cheap: no rewriting or compiling at import.
- `schemas` stays exactly as exported today, because OpenAPI generation, Fastify route lookup and `copyValidationIssues` use it.

## Decisions and alternatives

### Deduplicate at runtime, before compiling

A pure function, `sharedValidationSchemas(schemas)` in a new `contracts/src/validation-schemas.ts`, returns the registered schemas with repeated sub-schemas replaced by `{ $ref }`, plus the list of shared sub-schemas, each with an `$id`.

- **Schema positions only.** It walks JSON Schema keywords: the members of `properties`, `patternProperties`, `$defs` and `dependentSchemas`; the elements of `anyOf`, `oneOf`, `allOf` and `prefixItems`; and the values of `items`, `not`, `if`, `then`, `else`, `contains`, `propertyNames`, `additionalProperties`, `unevaluatedProperties`, `unevaluatedItems` and `additionalItems`. Keyword values that are data (`enum`, `const`, `required`, a `properties` map itself) are never replaced.
- **What counts as shared.** A sub-schema that appears at least twice across the eligible contracts, identified by its serialised form, and at least 200 characters long. Outermost matches are replaced first, and each shared schema's own children are rewritten the same way, so shared schemas reference each other.
- **Only where moving a fragment cannot change its meaning.**
  - A contract that uses any reference or resource keyword (`$ref`, `$id`, `$defs`, `$anchor`, dynamic references, `definitions`, `$schema`, `$vocabulary`) or `unevaluated*`, or whose data is not plain JSON (`undefined`, functions such as a `toJSON`, accessors, bigints, non-finite numbers, array holes or cycles, which would make two different schemas serialise alike or could not be walked safely), is left out of the rewrite; data is inspected through property descriptors, so no getter runs. It contributes nothing to sharing and compiles from its original schema in the original-only ajv instance, so its own `$id`s can never meet a generated one.
  - Under strict mode ajv checks keywords against the types and properties around them. A fragment is shared only if it declares its own `type`, has no `patternProperties` and requires only properties it defines itself. It is never shared as an applicator branch (`allOf`, `anyOf`, `oneOf`, `if`, `then`, `else`, `not`, a `dependentSchemas` member, or a `propertyNames` schema, which ajv checks in a string context that a reference resets): a branch describes the same value as its parent and siblings, and a `required` anywhere in that scope may name a property only the branch defines. A branch's own property schemas describe other values and can still be shared.
  - `items` under `uniqueItems` stays inline, because ajv chooses how to compare items for uniqueness from the item schema's type.
- **The original schema decides.** On the first compile, `index.ts` runs the rewrite once and keeps an ajv instance for the shared form; if the rewrite itself throws, the shared form is disabled and every contract uses its original schema. Each contract registers only the shared schemas it reaches, then compiles its rewritten schema. A contract that reaches none gains nothing from that, so it uses its original validator, which also serves its issues. If registering or compiling fails, that contract uses a validator compiled from its original schema instead, which reports the original's own error if the schema is faulty, so one bad fragment affects only the contracts that use it. Whether a later contract reaching the same fragment also falls back depends on the failure: ajv keeps a schema that failed its meta-schema check, and registering it again throws, so those contracts fall back too; a failure before ajv stores the schema leaves the next contract free to register it. Registering per contract is a performance choice: it avoids registering all shared schemas before the first validation.

ajv compiles a shared schema that contains references once, as its own function. A shared schema with no references of its own may still be inlined into each validator, because of ajv's default `inlineRefs`. The measured compile times reflect both behaviours.

Rejected alternatives and their measurements (79 MB precompiled standalone code, hand-written `Type.Ref` restructuring, raising the timeout) are recorded in the proposal.

### Issue lists come from the inlined schema

A referenced schema compiled as its own function stops at its first error even inside `anyOf`, where the same schema inlined keeps reporting (`/kind` `type` and then `const`, for example). Accept-or-reject answers are identical, but issue lists from the shared validators would be shorter in 72 contracts.

So `validate` uses the shared validators only, and `validationIssues` first runs the shared validator: an accepted value returns `[]` at once. A rejected value is checked again by a validator compiled from the original inlined schema, in a separate ajv instance, lazily per contract, and its errors become the issues. Issue lists are identical by construction, and the inlined compile happens only on a contract's first rejection, the same cost every path paid before.

Rejected: never placing a reference beneath a composite keyword (`anyOf`, `oneOf`, `not`, `if`/`then`/`else`, `contains`, `propertyNames`, `additionalProperties`). That keeps the shared validators' errors identical, but most of the duplication sits inside unions. Measured, it left `ProcessingInputV7` at 2.36 s (from 2.43 s) and validating every contract at 8.1 s (from 10.9 s), so it gave up nearly all of the gain.

Accepted trade-offs:
- About 240 ms per process for the rewrite, on the first validation.
- When a contract's shared validator rejects a value, `validationIssues` runs a second, inlined validator, and the first such rejection compiles it. So a contract's first rejected value can cost both compiles, and a rejected tool argument can still pay a slow compile inside a transaction. Contracts that use their original validator throughout run it once. Accepted values, which are every successful tool call and every check the service makes on its own data, no longer pay a slow compile.

### Number shared schemas in discovery order

Each shared schema's `$id` is `urn:bench-intake:schema:<n>`, numbered in the order the rewrite first meets it and keyed internally by serialised form. Numbering is deterministic for a given registry and needs no hashing, so the module runs unchanged in the browser, which bundles `@invimport/contracts`. Generated ids cannot collide with each other, and contracts with ids of their own are left out and compiled in a separate instance. Ids only have to be unique within one ajv instance; they are never persisted or sent anywhere.

Rejected: an id from a SHA-256 of the content, because `node:crypto` is unavailable in the browser and stable ids across registry changes have no consumer.

## State, authority and failure behavior

State is process-local and in memory: one shared compiler is published per process, and validators are cached per name in it and in the diagnostic instance. A failed registration or compile of a contract's shared form falls back to its original schema. Ajv's own behaviour is unchanged. Observed for a schema that fails ajv's meta-schema check (such as `maxLength: -1`): it stays cached in its instance, so a second compile of the same contract succeeds, exactly as before this change. Other compile failures, such as a missing reference, can fail again on retry.

Authority, persistence, revisions and effects are not involved. Validation outcomes are the security boundary here, and the tests exist to prove they do not change.

## Verification strategy

| Outcome or risk | Check | Boundary established |
| --- | --- | --- |
| Results and issues are unchanged | `contracts/tests/validation-schemas.test.ts` builds its own samples for every contract: three seeded samples, then one sample for every branch of every union, record values included, with one entry for each record pattern, nested unions included, whose ancestor unions choose the branches that lead to it. Pattern strings come from a pool of realistic values checked against the pattern. Mutations at up to 60 paths for the seeded samples and 2 for each branch sample: each value nulled, each object key removed, an unknown key added to each object, each array emptied, shortened by one, given its first item twice and grown to 11 and 101 items, each number moved to nearby and boundary values, and each string replaced by realistic and boundary values, including an `int64` overflow. The repository fixture is included. Each value is checked against an independently compiled inlined validator: the shared validator and production `validate` must agree on every contract, and production `validationIssues` must return the same ordered issues for the contracts that report differently through references and for the production callers' contracts. At least 280 contracts must see an accepted value. | Equivalence over generated and fixture data; not every possible value |
| The rewrite only touches what it may | Unit cases: schema-like `const`/`enum` data and small schemas stay inline; type-dependent fragments, applicator branches (including a union branch defining what a sibling `allOf` member requires) and `items` under `uniqueItems` stay inline, and strict ajv compiles the rewritten parents with the same results; a contract whose data is not plain JSON is left out; contracts with resource-relative keywords, their own ids or unserialisable values are left out; repeated sub-schemas become references, and shared schemas reference each other | The pure helper's contract |
| A failed registration falls back | `contracts/tests/validation-retry.test.ts` (its own process): the second generated-id registration fails, the contract still gets its original verdict, and a later contract that reaches the failed schema registers it and is seen compiling a schema with generated references | Per-contract fallback |
| A contract reaching no shared schema compiles once | `contracts/tests/validation-compile-once.test.ts` (its own process): `validationIssues('Health', {})` compiles one validator | No duplicate work for unshared contracts |
| A failed rewrite falls back | `contracts/tests/validation-rewrite-failure.test.ts` (its own process): a contract whose keys cannot be listed makes the rewrite fail, and every other contract still validates from its original schema | Rewrite-failure fallback |
| A left-out contract validates apart | `contracts/tests/validation-left-out.test.ts` (its own process): a contract added with the first generated id, two sharing a fragment that declares another draft's `$schema`, and two sharing a fragment ajv rejects, with a contract registering the first generated id beforehand: the rejected ones report the original error, the others validate and report issues, and unrelated contracts still validate | The original-only fallback |
| The tests tell plausible implementations apart | Negative controls: treating `const` as a schema, sharing any typed fragment, dropping `format` or `uniqueItems` from rewritten schemas, taking issues from the shared validator, and publishing before registering each make a test fail. Undoing the branch (including `dependentSchemas`), plain-JSON, `$schema` or `uniqueItems` rules, dropping `maxItems` or `maximum`, pointing one of the rewrite's references at the wrong shared schema, dropping a nested union's last branch, sharing `propertyNames`, dropping `maxLength`, removing either fallback, not following record values to their unions, or accepting array holes or cycles also fails a test. A `LiveSubscribe` case refuses a repeated cursor and 101 cursors beside two- and 100-cursor controls | The tests' discriminating power |
| No caller regresses | `pnpm --filter @invimport/contracts test`, `pnpm test:intake`, the frontend tests and build, the typechecks, `pnpm lint:readability`, Prettier | Existing contract, HTTP and UI behaviour |
| Compile speed | Fresh-process first validations and compile-all, before and after; recorded in the PR | Performance claim, on this machine |
| The flaky PG tests stop failing for this reason | The five affected PG files at concurrency 4 on the test server, then the full PG tier | Removal of the compile-in-transaction cause; other flakiness is out of scope |

The differential test takes about 70 s, mostly compiling every contract inlined for its reference validators and building a sample for each of the registry's 21,606 union branches.

## Migration, rollout and recovery

Nothing to migrate, and nothing persisted or sent over the wire changes. Rolling back means reverting the commits. The browser bundle gains the helper module; bundle size was not separately measured.

## Risks and open decisions

- **A keyword the walk misses.** A sub-schema under an unknown keyword stays inline, which is safe and only slower. A keyword wrongly treated as a schema is the dangerous direction; the list is explicit and the tests and controls check it.
- **Generated samples do not reach every branch.** The equivalence rests on JSON Schema semantics for the supported subset, with the tests as strong supporting evidence, not exhaustive proof.

No open decisions.
