# Shared code guidelines

Apply these rules to new and changed code. Before writing, changing or reviewing code, read this file and the owning application's guidelines: [backend](backend/CODE_GUIDELINES.md), [frontend](frontend/CODE_GUIDELINES.md) or [intake server](intake-server/CODE_GUIDELINES.md). [AGENTS.md](AGENTS.md#read-the-code-guidelines-first) states the full requirement. Read [ARCHITECTURE.md](ARCHITECTURE.md) for application ownership.

Improve the code you touch proportionately. A focused task does not authorize an unrelated rewrite; application documents own language/framework details.

## Plan before implementation

Plan **before implementing anything**. Nontrivial work is planned as an OpenSpec change ([docs/openspec.md](docs/openspec.md)): its proposal, design and tasks hold the plan, and its `notes.md` records departures and surprises during implementation. Small work outside a change puts its plan in the PR description. Read the relevant code/contracts, then record:

- Scope, non-goals, affected files and public interfaces.
- Dependencies, ownership and meaningful alternatives.
- Package research and rationale.
- Implementation steps and independent verification, including adverse cases.

Update the plan as evidence changes, and note the departure in `notes.md`; never backdate it. Planning adds no human approval gate where autonomous work is already authorized.

Prefer existing helpers, public framework APIs and suitable maintained packages. Before adding a dependency, assess its required guarantees, compatibility, maintenance, licensing/security and dependency cost using authoritative sources or versioned APIs. Record what is proved and what remains untested.

No package is required for trivial logic. Do not substitute a library list for research or rewrite qualified code without a reason. Explain custom policy that packages cannot own, especially exact bytes, payload-bound idempotency and protected-target authority.

## Database contents

