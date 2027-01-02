# Runtime contracts

**Purpose** — Help maintainers use the runtime contracts within its intended boundaries.

**Include** — Local guidance on schema ownership, generation and client validation and how to interpret the results.

**Exclude** — Read [testing policy](../TESTING.md) for general test selection and [architecture](../ARCHITECTURE.md) for application ownership.

`src/index.ts` registers strict runtime schemas; `src/scalars.ts` retains the unchanged shared exact scalars. `src/capture.ts` owns manual-capture DTOs, and `src/manual.ts` owns exact review/preparation/approval/run/activity DTOs.
`src/media.ts` owns `ImageSizes`, the sizes a read lists for an image, and `imageSizes()`, which gives them. `viewSizes()` in `src/media-geometry.ts` does so for a rendered view.
`generated/openapi.json`, `generated/api.d.ts` and clients are reproducible outputs (`pnpm contracts:generate`; verify with `pnpm contracts:check`).
Clients validate returned DTOs; TS declarations alone never validate data. OpenAPI advertises implemented health/bootstrap, capture and manual review/preparation/approval/run/start/cancel/recover/activity endpoints.
Earlier generic worker components remain tested contracts, not active provider routes or authorization. JSON Schema Draft 2020-12 worker envelopes are independently versioned `bench-intake-worker/1`, distinct from HTTP `bench-intake-app/1` and canonical encoding `bench-intake-canonical/1`.

## Generated clients and runtime policy

OpenAPI is the source for generated paths, request/response types and operation validation/deadline policy. `openapi-typescript` generates `api.d.ts`; schema-name aliases preserve existing DTO imports.
`scripts/generate.cjs` gives each path parameter the schema its name means, and refuses a name it does not know; a route whose parameter takes something else declares its own.
`intake-server/src/api/server.published-routes.integration.test.ts` compares the document with the routes the server registers: their paths, the parameters they declare, and their bodies and success statuses.
It cannot see what a handler reads for itself. It compares published headers, and queries a handler parses, by name and whether each is required, and the type of a path parameter only where the route declares `params`. It does not compare a browser resource's status and media type. Check those against the handler.
`scripts/schema-references.cjs` writes each exact nested copy of a registered schema as a `$ref`, so register a widely used schema to keep it out of every place that nests it.
A private generator workspace uses its declared-compatible TypeScript 5 peer while application compilers remain TypeScript 6.
It is a development-only dependency, outside the browser runtime graph.

`openapi-fetch` owns typed request construction and response inference. The small compatibility facades in `src/client.ts` retain captureClient, manualClient and intakeClient.
`src/client-policy.ts` validates request bodies before transport and responses at runtime through the existing AJV schemas, injects CSRF, preserves safe errors, refuses redirects and applies each operation's deadline.
Where a facade accepts a caller's AbortSignal, the request ends on whichever of that signal or the deadline aborts first.
The generated `client.ts` re-exports that runtime boundary; it no longer contains a separately maintained transport implementation.

Injected transports still receive a URL and RequestInit, preserving existing consumers. Request/body serialization retains exact string scalars and caller-supplied idempotency keys.
No retry, inventory credential, target-selection authority or persistence capability is supplied by the client package.

`captureClient` uses same-origin POST commands, a bootstrap CSRF token and caller-retained UUID idempotency keys. Errors retain safe HTTP status/code (`IntakeRequestError`); 412 means explicit comparison/reload, not automatic replay.
`CaptureSnapshot` includes original source/contribution identity, separate shared Parts/lots, explicit selection modes, human notes/actor, retained read observations and a consistent cursor.
An observation is not a selection. Omitted edit fields remain unchanged; unset/unknown/clear/inherit are separate values.
Defaults cannot inherit at the repository boundary. `manualClient` sends explicit selected scope, frozen plan digest/review/target revision, and original-run revision commands.
At most ten unique lots are accepted; larger scope fails before preparation. Capture alone is never approval. Run results retain per-operation certainty, confirmed/attributed stock IDs, safe-recovery availability, numeric round order and a consistent cursor.

Boundaries preserve unknown/omitted versus `inherit`, `clear` and `set`. IDs are validated lowercase UUIDs; revisions/PKs are positive signed-64-bit strings and cursors may be zero.
Quantity strings are positive, canonical, at most 13 integer/6 fractional digits; no numbers, exponent, sign, trailing fractional zeros or whitespace.
Explicit Part/location references carry target-context and retained observation identity, not raw browser target URLs. Selected lot arrays reject duplicates and remain ordered at parsing; selected-scope owners sort them as sets before semantic canonicalization.
Batch/lot/Part selection, preparation, exact digest approval, cancellation, truthful run certainty/cursor and progress/terminal worker examples traverse actual HTTP in server tests.

Validators are compiled lazily, on a contract's first `validate`, `conforms` or `validationIssues`. TypeBox inlines every nested schema, so the large contracts repeat the same sub-schemas many times over (`ProcessingInputV7` serialises to about 700 KB).
Before the first compile, `src/validation-schemas.ts` rewrites the registry once per process. Each sub-schema that appears more than once and is at least 200 UTF-16 code units long when serialised is registered once as a shared schema (`urn:bench-intake:schema:<n>`), and its copies become `$ref`s, so ajv compiles it far fewer times.
TypeBox reuses most schema objects, so the rewrite works each out once or twice, not once for each place it stands. Ajv's `optimize` pass is off, because it takes over half of a compile and the validators run no faster for it.
A contract that uses any reference, resource or `unevaluated*` keyword (`$schema` included), or holds data that is not plain JSON (array holes, cycles, accessors and `toJSON` included), is left out and compiles from its original schema. So is every contract, for the life of the process, if `Object.prototype` or `Array.prototype` has a `toJSON` when the rewrite runs.
A fragment is shared only if it declares its own type and every property it requires, and only where ajv reads it on its own: never as an applicator branch (`allOf`, `anyOf`, `oneOf`, `if`, `then`, `else`, `not`, `dependentSchemas`), which describes the same value as its siblings, nor as a `propertyNames` schema or as `items` under `uniqueItems`, which ajv checks using context a reference loses.

