import { HISTORY_HEADER, validationIssues } from '@invimport/contracts'
import {
  bootstrapReply,
  checked,
  clientOperation,
  clientRoutes,
  errorReply,
  healthReply,
  TEST_IDS,
  type ContractName,
} from '@invimport/contracts/testing'
import { onTestFinished } from 'vitest'

/**
 * A contract-checked stand-in for the intake server at the client's `fetch` seam. Every routed
 * reply and request body is checked against the contracts the generated client table names, an
 * unrouted request is refused, and each test's problems fail it when it finishes.
 */

export type FakePhase = 'online' | 'no_database'

export interface FakeRequest {
  method: string
  path: string
  /** The route template that matched, or undefined when none did. */
  template: string | undefined
  params: Record<string, string>
  query: URLSearchParams
  body: unknown
}

type Reply = { kind: 'reply'; status: number; body: unknown; raw: boolean }
type Answer = Reply | object
type Handler = (request: FakeRequest) => Answer | Promise<Answer>

/** An error reply, checked as an `ErrorDto`; the client turns it into its typed error. */
export function fail(
  status: number,
  code: string,
  recovery: 'refresh' | 'wait' | 'review' | 'none',
  message = 'Refused by the test.',
): Reply {
  if (!Number.isInteger(status) || status < 400 || status > 599) {
    throw new Error('fake_intake_error_status')
  }
  return { kind: 'reply', status, body: errorReply(code, message, recovery), raw: false }
}

/**
 * A reply sent as given, unchecked: only for a test of the app's own handling of a reply the
 * contract forbids. The fake lists each one in its failure output.
 */
export function raw(body: unknown, status = 200): Reply {
  return { kind: 'reply', status, body, raw: true }
}

const isReply = (answer: Answer): answer is Reply =>
  'kind' in answer && (answer as Reply).kind === 'reply'

interface Route {
  method: string
  template: string
  pattern: RegExp
  names: string[]
  handler: Handler
}

