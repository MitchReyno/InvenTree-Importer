import { onTestFinished } from 'vitest'

import {
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
  HISTORY_HEADER,
  Id,
  UPDATE_REQUIRED_HEADER,
  validationIssues,
  type BootstrapDto,
} from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import {
  bootstrapProblem,
  bootstrapReply,
  clientOperation,
  clientRoutes,
  errorReply,
  healthReply,
  successStatus,
  TEST_IDS,
  type ContractName,
} from '@invimport/contracts/testing'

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
  /** The headers the client sent, such as its history or a format it asks for. */
  headers: Headers
  /** The history the server serves this request under; null with no database. */
  history: string | null
}

type Reply =
  | {
      kind: 'reply'
      status: number
      body: unknown
      raw: false
      headers?: Readonly<Record<string, string>>
    }
  | { kind: 'reply'; status: number; body: unknown; raw: true; response?: Response }
type Answer = Reply | { [NETWORK_FAILURE]: string } | object
type Handler = (request: FakeRequest) => Answer | Promise<Answer>

/**
 * An error reply. The fake checks its status and `ErrorDto` body when it sends it, and records a
 * refusal as a problem; the client turns a valid one into its typed error.
 */
export function fail(
  status: number,
  code: string,
  recovery: 'refresh' | 'wait' | 'review' | 'none',
  message = 'Refused by the test.',
  /** Response headers the server sends with this error, such as `x-intake-update-required`. */
  headers: Readonly<Record<string, string>> = {},
): Reply {
  return {
    kind: 'reply',
    status,
    body: { code, message, recovery, correlation_id: 'req-1' },
    raw: false,
    headers,
  }
}

/**
 * The server's refusal of a write from an outdated client: 409 `update_required`, recovery
 * `refresh`, marked with `x-intake-update-required` (`refuseOutdatedClient` and
 * `markUpdateRequired`, `intake-server/src/api/client-level.ts`).
 */
export function updateRequired(): Reply {
  return fail(
    409,
    'update_required',
    'refresh',
    'This page is out of date. Reload it before saving changes.',
    { [UPDATE_REQUIRED_HEADER]: '1' },
  )
}

/**
 * Why a checked reply's update-required mark is one the server would not send, or undefined. The
 * server marks every `update_required` refusal, and only those, which only writes can get.
 */
/** Operator chat, which replays a committed receipt to a client of any level (`api/client-level.ts`). */
const RECEIPT_REPLAY = 'POST /api/v1/batches/{id}/processing/{jobId}/inbox'

/** The POST that only reads, which a client of any level may send (`api/client-level.ts`). */
const READ_ONLY_POST = '/api/v1/batches/{id}/records/existing/lookup'

function updateRequiredProblem(
  method: string,
  template: string | undefined,
  reply: Reply,
  extra: Record<string, string>,
) {
  const marked = UPDATE_REQUIRED_HEADER in extra
  const body = reply.body as { code?: string; recovery?: string } | undefined
  const refused = body?.code === 'update_required'
  if (!marked && !refused) {
    return undefined
  }
  const shaped =
    extra[UPDATE_REQUIRED_HEADER] === '1' &&
    refused &&
    reply.status === 409 &&
    body?.recovery === 'refresh' &&
    !['GET', 'HEAD'].includes(method) &&
    template !== READ_ONLY_POST
  return shaped ? undefined : 'update_required needs updateRequired() on a write'
}

/**
 * A reply sent as given, unchecked: only for a test of the app's own handling of a reply the
 * contract forbids. A `Response` is returned untouched, so its body and clones behave as built.
 * The fake lists each raw reply in its failure output.
 */
export function raw(body: unknown, status = 200): Reply {
  return body instanceof Response
    ? { kind: 'reply', status: body.status, body: undefined, raw: true, response: body }
    : { kind: 'reply', status, body, raw: true }
}

const NETWORK_FAILURE = Symbol('network failure')

