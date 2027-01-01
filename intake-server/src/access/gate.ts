import { timingSafeEqual } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type { SignInBootstrapDto } from '@invimport/contracts'
import { fail } from '#/capture/model.ts'
import type { Access, accessChecks } from './checks.service.ts'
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
  denied: {
    status: 403,
    code: 'access_denied',
    message: 'Your InvenTree account does not have the permissions required to use Bench Intake.',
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

/** Why access other than `allowed` refuses a request. */
export function accessRefusal(access: Access): GateRefusal | undefined {
  switch (access.status) {
    case 'allowed':
      return undefined
    case 'access_denied':
      return REFUSALS.denied
    case 'access_unverified':
      return REFUSALS.unverified
    case 'sign_in_required':
      return REFUSALS.signedOut
  }
}

function sameToken(given: unknown, session: Session) {
  return (
    typeof given === 'string' &&
    /^[0-9a-f]{64}$/.test(given) &&
    timingSafeEqual(Buffer.from(given), Buffer.from(session.csrfToken))
  )
}

/**
 * Refuses unless a rule here lets the request through, so a new route needs access by default.
 * `needs_access` leaves the answer to the session's permissions.
 */
export function gateDecision(
  request: GateRequest,
  ready: boolean,
  session: Session | undefined,
): GateRefusal | 'needs_access' | undefined {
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
  return 'needs_access'
}

export type SignInAccess = Pick<SignInBootstrapDto, 'status' | 'missing_permissions' | 'csrf_token'>

/** Decides every request in sign-in mode, before any route runs. */
export interface SignInGate {
  /** Why the request is refused, or undefined to let it through. */
  check(request: FastifyRequest, ownOrigin: string): Promise<GateRefusal | undefined>
  /** What bootstrap tells this browser about its access. */
  access(request: FastifyRequest): Promise<SignInAccess>
  /** Refuses with a `CaptureError` unless a check made for this request grants access. */
  requireFreshAccess(request: FastifyRequest): Promise<void>
  /** Whether the session an upgrade came with still has access. */
  stillAllowed(request: FastifyRequest): Promise<boolean>
  /** Whether a live subscription's token belongs to the session its upgrade came with. */
  ownsToken(request: FastifyRequest, token: string): boolean
  sessionOf(request: FastifyRequest): Session | undefined
  publicOriginOf(request: FastifyRequest): string | undefined
}

/** Both are undefined while the settings are incomplete, when nobody can sign in. */
export function signInGate(
  context: AccessContext | undefined,
  checks: ReturnType<typeof accessChecks> | undefined,
): SignInGate {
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
      const session = await sessionFor(request)
      const decision = gateDecision(facts, ready, session)
      return decision === 'needs_access'
        ? accessRefusal(await checks!.access(session!.idHash))
        : decision
    },

    async access(request) {
      if (!context) {
        return { status: 'setup_required', missing_permissions: [], csrf_token: null }
      }
      const session = await sessionFor(request)
      const access = session && (await checks!.access(session.idHash))
      if (!access || access.status === 'sign_in_required') {
        return { status: 'sign_in_required', missing_permissions: [], csrf_token: null }
      }
      return {
        status: access.status === 'allowed' ? 'configured' : access.status,
        missing_permissions: access.status === 'access_denied' ? [...access.missing] : [],
        csrf_token: session.csrfToken,
      }
    },

    async requireFreshAccess(request) {
      const session = sessions.get(request)
      const access: Access = session
        ? await checks!.freshAccess(session.idHash)
        : { status: 'sign_in_required' }
      const refusal = accessRefusal(access)
      if (refusal) {
        fail(refusal.code, refusal.status)
      }
    },

    async stillAllowed(request) {
      const session = sessions.get(request)
      return session !== undefined && (await checks!.access(session.idHash)).status === 'allowed'
    },

    ownsToken(request, token) {
      const session = sessions.get(request)
      return session !== undefined && sameToken(token, session)
    },

    sessionOf: (request) => sessions.get(request),
    publicOriginOf,
  }
}
