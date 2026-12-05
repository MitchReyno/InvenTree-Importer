# Change proposal

## Problem and intended outcome

`@invimport/contracts` validates data with ajv validators compiled on first use from TypeBox schemas. TypeBox inlines every nested schema, so the large contracts are very large: `ProcessingInputV7` serialises to 691 KB of JSON, and all 296 registered contracts to 4.4 MB. Compiling one is slow and allocates heavily.

That cost lands at unpredictable moments, including inside database transactions. In the PG test tier, agent tool calls compile `SessionEnvelope` and `SessionStageProposeArgs` on first use inside their transaction. Under load, the seven compiles followed by a timeout took 30.6–51.6 s; others were far faster. PostgreSQL ended the transactions under the app pools' 10 s `idle_in_transaction_session_timeout`. The tool call then answered `tool_failed`, the synthetic agent's publish was refused, and its session turn failed as `agent_unknown`. In a diagnostic run, seven of these timeouts followed slow compiles; the flaky `stage-outputs`, `stage-briefs`, `match`, `identify` and `stage-profile` PG tests also failed in other ways. A loaded production server's first tool call after a restart is exposed to the same failure.

The intended outcome is that compiling a contract's validator is fast enough never to approach that timeout, with every validation result unchanged.

## Change identity and linked items

`dedupe-contract-validation-schemas`.

Linked BI items: None. This came from investigating test-tier flakiness after PR #313, not from an indexed item.

## Current behavior and evidence

- `contracts/src/index.ts` keeps one shared `Ajv2020` instance and compiles `schemas[name]` on the first `validate(name, …)` or `validationIssues(name, …)`, caching the result per name. This lazy design keeps importing the contracts cheap, because a server must answer its health check within seconds of starting.
- Measured on 2026-12-03, in a fresh process at load 37 on 10 cores: the first validation of all 296 contracts took 10.5 s, and `ProcessingInputV7` alone took 2.3 s. Inside long-lived test processes with large heaps, the seven `SessionEnvelope` and `SessionStageProposeArgs` compiles followed by a timeout took 30.6–51.6 s.
- Diagnostics added temporarily to a load run of four flaky files found 7 tool calls ended by `idle-in-transaction timeout`. Each timeout error was logged within about a quarter of a second after a 30.6–51.6 s compile of `SessionEnvelope` or `SessionStageProposeArgs` finished in the same process. The same run logged 10 other connection errors, such as queries on connections that were no longer queryable; the log does not tie them to those timeouts.
- No registered schema uses `$ref`, `$id`, `$defs`, `$anchor`, `$dynamicRef`, `unevaluatedProperties`, `unevaluatedItems` or `dependentSchemas`.
- `copyValidationIssues` (`contracts/src/validation-issues.ts`) uses each ajv error's `instancePath`, `keyword` and `params`, and walks the original registered schema.

## Scope and non-goals

In scope:
- Before compiling, rewrite the schemas the validators are built from: register each repeated sub-schema once and replace its copies with references.
- Keep compiling lazy and the public `validate`, `validationIssues` and `schemas` exports unchanged.
- Keep `validationIssues` lists identical by taking them from inlined validators when a value is rejected.
- Add a differential test checking that the rewritten validators accept and reject as the inlined ones do over the test corpus, and that issue lists agree over that corpus for nine selected contracts.
- Update the contracts README.
- Run the contracts tests with V8's optimizing compilers limited (`--max-opt=1`), which lowered the differential test's peak memory in local runs; whether that is enough on CI is checked by the PR's CI run.

Not in scope:
- Changing any schema's meaning, the TypeBox definitions, OpenAPI or other generated files.
- Fastify route schemas, which use the original `schemas` objects.
- Database timeouts or PostgreSQL test-tier configuration.
- Unrelated causes of test flakiness. The `validation_failed` refusal seen once, an identity without its observation set, is recorded in notes for separate follow-up.

The frontend runs the same `validate` code, so it gets the same improvement; its bundle gains the small helper module, which was not separately measured.

## Reuse and dependency assessment

Installed: `ajv` 8.20.0 and `@sinclair/typebox` 0.34.52 (`contracts/package.json`, `pnpm-lock.yaml`). The options were measured with local prototypes on 2026-12-03. I did not fetch documentation pages for this assessment; ajv's `addSchema`/`$ref` behaviour and its standalone output were checked by running them against the real contracts.

| Option and relevant version | Goal fit and strengths | Limitations, risks and total adoption cost | Primary evidence and date checked | Unknowns / proof of fit |
| --- | --- | --- | --- | --- |
| Deduplicate repeated sub-schemas at runtime: ajv 8.20.0 `addSchema` with `$id`, plus `$ref` (recommended) | Compiling all contracts drops from 9.2 s to 0.8 s. First compiles: `SessionEnvelope` 258 → 60 ms, `ProcessingInputV7` 1,926 → 133 ms. No new dependency or generated artifact; the API is unchanged | About 100 lines of custom code that must recognise schema positions correctly. A one-off rewrite of about 240 ms per process, on first validation. Referenced schemas report fewer errors inside `anyOf`, so issue lists must still come from inlined validators (see design) | Local prototype over all 296 contracts, 2026-12-03 | The differential test must provide checks of accept/reject agreement over the test corpus and of ordered issue lists for nine selected contracts |
| Precompile ajv standalone validators at build time (ajv 8.20.0 `ajv/dist/standalone`) | Removes runtime compiles entirely | The generated code is 79 MB for all contracts, 6.3 MB gzipped, and still 8 MB after deduplication. Too large to load, review or bundle | Local prototype, 2026-12-03 | Rejected on size |
| Restructure the TypeBox definitions by hand with `Type.Ref` and `$id` (@sinclair/typebox 0.34.52) | Shared schemas become explicit in source | Edits across many of the 296 contracts and every future one. Easy to miss a shared copy. OpenAPI generation and the Fastify route-schema lookup would have to handle references | Repository source, 2026-12-03 | Not prototyped; the effort and churn clearly exceed the runtime rewrite |
| Raise `idle_in_transaction_session_timeout` for tests | Hides the test symptom quickly | Leaves the slow compiles in production and the frontend, and production keeps the timeout risk | Pool settings in `intake-server/src/db/database.ts`, 2026-12-03 | Rejected: it treats the symptom, not the cause |

Recommendation: deduplicate at runtime. It removes most of the compile cost at its source, at the point the cost occurs, with no dependency or generated artifact. A custom rewrite is justified because no maintained package deduplicates TypeBox output into ajv references. The rewrite is small and mechanical, and a differential test against the inlined validators can check it over a broad corpus.

## Capabilities

### New capabilities

None.

### Modified capabilities

None. The change declares `skip_specs: true`: it preserves behaviour, every contract accepts and rejects exactly the same values with the same reported issues, and only how validators are compiled changes.

## Impact and dependencies

- `@invimport/contracts`: `src/index.ts` and a new helper module, used by the intake server, the browser and the generator.
- Aims to stop the `agent_unknown` turn failures that followed slow compiles in the PG tier; whether they recur is checked in verification.
- No database, API, OpenAPI or generated-file change. No prerequisites.

## Open decisions and assumptions

- Assumption: a sub-schema is shared once it appears at least twice and serialises to at least 200 UTF-16 code units when serialised. Smaller ones cost more as references than they save. The threshold only affects speed, not results.
- Assumption: the rewrite runs once per process on the first validation, not at import, so importing the contracts stays cheap.