/**
 * A transport failure: `fetch` rejects with a `TypeError`, as a browser's does, and nothing is
 * recorded. Any other throw from a handler is recorded as a problem, so a builder's refusal inside a
 * handler fails the test even when the app catches the rejection.
 */
/** The `TypeError` fetch rejects with when the network fails; the fake sends it on purpose. */
class FakeNetworkFailure extends TypeError {}
/** A request the browser's fetch itself rejects, such as a body already read; not a fake failure. */
class FakeFetchRefusal extends TypeError {}
/** Errors whose problem the fake has already recorded, so they are not recorded twice. */
const recordedErrors = new WeakSet<object>()

function recorded(error: unknown): object {
  const marked = typeof error === 'object' && error !== null ? error : new Error(String(error))
  recordedErrors.add(marked)
  return marked
}

/**
 * The media types the server parses on every route: its own JSON parser and Fastify's default
 * `text/plain`. Only the media upload scope adds `application/octet-stream`, and the fake does not
 * serve those routes.
 */
const PARSED_MEDIA = new Set(['application/json', 'text/plain'])
/** The methods Fastify parses a body for; GET, HEAD and TRACE are never parsed. */
const BODY_METHODS = new Set(['DELETE', 'OPTIONS', 'PATCH', 'PUT', 'POST', 'QUERY'])
/** The server's JSON body limit in bytes (`bodyLimit` in `installContracts`). */
const JSON_BODY_LIMIT = 262144

export function networkFailure(message = 'Failed to fetch'): { [NETWORK_FAILURE]: string } {
  return { [NETWORK_FAILURE]: message }
}

const isReply = (answer: Answer): answer is Reply =>
  'kind' in answer && (answer as Reply).kind === 'reply'

/** Headers only the fake sets: the phase's history and the JSON content type. */
const OWNED_HEADERS = new Set([HISTORY_HEADER, 'content-type'])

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
const SETUP_ROUTES = new Set([
  'GET /api/v1/health',
  'GET /api/v1/bootstrap',
  'GET /api/v1/readiness',
])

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

/** The body and headers the browser would send: `init` overrides a `Request`'s own, as fetch does. */
async function sentOf(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{ body: unknown; headers: Headers; refused?: string }> {
  let request: Request
  try {
    // As fetch does, this consumes a `Request`'s own body, so sending it again rejects.
    request = new Request(input, init)
  } catch (error) {
    throw new FakeFetchRefusal(String(error))
  }
  const bytes = new Uint8Array(await request.arrayBuffer())
  const { headers } = request
  const media = headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (bytes.length === 0) {
    // The server's JSON parser refuses an empty body; Fastify's text parser reads an empty string.
    return media === 'application/json'
      ? { body: undefined, headers, refused: 'invalid_json (empty body)' }
      : {
          body: media === 'text/plain' && BODY_METHODS.has(request.method) ? '' : undefined,
          headers,
        }
  }
  // Both parsers share the server's byte limit on the wire (`createServer`, `installContracts`).
  if (bytes.length > JSON_BODY_LIMIT) {
    return {
      body: new TextDecoder().decode(bytes),
      headers,
      refused: `${media === 'text/plain' ? 'text' : 'json'}_too_large (${bytes.length} bytes)`,
    }
  }
  // Fastify's default text parser hands the handler the string as sent, a leading BOM included.
  if (media === 'text/plain') {
    return { body: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes), headers }
  }
  // The server's JSON parser: fatal UTF-8, then `strictJson` (`installContracts`).
  try {
    return { body: strictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), headers }
  } catch (error) {
    const text = new TextDecoder().decode(bytes)
    return { body: text, headers, refused: `invalid_json (${String(error)})` }
  }
}

