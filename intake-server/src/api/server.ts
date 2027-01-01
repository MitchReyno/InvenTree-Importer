import Fastify, { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { HISTORY_HEADER, schemas, validate } from '@invimport/contracts'
import { strictJson } from '@invimport/contracts/json'
import { forReadLevel } from '#/api/read-level.ts'
import { SESSION_ROUTES, type SignInGate } from '#/access/gate.ts'
import { bootstrap, signInBootstrap, type DevConfig, type RuntimeFeatures } from '#/config.ts'
import { installRequestRecorder } from '#/events/request-recorder.ts'
import { requestLogging } from '#/events/log-controller.ts'
import { registerSecret } from '#/redaction/secrets.ts'
import {
  hasMismatchedHistory,
  markOutdatedWrite,
  readsOnly,
  refuseOutdatedClient,
  replaysReceipts,
  writeCurrent,
} from './client-level.ts'
import { logRequestFailure } from '#/api/errors.ts'
import { isStoredDataFault } from '#/errors/stored-data-fault.ts'

interface LiveAuthority {
  /** Whether a subscription's token belongs to whoever opened the connection. */
  authorized(request: FastifyRequest, token: string): boolean
  /** Whether an open connection may stay open. */
  stillAllowed(request: FastifyRequest): Promise<boolean>
}

const liveAuthorities = new WeakMap<FastifyInstance, LiveAuthority>()

export function liveAuthority(app: FastifyInstance): LiveAuthority {
  return liveAuthorities.get(app)!
}

type ContractName = keyof typeof schemas
let contractIndex: Map<string, ContractName> | undefined

/** Each contract by its serialised schema; the first of any identical pair wins. */
function indexContracts(): Map<string, ContractName> {
  const index = new Map<string, ContractName>()
  for (const [name, value] of Object.entries(schemas)) {
    const key = JSON.stringify(value)
    if (!index.has(key)) {
      index.set(key, name as ContractName)
    }
  }
  return index
}

/**
 * The registered contract a route schema copies. Built once per process: serialising every
 * contract for every route made each server start cost seconds of CPU.
 */
function contractName(schema: unknown): ContractName {
  contractIndex ??= indexContracts()
  const name = contractIndex.get(JSON.stringify(schema))
  if (!name) {
    throw new Error('unregistered_contract')
  }
  return name
}

/** Shared production parser/validator/serializer; fixture routes exercise this exact installation. */
export function installContracts(app: FastifyInstance) {
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer', bodyLimit: 262144 },
    (_req, body, done) => {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(body as Buffer)
        done(null, strictJson(text))
      } catch {
        done(Object.assign(new Error('invalid_json'), { statusCode: 400 }), undefined)
      }
    },
  )
  app.setValidatorCompiler(({ schema }) => {
    const name = contractName(schema)
    return (value) => {
      try {
        validate(name, value)
        return { value }
      } catch {
        return { error: new Error('invalid_contract') }
      }
    }
  })
  // Validate complete outputs rather than silently stripping accidental private fields.
  app.setSerializerCompiler(({ schema }) => {
    const name = contractName(schema)
    return (value) => {
      validate(name, value)
      return JSON.stringify(value)
    }
  })
}

/** Fastify's listen line, without the address it would otherwise print. */
export const LISTEN_TEXT = { listenTextResolver: () => 'listening' }

export const LIVE_ROUTE = '/api/v1/live'

/** One refusal for every reason, which the page answers by reading bootstrap. */
export function refuseLive(reply: FastifyReply, correlationId: string) {
  return reply.code(403).send({
    code: 'live_unavailable',
    message: 'Live connection unavailable.',
    recovery: 'refresh',
    correlation_id: correlationId,
  })
}

/** Requests logged at `debug`: health, readiness and static assets, which a browser makes often. */
const QUIET_ROUTES: ReadonlySet<string> = new Set([
  '/api/v1/health',
  '/api/v1/readiness',
  '/',
  '/*',
])

/** The static fallback also catches unknown API paths; those are API misses, not assets. */
// TODO(#724): a percent-encoded `/api/` prefix is not recognised here.
const apiMiss = (request: FastifyRequest) =>
  request.routeOptions.url === '/*' && request.url.startsWith('/api/')

export interface ServerTimeouts {
  requestTimeout?: number
  connectionTimeout?: number
}