Until real batches exist, rows written before a change need not stay readable. [AGENTS.md](AGENTS.md#database-contents) states the rule. When the change cannot read some of those rows, the plan names them and they are removed: usually the batches and related data. Configuration and unaffected rows stay. When the change stores a new shape, it adds a migration for that shape only, and it adds no backfill, dual-read or stored-shape shim. Applied migration files, the schema compatibility gate and external-effect rules stay.

## Readability and responsibility

- Use domain names, explicit control flow and units where needed. Explain constraints/tradeoffs; remove stale comments and obsolete callers.
- Give functions, components and modules coherent responsibilities. Extract meaningful operations or effects, not arbitrary line counts. Keep cohesive schemas/tables together when splitting obscures the contract.
- Separate parsing, validation and decisions from filesystem, network and UI effects. Keep orchestration at one level of detail, with validation, effects and recovery order visible.
- Pass dependencies/configuration explicitly. Define state/resource ownership and lifetime; avoid hidden globals, circular dependencies, catch-all helpers and imports that start work.
- Prefer composition. Add abstractions for concrete callers, and keep helpers at the narrowest owning boundary. Share policy through intentional interfaces rather than copying it or importing presentation into lower layers.

## Readable TypeScript

Before review, run `pnpm format:readability`, `pnpm format`, `pnpm lint:readability` and `pnpm format:check`. Editor and hooks use the same config; generated contracts, preserved evidence and immutable migrations retain their byte policies. Formatting cannot fix unclear names or mixed responsibilities.

- Write one statement and variable declaration per line. Use braces for branches/loops, including early exits. Avoid compressed callbacks, nested ternaries and joined assignments/declarations.
- Name intermediate values that explain domain decisions or asynchronous results. Separate query results from row selection, mapping and fallback when combining them obscures behavior. Keep trivial expressions inline.
- Extract named operations when callbacks/functions mix validation, persistence, transport and projection. Preserve visible transaction, authorization and uncertain-effect ordering; validate altered boundaries as behavior changes.
- Let the formatter expand argument lists, objects and types. Write substantial SQL as readable multiline templates with named results and parameter arrays easy to compare with placeholders. Never rewrite immutable migrations or exact request/approval bytes for appearance.
- Review conceptual density after formatting. Extract by responsibility with explicit inputs/results, without line quotas or helpers that hide state in closures.

### Import paths

Import a file in the same folder, or below it, with `./`. Import anything else in the package's `src` from its root with `#/`, for example `#/db/database.ts` or `#/components/ui`. Intake-server tests import support and fixtures through `#test/support/` and `#test/fixtures/`. Support and fixture modules keep relative imports among themselves. The VM smoke tests also keep relative imports so they load over older app images. Other packages keep relative paths to test support and fixtures outside `src`. Import other workspace packages by name, such as `@invimport/contracts`, never by a relative path into their folders.

The intake server defines `#/` as a `package.json` subpath import, which Node resolves natively, so plain-Node tools and type-stripped utilities load the same specifiers as `tsx`. The frontend defines it in `tsconfig.json` `paths` and the Vite alias, and keeps its extensionless specifiers. `#` rather than `@` keeps these paths distinct from scoped packages.

The frontend has three barrels: `#/components/ui` for display components, `#/forms` for form inputs and fields, and `#/context` for React contexts with their providers and hooks. Other code imports from the barrels; files inside `components/ui/`, `forms/` and `context/` import modules directly, and so does a module that a context file imports at runtime, so no folder can form a runtime cycle through a barrel. Type-only imports are erased and may use a barrel. Do not add barrels for folders with domain logic or server modules; import the owning module.

### Import order

Prettier sorts `import` declarations through `@ianvs/prettier-plugin-sort-imports`, so `pnpm format`, format-on-save and the commit hook all apply the order and `pnpm format:check` reports drift. Do not order imports by hand. The groups, each separated by a blank line, are:

1. Node built-ins, such as `node:path`. Write the `node:` prefix: it puts a built-in in this group whichever Node version runs the formatter.
2. Third-party packages.
3. Workspace packages, `@invimport/*`.
4. The package's own `#/` and `#test/` paths.
5. Relative paths.

Within a group, declarations sort by module path, ignoring case. Inside braces, value names come first and inline `type` names after them, each set sorted by name, ignoring case: `{ validate, type MediaReceiptDto }`. An `import type` declaration sorts with the other declarations and is not merged into a value import.

A side-effect import, such as `import './setup.ts'`, never moves, and no import moves across one, because its position can decide what runs first. Imports are sorted separately above and below it. Comments directly above the first import stay at the top of the file and do not follow that import, so check a directive written there, such as an ESLint disable, after formatting. A comment directly above any later import moves with that import. A statement written before or between imports ends up below them and takes its own comments with it, so keep a file's header comment above an import, not above such a statement. CommonJS `require` calls are not sorted. The order is set by `importOrder` in `.prettierrc.json`.

### Separate declarations and responsibilities

Leave a blank line around function declarations, function-valued variable declarations and class/object methods. Keep overload signatures with their implementation, and separate the logical phases inside a function. A formatter passing does not establish readable structure.

Review functions that require holding several unrelated stages in memory. Split at meaningful boundaries such as validation, authority lookup, input materialization, persistence, transport and projection. Keep the order visible; do not replace a long function with tiny wrappers or a helper that secretly owns all its state.

### Checked rules and review boundaries

The readability fix/check commands cover shared runtime TypeScript; `pnpm test:readability` exercises the configured rules. The same maintained ESLint rules run through frontend lint, local hooks and selected TypeScript CI. They enforce branch braces, separate variable declarations, blank lines around ordinary/exported functions and direct arrow/function-expression declarations, and blank lines around class methods. TypeScript overload signatures stay with their implementation.

Type-aware rules in `tooling/eslint/typed-rules.mjs` cover `src` in every TypeScript package: a promise must be awaited, returned or marked `void`; an async function must not be passed where a void callback is expected (JSX attributes such as event props excepted); `await` needs a promise; and a `switch` over a union must name every member. Frontend lint applies them to the frontend. `pnpm lint:readability` applies them, with typescript-eslint's recommended rules, to intake-server, contracts and media-decoder.

Generated contracts, exact vectors, preserved fixtures, immutable migrations and design references are excluded from this source-style check. Their owning validation still applies. The check does not infer functions returned by factories such as `useCallback`, inspect object-method spacing or decide whether a function has too many responsibilities: reviewers must check those explicitly. A green formatter/linter is necessary, not sufficient.


### Patterns to avoid

- **Positional or indirect API types**, such as `Parameters<typeof answerQuestion>[6]`. Use a named domain type such as `ProcessingAnswerDto`, so a reader can understand the argument without counting another function's parameters.
- **Type guarantees that exceed validation**, such as a generic `unseal<T>` that verifies a hash and parses JSON before returning `value as T`. Return `unknown` until shape and domain checks establish the type, or provide a named decoder that performs those checks. Integrity and schema validation are different guarantees.
- **Compound guards that mix unrelated decisions** or hide policy in nested ternaries. Give distinct checks meaningful names or explicit guard clauses, preserving authorization, lock and effect ordering. Keep simple conditions inline.
- **Deep projections over raw database rows** that combine relationship lookup, defaults, validation and DTO construction in nested `map`/`filter` expressions. Build named indexes and focused projections when needed; avoid repeatedly changing what a generic `row` or `value` represents.
- **HTTP handlers that mix authorization SQL, filesystem/blob work and response policy**. Use owning repository/service interfaces for authorized object lookup and keep the handler's request/response orchestration apparent. Make materially different download or effect cases explicit.
- **Error-message matching and catch-all failure classification** that can turn infrastructure faults into malformed user input or successful absence. Use typed/tagged domain errors, explicit known cases and a distinct unexpected-failure path; preserve causes and retained outcomes.
- **Unexplained numeric limits or units**, such as `86400000` or `245760` inside business logic. Name consequential policies with their units, such as `MIN_GC_AGE_MS` or `MAX_SNAPSHOT_BYTES`, and explain the reason when it affects safety or supported scope.

These are review requirements for new and changed code. Fix the relevant occurrences before submission; document a concrete exception when keeping a cohesive expression or declaration is clearer. Do not turn the examples into arbitrary line-count quotas or a mandate for unrelated refactoring.

## Contracts, effects and failures

- Validate untrusted data at boundaries; types/casts do not validate runtime input. Distinguish missing, invalid, empty and unavailable values. Document units, output shapes, effects and limits.
- Report failures at their owning response boundary. Preserve causes and known outcomes; never turn failed lookups or partial work into success. Release resources deliberately on failure/cancellation.
- Validate before dependent effects. Retain stable identities and distinguish planned, attempted and confirmed outcomes. Never blindly replay unknown writes or claim atomicity across local and remote effects.
- Bound waits, retries and concurrency. Define ownership, cancellation, rate budgets and failure propagation before adding workers. Optimise measured bottlenecks.
- Discover portable paths from explicit input/configuration/runtime context. Preserve caller-cwd meaning and state namespaces unless explicitly migrating them; never embed developer checkout/home/temp paths.
- Keep secrets out of exports, source, fixtures, logs and errors. Private source facts belong only in approved access-controlled inputs/outputs under their retention policy. Use safe identifiers; do not leak facts through unrelated exports or diagnostics.

## Testing and tools

The [testing guide](TESTING.md) owns the kinds of test, where each goes, the placement checks, the speed budgets and the rules for good tests in every package.

- Test observable behavior and meaningful failures, not implementation copies or prose. Add regressions for behavior changes; docs-only edits need reference/consistency checks.
- Make live and hardware requirements explicit; fake evidence does not prove production guarantees.
- Mock external boundaries without removing the behavior under test. Exercise real serialization/adapters against isolated targets when their behavior matters.
- Follow declared versions, lockfiles and configured checks. Add tools only for demonstrated correctness/maintenance benefits; document pins/compatibility and avoid unrelated formatting or competing formatters.
- Run the owning application checks and [AGENTS.md](AGENTS.md) requirements. Root pnpm commands delegate to applications. Report failures, skips and limits honestly.

### Standalone Node tools

Use `.cjs` for new standalone Node utility, maintenance, validation and qualification commands **outside application runtime and tests**. It selects CommonJS independently of `type: module` and runs directly on Node without an application build/loader.

This rule excludes tests/fixtures (including CJS utility tests), frontend/runtime TypeScript, Python/shell and established framework ESM config. Keep their owning conventions. Declare and pin packages even for standalone tools.

If a utility consumes application TypeScript through pinned Node's native type stripping, document that source boundary. Do not add a second loader or duplicate contracts for the utility.

## Documentation and review

### Make Markdown readable

Lead with the document's purpose and current status. Give each paragraph one connected idea; separate prerequisites, actions, outcomes and exceptions when they need different attention. A paragraph that is hard to scan needs editing, not fixed-width wrapping.

Use descriptive headings for distinct topics, lists for parallel rules or ordered steps, and tables for real comparisons. Prefer direct verbs and specific nouns. Remove repeated explanations while keeping the owning rule explicit; retain necessary qualifications rather than burying them in a long sentence.

For example, replace “Cancel the run; an authorized request may finish, cancellation is not rollback, and inspect retained effects before recovery” with:

> Cancel the run to stop new dispatch. Cancellation does not roll back an already authorized request.
>
> Before recovery, inspect the retained effects; an in-flight request may have finished.

Use paragraph size as a review signal, not a word quota. Check the rendered reading order and whether headings, lists or tables clarify it. Do not fragment connected prose into one-sentence sections or turn every sentence into a bullet.

### Preserve source and meaning

Write each paragraph/list item on one source line and rely on soft wrap. Preserve list nesting, code blocks, tables, frontmatter, raw HTML, intentional hard breaks and semantic whitespace. Use Markdown-aware tooling and verify meaning after reflow.

Keep shared architecture/guidance at root and application contracts in their owning documents. Audit active links and anchors when moving sections. Keep the distinction between plans, observed behavior and untested capability. Architecture documents describe the current code; put validation results in the PR description and implementation history in the owning change's `notes.md`.

### Evidence goes on the PR

Do not commit evidence: screenshots, browser or video captures, recorded command, probe or benchmark output, and review receipts. Attach it to the PR description instead: upload images and video through GitHub's attachment upload (for example `github-pr-tools` `--attach`), and use fenced blocks for trimmed text output. When there are three or more items, put them in one collapsible section:

```html
<details>
<summary>Evidence (5 items)</summary>

...

</details>
```

Notes, specs and architecture documents link to the PR rather than to evidence files. Data that a test reads is a fixture, not evidence: keep it with the tests.

Keep mirrored skills/host-adapted agents synchronized per AGENTS. Use relative paths and named skills, never machine-specific config.

### Publish focused changes

Use Conventional Commits (`type(scope): description`) and conventional `type/short-kebab-case-description` branches. Feature branches target `main`.

Describe the problem, behavior, alternatives, plan changes, validation and limits. Obtain independent review before publication when the initiative requires it; passing tests never grant merge permission.