export interface FakeIntake {
  fetch: typeof fetch
  /**
   * Answers `METHOD /api/v1/template/{param}`; a later route for the same template replaces it.
   * With no database, a routed setup route (health, bootstrap, readiness) is awaited to defer the
   * phase's own reply. A bootstrap handler's reply is sent, such as a `setup_required` one, but must
   * name no history; health and readiness send the phase's reply unless the handler returns
   * `raw(...)`. Any other routed request gets the server's 404 without calling the handler.
   */
  on(route: string, handler: Handler): FakeIntake
  /** Switches phase, as a restart does; a request already received keeps the phase it arrived in. */
  setPhase(phase: FakePhase, options?: { history?: string }): void
  readonly requests: readonly FakeRequest[]
  /** Each raw reply sent, as `METHOD template status`. */
  readonly raws: readonly string[]
  /**
   * Accepts every request now in flight as one the test leaves unanswered on purpose, such as a
   * reconnect still waiting when the test ends; the check stops counting them.
   */
  abandon(): void
  /**
   * Throws, listing every problem and raw reply, when a request went unrouted, broke a contract or
   * is still in flight and not abandoned.
   */
  check(): void
}

/**
 * A fake intake server. Online it answers health and bootstrap itself unless a route does. Each
 * reply names its phase's history, fixed for the life of a server (`main.ts` reads it once at
 * start, and `api/server.ts`'s `onSend` hook sends it, or `none` with no database). It checks
 * itself when the test finishes; `check: 'manual'` is for the fake's own tests.
 */