function compile(template: string): { pattern: RegExp; names: string[] } {
  const names: string[] = []
  const source = template
    .split('/')
    .map((segment) => {
      const param = /^\{(\w+)\}$/.exec(segment)
      if (param) {
        names.push(param[1])
        return '([^/]+)'
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    })
    .join('/')
  return { pattern: new RegExp(`^${source}$`), names }
}

/** Every template the client calls, so a request names its route even when nothing answers it. */
const KNOWN = clientRoutes().map((route) => ({ ...route, ...compile(route.template) }))

function templateOf(method: string, path: string): string | undefined {
  return KNOWN.find((route) => route.method === method && route.pattern.test(path))?.template
}

/**
 * What `intake-server/src/main.ts` serves with no database (`api/server.ts`): health, bootstrap
 * without a history, readiness refused with 503, and the not-found handler's 404 for the rest.
 */
function noDatabaseReply(method: string, path: string): Reply {
  const route = `${method} ${path}`
  if (route === 'GET /api/v1/health') {
    return { kind: 'reply', status: 200, body: healthReply(), raw: false }
  }
  if (route === 'GET /api/v1/bootstrap') {
    return {
      kind: 'reply',
      status: 200,
      body: bootstrapReply({}, { database: false }),
      raw: false,
    }
  }
  if (route === 'GET /api/v1/readiness') {
    // `operations/readiness.ts` answers 503 while the database or configuration is unavailable.
    return {
      kind: 'reply',
      status: 503,
      body: errorReply(
        'readiness_unavailable',
        'Local application configuration or database version is unavailable.',
        'wait',
      ),
      raw: false,
    }
  }
  return {
    kind: 'reply',
    status: 404,
    body: errorReply('not_found', 'Route not found.', 'none'),
    raw: false,
  }
}

async function bodyOf(input: RequestInfo | URL, init?: RequestInit): Promise<unknown> {
  const request = input instanceof Request ? input.clone() : new Request(input, init)
  const text = await request.text()
  if (!text) {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

export interface FakeIntake {
  fetch: typeof fetch
  /** Answers `METHOD /api/v1/template/{param}`; a later route for the same template replaces it. */
  on(route: string, handler: Handler): FakeIntake
  setPhase(phase: FakePhase): void
  readonly requests: readonly FakeRequest[]
  /** Each raw reply sent, as `METHOD template status`. */
  readonly raws: readonly string[]
  /** Throws, listing every problem and raw reply, when a request went unrouted or broke a contract. */
  check(): void
}

/**
 * A fake intake server. Online it answers health and bootstrap itself unless a route does, and
 * names the fixture history on every reply, as the server's `onSend` hook does. It checks itself
 * when the test finishes; `check: 'manual'` is for the fake's own tests.
 */
export function fakeIntake(
  options: { phase?: FakePhase; check?: 'on_finish' | 'manual' } = {},
): FakeIntake {
  let phase = options.phase ?? 'online'
  const routes: Route[] = []
  const requests: FakeRequest[] = []
  const raws: string[] = []
  const problems: string[] = []

  const answer = async (request: FakeRequest): Promise<Reply> => {
    if (phase === 'no_database') {
      return noDatabaseReply(request.method, request.path)
    }
    const route = routes.find(
      (each) => each.method === request.method && each.pattern.test(request.path),
    )
    if (route) {
      const match = route.pattern.exec(request.path) ?? []
      request.params = Object.fromEntries(
        route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]),
      )
      const given = await route.handler(request)
      return isReply(given) ? given : { kind: 'reply', status: 200, body: given, raw: false }
    }
    if (request.method === 'GET' && request.path === '/api/v1/health') {
      return { kind: 'reply', status: 200, body: healthReply(), raw: false }
    }
    if (request.method === 'GET' && request.path === '/api/v1/bootstrap') {
      return { kind: 'reply', status: 200, body: bootstrapReply(), raw: false }
    }
    const problem = `unrouted: ${request.method} ${request.path}`
    problems.push(problem)
    throw new Error(`fake_intake_unrouted: ${request.method} ${request.path}`)
  }

  const contractProblem = (name: ContractName, value: unknown) =>
    validationIssues(name, value)
      .map((issue) => `${issue.path || '/'} (${issue.rule})`)
      .join(', ')

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const template = templateOf(method, url.pathname)
    const request: FakeRequest = {
      method,
      path: url.pathname,
      template,
      params: {},
      query: url.searchParams,
      body: await bodyOf(input, init),
    }
    requests.push(request)

    const operation = template ? clientOperation(method, template) : undefined
    if (operation?.requestSchema && request.body !== undefined) {
      const refused = contractProblem(operation.requestSchema, request.body)
      if (refused) {
        problems.push(
          `invalid request: ${method} ${template} ${operation.requestSchema} ${refused}`,
        )
      }
    }

    const reply = await answer(request)
    const label = `${method} ${template ?? url.pathname} ${reply.status}`
    if (reply.raw) {
      raws.push(label)
    } else if (reply.status < 400 && operation) {
      const refused = contractProblem(operation.responseSchema, reply.body)
      if (refused) {
        problems.push(`invalid reply: ${label} ${operation.responseSchema} ${refused}`)
        throw new Error(`fake_intake_invalid_reply: ${label}`)
      }
    } else if (reply.status >= 400) {
      checked('ErrorDto', reply.body)
    }

    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), {
      status: reply.status,
      headers: {
        'content-type': 'application/json',
        [HISTORY_HEADER]: phase === 'no_database' ? 'none' : TEST_IDS.history,
      },
    })
  }

  const intake: FakeIntake = {
    fetch: fakeFetch,
    on(route, handler) {
      const [method, template] = route.split(' ')
      if (!clientOperation(method, template)) {
        throw new Error(`fake_intake_unknown_route: ${route} is not in the client's route table`)
      }
      const index = routes.findIndex((each) => each.method === method && each.template === template)
      const entry = { method, template, ...compile(template), handler }
      if (index >= 0) {
        routes[index] = entry
      } else {
        routes.push(entry)
      }
      return intake
    },
    setPhase(next) {
      phase = next
    },
    requests,
    raws,
    check() {
      if (problems.length > 0) {
        const listed = raws.length > 0 ? `\nraw replies: ${raws.join('; ')}` : ''
        throw new Error(`fake intake problems:\n${problems.join('\n')}${listed}`)
      }
    },
  }

  if (options.check !== 'manual') {
    onTestFinished(() => intake.check())
  }
  return intake
}
