import { randomBytes } from 'node:crypto'
import { assert, describe, test, vi } from 'vitest'
import type { FastifyRequest } from 'fastify'
import type { AccessContext } from './context.ts'
import { gateDecision, signInGate, START_ROUTE, type GateRequest } from './gate.ts'
import type { Session } from './sessions.service.ts'

const SIGNED_IN = vi.hoisted(() => 's'.repeat(43))
const session: Session = { idHash: randomBytes(32), csrfToken: 'a'.repeat(64) }
vi.mock('./sessions.service.ts', () => ({
  authenticate: async (_context: unknown, id: string | undefined) =>
    id === SIGNED_IN ? session : undefined,
}))

describe('sign-in gate', () => {
  const request = (changes: Partial<GateRequest>): GateRequest => ({
    method: 'GET',
    route: '/api/v1/batches',
    sameOrigin: true,
    csrfToken: undefined,
    ...changes,
  })
  const code = (changes: Partial<GateRequest>, ready = true, signedIn?: Session) =>
    gateDecision(request(changes), ready, signedIn)?.code ?? 'allowed'

  test('status, the app’s own files and the callback need nothing', () => {
    for (const route of [
      '/api/v1/health',
      '/api/v1/readiness',
      '/api/v1/bootstrap',
      '/api/v1/session/callback',
      '/*',
      undefined,
    ]) {
      assert.strictEqual(code({ route }, false), 'allowed', route)
      assert.strictEqual(code({ route, method: 'HEAD' }, false), 'allowed', route)
    }
  })

  test('any other API route needs setup, then a session, then permissions', () => {
    for (const route of ['/api/v1/batches', '/api/v1/live', '/api/v1/added-later']) {
      assert.strictEqual(code({ route }, false, session), 'setup_required')
      assert.strictEqual(code({ route }), 'sign_in_required')
      assert.strictEqual(code({ route }, true, session), 'access_unverified')
    }
  })

  test('starting a sign-in needs this app’s exact Origin and nothing else', () => {
    const start = { method: 'POST', route: START_ROUTE }
    assert.strictEqual(code(start), 'allowed')
    assert.strictEqual(code({ ...start, sameOrigin: false }), 'access_denied')
    assert.strictEqual(code(start, false), 'setup_required')
    assert.strictEqual(code({ ...start, method: 'PUT' }), 'sign_in_required')
  })

  test('a command needs the session’s own token and this Origin', () => {
    const command = { method: 'POST', route: '/api/v1/session/sign-out' }
    const signed = { ...command, csrfToken: session.csrfToken }
    assert.strictEqual(code(signed, true, session), 'allowed')
    assert.strictEqual(code(signed), 'sign_in_required')
    assert.strictEqual(code({ ...signed, sameOrigin: false }, true, session), 'access_denied')
    for (const csrfToken of [undefined, '', 'b'.repeat(64), 'A'.repeat(64), ['a'.repeat(64)]]) {
      assert.strictEqual(code({ ...command, csrfToken }, true, session), 'access_denied')
    }
  })

  test('a write to no known route is refused, not passed on', () => {
    assert.strictEqual(code({ method: 'POST', route: undefined }), 'sign_in_required')
  })

  const own = 'http://127.0.0.1:4310'
  const tailnet = 'https://bench.tailnet.example'
  const context = { publicOrigins: [own, tailnet] } as unknown as AccessContext
  const cookie = `intake_session=${SIGNED_IN}`

  /** What the gate reads of a request; `routes.integration.test.ts` sends real ones. */
  const arriving = (method: string, url: string, headers: Record<string, string> = {}) =>
    ({ method, routeOptions: { url }, headers }) as unknown as FastifyRequest

  test('bootstrap says where the browser stands, and gives only a session its token', async () => {
    const gate = signInGate(context)
    const bootstrap = (headers?: Record<string, string>) =>
      gate.access(arriving('GET', '/api/v1/bootstrap', headers))
    assert.deepStrictEqual(await bootstrap(), { status: 'sign_in_required', csrf_token: null })
    assert.deepStrictEqual(await bootstrap({ cookie }), {
      status: 'access_unverified',
      csrf_token: session.csrfToken,
    })
  })

  test('workspace data is refused to every browser, saying why', async () => {
    const gate = signInGate(context)
    const signedOut = await gate.check(arriving('GET', '/api/v1/batches'), own)
    assert.deepInclude(signedOut, { status: 401, code: 'sign_in_required' })
    const signedIn = await gate.check(arriving('GET', '/api/v1/batches', { cookie }), own)
    assert.deepInclude(signedIn, { status: 403, code: 'access_unverified' })
  })

  test('a session command is let through with its session, only from this Origin', async () => {
    const gate = signInGate(context)
    const signed = { cookie, origin: own, 'x-intake-csrf': session.csrfToken }
    const command = arriving('POST', '/api/v1/session/sign-out', signed)
    assert.isUndefined(await gate.check(command, own))
    assert.strictEqual(gate.sessionOf(command), session)
    const forged = arriving('POST', '/api/v1/session/sign-out', { ...signed, origin: tailnet })
    assert.deepInclude(await gate.check(forged, own), { status: 403, code: 'access_denied' })
  })

  test('a named public origin must be on the list, and has its own cookie', async () => {
    const gate = signInGate(context)
    const named = (origin: string, name: string) =>
      arriving('GET', '/api/v1/bootstrap', {
        'x-intake-public-origin': origin,
        cookie: `${name}=${SIGNED_IN}`,
      })
    const status = async (origin: string, name: string) =>
      (await gate.access(named(origin, name))).status
    assert.strictEqual(await status(tailnet, '__Host-intake_session'), 'access_unverified')
    assert.strictEqual(await status(tailnet, 'intake_session'), 'sign_in_required')
    assert.strictEqual(
      await status('https://evil.example', '__Host-intake_session'),
      'sign_in_required',
    )
    assert.strictEqual(gate.publicOriginOf(arriving('GET', '/')), own)
  })

  test('without complete settings only status is readable', async () => {
    const gate = signInGate(undefined)
    const bootstrap = arriving('GET', '/api/v1/bootstrap', { cookie })
    assert.isUndefined(await gate.check(bootstrap, own))
    assert.deepStrictEqual(await gate.access(bootstrap), {
      status: 'setup_required',
      csrf_token: null,
    })
    const refused = await gate.check(arriving('GET', '/api/v1/batches', { cookie }), own)
    assert.deepInclude(refused, { status: 503, code: 'setup_required' })
  })
})