export function fakeIntake(
  options: { phase?: FakePhase; history?: string; check?: 'on_finish' | 'manual' } = {},
): FakeIntake {
  // One server's life: its history, and the CSRF token this client holds for it. A server issues a
  // new token at start (`api/server.ts`), so after a restart the client holds none until that
  // server's bootstrap is served; a bootstrap reporting setup required withdraws it.
  type Generation = { phase: FakePhase; history: string | null; csrf: string | null }

  const generationOf = (
    phase: FakePhase,
    history: string = TEST_IDS.history,
    csrf: string | null = null,
  ): Generation => {
    // The server reads a UUID history at startup (`history_identity`, `intake-server/src/main.ts`).
    if (!new RegExp(Id.pattern!).test(history)) {
      throw new Error(`fake_intake_history_invalid: ${history} is not a history ID`)
    }
    return { phase, history: phase === 'no_database' ? null : history, csrf }
  }

  // TODO(#750): every generation's bootstrap serves this token, so a restart does not rotate it.
  const defaultCsrf = bootstrapReply({}, { database: false }).csrf_token
  let generation = generationOf(options.phase ?? 'online', options.history, defaultCsrf)
  const routes: Route[] = []
  const requests: FakeRequest[] = []
  const raws: string[] = []
  const problems: string[] = []
  const inFlight = new Set<string>()
  const abandoned = new Set<string>()
  let sent = 0

  const routeOf = (method: string, path: string) =>
    routes.find((each) => each.method === method && each.pattern.test(path))

  // A handler's plain body goes out under the route's success status (`generated/openapi.json`).
  const checkedReply = (request: FakeRequest, body: unknown): Reply => ({
    kind: 'reply',
    status: request.template ? successStatus(request.method, request.template) : 200,
    body,
    raw: false,
  })

  /**
   * The server refuses a write before any route: without the CSRF token its bootstrap issued, 403;
   * from an unsupported client level, 409 update-required, except the read-only lookup and receipt
   * replay (the `onRequest` hook in `intake-server/src/api/server.ts`). Origin and Host are not
   * modelled.
   */
  const writeGuard = (request: FakeRequest, server: Generation): Reply | undefined => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      return undefined
    }
    const token = request.headers.get('x-intake-csrf')
    if (server.csrf === null || token !== server.csrf) {
      return fail(403, 'access_denied', 'none', 'Development command authorization refused.')
    }
    const exempt =
      request.template === READ_ONLY_POST ||
      `${request.method} ${request.template}` === RECEIPT_REPLAY
    if (request.headers.get(CLIENT_LEVEL_HEADER) !== String(CLIENT_LEVEL) && !exempt) {
      return updateRequired()
    }
    return undefined
  }

  const answer = async (
    request: FakeRequest,
    route: Route | undefined,
    server: Generation,
    afterGuards: () => void,
  ): Promise<Reply> => {
    const label = `${request.method} ${request.template ?? request.path}`

    const handle = async (handler: Handler): Promise<Answer> => {
      const match = route?.pattern.exec(request.path) ?? []
      request.params = Object.fromEntries(
        (route?.names ?? []).map((name, index) => [name, decodeURIComponent(match[index + 1])]),
      )
      let given: unknown
      try {
        given = await handler(request)
      } catch (error) {
        problems.push(`handler threw: ${label}: ${String(error)}`)
        throw recorded(error)
      }
      // An exhausted mock returns nothing; that is a broken test, not a reply.
      if (given === null || typeof given !== 'object') {
        problems.push(`invalid reply: ${label} handler returned ${String(given)}`)
        throw recorded(new Error(`fake_intake_invalid_reply: ${label}`))
      }
      return given as Answer
    }

    const transport = (given: Answer) => {
      if (NETWORK_FAILURE in given) {
        throw new FakeNetworkFailure(given[NETWORK_FAILURE])
      }
    }

    if (request.history === null) {
      const setup = SETUP_ROUTES.has(`${request.method} ${request.path}`)
      if (!setup && !route) {
        problems.push(`unrouted with no database: ${request.method} ${request.path}`)
      }
      const guarded = writeGuard(request, server)
      if (guarded) {
        return guarded
      }
      afterGuards()
      // A routed setup route defers the phase's reply. Only bootstrap's own body may differ, as
      // configuration does (`config.ts`), and it is checked against the phase's history when sent;
      // `raw(...)` is the one way past health and readiness.
      if (setup && route) {
        const given = await handle(route.handler)
        transport(given)
        if (isReply(given) && given.raw) {
          return given
        }
        if (request.path === '/api/v1/bootstrap') {
          return isReply(given) ? given : checkedReply(request, given)
        }
      }
      return noDatabaseReply(request.method, request.path)
    }
    const health = request.method === 'GET' && request.path === '/api/v1/health'
    if (route) {
      const given = await handle(route.handler)
      transport(given)
      // Health is a fixed 200 body in either phase (`api/server.ts`): a handler only times it,
      // and `raw(...)` is the one way past it.
      if (health && !(isReply(given) && given.raw)) {
        return { kind: 'reply', status: 200, body: healthReply(), raw: false }
      }
      return isReply(given) ? given : checkedReply(request, given)
    }
    if (health) {
      return { kind: 'reply', status: 200, body: healthReply(), raw: false }
    }
    if (request.method === 'GET' && request.path === '/api/v1/bootstrap') {
      return {
        kind: 'reply',
        status: 200,
        body: bootstrapReply(request.history ? { history_id: request.history } : {}),
        raw: false,
      }
    }
    const problem = `unrouted: ${request.method} ${request.path}`
    problems.push(problem)
    throw recorded(new Error(`fake_intake_unrouted: ${request.method} ${request.path}`))
  }

  const contractProblem = (name: ContractName, value: unknown) =>
    validationIssues(name, value)
      .map((issue) => `${issue.path || '/'} (${issue.rule})`)
      .join(', ')

  const serve = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // The server that receives the request answers it, whatever happens after this point.
    const server = generation
    const { history } = server
    // A relative URL resolves against the page, as a browser's fetch does.
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      globalThis.location?.href,
    )
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
    const template = templateOf(method, url.pathname)
    const route = routeOf(method, url.pathname)
    // A string or URL input is read at its resolved URL, as the browser resolves it.
    // TODO(#759): with no database, the body is read before the guards, so a pending body delays their 403.
    const sent = await sentOf(input instanceof Request ? input : url, init)
    const request: FakeRequest = {
      method,
      path: url.pathname,
      template,
      params: {},
      query: url.searchParams,
      body: sent.body,
      headers: sent.headers,
      history,
    }
    requests.push(request)

    const operation = template ? clientOperation(method, template) : undefined
    const media = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    // On a method Fastify reads bodies for, a body its parser refuses is answered 400 or 413
    // before any handler (`installContracts`). Online, a media type with no parser, or a body with
    // no media type, is refused with 415 (Fastify's `handle-request.js`), and the route's request
    // schema is then checked. With no database the guards run first and only bodiless setup routes
    // exist, so a body no parser reads meets the 404, as does one a parser accepts.
    // TODO(#760): a malformed content type meets the no-database 404 here, not Fastify's 415.
    const parsedBy = media !== undefined && PARSED_MEDIA.has(media)
    const parserRefused = BODY_METHODS.has(method) && parsedBy ? sent.refused : undefined
    const unparsed = media === undefined ? request.body !== undefined : !parsedBy
    const parseRefused =
      parserRefused ??
      (BODY_METHODS.has(method) && unparsed
        ? `content-type ${media ?? 'absent'} has no parser (415)`
        : undefined)
    const schemaRefused = !operation?.requestSchema
      ? undefined
      : request.body === undefined && media === undefined
        ? 'body missing'
        : media !== 'application/json'
          ? `content-type ${media ?? 'absent'}, not application/json`
          : contractProblem(operation.requestSchema, request.body)

    const refuseRequest = (refused: string | undefined, schema?: string) => {
      if (refused) {
        const named = [method, template ?? url.pathname, schema, refused]
        const problem = `invalid request: ${named.filter(Boolean).join(' ')}`
        problems.push(problem)
        throw recorded(new Error(`fake_intake_invalid_request: ${problem}`))
      }
    }

    if (server.phase === 'online') {
      refuseRequest(parseRefused ?? schemaRefused, operation?.requestSchema)
    }

    const reply = await answer(request, route, server, () => refuseRequest(parserRefused))
    const label = `${method} ${template ?? url.pathname} ${reply.status}`

    const refuse = (problem: string): never => {
      problems.push(`invalid reply: ${label} ${problem}`)
      throw recorded(new Error(`fake_intake_invalid_reply: ${label}`))
    }

    // Header names are case-insensitive: one name given twice would send both values.
    const extra: Record<string, string> = {}
    for (const [name, value] of Object.entries(reply.raw ? {} : (reply.headers ?? {}))) {
      const lower = name.toLowerCase()
      if (lower in extra) {
        refuse(`header ${lower} given twice`)
      }
      extra[lower] = value
    }
    const owned = Object.keys(extra).find((name) => OWNED_HEADERS.has(name))
    if (owned) {
      refuse(`header ${owned} is the server's own`)
    }
    const marked = reply.raw ? undefined : updateRequiredProblem(method, template, reply, extra)
    if (marked) {
      refuse(marked)
    }

    if (reply.raw) {
      raws.push(label)
      if (reply.response) {
        return reply.response
      }
    } else if (request.path === '/api/v1/bootstrap' && reply.status !== 200) {
      // In either phase the server answers bootstrap with a 200 body (`api/server.ts`).
      refuse('bootstrap is always a 200 Bootstrap; use raw(...) for another reply')
    } else if (reply.status >= 400) {
      const refused = contractProblem('ErrorDto', reply.body)
      if (!Number.isInteger(reply.status) || reply.status > 599 || refused) {
        refuse(`ErrorDto ${refused || 'status out of range'}`)
      }
    } else if (operation) {
      const refused = contractProblem(operation.responseSchema, reply.body)
      if (refused) {
        refuse(`${operation.responseSchema} ${refused}`)
      }
      const declared = successStatus(method, template!)
      if (reply.status !== declared) {
        refuse(`status ${reply.status}, not the route's ${declared}`)
      }
      // One server sends one history in its bootstrap body and header (`api/server.ts`).
      const named = (reply.body as { history_id?: string }).history_id
      if (template === '/api/v1/bootstrap') {
        if (named !== (request.history ?? undefined)) {
          refuse(
            `Bootstrap history_id ${named ?? 'absent'}, not the server's ${request.history ?? 'none'}`,
          )
        }
        const impossible = bootstrapProblem(reply.body as BootstrapDto)
        if (impossible) {
          refuse(`Bootstrap ${impossible}`)
        }
        if (request.history === null) {
          server.csrf = (reply.body as BootstrapDto).csrf_token
        }
      }
    }

    try {
      // TODO(#757): the body is checked before serialising, so a custom toJSON can change it.
      return new Response(
        typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body),
        {
          status: reply.status,
          headers: {
            ...extra,
            'content-type': 'application/json',
            [HISTORY_HEADER]: request.history ?? 'none',
          },
        },
      )
    } catch (error) {
      return refuse(`cannot be sent: ${(error as Error).message}`)
    }
  }

  // A request counts as in flight from `fetch` until its reply is checked. The app's abort rejects
  // the fetch, as a browser's does, but does not stop the server.
  const fakeFetch: typeof fetch = async (input, init) => {
    // An explicit `signal: null` replaces a `Request`'s own signal, as fetch does.
    const signal =
      init?.signal !== undefined
        ? (init.signal ?? undefined)
        : input instanceof Request
          ? input.signal
          : undefined
    signal?.throwIfAborted()
    // `serve` parses the URL, where a failure is recorded; this only labels the request.
    const url = input instanceof Request ? input.url : String(input)
    const path = URL.canParse(url, globalThis.location?.href)
      ? new URL(url, globalThis.location?.href).pathname
      : url
    const key = `#${++sent} ${(init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()} ${path}`
    inFlight.add(key)
    const aborted = new Promise<never>((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    // The server keeps handling a request the client gave up on, so it stays in flight until its
    // reply is checked.
    const served = (async () => {
      try {
        return await serve(input, init)
      } catch (error) {
        // Any failure inside the fake fails `check()`, even when the app swallows the rejection.
        const deliberate = error instanceof FakeNetworkFailure || error instanceof FakeFetchRefusal
        if (!recordedErrors.has(error as object) && !deliberate) {
          problems.push(`fake failed: ${String(error)}`)
        }
        throw error
      }
    })()
    served.then(
      () => inFlight.delete(key),
      () => inFlight.delete(key),
    )
    return Promise.race([served, aborted])
  }

  const intake: FakeIntake = {
    fetch: fakeFetch,
    on(route, handler) {
      const [method, template] = route.split(' ')
      const operation = clientOperation(method, template)
      if (!operation) {
        throw new Error(`fake_intake_unknown_route: ${route} is not in the client's route table`)
      }
      // Binary uploads are not modelled: their body is bytes, not a contract-checked document.
      if (operation.requestMediaType) {
        throw new Error(`fake_intake_binary_route: ${route} takes ${operation.requestMediaType}`)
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
    setPhase(next, change = {}) {
      generation = generationOf(next, change.history)
    },
    requests,
    raws,
    abandon() {
      inFlight.forEach((key) => abandoned.add(key))
    },
    check() {
      const open = [...inFlight].filter((key) => !abandoned.has(key))
      const all = [...problems, ...open.map((key) => `still in flight: ${key}`)]
      if (all.length > 0) {
        const listed = raws.length > 0 ? `\nraw replies: ${raws.join('; ')}` : ''
        throw new Error(`fake intake problems:\n${all.join('\n')}${listed}`)
      }
    },
  }

  if (options.check !== 'manual') {
    onTestFinished(() => intake.check())
  }
  return intake
}
