import { randomBytes } from 'node:crypto'
import { assert, describe, expect, test, vi } from 'vitest'
import type { FastifyRequest } from 'fastify'
import type { Access } from './checks.service.ts'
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
  const code = (changes: Partial<GateRequest>, ready = true, signedIn?: Session) => {
    const decision = gateDecision(request(changes), ready, signedIn)
    return typeof decision === 'object' ? decision.code : (decision ?? 'allowed')
  }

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
      assert.strictEqual(code({ route }, true, session), 'needs_access')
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

  /** Checks that find what the test says, for either kind of request. */
  function checks(access: Access = { status: 'allowed' }, fresh = access) {
    const found = { access: async () => access, freshAccess: async () => fresh }
    return found as unknown as Parameters<typeof signInGate>[1]
  }

  /** What the gate reads of a request; `routes.integration.test.ts` sends real ones. */
  const arriving = (method: string, url: string, headers: Record<string, string> = {}) =>
    ({ method, routeOptions: { url }, headers }) as unknown as FastifyRequest

  test('bootstrap says where the browser stands, and gives only a session its token', async () => {
    const gate = signInGate(context, checks())
    const bootstrap = (headers?: Record<string, string>) =>
      gate.access(arriving('GET', '/api/v1/bootstrap', headers))
    assert.deepStrictEqual(await bootstrap(), {
      status: 'sign_in_required',
      missing_permissions: [],
      csrf_token: null,
    })
    assert.deepStrictEqual(await bootstrap({ cookie }), {
      status: 'configured',
      missing_permissions: [],
      csrf_token: session.csrfToken,
    })
  })

  test('workspace data needs a session with granted access, and a refusal says why', async () => {
    const ask = (access: Access, headers?: Record<string, string>) =>
      signInGate(context, checks(access)).check(arriving('GET', '/api/v1/batches', headers), own)
    assert.isUndefined(await ask({ status: 'allowed' }, { cookie }))
    const refusals = [
      [await ask({ status: 'allowed' }), 401, 'sign_in_required'],
      [await ask({ status: 'sign_in_required' }, { cookie }), 401, 'sign_in_required'],
      [await ask({ status: 'access_unverified' }, { cookie }), 403, 'access_unverified'],
      [
        await ask({ status: 'access_denied', missing: ['part.add'] }, { cookie }),
        403,
        'access_denied',
      ],
    ] as const
    for (const [refusal, status, code] of refusals) {
      assert.deepInclude(refusal, { status, code })
    }
  })

  test('bootstrap names what is missing, and keeps the token that checking again needs', async () => {
    const denied: Access = { status: 'access_denied', missing: ['stock.change'] }
    const gate = signInGate(context, checks(denied))
    assert.deepStrictEqual(await gate.access(arriving('GET', '/api/v1/bootstrap', { cookie })), {
      status: 'access_denied',
      missing_permissions: ['stock.change'],
      csrf_token: session.csrfToken,
    })
  })

  test('a request that needs a fresh check isn’t satisfied by a stored one', async () => {
    const request = arriving('GET', '/api/v1/batches', { cookie })
    const gate = signInGate(context, checks({ status: 'allowed' }, { status: 'access_unverified' }))
    assert.isUndefined(await gate.check(request, own))
    await expect(gate.requireFreshAccess(request)).rejects.toMatchObject({
      statusCode: 403,
      code: 'access_unverified',
    })
    const granting = signInGate(context, checks())
    await granting.check(request, own)
    await granting.requireFreshAccess(request)
    await expect(granting.requireFreshAccess(arriving('POST', '/'))).rejects.toMatchObject({
      statusCode: 401,
    })
  })

  test('a live connection belongs to one session, and lasts while it has access', async () => {
    const upgrade = arriving('GET', '/api/v1/live', { cookie })
    const denied: Access = { status: 'access_denied', missing: ['part.add'] }
    const gate = signInGate(context, checks())
    await gate.check(upgrade, own)
    assert.isTrue(gate.ownsToken(upgrade, session.csrfToken))
    assert.isFalse(gate.ownsToken(upgrade, 'b'.repeat(64)))
    assert.isTrue(await gate.stillAllowed(upgrade))
    const refusing = signInGate(context, checks(denied))
    await refusing.check(upgrade, own)
    assert.isFalse(await refusing.stillAllowed(upgrade))
    assert.isFalse(await gate.stillAllowed(arriving('GET', '/api/v1/live')))
  })

  test('a session command is let through with its session, only from this Origin', async () => {
    const gate = signInGate(context, checks())
    const signed = { cookie, origin: own, 'x-intake-csrf': session.csrfToken }
    const command = arriving('POST', '/api/v1/session/sign-out', signed)
    assert.isUndefined(await gate.check(command, own))
    assert.strictEqual(gate.sessionOf(command), session)
    const forged = arriving('POST', '/api/v1/session/sign-out', { ...signed, origin: tailnet })
    assert.deepInclude(await gate.check(forged, own), { status: 403, code: 'access_denied' })
  })

  test('a named public origin must be on the list, and has its own cookie', async () => {
    const gate = signInGate(context, checks())
    const named = (origin: string, name: string) =>
      arriving('GET', '/api/v1/bootstrap', {
        'x-intake-public-origin': origin,
        cookie: `${name}=${SIGNED_IN}`,
      })
    const status = async (origin: string, name: string) =>
      (await gate.access(named(origin, name))).status
    assert.strictEqual(await status(tailnet, '__Host-intake_session'), 'configured')
    assert.strictEqual(await status(tailnet, 'intake_session'), 'sign_in_required')
    assert.strictEqual(
      await status('https://evil.example', '__Host-intake_session'),
      'sign_in_required',
    )
    assert.strictEqual(gate.publicOriginOf(arriving('GET', '/')), own)
  })

  test('without complete settings only status is readable', async () => {
    const gate = signInGate(undefined, undefined)
    const bootstrap = arriving('GET', '/api/v1/bootstrap', { cookie })
    assert.isUndefined(await gate.check(bootstrap, own))
    assert.deepStrictEqual(await gate.access(bootstrap), {
      status: 'setup_required',
      missing_permissions: [],
      csrf_token: null,
    })
    const refused = await gate.check(arriving('GET', '/api/v1/batches', { cookie }), own)
    assert.deepInclude(refused, { status: 503, code: 'setup_required' })
  })
})
