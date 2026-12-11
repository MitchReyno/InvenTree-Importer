# Testing the frontend

The [root testing guide](../TESTING.md) owns the kinds of test, where a test goes, the placement checks and the speed budgets. This file covers what is particular to the frontend: its Vitest projects, its helpers and its rules for timers and restoration.

## Vitest projects

`vite.config.ts` splits the tests into projects by file name. Each test file is in exactly one project, which CI checks with `tooling/test-placement/vitest-collection.cjs`.

| Project | Files | Except | Environment | Placement guard |
| --- | --- | --- | --- | --- |
| `unit` | `src/**/*.test.ts` | `*.dom.test.ts`, `*.policy.test.ts` | Node | Yes |
| `unit-dom` | `src/**/*.dom.test.ts` | – | jsdom, with `src/test-setup.ts` | Yes |
| `component` | `src/**/*.test.tsx` | `*.feature.test.tsx` | jsdom, with `src/test-setup.ts` | No |
| `feature` | `src/**/*.feature.test.tsx` | – | jsdom, with `src/test-setup.ts` | No |
| `policy` | `src/**/*.policy.test.ts` | – | Node | Yes |
| `scripts` | `scripts/**/*.test.mjs` | – | Node | No |

A test that needs a document but renders no component, such as a hook test or one that reads `location`, is `*.dom.test.ts`. A test of the whole app with its providers is `*.feature.test.tsx`. A test that reads source or a page as text and nothing else is `*.policy.test.ts`, even when its subject also has DOM tests, as the theme's pre-paint script does.

A unit file is TypeScript without JSX. A test that renders goes in a `*.test.tsx` file.

## Commands

Run from the repository root:

- `pnpm test:frontend` runs every project.
- `pnpm --filter @invimport/frontend test:unit` runs `unit`, `unit-dom` and `policy`, which finish in seconds.
- `pnpm --filter @invimport/frontend exec vitest run --project component src/path/File.test.tsx` runs one file. Name the file's own project: `feature` for a `*.feature.test.tsx` file, `unit-dom` for a `*.dom.test.ts` file.

