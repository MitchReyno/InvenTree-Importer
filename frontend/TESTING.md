# Testing the frontend

**Purpose** — Help contributors select and run tests for the browser application.

**Include** — Package conventions for Vitest projects, helpers, timers and browser verification.

**Exclude** — Follow [shared testing policy](../TESTING.md) for common obligations and [package setup](README.md) for installation and usage.

## Vitest projects

`vite.config.ts` splits the tests into projects by file name. Each test file is in exactly one project, which CI checks with `tooling/test-placement/vitest-collection.cjs`.

| Project     | Files                       | Except                              | Environment                     | Placement guard |
| ----------- | --------------------------- | ----------------------------------- | ------------------------------- | --------------- |
| `unit`      | `src/**/*.test.ts`          | `*.dom.test.ts`, `*.policy.test.ts` | Node                            | Yes             |
| `unit-dom`  | `src/**/*.dom.test.ts`      | –                                   | jsdom, with `src/test-setup.ts` | Yes             |
| `component` | `src/**/*.test.tsx`         | `*.feature.test.tsx`                | jsdom, with `src/test-setup.ts` | No              |
| `feature`   | `src/**/*.feature.test.tsx` | –                                   | jsdom, with `src/test-setup.ts` | No              |
| `policy`    | `src/**/*.policy.test.ts`   | –                                   | Node                            | Yes             |
| `scripts`   | `scripts/**/*.test.mjs`     | –                                   | Node                            | No              |

A test that needs a document but renders no component, such as a hook test or one that reads `location`, is `*.dom.test.ts`.
A test of the whole app with its providers is `*.feature.test.tsx`. A test that reads source or a page as text and nothing else is `*.policy.test.ts`, even when its subject also has DOM tests, as the theme's pre-paint script does.

The `unit` files share one environment per worker, so modules stay loaded from one file to the next. A test that changes a module's own state or uses fake timers puts it back in `afterEach`, and none uses `vi.mock`.

A unit file is TypeScript without JSX. A test that renders goes in a `*.test.tsx` file.

A large suite is split by area into files named after their subject: `App.<area>.feature.test.tsx` in `src/`, and `<Component>.<area>.test.tsx` next to its component, such as `components/review/records/RecordsStage.descriptions.test.tsx`.
What several files of one suite share goes in a support module under `src/test/` (`app-feature.tsx`, `processing-workspace.tsx`, `records-stage.ts`), not in one of the test files.

A feature file whose first test mounts the App pays for compiling the contract validators and injecting the styles. Mount the App once in a `beforeAll` warm-up, which cleans up after itself, so that cost stays out of the first test's time.

## Commands

Run from the repository root:

- `pnpm test:frontend` runs every project.
- `pnpm coverage frontend` runs each project on its own with coverage on and merges the reports into one for each level, `coverage/frontend/<level>/lcov.info`. Every frontend test job measures [coverage](../TESTING.md#coverage) as they run.
- A source file with logic has a unit test beside it: a `unit`, `unit-dom` or `component` test named for it. A feature test or a policy audit alone does not count ([What a change ships](../TESTING.md#what-a-change-ships)).
- `pnpm --filter @invimport/frontend test:unit` runs `unit`, `unit-dom` and `policy`, which finish in seconds.
- `pnpm --filter @invimport/frontend exec vitest run --project component src/path/File.test.tsx` runs one file. Name the file's own project: `feature` for a `*.feature.test.tsx` file, `unit-dom` for a `*.dom.test.ts` file.

For a frontend behaviour change, also run the checks in the [frontend guidelines](CODE_GUIDELINES.md#tooling-and-tests).

[CI](../.github/workflows/test.yml) runs each project separately. [Collection](../tooling/test-budgets/vitest-projects.cjs) fails on an empty project.

- `Test / Frontend component (1/2)` and `(2/2)` each run half of the component project's files. Their timing artifacts are `test-speed-frontend-component-1` and `-2`.
- `Test / Frontend other` runs the other five projects, typecheck, production build and request-target check. Its timing artifact is `test-speed-frontend`.
- When selected on a ready PR, `Test / Frontend` fails unless all three jobs succeed. Check [live branch rules](../docs/workspace-checks.md#before-merging) separately.

[Test speed](../docs/test-runners.md#speed-budgets) reports both suites' slowest files. Check the [current limits](../tooling/test-budgets/budgets.json). Unit and component file budgets and the enforced elapsed gates scale with run speed. The feature limit applies per test without scaling.
Use fake timers. An [exception](../tooling/test-budgets/allow.json) requires an issue and covers every test in the file.

## Helpers

- `src/test/fake-intake.ts` is a contract-checked fake intake server at the client's `fetch` seam. `on('GET /api/v1/batches/{id}', handler)` answers a route from the client's route table; the reply and the request body are checked against that route's contracts (a command sent without its body, without the `application/json` content type the server parses, or with JSON its parser refuses (`strictJson`: a repeated key, an unsafe number, bad UTF-8, over 256 KiB as sent) fails, and a JSON body the parser refuses, an empty one included, fails on a route with no body schema too; a refused request rejects before its handler runs, as the server answers it with 400 first. Only a method the server reads bodies for (not GET, HEAD or TRACE) is parsed: a media type other than JSON or `text/plain`, or a body with no media type, is refused online as the server's 415, whether or not the route takes a body, and a `text/plain` body reaches the handler as the string sent (a leading BOM included), within the same byte limit; with no database the guards run first, then a JSON or text body is parsed (a refused one fails), then the 404, which a body no parser reads also gets; with `fetch(request, init)`, `init`'s body is the one checked, even when the request's own was already read, and a `Request` sent once rejects when sent again unchanged, as fetch consumes its body), and a binary upload route cannot be registered, because the fake does not model byte bodies; a handler's plain body goes out under the route's declared success status (`successStatus`, such as 201 for `POST /api/v1/batches`) and no other status passes as success, and `fail(...)` builds an error reply, checked as an `ErrorDto` when sent, with any response headers the server adds (a name given twice, in any case, or one a `Response` cannot carry fails); the history and content type stay the fake's.
  `updateRequired()` is the server's refusal of an outdated client's write (409, `update_required`, `refresh`, marked `x-intake-update-required`), and any other pairing of that mark and code fails, as does the mark on the read-only records lookup.
  A handler reads the client's request headers as `request.headers`. An unrouted request or a refused reply, or any other failure inside the fake (a default reply it cannot build, a path parameter it cannot decode), rejects, and fails the test when it finishes even if the app swallowed the error.
  A `networkFailure` reply is deliberate and fails nothing, as is a request fetch itself would reject. A history that is not a UUID is refused when the fake is set up or its phase changes, and a relative URL resolves against the page, as a browser's fetch does.
  So does a handler that throws, such as a builder refusing an override, or one that returns nothing, such as an exhausted one-shot mock; a handler returns `networkFailure()` for a transport failure.
  A request still in flight when the test finishes fails it too, unless the test calls `abandon()` to leave it unanswered on purpose; a request the app aborts rejects with its signal's reason, as a browser's fetch does (an explicit `signal: null` replaces a `Request`'s own; `undefined` keeps it), and still counts as in flight until the server's reply is checked, because the server keeps handling it.
  `raw(...)` sends a reply unchecked, for a test of the app's own validation, and returns a `Response` untouched; the failure output lists each one.
  Each phase serves one history (`fakeIntake({ history })`, `setPhase(phase, { history })`), which a request keeps from the moment `fetch` is called and a handler reads as `request.history`.
  With no database (`phase: 'no_database'`) it answers as the server does: health, bootstrap without a history, readiness refused and 404 elsewhere.
  A write there first meets the server's guards: 403 without the CSRF token that server issued. The first server's token is the default bootstrap's; after `setPhase` the client holds none until the new server's bootstrap is served, a bootstrap reporting setup required withdraws it, and a bootstrap answered after a restart changes only its own server's token.
  Then comes `updateRequired()` without this client's level, except on the read-only lookup and receipt replay. Online, the fake does not apply these guards.
  A routed setup route there only defers the phase's own reply. A bootstrap handler may send its own 200 body, such as `setup_required`; in either phase any other checked status fails, as the server always answers bootstrap with a body, and `raw(...)` sends an adverse one; and health and readiness can be replaced only with `raw(...)`.
  Health is a fixed 200 body online too, so a handler there only times it unless it sends `raw(...)`; readiness is fixed only with no database.
  A request to an unrouted route fails the check. In every phase a bootstrap must name the history its server sends in the header and pass `bootstrapProblem`.
  A request keeps the route it reached when `fetch` was called.
- `src/test/page-client.ts` gives a proof page (`fixtures/*Proof.tsx`) its data. `pageClient` answers through the real contract client, which checks each request and reply, and `pageData` checks what a page hands straight to a component.
  Use them rather than casting a hand-written client or value. `components/proof-pages.test.tsx` mounts every proof page and fails on any contract problem. When a page reads its query or has views of its own, list them in its `ADDRESSES`.
- `src/test/app-feature.tsx` runs the whole App against `fakeIntake`. `appServer()` serves the shared batch, built with the Capture step builders, with its reads and saves of its settings, and refuses a save naming another history, as the server does.
  It holds only that batch: a read or save of another batch's Capture is not found, and any other route for another batch fails the test rather than guess the server's reply; `setPhase` restarts it, and `legacy` makes it answer as a build from before database histories.
  `FakeSocket` is the browser socket: the test accepts it, sends it frames and closes it, and it records how many requests the server had received when the App opened it.
  With no database its upgrade is refused (`error`, then `close` with 1006), because the server registers its live route only with a database.
  It checks a subscription as the live route does, in its order (one frame, the protocol, the contract, the token, unique streams), and records the one it accepted as `subscription`.
  A socket belongs to the server that took its upgrade, so a restart retires it, and an upgrade to anything but the page's own `/api/v1/live` is refused, as a missing route is.
- Build contract fixtures with `@invimport/contracts/testing` ([root guide](../TESTING.md#contract-shaped-fixtures)). A session's continuation comes from `continuationFor`; `src/test/continuation.ts` keeps only the hand-set lot-group case, `ALL_HELD`.
- `src/test/render.tsx` renders a component inside the app's providers with a fixture server scope (`fixtureScope`, `fixtureHistory`).
- `src/test/credential-vm.ts` is the one model of the agent VM's unsaved credentials as the intake server keeps them: holds with their hour and their limit of four per kind, command receipts, the worker's one command a provider, the guest's one device login, which a new start replaces, and what a page save adopts, all or none.
  Each rule cites the intake-server code it follows, and `credential-vm.test.ts` pins them. Every fake that answers the hold routes or a save's credential changes uses it: the two dialog sequence tests (through `holdRouteReply`), the page sequence test and `agentSettingsServer` when given the model, and the Settings fixture page.
  Add a server rule there, not in one fake.
- `src/test/deferred.ts` gives a promise the test resolves when it chooses, for in-flight and out-of-order cases.
- `src/test/viewport.ts` stubs a phone viewport and `IntersectionObserver`.
- `src/test/pan-zoom-library.tsx` stands in for `react-zoom-pan-pinch` (`vi.mock`), each behaviour citing the library's source; a test drives its frames and gestures.
  Tests of the order of events between `PanZoomStage` and the library use the real library instead, in `media/pan-zoom-controller.library.test.tsx`, with the layout sizes stubbed and fake timers, including `Date`, driving its frames.
- The other modules in `src/test/` hold fixture data for one area each: agent settings, sessions, the model catalogue, capture history and so on.
- The seeded sequence tests (the write gate, the ChatGPT sign-in dialog, the credential check dialog, media upload, retained commands, record edits, changes to an existing Part, two clients' batch settings merged, picks made while the saved value changes, edits to every Part using a record, unsaved edits a page holds, messages to agents, a picker's highlight and the Settings › Agents page) take their seed or step counts from [`@invimport/test-kit`](../test-kit/README.md)'s run profile. Outside CI the profile is `quick`: about a tenth of CI's counts, at least 5 but never more than CI's. Set `TEST_PROFILE=ci` to run CI's counts.

## Rules

- Exercise visible behaviour through roles, labels and realistic interactions. Mock external boundaries, such as the API client or the live socket, without replacing the feature. Include cancellation and error cases.
- Await `act` and every other promise: `pnpm lint:frontend` runs the shared type-aware rules on `src`, which flag a floating promise.
- Use `vi.useFakeTimers()` for time. A real wait slows the run and shows in the speed report.
- Spies (`vi.spyOn`), stubbed globals and stubbed environment variables are restored when each test has finished its own teardown, the last test included, by the shared runner in `tooling/test-placement/vitest-runner.mjs`; a fixture or `onTestFinished` callback still sees the test's stubs.
  A test skipped while it runs is restored before the end of its `aroundEach`, so a stub that `aroundEach` sets after such a test lasts until the next test or the end of the file.
  An `aroundEach` hook that can skip, or that sets stubs around the test, restores its own stubs in `finally`: Vitest gives the runner no point after the hook unwinds.
  The runner also restores them before each test, before `aroundEach` runs, so a stub an `aroundEach` hook installs lasts through the test.
  Every property a stub or spy touched is put back as it was before the first touch, so overlapping stubs and spies on one property cannot leave a mock behind.
  Two cases are not restored: a spy on a method an object inherits from a frozen prototype, and `vi.stubEnv` used while `process` itself is stubbed with `vi.stubGlobal`.
  Avoid both. Retries of one test share one restoration: a failed attempt's stubs are still in place for the next attempt.
  Do not rely on a stub set in another test. A standalone `vi.fn()` shared between tests keeps any implementation a test gives it, so reset it in `beforeEach`.
  Tests in a file run one at a time, since a concurrent case's restoration would undo another's stubs: the runner fails a file with any case Vitest would run concurrently, and the placement check flags `.concurrent` early.
- Browser and visual checks stay separate from jsdom evidence: a jsdom test is not proof of layout.

## Browser checks

- `pnpm --filter @invimport/frontend check:request-targets` loads the home, Settings and Agents pages in headless Chrome, in the dev server and in the production build, and fails when a page's script sends a request or opens a socket outside the page origin's `/api/v1`, when a page asks for Vite's development client, when a route's own page did not show, or when its fake server recorded a problem.
  It answers the API from `src/test/request-targets-api.ts`, a `fakeIntake` that gives each route the reply its server handler sends, Settings and Agents included, and refuses a query that handler would refuse (`request-targets-api.test.ts`).
  `Test / Frontend other` runs this check. A failure also fails the frontend rollup.
- The [end-to-end journeys](../e2e/README.md) run the built UI against a real intake server and PostgreSQL. Journey `routes.spec.ts` loads every route (see [its coverage](../e2e/README.md#journeys)).
  It loads the batch's routes and the Settings › Agents subsection links too, audits its requests against the real server, and also fails on an API read refused or broken off, or any load from another origin.