/** No DB connections, workers or target requests are started by constructing the web API. */
export function createServer(
  config: DevConfig,
  features: RuntimeFeatures = { mediaEnabled: false },
  /** Sign-in mode. Its sessions replace the development key's per-start token. */
  signIn?: SignInGate,
  timeouts?: ServerTimeouts,
) {
  const app = Fastify({
    ...requestLogging(),
    bodyLimit: 262144,
    requestTimeout: timeouts?.requestTimeout ?? 10000,
    connectionTimeout: timeouts?.connectionTimeout ?? 10000,
    routerOptions: { maxParamLength: 128 },
  })
  // Registered, so a logged request's headers never carry it.
  const csrfToken = registerSecret(randomBytes(32).toString('hex'), 'command token')
  const configured = bootstrap(config).status === 'configured'

  const developmentToken = (token: unknown) =>
    configured &&
    typeof token === 'string' &&
    /^[a-f0-9]{64}$/.test(token) &&
    timingSafeEqual(Buffer.from(token), Buffer.from(csrfToken))

  liveAuthorities.set(app, {
    authorized: (request, token) =>
      signIn ? signIn.ownsToken(request, token) : developmentToken(token),
    stillAllowed: async (request) => !signIn || (await signIn.stillAllowed(request)),
  })
  installContracts(app)
  // First, so a request the guards below refuse is still recorded.
  installRequestRecorder(app, { quietRoutes: QUIET_ROUTES, unmatched: apiMiss })
  app.addHook('onRequest', async (req, reply) => {
    reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff')
    if (
      req.headers.host !== new URL(config.origin).host ||
      (req.headers.origin && req.headers.origin !== config.origin)
    ) {
      return reply.code(403).send({
        code: 'access_denied',
        message: 'Origin or Host refused.',
        recovery: 'none',
        correlation_id: req.id,
      })
    }
    const writes = !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    if (signIn) {
      const refusal = await signIn.check(req, config.origin)
      if (refusal && req.routeOptions.url === LIVE_ROUTE) {
        return refuseLive(reply, req.id)
      }
      if (refusal) {
        return reply.code(refusal.status).send({
          code: refusal.code,
          message: refusal.message,
          recovery: 'none',
          correlation_id: req.id,
        })
      }
    } else if (
      writes &&
      (req.headers.origin !== config.origin || !developmentToken(req.headers['x-intake-csrf']))
    ) {
      return reply.code(403).send({
        code: 'access_denied',
        message: 'Development command authorization refused.',
        recovery: 'none',
        correlation_id: req.id,
      })
    }
    // Signing in and out saves no work, and an outdated tab must still be able to do both.
    if (writes && !req.routeOptions.url?.startsWith(SESSION_ROUTES)) {
      // Legacy operator chat with no history header replays an exact receipt; an explicit history
      // mismatch is always refused here.
      if (!writeCurrent(req.headers, features.historyId) && !readsOnly(req.url)) {
        if (hasMismatchedHistory(req.headers, features.historyId) || !replaysReceipts(req.url)) {
          return refuseOutdatedClient(reply, req.id)
        }
        markOutdatedWrite(req)
      }
    }
  })
  // Every response, so a read can't reach an older build in a shape it refuses.
  app.addHook('preSerialization', async (req, _reply, payload) =>
    forReadLevel(req.headers, payload),
  )
  // Every response names its history, so a tab sees a restore on any read or command.
  const history = features.noDatabase ? 'none' : features.historyId
  if (history) {
    app.addHook('onSend', async (_req, reply) => {
      reply.header(HISTORY_HEADER, history)
    })
  }
  app.addHook('onResponse', async (req) => {
    // Refused upgrades leave the normal HTTP lifecycle before the socket plugin's hooks.
    if (req.headers.upgrade?.toLowerCase() === 'websocket') {
      req.raw.socket.destroy()
    }
  })
  app.setErrorHandler((error, req, reply) => {
    // A damaged-data fault can carry a refusal's status, which it isn't.
    const candidate =
      error instanceof Error && 'statusCode' in error && !isStoredDataFault(error)
        ? error.statusCode
        : 500
    const status =
      typeof candidate === 'number' && candidate >= 400 && candidate < 500 ? candidate : 500
    if (status === 500) {
      logRequestFailure(error, req)
    }
    reply.code(status).send({
      code: status === 500 ? 'internal_error' : 'invalid_request',
      message: status === 500 ? 'Request could not be completed.' : 'Request was rejected.',
      recovery: 'none',
      correlation_id: req.id,
    })
  })
  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({
      code: 'not_found',
      message: 'Route not found.',
      recovery: 'none',
      correlation_id: req.id,
    }),
  )
  app.get('/api/v1/health', { schema: { response: { 200: schemas.Health } } }, async () => ({
    status: 'ok',
    api_version: 'bench-intake-app/1',
  }))
  app.get('/api/v1/bootstrap', { schema: { response: { 200: schemas.Bootstrap } } }, async (req) =>
    signIn
      ? signInBootstrap(config, await signIn.access(req), features)
      : bootstrap(config, configured ? csrfToken : null, features),
  )
  return app
}