For a frontend behaviour change, also run the checks in the [frontend guidelines](CODE_GUIDELINES.md#tooling-and-tests).

CI runs `unit`, `unit-dom`, `policy` and `scripts` each on its own and `component` with `feature` in one run, through `tooling/test-budgets/vitest-projects.cjs`, which plans from the collection list and fails a project that collects nothing. The job summary shows each kind's spread and the 15 slowest files; every file's and test's time is in the job's `test-speed-frontend` artifact. A unit file over 2.6 s or a component file over 15.9 s, each scaled by the run's speed as the [root guide](../TESTING.md#speed-budgets) describes, fails the job, unless `tooling/test-budgets/allow.json` lists it with its issue.

## Helpers

- `src/test/fake-intake.ts` is a contract-checked fake intake server at the client's `fetch` seam. `on('GET /api/v1/batches/{id}', handler)` answers a route from the client's route table; the reply and the request body are checked against that route's contracts (a command sent without its body, without the `application/json` content type the server parses, or with JSON its parser refuses (`strictJson`: a repeated key, an unsafe number, bad UTF-8, over 256 KiB) fails; with `fetch(request, init)`, `init`'s body is the one checked, even when the request's own was already read), and a binary upload route cannot be registered, because the fake does not model byte bodies; a handler's plain body goes out under the route's declared success status (`successStatus`, such as 201 for `POST /api/v1/batches`) and no other status passes as success, and `fail(...)` builds an error reply, checked as an `ErrorDto` when sent, with any response headers the server adds (a name given twice, in any case, or one a `Response` cannot carry fails); the history and content type stay the fake's. `updateRequired()` is the server's refusal of an outdated client's write (409, `update_required`, `refresh`, marked `x-intake-update-required`), and any other pairing of that mark and code fails, as does the mark on the read-only records lookup. A handler reads the client's request headers as `request.headers`. An unrouted request or a refused reply, or any other failure inside the fake (a default reply it cannot build, a path parameter it cannot decode), rejects, and fails the test when it finishes even if the app swallowed the error. A `networkFailure` reply is deliberate and fails nothing. A history that is not a UUID is refused when the fake is set up or its phase changes, and a relative URL resolves against the page, as a browser's fetch does. So does a handler that throws, such as a builder refusing an override, or one that returns nothing, such as an exhausted one-shot mock; a handler returns `networkFailure()` for a transport failure. A request still in flight when the test finishes fails it too, unless the test calls `abandon()` to leave it unanswered on purpose; a request the app aborts rejects with its signal's reason, as a browser's fetch does, and still counts as in flight until the server's reply is checked, because the server keeps handling it. `raw(...)` sends a reply unchecked, for a test of the app's own validation, and returns a `Response` untouched; the failure output lists each one. Each phase serves one history (`fakeIntake({ history })`, `setPhase(phase, { history })`), which a request keeps from the moment `fetch` is called and a handler reads as `request.history`. With no database (`phase: 'no_database'`) it answers as the server does: health, bootstrap without a history, readiness refused and 404 elsewhere. A write there first meets the server's guards: 403 without the CSRF token that server issued. The first server's token is the default bootstrap's; after `setPhase` the client holds none until the new server's bootstrap is served, a bootstrap reporting setup required withdraws it, and a bootstrap answered after a restart changes only its own server's token. Then comes `updateRequired()` without this client's level, except on the read-only lookup and receipt replay. Online, the fake does not apply these guards. A routed setup route there only defers the phase's own reply. A bootstrap handler may send its own 200 body, such as `setup_required`, and any other status fails, as the server always answers bootstrap with a body; and health and readiness can be replaced only with `raw(...)`. A request to an unrouted route fails the check. In every phase a bootstrap must name the history its server sends in the header and pass `bootstrapProblem`. A request keeps the route it reached when `fetch` was called.
- Build contract fixtures with `@invimport/contracts/testing` ([root guide](../TESTING.md#contract-shaped-fixtures)). A session's continuation comes from `continuationFor`; `src/test/continuation.ts` keeps only the hand-set lot-group case, `ALL_HELD`.
- `src/test/render.tsx` renders a component inside the app's providers with a fixture server scope (`fixtureScope`, `fixtureHistory`).
- `src/test/deferred.ts` gives a promise the test resolves when it chooses, for in-flight and out-of-order cases.
- `src/test/viewport.ts` stubs a phone viewport and `IntersectionObserver`.
- `src/test/pan-zoom-library.tsx` stands in for `react-zoom-pan-pinch` (`vi.mock`), each behaviour citing the library's source; a test drives its frames and gestures. Tests of the order of events between `PanZoomStage` and the library use the real library instead, in `components/ui/PanZoomStage.library.test.tsx`, with the layout sizes stubbed and fake timers, including `Date`, driving its frames.
- The other modules in `src/test/` hold fixture data for one area each: agent settings, sessions, the model catalogue, capture history and so on.
- The seeded sequence tests (the write gate, sign-in, the personal Claude credential, media upload and retained commands) take their seed or step counts from [`@invimport/test-kit`](../test-kit/README.md)'s run profile. Outside CI the profile is `quick`: about a tenth of CI's counts, at least 5 but never more than CI's. Set `TEST_PROFILE=ci` to run CI's counts.

## Rules

- Exercise visible behaviour through roles, labels and realistic interactions. Mock external boundaries, such as the API client or the live socket, without replacing the feature. Include cancellation and error cases.
- Await `act` and every other promise: `pnpm lint:frontend` runs the shared type-aware rules on `src`, which flag a floating promise.
- Use `vi.useFakeTimers()` for time. A real wait slows the run and shows in the speed report.
- Spies (`vi.spyOn`), stubbed globals and stubbed environment variables are restored when each test has finished its own teardown, the last test included, by the runner in `scripts/vitest-runner.mjs`; a fixture or `onTestFinished` callback still sees the test's stubs. A test skipped while it runs is restored before the end of its `aroundEach`, so a stub that `aroundEach` sets after such a test lasts until the next test or the end of the file. An `aroundEach` hook that can skip, or that sets stubs around the test, restores its own stubs in `finally`: Vitest gives the runner no point after the hook unwinds. The runner also restores them before each test, before `aroundEach` runs, so a stub an `aroundEach` hook installs lasts through the test. Every property a stub or spy touched is put back as it was before the first touch, so overlapping stubs and spies on one property cannot leave a mock behind. Two cases are not restored: a spy on a method an object inherits from a frozen prototype, and `vi.stubEnv` used while `process` itself is stubbed with `vi.stubGlobal`. Avoid both. Retries of one test share one restoration: a failed attempt's stubs are still in place for the next attempt. Do not rely on a stub set in another test. A standalone `vi.fn()` shared between tests keeps any implementation a test gives it, so reset it in `beforeEach`. Tests in a file run one at a time, since a concurrent case's restoration would undo another's stubs: the runner fails a file with any case Vitest would run concurrently, and the placement check flags `.concurrent` early.
- Browser and visual checks stay separate from jsdom evidence: a jsdom test is not proof of layout.