A shared validator accepts and rejects exactly what the inlined schema does, but inside `anyOf` a referenced schema stops at its first error, so its issue list can be shorter.
A contract registers only the shared schemas it reaches, and falls back to its original schema if its shared form fails to register or compile; if the rewrite itself fails, every contract uses its original schema.
`validate` therefore uses the shared validators, while `validationIssues` takes its list from a listing validator, compiled from the original schema on that contract's first rejection, which reports every fault rather than the first.
A value of more than 1,000 nodes is listed by an original validator that stops at each shape's first fault, because the listing validator would check a list past its limit. So is one whose malformed list items make the listing validator throw as it compares them.
`src/validation-issues.ts` turns those errors into at most eight issues. Where a contract offers several shapes, it answers only for the shape the value selects, by JSON type and then by any field that every shape requires with fixed values, such as `schema_version` or `kind`.
When that field is missing or unknown, the one issue names it and the values it takes. Shapes with no such field are answered by the one with the fewest faults, so no reply mixes the demands of two shapes.
One of each fault comes before its repeats along a list. A reason may name schema-owned fields, types and fixed values, never what the value holds.
A caller can pass `unavailable` names its sender cannot use, such as `web_page` for a session with no web access: no reason offers them, one given as a discriminator is answered as unknown, and a fault in the value of an optional field so named is answered with leaving it out.
`conforms` answers with the shared validator alone, so a caller inside a database transaction can refuse a value there and list its issues once the transaction has ended.
`src/validation-equivalence.deep.test.ts` checks `validate` against the inlined validators over every contract's generated corpus (a sample of it outside the `deep` profile), and `validationIssues`, on a sample of the values, for the contracts in its `ISSUE_CONTRACTS` list. It also compiles every contract's listing validator.
The exported `schemas` are unchanged, so Fastify route schemas and issue paths still use the original objects, and the OpenAPI references resolve to them.
Keep the walker's keyword lists current if a contract starts using another schema keyword.

The deep test's worker runs Node with `--max-opt=1`, which limits V8's optimizing compilers. The differential test validates more than 100,000 values across the registry.
Without the flag its peak memory was several times higher locally, and it takes half as long again. The other tests run without the flag: they were slower with it.

`src/json.ts` is a server-only strict JSON/retained-document helper; browser consumers import the runtime schemas/client, not its Node byte-count helper.
It rejects decoded duplicate keys even if their values match, reserved prototype keys, unsafe/nonfinite numeric literals, comments/trailing commas, depth over 64 and payloads over 256 KiB.
Canonical v1 preserves Unicode rather than silently normalizing human text; its exact Unicode UTF-8/hash vector is retained in `vectors/canonical-v1.json` and round-tripped through real PG.
Canonicalization is not a general JSON serializer: domain number values must already be schema-authorized strings, and schema-defined sets must be sorted by the owning command.

The narrowed worker envelope supports only progress/running or terminal/completed/interrupted messages. Authentication, sequence ownership, input freshness, proposal/question shapes and accepted-result persistence belong to T06.
These examples must not be mistaken for a complete provider protocol or approval grant. `RunSnapshot` is the minimum polling/certainty contract; operation/effect detail and recovery actions are extended with T03/T04 through the coordinator, preserving version compatibility rather than silently interpreting unknown fields.
Follow the server's [boundary-focused testing guidelines](../intake-server/TESTING.md) when changing these schemas. The `.cjs` generator runs directly on pinned Node and consumes this runtime TypeScript schema source through Node's native type stripping, not an application/bundler loader.

`src/capture-intent.ts` owns the batch settings intent DTOs and the `batch_settings` edit, which names each changed setting with the saved value it replaces, with shared building blocks in `src/capture-primitives.ts` to avoid import cycles.
Browser and server share its pure `effectiveSettingsIntent` (the saved intent, or the empty one) and `batchContextFromIntent` (the batch context a save keeps for its readers).
`src/replaced-value.ts` holds the one comparison both sides use, for settings and instructions alike. It also says how a form's value stands against what is saved (`valueStanding`) and how long leave to replace it lasts (`permissionStanding`). `src/batch-settings.ts` applies the comparison to the settings: `settingsEdit` says what a save changes, naming a supplier or location together with its new record, and `settingsAfter` applies it or names the settings changed since. It also refuses an edit to a new record that the settings wouldn't use, because the choice has then changed elsewhere.
Auto, None and Manual are distinct values; Manual strings are exact. Quantity mode is deliberately absent from `batch_settings`; per-lot exact quantities stay on lot edits.

`src/catalogue.ts` owns the read-only catalogue search and candidate DTOs; `catalogueClient` is a separate facade so capture command doubles stay unchanged; its `search` takes an optional AbortSignal so an abandoned search ends its request.
Catalogue records carry exact PK strings, names, paths and coverage, and are never selections or observations.
