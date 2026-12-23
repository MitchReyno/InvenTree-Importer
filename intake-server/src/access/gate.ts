import { timingSafeEqual } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { SignInBootstrapDto } from '@invimport/contracts'
import type { AccessContext } from './context.ts'
import { readCookie } from './cookies.ts'
import { authenticate, type Session } from './sessions.service.ts'

/** Names the public origin a request came to. The gateway always overwrites it. */
export const PUBLIC_ORIGIN_HEADER = 'x-intake-public-origin'
export const SESSION_ROUTES = '/api/v1/session/'
export const START_ROUTE = `${SESSION_ROUTES}sign-in`

const READS = ['GET', 'HEAD', 'OPTIONS']
/** Everything a signed-out browser may read. Any other API route needs access. */
const OPEN_READS: ReadonlySet<string> = new Set([
  '/api/v1/health',
  '/api/v1/readiness',
  '/api/v1/bootstrap',
  `${SESSION_ROUTES}callback`,
])

export interface GateRefusal {
  status: 401 | 403 | 503
  code: 'access_denied' | 'setup_required' | 'sign_in_required' | 'access_unverified'
  message: string
}

const REFUSALS = {
  forged: { status: 403, code: 'access_denied', message: 'Command authorization refused.' },
  setup: { status: 503, code: 'setup_required', message: 'Sign-in is not set up.' },
  signedOut: { status: 401, code: 'sign_in_required', message: 'Sign in with InvenTree.' },
  unverified: {
    status: 403,
    code: 'access_unverified',
    message: 'Your InvenTree permissions could not be checked.',
  },
} as const satisfies Record<string, GateRefusal>

/** What a request shows about itself. */
export interface GateRequest {
  method: string
  /** The matched route's pattern, never the raw address; undefined when none matched. */
  route: string | undefined
  /** Its Origin header is exactly this server's. */
  sameOrigin: boolean
  csrfToken: unknown
}

function sameToken(given: unknown, session: Session) {
  return (
    typeof given === 'string' &&
    /^[0-9a-f]{64}$/.test(given) &&
    timingSafeEqual(Buffer.from(given), Buffer.from(session.csrfToken))
  )
}

/** Refuses unless a rule here lets the request through, so a new route needs access by default. */
export function gateDecision(
  request: GateRequest,
  ready: boolean,
  session: Session | undefined,
): GateRefusal | undefined {
  const read = READS.includes(request.method)
  const api = request.route?.startsWith('/api/') === true
  if (read && (!api || OPEN_READS.has(request.route!))) {
    return undefined
  }
  if (!ready) {
    return REFUSALS.setup
  }
  if (!read && !request.sameOrigin) {
    return REFUSALS.forged
  }
  // A signed-out browser has no token, and no other site can send this Origin.
  if (request.method === 'POST' && request.route === START_ROUTE) {
    return undefined
  }
  if (!session) {
    return REFUSALS.signedOut
  }
  if (!read && !sameToken(request.csrfToken, session)) {
    return REFUSALS.forged
  }
  if (request.route?.startsWith(SESSION_ROUTES)) {
    return undefined
  }
  // Nothing checks the user's permissions yet, so nobody has access.
  return REFUSALS.unverified
}

/** Decides every request in sign-in mode, before any route runs. */
export interface SignInGate {
  /** Why the request is refused, or undefined to let it through. */
  check(request: FastifyRequest, ownOrigin: string): Promise<GateRefusal | undefined>
  /** What bootstrap tells this browser about its access. */
  access(request: FastifyRequest): Promise<Pick<SignInBootstrapDto, 'status' | 'csrf_token'>>
  sessionOf(request: FastifyRequest): Session | undefined
  publicOriginOf(request: FastifyRequest): string | undefined
}

/** `context` is undefined while the settings are incomplete, when nobody can sign in. */
export function signInGate(context: AccessContext | undefined): SignInGate {
  const sessions = new WeakMap<FastifyRequest, Session>()

  /** The header only chooses from the configured list, so a forged one gains nothing. */
  function publicOriginOf(request: FastifyRequest) {
    const named = request.headers[PUBLIC_ORIGIN_HEADER]
    const origins = context?.publicOrigins ?? []
    return named === undefined ? origins[0] : origins.find((origin) => origin === named)
  }

  async function sessionFor(request: FastifyRequest) {
    const publicOrigin = publicOriginOf(request)
    if (!context || publicOrigin === undefined) {
      return undefined
    }
    const id = readCookie(request.headers.cookie, 'intake_session', publicOrigin)
    const session = await authenticate(context, id)
    if (session) {
      sessions.set(request, session)
    }
    return session
  }

  return {
    async check(request, ownOrigin) {
      const facts = {
        method: request.method,
        route: request.routeOptions.url,
        sameOrigin: request.headers.origin === ownOrigin,
        csrfToken: request.headers['x-intake-csrf'],
      }
      const ready = context !== undefined
      // Most requests a signed-out browser makes are decided without the database.
      if (!gateDecision(facts, ready, undefined)) {
        return undefined
      }
      return gateDecision(facts, ready, await sessionFor(request))
    },

    async access(request) {
      if (!context) {
        return { status: 'setup_required', csrf_token: null }
      }
      const session = await sessionFor(request)
      return session
        ? { status: 'access_unverified', csrf_token: session.csrfToken }
        : { status: 'sign_in_required', csrf_token: null }
    },

    sessionOf: (request) => sessions.get(request),
    publicOriginOf,
  }
}
